import { randomUUID } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import { basename, extname } from "node:path"
import { ApiError, getClient, UpgradeRequiredError, type MizzenClient } from "../../client"
import { printKeyValue } from "../../output"
import type {
  AsyncTaskAccepted,
  AttachmentRef,
  BuildBrief,
  PersonaTask,
  SignedAttachmentResponse,
} from "./types"

export const DEFAULT_POLL_INTERVAL_SECONDS = 2
export const DEFAULT_WAIT_TIMEOUT_SECONDS = 600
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
  ".webm": "audio/webm",
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".md": "text/markdown",
}

const TASK_SUCCESS_STATUSES = new Set(["succeeded", "completed", "awaiting_confirmation"])
const TASK_FAILURE_STATUSES = new Set(["failed", "cancelled", "canceled"])
const TRANSIENT_POLL_STATUSES = new Set([0, 429, 502, 503, 504])
const DEFAULT_POLL_MAX_RETRIES = 4
const DEFAULT_POLL_RETRY_BACKOFF_BASE_MS = 1_000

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

function isTransientPollError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return TRANSIENT_POLL_STATUSES.has(err.status)
  }
  if (err instanceof TypeError) return true
  if (err instanceof Error && err.name === "NetworkError") return true
  return false
}

function formatPollErrorSummary(err: unknown): string {
  if (err instanceof ApiError) {
    const detail = err.detail.trim()
    if (err.status === 0) return detail || "Network error"
    return detail ? `[${err.status}] ${detail}` : `HTTP ${err.status}`
  }
  if (err instanceof Error) return err.message.trim() || err.name
  return String(err)
}

function wrapPollFailure(err: unknown, taskId: string): Error {
  const recovery = `while polling persona task ${taskId}. Check status later: mizzen-cli persona task get ${taskId}`
  if (err instanceof ApiError) {
    const base = err.detail.trim() || (err.status > 0 ? `HTTP ${err.status}` : "Network error")
    return new ApiError(err.status, `${base} ${recovery}`, err.details)
  }
  const base = err instanceof Error ? (err.message.trim() || err.name) : String(err)
  return new Error(`${base} ${recovery}`)
}

export function collectOption(value: string, previous: string[]): string[] {
  return [...previous, value]
}

export function normalizeIdList(values?: string | readonly string[]): string[] {
  if (!values) return []
  const items = Array.isArray(values) ? values : [values]
  return items
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim())
    .filter(Boolean)
}

export function parsePositiveInt(raw: string, flagName: string): number {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${flagName} must be a positive integer`)
  }
  const value = Number(trimmed)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${flagName} must be a positive integer`)
  }
  return value
}

export function parseNonNegativeInt(raw: string, flagName: string): number {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${flagName} must be a non-negative integer`)
  }
  const value = Number(trimmed)
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${flagName} must be a non-negative integer`)
  }
  return value
}

export function parseIntRange(raw: string, flagName: string, min: number, max: number): number {
  const value = parseNonNegativeInt(raw, flagName)
  if (value < min || value > max) {
    throw new Error(`${flagName} must be an integer between ${min} and ${max}`)
  }
  return value
}

