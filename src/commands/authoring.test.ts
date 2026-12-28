import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { Command } from "commander"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as auth from "../auth"
import * as config from "../config"
import { ConfigSchema } from "../types/config"
import { handleError } from "../errors"
import { parseConfigJson, registerInterviewsCommand } from "./interviews"
import { mediaContentType, registerMediaCommand } from "./media"
import { mergeScaleValueLabels, parseLogic, parsePlannedMinutes, registerOutlineCommand } from "./questions"
import { registerWalletCommand } from "./wallet"

type Call = { method: string; url: string; body: unknown; contentType: string | null }
let calls: Call[]
let responses: Array<{ status?: number; body: unknown }>
let stdout: string
let stderr: string

beforeEach(() => {
  calls = []
  responses = []
  stdout = ""
  stderr = ""
  spyOn(config, "loadConfig").mockReturnValue(ConfigSchema.parse({}))
  spyOn(auth, "loadApiKey").mockReturnValue("test-key")
  spyOn(process.stderr, "write").mockImplementation((chunk: any) => { stderr += String(chunk); return true })
  spyOn(process.stdout, "write").mockImplementation((chunk: any) => { stdout += String(chunk); return true })
  spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit:${code}`) })
  spyOn(globalThis, "fetch").mockImplementation((async (url: URL | RequestInfo, options?: RequestInit) => {
    const headers = new Headers(options?.headers)
    const raw = options?.body
    calls.push({
      method: options?.method ?? "GET",
      url: String(url),
      body: typeof raw === "string" ? JSON.parse(raw) : raw,
      contentType: headers.get("Content-Type"),
    })
    const next = responses.shift()
    if (!next) throw new Error(`Unexpected request ${String(url)}`)
    return Response.json(next.body, { status: next.status ?? 200 })
  }) as typeof fetch)
})
afterEach(() => mock.restore())

async function run(...args: string[]) {
  const program = new Command()
  registerInterviewsCommand(program)
  registerOutlineCommand(program)
  registerMediaCommand(program)
  registerWalletCommand(program)
  // Same as main(): command errors surface through handleError.
  await program.parseAsync(args, { from: "user" }).catch(handleError)
}

const path = (call: Call | undefined) => new URL(call!.url).pathname

describe("parsers", () => {
  test("logic must be a JSON object", () => {
    expect(parseLogic('{"executionMode":"hard","showIf":[]}')).toEqual({ executionMode: "hard", showIf: [] })
    expect(() => parseLogic("[]")).toThrow("--logic must be a JSON object")
    expect(() => parseLogic("{")).toThrow("Invalid --logic JSON")
  })

  test("planned minutes and config are validated", () => {
    expect(parsePlannedMinutes("15")).toBe(15)
    expect(() => parsePlannedMinutes("0")).toThrow()
    expect(() => parsePlannedMinutes("1.5")).toThrow()
    expect(parseConfigJson('{"advancedSettings":{"showProgress":true}}')).toEqual({ advancedSettings: { showProgress: true } })
    expect(() => parseConfigJson('"x"')).toThrow("--config must be a JSON object")
  })

  test("media content type comes from the extension", () => {
    expect(mediaContentType("a/Card.PNG")).toBe("image/png")
    expect(mediaContentType("clip.mp4")).toBe("video/mp4")
    expect(() => mediaContentType("notes.txt")).toThrow("Unsupported file type")
  })

  test("scale value labels outside the new range are dropped, others kept", () => {
    const next = { minLabel: "低", maxLabel: "高", minValue: 1, maxValue: 4 }
    expect(mergeScaleValueLabels(next, { valueLabels: { "2": "较低", "4": "满分", "6": "旧" } }))
      .toEqual({ ...next, valueLabels: { "2": "较低" } })
    expect(mergeScaleValueLabels(next, { valueLabels: { "9": "x" } })).toEqual(next)
    expect(mergeScaleValueLabels(next, undefined)).toEqual(next)
  })
})

describe("outline authoring commands", () => {
  test("question update sends logic, clear-logic sends null", async () => {
    responses.push({ body: { action: "updated" } }, { body: { action: "updated" } })
    await run("outline", "question", "update", "s1", "q1", "--logic", '{"executionMode":"hard","showIf":[]}')
    await run("outline", "question", "update", "s1", "q1", "--clear-logic")
    expect(calls.map((c) => [c.method, path(c), c.body])).toEqual([
      ["PATCH", "/open/v1/interviews/s1/questions/q1", { conditionalLogic: { executionMode: "hard", showIf: [] } }],
      ["PATCH", "/open/v1/interviews/s1/questions/q1", { conditionalLogic: null }],
    ])
  })

  test("scale flag update keeps existing in-range value labels", async () => {
    const outline = {
      outline: [{
        id: "sec", readableId: "S1", sectionTitle: "S", sectionType: "flat",
        items: [{
          id: "q1", readableId: "Q1", itemType: "question", questionType: "scale", text: "Rate",
          scaleConfig: { minLabel: "a", maxLabel: "b", minValue: 1, maxValue: 5, valueLabels: { "3": "一般" } },
        }],
      }],
    }
    responses.push({ body: outline }, { body: { action: "updated" } })
    await run(
      "outline", "question", "update", "s1", "q1",
      "--min-label", "差", "--max-label", "好", "--min-value", "1", "--max-value", "7",
    )
    expect(calls[1]?.body).toEqual({
      scaleConfig: { minLabel: "差", maxLabel: "好", minValue: 1, maxValue: 7, valueLabels: { "3": "一般" } },
    })
  })

  test("question update --time-budget alone is left to the server, without reading the outline", async () => {
    responses.push({ body: { action: "updated" } })
    await run("outline", "question", "update", "s1", "q1", "--time-budget", "5")
    expect(calls.map((c) => [c.method, path(c), c.body])).toEqual([
      ["PATCH", "/open/v1/interviews/s1/questions/q1", { timeBudget: 5 }],
    ])
  })

  test("question add defaults open-ended follow-up to light, other types send none", async () => {
    responses.push({ body: { action: "created" } }, { body: { action: "created" } }, { body: { action: "created" } })
    await run("outline", "question", "add", "s1", "sec", "--text", "聊聊你的经历")
    await run("outline", "question", "add", "s1", "sec", "--text", "展开讲讲", "--time-budget", "3")
    await run("outline", "question", "add", "s1", "sec", "--text", "选一个", "--type", "multiple_choice", "--options", "A,B")
    expect(calls[0]?.body).toEqual({ text: "聊聊你的经历", itemType: "question", questionType: "open_ended", followUp: "light" })
    expect(calls[1]?.body).toMatchObject({ followUp: "timed", timeBudget: 3 })
    expect((calls[2]?.body as Record<string, unknown>)["followUp"]).toBeUndefined()
  })

  test("outline edits that touch screening quotas list them and accept --confirm-quota-changes", async () => {
    responses.push(
      { status: 409, body: { error: { code: 409, type: "http_error", error_code: "QUOTA_CHANGE_CONFIRMATION_REQUIRED",
        message: "QUOTA_CHANGE_CONFIRMATION_REQUIRED", removed_question_ids: ["q1"], rescale: false } } },
      { body: { action: "deleted" } },
    )
    await expect(run("outline", "question", "delete", "s1", "q1")).rejects.toThrow("exit:1")
    expect(stderr).toContain("Screening quotas that would be removed (question ids): q1")
    expect(stderr).toContain("re-run the same command with --confirm-quota-changes")
    await run("outline", "question", "delete", "s1", "q1", "--confirm-quota-changes")
    expect(new URL(calls[0]!.url).search).toBe("")
    expect(new URL(calls[1]!.url).searchParams.get("confirm_quota_changes")).toBe("true")
  })

  test("section and option writes forward --confirm-quota-changes", async () => {
    const outline = { outline: [{ id: "sec", readableId: "S1", sectionTitle: "S", sectionType: "flat",
      items: [{ id: "q1", readableId: "Q1", itemType: "question", questionType: "multiple_choice", text: "Pick",
        options: [{ id: "a", text: "A" }, { id: "b", text: "B" }] }] }] }
    responses.push({ body: {} }, { body: outline }, { body: { action: "updated" } })
    await run("outline", "section", "update", "s1", "sec", "-t", "新标题", "--confirm-quota-changes")
    await run("outline", "question", "option", "delete", "s1", "q1", "b", "--confirm-quota-changes")
    expect(calls.map((c) => [c.method, path(c), new URL(c.url).searchParams.get("confirm_quota_changes")])).toEqual([
      ["PATCH", "/open/v1/interviews/s1/sections/sec", "true"],
      ["GET", "/open/v1/interviews/s1/outline", null],
      ["PATCH", "/open/v1/interviews/s1/questions/q1", "true"],
    ])
  })

  test("section add/update send instruction and planned minutes", async () => {
    responses.push({ body: {} }, { body: {} })
    await run("outline", "section", "add", "s1", "-t", "热身", "--instruction", "简短", "--planned-minutes", "10")
    await run("outline", "section", "update", "s1", "sec", "--clear-instruction", "--clear-planned-minutes")
    expect(calls[0]?.body).toEqual({ title: "热身", sectionType: "flat", sectionInstruction: "简短", plannedMinutes: 10 })
    expect(calls[1]?.body).toEqual({ sectionInstruction: null, plannedMinutes: null })
  })

  test("question add saves the question first, then uploads and attaches media", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mizzen-cli-test-"))
    const file = join(dir, "card.png")
    writeFileSync(file, Buffer.from([137, 80, 78, 71]))
    responses.push(
      { body: { action: "created", question: { id: "q9", readableId: "Q9", text: "看图" } } },
      { body: { uploadUrl: "https://upload.example/put?sig=1", publicUrl: "https://cdn.example/card.png" } },
      { body: {} },
      { body: { outline: [{ id: "sec", readableId: "S1", sectionTitle: "S", sectionType: "flat",
        items: [{ id: "q9", readableId: "Q9", itemType: "question", questionType: "open_ended", text: "看图" }] }] } },
      { body: { action: "updated" } },
    )
    await run("outline", "question", "add", "s1", "sec", "--text", "看图", "--follow-up", "light", "--attach", file)
    expect(path(calls[0])).toBe("/open/v1/interviews/s1/sections/sec/questions")
    expect((calls[0]?.body as Record<string, unknown>)["media"]).toBeUndefined()
    expect(path(calls[1])).toBe("/open/v1/interviews/s1/media/sign-upload")
    expect(calls[1]?.body).toEqual({ filename: "card.png", contentType: "image/png" })
    expect(calls[2]?.method).toBe("PUT")
    expect(calls[2]?.url).toBe("https://upload.example/put?sig=1")
    expect(calls[2]?.contentType).toBe("image/png")
    expect(path(calls[3])).toBe("/open/v1/interviews/s1/outline")
    expect(calls[4]?.method).toBe("PATCH")
    expect(path(calls[4])).toBe("/open/v1/interviews/s1/questions/q9")
    expect(calls[4]?.body).toEqual({
      media: [{ url: "https://cdn.example/card.png", name: "card.png", type: "image" }],
    })
  })

  test("attach failure after save keeps the API error hint and the retry command", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mizzen-cli-test-"))
    const file = join(dir, "card.png")
    writeFileSync(file, Buffer.from([137, 80, 78, 71]))
    responses.push(
      { body: { action: "created", question: { id: "q9", readableId: "Q9", text: "看图" } } },
      { status: 403, body: { error: { code: 403, type: "http_error", error_code: "api_scope_missing", message: "Missing scope" } } },
    )
    await expect(run("outline", "question", "add", "s1", "sec", "--text", "看图", "--attach", file)).rejects.toThrow("exit:1")
    expect(stderr).toContain("[403] Question q9 was saved, but attaching files failed: api_scope_missing: Missing scope")
    expect(stderr).toContain("--attach <files...>")
    expect(stderr).toContain("permission scope")
  })

  test("question add rejected by the server uploads nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mizzen-cli-test-"))
    const file = join(dir, "card.png")
    writeFileSync(file, Buffer.from([137, 80, 78, 71]))
    responses.push({ status: 400, body: { error: { code: 400, error_code: "INVALID_STRUCTURED_SHOW_IF_V2", message: "bad" } } })
    await expect(
      run("outline", "question", "add", "s1", "sec", "--text", "看图", "--logic", "{\"showIf\":[]}", "--attach", file),
    ).rejects.toThrow("exit:1")
    expect(calls).toHaveLength(1)
    expect(path(calls[0])).toBe("/open/v1/interviews/s1/sections/sec/questions")
  })

  test("question update rejected by the server uploads nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mizzen-cli-test-"))
    const file = join(dir, "a.png")
    writeFileSync(file, Buffer.from([1]))
    responses.push({ status: 400, body: { error: { code: 400, error_code: "INVALID_STRUCTURED_SHOW_IF_V2", message: "bad" } } })
    await expect(
      run("outline", "question", "update", "s1", "q1", "--logic", "{\"showIf\":[]}", "--attach", file),
    ).rejects.toThrow("exit:1")
    expect(calls.map((c) => c.method)).toEqual(["PATCH"])
  })

  test("question update --attach re-reads media after upload so concurrent additions are kept", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mizzen-cli-test-"))
    const file = join(dir, "b.pdf")
    writeFileSync(file, Buffer.from([37, 80, 68, 70]))
    const outline = {
      outline: [{ id: "sec", readableId: "S1", sectionTitle: "S", sectionType: "flat",
        items: [{ id: "q1", readableId: "Q1", itemType: "question", questionType: "open_ended", text: "Why",
          media: [{ url: "https://cdn.example/old.png", name: "old.png", type: "image" }] }] }],
    }
    const items = outline.outline[0]!.items as Array<Record<string, unknown>>
    const collaboratorMedia = { url: "https://cdn.example/new-by-peer.png", name: "peer.png", type: "image" }
    items[0]!["media"] = [...(items[0]!["media"] as unknown[]), collaboratorMedia]
    responses.push(
      { body: { uploadUrl: "https://upload.example/put?sig=2", publicUrl: "https://cdn.example/b.pdf" } },
      { body: {} },
      { body: outline },
      { body: { action: "updated" } },
    )
    await run("outline", "question", "update", "s1", "q1", "--attach", file)
    expect(calls.map((c) => c.method)).toEqual(["POST", "PUT", "GET", "PATCH"])
    expect(calls[3]?.body).toEqual({
      media: [
        { url: "https://cdn.example/old.png", name: "old.png", type: "image" },
        collaboratorMedia,
        { url: "https://cdn.example/b.pdf", name: "b.pdf", type: "pdf" },
      ],
    })
  })
})

describe("interview lifecycle, collaboration link and credits", () => {
  test("lifecycle commands hit the matching endpoints", async () => {
    responses.push(
      { body: { slug: "copy", title: "T", status: "draft" } },
      { body: { status: "paused" } },
      { body: {} },
    )
    await run("interview", "duplicate", "s1")
    await run("interview", "pause", "s1")
    await run("interview", "translate", "s1", "en")
    expect(calls.map((c) => [c.method, path(c), c.body])).toEqual([
      ["POST", "/open/v1/interviews/s1/duplicate", undefined],
      ["PATCH", "/open/v1/interviews/s1/pause", undefined],
      ["POST", "/open/v1/interviews/s1/languages/en/fill", { mode: "missing" }],
    ])
    expect(stdout).toContain("copy")
  })

  test("update merges --config with mode flags and sends research mode", async () => {
    responses.push({ body: { slug: "s1", title: "T", status: "draft" } })
    await run("interview", "update", "s1", "--research-mode", "idi_live", "--mode", "video", "--config", '{"interviewMode":"text","faceDetection":true}')
    expect(calls[0]?.body).toEqual({
      research_mode: "idi_live",
      config: { interviewMode: "video", faceDetection: true },
    })
  })

  test("an explicit empty --research-mode is sent so the server rejects it", async () => {
    responses.push({ status: 422, body: { error: { code: 422, type: "validation_error", error_code: "VALIDATION_ERROR", message: "Invalid research_mode" } } })
    await expect(run("interview", "update", "s1", "--research-mode", "")).rejects.toThrow("exit:1")
    expect(calls[0]?.body).toEqual({ research_mode: "" })
  })

  test("collab set enables with edit permission and prints link", async () => {
    responses.push({
      body: { configured: true, enabled: true, permission: "edit", url: "https://mizzen.top/interview/s1/join?ct=x", password: "123456" },
    })
    await run("interview", "collab", "set", "s1", "--enable", "--permission", "edit")
    expect(calls[0]?.method).toBe("PUT")
    expect(path(calls[0])).toBe("/open/v1/interviews/s1/collaboration-link")
    expect(calls[0]?.body).toEqual({ enabled: true, permission: "edit" })
    expect(stdout).toContain("join?ct=x")
    expect(stdout).toContain("可编辑")
  })

  test("collab set explains the first-time 409", async () => {
    responses.push({
      status: 409,
      body: { error: { code: 409, type: "http_error", error_code: "COLLABORATION_LINK_NOT_CONFIGURED" } },
    })
    await expect(run("interview", "collab", "set", "s1", "--permission", "edit")).rejects.toThrow("exit:1")
    expect(stderr).toContain("--enable")
  })

  test("collab set does not suggest --enable for a revoked link", async () => {
    responses.push({ status: 409, body: { error: { code: 409, type: "http_error", error_code: "ACCESS_REVOKED" } } })
    await expect(run("interview", "collab", "set", "s1", "--disable")).rejects.toThrow("exit:1")
    expect(stderr).not.toContain("--enable the first time")
  })

  test("create keeps --config modes unless flags are passed; language keys are rejected", async () => {
    responses.push({ body: { slug: "n1", title: "T", status: "draft" } }, { body: { slug: "n2", title: "T", status: "draft" } })
    await run("interview", "create", "-t", "T", "--config", '{"interviewMode":"text","talkMode":"auto"}')
    await run("interview", "create", "-t", "T", "--config", '{"interviewMode":"text"}', "--mode", "video")
    expect((calls[0]?.body as any).config).toMatchObject({ interviewMode: "text", talkMode: "auto" })
    expect((calls[1]?.body as any).config).toMatchObject({ interviewMode: "video", talkMode: "manual" })
    await expect(run("interview", "update", "s1", "--config", '{"availableLanguages":["en"]}')).rejects.toThrow("exit:1")
    expect(calls).toHaveLength(2)
  })

  test("update --tts toggles the TTS object given in --config", async () => {
    responses.push({ body: { slug: "s1", title: "T", status: "draft" } })
    await run("interview", "update", "s1", "--config", '{"tts":{"voice":"nova"}}', "--tts")
    expect(calls).toHaveLength(1)
    expect((calls[0]?.body as any).config).toEqual({ tts: { voice: "nova", enabled: true } })
  })

  test("collab set rejects empty or conflicting flags without a request", async () => {
    await expect(run("interview", "collab", "set", "s1")).rejects.toThrow("exit:1")
    await expect(run("interview", "collab", "set", "s1", "--enable", "--disable")).rejects.toThrow("exit:1")
    await expect(run("interview", "collab", "set", "s1", "--permission", "manage")).rejects.toThrow("exit:1")
    expect(calls).toHaveLength(0)
  })

  test("credits prints the balance, supports --json, and explains a missing scope", async () => {
    const wallet = {
      credits: 1200.5, frozen_credits: 200, available_credits: 1000.5, unbilled_credits: 0.5,
      effective_credits: 1000, bonus_credits: 0, bonus_expires_at: null, currency: "CNY",
    }
    responses.push({ body: wallet }, { body: wallet })
    await run("credits")
    expect(path(calls[0])).toBe("/open/v1/wallet")
    expect(stdout).toContain("1,000")

    stdout = ""
    await run("credits", "--json")
    expect(path(calls[1])).toBe("/open/v1/wallet")
    expect(JSON.parse(stdout)).toEqual(wallet)

    responses.push({ status: 403, body: { error: { code: 403, type: "http_error", error_code: "api_scope_missing" } } })
    await expect(run("credits")).rejects.toThrow("exit:1")
    expect(stderr).toContain("permission scope")

    stderr = ""
    responses.push({ status: 403, body: { error: { code: 403, type: "http_error", error_code: "workspace_suspended" } } })
    await expect(run("credits")).rejects.toThrow("exit:1")
    expect(stderr).not.toContain("billing:read")
  })
})
