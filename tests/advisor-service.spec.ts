/**
 * Advisor host service specs: drive the real `AcpAdvisorService` through fake
 * host events (pre-step waterfall / turn-stopping / inbox / session events)
 * and a scripted fake LLM runtime. No real model call, no subprocess.
 */
import { describe, expect, it } from 'vitest'
import { AcpAdvisorService } from '../src/bridge.ts'
import type { AcpAdvisorHost, AdvisorAgentLike, AdvisorLlmChunk, AdvisorLlmLike, AdvisorSessionLike } from '../src/bridge.ts'
import { EventHub, advisorToolFailureText } from '../src/impl.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'
import { isolateStateDir } from './state-dir.ts'
import type { AcpAdvisorCallLog, AcpAdvisorSessionConfig, AcpAdvisorSessionPatch, AcpAdvisorSettings, AcpEvent } from '../src/protocol.ts'

interface FakeSession extends AdvisorSessionLike {
  messages: Array<Record<string, unknown>>
  header: { origin?: unknown; delegationDepth?: unknown; cwd?: unknown; agentPreset?: unknown }
}

const advice = (text: string): string => JSON.stringify({ verdict: 'advice', advice: text })

function makeSession(options: {
  origin?: unknown
  delegationDepth?: unknown
  cwd?: string
  presetEvents?: readonly unknown[]
} = {}): FakeSession {
  const session: FakeSession = {
    header: {
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      ...(options.delegationDepth === undefined ? {} : { delegationDepth: options.delegationDepth }),
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    },
    messages: [],
    snapshotEvents: () => options.presetEvents ?? [],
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

type StreamBehavior =
  | { kind: 'text'; text: string; usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number } }
  | { kind: 'error'; message?: string }
  | { kind: 'empty' }
  | { kind: 'hang' }

interface LlmScript {
  streamCalls: Array<Record<string, unknown>>
  resolveCalls: Array<{ provider: string; model: string }>
  behaviors: Record<string, StreamBehavior | StreamBehavior[]>
}

function makeLlm(options: {
  info?: Record<string, { contextWindow?: number; efforts?: string[]; inputModalities?: string[] }>
  behaviors: Record<string, StreamBehavior | StreamBehavior[]>
  providers?: Array<{ id: string; name?: string }>
  models?: Record<string, Array<{ id: string; name: string }>>
}): { llm: AdvisorLlmLike; script: LlmScript } {
  const script: LlmScript = { streamCalls: [], resolveCalls: [], behaviors: options.behaviors }
  const pick = (provider: string, model: string): StreamBehavior => {
    const entry = script.behaviors[`${provider}/${model}`]
    if (Array.isArray(entry)) return entry.length > 1 ? entry.shift() as StreamBehavior : entry[0]
    return entry ?? { kind: 'text', text: 'NO_CONCERNS' }
  }
  const llm: AdvisorLlmLike = {
    async resolveModelInfo(provider, model) {
      script.resolveCalls.push({ provider, model })
      const raw = options.info?.[`${provider}/${model}`]
      if (raw === undefined) return {}
      return {
        ...(raw.contextWindow === undefined ? {} : { context: { contextWindow: raw.contextWindow } }),
        ...(raw.efforts === undefined ? {} : { reasoning: { efforts: raw.efforts.map(id => ({ id })) } }),
        ...(raw.inputModalities === undefined ? {} : { inputModalities: raw.inputModalities }),
      }
    },
    stream(request) {
      script.streamCalls.push(request as unknown as Record<string, unknown>)
      const behavior = pick(String(request.provider), String(request.model))
      const signal = request.signal
      return (async function* (): AsyncIterable<AdvisorLlmChunk> {
        if (behavior.kind === 'hang') {
          await new Promise<void>((_, reject) => {
            const onAbort = (): void => { reject(new Error('aborted')) }
            if (signal?.aborted === true) { onAbort(); return }
            signal?.addEventListener('abort', onAbort, { once: true })
          })
          return
        }
        if (behavior.kind === 'error') {
          yield { type: 'finish', reason: { kind: 'error', failure: { message: behavior.message ?? 'provider exploded', code: 'PROVIDER' } } }
          return
        }
        if (behavior.kind === 'empty') {
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: behavior.text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: behavior.text } }
        if (behavior.usage) yield { type: 'usage', usage: behavior.usage }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
    listProviders: () => options.providers ?? [{ id: 'p1', name: 'Provider One' }],
    async listModels(provider) {
      return options.models?.[provider] ?? [{ id: 'm1', name: 'Model One' }, { id: 'm2', name: 'Model Two' }]
    },
  }
  return { llm, script }
}

function makeHarness(options: {
  settings?: Partial<AcpAdvisorSettings>
  llm?: AdvisorLlmLike
  record?: boolean | null | AcpAdvisorSessionConfig | undefined
  sessions?: Map<string, unknown>
  readWorkspaceDiff?: (cwd: string | undefined, signal?: AbortSignal) => Promise<string | undefined>
} = {}) {
  const settings: AcpAdvisorSettings = {
    ...DEFAULT_ADVISOR_SETTINGS,
    enabled: true,
    mode: 'proactive',
    model: { provider: 'p1', model: 'm1' },
    nativeDefaultEnabled: true,
    reviewEverySteps: 3,
    ...options.settings,
  }
  const hub = new EventHub()
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  const listeners = new Map<string, (...args: never[]) => unknown>()
  const records: AcpAdvisorSessionPatch[] = []
  let recordValue: AcpAdvisorSessionConfig | undefined = typeof options.record === 'boolean' || options.record === null
    ? { enabled: options.record }
    : options.record === undefined ? undefined : { ...options.record }
  const sessionStore = options.sessions ?? new Map<string, unknown>()
  let idSeq = 0
  const host: AcpAdvisorHost = {
    hub,
    settings: () => settings,
    getLlm: () => options.llm,
    onEvent: (name, listener) => {
      listeners.set(name, listener)
      return () => { listeners.delete(name) }
    },
    sessions: () => ({ get: (id: unknown) => sessionStore.get(String(id)) }),
    readWorkspaceDiff: options.readWorkspaceDiff ?? (async () => undefined),
    newId: () => `relay-${String(++idSeq)}`,
    record: {
      read: async () => recordValue,
      append: async (_session, patch) => {
        records.push(patch)
        const next = { ...(recordValue ?? {}) }
        if (patch.enabled !== undefined) {
          if (patch.enabled === null) delete next.enabled
          else next.enabled = patch.enabled
        }
        if (patch.route !== undefined) {
          if (patch.route === null) delete next.route
          else next.route = patch.route
        }
        if (patch.reasoningEffort !== undefined) {
          if (patch.reasoningEffort === null) delete next.reasoningEffort
          else next.reasoningEffort = patch.reasoningEffort
        }
        recordValue = next
        return true
      },
    },
  }
  const service = new AcpAdvisorService(host)
  const dispose = service.attach()
  return {
    service,
    host,
    settings,
    hub,
    events,
    listeners,
    records,
    setRecord: (value: boolean | null | AcpAdvisorSessionConfig | undefined) => {
      recordValue = typeof value === 'boolean' || value === null ? { enabled: value } : value
    },
    dispose,
  }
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

function sessionEvent(harness: ReturnType<typeof makeHarness>, session: FakeSession, event: unknown): void {
  const listener = harness.listeners.get('session/event')
  if (listener === undefined) throw new Error('no session listener')
  ;(listener as unknown as (session: unknown, event: unknown) => void)(session, event)
}

function notices(events: readonly AcpEvent[]): Array<{ text: string; quiet?: boolean; advisor?: AcpAdvisorCallLog; level: string }> {
  return events.filter((event): event is Extract<AcpEvent, { type: 'agent/notice' }> => event.type === 'agent/notice')
}

function reviewingFrames(events: readonly AcpEvent[]): Array<{ active: boolean; startedAt?: number }> {
  return events.filter((event): event is Extract<AcpEvent, { type: 'advisor/reviewing' }> => event.type === 'advisor/reviewing')
}

describe('AcpAdvisorService — on-demand tool mode', () => {
  it('returns the tool-style advice as plain text and logs a returned consultation', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: 'Requirements: ...\nRisks: ...', usage: { inputTokens: 40, outputTokens: 8, cacheReadTokens: 32, cacheWriteTokens: 4 } } } })
    const session = makeSession()
    const sessions = new Map<string, unknown>([['s1', session]])
    const harness = makeHarness({ llm, sessions, settings: { mode: 'tool', deliveryReview: false } })
    const text = await harness.service.consult(session)
    expect(text).toBe('Requirements: ...\nRisks: ...')
    expect(script.streamCalls).toHaveLength(1)
    const call = script.streamCalls[0]
    expect(String(call.system)).toContain('Write your advice in this order:')
    expect(String(call.system)).not.toContain('{"verdict"')
    expect(call.tools).toBeUndefined()
    expect(session.messages).toEqual([])
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs).toHaveLength(1)
    expect(logs[0].quiet).toBe(true)
    expect(logs[0].advisor).toMatchObject({
      outcome: 'advice',
      trigger: 'tool-request',
      phase: 'consult',
      deliveryStatus: 'returned',
      advice: 'Requirements: ...\nRisks: ...',
      inputTokens: 40,
      outputTokens: 8,
      cacheReadTokens: 32,
      cacheWriteTokens: 4,
      provider: 'p1',
      model: 'm1',
    })
    expect(logs[0].text).toContain('(40→8 tokens, cache read 32, cache write 4)')
    const state = await harness.service.sessionState('s1')
    expect(state?.mode).toBe('tool')
    expect(state?.activity?.[0]).toMatchObject({
      trigger: 'tool-request',
      phase: 'consult',
      delivery: 'returned',
      outcome: 'advice',
      inputTokens: 40,
      outputTokens: 8,
      cacheReadTokens: 32,
      cacheWriteTokens: 4,
    })
  })

  it('does not run cadence reviews in tool mode and refuses consultations in proactive mode', async () => {
    const scripted = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: 'Requirement check.' } } })
    const toolHarness = makeHarness({ llm: scripted.llm, settings: { mode: 'tool', deliveryReview: true } })
    const toolAgent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(toolHarness, toolAgent, 1, step)
    await turnStopping(toolHarness, toolAgent, 1)
    expect(scripted.script.streamCalls).toHaveLength(0)
    expect(toolAgent.steered).toEqual([])

    const proactive = makeHarness({ llm: scripted.llm, settings: { mode: 'proactive' } })
    const text = await proactive.service.consult(makeSession())
    expect(text).toBe(advisorToolFailureText('disabled'))
    expect(scripted.script.streamCalls).toHaveLength(0)
  })

  it('aborts an in-flight consultation when the mode changes', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'hang' } } })
    const harness = makeHarness({ llm, settings: { mode: 'tool' } })
    const pending = harness.service.consult(makeSession())
    while (script.streamCalls.length === 0) await new Promise(resolve => setTimeout(resolve, 0))
    harness.settings.mode = 'proactive'
    harness.service.onSettingsChanged()
    expect(await pending).toBe(advisorToolFailureText('cancelled'))
  })

  it('restarts proactive cadence from zero after a mode round-trip', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: 'NO_CONCERNS' } } })
    const harness = makeHarness({ llm, settings: { mode: 'proactive', deliveryReview: false } })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 3; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(0)
    harness.settings.mode = 'tool'
    harness.service.onSettingsChanged()
    for (let step = 4; step <= 5; step += 1) await preStep(harness, agent, 2, step)
    expect(script.streamCalls).toHaveLength(0)
    harness.settings.mode = 'proactive'
    harness.service.onSettingsChanged()
    for (let step = 1; step <= 3; step += 1) await preStep(harness, agent, 3, step)
    expect(script.streamCalls).toHaveLength(0)
    await preStep(harness, agent, 3, 4)
    expect(script.streamCalls).toHaveLength(1)
  })

  it('maps an empty answer to the neutral protocol-error text with a perceptible log', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'empty' } } })
    const harness = makeHarness({ llm, settings: { mode: 'tool' } })
    const text = await harness.service.consult(makeSession())
    expect(text).toBe(advisorToolFailureText('protocol_error'))
    expect(script.streamCalls).toHaveLength(1)
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs.at(-1)?.advisor?.outcome).toBe('protocol_error')
    expect(logs.at(-1)?.quiet).toBeUndefined()
  })

  it('refuses a session whose own switch is off and a non-tool-mode call', async () => {
    const { llm, script } = makeLlm({ behaviors: {} })
    const harness = makeHarness({ llm, settings: { mode: 'tool', nativeDefaultEnabled: false } })
    expect(await harness.service.consult(makeSession())).toBe(advisorToolFailureText('disabled'))
    expect(script.streamCalls).toHaveLength(0)
  })

  it('reports tool eligibility for native root sessions only', async () => {
    const { llm } = makeLlm({ behaviors: {} })
    const harness = makeHarness({ llm, settings: { mode: 'tool' } })
    expect(await harness.service.toolEligible(makeSession(), 'native')).toBe(true)
    expect(await harness.service.toolEligible(makeSession(), 'ntr')).toBe(false)
    expect(await harness.service.toolEligible(makeSession({ origin: 'subagent' }), 'native')).toBe(false)
    harness.settings.mode = 'proactive'
    expect(await harness.service.toolEligible(makeSession(), 'native')).toBe(false)
  })

  it('invalidates the cached session kind when a blank session switches its preset', async () => {
    const { llm } = makeLlm({ behaviors: {} })
    const presetEvents: unknown[] = []
    const session = makeSession({ presetEvents })
    const harness = makeHarness({ llm, settings: { mode: 'tool' } })
    expect(await harness.service.toolEligible(session, 'native')).toBe(true)
    const selected = { type: 'agent-preset/selected', data: { agentPreset: 'acp' } }
    presetEvents.push(selected)
    sessionEvent(harness, session, selected)
    expect(await harness.service.toolEligible(session, 'native')).toBe(false)
    expect(await harness.service.toolEligible(session, 'ntr')).toBe(true)
  })
})

