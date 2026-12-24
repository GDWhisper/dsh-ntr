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
    expect(new TurnCreditsAccumulator().total()).toBe(0)
  })
})
