/**
 * NTR sessions × ACP agent advisor over the real host AgentLoop, real
 * BridgeManager and a mock ACP agent child: the reviewed NTR session and the
 * advisor's hidden temp session share one process (multiplexed by session id);
 * verifies the tail transcript reaches the advisor prompt, the temp session is
 * hidden and closed, and the advice relay reopens the main ACP turn.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  AcpAdvisorService, AcpLocalSubagentProvider, AcpVirtualToolRegistration,
  ntrAdvisorMessages, setNtrAdvisorToolObserver,
} from '../../src/bridge.ts'
import type { AcpAdvisorHost, AdvisorAcpPort, AdvisorAgentLike } from '../../src/bridge.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../../src/protocol.ts'
import type { AcpAdvisorSettings, AcpEvent } from '../../src/protocol.ts'
import { createContinuableHarness, type ContinuableHarness } from './continuable-harness.ts'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function writeMockAgent(dir: string, logPath: string): string {
  const scriptPath = join(dir, 'advisor-ntr-acp-agent.mjs')
  writeFileSync(scriptPath, `
import readline from 'node:readline'
import { appendFileSync } from 'node:fs'

const log = event => appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(event) + '\\n')
const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('close', () => process.exit(0))
process.on('SIGTERM', () => process.exit(0))

let seq = 0
const sessions = new Map()
const cancelFlags = new Set()
const cancelWaiters = new Map()

const configOptionsFor = model => [
  {
    configId: 'model', name: 'Model', type: 'select', category: 'model', currentValue: model,
    options: [{ value: 'mock-model', name: 'Mock Model' }, { value: 'm1', name: 'M1' }],
  },
]

function waitForCancel(sessionId) {
  if (cancelFlags.has(sessionId)) return Promise.resolve()
  return new Promise(resolve => cancelWaiters.set(sessionId, resolve))
}

async function handlePrompt(msg) {
  const sessionId = msg.params.sessionId
  const text = msg.params.prompt.filter(part => part.type === 'text').map(part => part.text).join('')
  const isAdvisor = text.includes('You are an advisor to an AI agent')
  log({ kind: 'prompt', sessionId, advisor: isAdvisor, text })
  const update = payload => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: payload } })
  const respond = result => send({ jsonrpc: '2.0', id: msg.id, result })
  if (isAdvisor) {
    await sleep(60)
    const advice = text.includes('OUTPUT-3') && text.includes('TRIGGER')
      ? JSON.stringify({ verdict: 'advice', advice: 'ACP advisor: restore the requested range.' })
      : JSON.stringify({ verdict: 'no_concerns' })
    await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: advice } })
    respond({ stopReason: 'end_turn' })
    return
  }
  if (!text.includes('TRIGGER') || text.includes('<advisor-review>')) {
    await sleep(10)
    await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ADVICE-ACK: ' + text.slice(0, 160) } })
    respond({ stopReason: 'end_turn' })
    return
  }
  for (let i = 1; i <= 3; i += 1) {
    await update({ sessionUpdate: 'tool_call', toolCallId: 'call-' + String(i), title: 'tool-' + String(i), kind: 'execute', status: 'pending', rawInput: { command: 'echo ' + String(i) } })
    await update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-' + String(i), status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'OUTPUT-' + String(i) } }] })
    await sleep(25)
    if (i < 3) {
      await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'step ' + String(i) + ' done ' } })
      await sleep(25)
    }
  }
  await sleep(300)
  await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'cut after tools ' } })
  await waitForCancel(sessionId)
  respond({ stopReason: 'cancelled' })
}

rl.on('line', line => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.id !== undefined && msg.method === undefined) return
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false }, agentInfo: { name: 'advisor-ntr-acp-mock', version: '1.0.0' }, authMethods: [] } })
    return
  }
  if (msg.method === 'session/new') {
    const sessionId = 'acp-' + String(++seq)
    sessions.set(sessionId, { model: 'mock-model' })
    log({ kind: 'new', sessionId, cwd: msg.params?.cwd })
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId, configOptions: configOptionsFor('mock-model') } })
    return
  }
  if (msg.method === 'session/set_config_option') {
    const sessionId = msg.params.sessionId
    const session = sessions.get(sessionId) ?? { model: 'mock-model' }
    if (msg.params.configId === 'model') session.model = String(msg.params.value)
    sessions.set(sessionId, session)
    log({ kind: 'config', sessionId, configId: msg.params.configId, value: msg.params.value })
    send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: configOptionsFor(session.model) } })
    return
  }
  if (msg.method === 'session/close') {
    const sessionId = msg.params.sessionId
    log({ kind: 'close', sessionId })
    sessions.delete(sessionId)
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
    return
  }
  if (msg.method === 'session/prompt') { void handlePrompt(msg); return }
  if (msg.method === 'session/cancel') {
    const sessionId = msg.params?.sessionId
    log({ kind: 'cancel', sessionId })
    cancelFlags.add(sessionId)
    const resolve = cancelWaiters.get(sessionId)
    cancelWaiters.delete(sessionId)
    if (resolve) resolve()
  }
})
`, 'utf8')
  return scriptPath
}

function mountAdvisor(harness: ContinuableHarness, settings: AcpAdvisorSettings): AcpAdvisorService {
  const get = (name: string): unknown => {
    try { return (harness.ctx as unknown as { get(key: string): unknown }).get(name) } catch { return undefined }
  }
  const acp: AdvisorAcpPort = {
    defOf: agentId => harness.manager.defOf(agentId),
    startSession: (agentId, cwd, opts) => harness.manager.startSession(agentId, cwd, opts),
    setPermissionPolicy: (sessionId, policy) => harness.manager.setPermissionPolicy(sessionId, policy),
    sessionOptions: sessionId => harness.manager.sessionOptions(sessionId),
    setConfigOption: (sessionId, configId, value) => harness.manager.setConfigOption(sessionId, configId, value),
    prompt: (sessionId, text) => harness.manager.prompt(sessionId, text),
    cancel: sessionId => harness.manager.cancel(sessionId),
    closeSession: sessionId => harness.manager.closeSession(sessionId),
    transcript: (sessionId, afterSeq) => harness.manager.transcript(sessionId, afterSeq),
    subscribe: sink => harness.hub.subscribe(sink),
  }
  const host: AcpAdvisorHost = {
    hub: harness.hub,
    settings: () => settings,
    getLlm: () => get('llm') as never,
    onEvent: (name, listener) => (harness.ctx as unknown as { on(name: string, listener: (...args: never[]) => unknown): () => void }).on(name, listener),
    sessions: () => get('sessions') as never,
    ntr: {
      messages: (dshSessionId, base) => ntrAdvisorMessages(harness.manager, dshSessionId, base),
      onToolCompleted: sink => setNtrAdvisorToolObserver(harness.manager, sink),
    },
    ntrAgent: dshSessionId => {
      const agents = get('agents') as { get?(id: string): unknown } | undefined
      return agents?.get?.(dshSessionId) as AdvisorAgentLike | undefined
    },
    record: { read: async () => ({}), append: async () => true },
    readWorkspaceDiff: async () => undefined,
    acp,
  }
  const service = new AcpAdvisorService(host)
  const dispose = service.attach()
  cleanups.push(dispose)
  return service
}

function normalizePath(path: unknown): string {
  return String(path ?? '').replaceAll('\\', '/')
}

describe('NTR × ACP advisor wiring (real host loop + shared mock ACP process)', () => {
  it('reviews the NTR transcript tail in a hidden reused advisor session and reopens the main ACP turn with the relay', async () => {
    const logDir = mkdtempSync(join(tmpdir(), 'dsh-ntr-adv-ntr-acp-'))
    cleanups.push(() => { try { rmSync(logDir, { recursive: true, force: true }) } catch { /* temp */ } })
    const logPath = join(logDir, 'agent.jsonl')
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    cleanups.push(async () => {
      await harness.dispose()
      try { rmSync(harness.workspace, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }) } catch { /* windows temp */ }
    })
    const scriptPath = writeMockAgent(logDir, logPath)
    const def = harness.manager.defOf('mock')!
    def.args = [scriptPath]
    await harness.ctx.agentPresets.select(harness.root, 'acp')
    const vtool = new AcpVirtualToolRegistration({ ctx: harness.ctx as never })
    vtool.sync()
    cleanups.push(() => { vtool.dispose() })

    const settings: AcpAdvisorSettings = {
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      nativeDefaultEnabled: true,
      mode: 'proactive',
      channel: 'acp',
      acp: { agentId: 'mock', model: 'm1' },
      reviewEveryToolCalls: 3,
      deliveryReview: false,
      timeoutMs: 10_000,
    }
    await harness.manager.setAdvisorSettings(settings)
    mountAdvisor(harness, settings)

    harness.root.followup(createUserMessage({
      content: [{ type: 'text', text: 'TRIGGER please keep the range 3-50.' }],
      source: { kind: 'user' },
    }))
    await Promise.race([
      harness.root.whenIdle(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('root turn did not finish')), 20_000)),
    ])

    const log = readFileSync(logPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
    const entriesOf = (kind: string) => log.filter(entry => entry.kind === kind)
    const prompts = entriesOf('prompt')
    const advisorPromptEntry = prompts.find(entry => entry.advisor === true)
    const mainPrompts = prompts.filter(entry => entry.advisor === false)
    expect(prompts).toHaveLength(3)
    expect(mainPrompts).toHaveLength(2)
    const advisorPrompt = String(advisorPromptEntry?.text ?? '')
    expect(advisorPrompt).toContain('TRIGGER please keep the range 3-50.')
    expect(advisorPrompt).toContain('OUTPUT-3')
    expect(advisorPrompt).toContain('tool-3')
    expect(advisorPrompt).toContain('may read files there to verify facts')
    expect(String(mainPrompts[0].text)).toContain('TRIGGER please keep the range 3-50.')
    expect(String(mainPrompts[1].text)).toContain('<advisor-review>')
    expect(String(mainPrompts[1].text)).toContain('ACP advisor: restore the requested range.')
    expect(String(mainPrompts[1].text)).not.toContain('NO_CONCERNS')

    const advisorSid = String(advisorPromptEntry?.sessionId ?? '')
    const mainSid = String(mainPrompts[0].sessionId ?? '')
    expect(advisorSid).not.toBe(mainSid)
    const newEntries = entriesOf('new')
    expect(newEntries.find(entry => entry.sessionId === advisorSid)?.cwd).toBeDefined()
    expect(normalizePath(newEntries.find(entry => entry.sessionId === advisorSid)?.cwd))
      .toBe(normalizePath(harness.workspace))
    expect(entriesOf('config')).toContainEqual(expect.objectContaining({
      sessionId: advisorSid, configId: 'model', value: 'm1',
    }))
    // A clean review keeps the hidden advisor session bound for the next review.
    expect(entriesOf('close').map(entry => entry.sessionId)).not.toContain(advisorSid)
    expect(entriesOf('cancel').map(entry => entry.sessionId)).toContain(mainSid)

    const created = harness.events.filter((event): event is Extract<AcpEvent, { type: 'session/created' }> =>
      event.type === 'session/created')
    expect(created.find(event => event.session.acpSessionId === advisorSid)?.session.hidden).toBe(true)
    expect(created.find(event => event.session.acpSessionId === mainSid)?.session.hidden).toBeUndefined()

    const liveSessions = await harness.manager.sessions() as Array<{ acpSessionId?: string }>
    expect(liveSessions.some(view => view.acpSessionId === advisorSid)).toBe(false)

    const events = await harness.rootEvents()
    const relay = events.find(event =>
      event.type === 'user/message'
      && (event.data as { source?: { kind?: string; form?: string } }).source?.kind === 'dsh-ntr'
      && (event.data as { source?: { form?: string } }).source?.form === 'relay')
    expect(relay).toBeDefined()
    expect(JSON.stringify((relay?.data as { content?: unknown }).content))
      .toContain('ACP advisor: restore the requested range.')
  }, 30_000)
})
