/**
 * In-process ACP advisor session reuse: a hidden advisor session survives
 * consecutive reviews of one reviewed conversation, receives deltas only, is
 * dropped on a dirty outcome, and is reset when its context fingerprint moves.
 */
import { describe, expect, it } from 'vitest'
import { AcpAdvisorService } from '../src/bridge.ts'
import type { AcpAdvisorHost, AdvisorAcpPort, AdvisorAgentLike, AdvisorSessionLike } from '../src/bridge.ts'
import { EventHub } from '../src/impl.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'
import type { AcpAdvisorCallLog, AcpAdvisorSettings, AcpDelegatePolicy, AcpEvent, AcpStartSessionOpts } from '../src/protocol.ts'

interface Behavior {
  kind?: 'advice' | 'no_concerns' | 'empty' | 'hang'
  text?: string
  delayMs?: number
}

const CONFIG_OPTIONS = [
  {
    configId: 'model', category: 'model', name: 'Model', currentValue: 'm1',
    options: [{ value: 'm1', name: 'M1' }, { value: 'm2', name: 'M2' }],
  },
  {
    configId: 'thought_level', category: 'thought_level', name: 'Thinking', currentValue: 'low',
    options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
  },
]

class FakePort implements AdvisorAcpPort {
  readonly calls = {
    starts: [] as Array<{ agentId: string; cwd: string | undefined; opts: AcpStartSessionOpts | undefined }>,
    prompts: [] as Array<{ sessionId: string; text: string }>,
    configs: [] as Array<{ sessionId: string; configId: string; value: string }>,
    cancels: [] as string[],
    closes: [] as string[],
  }
  private readonly hub = new EventHub()
  private readonly sessions = new Map<string, { seq: number; entries: Array<{ seq: number; update: unknown }> }>()
  private nextId = 0

  constructor(private readonly behaviors: Behavior[]) {}

  defOf() { return { command: 'fake-acp' } }

  async startSession(agentId: string, cwd: string | undefined, opts?: AcpStartSessionOpts) {
    this.calls.starts.push({ agentId, cwd, opts })
    const sessionId = `s${String(++this.nextId)}`
    this.sessions.set(sessionId, { seq: 0, entries: [] })
    return { sessionId, cwd: cwd ?? '/agent-default' }
  }

  setPermissionPolicy(_sessionId: string, _policy: AcpDelegatePolicy): void {}

  sessionOptions() { return { configOptions: CONFIG_OPTIONS } }

  async setConfigOption(sessionId: string, configId: string, value: string) {
    this.calls.configs.push({ sessionId, configId, value })
  }

  async prompt(sessionId: string, text: string) {
    this.calls.prompts.push({ sessionId, text })
    const behavior = this.behaviors.shift() ?? { kind: 'no_concerns' as const }
    void this.play(sessionId, behavior)
    return { turnId: `turn-${sessionId}` }
  }

  private emit(sessionId: string, update: unknown): void {
    const session = this.sessions.get(sessionId)
    if (session === undefined) return
    session.seq += 1
    session.entries.push({ seq: session.seq, update })
    this.hub.broadcast({ type: 'session/update', sessionId, seq: session.seq, update: update as never })
  }

  private async play(sessionId: string, behavior: Behavior): Promise<void> {
    if (behavior.kind === 'hang') return
    if (behavior.delayMs !== undefined) await new Promise(resolve => setTimeout(resolve, behavior.delayMs))
    if (behavior.kind === 'advice') {
      this.emit(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: JSON.stringify({ verdict: 'advice', advice: behavior.text ?? 'advice' }) },
      })
    } else if (behavior.kind === 'no_concerns') {
      this.emit(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: JSON.stringify({ verdict: 'no_concerns' }) },
      })
    }
    if (this.calls.cancels.includes(sessionId)) return
    this.hub.broadcast({ type: 'turn/end', sessionId, turnId: 't', stopReason: 'end_turn' })
  }

  async cancel(sessionId: string) { this.calls.cancels.push(sessionId) }
  async closeSession(sessionId: string) { this.calls.closes.push(sessionId) }

  transcript(sessionId: string, afterSeq = 0) {
    const session = this.sessions.get(sessionId)
    return { entries: (session?.entries ?? []).filter(entry => entry.seq > afterSeq) }
  }

  subscribe(sink: (event: AcpEvent) => void): () => void { return this.hub.subscribe(sink) }
  async readWorkspaceStatus(): Promise<string | undefined> { return undefined }
}

interface FakeSession extends AdvisorSessionLike {
  id: string
  messages: Array<Record<string, unknown>>
  header: { cwd?: string; origin?: unknown; delegationDepth?: unknown; agentPreset?: unknown }
}

function makeSession(id = 'reuse-1'): FakeSession {
  const session: FakeSession = {
    id,
    header: { cwd: '/workspace' },
    messages: [{ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'ORIGINAL-TASK' }] }],
    snapshotEvents: () => [],
    deriveMessages: () => session.messages as never,
  }
  return session
}

function makeAgent(session: FakeSession): AdvisorAgentLike {
  return { session, steer: () => { /* transcript changes are driven by the test */ } }
}

