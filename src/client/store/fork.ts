/**
 * The NTR branch button state machine: its seven rendering states and the click
 * outcome. Pure. Split out of `src/client/store.ts` (split plan P3a), which
 * re-exports it unchanged.
 */

import type { ChatSessionView } from "../../protocol.ts"

/** The branch button's states: native tail, three portable variants, and four closed gates. */
export type ChatForkState =
  | 'ready'
  | 'readyHistory'
  | 'readyUnsupported'
  | 'readyReleased'
  | 'busy'
  | 'notTail'
  | 'hostUnavailable'

/**
 * The branch click's outcome: the child DSH session id on success, or one
 * actionable failure line (also flashed into the notice banner — the line is
 * the conversation's local copy of the same failure).
 */
export type ChatForkOutcome = { childId: string } | { failure: string }

/** Whether `state` allows clicking through to a branch (native or portable). */
export function isForkStateReady(state: ChatForkState): boolean {
  return state === 'ready'
    || state === 'readyHistory'
    || state === 'readyUnsupported'
    || state === 'readyReleased'
}

/** DOM / cut-point facts the branch button reads around its turn tail. */
export interface ForkTailContext {
  isTail: boolean
  hostBranchUnavailable?: boolean
  hasAtSeq?: boolean
}

/**
 * The branch button's state for one conversation, in precedence order:
 * missing host fork face > running turn > host's own `data-unavailable` veto >
 * tail (native fork when supported, else portable released/unsupported handoff)
 * > earlier turn (`hasAtSeq` → portable history handoff, else fail closed).
 *
 * Plain `boolean` for `tailOrContext` is accepted for older callers and read as
 * `{ isTail, hostBranchUnavailable: false, hasAtSeq: false }`.
 */
export function forkStateOf(
  row: ChatSessionView | undefined,
  hostFork: boolean,
  tailOrContext: boolean | ForkTailContext,
  liveRunning?: boolean,
): ChatForkState {
  if (!hostFork) return 'hostUnavailable'
  if (liveRunning === true || row?.fork?.reason === 'busy') return 'busy'
  const ctx: ForkTailContext = typeof tailOrContext === 'boolean'
    ? { isTail: tailOrContext, hostBranchUnavailable: false, hasAtSeq: false }
    : tailOrContext
  if (ctx.hostBranchUnavailable === true) return 'notTail'
  if (ctx.isTail) {
    if (row?.fork?.reason === 'unsupported') return 'readyUnsupported'
    if (row === undefined || row.released === true || row.fork?.reason === 'released') return 'readyReleased'
    if (row.fork?.supported === true) return 'ready'
    return 'readyUnsupported'
  }
  if (ctx.hasAtSeq === true) return 'readyHistory'
  return 'notTail'
}
