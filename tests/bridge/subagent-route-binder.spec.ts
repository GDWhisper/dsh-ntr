import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcpLlmAdapter, AcpLocalSubagentProvider, SubagentRouteBinder, acpLocalDelegateLabel, localChildRegistry, type SubagentRouteBinderHost } from '../../src/bridge.ts'
import { createContinuableHarness } from './continuable-harness.ts'
import { delegateLabel } from '../../src/impl.ts'
import { createBridgeHarness, hostLoopTurn } from './harness.ts'
import type { LiveSession } from '../../src/bridge/live-session.ts'

type Listener = (payload: unknown) => unknown

function eventCtx() {
  const listeners = new Map<string, Set<Listener>>()
  return {
    get: () => ({ observeSession: async (id: string) => ({
      events: [{ type: 'subagent/descriptor', data: { version: 3, mode: 'continuable', provider: 'acp-local', label: 'mock: routed child' } }],
      [Symbol.dispose]: () => {},
    }) }),
    on: (event: string, listener: Listener) => {
      const rows = listeners.get(event) ?? new Set<Listener>()
      rows.add(listener)
      listeners.set(event, rows)
      return () => rows.delete(listener)
    },
    emit: async (event: string, payload: unknown) => {
      for (const listener of listeners.get(event) ?? []) await listener(payload)
    },
  }
}

function fakeHost() {
  const patchChatChoice = vi.fn()
  const chatChoice = vi.fn(() => undefined)
  const delegateDefaults = vi.fn(() => ({}))
  const host = { patchChatChoice, chatChoice, delegateDefaults } satisfies SubagentRouteBinderHost
  return { host, patchChatChoice, chatChoice, delegateDefaults }
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  localChildRegistry().clear()
})

function childSession(harness: Awaited<ReturnType<typeof createContinuableHarness>>, childId: string): LiveSession | undefined {
  return (harness.manager as unknown as { registry: { sessionAt(id: string, agentId: string): LiveSession | undefined } }).registry.sessionAt(childId, 'mock')
}

