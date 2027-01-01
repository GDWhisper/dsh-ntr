import { describe, expect, it } from 'vitest'
import { TurnCreditsAccumulator } from '../../src/impl.ts'

function usage(cost: number, requestId: string, cumulative: number): Record<string, unknown> {
  return {
    sessionUpdate: 'usage_update',
    cost: { amount: cost, currency: '' },
    _meta: {
      'codebuddy.ai/requestId': requestId,
      'codebuddy.ai/requestCredits': { [requestId]: cumulative },
    },
  }
}

describe('TurnCreditsAccumulator', () => {
  it('reports a new session Qoder turn as the whole cumulative total when seeded at zero', () => {
    const acc = new TurnCreditsAccumulator(0)
    acc.observe({ sessionUpdate: 'usage_update', used: 500, size: 100_000, cost: { amount: 3.25, currency: 'credits' } }, 1)
    expect(acc.total()).toBe(3.25)
  })

  it('reports Qoder cumulative credits as the delta from the carried-in baseline', () => {
    const acc = new TurnCreditsAccumulator(4)
    acc.observe({ sessionUpdate: 'usage_update', used: 500, size: 100_000, cost: { amount: 6.5, currency: 'credits' } }, 1)
    expect(acc.total()).toBe(2.5)
  })

  it('takes the highest Qoder cumulative total in a turn and rounds the delta to 2 decimals', () => {
    const acc = new TurnCreditsAccumulator(1.1)
    acc.observe({ sessionUpdate: 'usage_update', used: 500, size: 100_000, cost: { amount: 3.3, currency: 'credits' } }, 1)
    acc.observe({ sessionUpdate: 'usage_update', used: 500, size: 100_000, cost: { amount: 2.9, currency: 'credits' } }, 2)
    expect(acc.total()).toBe(2.2)
  })

  it('only seeds the baseline on the first cumulative frame when no baseline is known', () => {
    const acc = new TurnCreditsAccumulator()
    acc.observe({ sessionUpdate: 'usage_update', used: 500, size: 100_000, cost: { amount: 12, currency: 'credits' } }, 1)
    expect(acc.total()).toBe(0)
  })

  it('rebases silently when the Qoder cumulative total falls below the baseline', () => {
    const acc = new TurnCreditsAccumulator(10)
    acc.observe({ sessionUpdate: 'usage_update', used: 500, size: 100_000, cost: { amount: 3, currency: 'credits' } }, 1)
    expect(acc.total()).toBe(0)
  })

  it('ignores malformed or negative Qoder credit totals', () => {
    const acc = new TurnCreditsAccumulator(2)
    acc.observe({ sessionUpdate: 'usage_update', cost: { amount: -4, currency: 'credits' } }, 1)
    acc.observe({ sessionUpdate: 'usage_update', cost: { amount: Number.NaN, currency: 'credits' } }, 2)
    expect(acc.total()).toBe(0)
  })
  it('uses the agent cumulative requestCredits ledger rather than summing restated costs', () => {
    const acc = new TurnCreditsAccumulator()
    acc.observe(usage(1.2, 'r1', 1.2), 1)
    acc.observe(usage(0.8, 'r1', 2), 2)
    acc.observe(usage(0.5, 'r2', 0.5), 3)
    expect(acc.total()).toBe(2.5)
  })

  it('counts team-member cost-only frames when they carry requestCredits', () => {
    const acc = new TurnCreditsAccumulator()
    acc.observe(usage(0.3, 'r1', 0.3), 1)
    acc.observe({ sessionUpdate: 'usage_update', used: 0, size: 0, cost: { amount: 1.75, currency: '' },
      _meta: { 'codebuddy.ai/requestCredits': { r1: 2.05 } } }, 2)
    expect(acc.total()).toBe(2.05)
  })

  it('falls back to summing cost when requestCredits is absent', () => {
    const acc = new TurnCreditsAccumulator()
    acc.observe({ sessionUpdate: 'usage_update', cost: { amount: 1.1, currency: '' } }, 1)
    acc.observe({ sessionUpdate: 'usage_update', cost: { amount: 2.2, currency: '' } }, 2)
    expect(acc.total()).toBe(3.3)
  })

  it('ignores duplicate seqs, non-usage frames and malformed amounts', () => {
    const acc = new TurnCreditsAccumulator()
    acc.observe(usage(1, 'r1', 1), 7)
    acc.observe(usage(99, 'r1', 99), 7)
    acc.observe({ sessionUpdate: 'agent_message_chunk', cost: { amount: 50, currency: '' } }, 8)
    acc.observe({ sessionUpdate: 'usage_update', cost: { amount: NaN, currency: '' } }, 9)
    expect(acc.total()).toBe(1)
  })

  it('adds cost-only frames that lack requestCredits and ignores priced currencies', () => {
    const acc = new TurnCreditsAccumulator()
    acc.observe(usage(1.2, 'r1', 1.2), 1)
    acc.observe({ sessionUpdate: 'usage_update', used: 0, size: 0, cost: { amount: 0.3, currency: '' } }, 2)
    acc.observe({ sessionUpdate: 'usage_update', used: 0, size: 0, cost: { amount: 9, currency: 'USD' } }, 3)
    expect(acc.total()).toBe(1.5)
  })

  it('reports zero when no credit fact arrived', () => {
    const acc = new TurnCreditsAccumulator()
    expect(acc.total()).toBe(0)
    expect(acc.freeTotal()).toBe(0)
  })

  it('tracks free-model credits from original_credit per message without double counting', () => {
    const acc = new TurnCreditsAccumulator()
    const free = (messageId: string, original: number, credit = 0): Record<string, unknown> => ({
      sessionUpdate: 'usage_update',
      _meta: {
        'codebuddy.ai/messageId': messageId,
        usage: { credit, original_credit: original },
      },
    })
    acc.observe(free('m1', 1.21), 1)
    acc.observe(free('m1', 0.9), 2)
    acc.observe(free('m2', 0.48), 3)
    expect(acc.freeTotal()).toBe(1.69)
    expect(acc.total()).toBe(0)
  })

  it('keeps paid credits separate from free credits and ignores free when credits were billed', () => {
    const acc = new TurnCreditsAccumulator()
    acc.observe(usage(1.2, 'r1', 1.2), 1)
    acc.observe({
      sessionUpdate: 'usage_update',
      _meta: {
        'codebuddy.ai/messageId': 'm-free',
        usage: { credit: 0, original_credit: 0.75 },
      },
    }, 2)
    acc.observe({
      sessionUpdate: 'usage_update',
      _meta: {
        'codebuddy.ai/messageId': 'm-paid',
        usage: { credit: 0.5, original_credit: 2 },
      },
    }, 3)
    expect(acc.total()).toBe(1.2)
    expect(acc.freeTotal()).toBe(0.75)
  })
})