async function until(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition never became true')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

function makeHarness(behaviors: Behavior[], settingsPatch: Partial<AcpAdvisorSettings> = {}) {
  const settings: AcpAdvisorSettings = {
    ...DEFAULT_ADVISOR_SETTINGS,
    enabled: true,
    mode: 'tool',
    channel: 'acp',
    acp: { agentId: 'cb', model: 'm1' },
    nativeDefaultEnabled: true,
    timeoutMs: 1000,
    ...settingsPatch,
  }
  const hub = new EventHub()
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  const listeners = new Map<string, (...args: never[]) => unknown>()
  const port = new FakePort(behaviors)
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
    readWorkspaceDiff: async () => undefined,
    acp: port,
    newId: () => `relay-${String(++idSeq)}`,
    record: { read: async () => ({ enabled: true }), append: async () => true },
  }
  const service = new AcpAdvisorService(host)
  const dispose = service.attach()
  return { service, settings, hub, events, port, listeners, dispose }
}

async function preStep(h: ReturnType<typeof makeHarness>, agent: AdvisorAgentLike, turn: number, step: number) {
  const listener = h.listeners.get('agent/pre-step')
  if (listener === undefined) throw new Error('no pre-step listener')
  return await (listener as unknown as (payload: unknown, next: () => Promise<unknown>) => Promise<unknown>)(
    { agent, turn, step, signal: new AbortController().signal, messages: [] },
    async () => ({ kind: 'enter', messages: [] }),
  )
}

function advisorLogs(events: readonly AcpEvent[]): AcpAdvisorCallLog[] {
  return events.flatMap(event => event.type === 'agent/notice' && event.advisor !== undefined ? [event.advisor] : [])
}

