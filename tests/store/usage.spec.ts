import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcpStore } from '../../src/client/store.ts'
import type { UiState } from '../../src/client/store.ts'
import { AGY_USAGE_POLL_MS, AGY_USAGE_STALE_MS, UsageService, usagePollAgents } from '../../src/client/store/usage.ts'
import type { UsageHost } from '../../src/client/store/usage.ts'
import type { AgentUsageResult, AgentView, SessionView } from '../../src/protocol.ts'

const result: AgentUsageResult = {
  agentId: 'agy',
  status: 'ok',
  fetchedAt: 1,
  groups: [{ name: 'Gemini', buckets: [{ id: 'gemini-5h', name: 'Five hour', window: '5h', remainingFraction: 0.5 }] }],
}

function usageResult(agentId: string): AgentUsageResult {
  return { ...result, agentId }
}

const agyAgent = (): AgentView => ({
  id: 'agy',
  title: 'Antigravity',
  command: 'agy',
  args: ['acp'],
  allowedCwdRoots: [],
  state: 'ready',
  liveSessions: [],
})

const agySession = (overrides: Partial<SessionView> = {}): SessionView => ({
  sessionId: 's1',
  agentId: 'agy',
  acpSessionId: 'a1',
  cwd: '/work',
  running: false,
  closed: false,
  ...overrides,
})

/** A mutable snapshot plus a recording `agent/usage` face (the service's own seams). */
function makeUsageHost(respond: (agentId: string, refresh: boolean) => Promise<AgentUsageResult> = async id => usageResult(id)) {
  const state = { agents: [], sessions: [], agentUsage: {}, loadingAgentUsage: {} } as unknown as UiState
  const calls: Array<{ agentId: string; refresh?: boolean }> = []
  let visible = true
  const host = {
    call: async <T>(_endpoint: string, payload?: unknown): Promise<T> => {
      const body = payload as { agentId: string; refresh?: boolean }
      calls.push(body)
      return (await respond(body.agentId, body.refresh === true)) as T
    },
    mutate: (patch: Partial<UiState>): void => { Object.assign(state, patch) },
    state: (): UiState => state,
    label: (zh: string): string => zh,
    visible: (): boolean => visible,
  } satisfies UsageHost
  return {
    host,
    state,
    calls,
    setVisible: (value: boolean): void => { visible = value },
    /** Fill the snapshot the poller derives from. */
    sessions: (sessions: SessionView[], agents: AgentView[] = [agyAgent()]): void => {
      Object.assign(state, { agents, sessions })
    },
  }
}

/**
 * Let pending promise chains settle under whichever timer implementation is in
 * force: a fake clock also fakes `setTimeout`, so a real 0 ms wait never fires.
 */
const flush = async (): Promise<void> => {
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0)
  else await new Promise(resolve => { setTimeout(resolve, 0) })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('usagePollAgents', () => {
  it('keeps an agent warm only while it is agy and has a live session', () => {
    const agents = [agyAgent()]
    expect(usagePollAgents({ agents, sessions: [agySession()] })).toEqual(['agy'])
    expect(usagePollAgents({ agents, sessions: [agySession({ released: true })] })).toEqual([])
    expect(usagePollAgents({ agents, sessions: [agySession({ closed: true })] })).toEqual([])
    expect(usagePollAgents({ agents: [{ ...agyAgent(), command: 'codebuddy' }], sessions: [agySession()] })).toEqual([])
    // Account scoped: two conversations of the same agent are one entry.
    expect(usagePollAgents({ agents, sessions: [agySession(), agySession({ sessionId: 's2' })] })).toEqual(['agy'])
  })
})

