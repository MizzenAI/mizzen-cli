import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import {
  ApiError,
  formatStructuredDetail,
  MizzenClient,
  parseContentDispositionFilename,
  setClientVersion,
  SseParser,
  UpgradeRequiredError,
} from "./client"
import { formatPersonaErrorDetail, personaErrorHint } from "./errors"
import * as config from "./config"
import * as auth from "./auth"
import { ConfigSchema } from "./types/config"
describe("formatStructuredDetail", () => {
  test("renders option identity errors with their code and path", () => {
    expect(formatStructuredDetail({
      error_code: "INVALID_OPTION_ID",
      message: "New study guide options require UUID ids",
      path: "aiMetaInfo.studyGuideState.sections[0].items[0].options[1].id",
    })).toBe(
      "INVALID_OPTION_ID: New study guide options require UUID ids: at aiMetaInfo.studyGuideState.sections[0].items[0].options[1].id",
    )
  })

  test("prefers error_code over numeric HTTP status code", () => {
    expect(formatStructuredDetail({
      code: 400,
      type: "http_error",
      error_code: "RANKING_NEEDS_TWO_OPTIONS",
      message: "Q3: Add at least two options to rank.",
      path: "options",
    })).toBe(
      "RANKING_NEEDS_TWO_OPTIONS: Q3: Add at least two options to rank.: at options",
    )
  })

  test("does not prepend numeric HTTP status when error_code is absent", () => {
    expect(formatStructuredDetail({
      code: 404,
      type: "http_error",
      message: "Interview not found",
    })).toBe("Interview not found")
  })
})


afterEach(() => mock.restore())

async function requestError(body: unknown, status: number, init?: { text?: string }): Promise<ApiError> {
  spyOn(config, "loadConfig").mockReturnValue(ConfigSchema.parse({}))
  spyOn(auth, "loadApiKey").mockReturnValue("test-key")
  spyOn(globalThis, "fetch").mockResolvedValue(
    init?.text !== undefined ? new Response(init.text, { status }) : Response.json(body, { status }),
  )
  const error = await new MizzenClient().post("/interviews/study/publish").catch((err: unknown) => err)
  expect(error).toBeInstanceOf(ApiError)
  return error as ApiError
}

test("renders 422 field errors from error.details", async () => {
  const error = await requestError({
    error: {
      code: 422, type: "validation_error", error_code: "VALIDATION_ERROR", message: "Request validation failed",
      details: [{ type: "missing", loc: ["body", "title"], msg: "Field required" }, { loc: ["query", "page"], msg: "Input should be > 0" }],
    },
  }, 422)
  expect(error.code).toBe("VALIDATION_ERROR")
  expect(error.detail).toBe("VALIDATION_ERROR: Request validation failed (title: Field required; query.page: Input should be > 0)")
})

test("keeps Starlette routing errors and non-JSON bodies readable", async () => {
  expect((await requestError({ detail: "Not Found" }, 404)).detail).toBe("Not Found")
  mock.restore()
  expect((await requestError(undefined, 502, { text: "Bad Gateway from proxy\n" })).detail).toBe("Bad Gateway from proxy")
})

test("extracts error_code and structured detail from backend-api http_exception_handler envelope", async () => {
  spyOn(config, "loadConfig").mockReturnValue(ConfigSchema.parse({}))
  spyOn(auth, "loadApiKey").mockReturnValue("test-key")
  const details = {
    code: 409,
    type: "http_error",
    error_code: "TRANSLATIONS_IN_PROGRESS",
    message: "Translation is still running. Retry publishing after completion.",
    languages: { en: { status: "running", done: 1, total: 3, failed_count: 0 } },
  }
  spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ error: details }, { status: 409 }))
  try {
    await new MizzenClient().post("/interviews/study/publish")
    throw new Error("Expected ApiError")
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(409)
    expect((error as ApiError).code).toBe("TRANSLATIONS_IN_PROGRESS")
    expect((error as ApiError).detail).toBe(
      "TRANSLATIONS_IN_PROGRESS: Translation is still running. Retry publishing after completion.",
    )
    expect((error as ApiError).details).toEqual(details)
  }
})

function sseStreamFromChunks(chunks: Array<string | Uint8Array>, delayMs = 0): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunks) {
        if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs))
        controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk)
      }
      controller.close()
    },
  })
}

