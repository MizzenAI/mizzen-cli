import { Command, InvalidArgumentError } from "commander"
import { getClient, type QueryParams } from "../../client"
import { handleError } from "../../errors"
import { colorStatus } from "../../format"
import { info, printData, printJsonDocument, printKeyValue, success } from "../../output"
import {
  requireList,
  waitForPersonaTask,
  DEFAULT_POLL_INTERVAL_SECONDS,
  DEFAULT_WAIT_TIMEOUT_SECONDS,
  formatSimpleValue,
  formatTaskError,
  formatTaskProgress,
  formatTimestamp,
  parsePositiveInt,
  printObjectSummary,
} from "./helpers"
import type { AsyncTaskAccepted, PersonaTask, PersonaTaskControlResponse } from "./types"

export interface TaskOptions {
  wait?: boolean
  pollInterval?: number
  waitTimeout?: number
  json?: boolean
}

function milliseconds(seconds: string): number {
  const value = Math.round(Number(seconds) * 1000)
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new InvalidArgumentError("Provide a positive duration in seconds (minimum 0.001)")
  }
  return value
}

export function taskCommand(parent: Command, name: string, waitHelp = "Wait for the task to finish"): Command {
  return parent.command(name)
    .option("--wait", waitHelp)
    .option("--poll-interval <seconds>", `Task polling interval (default: ${DEFAULT_POLL_INTERVAL_SECONDS}s)`, milliseconds)
    .option("--wait-timeout <seconds>", `Maximum wait time (default: ${DEFAULT_WAIT_TIMEOUT_SECONDS}s)`, milliseconds)
    .option("--json", "Output raw JSON")
}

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

export async function submitPersonaTask<T extends object>(
  path: string,
  body: object,
  opts: TaskOptions,
  label: string,
  result?: { command: "grouping" | "research"; render: (data: T) => void },
): Promise<void> {
  const client = getClient()
  const accepted = await client.post<AsyncTaskAccepted>(path, body)
  if (!opts.wait && opts.json) return printJsonDocument(accepted)

  const taskId = accepted.task_id
  if (!taskId || typeof taskId !== "string") throw new Error("Server response did not include a task_id")
  if (!opts.wait) {
    success(`${label} accepted`)
    const pairs: Array<[string, string]> = [["Task ID", taskId]]
    if (accepted.persona_id) pairs.push(["Persona ID", accepted.persona_id])
    if (accepted.status) pairs.push(["Status", colorStatus(accepted.status)])
    printKeyValue(pairs)
    info(`Check progress: mizzen-cli persona task get ${taskId}`)
    if (result) info(`Fetch results: mizzen-cli persona ${result.command} get ${taskId}`)
    return
  }

  const task = await waitForPersonaTask(client, taskId, {
    pollIntervalMs: opts.pollInterval, timeoutMs: opts.waitTimeout,
  })
  if (result) {
    const data = await client.get<T>(`/personas/${result.command}/${encodeURIComponent(taskId)}`)
    const detail = { task_id: taskId, ...data }
    if (opts.json) return printJsonDocument(detail)
    success(`${label} ${taskId} ${task.status}`)
    return result.render(detail)
  }
  if (opts.json) return printJsonDocument(task)
  success(`${label} ${taskId} ${task.status}`)
  printTaskSummary(task)
}

