import { ApiError } from "./client"
import { error } from "./output"

/**
 * Render translation state: `missing` ({locale: count}, TRANSLATIONS_INCOMPLETE), `languages` as the
 * /languages list, or `languages` as {locale: job} (TRANSLATIONS_IN_PROGRESS).
 */
export function translationDetails(details: unknown): string {
  if (!details || typeof details !== "object") return ""
  const data = details as Record<string, unknown>
  const lines: string[] = []
  const missingMap = data["missing"] as Record<string, unknown> | undefined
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

type QuotaImpact = { question_text?: string; message?: string; blocking?: boolean }

/**
 * Render QUOTA_* 409s. Publish lists `quota_impacts` with a `quota_preview_token`; outline edits list
 * `removed_question_ids` / `rescale` and are confirmed with the boolean `--confirm-quota-changes` flag.
 */
export function quotaDetails(err: ApiError): string {
  if (!err.code?.startsWith("QUOTA_")) return ""
  const details = err.details ?? {}
  const impacts = Array.isArray(details["quota_impacts"]) ? details["quota_impacts"] as QuotaImpact[] : []
  const lines = impacts.map((impact) =>
    `- ${impact.blocking ? "[blocking] " : ""}${impact.question_text ?? "-"}: ${impact.message ?? ""}`)
  const removed = Array.isArray(details["removed_question_ids"]) ? details["removed_question_ids"] as string[] : []
  // Outline edits carry removed_question_ids instead of publish's quota_impacts; show one, not both.
  if (impacts.length === 0 && removed.length > 0) lines.push(`Screening quotas that would be removed (question ids): ${removed.join(", ")}`)
  if (details["rescale"] === true) lines.push("Quota limits would be rescaled to the new response limit.")
  const token = details["quota_preview_token"]
  if (err.code !== "QUOTA_PUBLISH_BLOCKED" && typeof token === "string" && token) {
    lines.push(`Review the changes above, then confirm with: --confirm-quota-changes ${token}`)
  } else if (err.code === "QUOTA_CHANGE_CONFIRMATION_REQUIRED") {
    lines.push("Review the changes above, then re-run the same command with --confirm-quota-changes.")
  } else if (err.code === "QUOTA_PREVIEW_STALE") {
    lines.push("The confirmed preview is out of date. Check the outline, then re-run publish without --confirm-quota-changes: "
      + "it lists any remaining quota changes, or publishes directly if none are left.")
  }
  return lines.join("\n")
}

const CODE_HINTS: Record<string, string> = {
  COLLABORATION_LINK_NOT_CONFIGURED: "The collaboration link is not enabled yet: run with --enable the first time.",
}

const PERSONA_READABLE_MESSAGES: Record<string, string> = {
  persona_not_enabled: "Persona is not enabled for this workspace",
  persona_disabled: "Persona is disabled",
  persona_deleted: "Persona has been deleted",
  persona_not_found: "Persona not found",
  persona_not_available: "Persona is not available",
  persona_has_active_task: "Persona has an active task in progress",
  persona_turn_in_progress: "Another turn is already in progress in this chat session",
  persona_invalid_request: "Invalid Persona request parameters",
  persona_stale: "Persona version is stale",
  persona_not_ready: "Persona is not ready yet",
  persona_chat_not_found: "Persona chat session not found",
  persona_task_not_found: "Persona task not found",
  persona_batch_thread_not_found: "Persona research thread not found",
  persona_attachment_video_unsupported: "Video attachments are not supported for this operation",
  persona_attachment_video_limit: "Video attachment limit exceeded",
  persona_attachment_video_too_large: "Video attachment exceeds size or duration limit",
  readonly_mode: "Workspace is in read-only mode",
  company_readonly: "Workspace is in read-only mode",
  api_scope_missing: "API key is missing the required permission scope",
  insufficient_credits: "Insufficient credits",
  insufficient_balance: "Insufficient credits",
  wallet_insufficient_balance: "Insufficient credits",
  credits_insufficient: "Insufficient credits",
}

function isPythonDictRepr(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.startsWith("{") && trimmed.endsWith("}") && /'[^']+'\s*:/.test(trimmed)
}

