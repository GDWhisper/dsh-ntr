/**
 * ACP advisor channel (stage 2) specs: drive the real AcpAdvisorService with a
 * scripted fake ACP port (startSession / config / prompt / hub events), so no
 * agent process is spawned.
 */
import { describe, expect, it } from 'vitest'
import { AcpAdvisorService } from '../src/bridge.ts'
import type { AcpAdvisorHost, AdvisorAcpPort, AdvisorAgentLike, AdvisorSessionLike } from '../src/bridge.ts'
import { EventHub } from '../src/impl.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'
import type { AcpAdvisorCallLog, AcpAdvisorSessionConfig, AcpAdvisorSettings, AcpDelegatePolicy, AcpEvent, AcpStartSessionOpts } from '../src/protocol.ts'

interface FakeBehavior {
  kind?: 'advice' | 'no_concerns' | 'empty' | 'hang'
  text?: string
  startError?: string
  promptError?: string
  turnError?: string
  stopReason?: string
  configOptions?: unknown
  delayMs?: number
  usage?: Array<Record<string, unknown>>
  closeError?: string
}

const DEFAULT_CONFIG_OPTIONS = [
  {
    configId: 'model', category: 'model', name: 'Model', currentValue: 'm1',
    options: [{ value: 'm1', name: 'M1' }, { value: 'm2', name: 'M2' }],
  },
  {
    configId: 'thought_level', category: 'thought_level', name: 'Thinking', currentValue: 'low',
    options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
  },
]

class FakeAcpPort implements AdvisorAcpPort {
  readonly calls = {
    starts: [] as Array<{ agentId: string; cwd: string | undefined; opts: AcpStartSessionOpts | undefined }>,
    policies: [] as Array<{ sessionId: string; policy: AcpDelegatePolicy }>,
    options: [] as string[],
    configs: [] as Array<{ sessionId: string; configId: string; value: string }>,
    prompts: [] as Array<{ sessionId: string; text: string }>,
    cancels: [] as string[],
    closes: [] as string[],
    statuses: [] as Array<string | undefined>,
  }
  private readonly hub = new EventHub()
  private readonly sessions = new Map<string, {
    agentId: string
    seq: number
    behavior: FakeBehavior | undefined
    entries: Array<{ seq: number; update: unknown }>
  }>()
  private seq = 0

  constructor(
    private readonly behaviors: Record<string, FakeBehavior | FakeBehavior[]> = {},
    private readonly agents: Record<string, { command?: string } | undefined> = { cb: { command: 'fake-acp' } },
    private readonly statuses: Array<string | undefined> = [],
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
    this.sessions.set(sessionId, { agentId, seq: 0, behavior, entries: [] })
    return { sessionId, cwd: cwd ?? '/agent-default' }
  }

  setPermissionPolicy(sessionId: string, policy: AcpDelegatePolicy): void {
    this.calls.policies.push({ sessionId, policy })
  }

  sessionOptions(sessionId: string) {
    this.calls.options.push(sessionId)
    const session = this.sessions.get(sessionId)
    return { configOptions: session?.behavior?.configOptions ?? DEFAULT_CONFIG_OPTIONS }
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
    void this.play(sessionId, session, behavior)
    return { turnId: `turn-${sessionId}` }
  }

