import { Command } from "commander"
import { getClient, type QueryParams } from "../../client"
import { handleError } from "../../errors"
import { colorStatus } from "../../format"
import { info, printData, printJsonDocument, printKeyValue, success } from "../../output"
import {
  asList,
  formatSimpleValue,
  formatTaskError,
  formatTaskProgress,
  formatTimestamp,
  parsePositiveInt,
  printObjectSummary,
} from "./helpers"
import type { PersonaTask, PersonaTaskListResponse } from "./types"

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

        const data = await getClient().get<PersonaTaskListResponse | PersonaTask[]>("/personas/tasks", params)
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const items = asList<PersonaTask>(data)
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
        const data = await getClient().post<Record<string, unknown>>(`/personas/tasks/${encodeURIComponent(taskId)}/retry`)
        if (opts.json) {
          printJsonDocument(data)
          return
        }
        success(`Task ${taskId} retry requested`)
        printKeyValue([
          ["Task ID", String(data["task_id"] ?? data["id"] ?? taskId)],
          ["Status", colorStatus(String(data["status"] ?? "queued"))],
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
        const data = await getClient().post<Record<string, unknown>>(`/personas/tasks/${encodeURIComponent(taskId)}/cancel`)
        if (opts.json) {
          printJsonDocument(data)
          return
        }
        success(`Task ${taskId} cancelled`)
        printKeyValue([
          ["Task ID", String(data["task_id"] ?? data["id"] ?? taskId)],
          ["Status", colorStatus(String(data["status"] ?? "cancelled"))],
        ])
      } catch (err) {
        handleError(err)
      }
    })
}