describe('AcpAdvisorService — mid-work review cadence', () => {
  it('reviews after N completed steps and injects advice through enter messages', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: advice('Fix the failing test first.'), usage: { inputTokens: 120, outputTokens: 30, cacheReadTokens: 90, cacheWriteTokens: 6 } } } })
    const session = makeSession()
    const harness = makeHarness({ llm, settings: { deliveryReview: false }, sessions: new Map<string, unknown>([['s1', session]]) })
    const agent = makeAgent(session)
    for (let step = 1; step <= 3; step += 1) {
      const decision = await preStep(harness, agent, 1, step)
      expect(decision.messages).toEqual([])
    }
    expect(script.streamCalls).toHaveLength(0)
    const decision = await preStep(harness, agent, 1, 4)
    expect(script.streamCalls).toHaveLength(1)
    const call = script.streamCalls[0]
    expect(call.provider).toBe('p1')
    expect(call.model).toBe('m1')
    expect(call.purpose).toBe('advisor')
    expect(call.tools).toBeUndefined()
    expect(call.sessionId).toBeUndefined()
    expect(String(call.system)).toContain('Reply with exactly the JSON object {"verdict":"no_concerns"}')
    const relay = decision.messages[0]
    expect(relay.role).toBe('user')
    expect(relay.source).toEqual({ kind: 'dsh-ntr', form: 'relay' })
    expect((relay.content as Array<{ text: string }>)[0].text).toContain('<advisor-review>')
    expect((relay.content as Array<{ text: string }>)[0].text).toContain('Fix the failing test first.')
    const frames = reviewingFrames(harness.events)
    expect(frames).toHaveLength(2)
    expect(frames[0].active).toBe(true)
    expect(typeof frames[0].startedAt).toBe('number')
    expect(frames[1]).toEqual({ type: 'advisor/reviewing', active: false })
    const log = notices(harness.events).find(entry => entry.advisor !== undefined)
    expect(log?.quiet).toBe(true)
    expect(log?.advisor).toMatchObject({
      outcome: 'advice',
      inputTokens: 120,
      outputTokens: 30,
      cacheReadTokens: 90,
      cacheWriteTokens: 6,
      provider: 'p1',
      model: 'm1',
    })
    const state = await harness.service.sessionState('s1')
    expect(state?.activity?.[0]).toMatchObject({
      outcome: 'advice',
      inputTokens: 120,
      outputTokens: 30,
      cacheReadTokens: 90,
      cacheWriteTokens: 6,
    })
    expect(harness.service).toBeDefined()
  })

  it('treats NO_CONCERNS (even markdown-wrapped) as silent: decision untouched, quiet log only', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': [{ kind: 'text', text: '**NO_CONCERNS**', usage: { inputTokens: 60, outputTokens: 7, cacheReadTokens: 50, cacheWriteTokens: 0 } }, { kind: 'text', text: 'NO_CONCERNS' }] } })
    const session = makeSession()
    const harness = makeHarness({ llm, settings: { deliveryReview: false }, sessions: new Map<string, unknown>([['s1', session]]) })
    const agent = makeAgent(session)
    for (let step = 1; step <= 4; step += 1) {
      const decision = await preStep(harness, agent, 1, step)
      expect(decision.messages).toEqual([])
    }
    expect(script.streamCalls).toHaveLength(1)
    expect(agent.session.messages).toEqual([])
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs).toHaveLength(1)
    expect(logs[0].quiet).toBe(true)
    expect(logs[0].advisor).toMatchObject({
      outcome: 'no_concerns',
      inputTokens: 60,
      outputTokens: 7,
      cacheReadTokens: 50,
      cacheWriteTokens: 0,
    })
    const state = await harness.service.sessionState('s1')
    expect(state?.activity?.[0]).toMatchObject({
      outcome: 'no_concerns',
      inputTokens: 60,
      outputTokens: 7,
      cacheReadTokens: 50,
      cacheWriteTokens: 0,
    })
  })

  it('restarts the count after every review', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: 'NO_CONCERNS' } } })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(1)
    for (let step = 5; step <= 6; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(1)
    await preStep(harness, agent, 1, 7)
    expect(script.streamCalls).toHaveLength(2)
  })

  it('stops reviewing after the per-turn intervention cap is reached', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: advice('Please re-check the constraint.') } } })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3, maxInterventions: 1 } })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(1)
    for (let step = 5; step <= 10; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(1)
  })
})

