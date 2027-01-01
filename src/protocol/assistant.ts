/**
 * Shared contract for the hosted personal assistant surface: panel identity,
 * durable settings/state shapes, normalized session aggregation items, badge
 * priority rules, and RPC/SSE payloads.
 *
 * Pure protocol module: types, constants, and side-effect-free helpers only —
 * no Node APIs, no browser globals, no ACP SDK runtime values.
 */

import type {
  AssistantChatMessageKind,
  AssistantToolCallView,
} from './assistant-message-parts.ts'
export type {
  AssistantChatMessageKind,
  AssistantToolCallStatus,
  AssistantToolCallView,
} from './assistant-message-parts.ts'
export {
  ASSISTANT_ERROR_CODE_MAX_CHARS,
  ASSISTANT_ERROR_MESSAGE_MAX_CHARS,
  ASSISTANT_MEDIA_ID_RE,
  ASSISTANT_MEDIA_ROUTE_PATH,
  ASSISTANT_PERSISTED_UI_MAX_CHARS,
  ASSISTANT_REASONING_MAX_CHARS,
  ASSISTANT_TOOL_CALLS_MAX,
  ASSISTANT_TOOL_DIFF_MAX_CHARS,
  ASSISTANT_TOOL_ERROR_MAX_CHARS,
  ASSISTANT_TOOL_INPUT_MAX_CHARS,
  ASSISTANT_TOOL_OUTPUT_MAX_CHARS,
  ASSISTANT_TOOL_TITLE_MAX_CHARS,
} from './assistant-message-parts.ts'
import type { AssistantSendApprovalView } from './assistant-send.ts'
import type { AssistantActivityEvent, AssistantMemoryStatusView } from './assistant-activity.ts'
import {
  applyAssistantMemorySettingsPatch,
  normalizeAssistantMemorySettings,
  validateAssistantMemorySettingsPatch,
  type AssistantMemorySettings,
  type AssistantMemorySettingsPatch,
} from './assistant-memory.ts'
import {
  applyAssistantContextSettingsPatch,
  normalizeAssistantContextSettings,
  validateAssistantContextSettingsPatch,
  type AssistantContextSettings,
  type AssistantContextSettingsPatch,
  type AssistantContextStatusView,
} from './assistant-context.ts'
import {
  applyAssistantDispatchSettingsPatch,
  normalizeAssistantDispatchSettings,
  validateAssistantDispatchSettingsPatch,
  type AssistantDispatchSettings,
  type AssistantDispatchSettingsPatch,
} from './assistant-dispatch.ts'
import {
  applyAssistantNotificationSettingsPatch,
  normalizeAssistantNotificationSettings,
  validateAssistantNotificationSettingsPatch,
  type AssistantNotificationSettings,
  type AssistantNotificationSettingsPatch,
} from './assistant-notify.ts'
import type { PendingElicitationView } from './elicitation.ts'
import type { PermissionAskKind, PermissionOptionView, PermissionQuestionView } from './events.ts'
import type { PermissionTimeoutMode, QuestionTimeoutMode } from './ui.ts'

export const ASSISTANT_PANEL_ID = 'personal-assistant'
export const ASSISTANT_BINDINGS_FILE = 'assistant-bindings.json'
export const ASSISTANT_STATE_FILE = 'assistant-state.json'
export const ASSISTANT_WORKSPACE_NAME = 'assistant'
export const ASSISTANT_GENERAL_WORKSPACE_NAME = 'general'
export const ASSISTANT_GENERAL_WORKSPACE_TITLE = 'NTR 通用'
export const ASSISTANT_BINDINGS_VERSION = 1
export const ASSISTANT_STATE_VERSION = 1
export const ASSISTANT_NATIVE_HISTORY_FILE = 'assistant-native-history.json'
export const ASSISTANT_NATIVE_HISTORY_VERSION = 1
export const ASSISTANT_NATIVE_HISTORY_MAX_MESSAGES = 80
export const ASSISTANT_NATIVE_HISTORY_MAX_CHARS = 120_000
export const ASSISTANT_NATIVE_MAX_TOOL_STEPS = 8
export const ASSISTANT_MAX_FALLBACKS = 8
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