export function parsePositiveNumber(raw: string, flagName: string): number {
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${flagName} must be a positive number`)
  }
  return value
}

export function parseOptionalBoolean(raw: boolean | string | undefined, flagName: string): boolean | undefined {
  if (raw === undefined) return undefined
  if (typeof raw === "boolean") return raw
  const normalized = raw.trim().toLowerCase()
  if (normalized === "true" || normalized === "1") return true
  if (normalized === "false" || normalized === "0") return false
  throw new Error(`${flagName} must be true or false`)
}

export function readJsonInput(
  opts: { input?: string; file?: string },
  options: { required?: boolean; readStdin?: () => string } = {},
): Record<string, unknown> | undefined {
  if (opts.input !== undefined && opts.file !== undefined) {
    throw new Error("--input and --file cannot be used together")
  }

  let raw: string | undefined
  let sourceLabel = "--input"

  if (opts.input !== undefined) {
    raw = opts.input
  } else if (opts.file !== undefined) {
    if (opts.file === "-") {
      sourceLabel = "stdin"
      raw = (options.readStdin ?? (() => readFileSync(0, "utf-8")))()
    } else {
      sourceLabel = opts.file
      raw = readFileSync(opts.file, "utf-8")
    }
  } else {
    if (options.required) {
      throw new Error("Provide --input '<json>' or --file <path> (use '-' for stdin)")
    }
    return undefined
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`Invalid JSON in ${sourceLabel}: ${msg}`)
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`JSON from ${sourceLabel} must be a JSON object`)
  }

  return parsed as Record<string, unknown>
}

export function readTextInput(
  opts: { content?: string; file?: string },
  options: { readStdin?: () => string } = {},
): string | undefined {
  if (opts.content !== undefined && opts.file !== undefined) {
    throw new Error("--content and --file cannot be used together")
  }
  if (opts.content !== undefined) return opts.content
  if (opts.file !== undefined) {
    if (opts.file === "-") {
      return (options.readStdin ?? (() => readFileSync(0, "utf-8")))()
    }
    return readFileSync(opts.file, "utf-8")
  }
  return undefined
}

export function resolveIdempotencyKey(explicit?: string, body?: Record<string, unknown>): string {
  if (explicit !== undefined) {
    const trimmed = explicit.trim()
    if (!trimmed) throw new Error("--idempotency-key must not be empty")
    return trimmed
  }
  const existing = body?.["idempotency_key"]
  if (typeof existing === "string" && existing.trim()) {
    return existing
  }
  return randomUUID()
}

export function resolveRequestId(explicit?: string): string {
  if (explicit !== undefined) {
    const trimmed = explicit.trim()
    if (!trimmed) throw new Error("--request-id must not be empty")
    return trimmed
  }
  return randomUUID()
}

export function buildBriefObject(
  existing: unknown,
  opts: { purpose?: string; focus?: string },
): BuildBrief | undefined {
  if (opts.purpose === undefined && opts.focus === undefined) return undefined
  const base = existing && typeof existing === "object" && !Array.isArray(existing)
    ? existing as Record<string, unknown>
    : {}
  const purpose = opts.purpose ?? (typeof base["purpose"] === "string" ? base["purpose"] : "")
  const focus = opts.focus ?? (typeof base["focus"] === "string" ? base["focus"] : "")
  return { purpose, focus }
}

export function resolvePersonaAttachmentMediaType(filePath: string): string {
  const ext = extname(filePath).toLowerCase()
  const mediaType = PERSONA_ATTACHMENT_MEDIA_TYPES[ext]
  if (!mediaType) {
    const supported = Object.keys(PERSONA_ATTACHMENT_MEDIA_TYPES).join(", ")
    throw new Error(`Unsupported attachment file type: ${filePath} (supported: ${supported})`)
  }
  return mediaType
}

export function validatePersonaAttachmentFile(filePath: string): {
  filename: string
  mediaType: string
  size: number
} {
  const mediaType = resolvePersonaAttachmentMediaType(filePath)
  const stat = statSync(filePath)
  if (!stat.isFile()) {
    throw new Error(`Attachment path is not a file: ${filePath}`)
  }
  if (stat.size === 0) {
    throw new Error(`Attachment file is empty: ${filePath}`)
  }
  if (stat.size > MAX_PERSONA_ATTACHMENT_BYTES) {
    const mb = (stat.size / (1024 * 1024)).toFixed(2)
    throw new Error(`Attachment exceeds 20MB limit: ${filePath} (${mb}MB)`)
  }
  return {
    filename: basename(filePath),
    mediaType,
    size: stat.size,
  }
}

export async function uploadPersonaAttachment(
  filePath: string,
  client: Pick<MizzenClient, "post"> = getClient(),
): Promise<AttachmentRef> {
  const { filename, mediaType } = validatePersonaAttachmentFile(filePath)
  const bytes = readFileSync(filePath)
  if (bytes.length === 0) {
    throw new Error(`Attachment file is empty: ${filePath}`)
  }
  if (bytes.length > MAX_PERSONA_ATTACHMENT_BYTES) {
    throw new Error(`Attachment exceeds 20MB limit: ${filePath}`)
  }

  const signed = await client.post<SignedAttachmentResponse>("/personas/attachments", {
    filename,
    media_type: mediaType,
  })
  if (!signed.uploadUrl || !signed.objectKey) {
    throw new Error(`Invalid attachment sign response for ${filename}`)
  }

  let response: Response
  try {
    response = await fetch(signed.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": signed.contentType || mediaType },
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

export async function uploadPersonaAttachments(
  filePaths: string[],
  client: Pick<MizzenClient, "post"> = getClient(),
): Promise<AttachmentRef[]> {
  // Pre-validate every file before signing any upload so invalid batches leave no orphan uploads.
  for (const filePath of filePaths) {
    validatePersonaAttachmentFile(filePath)
  }
  const refs: AttachmentRef[] = []
  for (const filePath of filePaths) {
    refs.push(await uploadPersonaAttachment(filePath, client))
  }
  return refs
}

export function extractTaskId(data: AsyncTaskAccepted | Record<string, unknown>): string {
  const taskId = data["task_id"] ?? data["id"]
  if (typeof taskId !== "string" || !taskId) {
    throw new Error("Server response did not include a task_id")
  }
  return taskId
}

export function formatTaskProgress(progress: unknown): string {
  if (progress === null || progress === undefined) return "-"
  if (typeof progress === "number") {
    const pct = progress > 0 && progress < 1 ? Math.round(progress * 100) : Math.round(progress)
    return `${pct}%`
  }
  if (typeof progress === "object" && !Array.isArray(progress)) {
    const obj = progress as Record<string, unknown>
    const completed = obj["completed"] ?? obj["done"] ?? obj["current"]
    const total = obj["total"]
    if (typeof completed === "number" && typeof total === "number") {
      return `${completed}/${total}`
    }
    if (typeof obj["percent"] === "number") {
      return `${Math.round(obj["percent"])}%`
    }
    if (typeof obj["message"] === "string" && obj["message"]) {
      return obj["message"]
    }
    return JSON.stringify(obj)
  }
  return String(progress)
}

export function formatTaskError(err: unknown): string | undefined {
  if (err === null || err === undefined) return undefined
  if (typeof err === "string") {
    const trimmed = err.trim()
    return trimmed || undefined
  }
  if (typeof err === "object" && !Array.isArray(err)) {
    const obj = err as Record<string, unknown>
    if (Object.keys(obj).length === 0) return undefined
    const code = typeof obj["code"] === "string"
      ? obj["code"]
      : typeof obj["error_code"] === "string"
        ? obj["error_code"]
        : undefined
    const msg = typeof obj["message"] === "string"
      ? obj["message"]
      : typeof obj["detail"] === "string"
        ? obj["detail"]
        : undefined
    if (code || msg) return [code, msg].filter(Boolean).join(": ")
  }
  if (Array.isArray(err) && err.length === 0) return undefined
  return JSON.stringify(err)
}

export interface WaitTaskOptions {
  pollIntervalMs?: number
  timeoutMs?: number
  maxRetries?: number
  retryBackoffBaseMs?: number
  onProgress?: (task: PersonaTask) => void
  sleep?: (ms: number) => Promise<void>
}

export function resolveWaitOptions(opts: {
  pollInterval?: string
  waitTimeout?: string
}): { pollIntervalMs: number; timeoutMs: number } {
  const pollIntervalSeconds = opts.pollInterval !== undefined
    ? parsePositiveNumber(opts.pollInterval, "--poll-interval")
    : DEFAULT_POLL_INTERVAL_SECONDS
  const timeoutSeconds = opts.waitTimeout !== undefined
    ? parsePositiveNumber(opts.waitTimeout, "--wait-timeout")
    : DEFAULT_WAIT_TIMEOUT_SECONDS
  return {
    pollIntervalMs: Math.round(pollIntervalSeconds * 1000),
    timeoutMs: Math.round(timeoutSeconds * 1000),
  }
}

export async function waitForPersonaTask(
  client: Pick<MizzenClient, "get">,
  taskId: string,
  options: WaitTaskOptions = {},
): Promise<PersonaTask> {
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_SECONDS * 1000
  const timeoutMs = options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_SECONDS * 1000
  const maxRetries = options.maxRetries ?? DEFAULT_POLL_MAX_RETRIES
  const retryBackoffBaseMs = options.retryBackoffBaseMs ?? DEFAULT_POLL_RETRY_BACKOFF_BASE_MS
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
  const deadline = Date.now() + timeoutMs
  let lastLine = ""
  let consecutiveTransientErrors = 0

  if (!options.onProgress) {
    process.stderr.write(`Waiting for persona task ${taskId}...\n`)
  }

  while (true) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      throw new Error(
        `Timed out waiting for persona task ${taskId} after ${Math.round(timeoutMs / 1000)}s. `
        + `Check status later: mizzen-cli persona task get ${taskId}`,
      )
    }

    let task: PersonaTask
    try {
      task = await client.get<PersonaTask>(
        `/personas/tasks/${encodeURIComponent(taskId)}`,
        undefined,
        Math.min(remaining, 60_000),
      )
      consecutiveTransientErrors = 0
    } catch (err) {
      if (err instanceof UpgradeRequiredError) throw err
      if (isTransientPollError(err)) {
        consecutiveTransientErrors += 1
        const leftForRetry = deadline - Date.now()
        if (consecutiveTransientErrors <= maxRetries && leftForRetry > 0) {
          const backoffMs = Math.min(retryBackoffBaseMs * (2 ** (consecutiveTransientErrors - 1)), leftForRetry)
          const waitLabel = backoffMs >= 1000 ? `${Math.round(backoffMs / 1000)}s` : `${backoffMs}ms`
          process.stderr.write(
            `Task ${taskId}: transient poll error (${formatPollErrorSummary(err)}); `
            + `retrying in ${waitLabel} (${consecutiveTransientErrors}/${maxRetries})...\n`,
          )
          await sleep(backoffMs)
          continue
        }
      }
      throw wrapPollFailure(err, taskId)
    }

    const progress = formatTaskProgress(task.progress)
    const parts = [
      `Task ${taskId}:`,
      task.status,
      task.stage ? `(${task.stage})` : undefined,
      progress !== "-" ? progress : undefined,
    ].filter(Boolean)
    const line = parts.join(" ")
    if (line !== lastLine) {
      lastLine = line
      if (options.onProgress) {
        options.onProgress(task)
      } else {
        process.stderr.write(`${line}\n`)
      }
    }

    const status = String(task.status).toLowerCase()
    if (TASK_SUCCESS_STATUSES.has(status)) {
      return task
    }
    if (TASK_FAILURE_STATUSES.has(status)) {
      const detail = formatTaskError(task.error)
      throw new Error(
        `Persona task ${taskId} ${task.status}${detail ? `: ${detail}` : ""}. `
        + `Inspect details: mizzen-cli persona task get ${taskId}`,
      )
    }

    const leftBeforeSleep = deadline - Date.now()
    if (leftBeforeSleep <= 0) {
      throw new Error(
        `Timed out waiting for persona task ${taskId} after ${Math.round(timeoutMs / 1000)}s. `
        + `Check status later: mizzen-cli persona task get ${taskId}`,
      )
    }
    await sleep(Math.min(pollIntervalMs, leftBeforeSleep))
  }
}

export function formatTimestamp(value: unknown): string {
  if (typeof value !== "string" || !value) return "-"
  return value.length >= 16 ? value.slice(0, 16).replace("T", " ") : value
}

export function truncate(value: unknown, maxLen = 60): string {
  if (value === null || value === undefined) return "-"
  const text = String(value).replace(/\s+/g, " ").trim()
  if (!text) return "-"
  if (text.length <= maxLen) return text
  return `${text.slice(0, Math.max(1, maxLen - 1))}…`
}

export function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

export function asList<T = Record<string, unknown>>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[]
  if (value && typeof value === "object") {
    const items = (value as Record<string, unknown>)["items"]
    if (Array.isArray(items)) return items as T[]
  }
  return []
}

export function formatSimpleValue(value: unknown): string {
  if (value === null || value === undefined) return "-"
  if (typeof value === "string") return value || "-"
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (Array.isArray(value)) {
    if (value.length === 0) return "-"
    if (value.every((v) => typeof v === "string" || typeof v === "number")) {
      return value.join(", ")
    }
    return `${value.length} item(s)`
  }
  return JSON.stringify(value)
}

export function printObjectSummary(obj: Record<string, unknown>, maxFields = 16): void {
  const pairs: Array<[string, string]> = []
  for (const [key, value] of Object.entries(obj)) {
    if (pairs.length >= maxFields) break
    if (value === undefined) continue
    pairs.push([key, formatSimpleValue(value)])
  }
  if (pairs.length > 0) {
    printKeyValue(pairs)
  }
}