describe('AcpAdvisorService — delivery review (turn-stopping)', () => {
  it('steers advice and does not re-review a plain final reply after the steer (R1)', async () => {
    const { llm, script } = makeLlm({
      behaviors: {
        'p1/m1': [
          { kind: 'text', text: advice('The reply misses the requested range.') },
          { kind: 'text', text: 'NO_CONCERNS' },
        ],
      },
    })
    const harness = makeHarness({ llm, settings: { deliveryReview: true, reviewEverySteps: 10 } })
    const agent = makeAgent(makeSession())
    await preStep(harness, agent, 1, 1)
    await turnStopping(harness, agent, 1)
    expect(script.streamCalls).toHaveLength(1)
    expect(agent.steered).toHaveLength(1)
    const steered = agent.steered[0] as { source?: unknown; content?: Array<{ text: string }> }
    expect(steered.source).toEqual({ kind: 'dsh-ntr', form: 'relay' })
    expect(steered.content?.[0].text).toContain('final reply again')
    // Step 2 is the model's plain reply to the steer: no new review at the stop boundary.
    await preStep(harness, agent, 1, 2)
    agent.session.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'Updated reply.' }], source: { kind: 'model' } })
    await turnStopping(harness, agent, 1)
    expect(script.streamCalls).toHaveLength(1)
    expect(agent.steered).toHaveLength(1)
  })

  it('reviews again once a tool-call step follows the steer', async () => {
    const { llm, script } = makeLlm({
      behaviors: {
        'p1/m1': [
          { kind: 'text', text: advice('Check the edge case.') },
          { kind: 'text', text: 'NO_CONCERNS' },
        ],
      },
    })
    const harness = makeHarness({ llm, settings: { deliveryReview: true, reviewEverySteps: 10 } })
    const agent = makeAgent(makeSession())
    await preStep(harness, agent, 1, 1)
    await turnStopping(harness, agent, 1)
    expect(script.streamCalls).toHaveLength(1)
    const relay = agent.steered[0]
    await preStep(harness, agent, 1, 2, undefined, [relay])
    agent.session.messages.push({ role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'bash', arguments: '{}' }], source: { kind: 'model' } })
    await turnStopping(harness, agent, 1)
    expect(script.streamCalls).toHaveLength(2)
    expect(agent.steered).toHaveLength(1)
  })

  it('skips the delivery review when deliveryReview is off', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: advice('advice') } } })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 10 } })
    const agent = makeAgent(makeSession())
    await preStep(harness, agent, 1, 1)
    await turnStopping(harness, agent, 1)
    expect(script.streamCalls).toHaveLength(0)
  })
})

