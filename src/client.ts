import { loadApiKey } from "./auth"
import { loadConfig } from "./config"
import { isNewer } from "./update-notifier"
import { UPDATE_COMMAND } from "./output"

/** Render FastAPI 422 field errors (`[{loc, msg}]`) as "a.b: msg; c: msg". */
function formatFieldErrors(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined
  const items = value.flatMap((item) => {
    if (typeof item !== "object" || item === null) return []
    const entry = item as Record<string, unknown>
    if (typeof entry["msg"] !== "string") return []
    const loc = Array.isArray(entry["loc"]) ? entry["loc"].filter((part) => part !== "body").join(".") : ""
    return [loc ? `${loc}: ${entry["msg"]}` : entry["msg"]]
  })
  return items.length > 0 ? items.join("; ") : undefined
}

export type QueryParamPrimitive = string | number | boolean
export type QueryParamValue = QueryParamPrimitive | readonly QueryParamPrimitive[] | undefined | null
export type QueryParams = Record<string, QueryParamValue>

export interface RequestOptions {
  params?: QueryParams
  timeoutMs?: number
}

export interface SseRequestOptions extends RequestOptions {
  idleTimeoutMs?: number
  onEvent?: (eventName: string, data: unknown, id?: string) => void
  resultEvent?: string
}

export interface BinaryResponse {
  contentType: string
  data: Uint8Array
  filename?: string
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly detail: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(detail)
    this.name = "ApiError"
  }

  get code(): string | undefined {
    const errorCode = this.details?.["error_code"]
    return typeof errorCode === "string" && errorCode ? errorCode : undefined
  }
}

export class UpgradeRequiredError extends Error {
  constructor(currentVersion: string, minVersion: string) {
    super(
      `CLI version ${currentVersion} is no longer supported. Minimum required: ${minVersion}\n` +
      `Run: ${UPDATE_COMMAND}`
    )
    this.name = "UpgradeRequiredError"
  }
}

let clientVersion = "0.0.0"

export function formatStructuredDetail(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  const detail = value as Record<string, unknown>
  const code = typeof detail["error_code"] === "string" && detail["error_code"] ? detail["error_code"] : undefined
  const message = typeof detail["message"] === "string" && detail["message"] ? detail["message"] : undefined
  const path = typeof detail["path"] === "string" && detail["path"] ? detail["path"] : undefined
  if (!code && !message) return undefined
  return [code, message === code ? undefined : message, path ? `at ${path}` : undefined].filter(Boolean).join(": ")
}

export function setClientVersion(version: string): void {
  clientVersion = version
}

/** Map transport failures (timeout, DNS, refused connection) to ApiError(0); pass API errors through. */
function toApiError(error: unknown, timeoutMs: number): Error {
  if (error instanceof ApiError || error instanceof UpgradeRequiredError) return error
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return new ApiError(0, `Request timed out after ${timeoutMs / 1000}s`)
  }
  if (error instanceof TypeError) {
    return new ApiError(0, `Network error: ${error.message}. Is the API server running?`)
  }
  return new ApiError(0, `Unexpected error: ${String(error)}`)
}

