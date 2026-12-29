import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { methods, type ClientConnection, type SessionNotification } from '@agentclientprotocol/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BridgeManager } from '../../src/bridge.ts'
import { EventHub } from '../../src/impl.ts'
import type { AcpAgentDef } from '../../src/protocol.ts'
import { runProbeConfigOptions, type ProbeConfigOptionsHost } from '../../src/bridge/bridge-session-ops.ts'
import { ProbeConfigUpdateHub } from '../../src/bridge/probe-catalog-wait.ts'
import { ModelCatalogService, type CatalogHost } from '../../src/bridge/catalog-service.ts'
import { MOCK, def as mockDef } from './harness.ts'

const baseOptions = [
  { configId: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }] },
  { configId: 'thought', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'high', name: 'High' }] },
  { configId: 'sandbox', type: 'boolean', currentValue: 'false' },
]

function catalogUpdate(sessionId: string, overrides: Record<string, unknown> = {}): SessionNotification {
  return {
    sessionId,
    update: {
      sessionUpdate: 'config_option_update',
      configOptions: [
        { configId: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }] },
        { configId: 'thought', category: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
      ],
    },
    ...overrides,
  }
}

function fakeHost(sessionIds: string[], onRequest?: (method: string, params: unknown) => unknown): ProbeConfigOptionsHost {
  let next = 0
  const conn = {
    closed: new Promise<void>(() => {}),
    agent: {
      request: async (method: string, params: unknown) => {
        if (method === methods.agent.session.new) return { sessionId: sessionIds[next++] ?? 'probe-1', configOptions: structuredClone(baseOptions) }
        if (onRequest !== undefined) return onRequest(method, params)
        return {}
      },
    },
  } as unknown as ClientConnection
  return {
    def: { id: 'cb', command: 'codebuddy', args: ['--acp'], cwd: tmpdir(), allowedCwdRoots: [tmpdir()] } as AcpAgentDef,
    conn: () => conn,
    ensureReady: async () => {},
    withStartupTimeout: request => request,
    mcpServersForSession: () => [],
    probeConfigUpdates: undefined,
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('ProbeConfigUpdateHub — waiting for late catalog updates before close', () => {
  it('waits for the quiet gap after updates and keeps session/new currentValue fields', async () => {
    vi.useFakeTimers()
    const hub = new ProbeConfigUpdateHub()
    const order: string[] = []
    const host: ProbeConfigOptionsHost = {
      ...fakeHost(['s1']),
      probeConfigUpdates: hub,
    }
    const conn = host.conn()!
    vi.spyOn(conn.agent, 'request').mockImplementation(async (method: string) => {
      if (method === methods.agent.session.new) {
        order.push('new')
        return { sessionId: 's1', configOptions: structuredClone(baseOptions) }
      }
      order.push('close')
      return {}
    })

    const probe = runProbeConfigOptions(host)
    await vi.advanceTimersByTimeAsync(0)
    expect(order).toEqual(['new'])

    hub.notify({
      sessionId: 's1',
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: [
          { configId: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }, { value: 'model-c', name: 'Model C' }] },
        ],
      },
    })
    await vi.advanceTimersByTimeAsync(200)
    // A distinct follow-up push inside the quiet gap extends the quiet window.
    hub.notify({
      sessionId: 's1',
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: [
          { configId: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }, { value: 'model-c', name: 'Model C' }] },
          { configId: 'thought', category: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
        ],
      },
    })
    await vi.advanceTimersByTimeAsync(200)
    expect(order).toEqual(['new'])

    await vi.advanceTimersByTimeAsync(50)
    const result = await probe as Array<{ configId: string; currentValue: string; options?: Array<{ value: string }> }>
    expect(order).toEqual(['new', 'close'])
    expect(result.map(option => option.configId)).toEqual(['model', 'thought', 'sandbox'])
    expect(result[0]?.currentValue).toBe('model-a')
    expect(result[0]?.options?.map(option => option.value)).toEqual(['model-a', 'model-b', 'model-c'])
    expect(result[1]?.currentValue).toBe('high')
    expect(result[1]?.options?.map(option => option.value)).toEqual(['low', 'high'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('merges a thought-only update when maxWaitMs expires instead of settling at 250ms', async () => {
    vi.useFakeTimers()
    const hub = new ProbeConfigUpdateHub()
    let closed = 0
    const host = {
      ...fakeHost(['s1'], method => { if (method === methods.agent.session.close) closed += 1; return {} }),
      probeConfigUpdates: hub,
    }
    const probe = runProbeConfigOptions(host)
    await vi.advanceTimersByTimeAsync(0)
    hub.notify(catalogUpdate('s1'))
    await vi.advanceTimersByTimeAsync(250)
    expect(closed).toBe(0)
    await vi.advanceTimersByTimeAsync(7_750)
    const result = await probe as Array<{ configId: string; currentValue: string; options?: Array<{ value: string }> }>
    expect(closed).toBe(1)
    expect(result[0]?.options?.map(option => option.value)).toEqual(['model-a', 'model-b'])
    expect(result[1]?.currentValue).toBe('high')
    expect(result[1]?.options?.map(option => option.value)).toEqual(['low', 'high'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('refuses another model’s thought vocabulary while keeping the model anchor valid', async () => {
    vi.useFakeTimers()
    const hub = new ProbeConfigUpdateHub()
    let closed = 0
    const host = {
      ...fakeHost(['s1'], method => { if (method === methods.agent.session.close) closed += 1; return {} }),
      probeConfigUpdates: hub,
    }
    const probe = runProbeConfigOptions(host)
    await vi.advanceTimersByTimeAsync(0)
    hub.notify({
      sessionId: 's1',
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: [
          { configId: 'model', category: 'model', type: 'select', currentValue: 'model-b', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }] },
          { configId: 'thought', category: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'max', name: 'Max' }] },
        ],
      },
    })
    await vi.advanceTimersByTimeAsync(250)
    expect(closed).toBe(0)
    await vi.advanceTimersByTimeAsync(7_750)
    const result = await probe as Array<{ configId: string; currentValue: string | null; options?: Array<{ value: string }> }>
    expect(closed).toBe(1)
    expect(result[0]?.currentValue).toBe('model-a')
    expect(result[1]?.currentValue).toBe('high')
    expect(result[1]?.options?.map(option => option.value)).toEqual(['high'])
    expect(result[2]?.currentValue).toBe('false')
  })

  it('ignores an unchanged echo pushed before session/new returns and waits for the late model refresh', async () => {
    vi.useFakeTimers()
    const hub = new ProbeConfigUpdateHub()
    const order: string[] = []
    let deliver!: (value: unknown) => void
    const conn = {
      closed: new Promise<void>(() => {}),
      agent: {
        request: async (method: string) => {
          if (method !== methods.agent.session.new) {
            order.push('close')
            return {}
          }
          order.push('new')
          const pending = new Promise(resolve => { deliver = resolve })
          // Echo identical options (wire `id` + real boolean) right before session/new resolves.
          hub.notify({
            sessionId: 's1',
            update: {
              sessionUpdate: 'config_option_update',
              configOptions: [
                { id: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }] },
                { id: 'thought', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'high', name: 'High' }] },
                { id: 'sandbox', type: 'boolean', currentValue: false },
              ],
            },
          })
          deliver({ sessionId: 's1', configOptions: structuredClone(baseOptions) })
          return pending
        },
      },
    } as unknown as ClientConnection
    const host = { ...fakeHost([]), conn: () => conn, probeConfigUpdates: hub }
    const probe = runProbeConfigOptions(host)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(250)
    expect(order).toEqual(['new'])

    await vi.advanceTimersByTimeAsync(2_630 - 250)
    hub.notify({
      sessionId: 's1',
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: [
          { id: 'model', category: 'model', type: 'select', currentValue: 'model-b', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }, { value: 'model-c', name: 'Model C' }] },
        ],
      },
    })
    await vi.advanceTimersByTimeAsync(249)
    expect(order).toEqual(['new'])

    await vi.advanceTimersByTimeAsync(1)
    const result = await probe as Array<{ configId?: string; id?: string; currentValue: string | null; options?: Array<{ value: string }> }>
    expect(order).toEqual(['new', 'close'])
    const model = result.find(option => (option.configId ?? option.id) === 'model')
    expect(model?.currentValue).toBe('model-a')
    expect(model?.options?.map(option => option.value)).toEqual(['model-a', 'model-b', 'model-c'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('accumulates pre-model non-model updates without starting quiet early', async () => {
    vi.useFakeTimers()
    const hub = new ProbeConfigUpdateHub()
    let closed = 0
    const host = {
      ...fakeHost(['s1'], method => { if (method === methods.agent.session.close) closed += 1; return {} }),
      probeConfigUpdates: hub,
    }
    const probe = runProbeConfigOptions(host)
    await vi.advanceTimersByTimeAsync(0)
    hub.notify({
      sessionId: 's1',
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: [
          { configId: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }] },
          { configId: 'thought', category: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
          { configId: 'fast_mode', type: 'boolean', currentValue: true },
        ],
      },
    })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(closed).toBe(0)

    // Subsequent model update omits thought and fast_mode: both earlier changes must remain.
    hub.notify({
      sessionId: 's1',
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: [
          { configId: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }, { value: 'model-c', name: 'Model C' }] },
        ],
      },
    })
    await vi.advanceTimersByTimeAsync(250)
    const result = await probe as Array<{ configId: string; currentValue: string | null; options?: Array<{ value: string }> }>
    expect(closed).toBe(1)
    expect(result.find(option => option.configId === 'model')?.options?.map(option => option.value)).toEqual(['model-a', 'model-b', 'model-c'])
    expect(result.find(option => option.configId === 'thought')?.options?.map(option => option.value)).toEqual(['low', 'high'])
    expect(result.find(option => option.configId === 'fast_mode')?.currentValue).toBeNull()
    expect(result.find(option => option.configId === 'sandbox')?.currentValue).toBe('false')
  })

  it('cumulatively merges partial follow-up updates instead of overwriting with initialOptions', async () => {
    vi.useFakeTimers()
    const hub = new ProbeConfigUpdateHub()
    let closed = 0
    const host = {
      ...fakeHost(['s1'], method => { if (method === methods.agent.session.close) closed += 1; return {} }),
      probeConfigUpdates: hub,
    }
    const probe = runProbeConfigOptions(host)
    await vi.advanceTimersByTimeAsync(0)

    hub.notify({
      sessionId: 's1',
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: [
          { configId: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }, { value: 'model-c', name: 'Model C' }] },
          { configId: 'mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'fast', name: 'Fast' }] },
        ],
      },
    })
    await vi.advanceTimersByTimeAsync(200)
    expect(closed).toBe(0)

    // Partial update omits `model` and `sandbox` while expanding `mode`.
    hub.notify({
      sessionId: 's1',
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: [
          { configId: 'mode', category: 'mode', type: 'select', currentValue: 'fast', options: [{ value: 'default', name: 'Default' }, { value: 'fast', name: 'Fast' }, { value: 'plan', name: 'Plan' }] },
        ],
      },
    })
    await vi.advanceTimersByTimeAsync(200)
    expect(closed).toBe(0)

    await vi.advanceTimersByTimeAsync(50)
    const result = await probe as Array<{ configId: string; currentValue: string | null; options?: Array<{ value: string }> }>
    expect(closed).toBe(1)
    expect(result.find(option => option.configId === 'model')?.options?.map(option => option.value)).toEqual(['model-a', 'model-b', 'model-c'])
    expect(result.find(option => option.configId === 'model')?.currentValue).toBe('model-a')
    expect(result.find(option => option.configId === 'mode')?.options?.map(option => option.value)).toEqual(['default', 'fast', 'plan'])
    expect(result.find(option => option.configId === 'mode')?.currentValue).toBeNull()
    expect(result.find(option => option.configId === 'sandbox')?.currentValue).toBe('false')
  })

  it('does not extend the quiet window when an identical duplicate arrives after quiet starts', async () => {
    vi.useFakeTimers()
    const hub = new ProbeConfigUpdateHub()
    let closed = 0
    const host = {
      ...fakeHost(['s1'], method => { if (method === methods.agent.session.close) closed += 1; return {} }),
      probeConfigUpdates: hub,
    }
    const probe = runProbeConfigOptions(host)
    await vi.advanceTimersByTimeAsync(0)

    const modelRefresh = {
      sessionId: 's1',
      update: {
        sessionUpdate: 'config_option_update' as const,
        configOptions: [
          { configId: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }, { value: 'model-c', name: 'Model C' }] },
        ],
      },
    }
    hub.notify(modelRefresh)
    await vi.advanceTimersByTimeAsync(200)
    expect(closed).toBe(0)

    // Identical duplicate (and wire-id duplicate) must not reset the 250ms timer.
    hub.notify(modelRefresh)
    hub.notify({
      sessionId: 's1',
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: [
          { id: 'model', category: 'model', type: 'select', currentValue: 'model-b', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }, { value: 'model-c', name: 'Model C' }] },
        ],
      },
    })
    await vi.advanceTimersByTimeAsync(50)
    const result = await probe as Array<{ configId?: string; id?: string; currentValue: string | null; options?: Array<{ value: string }> }>
    expect(closed).toBe(1)
    const model = result.find(option => (option.configId ?? option.id) === 'model')
    expect(model?.options?.map(option => option.value)).toEqual(['model-a', 'model-b', 'model-c'])
    expect(model?.currentValue).toBe('model-a')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('nulls a preserved model currentValue when the refreshed choices no longer offer it', async () => {
    vi.useFakeTimers()
    const hub = new ProbeConfigUpdateHub()
    const host = { ...fakeHost(['s1']), probeConfigUpdates: hub }
    const probe = runProbeConfigOptions(host)
    await vi.advanceTimersByTimeAsync(0)
    hub.notify({
      sessionId: 's1',
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: [{ configId: 'model', category: 'model', type: 'select', currentValue: 'model-b', options: [{ value: 'model-b', name: 'Model B' }] }],
      },
    })
    await vi.advanceTimersByTimeAsync(250)
    const result = await probe as Array<{ currentValue: string | null }>
    expect(result[0]?.currentValue).toBeNull()
  })

  it('aborts the wait as soon as the probe connection closes, and rejects a disconnected result', async () => {
    vi.useFakeTimers()
    const hub = new ProbeConfigUpdateHub()
    const host = { ...fakeHost(['s1']), probeConfigUpdates: hub }
    const baseConn = host.conn()!
    let liveConn: unknown = baseConn
    let closeConn!: () => void
    const closed = new Promise<void>(resolve => {
      closeConn = () => {
        liveConn = undefined
        resolve()
      }
    })
    host.conn = () => liveConn as ClientConnection | undefined
    Object.assign(baseConn, { closed })
    const probe = runProbeConfigOptions(host)
    const assertion = expect(probe).rejects.toMatchObject({ code: 'agent_unreachable' })
    await vi.advanceTimersByTimeAsync(0)
    closeConn()
    await assertion
    expect(vi.getTimerCount()).toBe(0)
  })

  it('sees a push that arrived during session/new and ignores other sessions, non-config updates and empty arrays', async () => {
    vi.useFakeTimers()
    const hub = new ProbeConfigUpdateHub()
    let deliver!: (value: unknown) => void
    const conn = {
      closed: new Promise<void>(() => {}),
      agent: {
        request: async (method: string) => {
          if (method !== methods.agent.session.new) return {}
          const pending = new Promise(resolve => { deliver = resolve })
          hub.notify(catalogUpdate('s1', { update: { sessionUpdate: 'config_option_update', configOptions: [] } }))
          hub.notify(catalogUpdate('other'))
          hub.notify({ sessionId: 's1', update: { sessionUpdate: 'usage_update' } } as SessionNotification)
          const good: SessionNotification = {
            sessionId: 's1',
            update: {
              sessionUpdate: 'config_option_update',
              configOptions: [
                { configId: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }, { value: 'model-c', name: 'Model C' }] },
                { configId: 'thought', category: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
              ],
            },
          }
          hub.notify(good)
          deliver({ sessionId: 's1', configOptions: structuredClone(baseOptions) })
          return pending
        },
      },
    } as unknown as ClientConnection
    const host = { ...fakeHost([]), conn: () => conn, probeConfigUpdates: hub }
    const probe = runProbeConfigOptions(host)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(250)
    const result = await probe as Array<{ configId: string; options?: Array<{ value: string }> }>
    expect(result[0]?.options?.map(option => option.value)).toEqual(['model-a', 'model-b', 'model-c'])
  })

  it('matches spec id-shaped update slots with configId initial slots', async () => {
    vi.useFakeTimers()
    const hub = new ProbeConfigUpdateHub()
    const host = { ...fakeHost(['s1']), probeConfigUpdates: hub }
    const probe = runProbeConfigOptions(host)
    await vi.advanceTimersByTimeAsync(0)
    hub.notify({
      sessionId: 's1',
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: [{ id: 'model', name: 'Model', type: 'select', category: 'model', currentValue: 'model-b', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }, { value: 'model-c', name: 'Model C' }] }],
      },
    })
    await vi.advanceTimersByTimeAsync(250)
    const result = await probe as Array<Record<string, unknown>>
    const model = result.find(option => (option.configId ?? option.id) === 'model')
    expect(model?.currentValue).toBe('model-a')
    expect((model?.options as Array<{ value: string }> | undefined)?.map(option => option.value)).toEqual(['model-a', 'model-b', 'model-c'])
    expect(result.some(option => (option.configId ?? option.id) === 'sandbox')).toBe(true)
  })

  it('falls back to session/new options after maxWaitMs and still closes the session', async () => {
    vi.useFakeTimers()
    const hub = new ProbeConfigUpdateHub()
    let closed = 0
    const host = {
      ...fakeHost(['s1'], method => { if (method === methods.agent.session.close) closed += 1; return {} }),
      probeConfigUpdates: hub,
    }
    const probe = runProbeConfigOptions(host)
    await vi.advanceTimersByTimeAsync(7_999)
    expect(closed).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    const result = await probe
    expect(result).toEqual(baseOptions)
    expect(closed).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not delay non-CodeBuddy full probes even when the hub is attached', async () => {
    vi.useFakeTimers()
    const hub = new ProbeConfigUpdateHub()
    const baseHost = fakeHost(['s1'])
    const host = {
      ...baseHost,
      def: { ...baseHost.def, command: 'opencode' },
      probeConfigUpdates: hub,
    }
    const result = await runProbeConfigOptions(host)
    expect(result).toEqual(baseOptions)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not add a catalog wait to a targeted model probe', async () => {
    vi.useFakeTimers()
    const hub = new ProbeConfigUpdateHub()
    const host = {
      ...fakeHost(['s1'], method => {
        if (method === methods.agent.session.setConfigOption) {
          return { configOptions: [{ configId: 'model', currentValue: 'model-b', options: [{ value: 'model-b', name: 'Model B' }] }] }
        }
        return {}
      }),
      probeConfigUpdates: hub,
    }
    const result = await runProbeConfigOptions(host, 'model-b') as Array<{ currentValue: string }>
    expect(result[0]?.currentValue).toBe('model-b')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('gives up on a wedged session/close after 5s so the probe still settles and clears timers', async () => {
    vi.useFakeTimers()
    const hub = new ProbeConfigUpdateHub()
    const host = {
      ...fakeHost(['s1'], method => method === methods.agent.session.close ? new Promise(() => {}) : {}),
      probeConfigUpdates: hub,
    }
    const probe = runProbeConfigOptions(host)
    await vi.advanceTimersByTimeAsync(8_000) // catalog wait expires without a push
    await vi.advanceTimersByTimeAsync(5_000) // graceful close budget expires
    const result = await probe
    expect(result).toEqual(baseOptions)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps overlapping probe sessions isolated by sessionId', async () => {
    vi.useFakeTimers()
    const hub = new ProbeConfigUpdateHub()
    const host = { ...fakeHost(['s1', 's2']), probeConfigUpdates: hub }
    const p1 = runProbeConfigOptions(host)
    const p2 = runProbeConfigOptions(host)
    await vi.advanceTimersByTimeAsync(0)

    hub.notify({
      sessionId: 's2',
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: [
          { configId: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }, { value: 'model-c', name: 'Model C' }] },
        ],
      },
    })
    await vi.advanceTimersByTimeAsync(250)
    const r2 = await p2 as Array<{ options?: Array<{ value: string }> }>
    expect(r2[0]?.options?.map(option => option.value)).toEqual(['model-a', 'model-b', 'model-c'])

    let p1Settled = false
    void p1.then(() => { p1Settled = true })
    await vi.advanceTimersByTimeAsync(10)
    expect(p1Settled).toBe(false)
    await vi.advanceTimersByTimeAsync(8_000 - 260)
    const r1 = await p1
    expect(r1).toEqual(baseOptions)
  })
})

