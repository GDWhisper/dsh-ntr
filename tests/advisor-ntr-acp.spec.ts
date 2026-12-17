/**
 * NTR advisor specs for the ACP agent channel (stage 4): drive the real
 * AcpAdvisorService with a scripted fake ACP port — NTR tool-call cadence,
 * transcript-tail prompt content, mid/final relay steering, user-priority
 * aborts, timeout, hidden-session markers and the ACP candidate chain/lock.
 */
import { describe, expect, it } from 'vitest'
import { AcpAdvisorService } from '../src/bridge.ts'
import type { AcpAdvisorHost, AdvisorAcpPort, AdvisorAgentLike, AdvisorSessionLike } from '../src/bridge.ts'
import { EventHub, buildAdvisorRelayText } from '../src/impl.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'
import type { AcpAdvisorSessionConfig, AcpAdvisorSessionPatch } from '../src/protocol.ts'
import type { AcpAdvisorCallLog, AcpAdvisorSettings, AcpDelegatePolicy, AcpEvent, AcpStartSessionOpts } from '../src/protocol.ts'

interface FakeBehavior {
  kind?: 'advice' | 'no_concerns'
  text?: string
  delayMs?: number
  hold?: Promise<void>
  configOptions?: unknown
  startError?: string
  promptError?: string
  turnError?: string
  stopReason?: string
}

function modelOptions(values: readonly string[] = ['m1', 'm2'], current = values[0] ?? 'm1'): unknown {
  return [
    {
      configId: 'model', category: 'model', name: 'Model', currentValue: current,
      options: values.map(value => ({ value, name: value.toUpperCase() })),
    },
  ]
}

class FakeAcpPort implements AdvisorAcpPort {
  readonly calls = {
    starts: [] as Array<{ agentId: string; cwd: string | undefined; opts: AcpStartSessionOpts | undefined }>,
    policies: [] as Array<{ sessionId: string; policy: AcpDelegatePolicy }>,
    configs: [] as Array<{ sessionId: string; configId: string; value: string }>,
    prompts: [] as Array<{ sessionId: string; text: string }>,
    cancels: [] as string[],
    closes: [] as string[],
  }
  private readonly hub = new EventHub()
  private readonly sessions = new Map<string, { agentId: string; behavior: FakeBehavior | undefined }>()
  private readonly cancelled = new Set<string>()
  private seq = 0

  constructor(
    private readonly behaviors: Record<string, FakeBehavior | FakeBehavior[]> = {},
    private readonly agents: Record<string, { command?: string } | undefined> = { cb: { command: 'fake-acp' } },
  ) {}

  private nextBehavior(key: string): FakeBehavior | undefined {
    const entry = this.behaviors[key]
    if (Array.isArray(entry)) return entry.length > 1 ? entry.shift() : entry[0]
    return entry
  }

  defOf(agentId: string): { command?: string } | undefined {
    return this.agents[agentId]
  }

  async startSession(agentId: string, cwd: string | undefined, opts?: AcpStartSessionOpts): Promise<{ sessionId: string; cwd: string }> {
    this.calls.starts.push({ agentId, cwd, opts })
    const behavior = this.nextBehavior(agentId)
    if (behavior?.startError !== undefined) throw new Error(behavior.startError)
    const sessionId = `temp-${String(++this.seq)}`
    this.sessions.set(sessionId, { agentId, behavior })
    return { sessionId, cwd: cwd ?? '/agent-default' }
  }

  setPermissionPolicy(sessionId: string, policy: AcpDelegatePolicy): void {
    this.calls.policies.push({ sessionId, policy })
  }

  sessionOptions(sessionId: string) {
    const session = this.sessions.get(sessionId)
    return { configOptions: session?.behavior?.configOptions ?? modelOptions() }
  }

  async setConfigOption(sessionId: string, configId: string, value: string): Promise<void> {
    this.calls.configs.push({ sessionId, configId, value })
    const session = this.sessions.get(sessionId)
    if (session === undefined) return
    if (configId === 'model') {
      const key = `${session.agentId}/${value}`
      if (this.behaviors[key] !== undefined) session.behavior = this.nextBehavior(key)
    }
  }

  async prompt(sessionId: string, text: string): Promise<{ turnId: string }> {
    this.calls.prompts.push({ sessionId, text })
    const session = this.sessions.get(sessionId)
    if (session === undefined) return { turnId: 't' }
    const behavior = session.behavior ?? {}
    if (behavior.promptError !== undefined) throw new Error(behavior.promptError)
    void this.play(sessionId, behavior)
    return { turnId: `turn-${sessionId}` }
  }

