import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { Command } from "commander"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as auth from "../../auth"
import * as config from "../../config"
import { ApiError, MizzenClient } from "../../client"
import { ConfigSchema } from "../../types/config"
import { registerPersonaCommand } from "./index"
import { formatSessionParticipantsCompact, resolveChatAskQuestion } from "./chat"
import {
  buildBriefObject,
  formatTaskError,
  parseNonNegativeInt,
  parsePositiveInt,
  personaAction,
  readJsonInput,
  resolveIdempotencyKey,
  resolveRequestId,
  waitForPersonaTask,
} from "./helpers"
import {
  MAX_PERSONA_ATTACHMENT_BYTES,
  PERSONA_ATTACHMENT_MEDIA_TYPES,
  resolvePersonaAttachmentMediaType,
  uploadPersonaAttachments,
  validatePersonaAttachmentFile,
} from "./attachments"

type Call = {
  method: string
  url: string
  body: unknown
  headers: Record<string, string>
}

type MockReply =
  | { kind?: "json"; status?: number; body: unknown; headers?: Record<string, string> }
  | { kind: "text"; status?: number; text: string; statusText?: string; headers?: Record<string, string> }
  | { kind: "throw"; error: Error }
  | { kind: "sse"; status?: number; chunks: string[]; headers?: Record<string, string> }
  | { kind: "binary"; status?: number; data: Uint8Array; contentType: string; headers?: Record<string, string> }

