/**
 * Shared contract for the hosted personal assistant surface: panel identity,
 * durable settings/state shapes, normalized session aggregation items, badge
 * priority rules, and RPC/SSE payloads.
 *
 * Pure protocol module: types, constants, and side-effect-free helpers only —
 * no Node APIs, no browser globals, no ACP SDK runtime values.
 */

import type { PendingElicitationView } from './elicitation.ts'
import type { PermissionAskKind, PermissionOptionView, PermissionQuestionView } from './events.ts'
import type { PermissionTimeoutMode, QuestionTimeoutMode } from './ui.ts'

export const ASSISTANT_PANEL_ID = 'personal-assistant'
export const ASSISTANT_BINDINGS_FILE = 'assistant-bindings.json'
export const ASSISTANT_STATE_FILE = 'assistant-state.json'
export const ASSISTANT_WORKSPACE_NAME = 'assistant'
export const ASSISTANT_BINDINGS_VERSION = 1
export const ASSISTANT_STATE_VERSION = 1
export const ASSISTANT_DISMISSALS_MAX = 512
export const ASSISTANT_TERMINALS_MAX = 512
export const ASSISTANT_DETAIL_MAX_CHARS = 240
export const ASSISTANT_MESSAGES_MAX = 120
export const ASSISTANT_MESSAGE_MAX_CHARS = 200_000
export const ASSISTANT_ATTACHMENTS_MAX = 10
export const ASSISTANT_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024
export const ASSISTANT_ATTACHMENTS_TOTAL_MAX_BYTES = 12 * 1024 * 1024
export const ASSISTANT_TASKS_FILE = 'assistant-tasks.json'
export const ASSISTANT_TASKS_VERSION = 1
export const ASSISTANT_TASKS_MAX = 50
export const ASSISTANT_MAX_ACTIVE_TASKS = 8
export const ASSISTANT_TASK_MAX_CHARS = 10_000
export const ASSISTANT_CUSTOM_NAME_MAX_CHARS = 32

/** Default assistant label when no user override is set. */
export const ASSISTANT_DEFAULT_NAME_ZH = 'NTR 助理'
export const ASSISTANT_DEFAULT_NAME_EN = 'NTR Assistant'

/** Visual style of the fixed NTR logo used across assistant surfaces. */
export type AssistantLogoStyle = 'animated' | 'minimal'
export const DEFAULT_ASSISTANT_LOGO_STYLE: AssistantLogoStyle = 'animated'

/** Durable user-configurable assistant preferences stored in `assistant-state.json`. */
export interface AssistantSettings {
  /** Mount the top-left `sidebar.panellist` launcher and matching `main` panel. */
  sidebarPanelEnabled: boolean
  /** Mount the optional viewport-level `shell.overlay` floating orb and drawer. */
  floatingOrbEnabled: boolean
  /** Optional user-defined display name for the assistant surface; absent falls back to default. */
  customName?: string
  /** Optional visual style for the fixed NTR logo (`'animated'` when omitted). */
  logoStyle?: AssistantLogoStyle
  /** Optional explicit agent override; absent falls back to `SettingsService.resolvedDefaultAgent()`. */
  overrideAgentId?: string
  /** Optional explicit model override paired with `overrideAgentId`. */
  overrideModel?: string
  /** Optional explicit reasoning effort override paired with `overrideAgentId`. */
  overrideEffort?: string
  /** Optional default target workspace id used when dispatching background tasks. */
  defaultDispatchWorkspaceId?: string
}

export type AssistantSettingsPatch = {
  sidebarPanelEnabled?: boolean
  floatingOrbEnabled?: boolean
  customName?: string | null
  logoStyle?: AssistantLogoStyle | null
  overrideAgentId?: string | null
  overrideModel?: string | null
  overrideEffort?: string | null
  defaultDispatchWorkspaceId?: string | null
}

export const DEFAULT_ASSISTANT_SETTINGS: AssistantSettings = {
  sidebarPanelEnabled: true,
  floatingOrbEnabled: false,
}

/** Public view of the assistant's own hidden ACP session binding. */
export interface AssistantBindingView {
  state: 'ready' | 'released' | 'unconfigured' | 'error'
  agentId?: string
  model?: string
  effort?: string | null
  cwd?: string
  updatedAt?: number
  message?: string
}