/** Execution channel for the assistant brain and per-task dispatch requests. */
export type AssistantChannel = 'acp' | 'native'

/** Native DSH model reference (`provider` must never be `'acp'`). */
export interface AssistantModelRef {
  provider: string
  model: string
}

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
  /** Assistant brain channel (`'native'` when omitted; `'acp'` only when explicitly chosen). */
  channel?: AssistantChannel
  /** Native DSH model selected when `channel === 'native'`. */
  nativeModel?: AssistantModelRef
  /** Optional reasoning effort override when `channel === 'native'`. */
  nativeEffort?: string
  /** Ordered fallback native models tried when `nativeModel` is unavailable or fails. */
  nativeFallbacks?: AssistantModelRef[]
  /** Optional explicit agent override; absent falls back to `SettingsService.resolvedDefaultAgent()`. */
  overrideAgentId?: string
  /** Optional explicit model override paired with `overrideAgentId`. */
  overrideModel?: string
  /** Optional explicit reasoning effort override paired with `overrideAgentId`. */
  overrideEffort?: string
  /** Optional custom fallback workspace id used for non-project or unspecified dispatches. */
  defaultDispatchWorkspaceId?: string
  /** When true (and no custom fallback workspace is set), ask the user instead of falling back to the built-in general workspace. */
  dispatchFallbackAskOnly?: boolean
  /** Optional role-based project-lead dispatch roster preferences. */
  dispatch?: AssistantDispatchSettings
  /** Optional durable long-term memory preferences (defaults apply when omitted). */
  memory?: AssistantMemorySettings
  /** Optional context compaction, shadow summary, and cold-wake cost preferences. */
  context?: AssistantContextSettings
  /** Optional desktop notification preferences (defaults apply when omitted). */
  notifications?: AssistantNotificationSettings
}

export type AssistantSettingsPatch = {
  sidebarPanelEnabled?: boolean
  floatingOrbEnabled?: boolean
  customName?: string | null
  logoStyle?: AssistantLogoStyle | null
  channel?: AssistantChannel | null
  nativeModel?: AssistantModelRef | null
  nativeEffort?: string | null
  nativeFallbacks?: AssistantModelRef[] | null
  overrideAgentId?: string | null
  overrideModel?: string | null
  overrideEffort?: string | null
  defaultDispatchWorkspaceId?: string | null
  dispatchFallbackAskOnly?: boolean | null
  dispatch?: AssistantDispatchSettingsPatch | null
  memory?: AssistantMemorySettingsPatch | null
  context?: AssistantContextSettingsPatch | null
  notifications?: AssistantNotificationSettingsPatch | null
}

export const DEFAULT_ASSISTANT_SETTINGS: AssistantSettings = {
  sidebarPanelEnabled: true,
  floatingOrbEnabled: false,
}

/** Resolve the assistant brain channel; omitted defaults to the host native model. */
export function resolveAssistantChannel(
  settings: Pick<AssistantSettings, 'channel'> | undefined,
): AssistantChannel {
  return settings?.channel === 'acp' ? 'acp' : 'native'
}

/** Machine-readable binding failure codes shared across host and browser. */
export type AssistantBindingErrorCode =
  | 'unconfigured'
  | 'agent_unavailable'
  | 'agent_unsupported'
  | 'model_unavailable'
  | 'effort_unavailable'
  | 'empty_prompt'
  | 'turn_in_flight'
  | 'cancelled'
  | 'image_unsupported'
  | 'persist_failed'
  | 'provider_error'

