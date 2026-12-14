/**
 * NTR advisor trigger specs (stage 3): tool-call cadence, advice steering,
 * user-priority cancellation, late advice after a normal turn end (Q10),
 * per-turn budget and channel gating — driven through host events and a fake
 * LLM runtime (no subprocess).
 */
import { describe, expect, it } from 'vitest'
import { AcpAdvisorService } from '../src/bridge.ts'
import type { AcpAdvisorHost, AdvisorAgentLike, AdvisorLlmChunk, AdvisorLlmLike, AdvisorSessionLike } from '../src/bridge.ts'
import { EventHub, buildAdvisorRelayText } from '../src/impl.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'
import type { AcpAdvisorCallLog, AcpAdvisorSettings, AcpEvent } from '../src/protocol.ts'

interface FakeSession extends AdvisorSessionLike {
  id: string
  messages: Array<Record<string, unknown>>
  header: { origin?: unknown; delegationDepth?: unknown; cwd?: unknown; agentPreset?: unknown }
}

function makeSession(id = 'ntr-1'): FakeSession {
  const session: FakeSession = {
    id,
    header: {},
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
  sent: Array<{ message: unknown; target: string; wakeup: boolean }>
}

function makeAgent(session: FakeSession, status: 'idle' | 'running' = 'running'): FakeAgent {
  const agent: FakeAgent = {
    session,
    status,
    steered: [],
    sent: [],
    steer(message: unknown) {
      agent.steered.push(message)
      session.messages.push(message as Record<string, unknown>)
    },
    send(message: unknown, target: 'next-turn' | 'next-step', wakeup: boolean) {
      agent.sent.push({ message, target, wakeup })
      if (agent.inbox !== undefined) {
        if (target === 'next-turn') (agent.inbox.nextTurn as unknown[]).push(message)
        else (agent.inbox.nextStep as unknown[]).push(message)
      }
    },
  }
  return agent
}

interface ControlledLlm {
  llm: AdvisorLlmLike
  calls: Array<{ request: Record<string, unknown>; respond(text: string): void }>
}

function makeControlledLlm(): ControlledLlm {
  const calls: ControlledLlm['calls'] = []
  const llm: AdvisorLlmLike = {
    async resolveModelInfo() {
      return { context: { contextWindow: 100_000 }, reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } }
    },
    stream(request) {
      const call: ControlledLlm['calls'][number] = { request: request as unknown as Record<string, unknown>, respond: () => {} }
      calls.push(call)
      return (async function* (): AsyncIterable<AdvisorLlmChunk> {
        const text = await new Promise<string>((resolve, reject) => {
          let settled = false
          const signal = request.signal
          const onAbort = (): void => {
            if (settled) return
            settled = true
            reject(new Error('aborted'))
          }
          if (signal?.aborted === true) { onAbort(); return }
          signal?.addEventListener('abort', onAbort, { once: true })
          call.respond = (value: string) => {
            if (settled) return
            settled = true
            signal?.removeEventListener('abort', onAbort)
            resolve(value)
          }
        })
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  return { llm, calls }
}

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
  record?: boolean
} = {}) {
  const settings: AcpAdvisorSettings = {
    ...DEFAULT_ADVISOR_SETTINGS,
    enabled: true,
    model: { provider: 'p1', model: 'm1' },
    reviewEveryToolCalls: 3,
    deliveryReview: false,
    ...options.settings,
  }
  const hub = new EventHub()
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  const listeners = new Map<string, (...args: never[]) => unknown>()
  const sessionMap = new Map<string, FakeSession>()
  const agentMap = new Map<string, FakeAgent>()
  const tail = options.tail ?? [{ role: 'assistant', content: [{ type: 'text', text: 'TAIL-EVIDENCE' }] }]
  let toolSink: ((dshSessionId: string) => void) | undefined
  let recordValue = options.record
  let idSeq = 0
  const llm = makeControlledLlm()
  const host: AcpAdvisorHost = {
    hub,
    settings: () => settings,
    getLlm: () => llm.llm,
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
    newId: () => `relay-${String(++idSeq)}`,
    record: {
      read: async () => recordValue,
      append: async (_session, enabled) => { recordValue = enabled; return true },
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
  const preStep = async (
    agent: FakeAgent,
    turn: number,
    step: number,
    messages: unknown[],
  ): Promise<{ kind: string; messages: unknown[] }> => {
    const listener = listeners.get('agent/pre-step')
    if (listener === undefined) throw new Error('no pre-step listener')
    return await (listener as unknown as (payload: unknown, next: () => Promise<unknown>) => Promise<{ kind: string; messages: unknown[] }>)(
      { agent, turn, step, signal: new AbortController().signal, messages },
      async () => ({ kind: 'enter', messages }),
    )
  }
  return {
    service,
    settings,
    hub,
    events,
    llm,
    add,
    hostEvent,
    sessionEvent,
    preStep,
    emitTool: (dshSessionId: string) => { toolSink?.(dshSessionId) },
    turnStart: (session: FakeSession, turn: number) => sessionEvent(session, { type: 'turn/start', data: { turn } }),
    turnEnd: (session: FakeSession, turn: number, reason: unknown) => sessionEvent(session, { type: 'turn/end', data: { turn, reason } }),
    userInput: (agent: FakeAgent) => hostEvent('agent/inbox/inserted', { agent, message: { source: { kind: 'user' } } }),
    dispose,
  }
}

function advisorLogs(events: readonly AcpEvent[]): Array<{ text: string; quiet?: boolean; advisor?: AcpAdvisorCallLog }> {
  return events.filter((event): event is Extract<AcpEvent, { type: 'agent/notice' }> => event.type === 'agent/notice' && event.advisor !== undefined)
}

function reviewingFrames(events: readonly AcpEvent[]): Array<{ active: boolean }> {
  return events.filter((event): event is Extract<AcpEvent, { type: 'advisor/reviewing' }> => event.type === 'advisor/reviewing')
}

describe('AcpAdvisorService — NTR tool-call trigger and advice steering', () => {
  it('reviews after N filtered tool completions, sends the transcript tail, and steers the relay mid-turn', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    const state = await harness.service.sessionState(session.id)
    expect(state).toMatchObject({ eligible: true, visible: false, enabled: true, configured: true, ntr: true })

    harness.emitTool(session.id)
    harness.emitTool(session.id)
    await flush()
    expect(harness.llm.calls).toHaveLength(0)

    harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    expect(reviewingFrames(harness.events).some(frame => frame.active)).toBe(true)
    const call = harness.llm.calls[0].request as {
      system?: string
      messages: Array<{ content: Array<{ text?: string }> }>
    }
    expect(call.system).toContain('You are an advisor')
    const transcript = String(call.messages[0].content[0].text ?? '')
    expect(transcript).toContain('Keep the range 3-50.')
    expect(transcript).toContain('TAIL-EVIDENCE')

    harness.llm.calls[0].respond('Restore the requested range.')
    await until(() => agent.steered.length === 1)
    const relay = agent.steered[0] as { role: string; source: Record<string, unknown>; content: Array<{ text: string }> }
    expect(relay.role).toBe('user')
    expect(relay.source).toEqual({ kind: 'dsh-ntr', form: 'relay' })
    expect(relay.content[0].text).toBe(buildAdvisorRelayText('Restore the requested range.', 'mid'))
    expect(reviewingFrames(harness.events).at(-1)).toMatchObject({ active: false })
    const logs = advisorLogs(harness.events)
    expect(logs).toHaveLength(1)
    expect(logs[0].quiet).toBe(true)
    expect(logs[0].advisor?.outcome).toBe('advice')
  })

  it('passes through NO_CONCERNS without steering or visible residue and resets the counter', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.llm.calls[0].respond('NO_CONCERNS')
    await flush()
    expect(agent.steered).toEqual([])
    const logs = advisorLogs(harness.events)
    expect(logs).toHaveLength(1)
    expect(logs[0].quiet).toBe(true)
    expect(logs[0].advisor?.outcome).toBe('no_concerns')

    // Reset after the review: two more tools are not due, the third is.
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    await flush()
    expect(harness.llm.calls).toHaveLength(1)
    harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 2)
  })

  it('times out a hung NTR review perceptibly, never steers, and resets the counter', async () => {
    const harness = makeHarness({ settings: { timeoutMs: 30 } })
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => advisorLogs(harness.events).length === 1)
    const logs = advisorLogs(harness.events)
    expect(logs[0].quiet).toBeUndefined()
    expect(logs[0].advisor?.outcome).toBe('timed_out')
    expect(agent.steered).toEqual([])
    expect(reviewingFrames(harness.events).at(-1)).toMatchObject({ active: false })
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    await flush()
    expect(harness.llm.calls).toHaveLength(1)
    harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 2)
  })

  it('coalesces a parallel batch crossing N into one review and ignores completions while it is in flight', async () => {
    const harness = makeHarness()
    const session = makeSession()
    harness.add(session)
    harness.turnStart(session, 1)
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    expect(harness.llm.calls).toHaveLength(1)
    harness.llm.calls[0].respond('NO_CONCERNS')
    await flush()
    // The counter reset when the review ended: the two in-flight completions do not trigger another.
    expect(harness.llm.calls).toHaveLength(1)
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    await flush()
    expect(harness.llm.calls).toHaveLength(1)
  })

  it('aborts an in-flight review on real user input, resets the cadence and never injects', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.userInput(agent)
    await flush()
    expect(agent.steered).toEqual([])
    expect(advisorLogs(harness.events)).toEqual([])
    // Count reset: two tools are not due, the third starts a fresh review.
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    await flush()
    expect(harness.llm.calls).toHaveLength(1)
    harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 2)
  })

  it('ignores its own relay insertion as user input', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.llm.calls[0].respond('Fix it.')
    await until(() => agent.steered.length === 1)
    // The host emits inbox/inserted for the steered relay; it must not abort/reset.
    harness.hostEvent('agent/inbox/inserted', { agent, message: { source: { kind: 'dsh-ntr', form: 'relay' } } })
    await flush()
    expect(advisorLogs(harness.events).filter(log => log.advisor?.outcome === 'advice')).toHaveLength(1)
  })

  it('cancels silently when the user stops the turn mid-review', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.turnEnd(session, 1, { kind: 'aborted', reason: { kind: 'user' } })
    await flush()
    expect(agent.steered).toEqual([])
    expect(advisorLogs(harness.events)).toEqual([])
  })

  it('delivers late advice as a final-framed continuation turn after a normal turn end (Q10)', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.turnEnd(session, 1, { kind: 'completed' })
    agent.status = 'idle'
    await flush()
    harness.llm.calls[0].respond('Still missing a boundary check.')
    await until(() => agent.steered.length === 1)
    const relay = agent.steered[0] as { source: Record<string, unknown>; content: Array<{ text: string }> }
    expect(relay.source).toEqual({ kind: 'dsh-ntr', form: 'relay' })
    expect(relay.content[0].text).toBe(buildAdvisorRelayText('Still missing a boundary check.', 'final'))
  })

  it('drops late advice when the turn ended with an error or a new turn started', async () => {
    const errorHarness = makeHarness()
    const errorSession = makeSession()
    const errorAgent = errorHarness.add(errorSession)
    errorHarness.turnStart(errorSession, 1)
    for (let i = 0; i < 3; i += 1) errorHarness.emitTool(errorSession.id)
    await until(() => errorHarness.llm.calls.length === 1)
    errorHarness.turnEnd(errorSession, 1, { kind: 'error', error: { message: 'boom', code: 'X' } })
    errorAgent.status = 'idle'
    await flush()
    expect(errorAgent.steered).toEqual([])
    expect(advisorLogs(errorHarness.events)).toEqual([])

    const newTurnHarness = makeHarness()
    const newSession = makeSession()
    const newAgent = newTurnHarness.add(newSession)
    newTurnHarness.turnStart(newSession, 1)
    for (let i = 0; i < 3; i += 1) newTurnHarness.emitTool(newSession.id)
    await until(() => newTurnHarness.llm.calls.length === 1)
    newTurnHarness.turnEnd(newSession, 1, { kind: 'completed' })
    newTurnHarness.turnStart(newSession, 2)
    await flush()
    newTurnHarness.llm.calls[0].respond('Too late now.')
    await flush()
    expect(newAgent.steered).toEqual([])
  })

  it('parks deferred settlement notices across a normal end while reviewing, then restores them after the advice (Q4-b/Q10)', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const nextTurn: Array<{ id?: unknown; source?: { kind?: unknown } }> = [
      { id: 'settle-1', source: { kind: 'subagent-settled' } },
    ]
    const nextStep: unknown[] = []
    agent.inbox = {
      nextTurn,
      nextStep,
      remove(id: string) {
        const index = nextTurn.findIndex(message => message.id === id)
        if (index < 0) return false
        nextTurn.splice(index, 1)
        return true
      },
      append(target: 'next-turn' | 'next-step', message: unknown) {
        if (target === 'next-turn') nextTurn.push(message as { id?: unknown })
        else nextStep.push(message)
      },
    }
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    // A normal turn end while the review is in flight: the deferred notice is
    // parked so the host does not start its turn ahead of the late advice.
    harness.turnEnd(session, 1, { kind: 'completed' })
    agent.status = 'idle'
    expect(nextTurn).toEqual([])
    harness.llm.calls[0].respond('Fix after delivery.')
    await until(() => agent.steered.length === 1)
    await flush()
    expect(agent.sent).toContainEqual({
      message: { id: 'settle-1', source: { kind: 'subagent-settled' } },
      target: 'next-turn',
      wakeup: true,
    })
    expect(nextTurn.some(message => message.id === 'settle-1')).toBe(true)
  })

  it('parks settlement notices that arrive after a normal turn end while the late review is still in flight', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const nextTurn: Array<{ id?: unknown; source?: { kind?: unknown } }> = []
    const nextStep: unknown[] = []
    agent.inbox = {
      nextTurn,
      nextStep,
      remove(id: string) {
        const index = nextTurn.findIndex(message => message.id === id)
        if (index < 0) return false
        nextTurn.splice(index, 1)
        return true
      },
      append(target: 'next-turn' | 'next-step', message: unknown) {
        if (target === 'next-turn') nextTurn.push(message as { id?: unknown })
        else nextStep.push(message)
      },
    }
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    // Normal end with nothing queued yet; the review stays in flight.
    harness.turnEnd(session, 1, { kind: 'completed' })
    agent.status = 'idle'
    // A settlement notice arrives AFTER turn/end and wakes the host for a
    // settlement-only turn; that turn must park the notice, not preempt advice.
    const settlement = { id: 'settle-late', source: { kind: 'subagent-settled' } }
    nextTurn.push(settlement)
    harness.turnStart(session, 2)
    nextTurn.length = 0 // host claims the batch into pre-step
    const decision = await harness.preStep(agent, 2, 1, [
      settlement,
      { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'ctx' }] },
    ])
    expect(decision).toEqual({ kind: 'enter', messages: [] })
    harness.turnEnd(session, 2, { kind: 'completed' })
    await flush()
    expect(agent.steered).toEqual([])
    harness.llm.calls[0].respond('Late advice still wins.')
    await until(() => agent.steered.length === 1)
    await flush()
    expect((agent.steered[0] as { content: Array<{ text: string }> }).content[0].text)
      .toBe(buildAdvisorRelayText('Late advice still wins.', 'final'))
    expect(agent.sent).toContainEqual({ message: settlement, target: 'next-turn', wakeup: true })
  })

  it('drops deferred advice when the user speaks during the synthetic settlement turn', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const nextTurn: Array<{ id?: unknown; source?: { kind?: unknown } }> = []
    agent.inbox = {
      nextTurn,
      nextStep: [],
      remove(id: string) {
        const index = nextTurn.findIndex(message => message.id === id)
        if (index < 0) return false
        nextTurn.splice(index, 1)
        return true
      },
      append(target: 'next-turn' | 'next-step', message: unknown) {
        if (target === 'next-turn') nextTurn.push(message as { id?: unknown })
      },
    }
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.turnEnd(session, 1, { kind: 'completed' })
    agent.status = 'idle'
    const settlement = { id: 'settle-defer', source: { kind: 'subagent-settled' } }
    nextTurn.push(settlement)
    harness.turnStart(session, 2)
    nextTurn.length = 0
    await harness.preStep(agent, 2, 1, [settlement])
    // The review resolves while the synthetic settlement turn is still active:
    // advice is deferred, not injected yet.
    harness.llm.calls[0].respond('Deferred stale advice.')
    await flush()
    expect(agent.steered).toEqual([])
    // The user speaks: the deferred advice must be dropped (Q10 user priority).
    harness.userInput(agent)
    agent.status = 'idle'
    harness.turnEnd(session, 2, { kind: 'completed' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(agent.steered).toEqual([])
    expect(agent.sent).toContainEqual({ message: settlement, target: 'next-turn', wakeup: true })
  })

  it('restores parked settlement notices when the review passes with no advice', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const nextTurn: Array<{ id?: unknown; source?: { kind?: unknown } }> = [
      { id: 'settle-2', source: { kind: 'subagent-settled' } },
    ]
    agent.inbox = {
      nextTurn,
      nextStep: [],
      remove(id: string) {
        const index = nextTurn.findIndex(message => message.id === id)
        if (index < 0) return false
        nextTurn.splice(index, 1)
        return true
      },
      append(target: 'next-turn' | 'next-step', message: unknown) {
        if (target === 'next-turn') nextTurn.push(message as { id?: unknown })
      },
    }
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.turnEnd(session, 1, { kind: 'completed' })
    expect(nextTurn).toEqual([])
    harness.llm.calls[0].respond('NO_CONCERNS')
    await until(() => nextTurn.length === 1)
    expect(nextTurn[0]).toMatchObject({ id: 'settle-2' })
    expect(agent.sent).toContainEqual({
      message: { id: 'settle-2', source: { kind: 'subagent-settled' } },
      target: 'next-turn',
      wakeup: true,
    })
  })

  it('keeps a deferred settlement notice queued when the turn ends while there are no notices to park', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.turnEnd(session, 1, { kind: 'completed' })
    agent.status = 'idle'
    harness.llm.calls[0].respond('Advice after end.')
    await until(() => agent.steered.length === 1)
    expect(agent.sent).toEqual([])
  })

  it('caps interventions per user turn and resets the cap on real user input', async () => {
    const harness = makeHarness({ settings: { maxInterventions: 1 } })
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.llm.calls[0].respond('First fix.')
    await until(() => agent.steered.length === 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await flush()
    expect(harness.llm.calls).toHaveLength(1)

    harness.userInput(agent)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 2)
  })

  it('skips NTR reviews when the active channel is ACP (stage 4 seam) and ignores non-root sessions', async () => {
    const acpHarness = makeHarness({
      settings: { channel: 'acp', acp: { agentId: 'agent', model: 'm' } },
    })
    const acpSession = makeSession()
    acpHarness.add(acpSession)
    acpHarness.turnStart(acpSession, 1)
    for (let i = 0; i < 3; i += 1) acpHarness.emitTool(acpSession.id)
    await flush()
    expect(acpHarness.llm.calls).toHaveLength(0)

    const subHarness = makeHarness()
    const sub = makeSession('sub-1')
    sub.header = { origin: 'subagent' }
    subHarness.add(sub)
    subHarness.emitTool(sub.id)
    subHarness.emitTool(sub.id)
    subHarness.emitTool(sub.id)
    await flush()
    expect(subHarness.llm.calls).toHaveLength(0)
  })
})
