/**
 * Cross-restart reuse of ACP advisor sessions: a clean turn's durable binding
 * rehydrates through session/load, sends only the delta, and every stale or
 * dirty checkpoint is discarded before it can poison the next host.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpAdvisorBindingStore, AcpAdvisorService } from '../src/bridge.ts'
import type { AcpAdvisorHost, AdvisorAcpPort, AdvisorAgentLike, AdvisorSessionLike } from '../src/bridge.ts'
import type { AdvisorAcpSessionRestore } from '../src/bridge/advisor-acp-session.ts'
import { EventHub } from '../src/impl.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'
import type { AcpAdvisorCallLog, AcpAdvisorSettings, AcpDelegatePolicy, AcpEvent, AcpStartSessionOpts } from '../src/protocol.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    try { cleanup() } catch { /* teardown continues */ }
  }
})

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

interface Behavior {
  kind?: 'advice' | 'no_concerns' | 'empty' | 'hang'
  text?: string
}

interface FakePortOptions {
  prefix?: string
  failModels?: readonly string[]
  models?: readonly string[]
  replayAdvice?: string
}

class FakePort implements AdvisorAcpPort {
  readonly calls = {
    starts: [] as Array<{ agentId: string; cwd: string | undefined; opts: AcpStartSessionOpts | undefined }>,
    prompts: [] as Array<{ sessionId: string; text: string }>,
    cancels: [] as string[],
    closes: [] as string[],
    ensureLives: [] as Array<{ sessionId: string; restore?: AdvisorAcpSessionRestore }>,
  }
  definition: { command: string } = { command: 'fake-acp' }
  live = true
  private readonly hub = new EventHub()
  private readonly sessions = new Map<string, { seq: number; entries: Array<{ seq: number; update: unknown }> }>()
  private readonly acpIds = new Map<string, string>()
  hiddenAtEnsureLive: boolean[] = []
  isHidden?: (sessionId: string) => boolean
  private nextId = 0
  private readonly prefix: string
  private readonly failModels: ReadonlySet<string>
  offeredModels: readonly string[]

  constructor(private readonly behaviors: Behavior[], options: FakePortOptions = {}) {
    this.prefix = options.prefix ?? 'a'
    this.failModels = new Set(options.failModels ?? [])
    this.offeredModels = options.models ?? ['m1', 'm2']
    this.replayAdvice = options.replayAdvice
  }

  private readonly replayAdvice?: string

  defOf() { return this.definition }

  acpSessionId(sessionId: string): string | undefined { return this.acpIds.get(sessionId) }

  async startSession(agentId: string, cwd: string | undefined, opts?: AcpStartSessionOpts) {
    this.calls.starts.push({ agentId, cwd, opts })
    const sessionId = `${this.prefix}${String(++this.nextId)}`
    this.acpIds.set(sessionId, `acp-${sessionId}`)
    this.sessions.set(sessionId, { seq: 0, entries: [] })
    return { sessionId, cwd: cwd ?? '/workspace' }
  }

  async ensureLive(sessionId: string, restore?: AdvisorAcpSessionRestore): Promise<void> {
    this.calls.ensureLives.push({ sessionId, ...(restore === undefined ? {} : { restore }) })
    this.hiddenAtEnsureLive.push(this.isHidden?.(sessionId) === true)
    if (!this.sessions.has(sessionId)) this.sessions.set(sessionId, { seq: 0, entries: [] })
    if (restore !== undefined) this.acpIds.set(sessionId, restore.acpSessionId)
    if (this.replayAdvice !== undefined) {
      const session = this.sessions.get(sessionId)!
      session.seq += 1
      session.entries.push({
        seq: session.seq,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify({ verdict: 'advice', advice: this.replayAdvice }) } },
      })
    }
  }

  setPermissionPolicy(_sessionId: string, _policy: AcpDelegatePolicy): void {}

  sessionOptions() {
    if (!this.live) return undefined
    return {
      configOptions: [
        { ...CONFIG_OPTIONS[0], options: this.offeredModels.map(value => ({ value, name: value.toUpperCase() })) },
        CONFIG_OPTIONS[1],
      ],
    }
  }

  async setConfigOption(_sessionId: string, _configId: string, value: string) {
    if (this.failModels.has(value)) throw new Error(`model ${value} is unavailable`)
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
  header: { cwd?: string }
}

