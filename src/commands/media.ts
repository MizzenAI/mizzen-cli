import { Command } from "commander"
import { readFileSync } from "node:fs"
import { basename, extname } from "node:path"
import { getClient } from "../client"
import { handleError } from "../errors"
import { printJsonDocument, success } from "../output"

const CONTENT_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".pdf": "application/pdf",
}

const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000

export type MediaRef = { url: string; name: string; type: "image" | "video" | "pdf" }

export function mediaContentType(path: string): string {
  const contentType = CONTENT_TYPES[extname(path).toLowerCase()]
  if (!contentType) {
    throw new Error(`Unsupported file type: ${path} (allowed: ${Object.keys(CONTENT_TYPES).join(", ")})`)
  }
  return contentType
}

export function mediaKind(contentType: string): MediaRef["type"] {
  if (contentType.startsWith("image/")) return "image"
  if (contentType.startsWith("video/")) return "video"
  return "pdf"
}

/** Sign, PUT to object storage, and return a reference usable in media[] / option image. */
export async function uploadMediaFile(slug: string, path: string): Promise<MediaRef> {
  const contentType = mediaContentType(path)
  const name = basename(path)
  const body = readFileSync(path)
  if (body.length === 0) throw new Error(`File is empty: ${path}`)
  const signed = await getClient().post<{ uploadUrl: string; publicUrl: string }>(
    `/interviews/${slug}/media/sign-upload`,
    { filename: name, contentType },
  )
  const response = await fetch(signed.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body,
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(`Upload failed for ${name}: HTTP ${response.status}`)
  }
  return { url: signed.publicUrl, name, type: mediaKind(contentType) }
}

export async function uploadMediaFiles(slug: string, paths: string[]): Promise<MediaRef[]> {
  const refs: MediaRef[] = []
  for (const path of paths) refs.push(await uploadMediaFile(slug, path))
  return refs
}

export function registerMediaCommand(program: Command): void {
  const media = program
    .command("media")
    .description("Upload study guide media (question attachments, option images)")

  media
    .command("upload <slug> <files...>")
    .description(
      "Upload images (jpg/png/webp), videos (mp4) or PDFs. Prints {url,name,type} objects for "
      + "question media[] or option image (images only)",
    )
    .action(async (slug: string, files: string[]) => {
      try {
        const refs = await uploadMediaFiles(slug, files)
        success(`Uploaded ${refs.length} file(s)`)
        printJsonDocument({ media: refs })
      } catch (err) {
        handleError(err)
      }
    })
}
