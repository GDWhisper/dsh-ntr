import { describe, expect, it, vi } from 'vitest'
import {
  NATIVE_TOOL_PRESETS,
  apply,
  callPresetMcpTool,
  createNativeToolsMcpRuntime,
  listPresetMcpTools,
  name as pluginName,
  resolvePresetTools,
  withPresetToolsScope,
  type NativeToolsMcpService,
} from '../src/native-tools-mcp.ts'

function mockServiceReader(opts: {
  scopeKey: symbol
  dispose?: () => Promise<void> | void
  defs: Array<{ name: string; description?: string; parameters?: unknown }>
  exec?: (name: string) => unknown
}): (name: string) => unknown {
  return name => {
    if (name === 'agentPresets') return { acquireScope: async (id: string) => (expect(id).toBe('cordis'), { key: opts.scopeKey, ...(opts.dispose ? { [Symbol.asyncDispose]: opts.dispose } : {}) }) }
    if (name === 'tools') return { definitions: (k?: unknown) => (k === opts.scopeKey ? opts.defs : []), executable: (n: string) => opts.exec?.(n) }
    return undefined
  }
}

function jsonRpc(method: string, params?: unknown, id: number | null = 1): string {
  return JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })
}

async function postMcp(url: string, body: string, token?: string): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }) },
    body,
  })
}

