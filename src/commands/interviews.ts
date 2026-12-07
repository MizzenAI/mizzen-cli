import { Command } from "commander"
import { ApiError, getClient, type MizzenClient } from "../client"
import { loadConfig } from "../config"
import { colorStatus, formatDuration } from "../format"
import { printData, printKeyValue, success } from "../output"
import { handleError, translationDetails } from "../errors"
import type {
  CollaborationLink,
  Interview,
  InterviewListResponse,
  InterviewStats,
  InterviewLanguages,
} from "../types/api"

function getSiteUrl(): string {
  return loadConfig().api.site_url.replace(/\/$/, "")
}

function getManageUrl(slug: string): string {
  return `${getSiteUrl()}/interview/${slug}/create`
}

function getShareUrl(slug: string): string {
  return `${getSiteUrl()}/interview/${slug}?source=link`
}

function getPreviewUrl(slug: string): string {
  return `${getSiteUrl()}/interview/${slug}/create/edit#questions`
}

type InterviewConfigOptions = {
  mode?: string
  talkMode?: string
  tts?: boolean
}

export function buildInterviewConfig(
  opts: InterviewConfigOptions,
  currentTts?: Interview["config"]["tts"],
): Record<string, unknown> {
  const config: Record<string, unknown> = {}
  if (opts.mode) config["interviewMode"] = opts.mode
  if (opts.talkMode) config["talkMode"] = opts.talkMode
  if (opts.tts !== undefined) {
    if (
      currentTts !== undefined
      && currentTts !== null
      && typeof currentTts !== "boolean"
      && (typeof currentTts !== "object" || Array.isArray(currentTts))
    ) {
      throw new Error("Interview TTS config must be an object")
    }
    const existingTts = currentTts && typeof currentTts === "object" ? currentTts : {}
    config["tts"] = { ...existingTts, enabled: opts.tts }
  }
  return config
}

