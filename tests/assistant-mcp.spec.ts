import { afterEach, describe, expect, it, vi } from 'vitest'
import { bridgeKey, shouldIsolateScope } from '../src/bridge/identity.ts'
import {
  DSH_ASSISTANT_MCP_NAME,
  prepareRootInteropMcp,
  resolveAssistantSessionMcp,
  sessionMcpServers,
  setAssistantMcpSeam,
} from '../src/bridge/mcp.ts'
import { AgentBridge } from '../src/bridge/agent-bridge.ts'
import { ASSISTANT_ACP_INSTRUCTIONS, ASSISTANT_INSTRUCTIONS, executeAssistantTool } from '../src/bridge/assistant-tools.ts'
import { createAssistantMcpRuntime } from '../src/bridge/assistant-mcp.ts'
import type { AssistantSnapshot } from '../src/protocol/assistant.ts'

afterEach(() => {
  setAssistantMcpSeam(undefined)
})

describe('assistant scope isolation & loopback MCP', () => {
  it('always isolates { kind: "assistant" } and injects dsh-assistant ONLY into assistant scope', async () => {
    const def = { id: 'pi', command: 'pi-acp', allowChatDelegate: false }
    expect(shouldIsolateScope(def, { kind: 'agent' })).toBe(false)
    expect(shouldIsolateScope(def, { kind: 'assistant' })).toBe(true)
    expect(bridgeKey(def, { kind: 'assistant' })).toBe('pi\u0000assistant')

    setAssistantMcpSeam({
      ensureUrl: async () => 'http://127.0.0.1:9999/mcp',
      issueToken: () => ({ token: 'tok-123', tokenHash: 'hash-123' }),
    })

    // Non-assistant scopes must NEVER receive dsh-assistant.
    for (const scope of [
      { kind: 'agent' as const },
      { kind: 'probe' as const },
      { kind: 'child' as const, dshSessionId: 'c1' },
      { kind: 'chat' as const, dshSessionId: 'ch1' },
    ]) {
      const res = await prepareRootInteropMcp(def, scope, undefined, undefined, 's1', false)
      expect(res.target).toBeUndefined()
    }

    // HTTP-capable assistant scope receives HTTP entry; non-HTTP falls back to stdio bridge.
    const httpPrepared = await prepareRootInteropMcp(
      def,
      { kind: 'assistant' },
      { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } as never,
      undefined,
      undefined,
      false,
    )
    expect(httpPrepared.target).toEqual({
      url: 'http://127.0.0.1:9999/mcp',
      token: 'tok-123',
      httpSupported: true,
      serverName: DSH_ASSISTANT_MCP_NAME,
    })
    expect(httpPrepared.issuedTokenHash).toBeUndefined()
    const mergedHttp = sessionMcpServers([], false, undefined, undefined, undefined, httpPrepared.target)
    expect(mergedHttp).toEqual([
      {
        name: DSH_ASSISTANT_MCP_NAME,
        transport: 'http',
        url: 'http://127.0.0.1:9999/mcp',
        headers: { Authorization: 'Bearer tok-123' },
      },
    ])

    const stdioPrepared = await prepareRootInteropMcp(
      def,
      { kind: 'assistant' },
      { protocolVersion: 1, agentCapabilities: {} } as never,
      undefined,
      undefined,
      false,
    )
    const mergedStdio = sessionMcpServers([], false, undefined, undefined, undefined, stdioPrepared.target)
    expect(mergedStdio[0]).toMatchObject({
      name: DSH_ASSISTANT_MCP_NAME,
      transport: 'stdio',
      env: expect.objectContaining({ DSH_NTR_INTEROP_URL: 'http://127.0.0.1:9999/mcp', DSH_NTR_INTEROP_TOKEN: 'tok-123' }),
    })

    // Assistant-scope resolver drops private/shared/host/skills and keeps ONLY dsh-assistant (or [] for Doubao/missing interop).
    const defWithPrivate = {
      id: 'pi',
      command: 'pi-acp',
      skillsMcpEnabled: true,
      sharedMcpEnabled: true,
      mcpServers: [{ name: 'priv', transport: 'http' as const, url: 'https://example.com/mcp' }],
    }
    expect(resolveAssistantSessionMcp(defWithPrivate, httpPrepared.target)).toEqual([
      {
        name: DSH_ASSISTANT_MCP_NAME,
        transport: 'http',
        url: 'http://127.0.0.1:9999/mcp',
        headers: { Authorization: 'Bearer tok-123' },
      },
    ])
    expect(resolveAssistantSessionMcp(defWithPrivate, stdioPrepared.target)).toEqual([
      expect.objectContaining({
        name: DSH_ASSISTANT_MCP_NAME,
        transport: 'stdio',
        env: expect.objectContaining({ DSH_NTR_INTEROP_URL: 'http://127.0.0.1:9999/mcp', DSH_NTR_INTEROP_TOKEN: 'tok-123' }),
      }),
    ])
    expect(resolveAssistantSessionMcp(defWithPrivate, undefined)).toEqual([])
    expect(resolveAssistantSessionMcp({ ...defWithPrivate, command: 'doubao' }, httpPrepared.target)).toEqual([])

    // AgentBridge.mcpServersForSession routes { kind: 'assistant' } exclusively through resolveAssistantSessionMcp.
    const liveCtx = {
      skills: true,
      shared: [{ name: 'shared-mcp', transport: 'http' as const, url: 'https://shared.example/mcp' }],
      host: [{ name: 'host-mcp', transport: 'http' as const, url: 'https://host.example/mcp' }],
    }
    const callMcp = (scope: { kind: 'assistant' } | { kind: 'agent' }) => {
      const bridgeLike = Object.assign(Object.create(AgentBridge.prototype), {
        def: defWithPrivate,
        scope,
        skillsMcpEnabled: () => liveCtx,
      }) as { mcpServersForSession: (interop?: typeof httpPrepared.target) => Array<{ name: string }> }
      return bridgeLike.mcpServersForSession(httpPrepared.target).map(s => s.name)
    }
    expect(callMcp({ kind: 'assistant' })).toEqual([DSH_ASSISTANT_MCP_NAME])
    expect(callMcp({ kind: 'agent' })).toEqual(['priv', 'shared-mcp', 'host-mcp', 'dsh-skills', DSH_ASSISTANT_MCP_NAME])
  })

  it('serves authenticated loopback JSON-RPC tools, disposes observations, and revokes old tokens', async () => {
    const disposeObs = vi.fn()
    const dispatchTask = vi.fn(async () => ({
      ok: true as const,
      task: {
        id: 'task-1',
        sessionId: 'dsh-new',
        title: 'Fix tests',
        workspaceId: 'ws-1',
        workspaceTitle: 'Repo 1',
        cwd: '/repo/1',
        agentId: 'pi',
        task: 'fix tests',
        status: 'running' as const,
        createdAt: 1,
        updatedAt: 1,
      },
    }))
    const dismissNotification = vi.fn(() => ({ ok: true as const }))
    const snapshot: AssistantSnapshot = {
      settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false, defaultDispatchWorkspaceId: 'ws-1' },
      binding: { state: 'ready', agentId: 'pi' },
      items: [
        {
          sessionId: 's-live',
          source: 'acp',
          kind: 'chat',
          title: 'Active chat',
          workspaceId: 'ws-1',
          workspaceTitle: 'Repo 1',
          status: 'running',
          updatedAt: 100,
          unread: false,
          canDecideInline: false,
          openable: true,
          archived: false,
        },
        {
          sessionId: 's-arch',
          source: 'native',
          kind: 'native',
          title: 'Old archived',
          status: 'idle',
          updatedAt: 10,
          unread: false,
          canDecideInline: false,
          openable: true,
          archived: true,
        },
      ],
      badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 1, tone: 'running', count: 0 },
      generatedAt: 100,
    }

    const runtime = createAssistantMcpRuntime({
      listWorkspaces: () => [{ id: 'ws-1', title: 'Repo 1', path: '/repo/1' }],
      getDefaultWorkspaceId: () => 'ws-1',
      getSnapshot: async () => snapshot,
      observeSession: async () => ({
        header: { id: 's-live', cwd: '/repo/1' },
        [Symbol.dispose]: disposeObs,
      }),
      dispatchTask,
      dismissNotification,
    })

    try {
      const prepared1 = await prepareRootInteropMcp(
        { id: 'pi', allowChatDelegate: false },
        { kind: 'assistant' },
        { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } as never,
        undefined,
        undefined,
        false,
      )
      const url = prepared1.target!.url
      const tok1 = prepared1.target!.token

      // Unauthenticated request rejected with 401.
      const unauth = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      })
      expect(unauth.status).toBe(401)

      const call = async (token: string, id: number, method: string, params?: unknown) => {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        })
        return { status: res.status, json: await res.json() as { result?: { tools?: { name: string }[]; content?: { text: string }[] } } }
      }

      const init = await call(tok1, 11, 'initialize', { protocolVersion: '2025-06-18' })
      expect(init.status).toBe(200)
      const instructions = (init.json.result as { instructions?: string } | undefined)?.instructions
      expect(instructions).toBe(ASSISTANT_ACP_INSTRUCTIONS)
      expect(instructions).toContain('assistant_send_to_session')
      expect(instructions).not.toContain('You have no direct filesystem or shell access.')
      expect(ASSISTANT_INSTRUCTIONS).toContain('You have no direct filesystem or shell access.')

      const listed = await call(tok1, 2, 'tools/list')
      expect(listed.status).toBe(200)
      expect(listed.json.result?.tools?.map(t => t.name)).toEqual([
        'assistant_list_workspaces',
        'assistant_list_dispatch_targets',
        'assistant_list_sessions',
        'assistant_read_session_summary',
        'assistant_dispatch_task',
        'assistant_send_to_session',
        'assistant_dismiss_notification',
        'assistant_memory_list',
        'assistant_memory_read',
        'assistant_memory_write',
        'assistant_memory_delete',
      ])

      const sessionsRes = await call(tok1, 3, 'tools/call', { name: 'assistant_list_sessions', arguments: {} })
      expect(JSON.parse(sessionsRes.json.result!.content![0].text).count).toBe(1)

      const summaryRes = await call(tok1, 4, 'tools/call', { name: 'assistant_read_session_summary', arguments: { sessionId: 's-live' } })
      expect(JSON.parse(summaryRes.json.result!.content![0].text).title).toBe('Active chat')
      expect(disposeObs).toHaveBeenCalledTimes(1)

      const dispatchRes = await call(tok1, 5, 'tools/call', { name: 'assistant_dispatch_task', arguments: { task: 'fix tests' } })
      expect(JSON.parse(dispatchRes.json.result!.content![0].text).ok).toBe(true)
      expect(dispatchTask).toHaveBeenCalledWith({ task: 'fix tests' })

      const dismissRes = await call(tok1, 6, 'tools/call', { name: 'assistant_dismiss_notification', arguments: { sessionId: 's-live', cursorAt: 100 } })
      expect(JSON.parse(dismissRes.json.result!.content![0].text).ok).toBe(true)
      expect(dismissNotification).toHaveBeenCalledWith('s-live', 100)

      // Re-issuing for the same agent revokes tok1.
      const prepared2 = await prepareRootInteropMcp(
        { id: 'pi', allowChatDelegate: false },
        { kind: 'assistant' },
        { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } as never,
        undefined,
        undefined,
        false,
      )
      const revoked = await call(tok1, 7, 'tools/list')
      expect(revoked.status).toBe(401)
      const active = await call(prepared2.target!.token, 8, 'tools/list')
      expect(active.status).toBe(200)

      // Oversized/invalid dispatch and unbounded future cursorAt are rejected.
      const badDispatch = await call(prepared2.target!.token, 9, 'tools/call', {
        name: 'assistant_dispatch_task',
        arguments: { task: 'x'.repeat(10_001) },
      })
      expect(JSON.parse(badDispatch.json.result!.content![0].text)).toMatchObject({ error: 'invalid_params' })

      const badCursor = await call(prepared2.target!.token, 10, 'tools/call', {
        name: 'assistant_dismiss_notification',
        arguments: { sessionId: 's-live', cursorAt: 1e20 },
      })
      expect(JSON.parse(badCursor.json.result!.content![0].text).error).toBeTruthy()
    } finally {
      runtime.dispose()
    }
  })

  it('refuses hidden session summary before observeSession and preserves newer overlapping seam on dispose', async () => {
    const observeSession = vi.fn(async () => ({ header: { id: 'secret' } }))
    const emptySnap: AssistantSnapshot = {
      settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
      binding: { state: 'ready' },
      items: [],
      badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'none', count: 0 },
      generatedAt: 1,
    }
    const r1 = createAssistantMcpRuntime({
      listWorkspaces: () => [],
      getDefaultWorkspaceId: () => undefined,
      getSnapshot: async () => emptySnap,
      isSessionHidden: id => id === 'secret',
      observeSession,
      dispatchTask: async () => ({ ok: false, error: 'dispatch_unavailable', message: 'nope' }),
      dismissNotification: () => ({ ok: true }),
    })
    const r2 = createAssistantMcpRuntime({
      listWorkspaces: () => [],
      getDefaultWorkspaceId: () => undefined,
      getSnapshot: async () => emptySnap,
      isSessionHidden: id => id === 'secret',
      observeSession,
      dispatchTask: async () => ({ ok: false, error: 'dispatch_unavailable', message: 'nope' }),
      dismissNotification: () => ({ ok: true }),
    })
    try {
      // Disposing older r1 must NOT clear r2's active seam.
      r1.dispose()
      const prepared = await prepareRootInteropMcp(
        { id: 'pi', allowChatDelegate: false },
        { kind: 'assistant' },
        { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } as never,
        undefined,
        undefined,
        false,
      )
      expect(prepared.target).toBeDefined()
      const res = await fetch(prepared.target!.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${prepared.target!.token}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'assistant_read_session_summary', arguments: { sessionId: 'secret' } },
        }),
      })
      const body = await res.json() as { result?: { isError?: boolean } }
      expect(body.result?.isError).toBe(true)
      expect(observeSession).not.toHaveBeenCalled()
    } finally {
      r2.dispose()
    }
  })

  it('exposes fallbackMode in assistant_list_workspaces and blocks project memory writes for built-in general workspace', async () => {
    const write = vi.fn(async () => ({ ok: true as const, document: { scope: 'project' as const, content: '', exists: false, bytes: 0 } }))
    const deps = {
      listWorkspaces: () => [
        { id: 'ws-proj', title: 'App', path: '/repo/app' },
        { id: 'ws-gen', title: 'NTR 通用', path: '/state/workspaces/general', isGeneral: true as const },
      ],
      getDefaultWorkspaceId: () => undefined,
      getFallbackMode: () => 'general' as const,
      isGeneralWorkspaceId: (id: string) => id === 'ws-gen',
      getSnapshot: async () => ({
        settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
        binding: { state: 'ready' as const },
        items: [],
        badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'idle' as const, count: 0 },
        generatedAt: 0,
      }),
      dispatchTask: async () => ({ ok: false as const, error: 'dispatch_unavailable' as const, message: 'nope' }),
      dismissNotification: () => ({ ok: true as const }),
      memoryStore: { write } as never,
      isMemoryEnabled: () => true,
    }
    const listRes = await executeAssistantTool(deps, 'assistant_list_workspaces', {})
    expect(listRes.isError).toBe(false)
    expect(JSON.parse(listRes.text)).toMatchObject({
      fallbackMode: 'general',
      defaultDispatchWorkspaceId: null,
      builtInGeneralWorkspaceId: 'ws-gen',
    })
    const memRes = await executeAssistantTool(deps, 'assistant_memory_write', {
      scope: 'project',
      workspaceId: '  ws-gen  ',
      content: 'random chore note',
    })
    expect(memRes.isError).toBe(true)
    expect(JSON.parse(memRes.text).message).toContain('global')
    expect(write).not.toHaveBeenCalled()
  })
})