  private async play(
    sessionId: string,
    session: { seq: number; behavior: FakeBehavior | undefined },
    behavior: FakeBehavior,
  ): Promise<void> {
    if (behavior.kind === 'hang') return
    if (behavior.delayMs !== undefined) await new Promise(resolve => setTimeout(resolve, behavior.delayMs))
    if (behavior.kind === 'advice') {
      this.emitUpdate(sessionId, session, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: JSON.stringify({ verdict: 'advice', advice: behavior.text ?? 'Please check the requested range.' }) },
      })
    } else if (behavior.kind === 'no_concerns') {
      this.emitUpdate(sessionId, session, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: behavior.text ?? 'NO_CONCERNS' },
      })
    }
    for (const update of behavior.usage ?? []) this.emitUpdate(sessionId, session, update)
    if (behavior.turnError !== undefined) {
      this.hub.broadcast({ type: 'turn/end', sessionId, turnId: 't', error: behavior.turnError })
      return
    }
    this.hub.broadcast({ type: 'turn/end', sessionId, turnId: 't', stopReason: behavior.stopReason ?? 'end_turn' })
  }

  private emitUpdate(sessionId: string, session: { seq: number; entries: Array<{ seq: number; update: unknown }> }, update: unknown): void {
    session.seq += 1
    session.entries.push({ seq: session.seq, update })
    this.hub.broadcast({ type: 'session/update', sessionId, seq: session.seq, update: update as never })
  }

  async cancel(sessionId: string): Promise<void> {
    this.calls.cancels.push(sessionId)
  }

  async closeSession(sessionId: string): Promise<void> {
    this.calls.closes.push(sessionId)
    const behavior = this.sessions.get(sessionId)?.behavior
    if (behavior?.closeError !== undefined) throw new Error(behavior.closeError)
  }

  transcript(sessionId: string, afterSeq = 0): { entries: Array<{ seq: number; update: unknown }> } {
    const session = this.sessions.get(sessionId)
    return { entries: (session?.entries ?? []).filter(entry => entry.seq > afterSeq) }
  }

  subscribe(sink: (event: AcpEvent) => void): () => void {
    return this.hub.subscribe(sink)
  }

  async readWorkspaceStatus(): Promise<string | undefined> {
    const next = this.statuses.length === 0 ? undefined : this.statuses.shift()
    this.calls.statuses.push(next)
    return next
  }
}

interface FakeSession extends AdvisorSessionLike {
  messages: Array<Record<string, unknown>>
  header: { cwd?: string; origin?: unknown; delegationDepth?: unknown; agentPreset?: unknown }
}

function makeSession(cwd: string | undefined = '/workspace'): FakeSession {
  const session: FakeSession = {
    header: { ...(cwd === undefined ? {} : { cwd }) },
    messages: [],
    snapshotEvents: () => [],
    deriveMessages: () => session.messages as never,
  }
  return session
}

function makeAgent(session: FakeSession): AdvisorAgentLike & { steered: unknown[] } {
  const steered: unknown[] = []
  return {
    session,
    steered,
    steer: (message: unknown) => { steered.push(message); session.messages.push(message as Record<string, unknown>) },
  }
}

function makeHarness(options: {
  settings?: Partial<AcpAdvisorSettings>
  behaviors?: Record<string, FakeBehavior | FakeBehavior[]>
  agents?: Record<string, { command?: string } | undefined>
  statuses?: Array<string | undefined>
  readWorkspaceDiff?: (cwd: string | undefined, signal?: AbortSignal) => Promise<string | undefined>
  record?: boolean | AcpAdvisorSessionConfig | undefined
} = {}) {
  const settings: AcpAdvisorSettings = {
    ...DEFAULT_ADVISOR_SETTINGS,
    enabled: true,
    mode: 'proactive',
    channel: 'acp',
    acp: { agentId: 'cb', model: 'm1' },
    reviewEverySteps: 3,
    nativeDefaultEnabled: true,
    ...options.settings,
  }
  const hub = new EventHub()
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  const listeners = new Map<string, (...args: never[]) => unknown>()
  const port = new FakeAcpPort(options.behaviors ?? {}, options.agents ?? { cb: { command: 'fake-acp' } }, options.statuses ?? [])
  let idSeq = 0
  const host: AcpAdvisorHost = {
    hub,
    settings: () => settings,
    getLlm: () => undefined,
    onEvent: (name, listener) => {
      listeners.set(name, listener)
      return () => { listeners.delete(name) }
    },
    sessions: () => ({ get: () => undefined }),
    readWorkspaceDiff: options.readWorkspaceDiff ?? (async () => undefined),
    acp: port,
    newId: () => `relay-${String(++idSeq)}`,
    record: {
      read: async () => typeof options.record === 'boolean' ? { enabled: options.record } : options.record,
      append: async () => true,
    },
  }
  const service = new AcpAdvisorService(host)
  const dispose = service.attach()
  return { service, settings, hub, events, listeners, port, dispose }
}