/** Parse --config JSON (raw interview settings, e.g. avatar, advancedSettings). */
export function parseConfigJson(raw: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new Error(`Invalid --config JSON: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("--config must be a JSON object")
  }
  return parsed as Record<string, unknown>
}

const CONFIG_KEYS_WITH_FLAGS = ["availableLanguages", "enableTranslations", "userLanguage"]

/** Merge --config under explicit flags; language keys must use their dedicated flags. */
export function mergeInterviewConfig(
  rawConfig: Record<string, unknown>,
  flagConfig: Record<string, unknown>,
): Record<string, unknown> {
  const reserved = CONFIG_KEYS_WITH_FLAGS.filter((key) => Object.hasOwn(rawConfig, key))
  if (reserved.length > 0) {
    throw new Error(`--config cannot set ${reserved.join(", ")}; use --available-languages / --language`)
  }
  return { ...rawConfig, ...flagConfig }
}

export function parseResearchMode(raw: string): "idi" | "fgd" {
  if (raw !== "idi" && raw !== "fgd") throw new Error("--research-mode must be idi or fgd")
  return raw
}

type SourceLanguageOptions = { sourceLanguage?: string; autoSourceLanguage?: boolean }

export function sourceLanguagePayload(opts: SourceLanguageOptions): Record<string, unknown> {
  if (opts.sourceLanguage !== undefined && opts.autoSourceLanguage) {
    throw new Error("--source-language and --auto-source-language cannot be used together")
  }
  // Open API models accept field names (populate_by_name=True).
  // Sending source_language explicitly selects manual mode on the server.
  if (opts.sourceLanguage !== undefined) {
    if (!opts.sourceLanguage.trim()) throw new Error("--source-language must not be empty")
    return { source_language: opts.sourceLanguage }
  }
  return opts.autoSourceLanguage ? { source_language_mode: "auto" } : {}
}

export async function publishInterviewAndWait(
  client: Pick<MizzenClient, "get" | "post">,
  slug: string,
  autoTranslate = true,
  { timeoutMs = 600_000, pollIntervalMs = 2_000, skipCheck = true } = {},
): Promise<{ slug: string; status: string; published_at: string }> {
  const deadline = Date.now() + timeoutMs
  const remaining = () => {
    const ms = deadline - Date.now()
    if (ms <= 0) throw new Error("Translation wait timed out. Background jobs may continue. Run interview publish again to check and publish.")
    return Math.min(ms, 120_000)
  }
  const payload: Record<string, unknown> = { auto_translate: autoTranslate }
  if (skipCheck) payload["skip_check"] = true
  while (true) {
    try {
      return await client.post(`/interviews/${slug}/publish`, payload, remaining())
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 409 || err.code !== "TRANSLATIONS_IN_PROGRESS" || !autoTranslate) throw err
      process.stderr.write(`Translations in progress.\n${translationDetails(err.details)}\n`)
    }
    while (true) {
      await new Promise(resolve => setTimeout(resolve, Math.min(pollIntervalMs, remaining())))
      const state = await client.get<InterviewLanguages>(`/interviews/${slug}/languages`, undefined, remaining())
      if (!Array.isArray(state.languages)) throw new Error("Invalid language status response: languages must be an array")
      process.stderr.write(translationDetails(state) + "\n")
      if (state.languages.some(l => l.job?.status === "queued" || l.job?.status === "running")) continue
      if (state.languages.some(l => l.status !== "complete")) {
        throw new ApiError(409, "TRANSLATIONS_INCOMPLETE: Translation did not complete", { code: "TRANSLATIONS_INCOMPLETE", languages: state.languages })
      }
      break
    }
  }
}

export function registerInterviewsCommand(program: Command): void {
  const interviews = program
    .command("interview")
    .description("Manage interviews")

  interviews
    .command("list")
    .description("List all interviews")
    .option("-s, --status <status>", "Filter by status (draft, active, paused)")
    .option("-q, --search <query>", "Search by title")
    .option("-p, --page <n>", "Page number", "1")
    .option("--size <n>", "Page size", "20")
    .action(async (opts: { status?: string; search?: string; page: string; size: string }) => {
      try {
        const client = getClient()
        const params: Record<string, string> = { page: opts.page, size: opts.size }
        if (opts.status) params["status"] = opts.status
        if (opts.search) params["search"] = opts.search

        const data = await client.get<InterviewListResponse>("/interviews", params)

        printData(
          ["Slug", "Title", "Status", "Participants", "Created"],
          data.items.map((i) => [
            i.slug,
            i.title || "(untitled)",
            colorStatus(i.status),
            String(i.participant_count),
            i.created_at?.slice(0, 10) ?? "-",
          ]),
          data,
        )
      } catch (err) {
        handleError(err)
      }
    })

  interviews
    .command("get <slug>")
    .description("Get interview details")
    .action(async (slug: string) => {
      try {
        const client = getClient()
        const data = await client.get<Interview>(`/interviews/${slug}`)

        printKeyValue([
          ["Slug", data.slug],
          ["Title", data.title || "(untitled)"],
          ["Status", data.status],
          ["Background", data.background || "-"],
          ["Study Goal", data.study_goal || "-"],
          ["Language", data.user_language],
          ...(data.source_language !== undefined ? [["Source language", data.source_language ?? "-"] as [string, string]] : []),
          ...(data.source_language_mode != null ? [["Source language mode", data.source_language_mode] as [string, string]] : []),
          ["Participants", String(data.participant_count)],
          ["Created", data.created_at?.slice(0, 10) ?? "-"],
          ["Published", data.published_at?.slice(0, 10) ?? "-"],
          ["管理链接", getManageUrl(data.slug)],
          ["预览链接", getPreviewUrl(data.slug)],
          ["分享链接", shareLinkLabel(data.status, getShareUrl(data.slug))],
        ])
      } catch (err) {
        handleError(err)
      }
    })

  interviews
    .command("create")
    .description("Create a new interview")
    .requiredOption("-t, --title <title>", "Interview title")
    .option("--external-title <title>", "Title shown to respondents (defaults to --title)")
    .option("--description <desc>", "Introduction shown to respondents (no internal notes or instructions)")
    .option("--background <bg>", "Internal research background (not shown on the respondent start page)")
    .option("--goal <goal>", "Study goal")
    .option("--welcome <msg>", "Welcome message")
    .option("--closing <msg>", "Closing message")
    .option("--language <lang>", "Researcher language (zh, en, ja, ko, fr, de, es, pt, ru, ar, it, hi, th, vi, id, ms, tr, pl, nl, sv, fil, te, uk, nb, bn, zh-HK, zh-TW)", "zh")
    .option("--source-language <lang>", "Pin the source language (manual mode)")
    .option("--auto-source-language", "Use automatic source language detection")
    .option("--available-languages <list>", "Comma-separated translation languages (e.g. zh,en,ja). Same set as --language")
    .option("--mode <mode>", "Interview mode: audio, video, video_screen, text (default: audio)")
    .option("--talk-mode <mode>", "Talk mode: manual (push-to-talk), auto (voice-activated) (default: manual)")
    .option("--tts", "Enable AI text-to-speech")
    .option("--no-allow-anonymous", "Require respondent login")
    .option("--research-mode <mode>", "Research mode: idi (1-on-1) or fgd (focus group)")
    .option("--config <json>", "Extra raw interview settings merged into config (top-level keys replace existing ones)")
    .action(async (opts: {
      title: string; externalTitle?: string; description?: string; background?: string;
      goal?: string; welcome?: string; closing?: string; language: string;
      availableLanguages?: string; sourceLanguage?: string; autoSourceLanguage?: boolean;
      mode?: string; talkMode?: string; tts?: boolean; allowAnonymous: boolean;
      researchMode?: string; config?: string
    }) => {
      try {
        const client = getClient()
        const body: Record<string, unknown> = {
          ...sourceLanguagePayload(opts),
          title: opts.title,
          userLanguage: opts.language,
          allowAnonymous: opts.allowAnonymous,
          // Defaults < --config < explicit flags.
          config: {
            interviewMode: "audio",
            talkMode: "manual",
            ...mergeInterviewConfig(
              opts.config ? parseConfigJson(opts.config) : {},
              buildInterviewConfig(opts),
            ),
          },
        }
        if (opts.researchMode) body["research_mode"] = parseResearchMode(opts.researchMode)
        if (opts.externalTitle) body["externalTitle"] = opts.externalTitle
        if (opts.description) body["description"] = opts.description
        if (opts.background) body["background"] = opts.background
        if (opts.goal) body["studyGoal"] = opts.goal
        if (opts.welcome) body["welcomeMessage"] = opts.welcome
        if (opts.closing) body["closingMessage"] = opts.closing
        if (opts.availableLanguages) {
          body["availableLanguages"] = opts.availableLanguages.split(",").map(s => s.trim()).filter(Boolean)
        }

        const data = await client.post<{ slug: string; title: string; status: string; created_at: string }>("/interviews", body)
        success(`Interview created: ${data.slug}`)
        printKeyValue([
          ["Slug", data.slug],
          ["Title", data.title],
          ["Status", data.status],
          ["管理链接", getManageUrl(data.slug)],
          ["预览链接", getPreviewUrl(data.slug)],
        ])
      } catch (err) {
        handleError(err)
      }
    })

  interviews
    .command("update <slug>")
    .description("Update an interview")
    .option("-t, --title <title>", "New title")
    .option("--external-title <title>", "New title shown to respondents")
    .option("--description <desc>", "New introduction shown to respondents (no internal notes or instructions)")
    .option("--background <bg>", "New internal research background (not shown on the respondent start page)")
    .option("--goal <goal>", "New study goal")
    .option("--welcome <msg>", "New welcome message")
    .option("--closing <msg>", "New closing message")
    .option("--language <lang>", "New researcher language (zh, en, ja, ko, fr, de, es, pt, ru, ar, it, hi, th, vi, id, ms, tr, pl, nl, sv, fil, te, uk, nb, bn, zh-HK, zh-TW)")
    .option("--source-language <lang>", "Pin the source language (manual mode)")
    .option("--auto-source-language", "Use automatic source language detection")
    .option("--available-languages <list>", "Comma-separated translation languages (e.g. zh,en,ja). Same set as --language")
    .option("--mode <mode>", "Interview mode: audio, video, video_screen, text")
    .option("--talk-mode <mode>", "Talk mode: manual, auto")
    .option("--tts", "Enable AI text-to-speech")
    .option("--no-tts", "Disable AI text-to-speech")
    .option("--allow-anonymous", "Allow anonymous respondents")
    .option("--no-allow-anonymous", "Require respondent login")
    .option("--research-mode <mode>", "Research mode: idi or fgd")
    .option("--config <json>", "Extra raw interview settings merged into config (top-level keys replace existing ones)")
    .action(async (slug: string, opts: {
      title?: string; externalTitle?: string; description?: string; background?: string;
      goal?: string; welcome?: string; closing?: string; language?: string;
      availableLanguages?: string; sourceLanguage?: string; autoSourceLanguage?: boolean;
      mode?: string; talkMode?: string; tts?: boolean; allowAnonymous?: boolean;
      researchMode?: string; config?: string
    }) => {
      try {
        const client = getClient()
        const body: Record<string, unknown> = sourceLanguagePayload(opts)
        if (opts.title) body["title"] = opts.title
        if (opts.externalTitle) body["externalTitle"] = opts.externalTitle
        if (opts.description) body["description"] = opts.description
        if (opts.background) body["background"] = opts.background
        if (opts.goal) body["studyGoal"] = opts.goal
        if (opts.welcome) body["welcomeMessage"] = opts.welcome
        if (opts.closing) body["closingMessage"] = opts.closing
        if (opts.language) body["userLanguage"] = opts.language
        if (opts.allowAnonymous !== undefined) body["allowAnonymous"] = opts.allowAnonymous
        if (opts.availableLanguages) {
          body["availableLanguages"] = opts.availableLanguages.split(",").map(s => s.trim()).filter(Boolean)
        }
        if (opts.researchMode) body["research_mode"] = parseResearchMode(opts.researchMode)
        const rawConfig = opts.config ? parseConfigJson(opts.config) : {}
        if (opts.mode || opts.talkMode || opts.tts !== undefined || opts.config) {
          // --tts toggles `enabled` on top of the TTS object from --config, else the stored one.
          const currentTts = opts.tts === undefined
            ? undefined
            : Object.hasOwn(rawConfig, "tts")
              ? rawConfig["tts"] as Interview["config"]["tts"]
              : (await client.get<Interview>(`/interviews/${slug}`)).config.tts
          body["config"] = mergeInterviewConfig(rawConfig, buildInterviewConfig(opts, currentTts))
        }

        const data = await client.put<Interview>(`/interviews/${slug}`, body)
        success(`Interview ${slug} updated`)
        printKeyValue([
          ["Slug", data.slug],
          ["Title", data.title || "(untitled)"],
          ["Status", data.status],
        ])
      } catch (err) {
        handleError(err)
      }
    })

  interviews
    .command("delete <slug>")
    .description("Delete an interview")
    .action(async (slug: string) => {
      try {
        const client = getClient()
        await client.delete(`/interviews/${slug}`)
        success(`Interview ${slug} deleted`)
      } catch (err) {
        handleError(err)
      }
    })

  interviews
    .command("check <slug>")
    .description("Run study check for an interview")
    .option("--language <language>", "Output language (zh, en)", "zh")
    .action(async (slug: string, opts: { language: string }) => {
      try {
        const client = getClient()
        process.stdout.write("Running study check... ")
        const check = await client.post<{
          success: boolean
          cached: boolean
          issues: Array<{ severity: string; short_description: string; issue_details: string }>
          error_count: number
          warning_count: number
        }>(`/interviews/${slug}/check?language=${opts.language}`)

        const errors = check.issues.filter(i => i.severity === "error")
        const warnings = check.issues.filter(i => i.severity === "warning")
        const recommendations = check.issues.filter(
          i => i.severity === "recommendation" || i.severity === "suggestion",
        )

        if (errors.length > 0) {
          process.stdout.write(`\n✗ ${errors.length} error(s):\n`)
          for (const issue of errors) {
            process.stdout.write(`  • ${issue.short_description}\n`)
            process.stdout.write(`    ${issue.issue_details}\n\n`)
          }
        } else {
          process.stdout.write("✓ No errors\n")
        }

        if (warnings.length > 0) {
          process.stdout.write(`⚠ ${warnings.length} warning(s):\n`)
          for (const issue of warnings) {
            process.stdout.write(`  • ${issue.short_description}\n`)
          }
        }

        if (recommendations.length > 0) {
          process.stdout.write(`ℹ ${recommendations.length} recommendation(s):\n`)
          for (const issue of recommendations) {
            process.stdout.write(`  • ${issue.short_description}\n`)
          }
        }

        if (check.cached) process.stdout.write("\n(cached result)\n")
        if (errors.length > 0) process.exit(1)
      } catch (err) {
        handleError(err)
      }
    })

  interviews
    .command("publish <slug>")
    .description("Publish a draft interview (validates outline execution rules on the server)")
    .option("--check", "Run optional AI study check before publishing")
    .option("--no-auto-translate", "Fail if any translation is incomplete")
    .action(async (slug: string, opts: { check?: boolean; autoTranslate: boolean }) => {
      try {
        const client = getClient()

        if (opts.check) {
          process.stderr.write("Running study check... ")
          const check = await client.post<{
            success: boolean
            cached: boolean
            issues: Array<{ severity: string; short_description: string; issue_details: string }>
            error_count: number
            warning_count: number
          }>(`/interviews/${slug}/check?language=zh`)

          if (check.error_count > 0) {
            process.stderr.write(`\n✗ Study check found ${check.error_count} error(s):\n`)
            for (const issue of check.issues.filter(i => i.severity === "error")) {
              process.stderr.write(`  • ${issue.short_description}\n`)
              process.stderr.write(`    ${issue.issue_details}\n\n`)
            }
            process.exit(1)
          }

          const warnings = check.warning_count
          process.stderr.write(
            `✓ Passed${warnings > 0 ? ` (${warnings} warning${warnings > 1 ? "s" : ""})` : ""}\n`
          )
        }

        const published = await publishInterviewAndWait(client, slug, opts.autoTranslate, {
          skipCheck: !opts.check,
        })
        success(`Interview ${slug} published`)
        printKeyValue([
          ["Status", published.status],
          ["Published", published.published_at],
          ["管理链接", getManageUrl(slug)],
          ["预览链接", getPreviewUrl(slug)],
        ])
        process.stdout.write(`\nRun \`mizzen-cli interview share ${slug}\` to generate a share link.\n`)
      } catch (err) {
        handleError(err)
      }
    })

  interviews
    .command("share <slug>")
    .description("Create share link for respondents (interview must be published first)")
    .action(async (slug: string) => {
      try {
        const client = getClient()
        const data = await client.post<{ slug: string; status: string; share_url: string; message: string }>(
          `/interviews/${slug}/share-link`
        )
        success(data.message)
        printKeyValue([
          ["分享链接", `${getSiteUrl()}${data.share_url}`],
          ["状态", data.status],
        ])
      } catch (err) {
        handleError(err)
      }
    })

  interviews
    .command("stats <slug>")
    .description("Get interview statistics")
    .action(async (slug: string) => {
      try {
        const client = getClient()
        const data = await client.get<InterviewStats>(`/interviews/${slug}/stats`)

        printKeyValue([
          ["Total", String(data.total_conversations)],
          ["Completed", String(data.completed)],
          ["In Progress", String(data.in_progress)],
          ["Screened Out", String(data.screened_out)],
          ["Failed", String(data.failed)],
          ["Timed Out", String(data.timed_out)],
          ["Completion Rate", `${(data.completion_rate * 100).toFixed(1)}%`],
          ["Avg Active Time", data.avg_active_time_seconds ? formatDuration(Math.round(data.avg_active_time_seconds)) : "-"],
          ["Median Active Time", data.median_active_time_seconds ? formatDuration(Math.round(data.median_active_time_seconds)) : "-"],
        ])
      } catch (err) {
        handleError(err)
      }
    })

  interviews
    .command("duplicate <slug>")
    .description("Duplicate an interview (outline and settings) as a new draft")
    .action(async (slug: string) => {
      try {
        const data = await getClient().post<{ slug: string; title: string; status: string }>(
          `/interviews/${slug}/duplicate`,
        )
        success(`Interview duplicated: ${data.slug}`)
        printKeyValue([
          ["Slug", data.slug],
          ["Title", data.title],
          ["Status", data.status],
          ["管理链接", getManageUrl(data.slug)],
        ])
      } catch (err) {
        handleError(err)
      }
    })

  for (const [action, description] of [
    ["pause", "Pause an active interview (stop accepting new respondents)"],
    ["resume", "Resume a paused interview"],
    ["archive", "Archive an interview"],
  ] as const) {
    interviews
      .command(`${action} <slug>`)
      .description(description)
      .action(async (slug: string) => {
        try {
          const data = await getClient().patch<{ status?: string }>(`/interviews/${slug}/${action}`)
          success(`Interview ${slug} ${action}d`)
          if (data && typeof data.status === "string") printKeyValue([["Status", data.status]])
        } catch (err) {
          handleError(err)
        }
      })
  }

  interviews
    .command("languages <slug>")
    .description("Show translation status for each respondent language")
    .action(async (slug: string) => {
      try {
        const state = await getClient().get<InterviewLanguages>(`/interviews/${slug}/languages`)
        process.stdout.write((translationDetails(state) || "No translation languages configured") + "\n")
      } catch (err) {
        handleError(err)
      }
    })

  interviews
    .command("translate <slug> <locale>")
    .description("Machine-translate missing (or all) segments for one language")
    .option("--all", "Re-translate every segment, not only missing ones")
    .action(async (slug: string, locale: string, opts: { all?: boolean }) => {
      try {
        await getClient().post(`/interviews/${slug}/languages/${locale}/fill`, {
          mode: opts.all ? "all" : "missing",
        })
        success(`Translation queued for ${locale}. Check progress: mizzen-cli interview languages ${slug}`)
      } catch (err) {
        handleError(err)
      }
    })

  registerCollaborationLinkCommand(interviews)
}

