import { describe, expect, it } from 'vitest'
import {
  foldTurnCredits,
  formatTurnCredits,
  turnCreditKey,
  turnTailSeqsOf,
  type PendingTurnCredit,
} from '../../src/client/store/turn-credits.ts'

const base = Date.now()
const tails = [
  { seq: 10, time: base - 4000 },
  { seq: 20, time: base - 1000 },
]

function hostConversation(rows: Array<{ seq: number; time: number; messageId: string }>): unknown {
  const turns = rows.map(tail => ({
    data: {
      get: (key: string) => key === 'turn-tail'
        ? { seq: tail.seq, time: tail.time, closing: { finalNode: { messageId: tail.messageId } } }
        : undefined,
    },
  }))
  return { binding: () => ({ target: () => ({ getSnapshot: () => ({ timeline: { turns } }) }) }) }
}

function credit(dshSessionId: string, turnId: string, credits: number, at: number): PendingTurnCredit {
  return { dshSessionId, turnId, credits, at }
}

describe('turnTailSeqsOf', () => {
  it('reads only turn-tails that carry a closing assistant message', () => {
    const conv = hostConversation([
      { seq: 10, time: base - 4000, messageId: 'm1' },
      { seq: 20, time: base - 1000, messageId: 'm2' },
    ])
    expect(turnTailSeqsOf(conv, 'chat')).toEqual(tails)
    expect(turnTailSeqsOf(undefined, 'chat')).toEqual([])
  })
})

describe('foldTurnCredits', () => {
  it('pairs credit facts with the nearest host turn-tail seq', () => {
    const first = foldTurnCredits(
      { type: 'turn/credits', sessionId: 'acp', dshSessionId: 'chat', turnId: 't1', credits: 1.25, at: base - 3900 },
      { turnCredits: {}, pendingTurnCredits: [] },
      'chat',
      tails,
    )
    expect(first?.turnCredits).toEqual({ [turnCreditKey('chat', 10)]: { credits: 1.25, freeCredits: 0 } })
    expect(first?.pendingTurnCredits ?? []).toEqual([])
    const second = foldTurnCredits(
      { type: 'turn/credits', sessionId: 'acp', dshSessionId: 'chat', turnId: 't2', credits: 3, at: base - 900 },
      { turnCredits: first?.turnCredits ?? {}, pendingTurnCredits: first?.pendingTurnCredits ?? [] },
      'chat',
      tails,
    )
    expect(second?.turnCredits).toEqual({
      [turnCreditKey('chat', 10)]: { credits: 1.25, freeCredits: 0 },
      [turnCreditKey('chat', 20)]: { credits: 3, freeCredits: 0 },
    })
  })

  it('queues credits until the host turn-tail lands, then flushes on turn/end', () => {
    const queued = foldTurnCredits(
      { type: 'turn/credits', sessionId: 'acp', dshSessionId: 'chat', turnId: 't1', credits: 2, at: base - 900 },
      { turnCredits: {}, pendingTurnCredits: [] },
      'chat',
      [],
    )
    expect(queued?.turnCredits).toBeUndefined()
    expect(queued?.pendingTurnCredits).toEqual([credit('chat', 't1', 2, base - 900)])
    const flushed = foldTurnCredits(undefined, {
      turnCredits: {},
      pendingTurnCredits: queued?.pendingTurnCredits ?? [],
    }, 'chat', tails)
    expect(flushed?.turnCredits).toEqual({ [turnCreditKey('chat', 20)]: { credits: 2, freeCredits: 0 } })
    expect(flushed?.pendingTurnCredits).toEqual([])
  })

  it('does not pair already assigned tails or another conversation\'s credits', () => {
    const state = {
      turnCredits: { [turnCreditKey('chat', 10)]: { credits: 4, freeCredits: 0 } },
      pendingTurnCredits: [credit('other', 't9', 99, base - 900)],
    }
    expect(foldTurnCredits(undefined, state, 'chat', tails)).toBeUndefined()
  })
})

describe('foldTurnCredits free-model figures', () => {
  it('pairs a free-only turn and reports both ledgers when a turn has both', () => {
    const queued = foldTurnCredits(
      { type: 'turn/credits', sessionId: 'acp', dshSessionId: 'chat', turnId: 't-free', credits: 0, freeCredits: 1.25, at: base - 900 },
      { turnCredits: {}, pendingTurnCredits: [] },
      'chat',
      [],
    )
    expect(queued?.pendingTurnCredits).toEqual([{
      dshSessionId: 'chat', turnId: 't-free', credits: 0, freeCredits: 1.25, at: base - 900,
    }])
    const flushed = foldTurnCredits(undefined, {
      turnCredits: {},
      pendingTurnCredits: queued?.pendingTurnCredits ?? [],
    }, 'chat', tails)
    expect(flushed?.turnCredits).toEqual({
      [turnCreditKey('chat', 20)]: { credits: 0, freeCredits: 1.25 },
    })
  })
})

describe('formatTurnCredits', () => {
  it('keeps decimal precision for small readings and rounds large ones', () => {
    expect(formatTurnCredits(0.35)).toBe('0.35')
    expect(formatTurnCredits(12.5)).toBe('12.5')
    expect(formatTurnCredits(123.456)).toBe('123')
  })
})
