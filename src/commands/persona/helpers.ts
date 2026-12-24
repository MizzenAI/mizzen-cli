import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { ApiError, UpgradeRequiredError, type MizzenClient } from "../../client"
import { printKeyValue } from "../../output"
import type {
  BuildBrief,
  PersonaTask,
} from "./types"

export const DEFAULT_POLL_INTERVAL_SECONDS = 2
export const DEFAULT_WAIT_TIMEOUT_SECONDS = 600

const TASK_SUCCESS_STATUSES = new Set(["succeeded", "completed", "awaiting_confirmation"])
const TASK_FAILURE_STATUSES = new Set(["failed", "cancelled", "canceled"])
const TRANSIENT_POLL_STATUSES = new Set([0, 429, 502, 503, 504])
const DEFAULT_POLL_MAX_RETRIES = 4
const DEFAULT_POLL_RETRY_BACKOFF_BASE_MS = 1_000

function isTransientPollError(err: unknown): boolean {
  return err instanceof ApiError && TRANSIENT_POLL_STATUSES.has(err.status)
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
  sleep?: (ms: number) => Promise<void>
}

export async function waitForPersonaTask(
  client: Pick<MizzenClient, "get">,
  taskId: string,
  options: WaitTaskOptions = {},
): Promise<PersonaTask> {
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_SECONDS * 1000
  const timeoutMs = options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_SECONDS * 1000
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
  const deadline = Date.now() + timeoutMs
  let lastLine = ""
  let consecutiveTransientErrors = 0

  process.stderr.write(`Waiting for persona task ${taskId}...\n`)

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
        if (consecutiveTransientErrors <= DEFAULT_POLL_MAX_RETRIES && leftForRetry > 0) {
          const backoffMs = Math.min(DEFAULT_POLL_RETRY_BACKOFF_BASE_MS * (2 ** (consecutiveTransientErrors - 1)), leftForRetry)
          const waitLabel = backoffMs >= 1000 ? `${Math.round(backoffMs / 1000)}s` : `${backoffMs}ms`
          process.stderr.write(
            `Task ${taskId}: transient poll error (${formatPollErrorSummary(err)}); `
            + `retrying in ${waitLabel} (${consecutiveTransientErrors}/${DEFAULT_POLL_MAX_RETRIES})...\n`,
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
      process.stderr.write(`${line}\n`)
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
    if (leftBeforeSleep > 0) await sleep(Math.min(pollIntervalMs, leftBeforeSleep))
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

export function requireList<T>(value: T[]): T[] {
  if (!Array.isArray(value)) throw new Error("Expected a list in the Persona API response")
  return value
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

export function printObjectSummary(obj: object, maxFields = 16): void {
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
