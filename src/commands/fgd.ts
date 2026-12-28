import { Command } from "commander"
import { getClient } from "../client"
import { colorStatus } from "../format"
import { printData, printJsonDocument } from "../output"
import { handleError } from "../errors"
import type { FgdRespondentsPage, FgdTranscriptItem, FgdTranscriptPage } from "../types/api"

type LocaleOpts = { locale?: string }

function localeParams(opts: LocaleOpts): Record<string, string> {
  return opts.locale ? { locale: opts.locale } : {}
}

function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, "0")
  const s = String(total % 60).padStart(2, "0")
  return h ? `${h}:${m}:${s}` : `${m}:${s}`
}

export function formatFgdTranscript(items: FgdTranscriptItem[]): string {
  return items.map((item) => `[${clock(item.session_started_at_ms)}] ${item.speaker_name ?? "(unknown)"}: ${item.text}`).join("\n")
}

// 后端受访者行接口单次最多返回上限行；被截断时明确失败，不输出看似完整的数据。
export async function fetchFgdRespondents(slug: string, opts: LocaleOpts): Promise<FgdRespondentsPage> {
  const data = await getClient().get<FgdRespondentsPage>(`/interviews/${slug}/fgd/respondents`, localeParams(opts))
  if (data.total > data.items.length) {
    throw new Error(`FGD respondents truncated: got ${data.items.length} of ${data.total}; this project is too large for the CLI`)
  }
  return data
}

export async function fetchFgdTranscript(slug: string, sessionId: string, opts: LocaleOpts): Promise<FgdTranscriptItem[]> {
  const client = getClient()
  const items: FgdTranscriptItem[] = []
  let cursor: string | null = null
  do {
    const params: Record<string, string> = { limit: "500", ...localeParams(opts) }
    if (cursor) params["cursor"] = cursor
    const page: FgdTranscriptPage = await client.get<FgdTranscriptPage>(`/interviews/${slug}/fgd/sessions/${sessionId}/transcript`, params)
    items.push(...page.items)
    cursor = page.next_cursor
  } while (cursor)
  return items
}

export function registerFgdCommand(program: Command): void {
  const fgd = program
    .command("fgd")
    .description("Read focus group (FGD) records: sessions, respondents, transcripts, responses")

  const locale = "Content language: zh-CN or en (default: original)"

  fgd
    .command("sessions <slug>")
    .description("List FGD sessions that have respondents")
    .option("--locale <locale>", locale)
    .action(async (slug: string, opts: LocaleOpts) => {
      try {
        const data = await fetchFgdRespondents(slug, opts)
        const sessions = new Map<string, { row: FgdRespondentsPage["items"][number]["session"]; count: number }>()
        for (const item of data.items) {
          const entry = sessions.get(item.session.id) ?? { row: item.session, count: 0 }
          entry.count++
          sessions.set(item.session.id, entry)
        }
        printData(
          ["Session ID", "#", "Title", "Status", "Respondents", "Started"],
          [...sessions.values()].sort((a, b) => a.row.session_number - b.row.session_number).map(({ row, count }) => [
            row.id,
            String(row.session_number),
            row.title,
            colorStatus(row.status),
            String(count),
            row.started_at?.slice(0, 16).replace("T", " ") ?? "-",
          ]),
        )
      } catch (err) {
        handleError(err)
      }
    })

  fgd
    .command("respondents <slug>")
    .description("List respondents across all sessions with AI summary and cleaned answers")
    .option("--locale <locale>", locale)
    .option("--json", "Output the full JSON (questions + per-question answers)")
    .action(async (slug: string, opts: LocaleOpts & { json?: boolean }) => {
      try {
        const data = await fetchFgdRespondents(slug, opts)
        if (opts.json) return printJsonDocument(data)
        printData(
          ["Session", "Respondent", "Summary"],
          data.items.map((item) => [
            `#${item.session.session_number} ${item.session.title}`,
            item.name,
            (item.summary ?? "-").slice(0, 80),
          ]),
        )
      } catch (err) {
        handleError(err)
      }
    })

  fgd
    .command("session <slug> <session_id>")
    .description("Get one session's record (participants, outline, cleaned answers) as JSON")
    .option("--locale <locale>", locale)
    .action(async (slug: string, sessionId: string, opts: LocaleOpts) => {
      try {
        printJsonDocument(await getClient().get(`/interviews/${slug}/fgd/sessions/${sessionId}`, localeParams(opts)))
      } catch (err) {
        handleError(err)
      }
    })

  fgd
    .command("transcript <slug> <session_id>")
    .description("Get one session's full transcript")
    .option("--locale <locale>", locale)
    .option("--json", "Output transcript items as JSON")
    .action(async (slug: string, sessionId: string, opts: LocaleOpts & { json?: boolean }) => {
      try {
        const items = await fetchFgdTranscript(slug, sessionId, opts)
        if (opts.json) return printJsonDocument({ items })
        process.stdout.write(formatFgdTranscript(items) + "\n")
      } catch (err) {
        handleError(err)
      }
    })

  fgd
    .command("responses <slug> <session_id>")
    .description("Get answers respondents submitted on their devices (choices, ratings) as JSON")
    .option("--locale <locale>", locale)
    .action(async (slug: string, sessionId: string, opts: LocaleOpts) => {
      try {
        printJsonDocument(await getClient().get(`/interviews/${slug}/fgd/sessions/${sessionId}/responses`, localeParams(opts)))
      } catch (err) {
        handleError(err)
      }
    })
}
