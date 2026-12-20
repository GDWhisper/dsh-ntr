/**
 * Real BridgeManager + ACP mock child: an advisor session bound before a host
 * shutdown survives in the binding checkpoint and comes back after restart
 * through `session/load` with the SAME ACP session id, then receives a delta.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpAdvisorBindingStore, AcpAdvisorService, BridgeManager, readAdvisorWorkspaceStatus } from '../../src/bridge.ts'
import type { AcpAdvisorHost, AdvisorAcpPort, AdvisorAgentLike, AdvisorSessionLike } from '../../src/bridge.ts'
import { EventHub, dispatchRpc } from '../../src/impl.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../../src/protocol.ts'
import type { AcpAdvisorSettings, AcpEvent } from '../../src/protocol.ts'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    try { await cleanup() } catch { /* teardown continues */ }
  }
})

function makeAdvisorMockAgent(dir: string, logPath: string, id = 'advisor-acp-resume') {
  const acpSdkUrl = new URL('../../node_modules/@agentclientprotocol/sdk/dist/acp.js', import.meta.url).href
  const scriptPath = join(dir, 'advisor-resume-mock.mjs')
  const knownPath = join(dir, 'known-sessions.json')
  const failLoadPath = join(dir, 'fail-load.flag')
  const code = [
    "import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'",
    "import { Writable, Readable } from 'node:stream'",
    "import { agent, methods, ndJsonStream, PROTOCOL_VERSION } from " + JSON.stringify(acpSdkUrl),
    "const logPath = " + JSON.stringify(logPath),
    "const knownPath = " + JSON.stringify(knownPath),
    "const failLoadPath = " + JSON.stringify(failLoadPath),
    "const log = event => appendFileSync(logPath, JSON.stringify(event) + '\\n')",
    "const known = () => { try { return new Set(JSON.parse(readFileSync(knownPath, 'utf8'))) } catch { return new Set() } }",
    "const remember = id => { const set = known(); set.add(id); writeFileSync(knownPath, JSON.stringify([...set])) }",
    "const sessions = new Map()",
    "let seq = 0",
    "const optionsFor = (model, effort = 'low') => [",
    "  { configId: 'model', name: 'Model', type: 'select', category: 'model', currentValue: model, options: [{ value: 'm-a', name: 'Model A' }, { value: 'm-b', name: 'Model B' }] },",
    "  { configId: 'thought', name: 'Thought', type: 'select', category: 'thought_level', currentValue: effort, options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },",
    "]",
    "const app = agent({ name: 'advisor-resume-mock' })",
    "  .onRequest(methods.agent.initialize, () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: { loadSession: true }, agentInfo: { name: 'advisor-resume-mock', title: 'Advisor Resume Mock', version: '1.0.0' }, authMethods: [] }))",
    "  .onRequest(methods.agent.session.new, ctx => {",
    "    const sessionId = 'advisor-resume-' + String(process.pid) + '-' + String(++seq)",
    "    sessions.set(sessionId, { model: 'm-a', effort: 'low' })",
    "    remember(sessionId)",
    "    log({ kind: 'new', sessionId, cwd: ctx.params.cwd })",
    "    return { sessionId, configOptions: optionsFor('m-a') }",
    "  })",
    "  .onRequest(methods.agent.session.load, async ctx => {",
    "    const { sessionId, cwd } = ctx.params",
    "    const failLoad = existsSync(failLoadPath)",
    "    log({ kind: 'load', sessionId, cwd, known: known().has(sessionId), failed: failLoad })",
    "    if (failLoad) throw new Error('simulated load failure')",
    "    if (!known().has(sessionId)) throw new Error('unknown persisted session')",
    "    sessions.set(sessionId, { model: 'm-a', effort: 'low' })",
    "    const send = update => ctx.client.notify(methods.client.session.update, { sessionId, update })",
    "    await send({ sessionUpdate: 'agent_message_chunk', messageId: 'replay-1', content: { type: 'text', text: JSON.stringify({ verdict: 'advice', advice: 'REPLAYED-OLD' }) } })",
    "    return { configOptions: optionsFor('m-a') }",
    "  })",
    "  .onRequest(methods.agent.session.setConfigOption, ctx => {",
    "    const session = sessions.get(ctx.params.sessionId) ?? { model: 'm-a', effort: 'low' }",
    "    if (ctx.params.configId === 'model') session.model = String(ctx.params.value)",
    "    if (ctx.params.configId === 'thought') session.effort = String(ctx.params.value)",
    "    sessions.set(ctx.params.sessionId, session)",
    "    log({ kind: 'config', configId: ctx.params.configId, value: ctx.params.value })",
    "    return { configOptions: optionsFor(session.model, session.effort) }",
    "  })",
    "  .onRequest(methods.agent.session.prompt, async ctx => {",
    "    const { sessionId } = ctx.params",
    "    const text = ctx.params.prompt.filter(part => part.type === 'text').map(part => part.text).join('')",
    "    log({ kind: 'prompt', sessionId, text })",
    "    const send = update => ctx.client.notify(methods.client.session.update, { sessionId, update })",
    "    await new Promise(resolve => setTimeout(resolve, 40))",
    "    const advice = text.includes('ORIGINAL-TASK') ? 'FIRST-OK' : 'RESUME-OK'",
    "    await send({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify({ verdict: 'advice', advice }) } })",
    "    log({ kind: 'prompt-done', sessionId })",
    "    return { stopReason: 'end_turn' }",
    "  })",
    "  .onRequest(methods.agent.session.close, ctx => {",
    "    log({ kind: 'close', sessionId: ctx.params.sessionId })",
    "    sessions.delete(ctx.params.sessionId)",
    "    return {}",
    "  })",
    "app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))",
  ].join('\n')
  writeFileSync(scriptPath, code, 'utf8')
  return {
    id,
    title: 'Advisor ACP Resume',
    command: process.execPath,
    args: [scriptPath],
    env: {},
    cwd: dir,
    allowedCwdRoots: [dir],
  }
}

