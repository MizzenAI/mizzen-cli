import { Command } from "commander"
import { getClient, type QueryParams } from "../../client"
import { handleError } from "../../errors"
import { colorStatus } from "../../format"
import { info, printData, printJsonDocument, printKeyValue, success } from "../../output"
import {
  asList,
  asRecord,
  buildBriefObject,
  extractTaskId,
  formatSimpleValue,
  formatTaskProgress,
  formatTimestamp,
  normalizeIdList,
  parseIntRange,
  parseOptionalBoolean,
  printObjectSummary,
  readJsonInput,
  resolveIdempotencyKey,
  resolveWaitOptions,
  truncate,
  waitForPersonaTask,
} from "./helpers"
import type { AsyncTaskAccepted, PersonaTask } from "./types"

const GROUPING_EXPLORE_TIMEOUT_MS = 180_000

function printTaskSummary(task: PersonaTask): void {
  const pairs: Array<[string, string]> = [
    ["Task ID", task.id],
    ["Kind", task.kind ?? "-"],
    ["Status", colorStatus(task.status)],
    ["Stage", task.stage ?? "-"],
    ["Progress", formatTaskProgress(task.progress)],
    ["Created", formatTimestamp(task.created_at)],
    ["Finished", formatTimestamp(task.finished_at)],
  ]
  if (task.result && typeof task.result === "object") {
    const res = task.result
    if (typeof res["persona_id"] === "string") pairs.push(["Persona ID", res["persona_id"]])
    if (typeof res["version_id"] === "string") pairs.push(["Version ID", res["version_id"]])
    if (Array.isArray(res["persona_ids"])) pairs.push(["Persona IDs", res["persona_ids"].join(", ")])
  }
  printKeyValue(pairs)
}

function printGroupingDetail(data: Record<string, unknown>): void {
  const proposal = asRecord(data["proposal"])
  const pairs: Array<[string, string]> = []
  if (data["task_id"] ?? data["id"]) pairs.push(["Task ID", String(data["task_id"] ?? data["id"])])
  const taskStatus = typeof data["status"] === "string" ? data["status"] : undefined
  const proposalStatus = typeof proposal["status"] === "string" ? proposal["status"] : undefined
  if (taskStatus) pairs.push(["Status", colorStatus(taskStatus)])
  if (proposalStatus && proposalStatus !== taskStatus) {
    pairs.push(["Proposal Status", colorStatus(proposalStatus)])
  } else if (!taskStatus && proposalStatus) {
    pairs.push(["Status", colorStatus(proposalStatus)])
  }
  if (typeof data["proposal_id"] === "string") pairs.push(["Proposal ID", data["proposal_id"]])
  const unassignedIds = Array.isArray(proposal["unassigned_ids"])
    ? proposal["unassigned_ids"]
    : Array.isArray(data["unassigned_ids"])
      ? data["unassigned_ids"]
      : undefined
  if (unassignedIds !== undefined) {
    pairs.push(["Unassigned", String(unassignedIds.length)])
  } else if (Array.isArray(proposal["members"])) {
    const excludedCount = proposal["members"].filter((m) => {
      const rec = asRecord(m)
      return rec["excluded_reason"] !== null && rec["excluded_reason"] !== undefined
    }).length
    if (excludedCount > 0) {
      pairs.push(["Excluded", String(excludedCount)])
    }
  }
  if (typeof proposal["explanation"] === "string" && proposal["explanation"]) {
    pairs.push(["Explanation", truncate(proposal["explanation"], 120)])
  }
  if (pairs.length > 0) printKeyValue(pairs)

  const groups =
    Array.isArray(proposal["groups"]) && proposal["groups"].length > 0
      ? proposal["groups"]
      : Array.isArray(data["groups"]) && data["groups"].length > 0
        ? data["groups"]
        : Array.isArray(proposal["archetypes"]) && proposal["archetypes"].length > 0
          ? proposal["archetypes"]
          : Array.isArray(data["archetypes"]) && data["archetypes"].length > 0
            ? data["archetypes"]
            : []

  if (groups.length > 0) {
    process.stdout.write("\n")
    printData(
      ["Group", "Name", "Samples", "Description"],
      groups.map((group, idx) => {
        const g = asRecord(group)
        const groupId =
          typeof g["group_id"] === "string" && g["group_id"]
            ? g["group_id"]
            : typeof g["archetype_id"] === "string" && g["archetype_id"]
              ? g["archetype_id"]
              : String(idx + 1)
        const sampleCount = Array.isArray(g["member_ids"])
          ? g["member_ids"].length
          : Array.isArray(g["sample_ids"])
            ? g["sample_ids"].length
            : g["sample_count"]
        return [
          groupId,
          truncate(g["name"] ?? g["label"] ?? g["title"] ?? "-", 36),
          sampleCount !== undefined ? String(sampleCount) : "-",
          truncate(g["description"] ?? g["summary"] ?? g["rationale"] ?? "-", 60),
        ]
      }),
      data,
    )
  } else if (pairs.length === 0) {
    printObjectSummary(data)
  }
}