describe('ModelCatalogService probe serialization', () => {
  it('serializes overlapping probes on one agent, keeps different agents independent, and survives a failure', async () => {
    const pending: Array<{ resolve: (value: unknown[]) => void; reject: (error: Error) => void }> = []
    const startedAgents: string[] = []
    const host = {
      defOf: (id: string) => ({ id, command: 'mock' }) as AcpAgentDef,
      isAgentDeleted: () => false,
      bridgeForProbe: (agentId: string) => ({
        probeConfigOptions: () => {
          startedAgents.push(agentId)
          return new Promise<unknown[]>((resolve, reject) => { pending.push({ resolve, reject }) })
        },
      }),
      releaseProbe: () => {},
      hub: new EventHub(),
      patchDef: () => {},
      persistAgents: () => {},
    } as unknown as CatalogHost
    const service = new ModelCatalogService(host)
    const options = [{ configId: 'model', currentValue: 'm2', options: [{ value: 'm2' }] }]
    const p1 = service.probeAgentModels('a')
    const p2 = service.probeAgentModels('a')
    const pb = service.probeAgentModels('b')
    const assertion1 = expect(p1).rejects.toThrow('first probe failed')
    await new Promise(resolve => setTimeout(resolve, 0))
    // p1 and pb run concurrently on different agents; p2 waits behind p1.
    expect(startedAgents).toEqual(['a', 'b'])

    pending[0]!.reject(new Error('first probe failed'))
    await assertion1
    await new Promise(resolve => setTimeout(resolve, 0))
    // p1's rejection did not wedge the queue: p2 now starts while pb is still open.
    expect(startedAgents).toEqual(['a', 'b', 'a'])

    pending[1]!.resolve(options)
    pending[2]!.resolve(options)
    await expect(p2).resolves.toMatchObject({ agentId: 'a' })
    await expect(pb).resolves.toMatchObject({ agentId: 'b' })
  })
})

