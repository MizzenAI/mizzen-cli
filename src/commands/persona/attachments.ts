import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs"
import { basename, extname } from "node:path"
import { getClient } from "../../client"
import type { AttachmentRef, SignedAttachmentResponse } from "./types"

export const MAX_PERSONA_ATTACHMENT_BYTES = 20 * 1024 * 1024
const ATTACHMENT_UPLOAD_TIMEOUT_MS = 10 * 60 * 1000

export const PERSONA_ATTACHMENT_MEDIA_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".md": "text/markdown",
}

function formatNetworkErrorMessage(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  const cause = (err as Error & { cause?: unknown }).cause
  if (cause instanceof Error) {
    const code = (cause as Error & { code?: unknown }).code
    const parts = [
      typeof code === "string" && code ? code : undefined,
      cause.message && cause.message !== err.message ? cause.message : undefined,
    ].filter(Boolean)
    if (parts.length > 0) return `${err.message} (${parts.join(": ")})`
  } else if (cause && typeof cause === "object") {
    const rec = cause as Record<string, unknown>
    const code = typeof rec["code"] === "string" ? rec["code"] : undefined
    const msg = typeof rec["message"] === "string" ? rec["message"] : undefined
    const parts = [code, msg].filter(Boolean)
    if (parts.length > 0) return `${err.message} (${parts.join(": ")})`
  } else if (typeof cause === "string" && cause) {
    return `${err.message} (${cause})`
  }
  return err.message
}

// WebM is EBML. Follow Segment → Tracks → TrackEntry → TrackType only,
// skipping opaque payloads (including tags and codec private data).
function webmMediaType(path: string): string {
  const invalid = new Error(`Cannot determine WebM tracks: ${path}`)
  const fd = openSync(path, "r")
  let header: Buffer
  try {
    const buf = Buffer.alloc(Math.min(fstatSync(fd).size, 1024 * 1024))
    header = buf.subarray(0, readSync(fd, buf))
  } finally {
    closeSync(fd)
  }

  function* elements(start: number, end: number) {
    let pos = start
    function vint(id: boolean): number {
      const first = header[pos] ?? 0
      const width = Math.clz32(first) - 23
      if (width > (id ? 4 : 8) || pos + width > end) throw invalid
      let value = id ? first : first & (0xff >> width)
      for (let i = 1; i < width; i++) value = value * 256 + header[pos + i]!
      pos += width
      return !id && value === 2 ** (7 * width) - 1 ? Infinity : value
    }
    while (pos < end) {
      const id = vint(true)
      const size = vint(false)
      // A streaming Segment may have an unknown size. Never classify from partial Tracks.
      if (id !== 0x18538067 && size > end - pos) throw invalid
      const next = Math.min(end, pos + size)
      yield { id, start: pos, end: next }
      pos = next
    }
  }

  if (header.length < 4 || header.readUInt32BE() !== 0x1a45dfa3) throw invalid
  for (const segment of elements(0, header.length)) {
    if (segment.id !== 0x18538067) continue
    for (const tracks of elements(segment.start, segment.end)) {
      if (tracks.id !== 0x1654ae6b) continue
      let audio = false
      for (const entry of elements(tracks.start, tracks.end)) {
        if (entry.id !== 0xae) continue
        for (const field of elements(entry.start, entry.end)) {
          if (field.id !== 0x83) continue
          const size = field.end - field.start
          if (size < 1 || size > 8) throw invalid
          const type = header.subarray(field.start, field.end).reduce((n, byte) => n * 256 + byte, 0)
          if (type === 1) return "video/webm"
          if (type === 2) audio = true
        }
      }
      if (audio) return "audio/webm"
      throw invalid
    }
  }
  throw invalid
}

export function resolvePersonaAttachmentMediaType(filePath: string): string {
  const ext = extname(filePath).toLowerCase()
  if (ext === ".webm") return webmMediaType(filePath)
  const mediaType = PERSONA_ATTACHMENT_MEDIA_TYPES[ext]
  if (!mediaType) {
    const supported = [...Object.keys(PERSONA_ATTACHMENT_MEDIA_TYPES), ".webm"].join(", ")
    throw new Error(`Unsupported attachment file type: ${filePath} (supported: ${supported})`)
  }
  return mediaType
}

export function validatePersonaAttachmentFile(filePath: string) {
  const stat = statSync(filePath)
  if (!stat.isFile()) throw new Error(`Attachment path is not a file: ${filePath}`)
  if (!stat.size) throw new Error(`Attachment file is empty: ${filePath}`)
  const filename = basename(filePath)
  if ([...filename].length > 240 || /[\\\x00-\x1f]/.test(filename)) throw new Error(`Invalid filename: ${filename}`)
  const mediaType = resolvePersonaAttachmentMediaType(filePath)
  const limit = mediaType.startsWith("video/") ? 100 * 1024 * 1024 : MAX_PERSONA_ATTACHMENT_BYTES
  if (stat.size > limit) throw new Error(`Attachment exceeds ${limit / 1024 / 1024}MB limit: ${filePath}`)
  return { filePath, filename, mediaType, size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino }
}