  private async play(sessionId: string, behavior: FakeBehavior): Promise<void> {
    if (behavior.hold !== undefined) await behavior.hold
    if (behavior.delayMs !== undefined) await new Promise(resolve => setTimeout(resolve, behavior.delayMs))
    if (this.cancelled.has(sessionId) || !this.sessions.has(sessionId)) return
    if (behavior.kind === 'advice') {
      this.hub.broadcast({
        type: 'session/update',
        sessionId,
        seq: 1,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: JSON.stringify({ verdict: 'advice', advice: behavior.text ?? 'Please check the requested range.' }) },
        } as never,
      })
    } else if (behavior.kind === 'no_concerns') {
      this.hub.broadcast({
        type: 'session/update',
        sessionId,
        seq: 1,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'NO_CONCERNS' },
        } as never,
      })
    }
    if (behavior.turnError !== undefined) {
      this.hub.broadcast({ type: 'turn/end', sessionId, turnId: 't', error: behavior.turnError })
      return
    }
    this.hub.broadcast({ type: 'turn/end', sessionId, turnId: 't', stopReason: behavior.stopReason ?? 'end_turn' })
  }

  async cancel(sessionId: string): Promise<void> {
    this.calls.cancels.push(sessionId)
    this.cancelled.add(sessionId)
  }

  async closeSession(sessionId: string): Promise<void> {
    this.calls.closes.push(sessionId)
    this.sessions.delete(sessionId)
  }

  transcript(_sessionId: string, _afterSeq = 0): { entries: Array<{ seq: number; update: unknown }> } {
    return { entries: [] }
  }

  subscribe(sink: (event: AcpEvent) => void): () => void {
    return this.hub.subscribe(sink)
  }

  async readWorkspaceStatus(): Promise<string | undefined> {
    return undefined
  }
}

interface FakeSession extends AdvisorSessionLike {
  id: string
  messages: Array<Record<string, unknown>>
  header: { origin?: unknown; delegationDepth?: unknown; cwd?: unknown; agentPreset?: unknown }
}

function makeSession(id = 'ntr-acp-1'): FakeSession {
  const session: FakeSession = {
    id,
    header: { cwd: '/workspace' },
    messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Keep the range 3-50.' }] }],
    snapshotEvents: () => [{ type: 'agent-preset/selected', data: { agentPreset: 'acp' } }],
    deriveMessages: () => session.messages as never,
  }
  return session
}

interface FakeAgent extends AdvisorAgentLike {
  session: FakeSession
  status: 'idle' | 'running'
  steered: unknown[]
}

function makeAgent(session: FakeSession, status: 'idle' | 'running' = 'running'): FakeAgent {
  const agent: FakeAgent = {
    session,
    status,
    steered: [],
    steer(message: unknown) {
      agent.steered.push(message)
      session.messages.push(message as Record<string, unknown>)
    },
  }
  return agent
}

const DEFAULT_TAIL: Array<Record<string, unknown>> = [
  { role: 'assistant', content: [{ type: 'tool-call', id: 'call-9', name: 'shell', arguments: '{"cmd":"echo hi"}' }] },
  { role: 'tool', toolCallId: 'call-9', isError: false, content: [{ type: 'text', text: 'TAIL-TOOL-OUTPUT' }] },
]

async function until(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition never became true')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise(resolve => setTimeout(resolve, 5))
}

