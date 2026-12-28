import { afterEach, expect, mock, spyOn, test } from "bun:test"
import { ApiError, MizzenClient } from "../client"
import * as clientModule from "../client"
import { fetchFgdRespondents, fetchFgdSessions, fetchFgdTranscript, formatFgdTranscript } from "./fgd"

afterEach(() => mock.restore())

test("pages through the FGD transcript until next_cursor is empty", async () => {
  const calls: Array<{ path: string; params: unknown }> = []
  const pages = [
    { items: [{ id: "1", session_started_at_ms: 5_000, speaker_name: "主持人", text: "大家好" }], next_cursor: "c1" },
    { items: [{ id: "2", session_started_at_ms: 3_725_000, speaker_name: null, text: "你好" }], next_cursor: null },
  ]
  const client = { get: async (path: string, params: unknown) => { calls.push({ path, params }); return pages.shift() } }
  spyOn(clientModule, "getClient").mockReturnValue(client as unknown as MizzenClient)

  const items = await fetchFgdTranscript("demo", "s1", { locale: "en" })

  expect(calls).toEqual([
    { path: "/interviews/demo/fgd/sessions/s1/transcript", params: { limit: "500", locale: "en" } },
    { path: "/interviews/demo/fgd/sessions/s1/transcript", params: { limit: "500", locale: "en", cursor: "c1" } },
  ])
  expect(formatFgdTranscript(items)).toBe("[00:05] 主持人: 大家好\n[1:02:05] (unknown): 你好")
})

test("fails instead of returning truncated FGD respondents", async () => {
  const client = { get: async () => ({ items: [{}], questions: [], total: 2 }) }
  spyOn(clientModule, "getClient").mockReturnValue(client as unknown as MizzenClient)

  await expect(fetchFgdRespondents("demo", {})).rejects.toThrow("got 1 of 2")
})

const session = (id: string, n: number) => ({ id, title: `场次${n}`, session_number: n, status: "ended", started_at: null })

test("lists sessions from /fgd/sessions, including ones without respondents", async () => {
  const paths: string[] = []
  const client = { get: async (path: string) => { paths.push(path); return { items: [{ ...session("s1", 1), respondent_count: 0 }] } } }
  spyOn(clientModule, "getClient").mockReturnValue(client as unknown as MizzenClient)

  expect(await fetchFgdSessions("demo")).toEqual([{ ...session("s1", 1), respondent_count: 0 }])
  expect(paths).toEqual(["/interviews/demo/fgd/sessions"])
})

test("falls back to deriving sessions from respondents on backends without /fgd/sessions", async () => {
  const client = {
    get: async (path: string) => {
      if (path.endsWith("/fgd/sessions")) throw new ApiError(404, "Not Found")
      return { items: [{ session: session("s2", 2) }, { session: session("s1", 1) }, { session: session("s2", 2) }], total: 3 }
    },
  }
  spyOn(clientModule, "getClient").mockReturnValue(client as unknown as MizzenClient)

  expect((await fetchFgdSessions("demo")).map((s) => [s.id, s.respondent_count])).toEqual([["s1", 1], ["s2", 2]])
})

test("does not fall back when the 404 carries an error code (FGD disabled)", async () => {
  const disabled = new ApiError(404, "FGD_ACCESS_DISABLED", { error_code: "FGD_ACCESS_DISABLED" })
  const client = { get: async () => { throw disabled } }
  spyOn(clientModule, "getClient").mockReturnValue(client as unknown as MizzenClient)

  await expect(fetchFgdSessions("demo")).rejects.toBe(disabled)
})