export type AssistantSessionSource = 'acp' | 'native'
export type AssistantSessionKind = 'chat' | 'delegated-child' | 'native'
export type AssistantSessionStatus =
  | 'attention'
  | 'running'
  | 'waiting'
  | 'finished'
  | 'failed'
  | 'aborted'
  | 'idle'

/** One normalized session row aggregated from ACP sessions and native host sessions. */
export interface AssistantSessionItem {
  sessionId: string
  source: AssistantSessionSource
  kind: AssistantSessionKind
  title: string
  workspaceId?: string
  workspaceTitle?: string
  cwd?: string
  status: AssistantSessionStatus
  statusDetail?: string
  updatedAt: number
  unread: boolean
  /** True only for ACP items backed by `PermissionLedger` / elicitation decisions. */
  canDecideInline: boolean
  pendingRequestIds?: string[]
  /** False for ACP-only or RPC sessions without a DSH conversation to open. */
  openable?: boolean
  archived: boolean
}

/** Last recorded terminal outcome for one session (persisted across reloads). */
export interface AssistantTerminalRecord {
  sessionId: string
  source: AssistantSessionSource
  status: 'finished' | 'failed' | 'aborted'
  updatedAt: number
  summary?: string
}

/** Highest dismissed / acknowledged notification timestamp for one session. */
export interface AssistantDismissCursor {
  sessionId: string
  cursorAt: number
}

/** Badge summary shared by `sidebar.panellist.trailing` and the optional orb. */
export interface AssistantBadgeSummary {
  attention: number
  failedUnread: number
  finishedUnread: number
  running: number
  /** Highest-priority tone for compact rail/orb rendering. */
  tone: 'attention' | 'failed' | 'finished' | 'running' | 'none'
  /** Count shown inside non-interactive badges (0 means hide numeric count). */
  count: number
}

export type AssistantAttachmentKind = 'image' | 'file'

/** Attachment metadata retained on `AssistantChatMessage` (never carries raw base64 over SSE). */
export interface AssistantAttachmentView {
  kind: AssistantAttachmentKind
  name: string
  mimeType?: string
  bytes: number
}

/** Upload payload sent over `assistant/prompt` RPC (raw base64 without a `data:` prefix). */
export interface AssistantAttachmentInput extends AssistantAttachmentView {
  data: string
}

/** One chat turn entry in the assistant's own hidden conversation view. */
export interface AssistantChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  createdAt: number
  status?: 'streaming' | 'done' | 'error' | 'cancelled'
  attachments?: AssistantAttachmentView[]
}

/** Pending permission ask raised by the assistant's own hidden ACP session. */
export interface AssistantPendingAskView {
  requestId: string
  sessionId: string
  dshSessionId?: string
  program?: string
  toolCall: unknown
  toolName: string
  reason?: string
  options: PermissionOptionView[]
  timeoutMode: PermissionTimeoutMode
  deadlineAt?: number
  askKind?: PermissionAskKind
  questionTimeoutMode?: QuestionTimeoutMode
  autoOptionName?: string
  questions?: PermissionQuestionView[]
}

/** Registered host workspace option exposed to the assistant settings tab. */
export interface AssistantWorkspaceOption {
  id: string
  title: string
  path: string
}

export type AssistantTaskStatus = 'running' | 'finished' | 'failed' | 'aborted'

/** One project-scoped task dispatched by the assistant into a real DSH conversation. */
export interface AssistantTaskView {
  id: string
  sessionId: string
  title: string
  workspaceId: string
  workspaceTitle: string
  cwd: string
  agentId: string
  task: string
  status: AssistantTaskStatus
  summary?: string
  createdAt: number
  updatedAt: number
  finishedAt?: number
}

/** Request payload for `assistant/dispatch` and `assistant_dispatch_task`. */
export interface AssistantDispatchRequest {
  task: string
  workspaceId?: string
  agentId?: string
  title?: string
}