describe('probe catalog update routing — real mock child process', () => {
  it('routes config_option_update from an unregistered probe session before session/close and absorbs its choices', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ntr-probe-catalog-'))
    const logPath = join(dir, 'probe-catalog.jsonl')
    // isCodeBuddyCommand checks the executable name + --acp arg; wrap the mock
    // under a temporary `codebuddy(.cmd)` launcher so the real gate applies.
    const shim = join(dir, process.platform === 'win32' ? 'codebuddy.cmd' : 'codebuddy')
    writeFileSync(shim, process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "${MOCK}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${MOCK}" "$@"\n`, { mode: 0o755 })
    chmodSync(shim, 0o755)
    const testDef: AcpAgentDef = {
      ...mockDef,
      id: 'codebuddy-late',
      command: shim,
      args: ['--acp'],
      cwd: tmpdir(),
      allowedCwdRoots: [tmpdir()],
      env: { ...mockDef.env, MOCK_LATE_CATALOG_DELAY_MS: '120', MOCK_LATE_CATALOG_LOG: logPath },
    }
    const gm = new BridgeManager([testDef], new EventHub(), 500, join(dir, 'agents.json'), join(dir, 'model-catalog.json'))
    try {
      await gm.probeAgentModels('codebuddy-late')
      const rows = readFileSync(logPath, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line) as { event: string; sessionId: string })
      expect(rows.some(row => row.event.startsWith('send-error'))).toBe(false)
      const updateIndex = rows.findIndex(row => row.event === 'update')
      const closeIndex = rows.findIndex(row => row.event === 'close' && row.sessionId === rows[updateIndex]?.sessionId)
      expect(updateIndex).toBeGreaterThanOrEqual(0)
      expect(closeIndex).toBeGreaterThan(updateIndex)

      const catalog = gm.agentCatalog('codebuddy-late')
      const modelValues = catalog.variants.map(variant => variant.id)
      expect(modelValues).toContain('codebuddy-late@mock-model-late')
      expect(catalog.currentModel?.value).toBe('mock-model-a')
      // The full probe swept mock-model-b explicitly inside the same session,
      // while the late update's currentValue never re-anchored mock-model-a.
      expect(gm.catalogFor('codebuddy-late')?.thoughtByModel?.['mock-model-b']?.configId).toBe('thought')
    } finally {
      await gm.shutdownAll()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }, 30_000)

  it('waits past an unchanged echo pushed during session/new until the late catalog update arrives', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ntr-probe-catalog-echo-'))
    const logPath = join(dir, 'probe-catalog.jsonl')
    const shim = join(dir, process.platform === 'win32' ? 'codebuddy.cmd' : 'codebuddy')
    writeFileSync(shim, process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "${MOCK}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${MOCK}" "$@"\n`, { mode: 0o755 })
    chmodSync(shim, 0o755)
    const testDef: AcpAgentDef = {
      ...mockDef,
      id: 'codebuddy-late',
      command: shim,
      args: ['--acp'],
      cwd: tmpdir(),
      allowedCwdRoots: [tmpdir()],
      env: {
        ...mockDef.env,
        MOCK_LATE_CATALOG_ECHO_FIRST: '1',
        MOCK_LATE_CATALOG_DELAY_MS: '600',
        MOCK_LATE_CATALOG_LOG: logPath,
      },
    }
    const gm = new BridgeManager([testDef], new EventHub(), 500, join(dir, 'agents.json'), join(dir, 'model-catalog.json'))
    try {
      await gm.probeAgentModels('codebuddy-late')
      const rows = readFileSync(logPath, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line) as { event: string; sessionId: string })
      expect(rows.some(row => row.event.startsWith('send-error'))).toBe(false)
      const echoIndex = rows.findIndex(row => row.event === 'echo')
      const sessionId = rows[echoIndex]?.sessionId
      const updateIndex = rows.findIndex(row => row.event === 'update' && row.sessionId === sessionId)
      const closeIndex = rows.findIndex(row => row.event === 'close' && row.sessionId === sessionId)
      expect(echoIndex).toBeGreaterThanOrEqual(0)
      expect(updateIndex).toBeGreaterThan(echoIndex)
      expect(closeIndex).toBeGreaterThan(updateIndex)

      const catalog = gm.agentCatalog('codebuddy-late')
      expect(catalog.variants.map(variant => variant.id)).toContain('codebuddy-late@mock-model-late')
      expect(catalog.currentModel?.value).toBe('mock-model-a')
      // The full probe swept mock-model-b explicitly inside the same session,
      // while the late update's currentValue never re-anchored mock-model-a.
      expect(gm.catalogFor('codebuddy-late')?.thoughtByModel?.['mock-model-b']?.configId).toBe('thought')
    } finally {
      await gm.shutdownAll()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }, 30_000)
})
