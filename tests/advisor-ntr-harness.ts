import { AcpAdvisorService } from '../src/bridge.ts'
import type { AcpAdvisorHost, AdvisorAgentLike, AdvisorLlmChunk, AdvisorLlmLike, AdvisorSessionLike } from '../src/bridge.ts'
import { EventHub } from '../src/impl.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'
import type { AcpAdvisorSessionConfig, AcpAdvisorSessionPatch } from '../src/protocol.ts'
import type { AcpAdvisorCallLog, AcpAdvisorSettings, AcpEvent } from '../src/protocol.ts'

export interface FakeSession extends AdvisorSessionLike {
  id: string
  messages: Array<Record<string, unknown>>
  header: { origin?: unknown; delegationDepth?: unknown; cwd?: unknown; agentPreset?: unknown }
}

export function makeSession(id = 'ntr-1'): FakeSession {
  const session: FakeSession = {
    id,
    header: {},
    messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Keep the range 3-50.' }] }],
    snapshotEvents: () => [{ type: 'agent-preset/selected', data: { agentPreset: 'acp' } }],
    deriveMessages: () => session.messages as never,
  }
  return session
}

export interface FakeAgent extends AdvisorAgentLike {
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

export async function until(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition never became true')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

export async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise(resolve => setTimeout(resolve, 5))
}

export function makeHarness(options: {
  settings?: Partial<AcpAdvisorSettings>
  tail?: Array<Record<string, unknown>>
  record?: boolean | AcpAdvisorSessionConfig
  recordRead?: () => Promise<AcpAdvisorSessionConfig | undefined>
} = {}) {
  const settings: AcpAdvisorSettings = {
    ...DEFAULT_ADVISOR_SETTINGS,
    enabled: true,
    mode: 'proactive',
    model: { provider: 'p1', model: 'm1' },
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
  const tail = options.tail ?? [{ role: 'assistant', content: [{ type: 'text', text: 'TAIL-EVIDENCE' }] }]
  let toolSink: ((dshSessionId: string) => void) | undefined
  let recordValue: AcpAdvisorSessionConfig | undefined = typeof options.record === 'boolean' ? { enabled: options.record } : options.record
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
      read: options.recordRead ?? (async () => recordValue),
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
    removeSession: (dshSessionId: string) => { sessionMap.delete(dshSessionId) },
    removeAgent: (dshSessionId: string) => { agentMap.delete(dshSessionId) },
    emitTool: (dshSessionId: string) => { toolSink?.(dshSessionId) },
    turnStart: (session: FakeSession, turn: number) => sessionEvent(session, { type: 'turn/start', data: { turn } }),
    turnEnd: (session: FakeSession, turn: number, reason: unknown) => sessionEvent(session, { type: 'turn/end', data: { turn, reason } }),
    userInput: (agent: FakeAgent) => hostEvent('agent/inbox/inserted', { agent, message: { source: { kind: 'user' } } }),
    dispose,
  }
}

export function advisorLogs(events: readonly AcpEvent[]): Array<{ text: string; quiet?: boolean; advisor?: AcpAdvisorCallLog }> {
  return events.filter((event): event is Extract<AcpEvent, { type: 'agent/notice' }> => event.type === 'agent/notice' && event.advisor !== undefined)
}

export const advice = (text: string): string => JSON.stringify({ verdict: 'advice', advice: text })

export async function confirmLatestPending(
  harness: { events: readonly AcpEvent[]; service: AcpAdvisorService },
  session: { id: string },
): Promise<void> {
  await until(() => advisorLogs(harness.events).some(log => log.advisor?.deliveryStatus === 'pending_confirmation'))
  const log = [...advisorLogs(harness.events)].reverse().find(entry => entry.advisor?.deliveryStatus === 'pending_confirmation')
  await harness.service.settleAdvice(session.id, String(log?.advisor?.reviewId ?? ''), true)
}

export function reviewingFrames(events: readonly AcpEvent[]): Array<{ active: boolean }> {
  return events.filter((event): event is Extract<AcpEvent, { type: 'advisor/reviewing' }> => event.type === 'advisor/reviewing')
}