function makeHarness(options: {
  settings?: Partial<AcpAdvisorSettings>
  tail?: Array<Record<string, unknown>>
  behaviors?: Record<string, FakeBehavior | FakeBehavior[]>
  agents?: Record<string, { command?: string } | undefined>
  record?: boolean | AcpAdvisorSessionConfig
} = {}) {
  const settings: AcpAdvisorSettings = {
    ...DEFAULT_ADVISOR_SETTINGS,
    enabled: true,
    mode: 'proactive',
    channel: 'acp',
    acp: { agentId: 'cb', model: 'm1' },
    reviewEveryToolCalls: 3,
    deliveryReview: false,
    nativeDefaultEnabled: true,
    ...options.settings,
  }
  const hub = new EventHub()
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  const listeners = new Map<string, (...args: never[]) => unknown>()
  const sessionMap = new Map<string, FakeSession>()
  const agentMap = new Map<string, FakeAgent>()
  const tail = options.tail ?? DEFAULT_TAIL
  let toolSink: ((dshSessionId: string) => void) | undefined
  let recordValue: AcpAdvisorSessionConfig | undefined = typeof options.record === 'boolean' ? { enabled: options.record } : options.record
  let idSeq = 0
  const port = new FakeAcpPort(options.behaviors ?? {}, options.agents ?? { cb: { command: 'fake-acp' } })
  const host: AcpAdvisorHost = {
    hub,
    settings: () => settings,
    getLlm: () => undefined,
    onEvent: (name, listener) => {
      listeners.set(name, listener)
      return () => { listeners.delete(name) }
    },
    sessions: () => ({ get: (id: unknown) => sessionMap.get(String(id)) }),
    ntr: {
      messages: (_id, base) => [...base, ...tail] as never,
      onToolCompleted: sink => {
        toolSink = sink
        return () => { if (toolSink === sink) toolSink = undefined }
      },
    },
    ntrAgent: id => agentMap.get(id),
    acp: port,
    newId: () => `relay-${String(++idSeq)}`,
    record: {
      read: async () => recordValue,
      append: async (_session, patch: AcpAdvisorSessionPatch) => {
        const next: AcpAdvisorSessionConfig = { ...(recordValue ?? {}) }
        if (patch.enabled !== undefined) {
          if (patch.enabled === null) delete next.enabled
          else next.enabled = patch.enabled
        }
        if (patch.route !== undefined) {
          if (patch.route === null) delete next.route
          else next.route = patch.route
        }
        recordValue = next
        return true
      },
    },
  }
  const service = new AcpAdvisorService(host)
  const dispose = service.attach()
  const add = (session: FakeSession, status: 'idle' | 'running' = 'running'): FakeAgent => {
    const agent = makeAgent(session, status)
    sessionMap.set(session.id, session)
    agentMap.set(session.id, agent)
    return agent
  }
  const hostEvent = (name: string, payload: unknown): void => {
    listeners.get(name)?.(payload as never)
  }
  const sessionEvent = (session: FakeSession, event: unknown): void => {
    listeners.get('session/event')?.(session as never, event as never)
  }
  return {
    service,
    settings,
    events,
    port,
    add,
    hostEvent,
    dispose,
    emitTool: (dshSessionId: string) => { toolSink?.(dshSessionId) },
    turnStart: (session: FakeSession, turn: number) => sessionEvent(session, { type: 'turn/start', data: { turn } }),
    turnEnd: (session: FakeSession, turn: number, reason: unknown) => sessionEvent(session, { type: 'turn/end', data: { turn, reason } }),
    userInput: (agent: FakeAgent) => hostEvent('agent/inbox/inserted', { agent, message: { source: { kind: 'user' } } }),
  }
}

function advisorLogs(events: readonly AcpEvent[]): Array<{ text: string; quiet?: boolean; advisor?: AcpAdvisorCallLog }> {
  return events.filter((event): event is Extract<AcpEvent, { type: 'agent/notice' }> => event.type === 'agent/notice' && event.advisor !== undefined)
}

function reviewingFrames(events: readonly AcpEvent[]): Array<{ active: boolean }> {
  return events.filter((event): event is Extract<AcpEvent, { type: 'advisor/reviewing' }> => event.type === 'advisor/reviewing')
}