/** Public view of the assistant's own session binding (ACP or native). */
export interface AssistantBindingView {
  state: 'ready' | 'waking' | 'released' | 'unconfigured' | 'error'
  channel?: AssistantChannel
  provider?: string
  agentId?: string
  model?: string
  effort?: string | null
  cwd?: string
  updatedAt?: number
  message?: string
  /** Optional failure code for known errors so clients can localize the message. */
  code?: AssistantBindingErrorCode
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
  /** Parent DSH session id when this item is a delegated child session. */
  parentSessionId?: string
  status: AssistantSessionStatus
  statusDetail?: string
  updatedAt: number
  unread: boolean
  /**
   * True only for assistant-tracked task sessions (an active dispatched task,
   * or its settled outcome is still the current unread result). Only these
   * items may drive assistant notifications.
   */
  assistantTracked?: boolean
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
  /** Optional authenticated relative route for rendering sent image thumbnails. */
  thumbnailUrl?: string
}

/** Upload payload sent over `assistant/prompt` RPC (raw base64 without a `data:` prefix). */
export interface AssistantAttachmentInput extends AssistantAttachmentView {
  data: string
}

/** Transient progress indicator carried on a streaming assistant message. */
export type AssistantActivityKind = 'waking' | 'thinking' | 'tool'

/** One chat turn entry in the assistant's own hidden conversation view. */
export interface AssistantChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  createdAt: number
  status?: 'streaming' | 'done' | 'error' | 'cancelled'
  attachments?: AssistantAttachmentView[]
  /** Optional message kind (`'notice'` marks automated task completion updates). */
  kind?: AssistantChatMessageKind
  /** Optional bounded thinking/reasoning text streamed by the assistant. */
  reasoning?: string
  /** Optional bounded structured tool-call timeline for this turn. */
  toolCalls?: AssistantToolCallView[]
  /** Optional structured error code when `status === 'error'`. */
  errorCode?: string
  /** Optional structured error message (retained even when partial `text` exists). */
  errorMessage?: string
  /** Transient live phase while `status === 'streaming'` (never persisted). */
  activity?: AssistantActivityKind
  /** Optional short label for the active tool call (never persisted). */
  activityLabel?: string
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
  /** True when this workspace points at the plugin-managed built-in general fallback directory. */
  isGeneral?: true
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
  channel?: AssistantChannel
  /** Optional dispatch role id that produced this task (when dispatched via a role). */
  roleId?: string
  agentId: string
  agentPreset?: string
  provider?: string
  model?: string
  task: string
  /** `'dispatch'` (or omitted for legacy rows) = created by the assistant; `'external'` = existing session adopted after user approval. */
  origin?: 'dispatch' | 'external'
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
  /** Optional project-lead role id from the assistant's dispatch roster. */
  roleId?: string
  channel?: AssistantChannel
  agentId?: string
  /** Optional ACP model override (only valid when channel is `"acp"`). */
  acpModel?: string
  /** Optional ACP reasoning effort override (only valid when channel is `"acp"`). */
  acpEffort?: string
  /** Optional ACP mode override (only valid when channel is `"acp"`). */
  acpMode?: string
  agentPreset?: string
  model?: AssistantModelRef
  effort?: string
  title?: string
}

function cleanModelRef(value: unknown): AssistantModelRef | undefined {
  if (!isRecord(value)) return undefined
  const provider = cleanOptionalString(value.provider)
  const model = cleanOptionalString(value.model)
  if (provider === undefined || model === undefined || provider === 'acp') return undefined
  if (provider.length > 128 || model.length > 256) return undefined
  return { provider, model }
}

