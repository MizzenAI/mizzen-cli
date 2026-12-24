import { Command } from "commander"
import { getClient, type QueryParams } from "../../client"
import { handleError } from "../../errors"
import { colorStatus } from "../../format"
import { printData, printJsonDocument, printKeyValue } from "../../output"
import {
  buildBriefObject,
  normalizeIdList,
  parseIntRange,
  parseOptionalBoolean,
  readJsonInput,
  resolveIdempotencyKey,
  truncate,
} from "./helpers"
import { submitPersonaTask, taskCommand, type TaskOptions } from "./tasks"
import type { ExploreResult, GroupingDetail, UpdatePreviewResponse } from "./types"

const GROUPING_EXPLORE_TIMEOUT_MS = 180_000

function validateSource(body: Record<string, unknown>, mode: "build" | "update" | "grouping"): void {
  const { sample_ids: ids, sample_query: query, snapshot_id: snapshot } = body
  const grouping = mode === "grouping"
  if (ids != null && !Array.isArray(ids)) throw new Error("sample_ids must be an array")
  if (snapshot != null && (typeof snapshot !== "string" || !snapshot.trim())) {
    throw new Error("snapshot_id must be a non-empty UUID")
  }
  if (mode === "update" && Object.hasOwn(body, "sample_query")) {
    throw new Error("update run does not support sample_query")
  }
  // Build and update default to an empty tuple. Grouping treats [] as an explicit, invalid source.
  const hasIds = Array.isArray(ids) && (grouping || ids.length > 0)
  if ([hasIds, query != null, snapshot != null].filter(Boolean).length !== 1) {
    const sources = mode === "update" ? "sample_ids or snapshot_id" : "sample_ids, sample_query or snapshot_id"
    throw new Error(`Provide exactly one of ${sources} via --sample-ids or --input/--file`)
  }
  if (hasIds && (ids.length < (grouping ? 2 : 1) || ids.length > 500 || new Set(ids).size !== ids.length)) {
    throw new Error(`Provide ${grouping ? 2 : 1}..500 unique sample_ids`)
  }
  if (mode === "build") {
    const selectors = [body.grouping_task_id, body.candidate_k, body.group_id].filter(v => v != null)
    if (selectors.length && (selectors.length !== 3 || snapshot == null)) {
      throw new Error("To build one group, provide snapshot_id, grouping_task_id, candidate_k and group_id together")
    }
  }
}

interface GroupingOptions {
  sampleIds?: string[]
  request?: string
  focusDimensions?: string[]
  targetClusterCount?: string
  tagIds?: string[]
  allowOutliers?: boolean | string
  input?: string
  file?: string
}

function groupingOptions(command: Command): Command {
  return command
    .option("--sample-ids <ids...>", "2..500 sample UUIDs, or use sample_query or snapshot_id in JSON")
    .option("--request <text>", "Natural-language grouping direction")
    .option("--focus-dimensions <dims...>", "Focus dimensions (up to 8)")
    .option("--target-cluster-count <n>", "Target number of clusters (2..20)")
    .option("--tag-ids <ids...>", "Tag UUIDs (up to 20)")
    .option("--allow-outliers [bool]", "Allow outliers (true/false)")
    .option("--input <json>", "Grouping request JSON string")
    .option("--file <path>", "Path to request JSON file (use '-' for stdin)")
}

function groupingBody(opts: GroupingOptions): Record<string, unknown> {
  const body = readJsonInput(opts) ?? {}
  const ids = normalizeIdList(opts.sampleIds)
  if (ids.length) body.sample_ids = ids
  if (opts.request !== undefined) body.request = opts.request
  if (opts.focusDimensions?.length) body.focus_dimensions = opts.focusDimensions
  if (opts.targetClusterCount !== undefined) {
    body.target_cluster_count = parseIntRange(opts.targetClusterCount, "--target-cluster-count", 2, 20)
  }
  const tagIds = normalizeIdList(opts.tagIds)
  if (tagIds.length) body.tag_ids = tagIds
  const allowOutliers = parseOptionalBoolean(opts.allowOutliers, "--allow-outliers")
  if (allowOutliers !== undefined) body.allow_outliers = allowOutliers
  validateSource(body, "grouping")
  if ((body.sample_limit != null || body.sample_strategy != null) && body.sample_query == null) {
    throw new Error("sample_limit and sample_strategy require sample_query")
  }
  if (body.sample_strategy != null && body.sample_limit == null) throw new Error("sample_strategy requires sample_limit")
  return body
}