describe('AcpAdvisorService — NTR sessions × ACP agent channel', () => {
  it('runs through a hidden ACP temp session with the transcript tail and steers mid advice', async () => {
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    const harness = makeHarness({
      behaviors: { cb: { kind: 'advice', text: 'Restore the requested range.', hold } },
    })
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.port.calls.prompts.length === 1)

    expect(harness.port.calls.starts).toEqual([
      { agentId: 'cb', cwd: '/workspace', opts: { extraRoots: ['/workspace'], alignSpawnCwd: true, hidden: true } },
    ])
    expect(harness.port.calls.configs).toEqual([{ sessionId: 'temp-1', configId: 'model', value: 'm1' }])
    const prompt = harness.port.calls.prompts[0].text
    expect(prompt).toContain('You are an advisor to an AI agent')
    expect(prompt).toContain('may read files there to verify facts')
    expect(prompt).toContain('Keep the range 3-50.')
    expect(prompt).toContain('<tool_call name="shell">')
    expect(prompt).toContain('<tool_result name="shell" error="false">')
    expect(prompt).toContain('TAIL-TOOL-OUTPUT')
    expect(harness.service.hidesSession('temp-1')).toBe(true)
    expect(reviewingFrames(harness.events).at(-1)).toMatchObject({ active: true })

    release()
    await until(() => agent.steered.length === 1)
    const relay = agent.steered[0] as { role: string; source: Record<string, unknown>; content: Array<{ text: string }> }
    expect(relay.role).toBe('user')
    expect(relay.source).toEqual({ kind: 'dsh-ntr', form: 'relay' })
    expect(relay.content[0].text).toBe(buildAdvisorRelayText('Restore the requested range.', 'mid'))
    expect(harness.service.hidesSession('temp-1')).toBe(false)
    expect(harness.port.calls.closes).toContain('temp-1')
    expect(reviewingFrames(harness.events).at(-1)).toMatchObject({ active: false })
    const logs = advisorLogs(harness.events)
    expect(logs).toHaveLength(1)
    expect(logs[0].quiet).toBe(true)
    expect(logs[0].advisor).toMatchObject({ outcome: 'advice', provider: 'cb', model: 'm1' })
    harness.dispose()
  })

  it('passes NO_CONCERNS silently and resets the tool-call counter', async () => {
    const harness = makeHarness({ behaviors: { cb: { kind: 'no_concerns' } } })
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => advisorLogs(harness.events).length === 1)
    expect(agent.steered).toEqual([])
    const logs = advisorLogs(harness.events)
    expect(logs[0].quiet).toBe(true)
    expect(logs[0].advisor?.outcome).toBe('no_concerns')
    await until(() => harness.port.calls.closes.includes('temp-1'))
    expect(harness.service.hidesSession('temp-1')).toBe(false)

    harness.emitTool(session.id)
    harness.emitTool(session.id)
    await flush()
    expect(harness.port.calls.prompts).toHaveLength(1)
    harness.emitTool(session.id)
    await until(() => harness.port.calls.prompts.length === 2)
    harness.dispose()
  })

  it('aborts the in-flight ACP review on real user input: cancels and closes the temp session, never steers', async () => {
    const hold = new Promise<void>(() => {})
    const harness = makeHarness({ behaviors: { cb: { kind: 'advice', text: 'Too late.', hold } } })
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.port.calls.prompts.length === 1)
    expect(harness.service.hidesSession('temp-1')).toBe(true)

    harness.userInput(agent)
    await until(() => harness.port.calls.closes.includes('temp-1'))
    expect(harness.port.calls.cancels).toContain('temp-1')
    expect(agent.steered).toEqual([])
    expect(advisorLogs(harness.events)).toEqual([])
    expect(harness.service.hidesSession('temp-1')).toBe(false)
    expect(reviewingFrames(harness.events).at(-1)).toMatchObject({ active: false })

    // Count reset: two tools are not due, the third starts a fresh review.
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    await flush()
    expect(harness.port.calls.prompts).toHaveLength(1)
    harness.emitTool(session.id)
    await until(() => harness.port.calls.prompts.length === 2)
    harness.dispose()
  })

  it('times out a hung ACP review perceptibly, closes the temp session and never steers', async () => {
    const hold = new Promise<void>(() => {})
    const harness = makeHarness({ settings: { timeoutMs: 40 }, behaviors: { cb: { kind: 'advice', hold } } })
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => advisorLogs(harness.events).length === 1)
    const logs = advisorLogs(harness.events)
    expect(logs[0].quiet).toBeUndefined()
    expect(logs[0].advisor?.outcome).toBe('timed_out')
    await until(() => harness.port.calls.closes.includes('temp-1'))
    expect(harness.port.calls.cancels).toContain('temp-1')
    expect(agent.steered).toEqual([])
    expect(reviewingFrames(harness.events).at(-1)).toMatchObject({ active: false })
    harness.dispose()
  })

  it('holds late ACP advice for confirmation and steers a final-framed continuation after confirmation (Q10)', async () => {
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    const harness = makeHarness({ behaviors: { cb: { kind: 'advice', text: 'Late ACP advice.', hold } } })
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.port.calls.prompts.length === 1)
    harness.turnEnd(session, 1, { kind: 'completed' })
    agent.status = 'idle'
    await flush()
    expect(agent.steered).toEqual([])

    release()
    await until(() => advisorLogs(harness.events).some(log => log.advisor?.deliveryStatus === 'pending_confirmation'))
    expect(agent.steered).toEqual([])
    const pending = advisorLogs(harness.events).find(log => log.advisor?.deliveryStatus === 'pending_confirmation')
    await harness.service.settleAdvice(session.id, String(pending?.advisor?.reviewId ?? ''), true)
    await until(() => agent.steered.length === 1)
    const relay = agent.steered[0] as { source: Record<string, unknown>; content: Array<{ text: string }> }
    expect(relay.source).toEqual({ kind: 'dsh-ntr', form: 'relay' })
    expect(relay.content[0].text).toBe(buildAdvisorRelayText('Late ACP advice.', 'final'))
    const logs = advisorLogs(harness.events)
    expect(logs.some(log => log.quiet === true && log.advisor?.outcome === 'advice' && log.advisor.deliveryStatus === 'injected')).toBe(true)
    harness.dispose()
  })

  it('walks the ACP (agent, model) fallback chain and locks the first success', async () => {
    const harness = makeHarness({
      settings: { acpFallbacks: [{ agentId: 'fb', model: 'm2' }] },
      agents: { cb: { command: 'fake-acp' }, fb: { command: 'fake-fb' } },
      behaviors: {
        cb: { configOptions: modelOptions(['m2'], 'm2') },
        fb: { kind: 'advice', text: 'Fallback advisor advice.' },
      },
    })
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => agent.steered.length === 1)
    expect(harness.port.calls.starts.map(start => start.agentId)).toEqual(['cb', 'fb'])
    expect(harness.port.calls.closes).toEqual(expect.arrayContaining(['temp-1', 'temp-2']))
    const logs = advisorLogs(harness.events)
    const skip = logs.find(log => log.advisor?.detail?.includes('skipped') === true)
    expect(skip?.quiet).toBeUndefined()
    expect(skip?.advisor).toMatchObject({ outcome: 'model_unavailable', provider: 'cb', model: 'm1' })
    const success = logs.find(log => log.advisor?.outcome === 'advice')
    expect(success?.quiet).toBe(true)
    expect(success?.advisor).toMatchObject({ provider: 'fb', model: 'm2' })

    // The lock keeps the next review on the fallback pair only.
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => agent.steered.length === 2)
    expect(harness.port.calls.starts.map(start => start.agentId)).toEqual(['cb', 'fb', 'fb'])
    harness.dispose()
  })

  it('does not blame the advisor for workspace writes made by the reviewed NTR agent during the review', async () => {
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    const harness = makeHarness({ behaviors: { cb: { kind: 'advice', text: 'Check.', hold } } })
    let statusCalls = 0
    harness.port.readWorkspaceStatus = async () => {
      statusCalls += 1
      return statusCalls === 1 ? ' M tracked.txt\n' : ' M tracked.txt\n?? agent-edit.txt\n'
    }
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.port.calls.prompts.length === 1)
    // The reviewed NTR agent keeps working while the advisor is in flight.
    harness.emitTool(session.id)
    release()
    await until(() => agent.steered.length === 1)
    await flush()
    expect(statusCalls).toBe(2)
    expect(harness.events.some(event => event.type === 'agent/notice' && event.text.includes('顾问改动了工作区'))).toBe(false)
    harness.dispose()
  })

  it('keeps the workspace-changed notice for a quiet NTR review window', async () => {
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    const harness = makeHarness({ behaviors: { cb: { kind: 'advice', text: 'Check.', hold } } })
    let statusCalls = 0
    harness.port.readWorkspaceStatus = async () => {
      statusCalls += 1
      return statusCalls === 1 ? ' M tracked.txt\n' : ' M tracked.txt\n?? advisor-made.txt\n'
    }
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    harness.turnEnd(session, 1, { kind: 'completed' })
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    await until(() => harness.port.calls.prompts.length === 1)
    release()
    await until(() => agent.steered.length === 1)
    await flush()
    expect(statusCalls).toBe(2)
    const workspace = harness.events.find(event => event.type === 'agent/notice' && event.text.includes('顾问改动了工作区'))
    expect(workspace).toMatchObject({ level: 'error' })
    expect((workspace as { text: string }).text).toContain('advisor-made.txt')
    harness.dispose()
  })

  it('skips NTR reviews when the ACP selection is incomplete and reports configured for complete selections', async () => {
    const partial = makeHarness({ settings: { acp: { agentId: 'cb' } } })
    const partialSession = makeSession('ntr-partial')
    partial.add(partialSession)
    expect(await partial.service.sessionState(partialSession.id))
      .toMatchObject({ eligible: true, visible: true, ntr: true, configured: false })
    partial.turnStart(partialSession, 1)
    for (let i = 0; i < 3; i += 1) partial.emitTool(partialSession.id)
    await flush()
    expect(partial.port.calls.starts).toEqual([])
    expect(partial.port.calls.prompts).toEqual([])
    partial.dispose()

    const complete = makeHarness()
    const completeSession = makeSession('ntr-complete')
    complete.add(completeSession)
    expect(await complete.service.sessionState(completeSession.id))
      .toMatchObject({ eligible: true, visible: true, ntr: true, configured: true })
    complete.dispose()
  })
})
