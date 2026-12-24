import { Command } from "commander"
import { getClient, type QueryParams } from "../../client"
import { handleError } from "../../errors"
import { info, printData, printJsonDocument, printKeyValue } from "../../output"
import {
  requireList,
  collectOption,
  formatSimpleValue,
  normalizeIdList,
  parseOptionalBoolean,
  parsePositiveInt,
  printObjectSummary,
  readJsonInput,
  truncate,
} from "./helpers"
import type { CreditEstimate, SampleProject, SampleQuery, SampleSearchResponse, SampleTag } from "./types"

const ESTIMATE_SHORTCUT_KINDS = new Set(["build", "update", "grouping_confirm"])

export function registerPersonaSampleCommands(persona: Command): void {
  const sample = persona
    .command("sample")
    .description("Browse projects, tags, and search samples for persona building")

  sample
    .command("projects")
    .description("List sample source projects")
    .option("--json", "Output raw JSON")
    .action(async (opts: { json?: boolean }) => {
      try {
        const data = await getClient().get<{ items: SampleProject[] }>("/personas/samples/projects")
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const items = requireList(data.items)
        if (items.length === 0) {
          info("No sample projects found.")
          return
        }

        printData(
          ["Project ID", "Title"],
          items.map((p) => [
            p.id,
            truncate(p.title || "(untitled)", 60),
          ]),
          data,
        )
      } catch (err) {
        handleError(err)
      }
    })

  sample
    .command("tags")
    .description("List sample tag definitions")
    .option("--json", "Output raw JSON")
    .action(async (opts: { json?: boolean }) => {
      try {
        const data = await getClient().get<{ items: SampleTag[] }>("/personas/samples/tags")
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const items = requireList(data.items)
        if (items.length === 0) {
          info("No sample tags found.")
          return
        }

        printData(
          ["Tag ID", "Name", "Theme", "Type", "Options", "Official"],
          items.map((t) => [
            t.id,
            truncate(t.name, 32),
            truncate(t.theme ?? "-", 24),
            t.value_type ?? "-",
            truncate(t.options.join(", "), 48),
            t.official ? "yes" : "no",
          ]),
          data,
        )
      } catch (err) {
        handleError(err)
      }
    })

  sample
    .command("search")
    .description("Search samples with filters or a full SampleQuery JSON payload")
    .option("--search <query>", "Full-text search query")
    .option("--project-id <id>", "Filter by project UUID (repeatable)", collectOption, [])
    .option("--sample-ids <ids...>", "Filter by sample UUIDs (space or comma separated)")
    .option("--match <mode>", "Condition match mode (e.g. all, any)")
    .option("--include-inferred [bool]", "Include inferred tag values (true/false)")
    .option("--after <cursor>", "Pagination cursor")
    .option("--limit <n>", "Maximum number of samples to return")
    .option("--input <json>", "SampleQuery JSON string")
    .option("--file <path>", "Path to SampleQuery JSON file (use '-' for stdin)")
    .option("--json", "Output raw JSON")
    .action(async (opts: {
      search?: string
      projectId: string[]
      sampleIds?: string[]
      match?: string
      includeInferred?: boolean | string
      after?: string
      limit?: string
      input?: string
      file?: string
      json?: boolean
    }) => {
      try {
        const base = readJsonInput(opts) ?? {}
        const body: SampleQuery = { ...base }

        if (opts.search !== undefined) body.search = opts.search
        const projectIds = normalizeIdList(opts.projectId)
        if (projectIds.length > 0) body.project_ids = projectIds
        const sampleIds = normalizeIdList(opts.sampleIds)
        if (sampleIds.length > 0) body.sample_ids = sampleIds
        if (opts.match !== undefined) body.match = opts.match
        const includeInferred = parseOptionalBoolean(opts.includeInferred, "--include-inferred")
        if (includeInferred !== undefined) body.include_inferred = includeInferred

        const params: QueryParams = {}
        if (opts.after !== undefined) params["after"] = opts.after
        if (opts.limit !== undefined) params["limit"] = parsePositiveInt(opts.limit, "--limit")

        const data = await getClient().post<SampleSearchResponse>("/personas/samples/search", body, { params })
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const items = requireList(data.items)
        if (items.length === 0) {
          info("No samples matched the search query.")
          return
        }

        printData(
          ["Sample ID", "Name", "Project", "Tags"],
          items.map(item => [
            item.sample_id,
            truncate(item.name, 32),
            truncate(item.project_ids.join(", "), 76),
            truncate(formatSimpleValue(item.tags), 40),
          ]),
          data,
        )
        if (data.next_after) {
          info(`Total: ${data.total ?? items.length}. Next cursor: --after ${data.next_after}`)
        }
      } catch (err) {
        handleError(err)
      }
    })

  persona
    .command("estimate")
    .description("Estimate credit cost for persona build, update, grouping, or research")
    .option("--kind <kind>", "Shortcut estimate kind: build, update, grouping_confirm")
    .option("--sample-ids <ids...>", "Sample UUIDs for shortcut estimation")
    .option("--group-count <n>", "Group count (for grouping_confirm)")
    .option(
      "--include-balance",
      "Include workspace credit balance (only for build, update, grouping_confirm; use 'mizzen-cli credits' otherwise)",
    )
    .option("--input <json>", "Estimate JSON (supports snapshot_id for build, update, grouping_confirm and grouping_start)")
    .option("--file <path>", "Path to estimate request JSON file (use '-' for stdin)")
    .option("--json", "Output raw JSON")
    .action(async (opts: {
      kind?: string
      sampleIds?: string[]
      groupCount?: string
      includeBalance?: boolean
      input?: string
      file?: string
      json?: boolean
    }) => {
      try {
        const jsonBody = readJsonInput(opts)
        const body = jsonBody ?? {}
        const sampleIds = normalizeIdList(opts.sampleIds)
        if (!jsonBody) {
          if (!opts.kind || !ESTIMATE_SHORTCUT_KINDS.has(opts.kind)) {
            throw new Error(`Use --input/--file or --kind <${[...ESTIMATE_SHORTCUT_KINDS].join("|")}> --sample-ids <ids...>`)
          }
          if (!sampleIds.length) throw new Error("--sample-ids is required for shortcut estimates")
        }
        if (opts.kind !== undefined) body.kind = opts.kind
        if (sampleIds.length) body.sample_ids = sampleIds
        if (opts.groupCount !== undefined) body.group_count = parsePositiveInt(opts.groupCount, "--group-count")
        if (opts.includeBalance) body.include_balance = true

        const kind = typeof body.kind === "string" ? body.kind : ""
        if (Object.hasOwn(body, "include_balance") && !ESTIMATE_SHORTCUT_KINDS.has(kind)) {
          throw new Error(
            `--include-balance / include_balance is only supported for ${[...ESTIMATE_SHORTCUT_KINDS].join(", ")} estimates`
            + (kind ? ` (got kind "${kind}")` : "")
            + ". Use `mizzen-cli credits` to check workspace credit balance.",
          )
        }
        const data = await getClient().post<CreditEstimate>("/personas/estimates", body)
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const pairs: Array<[string, string]> = []
        const keyMap: Array<[keyof CreditEstimate, string]> = [
          ["kind", "Estimate Kind"],
          ["min_credits", "Min Credits"],
          ["max_credits", "Max Credits"],
          ["record_count", "Records"],
          ["group_count", "Groups"],
          ["cached_sample_count", "Cached Samples"],
          ["transcript_mb", "Transcript (MB)"],
          ["formula_code", "Formula"],
          ["available_credits", "Available Credits"],
          ["sufficient", "Sufficient"],
          ["billing_channel", "Billing Channel"],
        ]
        for (const [field, label] of keyMap) {
          if (data[field] !== undefined && data[field] !== null) {
            pairs.push([label, formatSimpleValue(data[field])])
          }
        }
        if (pairs.length > 0) {
          printKeyValue(pairs)
        } else {
          printObjectSummary(data)
        }
      } catch (err) {
        handleError(err)
      }
    })
}
