/**
 * Pure plan / todo normalization shared by the bridge and the browser store.
 *
 * Covers standard ACP `sessionUpdate: 'plan'` entries as well as plan-bearing
 * tool calls from agents that emit step lists as `tool_call` / `tool_call_update`
 * (notably Antigravity's `update_steps` and TodoWrite / update_plan shapes).
 */

export type AcpPlanStatus = 'pending' | 'in_progress' | 'completed'

export type AcpPlanRawStatus = 'skipped' | 'failed'

export interface AcpPlanEntry {
  content: string
  status: AcpPlanStatus
  priority?: string
  /** Preserved agent status when mapped from non-standard values (`skipped` / `failed`). */
  rawStatus?: AcpPlanRawStatus
}

const PLAN_TOOL_NAMES: ReadonlySet<string> = new Set([
  'update_steps',
  'run_update_steps',
  'todowrite',
  'todo_write',
  'write_todos',
  'update_plan',
])

const INPUT_JSON_MAX = 65_536

function normalizeToolKey(name: string): string {
  return name.trim().replace(/[.\s-]+/g, '_').toLowerCase()
}

/** Whether a tool name or fallback title names a plan-updating tool call. */
export function isPlanToolName(name: string | undefined): boolean {
  if (typeof name !== 'string' || name.trim() === '') return false
  return PLAN_TOOL_NAMES.has(normalizeToolKey(name))
}

/**
 * Map an agent-reported step status (`pending`, `in_progress`, `inProgress`,
 * `completed`, `done`, `skipped`, `failed`) into the canonical ACP plan status.
 */
export function normalizePlanStatus(raw: unknown): { status: AcpPlanStatus; rawStatus?: AcpPlanRawStatus } {
  if (typeof raw !== 'string') return { status: 'pending' }
  switch (raw.trim()) {
    case 'completed':
    case 'done':
      return { status: 'completed' }
    case 'in_progress':
    case 'inProgress':
      return { status: 'in_progress' }
    case 'skipped':
      return { status: 'completed', rawStatus: 'skipped' }
    case 'failed':
      return { status: 'pending', rawStatus: 'failed' }
    case 'pending':
    default:
      return { status: 'pending' }
  }
}

function readEntryText(row: Record<string, unknown>): string | undefined {
  for (const key of ['content', 'title', 'text', 'step', 'activeForm'] as const) {
    const value = row[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return undefined
}

/** Normalize an array of ACP `plan` entries or tool-call step objects. */
export function normalizePlanEntries(raw: unknown): AcpPlanEntry[] {
  if (!Array.isArray(raw)) return []
  const out: AcpPlanEntry[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const row = item as Record<string, unknown>
    const content = readEntryText(row)
    if (content === undefined) continue
    const mapped = normalizePlanStatus(row.status)
    const priority = typeof row.priority === 'string' && row.priority.trim() !== '' ? row.priority.trim() : undefined
    out.push({
      content,
      status: mapped.status,
      ...(priority === undefined ? {} : { priority }),
      ...(mapped.rawStatus === undefined ? {} : { rawStatus: mapped.rawStatus }),
    })
  }
  return out
}

/** Read an explicit tool identifier (`name`, `_meta.*toolName`, or `tool`), excluding display `title`. */
function explicitPlanToolName(update: Record<string, unknown>): string | undefined {
  if (typeof update.name === 'string' && update.name.trim() !== '') return update.name.trim()
  if (typeof update.tool === 'string' && update.tool.trim() !== '') return update.tool.trim()
  const meta = update._meta
  if (typeof meta === 'object' && meta !== null && !Array.isArray(meta)) {
    for (const [key, value] of Object.entries(meta as Record<string, unknown>)) {
      if ((key.endsWith('toolName') || key.endsWith('tool_name')) && typeof value === 'string' && value.trim() !== '') {
        return value.trim()
      }
    }
  }
  return undefined
}

/** Resolve the tool name of a `tool_call` / `tool_call_update` frame (`name` / `_meta` first, else `title`). */
export function planToolNameOf(update: Record<string, unknown>): string | undefined {
  const explicit = explicitPlanToolName(update)
  if (explicit !== undefined) return explicit
  return typeof update.title === 'string' && update.title.trim() !== '' ? update.title.trim() : undefined
}

function planInputObject(update: Record<string, unknown>): Record<string, unknown> | undefined {
  for (const key of ['rawInput', 'arguments', 'input'] as const) {
    const raw = update[key]
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
      return raw as Record<string, unknown>
    }
    if (typeof raw === 'string' && raw.length > 0 && raw.length <= INPUT_JSON_MAX) {
      try {
        const parsed: unknown = JSON.parse(raw)
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>
        }
      } catch {
        // Ignore unparseable or partial JSON strings.
      }
    }
  }
  return undefined
}

/**
 * Inspect a `tool_call` / `tool_call_update` frame and normalize any disclosed
 * step/todo list (`update_steps`, `TodoWrite`, `todo_write`, `write_todos`,
 * `update_plan`). Returns `undefined` when the frame is not a plan tool call,
 * `{ recognized: true }` when the call is known but carries no list yet (e.g. a
 * status-only completion update), or `{ recognized: true, entries }`.
 */
export function extractPlanFromToolUpdate(
  update: Record<string, unknown>,
  knownPlanCall = false,
): { recognized: boolean; entries?: AcpPlanEntry[] } | undefined {
  const explicit = explicitPlanToolName(update)
  const title = typeof update.title === 'string' && update.title.trim() !== '' ? update.title.trim() : undefined
  const recognized = knownPlanCall
    || (explicit !== undefined ? isPlanToolName(explicit) : isPlanToolName(title))
  if (!recognized) return undefined

  const input = planInputObject(update)
  if (input === undefined) return { recognized: true }
  const rawList = Array.isArray(input.steps)
    ? input.steps
    : Array.isArray(input.todos)
      ? input.todos
      : Array.isArray(input.plan)
        ? input.plan
        : undefined
  if (rawList === undefined) return { recognized: true }
  return { recognized: true, entries: normalizePlanEntries(rawList) }
}
