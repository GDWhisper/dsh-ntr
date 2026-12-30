import { describe, expect, it, vi } from 'vitest'
import {
  applyAssistantSettingsPatch,
  normalizeAssistantSettings,
  validateAssistantDispatchRequest,
  validateAssistantSettingsPatch,
  type AssistantSettings,
  type AssistantSnapshot,
} from '../src/protocol/assistant.ts'
import {
  buildAssistantDispatchRoster,
  resolveAssistantAcpDispatchTarget,
} from '../src/impl/assistant-dispatch.ts'
import { buildAssistantToolSchemas, executeAssistantTool } from '../src/bridge/assistant-tools.ts'
import { createAssistantMcpRuntime } from '../src/bridge/assistant-mcp.ts'
import { AssistantNativeRunner } from '../src/bridge/assistant-native.ts'
import { AssistantTaskTracker } from '../src/bridge/assistant-tasks.ts'
import { buildAdapterModelId } from '../src/impl/catalog.ts'
import type { AcpDelegateSettings } from '../src/protocol/ui.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const EMPTY_SNAPSHOT: AssistantSnapshot = {
  badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'none', count: 0 },
  items: [],
  binding: { state: 'unconfigured' },
  settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
  messages: [],
  generatedAt: 0,
}

const VIEWS = [
  { id: 'cb', title: 'CodeBuddy' },
  { id: 'codex', title: 'Codex' },
  { id: 'doubao', title: 'Doubao' },
]

const DELEGATE: Pick<AcpDelegateSettings, 'defaultAgent' | 'globalDefaultAgent' | 'agentDefaults'> = {
  defaultAgent: 'cb',
  globalDefaultAgent: 'codex',
  agentDefaults: {
    cb: { identity: 'general-purpose', description: 'Main coder', model: 'm1', effort: 'high', mode: 'code' },
    codex: { enabled: false, description: 'Disabled in delegate' },
    doubao: { identity: 'explore', description: 'Fast lookup' },
  },
}

describe('assistant dispatch protocol validation & normalization', () => {
  it('validates, merges, and clears dispatch roster settings cleanly', () => {
    const parsed = validateAssistantSettingsPatch({
      dispatch: {
        mode: 'custom',
        defaultAgent: 'codex',
        agentDefaults: {
          cb: { enabled: false, description: '  off  ', identity: '  reviewer  ', model: 'm-fast' },
          codex: { model: 'o4-mini', effort: 'medium', mode: 'plan' },
        },
      },
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const applied = applyAssistantSettingsPatch(
      { sidebarPanelEnabled: true, floatingOrbEnabled: false },
      parsed.patch,
    )
    expect(applied.dispatch).toEqual({
      mode: 'custom',
      defaultAgent: 'codex',
      agentDefaults: {
        cb: { enabled: false, description: 'off', identity: 'reviewer', model: 'm-fast' },
        codex: { model: 'o4-mini', effort: 'medium', mode: 'plan' },
      },
    })

    // Switching back to follow-delegate preserves custom entries.
    const backToFollow = applyAssistantSettingsPatch(applied, { dispatch: { mode: 'follow-delegate' } })
    expect(backToFollow.dispatch?.mode).toBeUndefined()
    expect(backToFollow.dispatch?.defaultAgent).toBe('codex')
    expect(backToFollow.dispatch?.agentDefaults?.codex?.model).toBe('o4-mini')

    // Deleting an entry with null and clearing defaultAgent leaves only remaining overrides.
    const deleted = applyAssistantSettingsPatch(backToFollow, {
      dispatch: { defaultAgent: null, agentDefaults: { cb: null } },
    })
    expect(deleted.dispatch).toEqual({
      agentDefaults: {
        codex: { model: 'o4-mini', effort: 'medium', mode: 'plan' },
      },
    })

    // Clearing the entire dispatch section removes the key.
    expect(applyAssistantSettingsPatch(deleted, { dispatch: null }).dispatch).toBeUndefined()

    // Normalization drops illegal keys and normalizes default mode away.
    expect(normalizeAssistantSettings({
      dispatch: {
        mode: 'follow-delegate',
        defaultAgent: 'BAD ID',
        agentDefaults: { 'BAD ID': { enabled: false }, cb: { enabled: true } },
      },
    }).dispatch).toBeUndefined()
  })

  it('rejects invalid dispatch patch fields and cross-channel dispatch params', () => {
    expect(validateAssistantSettingsPatch({ dispatch: { mode: 'invalid' } }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ dispatch: { defaultAgent: 'Bad Id' } }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ dispatch: { agentDefaults: { 'bad!': {} } } }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ dispatch: { agentDefaults: { cb: { description: 'x'.repeat(301) } } } }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ dispatch: { agentDefaults: { cb: { identity: 'x'.repeat(41) } } } }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ dispatch: { agentDefaults: { cb: { model: '   ' } } } }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ dispatch: { agentDefaults: { cb: { effort: '   ' } } } }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ dispatch: { agentDefaults: { cb: { mode: '   ' } } } }).ok).toBe(false)

    const trimmed = validateAssistantSettingsPatch({ dispatch: { agentDefaults: { cb: { model: ' m1 ', effort: ' high ', mode: ' code ' } } } })
    expect(trimmed.ok).toBe(true)
    if (trimmed.ok) {
      expect(trimmed.patch.dispatch?.agentDefaults?.cb).toEqual({ model: 'm1', effort: 'high', mode: 'code' })
    }
    expect(normalizeAssistantSettings({
      dispatch: { agentDefaults: { cb: { model: '   ', effort: '   ', mode: '   ' } } },
    }).dispatch).toBeUndefined()

    expect(validateAssistantDispatchRequest({ task: 'hi', channel: 'acp', acpModel: 'm1', acpEffort: 'high', acpMode: 'code' }).ok).toBe(true)
    expect(validateAssistantDispatchRequest({ task: 'hi', channel: 'native', acpModel: 'm1' }).ok).toBe(false)
    expect(validateAssistantDispatchRequest({ task: 'hi', acpModel: 'm1', model: { provider: 'p', model: 'm' } }).ok).toBe(false)
    expect(validateAssistantDispatchRequest({ task: 'hi', acpMode: 'code', agentPreset: 'standard' }).ok).toBe(false)
  })
})