describe('AcpAdvisorService — user input, timeout and cancellation', () => {
  it('aborts an in-flight review on real user input and resets the cursor', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': [{ kind: 'hang' }, { kind: 'text', text: advice('advice') }] } })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 3; step += 1) await preStep(harness, agent, 1, step)
    const pending = preStep(harness, agent, 1, 4)
    await new Promise(resolve => setTimeout(resolve, 5))
    inboxInserted(harness, agent, { kind: 'user' })
    const decision = await pending
    expect(decision.messages).toEqual([])
    expect(notices(harness.events).filter(entry => entry.advisor !== undefined)).toHaveLength(0)
    // Reset cursor: 3 more completed steps after the user input are needed.
    // The reset is consumed at the next pre-step (step 5 → completed 4).
    await preStep(harness, agent, 1, 5)
    expect(script.streamCalls).toHaveLength(1)
    await preStep(harness, agent, 1, 6)
    await preStep(harness, agent, 1, 7)
    expect(script.streamCalls).toHaveLength(1)
    await preStep(harness, agent, 1, 8)
    expect(script.streamCalls).toHaveLength(2)
  })

  it('ignores its own relay message in the inbox (no reset, no abort)', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': [{ kind: 'text', text: advice('advice') }, { kind: 'text', text: advice('advice2') }] } })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    inboxInserted(harness, agent, { kind: 'dsh-ntr', form: 'relay' })
    expect(script.streamCalls).toHaveLength(1)
    // Cursor was not reset: 3 more completed steps still trigger the next review.
    for (let step = 5; step <= 7; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(2)
  })

  it('times out fail-open with a perceptible log and never falls through to the next model', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'hang' }, 'p1/m2': { kind: 'text', text: advice('advice') } } })
    const harness = makeHarness({
      llm,
      settings: { deliveryReview: false, reviewEverySteps: 3, timeoutMs: 30, fallbacks: [{ provider: 'p1', model: 'm2' }] },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 3; step += 1) await preStep(harness, agent, 1, step)
    const decision = await preStep(harness, agent, 1, 4)
    expect(decision.messages).toEqual([])
    expect(script.streamCalls.map(call => call.model)).toEqual(['m1'])
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs).toHaveLength(1)
    expect(logs[0].advisor?.outcome).toBe('timed_out')
    expect(logs[0].quiet).toBeUndefined()
  })

  it('treats a turn abort as cancelled with no log', async () => {
    const { llm } = makeLlm({ behaviors: { 'p1/m1': { kind: 'hang' } } })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 3; step += 1) await preStep(harness, agent, 1, step)
    const controller = new AbortController()
    const pending = preStep(harness, agent, 1, 4, controller.signal)
    await new Promise(resolve => setTimeout(resolve, 5))
    controller.abort()
    const decision = await pending
    expect(decision.messages).toEqual([])
    expect(notices(harness.events).filter(entry => entry.advisor !== undefined)).toHaveLength(0)
  })
})

