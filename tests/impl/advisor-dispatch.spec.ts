/**
 * Advisor RPC dispatch: endpoint routing, payload validation and the optional
 * face (a manager without one keeps answering `{ advisor: undefined }`).
 */
import { describe, expect, it } from 'vitest'
import { dispatchRpc } from '../../src/impl.ts'
import type { AcpAdvisorRpcFace, AcpAdvisorSettings } from '../../src/protocol.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../../src/protocol.ts'
import { fakeManager } from './harness.ts'

function face(overrides: Partial<AcpAdvisorRpcFace> = {}) {
  const calls: Array<[string, unknown]> = []
  const settings: AcpAdvisorSettings = { ...DEFAULT_ADVISOR_SETTINGS, enabled: true, model: { provider: 'p', model: 'm' } }
  const rpc: AcpAdvisorRpcFace = {
    settings: () => { calls.push(['settings', undefined]); return settings },
    setSettings: async patch => { calls.push(['setSettings', patch]) },
    models: async () => { calls.push(['models', undefined]); return { models: [{ provider: 'p', model: 'm', name: 'M' }], complete: true } },
    modelInfo: async (provider, model) => { calls.push(['modelInfo', { provider, model }]); return { efforts: ['low'] } },
    sessionState: async id => { calls.push(['sessionState', id]); return { eligible: true, visible: true, enabled: true, configured: true } },
    setSession: async (id, enabled, route) => {
      calls.push(['setSession', { id, ...(enabled === undefined ? {} : { enabled }), ...(route === undefined ? {} : { route }) }])
      return {
        eligible: true, visible: true, enabled: enabled ?? true, configured: true, recorded: enabled !== undefined,
        ...(route === undefined || route === null ? {} : { sessionRoute: route, route }),
      }
    },
    ...overrides,
  }
  return { rpc, calls }
}

describe('advisor RPC dispatch', () => {
  it('reads settings and models; an absent face answers undefined/empty', async () => {
    const manager = { ...fakeManager(), advisor: face().rpc }
    await expect(dispatchRpc(manager, 'ui/advisor', {})).resolves.toMatchObject({ ok: true, value: { advisor: { enabled: true } } })
    await expect(dispatchRpc(manager, 'ui/advisor-models', {})).resolves.toEqual({
      ok: true,
      value: { models: [{ provider: 'p', model: 'm', name: 'M' }], complete: true },
    })
    await expect(dispatchRpc(manager, 'ui/advisor-model-info', { provider: 'p', model: 'm' }))
      .resolves.toEqual({ ok: true, value: { info: { efforts: ['low'] } } })
    const bare = fakeManager()
    await expect(dispatchRpc(bare, 'ui/advisor', {})).resolves.toEqual({ ok: true, value: { advisor: undefined } })
    await expect(dispatchRpc(bare, 'ui/advisor-models', {})).resolves.toEqual({
      ok: true,
      value: { models: [], complete: false },
    })
  })

  it('validates advisor-setting patches before calling the face', async () => {
    const { rpc, calls } = face()
    const manager = { ...fakeManager(), advisor: rpc }
    await expect(dispatchRpc(manager, 'ui/advisor-set', { reviewEverySteps: 2 })).resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    await expect(dispatchRpc(manager, 'ui/advisor-set', { timeoutMs: 1 })).resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    await expect(dispatchRpc(manager, 'ui/advisor-set', { interventionMode: 'loud' })).resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    expect(calls.filter(entry => entry[0] === 'setSettings')).toHaveLength(0)
    await expect(dispatchRpc(manager, 'ui/advisor-set', { enabled: true, reviewEverySteps: 11 })).resolves.toMatchObject({ ok: true, value: { advisor: { enabled: true } } })
    expect(calls).toContainEqual(['setSettings', { enabled: true, reviewEverySteps: 11 }])
    await expect(dispatchRpc(manager, 'ui/advisor-model-info', { provider: '', model: 'm' })).resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
  })

  it('routes the per-session switch with strict payload validation', async () => {
    const { rpc, calls } = face()
    const manager = { ...fakeManager(), advisor: rpc }
    await expect(dispatchRpc(manager, 'session/advisor', { dshSessionId: 'chat-1' })).resolves.toMatchObject({ ok: true, value: { advisor: { eligible: true, enabled: true } } })
    await expect(dispatchRpc(manager, 'session/advisor-set', { dshSessionId: 'chat-1', enabled: false }))
      .resolves.toMatchObject({ ok: true, value: { advisor: { enabled: false, recorded: true } } })
    await expect(dispatchRpc(manager, 'session/advisor-set', { dshSessionId: 'chat-1', enabled: 'no' })).resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    await expect(dispatchRpc(manager, 'session/advisor', {})).resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    expect(calls).toContainEqual(['setSession', { id: 'chat-1', enabled: false }])
    // Route-only write omits the switch; null independently clears an axis.
    await expect(dispatchRpc(manager, 'session/advisor-set', {
      dshSessionId: 'chat-1',
      route: { channel: 'native', model: { provider: ' p ', model: ' m ' } },
    })).resolves.toMatchObject({
      ok: true,
      value: { advisor: { sessionRoute: { channel: 'native', model: { provider: 'p', model: 'm' } } } },
    })
    expect(calls).toContainEqual(['setSession', {
      id: 'chat-1', route: { channel: 'native', model: { provider: 'p', model: 'm' } },
    }])
    await expect(dispatchRpc(manager, 'session/advisor-set', { dshSessionId: 'chat-1', enabled: null, route: null }))
      .resolves.toMatchObject({ ok: true })
    expect(calls).toContainEqual(['setSession', { id: 'chat-1', enabled: null, route: null }])
    await expect(dispatchRpc(manager, 'session/advisor-set', { dshSessionId: 'chat-1', route: { channel: 'bogus' } }))
      .resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    await expect(dispatchRpc(manager, 'session/advisor-set', { dshSessionId: 'chat-1', route: { channel: 'native', model: { provider: '', model: 'm' } } }))
      .resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    await expect(dispatchRpc(manager, 'session/advisor-set', { dshSessionId: 'chat-1', route: [] }))
      .resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    await expect(dispatchRpc(manager, 'session/advisor-set', { dshSessionId: 'chat-1', enabled: 'yes', route: null }))
      .resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    await expect(dispatchRpc(manager, 'session/advisor-set', { dshSessionId: 'chat-1' }))
      .resolves.toMatchObject({ ok: true, value: { advisor: { eligible: true } } })
    expect(calls.filter(entry => entry[0] === 'setSession')).toHaveLength(4)
  })
})