describe('assistant dispatch roster resolution & strict allowlist', () => {
  it('mirrors delegateSettings in follow-delegate mode and includes doubao', () => {
    const settings: Pick<AssistantSettings, 'dispatch'> = {}
    const roster = buildAssistantDispatchRoster(VIEWS, settings, DELEGATE)
    expect(roster.mode).toBe('follow-delegate')
    expect(roster.defaultAgentId).toBe('cb')
    expect(roster.targets.map(t => t.id)).toEqual(['cb', 'doubao'])
    expect(roster.targets[0]).toMatchObject({ id: 'cb', isDefault: true, model: 'm1', effort: 'high', mode: 'code' })
    expect(roster.rosterText).toContain('Pick by capability:')
    expect(roster.rosterText).toContain('- cb (CodeBuddy): identity: general-purpose; Main coder; defaults: model m1, level high, mode code')
    expect(roster.rosterText).toContain('- doubao (Doubao): identity: explore; Fast lookup; defaults: follow the process itself')
    expect(roster.rosterText).not.toContain('codex')

    // Disabled target is rejected strictly.
    const disabled = resolveAssistantAcpDispatchTarget({ views: VIEWS, settings, delegateSettings: DELEGATE, agentId: 'codex' })
    expect(disabled.ok).toBe(false)
    if (!disabled.ok) {
      expect(disabled.error).toBe('agent_unavailable')
      expect(disabled.message).toContain('assistant_dispatch_task:')
      expect(disabled.message).toContain('disabled')
      expect(disabled.message).toContain('cb, doubao')
    }

    // Explicit arg wins over roster defaults per axis; omitted falls back to roster default.
    const explicit = resolveAssistantAcpDispatchTarget({
      views: VIEWS,
      settings,
      delegateSettings: DELEGATE,
      acpEffort: 'low',
    })
    expect(explicit).toEqual({ ok: true, agentId: 'cb', model: 'm1', effort: 'low', mode: 'code' })
  })

  it('uses independent custom roster and never falls back to overrideAgentId or roster order', () => {
    const settings: Pick<AssistantSettings, 'dispatch'> = {
      dispatch: {
        mode: 'custom',
        agentDefaults: {
          cb: { enabled: false },
          doubao: { enabled: false },
          codex: { identity: 'reviewer', description: 'Review diffs', model: 'o4-mini', effort: 'medium', mode: 'plan' },
        },
      },
    }
    const roster = buildAssistantDispatchRoster(VIEWS, settings, {
      ...DELEGATE,
      globalDefaultAgent: 'codex',
    })
    expect(roster.mode).toBe('custom')
    expect(roster.defaultAgentId).toBe('codex')
    expect(roster.targets.map(t => t.id)).toEqual(['codex'])

    // Even if delegateSettings default is cb, custom disables cb and resolves to globalDefault codex.
    expect(resolveAssistantAcpDispatchTarget({
      views: VIEWS,
      settings,
      delegateSettings: { ...DELEGATE, globalDefaultAgent: 'codex' },
    })).toEqual({ ok: true, agentId: 'codex', model: 'o4-mini', effort: 'medium', mode: 'plan' })

    // When neither custom default nor global default is enabled, error out instead of picking roster[0].
    const noDefault = resolveAssistantAcpDispatchTarget({
      views: VIEWS,
      settings,
      delegateSettings: { ...DELEGATE, globalDefaultAgent: undefined },
    })
    expect(noDefault.ok).toBe(false)
    if (!noDefault.ok) expect(noDefault.error).toBe('agent_unavailable')
  })
})