type FileInfo = ReturnType<typeof validatePersonaAttachmentFile>

function readAttachment(file: FileInfo): Buffer<ArrayBuffer> {
  const fd = openSync(file.filePath, "r")
  const changed = new Error(`Attachment changed since validation: ${file.filePath}`)
  try {
    // Limit reads even if a file grows between preflight and this upload.
    const bytes = Buffer.alloc(file.size)
    if (readSync(fd, bytes) !== file.size) throw changed
    const stat = fstatSync(fd)
    if (stat.ino !== file.ino || stat.mtimeMs !== file.mtimeMs || stat.size !== file.size) throw changed
    return bytes
  } finally {
    closeSync(fd)
  }
}

async function upload(file: FileInfo): Promise<AttachmentRef> {
  const { filename, mediaType } = file
  const bytes = readAttachment(file)
  const signed = await getClient().post<SignedAttachmentResponse>("/personas/attachments", {
    filename,
    media_type: mediaType,
  })
  if (!signed.uploadUrl || !signed.objectKey || signed.contentType !== mediaType) {
    throw new Error(`Invalid attachment sign response for ${filename}`)
  }

  let response: Response
  try {
    response = await fetch(signed.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": mediaType },
      body: bytes,
      signal: AbortSignal.timeout(ATTACHMENT_UPLOAD_TIMEOUT_MS),
    })
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new Error(
        `Attachment upload timed out for ${filename} after ${Math.round(ATTACHMENT_UPLOAD_TIMEOUT_MS / 1000)}s`,
      )
    }
    throw new Error(
      `Network error uploading attachment ${filename}: ${formatNetworkErrorMessage(err)}. `
      + "Check your network connection or proxy settings and retry.",
    )
  }
  if (!response.ok) {
    const statusDetail = response.statusText ? ` ${response.statusText}` : ""
    throw new Error(`Attachment upload failed for ${filename}: HTTP ${response.status}${statusDetail}`)
  }

  return {
    filename,
    media_type: mediaType,
    object_key: signed.objectKey,
  }
}

type Usage = { kind: "upload" | "chat" }
  | { kind: "batch_qa"; attachments?: unknown }
  | { kind: "product_review"; attachments?: unknown; objects?: unknown }

function references(raw: unknown): AttachmentRef[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.some(ref => !ref || typeof ref.media_type !== "string"
    || typeof ref.filename !== "string" || typeof ref.object_key !== "string")) {
    throw new Error("Expected attachment references with filename, media_type and object_key")
  }
  return raw
}

function prepareAttachments(paths: string[], usage: Usage) {
  const review = usage.kind === "product_review" ? usage : undefined
  const existing = references("attachments" in usage ? usage.attachments : undefined)
  const objects = review?.objects === undefined ? [] : review.objects
  if (!Array.isArray(objects)) throw new Error("Expected an array of review objects")
  const nested = objects.flatMap(obj => {
    if (!obj || typeof obj.name !== "string" || !obj.name.trim()) throw new Error("Review objects need a name")
    const refs = references(obj.attachments)
    if (refs.filter(r => r.media_type.startsWith("video/")).length > 1) {
      throw new Error("Only one video per review object is allowed")
    }
    return refs
  })
  const refs = [...existing, ...nested]
  if (refs.length + paths.length > 16 || new Set(refs.map(r => r.object_key)).size !== refs.length) {
    throw new Error("Provide at most 16 unique attachments")
  }

  // Validate the entire batch before signing the first file.
  const files = paths.map(validatePersonaAttachmentFile)
  const videos = refs.filter(r => r.media_type.startsWith("video/")).length
    + files.filter(f => f.mediaType.startsWith("video/")).length
  if (usage.kind === "batch_qa" && videos) throw new Error("Batch Q&A does not support video")
  if (usage.kind === "chat" && videos > 1) throw new Error("Only one video per chat turn is allowed")
  if (review && videos > (objects.length ? 2 : 1)) {
    throw new Error("Review allows one video per object and two per task")
  }
  return { files, existing }
}

export function validateResearchAttachments(spec: Record<string, unknown>): void {
  if (spec.kind === "batch_qa") prepareAttachments([], { kind: "batch_qa", attachments: spec.attachments })
  if (spec.kind === "product_review") {
    prepareAttachments([], { kind: "product_review", attachments: spec.attachments, objects: spec.objects })
  }
}

export async function uploadPersonaAttachments(paths: string[], usage: Usage = { kind: "upload" }): Promise<AttachmentRef[]> {
  const { files, existing } = prepareAttachments(paths, usage)
  const result = [...existing]
  for (const file of files) result.push(await upload(file))
  return result
}
