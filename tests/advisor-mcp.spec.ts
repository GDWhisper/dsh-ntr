/**
 * NTR on-demand advisor through the built-in loopback MCP server: process
 * isolation flag, token issuance, access gate, tool listing and the neutral
 * consultation result. No real subprocess is needed here.
 */
import { describe, expect, it } from 'vitest'
import {
  AcpAdvisorService,
  InteropMcpAccessGate,
  InteropMcpService,
  InteropTokenStore,
  bridgeKey,
  createInteropBridgeSeam,
  shouldIsolateScope,
} from '../src/bridge.ts'
import type { InteropCallerAgentLike, InteropMcpServiceHost } from '../src/bridge.ts'
import { prepareRootInteropMcp } from '../src/bridge/mcp.ts'
import { buildInteropToolSchemas, isAdvisorMcpToolVisible } from '../src/bridge/interop-mcp-runtime.ts'
import { advisorToolFailureText, EventHub } from '../src/impl.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'

describe('advisor MCP scope and credentials', () => {
  const def = { id: 'mock', command: 'mock', allowChatDelegate: undefined }
  const chat = { kind: 'chat' as const, dshSessionId: 's1' }

  it('isolates chat and probe processes only while the advisor tool is active', () => {
    expect(shouldIsolateScope(def, chat)).toBe(false)
    expect(shouldIsolateScope(def, chat, { advisorTool: true })).toBe(true)
    expect(shouldIsolateScope(def, { kind: 'probe' }, { advisorTool: true })).toBe(true)
    expect(shouldIsolateScope(def, { kind: 'agent' }, { advisorTool: true })).toBe(false)
    expect(bridgeKey(def, chat, { advisorTool: true })).toBe('mock\u0000chat:s1')
    expect(bridgeKey(def, chat, { advisorTool: false })).toBe('mock')
  })

  it('waits for an in-flight route write before preparing a new connection', async () => {
    const session = { id: 'pending', header: { agentPreset: 'acp' } }
    let persist: ((saved: boolean) => void) | undefined
    const service = new AcpAdvisorService({
      hub: new EventHub(), settings: () => ({ ...DEFAULT_ADVISOR_SETTINGS }), getLlm: () => undefined,
      onEvent: () => undefined, sessions: () => ({ get: () => session }),
      record: { read: async () => undefined, append: async () => new Promise<boolean>(resolve => { persist = resolve }) },
    })
    const writing = service.setSession('pending', true, { channel: 'native', model: { provider: 'p', model: 'm' } })
    await expect.poll(() => persist !== undefined).toBe(true)
    let prepared = false
    const preparing = service.prepareSession('pending').then(() => { prepared = true })
    await Promise.resolve()
    expect(prepared).toBe(false)
    expect(service.sessionToolActive('pending')).toBe(false)
    persist!(true)
    await Promise.all([writing, preparing])
    expect(prepared).toBe(true)
    expect(service.sessionToolActive('pending')).toBe(true)
    service.dispose()
  })

  it('uses a configured conversation route without activating plain chats', async () => {
    const configured = { id: 'configured', header: { agentPreset: 'acp' } }
    const plain = { id: 'plain', header: { agentPreset: 'acp' } }
    const native = { id: 'native', header: { agentPreset: 'standard' } }
    const sessions = new Map([['configured', configured], ['plain', plain], ['native', native]])
    const settings = { ...DEFAULT_ADVISOR_SETTINGS }
    const service = new AcpAdvisorService({
      hub: new EventHub(), settings: () => settings, getLlm: () => undefined,
      onEvent: () => undefined, sessions: () => ({ get: id => sessions.get(String(id)) }),
      record: {
        read: async session => session === configured ? { enabled: false, route: { channel: 'native', model: { provider: 'p', model: 'm' } } } : undefined,
        append: async () => true,
      },
    })
    expect(service.sessionToolActive('configured')).toBe(false)
    await service.sessionState('configured')
    expect(service.sessionToolActive('configured')).toBe(true)
    expect(await service.toolEligible(configured, 'ntr')).toBe(false)
    await service.sessionState('plain')
    expect(service.sessionToolActive('plain')).toBe(false)
    expect(service.sessionToolActive('native')).toBe(false)
    expect(service.sessionToolActive('missing')).toBe(false)
    const tokens = new InteropTokenStore()
    const issued = tokens.issue('configured', 'mock')
    const access = new InteropMcpAccessGate({
      tokens, defOf: () => ({ id: 'mock' }), getAgent: () => undefined,
      advisorActive: binding => service.sessionToolAvailable(binding.callerDshSessionId),
    })
    expect(access.authenticateToken(issued.token)).toBe(true)
    await service.setSession('configured', undefined, { channel: 'native' })
    expect(service.sessionToolActive('configured')).toBe(false)
    expect(service.sessionToolAvailable('configured')).toBe(true)
    expect(access.authenticateToken(issued.token)).toBe(true)
    settings.enabled = false
    expect(service.sessionToolActive('configured')).toBe(false)
    expect(access.authenticateToken(issued.token)).toBe(false)
    service.dispose()
  })

  it('issues a scoped token for an advisor-only root chat and nothing else', async () => {
    const tokens = new InteropTokenStore()
    const seam = createInteropBridgeSeam(tokens, () => async () => 'http://127.0.0.1:9999/mcp', () => true)
    const result = await prepareRootInteropMcp({ id: 'mock' }, chat, undefined, seam, 's1', false)
    expect(result.target?.url).toBe('http://127.0.0.1:9999/mcp')
    expect(tokens.activeCount).toBe(1)
    expect(await prepareRootInteropMcp({ id: 'mock' }, { kind: 'agent' }, undefined, seam, 's2', false)).toEqual({})
    expect(await prepareRootInteropMcp({ id: 'mock' }, chat, undefined, seam, 's1', true)).toEqual({})
    const off = createInteropBridgeSeam(tokens, () => async () => 'http://127.0.0.1:9999/mcp', () => false)
    expect(await prepareRootInteropMcp({ id: 'mock' }, { kind: 'chat', dshSessionId: 's3' }, undefined, off, 's3', false)).toEqual({})
    expect(tokens.activeCount).toBe(1)
  })

  it('accepts an advisor-only token at the gate and keeps delegate tools gated by allowChatDelegate', () => {
    const tokens = new InteropTokenStore()
    const { token } = tokens.issue('root-1', 'mock')
    let advisor = true
    const agent = { id: 'root-1', session: { id: 'root-1', header: { origin: 'user', agentPreset: 'acp' } } }
    const gate = new InteropMcpAccessGate({
      tokens,
      defOf: agentId => (agentId === 'mock' ? { id: 'mock' } : undefined),
      getAgent: id => (id === 'root-1' ? agent : undefined),
      advisorActive: () => advisor,
      isRootAgent: () => true,
    })
    expect(gate.authenticateToken(token)).toBe(true)
    expect(gate.authorizeCaller(token, true)).toMatchObject({ ok: true })
    expect(gate.authorizeCall(token, true)).toMatchObject({ ok: false, code: 'delegate_disabled' })
    advisor = false
    expect(gate.authenticateToken(token)).toBe(false)
  })
})