describe('AcpAdvisorService — fallback chain, lock and effort fallback', () => {
  it('falls back on a fast failure, logs the skip, locks the success, and never retries upward', async () => {
    const { llm, script } = makeLlm({
      behaviors: {
        'p1/m1': { kind: 'error', message: 'rate limited' },
        'p1/m2': [{ kind: 'text', text: 'NO_CONCERNS' }, { kind: 'text', text: 'NO_CONCERNS' }],
      },
    })
    const harness = makeHarness({
      llm,
      settings: { deliveryReview: false, reviewEverySteps: 3, fallbacks: [{ provider: 'p1', model: 'm2' }] },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls.map(call => `${String(call.provider)}/${String(call.model)}`)).toEqual(['p1/m1', 'p1/m2'])
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs.some(entry => entry.quiet !== true && entry.advisor?.detail?.includes('skipped'))).toBe(true)
    expect(logs.find(entry => entry.quiet === true)?.advisor?.model).toBe('m2')
    // Next due review starts at the locked model and does not go back to m1.
    for (let step = 5; step <= 7; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls.map(call => `${String(call.provider)}/${String(call.model)}`)).toEqual(['p1/m1', 'p1/m2', 'p1/m2'])
  })

  it('reports a full-chain failure with one quiet log and the overlay notice', async () => {
    const { llm, script } = makeLlm({
      behaviors: {
        'p1/m1': { kind: 'error', message: 'auth failed' },
        'p1/m2': { kind: 'error', message: 'connection refused' },
      },
    })
    const harness = makeHarness({
      llm,
      settings: { deliveryReview: false, reviewEverySteps: 3, fallbacks: [{ provider: 'p1', model: 'm2' }] },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(2)
    const advisorLogs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    // D18/R5: full-chain failure is ONE quiet log (no per-model skip lines, no unread dot).
    expect(advisorLogs).toHaveLength(1)
    expect(advisorLogs[0].quiet).toBe(true)
    expect(advisorLogs[0].advisor?.outcome).toBe('provider_error')
    expect(advisorLogs[0].advisor?.detail).toContain('all advisor candidate models failed')
    expect(harness.events.some(event => event.type === 'advisor/notice' && event.kind === 'chain_failed')).toBe(true)
  })

  it('downgrades an unsupported effort, logs it perceptibly, and locks the downgraded level', async () => {
    const { llm, script } = makeLlm({
      info: { 'p1/m1': { efforts: ['low', 'medium', 'high'] } },
      behaviors: { 'p1/m1': [{ kind: 'text', text: 'NO_CONCERNS' }, { kind: 'text', text: 'NO_CONCERNS' }] },
    })
    const harness = makeHarness({
      llm,
      settings: { deliveryReview: false, reviewEverySteps: 3, reasoningEffort: 'max' },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls[0]?.reasoningEffort).toBe('high')
    const downgradeLogs = () => notices(harness.events).filter(entry => entry.advisor?.detail?.includes('reasoning effort fallback') === true)
    expect(downgradeLogs()).toHaveLength(1)
    expect(downgradeLogs()[0].quiet).toBeUndefined()
    for (let step = 5; step <= 7; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls[1]?.reasoningEffort).toBe('high')
    expect(downgradeLogs()).toHaveLength(1)
  })

  it('passes images only when the model explicitly declares image input (R9)', async () => {
    const image = { type: 'image', attachment: { name: 'shot.png' } }
    const textOnly = makeLlm({ info: { 'p1/m1': {} }, behaviors: { 'p1/m1': [{ kind: 'text', text: 'NO_CONCERNS' }] } })
    const harnessA = makeHarness({ llm: textOnly.llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agentA = makeAgent(makeSession())
    agentA.session.messages.push({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'see' }, image] })
    for (let step = 1; step <= 4; step += 1) await preStep(harnessA, agentA, 1, step)
    const callA = textOnly.script.streamCalls[0] as { messages: Array<{ content: unknown[] }> }
    expect(callA.messages[0].content).toHaveLength(1)
    expect(String((callA.messages[0].content[0] as { text: string }).text)).toContain('[image omitted]')

    const vision = makeLlm({ info: { 'p1/m1': { inputModalities: ['text', 'image'] } }, behaviors: { 'p1/m1': [{ kind: 'text', text: 'NO_CONCERNS' }] } })
    const harnessB = makeHarness({ llm: vision.llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agentB = makeAgent(makeSession())
    agentB.session.messages.push({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'see' }, image] })
    for (let step = 1; step <= 4; step += 1) await preStep(harnessB, agentB, 1, step)
    const callB = vision.script.streamCalls[0] as { messages: Array<{ content: unknown[] }> }
    expect(callB.messages[0].content).toHaveLength(2)
    expect(String((callB.messages[0].content[0] as { text: string }).text)).toContain('[image #1]')
  })
})

describe('AcpAdvisorService — compaction, eligibility and switches', () => {
  it('marks a pending review on compaction/end (out-of-turn included) and skips errored ends', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: 'NO_CONCERNS' } } })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 10 } })
    const session = makeSession()
    const agent = makeAgent(session)
    sessionEvent(harness, session, { type: 'compaction/end', data: { error: { message: 'failed' } } })
    const noReview = await preStep(harness, agent, 1, 1)
    expect(noReview.messages).toEqual([])
    expect(script.streamCalls).toHaveLength(0)
    sessionEvent(harness, session, { type: 'compaction/end', data: { turn: null } })
    await preStep(harness, agent, 2, 1)
    expect(script.streamCalls).toHaveLength(1)
  })

  it('does not review subagent sessions, deep delegates or ACP-preset sessions', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: advice('advice') } } })
    const harness = makeHarness({ llm, settings: { deliveryReview: true, reviewEverySteps: 1 } })
    for (const session of [
      makeSession({ origin: 'subagent' }),
      makeSession({ delegationDepth: 1 }),
      makeSession({ presetEvents: [{ type: 'agent-preset/selected', data: { agentPreset: 'acp' } }] }),
    ]) {
      const agent = makeAgent(session)
      await preStep(harness, agent, 1, 2)
      await turnStopping(harness, agent, 1)
    }
    expect(script.streamCalls).toHaveLength(0)
  })

  it('respects the session record, the native default and the global switch/model', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: advice('advice') } } })
    const offHarness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3, nativeDefaultEnabled: true }, record: false })
    const offAgent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(offHarness, offAgent, 1, step)
    expect(script.streamCalls).toHaveLength(0)

    const onHarness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3, nativeDefaultEnabled: true } })
    const onAgent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(onHarness, onAgent, 1, step)
    expect(script.streamCalls).toHaveLength(1)
    onHarness.settings.enabled = false
    for (let step = 5; step <= 8; step += 1) await preStep(onHarness, onAgent, 1, step)
    expect(script.streamCalls).toHaveLength(1)
  })

  it('answers session state and writes the switch through the record hook', async () => {
    const session = makeSession()
    const sessions = new Map<string, unknown>([['s1', session]])
    const harness = makeHarness({ llm: makeLlm({ behaviors: {} }).llm, sessions })
    const state = await harness.service.sessionState('s1')
    expect(state).toMatchObject({
      eligible: true, mode: 'proactive', visible: true, enabled: true, configured: true, masterEnabled: true,
      route: { channel: 'native', model: { provider: 'p1', model: 'm1' } },
    })
    const next = await harness.service.setSession('s1', false)
    expect(harness.records).toEqual([{ enabled: false }])
    expect(next?.enabled).toBe(false)
    expect(next?.recorded).toBe(true)
    await expect(harness.service.setSession('missing', true)).rejects.toMatchObject({ code: 'session_missing' })
    const subagent = makeSession({ origin: 'subagent' })
    sessions.set('s2', subagent)
    await expect(harness.service.setSession('s2', true)).rejects.toMatchObject({ code: 'advisor_unavailable' })
  })

  it('falls back to the plugin state file when the host session log rejects a plugin record', async () => {
    const restore = isolateStateDir()
    try {
      const session = { ...makeSession(), id: 'session-fallback' }
      const sessions = new Map<string, unknown>([['session-fallback', session]])
      const hub = new EventHub()
      const service = new AcpAdvisorService({
        hub,
        settings: () => ({ ...DEFAULT_ADVISOR_SETTINGS, enabled: true, nativeDefaultEnabled: true, model: { provider: 'p1', model: 'm1' } }),
        getLlm: () => undefined,
        onEvent: () => () => {},
        sessions: () => ({ get: (id: unknown) => sessions.get(String(id)) }),
      })
      expect(await service.sessionState('session-fallback')).toMatchObject({ enabled: true, masterEnabled: true })
      const next = await service.setSession('session-fallback', false)
      expect(next).toMatchObject({ enabled: false, recorded: true })
      expect(await service.sessionState('session-fallback')).toMatchObject({ enabled: false, recorded: true })
    } finally {
      restore()
    }
  })

  it('lists native models and resolves effort metadata', async () => {
    const { llm } = makeLlm({
      info: { 'p1/m1': { efforts: ['low', 'high'], contextWindow: 128_000, inputModalities: ['text'] } },
      behaviors: {},
    })
    const harness = makeHarness({ llm })
    expect(await harness.service.models()).toEqual({
      models: [
        { provider: 'p1', providerName: 'Provider One', model: 'm1', name: 'Model One' },
        { provider: 'p1', providerName: 'Provider One', model: 'm2', name: 'Model Two' },
      ],
      complete: true,
    })
    expect(await harness.service.modelInfo('p1', 'm1')).toEqual({
      efforts: ['low', 'high'],
      contextWindow: 128_000,
      inputModalities: ['text'],
    })
  })

  it('marks the catalog incomplete when the LLM service or any provider cannot be read', async () => {
    expect(await makeHarness({}).service.models()).toEqual({ models: [], complete: false })
    const { llm } = makeLlm({
      behaviors: {},
      providers: [{ id: 'p1' }, { id: 'p2' }],
    })
    llm.listModels = async provider => {
      if (provider === 'p2') throw new Error('provider p2 unavailable')
      return [{ id: 'm1', name: 'Model One' }]
    }
    expect(await makeHarness({ llm }).service.models()).toEqual({
      models: [{ provider: 'p1', model: 'm1', name: 'Model One' }],
      complete: false,
    })
    const { llm: listThrow } = makeLlm({ behaviors: {} })
    listThrow.listProviders = () => { throw new Error('provider registry unavailable') }
    expect(await makeHarness({ llm: listThrow }).service.models()).toEqual({ models: [], complete: false })
  })
})