/** Pure validator for untrusted `assistant/dispatch` payloads. */
export function validateAssistantDispatchRequest(
  raw: unknown,
): { ok: true; request: AssistantDispatchRequest } | { ok: false; message: string } {
  if (!isRecord(raw)) return { ok: false, message: 'dispatch payload must be an object' }
  if (typeof raw.task !== 'string' || raw.task.trim() === '') {
    return { ok: false, message: 'task must be a non-empty string' }
  }
  if (raw.task.length > ASSISTANT_TASK_MAX_CHARS) {
    return { ok: false, message: `task exceeds ${String(ASSISTANT_TASK_MAX_CHARS)} characters` }
  }
  const req: AssistantDispatchRequest = { task: raw.task.trim() }
  if (raw.workspaceId !== undefined) {
    if (typeof raw.workspaceId !== 'string' || raw.workspaceId.length > 512) {
      return { ok: false, message: 'workspaceId must be a string' }
    }
    const cleaned = cleanOptionalString(raw.workspaceId)
    if (cleaned !== undefined) req.workspaceId = cleaned
  }
  if (raw.agentId !== undefined) {
    if (typeof raw.agentId !== 'string' || raw.agentId.length > 128) {
      return { ok: false, message: 'agentId must be a string' }
    }
    const cleaned = cleanOptionalString(raw.agentId)
    if (cleaned !== undefined) req.agentId = cleaned
  }
  if (raw.title !== undefined) {
    if (typeof raw.title !== 'string' || raw.title.length > 200) {
      return { ok: false, message: 'title must be a string' }
    }
    const cleaned = cleanOptionalString(raw.title)
    if (cleaned !== undefined) req.title = cleaned
  }
  return { ok: true, request: req }
}

export interface AssistantSnapshot {
  settings: AssistantSettings
  binding: AssistantBindingView
  items: AssistantSessionItem[]
  badge: AssistantBadgeSummary
  /** Epoch ms when the aggregator produced this snapshot. */
  generatedAt: number
  /** Recent messages in the assistant's own hidden conversation. */
  messages?: AssistantChatMessage[]
  /** Pending asks belonging to the assistant's own hidden ACP session (kept off regular docks). */
  assistantPermissions?: AssistantPendingAskView[]
  /** Pending form elicitations belonging to the assistant's own hidden ACP session (kept off regular docks). */
  assistantElicitations?: PendingElicitationView[]
  /** Host workspaces available for default dispatch configuration. */
  workspaces?: AssistantWorkspaceOption[]
  /** Recent project-scoped tasks dispatched into visible DSH conversations. */
  tasks?: AssistantTaskView[]
}

