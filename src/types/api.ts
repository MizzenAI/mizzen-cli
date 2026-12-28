export interface Interview {
  slug: string
  title: string
  description: string | null
  status: string
  background: string | null
  study_goal: string | null
  welcome_message: string | null
  closing_message: string | null
  allow_anonymous: boolean
  user_language: string
  /** Absent on backends that predate research modes. */
  research_mode?: string
  participant_count: number
  created_at: string | null
  published_at: string | null
  config: {
    tts?: unknown
  }
}

export interface InterviewListResponse {
  items: Interview[]
  total: number
  page: number
  size: number
}

export interface OutlineSection {
  id: string | null
  readableId: string | null
  sectionTitle: string
  sectionType: "flat" | "screening" | "concept"
  sectionInstruction?: string
  plannedMinutes?: number
  items: OutlineItem[]
}

export interface OutlineItem {
  id: string | null
  readableId: string | null
  itemType: string
  questionType: string | null
  text: string
  options?: StudyGuideOption[]
  scaleConfig?: { minLabel: string; maxLabel: string; minValue: number; maxValue: number; valueLabels?: Record<string, string> }
  media?: Array<{ url: string; name: string; type: string }>
  conditionalLogic?: Record<string, unknown>
}

export interface StudyGuideOptionValue {
  id?: string
  text: string
  status?: "approve" | "reject" | "neutral"
  isOtherOption?: boolean
  isExclusive?: boolean
}

export type StudyGuideOption = string | StudyGuideOptionValue

export interface OutlineResponse {
  outline: OutlineSection[]
}

export interface ConversationListItem {
  readable_id: number
  participant_name: string | null
  status: string
  started_at: string | null
  ended_at: string | null
  duration_seconds: number | null
  active_time_seconds: number
  has_cleaned_data: boolean
}

export interface Conversation extends Omit<ConversationListItem, "has_cleaned_data"> {
  messages: Message[]
}

export interface ConversationListResponse {
  items: ConversationListItem[]
  total: number
  page: number
  size: number
}

export interface Message {
  role: string
  content: string
  timestamp?: string
}

export interface TranscriptResponse {
  readable_id: number
  format: string
  transcript: string
}

export interface AnswersResponse {
  readable_id: number
  cleaned_at: string | null
  questions: unknown[]
}

export interface InterviewStats {
  total_conversations: number
  completed: number
  in_progress: number
  screened_out: number
  failed: number
  timed_out: number
  completion_rate: number
  avg_active_time_seconds: number | null
  median_active_time_seconds: number | null
}

export interface InterviewLanguages {
  languages: Array<{
    locale: string
    status: "empty_draft" | "generating" | "failed" | "incomplete" | "complete"
    missing: number
    total: number
    failed_targets?: Array<{ hash: string; scope: string }>
    job?: { status: string; done: number; total: number; failed_count: number; last_error_code?: string | null } | null
  }>
}

export interface WalletResponse {
  credits: number
  frozen_credits: number
  available_credits: number
  unbilled_credits: number
  effective_credits: number
  bonus_credits: number
  bonus_expires_at: string | null
  currency: string
}

export interface CollaborationLink {
  configured: boolean
  enabled: boolean
  permission: "view" | "edit"
  url: string | null
  password: string | null
}

// --- FGD (focus group) records ---

export interface FgdRespondentSession {
  id: string
  title: string
  session_number: number
  status: string
  started_at: string | null
}

export interface FgdSession extends FgdRespondentSession {
  respondent_count: number
}

export interface FgdRespondentRow {
  participant_id: string
  name: string
  seat_index: number
  session: FgdRespondentSession
  summary: string | null
  question_answers: Record<string, unknown>
}

export interface FgdRespondentsPage {
  items: FgdRespondentRow[]
  questions: Array<{ id: string; text: string }>
  total: number
}

export interface FgdTranscriptItem {
  id: string
  session_started_at_ms: number
  speaker_name: string | null
  text: string
}

export interface FgdTranscriptPage {
  items: FgdTranscriptItem[]
  next_cursor: string | null
}