async function preStep(
  harness: ReturnType<typeof makeHarness>,
  agent: AdvisorAgentLike,
  turn: number,
  step: number,
  signal: AbortSignal = new AbortController().signal,
  messages: unknown[] = [],
): Promise<{ kind: string; messages: Array<Record<string, unknown>> }> {
  const listener = harness.listeners.get('agent/pre-step')
  if (listener === undefined) throw new Error('no pre-step listener')
  return await (listener as unknown as (payload: unknown, next: () => Promise<unknown>) => Promise<{ kind: string; messages: Array<Record<string, unknown>> }>)(
    { agent, turn, step, signal, messages },
    async () => ({ kind: 'enter', messages }),
  )
}

async function turnStopping(harness: ReturnType<typeof makeHarness>, agent: AdvisorAgentLike, turn: number, signal: AbortSignal = new AbortController().signal): Promise<void> {
  const listener = harness.listeners.get('agent/turn-stopping')
  if (listener === undefined) throw new Error('no turn-stopping listener')
  await (listener as unknown as (payload: unknown) => Promise<void>)({ agent, turn, signal })
}

function inboxInserted(harness: ReturnType<typeof makeHarness>, agent: AdvisorAgentLike, source: { kind?: string; form?: string } | undefined): void {
  const listener = harness.listeners.get('agent/inbox/inserted')
  if (listener === undefined) throw new Error('no inbox listener')
  ;(listener as unknown as (payload: unknown) => void)({ agent, message: { source } })
}

function notices(events: readonly AcpEvent[]): Array<{ text: string; quiet?: boolean; advisor?: AcpAdvisorCallLog; level: string }> {
  return events.filter((event): event is Extract<AcpEvent, { type: 'agent/notice' }> => event.type === 'agent/notice')
}