export type AssistantPersistError = { ok: false; error: 'persist_failed'; message: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cleanOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/

function decodedBase64Length(data: string): number | undefined {
  if (data === '') return 0
  if (data.length % 4 !== 0 || !BASE64_RE.test(data)) return undefined
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return (data.length / 4) * 3 - padding
}

/** Pure validator for untrusted `assistant/prompt` attachment lists. */
export function validateAssistantAttachments(
  raw: unknown,
): { ok: true; attachments: AssistantAttachmentInput[] } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true, attachments: [] }
  if (!Array.isArray(raw)) return { ok: false, message: 'attachments must be an array' }
  if (raw.length > ASSISTANT_ATTACHMENTS_MAX) {
    return { ok: false, message: `attachments exceeds ${String(ASSISTANT_ATTACHMENTS_MAX)} items` }
  }
  const out: AssistantAttachmentInput[] = []
  let totalBytes = 0
  for (const item of raw) {
    if (!isRecord(item)) return { ok: false, message: 'each attachment must be an object' }
    if (item.kind !== 'image' && item.kind !== 'file') {
      return { ok: false, message: 'attachment kind must be "image" or "file"' }
    }
    if (typeof item.name !== 'string') return { ok: false, message: 'attachment name must be a string' }
    const name = item.name.replace(CONTROL_CHAR_RE, '').trim()
    if (name === '' || name.length > 255) {
      return { ok: false, message: 'attachment name must be 1–255 characters' }
    }
    let mimeType: string | undefined
    if (item.mimeType !== undefined) {
      if (typeof item.mimeType !== 'string' || item.mimeType.length > 128) {
        return { ok: false, message: 'attachment mimeType must be a string' }
      }
      const cleaned = item.mimeType.replace(CONTROL_CHAR_RE, '').trim().toLowerCase()
      if (cleaned !== '') mimeType = cleaned
    }
    if (typeof item.data !== 'string') return { ok: false, message: 'attachment data must be base64 string' }
    const maxBase64Chars = Math.ceil(ASSISTANT_ATTACHMENT_MAX_BYTES / 3) * 4
    if (item.data.length > maxBase64Chars) {
      return { ok: false, message: `attachment "${name}" exceeds ${String(ASSISTANT_ATTACHMENT_MAX_BYTES)} bytes` }
    }
    const decodedBytes = decodedBase64Length(item.data)
    if (decodedBytes === undefined) {
      return { ok: false, message: `attachment "${name}" has invalid base64 data` }
    }
    if (decodedBytes > ASSISTANT_ATTACHMENT_MAX_BYTES) {
      return { ok: false, message: `attachment "${name}" exceeds ${String(ASSISTANT_ATTACHMENT_MAX_BYTES)} bytes` }
    }
    if (typeof item.bytes !== 'number' || !Number.isFinite(item.bytes) || item.bytes < 0) {
      return { ok: false, message: `attachment "${name}" bytes must be a non-negative finite number` }
    }
    totalBytes += decodedBytes
    if (totalBytes > ASSISTANT_ATTACHMENTS_TOTAL_MAX_BYTES) {
      return { ok: false, message: `total attachment size exceeds ${String(ASSISTANT_ATTACHMENTS_TOTAL_MAX_BYTES)} bytes` }
    }
    out.push({
      kind: item.kind,
      name,
      ...(mimeType === undefined ? {} : { mimeType }),
      data: item.data,
      bytes: decodedBytes,
    })
  }
  return { ok: true, attachments: out }
}

function cleanCustomName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const collapsed = value.replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim()
  if (collapsed === '') return undefined
  const chars = Array.from(collapsed)
  return chars.length <= ASSISTANT_CUSTOM_NAME_MAX_CHARS
    ? collapsed
    : chars.slice(0, ASSISTANT_CUSTOM_NAME_MAX_CHARS).join('').trim()
}

/** Resolve the user-visible assistant label, falling back to `NTR 助理` / `NTR Assistant`. */
export function assistantDisplayName(
  settings: Pick<AssistantSettings, 'customName'> | undefined,
  label: (zh: string, en: string) => string,
): string {
  return cleanCustomName(settings?.customName) ?? label(ASSISTANT_DEFAULT_NAME_ZH, ASSISTANT_DEFAULT_NAME_EN)
}

/** Resolve the assistant logo style, defaulting to `'animated'`. */
export function assistantLogoStyle(
  settings: Pick<AssistantSettings, 'logoStyle'> | undefined,
): AssistantLogoStyle {
  return settings?.logoStyle === 'minimal' ? 'minimal' : DEFAULT_ASSISTANT_LOGO_STYLE
}