describe('AcpAdvisorService — review regressions from audit', () => {
  it('excludes the step answering a delivery steer from the mid-review cadence (R1)', async () => {
    const { llm, script } = makeLlm({
      behaviors: {
        'p1/m1': [
          { kind: 'text', text: advice('Please recheck.') },
          { kind: 'text', text: 'NO_CONCERNS' },
        ],
      },
    })
    const harness = makeHarness({ llm, settings: { deliveryReview: true, reviewEverySteps: 3 } })
    const agent = makeAgent(makeSession())
    await preStep(harness, agent, 1, 1)
    await turnStopping(harness, agent, 1)
    expect(script.streamCalls).toHaveLength(1)
    const relay = agent.steered[0]
    // Step 2 claims the steered relay message (host payload.messages carries it).
    await preStep(harness, agent, 1, 2, undefined, [relay])
    // Mid cadence counts completed steps minus the steered reply:
    // step 3 → 1, step 4 → 2, step 5 → 3 (NOT due yet), step 6 → 4 (wait: 4-1=3) → due.
    await preStep(harness, agent, 1, 3)
    await preStep(harness, agent, 1, 4)
    await preStep(harness, agent, 1, 5)
    expect(script.streamCalls).toHaveLength(1)
    await preStep(harness, agent, 1, 6)
    expect(script.streamCalls).toHaveLength(2)
  })

  it('bounds a review hard at timeoutMs even when the adapter ignores AbortSignal', async () => {
    const stubborn: AdvisorLlmLike = {
      stream() {
        // Never yields and never settles: ignores the signal entirely.
        return (async function* (): AsyncIterable<AdvisorLlmChunk> {
          await new Promise<void>(() => {})
        })()
      },
    }
    const harness = makeHarness({ llm: stubborn, settings: { deliveryReview: false, reviewEverySteps: 3, timeoutMs: 30 } })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 3; step += 1) await preStep(harness, agent, 1, step)
    const started = Date.now()
    const decision = await preStep(harness, agent, 1, 4)
    expect(Date.now() - started).toBeLessThan(2000)
    expect(decision.messages).toEqual([])
    expect(reviewingFrames(harness.events).at(-1)).toEqual({ type: 'advisor/reviewing', active: false })
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs).toHaveLength(1)
    expect(logs[0].advisor?.outcome).toBe('timed_out')
  })

  it('logs buffered skips as perceptible only when a later candidate succeeds', async () => {
    const { llm, script } = makeLlm({
      behaviors: {
        'p1/m1': { kind: 'error', message: 'rate limited' },
        'p1/m2': { kind: 'text', text: 'NO_CONCERNS' },
      },
    })
    const harness = makeHarness({
      llm,
      settings: { deliveryReview: false, reviewEverySteps: 3, fallbacks: [{ provider: 'p1', model: 'm2' }] },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(2)
    const advisorLogs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(advisorLogs).toHaveLength(2)
    expect(advisorLogs[0].quiet).toBeUndefined()
    expect(advisorLogs[0].advisor?.detail).toContain('skipped')
    expect(advisorLogs[1].quiet).toBe(true)
    expect(advisorLogs[1].advisor?.model).toBe('m2')
  })

  it('returns undefined model info when resolveModelInfo throws or is absent', async () => {
    const throwing: AdvisorLlmLike = {
      stream() { return (async function* (): AsyncIterable<AdvisorLlmChunk> {})() },
      async resolveModelInfo() { throw new Error('no such model') },
    }
    const harness = makeHarness({ llm: throwing })
    expect(await harness.service.modelInfo('p1', 'missing')).toBeUndefined()
    const bare = makeHarness({ llm: { stream() { return (async function* (): AsyncIterable<AdvisorLlmChunk> {})() } } })
    expect(await bare.service.modelInfo('p1', 'm1')).toBeUndefined()
  })
})

