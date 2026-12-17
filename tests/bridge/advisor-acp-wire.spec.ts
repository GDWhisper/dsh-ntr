/**
 * ACP advisor channel over a REAL BridgeManager + ACP mock agent child:
 * verifies the temp session is started with the reviewed workspace, hidden
 * from `sessions/list`, configured via `session/set_config_option`, receives
 * the read-only transcript prompt, and is closed/pruned afterwards.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpAdvisorService, BridgeManager, readAdvisorWorkspaceStatus } from '../../src/bridge.ts'
import type { AcpAdvisorHost, AdvisorAcpPort, AdvisorAgentLike, AdvisorSessionLike } from '../../src/bridge.ts'
import { EventHub, dispatchRpc } from '../../src/impl.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../../src/protocol.ts'
import type { AcpAdvisorSettings, AcpEvent } from '../../src/protocol.ts'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    try { await cleanup() } catch { /* teardown continues */ }
  }
})

async function until(condition: () => boolean, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition never became true')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

function makeAdvisorMockAgent(dir: string, logPath: string) {
  const acpSdkUrl = new URL('../../node_modules/@agentclientprotocol/sdk/dist/acp.js', import.meta.url).href
  const scriptPath = join(dir, 'advisor-mock-agent.mjs')
  const code = `
import { appendFileSync } from 'node:fs'
import { Writable, Readable } from 'node:stream'
import { agent, methods, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(acpSdkUrl)}

const log = event => appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(event) + '\\n')
const sessions = new Map()
let seq = 0

const optionsFor = (model, effort = 'low') => [
  {
    configId: 'model', name: 'Model', type: 'select', category: 'model', currentValue: model,
    options: [{ value: 'm-a', name: 'Model A' }, { value: 'm-b', name: 'Model B' }],
  },
  {
    configId: 'thought', name: 'Thought', type: 'select', category: 'thought_level', currentValue: effort,
    options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
  },
]

const app = agent({ name: 'advisor-mock' })
  .onRequest(methods.agent.initialize, () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: {},
    agentInfo: { name: 'advisor-mock', title: 'Advisor Mock', version: '1.0.0' },
    authMethods: [],
  }))
  .onRequest(methods.agent.session.new, ctx => {
    const sessionId = 'advisor-temp-' + String(++seq)
    sessions.set(sessionId, { model: 'm-a', effort: 'low' })
    log({ kind: 'new', cwd: ctx.params.cwd })
    return { sessionId, configOptions: optionsFor('m-a') }
  })
  .onRequest(methods.agent.session.setConfigOption, ctx => {
    const session = sessions.get(ctx.params.sessionId) ?? { model: 'm-a', effort: 'low' }
    if (ctx.params.configId === 'model') session.model = String(ctx.params.value)
    if (ctx.params.configId === 'thought') session.effort = String(ctx.params.value)
    sessions.set(ctx.params.sessionId, session)
    log({ kind: 'config', configId: ctx.params.configId, value: ctx.params.value })
    return { configOptions: optionsFor(session.model, session.effort) }
  })
  .onRequest(methods.agent.session.prompt, async ctx => {
    const { sessionId } = ctx.params
    const text = ctx.params.prompt.filter(part => part.type === 'text').map(part => part.text).join('')
    log({ kind: 'prompt', text })
    const send = update => ctx.client.notify(methods.client.session.update, { sessionId, update })
    await new Promise(resolve => setTimeout(resolve, 300))
    await send({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hidden thought' } })
    const advice = text.includes('Keep the range 3-50.')
      ? JSON.stringify({ verdict: 'advice', advice: 'ACP advisor: restore the requested range.' })
      : JSON.stringify({ verdict: 'no_concerns' })
    await send({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: advice } })
    log({ kind: 'prompt-done', sessionId })
    return { stopReason: 'end_turn' }
  })
  .onRequest(methods.agent.session.close, ctx => {
    log({ kind: 'close', sessionId: ctx.params.sessionId })
    sessions.delete(ctx.params.sessionId)
    return {}
  })

app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))
`
  writeFileSync(scriptPath, code, 'utf8')
  return {
    id: 'advisor-acp',
    title: 'Advisor ACP',
    command: process.execPath,
    args: [scriptPath],
    env: {},
    cwd: dir,
    allowedCwdRoots: [dir],
  }
}

function makeMainSession(cwd: string): AdvisorSessionLike & { messages: Array<Record<string, unknown>> } {
  const messages: Array<Record<string, unknown>> = [
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Keep the range 3-50.' }] },
  ]
  return {
    header: { cwd },
    messages,
    snapshotEvents: () => [],
    deriveMessages: () => messages as never,
  }
}

describe('ACP advisor channel wiring (real BridgeManager + mock agent)', () => {
  it('runs the review through a hidden temp session on the reviewed workspace and closes it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-advisor-acp-wire-'))
    const logPath = join(dir, 'wire.jsonl')
    cleanups.push(() => { rmSync(dir, { recursive: true, force: true }) })
    const def = makeAdvisorMockAgent(dir, logPath)
    const hub = new EventHub()
    const events: AcpEvent[] = []
    hub.subscribe(event => { events.push(event) })
    const manager = new BridgeManager([def], hub, 500)
    cleanups.push(async () => { await manager.shutdownAll() })

    const settings: AcpAdvisorSettings = {
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      nativeDefaultEnabled: true,
      mode: 'proactive',
      channel: 'acp',
      acp: { agentId: def.id, model: 'm-a' },
      reviewEverySteps: 1,
      deliveryReview: false,
    }
    const listeners = new Map<string, (...args: never[]) => unknown>()
    const port: AdvisorAcpPort = {
      defOf: agentId => manager.defOf(agentId),
      startSession: (agentId, cwd, opts) => manager.startSession(agentId, cwd, opts),
      setPermissionPolicy: (sessionId, policy) => manager.setPermissionPolicy(sessionId, policy),
      sessionOptions: sessionId => manager.sessionOptions(sessionId),
      setConfigOption: (sessionId, configId, value) => manager.setConfigOption(sessionId, configId, value),
      prompt: (sessionId, text) => manager.prompt(sessionId, text),
      cancel: sessionId => manager.cancel(sessionId),
      closeSession: sessionId => manager.closeSession(sessionId),
      transcript: (sessionId, afterSeq) => manager.transcript(sessionId, afterSeq),
      subscribe: sink => hub.subscribe(sink),
      readWorkspaceStatus: readAdvisorWorkspaceStatus,
    }
    const host: AcpAdvisorHost = {
      hub,
      settings: () => settings,
      getLlm: () => undefined,
      onEvent: (name, listener) => {
        listeners.set(name, listener)
        return () => { listeners.delete(name) }
      },
      sessions: () => ({ get: () => undefined }),
      acp: port,
      newId: () => 'relay-1',
    }
    const service = new AcpAdvisorService(host)
    const dispose = service.attach()
    cleanups.push(dispose)

    const mainSession = makeMainSession(dir)
    const agent: AdvisorAgentLike = { session: mainSession, steer: () => {} }
    const preStep = (step: number) => {
      const listener = listeners.get('agent/pre-step')
      if (listener === undefined) throw new Error('no pre-step listener')
      return (listener as unknown as (payload: unknown, next: () => Promise<unknown>) => Promise<{ kind: string; messages: Array<Record<string, unknown>> }>)(
        { agent, turn: 1, step, signal: new AbortController().signal, messages: [] },
        async () => ({ kind: 'enter', messages: [] }),
      )
    }

    // Step 1 is not due (completed = 0); step 2 triggers the review (completed = 1).
    await preStep(1)
    const pending = preStep(2)
    await until(() => events.some(event => event.type === 'session/created' && event.session.agentId === def.id))
    const created = events.find((event): event is Extract<AcpEvent, { type: 'session/created' }> =>
      event.type === 'session/created' && event.session.agentId === def.id)
    expect(created?.session.hidden).toBe(true)
    expect(created?.session.cwd.replaceAll('\\', '/')).toBe(dir.replaceAll('\\', '/'))
    await until(() => service.hidesSession(created?.sessionId ?? ''))
    // The temp session must stay out of the browser session list while in flight.
    const listed = await dispatchRpc(manager, 'sessions/list', {})
    expect(listed).toMatchObject({ ok: true, value: { sessions: [] } })
    expect(manager.agentViews()[0].liveSessions).toEqual([])

    const decision = await pending
    const relay = decision.messages[0] as { content: Array<{ text: string }>; source: unknown }
    expect(relay.source).toEqual({ kind: 'dsh-ntr', form: 'relay' })
    expect(relay.content[0].text).toContain('ACP advisor: restore the requested range.')
    expect(relay.content[0].text).not.toContain('hidden thought')

    const log = readFileSync(logPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
    expect(log.find(entry => entry.kind === 'new')?.cwd).toBeTruthy()
    expect(log.find(entry => entry.kind === 'config')).toMatchObject({ configId: 'model', value: 'm-a' })
    const prompt = String(log.find(entry => entry.kind === 'prompt')?.text ?? '')
    expect(prompt).toContain('may read files there to verify facts')
    expect(prompt).toContain('Keep the range 3-50.')
    expect(log.some(entry => entry.kind === 'close')).toBe(true)
    await until(() => service.hidesSession(created?.sessionId ?? '') === false)
    expect(await manager.sessions()).toEqual([])
    expect(manager.agentViews()[0].liveSessions).toEqual([])
  }, 30_000)
})
