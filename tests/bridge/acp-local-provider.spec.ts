import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { AcpLlmAdapter, AcpLocalSubagentProvider, ACP_LOCAL_SUBAGENT_PROVIDER, AcpDelegateService, acpDelegateActivationExecute, acpLocalDelegateLabel, delegateCwdFence, type DelegateSubagentsLike } from '../../src/bridge.ts'
import { createContinuableHarness } from './continuable-harness.ts'
import type { SubagentActivationSpec } from '@deepseek-ai/dsh-subagent'
import { makeHost } from '../delegate-harness.ts'
import { createBridgeHarness, hostLoopTurn } from './harness.ts'
import type { ContinuableHarness } from './continuable-harness.ts'
import { localChildRegistry } from '../../src/bridge/registries.ts'
import type { LiveSession } from '../../src/bridge/live-session.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
  localChildRegistry().clear()
})

function delegateServiceFor(harness: ContinuableHarness): AcpDelegateService {
  return new AcpDelegateService({
    hub: harness.hub,
    agents: () => harness.manager.agentViews(),
    defaultAgent: () => harness.manager.defaultAgent(),
    delegateConfig: () => harness.manager.delegateConfig(),
    startSession: (agentId, cwd, opts) => harness.manager.startSession(agentId, cwd, opts),
    validateCwd: delegateCwdFence(() => harness.manager.agentViews()),
    setPermissionPolicy: (sessionId, policy) => harness.manager.setPermissionPolicy(sessionId, policy),
    sessionOptions: sessionId => harness.manager.sessionOptions(sessionId),
    setMode: (sessionId, modeId) => harness.manager.setMode(sessionId, modeId),
    setConfigOption: (sessionId, configId, value) => harness.manager.setConfigOption(sessionId, configId, value),
    prompt: (sessionId, text) => harness.manager.prompt(sessionId, text),
    cancel: sessionId => harness.manager.cancel(sessionId),
    closeSession: sessionId => harness.manager.closeSession(sessionId),
    transcript: (sessionId, afterSeq) => harness.manager.transcript(sessionId, afterSeq),
  })
}

function childSession(harness: ContinuableHarness, childId: string): LiveSession | undefined {
  return (harness.manager as unknown as { registry: { sessionAt(id: string, agentId: string): LiveSession | undefined } }).registry.sessionAt(childId, 'mock')
}

