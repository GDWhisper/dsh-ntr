/**
 * Pure contract and helpers for the personal assistant's activity sidebar:
 * bounded activity-event log, task ordering, task notice/follow-up state, and
 * memory status projection.
 *
 * Pure module: types, constants, and side-effect-free helpers only — no Node
 * APIs, no browser globals, no ACP SDK runtime values.
 */
import type {
  AssistantChatMessage,
  AssistantTaskStatus,
  AssistantTaskView,
} from './assistant.ts'

export const ASSISTANT_ACTIVITY_EVENTS_MAX = 60
export const ASSISTANT_ACTIVITY_DETAIL_MAX_CHARS = 240
export const ASSISTANT_ACTIVITY_TITLE_MAX_CHARS = 200
/** Largest valid `Date` timestamp (ms); keeps formatted clocks finite. */
const MAX_ACTIVITY_TIMESTAMP = 8_640_000_000_000_000
/** Max delay between a task settling and its completion notice being recorded. */
const TASK_NOTICE_WINDOW_MS = 60_000

export type AssistantActivityEventKind =
  | 'task-dispatched'
  | 'task-followup'
  | 'task-attention'
  | 'task-settled'
  | 'task-notice'
  | 'summary-updated'
  | 'memory-updated'

/** One entry in the assistant's bounded activity timeline (newest first). */
export interface AssistantActivityEvent {
  id: string
  kind: AssistantActivityEventKind
  at: number
  taskId?: string
  sessionId?: string
  title?: string
  workspaceTitle?: string
  agentId?: string
  status?: AssistantTaskStatus
  detail?: string
  /** Turns folded by an automatic compaction (`summary-updated`). */
  turns?: number
  /** Memory scope written (`memory-updated`). */
  scope?: 'global' | 'project'
}

export type AssistantActivityEventInput = Omit<AssistantActivityEvent, 'id'> & { id?: string }

export interface AssistantMemoryProjectStatus {
  workspaceId: string
  workspaceTitle?: string
  updatedAt?: number
}

/** Memory-document timestamps shown by the activity sidebar. */
export interface AssistantMemoryStatusView {
  enabled: boolean
  globalUpdatedAt?: number
  projects?: AssistantMemoryProjectStatus[]
}

/** Minimal source shape accepted when projecting `AssistantMemoryStatusView`. */
export interface AssistantMemoryStatusSource {
  globalUpdatedAt?: number
  projects: readonly { workspaceId: string; updatedAt?: number }[]
}

/** Notice/follow-up state of one settled task as seen in the assistant conversation. */
export type AssistantTaskNoticeState = 'none' | 'notified' | 'replied'

const EVENT_KINDS: ReadonlySet<string> = new Set<AssistantActivityEventKind>([
  'task-dispatched',
  'task-followup',
  'task-attention',
  'task-settled',
  'task-notice',
  'summary-updated',
  'memory-updated',
])

