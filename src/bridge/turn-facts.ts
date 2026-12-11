/**
 * Facts a turn reads about the session it runs in: the agent's own `_meta`
 * keys, the background-drain bookkeeping, the detached-worker liveness rule,
 * and the small pure helpers the controller and its services share.
 *
 * Extracted from `turn-stream.ts` (P5 split) so the stateful controller and the
 * background services can read the SAME rules without importing each other:
 * everything here is a pure function of its arguments (plus `Date.now()` where
 * a window is measured), never of controller state.
 */
import type { BackgroundDispatch, BridgeTuning } from './types.ts'
import type { LiveSession } from './live-session.ts'
import { activeDrain, clearNotices, hasRecentRetiredDrain, isRetiredDrain, retireDrain, reviveDrain, startDrain, stopDrain, touchDrain, type DrainDelivery } from './drain-record.ts'

/**
 * The CodeBuddy `_meta` facts this bridge reads, when the object carries them.
 *
 * CodeBuddy runs "background drains": a sub-agent completion notice starts a
 * turn the client never prompted, announced by a `session_info_update` whose
 * `_meta["codebuddy.ai/unsolicitedTurn"]` names the run. Every update of that
 * run then carries `_meta["codebuddy.ai/requestId"]`, and a `session/prompt`
 * answered instantly (with no `codebuddy.ai/conversationRequestId` on the
 * RESPONSE) had its message folded into the drain — the real answer streams
 * afterwards, under the drain's request id.
 *
 * The same run also explains a DETACHED WORKER: `_meta["codebuddy.ai/toolName"]`
 * names the `Agent` call that dispatched it, the call is re-sent with
 * `_meta["codebuddy.ai/isBackground"] = true` once the worker runs off-turn, and
 * every update the worker emits carries
 * `_meta["codebuddy.ai/parentToolCallId"]` naming that call. Those updates are
 * the worker's own turn — they belong in the transcript, not in the session's
 * assistant message. The completion of the dispatch call itself carries NO
 * `_meta` at all, so a known call's status is read from its id.
 *
 * No other agent sends these keys: an object without them yields `undefined`,
 * so every existing path is untouched. Values are only read when they have the
 * declared shape (never guessed from a message body).
 */
interface CodebuddyMeta {
  /** The run this update belongs to. */
  requestId?: string
  /** Set on the `session_info_update` that STARTS a background turn. */
  unsolicitedTurn?: { requestId: string; reason?: string }
  /** The agent's own phase heartbeat (`{ phase }`), a liveness tick. */
  agentPhase?: { phase: string }
  /** Set on a `session/prompt` RESPONSE that really queued a conversation turn. */
  conversationRequestId?: string
  /**
   * The tool a `tool_call` names, when the agent omits `title`. `Agent` (or
   * `Task`) means the call DISPATCHED a detached worker: the call stays in
   * progress while the worker runs on its own.
   */
  toolName?: string
  /**
   * Set on every update a DETACHED WORKER emits (prose, tools, its report):
   * it names the `Agent` tool call that dispatched the worker. Such an update
   * belongs to the worker's own turn, never to this session's answer.
   */
  parentToolCallId?: string
  /**
   * Set on the dispatch call RE-SENT after the worker started
   * (`codebuddy.ai/isBackground: true`): the call handed its work to a worker
   * that keeps running off-turn, which is the structural "detached" signal.
   * The first send of the same call does not carry it.
   */
  isBackground?: boolean
  /** `codebuddy.ai/isSubagent` — the same re-send declares the worker a sub-agent. */
  isSubagent?: boolean
  /**
   * `codebuddy.ai/subagentType` / `codebuddy.ai/description` /
   * `codebuddy.ai/memberName` — the worker's identity. CodeBuddy omits the
   * dispatch call's `rawInput` on its first send (repl display), so these meta
   * keys are the ONLY place the assigned role and task line can be read.
   */
  subagentType?: string
  subagentDescription?: string
  subagentName?: string
  /**
   * `_meta["codebuddy.ai"] = { mode: "history", offset }` — the agent's own
   * marker on every update it REPLAYS during `session/load` (captured on the
   * wire). A replayed dispatch is history, not live work: it must not create
   * or move a lifecycle record.
   */
  historyReplay?: boolean
}