describe('ACP advisor session reuse', () => {
  it('reuses one hidden session across proactive reviews and sends only new messages', async () => {
    const harness = makeHarness([{ kind: 'no_concerns' }, { kind: 'no_concerns' }], {
      mode: 'proactive', reviewEverySteps: 3, deliveryReview: false,
    })
    const session = makeSession()
    const agent = makeAgent(session)
    for (let step = 1; step <= 3; step += 1) await preStep(harness, agent, 1, step)
    await preStep(harness, agent, 1, 4)
    expect(harness.port.calls.starts).toHaveLength(1)
    expect(harness.port.calls.prompts).toHaveLength(1)
    expect(harness.port.calls.closes).toEqual([])
    expect(harness.service.hidesSession('s1')).toBe(true)
    expect(harness.port.calls.prompts[0]!.text).toContain('ORIGINAL-TASK')

    session.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    let step = 5
    while (harness.port.calls.prompts.length < 2 && step <= 12) {
      await preStep(harness, agent, 1, step)
      step += 1
    }
    expect(harness.port.calls.prompts).toHaveLength(2)
    expect(harness.port.calls.starts).toHaveLength(1)
    expect(harness.port.calls.prompts[1]!.sessionId).toBe('s1')
    expect(harness.port.calls.prompts[1]!.text).toContain('NEW-WORK')
    expect(harness.port.calls.prompts[1]!.text).not.toContain('ORIGINAL-TASK')
    expect(harness.port.calls.closes).toEqual([])
    harness.dispose()
  })

  it('does not recover the previous answer when a reused session replies empty', async () => {
    const harness = makeHarness([{ kind: 'advice', text: 'OLD-ADVICE' }, { kind: 'empty' }])
    const session = makeSession()
    expect(await harness.service.consult(session)).toContain('OLD-ADVICE')
    expect(harness.port.calls.prompts).toHaveLength(1)
    session.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    const second = await harness.service.consult(session)
    expect(second).not.toContain('OLD-ADVICE')
    expect(harness.port.calls.prompts).toHaveLength(2)
    expect(harness.port.calls.prompts[1]!.sessionId).toBe('s1')
    expect(harness.port.calls.prompts[1]!.text).toContain('NEW-WORK')
    expect(advisorLogs(harness.events).some(log => log.outcome === 'protocol_error')).toBe(true)
    await until(() => harness.port.calls.closes.includes('s1'))
    harness.dispose()
  })

  it('drops a timed-out session and starts a fresh full-snapshot session next time', async () => {
    const harness = makeHarness([{ kind: 'advice', text: 'FIRST' }, { kind: 'hang' }, { kind: 'advice', text: 'THIRD' }])
    const session = makeSession()
    await harness.service.consult(session)
    session.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    harness.settings.timeoutMs = 40
    const timedOut = await harness.service.consult(session)
    expect(timedOut).toContain('did not answer in time')
    await until(() => harness.port.calls.closes.includes('s1'))
    expect(harness.port.calls.cancels).toContain('s1')
    harness.settings.timeoutMs = 1000
    await harness.service.consult(session)
    expect(harness.port.calls.starts).toHaveLength(2)
    expect(harness.port.calls.prompts).toHaveLength(3)
    expect(harness.port.calls.prompts[2]!.sessionId).toBe('s2')
    expect(harness.port.calls.prompts[2]!.text).toContain('ORIGINAL-TASK')
    harness.dispose()
  })

  it('rebuilds when a prompt-affecting setting changes', async () => {
    const harness = makeHarness([{ kind: 'advice', text: 'FIRST' }, { kind: 'advice', text: 'SECOND' }])
    const session = makeSession()
    await harness.service.consult(session)
    harness.settings.interventionMode = 'active'
    harness.service.onSettingsChanged()
    session.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    await harness.service.consult(session)
    expect(harness.port.calls.starts).toHaveLength(2)
    expect(harness.port.calls.prompts[1]!.sessionId).toBe('s2')
    expect(harness.port.calls.prompts[1]!.text).toContain('ORIGINAL-TASK')
    harness.dispose()
  })

  it('closes the fresh hidden session if the turn is aborted while the after-status check is awaiting', async () => {
    const harness = makeHarness([{ kind: 'advice', text: 'FIRST' }])
    harness.settings.timeoutMs = 80
    let statusCalls = 0
    harness.port.readWorkspaceStatus = (_cwd, signal) => {
      statusCalls += 1
      if (statusCalls === 1) return Promise.resolve(' M work.ts')
      return new Promise(resolve => {
        if (signal?.aborted === true) { resolve(undefined); return }
        signal?.addEventListener('abort', () => { resolve(undefined) }, { once: true })
      })
    }
    const session = makeSession()
    const result = await harness.service.consult(session)
    expect(result).toContain('did not answer in time')
    expect(statusCalls).toBe(2)
    await until(() => harness.port.calls.closes.includes('s1'))
    await until(() => !harness.service.hidesSession('s1'))
    harness.dispose()
  })

  it('rebuilds after a compaction event even while the old anchor still exists', async () => {
    const harness = makeHarness([{ kind: 'advice', text: 'FIRST' }, { kind: 'advice', text: 'SECOND' }])
    const session = makeSession()
    await harness.service.consult(session)
    const listener = harness.listeners.get('session/event') as unknown as (session: unknown, event: unknown) => void
    listener(session, { type: 'compaction/summary' })
    await harness.service.consult(session)
    expect(harness.port.calls.starts).toHaveLength(2)
    expect(harness.port.calls.prompts[1]!.sessionId).toBe('s2')
    expect(harness.port.calls.prompts[1]!.text).toContain('ORIGINAL-TASK')
    harness.dispose()
  })

  it('drops the binding when the shared process is released for a workspace move or archive', async () => {
    const harness = makeHarness([{ kind: 'advice', text: 'FIRST' }, { kind: 'advice', text: 'SECOND' }, { kind: 'advice', text: 'THIRD' }])
    const session = makeSession()
    await harness.service.consult(session)
    harness.hub.broadcast({ type: 'session/released', sessionId: 's1', cause: 'workspace', reason: 'workspace restart', releasedAt: 1 } as never)
    await until(() => harness.port.calls.closes.includes('s1'))
    await until(() => !harness.service.hidesSession('s1'))
    await harness.service.consult(session)
    expect(harness.port.calls.starts).toHaveLength(2)
    expect(harness.port.calls.prompts[1]!.sessionId).toBe('s2')
    expect(harness.port.calls.prompts[1]!.text).toContain('ORIGINAL-TASK')
    harness.hub.broadcast({ type: 'session/released', sessionId: 's2', cause: 'archived', reason: 'archived chat session', releasedAt: 2 } as never)
    await until(() => harness.port.calls.closes.includes('s2'))
    await until(() => !harness.service.hidesSession('s2'))
    await harness.service.consult(session)
    expect(harness.port.calls.starts).toHaveLength(3)
    expect(harness.port.calls.prompts[2]!.sessionId).toBe('s3')
    harness.dispose()
  })

  it('drops the binding when the reviewed conversation is archived', async () => {
    const harness = makeHarness([{ kind: 'advice', text: 'FIRST' }, { kind: 'advice', text: 'SECOND' }])
    const session = makeSession()
    await harness.service.consult(session)
    harness.service.onSessionArchived(session.id)
    await until(() => harness.port.calls.closes.includes('s1'))
    await until(() => !harness.service.hidesSession('s1'))
    await harness.service.consult(session)
    expect(harness.port.calls.starts).toHaveLength(2)
    expect(harness.port.calls.prompts[1]!.sessionId).toBe('s2')
    harness.dispose()
  })

  it('closes a fresh session when the only id-bearing anchor was omitted by the transcript budget', async () => {
    const harness = makeHarness([{ kind: 'advice', text: 'FIRST' }, { kind: 'advice', text: 'SECOND' }])
    const session = makeSession()
    session.messages = [
      { id: 'huge', role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(300_000) }] },
      { role: 'assistant', content: [{ type: 'text', text: 'latest-tail' }] },
    ]
    expect(await harness.service.consult(session)).toContain('FIRST')
    await until(() => harness.port.calls.closes.includes('s1'))
    expect(harness.service.hidesSession('s1')).toBe(false)
    await harness.service.consult(session)
    expect(harness.port.calls.starts).toHaveLength(2)
    expect(harness.port.calls.prompts[1]!.sessionId).toBe('s2')
    harness.dispose()
  })
})
