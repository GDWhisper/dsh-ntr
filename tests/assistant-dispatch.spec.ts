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
  buildRolesFromDelegate,
  resolveAssistantDispatchPlan,
} from '../src/impl/assistant-dispatch.ts'
import { buildAssistantToolSchemas, executeAssistantTool } from '../src/bridge/assistant-tools.ts'
import { createAssistantMcpRuntime } from '../src/bridge/assistant-mcp.ts'
import { AssistantNativeRunner } from '../src/bridge/assistant-native.ts'
import { AssistantTaskTracker } from '../src/bridge/assistant-tasks.ts'
import { buildAdapterModelId } from '../src/impl/catalog.ts'
import type { AcpDelegateSettings } from '../src/protocol/ui.ts'
import type { AssistantDispatchRole } from '../src/protocol/assistant-dispatch.ts'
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

const ARCH_ROLE: AssistantDispatchRole = {
  id: 'architect',
  name: '架构规划',
  description: '复杂架构与重构设计',
  primary: { channel: 'native', agentPreset: 'ptc', model: { provider: 'openai', model: 'gpt-5' }, effort: 'high' },
  backup: { channel: 'acp', agentId: 'codex', model: 'o4-mini', effort: 'medium', mode: 'plan' },
}

const CODER_ROLE: AssistantDispatchRole = {
  id: 'coder',
  name: '全栈开发',
  description: '日常实现与修 bug',
  primary: { channel: 'acp', agentId: 'cb', model: 'm1', effort: 'high', mode: 'code' },
  backup: { channel: 'native', agentPreset: 'standard', model: { provider: 'anthropic', model: 'claude-sonnet' } },
}

describe('assistant role-based dispatch protocol validation & normalization', () => {
  it('validates, merges, and clears role-based dispatch roster settings cleanly', () => {
    const parsed = validateAssistantSettingsPatch({
      dispatch: {
        defaultRoleId: 'coder',
        roles: [
          {
            ...ARCH_ROLE,
            name: '  架构规划  ',
            description: '  复杂架构与重构设计  ',
          },
          {
            ...CODER_ROLE,
            enabled: false,
          },
        ],
      },
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const applied = applyAssistantSettingsPatch(
      { sidebarPanelEnabled: true, floatingOrbEnabled: false },
      parsed.patch,
    )
    expect(applied.dispatch).toEqual({
      defaultRoleId: 'coder',
      roles: [
        ARCH_ROLE,
        { ...CODER_ROLE, enabled: false },
      ],
    })

    // Clearing defaultRoleId leaves roles intact.
    const clearedDefault = applyAssistantSettingsPatch(applied, { dispatch: { defaultRoleId: null } })
    expect(clearedDefault.dispatch?.defaultRoleId).toBeUndefined()
    expect(clearedDefault.dispatch?.roles).toHaveLength(2)

    // Clearing roles removes the dispatch key once defaultRoleId is also unset.
    expect(applyAssistantSettingsPatch(clearedDefault, { dispatch: { roles: [] } }).dispatch).toBeUndefined()

    // Normalization drops bad role entries and duplicate ids.
    const normalized = normalizeAssistantSettings({
      dispatch: {
        defaultRoleId: 'BAD ID',
        roles: [
          { id: 'BAD', name: 'bad', primary: { channel: 'acp', agentId: 'cb' } },
          { id: 'ok', name: 'OK', primary: { channel: 'native', agentPreset: 'acp', effort: 'high' } },
          { id: 'ok', name: 'Dup', primary: { channel: 'acp', agentId: 'cb' } },
        ],
      },
    })
    expect(normalized.dispatch).toEqual({
      roles: [{ id: 'ok', name: 'OK', primary: { channel: 'native' } }],
    })
  })

  it('rejects invalid roles, duplicate ids, cross-channel params, and retired fields', () => {
    expect(validateAssistantSettingsPatch({ dispatch: { defaultRoleId: 'Bad Id' } }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ dispatch: { roles: [{ id: 'r1', name: '', primary: { channel: 'acp', agentId: 'cb' } }] } }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ dispatch: { roles: [{ id: 'r1', name: 'R1', primary: { channel: 'native', agentPreset: 'acp' } }] } }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ dispatch: { roles: [{ id: 'r1', name: 'R1', primary: { channel: 'native', effort: 'high' } }] } }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ dispatch: { roles: [{ id: 'r1', name: 'R1', primary: { channel: 'native', model: { provider: 'acp', model: 'x' } } }] } }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ dispatch: { roles: [{ id: 'r1', name: 'R1', primary: { channel: 'acp', agentId: 'cb' } }, { id: 'r1', name: 'Dup', primary: { channel: 'acp', agentId: 'cb' } }] } }).ok).toBe(false)

    // Retired standalone native dispatch default keys are ignored on validation/normalization.
    const legacy = validateAssistantSettingsPatch({
      defaultDispatchPreset: 'ptc',
      defaultDispatchNativeModel: { provider: 'openai', model: 'gpt-5' },
      defaultDispatchNativeEffort: 'low',
    })
    expect(legacy.ok).toBe(true)
    if (legacy.ok) expect(legacy.patch).toEqual({})

    expect(validateAssistantDispatchRequest({ task: 'hi', roleId: 'coder', acpModel: 'm2' }).ok).toBe(true)
    expect(validateAssistantDispatchRequest({ task: 'hi', channel: 'acp', acpModel: 'm1', acpEffort: 'high', acpMode: 'code' }).ok).toBe(true)
    expect(validateAssistantDispatchRequest({ task: 'hi', channel: 'native', acpModel: 'm1' }).ok).toBe(false)
    expect(validateAssistantDispatchRequest({ task: 'hi', acpModel: 'm1', model: { provider: 'p', model: 'm' } }).ok).toBe(false)
    expect(validateAssistantDispatchRequest({ task: 'hi', acpMode: 'code', agentPreset: 'standard' }).ok).toBe(false)
  })
})