describe('UsageService cadence', () => {
  it('reads when a conversation starts and reuses that snapshot for five minutes', async () => {
    vi.useFakeTimers()
    const { host, calls, sessions } = makeUsageHost()
    const service = new UsageService(host)
    sessions([agySession()])
    service.sync(host.state())
    await flush()
    expect(calls).toHaveLength(1)
    // Opening the card (or switching back to the conversation) inside the
    // window renders what the page already holds and spawns nothing.
    await service.loadAgentUsage('agy')
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(AGY_USAGE_STALE_MS)
    await service.loadAgentUsage('agy')
    expect(calls).toHaveLength(2)
    service.dispose()
  })

  it('polls every ten minutes while the page is in front and pauses when it is hidden', async () => {
    vi.useFakeTimers()
    const { host, calls, sessions, setVisible } = makeUsageHost()
    const service = new UsageService(host)
    sessions([agySession()])
    service.sync(host.state())
    await flush()
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(AGY_USAGE_POLL_MS)
    expect(calls).toHaveLength(2)
    setVisible(false)
    await vi.advanceTimersByTimeAsync(AGY_USAGE_POLL_MS)
    expect(calls).toHaveLength(2)
    setVisible(true)
    await vi.advanceTimersByTimeAsync(AGY_USAGE_POLL_MS)
    expect(calls).toHaveLength(3)
    service.dispose()
  })

  it('drops the snapshot once the last conversation of that agent releases', async () => {
    vi.useFakeTimers()
    const { host, calls, sessions, state } = makeUsageHost()
    const service = new UsageService(host)
    sessions([agySession(), agySession({ sessionId: 's2' })])
    service.sync(host.state())
    await flush()
    expect(state.agentUsage.agy).toBeDefined()
    // One of two conversations releasing keeps the snapshot (the account is
    // still in use) …
    service.sync({ agents: [agyAgent()], sessions: [agySession(), agySession({ sessionId: 's2', released: true })] })
    expect(state.agentUsage.agy).toBeDefined()
    // … the last one releasing ends the cadence and forgets the numbers.
    service.sync({ agents: [agyAgent()], sessions: [agySession({ released: true })] })
    expect(state.agentUsage.agy).toBeUndefined()
    await vi.advanceTimersByTimeAsync(AGY_USAGE_POLL_MS * 2)
    expect(calls).toHaveLength(1)
    service.dispose()
  })

  it('does not let a read that lands after the release revive the snapshot', async () => {
    vi.useFakeTimers()
    let settle: ((value: AgentUsageResult) => void) | undefined
    const { host, sessions, state } = makeUsageHost(() => new Promise(resolve => { settle = resolve }))
    const service = new UsageService(host)
    sessions([agySession()])
    service.sync(host.state())
    service.sync({ agents: [agyAgent()], sessions: [agySession({ released: true })] })
    settle?.(usageResult('agy'))
    await flush()
    expect(state.agentUsage.agy).toBeUndefined()
    expect(state.loadingAgentUsage.agy).toBeUndefined()
    service.dispose()
  })

  it('counts a failed read as an attempt instead of respawning on every open', async () => {
    vi.useFakeTimers()
    const { host, calls, sessions } = makeUsageHost(async () => { throw new Error('network unavailable') })
    const service = new UsageService(host)
    sessions([agySession()])
    service.sync(host.state())
    await flush()
    expect(calls).toHaveLength(1)
    await service.loadAgentUsage('agy')
    await service.loadAgentUsage('agy')
    expect(calls).toHaveLength(1)
    service.dispose()
  })

  it('stays torn down: a frame reaching a disposed service starts no second poller', async () => {
    vi.useFakeTimers()
    const { host, calls, sessions } = makeUsageHost()
    const service = new UsageService(host)
    sessions([agySession()])
    service.sync(host.state())
    await flush()
    expect(calls).toHaveLength(1)
    service.dispose()
    // A hot-reloaded bundle's old store can still see frames on its open stream.
    sessions([agySession({ sessionId: 's2' })])
    service.sync(host.state())
    await service.loadAgentUsage('agy', true)
    await vi.advanceTimersByTimeAsync(AGY_USAGE_POLL_MS * 2)
    expect(calls).toHaveLength(1)
  })

  it('restarts the passive clock after a user gesture instead of racing it', async () => {
    vi.useFakeTimers()
    const { host, calls, sessions } = makeUsageHost()
    const service = new UsageService(host)
    sessions([agySession()])
    service.sync(host.state())
    await flush()
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    // The refresh button at t=4m: one read, and the passive clock moves to t=14m.
    await service.loadAgentUsage('agy', true)
    expect(calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    expect(calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    expect(calls).toHaveLength(3)
    service.dispose()
  })

  it('lets the next conversation read at once while the previous read is still in flight', async () => {
    vi.useFakeTimers()
    const settles: Array<(value: AgentUsageResult) => void> = []
    const { host, calls, sessions, state } = makeUsageHost(() => new Promise(resolve => { settles.push(resolve) }))
    const service = new UsageService(host)
    sessions([agySession()])
    service.sync(host.state())
    service.sync({ agents: [agyAgent()], sessions: [agySession({ released: true })] })
    service.sync({ agents: [agyAgent()], sessions: [agySession()] })
    // The re-joined agent's pre-warm is NOT swallowed by the superseded read.
    expect(calls).toHaveLength(2)
    settles[0]?.(usageResult('agy'))
    await flush()
    expect(state.agentUsage.agy).toBeUndefined()
    settles[1]?.(usageResult('agy'))
    await flush()
    expect(state.agentUsage.agy).toEqual(usageResult('agy'))
    service.dispose()
  })
})

describe('AcpStore agy usage', () => {
  it('re-runs a refresh gesture that arrives while a read is in flight', async () => {
    vi.useFakeTimers()
    const resolvers: Array<(value: AgentUsageResult) => void> = []
    const { host, calls, state } = makeUsageHost(() => new Promise(resolve => { resolvers.push(resolve) }))
    const service = new UsageService(host)
    const first = service.loadAgentUsage('agy')
    await flush()
    expect(calls).toHaveLength(1)
    const refresh = service.loadAgentUsage('agy', true)
    await refresh
    await flush()
    expect(calls).toHaveLength(1)
    resolvers[0]?.(usageResult('agy'))
    await first
    await flush()
    expect(calls).toHaveLength(2)
    expect(calls[1]?.refresh).toBe(true)
    resolvers[1]?.(usageResult('agy'))
    await flush()
    expect(state.loadingAgentUsage.agy).toBe(false)
    service.dispose()
  })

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
    store.dispose()
  })

  it('keeps query failures inside the card state', async () => {
    const store = new AcpStore(async () => ({ ok: false, error: { code: 'unknown_endpoint', message: 'unknown endpoint agent/usage' } }), zh => zh)
    await store.loadAgentUsage('agy', true)
    expect(store.getSnapshot().agentUsage.agy).toMatchObject({ agentId: 'agy', status: 'error' })
    expect(store.getSnapshot().agentUsage.agy?.message).toContain('旧版本')
    expect(store.getSnapshot().loadingAgentUsage.agy).toBe(false)
    store.dispose()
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
    store.dispose()
  })

  it('warms the quota as soon as a live agy session is reported', async () => {
    const calls: Array<{ endpoint: string; payload: unknown }> = []
    const store = new AcpStore(async (_channel, endpoint, payload) => {
      calls.push({ endpoint, payload })
      return endpoint === 'agent/usage' ? { ok: true, value: result } : { ok: true, value: {} }
    }, zh => zh)
    const apply = (event: unknown): Promise<void> =>
      (store as unknown as { applyEvent(event: unknown): Promise<void> }).applyEvent(event)
    await apply({ type: 'agent/status', agentId: 'agy', state: 'ready', agent: agyAgent() })
    await apply({ type: 'session/created', session: agySession() })
    await flush()
    expect(calls.some(call => call.endpoint === 'agent/usage')).toBe(true)
    expect(store.getSnapshot().agentUsage.agy).toEqual(result)
    store.dispose()
  })

  it('tracks usageAvailable agents and applies pushed agent/usage events immediately', async () => {
    const v2Agent: AgentView = {
      id: 'qoder-cn-acp',
      title: 'Qoder CN (ACP v2)',
      command: 'qoder-agent-acp',
      args: [],
      allowedCwdRoots: [],
      state: 'ready',
      liveSessions: ['s1'],
      usageAvailable: true,
    }
    const v2Session: SessionView = { ...agySession(), agentId: 'qoder-cn-acp' }
    expect(usagePollAgents({ agents: [v2Agent], sessions: [v2Session] })).toEqual(['qoder-cn-acp'])
    const doubaoAgent: AgentView = { id: 'doubao', title: 'Doubao', command: 'doubao', args: ['acp', 'serve'], allowedCwdRoots: [], state: 'ready', liveSessions: ['s2'] }
    const doubaoSession: SessionView = { ...agySession(), agentId: 'doubao', sessionId: 's2' }
    expect(usagePollAgents({ agents: [doubaoAgent], sessions: [doubaoSession] })).toEqual(['doubao'])

    const initial: AgentUsageResult = { ...result, agentId: 'qoder-cn-acp' }
    const pushed: AgentUsageResult = { ...initial, groups: [{ name: 'Plan quota', buckets: [{ id: 'plan-usage', name: '10 / 100 credits', window: 'plan', remainingFraction: 0.9 }] }] }
    const store = new AcpStore(async (_channel, endpoint) => {
      return endpoint === 'agent/usage' ? { ok: true, value: initial } : { ok: true, value: {} }
    }, zh => zh)
    const apply = (event: unknown): Promise<void> =>
      (store as unknown as { applyEvent(event: unknown): Promise<void> }).applyEvent(event)
    await apply({ type: 'agent/status', agentId: 'qoder-cn-acp', state: 'ready', agent: v2Agent })
    await apply({ type: 'session/created', session: v2Session })
    await flush()
    await apply({ type: 'agent/usage', usage: pushed })
    expect(store.getSnapshot().agentUsage['qoder-cn-acp']).toEqual(pushed)
    // Unwarmed agents must not retain stray push snapshots.
    await apply({ type: 'agent/usage', usage: { ...pushed, agentId: 'ghost' } })
    expect(store.getSnapshot().agentUsage.ghost).toBeUndefined()
    store.dispose()
  })

  it('prevents stale in-flight pulls and out-of-order pushes from overwriting fresher data, and retries right after notReady', async () => {
    const v2Agent: AgentView = {
      id: 'qoder-cn-acp',
      title: 'Qoder CN (ACP v2)',
      command: 'qoder-agent-acp',
      args: [],
      allowedCwdRoots: [],
      state: 'ready',
      liveSessions: ['s1'],
      usageAvailable: true,
    }
    const v2Session: SessionView = { ...agySession(), agentId: 'qoder-cn-acp' }
    let calls = 0
    let settlePull!: (value: AgentUsageResult) => void
    const store = new AcpStore(async (_channel, endpoint) => {
      if (endpoint !== 'agent/usage') return { ok: true, value: {} }
      calls += 1
      if (calls === 1) return { ok: true, value: { agentId: 'qoder-cn-acp', status: 'error', groups: [], message: 'not ready', notReady: true } }
      return { ok: true, value: await new Promise<AgentUsageResult>(resolve => { settlePull = resolve }) }
    }, zh => zh)
    const apply = (event: unknown): Promise<void> =>
      (store as unknown as { applyEvent(event: unknown): Promise<void> }).applyEvent(event)

    // First pre-start read returns notReady: must NOT throttle the next read.
    await store.loadAgentUsage('qoder-cn-acp')
    expect(calls).toBe(1)
    await apply({ type: 'agent/status', agentId: 'qoder-cn-acp', state: 'ready', agent: v2Agent })
    await apply({ type: 'session/created', session: v2Session })
    expect(calls).toBe(2)

    // Newer push lands while the second pull is in flight.
    const fresher: AgentUsageResult = {
      agentId: 'qoder-cn-acp',
      status: 'ok',
      fetchedAt: 2_000,
      groups: [{ name: 'Plan quota', buckets: [{ id: 'plan-usage', name: '50 / 100 credits', window: 'plan', remainingFraction: 0.5 }] }],
    }
    await apply({ type: 'agent/usage', usage: fresher })
    // Older out-of-order push is dropped.
    await apply({ type: 'agent/usage', usage: { ...fresher, fetchedAt: 1_000, groups: [] } })
    expect(store.getSnapshot().agentUsage['qoder-cn-acp']).toEqual(fresher)
    // Stale pull settles after the push: must NOT overwrite fresher snapshot.
    settlePull({ ...fresher, fetchedAt: 1_500, groups: [] })
    await flush()
    expect(store.getSnapshot().agentUsage['qoder-cn-acp']).toEqual(fresher)
    store.dispose()
  })
})