async function until(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition never became true')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

describe('AcpAdvisorService — ACP channel review', () => {
  it('uses a session ACP selection even with an unconfigured native global default', async () => {
    const harness = makeHarness({
      settings: { mode: 'tool', channel: 'native', acp: undefined, model: undefined, nativeDefaultEnabled: false },
      record: { enabled: true, route: { channel: 'acp', acp: { agentId: 'cb', model: 'm1' } } },
      behaviors: { 'cb/m1': { kind: 'advice', text: 'Own ACP advice' } },
    })
    expect(await harness.service.consult(makeSession())).toContain('Own ACP advice')
    expect(harness.port.calls.starts).toHaveLength(1)
    expect(harness.port.calls.starts[0].agentId).toBe('cb')
    expect(harness.settings.channel).toBe('native')
    expect(harness.settings.acp).toBeUndefined()
    harness.dispose()
  })

  it('runs one ACP review in a temp session on cadence, sets the model and injects advice', async () => {
    const harness = makeHarness({
      settings: { deliveryReview: false },
      behaviors: {
        'cb/m1': {
          kind: 'advice',
          text: 'Fix the failing constraint.',
          usage: [
            {
              sessionUpdate: 'usage_update',
              _meta: {
                'codebuddy.ai/messageId': 'm-cache-1',
                usage: { inputTokens: 300, outputTokens: 25, cacheReadTokens: 240, cacheWriteTokens: 10 },
              },
            },
            {
              sessionUpdate: 'usage_update',
              _meta: {
                'codebuddy.ai/messageId': 'm-cache-2',
                usage: { inputTokens: 100, outputTokens: 5, cacheReadTokens: 80, cacheWriteTokens: 0 },
              },
            },
          ],
        },
      },
      readWorkspaceDiff: async () => 'diff --git a/x b/x',
    })
    const session = makeSession('/workspace')
    session.messages.push({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Keep the range 3-50.' }] })
    const agent = makeAgent(session)
    for (let step = 1; step <= 3; step += 1) await preStep(harness, agent, 1, step)
    expect(harness.port.calls.starts).toHaveLength(0)
    const decision = await preStep(harness, agent, 1, 4)
    expect(harness.port.calls.starts).toEqual([{
      agentId: 'cb',
      cwd: '/workspace',
      opts: { extraRoots: ['/workspace'], alignSpawnCwd: true, hidden: true },
    }])
    expect(harness.port.calls.policies).toHaveLength(1)
    expect(harness.port.calls.policies[0].policy).toMatchObject({ mode: 'auto', windowMs: 0 })
    expect(harness.port.calls.configs[0]).toMatchObject({ configId: 'model', value: 'm1' })
    expect(harness.port.calls.prompts).toHaveLength(1)
    const promptText = harness.port.calls.prompts[0].text
    expect(promptText).toContain('"verdict":"no_concerns"')
    expect(promptText).toContain('"verdict":"advice"')
    expect(promptText).toContain('may read files')
    expect(promptText).toContain('workspace as read-only')
    expect(promptText).toContain('Keep the range 3-50.')
    expect(promptText).toContain('<transcript>')
    expect(promptText).toContain('diff --git a/x b/x')
    expect(harness.port.calls.closes).toHaveLength(1)
    const relay = decision.messages[0]
    expect(relay.role).toBe('user')
    expect(relay.source).toEqual({ kind: 'dsh-ntr', form: 'relay' })
    expect((relay.content as Array<{ text: string }>)[0].text).toContain('Fix the failing constraint.')
    const log = notices(harness.events).find(entry => entry.advisor !== undefined)
    expect(log?.quiet).toBe(true)
    expect(log?.advisor).toMatchObject({
      outcome: 'advice',
      provider: 'cb',
      model: 'm1',
      inputTokens: 400,
      outputTokens: 30,
      cacheReadTokens: 320,
      cacheWriteTokens: 10,
    })
    expect(harness.events.some(event => event.type === 'advisor/reviewing' && event.active === true)).toBe(true)
  })

  it('runs a tool-mode consultation over the ACP channel with plain advice', async () => {
    const harness = makeHarness({
      settings: { mode: 'tool' },
      behaviors: { 'cb/m1': { kind: 'no_concerns', text: 'Ask the ACP advisor once.' } },
      readWorkspaceDiff: async () => 'diff --git a/y b/y',
    })
    const session = makeSession('/workspace')
    session.messages.push({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'What should I check?' }] })
    const agent = makeAgent(session)
    const text = await harness.service.consult(session)
    expect(text).toBe('Ask the ACP advisor once.')
    const promptText = harness.port.calls.prompts[0].text
    expect(promptText).toContain('Write your advice in this order:')
    expect(promptText).not.toContain('"verdict"')
    expect(promptText).toContain('What should I check?')
    expect(promptText).toContain('diff --git a/y b/y')
    expect(agent.steered).toEqual([])
    expect(session.messages).toHaveLength(1)
    const log = notices(harness.events).find(entry => entry.advisor !== undefined)
    expect(log?.advisor).toMatchObject({
      outcome: 'advice',
      trigger: 'tool-request',
      phase: 'consult',
      deliveryStatus: 'returned',
    })
  })

  it('treats NO_CONCERNS as silent and keeps the temp session hidden until cleanup', async () => {
    const harness = makeHarness({
      settings: { deliveryReview: false },
      behaviors: { 'cb/m1': { kind: 'no_concerns' } },
    })
    const agent = makeAgent(makeSession())
    let hiddenDuringPrompt = false
    const originalPrompt = harness.port.prompt.bind(harness.port)
    harness.port.prompt = async (sessionId, text) => {
      hiddenDuringPrompt = harness.service.hidesSession(sessionId)
      return await originalPrompt(sessionId, text)
    }
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(hiddenDuringPrompt).toBe(true)
    expect(harness.service.hidesSession('temp-1')).toBe(false)
    expect(agent.session.messages).toEqual([])
    const log = notices(harness.events).find(entry => entry.advisor !== undefined)
    expect(log?.quiet).toBe(true)
    expect(log?.advisor?.outcome).toBe('no_concerns')
  })

  it('injects delivery-time ACP advice through agent.steer and keeps a failed-close session hidden', async () => {
    const steerHarness = makeHarness({
      settings: { deliveryReview: true, reviewEverySteps: 10 },
      behaviors: { 'cb/m1': { kind: 'advice', text: 'The final reply misses the range.' } },
    })
    const steeringAgent = makeAgent(makeSession())
    await preStep(steerHarness, steeringAgent, 1, 1)
    await turnStopping(steerHarness, steeringAgent, 1)
    expect(steeringAgent.steered).toHaveLength(1)
    const relay = steeringAgent.steered[0] as { source?: unknown; content?: Array<{ text: string }> }
    expect(relay.source).toEqual({ kind: 'dsh-ntr', form: 'relay' })
    expect(relay.content?.[0].text).toContain('The final reply misses the range.')

    const closeHarness = makeHarness({
      settings: { deliveryReview: false },
      behaviors: { 'cb/m1': { kind: 'no_concerns', closeError: 'close refused' } },
    })
    const closeAgent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(closeHarness, closeAgent, 1, step)
    expect(closeHarness.port.calls.closes).toHaveLength(1)
    // The manager still holds the temp record; it stays hidden rather than leaking frames.
    expect(closeHarness.service.hidesSession('temp-1')).toBe(true)
  })

  it('does not review when the ACP selection is incomplete (channel is unconfigured)', async () => {
    const harness = makeHarness({
      settings: { channel: 'acp', acp: { agentId: 'cb' }, deliveryReview: false },
      behaviors: { 'cb/m1': { kind: 'advice' } },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 5; step += 1) await preStep(harness, agent, 1, step)
    await turnStopping(harness, agent, 1)
    expect(harness.port.calls.starts).toHaveLength(0)
    await expect(harness.service.sessionState('x')).resolves.toMatchObject({ configured: false })
  })
})

describe('AcpAdvisorService — ACP fallback, lock and failure handling', () => {
  it('skips a fast-failed primary, locks the fallback pair and never goes upward again', async () => {
    const harness = makeHarness({
      settings: {
        deliveryReview: false,
        acpFallbacks: [{ agentId: 'cb2', model: 'm2' }],
      },
      agents: { cb: { command: 'fake-acp' }, cb2: { command: 'fake-acp' } },
      behaviors: {
        cb: { startError: 'spawn failed' },
        'cb2/m2': [{ kind: 'no_concerns' }, { kind: 'no_concerns' }],
      },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(harness.port.calls.starts.map(call => call.agentId)).toEqual(['cb', 'cb2'])
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs.some(entry => entry.quiet !== true && entry.advisor?.detail?.includes('skipped'))).toBe(true)
    expect(logs.find(entry => entry.quiet === true)?.advisor).toMatchObject({ outcome: 'no_concerns', provider: 'cb2', model: 'm2' })
    for (let step = 5; step <= 7; step += 1) await preStep(harness, agent, 1, step)
    expect(harness.port.calls.starts.map(call => call.agentId)).toEqual(['cb', 'cb2', 'cb2'])
  })

  it('treats an unoffered model as a resolution failure and falls through', async () => {
    const harness = makeHarness({
      settings: {
        deliveryReview: false,
        acp: { agentId: 'cb', model: 'missing' },
        acpFallbacks: [{ agentId: 'cb2', model: 'm2' }],
      },
      agents: { cb: { command: 'fake-acp' }, cb2: { command: 'fake-acp' } },
      behaviors: { 'cb2/m2': { kind: 'no_concerns' } },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(harness.port.calls.starts.map(call => call.agentId)).toEqual(['cb', 'cb2'])
    expect(harness.port.calls.configs.some(call => call.value === 'missing')).toBe(false)
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs.some(entry => entry.advisor?.outcome === 'model_unavailable' && entry.advisor?.detail?.includes('skipped'))).toBe(true)
    expect(logs.find(entry => entry.quiet === true)?.advisor).toMatchObject({ outcome: 'no_concerns', provider: 'cb2' })
  })

  it('reports a full-chain failure once as a quiet log plus the overlay notice', async () => {
    const harness = makeHarness({
      settings: {
        deliveryReview: false,
        acpFallbacks: [{ agentId: 'cb2', model: 'm2' }],
      },
      agents: { cb: { command: 'fake-acp' }, cb2: { command: 'fake-acp' } },
      behaviors: {
        cb: { promptError: 'quota exceeded' },
        cb2: { turnError: 'agent exploded' },
      },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(harness.port.calls.starts.map(call => call.agentId)).toEqual(['cb', 'cb2'])
    const advisorLogs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(advisorLogs).toHaveLength(1)
    expect(advisorLogs[0].quiet).toBe(true)
    expect(advisorLogs[0].advisor?.outcome).toBe('provider_error')
    expect(harness.events.some(event => event.type === 'advisor/notice' && event.kind === 'chain_failed')).toBe(true)
    // Both temp sessions were closed.
    expect(harness.port.calls.closes.sort()).toEqual(['temp-1', 'temp-2'])
  })

  it('times out hard at timeoutMs, logs timed_out, and never tries the fallback', async () => {
    const harness = makeHarness({
      settings: {
        deliveryReview: false,
        timeoutMs: 30,
        acpFallbacks: [{ agentId: 'cb2', model: 'm2' }],
      },
      agents: { cb: { command: 'fake-acp' }, cb2: { command: 'fake-acp' } },
      behaviors: { cb: { kind: 'hang' }, cb2: { kind: 'advice' } },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 3; step += 1) await preStep(harness, agent, 1, step)
    const started = Date.now()
    const decision = await preStep(harness, agent, 1, 4)
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(decision.messages).toEqual([])
    expect(harness.port.calls.starts.map(call => call.agentId)).toEqual(['cb'])
    await until(() => harness.port.calls.cancels.length === 1 && harness.port.calls.closes.length === 1)
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs).toHaveLength(1)
    expect(logs[0].advisor?.outcome).toBe('timed_out')
    expect(logs[0].quiet).toBeUndefined()
    expect(harness.service.hidesSession('temp-1')).toBe(false)
  })

  it('flushes buffered skips as perceptible when a later candidate times out', async () => {
    const harness = makeHarness({
      settings: {
        deliveryReview: false,
        timeoutMs: 30,
        acpFallbacks: [{ agentId: 'cb2', model: 'm2' }],
      },
      agents: { cb: { command: 'fake-acp' }, cb2: { command: 'fake-acp' } },
      behaviors: { cb: { startError: 'spawn failed' }, cb2: { kind: 'hang' } },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    await until(() => harness.port.calls.cancels.length === 1 && harness.port.calls.closes.length === 1)
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs.some(entry => entry.quiet !== true && entry.advisor?.detail?.includes('skipped'))).toBe(true)
    expect(logs.some(entry => entry.quiet === true)).toBe(false)
    expect(logs.some(entry => entry.advisor?.outcome === 'timed_out')).toBe(true)
    // Timeout is not a full-chain failure: no overlay notice.
    expect(harness.events.some(event => event.type === 'advisor/notice')).toBe(false)
  })

  it('aborts an in-flight ACP review on real user input without a log', async () => {
    const harness = makeHarness({
      settings: { deliveryReview: false },
      behaviors: { 'cb/m1': [{ kind: 'advice', delayMs: 60 }, { kind: 'no_concerns' }] },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 3; step += 1) await preStep(harness, agent, 1, step)
    const pending = preStep(harness, agent, 1, 4)
    await until(() => harness.port.calls.prompts.length === 1)
    inboxInserted(harness, agent, { kind: 'user' })
    const decision = await pending
    expect(decision.messages).toEqual([])
    expect(notices(harness.events).filter(entry => entry.advisor !== undefined)).toHaveLength(0)
    await until(() => harness.port.calls.cancels.length === 1 && harness.port.calls.closes.length === 1)
  })

  it('downgrades an unsupported ACP effort, logs it and locks the downgraded level', async () => {
    const configOptions = [
      ...DEFAULT_CONFIG_OPTIONS.slice(0, 1),
      {
        configId: 'thought_level', category: 'thought_level', name: 'Thinking', currentValue: 'low',
        options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }],
      },
    ]
    const harness = makeHarness({
      settings: { deliveryReview: false, reasoningEffort: 'max' },
      behaviors: { 'cb/m1': { kind: 'no_concerns', configOptions } },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(harness.port.calls.configs.find(call => call.configId === 'thought_level')?.value).toBe('high')
    const downgradeLogs = () => notices(harness.events).filter(entry => entry.advisor?.detail?.includes('reasoning effort fallback') === true)
    expect(downgradeLogs()).toHaveLength(1)
    expect(downgradeLogs()[0].quiet).toBeUndefined()
    // Locked at the downgraded effort: the next review does not re-log or recompute.
    for (let step = 5; step <= 7; step += 1) await preStep(harness, agent, 1, step)
    expect(harness.port.calls.configs.filter(call => call.configId === 'thought_level').map(call => call.value)).toEqual(['high', 'high'])
    expect(downgradeLogs()).toHaveLength(1)
  })

  it('clears a locked effort that the model no longer offers instead of pretending it applied', async () => {
    const richOptions = [
      ...DEFAULT_CONFIG_OPTIONS.slice(0, 1),
      {
        configId: 'thought_level', category: 'thought_level', name: 'Thinking', currentValue: 'low',
        options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
      },
    ]
    const lowOnlyOptions = [
      ...DEFAULT_CONFIG_OPTIONS.slice(0, 1),
      {
        configId: 'thought_level', category: 'thought_level', name: 'Thinking', currentValue: 'low',
        options: [{ value: 'low', name: 'Low' }],
      },
    ]
    const harness = makeHarness({
      settings: { deliveryReview: false, reasoningEffort: 'high' },
      behaviors: {
        'cb/m1': [
          { kind: 'no_concerns', configOptions: richOptions },
          { kind: 'no_concerns', configOptions: lowOnlyOptions },
          { kind: 'no_concerns', configOptions: lowOnlyOptions },
        ],
      },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    for (let step = 5; step <= 7; step += 1) await preStep(harness, agent, 1, step)
    for (let step = 8; step <= 10; step += 1) await preStep(harness, agent, 1, step)
    expect(harness.port.calls.configs.filter(call => call.configId === 'thought_level').map(call => call.value)).toEqual(['high'])
  })
})

describe('AcpAdvisorService — ACP workspace visibility', () => {
  it('logs a perceptible workspace-changed notice when the status snapshots differ', async () => {
    const harness = makeHarness({
      settings: { deliveryReview: false },
      behaviors: { 'cb/m1': { kind: 'no_concerns' } },
      statuses: [' M tracked.txt\n', ' M tracked.txt\n?? advisor-made.txt\n'],
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    const workspaceLogs = notices(harness.events).filter(entry => entry.text.includes('顾问改动了工作区'))
    expect(workspaceLogs).toHaveLength(1)
    expect(workspaceLogs[0].quiet).toBeUndefined()
    expect(workspaceLogs[0].text.startsWith('顾问改动了工作区：')).toBe(true)
    expect(workspaceLogs[0].text).toContain('advisor-made.txt')
    // The review's own success log is still separate and quiet.
    expect(notices(harness.events).some(entry => entry.quiet === true && entry.advisor?.outcome === 'no_concerns')).toBe(true)
  })

  it('stays silent when the snapshots match and skips non-git workspaces', async () => {
    const same = makeHarness({
      settings: { deliveryReview: false },
      behaviors: { 'cb/m1': { kind: 'no_concerns' } },
    })
    same.port.readWorkspaceStatus = async () => ' M tracked.txt\n'
    const agentA = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(same, agentA, 1, step)
    expect(notices(same.events).some(entry => entry.text.includes('顾问改动了工作区'))).toBe(false)

    const plain = makeHarness({
      settings: { deliveryReview: false },
      behaviors: { 'cb/m1': { kind: 'no_concerns' } },
    })
    plain.port.readWorkspaceStatus = async () => undefined
    const agentB = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(plain, agentB, 1, step)
    expect(notices(plain.events).some(entry => entry.text.includes('顾问改动了工作区'))).toBe(false)
  })
})

describe('AcpAdvisorService — explicit ACP connectivity test', () => {
  it('hides the temporary session during the probe and skips workspace status probing', async () => {
    const harness = makeHarness({
      behaviors: { 'cb/m1': { kind: 'no_concerns', delayMs: 30 } },
      statuses: [' M first\n', ' M second\n'],
    })
    const testing = harness.service.test()
    await until(() => harness.port.calls.starts.length === 1)
    expect(harness.port.calls.starts[0]?.opts?.hidden).toBe(true)
    expect(harness.service.hidesSession('temp-1')).toBe(true)
    const result = await testing
    expect(result).toMatchObject({ ok: true, outcome: 'no_concerns' })
    expect(harness.service.hidesSession('temp-1')).toBe(false)
    // Test mode must not read (or report on) the default workspace's git status.
    expect(harness.port.calls.statuses).toHaveLength(0)
    expect(notices(harness.events).some(entry => entry.text.includes('顾问改动了工作区'))).toBe(false)
  })
})