/** Read the CodeBuddy `_meta` keys off an update or a `{ _meta }` wrapper. */
export function codebuddyMetaOf(source: unknown): CodebuddyMeta | undefined {
  if (typeof source !== 'object' || source === null) return undefined
  const row = source as Record<string, unknown>
  const rawMeta = row._meta
  if (typeof rawMeta !== 'object' || rawMeta === null) return undefined
  const meta = rawMeta as Record<string, unknown>
  const out: CodebuddyMeta = {}
  const requestId = meta['codebuddy.ai/requestId']
  if (typeof requestId === 'string' && requestId !== '') out.requestId = requestId
  const conversationRequestId = meta['codebuddy.ai/conversationRequestId']
  if (typeof conversationRequestId === 'string' && conversationRequestId !== '') {
    out.conversationRequestId = conversationRequestId
  }
  const toolName = meta['codebuddy.ai/toolName']
  if (typeof toolName === 'string' && toolName !== '') out.toolName = toolName
  const parentToolCallId = meta['codebuddy.ai/parentToolCallId']
  if (typeof parentToolCallId === 'string' && parentToolCallId !== '') out.parentToolCallId = parentToolCallId
  // Booleans, read as booleans only: a string "true" is not the declared shape
  // and guessing from it would make another agent's unrelated key look detached.
  if (meta['codebuddy.ai/isBackground'] === true) out.isBackground = true
  if (meta['codebuddy.ai/isSubagent'] === true) out.isSubagent = true
  const subagentType = meta['codebuddy.ai/subagentType']
  if (typeof subagentType === 'string' && subagentType !== '') out.subagentType = subagentType
  const subagentDescription = meta['codebuddy.ai/description']
  if (typeof subagentDescription === 'string' && subagentDescription !== '') {
    out.subagentDescription = subagentDescription
  }
  const subagentName = meta['codebuddy.ai/memberName']
  if (typeof subagentName === 'string' && subagentName !== '') out.subagentName = subagentName
  const unsolicited = meta['codebuddy.ai/unsolicitedTurn']
  if (typeof unsolicited === 'object' && unsolicited !== null) {
    const run = unsolicited as Record<string, unknown>
    if (typeof run.requestId === 'string' && run.requestId !== '') {
      out.unsolicitedTurn = {
        requestId: run.requestId,
        ...(typeof run.reason === 'string' && run.reason !== '' ? { reason: run.reason } : {}),
      }
    }
  }
  const phase = meta['codebuddy.ai/agentPhase']
  if (typeof phase === 'object' && phase !== null) {
    const tick = phase as Record<string, unknown>
    if (typeof tick.phase === 'string' && tick.phase !== '') out.agentPhase = { phase: tick.phase }
  }
  const history = meta['codebuddy.ai']
  if (typeof history === 'object' && history !== null && (history as Record<string, unknown>).mode === 'history') {
    out.historyReplay = true
  }
  return Object.keys(out).length === 0 ? undefined : out
}

/**
 * Bound on {@link LiveSession.knownToolCalls}: the ids only exist to recognise
 * a replayed card, and an id older than this many completed turns is no longer
 * plausible. Oldest evicted first.
 */
export const KNOWN_TOOL_CALL_MAX = 512

/**
 * Floor for the "recently retired" lookback the zero-output fallback uses
 * (twice `ambientQuietMs`). Only test-sized quiet windows fall below it; a
 * production window (10s) always wins. Without the floor a 250ms quiet window
 * would leave a 500ms lookback, too tight to survive a loaded CI scheduler
 * between one turn ending and the next prompt's response.
 */
export const RETIRED_AMBIENT_RECENT_MIN_MS = 1_000

/**
 * Remember a background drain this session stopped waiting on. A quiet close
 * drops the drain record (so an ordinary next turn is not held open for it),
 * but the run may revive afterwards; keeping its id lets every later update be
 * recognized as the drain's (`isRetiredAmbientId`) instead of being adopted as
 * the next turn's own. Bounded, oldest first — an id this far back names a run
 * no late update can plausibly still carry. Re-retiring an id refreshes its
 * timestamp and moves it to the end.
 *
 * `delivery` says WHO delivered the answer (see `DrainDelivery`): `'none'` =
 * nothing was delivered, `'turn'` = a user turn folded it, `'wake'` = an idle
 * wake handed it to the chat plane. Required, not defaulted: an omitted
 * argument must never silently consume, and TypeScript rejects an explicit
 * `undefined` only when there is no default to swallow it.
 */
export function retireAmbientId(session: LiveSession, requestId: string, delivery: DrainDelivery): void {
  session.drains = retireDrain(session.drains, requestId, Date.now(), delivery)
}

/** Whether this request id names a drain the session already stopped waiting on. */
export function isRetiredAmbientId(session: LiveSession, requestId: string | undefined): boolean {
  return isRetiredDrain(session.drains, requestId)
}

/**
 * Whether the session retired a drain recently enough that a prompt answered
 * with no ambient record and no conversation id may have been folded into it.
 * A quiet close is only evidence WE stopped waiting, so the next instant
 * answer is ambiguous; past this horizon the drain is treated as gone and the
 * ordinary zero-output warning applies.
 */