function printGroupingDetail(data: GroupingDetail): void {
  const { proposal } = data
  const pairs: Array<[string, string]> = [["Task ID", data.task_id], ["Status", colorStatus(data.status)]]
  if (data.snapshot_id) pairs.push(["Snapshot ID", data.snapshot_id])
  if (!proposal) return printKeyValue(pairs)

  if (proposal.status !== data.status) pairs.push(["Proposal Status", colorStatus(proposal.status)])
  const sharded = "candidates" in proposal
  const proposalId = data.proposal_id ?? (sharded ? proposal.proposal_id : null)
  if (proposalId) pairs.push(["Proposal ID", proposalId])
  if (proposal.explanation) pairs.push(["Explanation", truncate(proposal.explanation, 120)])

  if (sharded) {
    const selected = proposal.candidates.find(c => c.k === proposal.recommended_k)
    pairs.push(["Recommended K", String(proposal.recommended_k)])
    if (selected) pairs.push(["Pending", String(selected.pending_count)])
    printKeyValue(pairs)
    if (!selected?.groups.length) {
      process.stdout.write("No groups available for the recommended candidate.\n")
      return
    }
    printData(["Group", "Name", "Samples", "Definition"], selected.groups.map(g => [
      g.group_id, truncate(g.name, 36), String(g.size), truncate(g.definition, 60),
    ]))
    return
  }

  const excluded = proposal.members?.filter(m => m.excluded_reason != null).length
  if (proposal.unassigned_ids) pairs.push(["Unassigned", String(proposal.unassigned_ids.length)])
  else if (excluded) pairs.push(["Excluded", String(excluded)])
  printKeyValue(pairs)
  if (proposal.groups?.length) {
    printData(["Group", "Name", "Samples"], proposal.groups.map(g => [
      g.group_id, truncate(g.name, 36), String(g.member_ids.length),
    ]))
  } else if (proposal.archetypes?.length) {
    printData(["Archetype", "Name", "Summary"], proposal.archetypes.map(a => [
      a.archetype_id, truncate(a.name, 36), truncate(a.summary, 60),
    ]))
  }
}

