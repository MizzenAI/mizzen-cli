import { ApiError } from "./client"
import { error } from "./output"

export function translationDetails(details: unknown): string {
  if (!details || typeof details !== "object") return ""
  const data = details as Record<string, unknown>
  const lines: string[] = []
  const missingMap = (data["incomplete"] ?? data["missing"]) as Record<string, unknown> | undefined
  if (missingMap && typeof missingMap === "object") {
    for (const [locale, missing] of Object.entries(missingMap)) {
      lines.push(`${locale}: missing ${missing} segment(s)`)
    }
  }
  if (Array.isArray(data["languages"])) {
    for (const language of data["languages"]) {
      const job = language.job
      lines.push(`${language.locale}: ${language.status ?? job?.status ?? "pending"}`
        + (job ? `, ${job.done}/${job.total}, failed ${job.failed_count ?? 0}` : "")
        + (language.missing !== undefined ? `, missing ${language.missing} segment(s)` : "")
        + (job?.last_error_code ? `, ${job.last_error_code}` : "")
        + (language.failed_targets?.length ? `, failed targets ${JSON.stringify(language.failed_targets)}` : ""))
    }
  } else if (data["languages"] && typeof data["languages"] === "object") {
    for (const [locale, rawJob] of Object.entries(data["languages"] as Record<string, Record<string, unknown> | null>)) {
      const job = rawJob ?? {}
      lines.push(`${locale}: ${job["status"] ?? "pending"}`
        + (job["done"] !== undefined && job["total"] !== undefined ? `, ${job["done"]}/${job["total"]}, failed ${job["failed_count"] ?? 0}` : "")
        + (job["last_error_code"] ? `, ${job["last_error_code"]}` : ""))
    }
  }
  return lines.join("\n")
}

export function publishValidationDetails(details: unknown): string {
  if (!details || typeof details !== "object" || Array.isArray(details)) return ""
  const data = details as Record<string, unknown>
  const lines: string[] = []

  const readableId =
    typeof data["readable_id"] === "string" && data["readable_id"]
      ? data["readable_id"]
      : typeof data["sourceReadableId"] === "string" && data["sourceReadableId"]
        ? data["sourceReadableId"]
        : undefined
  const itemId =
    typeof data["item_id"] === "string" && data["item_id"]
      ? data["item_id"]
      : typeof data["sourceItemId"] === "string" && data["sourceItemId"]
        ? data["sourceItemId"]
        : undefined
  if (readableId || itemId) {
    const parts = [readableId, itemId ? `id=${itemId}` : undefined].filter(Boolean)
    lines.push(`Question: ${parts.join(" ")}`)
  }

  const ruleId = typeof data["rule_id"] === "string" && data["rule_id"] ? data["rule_id"] : undefined
  const sourceIds = Array.isArray(data["source_ids"])
    ? data["source_ids"].filter((s): s is string => typeof s === "string" && s.length > 0)
    : []
  if (ruleId || sourceIds.length > 0) {
    const parts = [
      ruleId ? `rule=${ruleId}` : undefined,
      sourceIds.length > 0 ? `sources=${sourceIds.join(", ")}` : undefined,
    ].filter(Boolean)
    lines.push(`Condition: ${parts.join(" ")}`)
  }

  if (Array.isArray(data["errors"])) {
    for (const item of data["errors"]) {
      if (typeof item === "string" && item) {
        lines.push(`- ${item}`)
      } else if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>
        const msg = typeof obj["message"] === "string" ? obj["message"] : JSON.stringify(item)
        const path = typeof obj["path"] === "string" ? ` (at ${obj["path"]})` : ""
        lines.push(`- ${msg}${path}`)
      }
    }
  }

  return lines.join("\n")
}

export function personaErrorHint(err: ApiError): string | undefined {
  const code = err.code?.toLowerCase()
  if (code === "persona_not_enabled") {
    return "Persona is not enabled for this workspace. Contact your workspace administrator to enable Persona."
  }
  if (code === "readonly_mode") {
    return "Workspace is in read-only mode. Write, build, chat, and research operations are currently disabled."
  }
  if (code === "persona_not_available") {
    return "This persona is not available (disabled, deleted, or not ready). Run `mizzen-cli persona list` to inspect available personas."
  }
  if (
    err.status === 402
    || code === "insufficient_credits"
    || code === "insufficient_balance"
    || code === "wallet_insufficient_balance"
    || code === "credits_insufficient"
  ) {
    return "Insufficient credits. Check your balance with `mizzen-cli credits` or top up your workspace wallet."
  }
  return undefined
}

export function handleError(err: unknown): never {
  if (err instanceof ApiError) {
    if (err.status === 401) {
      error(`${err.detail}\n  Run: mizzen-cli auth set-key <your-api-key>`)
    } else if (err.status === 0) {
      error(err.detail)
    } else {
      error(`[${err.status}] ${err.detail}`)
    }
    const translations = translationDetails(err.details)
    if (translations) error(translations)
    const validation = publishValidationDetails(err.details)
    if (validation) error(validation)
    const hint = personaErrorHint(err)
    if (hint) process.stderr.write(`Hint: ${hint}\n`)
  } else if (err instanceof Error) {
    error(err.message)
  } else {
    error(String(err))
  }
  process.exit(1)
}