describe('assistant role dispatch planning & one-shot import', () => {
  it('resolves primary + backup with matching-channel overrides only on primary', () => {
    const dispatch = { defaultRoleId: 'coder', roles: [ARCH_ROLE, CODER_ROLE] }

    const rolePlan = resolveAssistantDispatchPlan({
      req: { task: 'fix bug', roleId: 'coder', acpModel: 'm2' },
      dispatch,
    })
    expect(rolePlan.ok).toBe(true)
    if (rolePlan.ok) {
      expect(rolePlan.roleId).toBe('coder')
      expect(rolePlan.attempts).toHaveLength(2)
      expect(rolePlan.attempts[0]).toMatchObject({
        slot: 'primary',
        channel: 'acp',
        agentId: 'cb',
        acpModel: 'm2',
        acpEffort: 'high',
        acpMode: 'code',
      })
      expect(rolePlan.attempts[1]).toMatchObject({
        slot: 'backup',
        channel: 'native',
        agentPreset: 'standard',
        nativeModel: { provider: 'anthropic', model: 'claude-sonnet' },
      })
    }

    // Bare request uses defaultRoleId.
    const bare = resolveAssistantDispatchPlan({ req: { task: 'default work' }, dispatch })
    expect(bare.ok).toBe(true)
    if (bare.ok) expect(bare.roleId).toBe('coder')

    // Cross-channel override against a roleId is rejected explicitly.
    const mismatch = resolveAssistantDispatchPlan({
      req: { task: 'mismatch', roleId: 'coder', agentPreset: 'ptc' },
      dispatch,
    })
    expect(mismatch.ok).toBe(false)

    // Missing or disabled role fails clearly.
    expect(resolveAssistantDispatchPlan({ req: { task: 'x', roleId: 'missing' }, dispatch }).ok).toBe(false)
    expect(resolveAssistantDispatchPlan({
      req: { task: 'x', roleId: 'off' },
      dispatch: { roles: [{ ...CODER_ROLE, id: 'off', enabled: false }] },
    }).ok).toBe(false)
  })

  it('allows equal-citizen direct targeting outside the roster and requires default role for bare dispatch', () => {
    const dispatch = { roles: [CODER_ROLE] }

    // Unlisted ACP agent passes straight through (no allowlist gate).
    const directAcp = resolveAssistantDispatchPlan({
      req: { task: 'audit', channel: 'acp', agentId: 'doubao', acpModel: 'fast' },
      dispatch,
    })
    expect(directAcp).toMatchObject({
      ok: true,
      attempts: [{ slot: 'direct', channel: 'acp', agentId: 'doubao', acpModel: 'fast' }],
    })

    // Unlisted native preset/model passes straight through.
    const directNative = resolveAssistantDispatchPlan({
      req: { task: 'design', agentPreset: 'ptc', model: { provider: 'openai', model: 'gpt-5' } },
      dispatch,
    })
    expect(directNative).toMatchObject({
      ok: true,
      attempts: [{ slot: 'direct', channel: 'native', agentPreset: 'ptc', nativeModel: { provider: 'openai', model: 'gpt-5' } }],
    })

    // Bare dispatch without defaultRoleId errors instead of picking roster[0] or ACP by fiat.
    const bare = resolveAssistantDispatchPlan({ req: { task: 'ambiguous' }, dispatch })
    expect(bare.ok).toBe(false)
    if (!bare.ok) expect(bare.error).toBe('agent_unavailable')
  })

  it('imports enabled delegation agents once and skips duplicates', () => {
    const first = buildRolesFromDelegate(VIEWS, DELEGATE, [])
    expect(first.importedCount).toBe(2)
    expect(first.roles).toEqual([
      {
        id: 'cb',
        name: 'general-purpose',
        description: 'Main coder',
        primary: { channel: 'acp', agentId: 'cb', model: 'm1', effort: 'high', mode: 'code' },
      },
      {
        id: 'doubao',
        name: 'explore',
        description: 'Fast lookup',
        primary: { channel: 'acp', agentId: 'doubao' },
      },
    ])
    const second = buildRolesFromDelegate(VIEWS, DELEGATE, first.roles)
    expect(second.importedCount).toBe(0)
    expect(second.roles).toHaveLength(2)
  })

  it('imports enabled delegation agents in the persisted delegate order', () => {
    const ordered = buildRolesFromDelegate(VIEWS, { ...DELEGATE, agentOrder: ['doubao', 'cb'] }, [])
    expect(ordered.roles.map(role => role.primary.channel === 'acp' ? role.primary.agentId : '')).toEqual(['doubao', 'cb'])
  })
})

