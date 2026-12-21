import { Command } from "commander"
import { writeFileSync } from "node:fs"
import { getClient, type QueryParams } from "../../client"
import { handleError } from "../../errors"
import { colorStatus } from "../../format"
import { info, printData, printJsonDocument, printKeyValue, success } from "../../output"
import {
  asList,
  asRecord,
  extractTaskId,
  formatSimpleValue,
  formatTaskError,
  formatTaskProgress,
  formatTimestamp,
  normalizeIdList,
  parseNonNegativeInt,
  parsePositiveInt,
  printObjectSummary,
  readJsonInput,
  resolveIdempotencyKey,
  resolveWaitOptions,
  truncate,
  uploadPersonaAttachments,
  waitForPersonaTask,
} from "./helpers"
import type { AsyncTaskAccepted, AttachmentRef, BatchQuestionsSpec, ResearchRequest } from "./types"

const VALID_BATCH_FORMATS = new Set(["auto", "open", "single", "multiple", "rating", "numeric", "ranking"])
const VALID_REVIEW_MODES = new Set(["single", "compare", "version"])

function isTextContentType(contentType: string): boolean {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? ""
  return (
    mime.startsWith("text/")
    || mime === "application/json"
    || mime === "application/xml"
    || mime === "application/javascript"
    || mime.endsWith("+json")
    || mime.endsWith("+xml")
  )
}

function renderResearchResult(data: Record<string, unknown>): void {
  const pairs: Array<[string, string]> = []
  if (typeof data["task_id"] === "string" && data["task_id"]) pairs.push(["Task ID", data["task_id"]])
  if (typeof data["kind"] === "string") pairs.push(["Kind", data["kind"]])
  if (typeof data["project_id"] === "string" && data["project_id"]) pairs.push(["Project ID", data["project_id"]])
  if (typeof data["objective"] === "string" && data["objective"]) pairs.push(["Objective", data["objective"]])
  if (typeof data["question"] === "string" && data["question"]) pairs.push(["Question", data["question"]])
  if (typeof data["target_mode"] === "string" && data["target_mode"]) pairs.push(["Target Mode", data["target_mode"]])
  if (Array.isArray(data["questions"])) pairs.push(["Questions", String(data["questions"].length)])
  if (Array.isArray(data["interviews"])) pairs.push(["Interviews", String(data["interviews"].length)])
  if (Array.isArray(data["materials"])) pairs.push(["Materials", String(data["materials"].length)])
  const summary = data["batch_summary"] ?? data["summary"]
  if (typeof summary === "string" && summary) pairs.push(["Summary", summary])
  if (pairs.length > 0) {
    printKeyValue(pairs)
  } else {
    printObjectSummary(data)
  }

  const participants = Array.isArray(data["participants"]) ? data["participants"] : []
  if (participants.length > 0) {
    process.stdout.write("\n")
    printData(
      ["#", "Persona", "Version", "Summary"],
      participants.map((item, idx) => {
        const rec = asRecord(item)
        const name = rec["persona_name"] ?? rec["persona_id"] ?? "-"
        const version = rec["version_no"] !== undefined && rec["version_no"] !== null
          ? `v${String(rec["version_no"])}`
          : truncate(rec["version_id"] ?? "-", 12)
        return [
          String(idx + 1),
          truncate(name, 32),
          version,
          truncate(rec["summary"] ?? "-", 72),
        ]
      }),
      data,
    )
  }

  const materials = Array.isArray(data["materials"]) ? data["materials"] : []
  if (materials.length > 0) {
    process.stdout.write("\nMaterials:\n")
    for (let i = 0; i < materials.length; i++) {
      const m = asRecord(materials[i])
      process.stdout.write(`  [${i}] ${String(m["filename"] ?? "-")} (${String(m["media_type"] ?? "-")})\n`)
    }
  }

  if (typeof data["discussion"] === "string" && data["discussion"]) {
    process.stdout.write(`\nDiscussion:\n${data["discussion"]}\n`)
  }
}