function makePort(manager: BridgeManager, hub: EventHub): AdvisorAcpPort {
  return {
    defOf: agentId => manager.defOf(agentId),
    acpSessionId: sessionId => manager.acpSessionIdOf(sessionId),
    startSession: (agentId, cwd, opts) => manager.startSession(agentId, cwd, opts),
    setPermissionPolicy: (sessionId, policy) => manager.setPermissionPolicy(sessionId, policy),
    sessionOptions: sessionId => manager.sessionOptions(sessionId),
    setConfigOption: (sessionId, configId, value) => manager.setConfigOption(sessionId, configId, value),
    prompt: (sessionId, text) => manager.prompt(sessionId, text),
    ensureLive: (sessionId, restore) => manager.ensureSessionLive(sessionId, restore),
    cancel: sessionId => manager.cancel(sessionId),
    closeSession: sessionId => manager.closeSession(sessionId),
    transcript: (sessionId, afterSeq) => manager.transcript(sessionId, afterSeq),
    transcriptHead: sessionId => manager.transcriptHead(sessionId),
    subscribe: sink => hub.subscribe(sink),
    readWorkspaceStatus: readAdvisorWorkspaceStatus,
  }
}

function makeMainSession(id: string, cwd: string): AdvisorSessionLike & { messages: Array<Record<string, unknown>> } {
  const messages: Array<Record<string, unknown>> = [
    { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'ORIGINAL-TASK' }] },
  ]
  return {
    id,
    header: { cwd },
    messages,
    snapshotEvents: () => [],
    deriveMessages: () => messages as never,
  }
}

function makeHost(hub: EventHub, settings: AcpAdvisorSettings, port: AdvisorAcpPort, storePath: string): AcpAdvisorHost {
  return {
    hub,
    settings: () => settings,
    getLlm: () => undefined,
    onEvent: () => () => undefined,
    sessions: () => ({ get: () => undefined }),
    acp: port,
    bindingStore: new AcpAdvisorBindingStore(storePath),
    record: { read: async () => ({ enabled: true }), append: async () => true },
    newId: () => 'relay-1',
  }
}

function readLog(logPath: string): Array<Record<string, unknown>> {
  try {
    return readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)
  } catch { return [] }
}

