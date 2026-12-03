import { describe, expect, it } from 'vitest'
import { dispatchRpc } from '../../src/impl.ts'
import type { AgentUsageResult } from '../../src/protocol.ts'
import { fakeManager } from './harness.ts'

const result: AgentUsageResult = {
  agentId: 'agy',
  status: 'ok',
  fetchedAt: 1,
  groups: [{ name: 'Gemini', buckets: [{ id: 'gemini-5h', name: 'Five hour', window: '5h', remainingFraction: 0.5 }] }],
}

describe('agent/usage dispatch', () => {
  it('routes the agent id and refresh gesture', async () => {
    const manager = fakeManager()
    const calls: unknown[][] = []
    const withUsage = {
      ...manager,
      agentUsage: async (agentId: string, refresh?: boolean) => {
        calls.push([agentId, refresh])
        return result
      },
    }
    await expect(dispatchRpc(withUsage, 'agent/usage', { agentId: 'agy', refresh: true }))
      .resolves.toEqual({ ok: true, value: result })
    expect(calls).toEqual([['agy', true]])
  })

  it('validates payload before calling the manager', async () => {
    const manager = fakeManager()
    let calls = 0
    const withUsage = { ...manager, agentUsage: async () => { calls += 1; return result } }
    await expect(dispatchRpc(withUsage, 'agent/usage', { agentId: 'agy', refresh: 'yes' }))
      .resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    await expect(dispatchRpc(withUsage, 'agent/usage', {}))
      .resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    expect(calls).toBe(0)
  })

  it('reports unsupported on an older host half', async () => {
    await expect(dispatchRpc(fakeManager(), 'agent/usage', { agentId: 'agy' }))
      .resolves.toMatchObject({ ok: false, error: { code: 'unsupported' } })
  })
})