export function hasRecentRetiredAmbient(session: LiveSession, withinMs: number): boolean {
  return hasRecentRetiredDrain(session.drains, withinMs)
}

/**
 * Whether this update belongs to a background drain — the one the session is
 * waiting on, or one whose wait already closed (retired) but whose run can
 * still speak.
 */
export function isAmbientOwned(session: LiveSession, update: Record<string, unknown>): boolean {
  const requestId = codebuddyMetaOf(update)?.requestId
  if (requestId === undefined) return false
  return requestId === activeDrain(session.drains)?.requestId
    || isRetiredAmbientId(session, requestId)
}

/**
 * Work that OUTLIVES a closed turn: a detached worker that is alive (inside an
 * open tool call, or recently active), or a background drain that spoke within
 * the staleness window. Both must pin the process — an idle release would kill
 * the agent out from under them. The two-tier dispatch rule is
 * {@link dispatchWithinWindows}, shared verbatim with the agy subagent poll.
 */
export function hasPendingBackgroundWork(
  session: LiveSession,
  ambientStaleMs: number,
  dispatchSilenceMs: number,
  openToolCeilingMs: number,
): boolean {
  const dispatches = session.backgroundDispatches
  if (dispatches !== undefined) {
    for (const dispatch of dispatches.values()) {
      if (dispatch.terminal !== undefined) continue
      if (dispatchWithinWindows(dispatch, dispatchSilenceMs, openToolCeilingMs, Date.now())) return true
    }
  }
  // Observational subagent adapters (agy, OpenCode, …): pin within silence windows.
  const now = Date.now()
  const facts = session.subagentFacts
  if (facts !== undefined) {
    for (const map of facts.values()) {
      for (const d of map.values()) {
        if (d.terminal === undefined && dispatchWithinWindows(d, dispatchSilenceMs, openToolCeilingMs, now)) return true
      }
    }
  }
  const shells = session.backgroundShells
  if (shells !== undefined) {
    for (const startedAt of shells.values()) {
      if (now - startedAt <= dispatchSilenceMs) return true
    }
  }
  if (session.backgroundBusyAt !== undefined && now - session.backgroundBusyAt <= ambientStaleMs) return true
  const report = session.backgroundReport
  if (report !== undefined && report.requestId === undefined && !report.delivered) {
    if (report.openToolCalls.size > 0
      ? (openToolCeilingMs <= 0 || now - report.firstAt <= openToolCeilingMs)
      : (now - report.lastAt <= ambientStaleMs)) {
      return true
    }
  }
  return (activeDrain(session.drains)?.lastActivityAt ?? Number.NEGATIVE_INFINITY) >= now - ambientStaleMs
}

/**
 * When the LATEST still-open worker tool call opened, if any. The newest one
 * decides: one call may have outlived the ceiling while a sibling started
 * later and is still perfectly alive. Internal to {@link dispatchWithinWindows}
 * — the agy subagent poll's open TOOL STEPS use the same table shape through
 * that shared rule, never this helper directly.
 */
function latestOpenWorkerTool(dispatch: BackgroundDispatch): number | undefined {
  const open = dispatch.openWorkerToolCalls
  if (open === undefined || open.size === 0) return undefined
  let latest = Number.NEGATIVE_INFINITY
  for (const at of open.values()) {
    if (at > latest) latest = at
  }
  return latest
}

/**
 * The two-tier silence rule for ONE non-terminal dispatch, shared by the idle
 * clock (`hasPendingBackgroundWork`, CodeBuddy and agy maps) and the agy
 * subagent poll so the two can never drift. An OPEN worker tool call outranks
 * silence (a long build reports nothing for tens of minutes): any open call
 * inside `ceilingMs` proves life (`0` = no ceiling); past it plain recency
 * decides — without some bound a never-reporting worker pins the process forever.
 */
export function dispatchWithinWindows(dispatch: BackgroundDispatch, silenceMs: number, ceilingMs: number, now: number): boolean {
  const openSince = latestOpenWorkerTool(dispatch)
  if (openSince !== undefined && (ceilingMs <= 0 || now - openSince <= ceilingMs)) return true
  return now - dispatch.lastActivityAt <= silenceMs
}

/**
 * The idle clock's two-tier silence windows derived from ONE tuning object:
 * the tool tier when set (`0` falls back to the plain tier) plus the open-tool
 * ceiling. `AgentBridge` and the agy poll wiring both read this so the key
 * selection can never drift between the idle clock and the poll.
 */
export function silenceWindowsOf(tuning: Required<BridgeTuning>): { silenceMs: number; openToolCeilingMs: number } {
  return {
    silenceMs: tuning.backgroundTaskToolMs > 0 ? tuning.backgroundTaskToolMs : tuning.backgroundTaskMaxMs,
    openToolCeilingMs: tuning.backgroundOpenToolCeilingMs,
  }
}

