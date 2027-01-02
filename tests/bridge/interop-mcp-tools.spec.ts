import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  AcpDelegateService,
  AcpLocalSubagentProvider,
  AcpVirtualToolRegistration,
  InteropMcpService,
  SettlementDeferral,
  createInteropMcpRuntime,
  delegateCwdFence,
  localChildRegistry,
  rememberLocalChild,
} from '../../src/bridge.ts'
import { sessionAgentPreset } from '../../src/impl.ts'
import { buildInteropToolSchemas } from '../../src/bridge/interop-mcp-runtime.ts'
import { CONTINUABLE_GUIDANCE_PREFIX } from '../../src/bridge/delegate-service.ts'
import type { DelegateGuidance } from '../../src/protocol.ts'
import { createContinuableHarness, type ContinuableHarness } from './continuable-harness.ts'
import { until } from './harness.ts'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  localChildRegistry().clear()
})

function registerHarnessCleanup(harness: ContinuableHarness): void {
  cleanups.push(async () => {
    await harness.dispose()
    try { rmSync(harness.workspace, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }) } catch { /* windows temp handle release */ }
  })
}

function buildDelegateService(harness: ContinuableHarness): AcpDelegateService {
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

async function mountInterop(
  harness: ContinuableHarness,
  continuableOrOpts: boolean | { continuable?: boolean; registerWorker?: boolean } = true,
) {
  const opts = typeof continuableOrOpts === 'boolean' ? { continuable: continuableOrOpts } : continuableOrOpts
  const continuable = opts.continuable ?? true
  await harness.ctx.agentPresets.select(harness.root, 'acp')
  harness.manager.defOf('mock')!.allowChatDelegate = true
  if (opts.registerWorker !== false) {
    const base = harness.manager.defOf('mock')!
    await harness.manager.saveAgent({
      ...base,
      id: 'worker',
      title: 'Worker ACP',
      allowChatDelegate: undefined,
    })
    await harness.manager.stopAgent('worker')
  }
  const delegateService = buildDelegateService(harness)
  const runtime = createInteropMcpRuntime({
    tokens: harness.manager.interopTokens,
    serverVersion: '0.5.8',
    continuableAvailable: () => continuable,
    defOf: agentId => harness.manager.defOf(agentId),
    agentViews: () => harness.manager.agentViews(),
    delegateSettings: () => harness.manager.delegateSettings(),
    resolveDelegate: (args, exec) => delegateService.resolve(args, exec as never),
    validateLocalCwd: resolved => delegateService.validateLocalCwd(resolved),
    childTurnBusy: (dshSessionId, agentId) => harness.manager.childTurnBusy(dshSessionId, agentId),
    canReplaceLocalChildTurn: (dshSessionId, agentId) => harness.manager.canReplaceLocalChildTurn(dshSessionId, agentId),
    isTurnActive: dshSessionId => harness.manager.turnStreamFor(dshSessionId) !== undefined,
    setInteropMcpUrl: ensurer => harness.manager.setInteropMcpUrl(ensurer),
    getCtxService: name => { try { return harness.ctx.get(name as never) } catch { return undefined } },
    onEvent: (event, listener) => harness.ctx.on(event as never, listener as never),
    probeSubagents: () => harness.ctx.subagents as never,
  })
  const vtool = new AcpVirtualToolRegistration({ ctx: harness.ctx })
  vtool.sync()
  cleanups.push(async () => {
    vtool.dispose()
    await runtime.dispose()
  })
  return runtime
}

async function extractRootInteropCredentials(harness: ContinuableHarness): Promise<{ url: string; token: string }> {
  await harness.runTurn(harness.root, 'MCPS please')
  const session = harness.manager.bridges.get(`mock\u0000chat:${harness.root.id}`)!.sessionList[0]!
  const view = await harness.manager.transcript(session.sessionId)
  const text = view.entries
    .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
    .map(entry => String((entry.update.content as { text?: string }).text ?? ''))
    .join('')
  const begin = text.indexOf('MCPS_BEGIN')
  const end = text.indexOf('MCPS_END')
  const mcps = JSON.parse(text.slice(begin + 'MCPS_BEGIN'.length, end)) as Array<{
    name: string
    env?: Array<{ name: string; value: string }>
    headers?: Array<{ name: string; value: string }>
  }>
  const interop = mcps.find(entry => entry.name === 'dsh-acp-subagents')
  if (interop === undefined) throw new Error('missing dsh-acp-subagents in root mcps')
  const url = interop.env?.find(e => e.name === 'DSH_NTR_INTEROP_URL')?.value ?? ''
  const token = interop.env?.find(e => e.name === 'DSH_NTR_INTEROP_TOKEN')?.value
    ?? interop.headers?.find(h => h.name === 'Authorization')?.value.replace(/^Bearer\s+/, '')
    ?? ''
  return { url, token }
}

async function mcpCall(
  url: string,
  token: string,
  name: string,
  args: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean; parsed?: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: Math.random(), method: 'tools/call', params: { name, arguments: args } }),
    ...(signal === undefined ? {} : { signal }),
  })
  const frame = await res.json() as { result?: { content: Array<{ type: string; text: string }>; isError?: boolean }; error?: { message: string } }
  if (frame.error !== undefined) throw new Error(`JSON-RPC error: ${frame.error.message}`)
  const result = frame.result!
  let parsed: Record<string, unknown> | undefined
  if (!result.isError) {
    try { parsed = JSON.parse(result.content[0]?.text ?? '') as Record<string, unknown> } catch { /* plain text */ }
  }
  return { ...result, parsed }
}

async function mcpListTools(
  url: string,
  token: string,
): Promise<Array<{ name: string; description: string; inputSchema: { properties?: Record<string, { description?: string }>; required?: string[] } }>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
  const frame = await res.json() as {
    result: { tools: Array<{ name: string; description: string; inputSchema: { properties?: Record<string, { description?: string }>; required?: string[] } }> }
  }
  return frame.result.tools
}