export function personaErrorHint(err: ApiError): string | undefined {
  const code = err.code?.toLowerCase()
  if (code === "persona_not_enabled") {
    return "Persona is not enabled for this workspace. Contact your workspace administrator to enable Persona."
  }
  if (code === "readonly_mode" || code === "company_readonly") {
    return "Workspace is in read-only mode. Write, build, chat, and research operations are currently disabled."
  }
  if (code === "api_scope_missing") {
    return "This API key lacks the required permission scope. Update or recreate the API key in Mizzen workspace settings."
  }
  if (code === "persona_not_available") {
    return "This persona is not available (disabled, deleted, or not ready). Run `mizzen-cli persona list` to inspect available personas."
  }
  if (code === "persona_disabled") {
    return "This persona is disabled and cannot be used for new chats or research. Run `mizzen-cli persona list` to inspect active personas."
  }
  if (code === "persona_deleted") {
    return "This persona has been deleted and is no longer available. Run `mizzen-cli persona list` to inspect available personas."
  }
  if (code === "persona_not_found") {
    return "Persona not found. Run `mizzen-cli persona list` or `mizzen-cli persona catalog` to verify the persona ID."
  }
  if (code === "persona_has_active_task") {
    return "This persona has an active build or update task in progress. Run `mizzen-cli persona task list` to inspect running tasks before retrying."
  }
  if (code === "persona_turn_in_progress") {
    return "Another turn is already in progress in this chat session. Wait for it to finish before sending a new question."
  }
  if (code === "persona_attachment_video_unsupported") {
    return "Video attachments are not supported for this operation. Use supported image, audio, or document files instead."
  }
  if (code === "persona_attachment_video_limit") {
    return "Too many video attachments in this request. Reduce the number of video attachments and retry."
  }
  if (code === "persona_attachment_video_too_large") {
    return "Video attachment exceeds the maximum allowed size or duration. Compress or trim the file and retry."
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

export function formatPersonaErrorDetail(err: ApiError): string {
  const code = err.code
  const normalizedCode = code?.toLowerCase()
  const isPersonaRelated = Boolean(
    personaErrorHint(err) || normalizedCode?.startsWith("persona_"),
  )
  if (!isPersonaRelated) return err.detail

  const fallbackMessage =
    (typeof err.details?.["message_en"] === "string" && err.details["message_en"].trim()
      ? err.details["message_en"].trim()
      : undefined)
    ?? (normalizedCode ? PERSONA_READABLE_MESSAGES[normalizedCode] : undefined)

  const rawMessage = typeof err.details?.["message"] === "string" ? err.details["message"] : undefined
  if (rawMessage && isPythonDictRepr(rawMessage) && err.detail.includes(rawMessage)) {
    if (fallbackMessage) {
      return err.detail.replace(rawMessage, fallbackMessage)
    }
    return err.detail.replace(`: ${rawMessage}`, "").replace(rawMessage, code ?? "Persona error")
  }

  if (isPythonDictRepr(err.detail)) {
    if (code && fallbackMessage) return `${code}: ${fallbackMessage}`
    return fallbackMessage ?? code ?? err.detail
  }

  return err.detail
}

export function handleError(err: unknown): never {
  if (err instanceof ApiError) {
    const detail = formatPersonaErrorDetail(err)
    if (err.status === 401) {
      error(`${detail}\n  Run: mizzen-cli auth set-key <your-api-key>`)
    } else if (err.status === 0) {
      error(detail)
    } else {
      error(`[${err.status}] ${detail}`)
    }
    const translations = translationDetails(err.details)
    if (translations) error(translations)
    const validation = publishValidationDetails(err.details)
    if (validation) error(validation)
    const quota = quotaDetails(err)
    if (quota) error(quota)
    const hint = personaErrorHint(err) ?? (err.code ? CODE_HINTS[err.code] : undefined)
    if (hint) process.stderr.write(`Hint: ${hint}\n`)
  } else if (err instanceof Error) {
    error(err.message)
  } else {
    error(String(err))
  }
  process.exit(1)
}