describe("MizzenClient query params, SSE, and binary responses", () => {
  test("serializes repeated query parameters and supports post params + timeout", async () => {
    spyOn(config, "loadConfig").mockReturnValue(ConfigSchema.parse({}))
    spyOn(auth, "loadApiKey").mockReturnValue("test-key")
    let capturedUrl = ""
    let capturedSignal: AbortSignal | null | undefined
    spyOn(globalThis, "fetch").mockImplementation((async (url: URL | RequestInfo, init?: RequestInit) => {
      capturedUrl = String(url)
      capturedSignal = init?.signal
      return Response.json({ items: [] })
    }) as typeof fetch)

    await new MizzenClient().get("/personas", { sample_ids: ["s1", "s2"], limit: 10 })
    expect(capturedUrl).toBe("https://api.mizzen.top/open/v1/personas?sample_ids=s1&sample_ids=s2&limit=10")

    await new MizzenClient().post("/personas/grouping/explore", { sample_ids: ["s1", "s2"] }, { params: { fast: true }, timeoutMs: 180_000 })
    expect(capturedUrl).toBe("https://api.mizzen.top/open/v1/personas/grouping/explore?fast=true")
    expect(capturedSignal).toBeDefined()
  })

  test("postSse parses normal stream, ignores keepalives, handles CRLF + split chunks + UTF-8", async () => {
    spyOn(config, "loadConfig").mockReturnValue(ConfigSchema.parse({}))
    spyOn(auth, "loadApiKey").mockReturnValue("test-key")
    setClientVersion("0.2.1")

    const utf8Turn = new TextEncoder().encode('id: 42\r\nevent: turn\r\ndata: {"id":"t1",\r\ndata: "answer":"你好世界"}\r\n\r\n')
    const splitAt = utf8Turn.indexOf(0xe4) + 1 // Split right inside 3-byte UTF-8 sequence for "你"

    const stream = sseStreamFromChunks([
      "event: started\r\ndata: {\"request_id\":\"r1\"}\r",
      "\n\r\n: keepalive\n",
      "event: progress\ndata: {\"stage\":\"thinking\"}\n\n",
      utf8Turn.slice(0, splitAt),
      utf8Turn.slice(splitAt),
    ])

    spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
    )

    const seen: Array<{ event: string; data: unknown; id?: string }> = []
    const result = await new MizzenClient().postSse<{ id: string; answer: string }>(
      "/personas/sessions/s1/turns",
      { request_id: "r1", question: "hi" },
      {
        params: { stream: true },
        onEvent: (event, data, id) => seen.push({ event, data, ...(id ? { id } : {}) }),
      },
    )

    expect(result).toEqual({ id: "t1", answer: "你好世界" })
    expect(seen).toEqual([
      { event: "started", data: { request_id: "r1" } },
      { event: "progress", data: { stage: "thinking" } },
      { event: "turn", data: { id: "t1", answer: "你好世界" }, id: "42" },
    ])
  })

  test("postSse converts error event to ApiError with status and details", async () => {
    spyOn(config, "loadConfig").mockReturnValue(ConfigSchema.parse({}))
    spyOn(auth, "loadApiKey").mockReturnValue("test-key")
    const stream = sseStreamFromChunks([
      "event: started\ndata: {}\n\n",
      'event: error\ndata: {"status":402,"detail":{"error_code":"insufficient_credits","message":"Not enough credits"}}\n\n',
    ])
    spyOn(globalThis, "fetch").mockResolvedValue(new Response(stream, { status: 200 }))

    try {
      await new MizzenClient().postSse("/personas/sessions/s1/turns", { request_id: "r1", question: "hi" })
      throw new Error("Expected ApiError")
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError)
      const apiErr = err as ApiError
      expect(apiErr.status).toBe(402)
      expect(apiErr.code).toBe("insufficient_credits")
      expect(apiErr.detail).toContain("Not enough credits")
    }
  })

  test("postSse maps a raw `code` in the stream error detail to error_code", async () => {
    spyOn(config, "loadConfig").mockReturnValue(ConfigSchema.parse({}))
    spyOn(auth, "loadApiKey").mockReturnValue("test-key")
    const stream = sseStreamFromChunks([
      'event: error\ndata: {"status":409,"detail":{"code":"persona_turn_in_progress","message":"Turn already running"}}\n\n',
    ])
    spyOn(globalThis, "fetch").mockResolvedValue(new Response(stream, { status: 200 }))

    try {
      await new MizzenClient().postSse("/personas/sessions/s1/turns", { request_id: "r1", question: "hi" })
      throw new Error("Expected ApiError")
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError)
      const apiErr = err as ApiError
      expect(apiErr.status).toBe(409)
      expect(apiErr.code).toBe("persona_turn_in_progress")
      expect(apiErr.detail).toBe("persona_turn_in_progress: Turn already running")
    }
  })

  test("postSse throws ApiError when stream closes before receiving turn event", async () => {
    spyOn(config, "loadConfig").mockReturnValue(ConfigSchema.parse({}))
    spyOn(auth, "loadApiKey").mockReturnValue("test-key")
    const stream = sseStreamFromChunks([
      "event: started\ndata: {}\n\n",
      "event: progress\ndata: {\"stage\":\"running\"}\n\n",
    ])
    spyOn(globalThis, "fetch").mockResolvedValue(new Response(stream, { status: 200 }))

    await expect(
      new MizzenClient().postSse("/personas/sessions/s1/turns", { request_id: "r1", question: "hi" }),
    ).rejects.toThrow("closed unexpectedly")
  })

  test("postSse enforces X-Min-CLI-Version header", async () => {
    spyOn(config, "loadConfig").mockReturnValue(ConfigSchema.parse({}))
    spyOn(auth, "loadApiKey").mockReturnValue("test-key")
    setClientVersion("0.2.1")
    const stream = sseStreamFromChunks(['event: turn\ndata: {"id":"t1"}\n\n'])
    spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(stream, { status: 200, headers: { "X-Min-CLI-Version": "9.0.0" } }),
    )

    await expect(
      new MizzenClient().postSse("/personas/sessions/s1/turns", {}),
    ).rejects.toBeInstanceOf(UpgradeRequiredError)
  })

  test("postSse times out when idle beyond idleTimeoutMs", async () => {
    spyOn(config, "loadConfig").mockReturnValue(ConfigSchema.parse({}))
    spyOn(auth, "loadApiKey").mockReturnValue("test-key")
    spyOn(globalThis, "fetch").mockImplementation(((_url: URL | RequestInfo, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"))
        })
      })
    }) as typeof fetch)

    await expect(
      new MizzenClient().postSse("/personas/sessions/s1/turns", {}, { idleTimeoutMs: 25 }),
    ).rejects.toThrow("timed out")
  })

  test("postSse resets idle timer on keepalive chunks", async () => {
    spyOn(config, "loadConfig").mockReturnValue(ConfigSchema.parse({}))
    spyOn(auth, "loadApiKey").mockReturnValue("test-key")
    const stream = sseStreamFromChunks(
      [
        ": keepalive\n",
        ": keepalive\n",
        ": keepalive\n",
        'event: turn\ndata: {"id":"t-keep"}\n\n',
      ],
      20,
    )
    spyOn(globalThis, "fetch").mockResolvedValue(new Response(stream, { status: 200 }))

    const result = await new MizzenClient().postSse<{ id: string }>(
      "/personas/sessions/s1/turns",
      {},
      { idleTimeoutMs: 60 },
    )
    expect(result).toEqual({ id: "t-keep" })
  })

  test("SseParser ignores comment-only blocks and preserves raw string data", () => {
    const parser = new SseParser()
    const events: Array<{ event: string; data: unknown }> = []
    parser.feed(": keepalive\n\nevent: progress\ndata: plain text\n\n", (evt) => events.push(evt))
    expect(events).toEqual([{ event: "progress", data: "plain text" }])
  })

  test("getBinary returns bytes, contentType, and sanitized filename", async () => {
    spyOn(config, "loadConfig").mockReturnValue(ConfigSchema.parse({}))
    spyOn(auth, "loadApiKey").mockReturnValue("test-key")
    setClientVersion("0.2.1")
    const bytes = new Uint8Array([137, 80, 78, 71])
    spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(bytes, {
        status: 200,
        headers: {
          "Content-Type": "image/png",
          "Content-Disposition": "attachment; filename*=UTF-8''%E6%B5%8B%E8%AF%95%20chart.png",
        },
      }),
    )

    const res = await new MizzenClient().getBinary("/personas/research/t1/materials/0")
    expect(res.contentType).toBe("image/png")
    expect(res.filename).toBe("测试 chart.png")
    expect(Array.from(res.data)).toEqual([137, 80, 78, 71])
    expect(parseContentDispositionFilename('attachment; filename="../../evil.pdf"')).toBe("evil.pdf")
  })
})