describe('AcpAdvisorService — independent conversation configuration', () => {
  it('runs a selected session model with the global default off and no global model', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p2/chosen': { kind: 'text', text: 'Session advice' } } })
    const session = makeSession()
    session.id = 'custom'
    const harness = makeHarness({ llm, settings: { mode: 'tool', model: undefined, nativeDefaultEnabled: false }, sessions: new Map([['custom', session]]) })
    await harness.service.setSession('custom', true, { channel: 'native', model: { provider: 'p2', model: 'chosen' } })
    expect(await harness.service.consult(session)).toBe('Session advice')
    expect(script.streamCalls.map(call => call.model)).toEqual(['chosen'])
    expect(harness.settings.model).toBeUndefined()
    expect((await harness.service.sessionState('custom'))?.activity?.[0]).toMatchObject({ outcome: 'advice', phase: 'consult', delivery: 'returned' })
    harness.dispose()
  })

  it('keeps a conversation reasoning-effort override independent from the global level', async () => {
    const session = makeSession()
    session.id = 'effort'
    const { llm, script } = makeLlm({
      info: { 'p1/m1': { efforts: ['low', 'medium', 'high'] } },
      behaviors: { 'p1/m1': [{ kind: 'text', text: 'NO_CONCERNS' }, { kind: 'text', text: 'NO_CONCERNS' }] },
    })
    const harness = makeHarness({
      llm,
      settings: { deliveryReview: false, reviewEverySteps: 3, reasoningEffort: 'low' },
      sessions: new Map([['effort', session]]),
    })
    const agent = makeAgent(session)
    await harness.service.setSession('effort', true, undefined, 'high')
    expect(harness.records).toEqual([{ enabled: true, reasoningEffort: 'high' }])
    expect(harness.settings.reasoningEffort).toBe('low')
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls[0]?.reasoningEffort).toBe('high')
    expect(await harness.service.sessionState('effort')).toMatchObject({ sessionEffort: 'high', reasoningEffort: 'high' })
    // Clearing the override falls back to the global level and drops the old effort lock.
    await harness.service.setSession('effort', undefined, undefined, null)
    expect(await harness.service.sessionState('effort')).toMatchObject({ reasoningEffort: 'low' })
    expect((await harness.service.sessionState('effort'))?.sessionEffort).toBeUndefined()
    for (let step = 5; step <= 7; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls[1]?.reasoningEffort).toBe('low')
    harness.dispose()
  })

  it('blocks explicit session enablement when the global advisor is hidden', async () => {
    const { llm, script } = makeLlm({ behaviors: {} })
    const session = makeSession()
    session.id = 'hidden'
    const harness = makeHarness({ llm, settings: { mode: 'tool', enabled: false }, sessions: new Map([['hidden', session]]) })
    await harness.service.setSession('hidden', true, { channel: 'native', model: { provider: 'p2', model: 'chosen' } })
    expect(await harness.service.toolEligible(session)).toBe(false)
    expect(await harness.service.consult(session)).toBe(advisorToolFailureText('disabled'))
    expect((await harness.service.sessionState('hidden'))?.visible).toBe(false)
    expect(script.streamCalls).toEqual([])
    harness.dispose()
  })

  it('serializes concurrent switch and route writes before merging the session cache', async () => {
    const session = makeSession()
    session.id = 'concurrent'
    const harness = makeHarness({ record: {}, sessions: new Map([['concurrent', session]]) })
    const append = harness.host.record!.append
    const started: AcpAdvisorSessionPatch[] = []
    let release: (() => void) | undefined
    harness.host.record!.append = async (target, patch) => {
      started.push(patch)
      if (started.length === 1) await new Promise<void>(resolve => { release = resolve })
      return append(target, patch)
    }
    const switchWrite = harness.service.setSession('concurrent', false)
    await expect.poll(() => started.length).toBe(1)
    const route = { channel: 'native' as const, model: { provider: 'p2', model: 'chosen' } }
    const routeWrite = harness.service.setSession('concurrent', undefined, route)
    await Promise.resolve()
    expect(started).toEqual([{ enabled: false }])
    release!()
    await Promise.all([switchWrite, routeWrite])
    expect(await harness.service.sessionState('concurrent')).toMatchObject({ enabled: false, sessionEnabled: false, recorded: true, sessionRoute: route })
    expect(harness.records).toEqual([{ enabled: false }, { route }])
    harness.dispose()
  })

  it('continues queued configuration writes after a persistence failure', async () => {
    const session = makeSession()
    session.id = 'failed-write'
    const harness = makeHarness({ record: { enabled: true }, sessions: new Map([['failed-write', session]]) })
    const append = harness.host.record!.append
    let attempts = 0
    harness.host.record!.append = async (target, patch) => ++attempts === 1 ? false : append(target, patch)
    const route = { channel: 'native' as const, model: { provider: 'p2', model: 'chosen' } }
    const results = await Promise.allSettled([
      harness.service.setSession('failed-write', false),
      harness.service.setSession('failed-write', undefined, route),
    ])
    expect(results.map(result => result.status)).toEqual(['rejected', 'fulfilled'])
    expect(await harness.service.sessionState('failed-write')).toMatchObject({ enabled: true, sessionEnabled: true, sessionRoute: route })
    harness.dispose()
  })

  it('keeps two session routes independent when global defaults are unconfigured', async () => {
    const one = makeSession()
    one.id = 'one'
    const two = makeSession()
    two.id = 'two'
    const sessions = new Map([['one', one], ['two', two]])
    const records = new Map<unknown, AcpAdvisorSessionConfig>([
      [one, { enabled: true, route: { channel: 'native', model: { provider: 'p', model: 'one' } } }],
      [two, { enabled: true, route: { channel: 'native', model: { provider: 'p', model: 'two' } } }],
    ])
    const { llm, script } = makeLlm({ behaviors: { 'p/one': { kind: 'text', text: 'One advice' }, 'p/two': { kind: 'text', text: 'Two advice' } } })
    const service = new AcpAdvisorService({
      hub: new EventHub(), settings: () => ({ ...DEFAULT_ADVISOR_SETTINGS, mode: 'tool' }),
      getLlm: () => llm, onEvent: () => undefined, sessions: () => ({ get: id => sessions.get(String(id)) }),
      record: { read: async session => records.get(session), append: async () => true },
    })
    expect(await Promise.all([service.consult(one), service.consult(two)])).toEqual(['One advice', 'Two advice'])
    expect(script.streamCalls.map(call => call.model).sort()).toEqual(['one', 'two'])
    expect((await service.sessionState('one'))?.activity?.[0].model).toBe('one')
    expect((await service.sessionState('two'))?.activity?.[0].model).toBe('two')
    service.dispose()
  })

  it('freezes a review step before later model steps are observed', async () => {
    let finish: (() => void) | undefined
    const llm: AdvisorLlmLike = {
      resolveModelInfo: async () => ({}),
      stream: () => (async function* () {
        await new Promise<void>(resolve => { finish = resolve })
        yield { type: 'text-delta', index: 0, text: JSON.stringify({ verdict: 'no_concerns' }) }
      })(),
    }
    const session = makeSession()
    session.id = 'position'
    const harness = makeHarness({ llm, sessions: new Map([['position', session]]) })
    const agent = makeAgent(session)
    const reviewing = preStep(harness, agent, 2, 4)
    await expect.poll(() => finish !== undefined).toBe(true)
    expect((await harness.service.sessionState('position'))?.review).toMatchObject({ turn: 2, step: 3 })
    await preStep(harness, agent, 2, 5)
    finish!()
    await reviewing
    expect((await harness.service.sessionState('position'))?.activity?.[0]).toMatchObject({ turn: 2, step: 3, outcome: 'no_concerns' })
    harness.dispose()
  })

  it('retains only the latest twenty completed consultations', async () => {
    const { llm } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: 'Advice' } } })
    const session = makeSession()
    session.id = 'history'
    const harness = makeHarness({ llm, settings: { mode: 'tool' }, sessions: new Map([['history', session]]) })
    await harness.service.consult(session)
    const firstReviewId = (await harness.service.sessionState('history'))?.activity?.[0].reviewId
    for (let call = 1; call < 25; call += 1) await harness.service.consult(session)
    const activity = (await harness.service.sessionState('history'))?.activity
    expect(activity).toHaveLength(20)
    expect(activity?.some(entry => entry.reviewId === firstReviewId)).toBe(false)
    harness.dispose()
  })

  it('records a cancelled consultation once and clears its active review without unread noise', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'hang' } } })
    const session = makeSession()
    session.id = 'cancelled'
    const harness = makeHarness({ llm, settings: { mode: 'tool' }, sessions: new Map([['cancelled', session]]) })
    await preStep(harness, makeAgent(session), 2, 5)
    const controller = new AbortController()
    const consulting = harness.service.consult(session, controller.signal)
    await expect.poll(() => script.streamCalls.length).toBe(1)
    expect((await harness.service.sessionState('cancelled'))?.review).toMatchObject({ phase: 'consult', turn: 2, step: 4 })
    controller.abort()
    expect(await consulting).toBe(advisorToolFailureText('cancelled'))
    const state = await harness.service.sessionState('cancelled')
    expect(state?.review).toBeUndefined()
    expect(state?.activity).toHaveLength(1)
    expect(state?.activity?.[0]).toMatchObject({ outcome: 'cancelled', phase: 'consult', turn: 2, step: 4 })
    expect(notices(harness.events).filter(event => event.advisor?.outcome === 'cancelled')).toMatchObject([{ quiet: true }])
    expect(harness.events.filter(event => event.type === 'advisor/session-updated')).not.toHaveLength(0)
    harness.dispose()
  })
})
