/**
 * Read-only UX audit mocks. These are EXPECTED-PRODUCT assertions, not a
 * characterization of today's defects: failing cases are reported as findings.
 * They use the real browser store / advisor service over fake RPC + LLM ports;
 * no production files, model accounts or agent processes are touched.
 */
import { describe, expect, it } from 'vitest'
import { AcpAdvisorService } from '../src/bridge.ts'
import type { AcpAdvisorHost, AdvisorAgentLike, AdvisorLlmChunk, AdvisorLlmLike, AdvisorSessionLike } from '../src/bridge.ts'
import { EventHub } from '../src/impl.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'
import type { AcpAdvisorSessionConfig, AcpAdvisorSessionPatch, AcpAdvisorSettings } from '../src/protocol.ts'
import { makeStore } from './store/harness.ts'

describe('advisor settings UX — mock races', () => {
  it('keeps the latest user choice when an older settings response arrives last', async () => {
    type Answer = { ok: boolean; value?: unknown }
    const pending: Array<{ enabled: boolean; resolve: (answer: Answer) => void }> = []
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: DEFAULT_ADVISOR_SETTINGS } }
      if (endpoint === 'ui/advisor-set') {
        const enabled = (payload as { enabled: boolean }).enabled
        return await new Promise<Answer>(resolve => { pending.push({ enabled, resolve }) })
      }
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    const older = store.advisor.setSettings({ enabled: true })
    const newer = store.advisor.setSettings({ enabled: false })
    pending[1].resolve({ ok: true, value: { advisor: { ...DEFAULT_ADVISOR_SETTINGS, enabled: false } } })
    await newer
    pending[0].resolve({ ok: true, value: { advisor: { ...DEFAULT_ADVISOR_SETTINGS, enabled: true } } })
    await older
    expect(store.getSnapshot().advisor?.enabled).toBe(false)
  })

  it('rejects a stale session-switch failure rather than silently pretending it succeeded', async () => {
    type Answer = { ok: boolean; value?: unknown; error?: { code: string; message: string } }
    const pending: Array<{ enabled: boolean; resolve: (answer: Answer) => void }> = []
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'session/advisor') return {
        ok: true,
        value: { advisor: { eligible: true, visible: true, enabled: false, recorded: true, configured: true } },
      }
      if (endpoint === 'session/advisor-set') {
        const enabled = (payload as { enabled: boolean }).enabled
        return await new Promise<Answer>(resolve => { pending.push({ enabled, resolve }) })
      }
      return { ok: true, value: {} }
    })
    await store.advisor.loadSession('chat-1')
    const older = store.advisor.setSession('chat-1', true)
    const newer = store.advisor.setSession('chat-1', false)
    pending[1].resolve({ ok: true, value: { advisor: { eligible: true, visible: true, enabled: false, recorded: true, configured: true } } })
    await newer
    pending[0].resolve({ ok: false, error: { code: 'persist_failed', message: 'old write failed' } })
    await expect(older).rejects.toThrow('old write failed')
    // The composer normally prevents this concurrent write. Direct store access
    // deliberately bypasses that UI lock; this case only proves that a stale
    // failed write is reported, never that the store has ordering protection.
    expect(store.getSnapshot().advisorSessions['chat-1']?.enabled).toBe(false)
  })

  it('keeps a stale settings failure from rolling back a newer success on the same field', async () => {
    type Answer = { ok: boolean; value?: unknown; error?: { code: string; message: string } }
    const pending: Array<{ enabled: boolean; resolve: (answer: Answer) => void }> = []
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: DEFAULT_ADVISOR_SETTINGS } }
      if (endpoint === 'ui/advisor-set') {
        const enabled = (payload as { enabled: boolean }).enabled
        return await new Promise<Answer>(resolve => { pending.push({ enabled, resolve }) })
      }
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    const older = store.advisor.setSettings({ enabled: true })
    const newer = store.advisor.setSettings({ enabled: false })
    pending[1].resolve({ ok: true, value: { advisor: { ...DEFAULT_ADVISOR_SETTINGS, enabled: false } } })
    await newer
    pending[0].resolve({ ok: false, error: { code: 'persist_failed', message: 'old write failed' } })
    await older
    expect(store.getSnapshot().advisor?.enabled).toBe(false)
    expect(store.getSnapshot().notice).toContain('old write failed')
  })

  it('rolls back only the failed request field and preserves a newer cross-field success', async () => {
    type Answer = { ok: boolean; value?: unknown; error?: { code: string; message: string } }
    const pending: Array<{ payload: Record<string, unknown>; resolve: (answer: Answer) => void }> = []
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: DEFAULT_ADVISOR_SETTINGS } }
      if (endpoint === 'ui/advisor-set') {
        return await new Promise<Answer>(resolve => { pending.push({ payload: payload as Record<string, unknown>, resolve }) })
      }
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    const older = store.advisor.setSettings({ enabled: true })
    const newer = store.advisor.setSettings({ reviewEverySteps: 12 })
    pending[1].resolve({ ok: true, value: { advisor: { ...DEFAULT_ADVISOR_SETTINGS, enabled: true, reviewEverySteps: 12 } } })
    await newer
    pending[0].resolve({ ok: false, error: { code: 'persist_failed', message: 'enabled write failed' } })
    await older
    expect(store.getSnapshot().advisor?.enabled).toBe(DEFAULT_ADVISOR_SETTINGS.enabled)
    expect(store.getSnapshot().advisor?.reviewEverySteps).toBe(12)
    expect(store.getSnapshot().notice).toContain('enabled write failed')
  })
})

