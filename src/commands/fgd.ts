import { Command } from "commander"
import { ApiError, getClient } from "../client"
import { colorStatus } from "../format"
import { printData, printJsonDocument } from "../output"
import type { FgdRespondentsPage, FgdSession, FgdTranscriptItem, FgdTranscriptPage } from "../types/api"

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

/**
 * List sessions via /fgd/sessions. Backends without that route answer a bare 404 (no error_code);
 * then derive the sessions that have respondents from /fgd/respondents.
 */
export async function fetchFgdSessions(slug: string): Promise<FgdSession[]> {
  try {
    return (await getClient().get<{ items: FgdSession[] }>(`/interviews/${slug}/fgd/sessions`)).items
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 404 || err.code) throw err
  }
  const counts = new Map<string, FgdSession>()
  for (const { session } of (await fetchFgdRespondents(slug, {})).items) {
    const entry = counts.get(session.id) ?? { ...session, respondent_count: 0 }
    entry.respondent_count++
    counts.set(session.id, entry)
  }
  return [...counts.values()].sort((a, b) => a.session_number - b.session_number)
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
    .description("List FGD sessions with respondent counts")
    .action(async (slug: string) => {
      const sessions = await fetchFgdSessions(slug)
      printData(
        ["Session ID", "#", "Title", "Status", "Respondents", "Started"],
        sessions.map((row) => [
          row.id,
          String(row.session_number),
          row.title,
          colorStatus(row.status),
          String(row.respondent_count),
          row.started_at?.slice(0, 16).replace("T", " ") ?? "-",
        ]),
      )
    })

  fgd
    .command("respondents <slug>")
    .description("List respondents across all sessions with AI summary and cleaned answers")
    .option("--locale <locale>", locale)
    .option("--json", "Output the full JSON (questions + per-question answers)")
    .action(async (slug: string, opts: LocaleOpts & { json?: boolean }) => {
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
    })

  fgd
    .command("session <slug> <session_id>")
    .description("Get one session's record (participants, outline, cleaned answers) as JSON")
    .option("--locale <locale>", locale)
    .action(async (slug: string, sessionId: string, opts: LocaleOpts) => {
      printJsonDocument(await getClient().get(`/interviews/${slug}/fgd/sessions/${sessionId}`, localeParams(opts)))
    })

  fgd
    .command("transcript <slug> <session_id>")
    .description("Get one session's full transcript")
    .option("--locale <locale>", locale)
    .option("--json", "Output transcript items as JSON")
    .action(async (slug: string, sessionId: string, opts: LocaleOpts & { json?: boolean }) => {
      const items = await fetchFgdTranscript(slug, sessionId, opts)
      if (opts.json) return printJsonDocument({ items })
      process.stdout.write(formatFgdTranscript(items) + "\n")
    })

  fgd
    .command("responses <slug> <session_id>")
    .description("Get answers respondents submitted on their devices (choices, ratings) as JSON")
    .option("--locale <locale>", locale)
    .action(async (slug: string, sessionId: string, opts: LocaleOpts) => {
      printJsonDocument(await getClient().get(`/interviews/${slug}/fgd/sessions/${sessionId}/responses`, localeParams(opts)))
    })
}