/**
 * The retired drain spoke again (an update or a re-announcement carried its
 * id): it is alive, not retired, so the next prompt folded into it is
 * recognised as steered and its text can reach the user's turn. Only while the
 * id stays retired does its text remain transcript-only.
 */
export function reviveAmbientId(session: LiveSession, requestId: string): void {
  reviveDrain(session.drains, requestId)
}

/** Retire a stale drain, then forget its record and notice de-dupe. */
export function expireAmbientDrain(session: LiveSession): void {
  const stale = activeDrain(session.drains)
  if (stale === undefined) return
  retireAmbientId(session, stale.requestId, 'none')
  stopDrain(session.drains, stale.requestId)
  if (session.drains !== undefined) session.drains = clearNotices(session.drains)
}

/**
 * Forget every background-drain trace a session carried. Called at each
 * lifecycle boundary (close / release / resume / force reset): a fresh
 * agent-side state neither inherits a stale drain nor the ids of drains that
 * belonged to the old one.
 *
 * The transient rate-limit refusal goes the same way: the next process either
 * answers normally (clearing it on its own) or refuses again with its own
 * detail, and a quota recorded against the OLD process must not outlive it.
 */
export function clearAmbientState(session: LiveSession): void {
  if (session.backgroundReport?.timer !== undefined) clearTimeout(session.backgroundReport.timer)
  session.backgroundReport = undefined
  session.backgroundShells?.clear()
  session.backgroundBusyAt = undefined
  session.drains = undefined
  session.quotaRefusal = undefined
  // Same for the auth refusal: it described the OLD process's credential
  // state, and the resumed process starts from a clean record.
  session.authRefusal = undefined
  // The Antigravity late-output state is transient too: a replay record only
  // speaks for the prompt that delivered it, and a watch must not outlive the
  // session it observes (the transcript writer is the agent process). The
  // subagent transcript poll stops on the same boundary for the same reason.
  session.lateEcho = undefined
  session.pendingLateEcho = undefined
  session.turnToolCalls?.clear()
  session.knownToolCalls?.clear()
  const stopLateWatch = session.stopLateWatch
  session.stopLateWatch = undefined
  stopLateWatch?.()
  const stops = [...(session.stopFactPolls?.values() ?? [])]
  session.stopFactPolls?.clear()
  for (const stop of stops) stop()
}

/**
 * The closing line of a turn the agent deferred to its OWN background run: the
 * answer exists, but in the ACP transcript view rather than in this bubble.
 * Shared by the ambient wait and the detached-worker hold, so both say the
 * same thing in the same words.
 */
export function backgroundDeferralLine(agentId: string): string {
  return `\n[dsh-ntr] agent "${agentId}" deferred this turn to a background task run; its output is in the ACP transcript view. Send again after the background run finishes.\n`
}

/**
 * Human-facing name of the tool an ask is about, for the chat line and the
 * timeout notice.
 *
 * The ACP `toolCall.title` is the declared field, but it is OPTIONAL and real
 * agents omit it: codebuddy puts the name in `_meta["codebuddy.ai/toolName"]`
 * (observed live — without the fallback the notice reads `for "tool call"`,
 * which tells the human nothing about what they missed). So read `title` first,
 * then any `_meta` key whose last segment is `toolName`, then the standard
 * `kind`, and only then give up with the generic phrase. Nothing is invented:
 * every step reads a key the agent itself declared.
 */
export function permissionToolName(toolCall: unknown): string {
  const row = (typeof toolCall === 'object' && toolCall !== null ? toolCall : {}) as Record<string, unknown>
  if (typeof row.title === 'string' && row.title !== '') return row.title
  const meta = (typeof row._meta === 'object' && row._meta !== null ? row._meta : {}) as Record<string, unknown>
  for (const [key, value] of Object.entries(meta)) {
    const segment = key.split('/').at(-1) ?? key
    if (segment.toLowerCase() === 'toolname' && typeof value === 'string' && value !== '') return value
  }
  if (typeof row.kind === 'string' && row.kind !== '') return row.kind
  return 'tool call'
}

/** Chunk text shared by the controller's fold (string / object / array forms). */
export function chunkTextOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const item of content) {
      if (typeof item === 'string') parts.push(item)
      else if (typeof item === 'object' && item !== null) {
        const row = item as Record<string, unknown>
        if (typeof row.text === 'string') parts.push(row.text)
        else parts.push(JSON.stringify(item))
      }
    }
    return parts.join('')
  }
  if (typeof content === 'object' && content !== null) {
    const row = content as Record<string, unknown>
    if (typeof row.text === 'string') return row.text
    if (row.type === 'text' || row.type === undefined) return JSON.stringify(content)
  }
  return ''
}
