import { afterEach, expect, mock, spyOn, test } from "bun:test"
import { MizzenClient } from "../client"
import * as clientModule from "../client"
import { fetchFgdRespondents, fetchFgdTranscript, formatFgdTranscript } from "./fgd"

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