/** Truncate free-form diagnostic/preview text without throwing on unusual input. */
export function truncateAssistantDetail(value: string | undefined, max: number = ASSISTANT_DETAIL_MAX_CHARS): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, Math.max(0, max - 1))}…`
}

/** Normalize raw persisted settings into a valid `AssistantSettings` object. */
export function normalizeAssistantSettings(raw: unknown): AssistantSettings {
  if (!isRecord(raw)) return { ...DEFAULT_ASSISTANT_SETTINGS }
  const out: AssistantSettings = {
    sidebarPanelEnabled: typeof raw.sidebarPanelEnabled === 'boolean'
      ? raw.sidebarPanelEnabled
      : DEFAULT_ASSISTANT_SETTINGS.sidebarPanelEnabled,
    floatingOrbEnabled: typeof raw.floatingOrbEnabled === 'boolean'
      ? raw.floatingOrbEnabled
      : DEFAULT_ASSISTANT_SETTINGS.floatingOrbEnabled,
  }
  const customName = cleanCustomName(raw.customName)
  const overrideAgentId = cleanOptionalString(raw.overrideAgentId)
  const overrideModel = cleanOptionalString(raw.overrideModel)
  const overrideEffort = cleanOptionalString(raw.overrideEffort)
  const defaultDispatchWorkspaceId = cleanOptionalString(raw.defaultDispatchWorkspaceId)
  if (customName !== undefined) {
    out.customName = customName
  }
  if (raw.logoStyle === 'minimal') {
    out.logoStyle = 'minimal'
  }
  if (overrideAgentId !== undefined) {
    out.overrideAgentId = overrideAgentId
    if (overrideModel !== undefined) out.overrideModel = overrideModel
    if (overrideEffort !== undefined) out.overrideEffort = overrideEffort
  }
  if (defaultDispatchWorkspaceId !== undefined) {
    out.defaultDispatchWorkspaceId = defaultDispatchWorkspaceId
  }
  return out
}

/** Apply a partial settings patch; `null` or empty/whitespace strings clear optional overrides. */
export function applyAssistantSettingsPatch(
  current: AssistantSettings,
  patch: AssistantSettingsPatch,
): AssistantSettings {
  const next: AssistantSettings = { ...current }
  if (typeof patch.sidebarPanelEnabled === 'boolean') next.sidebarPanelEnabled = patch.sidebarPanelEnabled
  if (typeof patch.floatingOrbEnabled === 'boolean') next.floatingOrbEnabled = patch.floatingOrbEnabled
  if (patch.customName !== undefined) {
    const cleaned = patch.customName === null ? undefined : cleanCustomName(patch.customName)
    if (cleaned === undefined) delete next.customName
    else next.customName = cleaned
  }
  if (patch.logoStyle !== undefined) {
    if (patch.logoStyle === 'minimal') next.logoStyle = 'minimal'
    else delete next.logoStyle
  }

  const applyOptional = (
    key: 'overrideAgentId' | 'overrideModel' | 'overrideEffort' | 'defaultDispatchWorkspaceId',
    value: string | null | undefined,
  ): void => {
    if (value === undefined) return
    if (value === null) {
      delete next[key]
      return
    }
    const cleaned = cleanOptionalString(value)
    if (cleaned === undefined) delete next[key]
    else next[key] = cleaned
  }

  const prevAgent = next.overrideAgentId
  applyOptional('overrideAgentId', patch.overrideAgentId)
  // Changing or clearing the agent invalidates model/effort overrides unless explicitly re-supplied.
  if (next.overrideAgentId === undefined) {
    delete next.overrideModel
    delete next.overrideEffort
  } else if (patch.overrideAgentId !== undefined && next.overrideAgentId !== prevAgent) {
    if (patch.overrideModel === undefined) delete next.overrideModel
    if (patch.overrideEffort === undefined) delete next.overrideEffort
    applyOptional('overrideModel', patch.overrideModel)
    applyOptional('overrideEffort', patch.overrideEffort)
  } else {
    applyOptional('overrideModel', patch.overrideModel)
    applyOptional('overrideEffort', patch.overrideEffort)
  }

  applyOptional('defaultDispatchWorkspaceId', patch.defaultDispatchWorkspaceId)
  return next
}

/**
 * Validate an untrusted RPC patch payload for `assistant/settings-set`.
 * Returns `{ ok: true, patch }` when valid or `{ ok: false, message }` otherwise.
 */
export function validateAssistantSettingsPatch(raw: unknown): { ok: true; patch: AssistantSettingsPatch } | { ok: false; message: string } {
  if (!isRecord(raw)) return { ok: false, message: 'settings patch must be an object' }
  const patch: AssistantSettingsPatch = {}
  const checkBool = (key: 'sidebarPanelEnabled' | 'floatingOrbEnabled'): string | undefined => {
    const value = raw[key]
    if (value === undefined) return undefined
    if (typeof value !== 'boolean') return `${key} must be a boolean`
    patch[key] = value
    return undefined
  }
  const checkOptStr = (
    key: 'overrideAgentId' | 'overrideModel' | 'overrideEffort' | 'defaultDispatchWorkspaceId',
  ): string | undefined => {
    const value = raw[key]
    if (value === undefined) return undefined
    if (value !== null && typeof value !== 'string') return `${key} must be a string or null`
    if (typeof value === 'string' && value.length > 512) return `${key} is too long`
    patch[key] = value
    return undefined
  }
  const checkCustomName = (): string | undefined => {
    const value = raw.customName
    if (value === undefined) return undefined
    if (value !== null && typeof value !== 'string') return 'customName must be a string or null'
    if (typeof value === 'string') {
      if (value.length > ASSISTANT_CUSTOM_NAME_MAX_CHARS * 4) {
        return `customName must be at most ${String(ASSISTANT_CUSTOM_NAME_MAX_CHARS)} characters`
      }
      if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value)) {
        return 'customName must be a single line without control characters'
      }
      const trimmed = value.replace(/\s+/g, ' ').trim()
      if (trimmed.length > ASSISTANT_CUSTOM_NAME_MAX_CHARS) {
        return `customName must be at most ${String(ASSISTANT_CUSTOM_NAME_MAX_CHARS)} characters`
      }
    }
    patch.customName = value
    return undefined
  }
  const checkLogoStyle = (): string | undefined => {
    const value = raw.logoStyle
    if (value === undefined) return undefined
    if (value === null || value === 'animated' || value === 'minimal') {
      patch.logoStyle = value
      return undefined
    }
    return 'logoStyle must be "animated", "minimal", or null'
  }
  const err =
    checkBool('sidebarPanelEnabled')
    ?? checkBool('floatingOrbEnabled')
    ?? checkCustomName()
    ?? checkLogoStyle()
    ?? checkOptStr('overrideAgentId')
    ?? checkOptStr('overrideModel')
    ?? checkOptStr('overrideEffort')
    ?? checkOptStr('defaultDispatchWorkspaceId')
  if (err !== undefined) return { ok: false, message: err }
  return { ok: true, patch }
}

const STATUS_GROUP_RANK: Record<AssistantSessionStatus, number> = {
  attention: 0,
  running: 1,
  waiting: 1,
  failed: 2,
  finished: 2,
  aborted: 2,
  idle: 4,
}

function itemRank(item: AssistantSessionItem): number {
  if (item.archived) return 5
  const base = STATUS_GROUP_RANK[item.status]
  // Read terminal items drop below unread results and above idle sessions.
  if (base === 2 && !item.unread) return 3
  return base
}

/** Sort aggregated items: attention → running/waiting → unread results → read results → idle → archived. */
export function compareAssistantItems(a: AssistantSessionItem, b: AssistantSessionItem): number {
  const rankDiff = itemRank(a) - itemRank(b)
  if (rankDiff !== 0) return rankDiff
  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
  return a.sessionId.localeCompare(b.sessionId)
}

/**
 * Compute compact badge semantics following strict priority: attention > failed > finished > running.
 * Pending approvals/questions count across all non-archived sessions; running and unread terminal
 * counts only cover sessions explicitly present in `trackedSessionIds`. When `trackedSessionIds`
 * is omitted (fail-closed), only `attention` items are counted.
 */
export function computeAssistantBadge(
  items: readonly AssistantSessionItem[],
  trackedSessionIds?: ReadonlySet<string>,
): AssistantBadgeSummary {
  let attention = 0
  let failedUnread = 0
  let finishedUnread = 0
  let running = 0
  for (const item of items) {
    if (item.archived) continue
    if (item.status === 'attention') {
      attention++
      continue
    }
    if (trackedSessionIds === undefined || !trackedSessionIds.has(item.sessionId)) continue
    if (item.status === 'running' || item.status === 'waiting') running++
    else if (item.unread && item.status === 'failed') failedUnread++
    else if (item.unread && (item.status === 'finished' || item.status === 'aborted')) finishedUnread++
  }
  if (attention > 0) return { attention, failedUnread, finishedUnread, running, tone: 'attention', count: attention }
  if (failedUnread > 0) return { attention, failedUnread, finishedUnread, running, tone: 'failed', count: failedUnread }
  if (finishedUnread > 0) return { attention, failedUnread, finishedUnread, running, tone: 'finished', count: finishedUnread }
  if (running > 0) return { attention, failedUnread, finishedUnread, running, tone: 'running', count: 0 }
  return { attention, failedUnread, finishedUnread, running, tone: 'none', count: 0 }
}