describe('dynamic tool schemas, MCP tools/list, and native runner consistency', () => {
  it('embeds live roster in assistant_dispatch_task and serves assistant_list_dispatch_targets', async () => {
    let settings: Pick<AssistantSettings, 'dispatch'> = {}
    const readRoster = () => buildAssistantDispatchRoster(VIEWS, settings, DELEGATE)

    const initialSchemas = buildAssistantToolSchemas(readRoster())
    const dispatchTool = initialSchemas.find(t => t.name === 'assistant_dispatch_task')
    const agentIdProp = (dispatchTool?.inputSchema as { properties: { agentId: { description: string } } }).properties.agentId
    const channelProp = (dispatchTool?.inputSchema as { properties: { channel: { description: string } } }).properties.channel
    expect(agentIdProp.description).toContain('defaults to "cb"')
    expect(agentIdProp.description).toContain('cb (CodeBuddy)')
    expect(agentIdProp.description).not.toContain('codex')
    expect(dispatchTool?.description).toContain('Both channels coexist')
    expect(channelProp.description).toContain('Both channels coexist')
    expect(channelProp.description).toContain('defaults to "acp"')

    const listed = await executeAssistantTool(
      {
        listWorkspaces: () => [],
        getDefaultWorkspaceId: () => undefined,
        getDispatchRoster: readRoster,
        getSnapshot: async () => EMPTY_SNAPSHOT,
        dispatchTask: async () => ({ ok: false, error: 'dispatch_unavailable', message: 'nope' }),
        dismissNotification: () => ({ ok: true }),
      },
      'assistant_list_dispatch_targets',
      {},
    )
    expect(listed.isError).toBe(false)
    expect(JSON.parse(listed.text)).toMatchObject({
      mode: 'follow-delegate',
      defaultAgentId: 'cb',
      targets: [
        expect.objectContaining({ id: 'cb', isDefault: true }),
        expect.objectContaining({ id: 'doubao', isDefault: false }),
      ],
    })

    // Switching to custom updates MCP listTools dynamically on next request.
    let issuedToken = ''
    const { setAssistantMcpSeam, prepareRootInteropMcp } = await import('../src/bridge/mcp.ts')
    const runtime = createAssistantMcpRuntime({
      listWorkspaces: () => [],
      getDefaultWorkspaceId: () => undefined,
      getDispatchRoster: readRoster,
      getSnapshot: async () => EMPTY_SNAPSHOT,
      dispatchTask: async () => ({ ok: false, error: 'dispatch_unavailable', message: 'nope' }),
      dismissNotification: () => ({ ok: true }),
    })
    try {
      const prepared = await prepareRootInteropMcp(
        { id: 'cb', allowChatDelegate: false },
        { kind: 'assistant' },
        { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } as never,
        undefined,
        undefined,
        false,
      )
      issuedToken = prepared.target?.token ?? ''
      const url = prepared.target!.url
      settings = {
        dispatch: {
          mode: 'custom',
          defaultAgent: 'codex',
          agentDefaults: { cb: { enabled: false }, doubao: { enabled: false } },
        },
      }
      const mcpRes = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${issuedToken}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      })
      const mcpJson = await mcpRes.json() as { result?: { tools?: Array<{ name: string; inputSchema: { properties: { agentId: { description: string } } } }> } }
      const mcpDispatch = mcpJson.result?.tools?.find(t => t.name === 'assistant_dispatch_task')
      expect(mcpDispatch?.inputSchema.properties.agentId.description).toContain('defaults to "codex"')
      expect(mcpDispatch?.inputSchema.properties.agentId.description).not.toContain('- cb ')
      expect(mcpJson.result?.tools?.some(t => t.name === 'assistant_list_dispatch_targets')).toBe(true)

      // Exercise dynamic schema via native runner too.
      const capturedTools: unknown[] = []
      const runner = new AssistantNativeRunner({
        getLlm: () => ({
          async *stream(opts) {
            capturedTools.push(opts.tools)
            yield { type: 'text', text: 'ok' }
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        }),
        getTools: () => buildAssistantToolSchemas(readRoster()).map(tool => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        })),
        executeTool: async () => ({ text: '{}', isError: false }),
      })
      const runResult = await runner.run({
        settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false, channel: 'native', nativeModel: { provider: 'p', model: 'm' } },
        history: [],
        text: 'hello',
        signal: new AbortController().signal,
      })
      expect(runResult.ok).toBe(true)
      expect(runner.currentTools()).toEqual(capturedTools[0])
      // Mutating live roster after the turn must not change cached lastTools used by warm summaries.
      settings = { dispatch: { mode: 'custom', agentDefaults: { codex: { enabled: false }, cb: { enabled: false }, doubao: { enabled: false } } } }
      expect(runner.currentTools()).toEqual(capturedTools[0])
      const nativeDispatch = (capturedTools[0] as Array<{ name: string; parameters: { properties: { agentId: { description: string } } } }>)
        .find(t => t.name === 'assistant_dispatch_task')
      expect(nativeDispatch?.parameters.properties.agentId.description).toContain('defaults to "codex"')
      expect(nativeDispatch?.parameters.properties.agentId.description).not.toContain('- cb ')
    } finally {
      setAssistantMcpSeam(undefined)
      runtime.dispose()
    }
  })
})