describe('SubagentRouteBinder', () => {
  it('binds only a verified acp-local descriptor and is idempotent for duplicate created', async () => {
    const ctx = eventCtx()
    const fake = fakeHost()
    const binder = new SubagentRouteBinder({ ctx, ...fake.host })
    cleanups.push(() => binder.dispose())
    const select = vi.fn()
    const agent = { id: 'child', session: { id: 'child' }, model: { select } }
    await ctx.emit('agent/created', { agent })
    await ctx.emit('agent/created', { agent })
    expect(fake.patchChatChoice).toHaveBeenCalledTimes(1)
    expect(fake.patchChatChoice).toHaveBeenCalledWith('child', { agentId: 'mock' })
    expect(select).toHaveBeenCalledWith({ provider: 'acp', model: 'mock' })
  })

  it('ignores ordinary and external descriptors', async () => {
    const ctx = eventCtx()
    ctx.get = () => ({ observeSession: async () => ({
      events: [{ type: 'subagent/descriptor', data: { version: 3, mode: 'one-shot', provider: 'acp', label: 'mock: external' } }],
      [Symbol.dispose]: () => {},
    }) })
    const fake = fakeHost()
    const binder = new SubagentRouteBinder({ ctx, ...fake.host })
    cleanups.push(() => binder.dispose())
    await ctx.emit('agent/created', { agent: { id: 'ordinary', session: { id: 'ordinary' } } })
    expect(fake.patchChatChoice).not.toHaveBeenCalled()
  })

  it('applies explicit model, effort and mode choices before the first prompt', async () => {
    const ctx = eventCtx()
    const label = delegateLabel('mock', 'task', { model: 'mock-model', effort: 'high', mode: 'code' })
    ctx.get = () => ({ observeSession: async () => ({
      events: [{ type: 'subagent/descriptor', data: { version: 3, mode: 'continuable', provider: 'acp-local', label } }],
      [Symbol.dispose]: () => {},
    }) })
    const fake = fakeHost()
    const binder = new SubagentRouteBinder({ ctx, ...fake.host })
    cleanups.push(() => binder.dispose())
    await ctx.emit('agent/created', { agent: { id: 'child', session: { id: 'child' }, model: { select: vi.fn() } } })
    expect(fake.patchChatChoice).toHaveBeenCalledWith('child', { agentId: 'mock', modelId: 'mock@mock-model', effort: 'high', mode: 'code' })
  })

  it('routes a real stdio child after created and survives a same-id resume generation', async () => {
    const harness = createBridgeHarness()
    cleanups.push(() => harness.manager.shutdownAll())
    const ctx = eventCtx()
    const binder = new SubagentRouteBinder({
      ctx,
      patchChatChoice: (id, patch) => harness.manager.patchChatChoice(id, patch),
      chatChoice: id => harness.manager.chatChoice(id),
      delegateDefaults: () => ({}),
    })
    cleanups.push(() => binder.dispose())
    const first = { id: 'child', session: { id: 'child' }, model: { select: vi.fn() } }
    await ctx.emit('agent/created', { agent: first })
    const resumed = { id: 'child', session: { id: 'child' }, model: { select: vi.fn() } }
    await ctx.emit('agent/created', { agent: resumed, source: 'resume' })
    expect(resumed.model.select).toHaveBeenCalledWith({ provider: 'acp', model: 'mock' })
    const { chunks } = await hostLoopTurn(new AcpLlmAdapter(harness.manager), {
      provider: 'acp',
      model: 'mock',
      sessionId: 'child',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'binder stdio' }] }],
    })
    expect(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')).toContain('MOCK: echo binder stdio')
  }, 30_000)

  it('applies delegate default model, effort and mode to the real local child', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace() })
    await harness.manager.setDelegateSettings({ agentDefaults: { mock: { model: 'mock-model-b', effort: 'high', mode: 'strict' } } })
    const activation = await harness.activate({
      prompt: 'delegate defaults task',
      label: acpLocalDelegateLabel('mock', 'delegate defaults task', {}),
      agentPreset: 'acp',
    })
    expect((await harness.resultOf(activation)).stopReason).toBe('completed')
    expect(childSession(harness, activation.childId)).toMatchObject({
      modelId: 'mock@mock-model-b', reasoningEffort: 'high', modes: { currentModeId: 'strict' },
    })
  }, 60_000)

  it('rejects an explicit unavailable mode before the child prompt reaches ACP', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace() })
    const activation = await harness.activate({
      prompt: 'MODE-DENIED-TASK',
      label: acpLocalDelegateLabel('mock', 'MODE-DENIED-TASK', { mode: 'not-a-mode' }),
      agentPreset: 'acp',
    })
    const result = await harness.resultOf(activation)
    expect(result.stopReason).toBe('error')
    expect(JSON.stringify(await harness.readSession(activation.childId))).toContain('mode_unavailable')
    expect(JSON.stringify(harness.manager.chatTranscripts(activation.childId))).not.toContain('MOCK: echo MODE-DENIED-TASK')
    expect(harness.manager.chatChoice(activation.childId)?.locked).toBeUndefined()
    expect(harness.manager.chatSessions(activation.childId)).toEqual([])
  }, 60_000)

  it('rejects an explicit mode when the agent publishes no modes and rolls back the first turn', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider(), agentEnv: { MOCK_NO_MODES: '1' } })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace() })
    const activation = await harness.activate({
      prompt: 'NO-MODES-DENIED-TASK',
      label: acpLocalDelegateLabel('mock', 'NO-MODES-DENIED-TASK', { mode: 'code' }),
      agentPreset: 'acp',
    })
    const result = await harness.resultOf(activation)
    expect(result.stopReason).toBe('error')
    expect(JSON.stringify(await harness.readSession(activation.childId))).toContain('mode_unavailable')
    expect(JSON.stringify(harness.manager.chatTranscripts(activation.childId))).not.toContain('MOCK: echo NO-MODES-DENIED-TASK')
    expect(harness.manager.chatChoice(activation.childId)?.locked).toBeUndefined()
    expect(harness.manager.chatSessions(activation.childId)).toEqual([])
  }, 60_000)

  it('soft-drops an explicit unavailable effort and still runs the child', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace() })
    const activation = await harness.activate({
      prompt: 'effort fallback task',
      label: acpLocalDelegateLabel('mock', 'effort fallback task', { effort: 'xhigh' }),
      agentPreset: 'acp',
    })
    const result = await harness.resultOf(activation)
    expect(result.stopReason).toBe('completed')
    expect(JSON.stringify(result)).toContain('effort fallback task')
    expect(harness.events.some(event => event.type === 'agent/notice' && event.text.includes('thought level "xhigh"'))).toBe(true)
  }, 60_000)

  it('soft-drops an unavailable default model and clears the stale local pick', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace() })
    await harness.manager.setDelegateSettings({ agentDefaults: { mock: { model: 'ghost-model' } } })
    const activation = await harness.activate({
      prompt: 'default model fallback task',
      label: acpLocalDelegateLabel('mock', 'default model fallback task', {}),
      agentPreset: 'acp',
    })
    expect((await harness.resultOf(activation)).stopReason).toBe('completed')
    expect(harness.manager.chatChoice(activation.childId)?.modelId).toBeUndefined()
    expect(harness.events.some(event => event.type === 'agent/notice' && event.text.includes('default model "ghost-model"'))).toBe(true)
  }, 60_000)

  it('cold-resumes the same DSH child to the same ACP agent and session', async () => {
    const first = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    let current = first
    cleanups.push(async () => { await current.dispose(); current.removeWorkspace() })
    const activation = await current.activate({
      prompt: 'PIDTAG cold first',
      label: acpLocalDelegateLabel('mock', 'PIDTAG cold first', {}),
      agentPreset: 'acp',
    })
    await current.resultOf(activation)
    const acpSessionId = current.manager.chatSessions(activation.childId)[0]?.sessionId
    expect(acpSessionId).toBeDefined()
    current = await current.coldRestart()
    await current.executeTool(current.root, 'send_message', { agent: activation.name, message: 'PIDTAG cold second' })
    await current.waitForIdle()
    expect(current.manager.chatSessions(activation.childId)[0]?.sessionId).toBe(acpSessionId)
    expect(localChildRegistry().get(activation.childId)).toMatchObject({ targetAgentId: 'mock', parentSessionId: first.root.id, residency: 'disposed' })
  }, 90_000)
})
