export interface PersonaSummary {
  id: string
  readable_id?: number | null
  name: string
  status: string
  current_version_id?: string | null
  stale_reason?: Record<string, unknown> | null
  stale_since?: string | null
}

export interface PersonaListResponse {
  items: PersonaSummary[]
  next_after?: string | null
  total?: number | null
}

export interface PersonaCatalogItem {
  id: string
  readable_id?: number | null
  name: string
  status: string
  current_version_id?: string | null
  version_no?: number | null
  last_used_at?: string | null
  intro?: string | null
  avatar_url?: string | null
  demo_persona_id?: string | null
  stale?: boolean | null
  stale_since?: string | null
  member_count?: number | null
  sample_count?: number | null
  updated_at?: string | null
  created_at?: string | null
}

export interface PersonaCatalogResponse {
  items: PersonaCatalogItem[]
  total: number
  pending_updates?: number | null
  current_count?: number | null
  page_size?: number | null
  page?: number | null
}

export type PersonaDetail = PersonaSummary

export interface PersonaStatusResponse {
  persona_id: string
  status: string
}

export interface PersonaVersionSummary {
  id: string
  version_no: number
  created_at: string
}

export interface PersonaVersionDetail {
  id?: string
  version_no: number
  portrait: Record<string, unknown>
  group_tags: unknown[]
  members: Array<Record<string, unknown>>
  avatar_url?: string | null
}

export interface PersonaBackground {
  revision: number
  content: string
  enabled: boolean
}

export type PersonaBackgroundUpdateResponse = Record<string, number>

export interface SampleProject {
  id: string
  title: string
}

export interface SampleTag {
  id: string
  version: number
  official: boolean
  source_version: string | null
  name: string
  theme?: string | null
  value_type: "single" | "multi" | "number" | "text"
  options: string[]
  definition: string
  allow_inference?: boolean
}

export interface SampleQuery {
  search?: string
  project_ids?: string[]
  sample_ids?: string[]
  conditions?: unknown[]
  match?: string
  include_inferred?: boolean
}

export interface SampleSearchItem {
  sample_id: string
  name: string
  project_ids: string[]
  record_ids: string[]
  tags: unknown[]
}

export interface SampleSearchResponse {
  items: SampleSearchItem[]
  next_after?: string | null
  total?: number | null
}

export interface CreditEstimate {
  kind: "exact_formula" | "range" | "session_only" | "none" | "actual_only"
  min_credits?: number | null
  max_credits?: number | null
  transcript_bytes?: number | null
  transcript_mb?: number | null
  record_count?: number | null
  formula_code?: string | null
  basis?: Record<string, number | boolean | string>
  group_count?: number | null
  cached_sample_count?: number | null
  available_credits?: number | null
  sufficient?: boolean | null
  billing_channel?: "wallet" | "feishu_quota" | null
}

export interface BuildBrief {
  purpose: string
  focus: string
}

export interface UpdatePreviewResponse {
  base_version_id: string
  sample_ids: string[]
  added_ids: string[]
  removed_ids: string[]
  manual_ids: string[]
  snapshot_id: string | null
  total_sample_count: number | null
}

interface Archetype {
  archetype_id: string
  name: string
  summary: string
}

export interface ExploreResult {
  status: "ok" | "insufficient_distinction"
  total_samples: number
  sampled_count: number
  dimensions_used: string[]
  estimated_outlier_count: number
  rationale: string
  archetypes: Array<Archetype & { estimated_total_count: number }>
}

interface LegacyProposal {
  groups: Array<{ group_id: string; name: string; member_ids: string[] }>
  members?: Array<{ excluded_reason: string | null }>
  archetypes?: Archetype[]
  unassigned_ids?: string[]
}

interface ShardedProposal {
  proposal_id: string
  recommended_k: number
  candidates: Array<{
    k: number
    pending_count: number
    groups: Array<{ group_id: string; name: string; size: number; definition: string }>
  }>
}