describe('AcpLocalSubagentProvider (real stdio mock)', () => {
  it('declares the independent-preset local capability and returns a fresh seed', async () => {
    const provider = new AcpLocalSubagentProvider()
    expect(provider.name).toBe(ACP_LOCAL_SUBAGENT_PROVIDER)
    expect(provider.capabilities).toEqual({ agentOptions: false, agentPreset: true, outputSchema: false, depthLimit: false })
    expect(provider.inheritsParentContext).toBe(false)
    // DSH 0.3.0's `registerProvider` throws UNSUPPORTED_CAPABILITY for a
    // provider with neither `start` nor this declaration.
    expect(provider.continuable).toBe(true)
    await expect(provider.prepareContinuable({
      cwd: '/work',
      sessionId: 'child' as SessionId,
      parent: {} as Agent,
      signal: new AbortController().signal,
    })).resolves.toEqual({})
  })

  it('honors preparation cancellation before publishing a child', async () => {
    const provider = new AcpLocalSubagentProvider()
    const controller = new AbortController()
    controller.abort()
    await expect(provider.prepareContinuable({
      cwd: '/work',
      sessionId: 'child' as SessionId,
      parent: {} as Agent,
      signal: controller.signal,
    })).rejects.toThrow()
  })

  it('creates no parent seed and serves the bound child over a real ACP process', async () => {
    const harness = createBridgeHarness()
    cleanups.push(() => harness.manager.shutdownAll())
    const provider = new AcpLocalSubagentProvider()
    await provider.prepareContinuable({
      cwd: harness.manager.agentViews()[0]?.cwd ?? '/',
      sessionId: 'local-provider-child' as SessionId,
      parent: {} as Agent,
      signal: new AbortController().signal,
    })
    harness.manager.bindChatAgent('local-provider-child', 'mock')
    const { chunks } = await hostLoopTurn(new AcpLlmAdapter(harness.manager), {
      provider: 'acp',
      model: 'mock',
      sessionId: 'local-provider-child',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'local provider stdio' }] }],
    })
    const text = chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
    expect(text).toContain('MOCK: echo local provider stdio')
    expect(harness.manager.chatSessions('local-provider-child')).toHaveLength(1)
    expect(harness.events.some(event => event.type === 'session/closed')).toBe(false)
  }, 30_000)

  it('selects acp-local with an independent preset for continuable delegation', async () => {
    const specs: SubagentActivationSpec[] = []
    const subagents: DelegateSubagentsLike = {
      registerProvider: () => () => {},
      startActivation: async spec => {
        specs.push(spec)
        return { childId: 'child' as SessionId, name: 'agent-1', result: Promise.resolve({ output: [], stopReason: 'completed' }), dispose: async () => {} }
      },
    }
    const execute = acpDelegateActivationExecute({
      service: new AcpDelegateService(makeHost().host),
      subagents,
      continuableAvailable: () => true,
    })
    const value = await execute({ task: 'local task', agent: 'alpha', continuable: true }, { agent: { session: { header: { cwd: '/work' } } } })
    expect(value).toMatchObject({ kind: 'activation', name: 'agent-1', continuable: true })
    expect(specs[0]).toMatchObject({ provider: 'acp-local', agentPreset: 'acp', delivery: 'parent' })
  })

  it('falls back honestly to the external leaf when persistence/query is unavailable', async () => {
    const specs: SubagentActivationSpec[] = []
    const subagents: DelegateSubagentsLike = {
      registerProvider: () => () => {},
      startActivation: async spec => {
        specs.push(spec)
        return { childId: 'child' as SessionId, name: 'agent-1', result: Promise.resolve({ output: [], stopReason: 'completed' }), dispose: async () => {} }
      },
    }
    const execute = acpDelegateActivationExecute({
      service: new AcpDelegateService(makeHost().host),
      subagents,
      continuableAvailable: () => false,
    })
    // The retired flag no longer selects anything: even a caller asking for a
    // local child gets the external leaf, because THIS host cannot persist one.
    const value = await execute({ task: 'local task', agent: 'alpha', continuable: true }, { agent: { session: { header: { cwd: '/work' } } } })
    expect(value).toMatchObject({ kind: 'activation', note: expect.stringContaining('cannot persist session-backed children') })
    expect(value).not.toHaveProperty('continuable')
    expect(specs[0]?.provider).toBe('acp')
    expect(specs[0]?.agentPreset).toBeUndefined()
  })

  it('delegate entry returns the real runtime child name', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace() })
    const execute = acpDelegateActivationExecute({ service: delegateServiceFor(harness), subagents: harness.ctx.subagents, continuableAvailable: () => true })
    const value = await execute({ task: 'entry runtime task', agent: 'mock', continuable: true }, { agent: harness.root })
    expect(value).toMatchObject({ kind: 'activation', name: 'agent-1', continuable: true })
    const childId = await harness.resolveName('agent-1')
    await harness.waitForIdle()
    expect(await harness.catalog()).toEqual(expect.arrayContaining([expect.objectContaining({ id: childId, mode: 'continuable' })]))
  }, 60_000)

  it('uses the explicit allowed cwd as the local child workspace and ACP session cwd', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace() })
    const childCwd = join(harness.workspace, 'child-workspace')
    mkdirSync(childCwd)
    const execute = acpDelegateActivationExecute({ service: delegateServiceFor(harness), subagents: harness.ctx.subagents, continuableAvailable: () => true })
    const value = await execute({ task: 'explicit cwd task', agent: 'mock', cwd: childCwd, continuable: true }, { agent: harness.root })
    expect(value).toMatchObject({ kind: 'activation', continuable: true })
    await harness.waitForIdle()
    const childId = await harness.resolveName('agent-1')
    const canonical = realpathSync(childCwd).replaceAll('\\', '/')
    expect(localChildRegistry().get(childId)?.workspaceRoot).toBe(realpathSync(childCwd))
    expect(childSession(harness, childId)?.cwd).toBe(canonical)
  }, 60_000)

  it('rejects an out-of-fence explicit cwd before creating or prompting a child', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace() })
    const outside = mkdtempSync(join(tmpdir(), 'dsh-ntr-outside-'))
    cleanups.push(() => rmSync(outside, { recursive: true, force: true }))
    const execute = acpDelegateActivationExecute({ service: delegateServiceFor(harness), subagents: harness.ctx.subagents, continuableAvailable: () => true })
    const value = await execute({ task: 'denied cwd task', agent: 'mock', cwd: outside, continuable: true }, { agent: harness.root })
    expect(value).toMatchObject({ kind: 'error', error: expect.stringContaining('cwd_denied') })
    expect(await harness.catalog()).toEqual([])
    expect(harness.manager.chatSessions(harness.root.id)).toEqual([])
  }, 60_000)

  it('runs through real DSH catalog/list_agents/Team and returns the child name', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace() })
    const activation = await harness.activate({
      prompt: 'runtime child task',
      label: acpLocalDelegateLabel('mock', 'runtime child task', {}),
      agentPreset: 'acp',
    })
    expect(activation.name).toBe('agent-1')
    const result = await harness.resultOf(activation)
    expect(harness.agentErrors).toEqual([])
    expect(result.stopReason, JSON.stringify(result)).toBe('completed')
    expect(result.output.map(block => (block as { text?: string }).text ?? '').join('')).toContain('runtime child task')
    expect(harness.ctx.agents.get(activation.childId)).toBeUndefined()
    expect(harness.manager.chatSessions(activation.childId)).toHaveLength(1)
    await harness.waitForIdle()
    expect(JSON.stringify(harness.manager.chatTranscripts(harness.root.id))).toContain('runtime child task')
    expect(await harness.catalog()).toEqual(expect.arrayContaining([expect.objectContaining({ id: activation.childId, mode: 'continuable' })]))
    const childSession = await harness.readSession(activation.childId)
    expect(childSession.events.some(event => event.type === 'subagents/record' || event.type === 'subagent/catalog')).toBe(false)
    const rootEvents = await harness.rootEvents()
    expect(rootEvents.filter(event => event.type === 'subagent/catalog')).toHaveLength(1)
    const listed = await harness.executeTool(harness.root, 'list_agents', {})
    expect(JSON.stringify(listed)).toContain('agent-1')
    const task = await harness.createTeamTask({ subject: 'runtime task', description: 'owned by the local child' })
    const reassigned = await harness.reassignTeamTask(task.id, activation.childId)
    expect(reassigned.ownerId).toBe(activation.childId)
  }, 60_000)
})