async function submitResearchRequest(
  body: Record<string, unknown>,
  opts: {
    wait?: boolean
    pollInterval?: string
    waitTimeout?: string
    json?: boolean
  },
): Promise<void> {
  const waitOpts = opts.wait ? resolveWaitOptions(opts) : undefined
  const client = getClient()
  const accepted = await client.post<AsyncTaskAccepted>("/personas/research", body)

  if (opts.wait) {
    const taskId = extractTaskId(accepted)
    await waitForPersonaTask(client, taskId, waitOpts)
    const rawResult = await client.get<Record<string, unknown>>(`/personas/research/${encodeURIComponent(taskId)}`)
    const result =
      rawResult && typeof rawResult === "object" && !Array.isArray(rawResult) && !Object.hasOwn(rawResult, "task_id")
        ? { task_id: taskId, ...rawResult }
        : rawResult
    if (opts.json) {
      printJsonDocument(result)
      return
    }
    success(`Research task ${taskId} finished`)
    renderResearchResult(result)
    return
  }

  if (opts.json) {
    printJsonDocument(accepted)
    return
  }
  const taskId = accepted.task_id ?? accepted.id ?? "-"
  success(`Research task queued: ${taskId}`)
  printKeyValue([
    ["Task ID", taskId],
    ["Status", colorStatus(accepted.status ?? "queued")],
  ])
  if (taskId !== "-") {
    info(`Check progress: mizzen-cli persona task get ${taskId}`)
    info(`Fetch results: mizzen-cli persona research get ${taskId}`)
  }
}