describe('Stage 3: interop MCP tools, wait deduplication, and settlement deferral', () => {
  it('async delegate_task returns immediately, defers subagent-settled to next-turn while root runs, and never interrupts root', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    registerHarnessCleanup(harness)
    const runtime = await mountInterop(harness)
    const { url, token } = await extractRootInteropCredentials(harness)

    const tools = await mcpListTools(url, token)
    expect(tools.map(t => t.name)).toEqual(['delegate_task', 'wait_task', 'send_message', 'list_agents', 'interrupt_agent'])
    const delegateSchema = tools.find(t => t.name === 'delegate_task')!
    const agentDesc = delegateSchema.inputSchema.properties?.agent?.description ?? ''
    expect(agentDesc).toContain('worker')
    expect(agentDesc).not.toContain('mock')
    expect(delegateSchema.inputSchema.required).toEqual(['task', 'agent'])

    // Start a slow root turn (`SLOW` pauses ~5s on mock-agent unless cancelled).
    harness.root.followup(createUserMessage({ content: [{ type: 'text', text: 'SLOW root task' }], source: { kind: 'user' } }))
    await until(() => harness.root.status === 'running' && harness.manager.turnStreamFor(harness.root.id) !== undefined)

    // Delegate an async child while root is running.
    const started = await mcpCall(url, token, 'delegate_task', { task: 'quick child work', agent: 'worker', wait: false })
    expect(started.isError).toBeFalsy()
    expect(started.parsed).toMatchObject({ status: 'started', agent: 'agent-1', targetAgent: 'worker' })
    const childId = started.parsed!.childId as SessionId

    // Wait for the child to finish and verify settlement was moved into `nextTurn` (NOT `nextStep`) while root is still running!
    await until(() => runtime.service.runStateOf(childId) === 'settled-async')
    expect(harness.root.status).toBe('running')
    expect(harness.root.inbox.nextStep.some(m => m.source?.kind === 'subagent-settled')).toBe(false)
    expect(harness.root.inbox.nextTurn.some(m => m.source?.kind === 'subagent-settled')).toBe(true)

    // Let root finish its slow turn naturally; next-turn wakeup delivers the child report as Turn 2.
    await harness.waitForIdle()
    expect(harness.events.some(e => e.type === 'turn/end' && e.stopReason === 'cancelled')).toBe(false)

    const rootSession = harness.manager.bridges.get(`mock\u0000chat:${harness.root.id}`)!.sessionList[0]!
    const rootTranscript = await harness.manager.transcript(rootSession.sessionId)
    const rootReplyText = rootTranscript.entries
      .filter(e => e.update.sessionUpdate === 'agent_message_chunk')
      .map(e => String((e.update.content as { text?: string }).text ?? ''))
      .join('')
    expect(rootReplyText).toContain('MOCK: echo SLOW root task')
    expect(rootReplyText).toContain('Background subagent agent-1 finished')
  }, 60_000)

  it('delegate_task(wait=true) and wait_task consume settlement without double-waking root, and depth=1 blocks nested interop', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    registerHarnessCleanup(harness)
    await mountInterop(harness)
    const { url, token } = await extractRootInteropCredentials(harness)

    // Hold root running so notifySettlement steers into root's inbox during wait=true.
    harness.root.followup(createUserMessage({ content: [{ type: 'text', text: 'SLOW hold root for wait' }], source: { kind: 'user' } }))
    await until(() => harness.root.status === 'running')

    // Child asks `MCPS please` with `wait: true` — proves both wait=true return AND depth=1 exclusion of dsh-acp-subagents.
    const res = await mcpCall(url, token, 'delegate_task', {
      task: 'MCPS please',
      agent: 'worker',
      wait: true,
      waitTimeoutMs: 15_000,
    })
    expect(res.isError).toBeFalsy()
    expect(res.parsed).toMatchObject({ status: 'settled', agent: 'agent-1', stopReason: 'completed' })
    expect(String(res.parsed!.text)).not.toContain('dsh-acp-subagents')

    // Swallowed `subagent-settled` must NOT linger in inbox or wake a second root turn.
    expect(harness.root.inbox.nextStep.some(m => m.source?.kind === 'subagent-settled')).toBe(false)
    expect(harness.root.inbox.nextTurn.some(m => m.source?.kind === 'subagent-settled')).toBe(false)

    // Also verify `wait_task` picks up an already-deferred `subagent-settled` sitting in `nextTurn`.
    const async2 = await mcpCall(url, token, 'delegate_task', { task: 'already deferred result', agent: 'worker', wait: false })
    const child2 = async2.parsed!.childId as string
    await until(() => harness.root.inbox.nextTurn.some(m => m.source?.kind === 'subagent-settled' && m.source.senderSessionId === child2))
    const picked = await mcpCall(url, token, 'wait_task', { agent: 'agent-2', timeoutMs: 10_000 })
    expect(picked.parsed).toMatchObject({ status: 'settled', childId: child2, stopReason: 'completed' })
    // DSH 0.3.0 delivers a child's FIRST task as an agent-message
    // (`createAgentMessage` prefix + result-delivery guidance), so the mock's
    // echo is no longer the bare task — the task text itself must survive.
    expect(String(picked.parsed!.text)).toContain('MOCK: echo')
    expect(String(picked.parsed!.text)).toContain('already deferred result')
    expect(harness.root.inbox.nextTurn.some(m => m.source?.senderSessionId === child2)).toBe(false)

    await harness.waitForIdle()
    const rootSession = harness.manager.bridges.get(`mock\u0000chat:${harness.root.id}`)!.sessionList[0]!
    const rootTranscript = await harness.manager.transcript(rootSession.sessionId)
    const rootText = rootTranscript.entries
      .filter(e => e.update.sessionUpdate === 'agent_message_chunk')
      .map(e => String((e.update.content as { text?: string }).text ?? ''))
      .join('')
    expect(rootText).not.toContain('Background subagent')
  }, 60_000)

  it('wait timeout does NOT kill the child and lets it finish asynchronously later', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    registerHarnessCleanup(harness)
    const runtime = await mountInterop(harness)
    const { url, token } = await extractRootInteropCredentials(harness)

    const timedOut = await mcpCall(url, token, 'delegate_task', {
      task: 'SLOW child survives timeout',
      agent: 'worker',
      wait: true,
      waitTimeoutMs: 1_000,
    })
    expect(timedOut.isError).toBeFalsy()
    expect(timedOut.parsed).toMatchObject({ status: 'timeout_async', agent: 'agent-1' })
    const childId = timedOut.parsed!.childId as string
    expect(runtime.service.runStateOf(childId)).toBe('timed-out-async')

    // Child is still listed as running (`list_agents`) and eventually finishes without abort.
    const listed = await mcpCall(url, token, 'list_agents')
    expect(listed.parsed?.agents).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'agent-1', childId, status: 'running', waitState: 'timed-out-async' }),
    ]))

    await harness.waitForIdle()
    expect(runtime.service.runStateOf(childId)).toBe('settled-async')
    const rootSession = harness.manager.bridges.get(`mock\u0000chat:${harness.root.id}`)!.sessionList[0]!
    const rootTranscript = await harness.manager.transcript(rootSession.sessionId)
    const rootText = rootTranscript.entries
      .filter(e => e.update.sessionUpdate === 'agent_message_chunk')
      .map(e => String((e.update.content as { text?: string }).text ?? ''))
      .join('')
    // The child's own closing message reaches the root through the settlement
    // notice; its first task carries DSH 0.3.0's agent-message wrapper, so the
    // echo reads `MOCK: echo Agent <sender> sent a message: …`.
    expect(rootText).toContain('MOCK: echo')
    expect(rootText).toContain('SLOW child survives timeout')
  }, 60_000)

  it('send_message covers cold resume, replaceable busy reopen, zero-output turn_in_flight refusal, and interrupt_agent', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    registerHarnessCleanup(harness)
    await mountInterop(harness)
    const { url, token } = await extractRootInteropCredentials(harness)

    // 1. Zero-output provisional first turn refuses busy `send_message` with `turn_in_flight`.
    const silent = await mcpCall(url, token, 'delegate_task', { task: 'SILENTSLOW zero output', agent: 'worker', wait: false })
    const silentId = silent.parsed!.childId as SessionId
    await until(() => harness.manager.childTurnBusy(silentId, 'worker'))
    const refused = await mcpCall(url, token, 'send_message', { agent: 'agent-1', message: 'too early' })
    expect(refused.isError).toBe(true)
    expect(refused.content[0]?.text).toContain('turn_in_flight')

    // Interrupting agent-1 stops its turn cleanly without destroying the session; follow-up works afterward.
    const interrupted = await mcpCall(url, token, 'interrupt_agent', { agent: 'agent-1' })
    expect(interrupted.parsed).toMatchObject({ status: 'interrupted', childId: silentId })
    await harness.waitForIdle()

    // 2. Cold resume via `send_message` + `wait_task` delivers the follow-up answer.
    const coldSent = await mcpCall(url, token, 'send_message', { agent: 'agent-1', message: 'cold resume follow-up' })
    expect(coldSent.parsed).toMatchObject({ status: 'sent', childId: silentId })
    const coldWaited = await mcpCall(url, token, 'wait_task', { agent: 'agent-1', timeoutMs: 15_000 })
    expect(coldWaited.parsed).toMatchObject({ status: 'settled', stopReason: 'completed' })
    expect(String(coldWaited.parsed!.text)).toContain('MOCK: echo')
    expect(String(coldWaited.parsed!.text)).toContain('cold resume follow-up')
    await harness.waitForIdle()

    // Waiting on an already-idle/suspended child returns `status: 'idle'` without hanging.
    const idleRes = await mcpCall(url, token, 'wait_task', { agent: 'agent-1', timeoutMs: 2_000 })
    expect(idleRes.parsed).toMatchObject({ status: 'idle', childId: silentId })
    const suspendedList = await mcpCall(url, token, 'list_agents')
    expect(suspendedList.parsed?.agents).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'agent-1', childId: silentId, status: 'suspended' }),
    ]))

    // 3. Replaceable busy turn (produced visible output via `STEERABLE`) cancels & reopens with the new prompt.
    const steerable = await mcpCall(url, token, 'delegate_task', { task: 'STEERABLE busy child', agent: 'worker', wait: false })
    const steerId = steerable.parsed!.childId as SessionId
    await until(() => harness.manager.canReplaceLocalChildTurn(steerId, 'worker'))
    const replaced = await mcpCall(url, token, 'send_message', { agent: 'agent-2', message: 'STEER WORDS: redirected task' })
    expect(replaced.isError).toBeFalsy()
    expect(replaced.parsed).toMatchObject({ status: 'sent', childId: steerId })
    const waitedReplaced = await mcpCall(url, token, 'wait_task', { agent: 'agent-2', timeoutMs: 15_000 })
    expect(waitedReplaced.parsed).toMatchObject({ status: 'settled', stopReason: 'completed' })
    expect(String(waitedReplaced.parsed!.text)).toContain('MOCK: echo')
    expect(String(waitedReplaced.parsed!.text)).toContain('redirected task')
    await harness.waitForIdle()
  }, 60_000)

  it('waits for Run 2 instead of consuming Run 1 deferred notice in nextTurn, and signal abort does not kill child', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    registerHarnessCleanup(harness)
    const runtime = await mountInterop(harness)
    const { url, token } = await extractRootInteropCredentials(harness)

    harness.root.followup(createUserMessage({ content: [{ type: 'text', text: 'SLOW root holding turn' }], source: { kind: 'user' } }))
    await until(() => harness.root.status === 'running')

    // Run 1 finishes while root runs -> SettlementDeferral moves Run 1 notice into root.inbox.nextTurn.
    const run1 = await mcpCall(url, token, 'delegate_task', { task: 'run one output', agent: 'worker', wait: false })
    const childId = run1.parsed!.childId as SessionId
    await until(() => harness.root.inbox.nextTurn.some(m => m.source?.kind === 'subagent-settled' && m.source.senderSessionId === childId))

    // Start Run 2 on the same child in the SAME root turn, then call `wait_task` (with short abort then real wait).
    await mcpCall(url, token, 'send_message', { agent: 'agent-1', message: 'SLOW run two output' })
    const abortCtrl = new AbortController()
    setTimeout(() => abortCtrl.abort(), 150)
    await expect(mcpCall(url, token, 'wait_task', { agent: 'agent-1', timeoutMs: 15_000 }, abortCtrl.signal)).rejects.toThrow()
    // Aborting the MCP request must NOT cancel Run 2; waiting again receives Run 2's output (never Run 1's stale notice).
    const waitedRun2 = await mcpCall(url, token, 'wait_task', { agent: 'agent-1', timeoutMs: 15_000 })
    expect(waitedRun2.parsed).toMatchObject({ status: 'settled', childId, stopReason: 'completed' })
    expect(String(waitedRun2.parsed!.text)).toContain('SLOW run two output')
    expect(String(waitedRun2.parsed!.text)).not.toContain('run one output')
    expect(runtime.service.runStateOf(childId)).toBe('consumed-by-wait')

    await harness.waitForIdle()
  }, 60_000)

  it('handles SettlementDeferral rollback idempotency and sessionAgentPreset event-over-header priority', () => {
    rememberLocalChild({
      childId: 'child-rollback',
      parentSessionId: 'root-rollback',
      targetAgentId: 'mock',
      generation: 1,
      residency: 'live',
    })
    const nextStep: Array<{ id: string; source?: { kind?: unknown; senderSessionId?: unknown }; content?: unknown }> = []
    const nextTurn: Array<{ id: string; source?: { kind?: unknown; senderSessionId?: unknown }; content?: unknown }> = []
    let appendCount = 0
    const msg = {
      id: 'm-settled',
      source: { kind: 'subagent-settled', senderSessionId: 'child-rollback', stopReason: 'completed' },
      content: [{ type: 'text', text: 'Background subagent agent-1 finished.' }],
    }
    nextStep.push(msg)
    const deferral = new SettlementDeferral({
      consumeWaiting: () => false,
      isTurnActive: () => true,
    })
    deferral.onInboxInserted({
      agent: {
        id: 'root-rollback',
        status: 'running',
        session: { header: { agentPreset: 'acp' } },
        inbox: {
          nextStep,
          nextTurn,
          remove: (id: string) => {
            const idx = nextStep.findIndex(m => m.id === id)
            if (idx >= 0) { nextStep.splice(idx, 1); return true }
            return false
          },
          append: () => { appendCount += 1 },
        },
        send: (m: typeof msg) => {
          // Simulate ReactLoopAgent.send splicing before wakeDriver throws.
          nextTurn.push(m)
          throw new Error('wake failed during teardown')
        },
      },
      message: msg,
    })
    expect(appendCount).toBe(0)
    expect(nextTurn).toHaveLength(1)

    expect(sessionAgentPreset({
      header: { agentPreset: 'standard' },
      seq: 2,
      eventAt: i => (i === 0 ? { type: 'other' } : { type: 'agent-preset/selected', data: { agentPreset: 'acp' } }),
    })).toBe('acp')
    expect(sessionAgentPreset({
      header: { agentPreset: 'acp' },
      snapshotEvents: () => [{ type: 'agent-preset/selected', data: { agentPreset: 'standard' } }],
    })).toBe('standard')
  })

  // Regression: the deferral must never touch a plain chat session. `next-step` is
  // the only wakeup source of `wait_agent` (its `waitForInput` reads `inbox.nextStep`
  // alone), so parking a settlement in `nextTurn` while the native turn sits inside
  // `wait_agent` makes the notice invisible until that turn ends — the reported
  // incident. A native chat turn also needs no protection: unlike NTR, its
  // `agent/pre-step` consumes `subagent-settled` as an ordinary step message.
  it('never defers subagent-settled out of next-step for a non-NTR parent session', () => {
    rememberLocalChild({
      childId: 'child-native',
      parentSessionId: 'root-native',
      targetAgentId: 'mock',
      generation: 1,
      residency: 'live',
    })
    const msg = {
      id: 'm-native-settled',
      source: { kind: 'subagent-settled', senderSessionId: 'child-native', stopReason: 'completed' },
      content: [{ type: 'text', text: 'Background subagent agent-1 finished.' }],
    }
    const sendCalls: unknown[] = []
    // A live host `Session` has no `.events`: `sessionAgentPreset` folds the
    // `agent-preset/selected` log through `seq` + `eventAt`, so these shapes are the
    // ones that actually reach `SettlementDeferral` in production.
    const buildAgent = (session: unknown) => {
      const nextStep: unknown[] = [msg]
      const nextTurn: unknown[] = []
      return {
        nextStep,
        nextTurn,
        agent: {
          id: 'root-native',
          status: 'running',
          ...(session === undefined ? {} : { session }),
          inbox: {
            nextStep,
            nextTurn,
            remove: (id: string) => {
              const idx = nextStep.findIndex(m => (m as { id?: string }).id === id)
              if (idx < 0) return false
              nextStep.splice(idx, 1)
              return true
            },
            append: () => { sendCalls.push('append') },
          },
          send: (m: unknown, _target: string, _wakeup: boolean) => { sendCalls.push(m) },
        },
      }
    }

    const deferral = new SettlementDeferral({
      consumeWaiting: () => false,
      isTurnActive: () => true,
    })

    // A settled plain chat session, one whose only record is the creation header,
    // a preset-less session, and an agent without a session at all: every one of
    // them keeps the notice where the running turn — and `wait_agent` — sees it.
    for (const session of [
      { header: { agentPreset: 'standard' }, seq: 1, eventAt: () => undefined },
      { header: { agentPreset: 'standard' }, seq: 0, eventAt: () => undefined },
      { header: {}, seq: 0, eventAt: () => undefined },
      undefined,
    ]) {
      const built = buildAgent(session)
      deferral.onInboxInserted({ agent: built.agent, message: msg })
      expect(built.nextStep).toEqual([msg])
      expect(built.nextTurn).toEqual([])
      expect(sendCalls).toEqual([])
    }
  })

  it('defers subagent-settled to next-turn for a running NTR parent session, including a mid-life preset flip', () => {
    rememberLocalChild({
      childId: 'child-ntr',
      parentSessionId: 'root-ntr',
      targetAgentId: 'mock',
      generation: 1,
      residency: 'live',
    })
    const msg = {
      id: 'm-ntr-settled',
      source: { kind: 'subagent-settled', senderSessionId: 'child-ntr', stopReason: 'completed' },
      content: [{ type: 'text', text: 'Background subagent agent-1 finished.' }],
    }
    // Header says `standard`, but the log records the switch to `acp`: the fold must
    // win over the header, otherwise a pre-first-turn flip would silently escape the
    // deferral and cancel the running ACP turn.
    const flip = {
      header: { agentPreset: 'standard' },
      seq: 2,
      eventAt: (i: number) => (i === 0
        ? { type: 'session/end-seed', data: {} }
        : { type: 'agent-preset/selected', data: { agentPreset: 'acp' } }),
    }
    for (const session of [{ header: { agentPreset: 'acp' } }, flip]) {
      const nextStep: Array<typeof msg> = [msg]
      const nextTurn: Array<typeof msg> = []
      const sends: Array<{ message: unknown; target: string; wakeup: boolean }> = []
      const deferral = new SettlementDeferral({
        consumeWaiting: () => false,
        isTurnActive: () => true,
      })
      deferral.onInboxInserted({
        agent: {
          id: 'root-ntr',
          status: 'running',
          session,
          inbox: {
            nextStep,
            nextTurn,
            remove: (id: string) => {
              const idx = nextStep.findIndex(m => m.id === id)
              if (idx < 0) return false
              nextStep.splice(idx, 1)
              return true
            },
          },
          send: (m: typeof msg, target: 'next-turn' | 'next-step', wakeup: boolean) => {
            sends.push({ message: m, target, wakeup })
            if (target === 'next-turn') nextTurn.push(m)
          },
        },
        message: msg,
      })
      expect(nextStep).toEqual([])
      expect(nextTurn).toEqual([msg])
      // The wakeup flag matters: the queued notice must start a turn even though the
      // current one has not closed yet.
      expect(sends).toEqual([{ message: msg, target: 'next-turn', wakeup: true }])
    }
  })

  it('rejects delegate_task cleanly when persistence/query is unavailable or allowChatDelegate is turned off', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    registerHarnessCleanup(harness)
    await mountInterop(harness, false)
    const { url, token } = await extractRootInteropCredentials(harness)

    const noContinuable = await mcpCall(url, token, 'delegate_task', { task: 'should fail', agent: 'worker' })
    expect(noContinuable.isError).toBe(true)
    expect(noContinuable.content[0]?.text).toContain('unavailable')

    // Turning off `allowChatDelegate` rejects live HTTP calls immediately with 401 unauthorized.
    harness.manager.defOf('mock')!.allowChatDelegate = false
    const disabledRes = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name: 'list_agents', arguments: {} } }),
    })
    expect(disabledRes.status).toBe(401)

    // When `allowChatDelegate` is false, two plain chats share a single process (`bridges.size === 1`).
    await harness.manager.stopAgent('mock')
    await harness.runTurn(harness.root, 'MCPS please')
    const root2 = await harness.ctx.agents.create({
      sessionId: 'plain-shared-2' as SessionId,
      agentOptions: { provider: 'acp', model: 'mock' },
      meta: { cwd: harness.workspace, agentPreset: 'acp' },
    })
    await harness.runTurn(root2.agent, 'MCPS please')
    expect(harness.manager.bridges.size).toBe(1)
    expect(harness.manager.bridges.has('mock')).toBe(true)
  }, 60_000)

  it('excludes self from tools/list, rejects self-delegation, hides tools when no other agent is enabled, and adapts default optionality', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    registerHarnessCleanup(harness)
    // Start with ONLY `mock` configured (no worker): tools/list exposes zero tools.
    await mountInterop(harness, { registerWorker: false })
    const { url, token } = await extractRootInteropCredentials(harness)

    expect(await mcpListTools(url, token)).toEqual([])
    const soloCall = await mcpCall(url, token, 'delegate_task', { task: 'self call blocked', agent: 'mock' })
    expect(soloCall.isError).toBe(true)
    expect(soloCall.content[0]?.text).toContain('cannot delegate to itself')

    // Add `worker` and keep global default = `mock`: `worker` appears in schema, `mock` never appears, `agent` is required.
    const base = harness.manager.defOf('mock')!
    await harness.manager.saveAgent({ ...base, id: 'worker', title: 'Worker ACP', allowChatDelegate: undefined })
    await harness.manager.setDefaultAgent('mock')

    const noNonSelfDefaultTools = await mcpListTools(url, token)
    const noDefaultSchema = noNonSelfDefaultTools.find(t => t.name === 'delegate_task')!
    expect(noDefaultSchema.inputSchema.required).toEqual(['task', 'agent'])
    expect(noDefaultSchema.inputSchema.properties?.agent?.description).toMatch(/^Target ACP agent id\./)
    expect(noDefaultSchema.inputSchema.properties?.agent?.description).not.toContain('- mock')

    // Direct self call and omitted-agent call when default is self both refuse cleanly without spawning.
    const explicitSelf = await mcpCall(url, token, 'delegate_task', { task: 'self attempt', agent: 'mock' })
    expect(explicitSelf.isError).toBe(true)
    expect(explicitSelf.content[0]?.text).toContain('cannot delegate to itself')
    expect(explicitSelf.content[0]?.text).not.toContain('available: mock')
    const omittedSelf = await mcpCall(url, token, 'delegate_task', { task: 'omitted attempt' })
    expect(omittedSelf.isError).toBe(true)
    expect(omittedSelf.content[0]?.text).toContain('cannot self-delegate')

    // Configure non-self default (`worker`): `agent` becomes optional and omitted `agent` routes to `worker`.
    await harness.manager.setDelegateSettings({ defaultAgent: 'worker' })
    const withDefaultTools = await mcpListTools(url, token)
    const withDefaultSchema = withDefaultTools.find(t => t.name === 'delegate_task')!
    expect(withDefaultSchema.inputSchema.required).toEqual(['task'])
    expect(withDefaultSchema.inputSchema.properties?.agent?.description).toContain('Optional target ACP agent id (defaults to "worker").')
    expect(withDefaultSchema.inputSchema.properties?.agent?.description).not.toContain('- mock')

    // Self delegateDefault (`mock`) + non-self globalDefault (`worker`) still exposes `worker` as effective default.
    await harness.manager.setDefaultAgent('worker')
    await harness.manager.setDelegateSettings({ defaultAgent: 'mock' })
    const fallbackDefaultTools = await mcpListTools(url, token)
    const fallbackSchema = fallbackDefaultTools.find(t => t.name === 'delegate_task')!
    expect(fallbackSchema.inputSchema.required).toEqual(['task'])
    expect(fallbackSchema.inputSchema.properties?.agent?.description).toContain('Optional target ACP agent id (defaults to "worker").')

    const started = await mcpCall(url, token, 'delegate_task', { task: 'SLOW active child before disable', wait: false })
    expect(started.isError).toBeFalsy()
    expect(started.parsed).toMatchObject({ status: 'started', targetAgent: 'worker' })

    // Disabling the only other agent mid-session hides `delegate_task` while preserving wait/send/list/interrupt for active children.
    await harness.manager.setDelegateSettings({ agentDefaults: { worker: { enabled: false } } })
    const midSessionTools = await mcpListTools(url, token)
    expect(midSessionTools.map(t => t.name)).toEqual(['wait_task', 'send_message', 'list_agents', 'interrupt_agent'])

    const listedDisabled = await mcpCall(url, token, 'list_agents')
    expect(listedDisabled.parsed?.agents).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'agent-1', targetAgent: 'worker' }),
    ]))
    const rawDisabledCall = await mcpCall(url, token, 'delegate_task', { task: 'after disable', agent: 'worker' })
    expect(rawDisabledCall.isError).toBe(true)
    expect(rawDisabledCall.content[0]?.text).toContain('is disabled for delegation (enabled: none)')
    const rawDisabledOmitted = await mcpCall(url, token, 'delegate_task', { task: 'after disable omitted' })
    expect(rawDisabledOmitted.isError).toBe(true)
    expect(rawDisabledOmitted.content[0]?.text).toContain('all other configured agents are disabled')

    const waited = await mcpCall(url, token, 'wait_task', { agent: 'agent-1', timeoutMs: 15_000 })
    expect(waited.parsed).toMatchObject({ status: 'settled', stopReason: 'completed' })
    await harness.waitForIdle()
  }, 60_000)

  /**
   * Regression: an aborted `wait_task` whose abort reaches the server only
   * AFTER a newer wait claimed the same run must time out for itself alone.
   * Flipping the shared state would make `consumeWaiting` refuse the
   * settlement, so the parent is woken by a notice for a run whose result the
   * newer wait already returned.
   */
  it('lets the newest wait own the run when an older wait is aborted late', async () => {
    const service = new InteropMcpService({
      continuableAvailable: () => true,
      agentViews: () => [],
      delegateSettings: () => undefined,
      resolveDelegate: () => { throw new Error('unused') },
      validateLocalCwd: () => {},
      childTurnBusy: () => false,
      canReplaceLocalChildTurn: () => false,
      getAgent: () => undefined,
      resolveOwnedChild: async () => ({ ok: true, targetId: 'child-overlap' }),
    })
    service.onSubagentStart({ id: 'child-overlap', parentSessionId: 'root', runId: 'run-1', provider: 'acp-local', local: true })
    const caller = { id: 'root', inbox: { nextStep: [], nextTurn: [], remove: () => true } }
    const flush = () => new Promise(resolve => { setTimeout(resolve, 0) })
    const parsed = (result: { content: Array<{ text: string }> }) => JSON.parse(result.content[0]?.text ?? '{}') as Record<string, unknown>

    const firstAbort = new AbortController()
    const first = service.callTool(caller, 'wait_task', { agent: 'agent-1', timeoutMs: 10_000 }, firstAbort.signal)
    await flush()
    expect(service.runStateOf('child-overlap')).toBe('waiting')
    const second = service.callTool(caller, 'wait_task', { agent: 'agent-1', timeoutMs: 10_000 }, new AbortController().signal)
    await flush()

    // The first request's abort lands only now, after the second wait claimed the run.
    firstAbort.abort()
    expect(parsed(await first)).toMatchObject({ status: 'timeout_async' })
    expect(service.runStateOf('child-overlap')).toBe('waiting')

    // The settlement is consumed by the waiting call: no stale notice for the parent.
    expect(service.consumeWaiting('root', 'child-overlap', {
      id: 'm-overlap',
      source: { kind: 'subagent-settled', senderSessionId: 'child-overlap', stopReason: 'completed' },
      content: [
        { type: 'text', text: 'Background subagent agent-1 finished.' },
        { type: 'text', text: 'Its closing message:' },
        { type: 'text', text: 'run two output' },
      ],
    })).toBe(true)
    service.onSubagentEnd({
      id: 'child-overlap', parentSessionId: 'root', runId: 'run-1', provider: 'acp-local', local: true,
      stopReason: 'completed', lastAssistantMessage: [{ type: 'text', text: 'run two output' }],
    })
    expect(parsed(await second)).toMatchObject({ status: 'settled', childId: 'child-overlap', stopReason: 'completed', text: 'run two output' })
    expect(service.runStateOf('child-overlap')).toBe('consumed-by-wait')
  })

  /**
   * An older wait that a newer one overtook must still end at its own deadline
   * once the run was given up on: the timer may only stay silent for a
   * settlement that was already consumed (`consumed-by-wait`, whose settle
   * follows immediately), never for a slot nobody resolves for it any more.
   */
  it('times out an overtaken wait for itself after the newer wait gave up', async () => {
    const service = new InteropMcpService({
      continuableAvailable: () => true,
      agentViews: () => [],
      delegateSettings: () => undefined,
      resolveDelegate: () => { throw new Error('unused') },
      validateLocalCwd: () => {},
      childTurnBusy: () => false,
      canReplaceLocalChildTurn: () => false,
      getAgent: () => undefined,
      resolveOwnedChild: async () => ({ ok: true, targetId: 'child-overtaken' }),
    })
    service.onSubagentStart({ id: 'child-overtaken', parentSessionId: 'root', runId: 'run-1', provider: 'acp-local', local: true })
    const caller = { id: 'root', inbox: { nextStep: [], nextTurn: [], remove: () => true } }
    const flush = () => new Promise(resolve => { setTimeout(resolve, 0) })
    const parsed = (result: { content: Array<{ text: string }> }) => JSON.parse(result.content[0]?.text ?? '{}') as Record<string, unknown>

    const first = service.callTool(caller, 'wait_task', { agent: 'agent-1', timeoutMs: 1_000 }, new AbortController().signal)
    await flush()
    const secondAbort = new AbortController()
    const second = service.callTool(caller, 'wait_task', { agent: 'agent-1', timeoutMs: 30_000 }, secondAbort.signal)
    await flush()
    secondAbort.abort()
    expect(parsed(await second)).toMatchObject({ status: 'timeout_async' })
    expect(service.runStateOf('child-overtaken')).toBe('timed-out-async')

    // The older wait reaches its own 1 s deadline and answers for itself; the
    // run state stays the newer wait's.
    expect(parsed(await first)).toMatchObject({ status: 'timeout_async' })
    expect(service.runStateOf('child-overtaken')).toBe('timed-out-async')
  }, 10_000)

  it('handles cold-restart empty runs cache in InteropMcpService.listTools via listDescendants fallback', async () => {
    const abortCtrl = new AbortController()
    let seenSignal: AbortSignal | undefined
    let descendantRows: Array<{ id: string; kind?: string; mode?: string }> = [
      { id: 'child-1', kind: 'child', mode: 'continuable' },
    ]
    let rejectList = false

    const service = new InteropMcpService({
      continuableAvailable: () => true,
      agentViews: () => [{ id: 'mock', title: 'Mock ACP', command: 'mock', args: [], env: {}, cwd: '/w', allowedCwdRoots: ['/w'] }],
      delegateSettings: () => ({ guidance: 'off', agentDefaults: undefined }),
      resolveDelegate: () => { throw new Error('unused') },
      validateLocalCwd: () => {},
      childTurnBusy: () => false,
      canReplaceLocalChildTurn: () => false,
      getAgent: () => undefined,
      resolveOwnedChild: async () => ({ ok: false, reason: 'unused' }),
      listDescendants: async (_rootId, signal) => {
        seenSignal = signal
        if (rejectList) throw new Error('descendants lookup failed')
        return descendantRows
      },
    })

    // Cold-resumed root with empty `runs` map still retains control tools if continuable children exist.
    const withChild = await service.listTools('mock', 'root-cold', abortCtrl.signal)
    expect(seenSignal).toBe(abortCtrl.signal)
    expect(withChild.map(t => t.name)).toEqual(['wait_task', 'send_message', 'list_agents', 'interrupt_agent'])

    // External or diagnostic-only descendants do not expose interop tools when no other enabled agent exists.
    descendantRows = [
      { id: 'ext-1', kind: 'child', mode: 'external' },
      { id: 'diag-1', kind: 'diagnostic', mode: 'continuable' },
    ]
    expect(await service.listTools('mock', 'root-cold')).toEqual([])

    // Aborted/failing `listDescendants` fails closed without unhandled rejection.
    rejectList = true
    abortCtrl.abort()
    expect(await service.listTools('mock', 'root-cold', abortCtrl.signal)).toEqual([])
  })

  it('serves the production runtime serverInfo under the dsh-acp-subagents wire name', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    registerHarnessCleanup(harness)
    const runtime = await mountInterop(harness, { registerWorker: false })
    const { token } = harness.manager.interopTokens.issue(harness.root.id, 'mock')
    const { url } = await runtime.server.ensureStarted()
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
    })
    expect(response.status).toBe(200)
    const body = await response.json() as { result: { serverInfo: { name: string } } }
    // Literal on purpose: pins the wire name independently of the constant, so a
    // rename must consciously update this assertion (and the docs).
    expect(body.result.serverInfo.name).toBe('dsh-acp-subagents')
  })

  it('prepends the continuable MUST sentence to delegate_task on enhanced and force only', () => {
    const descriptionOf = (guidance: DelegateGuidance): string => {
      const schemas = buildInteropToolSchemas('Target agent.', { guidance })
      const schema = schemas.find(tool => tool.name === 'delegate_task') as { description?: string } | undefined
      return schema?.description ?? ''
    }

    for (const guidance of ['off', 'on'] as const) {
      expect(descriptionOf(guidance)).not.toContain('you MUST use this tool')
    }
    for (const guidance of ['enhanced', 'force'] as const) {
      expect(descriptionOf(guidance).startsWith(`${CONTINUABLE_GUIDANCE_PREFIX} `)).toBe(true)
      expect(descriptionOf(guidance)).toContain('you MUST use this tool')
    }
    // force cannot mask another agent's tools, so it must not silently change
    // the ACP-side wording either: it is the same steering as enhanced.
    expect(descriptionOf('force')).toBe(descriptionOf('enhanced'))
  })

  it('serves the live guidance rung on the production HTTP tools/list surface', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    registerHarnessCleanup(harness)
    await mountInterop(harness)
    const { url, token } = await extractRootInteropCredentials(harness)
    const description = async (): Promise<string> => {
      const tools = await mcpListTools(url, token)
      return tools.find(tool => tool.name === 'delegate_task')?.description ?? ''
    }

    expect(await description()).not.toContain('you MUST use this tool')
    await harness.manager.setDelegateSettings({ guidance: 'enhanced' })
    expect(await description()).toContain('you MUST use this tool')
    await harness.manager.setDelegateSettings({ guidance: 'force' })
    expect(await description()).toContain('you MUST use this tool')
    await harness.manager.setDelegateSettings({ guidance: 'on' })
    expect(await description()).not.toContain('you MUST use this tool')
  }, 60_000)

  it('reads the live guidance rung into tools/list without a restart', async () => {
    let guidance: DelegateGuidance = 'off'
    const service = new InteropMcpService({
      continuableAvailable: () => true,
      agentViews: () => [
        { id: 'mock', title: 'Mock ACP', command: 'mock', args: [], env: {}, cwd: '/w', allowedCwdRoots: ['/w'] },
        { id: 'worker', title: 'Worker ACP', command: 'mock', args: [], env: {}, cwd: '/w', allowedCwdRoots: ['/w'] },
      ],
      delegateSettings: () => ({ guidance, agentDefaults: undefined }),
      resolveDelegate: () => { throw new Error('unused') },
      validateLocalCwd: () => {},
      childTurnBusy: () => false,
      canReplaceLocalChildTurn: () => false,
      getAgent: () => undefined,
      resolveOwnedChild: async () => ({ ok: false, reason: 'unused' }),
    })
    const description = async (): Promise<string> => {
      const tools = await service.listTools('mock', 'root')
      const schema = tools.find(tool => tool.name === 'delegate_task') as { description?: string } | undefined
      return schema?.description ?? ''
    }

    expect(await description()).not.toContain('you MUST use this tool')
    guidance = 'enhanced'
    expect(await description()).toContain('you MUST use this tool')
    guidance = 'force'
    expect(await description()).toContain('you MUST use this tool')
    guidance = 'on'
    expect(await description()).not.toContain('you MUST use this tool')
  })

  it('renders the persisted delegation order and marks the effective default in tools/list', async () => {
    const settings: {
      guidance: 'on'
      agentDefaults?: Record<string, { enabled?: boolean }>
      defaultAgent?: string
      globalDefaultAgent?: string
      agentOrder?: string[]
    } = { guidance: 'on', defaultAgent: 'worker', globalDefaultAgent: 'mock', agentOrder: ['mock', 'worker'] }
    const service = new InteropMcpService({
      continuableAvailable: () => true,
      agentViews: () => [
        { id: 'mock', title: 'Mock ACP', command: 'mock', args: [], env: {}, cwd: '/w', allowedCwdRoots: ['/w'] },
        { id: 'worker', title: 'Worker ACP', command: 'mock', args: [], env: {}, cwd: '/w', allowedCwdRoots: ['/w'] },
      ],
      delegateSettings: () => settings,
      resolveDelegate: () => { throw new Error('unused') },
      validateLocalCwd: () => {},
      childTurnBusy: () => false,
      canReplaceLocalChildTurn: () => false,
      getAgent: () => undefined,
      resolveOwnedChild: async () => ({ ok: false, reason: 'unused' }),
    })
    const agentDescription = async (): Promise<string> => {
      const tools = await service.listTools('caller', 'root')
      const schema = tools.find(tool => tool.name === 'delegate_task') as {
        inputSchema?: { properties?: { agent?: { description?: string } } }
      } | undefined
      return schema?.inputSchema?.properties?.agent?.description ?? ''
    }

    let description = await agentDescription()
    expect(description).toContain('Optional target ACP agent id (defaults to "worker").')
    // Listed order wins over the live views order; only the agent the runtime
    // would really pick carries (default).
    expect(description.indexOf('- mock (Mock ACP):')).toBeLessThan(description.indexOf('- worker (Worker ACP) (default):'))
    expect(description).not.toContain('- mock (Mock ACP) (default):')

    settings.agentOrder = ['worker', 'mock']
    description = await agentDescription()
    expect(description.indexOf('- worker (Worker ACP) (default):')).toBeLessThan(description.indexOf('- mock (Mock ACP):'))

    // Disabling the configured default falls back to the global default, so the
    // marker moves to the agent that will actually run.
    settings.agentDefaults = { worker: { enabled: false } }
    description = await agentDescription()
    expect(description).not.toContain('- worker')
    expect(description).toContain('- mock (Mock ACP) (default):')
  })
})
