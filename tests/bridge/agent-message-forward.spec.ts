import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpChildPolicyService, AcpLlmAdapter, AcpLocalSubagentProvider, AgentMessageForward, BridgeManager, autoPolicyFor, localChildRegistry, rememberLocalChild, acpLocalDelegateLabel } from '../../src/bridge.ts'
import { createContinuableHarness } from './continuable-harness.ts'
import { EventHub } from '../../src/impl.ts'
import type { AcpEvent, StreamChunk } from '../../src/protocol.ts'
import { def, hostLoopTurn, until } from './harness.ts'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  localChildRegistry().clear()
})

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

function forwardHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-forward-'))
  const promptLog = join(dir, 'prompts.log')
  const hub = new EventHub()
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  const manager = new BridgeManager(
    [{ ...def, env: { MOCK_PROMPT_LOG: promptLog } }],
    hub,
    500,
    join(dir, 'agents.json'),
    join(dir, 'model-catalog.json'),
    false,
  )
  const policy = new AcpChildPolicyService({
    hub,
    setPermissionPolicy: (sessionId, value) => manager.setPermissionPolicy(sessionId, value),
    autoPolicy: autoPolicyFor,
  })
  const forward = new AgentMessageForward({
    isBusy: (id, agentId) => manager.childTurnBusy(id, agentId),
    resolveName: async () => 'forward-child',
  })
  manager.setChildInterop(forward, policy)
  rememberLocalChild({
    childId: 'forward-child', targetAgentId: 'mock', generation: 1,
    agent: { status: 'idle' }, parentSessionId: 'parent', residency: 'live', autoAnswered: 0, refused: 0,
  })
  cleanups.push(() => policy.dispose(), async () => {
    await manager.shutdownAll()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  return { manager, hub, events, policy, forward, promptLog }
}

describe('AgentMessageForward (real stdio mock)', () => {
  it('denies busy send_message before acceptance and never queues or cancels behind the caller', async () => {
    const harness = forwardHarness()
    const adapter = new AcpLlmAdapter(harness.manager)
    const controller = new AbortController()
    let firstSettled = false
    const first = collect(adapter.stream({
      provider: 'acp', model: 'mock', sessionId: 'forward-child', signal: controller.signal,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'SLOW busy forward' }] }],
    })).finally(() => { firstSettled = true })
    await until(() => harness.events.some(event => event.type === 'turn/start'))
    const decision = await harness.forward.beforeTool({
      name: 'send_message',
      arguments: { agent: 'agent-1', message: 'must not queue' },
      agent: { id: 'parent' },
      signal: new AbortController().signal,
    }, async () => ({ kind: 'allow' }))
    expect(decision).toMatchObject({ kind: 'deny', info: { code: 'turn_in_flight' } })

    // Defense in depth: even if a caller bypasses pre-execute, prompt admission
    // fails without cancelling the SLOW turn or sending a second ACP prompt.
    const defense = await collect(adapter.stream({
      provider: 'acp', model: 'mock', sessionId: 'forward-child',
      messages: [{
        role: 'user',
        source: { kind: 'agent-message', form: 'relay', senderSessionId: 'parent' },
        content: [{ type: 'text', text: 'must not queue' }],
      }],
    }))
    expect(defense.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'error', failure: { code: 'turn_in_flight' } } })
    const browserDefense = await collect(adapter.stream({
      provider: 'acp', model: 'mock', sessionId: 'forward-child',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'browser must not queue' }] }],
    }))
    expect(browserDefense.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'error', failure: { code: 'turn_in_flight' } } })
    expect(firstSettled).toBe(false)
    expect(readFileSync(harness.promptLog, 'utf8').trim().split('\n')).toHaveLength(1)

    const sessionId = harness.manager.chatSessions('forward-child')[0]?.sessionId
    expect(sessionId).toBeDefined()
    await harness.manager.cancel(sessionId as string)
    await first
    await until(() => !harness.manager.childTurnBusy('forward-child', 'mock'))
  }, 30_000)

  it('accepts an idle follow-up and wakes the same ACP session with the next turn', async () => {
    const harness = forwardHarness()
    const adapter = new AcpLlmAdapter(harness.manager)
    await hostLoopTurn(adapter, {
      provider: 'acp', model: 'mock', sessionId: 'forward-child',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'first turn' }] }],
    })
    const sessionId = harness.manager.chatSessions('forward-child')[0]?.sessionId
    const decision = await harness.forward.beforeTool({
      name: 'send_message', arguments: { agent: 'agent-1', message: 'idle follow-up' },
      agent: { id: 'parent' }, signal: new AbortController().signal,
    }, async () => ({ kind: 'allow' }))
    expect(decision).toEqual({ kind: 'allow' })
    const { chunks } = await hostLoopTurn(adapter, {
      provider: 'acp', model: 'mock', sessionId: 'forward-child',
      messages: [{
        role: 'user',
        source: { kind: 'agent-message', form: 'relay', senderSessionId: 'parent' },
        content: [{ type: 'text', text: 'idle follow-up' }],
      }],
    })
    expect(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')).toContain('MOCK: echo idle follow-up')
    expect(harness.manager.chatSessions('forward-child')[0]?.sessionId).toBe(sessionId)
    expect(readFileSync(harness.promptLog, 'utf8').trim().split('\n')).toEqual(['first turn', 'idle follow-up'])
  }, 30_000)

  it('real send_message cold-restores an idle DSH child and starts the next ACP turn', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace() })
    const activation = await harness.activate({
      prompt: 'runtime first',
      label: acpLocalDelegateLabel('mock', 'runtime first', {}),
      agentPreset: 'acp',
    })
    await harness.resultOf(activation)
    const sessionId = harness.manager.chatSessions(activation.childId)[0]?.sessionId
    const delivered = await harness.executeTool(harness.root, 'send_message', { agent: activation.name, message: 'runtime idle follow-up' })
    expect(JSON.stringify(delivered)).toContain('message delivered')
    await harness.waitForIdle()
    expect(harness.agentErrors).toEqual([])
    expect(harness.manager.chatSessions(activation.childId)[0]?.sessionId).toBe(sessionId)
    expect(JSON.stringify(harness.manager.chatTranscripts(activation.childId))).toContain('runtime idle follow-up')
  }, 60_000)

  it('real send_message denies busy before acceptance; interrupt settles aborted and releases capacity', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider(), maxActiveSubagents: 1 })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace() })
    const first = await harness.activate({
      prompt: 'SLOW runtime busy',
      label: acpLocalDelegateLabel('mock', 'SLOW runtime busy', {}),
      agentPreset: 'acp',
    })
    const startsBefore = harness.events.filter(event => event.type === 'turn/start').length
    await until(() => harness.events.filter(event => event.type === 'turn/start').length > startsBefore)
    const denied = await harness.executeTool(harness.root, 'send_message', { agent: first.name, message: 'must not queue' })
    expect(JSON.stringify(denied)).toContain('turn_in_flight')
    expect(harness.events.filter(event => event.type === 'turn/start')).toHaveLength(startsBefore + 1)
    harness.interrupt(first.childId)
    expect((await harness.resultOf(first)).stopReason).toBe('aborted')
    const second = await harness.activate({
      prompt: 'after capacity release',
      label: acpLocalDelegateLabel('mock', 'after capacity release', {}),
      agentPreset: 'acp',
    })
    expect((await harness.resultOf(second)).stopReason).toBe('completed')
  }, 90_000)
})