function sanitizeFilename(raw: string): string | undefined {
  const trimmed = raw.trim().replace(/^["']|["']$/g, "")
  if (!trimmed) return undefined
  const base = trimmed.split(/[\\/]/).pop()?.trim()
  if (!base || base === "." || base === "..") return undefined
  return base
}

export function parseContentDispositionFilename(header: string | null): string | undefined {
  if (!header) return undefined
  const starMatch = header.match(/filename\*\s*=\s*(?:[^']*'[^']*')?([^;\r\n]+)/i)
  if (starMatch?.[1]) {
    const raw = starMatch[1].trim().replace(/^["']|["']$/g, "")
    try {
      return sanitizeFilename(decodeURIComponent(raw))
    } catch {
      return sanitizeFilename(raw)
    }
  }
  const plainMatch = header.match(/filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\r\n]+))/i)
  const captured = plainMatch?.[1] ?? plainMatch?.[2]
  if (!captured) return undefined
  return sanitizeFilename(captured.replace(/\\(.)/g, "$1"))
}

export interface ParsedSseEvent {
  event: string
  data: unknown
  id?: string
}

export class SseParser {
  private buffer = ""
  private eventName = "message"
  private dataLines: string[] = []
  private eventId: string | undefined = undefined

  private dispatch(onDispatch: (event: ParsedSseEvent) => void): void {
    const event = this.eventName
    const id = this.eventId
    const hasData = this.dataLines.length > 0
    const rawData = hasData ? this.dataLines.join("\n") : ""

    this.eventName = "message"
    this.dataLines = []
    this.eventId = undefined

    if (!hasData) return

    let parsed: unknown = rawData
    try {
      parsed = JSON.parse(rawData)
    } catch {
      // Keep non-JSON payloads as raw strings
    }

    onDispatch({
      event,
      data: parsed,
      ...(id !== undefined ? { id } : {}),
    })
  }

  private processLine(line: string, onDispatch: (event: ParsedSseEvent) => void): void {
    if (line === "") {
      this.dispatch(onDispatch)
      return
    }
    if (line.startsWith(":")) {
      return
    }
    const colon = line.indexOf(":")
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? "" : line.slice(colon + 1)
    if (value.startsWith(" ")) value = value.slice(1)

    if (field === "event") {
      this.eventName = value || "message"
    } else if (field === "data") {
      this.dataLines.push(value)
    } else if (field === "id" && !value.includes("\0")) {
      this.eventId = value
    }
  }

  feed(chunk: string, onDispatch: (event: ParsedSseEvent) => void): void {
    this.buffer += chunk
    while (this.buffer.length > 0) {
      const cr = this.buffer.indexOf("\r")
      const lf = this.buffer.indexOf("\n")
      let idx = -1
      if (cr !== -1 && lf !== -1) idx = Math.min(cr, lf)
      else idx = cr !== -1 ? cr : lf
      if (idx === -1) break

      if (this.buffer[idx] === "\r") {
        // Hold back a trailing CR because the matching LF may arrive in the next chunk.
        if (idx === this.buffer.length - 1) break
        const line = this.buffer.slice(0, idx)
        this.buffer = this.buffer[idx + 1] === "\n" ? this.buffer.slice(idx + 2) : this.buffer.slice(idx + 1)
        this.processLine(line, onDispatch)
      } else {
        const line = this.buffer.slice(0, idx)
        this.buffer = this.buffer.slice(idx + 1)
        this.processLine(line, onDispatch)
      }
    }
  }

  end(onDispatch: (event: ParsedSseEvent) => void): void {
    if (this.buffer === "\r") {
      this.buffer = ""
      this.processLine("", onDispatch)
    }
  }
}

/** The persona stream emits `event: error` with `{status, detail}`; detail is a string or an error_code dict. */
function buildSseError(data: unknown): ApiError {
  const obj = typeof data === "object" && data !== null && !Array.isArray(data) ? data as Record<string, unknown> : {}
  const status = typeof obj["status"] === "number" ? obj["status"] : 500
  const detail = obj["detail"]
  if (typeof detail === "string" && detail) return new ApiError(status, detail)
  if (typeof detail === "object" && detail !== null && !Array.isArray(detail)) {
    // The stream bypasses the HTTP error envelope, so apply its rule here: error_code falls back to code.
    const raw = detail as Record<string, unknown>
    const details = raw["error_code"] || typeof raw["code"] !== "string" ? raw : { ...raw, error_code: raw["code"] }
    return new ApiError(status, formatStructuredDetail(details) ?? JSON.stringify(details), details)
  }
  return new ApiError(status, typeof data === "string" && data ? data : JSON.stringify(data))
}

const API_PATH_PREFIX = "/open/v1"
const DEFAULT_SSE_IDLE_TIMEOUT_MS = 120_000

export class MizzenClient {
  private readonly baseUrl: string
  private readonly timeout: number

  constructor() {
    const config = loadConfig()
    // Strip trailing slash and any /open/vN suffix from legacy configs
    this.baseUrl = config.api.base_url.replace(/\/+$/, "").replace(/\/open\/v\d+$/, "")
    this.timeout = config.api.timeout * 1000
  }

  private requireApiKey(): string {
    const apiKey = loadApiKey()
    if (!apiKey) {
      // handleError appends the `auth set-key` hint to every 401.
      throw new ApiError(401, "No API key configured.")
    }
    return apiKey
  }

  private getHeaders(apiKey: string, extra?: Record<string, string>): Record<string, string> {
    return {
      "Content-Type": "application/json",
      "X-Client-Type": "cli",
      "X-Client-Version": clientVersion,
      "Authorization": `Bearer ${apiKey}`,
      ...extra,
    }
  }

  private buildUrl(path: string, params?: QueryParams): string {
    const cleanPath = path.startsWith("/") ? path : `/${path}`
    const url = new URL(`${this.baseUrl}${API_PATH_PREFIX}${cleanPath}`)

    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null) continue
        if (Array.isArray(value)) {
          for (const item of value) {
            url.searchParams.append(key, String(item))
          }
        } else {
          url.searchParams.set(key, String(value))
        }
      }
    }

    return url.toString()
  }

  private checkMinVersion(response: Response): void {
    const minVersion = response.headers.get("X-Min-CLI-Version")
    if (minVersion && isNewer(minVersion, clientVersion)) {
      throw new UpgradeRequiredError(clientVersion, minVersion)
    }
  }

  /**
   * Backend errors use the envelope `{error: {code, error_code, message, details?, ...}}`; 422 field
   * errors are listed under `error.details`. Responses that bypass the handler (Starlette routing 404/405,
   * middleware such as 413/429) send `{detail: "..."}`; proxies may send plain text.
   */
  private async parseErrorResponse(response: Response): Promise<ApiError> {
    const text = await response.text()
    let body: unknown
    try {
      body = JSON.parse(text)
    } catch {
      return new ApiError(response.status, text.trim() || response.statusText)
    }
    const obj = typeof body === "object" && body !== null ? body as Record<string, unknown> : {}
    const envelope = obj["error"]
    if (typeof envelope === "object" && envelope !== null && !Array.isArray(envelope)) {
      const details = envelope as Record<string, unknown>
      const fieldErrors = formatFieldErrors(details["details"])
      const detail = formatStructuredDetail(details) ?? response.statusText
      return new ApiError(response.status, fieldErrors ? `${detail} (${fieldErrors})` : detail, details)
    }
    return new ApiError(response.status, typeof obj["detail"] === "string" ? obj["detail"] : response.statusText)
  }

  private async handleResponse<T>(response: Response): Promise<T> {
    this.checkMinVersion(response)

    if (!response.ok) {
      throw await this.parseErrorResponse(response)
    }

    if (response.status === 204 || response.headers.get("content-length") === "0") {
      return {} as T
    }

    const text = await response.text()
    if (!text) return {} as T

    return JSON.parse(text) as T
  }

  private async request<T>(
    method: string,
    path: string,
    options: { params?: QueryParams; body?: unknown; timeoutMs?: number } = {}
  ): Promise<T> {
    const { params, body, timeoutMs } = options

    const apiKey = this.requireApiKey()
    const url = this.buildUrl(path, params)
    const headers = this.getHeaders(apiKey)

    const effectiveTimeout = timeoutMs ?? this.timeout
    const fetchOptions: RequestInit = {
      method,
      headers,
      signal: AbortSignal.timeout(effectiveTimeout),
    }

    if (body !== undefined) {
      fetchOptions.body = JSON.stringify(body)
    }

    try {
      const response = await fetch(url, fetchOptions)
      return await this.handleResponse<T>(response)
    } catch (error) {
      throw toApiError(error, effectiveTimeout)
    }
  }

  async get<T>(path: string, params?: QueryParams, timeoutMs?: number): Promise<T> {
    return this.request<T>("GET", path, { params, timeoutMs })
  }

  async post<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return this.request<T>("POST", path, { body, ...options })
  }

  async put<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return this.request<T>("PUT", path, { body, ...options })
  }

  async patch<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return this.request<T>("PATCH", path, { body, ...options })
  }

  async delete<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.request<T>("DELETE", path, options)
  }

  async getBinary(path: string, options: RequestOptions = {}): Promise<BinaryResponse> {
    const url = this.buildUrl(path, options.params)
    const headers = this.getHeaders(this.requireApiKey(), { Accept: "*/*" })
    const effectiveTimeout = options.timeoutMs ?? this.timeout

    try {
      const response = await fetch(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(effectiveTimeout),
      })
      this.checkMinVersion(response)
      if (!response.ok) {
        throw await this.parseErrorResponse(response)
      }
      const data = new Uint8Array(await response.arrayBuffer())
      const contentType = response.headers.get("content-type") ?? "application/octet-stream"
      const filename = parseContentDispositionFilename(response.headers.get("content-disposition"))
      return {
        contentType,
        data,
        ...(filename ? { filename } : {}),
      }
    } catch (error) {
      throw toApiError(error, effectiveTimeout)
    }
  }

  async postSse<T>(path: string, body?: unknown, options: SseRequestOptions = {}): Promise<T> {
    const apiKey = this.requireApiKey()
    const url = this.buildUrl(path, options.params)
    const headers = this.getHeaders(apiKey, { Accept: "text/event-stream" })
    const idleTimeout = options.idleTimeoutMs ?? options.timeoutMs ?? DEFAULT_SSE_IDLE_TIMEOUT_MS
    const resultEvent = options.resultEvent ?? "turn"

    const controller = new AbortController()
    let idleTimedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
    }
    const resetTimer = () => {
      clearTimer()
      timer = setTimeout(() => {
        idleTimedOut = true
        controller.abort()
      }, idleTimeout)
    }

    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    let readerDone = false

    try {
      resetTimer()
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      })

      this.checkMinVersion(response)
      if (!response.ok) {
        throw await this.parseErrorResponse(response)
      }
      if (!response.body) {
        throw new ApiError(0, "SSE response body is empty")
      }

      reader = response.body.getReader()
      const decoder = new TextDecoder("utf-8")
      const parser = new SseParser()
      let result: T | undefined
      let hasResult = false

      const handleEvent = (evt: ParsedSseEvent) => {
        options.onEvent?.(evt.event, evt.data, evt.id)
        if (evt.event === "error") {
          throw buildSseError(evt.data)
        }
        if (evt.event === resultEvent) {
          result = evt.data as T
          hasResult = true
        }
      }

      while (true) {
        resetTimer()
        const { value, done } = await reader.read()
        if (done) {
          readerDone = true
          break
        }
        if (value && value.length > 0) {
          parser.feed(decoder.decode(value, { stream: true }), handleEvent)
        }
      }

      const tail = decoder.decode()
      if (tail) parser.feed(tail, handleEvent)
      parser.end(handleEvent)

      if (!hasResult) {
        throw new ApiError(0, `SSE stream closed unexpectedly before receiving '${resultEvent}' event`)
      }

      return result as T
    } catch (error) {
      if (idleTimedOut) {
        throw new ApiError(0, `SSE stream timed out after ${idleTimeout / 1000}s of inactivity`)
      }
      throw toApiError(error, idleTimeout)
    } finally {
      clearTimer()
      if (reader) {
        if (!readerDone) {
          await reader.cancel().catch(() => {})
        }
        try {
          reader.releaseLock()
        } catch {
          // Reader already released
        }
      }
    }
  }
}

let clientInstance: MizzenClient | null = null

export function getClient(): MizzenClient {
  if (!clientInstance) {
    clientInstance = new MizzenClient()
  }
  return clientInstance
}
