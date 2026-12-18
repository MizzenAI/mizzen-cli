import { Command } from "commander"
import { getClient, type QueryParams } from "../../client"
import { handleError } from "../../errors"
import { colorStatus } from "../../format"
import { info, printData, printJson, printJsonDocument, printKeyValue, success } from "../../output"
import {
  asList,
  asRecord,
  collectOption,
  formatSimpleValue,
  formatTimestamp,
  normalizeIdList,
  parseOptionalBoolean,
  parsePositiveInt,
  readTextInput,
  truncate,
} from "./helpers"
import type {
  PersonaBackground,
  PersonaBackgroundUpdateResponse,
  PersonaCatalogResponse,
  PersonaDetail,
  PersonaListResponse,
  PersonaStatusResponse,
  PersonaVersionDetail,
  PersonaVersionSummary,
} from "./types"

function formatReadableId(value: number | string | null | undefined): string {
  if (value === undefined || value === null || value === "") return "-"
  return String(value)
}

function formatGroupTags(tags: unknown): string {
  if (!Array.isArray(tags) || tags.length === 0) return "-"
  return tags
    .map((tag) => {
      if (typeof tag === "string") return tag
      const obj = asRecord(tag)
      const label = obj["label"] ?? obj["name"] ?? obj["value"] ?? obj["tag"]
      return typeof label === "string" && label ? label : JSON.stringify(tag)
    })
    .join(", ")
}

function renderPortraitSection(portrait: unknown): void {
  if (portrait === null || portrait === undefined) return
  if (typeof portrait === "string") {
    process.stdout.write(`\n${portrait}\n`)
    return
  }
  if (typeof portrait === "object" && !Array.isArray(portrait)) {
    const obj = portrait as Record<string, unknown>
    process.stdout.write("\nPortrait:\n")
    for (const [key, val] of Object.entries(obj)) {
      if (val === null || val === undefined) continue
      if (typeof val === "string") {
        process.stdout.write(`  ${key}: ${val}\n`)
      } else if (Array.isArray(val)) {
        const items = val.map((item) => (typeof item === "string" ? item : JSON.stringify(item)))
        process.stdout.write(`  ${key}: ${items.join("; ")}\n`)
      } else {
        process.stdout.write(`  ${key}: ${JSON.stringify(val)}\n`)
      }
    }
    return
  }
  process.stdout.write(`\n${JSON.stringify(portrait, null, 2)}\n`)
}

