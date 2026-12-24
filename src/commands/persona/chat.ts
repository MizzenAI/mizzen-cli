import { Command } from "commander"
import { readFileSync } from "node:fs"
import { getClient, type QueryParams } from "../../client"
import { loadConfig } from "../../config"
import { info, printData, printJsonDocument, printKeyValue, success } from "../../output"
import {
  personaAction,
  requireList,
  formatSimpleValue,
  formatTimestamp,
  normalizeIdList,
  parseNonNegativeInt,
  parsePositiveInt,
  parsePositiveNumber,
  printObjectSummary,
  resolveRequestId,
  truncate,
} from "./helpers"
import { uploadPersonaAttachments } from "./attachments"
import type { AnswerLink, ChatSession, ChatShareResponse, ChatTurn, GroupSpeech } from "./types"

const DEFAULT_NON_STREAM_ASK_TIMEOUT_MS = 180_000
const DEFAULT_SSE_ASK_IDLE_TIMEOUT_MS = 120_000
const VALID_GROUP_CHAT_KINDS = new Set(["multi", "group_discussion"])

function formatSseProgress(data: unknown): string {
  if (typeof data === "string") return data
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>
    const parts = [
      typeof obj["persona_name"] === "string" ? obj["persona_name"] : undefined,
      typeof obj["stage"] === "string" ? obj["stage"] : undefined,
      typeof obj["message"] === "string" ? obj["message"] : undefined,
      typeof obj["status"] === "string" ? obj["status"] : undefined,
    ].filter(Boolean)
    if (parts.length > 0) return parts.join(" · ")
  }
  return JSON.stringify(data)
}

function shortId(id: string): string {
  return id.length > 12 ? id.slice(0, 8) : id
}

function formatSessionParticipants(session: ChatSession): string {
  const { participants, participant_names: names } = session
  if (!Array.isArray(participants) || !participants.length) return session.persona_id || "-"
  return participants.map(({ persona_id: id }) => {
    const name = names?.[id]
    return name ? `${name} (${id})` : id
  }).join(", ")
}

export function formatSessionParticipantsCompact(session: ChatSession): string {
  const { participants, participant_names: names } = session
  const people = Array.isArray(participants) ? participants : []
  if (people.length <= 1) {
    const id = people[0]?.persona_id ?? session.persona_id
    if (!id) return "-"
    const name = names?.[id]
    return name ? `${name} (${shortId(id)})` : id
  }

  const maxShown = 3
  const head = people.slice(0, maxShown)
    .map(p => names?.[p.persona_id] || shortId(p.persona_id))
    .join(", ")
  if (people.length <= maxShown) return truncate(head, 48)
  return `${truncate(head, 36)} +${people.length - maxShown} (${people.length})`
}

export function resolveChatAskQuestion(
  rawQuestion: string | undefined,
  opts: { attach?: string[] },
  readStdin: () => string = () => readFileSync(0, "utf-8"),
): string {
  const question = rawQuestion === "-" ? readStdin().trim() : rawQuestion ?? ""
  if (!question.trim() && !opts.attach?.length) {
    throw new Error("Provide a non-empty question argument (use '-' to read from stdin, or pass --attach <files...>)")
  }
  return question
}

export function isConcatenatedSpeechesAnswer(answer: string, speeches: GroupSpeech[]): boolean {
  const normalized = answer.trim()
  const nonEmpty = speeches.filter((s) => typeof s.answer === "string" && s.answer.trim().length > 0)
  if (nonEmpty.length === 0) return false

  // Current responses concatenate the original speech text, including internal whitespace.
  const original = nonEmpty.map(s => `${s.persona_name}\n${s.answer}`).join("\n\n")
  if (normalized === original.trim()) return true

  return ["\n", ": ", ""].some(separator => nonEmpty.map(s => {
    const prefix = separator ? (s.persona_name || s.persona_id).trim() + separator : ""
    return prefix + s.answer.trim()
  }).join("\n\n") === normalized)
}