describe('AssistantTaskTracker ACP allowlist and choice persistence', () => {
  it('enforces allowlist before creating session and writes buildAdapterModelId via patchChatChoice', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ntr-asst-dispatch-'))
    try {
      const create = vi.fn(async () => ({ sessionId: 'dsh-1', agentPreset: 'acp' }))
      const prompt = vi.fn(async () => undefined)
      const bindChatAgent = vi.fn()
      const patchChatChoice = vi.fn()

      const tracker = new AssistantTaskTracker({
        filePath: join(dir, 'tasks.json'),
        getSessionController: () => ({ create, prompt }),
        listWorkspaces: () => [{ id: 'ws-1', title: 'Repo', path: dir }],
        getDefaultWorkspaceId: () => 'ws-1',
        getDefaultAgentId: () => undefined,
        hasAgent: id => VIEWS.some(v => v.id === id),
        resolveAcpDispatchTarget: req => resolveAssistantAcpDispatchTarget({
          views: VIEWS,
          settings: {},
          delegateSettings: DELEGATE,
          ...req,
        }),
        bindChatAgent,
        patchChatChoice,
      })

      // Rejected target must NOT create a session.
      const rejected = await tracker.dispatch({ task: 'do work', channel: 'acp', agentId: 'codex' })
      expect(rejected.ok).toBe(false)
      if (!rejected.ok) expect(rejected.error).toBe('agent_unavailable')
      expect(create).not.toHaveBeenCalled()

      // Allowed target persists modelId/effort/mode before prompt.
      const accepted = await tracker.dispatch({
        task: 'do work',
        channel: 'acp',
        agentId: 'cb',
        acpModel: 'm2',
      })
      expect(accepted.ok).toBe(true)
      expect(bindChatAgent).toHaveBeenCalledWith('dsh-1', 'cb')
      expect(patchChatChoice).toHaveBeenCalledWith('dsh-1', {
        agentId: 'cb',
        modelId: buildAdapterModelId('cb', 'm2'),
        effort: 'high',
        mode: 'code',
      })
      expect(prompt).toHaveBeenCalledTimes(1)
      // Omitting channel/agentId while supplying ACP fields infers the ACP channel.
      const inferredTracker = new AssistantTaskTracker({
        filePath: join(dir, 'tasks-2.json'),
        getSessionController: () => ({ create, prompt }),
        listWorkspaces: () => [{ id: 'ws-1', title: 'Repo', path: dir }],
        getDefaultWorkspaceId: () => 'ws-1',
        getDefaultAgentId: () => undefined,
        hasAgent: id => VIEWS.some(v => v.id === id),
        resolveAcpDispatchTarget: req => resolveAssistantAcpDispatchTarget({
          views: VIEWS,
          settings: {},
          delegateSettings: DELEGATE,
          ...req,
        }),
        bindChatAgent,
        patchChatChoice,
      })
      const inferredAcp = await inferredTracker.dispatch({ task: 'inferred acp', acpModel: 'm3' })
      expect(inferredAcp.ok).toBe(true)
      if (inferredAcp.ok) expect(inferredAcp.task.channel).toBe('acp')
      expect(patchChatChoice).toHaveBeenLastCalledWith('dsh-1', {
        agentId: 'cb',
        modelId: buildAdapterModelId('cb', 'm3'),
        effort: 'high',
        mode: 'code',
      })

      // Native fields infer the native channel without any global channel switch.
      const nativeTracker = new AssistantTaskTracker({
        filePath: join(dir, 'tasks-3.json'),
        getSessionController: () => ({ create, prompt }),
        listWorkspaces: () => [{ id: 'ws-1', title: 'Repo', path: dir }],
        getDefaultWorkspaceId: () => 'ws-1',
        getDefaultAgentId: () => undefined,
        hasAgent: id => VIEWS.some(v => v.id === id),
        resolveAcpDispatchTarget: req => resolveAssistantAcpDispatchTarget({
          views: VIEWS,
          settings: {},
          delegateSettings: DELEGATE,
          ...req,
        }),
        bindChatAgent,
        patchChatChoice,
      })
      const inferredNative = await nativeTracker.dispatch({
        task: 'inferred native',
        agentPreset: 'ptc',
        model: { provider: 'openai', model: 'gpt-5' },
      })
      expect(inferredNative.ok).toBe(true)
      if (inferredNative.ok) {
        expect(inferredNative.task.channel).toBe('native')
        expect(inferredNative.task.agentPreset).toBe('ptc')
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('infers the channel from any ACP or native field and defaults bare requests to ACP', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ntr-asst-channel-'))
    try {
      let seq = 0
      const create = vi.fn(async () => ({ sessionId: `dsh-${String(++seq)}`, agentPreset: 'acp' }))
      const tracker = new AssistantTaskTracker({
        filePath: join(dir, 'tasks.json'),
        getSessionController: () => ({ create, prompt: async () => undefined }),
        listWorkspaces: () => [{ id: 'ws-1', title: 'Repo', path: dir }],
        getDefaultWorkspaceId: () => 'ws-1',
        getDefaultAgentId: () => undefined,
        hasAgent: id => VIEWS.some(v => v.id === id),
        resolveAcpDispatchTarget: req => resolveAssistantAcpDispatchTarget({
          views: VIEWS,
          settings: {},
          delegateSettings: DELEGATE,
          ...req,
        }),
        bindChatAgent: () => {},
      })

      for (const input of [
        { task: 'by agent', agentId: 'cb' },
        { task: 'by model', acpModel: 'm1' },
        { task: 'by effort', acpEffort: 'low' },
        { task: 'by mode', acpMode: 'code' },
        { task: 'bare default' },
      ]) {
        const res = await tracker.dispatch(input)
        expect(res.ok).toBe(true)
        if (res.ok) expect(res.task.channel).toBe('acp')
      }
      for (const input of [
        { task: 'by preset', agentPreset: 'ptc' },
        { task: 'by native model', model: { provider: 'openai', model: 'gpt-5' } },
      ]) {
        const res = await tracker.dispatch(input)
        expect(res.ok).toBe(true)
        if (res.ok) expect(res.task.channel).toBe('native')
      }
      const effortOnly = await tracker.dispatch({ task: 'by native effort', effort: 'high' })
      expect(effortOnly.ok).toBe(false)
      if (!effortOnly.ok) expect(effortOnly.error).toBe('model_unavailable')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