describe("personaErrorHint and formatPersonaErrorDetail", () => {
  test("returns actionable hints for all backend persona, scope, readonly, video, and credit errors", () => {
    expect(personaErrorHint(new ApiError(404, "disabled", { error_code: "persona_not_enabled" }))).toContain("not enabled")
    expect(personaErrorHint(new ApiError(403, "readonly", { error_code: "READONLY_MODE" }))).toContain("read-only")
    expect(personaErrorHint(new ApiError(403, "readonly", { error_code: "company_readonly" }))).toContain("read-only")
    expect(personaErrorHint(new ApiError(403, "scope", { error_code: "api_scope_missing" }))).toContain("permission scope")
    expect(personaErrorHint(new ApiError(409, "unavailable", { error_code: "persona_not_available" }))).toContain("persona list")
    expect(personaErrorHint(new ApiError(409, "disabled", { error_code: "persona_disabled" }))).toContain("disabled")
    expect(personaErrorHint(new ApiError(409, "deleted", { error_code: "persona_deleted" }))).toContain("deleted")
    expect(personaErrorHint(new ApiError(404, "missing", { error_code: "persona_not_found" }))).toContain("persona list")
    expect(personaErrorHint(new ApiError(409, "active", { error_code: "persona_has_active_task" }))).toContain("persona task list")
    expect(personaErrorHint(new ApiError(409, "busy", { error_code: "persona_turn_in_progress" }))).toContain("already in progress")
    expect(personaErrorHint(new ApiError(422, "video", { error_code: "persona_attachment_video_unsupported" }))).toContain("Video attachments")
    expect(personaErrorHint(new ApiError(422, "video", { error_code: "persona_attachment_video_limit" }))).toContain("Too many video")
    expect(personaErrorHint(new ApiError(422, "video", { error_code: "persona_attachment_video_too_large" }))).toContain("size or duration")
    expect(personaErrorHint(new ApiError(402, "insufficient"))).toContain("mizzen-cli credits")
    expect(personaErrorHint(new ApiError(404, "not found", { error_code: "not_found" }))).toBeUndefined()
  })

  test("replaces raw Python dict repr on Persona errors without altering non-Persona errors", () => {
    const disabled = new ApiError(409, "persona_disabled: {'error_code': 'persona_disabled'}", {
      code: 409,
      error_code: "persona_disabled",
      message: "{'error_code': 'persona_disabled'}",
    })
    expect(formatPersonaErrorDetail(disabled)).toBe("persona_disabled: Persona is disabled")

    const notFound = new ApiError(404, "persona_not_found: {'error_code': 'persona_not_found'}", {
      code: 404,
      error_code: "persona_not_found",
      message: "{'error_code': 'persona_not_found'}",
    })
    expect(formatPersonaErrorDetail(notFound)).toBe("persona_not_found: Persona not found")

    const credits = new ApiError(402, "INSUFFICIENT_CREDITS: {'error_code': 'INSUFFICIENT_CREDITS'}", {
      code: 402,
      error_code: "INSUFFICIENT_CREDITS",
      message: "{'error_code': 'INSUFFICIENT_CREDITS'}",
      message_en: "Insufficient credits: available 0, required 5",
    })
    expect(formatPersonaErrorDetail(credits)).toBe("INSUFFICIENT_CREDITS: Insufficient credits: available 0, required 5")

    const nonPersona = new ApiError(404, "INTERVIEW_NOT_FOUND: {'error_code': 'INTERVIEW_NOT_FOUND'}", {
      code: 404,
      error_code: "INTERVIEW_NOT_FOUND",
      message: "{'error_code': 'INTERVIEW_NOT_FOUND'}",
    })
    expect(formatPersonaErrorDetail(nonPersona)).toBe("INTERVIEW_NOT_FOUND: {'error_code': 'INTERVIEW_NOT_FOUND'}")
  })
})
