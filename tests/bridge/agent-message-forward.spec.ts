import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
    { turnSettleMs: 50, staleCancelRetryDelayMs: 350 },
  )
  const policy = new AcpChildPolicyService({
    hub,
    setPermissionPolicy: (sessionId, value) => manager.setPermissionPolicy(sessionId, value),
    autoPolicy: autoPolicyFor,
  })
  const forward = new AgentMessageForward({
    isBusy: (id, agentId) => manager.childTurnBusy(id, agentId),
    canReplace: (id, agentId) => manager.canReplaceLocalChildTurn(id, agentId),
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

/**
 * DSH 0.3.0 delivers a continuable child's FIRST task as an `agent-message`
 * (`startLocalNamed` → `createAgentMessage`), so that branch — not the `user`
 * one — is what marks the child as prompted.
 */
describe('AgentMessageForward admission', () => {
  function childRow() {
    const agent = { id: 'admit-child', status: 'running' }
    rememberLocalChild({
      childId: 'admit-child', targetAgentId: 'mock', generation: 1,
      agent, parentSessionId: 'parent', residency: 'live', autoAnswered: 0, refused: 0,
    })
    return agent
  }

  it('marks an agent-message first task as prompted, so a busy follow-up can replace the turn', () => {
    const replaceBusyChild = vi.fn()
    const forward = new AgentMessageForward({ isBusy: () => true, canReplace: () => true, replaceBusyChild })
    const agent = childRow()
    try {
      const followUp = { agent, message: { id: 'm1', source: { kind: 'agent-message', senderSessionId: 'parent' } } }
      // Before any prompt: nothing may replace the child's current turn.
      forward.onInboxInserted(followUp)
      expect(replaceBusyChild).not.toHaveBeenCalled()

      const admission = forward.admit({ sessionId: 'admit-child' }, {
        kind: 'prompt', text: 'first task', source: { kind: 'agent-message', form: 'relay', senderSessionId: 'parent' },
      })
      expect(admission).toEqual({ kind: 'allow', childId: 'admit-child', senderSessionId: 'parent', sourceKind: 'agent-message' })
      expect(localChildRegistry().get('admit-child')?.hasPrompted).toBe(true)

      forward.onInboxInserted({ agent, message: { id: 'm2', source: { kind: 'agent-message', senderSessionId: 'parent' } } })
      expect(replaceBusyChild).toHaveBeenCalledTimes(1)
      expect(replaceBusyChild).toHaveBeenCalledWith({
        childId: 'admit-child', targetAgentId: 'mock', senderSessionId: 'parent', sourceKind: 'agent-message', messageId: 'm2',
      })
    } finally {
      localChildRegistry().delete('admit-child')
    }
  })

  it('leaves a refused agent-message target untouched', () => {
    const forward = new AgentMessageForward({ isBusy: () => true })
    childRow()
    try {
      const admission = forward.admit({ sessionId: 'admit-child' }, {
        kind: 'prompt', text: 'follow-up', source: { kind: 'agent-message', senderSessionId: 42 as never },
      })
      expect(admission).toMatchObject({ kind: 'deny', code: 'not_local_child' })
      expect(localChildRegistry().get('admit-child')?.hasPrompted).toBeUndefined()
    } finally {
      localChildRegistry().delete('admit-child')
    }
  })
})

describe('AgentMessageForward (real stdio mock)', () => {
  it('accepts busy local follow-ups and reopens the same ACP session with partial output', async () => {
    const harness = forwardHarness()
    const adapter = new AcpLlmAdapter(harness.manager)
    const first = collect(adapter.stream({
      provider: 'acp', model: 'mock', sessionId: 'forward-child',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'STEERABLE busy forward' }] }],
    }))
    await until(() => JSON.stringify(harness.manager.chatTranscripts('forward-child')).includes('PRE-STEER CUT TEXT'))
    const decision = await harness.forward.beforeTool({
      name: 'send_message',
      arguments: { agent: 'agent-1', message: 'agent follow-up' },
      agent: { id: 'parent' },
      signal: new AbortController().signal,
    }, async () => ({ kind: 'allow' }))
    expect(decision).toEqual({ kind: 'allow' })

    const defense = await collect(adapter.stream({
      provider: 'acp', model: 'mock', sessionId: 'forward-child',
      messages: [{
        role: 'user',
        source: { kind: 'agent-message', form: 'relay', senderSessionId: 'parent' },
        content: [{ type: 'text', text: 'agent follow-up' }],
      }],
    }))
    await first
    expect(defense.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'stop' } })
    const prompts = readFileSync(harness.promptLog, 'utf8').trim().split('\n')
    const agentPrompt = prompts.find(line => line.includes('agent follow-up') && line.includes('<partial-output>'))
    expect(agentPrompt).toContain('<partial-output>')
    expect(agentPrompt).toContain('PRE-STEER CUT TEXT')
    expect(agentPrompt).toContain('<new-message>')
    const sessionId = harness.manager.chatSessions('forward-child')[0]?.sessionId
    expect(sessionId).toBeDefined()

    const partialTurnsBefore = JSON.stringify(harness.manager.chatTranscripts('forward-child')).split('PRE-STEER CUT TEXT').length
    const browserTurn = collect(adapter.stream({
      provider: 'acp', model: 'mock', sessionId: 'forward-child',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'STEERABLE browser busy' }] }],
    }))
    await until(() => JSON.stringify(harness.manager.chatTranscripts('forward-child')).split('PRE-STEER CUT TEXT').length > partialTurnsBefore)
    const browserDefense = await collect(adapter.stream({
      provider: 'acp', model: 'mock', sessionId: 'forward-child',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'browser follow-up' }] }],
    }))
    await browserTurn
    expect(browserDefense.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'stop' } })
    const finalPrompts = readFileSync(harness.promptLog, 'utf8').trim().split('\n')
    const browserPrompt = finalPrompts.find(line => line.includes('browser follow-up') && line.includes('<partial-output>'))
    expect(browserPrompt).toContain('PRE-STEER CUT TEXT')
    expect(harness.manager.chatSessions('forward-child')[0]?.sessionId).toBe(sessionId)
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

  it('real send_message replaces a busy local turn without disposing the activation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-runtime-busy-'))
    const promptLog = join(dir, 'prompts.log')
    const harness = await createContinuableHarness({
      provider: new AcpLocalSubagentProvider(),
      maxActiveSubagents: 1,
      agentEnv: { MOCK_PROMPT_LOG: promptLog },
    })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
    const first = await harness.activate({
      prompt: 'STEERABLE runtime busy',
      label: acpLocalDelegateLabel('mock', 'STEERABLE runtime busy', {}),
      agentPreset: 'acp',
    })
    await until(() => JSON.stringify(harness.manager.chatTranscripts(first.childId)).includes('PRE-STEER CUT TEXT'))
    const sessionId = harness.manager.chatSessions(first.childId)[0]?.sessionId
    const delivered = await harness.executeTool(harness.root, 'send_message', { agent: first.name, message: 'runtime follow-up' })
    expect(JSON.stringify(delivered)).toContain('message delivered')
    expect(JSON.stringify(delivered)).not.toContain('turn_in_flight')
    const childAgent = harness.ctx.agents.get(first.childId as never)
    expect(childAgent).toBeDefined()
    await until(() => readFileSync(promptLog, 'utf8').includes('runtime follow-up'))
    await until(() => childAgent?.status === 'idle'
      && childAgent.inbox.nextTurn.length === 0
      && childAgent.inbox.nextStep.length === 0
      && !harness.manager.childTurnBusy(first.childId, 'mock'))
    const prompts = readFileSync(promptLog, 'utf8').trim().split('\n')
    const followUpPrompt = prompts.find(line => line.includes('runtime follow-up'))
    expect(followUpPrompt).toContain('PRE-STEER CUT TEXT')
    expect(followUpPrompt).toContain('<partial-output>')
    expect(harness.manager.chatSessions(first.childId)[0]?.sessionId).toBe(sessionId)
    expect(harness.events.filter(event => event.type === 'session/closed' && event.sessionId === sessionId)).toEqual([])
    expect(harness.events.filter(event => event.type === 'turn/end' && event.sessionId === sessionId)).toHaveLength(
      harness.events.filter(event => event.type === 'turn/start' && event.sessionId === sessionId).length,
    )
    await expect(harness.ctx.subagents.resolveName(harness.root, first.name, new AbortController().signal)).resolves.toBe(first.childId)
  }, 90_000)

  it('browser direct busy follow-up cancels and reopens the same local child', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-browser-busy-'))
    const promptLog = join(dir, 'prompts.log')
    const harness = await createContinuableHarness({
      provider: new AcpLocalSubagentProvider(),
      agentEnv: { MOCK_PROMPT_LOG: promptLog },
    })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
    const first = await harness.activate({
      prompt: 'STEERABLE browser runtime busy',
      label: acpLocalDelegateLabel('mock', 'STEERABLE browser runtime busy', {}),
      agentPreset: 'acp',
    })
    await until(() => JSON.stringify(harness.manager.chatTranscripts(first.childId)).includes('PRE-STEER CUT TEXT'))
    const sessionId = harness.manager.chatSessions(first.childId)[0]?.sessionId
    await harness.ctx.subagents.prompt({
      requestId: crypto.randomUUID() as never,
      childSessionId: first.childId,
      delivery: 'queue',
      content: [{ type: 'text', text: 'browser runtime follow-up' }],
    }, new AbortController().signal)
    const childAgent = harness.ctx.agents.get(first.childId as never)
    expect(childAgent).toBeDefined()
    await until(() => readFileSync(promptLog, 'utf8').includes('browser runtime follow-up'))
    await until(() => childAgent?.status === 'idle'
      && childAgent.inbox.nextTurn.length === 0
      && childAgent.inbox.nextStep.length === 0
      && !harness.manager.childTurnBusy(first.childId, 'mock'))
    const followUpPrompt = readFileSync(promptLog, 'utf8').trim().split('\n')
      .find(line => line.includes('browser runtime follow-up') && line.includes('<partial-output>'))
    expect(followUpPrompt).toContain('PRE-STEER CUT TEXT')
    expect(harness.manager.chatSessions(first.childId)[0]?.sessionId).toBe(sessionId)
    expect(harness.events.filter(event => event.type === 'session/closed' && event.sessionId === sessionId)).toEqual([])
    expect(harness.events.filter(event => event.type === 'turn/end' && event.sessionId === sessionId)).toHaveLength(
      harness.events.filter(event => event.type === 'turn/start' && event.sessionId === sessionId).length,
    )
    const registry = (harness.manager as unknown as { registry: { sessionAt(id: string, agentId: string): { permissionPolicy?: unknown } | undefined } }).registry
    expect(registry.sessionAt(first.childId, 'mock')?.permissionPolicy).toEqual({ mode: 'wait', windowMs: 0, preferOnce: true })
  }, 90_000)
})
