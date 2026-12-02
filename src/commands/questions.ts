import { Command } from "commander"
import { randomUUID } from "node:crypto"
import { getClient } from "../client"
import { success, printJsonDocument, printData } from "../output"
import { handleError } from "../errors"
import { uploadMediaFiles } from "./media"
import type { OutlineItem, OutlineResponse, StudyGuideOption, StudyGuideOptionValue } from "../types/api"

/**
 * Upload attachments only after the question itself has been saved, so a server-side
 * validation failure (logic references, options, type rules) never leaves orphan objects.
 */
async function attachAfterSave(slug: string, questionId: string, files: string[]): Promise<unknown> {
  try {
    const uploaded = await uploadMediaFiles(slug, files)
    // Re-read right before writing so attachments added meanwhile (e.g. by a collaborator
    // during a slow upload) are kept. Open API has no revision precondition, so this narrows
    // the last-write-wins window to one round trip, same as the web editor's outline save.
    const client = getClient()
    const latest = findQuestion(await client.get<OutlineResponse>(`/interviews/${slug}/outline`), questionId)
    return await client.patch(`/interviews/${slug}/questions/${questionId}`, {
      media: [...(latest.media ?? []), ...uploaded],
    })
  } catch (err) {
    if (err instanceof Error) {
      err.message = `Question ${questionId} was saved, but attaching files failed: ${err.message}\n` +
        `Retry with: mizzen-cli outline question update ${slug} ${questionId} --attach <files...>`
    }
    throw err
  }
}

/**
 * Parse options string with +/- prefix for approve/reject status.
 * "+全职" → { text: "全职", status: "approve" }
 * "-学生" → { text: "学生", status: "reject" }
 * "其他"  → { text: "其他" }
 */
function parsePayload(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`Invalid --payload JSON: ${msg}`)
  }
}