export function shareLinkLabel(status: string, shareUrl: string): string {
  if (status === "active") return shareUrl
  if (status === "paused") return `${shareUrl} (已暂停，暂不接收新受访者)`
  if (status === "archived") return "(已归档)"
  return "(需先发布)"
}

export function parseCollabPermission(raw: string): "view" | "edit" {
  if (raw !== "view" && raw !== "edit") throw new Error("--permission must be view or edit")
  return raw
}

function printCollaborationLink(link: CollaborationLink): void {
  printKeyValue([
    ["状态", link.configured ? (link.enabled ? "已开启" : "已关闭") : "未配置"],
    ["权限", link.permission === "edit" ? "可编辑 (edit)" : "可查看 (view)"],
    ["协作链接", link.url ?? "-"],
    ["密码", link.password ?? "-"],
  ])
}

function registerCollaborationLinkCommand(interviews: Command): void {
  const collab = interviews
    .command("collab")
    .description("Invite collaborators by link + password (manage the project collaboration link)")

  collab
    .command("show <slug>")
    .description("Show the collaboration link, permission and password")
    .action(async (slug: string) => {
      try {
        printCollaborationLink(await getClient().get<CollaborationLink>(`/interviews/${slug}/collaboration-link`))
      } catch (err) {
        handleError(err)
      }
    })

  collab
    .command("set <slug>")
    .description("Turn the link on/off and set what joiners can do (view or edit)")
    .option("--enable", "Turn the collaboration link on (creates it on first use)")
    .option("--disable", "Turn the collaboration link off")
    .option("--permission <level>", "Permission for people who join: view or edit")
    .action(async (slug: string, opts: { enable?: boolean; disable?: boolean; permission?: string }) => {
      try {
        if (opts.enable && opts.disable) throw new Error("--enable and --disable cannot be used together")
        const body: Record<string, unknown> = {}
        if (opts.enable) body["enabled"] = true
        if (opts.disable) body["enabled"] = false
        if (opts.permission) body["permission"] = parseCollabPermission(opts.permission)
        if (Object.keys(body).length === 0) throw new Error("Provide --enable, --disable or --permission")
        try {
          const link = await getClient().put<CollaborationLink>(`/interviews/${slug}/collaboration-link`, body)
          success("Collaboration link updated")
          printCollaborationLink(link)
        } catch (err) {
          if (err instanceof ApiError && err.code === "COLLABORATION_LINK_NOT_CONFIGURED") {
            process.stderr.write("The collaboration link is not enabled yet: run with --enable the first time.\n")
          }
          throw err
        }
      } catch (err) {
        handleError(err)
      }
    })

  collab
    .command("reset-password <slug>")
    .description("Generate a new password (the link stays the same; the old password stops working)")
    .action(async (slug: string) => {
      try {
        const link = await getClient().post<CollaborationLink>(`/interviews/${slug}/collaboration-link/password`)
        success("Collaboration link password reset")
        printCollaborationLink(link)
      } catch (err) {
        handleError(err)
      }
    })
}
