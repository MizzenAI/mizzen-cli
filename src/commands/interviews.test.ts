import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { Command } from "commander"
import { buildInterviewConfig, registerInterviewsCommand } from "./interviews"
import * as config from "../config"
import * as auth from "../auth"
import { ConfigSchema } from "../types/config"
import { handleError } from "../errors"
import { MizzenClient } from "../client"
import { publishInterviewAndWait, shareLinkLabel } from "./interviews"
describe("interview field visibility in help", () => {
  for (const name of ["create", "update"]) {
    test(`${name} explains respondent-facing descriptions and internal backgrounds`, () => {
      const program = new Command()
      registerInterviewsCommand(program)
      const interview = program.commands.find(command => command.name() === "interview")!
      const command = interview.commands.find(command => command.name() === name)!
      const help = command.helpInformation().replace(/\s+/g, " ").toLowerCase()

      expect(help).toContain("introduction shown to respondents")
      expect(help).toContain("no internal notes or instructions")
      expect(help).toContain("internal research background")
      expect(help).toContain("not shown on the respondent start page")
      expect(help).not.toContain("internal description")
      expect(command.options.find(option => option.long === "--description")!.attributeName()).toBe("description")
      expect(command.options.find(option => option.long === "--background")!.attributeName()).toBe("background")
    })
  }
})

describe("interview TTS config", () => {
  test("serializes TTS as an object without dropping existing settings", () => {
    expect(buildInterviewConfig({ mode: "audio", talkMode: "manual", tts: true })).toEqual({
      interviewMode: "audio",
      talkMode: "manual",
      tts: { enabled: true },
    })
    expect(buildInterviewConfig(
      { tts: false },
      { enabled: true, speed: 1.2, voiceByLanguage: { zh: { voiceId: "voice-1" } } },
    )).toEqual({
      tts: { enabled: false, speed: 1.2, voiceByLanguage: { zh: { voiceId: "voice-1" } } },
    })
    expect(buildInterviewConfig({ tts: true }, false)).toEqual({ tts: { enabled: true } })
    expect(() => buildInterviewConfig({ tts: true }, [])).toThrow(
      "Interview TTS config must be an object",
    )
  })
})


const published = { slug: "study", status: "active", published_at: "2026-11-14" }
const complete = { locale: "en", status: "complete", missing: 0, total: 3, job: null }
const running = { ...complete, status: "generating", missing: 2, job: { status: "running", done: 1, total: 3, failed_count: 0 } }
let calls: Array<{ path: string; body: unknown }>
let urls: string[]
let responses: Array<{ status?: number; body: unknown }>
let stderr: string
let stdout: string