describe('dynamic tool schemas, MCP tools/list, and native runner consistency', () => {
  it('embeds live roles in assistant_dispatch_task.roleId and serves assistant_list_dispatch_targets', async () => {
    let settings: Pick<AssistantSettings, 'dispatch'> = {
      dispatch: { defaultRoleId: 'coder', roles: [ARCH_ROLE, CODER_ROLE] },
    }
    const readRoster = () => buildAssistantDispatchRoster(settings)

    const initialSchemas = buildAssistantToolSchemas(readRoster())
    const dispatchTool = initialSchemas.find(t => t.name === 'assistant_dispatch_task')
    const roleIdProp = (dispatchTool?.inputSchema as { properties: { roleId: { description: string } } }).properties.roleId
    expect(roleIdProp.description).toContain('defaults to "coder"')
    expect(roleIdProp.description).toContain('architect (架构规划)')
    expect(roleIdProp.description).toContain('primary=[native ptc, openai/gpt-5, effort=high]')
    expect(roleIdProp.description).toContain('backup=[ACP codex, model=o4-mini, effort=medium, mode=plan]')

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
      defaultRoleId: 'coder',
      roles: [
        expect.objectContaining({ id: 'architect', isDefault: false }),
        expect.objectContaining({ id: 'coder', isDefault: true }),
      ],
    })

    // Tool execution surfaces fallback metadata when backup kicks in.
    const fallbackRes = await executeAssistantTool(
      {
        listWorkspaces: () => [],
        getDefaultWorkspaceId: () => undefined,
        getDispatchRoster: readRoster,
        getSnapshot: async () => EMPTY_SNAPSHOT,
        dispatchTask: async () => ({
          ok: true,
          task: {
            id: 't1',
            sessionId: 's1',
            title: 'T',
            workspaceId: 'ws-1',
            workspaceTitle: 'Repo',
            cwd: '/repo',
            channel: 'native',
            roleId: 'coder',
            agentId: 'anthropic/claude-sonnet',
            task: 'do work',
            status: 'running',
            createdAt: 1,
            updatedAt: 1,
          },
          fallback: { from: 'ACP cb', to: 'native standard', reason: 'quota' },
        }),
        dismissNotification: () => ({ ok: true }),
      },
      'assistant_dispatch_task',
      { task: 'do work', roleId: 'coder' },
    )
    expect(fallbackRes.isError).toBe(false)
    expect(JSON.parse(fallbackRes.text)).toMatchObject({
      ok: true,
      fallback: { from: 'ACP cb', to: 'native standard', reason: 'quota' },
    })

    // Live roster change updates MCP listTools dynamically without restarting.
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
        dispatch: { defaultRoleId: 'architect', roles: [ARCH_ROLE, { ...CODER_ROLE, enabled: false }] },
      }
      const mcpRes = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${issuedToken}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      })
      const mcpJson = await mcpRes.json() as { result?: { tools?: Array<{ name: string; inputSchema: { properties: { roleId: { description: string } } } }> } }
      const mcpDispatch = mcpJson.result?.tools?.find(t => t.name === 'assistant_dispatch_task')
      expect(mcpDispatch?.inputSchema.properties.roleId.description).toContain('defaults to "architect"')
      expect(mcpDispatch?.inputSchema.properties.roleId.description).not.toContain('- coder ')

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
      // Mutating live roster after the turn must not alter cached lastTools.
      settings = { dispatch: { roles: [] } }
      expect(runner.currentTools()).toEqual(capturedTools[0])
    } finally {
      setAssistantMcpSeam(undefined)
      runtime.dispose()
    }
  })
})