describe('native-tools-mcp plugin row', () => {
  it('exports the row metadata and provides the service without acquiring a preset scope at apply time', async () => {
    expect(pluginName).toBe('dsh-ntr-native-tools-mcp')

    const provided = new Map<string, NativeToolsMcpService>()
    const disposers: Array<() => unknown> = []
    const scopeKey = Symbol('cordis-scope'), disposeSpy = vi.fn(async () => {})
    const acquireScope = vi.fn(async (id: string) => (expect(id).toBe('cordis'), { key: scopeKey, dispose: disposeSpy }))
    const get = (key: string): unknown => key === 'agentPresets'
      ? { acquireScope }
      : key === 'tools'
        ? { definitions: (scope?: unknown) => (scope === scopeKey ? [{ name: 'cordis_inspect_list' }, { name: 'bash' }] : []), executable: () => undefined }
        : key === 'agents'
          ? { get: () => ({ id: 'dsh-chat-1', session: { id: 'dsh-chat-1', header: { origin: 'user' } } }) }
          : undefined
    const ctx = {
      get,
      provide: (serviceName: string, value: NativeToolsMcpService) => { provided.set(serviceName, value) },
      effect: (fn: () => unknown) => { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose as () => unknown); return fn },
    }
    apply(ctx as never)
    expect(provided.has('nativeToolsMcp')).toBe(true)
    expect(acquireScope).not.toHaveBeenCalled()

    const service = provided.get('nativeToolsMcp')!
    const grants = await service.grant({ dshSessionId: 'dsh-chat-1', presetIds: ['cordis'] })
    expect(grants.map(g => g.serverName)).toEqual(['dsh-preset-cordis'])
    expect(acquireScope).not.toHaveBeenCalled()
    expect((await listPresetMcpTools(get, 'cordis')).map(t => t.name)).toEqual(['cordis_inspect_list'])
    expect(acquireScope).toHaveBeenCalledTimes(1)
    expect(disposeSpy).toHaveBeenCalledTimes(1)
    try { for (const dispose of disposers) await dispose() } finally { service.revokeAll() }
  })

  it('filters the allowlist in order, disposes leases, and executes allowlisted tools with callerAgent + signal', async () => {
    expect(NATIVE_TOOL_PRESETS.cordis).toEqual(['cordis_inspect_list', 'cordis_inspect_query', 'plugin_manager', 'plugin_market'])

    const scopeKey = Symbol('cordis'), disposeSpy = vi.fn(async () => {})
    const getService = mockServiceReader({
      scopeKey,
      dispose: disposeSpy,
      defs: [
        { name: 'bash', parameters: { type: 'object' } },
        { name: 'plugin_market' },
        { name: 'cordis_inspect_list', description: 'list', parameters: { type: 'object', properties: {} } },
        { name: 'plugin_manager' },
        { name: 'cordis_inspect_query' },
      ],
    })
    expect(await withPresetToolsScope(getService, 'cordis', (tools, key) => resolvePresetTools(tools, key, 'cordis').map(t => t.name)))
      .toEqual({ available: true, value: ['cordis_inspect_list', 'cordis_inspect_query', 'plugin_manager', 'plugin_market'] })
    await expect(withPresetToolsScope(getService, 'cordis', () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(disposeSpy).toHaveBeenCalledTimes(2)
    expect(await withPresetToolsScope(() => undefined, 'cordis', () => 1)).toEqual({ available: false })

    const captured: Array<{ agent: unknown; signal?: AbortSignal }> = []
    let validatedExecCount = 0
    const execService = mockServiceReader({
      scopeKey,
      defs: [{ name: 'cordis_inspect_query', description: 'Inspect', parameters: { platform: { type: 'string' } } }, { name: 'bash' }],
      exec: n => n === 'cordis_inspect_query'
        ? {
          validate: (args: unknown) => (typeof (args as { platform?: unknown })?.platform === 'string' ? [] : ['platform is required']),
          output: { render: (_a: unknown, v: unknown) => [{ type: 'text', text: `RENDERED:${JSON.stringify(v)}` }] },
          execute: async (args: Record<string, unknown>, ctx: { agent: unknown; signal?: AbortSignal }) => {
            validatedExecCount += 1
            captured.push({ agent: ctx.agent, signal: ctx.signal })
            return { ok: true, echo: args }
          },
        }
        : n === 'plugin_manager'
          ? { execute: async () => { throw new Error('escalation denied') } }
          : undefined,
    })
    const listed = await listPresetMcpTools(execService, 'cordis')
    expect(listed.map(t => t.name)).toEqual(['cordis_inspect_query'])

    const fakeAgent = { id: 'dsh-creator-1' }, ac = new AbortController()
    const invalidRes = await callPresetMcpTool(execService, fakeAgent, 'cordis', { name: 'cordis_inspect_query', arguments: {} }, ac.signal)
    expect(invalidRes).toEqual({ isError: true, content: [{ type: 'text', text: 'Invalid arguments for "cordis_inspect_query": platform is required' }] })
    expect(validatedExecCount).toBe(0)
    expect(await callPresetMcpTool(execService, fakeAgent, 'cordis', { name: 'cordis_inspect_query', arguments: { platform: 'host' } }, ac.signal))
      .toEqual({ content: [{ type: 'text', text: 'RENDERED:{"ok":true,"echo":{"platform":"host"}}' }] })
    expect(captured[0]).toEqual({ agent: fakeAgent, signal: ac.signal })
    expect(await callPresetMcpTool(execService, fakeAgent, 'cordis', { name: 'bash', arguments: {} })).toMatchObject({ isError: true })
    expect(await callPresetMcpTool(execService, fakeAgent, 'cordis', { name: 'plugin_market', arguments: {} })).toMatchObject({ isError: true })
    expect((await callPresetMcpTool(execService, fakeAgent, 'cordis', { name: 'plugin_manager', arguments: {} })).content[0]?.text).toContain('escalation denied')
  })
})

describe('native-tools-mcp grants', () => {
  function runtimeWithCaller(caller: () => unknown) {
    const scopeKey = Symbol('cordis')
    const getCtxService = (name: string): unknown => name === 'agents'
      ? { get: () => caller() }
      : name === 'agentPresets'
        ? { acquireScope: async () => ({ key: scopeKey, dispose: () => {} }) }
        : name === 'tools'
          ? {
            definitions: () => [{ name: 'cordis_inspect_list', description: 'List', parameters: { type: 'object', properties: {} } }, { name: 'bash' }],
            executable: (toolName: string) => toolName === 'cordis_inspect_list'
              ? { output: { render: (_a: unknown, v: unknown) => [{ type: 'text', text: `CORDIS_OK:${JSON.stringify(v)}` }] }, execute: async () => ({ providers: ['service'] }) }
              : undefined,
          }
          : undefined
    return createNativeToolsMcpRuntime({ getCtxService, serverVersion: '0.6.0' })
  }

  it('serves one route per granted preset under a per-conversation token, rotating the credential on every grant', async () => {
    let caller: unknown = { id: 'dsh-chat-1', session: { id: 'dsh-chat-1', header: { origin: 'user' } } }
    const runtime = runtimeWithCaller(() => caller)
    try {
      const [first] = await runtime.grant({ dshSessionId: 'dsh-chat-1', presetIds: ['cordis'] })
      expect(first).toMatchObject({ serverName: 'dsh-preset-cordis' })
      expect(first!.url).toMatch(/\/mcp\/cordis$/)
      expect(runtime.activeCount).toBe(1)

      // MCP over the granted route: tools/list then tools/call.
      const list = await postMcp(first!.url, jsonRpc('tools/list'), first!.token)
      expect(list.status).toBe(200)
      expect(await list.json()).toMatchObject({ result: { tools: [{ name: 'cordis_inspect_list' }] } })
      const call = await postMcp(first!.url, jsonRpc('tools/call', { name: 'cordis_inspect_list', arguments: {} }), first!.token)
      expect(await call.json()).toMatchObject({ result: { content: [{ type: 'text', text: 'CORDIS_OK:{"providers":["service"]}' }] } })

      // Absent / wrong credentials, and routes this row never mounted, fail closed.
      expect((await postMcp(first!.url, jsonRpc('tools/list'))).status).toBe(401)
      expect((await postMcp(first!.url, jsonRpc('tools/list'), 'wrong')).status).toBe(401)
      expect((await postMcp(new URL('/mcp/other', first!.url).href, jsonRpc('tools/list'), first!.token)).status).toBe(404)

      // A second grant rotates the credential: the old one stops working.
      const [second] = await runtime.grant({ dshSessionId: 'dsh-chat-1', presetIds: ['cordis'] })
      expect(second!.token).not.toBe(first!.token)
      expect(runtime.activeCount).toBe(1)
      expect((await postMcp(first!.url, jsonRpc('tools/list'), first!.token)).status).toBe(401)
      expect((await postMcp(second!.url, jsonRpc('tools/list'), second!.token)).status).toBe(200)

      // Caller gone / disposed / subagent: authentication still passes, tools do not.
      caller = undefined
      expect((await (await postMcp(second!.url, jsonRpc('tools/list'), second!.token)).json())).toMatchObject({ result: { tools: [] } })
      caller = { id: 'dsh-chat-1', disposed: true, session: { id: 'dsh-chat-1', header: { origin: 'user' } } }
      expect((await (await postMcp(second!.url, jsonRpc('tools/list'), second!.token)).json())).toMatchObject({ result: { tools: [] } })
      caller = { id: 'dsh-chat-1', session: { id: 'dsh-chat-1', header: { origin: 'subagent' } } }
      expect(await (await postMcp(second!.url, jsonRpc('tools/call', { name: 'cordis_inspect_list', arguments: {} }), second!.token)).json())
        .toMatchObject({ result: { isError: true } })

      // Revocation invalidates the credential.
      caller = { id: 'dsh-chat-1', session: { id: 'dsh-chat-1', header: { origin: 'user' } } }
      runtime.revoke('dsh-chat-1')
      expect(runtime.activeCount).toBe(0)
      expect((await postMcp(second!.url, jsonRpc('tools/list'), second!.token)).status).toBe(401)

      // Disposal invalidates everything, and later grants fail closed instead of
      // restarting the listener.
      expect((await runtime.grant({ dshSessionId: 'dsh-chat-1', presetIds: ['cordis'] })).length).toBe(1)
      await runtime.dispose()
      expect(runtime.activeCount).toBe(0)
      expect(await runtime.grant({ dshSessionId: 'dsh-chat-1', presetIds: ['cordis'] })).toEqual([])
    } finally {
      await runtime.dispose()
    }
  })

  it('serves no route and mints no credential for an unknown or empty preset list', async () => {
    const runtime = runtimeWithCaller(() => undefined)
    try {
      expect(await runtime.grant({ dshSessionId: 'dsh-chat-1', presetIds: [] })).toEqual([])
      expect(await runtime.grant({ dshSessionId: 'dsh-chat-1', presetIds: ['other' as never] })).toEqual([])
      expect(runtime.activeCount).toBe(0)
    } finally {
      await runtime.dispose()
    }
  })
})