export function registerPersonaLifecycleCommands(persona: Command): void {
  // ── persona build ────────────────────────────────────────

  taskCommand(persona, "build")
    .description("Build a new persona from samples (async task)")
    .option("--name <name>", "Persona name")
    .option("--sample-ids <ids...>", "Sample UUIDs, or use sample_query or snapshot_id in JSON")
    .option("--purpose <text>", "Build brief purpose")
    .option("--focus <text>", "Build brief focus")
    .option("--input <json>", "Full BuildRequest JSON string")
    .option("--file <path>", "Path to BuildRequest JSON file (use '-' for stdin)")
    .option("--idempotency-key <key>", "Idempotency key (auto-generated UUIDv4 if omitted)")
    .action(async (opts: TaskOptions & {
      name?: string
      sampleIds?: string[]
      purpose?: string
      focus?: string
      input?: string
      file?: string
      idempotencyKey?: string
    }) => {
      try {
        const body: Record<string, unknown> = { ...(readJsonInput(opts) ?? {}) }
        if (opts.name !== undefined) body["name"] = opts.name
        const sampleIds = normalizeIdList(opts.sampleIds)
        if (sampleIds.length > 0) body["sample_ids"] = sampleIds
        const brief = buildBriefObject(body["brief"], opts)
        if (brief) body["brief"] = brief
        body["idempotency_key"] = resolveIdempotencyKey(opts.idempotencyKey, body)

        if (typeof body["name"] !== "string" || !body["name"].trim()) {
          throw new Error("--name (or name in --input/--file) is required")
        }
        validateSource(body, "build")
        await submitPersonaTask("/personas/builds", body, opts, "Persona build")
      } catch (err) {
        handleError(err)
      }
    })

  // ── persona update ───────────────────────────────────────

  const update = persona
    .command("update")
    .description("Preview and run persona version updates")

  update
    .command("preview <persona-id>")
    .description("Preview sample diff before updating a persona")
    .option("--include <ids...>", "Sample UUIDs to include")
    .option("--exclude <ids...>", "Sample UUIDs to exclude")
    .option("--include-sources", "Include source attribution details")
    .option("--input <json>", "Preview request JSON string")
    .option("--file <path>", "Path to preview request JSON file (use '-' for stdin)")
    .option("--json", "Output raw JSON")
    .action(async (personaId: string, opts: {
      include?: string[]
      exclude?: string[]
      includeSources?: boolean
      input?: string
      file?: string
      json?: boolean
    }) => {
      try {
        const body: Record<string, unknown> = { ...(readJsonInput(opts) ?? {}) }
        const include = normalizeIdList(opts.include)
        const exclude = normalizeIdList(opts.exclude)
        if (include.length > 0) body["include"] = include
        if (exclude.length > 0) body["exclude"] = exclude

        const params: QueryParams = {}
        if (opts.includeSources) params["include_sources"] = true

        const data = await getClient().post<UpdatePreviewResponse>(
          `/personas/${encodeURIComponent(personaId)}/updates/preview`,
          body,
          { params },
        )
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const pairs: Array<[string, string]> = [["Base Version", data.base_version_id]]
        if (data.snapshot_id) pairs.push(["Snapshot ID", data.snapshot_id])
        printKeyValue([...pairs,
          ["Final Samples", String(data.total_sample_count ?? data.sample_ids.length)],
          ["Added", String(data.added_ids.length)],
          ["Removed", String(data.removed_ids.length)],
          ["Manual", String(data.manual_ids.length)],
        ])
      } catch (err) {
        handleError(err)
      }
    })

  taskCommand(update, "run <persona-id>")
    .description("Run a persona update task (async)")
    .option("--base-version <version-id>", "Base version UUID")
    .option("--sample-ids <ids...>", "Target sample UUIDs, or use snapshot_id in JSON")
    .option("--purpose <text>", "Update brief purpose")
    .option("--focus <text>", "Update brief focus")
    .option("--input <json>", "Full UpdateRequest JSON string")
    .option("--file <path>", "Path to UpdateRequest JSON file (use '-' for stdin)")
    .option("--idempotency-key <key>", "Idempotency key (auto-generated UUIDv4 if omitted)")
    .action(async (personaId: string, opts: TaskOptions & {
      baseVersion?: string
      sampleIds?: string[]
      purpose?: string
      focus?: string
      input?: string
      file?: string
      idempotencyKey?: string
    }) => {
      try {
        const body: Record<string, unknown> = { ...(readJsonInput(opts) ?? {}) }
        if (opts.baseVersion !== undefined) body["base_version_id"] = opts.baseVersion
        const sampleIds = normalizeIdList(opts.sampleIds)
        if (sampleIds.length > 0) body["sample_ids"] = sampleIds
        const brief = buildBriefObject(body["brief"], opts)
        if (brief) body["brief"] = brief
        body["idempotency_key"] = resolveIdempotencyKey(opts.idempotencyKey, body)

        if (typeof body["base_version_id"] !== "string" || !body["base_version_id"].trim()) {
          throw new Error("--base-version (or base_version_id in --input/--file) is required")
        }
        validateSource(body, "update")
        await submitPersonaTask(`/personas/${encodeURIComponent(personaId)}/updates`, body, opts, "Persona update")
      } catch (err) {
        handleError(err)
      }
    })

  // ── persona grouping ─────────────────────────────────────

  const grouping = persona
    .command("grouping")
    .description("Explore archetypes and run automated sample grouping")

  groupingOptions(grouping.command("explore"))
    .description("Explore archetype clusters synchronously (180s timeout)")
    .option("--json", "Output raw JSON")
    .action(async (opts: GroupingOptions & { json?: boolean }) => {
      try {
        const data = await getClient().post<ExploreResult>("/personas/grouping/explore", groupingBody(opts), {
          timeoutMs: GROUPING_EXPLORE_TIMEOUT_MS,
        })
        if (opts.json) return printJsonDocument(data)
        const pairs: Array<[string, string]> = [
          ["Status", colorStatus(data.status)],
          ["Total Samples", String(data.total_samples)],
          ["Sampled", String(data.sampled_count)],
          ["Est. Outliers", String(data.estimated_outlier_count)],
        ]
        if (data.dimensions_used.length) pairs.push(["Dimensions", data.dimensions_used.join(", ")])
        if (data.rationale) pairs.push(["Rationale", truncate(data.rationale, 120)])
        printKeyValue(pairs)
        if (data.archetypes.length) {
          printData(["ID", "Name", "Est. Count", "Summary"], data.archetypes.map(a => [
            a.archetype_id, truncate(a.name, 32), String(a.estimated_total_count), truncate(a.summary, 68),
          ]))
        }
      } catch (err) {
        handleError(err)
      }
    })

  groupingOptions(taskCommand(grouping, "start", "Wait for grouping and fetch the proposal"))
    .description("Start grouping. A snapshot_id enables automatic exploration")
    .option("--auto-explore", "Automatically explore archetypes before grouping")
    .option("--idempotency-key <key>", "Idempotency key (auto-generated UUIDv4 if omitted)")
    .action(async (opts: GroupingOptions & TaskOptions & { autoExplore?: boolean; idempotencyKey?: string }) => {
      try {
        const body = groupingBody(opts)
        if (opts.autoExplore) body.auto_explore = true
        body.idempotency_key = resolveIdempotencyKey(opts.idempotencyKey, body)
        if (body.snapshot_id != null && body.confirmed_archetypes != null) {
          throw new Error("snapshot_id cannot be used with confirmed_archetypes")
        }
        const confirmed = Array.isArray(body.confirmed_archetypes) && body.confirmed_archetypes.length
        const request = typeof body.request === "string" && body.request.trim()
        if (!body.snapshot_id && !confirmed && body.auto_explore !== true && !request) {
          throw new Error("Provide --request, --auto-explore, snapshot_id or confirmed_archetypes")
        }
        await submitPersonaTask("/personas/grouping", body, opts, "Grouping task", {
          command: "grouping", render: printGroupingDetail,
        })
      } catch (err) {
        handleError(err)
      }
    })

  grouping
    .command("get <task-id>")
    .description("Get grouping task status and proposed groups")
    .option("--json", "Output raw JSON")
    .action(async (taskId: string, opts: { json?: boolean }) => {
      try {
        const data = await getClient().get<GroupingDetail>(`/personas/grouping/${encodeURIComponent(taskId)}`)
        if (opts.json) {
          printJsonDocument(data)
          return
        }
        printGroupingDetail(data)
      } catch (err) {
        handleError(err)
      }
    })

  taskCommand(grouping, "confirm <task-id>", "Wait for the batch build task")
    .description("Confirm a grouping proposal and trigger batch persona build (async)")
    .option("--input <json>", "V1: proposal_id, groups[{group_id,name,member_ids}], unassigned_ids? | S9 V2: proposal_version=2, proposal_id, candidate_k, overrides?")
    .option("--file <path>", "Path to grouping confirmation JSON file (use '-' for stdin)")
    .addHelpText("after", `
Use grouping get <task-id> --json first. Replace placeholders with the full 64-character proposal ID and actual UUIDs.
V1: {"proposal_id":"<hash>","groups":[{"group_id":"G01","name":"A","member_ids":["<uuid>"]}],"unassigned_ids":[]}
S9: {"proposal_version":2,"proposal_id":"<hash>","candidate_k":2}
Use the materialized recommended_k for S9. Requires a V2-capable Open API.`)
    .action(async (taskId: string, opts: TaskOptions & {
      input?: string
      file?: string
    }) => {
      try {
        const body = readJsonInput(opts, { required: true })!
        await submitPersonaTask(`/personas/grouping/${encodeURIComponent(taskId)}/confirm`, body, opts, "Grouping build")
      } catch (err) {
        handleError(err)
      }
    })
}
