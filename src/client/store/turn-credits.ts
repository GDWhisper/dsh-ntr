/**
 * Browser-side correlation of agent-reported turn credits with the host's
 * turn-tail row.
 *
 * The host's `conversation.chat.assistant-actions` slot hands components only
 * `messageId` (DSH's own id), while CodeBuddy's `usage_update` names its own
 * `requestId` / `messageId`. There is no cross-namespace key, so the bridge
 * broadcasts one `turn/credits` fact per completed chat turn and this module
 * pairs it, in order and within a bounded time window, with the host's
 * `turn-tail.seq` read from `uiConversation`. `turnCredits` is keyed by chat
 * session + tail seq so two conversations never collide.
 */

import type { AcpEvent } from '../../protocol.ts'
import type { UiState } from './state.ts'

export interface TurnCreditsReading {
  credits: number
  freeCredits: number
}

export interface PendingTurnCredit {
  dshSessionId: string
  turnId: string
  credits: number
  freeCredits?: number
  at: number
}

export interface TurnTailFact {
  seq: number
  time?: number
}

/** Bounded pending queue so a host without turn-tails cannot grow it forever. */
export const PENDING_TURN_CREDITS_MAX = 40
/** A credit fact older than this has no turn-tail to pair with. */
export const PENDING_TURN_CREDIT_STALE_MS = 5 * 60_000
/** Bridge `turn/credits` arrives shortly after the host's `turn/end` event. */
export const TURN_CREDIT_MATCH_MAX_MS = 60_000
/** Small tolerance for clock skew (host event vs bridge broadcast). */
export const TURN_CREDIT_MATCH_MIN_MS = -2_000

export function turnCreditKey(dshSessionId: string, seq: number): string {
  return `${dshSessionId}#${String(seq)}`
}

/** Structural view of the host's `uiConversation` turns iterator. */
export function turnsFromSnapshot(snapshot: unknown): unknown[] {
  if (snapshot === null || typeof snapshot !== 'object') return []
  const record = snapshot as { timeline?: { turns?: unknown }; turns?: unknown }
  const turns = record.timeline?.turns ?? record.turns
  if (turns === null || typeof turns !== 'object') return []
  const mapLike = turns as { values?: unknown }
  if (typeof mapLike.values === 'function') {
    return Array.from((turns as { values(): Iterable<unknown> }).values())
  }
  if (Array.isArray(turns)) return turns
  if (Symbol.iterator in turns) return Array.from(turns as Iterable<unknown>)
  return []
}

/** Ordered `turn-tail` facts (only turns that render `assistant-actions`). */
export function turnTailSeqsOf(uiConversation: unknown | (() => unknown), dshSessionId: string): TurnTailFact[] {
  try {
    const resolved = typeof uiConversation === 'function' ? uiConversation() : uiConversation
    const conv = resolved as {
      binding?: (id: string) => { target?: (t: string) => { getSnapshot?: () => unknown } | undefined } | undefined
    } | null | undefined
    if (typeof conv?.binding !== 'function') return []
    const snapshot = conv.binding(dshSessionId)?.target?.('chat')?.getSnapshot?.()
    const tails: TurnTailFact[] = []
    for (const item of turnsFromSnapshot(snapshot)) {
      if (item === null || typeof item !== 'object') continue
      const turn = item as {
        data?: { get?: (key: string) => unknown }
        end?: { seq?: unknown }
      }
      if (typeof turn.data?.get !== 'function') continue
      const tail = turn.data.get('turn-tail') as {
        seq?: unknown
        time?: unknown
        closing?: { finalNode?: { messageId?: unknown } | null } | null
      } | undefined
      if (tail === null || typeof tail !== 'object') continue
      if (typeof tail.closing?.finalNode?.messageId !== 'string') continue
      const seq = tail.seq ?? turn.end?.seq
      if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) continue
      tails.push({
        seq,
        ...(typeof tail.time === 'number' && Number.isFinite(tail.time) ? { time: tail.time } : {}),
      })
    }
    return tails
  } catch {
    return []
  }
}

/**
 * Fold one optional `turn/credits` frame and flush pending facts against the
 * host's current turn-tails. Pure: returns a `UiState` patch, or `undefined`
 * when nothing changed.
 */
export function foldTurnCredits(
  event: Extract<AcpEvent, { type: 'turn/credits' }> | undefined,
  state: Pick<UiState, 'turnCredits' | 'pendingTurnCredits'>,
  dshSessionId: string,
  tails: readonly TurnTailFact[],
): Partial<UiState> | undefined {
  const now = Date.now()
  let pending = state.pendingTurnCredits.filter(item => now - item.at < PENDING_TURN_CREDIT_STALE_MS)
  if (event !== undefined) {
    pending = [...pending, {
      dshSessionId: event.dshSessionId,
      turnId: event.turnId,
      credits: event.credits,
      ...(event.freeCredits === undefined ? {} : { freeCredits: event.freeCredits }),
      at: event.at,
    }]
  }
  if (pending.length > PENDING_TURN_CREDITS_MAX) {
    pending = pending.slice(-PENDING_TURN_CREDITS_MAX)
  }
  const remaining = [...pending]
  let assigned: Record<string, TurnCreditsReading> | undefined
  for (const item of pending) {
    if (item.dshSessionId !== dshSessionId) continue
    let bestIndex = -1
    let bestDistance = Number.POSITIVE_INFINITY
    for (let index = 0; index < tails.length; index += 1) {
      const tail = tails[index]
      const key = turnCreditKey(dshSessionId, tail.seq)
      if (state.turnCredits[key] !== undefined || assigned?.[key] !== undefined) continue
      if (tail.time !== undefined) {
        const delta = item.at - tail.time
        if (delta < TURN_CREDIT_MATCH_MIN_MS || delta > TURN_CREDIT_MATCH_MAX_MS) continue
        const distance = Math.abs(delta)
        if (distance >= bestDistance) continue
        bestDistance = distance
      } else if (bestIndex !== -1) {
        continue
      }
      bestIndex = index
    }
    if (bestIndex === -1) continue
    const tail = tails[bestIndex]
    assigned = {
      ...assigned,
      [turnCreditKey(dshSessionId, tail.seq)]: { credits: item.credits, freeCredits: item.freeCredits ?? 0 },
    }
    remaining.splice(remaining.indexOf(item), 1)
  }
  const pendingChanged = remaining.length !== state.pendingTurnCredits.length
    || remaining.some((item, index) => item !== state.pendingTurnCredits[index])
  if (assigned === undefined && !pendingChanged) return undefined
  return {
    ...(assigned === undefined ? {} : { turnCredits: { ...state.turnCredits, ...assigned } }),
    ...(pendingChanged ? { pendingTurnCredits: remaining } : {}),
  }
}

/** Compact credit figure matching the host's token-pill density. */
export function formatTurnCredits(credits: number): string {
  return credits >= 100 ? String(Math.round(credits)) : String(Math.round(credits * 100) / 100)
}