describe('AssistantTaskTracker role dispatch and automatic backup fallback', () => {
  it('persists role choice overrides, allows direct unlisted targets, and falls back from primary to backup cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ntr-asst-dispatch-'))
    try {
      let seq = 0
      const archived: string[] = []
      const create = vi.fn(async () => ({ sessionId: `dsh-${String(++seq)}` }))
      const prompt = vi.fn(async () => undefined)
      const bindChatAgent = vi.fn()
      const patchChatChoice = vi.fn()
      const selectNativeModel = vi.fn(async () => undefined)

      const tracker = new AssistantTaskTracker({
        filePath: join(dir, 'tasks.json'),
        getSessionController: () => ({ create, prompt }),
        listWorkspaces: () => [{ id: 'ws-1', title: 'Repo', path: dir }],
        getDefaultWorkspaceId: () => 'ws-1',
        getDefaultAgentId: () => undefined,
        getDispatchSettings: () => ({
          defaultRoleId: 'coder',
          roles: [
            CODER_ROLE,
            {
              id: 'missing-primary',
              name: 'Missing Primary',
              primary: { channel: 'acp', agentId: 'deleted-agent' },
              backup: { channel: 'native', agentPreset: 'ptc', model: { provider: 'openai', model: 'gpt-5' } },
            },
          ],
        }),
        hasAgent: id => id === 'cb' || id === 'doubao',
        bindChatAgent,
        patchChatChoice,
        selectNativeModel,
        archiveSession: id => { archived.push(id) },
      })

      // Direct unlisted ACP agent is allowed.
      const direct = await tracker.dispatch({ task: 'quick check', channel: 'acp', agentId: 'doubao' })
      expect(direct.ok).toBe(true)
      expect(bindChatAgent).toHaveBeenCalledWith('dsh-1', 'doubao')

      // Role dispatch persists modelId/effort/mode overrides.
      const roleRes = await tracker.dispatch({ task: 'feature', roleId: 'coder', acpModel: 'm2' })
      expect(roleRes.ok).toBe(true)
      if (roleRes.ok) {
        expect(roleRes.task.roleId).toBe('coder')
        expect(roleRes.fallback).toBeUndefined()
      }
      expect(patchChatChoice).toHaveBeenCalledWith('dsh-2', {
        agentId: 'cb',
        modelId: buildAdapterModelId('cb', 'm2'),
        effort: 'high',
        mode: 'code',
      })

      // Primary fails pre-dispatch validation -> automatically falls back to native backup.
      const fallbackValidation = await tracker.dispatch({ task: 'rescue', roleId: 'missing-primary' })
      expect(fallbackValidation.ok).toBe(true)
      if (fallbackValidation.ok) {
        expect(fallbackValidation.task.channel).toBe('native')
        expect(fallbackValidation.task.roleId).toBe('missing-primary')
        expect(fallbackValidation.fallback).toMatchObject({
          from: 'ACP deleted-agent',
          to: 'native ptc, openai/gpt-5',
        })
      }
      expect(selectNativeModel).toHaveBeenCalledWith('dsh-3', { provider: 'openai', model: 'gpt-5' }, undefined)

      // Primary initial prompt throws before turn settles -> rolls back provisional row, archives orphan, falls back to backup.
      prompt.mockRejectedValueOnce(new Error('quota exceeded'))
      const fallbackPrompt = await tracker.dispatch({ task: 'retry via backup', roleId: 'coder' })
      expect(fallbackPrompt.ok).toBe(true)
      if (fallbackPrompt.ok) {
        expect(fallbackPrompt.task.channel).toBe('native')
        expect(fallbackPrompt.task.roleId).toBe('coder')
        expect(fallbackPrompt.fallback).toMatchObject({
          from: 'ACP cb, model=m1, effort=high, mode=code',
          to: 'native standard, anthropic/claude-sonnet',
          reason: 'quota exceeded',
        })
      }
      expect(archived).toContain('dsh-4')
      expect(tracker.findBySessionId('dsh-4')).toBeUndefined()
      expect(tracker.findBySessionId('dsh-5')?.status).toBe('running')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not fall back after a turn already settled during prompt or during shutdown', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ntr-asst-nofallback-'))
    try {
      let seq = 0
      const create = vi.fn(async () => ({ sessionId: `s-${String(++seq)}` }))
      let tracker!: AssistantTaskTracker
      tracker = new AssistantTaskTracker({
        filePath: join(dir, 'tasks.json'),
        getSessionController: () => ({
          create,
          prompt: async req => {
            tracker.noteTurnEnd(req.sessionId, 'finished', 'ran partial work')
            throw new Error('post-turn disconnect')
          },
        }),
        listWorkspaces: () => [{ id: 'ws-1', title: 'Repo', path: dir }],
        getDefaultWorkspaceId: () => 'ws-1',
        getDefaultAgentId: () => undefined,
        getDispatchSettings: () => ({ defaultRoleId: 'coder', roles: [CODER_ROLE] }),
        hasAgent: () => true,
        bindChatAgent: () => {},
      })

      const settled = await tracker.dispatch({ task: 'partial', roleId: 'coder' })
      expect(settled.ok).toBe(false)
      expect(create).toHaveBeenCalledTimes(1)
      expect(tracker.findBySessionId('s-1')?.status).toBe('finished')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('preserves settled history rows on primary rollback, reports both errors when backup fails, and sanitizes delegate imports', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ntr-asst-review-'))
    try {
      // Malformed/oversized delegate entries are clamped so the full role patch stays valid.
      const imported = buildRolesFromDelegate(
        [{ id: 'cb', title: 'CodeBuddy' }],
        {
          agentDefaults: {
            cb: {
              identity: '😀'.repeat(80),
              description: 'x'.repeat(500),
              model: 'm'.repeat(300),
              effort: 'high',
            },
          },
        },
        [],
      )
      expect(imported.importedCount).toBe(1)
      expect(validateAssistantSettingsPatch({ dispatch: { roles: imported.roles } }).ok).toBe(true)
      expect(imported.roles[0].primary.channel).toBe('acp')
      if (imported.roles[0].primary.channel === 'acp') {
        expect(imported.roles[0].primary.model).toBeUndefined()
        expect(imported.roles[0].primary.effort).toBe('high')
      }

      // When both primary and backup fail, return both reasons and do not evict older settled rows.
      let seq = 0
      const tracker = new AssistantTaskTracker({
        filePath: join(dir, 'tasks.json'),
        getSessionController: () => ({
          create: async () => ({ sessionId: `b-${String(++seq)}` }),
          prompt: async req => {
            if (req.sessionId === 'b-1') throw new Error('primary down')
            if (req.sessionId === 'b-2') throw new Error('backup down')
          },
        }),
        listWorkspaces: () => [{ id: 'ws-1', title: 'Repo', path: dir }],
        getDefaultWorkspaceId: () => 'ws-1',
        getDefaultAgentId: () => undefined,
        getDispatchSettings: () => ({ defaultRoleId: 'coder', roles: [CODER_ROLE] }),
        hasAgent: () => true,
        bindChatAgent: () => {},
        archiveSession: () => {},
      })
      const bothFail = await tracker.dispatch({ task: 'fail twice', roleId: 'coder' })
      expect(bothFail.ok).toBe(false)
      if (!bothFail.ok) {
        expect(bothFail.message).toContain('backup down')
        expect(bothFail.message).toContain('primary down')
      }
      expect(tracker.findBySessionId('b-1')).toBeUndefined()
      expect(tracker.findBySessionId('b-2')?.status).toBe('failed')

      // Invalid roleId shape fails as invalid_params in request validator.
      expect(validateAssistantDispatchRequest({ task: 'x', roleId: 'BAD ROLE' }).ok).toBe(false)
      // Native empty preset/effort rejected symmetrically with ACP.
      expect(validateAssistantSettingsPatch({
        dispatch: { roles: [{ id: 'n1', name: 'N1', primary: { channel: 'native', agentPreset: '   ' } }] },
      }).ok).toBe(false)
      expect(validateAssistantSettingsPatch({
        dispatch: { roles: [{ id: 'n2', name: 'N2', primary: { channel: 'native', effort: '   ' } }] },
      }).ok).toBe(false)

      // Concurrency cap holds across primary rollback + concurrent dispatch.
      const capDir = mkdtempSync(join(tmpdir(), 'ntr-asst-cap-'))
      try {
        let capSeq = 0
        let releaseFirstPrompt!: (err: Error) => void
        const capTracker = new AssistantTaskTracker({
          filePath: join(capDir, 'tasks.json'),
          getSessionController: () => ({
            create: async () => ({ sessionId: `c-${String(++capSeq)}` }),
            prompt: req => req.sessionId === 'c-1'
              ? new Promise<void>((_, reject) => { releaseFirstPrompt = reject })
              : Promise.resolve(),
          }),
          listWorkspaces: () => [{ id: 'ws-1', title: 'Repo', path: capDir }],
          getDefaultWorkspaceId: () => 'ws-1',
          getDefaultAgentId: () => undefined,
          getDispatchSettings: () => ({ defaultRoleId: 'coder', roles: [CODER_ROLE] }),
          hasAgent: () => true,
          bindChatAgent: () => {},
          archiveSession: () => {},
        })
        const first = capTracker.dispatch({ task: 'slot-1', roleId: 'coder' })
        await vi.waitFor(() => { expect(releaseFirstPrompt).toBeTypeOf('function') })
        // Fill remaining 7 slots.
        for (let i = 0; i < 7; i++) {
          expect((await capTracker.dispatch({ task: `fill-${String(i)}`, roleId: 'coder' })).ok).toBe(true)
        }
        expect(capTracker.activeCount()).toBe(8)
        // A 9th dispatch is rejected while slot-1 is rolling back to backup.
        const ninth = await capTracker.dispatch({ task: 'overflow', roleId: 'coder' })
        expect(ninth).toMatchObject({ ok: false, error: 'capacity_exceeded' })
        releaseFirstPrompt(new Error('primary transient'))
        const firstDone = await first
        expect(firstDone.ok).toBe(true)
        expect(capTracker.activeCount()).toBe(8)
      } finally {
        rmSync(capDir, { recursive: true, force: true })
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