let calls: Call[]
let replies: MockReply[]
let stdout: string
let stderr: string
let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mizzen-persona-"))
  calls = []
  replies = []
  stdout = ""
  stderr = ""
  spyOn(config, "loadConfig").mockReturnValue(ConfigSchema.parse({}))
  spyOn(auth, "loadApiKey").mockReturnValue("test-key")
  spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
    stderr += String(chunk)
    return true
  })
  spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
    stdout += String(chunk)
    return true
  })
  spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit:${code}`)
  })
  spyOn(globalThis, "fetch").mockImplementation((async (url: URL | RequestInfo, options?: RequestInit) => {
    const headers = Object.fromEntries(new Headers(options?.headers))
    const raw = options?.body
    let parsedBody: unknown = raw
    if (typeof raw === "string") {
      try {
        parsedBody = JSON.parse(raw)
      } catch {
        parsedBody = raw
      }
    }
    calls.push({
      method: options?.method ?? "GET",
      url: String(url),
      body: parsedBody,
      headers,
    })

    const next = replies.shift()
    if (!next) throw new Error(`Unexpected request: ${options?.method ?? "GET"} ${String(url)}`)

    if (next.kind === "throw") throw next.error
    const status = next.status ?? 200
    const init = { status, headers: next.headers }
    if (next.kind === "text") return new Response(next.text, { ...init, statusText: next.statusText })

    if (next.kind === "sse") {
      const encoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of next.chunks) controller.enqueue(encoder.encode(chunk))
          controller.close()
        },
      })
      return new Response(stream, {
        status,
        headers: { "Content-Type": "text/event-stream", ...next.headers },
      })
    }

    if (next.kind === "binary") {
      return new Response(Buffer.from(next.data), {
        status,
        headers: { "Content-Type": next.contentType, ...next.headers },
      })
    }

    return status === 204 ? new Response(null, init) : Response.json(next.body, init)
  }) as typeof fetch)
})

afterEach(() => {
  mock.restore()
  rmSync(dir, { recursive: true, force: true })
})

async function run(...args: string[]): Promise<void> {
  const program = new Command()
  registerPersonaCommand(program)
  await program.parseAsync(["persona", ...args], { from: "user" })
}

function runFresh(...args: string[]): Promise<void> {
  stdout = ""
  return run(...args)
}

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe("persona action errors", () => {
  for (const [kind, fail] of [
    ["synchronous throw", () => { throw new Error("failed") }],
    ["asynchronous rejection", () => Promise.reject(new Error("failed"))],
  ] as const) {
    test(kind + " reports once and exits without data", async () => {
      await expect(personaAction(fail)()).rejects.toThrow("exit:1")
      expect(process.exit).toHaveBeenCalledTimes(1)
      expect(stderr.trim().split("\n")).toHaveLength(1)
      expect(stderr).toContain("failed")
      expect(stdout).toBe("")
    })
  }

  for (const [status, error_code, hint] of [
    [401, "unauthorized", "mizzen-cli auth set-key"],
    [403, "api_scope_missing", "required permission scope"],
    [409, "persona_has_active_task", "persona task list"],
  ] as const) {
    test(`HTTP ${status} keeps diagnostics on stderr under --json`, async () => {
      replies.push({ status, body: { error: { code: status, error_code, message: "Denied" } } })
      await expect(run("get", "p", "--json")).rejects.toThrow("exit:1")
      expect(stderr).toContain("Denied")
      expect(stderr).toContain(hint)
      expect(stdout).toBe("")
      expect(calls).toHaveLength(1)
    })
  }

  test("upgrade requirements terminate polling without retries or partial JSON", async () => {
    replies.push(accepted, { headers: { "X-Min-CLI-Version": "99.0.0" }, body: done })
    await expect(run("grouping", "start", "--input", JSON.stringify(snapshot), "--wait", "--json")).rejects.toThrow("exit:1")
    expect(stderr).toContain("Minimum required: 99.0.0")
    expect(stderr).not.toContain("retrying")
    expect(stdout).toBe("")
    expect(calls).toHaveLength(2)
  })

  test("malformed lists fail during rendering but stay intact under --json", async () => {
    const body = { items: null, next_after: "hidden" }
    replies.push({ body }, { body })
    await expect(run("list")).rejects.toThrow("exit:1")
    expect(stderr).toContain("Expected a list")
    expect(stdout).toBe("")
    stderr = ""
    await run("list", "--json")
    expect(JSON.parse(stdout)).toEqual(body)
    expect(stderr).toBe("")
  })

  test("SSE errors after progress never emit a turn", async () => {
    replies.push({ kind: "sse", chunks: [
      'event: progress\ndata: {"stage":"draft"}\n\n',
      'event: error\ndata: {"status":422,"detail":"Invalid turn"}\n\n',
    ] })
    await expect(run("chat", "ask", "s", "q", "--json")).rejects.toThrow("exit:1")
    expect(stderr).toContain("[progress] draft")
    expect(stderr).toContain("[422] Invalid turn")
    expect(stdout).toBe("")
  })
})

describe("persona helpers", () => {
  test("integer flags accept only safe decimal values and respect zero boundaries", () => {
    for (const raw of ["", " ", "-1", "1.2", "1e3", "0x10", "9007199254740992"]) {
      expect(() => parsePositiveInt(raw, "--limit")).toThrow("--limit must be a positive integer")
      expect(() => parseNonNegativeInt(raw, "--after-seq")).toThrow("--after-seq must be a non-negative integer")
    }
    expect(() => parsePositiveInt("0", "--limit")).toThrow("positive integer")
    expect(parseNonNegativeInt("0", "--after-seq")).toBe(0)
    expect(parsePositiveInt(" 01 ", "--limit")).toBe(1)
  })

  test("readJsonInput handles --input, --file, stdin '-', and mutual exclusion", () => {
    const file = join(dir, "payload.json")
    writeFileSync(file, '{"name":"Alpha"}')

    expect(() => readJsonInput({ file: "-" }, { readStdin: () => "{" })).toThrow("Invalid JSON in stdin")
    expect(readJsonInput({ input: '{"a":1}' })).toEqual({ a: 1 })
    expect(readJsonInput({ file })).toEqual({ name: "Alpha" })
    expect(readJsonInput({ file: "-" }, { readStdin: () => '{"from":"stdin"}' })).toEqual({ from: "stdin" })
    expect(() => readJsonInput({ input: "{}", file })).toThrow("cannot be used together")
    expect(() => readJsonInput({ input: "[1,2]" })).toThrow("must be a JSON object")
    expect(() => readJsonInput({ input: "{" })).toThrow("Invalid JSON")
    expect(() => readJsonInput({}, { required: true })).toThrow("Provide --input")
  })

  test("idempotency key, request id, and strict BuildBrief generation", () => {
    expect(resolveIdempotencyKey()).toMatch(UUID_V4_RE)
    expect(resolveIdempotencyKey("manual-key", { idempotency_key: "from-body" })).toBe("manual-key")
    expect(resolveIdempotencyKey(undefined, { idempotency_key: "from-body" })).toBe("from-body")
    expect(resolveRequestId()).toMatch(UUID_V4_RE)
    expect(resolveRequestId("req-1")).toBe("req-1")
    expect(() => resolveRequestId(" ")).toThrow("--request-id must not be empty")
    expect(() => resolveIdempotencyKey(" ", { idempotency_key: "existing" })).toThrow("--idempotency-key must not be empty")
    expect(resolveIdempotencyKey(undefined, { idempotency_key: " raw " })).toBe(" raw ")

    expect(buildBriefObject(undefined, {})).toBeUndefined()
    expect(buildBriefObject({ purpose: "old", extra: "ignored" }, { focus: "price" })).toEqual({
      purpose: "old",
      focus: "price",
    })
    expect(buildBriefObject(undefined, { purpose: "pricing" })).toEqual({
      purpose: "pricing",
      focus: "",
    })
  })

  test("attachment validation covers audio, video, documents, empty files, and 20MB limit", () => {
    expect(resolvePersonaAttachmentMediaType("a.jpg")).toBe("image/jpeg")
    expect(resolvePersonaAttachmentMediaType("a.JPEG")).toBe("image/jpeg")
    expect(resolvePersonaAttachmentMediaType("a.png")).toBe("image/png")
    expect(resolvePersonaAttachmentMediaType("a.webp")).toBe("image/webp")
    expect(resolvePersonaAttachmentMediaType("a.mp3")).toBe("audio/mpeg")
    expect(resolvePersonaAttachmentMediaType("a.m4a")).toBe("audio/mp4")
    expect(resolvePersonaAttachmentMediaType("a.wav")).toBe("audio/wav")
    expect(resolvePersonaAttachmentMediaType("a.MOV")).toBe("video/quicktime")
    expect(resolvePersonaAttachmentMediaType("a.pdf")).toBe("application/pdf")
    expect(resolvePersonaAttachmentMediaType("a.doc")).toBe("application/msword")
    expect(resolvePersonaAttachmentMediaType("a.docx")).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )
    expect(resolvePersonaAttachmentMediaType("a.xlsx")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    expect(resolvePersonaAttachmentMediaType("a.pptx")).toBe(
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    )
    expect(resolvePersonaAttachmentMediaType("a.txt")).toBe("text/plain")
    expect(resolvePersonaAttachmentMediaType("a.csv")).toBe("text/csv")
    expect(resolvePersonaAttachmentMediaType("a.md")).toBe("text/markdown")
    expect(new Set(Object.values(PERSONA_ATTACHMENT_MEDIA_TYPES)).size).toBe(16)
    expect(resolvePersonaAttachmentMediaType("clip.mp4")).toBe("video/mp4")
    expect(() => resolvePersonaAttachmentMediaType("clip.avi")).toThrow("Unsupported attachment file type")

    const emptyFile = join(dir, "empty.txt")
    writeFileSync(emptyFile, "")
    expect(() => validatePersonaAttachmentFile(emptyFile)).toThrow("empty")

    const hugeFile = join(dir, "huge.pdf")
    writeFileSync(hugeFile, "x")
    truncateSync(hugeFile, MAX_PERSONA_ATTACHMENT_BYTES + 1)
    expect(() => validatePersonaAttachmentFile(hugeFile)).toThrow("20MB")
  })

  test("formatTaskError treats empty object/string/array as no error", () => {
    expect(formatTaskError(null)).toBeUndefined()
    expect(formatTaskError(undefined)).toBeUndefined()
    expect(formatTaskError("")).toBeUndefined()
    expect(formatTaskError("   ")).toBeUndefined()
    expect(formatTaskError({})).toBeUndefined()
    expect(formatTaskError([])).toBeUndefined()
    expect(formatTaskError({ code: "BUILD_FAILED", message: "insufficient samples" })).toBe(
      "BUILD_FAILED: insufficient samples",
    )
    expect(formatTaskError({ code: 409, error_code: "stale", detail: "retry" })).toBe("stale: retry")
    expect(formatTaskError({ code: "", error_code: "ignored", message: "problem" })).toBe("problem")
    expect(formatTaskError({ retryable: false })).toBe('{"retryable":false}')
  })

  test("uploadPersonaAttachment wraps PUT network failures and surfaces error.cause", async () => {
    const txtFile = join(dir, "note.txt")
    writeFileSync(txtFile, "hello")

    const cause = Object.assign(new Error("getaddrinfo ENOTFOUND storage.example"), { code: "ENOTFOUND" })
    for (const [reason, suffix] of [
      [cause, " (ENOTFOUND: getaddrinfo ENOTFOUND storage.example)"],
      ["offline", " (offline)"],
      [{ code: "ETIMEOUT", message: "timed out" }, " (ETIMEOUT: timed out)"],
      [new Error("fetch failed"), ""],
      [undefined, ""],
    ] as const) {
      replies.push(
        { body: { uploadUrl: "https://storage.example/put", objectKey: "att/note.txt", contentType: "text/plain" } },
        { kind: "throw", error: new TypeError("fetch failed", { cause: reason }) },
      )
      await expect(uploadPersonaAttachments([txtFile])).rejects.toThrow(
        `Network error uploading attachment note.txt: fetch failed${suffix}. Check your network connection`,
      )
    }
  })
})

describe("waitForPersonaTask", () => {
  test("polls queued -> running -> succeeded and prints Task ID before polling", async () => {
    replies.push(
      { body: { id: "task-1", kind: "build", status: "queued", stage: "init", progress: {} } },
      { body: { id: "task-1", kind: "build", status: "running", stage: "synthesizing", progress: { completed: 1, total: 2 } } },
      { body: { id: "task-1", kind: "build", status: "succeeded", stage: "done", progress: { phase: "finished", completed: 2, total: 2 }, result: { persona_id: "p1" } } },
    )
    const task = await waitForPersonaTask(new MizzenClient(), "task-1", { pollIntervalMs: 1, timeoutMs: 5_000 })
    expect(task.status).toBe("succeeded")
    expect(task.result).toEqual({ persona_id: "p1" })
    expect(stderr).toContain("Waiting for persona task task-1")
    expect(stderr).toContain("queued")
    expect(stderr).toContain("1/2")
    expect(stderr).toContain("succeeded")
    expect(calls).toHaveLength(3)
  })

  test("retries transient 503/429/network errors with exponential backoff and recovers", async () => {
    const sleeps: number[] = []
    replies.push(
      { kind: "text", status: 503, text: "", statusText: "" },
      { kind: "text", status: 429, text: "", statusText: "" },
      { kind: "throw", error: new TypeError("fetch failed") },
      { body: { id: "task-retry", status: "succeeded", result: { persona_id: "p-ok" } } },
    )
    const task = await waitForPersonaTask(new MizzenClient(), "task-retry", {
      pollIntervalMs: 1,
      timeoutMs: 60_000,
      sleep: async (ms) => {
        sleeps.push(ms)
      },
    })
    expect(task.status).toBe("succeeded")
    expect(sleeps).toEqual([1000, 2000, 4000])
    expect(stderr).toContain("Waiting for persona task task-retry")
    expect(stderr).toContain("HTTP 503")
    expect(stderr).toContain("retrying in 1s (1/4)")
    expect(stderr).toContain("retrying in 2s (2/4)")
    expect(stderr).toContain("retrying in 4s (3/4)")
    expect(calls).toHaveLength(4)
  })

  for (const scenario of [
    {
      title: "preserves task_id, recovery command, and HTTP status after exhausting transient retries",
      status: 503,
      reply: { kind: "text", status: 503, text: "", statusText: "" },
      attempts: 5,
      backoff: [1000, 2000, 4000, 8000],
    },
    {
      title: "fails immediately on non-transient error while preserving task_id and recovery command",
      status: 404,
      reply: {
        status: 404,
        body: { error: { code: 404, error_code: "persona_task_not_found", message: "{'error_code': 'persona_task_not_found'}" } },
      },
      attempts: 1,
      backoff: [],
    },
  ] as const) {
    test(scenario.title, async () => {
      const id = `task-${scenario.status}`
      const sleeps: number[] = []
      for (let i = 0; i < scenario.attempts; i++) replies.push(scenario.reply)
      const failure = await waitForPersonaTask(new MizzenClient(), id, {
        pollIntervalMs: 1,
        timeoutMs: 60_000,
        sleep: async ms => { sleeps.push(ms) },
      }).catch((err: unknown) => err)

      expect(failure).toBeInstanceOf(ApiError)
      if (!(failure instanceof ApiError)) throw new Error("Expected a polling failure")
      expect(failure.status).toBe(scenario.status)
      if (scenario.status === 503) expect(failure.detail).toContain("HTTP 503")
      else expect(failure.code).toBe("persona_task_not_found")
      expect(failure.detail).toContain(id)
      expect(failure.detail).toContain(`mizzen-cli persona task get ${id}`)
      expect(sleeps).toEqual([...scenario.backoff])
      expect(calls).toHaveLength(scenario.attempts)
    })
  }

  test("rejects with task_id, error detail, and follow-up command on failed or cancelled task", async () => {
    replies.push({
      body: { id: "task-fail", status: "failed", error: { code: "BUILD_FAILED", message: "insufficient samples" } },
    })
    await expect(
      waitForPersonaTask(new MizzenClient(), "task-fail", { pollIntervalMs: 1, timeoutMs: 5_000 }),
    ).rejects.toThrow("task-fail failed: BUILD_FAILED: insufficient samples. Inspect details: mizzen-cli persona task get task-fail")

    replies.push({ body: { id: "task-cancel", status: "cancelled" } })
    await expect(
      waitForPersonaTask(new MizzenClient(), "task-cancel", { pollIntervalMs: 1, timeoutMs: 5_000 }),
    ).rejects.toThrow("task-cancel cancelled. Inspect details: mizzen-cli persona task get task-cancel")
  })

  test("does not retry an unexpected programming error", async () => {
    let attempts = 0
    const client = { get: async () => { attempts++; throw new TypeError("invalid URL") } }
    await expect(waitForPersonaTask(client, "t", { sleep: async () => {} })).rejects.toThrow("invalid URL")
    expect(attempts).toBe(1)
  })

  test("times out with task_id and follow-up command hint", async () => {
    replies.push(
      { body: { id: "task-slow", status: "running", progress: { completed: 1, total: 10 } } },
      { body: { id: "task-slow", status: "running", progress: { completed: 2, total: 10 } } },
      { body: { id: "task-slow", status: "running", progress: { completed: 3, total: 10 } } },
    )
    await expect(
      waitForPersonaTask(new MizzenClient(), "task-slow", { pollIntervalMs: 15, timeoutMs: 25 }),
    ).rejects.toThrow("Timed out waiting for persona task task-slow")
  })
})

describe("persona asset, version, and background commands", () => {
  test("list sends repeated sample_ids and emits valid JSON with --json", async () => {
    const items = [{ id: "p1", readable_id: 101, name: "咖啡重度用户", status: "ready", current_version_id: "v1" }]
    replies.push({ body: { items, next_after: "cursor-2", total: 12 } })
    await run("list", "--name", "咖啡", "--sample-ids", "s1", "s2", "--limit", "5", "--after", "cursor-1", "--json")
    const u = new URL(calls[0]!.url)
    expect(u.pathname).toBe("/open/v1/personas")
    expect(u.searchParams.get("name")).toBe("咖啡")
    expect(u.searchParams.get("limit")).toBe("5")
    expect(u.searchParams.get("after")).toBe("cursor-1")
    expect(u.searchParams.getAll("sample_ids")).toEqual(["s1", "s2"])
    expect(JSON.parse(stdout).items[0].readable_id).toBe(101)

    // Verify human table handles integer readable_id cleanly
    replies.push({ body: { items, next_after: null, total: 1 } })
    await runFresh("list")
    expect(stdout).toContain("101")
  })

  test("catalog sends repeated project_id and renders real OpenPersonaCatalogResponse", async () => {
    replies.push({
      body: {
        items: [{ id: "p1", readable_id: 7, name: "A", status: "ready", stale: true }],
        total: 1,
        pending_updates: 2,
        current_count: 1,
        page_size: 10,
      },
    })
    await run(
      "catalog",
      "--search", "tech",
      "--project-id", "proj-1",
      "--project-id", "proj-2",
      "--stale",
      "--sort", "recent",
      "--tag-op", "eq",
      "--tag-relation", "and",
      "--current-only", "false",
      "--tag-rules", '[{"tag_id":"t1"}]',
      "--page", "2",
      "--page-size", "10",
      "--json",
    )
    const u = new URL(calls[0]!.url)
    expect(u.pathname).toBe("/open/v1/personas/catalog")
    expect(u.searchParams.getAll("project_id")).toEqual(["proj-1", "proj-2"])
    expect(u.searchParams.get("stale")).toBe("true")
    expect(u.searchParams.get("sort")).toBe("recent")
    expect(u.searchParams.get("tag_op")).toBe("eq")
    expect(u.searchParams.get("tag_relation")).toBe("and")
    expect(u.searchParams.get("current_only")).toBe("false")
    expect(u.searchParams.get("page")).toBe("2")
    expect(u.searchParams.get("page_size")).toBe("10")
    expect(JSON.parse(stdout)).toMatchObject({ total: 1, pending_updates: 2, current_count: 1, page_size: 10 })

    // Human table renders real backend fields: Version (version_no) and Last Used (last_used_at), not Stale/Members/Updated
    replies.push({
      body: {
        items: [
          {
            id: "p-real-1",
            readable_id: 12,
            name: "咖啡达人",
            status: "stale",
            current_version_id: "v-real-2",
            version_no: 2,
            last_used_at: "2026-12-17T10:30:00Z",
          },
        ],
        total: 1,
      },
    })
    await runFresh("catalog")
    expect(stdout).toContain("Version")
    expect(stdout).toContain("Last Used")
    expect(stdout).not.toContain("Stale")
    expect(stdout).not.toContain("Members")
    expect(stdout).not.toContain("Updated")
    expect(stdout).toContain("p-real-1")
    expect(stdout).toContain("v2")
    expect(stdout).toContain("2026-12-17 10:30")
  })

  test("portrait resolves current_version_id when version-id is omitted", async () => {
    replies.push(
      { body: { id: "p1", name: "User A", status: "ready", current_version_id: "ver-9" } },
      { body: { version_no: 3, portrait: { summary: "Price conscious" }, group_tags: ["gen-z"], members: [{}], avatar_url: null } },
    )
    await run("portrait", "p1", "--include-sources", "--json")
    expect(new URL(calls[0]!.url).pathname).toBe("/open/v1/personas/p1")
    const u2 = new URL(calls[1]!.url)
    expect(u2.pathname).toBe("/open/v1/personas/p1/versions/ver-9")
    expect(u2.searchParams.get("include_sources")).toBe("true")
    expect(JSON.parse(stdout).version_no).toBe(3)
  })

  test("disable and delete block without --yes and return { persona_id, status } with --yes", async () => {
    await expect(run("disable", "p1")).rejects.toThrow("exit:1")
    await expect(run("delete", "p1")).rejects.toThrow("exit:1")
    expect(calls).toHaveLength(0)
    expect(stderr).toContain("--yes")

    replies.push(
      { body: { persona_id: "p1", status: "disabled" } },
      { body: { persona_id: "p1", status: "deleted" } },
    )
    await run("disable", "p1", "--yes", "--json")
    expect(JSON.parse(stdout)).toEqual({ persona_id: "p1", status: "disabled" })

    await runFresh("delete", "p1", "--yes", "--json")
    expect(JSON.parse(stdout)).toEqual({ persona_id: "p1", status: "deleted" })
    expect(calls.map((c) => [c.method, new URL(c.url).pathname])).toEqual([
      ["POST", "/open/v1/personas/p1/disable"],
      ["DELETE", "/open/v1/personas/p1"],
    ])
  })

  test("background get handles null response and background set handles revision map response", async () => {
    // GET background returns null
    replies.push({ body: null }, { body: null })
    await run("background", "get", "p-empty")
    expect(stderr).toContain("No background configured")
    await runFresh("background", "get", "p-empty", "--json")
    expect(stdout.trim()).toBe("null")

    // Toggle without content when background is null fails cleanly
    replies.push({ body: null })
    await expect(run("background", "set", "p-empty", "--disabled")).rejects.toThrow("exit:1")
    expect(stderr).toContain("no existing background")

    // Toggle single persona preserves content and prints revision from { "<id>": revision }
    replies.push(
      { body: { revision: 2, content: "Keep me", enabled: true } },
      { body: { p1: 3 } },
      { body: { p1: 4, p2: 1 } },
    )
    await runFresh("background", "set", "p1", "--disabled")
    expect(calls[3]?.method).toBe("GET")
    expect(calls[4]?.method).toBe("PUT")
    expect(new URL(calls[4]!.url).pathname).toBe("/open/v1/personas/p1/background")
    expect(calls[4]?.body).toEqual({ content: "Keep me", enabled: false })
    expect(stdout).toContain("3")

    await runFresh("background", "set", "p1", "p2", "--content", "New shared context", "--enabled", "--json")
    expect(calls[5]?.method).toBe("PUT")
    expect(new URL(calls[5]!.url).pathname).toBe("/open/v1/personas/backgrounds")
    expect(calls[5]?.body).toEqual({
      persona_ids: ["p1", "p2"],
      content: "New shared context",
      enabled: true,
    })
    expect(JSON.parse(stdout)).toEqual({ p1: 4, p2: 1 })
  })

  test("background text keeps empty and whitespace content, invalid switches never write", async () => {
    const file = join(dir, "背景.txt")
    writeFileSync(file, "  正文\n")
    for (const args of [["--enabled", "--disabled"], ["--content", "", "--file", file], ["p2", "--enabled"]]) {
      await expect(run("background", "set", "p1", ...args)).rejects.toThrow("exit:1")
    }
    expect(calls).toHaveLength(0)
    replies.push({ body: { p1: 1 } }, { body: { p1: 2 } })
    await run("background", "set", "p1", "--content", "")
    await run("background", "set", "p1", "--file", file, "--disabled")
    expect(calls.map(c => c.body)).toEqual([{ content: "", enabled: true }, { content: "  正文\n", enabled: false }])
  })

  test("background set --json never injects _notice into dynamic persona_id revision map", async () => {
    const home = mkdtempSync(join(tmpdir(), "mizzen-persona-bg-notice-"))
    const configDir = join(home, ".mizzen")
    mkdirSync(configDir)
    writeFileSync(join(configDir, "update-state.json"), JSON.stringify({
      latestVersion: "99.0.0",
      checkedAt: Date.now(),
    }))
    const server = Bun.serve({
      port: 0,
      fetch() {
        return Response.json({ p1: 5 })
      },
    })
    writeFileSync(join(configDir, "config.json"), JSON.stringify({
      api: { base_url: server.url.toString(), site_url: "https://mizzen.top", timeout: 5 },
    }))
    const env: Record<string, string | undefined> = {
      ...process.env,
      HOME: home,
      MIZZEN_API_KEY: "mk_test_key",
    }
    delete env["CI"]

    try {
      const cli = Bun.spawn(
        [process.execPath, "src/index.ts", "persona", "background", "set", "p1", "--content", "Context", "--json"],
        { cwd: process.cwd(), env, stdout: "pipe", stderr: "pipe" },
      )
      const [out, err, code] = await Promise.all([
        new Response(cli.stdout).text(),
        new Response(cli.stderr).text(),
        cli.exited,
      ])
      expect(code).toBe(0)
      expect(JSON.parse(out)).toEqual({ p1: 5 })
      expect(Object.keys(JSON.parse(out))).toEqual(["p1"])
      expect(err).toContain("99.0.0")
    } finally {
      server.stop(true)
      rmSync(home, { recursive: true, force: true })
    }
  })
})

const personaId = "11111111-1111-4111-8111-111111111111"
const versionId = "22222222-2222-4222-8222-222222222222"
const taskId = "33333333-3333-4333-8333-333333333333"
const snapshot = { snapshot_id: "44444444-4444-4444-8444-444444444444" }
const sampleIds = Array.from({ length: 10 }, (_, i) => `55555555-5555-4555-8555-55555555555${i}`)
const proposalId = "a".repeat(64)
const accepted = { status: 202, body: { task_id: taskId } }
const buildAccepted = { status: 202, body: { ...accepted.body, persona_id: personaId } }
const done = { id: taskId, kind: "batch_build", status: "succeeded", progress: { phase: "finished", completed: 10, total: 10 } }
const explored = {
  status: "ok", total_samples: 10, sampled_count: 10, dimensions_used: ["price"], rationale: "Clear separation",
  archetypes: [{
    archetype_id: "G01", name: "Budget", summary: "Price first", estimated_total_count: 6,
    estimated_count_in_sample: 6, dimensions: ["price"], inclusion_rules: ["budget cap"],
  }],
}
const candidate = {
  k: 2, score: 0.8, stability_ari: 0.9, silhouette: 0.5, pending_count: 2, min_group_size: 3,
  groups: [
    { group_id: "G01", name: "Budget", size: 3, definition: "Price first" },
    { group_id: "G02", name: "Premium", size: 5, definition: "Quality first" },
  ],
}
const s9 = {
  task_id: taskId, status: "succeeded", proposal_id: proposalId, ...snapshot, total_samples: 10,
  proposal: {
    status: "awaiting_confirmation", proposal_id: proposalId, recommended_k: 2, explanation: "By price",
    candidates: [{ ...candidate, k: 3, pending_count: 0, groups: [] }, candidate],
  },
}

describe("persona sample, estimate, build, update, and grouping commands", () => {
  test("sample projects, tags, and search match exact backend schemas", async () => {
    const samplePage = (sample_id: string, name: string, project_ids: string[]) => ({
      items: [{ sample_id, name, project_ids, record_ids: [], tags: [] }],
      next_after: null,
      total: 1,
    })
    replies.push(
      { body: { items: [{ id: personaId, title: "Coffee Study" }] } },
      {
        body: {
          items: [{
            id: versionId,
            version: 1,
            official: true,
            source_version: null,
            name: "Age",
            theme: "Demographics",
            value_type: "single",
            options: ["18-24", "25-34"],
            definition: "Age bracket",
            allow_inference: false,
          }],
        },
      },
      { body: samplePage(sampleIds[0]!, "Alice", []) },
    )
    await run("sample", "projects")
    expect(stdout).toContain("Coffee Study")

    await runFresh("sample", "tags")
    expect(stdout).toContain("Demographics")
    expect(stdout).toContain("18-24, 25-34")

    await runFresh("sample", "search", "--project-id", personaId, "--search", "latte", "--include-inferred", "--limit", "20", "--json")

    expect(new URL(calls[0]!.url).pathname).toBe("/open/v1/personas/samples/projects")
    expect(new URL(calls[1]!.url).pathname).toBe("/open/v1/personas/samples/tags")
    const u3 = new URL(calls[2]!.url)
    expect(u3.pathname).toBe("/open/v1/personas/samples/search")
    expect(u3.searchParams.get("limit")).toBe("20")
    expect(calls[2]?.body).toEqual({
      search: "latte",
      project_ids: [personaId],
      include_inferred: true,
    })

    // Human table renders backend Candidate fields sample_id and project_ids[]
    replies.push({
      body: samplePage("11111111-1111-4111-8111-111111111111", "fgd-09-004", ["22222222-2222-4222-8222-222222222222"]),
    })
    await runFresh("sample", "search", "--limit", "5")
    expect(stdout).toContain("11111111-1111-4111-8111-111111111111")
    expect(stdout).toContain("22222222-2222-4222-8222-222222222222")
  })

  test("estimate supports both shortcut flags and raw --input JSON and blocks --include-balance on unsupported kinds", async () => {
    for (const body of [
      { kind: "research", persona_ids: ["p1"], spec: { kind: "batch_qa", questions: ["q"] } },
      { kind: "grouping_start", sample_count: 10 },
    ]) {
      for (const flag of [true, false]) {
        stderr = ""
        const json = JSON.stringify(flag ? body : { ...body, include_balance: true })
        const args = flag ? ["--include-balance"] : []
        await expect(run("estimate", "--input", json, ...args)).rejects.toThrow("exit:1")
        expect(stderr).toContain("--include-balance / include_balance is only supported for build, update, grouping_confirm")
        expect(stderr).toContain(`got kind "${body.kind}"`)
        expect(stderr).toContain("mizzen-cli credits")
        expect(calls).toHaveLength(0)
      }
    }

    const exact = (cost: number) => ({
      kind: "exact_formula",
      min_credits: cost,
      max_credits: cost,
      available_credits: 500,
      sufficient: true,
    })
    replies.push(
      { body: { ...exact(45), record_count: 2, group_count: 3, billing_channel: "wallet" } },
      { body: exact(20) },
      { body: { kind: "range", min_credits: 80, max_credits: 120, sufficient: true } },
    )
    await run("estimate", "--kind", "grouping_confirm", "--sample-ids", "s1", "s2", "--group-count", "3", "--include-balance", "--json")
    expect(new URL(calls[0]!.url).pathname).toBe("/open/v1/personas/estimates")
    expect(calls[0]?.body).toEqual({
      kind: "grouping_confirm",
      sample_ids: ["s1", "s2"],
      group_count: 3,
      include_balance: true,
    })
    expect(JSON.parse(stdout).sufficient).toBe(true)

    await runFresh("estimate", "--input", '{"kind":"build","sample_ids":["s1"]}', "--include-balance", "--json")
    expect(calls[1]?.body).toEqual({ kind: "build", sample_ids: ["s1"], include_balance: true })

    const research = { kind: "research", persona_ids: [personaId], spec: { kind: "batch_qa", questions: ["Why?"] } }
    await runFresh("estimate", "--input", JSON.stringify(research))
    expect(calls[2]?.body).toEqual(research)
    expect(stdout).toContain("Min Credits")
    expect(stdout).toContain("120")
  })

  test("build sends brief + generated idempotency key and waits for a task", async () => {
    replies.push(buildAccepted, { body: { ...done, kind: "build", result: { persona_id: personaId } } })
    await run("build", "--name", "Tech", "--sample-ids", ...sampleIds, "--purpose", "Pricing", "--focus", "Retention", "--wait", "--json")
    expect(new URL(calls[0]!.url).pathname).toBe("/open/v1/personas/builds")
    expect(calls[0]!.body).toEqual({
      name: "Tech", sample_ids: sampleIds, brief: { purpose: "Pricing", focus: "Retention" },
      idempotency_key: expect.stringMatching(UUID_V4_RE),
    })
    expect(calls[1]!.url).toEndWith(`/personas/tasks/${taskId}`)
    expect(JSON.parse(stdout).result.persona_id).toBe(personaId)
  })

  test("update preview exposes snapshot and the ID-based run preserves the key", async () => {
    const [first, second, third] = sampleIds as [string, string, string]
    replies.push({ body: {
      base_version_id: versionId, sample_ids: [second, third], added_ids: [third],
      removed_ids: [first], manual_ids: [], total_sample_count: 2, ...snapshot,
    } }, buildAccepted)
    await run("update", "preview", personaId, "--include", third, "--exclude", first, "--include-sources")
    expect(calls[0]!.url).toEndWith(`/personas/${personaId}/updates/preview?include_sources=true`)
    expect(calls[0]?.body).toEqual({ include: [third], exclude: [first] })
    expect(stdout).toContain(snapshot.snapshot_id)
    await run("update", "run", personaId, "--base-version", versionId, "--sample-ids", second, third, "--idempotency-key", "idem-upd")
    expect(calls[1]!.url).toEndWith(`/personas/${personaId}/updates`)
    expect(calls[1]?.body).toEqual({ base_version_id: versionId, sample_ids: [second, third], idempotency_key: "idem-upd" })
  })

  const commands = [
    ["build", "--name", "A"],
    ["update", "run", personaId, "--base-version", versionId],
    ["grouping", "explore"],
    ["grouping", "start"],
  ]
  for (const args of commands) {
    test(`${args.slice(0, args[0] === "build" ? 1 : 2).join(" ")} accepts snapshot alone and rejects mixed sources before HTTP`, async () => {
      const isExplore = args.includes("explore")
      const response = isExplore ? { body: explored } : args.includes("start") ? accepted : buildAccepted
      replies.push(response)
      await run(...args, "--input", JSON.stringify(snapshot), "--json")
      expect(calls[0]?.body).toMatchObject(snapshot)
      expect(JSON.parse(stdout)).toEqual(response.body)
      if (!isExplore) expect(calls[0]?.body).toMatchObject({ idempotency_key: expect.stringMatching(UUID_V4_RE) })
      for (const more of [{ sample_ids: sampleIds }, { sample_query: {} }]) {
        await expect(run(...args, "--input", JSON.stringify({ ...snapshot, ...more }))).rejects.toThrow("exit:1")
      }
      expect(calls).toHaveLength(1)
    })
  }

  test("snapshot and query boundaries differ across build, update and grouping", async () => {
    for (const [index, invalid] of [
      [0, { ...snapshot, group_id: "G01" }], [1, { sample_ids: sampleIds, sample_query: {} }],
      [2, { ...snapshot, sample_ids: [] }], [2, { ...snapshot, sample_limit: 3 }],
      [3, { ...snapshot, confirmed_archetypes: explored.archetypes }], [3, { sample_ids: sampleIds }],
      [3, { sample_query: {}, sample_strategy: "id_asc", auto_explore: true }],
    ] as const) {
      await expect(run(...commands[index]!, "--input", JSON.stringify(invalid))).rejects.toThrow("exit:1")
    }
    expect(calls).toHaveLength(0)
    replies.push(buildAccepted, buildAccepted, accepted)
    await run(...commands[0]!, "--input", JSON.stringify({ ...snapshot, sample_ids: [], grouping_task_id: taskId, group_id: "G01", candidate_k: 2 }))
    await run(...commands[1]!, "--input", JSON.stringify({ ...snapshot, sample_ids: [] }))
    await run("grouping", "start", "--input", '{"sample_query":{},"sample_limit":5,"sample_strategy":"id_asc"}', "--auto-explore")
    expect(calls).toHaveLength(3)
  })

  test("estimate forwards valid snapshot variants including count + snapshot", async () => {
    for (const kind of ["build", "update", "grouping_confirm", "grouping_start"]) {
      const payload = kind === "grouping_start" ? { ...snapshot, sample_count: 10 } : { ...snapshot, include_balance: true }
      replies.push({ body: { kind: "range", min_credits: 1, max_credits: 3 } })
      await run("estimate", "--kind", kind, "--input", JSON.stringify(payload))
      expect(calls.at(-1)?.body).toEqual({ kind, ...payload })
    }
  })

  test("explore and start accept 9 to 20 clusters, reject out-of-range flags", async () => {
    for (const verb of ["explore", "start"]) {
      const args = ["grouping", verb, "--sample-ids", ...sampleIds, "--focus-dimensions", "price", "--request", "By price", "--target-cluster-count"]
      for (const count of ["1", "21"]) await expect(run(...args, count)).rejects.toThrow("exit:1")
      for (const count of ["9", "20"]) {
        replies.push(verb === "start" ? accepted : { body: explored })
        await run(...args, count)
        expect(calls.at(-1)?.body).toMatchObject({ sample_ids: sampleIds, focus_dimensions: ["price"], target_cluster_count: Number(count) })
      }
    }
    expect(calls).toHaveLength(4)
    expect(calls[0]?.url).toEndWith("/personas/grouping/explore")
    expect(stdout).toContain("G01")
    expect(stdout).toContain("Clear separation")
  })

  test("S9 get and start --wait render recommended candidate, count and pending", async () => {
    for (const wait of [false, true]) {
      if (wait) replies.push(accepted, { body: done })
      replies.push({ body: s9 })
      if (wait) await runFresh("grouping", "start", "--auto-explore", "--sample-ids", ...sampleIds, "--wait")
      else await runFresh("grouping", "get", taskId)
      expect(stdout).toMatch(/Recommended K\s+2/)
      expect(stdout).toMatch(/Pending\s+2/)
      expect(stdout).toMatch(/G01.*Budget.*3.*Price first/)
      expect(stdout).toMatch(/G02.*Premium.*5.*Quality first/)
      for (const text of [taskId, snapshot.snapshot_id, proposalId, "succeeded", "awaiting_confirmation"]) expect(stdout).toContain(text)
    }
    expect(calls[1]?.url).toEndWith("/personas/grouping")
    expect(calls[1]?.body).toMatchObject({ auto_explore: true, idempotency_key: expect.stringMatching(UUID_V4_RE) })
    expect(calls[2]?.url).toEndWith(`/personas/tasks/${taskId}`)
    expect(calls[3]?.url).toEndWith(`/personas/grouping/${taskId}`)
  })

  test("S9 never substitutes other groups for an empty or missing recommended candidate", async () => {
    for (const candidates of [[{ ...candidate, groups: [] }], [{ ...candidate, k: 3 }], []]) {
      replies.push({ body: { ...s9, proposal: { ...s9.proposal, candidates } } })
      await runFresh("grouping", "get", taskId)
      expect(stdout).toContain("No groups")
      expect(stdout).not.toContain("G01")
      expect(stdout).not.toContain("candidate_k")
    }
  })

  test("S9 JSON is lossless and V2 confirms the selected k on the same task", async () => {
    replies.push(accepted, { body: done }, { body: s9 }, { body: s9 }, accepted, { body: done })
    await run("grouping", "start", "--input", JSON.stringify(snapshot), "--wait", "--json")
    expect(JSON.parse(stdout)).toEqual(s9)
    await runFresh("grouping", "get", taskId, "--json")
    expect(JSON.parse(stdout)).toEqual(s9)
    const v2 = { proposal_version: 2, proposal_id: proposalId, candidate_k: 2, overrides: {}, idempotency_key: "fixed" }
    await runFresh("grouping", "confirm", taskId, "--input", JSON.stringify(v2), "--wait", "--json")
    expect(calls[4]?.url).toEndWith(`/personas/grouping/${taskId}/confirm`)
    expect(calls[4]?.body).toEqual(v2)
    expect(calls[5]?.url).toEndWith(`/personas/tasks/${taskId}`)
    expect(JSON.parse(stdout)).toEqual(done)
  })

  test("V1 counts member_ids and confirms a complete partition without display fields", async () => {
    const groups = [{ group_id: "G01", name: "Budget", member_ids: sampleIds.slice(0, 4) },
      { group_id: "G02", name: "Premium", member_ids: sampleIds.slice(4, 9) }]
    const proposal = { status: "awaiting_confirmation", explanation: "By price",
      groups: groups.map(g => ({ ...g, size_deviation: 0, split_on_size_only: false })),
      members: [{ sample_id: sampleIds[9], name: "A", evidence: { value: null, reason: "Missing" }, excluded_reason: "missing_evidence" }] }
    replies.push({ body: { task_id: taskId, status: "succeeded", proposal_id: proposalId, proposal } }, accepted, { body: done })
    await run("grouping", "get", taskId)
    expect(stdout).toMatch(/G01.*Budget.*4/)
    expect(stdout).toMatch(/G02.*Premium.*5/)
    expect(stdout).toContain("Excluded")
    expect(stdout).toContain("awaiting_confirmation")
    const v1 = { proposal_id: proposalId, groups, unassigned_ids: sampleIds.slice(9) }
    await run("grouping", "confirm", taskId, "--input", JSON.stringify(v1), "--wait")
    expect(calls[1]?.body).toEqual(v1)
    expect(calls[2]?.url).toEndWith(`/personas/tasks/${taskId}`)
  })

  test("snapshot files and custom keys survive non-wait JSON replay with no extra query", async () => {
    const file = join(dir, "input.json")
    const input = { ...snapshot, idempotency_key: "replay" }
    writeFileSync(file, JSON.stringify(input))
    replies.push(accepted, accepted)
    await run("grouping", "start", "--file", file, "--json")
    expect(JSON.parse(stdout)).toEqual(accepted.body)
    expect(stderr).toBe("")
    await run("grouping", "start", "--file", file)
    expect(calls.map(c => c.body)).toEqual([input, input])
    expect(stderr).not.toContain("queued")
  })

  test("non-wait receipts never infer queued on idempotent replay", async () => {
    for (const args of [
      ["build", "--name", "A", "--sample-ids", ...sampleIds],
      ["update", "run", personaId, "--base-version", versionId, "--sample-ids", ...sampleIds],
      ["grouping", "start", "--sample-ids", ...sampleIds, "--auto-explore"],
      ["grouping", "confirm", taskId, "--input", JSON.stringify({ proposal_version: 2, proposal_id: proposalId, candidate_k: 2 })],
      ["research", "ask", "--personas", personaId, "--prompt", "Why?"],
    ]) {
      stdout = stderr = ""
      const build = args[0] === "build" || args[0] === "update"
      replies.push(build ? buildAccepted : accepted)
      await run(...args)
      expect(stdout).toContain(taskId)
      if (build) expect(stdout).toContain(personaId)
      expect(stderr).toContain("accepted")
      expect(stderr).toContain(`task get ${taskId}`)
      expect(stdout + stderr).not.toContain("queued")
      expect(stdout).not.toContain("Status")
    }
    expect(calls).toHaveLength(5)
  })
})

describe("persona attachment, chat, research, and task commands", () => {
  // Minimal EBML structure: header, indefinite Segment, Tracks, TrackEntry/TrackType.
  function webm(...tracks: number[]) {
    return Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80, 0x18, 0x53, 0x80, 0x67, 0xff,
      0x16, 0x54, 0xae, 0x6b, 0x80 + 5 * tracks.length,
      ...tracks.flatMap(type => [0xae, 0x83, 0x83, 0x81, type])])
  }

  test("chat, review, upload and batch use actual WebM track types and signed MIME", async () => {
    for (const [file, mediaType, bytes, args] of [
      ["clip.webm", "video/webm", webm(2, 1), ["chat", "ask", taskId, "Why?", "--no-stream", "--attach"]],
      ["audio.webm", "audio/webm", webm(2), ["research", "ask", "--personas", personaId, "--prompt", "Why?", "--attach"]],
      ["clip.MOV", "video/quicktime", Buffer.of(1), ["research", "review", "--personas", personaId, "--objective", "A", "--question", "B", "--attach"]],
      ["clip.mp4", "video/mp4", Buffer.of(1), ["attachment", "upload"]],
    ] as const) {
      const path = join(dir, file)
      writeFileSync(path, bytes)
      const key = `persona-attachments/${personaId}/${versionId}/${taskId}.${file.split(".")[1]}`
      replies.push({ body: { uploadUrl: "https://storage.example/put", objectKey: key, contentType: mediaType, expiresAt: "2026-12-24T12:00:00Z" } }, { body: {} })
      if (args[0] !== "attachment") replies.push(args[0] === "chat" ? { body: { id: versionId, seq: 1, answer: "ok" } } : accepted)
      calls = []
      await runFresh(...args, path, "--json")
      expect(calls[0]?.body).toEqual({ filename: file, media_type: mediaType })
      expect(calls[1]?.headers["content-type"]).toBe(mediaType)
      const ref = { attachments: [{ filename: file, media_type: mediaType, object_key: key }] }
      if (args[0] === "attachment") expect(JSON.parse(stdout)).toEqual(ref)
      else expect(calls[2]?.body).toMatchObject(args[0] === "chat" ? ref : { spec: ref })
    }
  })

  test("preflight checks per-file sizes, WebM, batch QA and combined counts before signing", async () => {
    const clip = join(dir, "clip.webm")
    const doc = join(dir, "doc.txt")
    writeFileSync(doc, "ok")
    for (const [type, mb] of [[1, 100], [2, 20]] as const) {
      writeFileSync(clip, webm(type))
      truncateSync(clip, mb * 1024 * 1024)
      expect(validatePersonaAttachmentFile(clip).size).toBe(mb * 1024 * 1024)
      truncateSync(clip, mb * 1024 * 1024 + 1)
      expect(() => validatePersonaAttachmentFile(clip)).toThrow(`${mb}MB`)
    }
    for (const bytes of ["bad header", webm(2, 1).subarray(0, -1), webm(17)]) {
      writeFileSync(clip, bytes)
      await expect(run("attachment", "upload", doc, clip)).rejects.toThrow("exit:1")
    }
    writeFileSync(clip, webm(1))
    const review = ["research", "review", "--personas", personaId, "--objective", "A", "--question", "B"]
    const ref = { filename: "old.mov", media_type: "video/quicktime", object_key: "previous" }
    const obj = { name: "A", attachments: [ref] }
    for (const args of [
      ["chat", "ask", taskId, "--attach", ...Array(17).fill(doc)],
      ["chat", "ask", taskId, "--attach", clip, clip],
      ["research", "ask", "--personas", personaId, "--prompt", "why?", "--attach", doc, clip],
      [...review, "--input", JSON.stringify({ attachments: [ref] }), "--attach", clip],
      [...review, "--input", JSON.stringify({ objects: [obj] }), "--attach", ...Array(16).fill(doc)],
      [...review, "--input", JSON.stringify({ objects: [obj, { name: "B", attachments: [{ ...ref, object_key: "b" }] }] }), "--attach", clip],
      [...review, "--input", JSON.stringify({ objects: [{ ...obj, attachments: [ref, { ...ref, object_key: "b" }] }] }), "--attach", doc],
      [...review, "--idempotency-key", " ", "--attach", doc],
      [...review, "--wait", "--wait-timeout", "0", "--attach", doc],
      ["research", "review", "--personas", personaId, "--objective", "A", "--attach", doc],
    ]) await expect(run(...args)).rejects.toThrow("exit:1")
    expect(calls).toHaveLength(0)
  })

  test("preflight rejects raw batch video and duplicate references but allows two review objects", async () => {
    const ref = { filename: "A.mp4", media_type: "video/mp4", object_key: "a" }
    const raw = (spec: object) => JSON.stringify({ persona_ids: [personaId], spec })
    const prompt = raw({ kind: "batch_qa", prompt: "Why?", attachments: [ref] })
    for (const op of ["run", "plan"]) {
      await expect(run("research", op, "--input", prompt)).rejects.toThrow("exit:1")
    }
    const review = { kind: "product_review", objective: "A", question: "B", objects: [{ name: "A", attachments: [ref] }] }
    await expect(run("research", "review", "--input", raw({ ...review, attachments: [ref] }))).rejects.toThrow("exit:1")
    expect(calls).toHaveLength(0)
    review.objects.push({ name: "B", attachments: [{ ...ref, object_key: "b" }] })
    replies.push(accepted)
    await run("research", "review", "--input", raw(review))
    expect(calls[0]?.body).toMatchObject({ spec: review })
  })

  test("rechecks file changes between uploads and aborts before a second signature", async () => {
    const file = join(dir, "note.txt")
    writeFileSync(file, "ok")
    replies.push({ body: {
      uploadUrl: "https://storage.example/put", objectKey: "a", contentType: "text/plain", expiresAt: "2026-12-24T12:00:00Z",
    } }, { body: {} })
    const upload = uploadPersonaAttachments([file, file])
    truncateSync(file, 0)
    await expect(upload).rejects.toThrow("changed")
    expect(calls).toHaveLength(2)
  })

  test("speech deduplication preserves structured legacy summaries and unknown answer text", async () => {
    const speech = { persona_id: personaId, version_id: versionId, persona_name: "A", answer: " ok", status: "answered" }
    const turn = { id: taskId, seq: 1, kind: "group_discussion", speeches: [speech, { ...speech, persona_name: "B", answer: "yes" }] }
    const discussion = { question: "Q", persona_count: 2, answered_count: 2, distinct_member_count: 4, synthesis: { overview: "ok" } }
    replies.push(
      { body: { ...turn, answer: "A\n ok\n\nB\nyes" } },
      { body: { ...turn, discussion, answer: "ok\n\nyes" } },
      { body: { ...turn, answer: "different text" } },
    )
    await run("chat", "turn", personaId, taskId)
    expect(stdout.match(/yes/g)).toHaveLength(1)
    await runFresh("chat", "turn", personaId, taskId)
    expect(stdout).toContain("[Summary]\nok\n\nyes")
    await runFresh("chat", "turn", personaId, taskId)
    expect(stdout).toContain("[Answer]\ndifferent text")
  })

  test("attachment upload renders human table by default and pure JSON with empty stderr under --json", async () => {
    const audioFile = join(dir, "clip.m4a")
    writeFileSync(audioFile, Buffer.from([1, 2, 3, 4]))

    replies.push(
      { body: { uploadUrl: "https://storage.example/put?sig=9", objectKey: "personas/att/clip.m4a", contentType: "audio/mp4" } },
      { body: {} },
      { body: { uploadUrl: "https://storage.example/put?sig=10", objectKey: "personas/att/clip2.m4a", contentType: "audio/mp4" } },
      { body: {} },
    )
    await run("attachment", "upload", audioFile)
    expect(new URL(calls[0]!.url).pathname).toBe("/open/v1/personas/attachments")
    expect(calls[0]?.body).toEqual({ filename: "clip.m4a", media_type: "audio/mp4" })
    expect(calls[1]?.method).toBe("PUT")
    expect(calls[1]?.url).toBe("https://storage.example/put?sig=9")
    expect(calls[1]?.headers["content-type"]).toBe("audio/mp4")
    expect(stdout).toContain("Filename")
    expect(stdout).toContain("clip.m4a")
    expect(stdout).toContain("personas/att/clip.m4a")
    expect(stderr).toContain("Uploaded 1 attachment(s)")

    stderr = ""
    await runFresh("attachment", "upload", audioFile, "--json")
    expect(JSON.parse(stdout)).toEqual({
      attachments: [{ filename: "clip.m4a", media_type: "audio/mp4", object_key: "personas/att/clip2.m4a" }],
    })
    expect(stderr).toBe("")
  })

  test("chat ask rejects blank question and blank stdin when no --attach is provided", async () => {
    expect(() => resolveChatAskQuestion("-", {}, () => "   \n\t ")).toThrow("non-empty question")
    expect(() => resolveChatAskQuestion("   ", {})).toThrow("non-empty question")
    expect(() => resolveChatAskQuestion(undefined, {})).toThrow("non-empty question")
    expect(resolveChatAskQuestion("-", {}, () => "  hi from stdin \n")).toBe("hi from stdin")
    expect(resolveChatAskQuestion(undefined, { attach: ["img.png"] })).toBe("")
    expect(resolveChatAskQuestion("-", { attach: ["img.png"] }, () => "   ")).toBe("")

    await expect(run("chat", "ask", "sess-1", "   ")).rejects.toThrow("exit:1")
    expect(calls).toHaveLength(0)
    expect(stderr).toContain("non-empty question")
  })

  test("chat list formats multi-participant sessions without hiding the second participant", async () => {
    const p1 = "11111111-1111-4111-8111-111111111111"
    const p2 = "22222222-2222-4222-8222-222222222222"
    const solo = { id: "s", persona_id: p1, participant_names: { [p1]: "A" } }
    expect(formatSessionParticipantsCompact(solo)).toBe("A (11111111)")
    const participants = [p1, p2, "p3", "p4"].map(persona_id => ({ persona_id, version_id: "v" }))
    expect(formatSessionParticipantsCompact({ ...solo, participants })).toBe("A, 22222222, p3 +1 (4)")
    expect(
      formatSessionParticipantsCompact({
        id: "s-uuid-group",
        kind: "group_discussion",
        participants: [{ persona_id: p1, version_id: "v1" }, { persona_id: p2, version_id: "v2" }],
      }),
    ).toBe("11111111, 22222222")

    replies.push({
      body: [
        {
          id: "sess-group-1",
          kind: "group_discussion",
          subject: "SUV comparison",
          participants: [{ persona_id: p1, version_id: "v1" }, { persona_id: p2, version_id: "v2" }],
          participant_names: { [p1]: "沈岚", [p2]: "顾宁" },
          created_at: "2026-12-17T10:00:00Z",
        },
        {
          id: "sess-1v1",
          persona_id: p1,
          subject: "Solo",
          created_at: "2026-12-17T09:00:00Z",
        },
      ],
    })
    await run("chat", "list")
    expect(stdout).toContain("沈岚, 顾宁")
    expect(stdout).toContain(p1)
  })

  test("turns only adds preview columns for content and retains the speech fallback", async () => {
    const ref = { seq: 0, id: "first" }
    const turn = { seq: 1, id: "second", question: "Why?", speeches: [{ persona_name: "A", answer: "Value" }] }
    replies.push({ body: [ref] }, { body: [ref, turn] }, { body: [turn] })
    await run("chat", "turns", "s", "--after-seq", "0")
    expect(stdout).not.toContain("Question")
    expect(stdout).toContain("first")
    await runFresh("chat", "turns", "s")
    expect(stdout).toContain("Answer Preview")
    expect(stdout).toContain("1 speech(es)")
    await runFresh("chat", "turns", "s", "--full")
    expect(stdout).toContain("[A]\nValue")
    expect(new URL(calls[2]!.url).searchParams.get("full")).toBe("true")
  })

  test("chat ask streams SSE by default with attachments and supports --no-stream", async () => {
    const imgFile = join(dir, "mock.png")
    writeFileSync(imgFile, Buffer.from([137, 80, 78, 71]))

    replies.push(
      { body: { uploadUrl: "https://storage.example/put-img", objectKey: "att/mock.png", contentType: "image/png" } },
      { body: {} },
      {
        kind: "sse",
        chunks: [
          "event: started\ndata: {}\n\n",
          ": keepalive\n",
          'event: progress\ndata: {"stage":"drafting"}\n\n',
          'id: 1\nevent: turn\ndata: {"id":"turn-1","seq":1,"answer":"Looks clean!"}\n\n',
        ],
      },
      { body: { id: "turn-2", seq: 2, answer: "Non-stream reply" } },
    )

    await run("chat", "ask", "sess-1", "What do you think?", "--attach", imgFile, "--personas", "p1", "p2", "--request-id", taskId, "--json")
    const askCall = calls[2]!
    const u = new URL(askCall.url)
    expect(u.pathname).toBe("/open/v1/personas/sessions/sess-1/turns")
    expect(u.searchParams.get("stream")).toBe("true")
    expect(askCall.body).toEqual({
      request_id: taskId,
      question: "What do you think?",
      attachments: [{ filename: "mock.png", media_type: "image/png", object_key: "att/mock.png" }],
      persona_ids: ["p1", "p2"],
    })
    expect(stderr).toContain("drafting")
    expect(JSON.parse(stdout).answer).toBe("Looks clean!")

    await runFresh("chat", "ask", "sess-1", "Follow-up?", "--no-stream", "--json")
    const u2 = new URL(calls[3]!.url)
    expect(u2.searchParams.get("stream")).toBe("false")
    expect(String((calls[3]!.body as Record<string, unknown>)["request_id"])).toMatch(UUID_V4_RE)
    expect(JSON.parse(stdout).answer).toBe("Non-stream reply")
  })

  test("chat session lifecycle, group kind validation, speeches, link, and share { id, token } create/revoke", async () => {
    await expect(run("chat", "group", "p1", "p2", "--kind", "invalid")).rejects.toThrow("exit:1")
    expect(calls).toHaveLength(0)
    expect(stderr).toContain("multi or group_discussion")

    const created_at = "2026-12-07T00:00:00Z"
    const participants = [{ persona_id: "p1", version_id: "v1" }, { persona_id: "p2", version_id: "v2" }]
    replies.push(
      { body: { id: "sess-1", persona_id: "p1", version_id: "v1", created_at } },
      { body: {
        id: "sess-g", kind: "group_discussion", participants, created_at,
        participant_names: { p1: "Alice", p2: "Bob" },
      } },
      { body: { id: "sess-m", kind: "multi", participants, created_at } },
      {
        body: {
          id: "turn-g1",
          seq: 1,
          kind: "group_discussion",
          action: null,
          question: "Thoughts?",
          answer: "Alice\nI like it\n\nBob\nLooks solid",
          speeches: [
            { persona_id: "p1", version_id: "v1", persona_name: "Alice", answer: "I like it", status: "answered", phase: null },
            { persona_id: "p2", version_id: "v2", persona_name: "Bob", answer: "Looks solid", status: "answered", phase: null },
          ],
          links: [{ link_id: "link-1", kind: "evidence", anchor: "quote-1" }],
          attachments: [],
        },
      },
      {
        body: {
          id: "turn-legacy-disc",
          seq: 2,
          kind: "group_discussion",
          action: "run_discussion",
          question: "Discuss pricing",
          answer: "Overall consensus: both favor annual discount.",
          speeches: [
            { persona_id: "p1", version_id: "v1", persona_name: "Alice", answer: "Annual saves money", status: "answered", phase: "independent" },
          ],
          discussion: { question: "Discuss pricing", persona_count: 1, answered_count: 1, distinct_member_count: 4, synthesis: { overview: "Both favor annual" } },
          links: [],
          attachments: [],
        },
      },
      {
        body: {
          id: "turn-1v1",
          seq: 3,
          question: "Solo?",
          answer: "Solo reply only",
          links: [],
          attachments: [],
        },
      },
      { body: { link_id: "link-1", kind: "evidence", anchor: "quote-1", payload: { quote: "Original interview quote" } } },
      { body: { id: "share-1", token: "tok_secret_123" } },
      { status: 204, body: {} },
    )
    await run("chat", "start", "p1")
    await run("chat", "group", "p1", "p2")
    expect(calls[1]?.body).toEqual({ kind: "group_discussion", persona_ids: ["p1", "p2"] })
    expect(stdout).toContain("Alice (p1)")

    await run("chat", "group", "p1", "p2", "--kind", "multi", "--json")
    expect(calls[2]?.body).toEqual({ kind: "multi", persona_ids: ["p1", "p2"] })

    // Modern group turn whose answer is the concatenation of speeches omits duplicate [Summary]
    await runFresh("chat", "turn", "sess-g", "turn-g1")
    expect(stdout).toContain("[Alice]\nI like it")
    expect(stdout).toContain("[Bob]\nLooks solid")
    expect(stdout).not.toContain("[Summary]")
    expect(stdout).toContain("[link-1] evidence: quote-1")

    // Legacy run_discussion turn with independent synthesis preserves [Summary]
    await runFresh("chat", "turn", "sess-g", "turn-legacy-disc")
    expect(stdout).toContain("[Alice · independent]\nAnnual saves money")
    expect(stdout).toContain("[Summary]\nOverall consensus: both favor annual discount.")

    await runFresh("chat", "turn", "sess-1", "turn-1v1")
    expect(stdout).toContain("Solo reply only")
    expect(stdout).not.toContain("[Summary]")

    await runFresh("chat", "link", "sess-1", "t1", "link-1", "--json")
    expect(JSON.parse(stdout).link_id).toBe("link-1")

    await runFresh("chat", "share", "create", "sess-1", "--turns", "t1")
    expect(stdout).toContain("share-1")
    expect(stdout).toContain("Share URL")
    expect(stdout).toContain("https://mizzen.top/persona/share#token=tok_secret_123")
    expect(stdout).toContain("tok_secret_123")

    // Verify chat ask --help documents <question> ordering before --attach/--personas
    const helpProgram = new Command()
    registerPersonaCommand(helpProgram)
    const chatAskCmd = helpProgram.commands[0]?.commands.find((c) => c.name() === "chat")?.commands.find((c) => c.name() === "ask")
    const helpText = chatAskCmd?.helpInformation() ?? ""
    expect(helpText).toContain("--attach")
    expect(helpText).toContain("--personas")
    expect(helpText).toContain("before --attach/--personas")

    await run("chat", "share", "revoke", "sess-1", "share-1")

    expect(calls.map((c) => [c.method, new URL(c.url).pathname])).toEqual([
      ["POST", "/open/v1/personas/p1/sessions"],
      ["POST", "/open/v1/personas/group-sessions"],
      ["POST", "/open/v1/personas/group-sessions"],
      ["GET", "/open/v1/personas/sessions/sess-g/turns/turn-g1"],
      ["GET", "/open/v1/personas/sessions/sess-g/turns/turn-legacy-disc"],
      ["GET", "/open/v1/personas/sessions/sess-1/turns/turn-1v1"],
      ["GET", "/open/v1/personas/sessions/sess-1/turns/t1/links/link-1"],
      ["POST", "/open/v1/personas/sessions/sess-1/shares"],
      ["DELETE", "/open/v1/personas/sessions/sess-1/shares/share-1"],
    ])
  })

  test("interview forwards both legacy thread flags and surfaces the server's rejection", async () => {
    const program = new Command()
    registerPersonaCommand(program)
    const research = program.commands[0]?.commands.find(command => command.name() === "research")
    const help = research?.commands.find(command => command.name() === "interview")?.helpInformation()
    expect(help).toContain("--batch-thread-id <uuid>")
    expect(help).toContain("--previous-round-id <uuid>")
    expect(help).toContain("--wait-timeout <seconds>")

    replies.push({ status: 422, body: { error: { code: 422, error_code: "persona_invalid_request", message: "continuing a conversation requires a batch prompt" } } })
    await expect(run("research", "interview", "--personas", personaId, "--project-id", versionId,
      "--batch-thread-id", taskId, "--previous-round-id", snapshot.snapshot_id)).rejects.toThrow("exit:1")
    expect(calls[0]?.body).toMatchObject({
      batch_thread_id: taskId, previous_batch_round_id: snapshot.snapshot_id, spec: { kind: "interview", project_id: versionId },
    })
    expect(stderr).toContain("persona_invalid_request")
  })

  test("research shortcuts construct valid ResearchRequest specs and validate mutual exclusions", async () => {
    const doc = join(dir, "spec.md")
    writeFileSync(doc, "# Feature")

    // Disallowed: --question with --format or --attach must fail before HTTP
    await expect(
      run("research", "ask", "--personas", "p1", "--question", "Why?", "--format", "rating"),
    ).rejects.toThrow("exit:1")
    await expect(
      run("research", "ask", "--personas", "p1", "--prompt", "A", "--question", "B"),
    ).rejects.toThrow("exit:1")
    expect(calls).toHaveLength(0)

    replies.push(
      // interview --wait (backend ResearchResults omits task_id -> CLI injects task_id)
      { status: 202, body: { task_id: "t-res-1" } },
      { body: { id: "t-res-1", status: "succeeded" } },
      { body: { kind: "interview", project_id: personaId, studyguide_version_id: versionId, studyguide_hash: proposalId, participants: [], batch_summary: "Done" } },
      // ask --question
      { status: 202, body: { task_id: "t-res-2" } },
      // review with --attach
      { body: { uploadUrl: "https://storage.example/spec", objectKey: "att/spec.md", contentType: "text/markdown" } },
      { body: {} },
      { status: 202, body: { task_id: "t-res-3" } },
    )

    await run("research", "interview", "--project-id", "proj-9", "--personas", "p1", "p2", "--focus", "Price?", "Trust?", "--wait", "--poll-interval", "0.01", "--json")
    expect(calls[0]?.body).toMatchObject({
      persona_ids: ["p1", "p2"],
      spec: {
        kind: "interview",
        project_id: "proj-9",
        report_focus_questions: ["Price?", "Trust?"],
      },
    })
    expect(new URL(calls[2]!.url).pathname).toBe("/open/v1/personas/research/t-res-1")
    expect(JSON.parse(stdout)).toMatchObject({ task_id: "t-res-1", kind: "interview", batch_summary: "Done" })

    await run("research", "ask", "--personas", "p1", "--question", "Why buy?", "Why churn?")
    expect(calls[3]?.body).toMatchObject({
      persona_ids: ["p1"],
      spec: {
        kind: "batch_qa",
        questions: ["Why buy?", "Why churn?"],
      },
    })

    await run("research", "review", "--personas", "p1", "--objective", "Compare copy", "--question", "Which converts?", "--mode", "compare", "--discuss", "--attach", doc)
    expect(calls[6]?.body).toMatchObject({
      persona_ids: ["p1"],
      spec: {
        kind: "product_review",
        objective: "Compare copy",
        question: "Which converts?",
        target_mode: "compare",
        discuss: true,
        attachments: [{ filename: "spec.md", media_type: "text/markdown", object_key: "att/spec.md" }],
      },
    })
  })

  test("research plan auto-fills idempotency_key and renders plan, get, and rounds", async () => {
    replies.push(
      { body: { action: "run_batch_answer", questions: ["Q1?", { question: "Q2?", mode: "rating", minimum: 1, maximum: 5 }] } },
      { body: { action: "reply", reply: "Please clarify target segment" } },
      {
        body: {
          kind: "batch_qa",
          project_id: null, studyguide_version_id: null, studyguide_hash: null,
          participants: [{ persona_id: "p1", version_id: "v1", version_no: 2, persona_name: "Alice", summary: "Prefers annual plan" }],
          batch_summary: "Most prefer annual billing",
          materials: [{ filename: "pricing.png", media_type: "image/png" }],
        },
      },
      {
        body: {
          research_kind: "product_review",
          persona_ids: ["p1"],
          participants: [],
          rounds: [{
            id: "round-1",
            prompt: "What works best?",
            objective: "Evaluate concept",
            status: "succeeded",
            progress: { phase: "finished", completed: 1, total: 1 },
            error: null,
          }],
          can_continue: true,
        },
      },
    )

    await run("research", "plan", "--input", '{"persona_ids":["p1"],"spec":{"kind":"batch_qa","prompt":"Evaluate pricing"}}')
    const planBody0 = calls[0]?.body as Record<string, unknown>
    expect(String(planBody0["idempotency_key"])).toMatch(UUID_V4_RE)
    expect(planBody0["persona_ids"]).toEqual(["p1"])
    expect(planBody0["spec"]).toEqual({ kind: "batch_qa", prompt: "Evaluate pricing" })
    expect(stdout).toContain("run_batch_answer")
    expect(stdout).toContain("Q1?")

    await run("research", "plan", "--input", '{"idempotency_key":"plan-fixed","persona_ids":["p1"],"spec":{"kind":"batch_qa","prompt":"Hi"}}')
    expect((calls[1]?.body as Record<string, unknown>)["idempotency_key"]).toBe("plan-fixed")

    await runFresh("research", "get", "t-res-1")
    expect(stdout).toContain("Alice")
    expect(stdout).toContain("Prefers annual plan")
    expect(stdout).toContain("[0] pricing.png (image/png)")

    await runFresh("research", "rounds", "t-res-1")
    expect(stdout).toContain("Can Continue")
    expect(stdout).toContain("round-1")
    expect(stdout).toContain("1/1")
    expect(stdout).toContain("Evaluate concept · What works best?")
    expect(stdout).not.toContain("Created")
  })

  test("research material saves binary with --output and prints text without --output", async () => {
    const outPath = join(dir, "chart.png")

    const png = (name: string, bytes: number[]): MockReply => ({
      kind: "binary",
      contentType: "image/png",
      data: new Uint8Array(bytes),
      headers: { "Content-Disposition": `attachment; filename="${name}"` },
    })
    replies.push(
      png("chart.png", [1, 2, 3]),
      png("chart2.png", [4, 5]),
      {
        kind: "binary",
        contentType: "text/markdown; charset=utf-8",
        data: new TextEncoder().encode("# Summary"),
      },
    )

    await run("research", "material", "t-res-1", "0", "--output", outPath, "--json")
    expect(Array.from(readFileSync(outPath))).toEqual([1, 2, 3])
    expect(JSON.parse(stdout)).toMatchObject({ path: outPath, content_type: "image/png", bytes: 3, filename: "chart.png" })
    expect(stderr).toBe("")

    stderr = ""
    await runFresh("research", "material", "t-res-1", "0", "--output", outPath)
    expect(stderr).toContain("Saved material #0")
    expect(Array.from(readFileSync(outPath))).toEqual([4, 5])

    await runFresh("research", "material", "t-res-1", "1")
    expect(stdout).toBe("# Summary\n")
  })

  test("unsaved binary metadata suggests a filename and write failures emit no success", async () => {
    const binary: MockReply = { kind: "binary", contentType: "image/png", data: Uint8Array.of(7) }
    replies.push(binary, binary)
    await run("research", "material", "t", "0", "--json")
    expect(JSON.parse(stdout)).toEqual({
      content_type: "image/png", bytes: 1, saved: false,
      hint: "Pass --output material-0 to save binary content",
    })
    await expect(runFresh("research", "material", "t", "0", "--output", dir, "--json")).rejects.toThrow("exit:1")
    expect(stdout).toBe("")
    expect(stderr).not.toContain("Saved material")
  })

  test("task list/get/usage/retry/cancel hit expected endpoints and surface error hints", async () => {
    replies.push(
      { body: [{ id: "t1", kind: "research", status: "running", progress: { completed: 2, total: 5 } }] },
      { body: { id: "t1", kind: "research", status: "succeeded", stage: "done", progress: { phase: "finished", completed: 2, total: 2 }, error: {} } },
      { body: { total_credits: 12.5, input_tokens: 1000 } },
      { body: { task_id: "t1", status: "queued", generation: 2 } },
      { body: { task_id: "t1", status: "cancelled", generation: 2 } },
      { status: 404, body: { error: { code: 404, error_code: "persona_not_enabled", message: "Persona disabled" } } },
      { status: 409, body: { error: { code: 409, error_code: "persona_disabled", message: "{'error_code': 'persona_disabled'}" } } },
    )

    await run("task", "list", "--research-only", "--limit", "5", "--json")
    const u0 = new URL(calls[0]!.url)
    expect(u0.pathname).toBe("/open/v1/personas/tasks")
    expect(u0.searchParams.get("research_only")).toBe("true")
    expect(u0.searchParams.get("limit")).toBe("5")

    await runFresh("task", "get", "t1")
    expect(stdout).not.toContain("Error")
    expect(stdout).not.toContain("{}")
    await run("task", "usage", "t1")
    await runFresh("task", "retry", "t1")
    expect(stdout).toContain("Generation")
    expect(stdout).toContain("2")
    await run("task", "cancel", "t1")
    expect(calls.slice(1, 5).map((c) => [c.method, new URL(c.url).pathname])).toEqual([
      ["GET", "/open/v1/personas/tasks/t1"],
      ["GET", "/open/v1/personas/tasks/t1/usage"],
      ["POST", "/open/v1/personas/tasks/t1/retry"],
      ["POST", "/open/v1/personas/tasks/t1/cancel"],
    ])

    await expect(run("list")).rejects.toThrow("exit:1")
    expect(stderr).toContain("persona_not_enabled")
    expect(stderr).toContain("workspace administrator")

    stderr = ""
    await expect(run("chat", "start", "p-disabled")).rejects.toThrow("exit:1")
    expect(stderr).toContain("persona_disabled: Persona is disabled")
    expect(stderr).not.toContain("{'error_code'")
    expect(stderr).toContain("Hint:")
  })
})