function makeSession(id: string): FakeSession {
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

function makeStore(): { storePath: string; open: () => AcpAdvisorBindingStore } {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-advisor-resume-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const storePath = join(dir, 'advisor-bindings.json')
  return { storePath, open: () => new AcpAdvisorBindingStore(storePath) }
}

function makeHarness(
  port: FakePort,
  storePath: string,
  settingsPatch: Partial<AcpAdvisorSettings> = {},
  diffText?: string,
) {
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
  const host: AcpAdvisorHost = {
    hub,
    settings: () => settings,
    getLlm: () => undefined,
    onEvent: (name, listener) => {
      listeners.set(name, listener)
      return () => { listeners.delete(name) }
    },
    sessions: () => ({ get: () => undefined }),
    readWorkspaceDiff: async () => diffText,
    acp: port,
    bindingStore: new AcpAdvisorBindingStore(storePath),
    newId: () => 'relay-1',
    record: { read: async () => ({ enabled: true }), append: async () => true },
  }
  const service = new AcpAdvisorService(host)
  const dispose = service.attach()
  const shutdown = (): void => { port.live = false; dispose() }
  return { service, settings, hub, events, port, listeners, dispose, shutdown, store: host.bindingStore! }
}

function advisorLogs(events: readonly AcpEvent[]): AcpAdvisorCallLog[] {
  return events.flatMap(event => event.type === 'agent/notice' && event.advisor !== undefined ? [event.advisor] : [])
}

describe('ACP advisor resume after host restart', () => {
  it('restores a clean binding through session/load and sends only the delta', async () => {
    const { storePath, open } = makeStore()
    const session = makeSession('resume-restart')
    const firstPort = new FakePort([{ kind: 'advice', text: 'FIRST' }], { prefix: 'a' })
    const first = makeHarness(firstPort, storePath)
    expect(await first.service.consult(session)).toContain('FIRST')
    expect(firstPort.calls.starts).toHaveLength(1)
    expect(open().get('resume-restart')).toMatchObject({
      sessionId: 'a1', acpSessionId: 'acp-a1', agentId: 'cb', model: 'm1', cwd: '/workspace',
      cursor: { anchorId: 'u1' },
    })

    // The first process exits; the durable checkpoint survives its dispose.
    first.shutdown()
    expect(open().get('resume-restart')?.sessionId).toBe('a1')

    session.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    const secondPort = new FakePort([{ kind: 'advice', text: 'SECOND' }], { prefix: 'b' })
    const second = makeHarness(secondPort, storePath)
    secondPort.isHidden = sessionId => second.service.hidesSession(sessionId)
    expect(await second.service.consult(session)).toContain('SECOND')
    expect(secondPort.calls.starts).toEqual([])
    expect(secondPort.calls.ensureLives).toHaveLength(1)
    expect(secondPort.hiddenAtEnsureLive[0]).toBe(true)
    expect(secondPort.calls.ensureLives[0]).toMatchObject({
      sessionId: 'a1',
      restore: { sessionId: 'a1', acpSessionId: 'acp-a1', agentId: 'cb', cwd: '/workspace' },
    })
    expect(secondPort.calls.prompts).toHaveLength(1)
    expect(secondPort.calls.prompts[0]!.sessionId).toBe('a1')
    expect(secondPort.calls.prompts[0]!.text).toContain('NEW-WORK')
    expect(secondPort.calls.prompts[0]!.text).not.toContain('ORIGINAL-TASK')
    expect(second.service.hidesSession('a1')).toBe(true)
    expect(open().get('resume-restart')?.cursor.anchorId).toBe('a2')
    second.shutdown()
  })

  it('ignores replayed ACP history so a restored session cannot resurrect an old answer', async () => {
    const { storePath } = makeStore()
    const session = makeSession('resume-replay')
    const firstPort = new FakePort([{ kind: 'advice', text: 'FIRST' }], { prefix: 'a' })
    const first = makeHarness(firstPort, storePath)
    await first.service.consult(session)
    first.shutdown()

    session.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    const secondPort = new FakePort([{ kind: 'empty' }], { prefix: 'b', replayAdvice: 'REPLAYED-OLD' })
    const second = makeHarness(secondPort, storePath)
    const answer = await second.service.consult(session)
    expect(answer).not.toContain('REPLAYED-OLD')
    expect(secondPort.calls.ensureLives).toHaveLength(1)
    expect(secondPort.calls.starts).toEqual([])
    expect(advisorLogs(second.events).some(log => log.outcome === 'protocol_error')).toBe(true)
    second.shutdown()
  })

  it('does not save a fresh checkpoint before the protocol verdict validates', async () => {
    const { storePath, open } = makeStore()
    const session = makeSession('fresh-invalid')
    const port = new FakePort([{ kind: 'empty' }], { prefix: 'a' })
    const harness = makeHarness(port, storePath)
    const saves: string[] = []
    const save = harness.store.save.bind(harness.store)
    harness.store.save = entry => { saves.push(entry.reviewedSessionId); return save(entry) }
    await harness.service.consult(session)
    expect(advisorLogs(harness.events).some(log => log.outcome === 'protocol_error')).toBe(true)
    expect(saves).toEqual([])
    expect(open().get('fresh-invalid')).toBeUndefined()
    await until(() => port.calls.closes.includes('a1'))
    harness.shutdown()
  })

  it('removes the durable checkpoint before sending a prompt and rebuilds after a dirty turn', async () => {
    const { storePath, open } = makeStore()
    const session = makeSession('resume-dirty')
    const firstPort = new FakePort([{ kind: 'advice', text: 'FIRST' }, { kind: 'hang' }], { prefix: 'a' })
    const first = makeHarness(firstPort, storePath)
    await first.service.consult(session)
    expect(open().get('resume-dirty')).toBeDefined()

    session.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    first.settings.timeoutMs = 200
    const pending = first.service.consult(session)
    await until(() => firstPort.calls.prompts.length === 2)
    expect(open().get('resume-dirty')).toBeUndefined()
    expect(await pending).toContain('did not answer in time')
    await until(() => firstPort.calls.closes.includes('a1'))
    expect(open().get('resume-dirty')).toBeUndefined()
    first.shutdown()

    const secondPort = new FakePort([{ kind: 'advice', text: 'SECOND' }], { prefix: 'b' })
    const second = makeHarness(secondPort, storePath)
    expect(await second.service.consult(session)).toContain('SECOND')
    expect(secondPort.calls.ensureLives).toEqual([])
    expect(secondPort.calls.starts).toHaveLength(1)
    expect(secondPort.calls.prompts[0]!.text).toContain('ORIGINAL-TASK')
    second.shutdown()
  })

  it('does not resurrect an invalidated checkpoint when deleting it failed', async () => {
    const { storePath, open } = makeStore()
    const session = makeSession('resume-invalidate-fail')
    const first = makeHarness(new FakePort([{ kind: 'advice', text: 'FIRST' }], { prefix: 'a' }), storePath)
    await first.service.consult(session)
    first.shutdown()

    const secondPort = new FakePort([{ kind: 'advice', text: 'SECOND' }], { prefix: 'b' })
    const second = makeHarness(secondPort, storePath)
    second.store.delete = () => false
    const listener = second.listeners.get('session/event') as unknown as (rawSession: unknown, event: unknown) => void
    listener(session, { type: 'compaction/summary' })
    session.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    expect(await second.service.consult(session)).toContain('SECOND')
    expect(secondPort.calls.ensureLives).toEqual([])
    expect(secondPort.calls.starts).toHaveLength(1)
    expect(secondPort.calls.prompts[0]!.text).toContain('ORIGINAL-TASK')
    expect(open().get('resume-invalidate-fail')?.sessionId).toBe('b1')
    second.shutdown()
  })

  it('deletes an unopened persisted binding when its host session is invalidated', async () => {
    const { storePath, open } = makeStore()
    const session = makeSession('resume-event')
    const firstPort = new FakePort([{ kind: 'advice', text: 'FIRST' }], { prefix: 'a' })
    const first = makeHarness(firstPort, storePath)
    await first.service.consult(session)
    first.shutdown()
    expect(open().get('resume-event')).toBeDefined()

    const secondPort = new FakePort([], { prefix: 'b' })
    const second = makeHarness(secondPort, storePath)
    const listener = second.listeners.get('session/event') as unknown as (rawSession: unknown, event: unknown) => void
    listener(session, { type: 'compaction/summary' })
    expect(open().get('resume-event')).toBeUndefined()
    expect(secondPort.calls.ensureLives).toEqual([])
    second.shutdown()
  })

  it('deletes persisted bindings for an edited or deleted advisor agent before they are loaded', async () => {
    const { storePath, open } = makeStore()
    const session = makeSession('resume-agent')
    const first = makeHarness(new FakePort([{ kind: 'advice', text: 'FIRST' }], { prefix: 'a' }), storePath)
    await first.service.consult(session)
    first.shutdown()
    expect(open().get('resume-agent')).toBeDefined()

    const second = makeHarness(new FakePort([], { prefix: 'b' }), storePath)
    second.service.invalidateAgent('cb')
    expect(open().get('resume-agent')).toBeUndefined()
    second.shutdown()
  })

  it('rebuilds from a fresh full snapshot when the persisted anchor is gone', async () => {
    const { storePath } = makeStore()
    const session = makeSession('resume-anchor')
    const first = makeHarness(new FakePort([{ kind: 'advice', text: 'FIRST' }], { prefix: 'a' }), storePath)
    await first.service.consult(session)
    first.shutdown()

    session.messages = [{ id: 'u2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'REPLACED-TASK' }] }]
    const secondPort = new FakePort([{ kind: 'advice', text: 'SECOND' }], { prefix: 'b' })
    const second = makeHarness(secondPort, storePath)
    expect(await second.service.consult(session)).toContain('SECOND')
    expect(secondPort.calls.ensureLives).toEqual([])
    expect(secondPort.calls.starts).toHaveLength(1)
    expect(secondPort.calls.prompts[0]!.text).toContain('REPLACED-TASK')
    second.shutdown()
  })

  it('follows a persisted fallback binding instead of dropping it when the primitive had failed', async () => {
    const { storePath } = makeStore()
    const session = makeSession('resume-fallback')
    const settingsPatch = { acp: { agentId: 'cb', model: 'm1' }, acpFallbacks: [{ agentId: 'cb', model: 'm2' }] }
    const firstPort = new FakePort([{ kind: 'advice', text: 'FIRST' }, { kind: 'advice', text: 'SECOND' }], { prefix: 'a', failModels: ['m1'] })
    const first = makeHarness(firstPort, storePath, settingsPatch)
    expect(await first.service.consult(session)).toContain('FIRST')
    expect(firstPort.calls.prompts).toHaveLength(1)
    expect(new AcpAdvisorBindingStore(storePath).get('resume-fallback')?.model).toBe('m2')
    first.shutdown()

    session.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    const secondPort = new FakePort([{ kind: 'advice', text: 'SECOND' }], { prefix: 'b', failModels: ['m1'] })
    const second = makeHarness(secondPort, storePath, settingsPatch)
    expect(await second.service.consult(session)).toContain('SECOND')
    expect(secondPort.calls.ensureLives).toHaveLength(1)
    expect(secondPort.calls.ensureLives[0]!.restore?.acpSessionId).toBe('acp-a2')
    expect(secondPort.calls.starts).toEqual([])
    expect(secondPort.calls.prompts[0]!.text).not.toContain('ORIGINAL-TASK')
    second.shutdown()
  })

  it('does not let a restored unavailable fallback lock out the primary candidate', async () => {
    const { storePath, open } = makeStore()
    const session = makeSession('resume-lock-fallback')
    const settingsPatch = { acp: { agentId: 'cb', model: 'm1' }, acpFallbacks: [{ agentId: 'cb', model: 'm2' }] }
    const firstPort = new FakePort([{ kind: 'advice', text: 'FIRST' }], { prefix: 'a', models: ['m1', 'm2'], failModels: ['m1'] })
    const first = makeHarness(firstPort, storePath, settingsPatch)
    await first.service.consult(session)
    expect(open().get('resume-lock-fallback')?.model).toBe('m2')
    first.shutdown()

    session.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    const secondPort = new FakePort([{ kind: 'advice', text: 'SECOND' }], { prefix: 'b', models: ['m1'] })
    const second = makeHarness(secondPort, storePath, settingsPatch)
    expect(await second.service.consult(session)).toContain('SECOND')
    expect(secondPort.calls.ensureLives).toHaveLength(1)
    expect(secondPort.calls.starts).toHaveLength(1)
    expect(secondPort.calls.prompts).toHaveLength(1)
    expect(secondPort.calls.prompts[0]!.text).toContain('ORIGINAL-TASK')
    expect(open().get('resume-lock-fallback')?.model).toBe('m1')
    second.shutdown()
  })

  it('falls back past a locked candidate that becomes unavailable in-process', async () => {
    const { storePath, open } = makeStore()
    const session = makeSession('resume-lock-inprocess')
    const settingsPatch = { acp: { agentId: 'cb', model: 'm1' }, acpFallbacks: [{ agentId: 'cb', model: 'm2' }] }
    const port = new FakePort([{ kind: 'advice', text: 'FIRST' }, { kind: 'advice', text: 'SECOND' }], { prefix: 'a', models: ['m2'] })
    const harness = makeHarness(port, storePath, settingsPatch)
    expect(await harness.service.consult(session)).toContain('FIRST')
    expect(open().get('resume-lock-inprocess')?.model).toBe('m2')

    // m2 stays in settings but disappears from the agent's live model list.
    port.offeredModels = ['m1']
    session.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    expect(await harness.service.consult(session)).toContain('SECOND')
    const lastPrompt = port.calls.prompts[port.calls.prompts.length - 1]!
    expect(lastPrompt.text).toContain('ORIGINAL-TASK')
    expect(open().get('resume-lock-inprocess')?.model).toBe('m1')
    harness.shutdown()
  })

  it('drops a persisted binding when its candidate is no longer configured', async () => {
    const { storePath, open } = makeStore()
    const session = makeSession('resume-candidate')
    const first = makeHarness(new FakePort([{ kind: 'advice', text: 'FIRST' }], { prefix: 'a' }), storePath)
    await first.service.consult(session)
    first.shutdown()

    session.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    const secondPort = new FakePort([{ kind: 'advice', text: 'SECOND' }], { prefix: 'b' })
    const second = makeHarness(secondPort, storePath, { acp: { agentId: 'cb', model: 'm2' } })
    expect(await second.service.consult(session)).toContain('SECOND')
    expect(secondPort.calls.ensureLives).toEqual([])
    expect(secondPort.calls.starts).toHaveLength(1)
    expect(secondPort.calls.prompts[0]!.text).toContain('ORIGINAL-TASK')
    expect(open().get('resume-candidate')?.model).toBe('m2')
    second.shutdown()
  })

  it('writes only digests of cursor material, never transcript or diff text', async () => {
    const { storePath } = makeStore()
    const session = makeSession('resume-privacy')
    session.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'TAIL-SECRET' }] })
    const firstPort = new FakePort([{ kind: 'advice', text: 'FIRST' }], { prefix: 'a' })
    const first = makeHarness(firstPort, storePath, {}, 'DIFF-SECRET-CONTENT')
    await first.service.consult(session)
    const raw = readFileSync(storePath, 'utf8')
    expect(raw).not.toContain('ORIGINAL-TASK')
    expect(raw).not.toContain('TAIL-SECRET')
    expect(raw).not.toContain('DIFF-SECRET-CONTENT')
    expect(raw).not.toContain('anchorSignature')
    expect(raw).not.toContain('diffText')
    expect(raw).toContain('"anchorHash"')
    first.shutdown()

    // Same diff + a new message: the hashed cursor restores and the unchanged
    // diff is not resent.
    session.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    const secondPort = new FakePort([{ kind: 'advice', text: 'SECOND' }], { prefix: 'b' })
    const second = makeHarness(secondPort, storePath, {}, 'DIFF-SECRET-CONTENT')
    expect(await second.service.consult(session)).toContain('SECOND')
    expect(secondPort.calls.ensureLives).toHaveLength(1)
    expect(secondPort.calls.prompts[0]!.text).toContain('NEW-WORK')
    expect(secondPort.calls.prompts[0]!.text).not.toContain('DIFF-SECRET-CONTENT')
    second.shutdown()

    // A changed diff is included after another restart.
    session.messages.push({ id: 'a3', role: 'assistant', content: [{ type: 'text', text: 'MORE-WORK' }] })
    const thirdPort = new FakePort([{ kind: 'advice', text: 'THIRD' }], { prefix: 'c' })
    const third = makeHarness(thirdPort, storePath, {}, 'DIFF-CHANGED-CONTENT')
    expect(await third.service.consult(session)).toContain('THIRD')
    expect(thirdPort.calls.ensureLives).toHaveLength(1)
    expect(thirdPort.calls.prompts[0]!.text).toContain('DIFF-CHANGED-CONTENT')
    expect(thirdPort.calls.prompts[0]!.text).toContain('MORE-WORK')
    third.shutdown()
  })

  it('drops a persisted binding when its setting fingerprint changed while the host was down', async () => {
    const { storePath } = makeStore()
    const session = makeSession('resume-fingerprint')
    const first = makeHarness(new FakePort([{ kind: 'advice', text: 'FIRST' }], { prefix: 'a' }), storePath)
    await first.service.consult(session)
    first.shutdown()

    session.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    const secondPort = new FakePort([{ kind: 'advice', text: 'SECOND' }], { prefix: 'b' })
    const second = makeHarness(secondPort, storePath, { interventionMode: 'active' })
    expect(await second.service.consult(session)).toContain('SECOND')
    expect(secondPort.calls.ensureLives).toEqual([])
    expect(secondPort.calls.starts).toHaveLength(1)
    expect(secondPort.calls.prompts[0]!.text).toContain('ORIGINAL-TASK')
    second.shutdown()
  })

  it('never reuses the old session when its checkpoint cannot be invalidated', async () => {
    const { storePath, open } = makeStore()
    const session = makeSession('resume-write-fail')
    const first = makeHarness(new FakePort([{ kind: 'advice', text: 'FIRST' }], { prefix: 'a' }), storePath)
    await first.service.consult(session)
    first.shutdown()

    session.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    const secondPort = new FakePort([{ kind: 'advice', text: 'SECOND' }], { prefix: 'b' })
    const second = makeHarness(secondPort, storePath)
    second.store.delete = () => false
    expect(await second.service.consult(session)).toContain('SECOND')
    expect(secondPort.calls.ensureLives).toHaveLength(1)
    expect(secondPort.calls.closes).toContain('a1')
    expect(secondPort.calls.starts).toHaveLength(1)
    expect(secondPort.calls.prompts[0]!.text).toContain('ORIGINAL-TASK')
    expect(open().get('resume-write-fail')?.sessionId).toBe('b1')
    second.shutdown()
  })

  it('ignores malformed persisted entries while keeping valid siblings', async () => {
    const { storePath } = makeStore()
    const session = makeSession('resume-sibling')
    const first = makeHarness(new FakePort([{ kind: 'advice', text: 'FIRST' }], { prefix: 'a' }), storePath)
    await first.service.consult(session)
    first.shutdown()
    const parsed = JSON.parse(readFileSync(storePath, 'utf8')) as { bindings: Record<string, unknown> }
    parsed.bindings.bad = { sessionId: 's', acpSessionId: 'a', agentId: 'cb', model: 'm1', effort: null, cwd: '/w', fingerprint: 'f', cursor: { anchorId: '', anchorHash: '', tailHashes: 'nope', diffHash: null, spentTokens: -1 } }
    parsed.bindings['bad-type'] = 'not an object'
    writeFileSync(storePath, JSON.stringify(parsed), 'utf-8')
    const store = new AcpAdvisorBindingStore(storePath)
    expect(store.get('bad')).toBeUndefined()
    expect(store.get('bad-type')).toBeUndefined()
    expect(store.get('resume-sibling')?.agentId).toBe('cb')
    expect(store.size).toBe(1)
  })

  it('closes a detached hidden session that is still live when no bridge shutdown follows', async () => {
    const { storePath, open } = makeStore()
    const session = makeSession('resume-detach-sweep')
    const port = new FakePort([{ kind: 'advice', text: 'FIRST' }], { prefix: 'a' })
    const harness = makeHarness(port, storePath)
    await harness.service.consult(session)
    harness.dispose()
    await until(() => port.calls.closes.includes('a1'))
    expect(open().get('resume-detach-sweep')).toBeUndefined()
  })

  it('treats a corrupt checkpoint file as empty and still serves a fresh review', async () => {
    const { storePath } = makeStore()
    writeFileSync(storePath, '{not json', 'utf-8')
    const session = makeSession('resume-corrupt')
    const port = new FakePort([{ kind: 'advice', text: 'FRESH' }], { prefix: 'a' })
    const harness = makeHarness(port, storePath)
    expect(await harness.service.consult(session)).toContain('FRESH')
    expect(port.calls.ensureLives).toEqual([])
    expect(port.calls.starts).toHaveLength(1)
    harness.shutdown()
  })
})