interface AuditSession extends AdvisorSessionLike {
  id: string
  messages: Array<Record<string, unknown>>
}
interface AuditAgent extends AdvisorAgentLike {
  session: AuditSession
  steered: unknown[]
}
interface PendingReview {
  request: Record<string, unknown>
  respond: (text: string) => void
}

function makeNtrAudit(settings: AcpAdvisorSettings) {
  const session: AuditSession = {
    id: 'ntr-audit',
    header: {},
    messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Keep the range 3-50.' }] }],
    snapshotEvents: () => [{ type: 'agent-preset/selected', data: { agentPreset: 'acp' } }],
    deriveMessages: () => session.messages as never,
  }
  const agent: AuditAgent = {
    session,
    steered: [],
    steer(message: unknown) { agent.steered.push(message) },
  }
  const hub = new EventHub()
  const listeners = new Map<string, (...args: never[]) => unknown>()
  const pending: PendingReview[] = []
  let toolSink: ((id: string) => void) | undefined
  let record: AcpAdvisorSessionConfig | undefined
  const llm: AdvisorLlmLike = {
    stream(request) {
      const item: PendingReview = { request: request as unknown as Record<string, unknown>, respond: () => {} }
      pending.push(item)
      return (async function* (): AsyncIterable<AdvisorLlmChunk> {
        let aborted = false
        const text = await new Promise<string>((resolve, reject) => {
          request.signal?.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) }, { once: true })
          item.respond = (value: string) => { if (!aborted) resolve(value) }
        })
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const host: AcpAdvisorHost = {
    hub,
    settings: () => settings,
    getLlm: () => llm,
    onEvent: (name, listener) => { listeners.set(name, listener); return () => { listeners.delete(name) } },
    sessions: () => ({ get: () => session }),
    ntr: {
      messages: (_id, base) => base,
      onToolCompleted: sink => { toolSink = sink; return () => { toolSink = undefined } },
    },
    ntrAgent: () => agent,
    record: {
      read: async () => record,
      append: async (_session, patch: AcpAdvisorSessionPatch) => {
        const next: AcpAdvisorSessionConfig = { ...(record ?? {}) }
        if (patch.enabled !== undefined) {
          if (patch.enabled === null) delete next.enabled
          else next.enabled = patch.enabled
        }
        if (patch.route !== undefined) {
          if (patch.route === null) delete next.route
          else next.route = patch.route
        }
        record = next
        return true
      },
    },
  }
  const service = new AcpAdvisorService(host)
  service.attach()
  listeners.get('session/event')?.(session as never, { type: 'turn/start', data: { turn: 1 } } as never)
  const flush = async () => { await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 10)) }
  return {
    service,
    settings,
    session,
    agent,
    pending,
    hub,
    tool: () => { toolSink?.(session.id) },
    flush,
    dispose: () => service.dispose(),  }
}

