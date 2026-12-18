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
  MAX_PERSONA_ATTACHMENT_BYTES,
  PERSONA_ATTACHMENT_MEDIA_TYPES,
  readJsonInput,
  resolveIdempotencyKey,
  resolvePersonaAttachmentMediaType,
  resolveRequestId,
  uploadPersonaAttachment,
  validatePersonaAttachmentFile,
  waitForPersonaTask,
} from "./helpers"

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

beforeEach(() => {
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
    const hdrs: Record<string, string> = {}
    new Headers(options?.headers).forEach((v, k) => {
      hdrs[k.toLowerCase()] = v
    })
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
      headers: hdrs,
    })

    const next = replies.shift()
    if (!next) throw new Error(`Unexpected request: ${options?.method ?? "GET"} ${String(url)}`)

    if (next.kind === "throw") {
      throw next.error
    }

    if (next.kind === "text") {
      return new Response(next.text, {
        status: next.status ?? 200,
        statusText: next.statusText ?? "",
        headers: next.headers,
      })
    }

    if (next.kind === "sse") {
      const encoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of next.chunks) controller.enqueue(encoder.encode(chunk))
          controller.close()
        },
      })
      return new Response(stream, {
        status: next.status ?? 200,
        headers: { "Content-Type": "text/event-stream", ...next.headers },
      })
    }

    if (next.kind === "binary") {
      return new Response(Buffer.from(next.data), {
        status: next.status ?? 200,
        headers: { "Content-Type": next.contentType, ...next.headers },
      })
    }

    const status = next.status ?? 200
    if (status === 204) {
      return new Response(null, { status: 204, headers: next.headers })
    }
    return Response.json(next.body, { status, headers: next.headers })
  }) as typeof fetch)
})

afterEach(() => mock.restore())