export interface GroupingDetail {
  task_id: string
  status: string
  snapshot_id?: string | null
  proposal_id: string | null
  proposal: ({ status: string; explanation: string } & (LegacyProposal | ShardedProposal)) | null
}

export type PersonaTaskStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "completed"
  | "awaiting_confirmation"
  | "canceled"

export type PersonaTaskKind = "build" | "update" | "research" | "batch_build" | "reconcile" | "snapshot"

export interface PersonaTask {
  id: string
  kind?: PersonaTaskKind
  status: PersonaTaskStatus
  stage?: string | null
  progress?: Record<string, unknown>
  result?: Record<string, unknown> | null
  error?: string | Record<string, unknown> | null
  origin?: string | null
  requested_by?: string | null
  generation?: number | null
  created_at?: string | null
  started_at?: string | null
  finished_at?: string | null
}

export interface PersonaTaskControlResponse {
  task_id: string
  status: string
  generation: number
}

export interface AsyncTaskAccepted {
  task_id: string
  persona_id?: string
  status?: string
}

export interface AttachmentRef {
  filename: string
  media_type: string
  object_key: string
}

export interface SignedAttachmentResponse {
  uploadUrl: string
  objectKey: string
  expiresAt: string
  contentType: string
}

export interface ChatParticipant {
  persona_id: string
  version_id: string
}

export interface ChatSession {
  id: string
  kind?: "multi" | "group_discussion" | null
  persona_id?: string | null
  version_id?: string | null
  subject?: string | null
  participants?: ChatParticipant[]
  participant_names?: Record<string, string>
  participant_speaker_names?: Record<string, string>
  can_send?: boolean
  created_at?: string | null
}

export interface LinkRef {
  link_id: string
  kind: "distribution" | "evidence" | "members"
  anchor?: string | null
  stance_counts?: Record<string, number> | null
}

export interface GroupSpeech {
  persona_id: string
  version_id: string
  version_no?: number | null
  member_count?: number | null
  phase?: "independent" | "response" | null
  persona_name: string
  answer: string
  status: "answered" | "failed"
  links?: LinkRef[]
}

export interface ChatTurn {
  id: string
  seq: number
  created_at?: string | null
  kind?: "multi" | "group_discussion" | null
  version_id?: string | null
  question?: string | null
  answer?: string | null
  background?: PersonaBackground | null
  participants?: ChatParticipant[]
  speeches?: GroupSpeech[]
  action?: "run_discussion" | "reply" | null
  discussion?: { synthesis: { overview: string } | null } | null
  links?: LinkRef[]
  attachments?: Array<AttachmentRef & { size?: number; etag?: string }>
  follow_ups?: string[]
}

export interface AnswerLink {
  link_id: string
  kind: "distribution" | "evidence" | "members"
  anchor?: string | null
  stance_counts?: Record<string, number> | null
  payload: Record<string, unknown>
}

export interface ChatShareResponse {
  id: string
  token: string
}

export interface ChoiceQuestion {
  question: string
  mode: "single" | "multiple" | "ranking"
  options: string[]
}

export interface NumberQuestion {
  question: string
  mode: "rating" | "numeric"
  unit?: string
  minimum?: number
  maximum?: number
}

export type BatchQuestion = string | ChoiceQuestion | NumberQuestion

export interface InterviewResearchSpec {
  kind: "interview"
  project_id: string
  report_focus_questions?: string[]
}

export interface BatchQuestionsSpec {
  kind: "batch_qa"
  questions?: BatchQuestion[]
  prompt?: string
  answer_format?: "auto" | "open" | "single" | "multiple" | "rating" | "numeric" | "ranking"
  confirmed_questions?: BatchQuestion[]
  reply_only?: boolean
  attachments?: AttachmentRef[]
}

export interface ResearchRequest {
  idempotency_key: string
  persona_ids: string[]
  batch_thread_id?: string
  previous_batch_round_id?: string
  spec: InterviewResearchSpec | BatchQuestionsSpec
}
