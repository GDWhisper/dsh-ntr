import { describe, expect, it } from 'vitest'
import { AcpStore } from '../../src/client/store.ts'
import type { AgentUsageResult } from '../../src/protocol.ts'

const result: AgentUsageResult = {
  agentId: 'agy',
  status: 'ok',
  fetchedAt: 1,
  groups: [{ name: 'Gemini', buckets: [{ id: 'gemini-5h', name: 'Five hour', window: '5h', remainingFraction: 0.5 }] }],
}

describe('AcpStore agy usage', () => {
  it('loads, dedupes and explicitly refreshes the account snapshot', async () => {
    const payloads: unknown[] = []
    let release: (() => void) | undefined
    const store = new AcpStore(async (_channel, endpoint, payload) => {
      if (endpoint !== 'agent/usage') return { ok: true, value: {} }
      payloads.push(payload)
      await new Promise<void>(resolve => { release = resolve })
      return { ok: true, value: result }
    }, zh => zh)
    const first = store.loadAgentUsage('agy', true)
    const second = store.loadAgentUsage('agy', true)
    release?.()
    await Promise.all([first, second])
    expect(payloads).toEqual([{ agentId: 'agy', refresh: true }])
    expect(store.getSnapshot().agentUsage.agy).toEqual(result)
    expect(store.getSnapshot().loadingAgentUsage.agy).toBe(false)
  })

  it('keeps query failures inside the card state', async () => {
    const store = new AcpStore(async () => ({ ok: false, error: { code: 'unknown_endpoint', message: 'unknown endpoint agent/usage' } }), zh => zh)
    await store.loadAgentUsage('agy', true)
    expect(store.getSnapshot().agentUsage.agy).toMatchObject({ agentId: 'agy', status: 'error' })
    expect(store.getSnapshot().agentUsage.agy?.message).toContain('旧版本')
    expect(store.getSnapshot().loadingAgentUsage.agy).toBe(false)
  })

  it('keeps the last good quota when the browser transport fails', async () => {
    let calls = 0
    const store = new AcpStore(async () => {
      calls += 1
      if (calls === 1) return { ok: true, value: result }
      throw new Error('network unavailable')
    }, zh => zh)
    await store.loadAgentUsage('agy', true)
    await store.loadAgentUsage('agy', true)
    expect(store.getSnapshot().agentUsage.agy).toMatchObject({ agentId: 'agy', status: 'error', groups: result.groups, fetchedAt: result.fetchedAt })
    expect(store.getSnapshot().loadingAgentUsage.agy).toBe(false)
  })
})