export function registerPersonaLifecycleCommands(persona: Command): void {
  // ── persona build ────────────────────────────────────────

  persona
    .command("build")
    .description("Build a new persona from samples (async task)")
    .option("--name <name>", "Persona name")
    .option("--sample-ids <ids...>", "Sample UUIDs (space or comma separated)")
    .option("--purpose <text>", "Build brief purpose")
    .option("--focus <text>", "Build brief focus")
    .option("--input <json>", "Full BuildRequest JSON string")
    .option("--file <path>", "Path to BuildRequest JSON file (use '-' for stdin)")
    .option("--idempotency-key <key>", "Idempotency key (auto-generated UUIDv4 if omitted)")
    .option("--wait", "Wait for the build task to reach a terminal state")
    .option("--poll-interval <seconds>", "Task polling interval in seconds (default: 2)")
    .option("--wait-timeout <seconds>", "Maximum wait time in seconds (default: 600)")
    .option("--json", "Output raw JSON")
    .action(async (opts: {
      name?: string
      sampleIds?: string[]
      purpose?: string
      focus?: string
      input?: string
      file?: string
      idempotencyKey?: string
      wait?: boolean
      pollInterval?: string
      waitTimeout?: string
      json?: boolean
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
        const hasSampleIds = Array.isArray(body["sample_ids"]) && body["sample_ids"].length > 0
        const hasSampleQuery = body["sample_query"] !== undefined && body["sample_query"] !== null
        if (hasSampleIds && hasSampleQuery) {
          throw new Error("sample_ids and sample_query cannot be used together")
        }
        if (!hasSampleIds && !hasSampleQuery) {
          throw new Error("Provide --sample-ids <ids...> or sample_query in --input/--file")
        }

        const waitOpts = opts.wait ? resolveWaitOptions(opts) : undefined
        const client = getClient()
        const accepted = await client.post<AsyncTaskAccepted>("/personas/builds", body)

        if (opts.wait) {
          const taskId = extractTaskId(accepted)
          const task = await waitForPersonaTask(client, taskId, waitOpts)
          if (opts.json) {
            printJsonDocument(task)
            return
          }
          success(`Persona build task ${taskId} ${task.status}`)
          printTaskSummary(task)
          return
        }

        if (opts.json) {
          printJsonDocument(accepted)
          return
        }
        const taskId = accepted.task_id ?? accepted.id ?? "-"
        success(`Persona build queued: ${taskId}`)
        printKeyValue([
          ["Task ID", taskId],
          ...(accepted.persona_id ? [["Persona ID", accepted.persona_id] as [string, string]] : []),
          ["Status", colorStatus(accepted.status ?? "queued")],
        ])
        if (taskId !== "-") {
          info(`Check progress: mizzen-cli persona task get ${taskId}`)
        }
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

        const data = await getClient().post<Record<string, unknown>>(
          `/personas/${encodeURIComponent(personaId)}/updates/preview`,
          body,
          { params },
        )
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const pairs: Array<[string, string]> = []
        if (typeof data["base_version_id"] === "string") pairs.push(["Base Version", data["base_version_id"]])
        if (Array.isArray(data["sample_ids"])) pairs.push(["Final Samples", String(data["sample_ids"].length)])
        if (Array.isArray(data["added_ids"])) pairs.push(["Added", String(data["added_ids"].length)])
        if (Array.isArray(data["removed_ids"])) pairs.push(["Removed", String(data["removed_ids"].length)])
        if (Array.isArray(data["manual_ids"])) pairs.push(["Manual", String(data["manual_ids"].length)])
        if (pairs.length > 0) {
          printKeyValue(pairs)
        } else {
          printObjectSummary(data)
        }
      } catch (err) {
        handleError(err)
      }
    })

  update
    .command("run <persona-id>")
    .description("Run a persona update task (async)")
    .option("--base-version <version-id>", "Base version UUID")
    .option("--sample-ids <ids...>", "Target sample UUIDs (space or comma separated)")
    .option("--purpose <text>", "Update brief purpose")
    .option("--focus <text>", "Update brief focus")
    .option("--input <json>", "Full UpdateRequest JSON string")
    .option("--file <path>", "Path to UpdateRequest JSON file (use '-' for stdin)")
    .option("--idempotency-key <key>", "Idempotency key (auto-generated UUIDv4 if omitted)")
    .option("--wait", "Wait for the update task to reach a terminal state")
    .option("--poll-interval <seconds>", "Task polling interval in seconds (default: 2)")
    .option("--wait-timeout <seconds>", "Maximum wait time in seconds (default: 600)")
    .option("--json", "Output raw JSON")
    .action(async (personaId: string, opts: {
      baseVersion?: string
      sampleIds?: string[]
      purpose?: string
      focus?: string
      input?: string
      file?: string
      idempotencyKey?: string
      wait?: boolean
      pollInterval?: string
      waitTimeout?: string
      json?: boolean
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
        if (!Array.isArray(body["sample_ids"]) || body["sample_ids"].length === 0) {
          throw new Error("--sample-ids (or sample_ids in --input/--file) is required")
        }

        const waitOpts = opts.wait ? resolveWaitOptions(opts) : undefined
        const client = getClient()
        const accepted = await client.post<AsyncTaskAccepted>(`/personas/${encodeURIComponent(personaId)}/updates`, body)

        if (opts.wait) {
          const taskId = extractTaskId(accepted)
          const task = await waitForPersonaTask(client, taskId, waitOpts)
          if (opts.json) {
            printJsonDocument(task)
            return
          }
          success(`Persona update task ${taskId} ${task.status}`)
          printTaskSummary(task)
          return
        }

        if (opts.json) {
          printJsonDocument(accepted)
          return
        }
        const taskId = accepted.task_id ?? accepted.id ?? "-"
        success(`Persona update queued: ${taskId}`)
        printKeyValue([
          ["Persona ID", accepted.persona_id ?? personaId],
          ["Task ID", taskId],
          ["Status", colorStatus(accepted.status ?? "queued")],
        ])
        if (taskId !== "-") {
          info(`Check progress: mizzen-cli persona task get ${taskId}`)
        }
      } catch (err) {
        handleError(err)
      }
    })

  // ── persona grouping ─────────────────────────────────────

  const grouping = persona
    .command("grouping")
    .description("Explore archetypes and run automated sample grouping")

  grouping
    .command("explore")
    .description("Explore archetype clusters synchronously (180s timeout)")
    .option("--sample-ids <ids...>", "Sample UUIDs (2..500, mutually exclusive with sample_query)")
    .option("--focus-dimensions <dims...>", "Focus dimensions (up to 8)")
    .option("--target-cluster-count <n>", "Target number of clusters (2..8)")
    .option("--tag-ids <ids...>", "Tag UUIDs (up to 20)")
    .option("--request <text>", "Natural-language grouping direction")
    .option("--allow-outliers [bool]", "Allow outliers (true/false)")
    .option("--input <json>", "Full ExploreArchetypesRequest JSON string")
    .option("--file <path>", "Path to ExploreArchetypesRequest JSON file (use '-' for stdin)")
    .option("--json", "Output raw JSON")
    .action(async (opts: {
      sampleIds?: string[]
      focusDimensions?: string[]
      targetClusterCount?: string
      tagIds?: string[]
      request?: string
      allowOutliers?: boolean | string
      input?: string
      file?: string
      json?: boolean
    }) => {
      try {
        const body: Record<string, unknown> = { ...(readJsonInput(opts) ?? {}) }
        const sampleIds = normalizeIdList(opts.sampleIds)
        if (sampleIds.length > 0) body["sample_ids"] = sampleIds
        if (opts.focusDimensions && opts.focusDimensions.length > 0) {
          body["focus_dimensions"] = opts.focusDimensions
        }
        if (opts.targetClusterCount !== undefined) {
          body["target_cluster_count"] = parseIntRange(opts.targetClusterCount, "--target-cluster-count", 2, 8)
        }
        const tagIds = normalizeIdList(opts.tagIds)
        if (tagIds.length > 0) body["tag_ids"] = tagIds
        if (opts.request !== undefined) body["request"] = opts.request
        const allowOutliers = parseOptionalBoolean(opts.allowOutliers, "--allow-outliers")
        if (allowOutliers !== undefined) body["allow_outliers"] = allowOutliers

        const hasSampleIds = Array.isArray(body["sample_ids"]) && body["sample_ids"].length > 0
        const hasSampleQuery = body["sample_query"] !== undefined && body["sample_query"] !== null
        if (hasSampleIds && hasSampleQuery) {
          throw new Error("sample_ids and sample_query cannot be used together")
        }
        if (!hasSampleIds && !hasSampleQuery) {
          throw new Error("Provide --sample-ids <ids...> or sample_query in --input/--file")
        }

        const data = await getClient().post<Record<string, unknown>>(
          "/personas/grouping/explore",
          body,
          { timeoutMs: GROUPING_EXPLORE_TIMEOUT_MS },
        )
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const headerPairs: Array<[string, string]> = []
        if (typeof data["status"] === "string") headerPairs.push(["Status", colorStatus(data["status"])])
        if (typeof data["total_samples"] === "number") headerPairs.push(["Total Samples", String(data["total_samples"])])
        if (typeof data["sampled_count"] === "number") headerPairs.push(["Sampled", String(data["sampled_count"])])
        if (Array.isArray(data["dimensions_used"]) && data["dimensions_used"].length > 0) {
          headerPairs.push(["Dimensions", data["dimensions_used"].join(", ")])
        }
        if (typeof data["estimated_outlier_count"] === "number") {
          headerPairs.push(["Est. Outliers", String(data["estimated_outlier_count"])])
        }
        if (typeof data["rationale"] === "string" && data["rationale"]) {
          headerPairs.push(["Rationale", truncate(data["rationale"], 120)])
        }
        if (headerPairs.length > 0) printKeyValue(headerPairs)

        const archetypes = asList<Record<string, unknown>>(data["archetypes"] ?? data["groups"] ?? data)
        if (archetypes.length > 0) {
          if (headerPairs.length > 0) process.stdout.write("\n")
          printData(
            ["ID", "Name", "Est. Count", "Summary"],
            archetypes.map((item, idx) => [
              String(item["archetype_id"] ?? idx + 1),
              truncate(item["name"] ?? item["label"] ?? item["title"] ?? "-", 32),
              item["estimated_total_count"] !== undefined
                ? String(item["estimated_total_count"])
                : item["estimated_count_in_sample"] !== undefined
                  ? String(item["estimated_count_in_sample"])
                  : "-",
              truncate(item["summary"] ?? item["description"] ?? formatSimpleValue(item["dimensions"]), 68),
            ]),
            data,
          )
        } else if (headerPairs.length === 0) {
          printObjectSummary(data)
        }
      } catch (err) {
        handleError(err)
      }
    })

  grouping
    .command("start")
    .description("Start an async sample grouping job")
    .option("--request <text>", "Natural-language grouping request")
    .option("--sample-ids <ids...>", "Sample UUIDs (space or comma separated)")
    .option("--auto-explore", "Automatically explore archetypes before grouping")
    .option("--tag-ids <ids...>", "Tag UUIDs (up to 20)")
    .option("--focus-dimensions <dims...>", "Focus dimensions (up to 8)")
    .option("--target-cluster-count <n>", "Target number of clusters (2..8)")
    .option("--allow-outliers [bool]", "Allow outliers (true/false)")
    .option("--input <json>", "Full GroupingRequest JSON string")
    .option("--file <path>", "Path to GroupingRequest JSON file (use '-' for stdin)")
    .option("--idempotency-key <key>", "Idempotency key (auto-generated UUIDv4 if omitted)")
    .option("--wait", "Wait for grouping to finish and fetch the grouping proposal")
    .option("--poll-interval <seconds>", "Task polling interval in seconds (default: 2)")
    .option("--wait-timeout <seconds>", "Maximum wait time in seconds (default: 600)")
    .option("--json", "Output raw JSON")
    .action(async (opts: {
      request?: string
      sampleIds?: string[]
      autoExplore?: boolean
      tagIds?: string[]
      focusDimensions?: string[]
      targetClusterCount?: string
      allowOutliers?: boolean | string
      input?: string
      file?: string
      idempotencyKey?: string
      wait?: boolean
      pollInterval?: string
      waitTimeout?: string
      json?: boolean
    }) => {
      try {
        const body: Record<string, unknown> = { ...(readJsonInput(opts) ?? {}) }
        if (opts.request !== undefined) body["request"] = opts.request
        const sampleIds = normalizeIdList(opts.sampleIds)
        if (sampleIds.length > 0) body["sample_ids"] = sampleIds
        if (opts.autoExplore) body["auto_explore"] = true
        const tagIds = normalizeIdList(opts.tagIds)
        if (tagIds.length > 0) body["tag_ids"] = tagIds
        if (opts.focusDimensions && opts.focusDimensions.length > 0) {
          body["focus_dimensions"] = opts.focusDimensions
        }
        if (opts.targetClusterCount !== undefined) {
          body["target_cluster_count"] = parseIntRange(opts.targetClusterCount, "--target-cluster-count", 2, 8)
        }
        const allowOutliers = parseOptionalBoolean(opts.allowOutliers, "--allow-outliers")
        if (allowOutliers !== undefined) body["allow_outliers"] = allowOutliers
        body["idempotency_key"] = resolveIdempotencyKey(opts.idempotencyKey, body)

        const hasSampleIds = Array.isArray(body["sample_ids"]) && body["sample_ids"].length > 0
        const hasSampleQuery = body["sample_query"] !== undefined && body["sample_query"] !== null
        if (hasSampleIds && hasSampleQuery) {
          throw new Error("sample_ids and sample_query cannot be used together")
        }
        if (!hasSampleIds && !hasSampleQuery) {
          throw new Error("Provide --sample-ids <ids...> or sample_query in --input/--file")
        }
        const hasConfirmed = Array.isArray(body["confirmed_archetypes"]) && body["confirmed_archetypes"].length > 0
        const hasAutoExplore = body["auto_explore"] === true
        const hasRequest = typeof body["request"] === "string" && body["request"].trim().length > 0
        if (!hasConfirmed && !hasAutoExplore && !hasRequest) {
          throw new Error("Provide at least one of --request, --auto-explore, or confirmed_archetypes in --input/--file")
        }

        const waitOpts = opts.wait ? resolveWaitOptions(opts) : undefined
        const client = getClient()
        const accepted = await client.post<AsyncTaskAccepted>("/personas/grouping", body)

        if (opts.wait) {
          const taskId = extractTaskId(accepted)
          await waitForPersonaTask(client, taskId, waitOpts)
          const rawProposal = await client.get<Record<string, unknown>>(`/personas/grouping/${encodeURIComponent(taskId)}`)
          const proposal =
            rawProposal && typeof rawProposal === "object" && !Array.isArray(rawProposal) && !Object.hasOwn(rawProposal, "task_id")
              ? { task_id: taskId, ...rawProposal }
              : rawProposal
          if (opts.json) {
            printJsonDocument(proposal)
            return
          }
          success(`Grouping task ${taskId} finished`)
          printGroupingDetail(proposal)
          return
        }

        if (opts.json) {
          printJsonDocument(accepted)
          return
        }
        const taskId = accepted.task_id ?? accepted.id ?? "-"
        success(`Grouping task queued: ${taskId}`)
        printKeyValue([
          ["Task ID", taskId],
          ["Status", colorStatus(accepted.status ?? "queued")],
        ])
        if (taskId !== "-") {
          info(`Inspect proposal when ready: mizzen-cli persona grouping get ${taskId}`)
        }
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
        const data = await getClient().get<Record<string, unknown>>(`/personas/grouping/${encodeURIComponent(taskId)}`)
        if (opts.json) {
          printJsonDocument(data)
          return
        }
        printGroupingDetail(data)
      } catch (err) {
        handleError(err)
      }
    })

  grouping
    .command("confirm <task-id>")
    .description("Confirm a grouping proposal and trigger batch persona build (async)")
    .option("--input <json>", "Grouping confirmation JSON string ({ proposal_id, groups, unassigned_ids?, brief? })")
    .option("--file <path>", "Path to grouping confirmation JSON file (use '-' for stdin)")
    .option("--wait", "Wait for the resulting batch build task to finish")
    .option("--poll-interval <seconds>", "Task polling interval in seconds (default: 2)")
    .option("--wait-timeout <seconds>", "Maximum wait time in seconds (default: 600)")
    .option("--json", "Output raw JSON")
    .action(async (taskId: string, opts: {
      input?: string
      file?: string
      wait?: boolean
      pollInterval?: string
      waitTimeout?: string
      json?: boolean
    }) => {
      try {
        const body = readJsonInput(opts, { required: true })!
        const waitOpts = opts.wait ? resolveWaitOptions(opts) : undefined
        const client = getClient()
        const accepted = await client.post<AsyncTaskAccepted>(`/personas/grouping/${encodeURIComponent(taskId)}/confirm`, body)

        if (opts.wait) {
          const followUpTaskId = extractTaskId(accepted)
          const task = await waitForPersonaTask(client, followUpTaskId, waitOpts)
          if (opts.json) {
            printJsonDocument(task)
            return
          }
          success(`Grouping build task ${followUpTaskId} ${task.status}`)
          printTaskSummary(task)
          return
        }

        if (opts.json) {
          printJsonDocument(accepted)
          return
        }
        const followUpTaskId = extractTaskId(accepted)
        success(`Grouping confirmed; batch build queued: ${followUpTaskId}`)
        printKeyValue([
          ["Task ID", followUpTaskId],
          ["Status", colorStatus(accepted.status ?? "queued")],
        ])
        info(`Check progress: mizzen-cli persona task get ${followUpTaskId}`)
      } catch (err) {
        handleError(err)
      }
    })
}