export function registerPersonaResearchCommands(persona: Command): void {
  const research = persona
    .command("research")
    .description("Run batch research across personas (interviews, Q&A, product reviews)")

  research
    .command("projects")
    .description("List interview projects available for persona simulated interviews")
    .option("--after <cursor>", "Pagination cursor")
    .option("--limit <n>", "Maximum number of projects to return")
    .option("--json", "Output raw JSON")
    .action(async (opts: { after?: string; limit?: string; json?: boolean }) => {
      try {
        const params: QueryParams = {}
        if (opts.after !== undefined) params["after"] = opts.after
        if (opts.limit !== undefined) params["limit"] = parsePositiveInt(opts.limit, "--limit")

        const data = await getClient().get<Record<string, unknown>>("/personas/research/projects", params)
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const items = asList<Record<string, unknown>>(data)
        if (items.length === 0) {
          info("No research projects found.")
          return
        }

        printData(
          ["Project ID", "Title", "Status", "Updated"],
          items.map((p) => [
            String(p["id"] ?? "-"),
            truncate(p["title"] ?? p["name"] ?? "(untitled)", 48),
            typeof p["status"] === "string" ? colorStatus(p["status"]) : "-",
            formatTimestamp(p["updated_at"] ?? p["created_at"]),
          ]),
          data,
        )
        if (typeof data["next_after"] === "string" && data["next_after"]) {
          info(`Next cursor: --after ${data["next_after"]}`)
        }
      } catch (err) {
        handleError(err)
      }
    })

  research
    .command("plan")
    .description("Preview a batch Q&A execution plan or clarifying reply before running research")
    .option("--input <json>", "ResearchRequest JSON string (auto-fills idempotency_key if omitted)")
    .option("--file <path>", "Path to ResearchRequest JSON file (use '-' for stdin)")
    .option("--idempotency-key <key>", "Idempotency key (auto-generated UUIDv4 if omitted)")
    .option("--json", "Output raw JSON")
    .action(async (opts: { input?: string; file?: string; idempotencyKey?: string; json?: boolean }) => {
      try {
        const body = { ...readJsonInput(opts, { required: true })! }
        body["idempotency_key"] = resolveIdempotencyKey(opts.idempotencyKey, body)
        const data = await getClient().post<Record<string, unknown>>("/personas/research/batch-plan", body)
        if (opts.json) {
          printJsonDocument(data)
          return
        }
        const pairs: Array<[string, string]> = []
        if (typeof data["action"] === "string") pairs.push(["Action", data["action"]])
        if (typeof data["reply"] === "string" && data["reply"]) pairs.push(["Reply", data["reply"]])
        if (Array.isArray(data["questions"])) pairs.push(["Questions", String(data["questions"].length)])
        if (pairs.length > 0) {
          printKeyValue(pairs)
        } else {
          printObjectSummary(data)
        }
        if (Array.isArray(data["questions"]) && data["questions"].length > 0) {
          process.stdout.write("\nPlanned Questions:\n")
          for (let i = 0; i < data["questions"].length; i++) {
            const q = data["questions"][i]
            const text = typeof q === "string" ? q : JSON.stringify(q)
            process.stdout.write(`  ${i + 1}. ${text}\n`)
          }
        }
      } catch (err) {
        handleError(err)
      }
    })

  research
    .command("run")
    .description("Run batch research from a full ResearchRequest JSON payload")
    .option("--input <json>", "Full ResearchRequest JSON string")
    .option("--file <path>", "Path to ResearchRequest JSON file (use '-' for stdin)")
    .option("--idempotency-key <key>", "Idempotency key (auto-generated UUIDv4 if omitted)")
    .option("--wait", "Wait for research task to finish and print results")
    .option("--poll-interval <seconds>", "Task polling interval in seconds (default: 2)")
    .option("--wait-timeout <seconds>", "Maximum wait time in seconds (default: 600)")
    .option("--json", "Output raw JSON")
    .action(async (opts: {
      input?: string
      file?: string
      idempotencyKey?: string
      wait?: boolean
      pollInterval?: string
      waitTimeout?: string
      json?: boolean
    }) => {
      try {
        const body = { ...readJsonInput(opts, { required: true })! }
        body["idempotency_key"] = resolveIdempotencyKey(opts.idempotencyKey, body)
        await submitResearchRequest(body, opts)
      } catch (err) {
        handleError(err)
      }
    })

  research
    .command("interview")
    .description("Run simulated interview research against an interview project")
    .requiredOption("--project-id <uuid>", "Interview project UUID (from `persona research projects`)")
    .requiredOption("--personas <ids...>", "Persona UUIDs (space or comma separated)")
    .option("--focus <questions...>", "Report focus questions")
    .option("--batch-thread-id <uuid>", "Continue an existing batch thread UUID")
    .option("--previous-round-id <uuid>", "Previous batch round UUID")
    .option("--idempotency-key <key>", "Idempotency key (auto-generated UUIDv4 if omitted)")
    .option("--wait", "Wait for research task to finish and print results")
    .option("--poll-interval <seconds>", "Task polling interval in seconds (default: 2)")
    .option("--wait-timeout <seconds>", "Maximum wait time in seconds (default: 600)")
    .option("--json", "Output raw JSON")
    .action(async (opts: {
      projectId: string
      personas: string[]
      focus?: string[]
      batchThreadId?: string
      previousRoundId?: string
      idempotencyKey?: string
      wait?: boolean
      pollInterval?: string
      waitTimeout?: string
      json?: boolean
    }) => {
      try {
        const personaIds = normalizeIdList(opts.personas)
        if (personaIds.length === 0) throw new Error("--personas must include at least one persona ID")

        const body: ResearchRequest = {
          idempotency_key: resolveIdempotencyKey(opts.idempotencyKey),
          persona_ids: personaIds,
          ...(opts.batchThreadId ? { batch_thread_id: opts.batchThreadId } : {}),
          ...(opts.previousRoundId ? { previous_batch_round_id: opts.previousRoundId } : {}),
          spec: {
            kind: "interview",
            project_id: opts.projectId,
            ...(opts.focus && opts.focus.length > 0 ? { report_focus_questions: opts.focus } : {}),
          },
        }
        await submitResearchRequest(body as unknown as Record<string, unknown>, opts)
      } catch (err) {
        handleError(err)
      }
    })

  research
    .command("ask")
    .description("Run batch Q&A research across personas (use --prompt OR --question)")
    .requiredOption("--personas <ids...>", "Persona UUIDs (space or comma separated)")
    .option("--prompt <text>", "Natural-language research prompt (mutually exclusive with --question)")
    .option("--question <q...>", "Explicit open-ended questions (mutually exclusive with --prompt)")
    .option("--format <fmt>", "Answer format (only with --prompt): auto, open, single, multiple, rating, numeric, ranking")
    .option("--reply-only", "Return replies only without summary (only with --prompt)")
    .option("--attach <files...>", "Upload and attach reference files (only with --prompt)")
    .option("--batch-thread-id <uuid>", "Continue an existing batch thread UUID")
    .option("--previous-round-id <uuid>", "Previous batch round UUID")
    .option("--idempotency-key <key>", "Idempotency key (auto-generated UUIDv4 if omitted)")
    .option("--wait", "Wait for research task to finish and print results")
    .option("--poll-interval <seconds>", "Task polling interval in seconds (default: 2)")
    .option("--wait-timeout <seconds>", "Maximum wait time in seconds (default: 600)")
    .option("--json", "Output raw JSON")
    .action(async (opts: {
      personas: string[]
      prompt?: string
      question?: string[]
      format?: string
      replyOnly?: boolean
      attach?: string[]
      batchThreadId?: string
      previousRoundId?: string
      idempotencyKey?: string
      wait?: boolean
      pollInterval?: string
      waitTimeout?: string
      json?: boolean
    }) => {
      try {
        const personaIds = normalizeIdList(opts.personas)
        if (personaIds.length === 0) throw new Error("--personas must include at least one persona ID")

        const hasPrompt = opts.prompt !== undefined
        const hasQuestions = opts.question !== undefined && opts.question.length > 0
        if (hasPrompt && hasQuestions) {
          throw new Error("--prompt and --question cannot be used together")
        }
        if (!hasPrompt && !hasQuestions) {
          throw new Error("Provide either --prompt <text> or --question <q...>")
        }

        if (opts.format !== undefined && !VALID_BATCH_FORMATS.has(opts.format)) {
          throw new Error(`--format must be one of: ${[...VALID_BATCH_FORMATS].join(", ")}`)
        }

        if (hasQuestions) {
          const disallowed = [
            opts.format !== undefined ? "--format" : undefined,
            opts.replyOnly ? "--reply-only" : undefined,
            opts.attach && opts.attach.length > 0 ? "--attach" : undefined,
          ].filter(Boolean)
          if (disallowed.length > 0) {
            throw new Error(
              `${disallowed.join(", ")} can only be used with --prompt (not with --question). `
              + "For structured choice/rating questions, use `persona research run --input/--file`.",
            )
          }
        }

        const spec: BatchQuestionsSpec = { kind: "batch_qa" }
        if (hasPrompt) {
          if (!opts.prompt!.trim()) {
            throw new Error("--prompt must not be empty")
          }
          spec.prompt = opts.prompt
          if (opts.format !== undefined) {
            spec.answer_format = opts.format as BatchQuestionsSpec["answer_format"]
          }
          if (opts.replyOnly) spec.reply_only = true
          if (opts.attach && opts.attach.length > 0) {
            spec.attachments = await uploadPersonaAttachments(opts.attach)
          }
        } else {
          if (opts.question!.some((q) => !q.trim())) {
            throw new Error("--question entries must not be empty")
          }
          spec.questions = opts.question
        }

        const body: ResearchRequest = {
          idempotency_key: resolveIdempotencyKey(opts.idempotencyKey),
          persona_ids: personaIds,
          ...(opts.batchThreadId ? { batch_thread_id: opts.batchThreadId } : {}),
          ...(opts.previousRoundId ? { previous_batch_round_id: opts.previousRoundId } : {}),
          spec,
        }
        await submitResearchRequest(body as unknown as Record<string, unknown>, opts)
      } catch (err) {
        handleError(err)
      }
    })

  research
    .command("review")
    .description("Run product review research across personas")
    .option("--personas <ids...>", "Persona UUIDs (space or comma separated)")
    .option("--objective <text>", "Review objective")
    .option("--question <text>", "Core review question")
    .option("--mode <mode>", "Target mode: single, compare, version")
    .option("--discuss", "Enable group discussion among personas")
    .option("--attach <files...>", "Upload and attach review materials")
    .option("--input <json>", "Base ProductReview spec or full ResearchRequest JSON string")
    .option("--file <path>", "Path to JSON file (use '-' for stdin)")
    .option("--batch-thread-id <uuid>", "Continue an existing batch thread UUID")
    .option("--previous-round-id <uuid>", "Previous batch round UUID")
    .option("--idempotency-key <key>", "Idempotency key (auto-generated UUIDv4 if omitted)")
    .option("--wait", "Wait for research task to finish and print results")
    .option("--poll-interval <seconds>", "Task polling interval in seconds (default: 2)")
    .option("--wait-timeout <seconds>", "Maximum wait time in seconds (default: 600)")
    .option("--json", "Output raw JSON")
    .action(async (opts: {
      personas?: string[]
      objective?: string
      question?: string
      mode?: string
      discuss?: boolean
      attach?: string[]
      input?: string
      file?: string
      batchThreadId?: string
      previousRoundId?: string
      idempotencyKey?: string
      wait?: boolean
      pollInterval?: string
      waitTimeout?: string
      json?: boolean
    }) => {
      try {
        const raw = readJsonInput(opts)
        let requestBase: Record<string, unknown> = {}
        let specBase: Record<string, unknown> = {}

        if (raw) {
          if (raw["spec"] && typeof raw["spec"] === "object" && !Array.isArray(raw["spec"])) {
            requestBase = { ...raw }
            specBase = { ...(raw["spec"] as Record<string, unknown>) }
          } else {
            specBase = { ...raw }
          }
        }

        const personaIdsFromFlag = normalizeIdList(opts.personas)
        const personaIds = personaIdsFromFlag.length > 0
          ? personaIdsFromFlag
          : Array.isArray(requestBase["persona_ids"])
            ? (requestBase["persona_ids"] as string[])
            : []

        if (personaIds.length === 0) {
          throw new Error("--personas (or persona_ids in --input/--file) is required")
        }

        const spec: Record<string, unknown> = {
          ...specBase,
          kind: "product_review",
        }
        if (opts.objective !== undefined) spec["objective"] = opts.objective
        if (opts.question !== undefined) spec["question"] = opts.question
        if (opts.mode !== undefined) {
          if (!VALID_REVIEW_MODES.has(opts.mode)) {
            throw new Error(`--mode must be one of: ${[...VALID_REVIEW_MODES].join(", ")}`)
          }
          spec["target_mode"] = opts.mode
        }
        if (opts.discuss) spec["discuss"] = true

        if (typeof spec["objective"] !== "string" || !spec["objective"].trim()) {
          throw new Error("--objective (or spec.objective in --input/--file) is required")
        }
        if (typeof spec["question"] !== "string" || !spec["question"].trim()) {
          throw new Error("--question (or spec.question in --input/--file) is required")
        }

        // Validate everything above before uploading any attachments.
        if (opts.attach && opts.attach.length > 0) {
          const uploaded = await uploadPersonaAttachments(opts.attach)
          const existing = Array.isArray(spec["attachments"]) ? (spec["attachments"] as AttachmentRef[]) : []
          spec["attachments"] = [...existing, ...uploaded]
        }

        const body: Record<string, unknown> = {
          ...requestBase,
          idempotency_key: resolveIdempotencyKey(opts.idempotencyKey, requestBase),
          persona_ids: personaIds,
          spec,
        }
        if (opts.batchThreadId) body["batch_thread_id"] = opts.batchThreadId
        if (opts.previousRoundId) body["previous_batch_round_id"] = opts.previousRoundId

        await submitResearchRequest(body, opts)
      } catch (err) {
        handleError(err)
      }
    })

  research
    .command("get <task-id>")
    .description("Get batch research result by task ID")
    .option("--json", "Output raw JSON")
    .action(async (taskId: string, opts: { json?: boolean }) => {
      try {
        const data = await getClient().get<Record<string, unknown>>(`/personas/research/${encodeURIComponent(taskId)}`)
        if (opts.json) {
          printJsonDocument(data)
          return
        }
        renderResearchResult(data)
      } catch (err) {
        handleError(err)
      }
    })

  research
    .command("rounds <task-id>")
    .description("List rounds for a batch research task")
    .option("--json", "Output raw JSON")
    .action(async (taskId: string, opts: { json?: boolean }) => {
      try {
        const data = await getClient().get<Record<string, unknown>>(`/personas/research/${encodeURIComponent(taskId)}/rounds`)
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const headerPairs: Array<[string, string]> = []
        if (typeof data["research_kind"] === "string") headerPairs.push(["Research Kind", data["research_kind"]])
        if (Array.isArray(data["persona_ids"])) headerPairs.push(["Personas", String(data["persona_ids"].length)])
        if (typeof data["can_continue"] === "boolean") headerPairs.push(["Can Continue", data["can_continue"] ? "yes" : "no"])
        if (headerPairs.length > 0) printKeyValue(headerPairs)

        const items = asList<Record<string, unknown>>(data["rounds"] ?? data)
        if (items.length === 0) {
          info("No rounds found for this research task.")
          return
        }

        if (headerPairs.length > 0) process.stdout.write("\n")
        printData(
          ["#", "Round ID", "Status", "Progress", "Prompt / Objective"],
          items.map((r, idx) => {
            const summaryParts = [
              typeof r["objective"] === "string" && r["objective"].trim() ? r["objective"].trim() : undefined,
              typeof r["prompt"] === "string" && r["prompt"].trim() ? r["prompt"].trim() : undefined,
            ].filter(Boolean)
            const errorText = formatTaskError(r["error"])
            const promptCell = summaryParts.length > 0
              ? truncate(summaryParts.join(" · ") + (errorText ? ` [error: ${errorText}]` : ""), 60)
              : errorText
                ? truncate(`error: ${errorText}`, 60)
                : "-"
            return [
              String(r["round_no"] ?? r["index"] ?? idx + 1),
              String(r["id"] ?? r["round_id"] ?? "-"),
              typeof r["status"] === "string" ? colorStatus(r["status"]) : "-",
              formatTaskProgress(r["progress"]),
              promptCell,
            ]
          }),
          data,
        )
      } catch (err) {
        handleError(err)
      }
    })

  research
    .command("material <task-id> <index>")
    .description("Download a research material by 0-based index")
    .option("-o, --output <path>", "Save material bytes to local file path")
    .option("--json", "Output metadata JSON")
    .action(async (taskId: string, rawIndex: string, opts: { output?: string; json?: boolean }) => {
      try {
        const index = parseNonNegativeInt(rawIndex, "<index>")
        const res = await getClient().getBinary(`/personas/research/${encodeURIComponent(taskId)}/materials/${index}`)

        if (opts.output) {
          writeFileSync(opts.output, res.data)
          if (opts.json) {
            printJsonDocument({
              path: opts.output,
              content_type: res.contentType,
              bytes: res.data.byteLength,
              ...(res.filename ? { filename: res.filename } : {}),
            })
            return
          }
          success(`Saved material #${index} (${res.data.byteLength} bytes, ${res.contentType}) to ${opts.output}`)
          return
        }

        const textLike = isTextContentType(res.contentType)
        if (opts.json) {
          const payload: Record<string, unknown> = {
            content_type: res.contentType,
            bytes: res.data.byteLength,
            ...(res.filename ? { filename: res.filename } : {}),
          }
          if (textLike) {
            payload["text"] = new TextDecoder("utf-8").decode(res.data)
          } else {
            payload["saved"] = false
            payload["hint"] = `Pass --output ${res.filename ?? `material-${index}`} to save binary content`
          }
          printJsonDocument(payload)
          return
        }

        if (textLike) {
          process.stdout.write(new TextDecoder("utf-8").decode(res.data))
          if (res.data.byteLength > 0 && res.data[res.data.byteLength - 1] !== 0x0a) {
            process.stdout.write("\n")
          }
        } else {
          const suggested = res.filename ?? `material-${index}`
          printKeyValue([
            ["Content-Type", res.contentType],
            ["Size", `${res.data.byteLength} bytes`],
            ["Filename", formatSimpleValue(res.filename)],
          ])
          info(`Binary material not printed to terminal. Save it with: mizzen-cli persona research material ${taskId} ${index} --output ${suggested}`)
        }
      } catch (err) {
        handleError(err)
      }
    })
}