async function run(...args: string[]): Promise<void> {
  const program = new Command()
  registerPersonaCommand(program)
  await program.parseAsync(["persona", ...args], { from: "user" })
}

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe("persona helpers", () => {
  test("readJsonInput handles --input, --file, stdin '-', and mutual exclusion", () => {
    const dir = mkdtempSync(join(tmpdir(), "mizzen-persona-json-"))
    const file = join(dir, "payload.json")
    writeFileSync(file, '{"name":"Alpha"}')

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

  test("attachment validation covers all 15 media types, empty files, and 20MB limit", () => {
    expect(resolvePersonaAttachmentMediaType("a.jpg")).toBe("image/jpeg")
    expect(resolvePersonaAttachmentMediaType("a.JPEG")).toBe("image/jpeg")
    expect(resolvePersonaAttachmentMediaType("a.png")).toBe("image/png")
    expect(resolvePersonaAttachmentMediaType("a.webp")).toBe("image/webp")
    expect(resolvePersonaAttachmentMediaType("a.mp3")).toBe("audio/mpeg")
    expect(resolvePersonaAttachmentMediaType("a.m4a")).toBe("audio/mp4")
    expect(resolvePersonaAttachmentMediaType("a.wav")).toBe("audio/wav")
    expect(resolvePersonaAttachmentMediaType("a.webm")).toBe("audio/webm")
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
    expect(new Set(Object.values(PERSONA_ATTACHMENT_MEDIA_TYPES)).size).toBe(15)
    expect(() => resolvePersonaAttachmentMediaType("clip.mp4")).toThrow("Unsupported attachment file type")

    const dir = mkdtempSync(join(tmpdir(), "mizzen-persona-attach-"))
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
    expect(formatTaskError({ retryable: false })).toBe('{"retryable":false}')
  })

  test("uploadPersonaAttachment wraps PUT network failures and surfaces error.cause", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mizzen-persona-put-err-"))
    const txtFile = join(dir, "note.txt")
    writeFileSync(txtFile, "hello")

    const cause = Object.assign(new Error("getaddrinfo ENOTFOUND storage.example"), { code: "ENOTFOUND" })
    const fetchErr = new TypeError("fetch failed")
    ;(fetchErr as Error & { cause?: unknown }).cause = cause

    replies.push(
      { body: { uploadUrl: "https://storage.example/put", objectKey: "att/note.txt", contentType: "text/plain" } },
      { kind: "throw", error: fetchErr },
    )

    await expect(uploadPersonaAttachment(txtFile, new MizzenClient())).rejects.toThrow(
      /Network error uploading attachment note\.txt: fetch failed \(ENOTFOUND: getaddrinfo ENOTFOUND storage\.example\)/,
    )
  })
})

describe("waitForPersonaTask", () => {
  test("polls queued -> running -> succeeded and prints Task ID before polling", async () => {
    replies.push(
      { body: { id: "task-1", kind: "build", status: "queued", stage: "init", progress: 0 } },
      { body: { id: "task-1", kind: "build", status: "running", stage: "synthesizing", progress: 0.5 } },
      { body: { id: "task-1", kind: "build", status: "succeeded", stage: "done", progress: 100, result: { persona_id: "p1" } } },
    )
    const task = await waitForPersonaTask(new MizzenClient(), "task-1", { pollIntervalMs: 1, timeoutMs: 5_000 })
    expect(task.status).toBe("succeeded")
    expect(task.result).toEqual({ persona_id: "p1" })
    expect(stderr).toContain("Waiting for persona task task-1")
    expect(stderr).toContain("queued")
    expect(stderr).toContain("50%")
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

  test("preserves task_id, recovery command, and HTTP status after exhausting transient retries", async () => {
    const sleeps: number[] = []
    replies.push(
      { kind: "text", status: 503, text: "", statusText: "" },
      { kind: "text", status: 503, text: "", statusText: "" },
      { kind: "text", status: 503, text: "", statusText: "" },
      { kind: "text", status: 503, text: "", statusText: "" },
      { kind: "text", status: 503, text: "", statusText: "" },
    )
    try {
      await waitForPersonaTask(new MizzenClient(), "task-503", {
        pollIntervalMs: 1,
        timeoutMs: 60_000,
        sleep: async (ms) => {
          sleeps.push(ms)
        },
      })
      throw new Error("Expected waitForPersonaTask to fail")
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError)
      const apiErr = err as ApiError
      expect(apiErr.status).toBe(503)
      expect(apiErr.detail).toContain("HTTP 503")
      expect(apiErr.detail).toContain("task-503")
      expect(apiErr.detail).toContain("mizzen-cli persona task get task-503")
    }
    expect(sleeps).toEqual([1000, 2000, 4000, 8000])
    expect(calls).toHaveLength(5)
  })

  test("fails immediately on non-transient error while preserving task_id and recovery command", async () => {
    const sleeps: number[] = []
    replies.push({
      status: 404,
      body: { error: { code: 404, error_code: "persona_task_not_found", message: "{'error_code': 'persona_task_not_found'}" } },
    })
    try {
      await waitForPersonaTask(new MizzenClient(), "task-404", {
        pollIntervalMs: 1,
        timeoutMs: 60_000,
        sleep: async (ms) => {
          sleeps.push(ms)
        },
      })
      throw new Error("Expected waitForPersonaTask to fail")
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError)
      const apiErr = err as ApiError
      expect(apiErr.status).toBe(404)
      expect(apiErr.code).toBe("persona_task_not_found")
      expect(apiErr.detail).toContain("task-404")
      expect(apiErr.detail).toContain("mizzen-cli persona task get task-404")
    }
    expect(sleeps).toEqual([])
    expect(calls).toHaveLength(1)
  })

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

  test("times out with task_id and follow-up command hint", async () => {
    replies.push(
      { body: { id: "task-slow", status: "running", progress: 10 } },
      { body: { id: "task-slow", status: "running", progress: 20 } },
      { body: { id: "task-slow", status: "running", progress: 30 } },
    )
    await expect(
      waitForPersonaTask(new MizzenClient(), "task-slow", { pollIntervalMs: 15, timeoutMs: 25 }),
    ).rejects.toThrow("Timed out waiting for persona task task-slow")
  })
})

describe("persona asset, version, and background commands", () => {
  test("list sends repeated sample_ids and emits valid JSON with --json", async () => {
    replies.push({
      body: {
        items: [{ id: "p1", readable_id: 101, name: "咖啡重度用户", status: "ready", current_version_id: "v1" }],
        next_after: "cursor-2",
        total: 12,
      },
    })
    await run("list", "--name", "咖啡", "--sample-ids", "s1", "s2", "--limit", "5", "--after", "cursor-1", "--json")
    const u = new URL(calls[0]!.url)
    expect(u.pathname).toBe("/open/v1/personas")
    expect(u.searchParams.get("name")).toBe("咖啡")
    expect(u.searchParams.get("limit")).toBe("5")
    expect(u.searchParams.get("after")).toBe("cursor-1")
    expect(u.searchParams.getAll("sample_ids")).toEqual(["s1", "s2"])
    expect(JSON.parse(stdout).items[0].readable_id).toBe(101)

    // Verify human table handles integer readable_id cleanly
    stdout = ""
    replies.push({
      body: {
        items: [{ id: "p1", readable_id: 101, name: "咖啡重度用户", status: "ready", current_version_id: "v1" }],
        next_after: null,
        total: 1,
      },
    })
    await run("list")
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
    stdout = ""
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
    await run("catalog")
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

    stdout = ""
    await run("delete", "p1", "--yes", "--json")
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
    stdout = ""
    await run("background", "get", "p-empty", "--json")
    expect(stdout.trim()).toBe("null")

    // Toggle without content when background is null fails cleanly
    replies.push({ body: null })
    await expect(run("background", "set", "p-empty", "--disabled")).rejects.toThrow("exit:1")
    expect(stderr).toContain("no existing background")

    // Toggle single persona preserves content and prints revision from { "<id>": revision }
    stdout = ""
    replies.push(
      { body: { revision: 2, content: "Keep me", enabled: true } },
      { body: { p1: 3 } },
      { body: { p1: 4, p2: 1 } },
    )
    await run("background", "set", "p1", "--disabled")
    expect(calls[3]?.method).toBe("GET")
    expect(calls[4]?.method).toBe("PUT")
    expect(new URL(calls[4]!.url).pathname).toBe("/open/v1/personas/p1/background")
    expect(calls[4]?.body).toEqual({ content: "Keep me", enabled: false })
    expect(stdout).toContain("3")

    stdout = ""
    await run("background", "set", "p1", "p2", "--content", "New shared context", "--enabled", "--json")
    expect(calls[5]?.method).toBe("PUT")
    expect(new URL(calls[5]!.url).pathname).toBe("/open/v1/personas/backgrounds")
    expect(calls[5]?.body).toEqual({
      persona_ids: ["p1", "p2"],
      content: "New shared context",
      enabled: true,
    })
    expect(JSON.parse(stdout)).toEqual({ p1: 4, p2: 1 })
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

describe("persona sample, estimate, build, update, and grouping commands", () => {
  test("sample projects, tags, and search match exact backend schemas", async () => {
    replies.push(
      { body: { items: [{ id: "proj-1", title: "Coffee Study" }] } },
      {
        body: {
          items: [{
            id: "tag-1",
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
      { body: { items: [{ id: "s1", name: "Alice" }], next_after: null, total: 1 } },
    )
    await run("sample", "projects")
    expect(stdout).toContain("Coffee Study")

    stdout = ""
    await run("sample", "tags")
    expect(stdout).toContain("Demographics")
    expect(stdout).toContain("18-24, 25-34")

    stdout = ""
    await run("sample", "search", "--project-id", "proj-1", "--search", "latte", "--include-inferred", "--limit", "20", "--json")

    expect(new URL(calls[0]!.url).pathname).toBe("/open/v1/personas/samples/projects")
    expect(new URL(calls[1]!.url).pathname).toBe("/open/v1/personas/samples/tags")
    const u3 = new URL(calls[2]!.url)
    expect(u3.pathname).toBe("/open/v1/personas/samples/search")
    expect(u3.searchParams.get("limit")).toBe("20")
    expect(calls[2]?.body).toEqual({
      search: "latte",
      project_ids: ["proj-1"],
      include_inferred: true,
    })

    // Human table renders backend Candidate fields sample_id and project_ids[]
    stdout = ""
    replies.push({
      body: {
        items: [
          {
            sample_id: "11111111-1111-4111-8111-111111111111",
            name: "fgd-09-004",
            project_ids: ["22222222-2222-4222-8222-222222222222"],
            tags: [{ tag_id: "t1", value: "A" }],
          },
          {
            id: "legacy-s2",
            name: "Bob",
            project_title: "Legacy Study",
            tags: [],
          },
        ],
        next_after: null,
        total: 2,
      },
    })
    await run("sample", "search", "--limit", "5")
    expect(stdout).toContain("11111111-1111-4111-8111-111111111111")
    expect(stdout).toContain("22222222-2222-4222-8222-222222222222")
    expect(stdout).toContain("legacy-s2")
    expect(stdout).toContain("Legacy Study")
  })

  test("estimate supports both shortcut flags and raw --input JSON and blocks --include-balance on unsupported kinds", async () => {
    // Reject --include-balance flag AND raw JSON include_balance for research and grouping_start before HTTP
    await expect(
      run("estimate", "--input", '{"kind":"research","persona_ids":["p1"],"spec":{"kind":"batch_qa","questions":["q"]}}', "--include-balance"),
    ).rejects.toThrow("exit:1")
    expect(stderr).toContain("--include-balance / include_balance is only supported for build, update, grouping_confirm")
    expect(stderr).toContain("mizzen-cli credits")
    expect(calls).toHaveLength(0)

    stderr = ""
    await expect(
      run("estimate", "--input", '{"kind":"grouping_start","sample_count":10}', "--include-balance"),
    ).rejects.toThrow("exit:1")
    expect(stderr).toContain('got kind "grouping_start"')
    expect(calls).toHaveLength(0)

    stderr = ""
    await expect(
      run("estimate", "--input", '{"kind":"research","persona_ids":["p1"],"spec":{"kind":"batch_qa","questions":["q"]},"include_balance":true}'),
    ).rejects.toThrow("exit:1")
    expect(stderr).toContain('got kind "research"')
    expect(stderr).toContain("mizzen-cli credits")
    expect(calls).toHaveLength(0)

    stderr = ""
    await expect(
      run("estimate", "--input", '{"kind":"grouping_start","sample_count":10,"include_balance":true}'),
    ).rejects.toThrow("exit:1")
    expect(stderr).toContain('got kind "grouping_start"')
    expect(stderr).toContain("mizzen-cli credits")
    expect(calls).toHaveLength(0)

    replies.push(
      {
        body: {
          kind: "exact_formula",
          min_credits: 45,
          max_credits: 45,
          record_count: 2,
          group_count: 3,
          available_credits: 500,
          sufficient: true,
          billing_channel: "wallet",
        },
      },
      {
        body: {
          kind: "exact_formula",
          min_credits: 20,
          max_credits: 20,
          available_credits: 500,
          sufficient: true,
        },
      },
      {
        body: {
          kind: "range",
          min_credits: 80,
          max_credits: 120,
          sufficient: true,
        },
      },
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

    stdout = ""
    await run("estimate", "--input", '{"kind":"build","sample_ids":["s1"]}', "--include-balance", "--json")
    expect(calls[1]?.body).toEqual({ kind: "build", sample_ids: ["s1"], include_balance: true })

    stdout = ""
    await run("estimate", "--input", '{"kind":"research","persona_ids":["p1"]}')
    expect(calls[2]?.body).toEqual({ kind: "research", persona_ids: ["p1"] })
    expect(stdout).toContain("Min Credits")
    expect(stdout).toContain("120")
  })

  test("build sends strict brief + auto idempotency_key and supports --wait", async () => {
    replies.push(
      { status: 202, body: { task_id: "t-build-1", status: "queued" } },
      { body: { id: "t-build-1", kind: "build", status: "succeeded", result: { persona_id: "p-new" } } },
    )
    await run("build", "--name", "Tech Early Adopter", "--sample-ids", "s1", "s2", "--purpose", "Pricing", "--focus", "Retention", "--wait", "--poll-interval", "0.01", "--json")

    expect(new URL(calls[0]!.url).pathname).toBe("/open/v1/personas/builds")
    const reqBody = calls[0]!.body as Record<string, unknown>
    expect(reqBody["name"]).toBe("Tech Early Adopter")
    expect(reqBody["sample_ids"]).toEqual(["s1", "s2"])
    expect(reqBody["brief"]).toEqual({ purpose: "Pricing", focus: "Retention" })
    expect(String(reqBody["idempotency_key"])).toMatch(UUID_V4_RE)
    expect(new URL(calls[1]!.url).pathname).toBe("/open/v1/personas/tasks/t-build-1")
    expect(JSON.parse(stdout).result.persona_id).toBe("p-new")
  })

  test("update preview and run hit expected paths", async () => {
    replies.push(
      { body: { final_count: 3 } },
      { status: 202, body: { task_id: "t-upd-1", status: "queued" } },
    )
    await run("update", "preview", "p1", "--include", "s3", "--exclude", "s1", "--include-sources")
    await run("update", "run", "p1", "--base-version", "v1", "--sample-ids", "s2", "s3", "--idempotency-key", "idem-upd")

    const u1 = new URL(calls[0]!.url)
    expect(u1.pathname).toBe("/open/v1/personas/p1/updates/preview")
    expect(u1.searchParams.get("include_sources")).toBe("true")
    expect(calls[0]?.body).toEqual({ include: ["s3"], exclude: ["s1"] })

    expect(new URL(calls[1]!.url).pathname).toBe("/open/v1/personas/p1/updates")
    expect(calls[1]?.body).toEqual({
      base_version_id: "v1",
      sample_ids: ["s2", "s3"],
      idempotency_key: "idem-upd",
    })
  })

  test("grouping explore, start --wait (fetches proposal), and confirm --wait ({ task_id }) work end-to-end", async () => {
    replies.push(
      {
        body: {
          status: "ok",
          total_samples: 10,
          sampled_count: 10,
          dimensions_used: ["price", "frequency"],
          archetypes: [{ archetype_id: "arch-1", name: "Budget", summary: "Price first", estimated_total_count: 6 }],
          estimated_outlier_count: 0,
          rationale: "Clear separation",
        },
      },
      { status: 202, body: { task_id: "t-grp-1" } },
      { body: { id: "t-grp-1", status: "succeeded" } },
      { body: { status: "awaiting_confirmation", proposal_id: "prop-1", groups: [{ name: "G1", sample_ids: ["s1", "s2"] }] } },
      { status: 202, body: { task_id: "t-batch-1" } },
      { body: { id: "t-batch-1", kind: "batch_build", status: "succeeded", result: { persona_ids: ["p-new-1"] } } },
    )

    await run("grouping", "explore", "--sample-ids", "s1", "s2", "--focus-dimensions", "price", "frequency", "--target-cluster-count", "3")
    expect(new URL(calls[0]!.url).pathname).toBe("/open/v1/personas/grouping/explore")
    expect(calls[0]?.body).toEqual({
      sample_ids: ["s1", "s2"],
      focus_dimensions: ["price", "frequency"],
      target_cluster_count: 3,
    })
    expect(stdout).toContain("arch-1")
    expect(stdout).toContain("Clear separation")

    stdout = ""
    await run("grouping", "start", "--sample-ids", "s1", "s2", "--auto-explore", "--wait", "--poll-interval", "0.01", "--json")
    expect(new URL(calls[1]!.url).pathname).toBe("/open/v1/personas/grouping")
    expect((calls[1]!.body as Record<string, unknown>)["auto_explore"]).toBe(true)
    expect(String((calls[1]!.body as Record<string, unknown>)["idempotency_key"])).toMatch(UUID_V4_RE)
    expect(new URL(calls[2]!.url).pathname).toBe("/open/v1/personas/tasks/t-grp-1")
    expect(new URL(calls[3]!.url).pathname).toBe("/open/v1/personas/grouping/t-grp-1")
    expect(JSON.parse(stdout)).toMatchObject({ task_id: "t-grp-1", proposal_id: "prop-1" })

    stdout = ""
    await run("grouping", "confirm", "t-grp-1", "--input", '{"proposal_id":"prop-1","groups":[{"name":"G1","sample_ids":["s1","s2"]}]}', "--wait", "--poll-interval", "0.01", "--json")
    expect(new URL(calls[4]!.url).pathname).toBe("/open/v1/personas/grouping/t-grp-1/confirm")
    expect(calls[4]?.body).toEqual({
      proposal_id: "prop-1",
      groups: [{ name: "G1", sample_ids: ["s1", "s2"] }],
    })
    expect(new URL(calls[5]!.url).pathname).toBe("/open/v1/personas/tasks/t-batch-1")
    expect(JSON.parse(stdout).id).toBe("t-batch-1")
  })

  test("grouping get renders nested proposal.groups with group_id, member_ids, proposal.status, and unassigned_ids", async () => {
    replies.push({
      body: {
        task_id: "t-grp-nested",
        status: "succeeded",
        proposal_id: "a".repeat(64),
        proposal: {
          status: "awaiting_confirmation",
          explanation: "Split by price sensitivity",
          unassigned_ids: ["s5"],
          groups: [
            { group_id: "G01", name: "预算敏感型", member_ids: ["s1", "s2", "s3"] },
            { group_id: "G02", name: "体验优先型", member_ids: ["s4"] },
          ],
        },
      },
    })
    await run("grouping", "get", "t-grp-nested")
    expect(stdout).toContain("t-grp-nested")
    expect(stdout).toContain("awaiting_confirmation")
    expect(stdout).toContain("Unassigned")
    expect(stdout).toContain("G01")
    expect(stdout).toContain("预算敏感型")
    expect(stdout).toContain("3")
    expect(stdout).toContain("G02")
    expect(stdout).toContain("体验优先型")
  })
})

describe("persona attachment, chat, research, and task commands", () => {
  test("attachment upload renders human table by default and pure JSON with empty stderr under --json", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mizzen-persona-up-"))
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

    stdout = ""
    stderr = ""
    await run("attachment", "upload", audioFile, "--json")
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

  test("chat ask streams SSE by default with attachments and supports --no-stream", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mizzen-persona-chat-"))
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

    await run("chat", "ask", "sess-1", "What do you think?", "--attach", imgFile, "--personas", "p1", "p2", "--request-id", "req-fixed", "--json")
    const askCall = calls[2]!
    const u = new URL(askCall.url)
    expect(u.pathname).toBe("/open/v1/personas/sessions/sess-1/turns")
    expect(u.searchParams.get("stream")).toBe("true")
    expect(askCall.body).toEqual({
      request_id: "req-fixed",
      question: "What do you think?",
      attachments: [{ filename: "mock.png", media_type: "image/png", object_key: "att/mock.png" }],
      persona_ids: ["p1", "p2"],
    })
    expect(stderr).toContain("drafting")
    expect(JSON.parse(stdout).answer).toBe("Looks clean!")

    stdout = ""
    await run("chat", "ask", "sess-1", "Follow-up?", "--no-stream", "--json")
    const u2 = new URL(calls[3]!.url)
    expect(u2.searchParams.get("stream")).toBe("false")
    expect(String((calls[3]!.body as Record<string, unknown>)["request_id"])).toMatch(UUID_V4_RE)
    expect(JSON.parse(stdout).answer).toBe("Non-stream reply")
  })

  test("chat session lifecycle, group kind validation, speeches, link, and share { id, token } create/revoke", async () => {
    await expect(run("chat", "group", "p1", "p2", "--kind", "invalid")).rejects.toThrow("exit:1")
    expect(calls).toHaveLength(0)
    expect(stderr).toContain("multi or group_discussion")

    replies.push(
      { body: { id: "sess-1", persona_id: "p1", version_id: "v1", created_at: "2026-12-07T00:00:00Z" } },
      {
        body: {
          id: "sess-g",
          kind: "group_discussion",
          participants: [{ persona_id: "p1", version_id: "v1" }, { persona_id: "p2", version_id: "v2" }],
          participant_names: { p1: "Alice", p2: "Bob" },
          created_at: "2026-12-07T00:00:00Z",
        },
      },
      {
        body: {
          id: "sess-m",
          kind: "multi",
          participants: [{ persona_id: "p1", version_id: "v1" }, { persona_id: "p2", version_id: "v2" }],
          created_at: "2026-12-07T00:00:00Z",
        },
      },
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
          discussion: { question: "Discuss pricing", persona_count: 1, answered_count: 1, distinct_member_count: 4, synthesis: "Both favor annual" },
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
    stdout = ""
    await run("chat", "turn", "sess-g", "turn-g1")
    expect(stdout).toContain("[Alice]\nI like it")
    expect(stdout).toContain("[Bob]\nLooks solid")
    expect(stdout).not.toContain("[Summary]")
    expect(stdout).toContain("[link-1] evidence: quote-1")

    // Legacy run_discussion turn with independent synthesis preserves [Summary]
    stdout = ""
    await run("chat", "turn", "sess-g", "turn-legacy-disc")
    expect(stdout).toContain("[Alice · independent]\nAnnual saves money")
    expect(stdout).toContain("[Summary]\nOverall consensus: both favor annual discount.")

    stdout = ""
    await run("chat", "turn", "sess-1", "turn-1v1")
    expect(stdout).toContain("Solo reply only")
    expect(stdout).not.toContain("[Summary]")

    stdout = ""
    await run("chat", "link", "sess-1", "t1", "link-1", "--json")
    expect(JSON.parse(stdout).link_id).toBe("link-1")

    stdout = ""
    await run("chat", "share", "create", "sess-1", "--turns", "t1")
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

  test("research shortcuts construct valid ResearchRequest specs and validate mutual exclusions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mizzen-persona-res-"))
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
      { body: { kind: "interview", participants: [], batch_summary: "Done" } },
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
          project_id: null,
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

    stdout = ""
    await run("research", "get", "t-res-1")
    expect(stdout).toContain("Alice")
    expect(stdout).toContain("Prefers annual plan")
    expect(stdout).toContain("[0] pricing.png (image/png)")

    stdout = ""
    await run("research", "rounds", "t-res-1")
    expect(stdout).toContain("Can Continue")
    expect(stdout).toContain("round-1")
    expect(stdout).toContain("1/1")
    expect(stdout).toContain("Evaluate concept · What works best?")
    expect(stdout).not.toContain("Created")
  })

  test("research material saves binary with --output and prints text without --output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mizzen-persona-mat-"))
    const outPath = join(dir, "chart.png")

    replies.push(
      {
        kind: "binary",
        contentType: "image/png",
        data: new Uint8Array([1, 2, 3]),
        headers: { "Content-Disposition": 'attachment; filename="chart.png"' },
      },
      {
        kind: "binary",
        contentType: "image/png",
        data: new Uint8Array([4, 5]),
        headers: { "Content-Disposition": 'attachment; filename="chart2.png"' },
      },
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

    stdout = ""
    stderr = ""
    await run("research", "material", "t-res-1", "0", "--output", outPath)
    expect(stderr).toContain("Saved material #0")

    stdout = ""
    await run("research", "material", "t-res-1", "1")
    expect(stdout).toBe("# Summary\n")
  })

  test("task list/get/usage/retry/cancel hit expected endpoints and surface error hints", async () => {
    replies.push(
      { body: [{ id: "t1", kind: "research", status: "running", progress: 40 }] },
      { body: { id: "t1", kind: "research", status: "succeeded", stage: "done", progress: 100, error: {} } },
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

    stdout = ""
    await run("task", "get", "t1")
    expect(stdout).not.toContain("Error")
    expect(stdout).not.toContain("{}")
    await run("task", "usage", "t1")
    stdout = ""
    await run("task", "retry", "t1")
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
