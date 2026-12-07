export interface PersonaSummary {
  id: string
  readable_id?: string | null
  name: string
  status: string
  current_version_id?: string | null
  [key: string]: unknown
}

export interface PersonaListResponse {
  items: PersonaSummary[]
  next_after?: string | null
  total?: number | null
  [key: string]: unknown
}

export interface PersonaCatalogItem {
  id: string
  readable_id?: string | null
  name: string
  status: string
  current_version_id?: string | null
  stale?: boolean | null
  member_count?: number | null
  sample_count?: number | null
  updated_at?: string | null
  created_at?: string | null
  [key: string]: unknown
}

export interface PersonaCatalogResponse {
  items: PersonaCatalogItem[]
  total?: number | null
  page?: number | null
  page_size?: number | null
  [key: string]: unknown
}

export interface PersonaDetail extends PersonaSummary {
  description?: string | null
  stale?: boolean | null
  member_count?: number | null
  sample_count?: number | null
  version_count?: number | null
  created_at?: string | null
  updated_at?: string | null
}

export interface PersonaVersionSummary {
  id: string
  version_no?: number | null
  status?: string | null
  member_count?: number | null
  sample_count?: number | null
  created_at?: string | null
  [key: string]: unknown
}

export interface PersonaVersionDetail {
  id?: string
  version_no?: number | null
  portrait?: unknown
  group_tags?: unknown[]
  members?: unknown[]
  avatar_url?: string | null
  sources?: unknown
  [key: string]: unknown
}

export interface PersonaBackground {
  persona_id?: string
  content: string
  enabled: boolean
  updated_at?: string | null
  [key: string]: unknown
}

export interface SampleProject {
  id: string
  title?: string | null
  name?: string | null
  slug?: string | null
  status?: string | null
  sample_count?: number | null
  [key: string]: unknown
}

export interface SampleTag {
  id: string
  name: string
  value_type?: string | null
  options?: unknown[]
  [key: string]: unknown
}

export interface SampleQuery {
  search?: string
  project_ids?: string[]
  sample_ids?: string[]
  conditions?: unknown[]
  match?: string
  include_inferred?: boolean
  [key: string]: unknown
}

export interface SampleSearchItem {
  id: string
  name?: string | null
  label?: string | null
  participant_name?: string | null
  project_id?: string | null
  project_title?: string | null
  tags?: unknown
  [key: string]: unknown
}

export interface SampleSearchResponse {
  items: SampleSearchItem[]
  next_after?: string | null
  total?: number | null
  [key: string]: unknown
}

export interface BuildBrief {
  purpose: string
  focus: string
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

export type PersonaTaskKind = "build" | "update" | "research" | "batch_build" | "reconcile"

export interface PersonaTask {
  id: string
  kind?: PersonaTaskKind | string
  status: PersonaTaskStatus | string
  stage?: string | null
  progress?: number | Record<string, unknown> | null
  result?: Record<string, unknown> | null
  error?: string | Record<string, unknown> | null
  origin?: string | null
  requested_by?: string | null
  generation?: number | null
  created_at?: string | null
  started_at?: string | null
  finished_at?: string | null
  [key: string]: unknown
}

export interface PersonaTaskListResponse {
  items: PersonaTask[]
  total?: number | null
  [key: string]: unknown
}

export interface AsyncTaskAccepted {
  task_id?: string
  id?: string
  status?: string
  [key: string]: unknown
}

export interface AttachmentRef {
  filename: string
  media_type: string
  object_key: string
}

export interface SignedAttachmentResponse {
  uploadUrl: string
  objectKey: string
  expiresAt?: string
  contentType?: string
}

export interface ChatSession {
  id: string
  mode?: string | null
  type?: string | null
  title?: string | null
  persona_id?: string | null
  persona_ids?: string[]
  personas?: Array<{ id?: string; name?: string }>
  turn_count?: number | null
  created_at?: string | null
  updated_at?: string | null
  [key: string]: unknown
}

export interface ChatTurn {
  id?: string
  turn_id?: string
  seq?: number | null
  question?: string | null
  answer?: string | null
  reply?: string | null
  content?: string | null
  assistant_message?: string | null
  responses?: Array<Record<string, unknown>>
  replies?: Array<Record<string, unknown>>
  persona_replies?: Array<Record<string, unknown>>
  links?: Array<Record<string, unknown>>
  citations?: Array<Record<string, unknown>>
  created_at?: string | null
  [key: string]: unknown
}

export interface ChatShareResponse {
  id?: string
  share_id?: string
  url?: string
  share_url?: string
  token?: string
  turn_ids?: string[]
  expires_at?: string | null
  [key: string]: unknown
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

export interface ProductReviewSpec {
  kind: "product_review"
  objective: string
  question: string
  attachments?: AttachmentRef[]
  discuss?: boolean
  target_mode?: "single" | "compare" | "version"
  objects?: Array<Record<string, unknown>>
  [key: string]: unknown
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

export type ResearchSpec = InterviewResearchSpec | ProductReviewSpec | BatchQuestionsSpec

export interface ResearchRequest {
  idempotency_key: string
  persona_ids: string[]
  batch_thread_id?: string
  previous_batch_round_id?: string
  spec: ResearchSpec
}