function renderTurnDetail(turn: ChatTurn): void {
  const headerPairs: Array<[string, string]> = []
  if (turn.id) headerPairs.push(["Turn ID", turn.id])
  if (turn.seq !== undefined && turn.seq !== null) headerPairs.push(["Seq", String(turn.seq)])
  if (turn.kind) headerPairs.push(["Kind", turn.kind])
  if (turn.created_at) headerPairs.push(["Created", formatTimestamp(turn.created_at)])
  if (headerPairs.length > 0) {
    printKeyValue(headerPairs)
  }

  if (typeof turn.question === "string" && turn.question) {
    process.stdout.write(`\nQ: ${turn.question}\n`)
  }

  const speeches: GroupSpeech[] = Array.isArray(turn.speeches) ? turn.speeches : []
  if (speeches.length > 0) {
    for (const speech of speeches) {
      const phaseTag = speech.phase ? ` · ${speech.phase}` : ""
      const statusTag = speech.status && speech.status !== "answered" ? ` (${speech.status})` : ""
      process.stdout.write(`\n[${speech.persona_name || speech.persona_id}${phaseTag}${statusTag}]\n${speech.answer}\n`)
    }
    const summary = turn.action === "run_discussion" || turn.discussion?.synthesis != null
    if (turn.answer?.trim() && (summary || !isConcatenatedSpeechesAnswer(turn.answer, speeches))) {
      process.stdout.write(`\n[${summary ? "Summary" : "Answer"}]\n${turn.answer}\n`)
    }
  } else if (typeof turn.answer === "string" && turn.answer.length > 0) {
    process.stdout.write(`\n${turn.answer}\n`)
  } else if (headerPairs.length === 0) {
    printObjectSummary(turn)
  }

  if (Array.isArray(turn.links) && turn.links.length > 0) {
    process.stdout.write("\nCitations:\n")
    for (const link of turn.links) {
      const label = [link.kind, link.anchor].filter(Boolean).join(": ")
      process.stdout.write(`  - [${link.link_id}] ${truncate(label || "-", 80)}\n`)
    }
  }

  if (Array.isArray(turn.follow_ups) && turn.follow_ups.length > 0) {
    process.stdout.write("\nSuggested Follow-ups:\n")
    for (const f of turn.follow_ups) {
      process.stdout.write(`  - ${f}\n`)
    }
  }
}