export function registerPersonaAssetCommands(persona: Command): void {
  persona
    .command("list")
    .description("List personas")
    .option("--name <name>", "Filter by persona name")
    .option("--after <cursor>", "Pagination cursor")
    .option("--limit <n>", "Maximum number of personas to return")
    .option("--sample-ids <ids...>", "Filter by sample UUIDs (space or comma separated)")
    .option("--json", "Output raw JSON")
    .action(async (opts: {
      name?: string
      after?: string
      limit?: string
      sampleIds?: string[]
      json?: boolean
    }) => {
      try {
        const params: QueryParams = {}
        if (opts.name !== undefined) params["name"] = opts.name
        if (opts.after !== undefined) params["after"] = opts.after
        if (opts.limit !== undefined) params["limit"] = parsePositiveInt(opts.limit, "--limit")
        const sampleIds = normalizeIdList(opts.sampleIds)
        if (sampleIds.length > 0) params["sample_ids"] = sampleIds

        const data = await getClient().get<PersonaListResponse>("/personas", params)
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const items = asList<PersonaListResponse["items"][number]>(data)
        if (items.length === 0) {
          info("No personas found.")
          return
        }

        printData(
          ["ID", "Readable ID", "Name", "Status", "Current Version"],
          items.map((item) => [
            item.id,
            formatReadableId(item.readable_id),
            truncate(item.name, 40),
            colorStatus(item.status),
            item.current_version_id ?? "-",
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
    .command("catalog")
    .description("Search and filter the persona catalog")
    .option("--search <query>", "Search text")
    .option("--project-id <id>", "Filter by project UUID (repeatable)", collectOption, [])
    .option("--stale [bool]", "Filter stale personas (true/false)")
    .option("--sort <sort>", "Sort order: recent, newest, name")
    .option("--tag-id <id>", "Filter by tag UUID")
    .option("--tag-value <value>", "Tag filter value")
    .option("--tag-op <op>", "Tag filter operator: eq, contains, gte, lte, gt, lt, between")
    .option("--tag-max <value>", "Tag filter upper bound (for between)")
    .option("--tag-rules <json>", "Structured tag filter rules JSON")
    .option("--tag-relation <relation>", "Logical relation between tag rules: and, or")
    .option("--current-only [bool]", "Only include current personas (true/false)")
    .option("--page <n>", "Page number")
    .option("--page-size <n>", "Page size")
    .option("--json", "Output raw JSON")
    .action(async (opts: {
      search?: string
      projectId: string[]
      stale?: boolean | string
      sort?: string
      tagId?: string
      tagValue?: string
      tagOp?: string
      tagMax?: string
      tagRules?: string
      tagRelation?: string
      currentOnly?: boolean | string
      page?: string
      pageSize?: string
      json?: boolean
    }) => {
      try {
        const params: QueryParams = {}
        if (opts.search !== undefined) params["search"] = opts.search
        const projectIds = normalizeIdList(opts.projectId)
        if (projectIds.length > 0) params["project_id"] = projectIds
        const stale = parseOptionalBoolean(opts.stale, "--stale")
        if (stale !== undefined) params["stale"] = stale
        if (opts.sort !== undefined) params["sort"] = opts.sort
        if (opts.tagId !== undefined) params["tag_id"] = opts.tagId
        if (opts.tagValue !== undefined) params["tag_value"] = opts.tagValue
        if (opts.tagOp !== undefined) params["tag_op"] = opts.tagOp
        if (opts.tagMax !== undefined) params["tag_max"] = opts.tagMax
        if (opts.tagRules !== undefined) {
          try {
            JSON.parse(opts.tagRules)
          } catch (err) {
            throw new Error(`Invalid --tag-rules JSON: ${err instanceof Error ? err.message : String(err)}`)
          }
          params["tag_rules"] = opts.tagRules
        }
        if (opts.tagRelation !== undefined) params["tag_relation"] = opts.tagRelation
        const currentOnly = parseOptionalBoolean(opts.currentOnly, "--current-only")
        if (currentOnly !== undefined) params["current_only"] = currentOnly
        if (opts.page !== undefined) params["page"] = parsePositiveInt(opts.page, "--page")
        if (opts.pageSize !== undefined) params["page_size"] = parsePositiveInt(opts.pageSize, "--page-size")

        const data = await getClient().get<PersonaCatalogResponse>("/personas/catalog", params)
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const items = asList<PersonaCatalogResponse["items"][number]>(data)
        if (items.length === 0) {
          info("No personas matched the catalog filter.")
          return
        }

        printData(
          ["ID", "Readable ID", "Name", "Status", "Version", "Last Used"],
          items.map((item) => [
            item.id,
            formatReadableId(item.readable_id),
            truncate(item.name, 40),
            colorStatus(item.status),
            item.version_no !== undefined && item.version_no !== null
              ? `v${item.version_no}`
              : item.current_version_id
                ? truncate(item.current_version_id, 12)
                : "-",
            formatTimestamp(item.last_used_at ?? item.updated_at ?? item.created_at),
          ]),
          data,
        )
        const summaryParts = [
          `Total: ${data.total}`,
          data.current_count !== undefined && data.current_count !== null ? `Current: ${data.current_count}` : undefined,
          data.pending_updates !== undefined && data.pending_updates !== null ? `Pending updates: ${data.pending_updates}` : undefined,
        ].filter(Boolean)
        if (summaryParts.length > 0) {
          info(summaryParts.join(" · "))
        }
      } catch (err) {
        handleError(err)
      }
    })

  persona
    .command("get <persona-id>")
    .description("Get persona details")
    .option("--json", "Output raw JSON")
    .action(async (personaId: string, opts: { json?: boolean }) => {
      try {
        const data = await getClient().get<PersonaDetail>(`/personas/${encodeURIComponent(personaId)}`)
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const pairs: Array<[string, string]> = [
          ["ID", data.id ?? personaId],
          ["Readable ID", formatReadableId(data.readable_id)],
          ["Name", data.name ?? "-"],
          ["Status", colorStatus(data.status ?? "-")],
          ["Current Version", data.current_version_id ?? "-"],
        ]
        if (data.stale_since) pairs.push(["Stale Since", formatTimestamp(data.stale_since)])
        if (data.stale_reason && Object.keys(data.stale_reason).length > 0) {
          pairs.push(["Stale Reason", formatSimpleValue(data.stale_reason)])
        }

        printKeyValue(pairs)
      } catch (err) {
        handleError(err)
      }
    })

  persona
    .command("versions <persona-id>")
    .description("List versions of a persona")
    .option("--limit <n>", "Maximum number of versions to return")
    .option("--json", "Output raw JSON")
    .action(async (personaId: string, opts: { limit?: string; json?: boolean }) => {
      try {
        const params: QueryParams = {}
        if (opts.limit !== undefined) params["limit"] = parsePositiveInt(opts.limit, "--limit")
        const data = await getClient().get<PersonaVersionSummary[] | { items: PersonaVersionSummary[] }>(
          `/personas/${encodeURIComponent(personaId)}/versions`,
          params,
        )
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        const items = asList<PersonaVersionSummary>(data)
        if (items.length === 0) {
          info("No versions found.")
          return
        }

        printData(
          ["Version ID", "Version #", "Created"],
          items.map((v) => [
            v.id,
            v.version_no !== undefined && v.version_no !== null ? `v${v.version_no}` : "-",
            formatTimestamp(v.created_at),
          ]),
          data,
        )
      } catch (err) {
        handleError(err)
      }
    })

  persona
    .command("portrait <persona-id> [version-id]")
    .description("Show persona portrait for a specific version (defaults to current_version_id)")
    .option("--include-sources", "Include source attribution details")
    .option("--json", "Output raw JSON")
    .action(async (personaId: string, versionId: string | undefined, opts: {
      includeSources?: boolean
      json?: boolean
    }) => {
      try {
        const client = getClient()
        let resolvedVersionId = versionId
        if (!resolvedVersionId) {
          const detail = await client.get<PersonaDetail>(`/personas/${encodeURIComponent(personaId)}`)
          if (!detail.current_version_id) {
            throw new Error(`Persona ${personaId} has no current_version_id yet`)
          }
          resolvedVersionId = detail.current_version_id
        }

        const params: QueryParams = {}
        if (opts.includeSources) params["include_sources"] = true
        const data = await client.get<PersonaVersionDetail>(
          `/personas/${encodeURIComponent(personaId)}/versions/${encodeURIComponent(resolvedVersionId)}`,
          params,
        )
        if (opts.json) {
          printJsonDocument(data)
          return
        }

        printKeyValue([
          ["Persona ID", personaId],
          ["Version ID", data.id ?? resolvedVersionId],
          ["Version #", data.version_no !== undefined && data.version_no !== null ? `v${data.version_no}` : "-"],
          ["Group Tags", formatGroupTags(data.group_tags)],
          ["Members", Array.isArray(data.members) ? String(data.members.length) : "-"],
          ["Avatar URL", data.avatar_url ?? "-"],
        ])
        renderPortraitSection(data.portrait)
      } catch (err) {
        handleError(err)
      }
    })

  persona
    .command("disable <persona-id>")
    .description("Disable a persona (requires --yes)")
    .option("--yes", "Confirm disabling this persona")
    .option("--json", "Output raw JSON")
    .action(async (personaId: string, opts: { yes?: boolean; json?: boolean }) => {
      try {
        if (!opts.yes) {
          throw new Error(
            `Refusing to disable persona ${personaId} without confirmation. Re-run with --yes to confirm.`,
          )
        }
        const data = await getClient().post<PersonaStatusResponse>(
          `/personas/${encodeURIComponent(personaId)}/disable`,
        )
        if (opts.json) {
          printJsonDocument(data)
          return
        }
        success(`Persona ${data.persona_id ?? personaId} disabled`)
        printKeyValue([
          ["Persona ID", data.persona_id ?? personaId],
          ["Status", colorStatus(data.status ?? "disabled")],
        ])
      } catch (err) {
        handleError(err)
      }
    })

  persona
    .command("delete <persona-id>")
    .description("Delete a persona permanently (requires --yes)")
    .option("--yes", "Confirm deleting this persona")
    .option("--json", "Output raw JSON")
    .action(async (personaId: string, opts: { yes?: boolean; json?: boolean }) => {
      try {
        if (!opts.yes) {
          throw new Error(
            `Refusing to delete persona ${personaId} without confirmation. Re-run with --yes to confirm.`,
          )
        }
        const data = await getClient().delete<PersonaStatusResponse>(
          `/personas/${encodeURIComponent(personaId)}`,
        )
        if (opts.json) {
          printJsonDocument(
            data && Object.keys(data).length > 0 ? data : { persona_id: personaId, status: "deleted" },
          )
          return
        }
        success(`Persona ${data.persona_id ?? personaId} deleted`)
        printKeyValue([
          ["Persona ID", data.persona_id ?? personaId],
          ["Status", colorStatus(data.status ?? "deleted")],
        ])
      } catch (err) {
        handleError(err)
      }
    })

  // ── persona background ───────────────────────────────────

  const background = persona
    .command("background")
    .description("Manage persona chat background instructions")

  background
    .command("get <persona-id>")
    .description("Get chat background for a persona")
    .option("--json", "Output raw JSON")
    .action(async (personaId: string, opts: { json?: boolean }) => {
      try {
        const data = await getClient().get<PersonaBackground | null>(
          `/personas/${encodeURIComponent(personaId)}/background`,
        )
        if (opts.json) {
          printJsonDocument(data)
          return
        }
        if (data === null || data === undefined) {
          info(`No background configured for persona ${personaId}.`)
          return
        }
        printKeyValue([
          ["Persona ID", personaId],
          ["Revision", data.revision !== undefined ? String(data.revision) : "-"],
          ["Enabled", data.enabled ? "yes" : "no"],
        ])
        if (data.content) {
          process.stdout.write(`\n${data.content}\n`)
        } else {
          info("Background content is empty.")
        }
      } catch (err) {
        handleError(err)
      }
    })

  background
    .command("set <persona-ids...>")
    .description("Set chat background for one persona (single PUT) or multiple personas (batch PUT)")
    .option("--content <text>", "Background text content")
    .option("--file <path>", "Read background text from file (use '-' for stdin)")
    .option("--enabled", "Enable background")
    .option("--disabled", "Disable background")
    .option("--json", "Output raw JSON")
    .action(async (rawPersonaIds: string[], opts: {
      content?: string
      file?: string
      enabled?: boolean
      disabled?: boolean
      json?: boolean
    }) => {
      try {
        const personaIds = normalizeIdList(rawPersonaIds)
        if (personaIds.length === 0) {
          throw new Error("Provide at least one persona ID")
        }
        if (opts.enabled && opts.disabled) {
          throw new Error("--enabled and --disabled cannot be used together")
        }

        const client = getClient()
        let content = readTextInput(opts)
        let enabled: boolean

        if (content !== undefined) {
          enabled = opts.disabled ? false : true
        } else {
          if (!opts.enabled && !opts.disabled) {
            throw new Error("Provide --content <text>, --file <path>, or --enabled/--disabled")
          }
          if (personaIds.length > 1) {
            throw new Error("Batch background update requires --content <text> or --file <path>")
          }
          const current = await client.get<PersonaBackground | null>(
            `/personas/${encodeURIComponent(personaIds[0]!)}/background`,
          )
          if (current === null || current === undefined) {
            throw new Error(
              `Persona ${personaIds[0]} has no existing background yet; provide --content <text> or --file <path>`,
            )
          }
          content = current.content ?? ""
          enabled = Boolean(opts.enabled && !opts.disabled)
        }

        let revisions: PersonaBackgroundUpdateResponse
        if (personaIds.length === 1) {
          revisions = await client.put<PersonaBackgroundUpdateResponse>(
            `/personas/${encodeURIComponent(personaIds[0]!)}/background`,
            { content, enabled },
          )
        } else {
          revisions = await client.put<PersonaBackgroundUpdateResponse>("/personas/backgrounds", {
            persona_ids: personaIds,
            content,
            enabled,
          })
        }

        if (opts.json) {
          printJson(revisions)
          return
        }
        success(
          personaIds.length === 1
            ? `Updated background for persona ${personaIds[0]}`
            : `Updated background for ${personaIds.length} personas`,
        )
        const revEntries = Object.entries(revisions)
        if (personaIds.length === 1) {
          const singleRev = revisions[personaIds[0]!] ?? revEntries[0]?.[1]
          printKeyValue([
            ["Persona ID", personaIds[0]!],
            ["Revision", singleRev !== undefined ? String(singleRev) : "-"],
            ["Enabled", enabled ? "yes" : "no"],
            ["Length", `${content.length} chars`],
          ])
        } else if (revEntries.length > 0) {
          printData(
            ["Persona ID", "Revision", "Enabled"],
            revEntries.map(([id, rev]) => [id, String(rev), enabled ? "yes" : "no"]),
            revisions,
          )
        } else {
          printKeyValue([
            ["Personas", personaIds.join(", ")],
            ["Enabled", enabled ? "yes" : "no"],
            ["Length", `${content.length} chars`],
          ])
        }
      } catch (err) {
        handleError(err)
      }
    })
}