describe('advisor runtime UX — NTR control mocks', () => {
  it('stops an in-flight review when the user turns this conversation off', async () => {
    const mock = makeNtrAudit({
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      nativeDefaultEnabled: true,
      mode: 'proactive',
      model: { provider: 'p', model: 'm' },
      reviewEveryToolCalls: 3,
      deliveryReview: false,
    })
    mock.tool(); mock.tool(); mock.tool()
    await mock.flush()
    expect(mock.pending).toHaveLength(1)
    await mock.service.setSession(mock.session.id, false)
    mock.pending[0].respond(JSON.stringify({ verdict: 'advice', advice: 'Change the answer after the switch was turned off.' }))
    await mock.flush()
    expect(mock.agent.steered).toEqual([])
    mock.dispose()
  })

  it('starts cadence from enablement instead of spending tools completed while off', async () => {
    const mock = makeNtrAudit({
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      mode: 'proactive',
      model: { provider: 'p', model: 'm' },
      reviewEveryToolCalls: 3,
      nativeDefaultEnabled: false,
      deliveryReview: false,
    })
    mock.tool(); mock.tool(); mock.tool()
    await mock.flush()
    expect(mock.pending).toHaveLength(0)
    await mock.service.setSession(mock.session.id, true)
    mock.tool()
    await mock.flush()
    expect(mock.pending).toHaveLength(0)
    mock.dispose()
  })

  it('does not start a new review after the user turns this conversation off', async () => {
    const mock = makeNtrAudit({
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      nativeDefaultEnabled: true,
      mode: 'proactive',
      model: { provider: 'p', model: 'm' },
      reviewEveryToolCalls: 3,
      deliveryReview: false,
    })
    await mock.service.setSession(mock.session.id, false)
    mock.tool(); mock.tool(); mock.tool()
    await mock.flush()
    expect(mock.pending).toHaveLength(0)
    mock.dispose()
  })

  it('stops an in-flight review when the global switch turns off', async () => {
    const mock = makeNtrAudit({
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      nativeDefaultEnabled: true,
      mode: 'proactive',
      model: { provider: 'p', model: 'm' },
      reviewEveryToolCalls: 3,
      deliveryReview: false,
    })
    mock.tool(); mock.tool(); mock.tool()
    await mock.flush()
    expect(mock.pending).toHaveLength(1)
    const events: unknown[] = []
    mock.hub.subscribe(event => { events.push(event) })
    mock.settings.enabled = false
    mock.pending[0].respond(JSON.stringify({ verdict: 'advice', advice: 'Intervene after the global switch was turned off.' }))
    await mock.flush()
    expect(mock.agent.steered).toEqual([])
    const log = events.find(event => (event as { advisor?: { outcome?: string } }).advisor?.outcome === 'advice') as {
      advisor?: { deliveryStatus?: unknown; failureReason?: unknown; quiet?: unknown }
    } | undefined
    expect(log?.advisor?.deliveryStatus).toBe('dropped')
    expect(String(log?.advisor?.failureReason)).toContain('disabled')
    expect((log as { quiet?: unknown } | undefined)?.quiet).toBeUndefined()
    mock.dispose()
  })

  it('explains a native delivery hold before it blocks the final reply', async () => {
    const session: AdvisorSessionLike = {
      id: 'native-audit', header: {}, deriveMessages: () => [],
    }
    const steered: unknown[] = []
    const agent = { session, steer(message: unknown) { steered.push(message) } }
    const listeners = new Map<string, (...args: never[]) => unknown>()
    const pending: PendingReview[] = []
    const hub = new EventHub()
    const events: unknown[] = []
    hub.subscribe(event => { events.push(event) })
    const llm: AdvisorLlmLike = {
      stream(request) {
        const item: PendingReview = { request: request as unknown as Record<string, unknown>, respond: () => {} }
        pending.push(item)
        return (async function* (): AsyncIterable<AdvisorLlmChunk> {
          const text = await new Promise<string>(resolve => { item.respond = resolve })
          yield { type: 'text-delta', index: 0, text }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    }
    const service = new AcpAdvisorService({
      hub,
      settings: () => ({
        ...DEFAULT_ADVISOR_SETTINGS,
        enabled: true,
        nativeDefaultEnabled: true, mode: 'proactive', model: { provider: 'p', model: 'm' }, deliveryReview: true,
      }),
      getLlm: () => llm,
      onEvent: (name, listener) => { listeners.set(name, listener); return () => {} },
      sessions: () => ({ get: () => session }),
    })
    service.attach()
    const preStep = listeners.get('agent/pre-step') as unknown as (payload: unknown, next: () => Promise<unknown>) => Promise<unknown>
    await preStep({ agent, turn: 1, step: 1, messages: [] }, async () => ({ kind: 'enter', messages: [] }))
    const stopping = listeners.get('agent/turn-stopping') as unknown as (payload: unknown) => Promise<void>
    const hold = stopping({ agent, turn: 1 })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(pending).toHaveLength(1)
    expect(events).toContainEqual(expect.objectContaining({
      type: 'advisor/reviewing', active: true, phase: 'final',
    }))
    pending[0].respond(JSON.stringify({ verdict: 'advice', advice: 'Recheck the final answer.' }))
    await hold
    expect(steered).toHaveLength(1)
    service.dispose()
  })

  it('records why advice was produced and where it was delivered', async () => {
    const mock = makeNtrAudit({
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      nativeDefaultEnabled: true,
      mode: 'proactive',
      model: { provider: 'p', model: 'm' },
      reviewEveryToolCalls: 3,
      deliveryReview: false,
    })
    const events: unknown[] = []
    mock.hub.subscribe(event => { events.push(event) })
    mock.tool(); mock.tool(); mock.tool()
    await mock.flush()
    mock.pending[0].respond(JSON.stringify({ verdict: 'advice', advice: 'Restore the requested range.' }))
    await mock.flush()
    const log = events.find(event => (event as { advisor?: { outcome?: string } }).advisor?.outcome === 'advice') as {
      advisor?: { trigger?: unknown; delivery?: unknown; deliveryStatus?: unknown; advice?: unknown }
    } | undefined
    expect(log?.advisor?.trigger).toBe('tool-cadence')
    expect(log?.advisor?.delivery).toBe('mid-turn')
    expect(log?.advisor?.deliveryStatus).toBe('injected')
    expect(log?.advisor?.advice).toBe('Restore the requested range.')
    mock.dispose()
  })

  it('records a failed delivery instead of claiming the advice was injected', async () => {
    const mock = makeNtrAudit({
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      nativeDefaultEnabled: true,
      mode: 'proactive',
      model: { provider: 'p', model: 'm' },
      reviewEveryToolCalls: 3,
      deliveryReview: false,
    })
    const events: unknown[] = []
    mock.hub.subscribe(event => { events.push(event) })
    mock.agent.steer = () => { throw new Error('steer refused') }
    mock.tool(); mock.tool(); mock.tool()
    await mock.flush()
    mock.pending[0].respond(JSON.stringify({ verdict: 'advice', advice: 'Restore the requested range.' }))
    await mock.flush()
    expect(mock.agent.steered).toEqual([])
    const log = events.find(event => (event as { advisor?: { outcome?: string } }).advisor?.outcome === 'advice') as {
      advisor?: { deliveryStatus?: unknown; failureReason?: unknown; advice?: unknown }
      quiet?: unknown
    } | undefined
    expect(log?.advisor?.deliveryStatus).toBe('failed')
    expect(String(log?.advisor?.failureReason)).toContain('steer refused')
    expect(log?.advisor?.advice).toBe('Restore the requested range.')
    expect(log?.quiet).toBeUndefined()
    mock.dispose()
  })

  it('tests advisor connectivity without injecting into a real session', async () => {
    const mock = makeNtrAudit({
      ...DEFAULT_ADVISOR_SETTINGS,
      mode: 'proactive',
      model: { provider: 'p', model: 'm' },
    })
    const testing = mock.service.test()
    await mock.flush()
    expect(mock.pending).toHaveLength(1)
    expect(JSON.stringify(mock.pending[0].request.messages)).toContain('synthetic request')
    mock.pending[0].respond(JSON.stringify({ verdict: 'no_concerns' }))
    const result = await testing
    expect(result).toMatchObject({ ok: true, outcome: 'no_concerns' })
    expect(mock.agent.steered).toEqual([])
    expect((await mock.service.sessionState(mock.session.id))?.activity).toBeUndefined()
    mock.dispose()
  })

  it('reports malformed verdict text as a failed review instead of intervening', async () => {
    const mock = makeNtrAudit({
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      nativeDefaultEnabled: true,
      mode: 'proactive',
      model: { provider: 'p', model: 'm' },
      reviewEveryToolCalls: 3,
      deliveryReview: false,
    })
    const events: unknown[] = []
    mock.hub.subscribe(event => { events.push(event) })
    mock.tool(); mock.tool(); mock.tool()
    await mock.flush()
    mock.pending[0].respond('I think everything is fine.')
    await mock.flush()
    expect(mock.agent.steered).toEqual([])
    const log = events.find(event => (event as { advisor?: { outcome?: string } }).advisor?.outcome === 'protocol_error') as {
      advisor?: { deliveryStatus?: unknown; advice?: unknown; detail?: unknown }
    } | undefined
    expect(log).toBeDefined()
    expect(log?.advisor?.deliveryStatus).toBeUndefined()
    expect(log?.advisor?.advice).toBeUndefined()
    expect(String(log?.advisor?.detail)).toContain('invalid JSON')
    mock.dispose()
  })

})
