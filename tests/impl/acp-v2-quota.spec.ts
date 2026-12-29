import { describe, expect, it } from 'vitest'
import { normalizeAcpV2Initialize, parseAcpV2QuotaPools } from '../../src/impl.ts'

describe('parseAcpV2QuotaPools', () => {
  it('maps real qoder-agent-acp quota pools onto AgentUsageGroup entries', () => {
    const groups = parseAcpV2QuotaPools({
      pools: [
        {
          poolId: 'plan',
          label: 'Plan quota',
          state: 'available',
          meters: [{ meterId: 'usage', used: 1771, limit: 2000, remaining: 229, usedPercent: 89, unit: 'credits', status: 'warning' }],
        },
        {
          poolId: 'add-on',
          label: 'Add-on quota',
          state: 'available',
          meters: [{ meterId: 'usage', used: 0, limit: 2200, remaining: 2200, usedPercent: 0, unit: 'credits', status: 'ok' }],
        },
        {
          poolId: 'session',
          label: 'This session',
          meters: [{ meterId: 'credits', used: 0, unit: 'credits' }],
        },
      ],
    })
    expect(groups).toEqual([
      {
        name: 'Plan quota',
        buckets: [{ id: 'plan-usage', name: '1,771 / 2,000 credits', window: 'plan', remainingFraction: 229 / 2000 }],
      },
      {
        name: 'Add-on quota',
        buckets: [{ id: 'add-on-usage', name: '0 / 2,200 credits', window: 'add-on', remainingFraction: 1 }],
      },
      {
        name: 'This session',
        buckets: [{ id: 'session-credits', name: 'credits', window: 'session', usedAmount: 0 }],
      },
    ])
  })

  it('handles exhausted, unavailable, percentage-only, and reset timestamp fields', () => {
    const groups = parseAcpV2QuotaPools({
      pools: [
        {
          poolId: 'org',
          label: 'Organization package',
          state: 'unavailable',
          meters: [{ meterId: 'usage', used: 100, limit: 100, unit: 'credits' }],
        },
        {
          poolId: 'daily',
          label: 'Daily',
          state: 'exhausted',
          meters: [{ meterId: 'usage', usedPercent: 100, resetAt: '2026-12-30T00:00:00Z' }],
        },
        {
          poolId: 'bad-reset',
          label: 'Bad reset',
          meters: [{ meterId: 'usage', remaining: 42, unit: 'credits', resetTime: 'not-a-date' }],
        },
      ],
    })
    expect(groups).toEqual([
      {
        name: 'Organization package',
        buckets: [{ id: 'org-usage', name: '100 / 100 credits', window: 'org', disabled: true }],
      },
      {
        name: 'Daily',
        description: 'Exhausted',
        buckets: [{ id: 'daily-usage', name: 'usage', window: 'daily', remainingFraction: 0, resetTime: '2026-12-30T00:00:00Z' }],
      },
      {
        name: 'Bad reset',
        buckets: [{ id: 'bad-reset-usage', name: '42 credits', window: 'bad-reset', remainingAmount: 42 }],
      },
    ])
  })

  it('deduplicates colliding sanitized meter ids and strips values from unavailable pools', () => {
    const longPool = 'a'.repeat(42)
    const groups = parseAcpV2QuotaPools({
      pools: [
        {
          poolId: 'api.calls',
          label: 'API',
          meters: [
            { meterId: 'x', used: 1, limit: 10, remaining: 9 },
            { meterId: 'x', used: 2, limit: 10, remaining: 8 },
          ],
        },
        {
          poolId: longPool,
          label: 'Long',
          meters: [
            { meterId: 'one', used: -5, limit: Number.NaN, usedPercent: 150 },
            { meterId: 'two', remaining: Number.POSITIVE_INFINITY, used: 3 },
          ],
        },
        {
          poolId: 'org',
          label: 'Org',
          state: 'unavailable',
          meters: [{ meterId: 'u', remaining: 50, used: 10, unit: 'credits' }],
        },
      ],
    })
    expect(groups?.[0]?.buckets.map(b => b.id)).toEqual(['api-calls-x', 'api-calls-x-2'])
    expect(groups?.[1]?.buckets.map(b => b.id)).toEqual(['a'.repeat(40), `${'a'.repeat(38)}-2`])
    expect(groups?.[1]?.buckets[0]?.remainingFraction).toBe(0)
    expect(groups?.[1]?.buckets[1]?.usedAmount).toBe(3)
    expect(groups?.[2]?.buckets[0]).toEqual({ id: 'org-u', name: '50 credits', window: 'org', disabled: true })
  })

  it('returns undefined for non-pool payloads and [] for an empty list', () => {
    expect(parseAcpV2QuotaPools(null)).toBeUndefined()
    expect(parseAcpV2QuotaPools({})).toBeUndefined()
    expect(parseAcpV2QuotaPools({ pools: 'bad' })).toBeUndefined()
    expect(parseAcpV2QuotaPools({ pools: [] })).toEqual([])
  })

  it('preserves capabilities.quota only when advertised on ACP v2 initialize', () => {
    const withQuota = normalizeAcpV2Initialize({
      protocolVersion: 2,
      info: { name: 'qoder-agent-acp', version: '0.3.1' },
      capabilities: { quota: {} },
    })
    expect((withQuota.agentCapabilities as Record<string, unknown>).quota).toEqual({})

    const withoutQuota = normalizeAcpV2Initialize({
      protocolVersion: 2,
      info: { name: 'other-v2', version: '1.0.0' },
      capabilities: {},
    })
    expect((withoutQuota.agentCapabilities as Record<string, unknown>).quota).toBeUndefined()
  })
})
