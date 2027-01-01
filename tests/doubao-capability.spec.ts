/**
 * Doubao CLI guardrails (measured on `doubao acp serve` 2.39.1): Doubao fails
 * `session/new` on ANY non-empty `mcpServers` array, so every code path that
 * could hand it one is closed by the program-level predicate
 * (`configuredProgramKey(def.command) === 'doubao'`), never by agent id.
 *
 * Covered here:
 *  - `sanitizeDoubaoAgentDef` / `validateAgentDef` strip MCP + opt-ins;
 *  - `resolveSessionMcp` always returns `[]` for a Doubao command;
 *  - `prepareRootInteropMcp` never mints a loopback interop target for Doubao;
 *  - `shouldIsolateScope` keeps Doubao sessions on the shared slot;
 *  - `agent/set-skills-mcp` / `agent/set-shared-mcp` / `agent/set-chat-delegate`
 *    refuse to turn the capability ON (code `unsupported`);
 *  - `agent/save` persists a sanitized Doubao definition;
 *  - assistant override + task dispatch reject Doubao;
 *  - advisor tool-mode (on-demand) is locked off for Doubao.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BridgeManager, mergeSessionMcpContext, shouldIsolateScope, bridgeKey } from '../src/bridge.ts'
import { resolveSessionMcp } from '../src/bridge/mcp.ts'
import { prepareRootInteropMcp } from '../src/bridge/mcp.ts'
import { InteropTokenStore, createInteropBridgeSeam, AcpAdvisorService } from '../src/bridge.ts'
import { EventHub, dispatchRpc } from '../src/impl.ts'
import { validateAgentDef } from '../src/impl/validate.ts'
import { AssistantService } from '../src/bridge/assistant-service.ts'
import { AssistantBindingStore } from '../src/bridge/assistant-store.ts'
import {
  DOUBAO_CAPABILITY_COPY,
  DOUBAO_CAPABILITY_ERROR_CODE,
  isDoubaoCommand,
  isDoubaoProgramCommand,
  sanitizeDoubaoAgentDef,
  doubaoToolAdvisorBlocked,
  DEFAULT_ADVISOR_SETTINGS,
  DEFAULT_ASSISTANT_SETTINGS,
} from '../src/protocol.ts'
import type { AcpAgentDef, AcpEvent, AcpMcpServerDef, DetectedAgentInfo } from '../src/protocol.ts'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-doubao-'))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

const DOUBAO: AcpAgentDef = {
  id: 'doubao',
  title: 'Doubao CLI',
  command: 'doubao',
  args: ['acp', 'serve'],
  env: {},
  cwd: tmpdir(),
  allowedCwdRoots: [tmpdir()],
}

const PRIVATE_SERVER: AcpMcpServerDef = { name: 'private-one', transport: 'stdio', command: '/bin/private' }
const SHARED_SERVER: AcpMcpServerDef = { name: 'shared-one', transport: 'http', url: 'https://shared.example/mcp' }
const HOST_SERVER: AcpMcpServerDef = { name: 'host-one', transport: 'stdio', command: '/bin/host' }

function boot(defs: AcpAgentDef[]): { manager: BridgeManager; events: AcpEvent[]; statePath: string } {
  const root = makeTempDir()
  const hub = new EventHub()
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  const statePath = join(root, 'agents.json')
  const manager = new BridgeManager(defs, hub, 500, statePath, join(root, 'catalog.json'), false)
  return { manager, events, statePath }
}

describe('the Doubao program predicate', () => {
  it('keys on the program, not on the agent id', () => {
    expect(isDoubaoProgramCommand('doubao')).toBe(true)
    expect(isDoubaoProgramCommand('C:\\Tools\\doubao.EXE')).toBe(true)
    expect(isDoubaoProgramCommand('doubao.cmd')).toBe(true)
    expect(isDoubaoProgramCommand('codebuddy')).toBe(false)
    expect(isDoubaoProgramCommand('')).toBe(false)
    expect(isDoubaoCommand({ command: 'doubao' })).toBe(true)
    expect(isDoubaoCommand({ command: 'doubao', id: 'renamed-by-user' } as AcpAgentDef)).toBe(true)
    // A custom id named doubao running another binary is NOT Doubao.
    expect(isDoubaoCommand({ id: 'doubao', command: 'my-fake-cli' } as AcpAgentDef)).toBe(false)
  })

  it('locks only the on-demand (tool) advisor mode, never proactive', () => {
    expect(doubaoToolAdvisorBlocked('tool', 'doubao')).toBe(true)
    expect(doubaoToolAdvisorBlocked('proactive', 'doubao')).toBe(false)
    expect(doubaoToolAdvisorBlocked('tool', 'codebuddy')).toBe(false)
  })
})

describe('validateAgentDef / sanitizeDoubaoAgentDef', () => {
  it('strips MCP servers and MCP opt-ins from a Doubao definition', () => {
    const validated = validateAgentDef({
      ...DOUBAO,
      mcpServers: [PRIVATE_SERVER],
      allowChatDelegate: true,
      skillsMcpEnabled: true,
      sharedMcpEnabled: true,
    })
    expect('mcpServers' in validated).toBe(false)
    expect('allowChatDelegate' in validated).toBe(false)
    expect(validated.skillsMcpEnabled).toBe(false)
    expect(validated.sharedMcpEnabled).toBe(false)
  })

  it('matches by program even when the agent id was renamed or is custom', () => {
    const validated = validateAgentDef({ ...DOUBAO, id: 'my-own-name', command: '/opt/doubao', mcpServers: [PRIVATE_SERVER] })
    expect('mcpServers' in validated).toBe(false)
  })

  it('leaves other agents untouched (same object identity)', () => {
    const other: AcpAgentDef = {
      ...DOUBAO,
      id: 'other',
      command: 'codebuddy',
      args: ['--acp'],
      mcpServers: [PRIVATE_SERVER],
      skillsMcpEnabled: false,
    }
    expect(sanitizeDoubaoAgentDef(other)).toBe(other)
    const validated = validateAgentDef(other)
    expect(validated.mcpServers).toEqual([PRIVATE_SERVER])
  })
})

describe('resolveSessionMcp for Doubao', () => {
  it('always returns [] — private, shared, host-synced, dsh-skills and interop all dropped', () => {
    const list = resolveSessionMcp(
      { command: 'doubao', mcpServers: [PRIVATE_SERVER], skillsMcpEnabled: true, sharedMcpEnabled: true },
      { skills: true, shared: [SHARED_SERVER], host: [HOST_SERVER], interop: { url: 'http://127.0.0.1:1/mcp', token: 't', httpSupported: true } },
    )
    expect(list).toEqual([])
  })

  it('still resolves the normal merged list for other agents', () => {
    const list = resolveSessionMcp(
      { command: 'codebuddy', mcpServers: [PRIVATE_SERVER], skillsMcpEnabled: true, sharedMcpEnabled: true },
      { skills: true, shared: [SHARED_SERVER], host: [HOST_SERVER] },
    )
    expect(list.map(s => s.name)).toEqual(['private-one', 'shared-one', 'host-one', 'dsh-skills'])
  })
})

describe('prepareRootInteropMcp for Doubao', () => {
  it('never issues a token or target for a Doubao command (chat or assistant)', async () => {
    const tokens = new InteropTokenStore()
    const seam = createInteropBridgeSeam(tokens, () => async () => 'http://127.0.0.1:9999/mcp', () => true)
    const chat = { kind: 'chat' as const, dshSessionId: 's1' }
    expect(await prepareRootInteropMcp({ id: 'doubao', command: 'doubao', allowChatDelegate: true }, chat, undefined, seam, 's1', false)).toEqual({})
    expect(await prepareRootInteropMcp({ id: 'doubao', command: 'C:\\bin\\doubao.exe', allowChatDelegate: true }, chat, undefined, seam, 's1', false)).toEqual({})
    expect(await prepareRootInteropMcp({ id: 'doubao', command: 'doubao' }, { kind: 'assistant' }, undefined, seam, undefined, false)).toEqual({})
    expect(tokens.activeCount).toBe(0)
    // Control: the same call for another program does issue a token.
    const other = await prepareRootInteropMcp({ id: 'mock', command: 'mock', allowChatDelegate: true }, chat, undefined, seam, 's1', false)
    expect(other.target?.url).toBe('http://127.0.0.1:9999/mcp')
    expect(tokens.activeCount).toBe(1)
  })
})

describe('scope isolation for Doubao', () => {
  const def = { id: 'doubao', command: 'doubao', allowChatDelegate: true }
  it('stays on the shared slot even when advisor/delegate would isolate another agent', () => {
    expect(shouldIsolateScope(def, { kind: 'chat', dshSessionId: 's1' })).toBe(false)
    expect(shouldIsolateScope(def, { kind: 'probe' }, { advisorTool: true })).toBe(false)
    expect(bridgeKey(def, { kind: 'chat', dshSessionId: 's1' }, { advisorTool: true })).toBe('doubao')
    const other = { id: 'mock', command: 'mock', allowChatDelegate: true }
    expect(shouldIsolateScope(other, { kind: 'chat', dshSessionId: 's1' })).toBe(true)
  })
})

describe('lightweight admin RPCs refuse to enable MCP capabilities on Doubao', () => {
  it('set-skills-mcp / set-shared-mcp / set-chat-delegate refuse true with `unsupported`', async () => {
    const { manager } = boot([DOUBAO, { ...DOUBAO, id: 'other', command: 'codebuddy', args: ['--acp'] }])
    try {
      for (const endpoint of ['agent/set-skills-mcp', 'agent/set-shared-mcp', 'agent/set-chat-delegate']) {
        const payloadKey = endpoint === 'agent/set-skills-mcp'
          ? 'skillsMcpEnabled'
          : endpoint === 'agent/set-shared-mcp' ? 'sharedMcpEnabled' : 'allowChatDelegate'
        const res = await dispatchRpc(manager, endpoint, { agentId: 'doubao', [payloadKey]: true })
        expect(res).toMatchObject({ ok: false, error: { code: DOUBAO_CAPABILITY_ERROR_CODE } })
      }
      // Refusals
      const skills = await dispatchRpc(manager, 'agent/set-skills-mcp', { agentId: 'doubao', skillsMcpEnabled: false })
      expect(skills).toMatchObject({ ok: true })
      // Other agents are still allowed.
      const other = await dispatchRpc(manager, 'agent/set-skills-mcp', { agentId: 'other', skillsMcpEnabled: true })
      expect(other).toMatchObject({ ok: true })
      expect(DOUBAO_CAPABILITY_COPY.skillsMcp.en.length).toBeGreaterThan(20)
    } finally {
      await manager.shutdownAll()
    }
  })
})

describe('agent/save for Doubao', () => {
  it('persists a sanitized definition and broadcasts it without MCP fields', async () => {
    const { manager, statePath } = boot([])
    try {
      const res = await dispatchRpc(manager, 'agent/save', {
        ...DOUBAO,
        id: 'doubao',
        saveMode: 'direct',
        mcpServers: [PRIVATE_SERVER],
        allowChatDelegate: true,
        skillsMcpEnabled: true,
        sharedMcpEnabled: true,
      })
      expect(res).toMatchObject({ ok: true })
      const stored = JSON.parse(require('node:fs').readFileSync(statePath, 'utf-8')) as { agents: AcpAgentDef[] }
      const row = stored.agents.find(agent => agent.id === 'doubao')
      expect(row).toBeDefined()
      expect(row?.mcpServers).toBeUndefined()
      expect(row?.allowChatDelegate).toBeUndefined()
      expect(row?.skillsMcpEnabled).toBe(false)
      expect(row?.sharedMcpEnabled).toBe(false)
    } finally {
      await manager.shutdownAll()
    }
  })
})

describe('assistant guards', () => {
  it('refuses a Doubao agent as the assistant dedicated agent and falls back cleanly', async () => {
    const dir = makeTempDir()
    const bindingStore = new AssistantBindingStore(join(dir, 'assistant-bindings.json'))
    const settings = { ...DEFAULT_ASSISTANT_SETTINGS, channel: 'acp' as const, overrideAgentId: 'doubao' }
    const port = {
      defOf: (id: string) => (id === 'doubao' ? { id, command: 'doubao' } : id === 'a1' ? { id, command: 'a1-cli' } : undefined),
      resolvedDefaultAgent: () => 'doubao',
      startSession: vi.fn(async (_agentId: string, cwd: string) => ({ sessionId: 'h1', cwd })),
      acpSessionId: () => 'acp-h1',
      sessionOptions: () => ({}),
      setConfigOption: vi.fn(async () => {}),
      prompt: vi.fn(async () => ({ turnId: 't1' })),
      cancel: vi.fn(async () => {}),
      closeSession: vi.fn(async () => {}),
    }
    const svc = new AssistantService({
      port,
      bindingStore,
      getSettings: () => settings,
      workspaceDir: () => join(dir, 'assistant'),
    })
    const res = await svc.sendPrompt('hi')
    expect(res).toMatchObject({ ok: false, error: 'agent_unsupported' })
    expect(String((res as { message?: string }).message)).toContain(DOUBAO_CAPABILITY_COPY.assistantOverride.en)
    expect(port.startSession).not.toHaveBeenCalled()
    // Fallback default being Doubao is likewise refused (not silently swapped).
    settings.overrideAgentId = undefined
    const fallback = await svc.sendPrompt('hi')
    expect(fallback).toMatchObject({ ok: false, error: 'agent_unsupported' })
    expect(port.startSession).not.toHaveBeenCalled()
  })
})

describe('advisor on-demand lock for Doubao conversations', () => {
  it('sessionState marks onDemandLocked and the switch is forced off in tool mode only', async () => {
    const session = { id: 's-doubao', header: { agentPreset: 'acp' } }
    const settings = { ...DEFAULT_ADVISOR_SETTINGS, mode: 'tool' as const, enabled: true, showNativeControl: true, nativeDefaultEnabled: true, channel: 'native' as const, model: { provider: 'p', model: 'm' } }
    const service = new AcpAdvisorService({
      hub: new EventHub(),
      settings: () => settings,
      getLlm: () => undefined,
      onEvent: () => undefined,
      sessions: () => ({ get: () => session }),
      sessionCommand: () => 'doubao',
      record: { read: async () => ({ enabled: true }), append: async () => true },
    })
    const state = await service.sessionState('s-doubao')
    expect(state).toMatchObject({ eligible: true, onDemandLocked: true, enabled: false })
    expect(await service.toolEligible(session, 'ntr')).toBe(false)
    expect(service.sessionToolActive('s-doubao')).toBe(false)
    expect(service.sessionToolAvailable('s-doubao')).toBe(false)
    // Write refusal: turning it on in tool mode fails with `unsupported`.
    await expect(service.setSession('s-doubao', true)).rejects.toMatchObject({ code: DOUBAO_CAPABILITY_ERROR_CODE })
    // Automatic review mode: not locked; the Doubao advisor review still works.
    settings.mode = 'proactive'
    const proactive = await service.sessionState('s-doubao')
    expect(proactive).toMatchObject({ enabled: true })
    expect(proactive?.onDemandLocked).toBeUndefined()
    service.dispose()
  })

  it('does not lock a DSH-native conversation whose fallback agent is Doubao', async () => {
    // The host sessionCommand fallback can name the default/last-used ACP agent;
    // for a native (non-NTR) conversation that must never engage the lock.
    const session = { id: 's-native', header: {} }
    const settings = { ...DEFAULT_ADVISOR_SETTINGS, mode: 'tool' as const, enabled: true, showNativeControl: true, nativeDefaultEnabled: true, channel: 'native' as const, model: { provider: 'p', model: 'm' } }
    const service = new AcpAdvisorService({
      hub: new EventHub(),
      settings: () => settings,
      getLlm: () => undefined,
      onEvent: () => undefined,
      sessions: () => ({ get: () => session }),
      sessionCommand: () => 'doubao',
      record: { read: async () => ({ enabled: true }), append: async () => true },
    })
    const state = await service.sessionState('s-native')
    expect(state?.onDemandLocked).toBeUndefined()
    expect(state?.enabled).toBe(true)
    await expect(service.setSession('s-native', true)).resolves.toBeDefined()
    service.dispose()
  })

  it('leaves non-Doubao conversations unlocked', async () => {
    const session = { id: 's-other', header: { agentPreset: 'acp' } }
    const settings = { ...DEFAULT_ADVISOR_SETTINGS, mode: 'tool' as const, enabled: true, showNativeControl: true, nativeDefaultEnabled: true, channel: 'native' as const, model: { provider: 'p', model: 'm' } }
    const service = new AcpAdvisorService({
      hub: new EventHub(),
      settings: () => settings,
      getLlm: () => undefined,
      onEvent: () => undefined,
      sessions: () => ({ get: () => session }),
      sessionCommand: () => 'codebuddy',
      record: { read: async () => ({ enabled: true }), append: async () => true },
    })
    const state = await service.sessionState('s-other')
    expect(state?.onDemandLocked).toBeUndefined()
    expect(state?.enabled).toBe(true)
    expect(service.sessionToolActive('s-other')).toBe(true)
    service.dispose()
  })
})

describe('AdvisorReviewingRelay', () => {
  it('does not broadcast active:false frames when no review was ever shown', async () => {
    const { AdvisorReviewingRelay } = await import('../src/bridge/advisor-reviewing.ts')
    const events: AcpEvent[] = []
    const relay = new AdvisorReviewingRelay({ broadcast: event => { events.push(event) } }, () => 123)
    relay.sync([])
    expect(events).toEqual([])
    relay.reset()
    expect(events).toEqual([])
    const entry = { reviewId: 'r1', startedAt: 50, phase: 'mid' as const, trigger: 'step-cadence' as const }
    relay.sync([entry])
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'advisor/reviewing', active: true })
    relay.sync([])
    expect(events).toHaveLength(2)
    expect(events[1]).toMatchObject({ type: 'advisor/reviewing', active: false })
    relay.sync([])
    expect(events).toHaveLength(2)
  })
})
