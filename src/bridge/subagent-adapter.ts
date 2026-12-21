/**
 * Observational subagent fact-source adapter contract and shared helpers
 * (see AGENTS/subagent-adapters.md §3–4).
 *
 * Extracted on the 3rd-family trigger (CodeBuddy + Antigravity + OpenCode):
 * observational adapters (agy, OpenCode) emit no CodeBuddy `_meta` and must
 * NOT be pulled into CodeBuddy's turn-coupled hold / ambient drain semantics.
 * Instead they share:
 * - per-adapter dispatch maps on {@link LiveSession.subagentFacts}
 * - per-adapter poll stop hooks on {@link LiveSession.stopFactPolls}
 * - a five-verb interface: `label`, `recognize`, `observe`, `activeWork`, `detail`
 * - shared terminalization (`terminalizeFactDispatches`) and teardown wiring
 */
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import type { AcpAgentDef, SubagentDetailResult, SubagentRecord } from '../protocol.ts'
import { dispatchRecord } from './dispatch-shape.ts'
import type { LiveSession } from './live-session.ts'
import type { BackgroundDispatch } from './types.ts'

/** Normalized identity extracted from a dispatch tool-call frame. */
export interface SubagentFactLabel {
  label: string
  identified: boolean
  type?: string
}

/** Host capabilities handed to an observational adapter by `SubagentService`. */
export interface SubagentAdapterContext {
  /** Record rows; announce / persist ONLY on state transitions (creation included). */
  noteRecords(records: readonly SubagentRecord[], options: { announce: boolean; persist: boolean }): void
  /** Hand one child to the host catalog; `false` leaves it unclaimed for retry. */
  reportCatalog(session: LiveSession, childId: string, label: string): boolean
  /** Broadcast a failure / diagnostic notice for the session's agent. */
  broadcastNotice(session: LiveSession, level: 'info' | 'error', text: string): void
  /**
   * A persisted lifecycle record for one child conversation (host restart, or
   * an in-memory dispatch row evicted by the cap). Lets an adapter rebuild its
   * dispatch when a later `send_message` re-opens the child. Absent when no
   * record is available (old host seam / tests).
   */
  recordForChild?(dshSessionId: string, childConversationId: string): SubagentRecord | undefined
}

/**
 * Five-verb observational subagent fact-source interface (AGENTS/subagent-adapters.md §4).
 *
 * Each adapter owns its own wire recognizer, background poll/observer (if any),
 * idle-clock contribution, on-demand detail reader, and label formatter.
 */
export interface SubagentFactAdapter {
  readonly id: string
  /** Whether this adapter observes sessions launched by `def`. */
  matchesAgent(def: AcpAgentDef): boolean
  /** Verb 5: derive display label + identity readiness from a dispatch frame. */
  label(update: Record<string, unknown>): SubagentFactLabel | undefined
  /** Verb 1: fold one `session/update` frame into the session's fact map. */
  recognize(session: LiveSession, update: SessionUpdate, ctx: SubagentAdapterContext): void
  /** Verb 2: start/refresh background observation for a live dispatch (idempotent). */
  observe(session: LiveSession, dispatch: BackgroundDispatch, ctx: SubagentAdapterContext): void
  /** Verb 3: whether any non-terminal dispatch still counts as active work. */
  activeWork(
    session: LiveSession,
    silenceMs: number,
    openToolCeilingMs: number,
    now: number,
    withinWindows: (dispatch: BackgroundDispatch, silenceMs: number, ceilingMs: number, now: number) => boolean,
  ): boolean
  /** Verb 4: on-demand detail read for `record` / `toolCallId`, or `undefined` if unhandled. */
  detail(
    sessions: readonly LiveSession[],
    record: SubagentRecord | undefined,
    toolCallId: string,
  ): SubagentDetailResult | undefined
  /** Terminalize unfinished dispatches of this adapter on teardown / cancel. */
  terminalize(
    session: LiveSession,
    status: 'completed' | 'failed' | 'cancelled' | 'unknown',
    onlyIds?: ReadonlySet<string>,
  ): SubagentRecord[]
  /** Prune background watchers after a terminalize batch. */
  prune?(session: LiveSession): void
  /** Stop background observation outright when a session is torn down. */
  disarm?(session: LiveSession): void
  /** Active background watch count (observability for tests/diagnostics). */
  armedCount?(): number
}

/** Read (or lazily create) the dispatch map owned by `adapterId` on `session`. */
export function factDispatchesOf(
  session: LiveSession,
  adapterId: string,
  create = false,
): Map<string, BackgroundDispatch> | undefined {
  let map = session.subagentFacts?.get(adapterId)
  if (map === undefined && create) {
    const facts = session.subagentFacts ??= new Map<string, Map<string, BackgroundDispatch>>()
    map = new Map<string, BackgroundDispatch>()
    facts.set(adapterId, map)
  }
  return map
}

/** Register a per-adapter poll disarm callback on `session`. */
export function registerFactStop(session: LiveSession, adapterId: string, stop: () => void): void {
  const stops = session.stopFactPolls ??= new Map<string, () => void>()
  stops.set(adapterId, stop)
}

/** Remove `stop` from `session.stopFactPolls` only when it is still the registered callback. */
export function clearFactStop(session: LiveSession, adapterId: string, stop?: () => void): void {
  const stops = session.stopFactPolls
  if (stops === undefined) return
  if (stop === undefined || stops.get(adapterId) === stop) stops.delete(adapterId)
}

/** Shared terminalization for observational dispatch maps (agy, OpenCode, etc.). */
export function terminalizeFactDispatches(
  dispatches: Map<string, BackgroundDispatch> | undefined,
  dshSessionId: string | undefined,
  status: 'completed' | 'failed' | 'cancelled' | 'unknown',
  onlyIds?: ReadonlySet<string>,
): SubagentRecord[] {
  if (dispatches === undefined) return []
  const now = Date.now()
  const records: SubagentRecord[] = []
  for (const dispatch of dispatches.values()) {
    if (onlyIds !== undefined && !onlyIds.has(dispatch.toolCallId)) continue
    if (dispatch.terminal !== undefined) continue
    dispatch.terminal = status
    dispatch.endedAt = now
    dispatch.reportedStatus = status
    if (dshSessionId !== undefined) records.push(dispatchRecord(dispatch, dshSessionId))
  }
  return records
}

/** Shared active-work check over one observational adapter's dispatch map. */
export function hasPendingFactDispatches(
  session: LiveSession,
  adapterId: string,
  silenceMs: number,
  openToolCeilingMs: number,
  now: number,
  withinWindows: (dispatch: BackgroundDispatch, silenceMs: number, ceilingMs: number, now: number) => boolean,
): boolean {
  const dispatches = factDispatchesOf(session, adapterId)
  if (dispatches === undefined) return false
  for (const dispatch of dispatches.values()) {
    if (dispatch.terminal !== undefined) continue
    if (withinWindows(dispatch, silenceMs, openToolCeilingMs, now)) return true
  }
  return false
}
