/**
 * Shared fakes and event drivers for the `AcpAdvisorService` specs.
 * Drives the real service through fake host events (pre-step waterfall,
 * turn-stopping, inbox, session events) and a scripted fake LLM runtime.
 * No real model call, no subprocess, no lifecycle hooks.
 */
import { AcpAdvisorService } from '../../src/bridge.ts'
import type { AcpAdvisorHost, AdvisorAgentLike, AdvisorLlmChunk, AdvisorLlmLike, AdvisorSessionLike } from '../../src/bridge.ts'
import { EventHub } from '../../src/impl.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../../src/protocol.ts'
import type { AcpAdvisorCallLog, AcpAdvisorSessionConfig, AcpAdvisorSessionPatch, AcpAdvisorSettings, AcpEvent } from '../../src/protocol.ts'

export interface FakeSession extends AdvisorSessionLike {
  messages: Array<Record<string, unknown>>
  header: { origin?: unknown; delegationDepth?: unknown; cwd?: unknown; agentPreset?: unknown }
}

export const advice = (text: string): string => JSON.stringify({ verdict: 'advice', advice: text })

export function makeSession(options: {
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

export function makeAgent(session: FakeSession): AdvisorAgentLike & { steered: unknown[] } {
  const steered: unknown[] = []
  return {
    session,
    steered,
    steer: (message: unknown) => { steered.push(message); session.messages.push(message as Record<string, unknown>) },
  }
}

export type StreamBehavior =
  | { kind: 'text'; text: string; usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number } }
  | { kind: 'error'; message?: string; code?: string; status?: number }
  | { kind: 'throw'; message?: string; code?: string; status?: number }
  | { kind: 'aborted' }
  | { kind: 'empty' }
  | { kind: 'hang' }

export interface LlmScript {
  streamCalls: Array<Record<string, unknown>>
  resolveCalls: Array<{ provider: string; model: string }>
  behaviors: Record<string, StreamBehavior | StreamBehavior[]>
}

export function makeLlm(options: {
  info?: Record<string, { contextWindow?: number; efforts?: string[]; inputModalities?: string[] }>
  behaviors: Record<string, StreamBehavior | StreamBehavior[]>
  providers?: Array<{ id: string; name?: string }>
  models?: Record<string, Array<{ id: string; name: string }>>
  imageRequestPricing?: (provider: string, model: string) => { priceImages(images: readonly unknown[]): ReadonlyArray<{ visualTokens?: number; text?: string }> } | undefined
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
          yield {
            type: 'finish',
            reason: {
              kind: 'error',
              failure: {
                message: behavior.message ?? 'provider exploded',
                code: behavior.code ?? 'PROVIDER',
                ...(behavior.status === undefined ? {} : { status: behavior.status }),
              },
            },
          }
          return
        }
        if (behavior.kind === 'aborted') {
          yield { type: 'finish', reason: { kind: 'aborted' } }
          return
        }
        if (behavior.kind === 'throw') {
          const message = behavior.message ?? 'provider threw'
          const code = behavior.code ?? 'PROVIDER'
          throw Object.assign(new Error(message), {
            code,
            ...(behavior.status === undefined ? {} : { failure: { message, code, status: behavior.status } }),
          })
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
    ...(options.imageRequestPricing === undefined ? {} : { imageRequestPricing: options.imageRequestPricing }),
  }
  return { llm, script }
}

export function makeHarness(options: {
  settings?: Partial<AcpAdvisorSettings>
  llm?: AdvisorLlmLike
  record?: boolean | null | AcpAdvisorSessionConfig | undefined
  sessions?: Map<string, unknown>
  defaultPreset?: () => string | undefined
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
    ...(options.defaultPreset === undefined ? {} : { defaultPreset: options.defaultPreset }),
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

export async function preStep(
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

export async function turnStopping(harness: ReturnType<typeof makeHarness>, agent: AdvisorAgentLike, turn: number, signal: AbortSignal = new AbortController().signal): Promise<void> {
  const listener = harness.listeners.get('agent/turn-stopping')
  if (listener === undefined) throw new Error('no turn-stopping listener')
  await (listener as unknown as (payload: unknown) => Promise<void>)({ agent, turn, signal })
}

export function inboxInserted(harness: ReturnType<typeof makeHarness>, agent: AdvisorAgentLike, source: { kind?: string; form?: string } | undefined): void {
  const listener = harness.listeners.get('agent/inbox/inserted')
  if (listener === undefined) throw new Error('no inbox listener')
  ;(listener as unknown as (payload: unknown) => void)({ agent, message: { source } })
}

export function sessionEvent(harness: ReturnType<typeof makeHarness>, session: FakeSession, event: unknown): void {
  const listener = harness.listeners.get('session/event')
  if (listener === undefined) throw new Error('no session listener')
  ;(listener as unknown as (session: unknown, event: unknown) => void)(session, event)
}

export function notices(events: readonly AcpEvent[]): Array<{ text: string; quiet?: boolean; advisor?: AcpAdvisorCallLog; level: string }> {
  return events.filter((event): event is Extract<AcpEvent, { type: 'agent/notice' }> => event.type === 'agent/notice')
}

export function reviewingFrames(events: readonly AcpEvent[]): Array<{ active: boolean; startedAt?: number }> {
  return events.filter((event): event is Extract<AcpEvent, { type: 'advisor/reviewing' }> => event.type === 'advisor/reviewing')
}