export function parseLogic(raw: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new Error(`Invalid --logic JSON: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("--logic must be a JSON object like {\"executionMode\":\"hard\",\"showIf\":[...]}")
  }
  return parsed as Record<string, unknown>
}

export function parsePlannedMinutes(raw: string): number {
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1 || value > 240) {
    throw new Error("--planned-minutes must be an integer between 1 and 240")
  }
  return value
}

/**
 * Keep per-value scale labels (FGD) that still fall strictly inside the new range,
 * so changing endpoints with flags does not silently wipe labels set in the web editor.
 */
export function mergeScaleValueLabels(
  next: Record<string, unknown>,
  current: unknown,
): Record<string, unknown> {
  if (!current || typeof current !== "object") return next
  const labels = (current as Record<string, unknown>)["valueLabels"]
  if (!labels || typeof labels !== "object") return next
  const min = next["minValue"] as number
  const max = next["maxValue"] as number
  const kept = Object.fromEntries(
    Object.entries(labels as Record<string, string>).filter(([key]) => {
      const value = Number(key)
      return Number.isInteger(value) && value > min && value < max
    }),
  )
  return Object.keys(kept).length > 0 ? { ...next, valueLabels: kept } : next
}

export function parseOptions(raw: string): Array<{ id: string; text: string; status?: string }> {
  return raw.split(",").map((o) => {
    const trimmed = o.trim()
    if (trimmed.startsWith("+")) {
      return { id: randomUUID(), text: trimmed.slice(1), status: "approve" }
    }
    if (trimmed.startsWith("-")) {
      return { id: randomUUID(), text: trimmed.slice(1), status: "reject" }
    }
    return { id: randomUUID(), text: trimmed }
  })
}

export function withStableOptionIds(body: Record<string, unknown>): Record<string, unknown> {
  const options = body["options"]
  if (!Array.isArray(options)) return body

  return {
    ...body,
    options: options.map((option) => {
      if (typeof option === "string") return { id: randomUUID(), text: option }
      if (typeof option !== "object" || option === null || Array.isArray(option)) return option
      if (Object.hasOwn(option, "id")) return option
      return { ...option, id: randomUUID() }
    }),
  }
}

export function resolveQuestionType(
  item: { itemType?: unknown; questionType?: unknown },
  fallback = "open_ended",
): string {
  return item.itemType === "statement"
    ? "statement"
    : typeof item.questionType === "string"
      ? item.questionType
      : fallback
}

export function assertFollowUpSupported(body: Record<string, unknown>, currentQuestionType = "open_ended"): void {
  if (!Object.hasOwn(body, "followUp") && !Object.hasOwn(body, "timeBudget")) return

  const questionType = resolveQuestionType(body, currentQuestionType)
  if (questionType !== "open_ended") {
    throw new Error(`Question type '${questionType}' does not support follow-up`)
  }

  const followUp = body["followUp"]
  if (typeof followUp !== "string" || !["none", "light", "heavy", "timed"].includes(followUp)) {
    throw new Error("Follow-up must be one of: none, light, heavy, timed")
  }

  const hasTimeBudget = Object.hasOwn(body, "timeBudget")
  if (followUp === "timed" && !hasTimeBudget) {
    throw new Error("Timed follow-up requires --time-budget")
  }
  if (followUp !== "timed" && hasTimeBudget) {
    throw new Error("Time budget requires timed follow-up")
  }
  if (hasTimeBudget) body["timeBudget"] = parseTimeBudget(body["timeBudget"])
}

export function parseTimeBudget(raw: unknown): number {
  const value = typeof raw === "number" || typeof raw === "string" ? Number(raw) : Number.NaN
  if (!Number.isFinite(value) || value < 0.1 || value > 60) {
    throw new Error("Time budget must be between 0.1 and 60 minutes")
  }
  return value
}

type ScaleOptions = { minLabel?: string; maxLabel?: string; minValue?: string; maxValue?: string }

export function buildQuestionDiscriminants(questionType: string): Record<string, string> {
  return questionType === "statement"
    ? { itemType: "statement" }
    : { itemType: "question", questionType }
}

export function buildScaleConfig(opts: ScaleOptions, useDefaults = false): Record<string, unknown> | undefined {
  const values = [opts.minLabel, opts.maxLabel, opts.minValue, opts.maxValue]
  if (values.every((value) => value === undefined)) {
    return useDefaults ? { minLabel: "", maxLabel: "", minValue: 0, maxValue: 10 } : undefined
  }
  if (!useDefaults && values.some((value) => value === undefined)) {
    throw new Error("Scale updates require --min-label, --max-label, --min-value, and --max-value together")
  }

  const minValue = opts.minValue === undefined ? 0 : Number(opts.minValue)
  const maxValue = opts.maxValue === undefined ? 10 : Number(opts.maxValue)
  if (!Number.isInteger(minValue) || !Number.isInteger(maxValue)) {
    throw new Error("Scale min and max values must be integers")
  }
  return { minLabel: opts.minLabel ?? "", maxLabel: opts.maxLabel ?? "", minValue, maxValue }
}

type SubmissionOptions = {
  allowText?: boolean
  allowMedia?: boolean
  maxFiles?: string
  acceptedTypes?: string
}

export function buildSubmissionConfig(
  questionType: string,
  opts: SubmissionOptions,
): Record<string, unknown> | undefined {
  const hasSubmissionOptions = opts.allowText !== undefined
    || opts.allowMedia !== undefined
    || opts.maxFiles !== undefined
    || opts.acceptedTypes !== undefined
  if (questionType !== "submission") {
    if (hasSubmissionOptions) throw new Error("Submission options require --type submission")
    return undefined
  }

  const allowText = opts.allowText ?? true
  const maxFiles = opts.maxFiles === undefined ? 5 : Number(opts.maxFiles)
  if (!Number.isInteger(maxFiles) || maxFiles < 1) {
    throw new Error("Max files must be a positive integer")
  }

  return {
    allowText,
    allowMedia: opts.allowMedia ?? true,
    requireText: allowText,
    requireMedia: false,
    maxFiles,
    maxFileSizeMb: 50,
    acceptedTypes: opts.acceptedTypes ? opts.acceptedTypes.split(",").map((type) => type.trim()) : ["image", "video", "document"],
    required: false,
  }
}

function optionValue(option: StudyGuideOption): StudyGuideOptionValue | null {
  return typeof option === "string" ? null : option
}

export function findQuestion(outline: OutlineResponse, questionId: string): OutlineItem {
  const question = outline.outline
    .flatMap((section) => section.items)
    .find((item) => item.id === questionId)

  if (!question) throw new Error(`Question '${questionId}' not found`)
  return question
}

export function findQuestionOptions(outline: OutlineResponse, questionId: string): StudyGuideOption[] {
  const question = findQuestion(outline, questionId)
  if (!question.options) throw new Error(`Question '${questionId}' has no options`)
  return question.options
}

function findOptionIndex(options: StudyGuideOption[], optionId: string): number {
  const index = options.findIndex((option) => optionValue(option)?.id === optionId)
  if (index === -1) throw new Error(`Option '${optionId}' not found`)
  return index
}

export function updateOptionById(
  options: StudyGuideOption[],
  optionId: string,
  changes: Partial<Pick<StudyGuideOptionValue, "text" | "status">>,
): StudyGuideOption[] {
  const index = findOptionIndex(options, optionId)
  const current = optionValue(options[index]!)!
  const updated = [...options]
  updated[index] = { ...current, ...changes }
  return updated
}

export function deleteOptionById(options: StudyGuideOption[], optionId: string): StudyGuideOption[] {
  const index = findOptionIndex(options, optionId)
  return options.filter((_, optionIndex) => optionIndex !== index)
}

export function reorderOptions(options: StudyGuideOption[], optionIds: string[]): StudyGuideOption[] {
  const currentIds = options.map((option) => optionValue(option)?.id)
  if (currentIds.some((id) => !id)) {
    throw new Error("All options require stable ids before reordering")
  }
  if (optionIds.length !== options.length || new Set(optionIds).size !== optionIds.length) {
    throw new Error("Reorder must include every option id exactly once")
  }
  const byId = new Map(options.map((option) => [optionValue(option)!.id!, option]))
  return optionIds.map((id) => {
    const option = byId.get(id)
    if (!option) throw new Error(`Option '${id}' not found`)
    return option
  })
}

function parseStatus(status?: string): StudyGuideOptionValue["status"] {
  if (status === undefined || status === "approve" || status === "reject" || status === "neutral") {
    return status
  }
  throw new Error("Status must be approve, reject, or neutral")
}

async function getQuestionOptions(slug: string, questionId: string): Promise<StudyGuideOption[]> {
  const outline = await getClient().get<OutlineResponse>(`/interviews/${slug}/outline`)
  return findQuestionOptions(outline, questionId)
}

async function saveQuestionOptions(slug: string, questionId: string, options: StudyGuideOption[]): Promise<unknown> {
  return getClient().patch(`/interviews/${slug}/questions/${questionId}`, { options })
}

export function registerOutlineCommand(program: Command): void {
  const outline = program
    .command("outline")
    .description("Manage study guide outline — sections and questions")

  // ── outline show ─────────────────────────────────────────

  outline
    .command("show <slug>")
    .description("Show study guide outline")
    .option("--json", "Output the complete study guide as JSON")
    .action(async (slug: string, opts: { json?: boolean }) => {
      try {
        const client = getClient()
        const data = await client.get<OutlineResponse>(`/interviews/${slug}/outline`)

        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const rows: string[][] = []
        for (const section of data.outline) {
          rows.push([
            section.readableId ?? "-",
            `[${section.sectionType}] ${section.sectionTitle}`,
            "",
            "",
          ])
          for (const item of section.items) {
            rows.push([
              "",
              item.id ?? "-",
              item.questionType ?? item.itemType,
              item.text,
            ])
            for (const option of item.options ?? []) {
              const value = optionValue(option)
              rows.push([
                "",
                value?.id ?? "-",
                value?.status ? `option:${value.status}` : "option",
                typeof option === "string" ? option : option.text,
              ])
            }
          }
        }

        printData(
          ["Section", "ID", "Type", "Text"],
          rows,
          data,
        )
      } catch (err) {
        handleError(err)
      }
    })

  // ── outline section ──────────────────────────────────────

  const section = outline
    .command("section")
    .description("Manage sections")

  section
    .command("add <slug>")
    .description("Add a section")
    .requiredOption("-t, --title <title>", "Section title")
    .option("--type <type>", "Section type: flat or screening", "flat")
    .option("--description <desc>", "Section description")
    .option("--instruction <text>", "Interviewer instruction for the whole section")
    .option("--planned-minutes <n>", "Planned minutes for the section (FGD only, 1-240)")
    .option("--after <uuid>", "Insert after this section UUID")
    .action(async (slug: string, opts: {
      title: string; type: string; description?: string; instruction?: string; plannedMinutes?: string; after?: string
    }) => {
      try {
        const client = getClient()
        const body: Record<string, unknown> = {
          title: opts.title,
          sectionType: opts.type,
        }
        if (opts.description) body["description"] = opts.description
        if (opts.instruction) body["sectionInstruction"] = opts.instruction
        if (opts.plannedMinutes !== undefined) body["plannedMinutes"] = parsePlannedMinutes(opts.plannedMinutes)
        if (opts.after) body["after"] = opts.after

        const data = await client.post(`/interviews/${slug}/sections`, body)
        success("Section added")
        printJsonDocument(data)
      } catch (err) {
        handleError(err)
      }
    })

  section
    .command("update <slug> <section-id>")
    .description("Update a section")
    .option("-t, --title <title>", "New title")
    .option("--type <type>", "New section type: flat or screening")
    .option("--description <desc>", "New description")
    .option("--instruction <text>", "New section instruction")
    .option("--clear-instruction", "Remove the section instruction")
    .option("--planned-minutes <n>", "New planned minutes (FGD only, 1-240)")
    .option("--clear-planned-minutes", "Remove the planned minutes")
    .action(async (slug: string, sectionId: string, opts: {
      title?: string; type?: string; description?: string; instruction?: string; clearInstruction?: boolean;
      plannedMinutes?: string; clearPlannedMinutes?: boolean
    }) => {
      try {
        const client = getClient()
        const body: Record<string, unknown> = {}
        if (opts.title) body["title"] = opts.title
        if (opts.type) body["sectionType"] = opts.type
        if (opts.description) body["description"] = opts.description
        if (opts.instruction && opts.clearInstruction) {
          throw new Error("--instruction and --clear-instruction cannot be used together")
        }
        if (opts.instruction) body["sectionInstruction"] = opts.instruction
        if (opts.clearInstruction) body["sectionInstruction"] = null
        if (opts.plannedMinutes !== undefined && opts.clearPlannedMinutes) {
          throw new Error("--planned-minutes and --clear-planned-minutes cannot be used together")
        }
        if (opts.plannedMinutes !== undefined) body["plannedMinutes"] = parsePlannedMinutes(opts.plannedMinutes)
        if (opts.clearPlannedMinutes) body["plannedMinutes"] = null

        const data = await client.patch(`/interviews/${slug}/sections/${sectionId}`, body)
        success("Section updated")
        printJsonDocument(data)
      } catch (err) {
        handleError(err)
      }
    })

  section
    .command("delete <slug> <section-id>")
    .description("Delete a section and all its questions")
    .action(async (slug: string, sectionId: string) => {
      try {
        const client = getClient()
        await client.delete(`/interviews/${slug}/sections/${sectionId}`)
        success("Section deleted")
      } catch (err) {
        handleError(err)
      }
    })

  section
    .command("reorder <slug>")
    .description("Reorder sections by UUID list")
    .argument("<uuids...>", "Ordered section UUIDs")
    .action(async (slug: string, uuids: string[]) => {
      try {
        const client = getClient()
        const data = await client.put(`/interviews/${slug}/sections/reorder`, { order: uuids })
        success("Sections reordered")
        printJsonDocument(data)
      } catch (err) {
        handleError(err)
      }
    })

  // ── outline question ─────────────────────────────────────

  const question = outline
    .command("question")
    .description("Manage questions")

  question
    .command("add <slug> <section-id>")
    .description("Add a question to a section")
    .option("--text <text>", "Question text (required unless --payload is used)")
    .option("--type <type>", "Question type: open_ended, multiple_choice, scale, submission, cascading, matrix, ranking, proportion, statement", "open_ended")
    .option("--follow-up <level>", "Follow-up for open-ended questions: none, light, heavy, timed")
    .option("--time-budget <minutes>", "Time budget for timed follow-up (0.1-60 minutes)")
    .option("--options <opts>", "Comma-separated options; UUIDs are generated automatically (e.g. +全职,-学生,其他)")
    .option("--multi-select", "Allow multiple selections (for multiple_choice)")
    .option("--min-label <label>", "Scale min label (for scale type)")
    .option("--max-label <label>", "Scale max label (for scale type)")
    .option("--min-value <n>", "Scale min value (for scale type)")
    .option("--max-value <n>", "Scale max value (for scale type)")
    .option("--allow-text", "Allow text input (for submission type, default: true)")
    .option("--no-allow-text", "Disable text input (for submission type)")
    .option("--allow-media", "Allow media upload (for submission type, default: true)")
    .option("--no-allow-media", "Disable media upload (for submission type)")
    .option("--max-files <n>", "Max files for submission (default: 5)")
    .option("--accepted-types <types>", "Accepted file types: image,video,document (default: all)")
    .option("--instructions <text>", "Interview guide instructions")
    .option("--logic <json>", "Conditional logic JSON (jump / showIf); referenced questions must already exist")
    .option("--attach <files...>", "Upload and attach images (jpg/png/webp), mp4 videos or PDFs shown with the question")
    .option("--after <uuid>", "Insert after this question UUID")
    .option("--payload <json>", "Raw JSON body (overrides all other options except --attach)")
    .action(async (slug: string, sectionId: string, opts: {
      text?: string; type: string; followUp?: string; timeBudget?: string; options?: string;
      multiSelect?: boolean; minLabel?: string; maxLabel?: string; minValue?: string; maxValue?: string;
      allowText?: boolean; allowMedia?: boolean; maxFiles?: string; acceptedTypes?: string;
      instructions?: string; logic?: string; attach?: string[]; after?: string; payload?: string
    }) => {
      try {
        const client = getClient()
        let body: Record<string, unknown>

        if (opts.payload) {
          body = parsePayload(opts.payload)
        } else {
          if (!opts.text) throw new Error("--text is required unless --payload is used")
          body = {
            text: opts.text,
            ...buildQuestionDiscriminants(opts.type),
          }
          if (opts.followUp) body["followUp"] = opts.followUp
          if (opts.timeBudget !== undefined) body["timeBudget"] = opts.timeBudget
          if (opts.options) body["options"] = parseOptions(opts.options)
          if (opts.multiSelect) body["multiSelect"] = true
          if (opts.type === "scale") body["scaleConfig"] = buildScaleConfig(opts, true)
          const submissionConfig = buildSubmissionConfig(opts.type, opts)
          if (submissionConfig) body["submissionConfig"] = submissionConfig
          if (opts.instructions) body["addInstructions"] = opts.instructions
          if (opts.logic) body["conditionalLogic"] = parseLogic(opts.logic)
          if (opts.after) body["after"] = opts.after
        }

        assertFollowUpSupported(body)

        let data = await client.post<{ question?: { id: string } }>(
          `/interviews/${slug}/sections/${sectionId}/questions`,
          withStableOptionIds(body),
        )
        if (opts.attach?.length) {
          const questionId = data.question?.id
          if (!questionId) throw new Error("Question was created but the response has no question id; attach files with question update")
          data = (await attachAfterSave(slug, questionId, opts.attach)) as typeof data
        }
        success("Question added")
        printJsonDocument(data)
      } catch (err) {
        handleError(err)
      }
    })

  question
    .command("update <slug> <question-id>")
    .description("Update a question")
    .option("--text <text>", "New question text")
    .option("--type <type>", "New question type: open_ended, multiple_choice, scale, submission, cascading, matrix, ranking, proportion, statement")
    .option("--follow-up <level>", "New follow-up level for an open-ended question: none, light, heavy, timed")
    .option("--time-budget <minutes>", "Time budget for timed follow-up (0.1-60 minutes)")
    .option("--options <opts>", "Replace options with new UUIDs; use --payload to preserve existing option ids")
    .option("--multi-select", "Allow multiple selections")
    .option("--no-multi-select", "Single selection only")
    .option("--min-label <label>", "New scale min label")
    .option("--max-label <label>", "New scale max label")
    .option("--min-value <n>", "New scale min value")
    .option("--max-value <n>", "New scale max value")
    .option("--instructions <text>", "New interview guide instructions")
    .option("--logic <json>", "Replace conditional logic (jump / showIf) with this JSON")
    .option("--clear-logic", "Remove all conditional logic from the question")
    .option("--attach <files...>", "Upload and append media (jpg/png/webp/mp4/pdf) to the question")
    .option("--payload <json>", "Raw JSON body (overrides all other options except --attach)")
    .action(async (slug: string, questionId: string, opts: {
      text?: string; type?: string; followUp?: string; timeBudget?: string; options?: string;
      multiSelect?: boolean; minLabel?: string; maxLabel?: string; minValue?: string; maxValue?: string;
      instructions?: string; logic?: string; clearLogic?: boolean; attach?: string[]; payload?: string
    }) => {
      try {
        const client = getClient()
        let body: Record<string, unknown>

        if (opts.payload) {
          body = parsePayload(opts.payload)
        } else {
          body = {}
          if (opts.text) body["text"] = opts.text
          if (opts.type) {
            if (opts.type === "submission") {
              throw new Error("Changing to submission requires --payload with a complete submissionConfig")
            }
            Object.assign(body, buildQuestionDiscriminants(opts.type))
          }
          if (opts.followUp) body["followUp"] = opts.followUp
          if (opts.timeBudget !== undefined) body["timeBudget"] = opts.timeBudget
          if (opts.options) body["options"] = parseOptions(opts.options)
          if (opts.multiSelect !== undefined) body["multiSelect"] = opts.multiSelect
          const scaleConfig = buildScaleConfig(opts)
          if (scaleConfig) body["scaleConfig"] = scaleConfig
          if (opts.instructions) body["addInstructions"] = opts.instructions
          if (opts.logic && opts.clearLogic) throw new Error("--logic and --clear-logic cannot be used together")
          if (opts.logic) body["conditionalLogic"] = parseLogic(opts.logic)
          if (opts.clearLogic) body["conditionalLogic"] = null
        }

        const needsFollowUpCheck = Object.hasOwn(body, "followUp") || Object.hasOwn(body, "timeBudget")
        const needsScaleMerge = !opts.payload && body["scaleConfig"] !== undefined
        const needsCurrent = needsFollowUpCheck || needsScaleMerge
        const current = needsCurrent
          ? findQuestion(await client.get<OutlineResponse>(`/interviews/${slug}/outline`), questionId)
          : undefined

        // Validate everything before uploading, so a rejected update leaves no orphan files.
        if (needsFollowUpCheck) {
          const currentQuestionType = typeof body["questionType"] === "string"
            ? body["questionType"]
            : resolveQuestionType(current!)
          assertFollowUpSupported(body, currentQuestionType)
        }
        if (needsScaleMerge) {
          body["scaleConfig"] = mergeScaleValueLabels(
            body["scaleConfig"] as Record<string, unknown>,
            current!.scaleConfig,
          )
        }
        let data: unknown
        if (Object.keys(body).length > 0) {
          data = await client.patch(
            `/interviews/${slug}/questions/${questionId}`,
            withStableOptionIds(body),
          )
        }
        if (opts.attach?.length) {
          data = await attachAfterSave(slug, questionId, opts.attach)
        }
        if (data === undefined) throw new Error("Nothing to update")
        success("Question updated")
        printJsonDocument(data)
      } catch (err) {
        handleError(err)
      }
    })

  question
    .command("delete <slug> <question-id>")
    .description("Delete a question")
    .action(async (slug: string, questionId: string) => {
      try {
        const client = getClient()
        await client.delete(`/interviews/${slug}/questions/${questionId}`)
        success("Question deleted")
      } catch (err) {
        handleError(err)
      }
    })

  question
    .command("reorder <slug> <section-id>")
    .description("Reorder questions within a section by UUID list")
    .argument("<uuids...>", "Ordered question UUIDs")
    .action(async (slug: string, sectionId: string, uuids: string[]) => {
      try {
        const client = getClient()
        const data = await client.put(`/interviews/${slug}/sections/${sectionId}/questions/reorder`, { order: uuids })
        success("Questions reordered")
        printJsonDocument(data)
      } catch (err) {
        handleError(err)
      }
    })

  const option = question
    .command("option")
    .description("Manage question options by stable option id")

  option
    .command("add <slug> <question-id>")
    .description("Add an option with a new UUID")
    .requiredOption("--text <text>", "Option text")
    .option("--status <status>", "Option status: approve, reject, neutral")
    .action(async (slug: string, questionId: string, opts: { text: string; status?: string }) => {
      try {
        const options = await getQuestionOptions(slug, questionId)
        const status = parseStatus(opts.status)
        const nextOption: StudyGuideOptionValue = {
          id: randomUUID(),
          text: opts.text,
          ...(status ? { status } : {}),
        }
        const data = await saveQuestionOptions(slug, questionId, [...options, nextOption])
        success(`Option added: ${nextOption.id}`)
        printJsonDocument(data)
      } catch (err) {
        handleError(err)
      }
    })

  option
    .command("update <slug> <question-id> <option-id>")
    .description("Update an option without changing its UUID")
    .option("--text <text>", "New option text")
    .option("--status <status>", "New status: approve, reject, neutral")
    .action(async (slug: string, questionId: string, optionId: string, opts: { text?: string; status?: string }) => {
      try {
        if (opts.text === undefined && opts.status === undefined) {
          throw new Error("Provide --text or --status")
        }
        const options = await getQuestionOptions(slug, questionId)
        const data = await saveQuestionOptions(slug, questionId, updateOptionById(options, optionId, {
          ...(opts.text !== undefined ? { text: opts.text } : {}),
          ...(opts.status !== undefined ? { status: parseStatus(opts.status) } : {}),
        }))
        success(`Option updated: ${optionId}`)
        printJsonDocument(data)
      } catch (err) {
        handleError(err)
      }
    })

  option
    .command("delete <slug> <question-id> <option-id>")
    .description("Delete an option by UUID")
    .action(async (slug: string, questionId: string, optionId: string) => {
      try {
        const options = await getQuestionOptions(slug, questionId)
        const data = await saveQuestionOptions(slug, questionId, deleteOptionById(options, optionId))
        success(`Option deleted: ${optionId}`)
        printJsonDocument(data)
      } catch (err) {
        handleError(err)
      }
    })

  option
    .command("reorder <slug> <question-id>")
    .description("Reorder options without changing their UUIDs")
    .argument("<option-ids...>", "Every option UUID in the desired order")
    .action(async (slug: string, questionId: string, optionIds: string[]) => {
      try {
        const options = await getQuestionOptions(slug, questionId)
        const data = await saveQuestionOptions(slug, questionId, reorderOptions(options, optionIds))
        success("Options reordered")
        printJsonDocument(data)
      } catch (err) {
        handleError(err)
      }
    })
}