describe('ACP advisor restart resume over real stdio', () => {
  for (const variant of [
    { id: 'advisor-acp-resume', label: 'shared agent holder', scope: 'agent' },
    { id: 'codebuddy', label: 'A1 per-session holder', scope: 'ephemeral' },
  ] as const) {
  it(`reloads the original ACP session after host shutdown and sends only the delta (${variant.label})`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-advisor-acp-resume-wire-'))
    const logPath = join(dir, 'wire.jsonl')
    const storePath = join(dir, 'advisor-bindings.json')
    cleanups.push(() => { rmSync(dir, { recursive: true, force: true }) })
    const def = makeAdvisorMockAgent(dir, logPath, variant.id)
    const settings: AcpAdvisorSettings = {
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      nativeDefaultEnabled: true,
      mode: 'tool',
      channel: 'acp',
      acp: { agentId: def.id, model: 'm-a' },
      timeoutMs: 8_000,
    }
    const sessionId = 'wire-resume-session'
    const mainSession = makeMainSession(sessionId, dir)

    const hub1 = new EventHub()
    const events1: AcpEvent[] = []
    hub1.subscribe(event => { events1.push(event) })
    const manager1 = new BridgeManager([def], hub1, 500)
    const port1 = makePort(manager1, hub1)
    const service1 = new AcpAdvisorService(makeHost(hub1, settings, port1, storePath))
    const detach1 = service1.attach()
    cleanups.push(async () => { detach1(); await manager1.shutdownAll() })

    const first = await service1.consult(mainSession)
    expect(first).toContain('FIRST-OK')
    const firstLog = readLog(logPath)
    const created = firstLog.find(entry => entry.kind === 'new')
    expect(created).toBeDefined()
    const acpSessionId = String(created?.sessionId ?? '')
    expect(acpSessionId).toContain('advisor-resume-')
    expect(firstLog.some(entry => entry.kind === 'close')).toBe(false)
    expect(service1.hidesSession(String(new AcpAdvisorBindingStore(storePath).get(sessionId)?.sessionId ?? ''))).toBe(true)

    // Host shutdown: both effect disposers fire together. Park/kill the child
    // without session/close and keep the checkpoint on disk.
    await Promise.all([
      Promise.resolve().then(() => detach1()),
      Promise.resolve().then(() => manager1.shutdownAll()),
    ])
    expect(readLog(logPath).some(entry => entry.kind === 'close')).toBe(false)
    const saved = new AcpAdvisorBindingStore(storePath).get(sessionId)
    expect(saved).toMatchObject({ agentId: def.id, model: 'm-a', acpSessionId })

    // Next host process: no bridge session exists yet; the stored descriptor
    // rehydrates it, `session/load` restores the old ACP id, and the prompt is
    // the delta only.
    mainSession.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    const hub2 = new EventHub()
    const events2: AcpEvent[] = []
    hub2.subscribe(event => { events2.push(event) })
    const manager2 = new BridgeManager([def], hub2, 500)
    const port2 = makePort(manager2, hub2)
    const service2 = new AcpAdvisorService(makeHost(hub2, settings, port2, storePath))
    const detach2 = service2.attach()
    cleanups.push(async () => { detach2(); await manager2.shutdownAll() })

    const second = await service2.consult(mainSession)
    expect(second).toContain('RESUME-OK')
    expect(second).not.toContain('REPLAYED-OLD')
    const secondLog = readLog(logPath)
    const loads = secondLog.filter(entry => entry.kind === 'load')
    expect(loads).toHaveLength(1)
    expect(loads[0]).toMatchObject({ sessionId: acpSessionId, known: true })
    expect(secondLog.filter(entry => entry.kind === 'new')).toHaveLength(1)
    const prompts = secondLog.filter(entry => entry.kind === 'prompt')
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toMatchObject({ sessionId: acpSessionId })
    expect(String(prompts[1]!.text)).toContain('NEW-WORK')
    expect(String(prompts[1]!.text)).not.toContain('ORIGINAL-TASK')
    expect(secondLog.some(entry => entry.kind === 'close')).toBe(false)
    expect(service2.hidesSession(saved!.sessionId)).toBe(true)
    const listed = await dispatchRpc(manager2, 'sessions/list', {})
    expect(listed).toMatchObject({ ok: true, value: { sessions: [] } })
    expect(events2.some(event => event.type === 'session/created')).toBe(false)
    const internals = manager2 as unknown as { bridgeScopes: Map<string, { kind?: string }> }
    expect([...internals.bridgeScopes.values()].map(scope => scope.kind)).toEqual([variant.scope])
  }, 30_000)
  }

  for (const variant of [
    { id: 'advisor-acp-resume', label: 'shared agent holder', scope: 'agent' },
    { id: 'codebuddy', label: 'A1 per-session holder', scope: 'ephemeral' },
  ] as const) {
  it(`falls back to a fresh full snapshot when session/load fails after restart (${variant.label})`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-advisor-acp-resume-fail-'))
    const logPath = join(dir, 'wire.jsonl')
    const storePath = join(dir, 'advisor-bindings.json')
    const failLoadPath = join(dir, 'fail-load.flag')
    cleanups.push(() => { rmSync(dir, { recursive: true, force: true }) })
    const firstDef = makeAdvisorMockAgent(dir, logPath, variant.id)
    const settings: AcpAdvisorSettings = {
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      nativeDefaultEnabled: true,
      mode: 'tool',
      channel: 'acp',
      acp: { agentId: firstDef.id, model: 'm-a' },
      timeoutMs: 8_000,
    }
    const sessionId = 'wire-load-fail-session'
    const mainSession = makeMainSession(sessionId, dir)

    const hub1 = new EventHub()
    const manager1 = new BridgeManager([firstDef], hub1, 500)
    const service1 = new AcpAdvisorService(makeHost(hub1, settings, makePort(manager1, hub1), storePath))
    const detach1 = service1.attach()
    cleanups.push(async () => { detach1(); await manager1.shutdownAll() })
    expect(await service1.consult(mainSession)).toContain('FIRST-OK')
    const firstAcpId = String(readLog(logPath).find(entry => entry.kind === 'new')?.sessionId ?? '')
    await Promise.all([
      Promise.resolve().then(() => detach1()),
      Promise.resolve().then(() => manager1.shutdownAll()),
    ])

    mainSession.messages.push({ id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'NEW-WORK' }] })
    writeFileSync(failLoadPath, '1', 'utf-8')
    const secondDef = makeAdvisorMockAgent(dir, logPath, firstDef.id)
    const hub2 = new EventHub()
    const manager2 = new BridgeManager([secondDef], hub2, 500)
    const service2 = new AcpAdvisorService(makeHost(hub2, settings, makePort(manager2, hub2), storePath))
    const detach2 = service2.attach()
    cleanups.push(async () => { detach2(); await manager2.shutdownAll() })

    // The old checkpoint cannot be loaded: the same candidate rebuilds with a
    // fresh hidden session and the FULL snapshot, and the new session is kept.
    expect(await service2.consult(mainSession)).toContain('FIRST-OK')
    const log = readLog(logPath)
    expect(log.filter(entry => entry.kind === 'load')).toHaveLength(1)
    expect(log.filter(entry => entry.kind === 'load')[0]).toMatchObject({ sessionId: firstAcpId, failed: true })
    expect(log.filter(entry => entry.kind === 'new')).toHaveLength(2)
    const prompts = log.filter(entry => entry.kind === 'prompt')
    expect(prompts).toHaveLength(2)
    expect(String(prompts[1]!.text)).toContain('ORIGINAL-TASK')
    expect(String(prompts[1]!.text)).toContain('NEW-WORK')
    const rebound = new AcpAdvisorBindingStore(storePath).get(sessionId)
    expect(rebound?.acpSessionId).not.toBe(firstAcpId)
    expect(log.some(entry => entry.kind === 'close')).toBe(false)
    const internals = manager2 as unknown as { bridgeScopes: Map<string, { kind?: string }> }
    expect([...internals.bridgeScopes.values()].map(scope => scope.kind)).toEqual([variant.scope])
  }, 30_000)
  }
})