const TASK_STATUSES: ReadonlySet<string> = new Set<AssistantTaskStatus>([
  'running',
  'finished',
  'failed',
  'aborted',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNonNeg(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isActivityTimestamp(value: unknown): value is number {
  return isFiniteNonNeg(value) && value <= MAX_ACTIVITY_TIMESTAMP
}

function boundedText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  if (trimmed.length <= max) return trimmed
  let cut = trimmed.slice(0, max - 1)
  // Never leave a dangling high surrogate when the cut lands inside a pair.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1)
  return `${cut}…`
}

/** Validate and bound one untrusted persisted activity event. */
export function normalizeAssistantActivityEvent(raw: unknown): AssistantActivityEvent | undefined {
  if (!isRecord(raw)) return undefined
  const { id, kind, at } = raw
  if (typeof id !== 'string' || id.trim() === '' || id.length > 512) return undefined
  if (typeof kind !== 'string' || !EVENT_KINDS.has(kind)) return undefined
  if (!isActivityTimestamp(at)) return undefined
  const taskId = boundedText(raw.taskId, 256)
  const sessionId = boundedText(raw.sessionId, 512)
  const title = boundedText(raw.title, ASSISTANT_ACTIVITY_TITLE_MAX_CHARS)
  const workspaceTitle = boundedText(raw.workspaceTitle, ASSISTANT_ACTIVITY_TITLE_MAX_CHARS)
  const agentId = boundedText(raw.agentId, 160)
  const detail = boundedText(raw.detail, ASSISTANT_ACTIVITY_DETAIL_MAX_CHARS)
  const status = typeof raw.status === 'string' && TASK_STATUSES.has(raw.status)
    ? (raw.status as AssistantTaskStatus)
    : undefined
  const turns = isFiniteNonNeg(raw.turns) ? Math.floor(raw.turns) : undefined
  const scope = raw.scope === 'global' || raw.scope === 'project' ? raw.scope : undefined
  return {
    id: id.trim(),
    kind: kind as AssistantActivityEventKind,
    at,
    ...(taskId === undefined ? {} : { taskId }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(title === undefined ? {} : { title }),
    ...(workspaceTitle === undefined ? {} : { workspaceTitle }),
    ...(agentId === undefined ? {} : { agentId }),
    ...(status === undefined ? {} : { status }),
    ...(detail === undefined ? {} : { detail }),
    ...(turns === undefined ? {} : { turns }),
    ...(scope === undefined ? {} : { scope }),
  }
}

/** Normalize a persisted activity log: drop invalid rows, dedupe ids, newest first, bounded. */
export function normalizeAssistantActivityEvents(
  raw: unknown,
  max: number = ASSISTANT_ACTIVITY_EVENTS_MAX,
): AssistantActivityEvent[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: AssistantActivityEvent[] = []
  for (const entry of raw) {
    const event = normalizeAssistantActivityEvent(entry)
    if (event === undefined || seen.has(event.id)) continue
    seen.add(event.id)
    out.push(event)
  }
  out.sort((a, b) => b.at - a.at)
  return out.slice(0, Math.max(0, max))
}

/** Append one event to a bounded newest-first log; a duplicate id replaces the old row. */
export function appendAssistantActivityEvent(
  events: readonly AssistantActivityEvent[],
  input: AssistantActivityEventInput,
  max: number = ASSISTANT_ACTIVITY_EVENTS_MAX,
): AssistantActivityEvent[] {
  const at = isFiniteNonNeg(input.at) ? input.at : 0
  const boundedAt = at <= MAX_ACTIVITY_TIMESTAMP ? at : 0
  let id = typeof input.id === 'string' && input.id.trim() !== '' ? input.id.trim() : undefined
  if (id === undefined) {
    let suffix = 0
    do {
      id = `evt-${input.kind}-${String(boundedAt)}-${String(events.length)}${suffix === 0 ? '' : `-${String(suffix)}`}`
      suffix += 1
    } while (events.some(entry => entry.id === id))
  }
  const event = normalizeAssistantActivityEvent({ ...input, id, at: boundedAt })
  if (event === undefined) return [...events]
  const rest = events.filter(entry => entry.id !== event.id)
  const next = [event, ...rest]
  next.sort((a, b) => b.at - a.at)
  return next.slice(0, Math.max(0, max))
}

/** Order task cards for the activity sidebar: running first, then most recently updated. */
export function sortAssistantTasks<
  T extends Pick<AssistantTaskView, 'id' | 'status' | 'updatedAt' | 'createdAt'>,
>(tasks: readonly T[]): T[] {
  const rank = (task: T): number => (task.status === 'running' ? 0 : 1)
  return [...tasks].sort((a, b) =>
    rank(a) - rank(b)
    || b.updatedAt - a.updatedAt
    || b.createdAt - a.createdAt
    || a.id.localeCompare(b.id))
}

/** Whether a notice message text names this task (`项目任务「title」（workspace）…`). */
export function taskNoticeTextMatches(
  task: Pick<AssistantTaskView, 'title' | 'workspaceTitle'>,
  text: string,
): boolean {
  if (task.title === '') return false
  if (!text.includes(`「${task.title}」`)) return false
  return task.workspaceTitle === '' || text.includes(`（${task.workspaceTitle}）`)
}

/**
 * Derive how far a settled task's completion notice has traveled: no notice
 * message yet (`none`), notice recorded and awaiting the assistant (`notified`),
 * or an assistant reply exists after the notice (`replied`).
 */
export function assistantTaskNoticeState(
  task: Pick<AssistantTaskView, 'title' | 'workspaceTitle' | 'status' | 'finishedAt' | 'updatedAt'>,
  messages: readonly AssistantChatMessage[] | undefined,
): AssistantTaskNoticeState {
  if (task.status === 'running' || messages === undefined || messages.length === 0) return 'none'
  const since = task.finishedAt ?? task.updatedAt
  let noticeAt: number | undefined
  for (const msg of messages) {
    if (msg.kind !== 'notice') continue
    if (msg.createdAt < since) continue
    if (msg.createdAt - since > TASK_NOTICE_WINDOW_MS) continue
    if (!taskNoticeTextMatches(task, msg.text)) continue
    if (noticeAt === undefined || msg.createdAt > noticeAt) noticeAt = msg.createdAt
  }
  if (noticeAt === undefined) return 'none'
  for (const msg of messages) {
    if (msg.role !== 'assistant' || msg.kind === 'notice') continue
    if (msg.createdAt >= noticeAt) return 'replied'
  }
  return 'notified'
}

/** Project memory-store metadata into the snapshot view for the activity sidebar. */
export function buildAssistantMemoryStatus(
  source: AssistantMemoryStatusSource,
  enabled: boolean,
  workspaceTitles?: ReadonlyMap<string, string>,
): AssistantMemoryStatusView {
  const projects: AssistantMemoryProjectStatus[] = []
  for (const entry of source.projects) {
    if (typeof entry.workspaceId !== 'string' || entry.workspaceId === '') continue
    const title = workspaceTitles?.get(entry.workspaceId)
    projects.push({
      workspaceId: entry.workspaceId,
      ...(title === undefined || title === '' ? {} : { workspaceTitle: title }),
      ...(isFiniteNonNeg(entry.updatedAt) ? { updatedAt: entry.updatedAt } : {}),
    })
  }
  projects.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.workspaceId.localeCompare(b.workspaceId))
  return {
    enabled,
    ...(isFiniteNonNeg(source.globalUpdatedAt) ? { globalUpdatedAt: source.globalUpdatedAt } : {}),
    ...(projects.length === 0 ? {} : { projects }),
  }
}