describe('advisor MCP tool schema and service', () => {
  function host(overrides: Partial<InteropMcpServiceHost> = {}): InteropMcpServiceHost {
    return {
      continuableAvailable: () => false,
      agentViews: () => [],
      delegateSettings: () => undefined,
      resolveDelegate: () => { throw new Error('unused') },
      validateLocalCwd: () => {},
      childTurnBusy: () => false,
      canReplaceLocalChildTurn: () => false,
      getAgent: () => undefined,
      resolveOwnedChild: async () => ({ ok: false, reason: 'unused' }),
      delegateAvailable: () => false,
      advisorAvailable: async sessionId => sessionId === 's1',
      advisorConsult: async () => 'Requirements: check.\nRisks: none.',
      ...overrides,
    }
  }
  const caller = { id: 's1', session: { id: 's1' } } as unknown as InteropCallerAgentLike
  const signal = new AbortController().signal

  it('builds a zero-parameter advisor schema that carries the call guidance', () => {
    const schemas = buildInteropToolSchemas('', { includeDelegate: false, includeControl: false, includeAdvisor: true })
    expect(schemas.map(row => row.name)).toEqual(['advisor'])
    expect(schemas[0].inputSchema).toEqual({ type: 'object', properties: {} })
    expect(String(schemas[0].description)).toContain('Call advisor BEFORE substantive work')
    expect(String(schemas[0].description)).toContain('entire conversation is forwarded automatically')
  })

  it('lists only live advisor tools and returns consultation text without an error flag', async () => {
    const service = new InteropMcpService(host())
    expect((await service.listTools('mock', 's1')).map(row => row.name)).toEqual(['advisor'])
    expect(await service.listTools('mock', 's2')).toEqual([])
    expect(await service.callTool(caller, 'advisor', {}, signal, 'mock')).toEqual({
      content: [{ type: 'text', text: 'Requirements: check.\nRisks: none.' }],
    })
    await expect(service.callTool(caller, 'delegate_task', { task: 'x' }, signal, 'mock')).resolves.toMatchObject({
      isError: true,
    })
  })

  it('exposes the MCP advisor tool only when the conversation switch and global prerequisites are all on', async () => {
    const base = { ntr: true as const, mode: 'tool' as const, masterEnabled: true, configured: true, enabled: true }
    expect(isAdvisorMcpToolVisible(base)).toBe(true)
    expect(isAdvisorMcpToolVisible(undefined)).toBe(false)
    expect(isAdvisorMcpToolVisible({ ...base, enabled: false })).toBe(false)
    expect(isAdvisorMcpToolVisible({ ...base, ntr: undefined })).toBe(false)
    expect(isAdvisorMcpToolVisible({ ...base, mode: 'proactive' })).toBe(false)
    expect(isAdvisorMcpToolVisible({ ...base, masterEnabled: false })).toBe(false)
    expect(isAdvisorMcpToolVisible({ ...base, configured: false })).toBe(false)

    // Wire `AcpAdvisorService.sessionState` -> `isAdvisorMcpToolVisible` -> `InteropMcpService.listTools`
    // covering `nativeDefaultEnabled` false/true, explicit overrides, and a
    // session-only route override with an unconfigured global model.
    const defaultUnset = { id: 'default-unset', header: { agentPreset: 'acp' } }
    const explicitOn = { id: 'explicit-on', header: { agentPreset: 'acp' } }
    const explicitOff = { id: 'explicit-off', header: { agentPreset: 'acp' } }
    const sessionRouteOnly = { id: 'session-route-only', header: { agentPreset: 'acp' } }
    const sessions = new Map([
      ['default-unset', defaultUnset],
      ['explicit-on', explicitOn],
      ['explicit-off', explicitOff],
      ['session-route-only', sessionRouteOnly],
    ])
    let settings = {
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      showNativeControl: true,
      mode: 'tool' as const,
      nativeDefaultEnabled: false,
      channel: 'native' as const,
      model: { provider: 'p', model: 'm' } as { provider: string; model: string } | undefined,
    }
    const advisor = new AcpAdvisorService({
      hub: new EventHub(),
      settings: () => settings,
      getLlm: () => undefined,
      onEvent: () => undefined,
      sessions: () => ({ get: id => sessions.get(String(id)) }),
      record: {
        read: async session => {
          if (session === explicitOn) return { enabled: true }
          if (session === explicitOff) return { enabled: false }
          if (session === sessionRouteOnly) return { enabled: true, route: { channel: 'native', model: { provider: 'p', model: 'm' } } }
          return undefined
        },
        append: async () => true,
      },
    })
    const service = new InteropMcpService(host({
      advisorAvailable: async sessionId => isAdvisorMcpToolVisible(await advisor.sessionState(sessionId)),
    }))
    try {
      expect(await service.listTools('mock', 'default-unset')).toEqual([])
      expect(await service.listTools('mock', 'explicit-off')).toEqual([])
      expect((await service.listTools('mock', 'explicit-on')).map(row => row.name)).toEqual(['advisor'])

      settings = { ...settings, nativeDefaultEnabled: true, model: undefined }
      expect(await service.listTools('mock', 'default-unset')).toEqual([])
      expect((await service.listTools('mock', 'session-route-only')).map(row => row.name)).toEqual(['advisor'])

      settings = { ...settings, nativeDefaultEnabled: true, model: { provider: 'p', model: 'm' } }
      expect((await service.listTools('mock', 'default-unset')).map(row => row.name)).toEqual(['advisor'])
      expect(await service.listTools('mock', 'explicit-off')).toEqual([])
      expect(isAdvisorMcpToolVisible({ ntr: true, mode: 'tool', masterEnabled: true, visible: false, configured: true, enabled: true })).toBe(false)
    } finally {
      advisor.dispose()
    }
  })

  it('folds a throwing or missing advisor consultation into the neutral text', async () => {
    const throwing = new InteropMcpService(host({ advisorConsult: async () => { throw new Error('boom') } }))
    await expect(throwing.callTool(caller, 'advisor', {}, signal, 'mock')).resolves.toEqual({
      content: [{ type: 'text', text: advisorToolFailureText('provider_error') }],
    })
    const missing = new InteropMcpService(host({ advisorConsult: undefined }))
    await expect(missing.callTool(caller, 'advisor', {}, signal, 'mock')).resolves.toEqual({
      content: [{ type: 'text', text: advisorToolFailureText('disabled') }],
    })
  })
})
