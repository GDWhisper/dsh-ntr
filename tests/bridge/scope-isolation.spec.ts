import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  AcpLlmAdapter,
  BridgeManager,
  autoPolicyFor,
  bridgeKey,
  isSingleSessionProtocolAgent,
  localChildRegistry,
  perSessionLaunchArgs,
  perSessionLaunchEnv,
  rememberLocalChild,
  shouldIsolateScope,
  type BridgeTuning,
} from '../../src/bridge.ts'
import { waitForChildExit } from '../../src/bridge/process.ts'
import { type AcpAgentDef, type AcpEvent } from '../../src/protocol.ts'
import { AcpError, EventHub, validateAgentDef } from '../../src/impl.ts'
import { def, hostLoopTurn } from './harness.ts'

describe('Stage 1: orthogonal process isolation & delegated child scopes', () => {
  interface TestHarness {
    manager: BridgeManager
    hub: EventHub
    events: AcpEvent[]
    dir: string
    config: string
    catalog: string
    close: () => Promise<void>
  }

  function makeHarness(defs: AcpAgentDef[], tuning?: BridgeTuning): TestHarness {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-stage1-'))
    const hub = new EventHub()
    const events: AcpEvent[] = []
    hub.subscribe(event => events.push(event))
    const config = join(dir, 'agents.json')
    const catalog = join(dir, 'model-catalog.json')
    const manager = new BridgeManager(defs, hub, 500, config, catalog, false, tuning)
    return {
      manager,
      hub,
      events,
      dir,
      config,
      catalog,
      close: async () => {
        await manager.shutdownAll()
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      },
    }
  }

  function reboot(harness: TestHarness, defs: AcpAgentDef[]): TestHarness {
    const hub = new EventHub()
    const events: AcpEvent[] = []
    hub.subscribe(event => events.push(event))
    const manager = new BridgeManager(defs, hub, 500, harness.config, harness.catalog, false)
    return {
      manager,
      hub,
      events,
      dir: harness.dir,
      config: harness.config,
      catalog: harness.catalog,
      close: async () => {
        await manager.shutdownAll()
        rmSync(harness.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      },
    }
  }

  it('keeps single-session protocol stripping A1-only while separating scope isolation', () => {
    expect(isSingleSessionProtocolAgent('codebuddy')).toBe(true)
    expect(isSingleSessionProtocolAgent('opencode')).toBe(false)

    // `--port` and `SERVER__PORT`/`SERVER__HOST` are stripped ONLY for A1 (`codebuddy`).
    expect(perSessionLaunchArgs(['--acp', '--port', '6156'], 'opencode')).toEqual(['--acp', '--port', '6156'])
    const opencodeEnv = { SERVER__PORT: '6156', SERVER__HOST: '127.0.0.1', KEEP: 'yes' }
    expect(perSessionLaunchEnv(opencodeEnv, 'opencode')).toBe(opencodeEnv)

    const plainDef = { id: 'opencode', command: 'opencode' }
    const delegatingDef = { id: 'opencode', command: 'opencode', allowChatDelegate: true }

    expect(shouldIsolateScope(plainDef, { kind: 'agent' })).toBe(false)
    expect(shouldIsolateScope(plainDef, { kind: 'chat', dshSessionId: 'c1' })).toBe(false)
    expect(shouldIsolateScope(plainDef, { kind: 'probe' })).toBe(false)
    expect(shouldIsolateScope(plainDef, { kind: 'ephemeral', token: 't1' })).toBe(false)
    // Child scope is ALWAYS isolated regardless of allowChatDelegate.
    expect(shouldIsolateScope(plainDef, { kind: 'child', dshSessionId: 'k1' })).toBe(true)
    expect(bridgeKey(plainDef, { kind: 'child', dshSessionId: 'k1' })).toBe('opencode\u0000child:k1')
    expect(bridgeKey(plainDef, { kind: 'chat', dshSessionId: 'c1' })).toBe('opencode')

    // allowChatDelegate isolates chat and probe, leaving agent/ephemeral folded.
    expect(shouldIsolateScope(delegatingDef, { kind: 'chat', dshSessionId: 'c1' })).toBe(true)
    expect(shouldIsolateScope(delegatingDef, { kind: 'probe' })).toBe(true)
    expect(shouldIsolateScope(delegatingDef, { kind: 'agent' })).toBe(false)
    expect(shouldIsolateScope(delegatingDef, { kind: 'ephemeral', token: 't1' })).toBe(false)
    expect(bridgeKey(delegatingDef, { kind: 'chat', dshSessionId: 'c1' })).toBe('opencode\u0000chat:c1')
    expect(bridgeKey(delegatingDef, { kind: 'probe' })).toBe('opencode\u0000probe')
    expect(bridgeKey(delegatingDef, { kind: 'agent' })).toBe('opencode')

    // validateAgentDef validates & only persists allowChatDelegate: true.
    const validatedTrue = validateAgentDef({ ...def, allowChatDelegate: true })
    expect(validatedTrue.allowChatDelegate).toBe(true)
    const validatedFalse = validateAgentDef({ ...def, allowChatDelegate: false })
    expect(validatedFalse.allowChatDelegate).toBeUndefined()
    expect(() => validateAgentDef({ ...def, allowChatDelegate: 'yes' })).toThrow(AcpError)
  })

  it('keys single-session detection on the configured program, so a second instance isolates too', () => {
    // The coexistence case: a second definition of the SAME binary (CodeBuddy's
    // mainland account in its own CODEBUDDY_CONFIG_DIR) under another id must
    // isolate exactly like the first — the binary limits the process, not the id.
    const secondInstance = { id: 'codebuddy-cn', command: 'codebuddy' }
    expect(isSingleSessionProtocolAgent(secondInstance)).toBe(true)
    expect(shouldIsolateScope(secondInstance, { kind: 'chat', dshSessionId: 'c1' })).toBe(true)
    expect(bridgeKey(secondInstance, { kind: 'chat', dshSessionId: 'c1' })).toBe('codebuddy-cn\u0000chat:c1')
    expect(bridgeKey(secondInstance, { kind: 'agent' })).toBe('codebuddy-cn\u0000agent')
    expect(perSessionLaunchArgs(['--acp', '--port', '6156'], secondInstance)).toEqual(['--acp'])
    expect(perSessionLaunchEnv({ SERVER__PORT: 'p', SERVER__HOST: 'h', KEEP: 'ok' }, secondInstance)).toEqual({ KEEP: 'ok' })
    expect(autoPolicyFor('codebuddy-cn', 'codebuddy')).toEqual({ mode: 'auto', windowMs: 0, preferOnce: false })

    // A renamed definition of the same binary: the command is what decides.
    expect(isSingleSessionProtocolAgent({ id: 'my-cbc', command: 'cbc' })).toBe(true)
    // A Windows shim / absolute path resolves to the same program.
    expect(isSingleSessionProtocolAgent({ id: 'x', command: 'C:\\tools\\CodeBuddy.CMD' })).toBe(true)
    // The shipped preset's own id is still enough for an id-only caller.
    expect(isSingleSessionProtocolAgent({ id: 'codebuddy' })).toBe(true)

    // A collision on the id still isolates (the fold is deliberately inclusive):
    // that costs one extra process, never two conversations in one. This is
    // also the test mock's own shape — the single-session protocol is replayed
    // by `node mock-agent.mjs` under the `codebuddy` id.
    expect(isSingleSessionProtocolAgent({ id: 'codebuddy', command: 'node' })).toBe(true)
    // Two different programs that merely look similar are NOT isolated.
    expect(isSingleSessionProtocolAgent({ id: 'qoder-cli', command: 'qodercli' })).toBe(false)
    // Exact match only: a `codebuddy`-prefixed neighbour is not the same binary.
    expect(isSingleSessionProtocolAgent({ id: 'codebuddyx', command: 'codebuddyx' })).toBe(false)
    expect(perSessionLaunchArgs(['--acp', '--port', '6156'], { id: 'qoder-cli', command: 'qodercli' }))
      .toEqual(['--acp', '--port', '6156'])
  })

  it('keeps non-A1 normal chats shared & forkable while isolating delegated children and preserving child scope across restarts', async () => {
    const childId = 'dsh-stage1-child-1'
    localChildRegistry().delete(childId)
    const h = makeHarness([{ ...def, id: 'opencode', title: 'OpenCode', env: { MOCK_FORK: '1' } }])
    try {
      const adapter = new AcpLlmAdapter(h.manager)
      const rootText = await hostLoopTurn(adapter, {
        model: 'opencode',
        sessionId: 'dsh-root-shared',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      })
      expect(rootText.chunks.length).toBeGreaterThan(0)

      // Second normal chat shares the same `{ kind: 'agent' }` process & fork works.
      await hostLoopTurn(adapter, {
        model: 'opencode',
        sessionId: 'dsh-root-shared-2',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello-2' }] }],
      })
      const sharedBridge = h.manager.bridges.get('opencode')
      expect(sharedBridge).toBeDefined()
      expect(sharedBridge?.scope).toEqual({ kind: 'agent' })
      expect(h.manager.bridges.size).toBe(1)

      const forked = await h.manager.adoptForkedSession('dsh-root-shared-fork', 'dsh-root-shared')
      expect(forked.sessionId).toBeDefined()

      // Delegated `acp-local` child runs in its own `{ kind: 'child' }` process.
      rememberLocalChild({
        childId,
        targetAgentId: 'opencode',
        generation: 1,
        workspaceRoot: tmpdir(),
        residency: 'live',
        hasPrompted: false,
        prompting: false,
      })
      await hostLoopTurn(adapter, {
        model: 'opencode',
        sessionId: childId,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'child task' }] }],
      })
      const childKey = 'opencode\u0000child:' + childId
      const childBridge = h.manager.bridges.get(childKey)
      expect(childBridge).toBeDefined()
      expect(childBridge).not.toBe(sharedBridge)
      expect(childBridge?.scope).toEqual({ kind: 'child', dshSessionId: childId })
      const childPid = (childBridge as unknown as { child?: { pid?: number } }).child?.pid
      const sharedPid = (sharedBridge as unknown as { child?: { pid?: number } }).child?.pid
      expect(childPid).toBeTypeOf('number')
      expect(childPid).not.toBe(sharedPid)

      // Reboot over the persisted state & drop runtime localChildRegistry to prove `delegatedChild` restores `{ kind: 'child' }`.
      await h.manager.shutdownAll()
      localChildRegistry().delete(childId)
      const h2 = reboot(h, [{ ...def, id: 'opencode', title: 'OpenCode' }])
      try {
        const parkedChildBridge = h2.manager.bridges.get(childKey)
        expect(parkedChildBridge).toBeDefined()
        expect(parkedChildBridge?.scope).toEqual({ kind: 'child', dshSessionId: childId })
        expect(parkedChildBridge?.releasedList.some(s => s.dshSessionId === childId && s.delegatedChild === true)).toBe(true)

        await h2.manager.resumeChatSession(childId)
        expect(h2.manager.bridges.get(childKey)?.sessionList.some(s => s.dshSessionId === childId)).toBe(true)

        // Closing the child session lets `pruneBridge` reclaim its isolated bridge, while shared slot remains.
        const liveChild = h2.manager.bridges.get(childKey)!.sessionList.find(s => s.dshSessionId === childId)!
        const exitPromise = waitForChildExit((h2.manager.bridges.get(childKey) as unknown as { child: NonNullable<unknown> }).child as never)
        await h2.manager.closeSession(liveChild.sessionId)
        expect(h2.manager.bridges.has(childKey)).toBe(false)
        await exitPromise
        expect(h2.manager.bridges.has('opencode')).toBe(true)
      } finally {
        await h2.close()
      }
    } finally {
      localChildRegistry().delete(childId)
      await h.close()
    }
  })

  it('isolates chat & probe processes and disables fork when allowChatDelegate is enabled', async () => {
    const h = makeHarness([{ ...def, id: 'opencode', title: 'OpenCode', allowChatDelegate: true }])
    try {
      const adapter = new AcpLlmAdapter(h.manager)
      await hostLoopTurn(adapter, {
        model: 'opencode',
        sessionId: 'dsh-delegate-c1',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'chat-1' }] }],
      })
      await hostLoopTurn(adapter, {
        model: 'opencode',
        sessionId: 'dsh-delegate-c2',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'chat-2' }] }],
      })

      const b1 = h.manager.bridges.get('opencode\u0000chat:dsh-delegate-c1')
      const b2 = h.manager.bridges.get('opencode\u0000chat:dsh-delegate-c2')
      expect(b1).toBeDefined()
      expect(b2).toBeDefined()
      expect(b1).not.toBe(b2)
      expect(b1?.scope).toEqual({ kind: 'chat', dshSessionId: 'dsh-delegate-c1' })
      expect(b2?.scope).toEqual({ kind: 'chat', dshSessionId: 'dsh-delegate-c2' })

      const pid1 = (b1 as unknown as { child?: { pid?: number } }).child?.pid
      const pid2 = (b2 as unknown as { child?: { pid?: number } }).child?.pid
      expect(pid1).toBeTypeOf('number')
      expect(pid2).toBeTypeOf('number')
      expect(pid1).not.toBe(pid2)
      expect(autoPolicyFor('opencode')).toEqual({ mode: 'auto', windowMs: 0, preferOnce: true })

      // Fork is hard-disabled on allowChatDelegate chats.
      await expect(h.manager.adoptForkedSession('dsh-delegate-c1-fork', 'dsh-delegate-c1'))
        .rejects.toMatchObject({ code: 'fork_unsupported' })
      const rows = h.manager.chatSessions('dsh-delegate-c1')
      expect(rows[0]?.fork).toEqual({ supported: false, reason: 'unsupported' })

      // Idle release parks c1 without pruning its isolated holder, then the next turn resumes it cleanly on the same isolated scope.
      const releaseReport = h.manager.releaseIdleProcesses('opencode')
      expect(releaseReport.released.some(entry => entry.agentId === 'opencode')).toBe(true)
      expect(h.manager.bridges.get('opencode\u0000chat:dsh-delegate-c1')?.releasedList).toHaveLength(1)
      await hostLoopTurn(adapter, {
        model: 'opencode',
        sessionId: 'dsh-delegate-c1',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'chat-1 after idle release' }] }],
      })
      expect(h.manager.bridges.get('opencode\u0000chat:dsh-delegate-c1')?.sessionList).toHaveLength(1)

      // Probe runs in its own `\u0000probe` bridge and is pruned after probing.
      await h.manager.probeAgentModels('opencode')
      expect(h.manager.bridges.has('opencode\u0000probe')).toBe(false)

      // `/acp` RPC startSession stays on the shared `{ kind: 'agent' }` slot.
      const rpcStarted = await h.manager.startSession('opencode', tmpdir())
      expect(rpcStarted.sessionId).toBeDefined()
      expect(h.manager.bridges.get('opencode')?.scope).toEqual({ kind: 'agent' })

      // Closing c1 prunes its isolated chat bridge while c2 keeps running.
      const s1 = b1!.sessionList[0]!
      await h.manager.closeSession(s1.sessionId)
      expect(h.manager.bridges.has('opencode\u0000chat:dsh-delegate-c1')).toBe(false)
      expect(h.manager.bridges.has('opencode\u0000chat:dsh-delegate-c2')).toBe(true)
    } finally {
      await h.close()
    }
  })

  it('reads liveForkCapability across isolated child bridges when the shared slot is absent', async () => {
    const childId = 'dsh-stage1-fork-scan-child'
    localChildRegistry().delete(childId)
    const h = makeHarness([{ ...def, id: 'opencode', title: 'OpenCode', env: { MOCK_FORK: '1' } }])
    try {
      rememberLocalChild({
        childId,
        targetAgentId: 'opencode',
        generation: 1,
        workspaceRoot: tmpdir(),
        residency: 'live',
        hasPrompted: false,
        prompting: false,
      })
      const adapter = new AcpLlmAdapter(h.manager)
      await hostLoopTurn(adapter, {
        model: 'opencode',
        sessionId: childId,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'child fork check' }] }],
      })
      expect(h.manager.bridges.has('opencode')).toBe(false)
      expect(h.manager.bridges.has(`opencode\u0000child:${childId}`)).toBe(true)
      // `child` bridge's `initResult` carries sessionCapabilities.fork even though bare `bridges.get('opencode')` is empty.
      expect(h.manager.catalog.canForkNow('opencode')).toBe(true)
      // Delegated children themselves never advertise fork and reject adoptForkedSession.
      expect(h.manager.chatSessions(childId)[0]?.fork).toEqual({ supported: false, reason: 'unsupported' })
      await expect(h.manager.adoptForkedSession('dsh-stage1-fork-child-refused', childId))
        .rejects.toMatchObject({ code: 'fork_unsupported' })

      // Release-idle keeps the parked `{ kind: 'child' }` bridge alive until resume or close.
      h.manager.releaseIdleProcesses('opencode')
      expect(h.manager.bridges.get(`opencode\u0000child:${childId}`)?.releasedList).toHaveLength(1)
      await hostLoopTurn(adapter, {
        model: 'opencode',
        sessionId: childId,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'child after idle release' }] }],
      })
      expect(h.manager.bridges.get(`opencode\u0000child:${childId}`)?.sessionList).toHaveLength(1)
    } finally {
      localChildRegistry().delete(childId)
      await h.close()
    }
  })
})