export function registerPersonaChatCommands(persona: Command): void {
  // ── persona attachment ───────────────────────────────────

  const attachment = persona
    .command("attachment")
    .description("Upload attachments for persona chat and research")

  attachment
    .command("upload <files...>")
    .description(
      "Upload up to 16 files. MP4/MOV/video WebM ≤100 MiB, audio WebM and other supported files ≤20 MiB",
    )
    .option("--json", "Output raw JSON")
    .action(personaAction(async (files: string[], opts: { json?: boolean }) => {
      const refs = await uploadPersonaAttachments(files)
      if (opts.json) return printJsonDocument({ attachments: refs })
      success(`Uploaded ${refs.length} attachment(s)`)
      printData(
        ["Filename", "Media Type", "Object Key"],
        refs.map((ref) => [ref.filename, ref.media_type, ref.object_key]),
      )
    }))

  // ── persona chat ─────────────────────────────────────────

  const chat = persona
    .command("chat")
    .description("Chat with personas (1v1 and group sessions), citations, and shares")

  chat
    .command("start <persona-id>")
    .description("Start a 1v1 chat session with a persona")
    .option("--json", "Output raw JSON")
    .action(personaAction(async (personaId: string, opts: { json?: boolean }) => {
      const data = await getClient().post<ChatSession>(`/personas/${encodeURIComponent(personaId)}/sessions`)
      if (opts.json) return printJsonDocument(data)
      success(`Chat session started: ${data.id}`)
      printKeyValue([
        ["Session ID", data.id],
        ["Persona ID", data.persona_id ?? personaId],
        ...(data.version_id ? [["Version ID", data.version_id] as [string, string]] : []),
        ["Created", formatTimestamp(data.created_at)],
      ])
    }))

  chat
    .command("group <persona-ids...>")
    .description("Start a group chat session with multiple personas")
    .option("--kind <kind>", "Group chat kind: multi or group_discussion", "group_discussion")
    .option("--json", "Output raw JSON")
    .action(personaAction(async (rawPersonaIds: string[], opts: { kind: string; json?: boolean }) => {
      const personaIds = normalizeIdList(rawPersonaIds)
      if (personaIds.length < 2) {
        throw new Error("Group chat requires at least 2 persona IDs")
      }
      if (!VALID_GROUP_CHAT_KINDS.has(opts.kind)) {
        throw new Error("--kind must be multi or group_discussion")
      }
      const data = await getClient().post<ChatSession>("/personas/group-sessions", {
        kind: opts.kind,
        persona_ids: personaIds,
      })
      if (opts.json) return printJsonDocument(data)
      const participants = formatSessionParticipants(data)
      success(`Group chat session started: ${data.id}`)
      printKeyValue([
        ["Session ID", data.id],
        ["Kind", data.kind ?? opts.kind],
        ["Participants", participants !== "-" ? participants : personaIds.join(", ")],
        ["Created", formatTimestamp(data.created_at)],
      ])
    }))

  chat
    .command("list")
    .description("List persona chat sessions")
    .option("--persona-id <id>", "Filter by persona UUID")
    .option("--before-id <id>", "Pagination cursor (session UUID)")
    .option("--limit <n>", "Maximum number of sessions to return")
    .option("--json", "Output raw JSON")
    .action(personaAction(async (opts: {
      personaId?: string
      beforeId?: string
      limit?: string
      json?: boolean
    }) => {
      const params: QueryParams = {}
      if (opts.personaId !== undefined) params["persona_id"] = opts.personaId
      if (opts.beforeId !== undefined) params["before_id"] = opts.beforeId
      if (opts.limit !== undefined) params["limit"] = parsePositiveInt(opts.limit, "--limit")

      const data = await getClient().get<ChatSession[]>("/personas/sessions", params)
      if (opts.json) return printJsonDocument(data)

      const items = requireList(data)
      if (!items.length) return info("No chat sessions found.")

      printData(
        ["Session ID", "Kind", "Subject", "Participants", "Created"],
        items.map((s) => [
          s.id,
          s.kind ?? "1v1",
          truncate(s.subject ?? "-", 40),
          formatSessionParticipantsCompact(s),
          formatTimestamp(s.created_at),
        ]),
      )
    }))

  chat
    .command("get <session-id>")
    .description("Get chat session details")
    .option("--json", "Output raw JSON")
    .action(personaAction(async (sessionId: string, opts: { json?: boolean }) => {
      const data = await getClient().get<ChatSession>(`/personas/sessions/${encodeURIComponent(sessionId)}`)
      if (opts.json) return printJsonDocument(data)
      printKeyValue([
        ["Session ID", data.id ?? sessionId],
        ["Kind", data.kind ?? "1v1"],
        ...(data.subject ? [["Subject", data.subject] as [string, string]] : []),
        ["Participants", formatSessionParticipants(data)],
        ...(data.version_id ? [["Version ID", data.version_id] as [string, string]] : []),
        ...(data.can_send !== undefined ? [["Can Send", data.can_send ? "yes" : "no"] as [string, string]] : []),
        ["Created", formatTimestamp(data.created_at)],
      ])
    }))

  chat
    .command("turns <session-id>")
    .description("List turns in a chat session")
    .option("--after-seq <n>", "Return turns after this sequence number")
    .option("--limit <n>", "Maximum number of turns to return")
    .option("--full", "Include full turn content")
    .option("--json", "Output raw JSON")
    .action(personaAction(async (sessionId: string, opts: {
      afterSeq?: string
      limit?: string
      full?: boolean
      json?: boolean
    }) => {
      const params: QueryParams = {}
      if (opts.afterSeq !== undefined) params["after_seq"] = parseNonNegativeInt(opts.afterSeq, "--after-seq")
      if (opts.limit !== undefined) params["limit"] = parsePositiveInt(opts.limit, "--limit")
      if (opts.full) params["full"] = true

      const data = await getClient().get<ChatTurn[]>(
        `/personas/sessions/${encodeURIComponent(sessionId)}/turns`,
        params,
      )
      if (opts.json) return printJsonDocument(data)

      const items = requireList(data)
      if (!items.length) return info("No turns in this session yet.")

      if (opts.full) {
        for (const turn of items) {
          renderTurnDetail(turn)
          process.stdout.write("\n---\n")
        }
        return
      }

      const hasContent = items.some(t => typeof t.question === "string" || typeof t.answer === "string")
      const columns = hasContent ? ["Question", "Answer Preview"] : []
      printData(
        ["Seq", "Turn ID", ...columns, "Created"],
        items.map(t => {
          const row = [String(t.seq ?? "-"), t.id ?? "-"]
          if (hasContent) {
            const count = Array.isArray(t.speeches) ? t.speeches.length : 0
            const preview = typeof t.answer === "string" && t.answer
              ? truncate(t.answer, 50)
              : count ? `${count} speech(es)` : "-"
            row.push(truncate(t.question ?? "-", 40), preview)
          }
          row.push(formatTimestamp(t.created_at))
          return row
        }),
      )
    }))

  chat
    .command("turn <session-id> <turn-id>")
    .description("Get a specific chat turn")
    .option("--json", "Output raw JSON")
    .action(personaAction(async (sessionId: string, turnId: string, opts: { json?: boolean }) => {
      const data = await getClient().get<ChatTurn>(
        `/personas/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}`,
      )
      if (opts.json) return printJsonDocument(data)
      renderTurnDetail(data)
    }))

  chat
    .command("ask <session-id> [question]")
    .description(
      "Ask a question in a chat session (streams SSE keepalive by default; use '-' for stdin; "
      + "place <question> before --attach/--personas or separate with '--')",
    )
    .option("--attach <files...>", "Up to 16 files, one MP4/MOV/video WebM ≤100 MiB. Other files ≤20 MiB")
    .option("--personas <ids...>", "Target specific persona UUIDs in a group chat (place <question> before --personas or use '--')")
    .option("--request-id <id>", "Idempotent request UUID (auto-generated UUIDv4 if omitted)")
    .option("--no-stream", "Disable SSE streaming and wait for a single JSON response (180s timeout)")
    .option("--timeout <seconds>", "Override request / SSE idle timeout in seconds")
    .option("--json", "Output raw JSON")
    .action(personaAction(async (sessionId: string, rawQuestion: string | undefined, opts: {
      attach?: string[]
      personas?: string[]
      requestId?: string
      stream: boolean
      timeout?: string
      json?: boolean
    }) => {
      const question = resolveChatAskQuestion(rawQuestion, opts)

      const requestId = resolveRequestId(opts.requestId)
      const personaIds = normalizeIdList(opts.personas)
      const timeoutMs = opts.timeout !== undefined
        ? Math.round(parsePositiveNumber(opts.timeout, "--timeout") * 1000)
        : undefined

      const client = getClient()
      const attachments = opts.attach && opts.attach.length > 0
        ? await uploadPersonaAttachments(opts.attach, { kind: "chat" })
        : []

      const body: Record<string, unknown> = {
        request_id: requestId,
        question,
      }
      if (attachments.length > 0) body["attachments"] = attachments
      if (personaIds.length > 0) body["persona_ids"] = personaIds

      let turn: ChatTurn
      if (opts.stream) {
        turn = await client.postSse<ChatTurn>(
          `/personas/sessions/${encodeURIComponent(sessionId)}/turns`,
          body,
          {
            params: { stream: true },
            idleTimeoutMs: timeoutMs ?? DEFAULT_SSE_ASK_IDLE_TIMEOUT_MS,
            resultEvent: "turn",
            onEvent: (eventName, eventData) => {
              if (eventName === "started") {
                process.stderr.write("Waiting for persona response...\n")
              } else if (eventName === "progress") {
                process.stderr.write(`[progress] ${formatSseProgress(eventData)}\n`)
              }
            },
          },
        )
      } else {
        turn = await client.post<ChatTurn>(
          `/personas/sessions/${encodeURIComponent(sessionId)}/turns`,
          body,
          {
            params: { stream: false },
            timeoutMs: timeoutMs ?? DEFAULT_NON_STREAM_ASK_TIMEOUT_MS,
          },
        )
      }

      if (opts.json) return printJsonDocument(turn)
      renderTurnDetail(turn)
    }))

  chat
    .command("link <session-id> <turn-id> <link-id>")
    .description("Inspect a source citation link from a chat turn")
    .option("--json", "Output raw JSON")
    .action(personaAction(async (sessionId: string, turnId: string, linkId: string, opts: { json?: boolean }) => {
      const data = await getClient().get<AnswerLink>(
        `/personas/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}/links/${encodeURIComponent(linkId)}`,
      )
      if (opts.json) return printJsonDocument(data)
      printKeyValue([
        ["Link ID", data.link_id ?? linkId],
        ["Kind", data.kind ?? "-"],
        ...(data.anchor ? [["Anchor", data.anchor] as [string, string]] : []),
        ...(data.stance_counts ? [["Stance Counts", formatSimpleValue(data.stance_counts)] as [string, string]] : []),
      ])
      if (data.payload && Object.keys(data.payload).length > 0) {
        process.stdout.write(`\n${JSON.stringify(data.payload, null, 2)}\n`)
      }
    }))

  // ── persona chat share ───────────────────────────────────

  const share = chat
    .command("share")
    .description("Create and revoke share credentials for chat turns")

  share
    .command("create <session-id>")
    .description("Create a read-only share grant ({ id, token }) for selected turn IDs")
    .requiredOption("--turns <turn-ids...>", "Turn UUIDs to share (space or comma separated)")
    .option("--json", "Output raw JSON")
    .action(personaAction(async (sessionId: string, opts: { turns: string[]; json?: boolean }) => {
      const turnIds = normalizeIdList(opts.turns)
      if (turnIds.length === 0) {
        throw new Error("--turns must include at least one turn ID")
      }
      const data = await getClient().post<ChatShareResponse>(
        `/personas/sessions/${encodeURIComponent(sessionId)}/shares`,
        { turn_ids: turnIds },
      )
      if (opts.json) return printJsonDocument(data)
      const siteUrl = loadConfig().api.site_url.replace(/\/+$/, "")
      const shareUrl = data.token
        ? `${siteUrl}/persona/share#${new URLSearchParams({ token: data.token }).toString()}`
        : "-"
      success("Share grant created")
      printKeyValue([
        ["Share ID", data.id ?? "-"],
        ["Share URL", shareUrl],
        ["Token", data.token ?? "-"],
        ["Turns", formatSimpleValue(turnIds)],
      ])
    }))

  share
    .command("revoke <session-id> <share-id>")
    .description("Revoke an existing chat share grant")
    .option("--json", "Output raw JSON")
    .action(personaAction(async (sessionId: string, shareId: string, opts: { json?: boolean }) => {
      await getClient().delete(
        `/personas/sessions/${encodeURIComponent(sessionId)}/shares/${encodeURIComponent(shareId)}`,
      )
      if (opts.json) return printJsonDocument({ revoked: true, session_id: sessionId, share_id: shareId })
      success(`Share ${shareId} revoked`)
    }))
}