function cleanModelRefList(value: unknown): AssistantModelRef[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: AssistantModelRef[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const ref = cleanModelRef(item)
    if (ref === undefined) continue
    const key = `${ref.provider}\u0000${ref.model}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(ref)
    if (out.length >= ASSISTANT_MAX_FALLBACKS) break
  }
  return out
}

function validateModelRefValue(value: unknown, field: string): { ok: true; ref: AssistantModelRef } | { ok: false; message: string } {
  if (!isRecord(value)) return { ok: false, message: `${field} must be an object with provider and model` }
  if (typeof value.provider !== 'string' || typeof value.model !== 'string') {
    return { ok: false, message: `${field} requires string provider and model` }
  }
  const provider = value.provider.trim()
  const model = value.model.trim()
  if (provider === '' || model === '') {
    return { ok: false, message: `${field} requires non-empty provider and model` }
  }
  if (provider === 'acp') {
    return { ok: false, message: `${field} must reference a native DSH provider, not "acp"` }
  }
  if (provider.length > 128 || model.length > 256) {
    return { ok: false, message: `${field} is too long` }
  }
  return { ok: true, ref: { provider, model } }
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
  if (raw.roleId !== undefined) {
    if (typeof raw.roleId !== 'string' || raw.roleId.length > 64) {
      return { ok: false, message: 'roleId must be a string' }
    }
    const cleaned = cleanOptionalString(raw.roleId)
    if (cleaned !== undefined) {
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(cleaned)) {
        return { ok: false, message: 'roleId must be a legal role id' }
      }
      req.roleId = cleaned
    }
  }
  if (raw.channel !== undefined) {
    if (raw.channel !== 'acp' && raw.channel !== 'native') {
      return { ok: false, message: 'channel must be "acp" or "native"' }
    }
    req.channel = raw.channel
  }
  if (raw.agentId !== undefined) {
    if (typeof raw.agentId !== 'string' || raw.agentId.length > 128) {
      return { ok: false, message: 'agentId must be a string' }
    }
    const cleaned = cleanOptionalString(raw.agentId)
    if (cleaned !== undefined) req.agentId = cleaned
  }
  if (raw.agentPreset !== undefined) {
    if (typeof raw.agentPreset !== 'string' || raw.agentPreset.length > 128) {
      return { ok: false, message: 'agentPreset must be a string' }
    }
    const cleaned = cleanOptionalString(raw.agentPreset)
    if (cleaned !== undefined) {
      if (cleaned === 'acp') {
        return { ok: false, message: 'agentPreset for native dispatch must not be "acp"' }
      }
      req.agentPreset = cleaned
    }
  }
  if (raw.model !== undefined) {
    const parsedModel = validateModelRefValue(raw.model, 'model')
    if (!parsedModel.ok) return parsedModel
    req.model = parsedModel.ref
  }
  if (raw.effort !== undefined) {
    if (typeof raw.effort !== 'string' || raw.effort.length > 128) {
      return { ok: false, message: 'effort must be a string' }
    }
    const cleaned = cleanOptionalString(raw.effort)
    if (cleaned !== undefined) req.effort = cleaned
  }
  for (const key of ['acpModel', 'acpEffort', 'acpMode'] as const) {
    const value = raw[key]
    if (value === undefined) continue
    if (typeof value !== 'string' || value.length > 256) {
      return { ok: false, message: `${key} must be a string` }
    }
    const cleaned = cleanOptionalString(value)
    if (cleaned !== undefined) req[key] = cleaned
  }
  const hasAcpOnly = req.agentId !== undefined || req.acpModel !== undefined || req.acpEffort !== undefined || req.acpMode !== undefined
  const hasNativeOnly = req.agentPreset !== undefined || req.model !== undefined || req.effort !== undefined
  if (req.channel === 'acp' && hasNativeOnly) {
    return { ok: false, message: 'agentPreset, model, and effort are only valid when channel is "native"' }
  }
  if (req.channel === 'native' && hasAcpOnly) {
    return { ok: false, message: 'agentId, acpModel, acpEffort, and acpMode are only valid when channel is "acp"' }
  }
  if (req.channel === undefined && hasAcpOnly && hasNativeOnly) {
    return { ok: false, message: 'Cannot mix ACP fields (agentId/acpModel/acpEffort/acpMode) with native fields (agentPreset/model/effort)' }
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
  /** Pending user approvals for assistant messages targeting non-dispatched sessions. */
  assistantSendApprovals?: AssistantSendApprovalView[]
  /** Host workspaces available for default dispatch configuration. */
  workspaces?: AssistantWorkspaceOption[]
  /** Recent project-scoped tasks dispatched into visible DSH conversations. */
  tasks?: AssistantTaskView[]
  /** Estimated context usage, summary availability, and cold-wake state. */
  contextStatus?: AssistantContextStatusView
  /** Recent assistant activity events (bounded, newest first). */
  activityEvents?: AssistantActivityEvent[]
  /** Queued task-completion notices not yet delivered to the assistant. */
  pendingNoticeCount?: number
  /** Memory-document last-updated metadata for the activity sidebar. */
  memoryStatus?: AssistantMemoryStatusView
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
  if (raw.channel === 'acp') {
    out.channel = 'acp'
  }
  const nativeModel = cleanModelRef(raw.nativeModel)
  if (nativeModel !== undefined) out.nativeModel = nativeModel
  const nativeEffort = cleanOptionalString(raw.nativeEffort)
  if (nativeEffort !== undefined && nativeModel !== undefined) out.nativeEffort = nativeEffort
  const nativeFallbacks = cleanModelRefList(raw.nativeFallbacks)
  if (nativeFallbacks !== undefined && nativeFallbacks.length > 0) out.nativeFallbacks = nativeFallbacks
  if (overrideAgentId !== undefined) {
    out.overrideAgentId = overrideAgentId
    if (overrideModel !== undefined) out.overrideModel = overrideModel
    if (overrideEffort !== undefined) out.overrideEffort = overrideEffort
  }
  if (defaultDispatchWorkspaceId !== undefined) {
    out.defaultDispatchWorkspaceId = defaultDispatchWorkspaceId
  } else if (raw.dispatchFallbackAskOnly === true) {
    out.dispatchFallbackAskOnly = true
  }
  const dispatch = normalizeAssistantDispatchSettings(raw.dispatch)
  if (dispatch !== undefined) {
    out.dispatch = dispatch
  }
  const memory = normalizeAssistantMemorySettings(raw.memory)
  if (memory !== undefined) {
    out.memory = memory
  }
  const context = normalizeAssistantContextSettings(raw.context)
  if (context !== undefined) {
    out.context = context
  }
  const notifications = normalizeAssistantNotificationSettings(raw.notifications)
  if (notifications !== undefined) {
    out.notifications = notifications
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
  if (patch.channel !== undefined) {
    if (patch.channel === 'acp') next.channel = 'acp'
    else delete next.channel
  }

  const applyOptional = (
    key:
      | 'nativeEffort'
      | 'overrideAgentId'
      | 'overrideModel'
      | 'overrideEffort'
      | 'defaultDispatchWorkspaceId',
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

  const applyModelRef = (
    key: 'nativeModel',
    effortKey: 'nativeEffort',
    value: AssistantModelRef | null | undefined,
    effortPatch: string | null | undefined,
  ): void => {
    const prev = next[key]
    if (value !== undefined) {
      if (value === null) {
        delete next[key]
        delete next[effortKey]
        return
      }
      const cleaned = cleanModelRef(value)
      if (cleaned === undefined) {
        delete next[key]
        delete next[effortKey]
        return
      }
      next[key] = cleaned
      const changed = prev === undefined || prev.provider !== cleaned.provider || prev.model !== cleaned.model
      if (changed && effortPatch === undefined) delete next[effortKey]
    }
    if (next[key] === undefined) {
      delete next[effortKey]
    } else {
      applyOptional(effortKey, effortPatch)
    }
  }

  applyModelRef('nativeModel', 'nativeEffort', patch.nativeModel, patch.nativeEffort)
  if (patch.nativeFallbacks !== undefined) {
    if (patch.nativeFallbacks === null) {
      delete next.nativeFallbacks
    } else {
      const cleaned = cleanModelRefList(patch.nativeFallbacks) ?? []
      if (cleaned.length === 0) delete next.nativeFallbacks
      else next.nativeFallbacks = cleaned
    }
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
  if (patch.dispatchFallbackAskOnly !== undefined) {
    if (patch.dispatchFallbackAskOnly === true) {
      next.dispatchFallbackAskOnly = true
      delete next.defaultDispatchWorkspaceId
    } else {
      delete next.dispatchFallbackAskOnly
    }
  } else if (patch.defaultDispatchWorkspaceId !== undefined && next.defaultDispatchWorkspaceId !== undefined) {
    delete next.dispatchFallbackAskOnly
  }
  if (patch.dispatch !== undefined) {
    if (patch.dispatch === null) {
      delete next.dispatch
    } else {
      const mergedDispatch = applyAssistantDispatchSettingsPatch(next.dispatch, patch.dispatch)
      if (mergedDispatch === undefined) delete next.dispatch
      else next.dispatch = mergedDispatch
    }
  }
  if (patch.memory !== undefined) {
    if (patch.memory === null) {
      delete next.memory
    } else {
      const mergedMemory = applyAssistantMemorySettingsPatch(next.memory, patch.memory)
      if (mergedMemory === undefined) delete next.memory
      else next.memory = mergedMemory
    }
  }
  if (patch.context !== undefined) {
    if (patch.context === null) {
      delete next.context
    } else {
      const mergedContext = applyAssistantContextSettingsPatch(next.context, patch.context)
      if (mergedContext === undefined) delete next.context
      else next.context = mergedContext
    }
  }
  if (patch.notifications !== undefined) {
    if (patch.notifications === null) {
      delete next.notifications
    } else {
      const mergedNotifications = applyAssistantNotificationSettingsPatch(next.notifications, patch.notifications)
      if (mergedNotifications === undefined) delete next.notifications
      else next.notifications = mergedNotifications
    }
  }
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
    key:
      | 'nativeEffort'
      | 'overrideAgentId'
      | 'overrideModel'
      | 'overrideEffort'
      | 'defaultDispatchWorkspaceId',
  ): string | undefined => {
    const value = raw[key]
    if (value === undefined) return undefined
    if (value !== null && typeof value !== 'string') return `${key} must be a string or null`
    if (typeof value === 'string' && value.length > 512) return `${key} is too long`
    patch[key] = value
    return undefined
  }
  const checkChannel = (key: 'channel'): string | undefined => {
    const value = raw[key]
    if (value === undefined) return undefined
    if (value === null || value === 'acp' || value === 'native') {
      patch[key] = value
      return undefined
    }
    return `${key} must be "acp", "native", or null`
  }
  const checkModelRef = (key: 'nativeModel'): string | undefined => {
    const value = raw[key]
    if (value === undefined) return undefined
    if (value === null) {
      patch[key] = null
      return undefined
    }
    const parsed = validateModelRefValue(value, key)
    if (!parsed.ok) return parsed.message
    patch[key] = parsed.ref
    return undefined
  }
  const checkFallbacks = (): string | undefined => {
    const value = raw.nativeFallbacks
    if (value === undefined) return undefined
    if (value === null) {
      patch.nativeFallbacks = null
      return undefined
    }
    if (!Array.isArray(value)) return 'nativeFallbacks must be an array or null'
    if (value.length > ASSISTANT_MAX_FALLBACKS) {
      return `nativeFallbacks exceeds ${String(ASSISTANT_MAX_FALLBACKS)} items`
    }
    const refs: AssistantModelRef[] = []
    for (const item of value) {
      const parsed = validateModelRefValue(item, 'nativeFallbacks[]')
      if (!parsed.ok) return parsed.message
      refs.push(parsed.ref)
    }
    patch.nativeFallbacks = refs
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
  const checkDispatch = (): string | undefined => {
    if (raw.dispatch === undefined) return undefined
    const parsed = validateAssistantDispatchSettingsPatch(raw.dispatch)
    if (!parsed.ok) return parsed.message
    patch.dispatch = parsed.patch
    return undefined
  }
  const checkMemory = (): string | undefined => {
    if (raw.memory === undefined) return undefined
    const parsed = validateAssistantMemorySettingsPatch(raw.memory)
    if (!parsed.ok) return parsed.message
    patch.memory = parsed.patch
    return undefined
  }
  const checkContext = (): string | undefined => {
    if (raw.context === undefined) return undefined
    const parsed = validateAssistantContextSettingsPatch(raw.context)
    if (!parsed.ok) return parsed.message
    patch.context = parsed.patch
    return undefined
  }
  const checkNotifications = (): string | undefined => {
    if (raw.notifications === undefined) return undefined
    const parsed = validateAssistantNotificationSettingsPatch(raw.notifications)
    if (!parsed.ok) return parsed.message
    patch.notifications = parsed.patch
    return undefined
  }
  const checkAskOnly = (): string | undefined => {
    const value = raw.dispatchFallbackAskOnly
    if (value === undefined) return undefined
    if (value !== null && typeof value !== 'boolean') {
      return 'dispatchFallbackAskOnly must be a boolean or null'
    }
    patch.dispatchFallbackAskOnly = value
    return undefined
  }
  const err =
    checkBool('sidebarPanelEnabled')
    ?? checkBool('floatingOrbEnabled')
    ?? checkCustomName()
    ?? checkLogoStyle()
    ?? checkChannel('channel')
    ?? checkModelRef('nativeModel')
    ?? checkOptStr('nativeEffort')
    ?? checkFallbacks()
    ?? checkOptStr('overrideAgentId')
    ?? checkOptStr('overrideModel')
    ?? checkOptStr('overrideEffort')
    ?? checkOptStr('defaultDispatchWorkspaceId')
    ?? checkAskOnly()
    ?? checkDispatch()
    ?? checkMemory()
    ?? checkContext()
    ?? checkNotifications()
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
 * Only non-archived items explicitly marked `assistantTracked` contribute: those are the
 * assistant-dispatched task sessions. Ordinary ACP chats and native sessions keep their own
 * approvals/questions visible in the all-sessions list, but never light up the assistant badge.
 * An omitted/false flag is fail-closed (counts nothing).
 * An attention item contributes its pending request count when `pendingRequestIds` is present
 * (one for a native approval item), so the badge and the panel activity count share one unit.
 */
export function computeAssistantBadge(items: readonly AssistantSessionItem[]): AssistantBadgeSummary {
  let attention = 0
  let failedUnread = 0
  let finishedUnread = 0
  let running = 0
  for (const item of items) {
    if (item.archived || item.assistantTracked !== true) continue
    if (item.status === 'attention') {
      attention += item.pendingRequestIds !== undefined && item.pendingRequestIds.length > 0
        ? item.pendingRequestIds.length
        : 1
      continue
    }
    else if (item.status === 'running' || item.status === 'waiting') running++
    else if (item.unread && item.status === 'failed') failedUnread++
    else if (item.unread && (item.status === 'finished' || item.status === 'aborted')) finishedUnread++
  }
  if (attention > 0) return { attention, failedUnread, finishedUnread, running, tone: 'attention', count: attention }
  if (failedUnread > 0) return { attention, failedUnread, finishedUnread, running, tone: 'failed', count: failedUnread }
  if (finishedUnread > 0) return { attention, failedUnread, finishedUnread, running, tone: 'finished', count: finishedUnread }
  if (running > 0) return { attention, failedUnread, finishedUnread, running, tone: 'running', count: 0 }
  return { attention, failedUnread, finishedUnread, running, tone: 'none', count: 0 }
}