beforeEach(() => {
  calls = []
  urls = []
  responses = []
  stderr = ""
  stdout = ""
  spyOn(config, "loadConfig").mockReturnValue(ConfigSchema.parse({}))
  spyOn(auth, "loadApiKey").mockReturnValue("test-key")
  spyOn(process.stderr, "write").mockImplementation((chunk: any) => { stderr += String(chunk); return true })
  spyOn(process.stdout, "write").mockImplementation((chunk: any) => { stdout += String(chunk); return true })
  spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit:${code}`) })
  spyOn(globalThis, "fetch").mockImplementation((async (url: URL | RequestInfo, options?: RequestInit) => {
    urls.push(String(url))
    calls.push({ path: new URL(String(url)).pathname, body: options?.body ? JSON.parse(String(options.body)) : undefined })
    const next = responses.shift()
    if (!next) throw new Error("Unexpected request")
    return Response.json(next.body, { status: next.status ?? 200 })
  }) as typeof fetch)
})
afterEach(() => mock.restore())

async function command(...args: string[]) {
  const program = new Command()
  registerInterviewsCommand(program)
  // Same as main(): command errors surface through handleError.
  await program.parseAsync(["interview", ...args], { from: "user" }).catch(handleError)
}
const checkPassed = { body: { error_count: 0, warning_count: 0, issues: [] } }
const inProgress = {
  status: 409,
  body: {
    error: {
      code: 409,
      type: "http_error",
      error_code: "TRANSLATIONS_IN_PROGRESS",
      message: "Translation is still running. Retry publishing after completion.",
      languages: { en: { status: "running", done: 1, total: 3, failed_count: 0 } },
    },
  },
}

describe("atomic interview publish", () => {
  test("default publishes directly with auto_translate without calling /check", async () => {
    responses.push({ body: published })
    await command("publish", "study")
    expect(calls).toHaveLength(1)
    expect(calls[0]?.path).toBe("/open/v1/interviews/study/publish")
    expect(calls[0]?.body).toEqual({ auto_translate: true })
    expect(stdout).toContain("active")
    expect(stderr).toContain("published")
  })

  test("--check runs optional study check before publishing", async () => {
    responses.push(checkPassed, { body: published })
    await command("publish", "study", "--check")
    expect(calls.map(c => c.path)).toEqual([
      "/open/v1/interviews/study/check",
      "/open/v1/interviews/study/publish",
    ])
    expect(calls[1]?.body).toEqual({ auto_translate: true })
    expect(stdout).toContain("active")
    expect(stdout).not.toContain("No errors")
    expect(stderr).toContain("No errors")
  })

  test("strict mode reports per-locale missing counts from real error envelope and exits 1", async () => {
    responses.push({
      status: 409,
      body: {
        error: {
          code: 409,
          type: "http_error",
          error_code: "TRANSLATIONS_INCOMPLETE",
          message: "Complete the missing translations.",
          missing: { en: 3, ja: 2 },
        },
      },
    })
    await expect(command("publish", "study", "--no-auto-translate")).rejects.toThrow("exit:1")
    expect(calls[0]?.body).toEqual({ auto_translate: false })
    expect(stderr).toContain("TRANSLATIONS_INCOMPLETE")
    expect(stderr).toContain("en: missing 3")
    expect(stderr).toContain("ja: missing 2")
    expect(calls).toHaveLength(1)
  })

  test("polls queued and running jobs from backend-api error envelope then retries atomic publish", async () => {
    responses.push(inProgress, { body: { languages: [{ ...running, job: { ...running.job, status: "queued" } }] } },
      { body: { languages: [running] } }, { body: { languages: [complete] } }, { body: published })
    const result = await publishInterviewAndWait(new MizzenClient(), "study", { pollIntervalMs: 1 })
    expect(result).toEqual(published)
    expect(calls.map(c => c.path)).toEqual([
      "/open/v1/interviews/study/publish", "/open/v1/interviews/study/languages", "/open/v1/interviews/study/languages",
      "/open/v1/interviews/study/languages", "/open/v1/interviews/study/publish",
    ])
    expect(calls[4]?.body).toEqual({ auto_translate: true })
    expect(stderr).toContain("1/3")
  })

  test.each(["failed", "incomplete", "empty_draft"])("terminal %s exits 1 and never republishes", async (status) => {
    responses.push(inProgress, { body: { languages: [{ ...running, status, missing: 2,
      failed_targets: [{ hash: "h1", scope: "question-1" }], job: { status: "finished", done: 1, total: 3, failed_count: 2, last_error_code: "TRANSLATION_INVALID" },
    }] } })
    await expect(command("publish", "study")).rejects.toThrow("exit:1")
    expect(stderr).toContain("missing 2")
    expect(stderr).toContain("failed 2")
    expect(stderr).toContain("TRANSLATION_INVALID")
    expect(stderr).toContain("question-1")
    expect(calls).toHaveLength(2)
  })

  test("bounds repeated in-progress responses with one timeout", async () => {
    responses.push(...Array.from({ length: 100 }, (_, index) => index % 2 === 0 ? inProgress : { body: { languages: [complete] } }))
    await expect(publishInterviewAndWait(new MizzenClient(), "study", { timeoutMs: 10, pollIntervalMs: 1 })).rejects.toThrow("timed out")
  })

  test("does not retry unrelated conflicts", async () => {
    responses.push({
      status: 409,
      body: { error: { code: 409, type: "http_error", error_code: "CONTENT_CHANGED", message: "Draft changed" } },
    })
    await expect(publishInterviewAndWait(new MizzenClient(), "study")).rejects.toThrow("CONTENT_CHANGED")
    expect(calls).toHaveLength(1)
  })

  test("study check errors prevent publishing when --check is passed", async () => {
    responses.push({ body: { error_count: 1, warning_count: 0, issues: [
      { severity: "error", short_description: "Q1 is empty", issue_details: "Add text" },
    ] } })
    await expect(command("publish", "study", "--check")).rejects.toThrow("exit:1")
    expect(stderr).toContain("Q1 is empty")
    expect(calls).toHaveLength(1)
    expect(calls[0]?.path).toBe("/open/v1/interviews/study/check")
  })

  test("surfaces structured hard outline validation errors on publish", async () => {
    responses.push({
      status: 400,
      body: {
        error: {
          code: 400,
          type: "http_error",
          error_code: "RANKING_NEEDS_TWO_OPTIONS",
          message: "Q3: Add at least two options to rank.",
          path: "options",
          item_id: "item-q3",
          readable_id: "Q3",
        },
      },
    })
    await expect(command("publish", "study")).rejects.toThrow("exit:1")
    expect(stderr).toContain("RANKING_NEEDS_TWO_OPTIONS")
    expect(stderr).toContain("Q3: Add at least two options to rank.")
    expect(stderr).toContain("Question: Q3 id=item-q3")
  })

  test("surfaces unreachable question rule and source ids on publish", async () => {
    responses.push({
      status: 400,
      body: {
        error: {
          code: 400,
          type: "http_error",
          error_code: "UNREACHABLE_QUESTION",
          message: "Q5: No answer path satisfies the display condition. Check source questions Q1.",
          item_id: "item-q5",
          readable_id: "Q5",
          rule_id: "rule-1",
          source_ids: ["item-q1"],
        },
      },
    })
    await expect(command("publish", "study")).rejects.toThrow("exit:1")
    expect(stderr).toContain("UNREACHABLE_QUESTION")
    expect(stderr).toContain("Question: Q5 id=item-q5")
    expect(stderr).toContain("Condition: rule=rule-1 sources=item-q1")
  })
})

describe("interview check", () => {
  test("groups issues by severity and passes the output language", async () => {
    responses.push({
      body: {
        success: true,
        cached: false,
        error_count: 0,
        warning_count: 0,
        issues: [
          { severity: "warning", short_description: "Tighten Q2 wording", issue_details: "Details" },
          { severity: "recommendation", short_description: "Add warm-up prompt", issue_details: "Details" },
        ],
      },
    })
    await command("check", "study", "--language", "en")
    expect(urls[0]).toContain("language=en")
    expect(stdout).toContain("1 warning(s)")
    expect(stdout).toContain("1 recommendation(s)")
    expect(stdout).toContain("Tighten Q2 wording")
    expect(stdout).toContain("Add warm-up prompt")
  })
})

describe("source language commands", () => {
  for (const name of ["create", "update"]) {
    const args = name === "create" ? [name, "-t", "Study"] : [name, "study"]
    test(`${name} serializes explicit pin and automatic detection`, async () => {
      responses.push({ body: published }, { body: published }, { body: published })
      await command(...args, "--source-language", "en")
      await command(...args, "--auto-source-language")
      await command(...args)
      expect(calls[0]?.body).toMatchObject({ source_language: "en" })
      expect(calls[0]?.body).not.toHaveProperty("source_language_mode")
      expect(calls[1]?.body).toMatchObject({ source_language_mode: "auto" })
      expect(calls[1]?.body).not.toHaveProperty("source_language")
      expect(calls[2]?.body).not.toHaveProperty("source_language")
      expect(calls[2]?.body).not.toHaveProperty("source_language_mode")
    })
    test(`${name} rejects both flags before HTTP`, async () => {
      await expect(command(...args, "--source-language", "en", "--auto-source-language")).rejects.toThrow("exit:1")
      expect(stderr).toContain("cannot be used together")
      expect(calls).toHaveLength(0)
    })
  }
})

test("waits for all locales before reporting terminal failures", async () => {
  const failed = { ...complete, status: "failed", missing: 2, job: { status: "finished", done: 1, total: 3, failed_count: 2 } }
  responses.push(inProgress,
    { body: { languages: [failed, { ...running, locale: "ja" }] } },
    { body: { languages: [failed, { ...complete, locale: "ja" }] } },
  )
  await expect(publishInterviewAndWait(new MizzenClient(), "study", { pollIntervalMs: 1 })).rejects.toThrow("TRANSLATIONS_INCOMPLETE")
  expect(calls).toHaveLength(3)
})

test("strict publish does not poll an in-progress response", async () => {
  responses.push(inProgress)
  await expect(command("publish", "study", "--no-auto-translate")).rejects.toThrow("exit:1")
  expect(calls).toHaveLength(1)
})

describe("publish quota confirmation", () => {
  const impact = { question_id: "q1", question_text: "Q1 职业", impact_type: "option_removed", message: "配额节点将被移除", blocking: false }
  const quotaError = (errorCode: string) => ({
    status: 409,
    body: {
      error: {
        code: 409, type: "http_error", error_code: errorCode, message: "Quota changes need confirmation",
        quota_preview_token: "tok-1", quota_impacts: [impact], removed_question_ids: ["q1"],
        details: { quota_preview_token: "tok-1", quota_impacts: [impact], removed_question_ids: ["q1"] },
      },
    },
  })

  test("lists impacts and the confirm flag when confirmation is required", async () => {
    responses.push(quotaError("QUOTA_CHANGE_CONFIRMATION_REQUIRED"))
    await expect(command("publish", "study")).rejects.toThrow("exit:1")
    expect(stderr).toContain("Q1 职业: 配额节点将被移除")
    expect(stderr).toContain("--confirm-quota-changes tok-1")
  })

  test("blocked publishes list impacts without a confirm hint", async () => {
    responses.push(quotaError("QUOTA_PUBLISH_BLOCKED"))
    await expect(command("publish", "study")).rejects.toThrow("exit:1")
    expect(stderr).toContain("Q1 职业")
    expect(stderr).not.toContain("--confirm-quota-changes")
  })

  test("a stale preview without a fresh token says to re-run without the confirm flag", async () => {
    responses.push({ status: 409, body: { error: {
      code: 409, type: "http_error", error_code: "QUOTA_PREVIEW_STALE", message: "QUOTA_PREVIEW_STALE",
      quota_preview_token: null, quota_impacts: [],
    } } })
    await expect(command("publish", "study", "--confirm-quota-changes", "old")).rejects.toThrow("exit:1")
    expect(stderr).toContain("[409] QUOTA_PREVIEW_STALE\n")
    expect(stderr).toContain("re-run publish without --confirm-quota-changes")
  })

  test("--confirm-quota-changes sends the token with the publish", async () => {
    responses.push({ body: published })
    await command("publish", "study", "--confirm-quota-changes", "tok-1")
    expect(calls[0]?.body).toEqual({ auto_translate: true, confirm_quota_changes: true, quota_preview_token: "tok-1" })
  })
})

describe("shareLinkLabel", () => {
  const url = "https://example.test/interview/abc?source=link"
  test("active shows the link", () => expect(shareLinkLabel("active", url)).toBe(url))
  test("paused keeps the link and says it is paused", () => {
    expect(shareLinkLabel("paused", url)).toBe(`${url} (已暂停，暂不接收新受访者)`)
  })
  test("archived is not described as unpublished", () => expect(shareLinkLabel("archived", url)).toBe("(已归档)"))
  test("draft asks to publish first", () => expect(shareLinkLabel("draft", url)).toBe("(需先发布)"))
})