export function registerPersonaTaskCommands(persona: Command): void {
  const task = persona
    .command("task")
    .description("Inspect and control async persona tasks and usage")

  task
    .command("list")
    .description("List async persona tasks")
    .option("--limit <n>", "Maximum number of tasks to return")
    .option("--research-only", "Only list batch research tasks")
    .option("--json", "Output raw JSON")
    .action(async (opts: { limit?: string; researchOnly?: boolean; json?: boolean }) => {
      try {
        const params: QueryParams = {}
        if (opts.limit !== undefined) params["limit"] = parsePositiveInt(opts.limit, "--limit")
        if (opts.researchOnly) params["research_only"] = true

        const data = await getClient().get<PersonaTask[]>("/personas/tasks", params)
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const items = requireList(data)
        if (items.length === 0) {
          info("No persona tasks found.")
          return
        }

        printData(
          ["Task ID", "Kind", "Status", "Stage", "Progress", "Created"],
          items.map((t) => [
            t.id,
            t.kind ?? "-",
            colorStatus(t.status),
            t.stage ?? "-",
            formatTaskProgress(t.progress),
            formatTimestamp(t.created_at),
          ]),
          data,
        )
      } catch (err) {
        handleError(err)
      }
    })

  task
    .command("get <task-id>")
    .description("Get details for a persona task")
    .option("--json", "Output raw JSON")
    .action(async (taskId: string, opts: { json?: boolean }) => {
      try {
        const data = await getClient().get<PersonaTask>(`/personas/tasks/${encodeURIComponent(taskId)}`)
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const pairs: Array<[string, string]> = [
          ["Task ID", data.id ?? taskId],
          ["Kind", data.kind ?? "-"],
          ["Status", colorStatus(data.status)],
          ["Stage", data.stage ?? "-"],
          ["Progress", formatTaskProgress(data.progress)],
        ]
        if (data.origin) pairs.push(["Origin", data.origin])
        if (data.requested_by) pairs.push(["Requested By", data.requested_by])
        if (data.generation !== undefined && data.generation !== null) {
          pairs.push(["Generation", String(data.generation)])
        }
        pairs.push(
          ["Created", formatTimestamp(data.created_at)],
          ["Started", formatTimestamp(data.started_at)],
          ["Finished", formatTimestamp(data.finished_at)],
        )
        const errorText = formatTaskError(data.error)
        if (errorText) pairs.push(["Error", errorText])
        if (data.result) pairs.push(["Result", formatSimpleValue(data.result)])

        printKeyValue(pairs)
      } catch (err) {
        handleError(err)
      }
    })

  task
    .command("usage <task-id>")
    .description("Get credit and token usage for a persona task")
    .option("--json", "Output raw JSON")
    .action(async (taskId: string, opts: { json?: boolean }) => {
      try {
        const data = await getClient().get<Record<string, unknown>>(`/personas/tasks/${encodeURIComponent(taskId)}/usage`)
        if (opts.json) {
          printJsonDocument(data)
          return
        }
        printObjectSummary(data)
      } catch (err) {
        handleError(err)
      }
    })

  task
    .command("retry <task-id>")
    .description("Retry a failed or cancelled persona task")
    .option("--json", "Output raw JSON")
    .action(async (taskId: string, opts: { json?: boolean }) => {
      try {
        const data = await getClient().post<PersonaTaskControlResponse>(
          `/personas/tasks/${encodeURIComponent(taskId)}/retry`,
        )
        if (opts.json) {
          printJsonDocument(data)
          return
        }
        success(`Task ${taskId} retry requested`)
        printKeyValue([
          ["Task ID", data.task_id ?? taskId],
          ["Status", colorStatus(data.status)],
          ...(data.generation !== undefined ? [["Generation", String(data.generation)] as [string, string]] : []),
        ])
      } catch (err) {
        handleError(err)
      }
    })

  task
    .command("cancel <task-id>")
    .description("Cancel a queued or running persona task")
    .option("--json", "Output raw JSON")
    .action(async (taskId: string, opts: { json?: boolean }) => {
      try {
        const data = await getClient().post<PersonaTaskControlResponse>(
          `/personas/tasks/${encodeURIComponent(taskId)}/cancel`,
        )
        if (opts.json) {
          printJsonDocument(data)
          return
        }
        success(`Task ${taskId} cancelled`)
        printKeyValue([
          ["Task ID", data.task_id ?? taskId],
          ["Status", colorStatus(data.status)],
          ...(data.generation !== undefined ? [["Generation", String(data.generation)] as [string, string]] : []),
        ])
      } catch (err) {
        handleError(err)
      }
    })
}
