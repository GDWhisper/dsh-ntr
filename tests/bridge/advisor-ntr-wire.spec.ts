/**
 * Real host AgentLoop + real AcpLlmAdapter + real BridgeManager + a mock ACP
 * agent child: NTR advisor trigger, guard/forward selection and the
 * cancel-and-reopen advice delivery end to end.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { AcpAdvisorService, AcpLocalSubagentProvider, AcpVirtualToolRegistration, localChildRegistry, ntrAdvisorMessages, rememberLocalChild, setNtrAdvisorToolObserver } from '../../src/bridge.ts'
import type { AcpAdvisorHost, AdvisorAgentLike } from '../../src/bridge.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../../src/protocol.ts'
import type { AcpAdvisorSettings } from '../../src/protocol.ts'
import { createContinuableHarness, type ContinuableHarness } from './continuable-harness.ts'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

class AdvisorFakeAdapter extends LlmAdapter {
  readonly calls: GenerateOptions[] = []
  onAdvisorCall?: () => void
  hold?: Promise<void>

  async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return [{ provider, id: 'advisor', name: 'Advisor' }]
  }

  async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return {
      provider,
      id: model,
      name: model,
      context: { contextWindow: 100_000 },
      reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
    }
  }

  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls.push(options)
    if (options.purpose === 'advisor') this.onAdvisorCall?.()
    const hold = options.purpose === 'advisor' ? this.hold : undefined
    const text = options.purpose === 'advisor'
      ? JSON.stringify({ verdict: 'advice', advice: 'Restore the requested range.' })
      : 'final answer'
    return (async function* (): AsyncIterable<StreamChunk> {
      if (hold !== undefined) await hold
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })()
  }
}

function writeMockAgent(dir: string, logPath: string): string {
  const scriptPath = join(dir, 'advisor-ntr-agent.mjs')
  writeFileSync(scriptPath, `
import readline from 'node:readline'
import { appendFileSync } from 'node:fs'

const log = event => appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(event) + '\\n')
const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('close', () => process.exit(0))
process.on('SIGTERM', () => process.exit(0))
let activeCancel = null

async function handlePrompt(msg) {
  const text = msg.params.prompt.filter(part => part.type === 'text').map(part => part.text).join('')
  const sessionId = msg.params.sessionId
  log({ kind: 'prompt', text })
  const update = payload => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: payload } })
  const respond = result => send({ jsonrpc: '2.0', id: msg.id, result })
  if (!text.includes('TRIGGER')) {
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
  if (text.includes('Q10END')) {
    await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'finished before advice ' } })
    await sleep(80)
    respond({ stopReason: 'end_turn' })
    return
  }
  // Give the advisor's fast LLM call time to steer the relay into nextStep,
  // then cut the segment so the host opens the advice step.
  await sleep(300)
  await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'cut after tools ' } })
  await new Promise(resolve => { activeCancel = resolve })
  respond({ stopReason: 'cancelled' })
}

rl.on('line', line => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.id !== undefined && msg.method === undefined) return
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false }, agentInfo: { name: 'advisor-ntr-mock', version: '1.0.0' }, authMethods: [] } })
    return
  }
  if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'advisor-ntr-s1', configOptions: [{ configId: 'model', name: 'Model', type: 'select', category: 'model', currentValue: 'mock-model', options: [{ value: 'mock-model', name: 'Mock' }] }] } })
    return
  }
  if (msg.method === 'session/close') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
    return
  }
  if (msg.method === 'session/prompt') { void handlePrompt(msg); return }
  if (msg.method === 'session/cancel') {
    log({ kind: 'cancel', sessionId: msg.params?.sessionId })
    const resolve = activeCancel
    activeCancel = null
    if (resolve) resolve()
  }
})
`, 'utf8')
  return scriptPath
}

async function mountAdvisor(harness: ContinuableHarness, adapter: AdvisorFakeAdapter, settings: AcpAdvisorSettings): Promise<AcpAdvisorService> {
  harness.ctx.llm.registerAdapter(['advtest'], adapter as never)
  const get = (name: string): unknown => {
    try { return (harness.ctx as unknown as { get(key: string): unknown }).get(name) } catch { return undefined }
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
  }
  const service = new AcpAdvisorService(host)
  const dispose = service.attach()
  cleanups.push(dispose)
  return service
}

describe('NTR advisor wiring (real host loop + mock ACP agent)', () => {
  it('triggers after 3 tool calls and reopens the ACP turn with the D19 relay', async () => {
    const logDir = mkdtempSync(join(tmpdir(), 'dsh-ntr-adv-ntr-'))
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
    def.env = { ...def.env, ADVISOR_NTR_LOG: logPath }
    await harness.ctx.agentPresets.select(harness.root, 'acp')
    const vtool = new AcpVirtualToolRegistration({ ctx: harness.ctx as never })
    vtool.sync()
    cleanups.push(() => { vtool.dispose() })

    const adapter = new AdvisorFakeAdapter()
    adapter.onAdvisorCall = () => {
      // A verified local child's deferred settlement notice already queued in
      // next-turn (Q4-b): the advice must win the continuation step and this
      // notice must stay queued for the next turn, never merged into advice.
      rememberLocalChild({
        childId: 'child-1',
        targetAgentId: 'mock',
        generation: 1,
        parentSessionId: String(harness.root.id),
        residency: 'live',
        autoAnswered: 0,
        refused: 0,
      })
      harness.root.inbox.append('next-turn', createUserMessage({
        content: [{ type: 'text', text: 'SETTLEMENT-NOTICE-BODY' }],
        source: { kind: 'subagent-settled', senderSessionId: 'child-1' },
      }))
    }
    cleanups.push(() => { localChildRegistry().delete('child-1') })
    const settings: AcpAdvisorSettings = {
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      nativeDefaultEnabled: true,
      mode: 'proactive',
      channel: 'native',
      model: { provider: 'advtest', model: 'advisor' },
      reviewEveryToolCalls: 3,
      deliveryReview: false,
      timeoutMs: 10_000,
    }
    await mountAdvisor(harness, adapter, settings)

    harness.root.followup(createUserMessage({
      content: [{ type: 'text', text: 'TRIGGER please keep the range 3-50.' }],
      source: { kind: 'user' },
    }))
    await Promise.race([
      harness.root.whenIdle(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('root turn did not finish')), 15_000)),
    ])

    expect(adapter.calls).toHaveLength(1)
    const advisorPrompt = JSON.stringify(adapter.calls[0].messages)
    expect(advisorPrompt).toContain('TRIGGER please keep the range 3-50.')
    expect(advisorPrompt).toContain('OUTPUT-3')

    const log = readFileSync(logPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
    const prompts = log.filter(entry => entry.kind === 'prompt').map(entry => String(entry.text))
    expect(prompts).toHaveLength(3)
    expect(prompts[0]).toContain('TRIGGER please keep the range 3-50.')
    expect(prompts[1]).toContain('<advisor-review>')
    expect(prompts[1]).toContain('Restore the requested range.')
    expect(prompts[1]).not.toContain('SETTLEMENT-NOTICE-BODY')
    expect(prompts[2]).toBe('SETTLEMENT-NOTICE-BODY')
    expect(log.some(entry => entry.kind === 'cancel')).toBe(true)

    const events = await harness.rootEvents()
    const relay = events.find(event =>
      event.type === 'user/message'
      && (event.data as { source?: { kind?: string; form?: string } }).source?.kind === 'dsh-ntr'
      && (event.data as { source?: { form?: string } }).source?.form === 'relay')
    expect(relay).toBeDefined()
    expect(JSON.stringify((relay?.data as { content?: unknown }).content)).toContain('Restore the requested range.')
  }, 30_000)

  it('keeps late advice ahead of a settlement notice that arrives after a normal turn end', async () => {
    const logDir = mkdtempSync(join(tmpdir(), 'dsh-ntr-adv-q10-'))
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
    def.env = { ...def.env, ADVISOR_NTR_LOG: logPath }
    await harness.ctx.agentPresets.select(harness.root, 'acp')
    const vtool = new AcpVirtualToolRegistration({ ctx: harness.ctx as never })
    vtool.sync()
    cleanups.push(() => { vtool.dispose() })

    let releaseHold!: () => void
    const hold = new Promise<void>(resolve => { releaseHold = resolve })
    const adapter = new AdvisorFakeAdapter()
    adapter.hold = hold
    const settings: AcpAdvisorSettings = {
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      nativeDefaultEnabled: true,
      mode: 'proactive',
      channel: 'native',
      model: { provider: 'advtest', model: 'advisor' },
      reviewEveryToolCalls: 3,
      deliveryReview: false,
      timeoutMs: 10_000,
    }
    const service = await mountAdvisor(harness, adapter, settings)

    harness.root.followup(createUserMessage({
      content: [{ type: 'text', text: 'TRIGGER Q10END please keep it correct.' }],
      source: { kind: 'user' },
    }))
    // The first turn ends normally while the advisor is still held.
    await Promise.race([
      (async () => {
        while (adapter.calls.length === 0) await new Promise(resolve => setTimeout(resolve, 10))
        await harness.root.whenIdle()
      })(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('first turn did not finish')), 15_000)),
    ])
    const readPrompts = (): string[] => readFileSync(logPath, 'utf8').trim().split('\n')
      .map(line => JSON.parse(line) as Record<string, unknown>)
      .filter(entry => entry.kind === 'prompt')
      .map(entry => String(entry.text))
    expect(readPrompts()).toHaveLength(1)

    // A verified child settles AFTER turn/end, waking a settlement-only turn
    // while the late review is still held: it must be parked, not sent first.
    rememberLocalChild({
      childId: 'child-q10',
      targetAgentId: 'mock',
      generation: 1,
      parentSessionId: String(harness.root.id),
      residency: 'live',
      autoAnswered: 0,
      refused: 0,
    })
    cleanups.push(() => { localChildRegistry().delete('child-q10') })
    harness.root.followup(createUserMessage({
      content: [{ type: 'text', text: 'SETTLEMENT-AFTER-END' }],
      source: { kind: 'subagent-settled', senderSessionId: 'child-q10' },
    }))
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const ends = (await harness.rootEvents()).filter(event => event.type === 'turn/end').length
      if (ends >= 2 && harness.root.status === 'idle') break
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    expect(readPrompts()).toHaveLength(1)

    releaseHold()
    let pendingReviewId: string | undefined
    for (let attempt = 0; attempt < 250; attempt += 1) {
      const state = await service.sessionState(String(harness.root.id))
      const pending = state?.activity?.find(item => item.delivery === 'pending_confirmation')
      if (pending !== undefined) { pendingReviewId = pending.reviewId; break }
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    expect(pendingReviewId).toBeDefined()
    // Parked settlement notice is restored as soon as the late advice waits
    // for confirmation; it must not wait behind the unconfirmed advice.
    for (let attempt = 0; attempt < 250; attempt += 1) {
      if (readPrompts().length >= 2 && harness.root.status === 'idle') break
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    expect(readPrompts()).toHaveLength(2)
    expect(readPrompts()[1]).toBe('SETTLEMENT-AFTER-END')
    await service.settleAdvice(String(harness.root.id), pendingReviewId!, true)
    for (let attempt = 0; attempt < 250; attempt += 1) {
      if (readPrompts().length >= 3 && harness.root.status === 'idle') break
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    await Promise.race([
      harness.root.whenIdle(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('confirmed advice turn did not finish')), 15_000)),
    ])
    const prompts = readPrompts()
    expect(prompts).toHaveLength(3)
    expect(prompts[0]).toContain('TRIGGER Q10END please keep it correct.')
    const relayPrompt = prompts.find(prompt => prompt.includes('<advisor-review>'))
    expect(relayPrompt).toContain('Restore the requested range.')
    expect(relayPrompt).not.toContain('SETTLEMENT-AFTER-END')
    expect(prompts.filter(prompt => prompt === 'SETTLEMENT-AFTER-END')).toHaveLength(1)
  }, 30_000)
})
