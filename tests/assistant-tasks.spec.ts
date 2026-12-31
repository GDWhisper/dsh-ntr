import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssistantTaskTracker, type HostSessionControllerLike } from '../src/bridge/assistant-tasks.ts'
import { ASSISTANT_MAX_ACTIVE_TASKS } from '../src/protocol/assistant.ts'

describe('AssistantTaskTracker', () => {
  let dir: string
  let filePath: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-asst-tasks-'))
    filePath = join(dir, 'assistant-tasks.json')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('creates a real top-level NTR session in the workspace, binds agent before prompt, persists, and settles once', async () => {
    const order: string[] = []
    let seq = 0
    const controller: HostSessionControllerLike = {
      create: vi.fn(async req => {
        order.push(`create:${String(req.workspaceId)}:${String(req.agentPreset)}`)
        return { sessionId: `session-${String(++seq)}`, agentPreset: 'acp' }
      }),
      rename: vi.fn(async req => {
        order.push(`rename:${req.sessionId}:${req.title}`)
      }),
      prompt: vi.fn(async req => {
        order.push(`prompt:${req.sessionId}`)
        return { accepted: true }
      }),
    }
    const onTaskSettled = vi.fn()
    const tracker = new AssistantTaskTracker({
      filePath,
      getSessionController: () => controller,
      listWorkspaces: () => [{ id: 'ws-1', title: 'App', path: '/repo/app' }],
      getDefaultWorkspaceId: () => 'ws-1',
      getDefaultAgentId: () => 'pi',
      getDispatchSettings: () => ({
        defaultRoleId: 'default',
        roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'pi' } }],
      }),
      hasAgent: id => id === 'pi',
      bindChatAgent: (sid, aid) => { order.push(`bind:${sid}:${aid}`) },
      onTaskSettled,
      now: () => 5000,
    })

    const res = await tracker.dispatch({ task: 'Run lint and fix failures' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(order).toEqual([
      'create:ws-1:acp',
      'rename:session-1:Run lint and fix failures',
      'bind:session-1:pi',
      'prompt:session-1',
    ])
    expect(tracker.noteTurnEnd('session-1', 'finished', 'All green')).toBe(true)
    // Duplicate turn/end on the same session must not settle twice.
    expect(tracker.noteTurnEnd('session-1', 'failed', 'later')).toBe(false)
    expect(onTaskSettled).toHaveBeenCalledTimes(1)
    expect(onTaskSettled).toHaveBeenCalledWith(expect.objectContaining({ status: 'finished', summary: 'All green' }))

    // Reloaded tracker preserves the settled task history.
    const reloaded = new AssistantTaskTracker({
      filePath,
      getSessionController: () => controller,
      listWorkspaces: () => [],
      getDefaultWorkspaceId: () => undefined,
      getDefaultAgentId: () => undefined,
      hasAgent: () => false,
      bindChatAgent: () => {},
    })
    expect(reloaded.list()).toHaveLength(1)
    expect(reloaded.list()[0]).toMatchObject({ sessionId: 'session-1', status: 'finished', summary: 'All green' })
  })

  it('rejects missing controller, invalid workspaces, unavailable agent, and enforces the 8-task cap', async () => {
    const noCtrl = new AssistantTaskTracker({
      filePath,
      getSessionController: () => undefined,
      listWorkspaces: () => [{ id: 'ws-1', title: 'App', path: '/repo/app' }],
      getDefaultWorkspaceId: () => 'ws-1',
      getDefaultAgentId: () => 'pi',
      getDispatchSettings: () => ({
        defaultRoleId: 'default',
        roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'pi' } }],
      }),
      hasAgent: () => true,
      bindChatAgent: () => {},
    })
    expect(await noCtrl.dispatch({ task: 'x' })).toMatchObject({ ok: false, error: 'dispatch_unavailable' })

    let seq = 0
    const controller: HostSessionControllerLike = {
      create: vi.fn(async () => ({ sessionId: `s-${String(++seq)}` })),
      prompt: vi.fn(async () => ({ accepted: true })),
    }
    const tracker = new AssistantTaskTracker({
      filePath,
      getSessionController: () => controller,
      listWorkspaces: () => [{ id: 'ws-1', title: 'App', path: '/repo/app' }],
      getDefaultWorkspaceId: () => undefined,
      getDefaultAgentId: () => 'pi',
      getDispatchSettings: () => ({
        defaultRoleId: 'default',
        roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'pi' } }],
      }),
      hasAgent: id => id === 'pi',
      bindChatAgent: () => {},
    })

    expect(await tracker.dispatch({ task: 'x' })).toMatchObject({ ok: false, error: 'workspace_required' })
    expect(await tracker.dispatch({ task: 'x', workspaceId: 'evil' })).toMatchObject({ ok: false, error: 'workspace_not_found' })
    expect(await tracker.dispatch({ task: 'x', workspaceId: 'ws-1', agentId: 'missing' })).toMatchObject({ ok: false, error: 'agent_unavailable' })

    for (let i = 0; i < ASSISTANT_MAX_ACTIVE_TASKS; i++) {
      expect((await tracker.dispatch({ task: `task ${String(i)}`, workspaceId: 'ws-1' })).ok).toBe(true)
    }
    expect(await tracker.dispatch({ task: 'overflow', workspaceId: 'ws-1' })).toMatchObject({ ok: false, error: 'capacity_exceeded' })
  })

  it('allows all 8 concurrent slow prompts without double-counting, reconciles stale running on reload, and respects dispose mid-create', async () => {
    let seq = 0
    const resolvers: Array<() => void> = []
    const slowController: HostSessionControllerLike = {
      create: vi.fn(async () => ({ sessionId: `slow-${String(++seq)}` })),
      prompt: vi.fn(async () => new Promise<void>(resolve => { resolvers.push(resolve) })),
    }
    const tracker = new AssistantTaskTracker({
      filePath,
      getSessionController: () => slowController,
      listWorkspaces: () => [{ id: 'ws-1', title: 'App', path: '/repo/app' }],
      getDefaultWorkspaceId: () => 'ws-1',
      getDefaultAgentId: () => 'pi',
      getDispatchSettings: () => ({
        defaultRoleId: 'default',
        roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'pi' } }],
      }),
      hasAgent: () => true,
      bindChatAgent: () => {},
    })
    const pending = Array.from({ length: ASSISTANT_MAX_ACTIVE_TASKS }, (_, i) => tracker.dispatch({ task: `slow ${String(i)}` }))
    await vi.waitFor(() => { expect(resolvers).toHaveLength(ASSISTANT_MAX_ACTIVE_TASKS) })
    for (const r of resolvers) r()
    const results = await Promise.all(pending)
    expect(results.every(r => r.ok)).toBe(true)

    // Reloading persisted 'running' tasks reconciles them to aborted so capacity resets to 0.
    const reloaded = new AssistantTaskTracker({
      filePath,
      getSessionController: () => slowController,
      listWorkspaces: () => [{ id: 'ws-1', title: 'App', path: '/repo/app' }],
      getDefaultWorkspaceId: () => 'ws-1',
      getDefaultAgentId: () => 'pi',
      getDispatchSettings: () => ({
        defaultRoleId: 'default',
        roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'pi' } }],
      }),
      hasAgent: () => true,
      bindChatAgent: () => {},
    })
    expect(reloaded.activeCount()).toBe(0)
    expect(reloaded.list().every(t => t.status === 'aborted')).toBe(true)

    // dispose() while create() is in flight prevents bindChatAgent/prompt() and archives the blank session.
    let releaseCreate!: () => void
    const archivedLate: string[] = []
    const bindChatAgent = vi.fn()
    const prompt = vi.fn(async () => ({ accepted: true }))
    const disposing = new AssistantTaskTracker({
      filePath,
      getSessionController: () => ({
        create: async () => {
          await new Promise<void>(resolve => { releaseCreate = resolve })
          return { sessionId: 'late-s' }
        },
        prompt,
      }),
      listWorkspaces: () => [{ id: 'ws-1', title: 'App', path: '/repo/app' }],
      getDefaultWorkspaceId: () => 'ws-1',
      getDefaultAgentId: () => 'pi',
      getDispatchSettings: () => ({
        defaultRoleId: 'default',
        roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'pi' } }],
      }),
      hasAgent: () => true,
      bindChatAgent,
      archiveSession: id => { archivedLate.push(id) },
    })
    const inflight = disposing.dispatch({ task: 'cancelled on unload' })
    await vi.waitFor(() => { expect(releaseCreate).toBeTypeOf('function') })
    disposing.dispose()
    releaseCreate()
    expect(await inflight).toMatchObject({ ok: false, error: 'dispatch_unavailable' })
    expect(bindChatAgent).not.toHaveBeenCalled()
    expect(prompt).not.toHaveBeenCalled()
    expect(archivedLate).toEqual(['late-s'])
  })

  it('archives orphan sessions created before setup fails, retains failed prompts, and warns on corrupt or unsupported task files', async () => {
    const archived: string[] = []
    const bindFail = new AssistantTaskTracker({
      filePath,
      getSessionController: () => ({
        create: async () => ({ sessionId: 'orphan-1' }),
        prompt: async () => ({ accepted: true }),
      }),
      listWorkspaces: () => [{ id: 'ws-1', title: 'App', path: '/repo/app' }],
      getDefaultWorkspaceId: () => 'ws-1',
      getDefaultAgentId: () => 'pi',
      getDispatchSettings: () => ({
        defaultRoleId: 'default',
        roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'pi' } }],
      }),
      hasAgent: () => true,
      bindChatAgent: () => { throw new Error('bind failed') },
      archiveSession: id => { archived.push(id) },
    })
    expect(await bindFail.dispatch({ task: 'will fail bind' })).toMatchObject({ ok: false, error: 'provider_error', message: 'bind failed' })
    expect(archived).toEqual(['orphan-1'])
    expect(bindFail.list()).toHaveLength(0)

    // Throwing prompt() after task registration keeps the failed row instead of archiving it.
    const promptFail = new AssistantTaskTracker({
      filePath: join(dir, 'prompt-fail-tasks.json'),
      getSessionController: () => ({
        create: async () => ({ sessionId: 'prompt-fail-1' }),
        prompt: async () => { throw new Error('prompt boom') },
      }),
      listWorkspaces: () => [{ id: 'ws-1', title: 'App', path: '/repo/app' }],
      getDefaultWorkspaceId: () => 'ws-1',
      getDefaultAgentId: () => 'pi',
      getDispatchSettings: () => ({
        defaultRoleId: 'default',
        roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'pi' } }],
      }),
      hasAgent: () => true,
      bindChatAgent: () => {},
      archiveSession: id => { archived.push(id) },
    })
    expect(await promptFail.dispatch({ task: 'will fail prompt' })).toMatchObject({ ok: false, error: 'provider_error', message: 'prompt boom' })
    expect(archived).toEqual(['orphan-1'])
    expect(promptFail.list()).toMatchObject([{ sessionId: 'prompt-fail-1', status: 'failed', summary: 'prompt boom' }])

    const warnings: string[] = []
    const corruptPath = join(dir, 'corrupt-tasks.json')
    writeFileSync(corruptPath, '{bad json', 'utf8')
    new AssistantTaskTracker({
      filePath: corruptPath,
      getSessionController: () => undefined,
      listWorkspaces: () => [],
      getDefaultWorkspaceId: () => undefined,
      getDefaultAgentId: () => undefined,
      hasAgent: () => false,
      bindChatAgent: () => {},
      onWarning: msg => { warnings.push(msg) },
    })
    const unsupportedPath = join(dir, 'unsupported-tasks.json')
    writeFileSync(unsupportedPath, JSON.stringify({ version: 99, tasks: [] }), 'utf8')
    new AssistantTaskTracker({
      filePath: unsupportedPath,
      getSessionController: () => undefined,
      listWorkspaces: () => [],
      getDefaultWorkspaceId: () => undefined,
      getDefaultAgentId: () => undefined,
      hasAgent: () => false,
      bindChatAgent: () => {},
      onWarning: msg => { warnings.push(msg) },
    })
    expect(warnings).toHaveLength(2)
    expect(warnings[0]).toContain('corrupt')
    expect(warnings[1]).toContain('unsupported')
  })

  it('uses resolveFallbackWorkspace lazily when workspaceId is omitted, respects ask-only, and never swaps stale custom workspace', async () => {
    const controller: HostSessionControllerLike = {
      create: vi.fn(async req => ({ sessionId: `gen-${String(req.workspaceId)}` })),
      prompt: vi.fn(async () => ({ accepted: true })),
    }
    const resolveFallback = vi.fn(async () => ({
      id: 'ws-general',
      title: 'NTR 通用',
      path: join(dir, 'general'),
      isGeneral: true as const,
    }))
    let askOnly = false
    let customDefault: string | undefined
    const tracker = new AssistantTaskTracker({
      filePath,
      getSessionController: () => controller,
      listWorkspaces: () => [{ id: 'ws-1', title: 'App', path: '/repo/app' }],
      getDefaultWorkspaceId: () => customDefault,
      isFallbackAskOnly: () => askOnly,
      resolveFallbackWorkspace: resolveFallback,
      getDefaultAgentId: () => 'pi',
      getDispatchSettings: () => ({
        defaultRoleId: 'default',
        roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'pi' } }],
      }),
      hasAgent: () => true,
      bindChatAgent: () => {},
    })

    // Invalid role fails before lazily creating/registering the fallback workspace.
    expect(await tracker.dispatch({ task: 'bad', roleId: 'missing-role' })).toMatchObject({ ok: false, error: 'agent_unavailable' })
    expect(resolveFallback).not.toHaveBeenCalled()

    // Ask-only refuses auto-fallback.
    askOnly = true
    expect(await tracker.dispatch({ task: 'misc lookup' })).toMatchObject({ ok: false, error: 'workspace_required' })
    expect(resolveFallback).not.toHaveBeenCalled()

    // Stale explicit custom fallback does NOT silently redirect to general.
    askOnly = false
    customDefault = 'gone-ws'
    expect(await tracker.dispatch({ task: 'misc lookup' })).toMatchObject({ ok: false, error: 'workspace_not_found' })
    expect(resolveFallback).not.toHaveBeenCalled()

    // Unset fallback resolves to built-in general workspace.
    customDefault = undefined
    const okRes = await tracker.dispatch({ task: 'check disk usage' })
    expect(okRes.ok).toBe(true)
    expect(resolveFallback).toHaveBeenCalledTimes(1)
    if (okRes.ok) {
      expect(okRes.task.workspaceId).toBe('ws-general')
      expect(okRes.task.workspaceTitle).toBe('NTR 通用')
    }
  })

  it('returns workspace_required when resolveFallbackWorkspace throws or returns undefined', async () => {
    const controller: HostSessionControllerLike = {
      create: vi.fn(async () => ({ sessionId: 'unused' })),
      prompt: vi.fn(async () => ({ accepted: true })),
    }
    const failing = new AssistantTaskTracker({
      filePath,
      getSessionController: () => controller,
      listWorkspaces: () => [],
      getDefaultWorkspaceId: () => undefined,
      resolveFallbackWorkspace: async () => { throw new Error('disk full') },
      getDefaultAgentId: () => 'pi',
      getDispatchSettings: () => ({
        defaultRoleId: 'default',
        roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'pi' } }],
      }),
      hasAgent: () => true,
      bindChatAgent: () => {},
    })
    const res = await failing.dispatch({ task: 'lookup' })
    expect(res).toMatchObject({ ok: false, error: 'workspace_required' })
    if (!res.ok) expect(res.message).toContain('disk full')

    const missing = new AssistantTaskTracker({
      filePath,
      getSessionController: () => controller,
      listWorkspaces: () => [],
      getDefaultWorkspaceId: () => undefined,
      resolveFallbackWorkspace: async () => undefined,
      getDefaultAgentId: () => 'pi',
      getDispatchSettings: () => ({
        defaultRoleId: 'default',
        roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'pi' } }],
      }),
      hasAgent: () => true,
      bindChatAgent: () => {},
    })
    expect(await missing.dispatch({ task: 'lookup' })).toMatchObject({ ok: false, error: 'workspace_required' })
    expect(missing.activeCount()).toBe(0)

    const resolveFallback = vi.fn(async () => ({
      id: 'ws-general',
      title: 'NTR 通用',
      path: join(dir, 'general'),
      isGeneral: true as const,
    }))
    const staticFail = new AssistantTaskTracker({
      filePath,
      getSessionController: () => controller,
      listWorkspaces: () => [],
      getDefaultWorkspaceId: () => undefined,
      resolveFallbackWorkspace: resolveFallback,
      getDefaultAgentId: () => 'pi',
      getDispatchSettings: () => ({
        defaultRoleId: 'default',
        roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'unavailable-agent' } }],
      }),
      hasAgent: () => false,
      bindChatAgent: () => {},
    })
    expect(await staticFail.dispatch({ task: 'lookup' })).toMatchObject({ ok: false, error: 'agent_unavailable' })
    expect(resolveFallback).not.toHaveBeenCalled()

    let release!: (ws: { id: string; title: string; path: string; isGeneral: true }) => void
    const slowTracker = new AssistantTaskTracker({
      filePath,
      getSessionController: () => controller,
      listWorkspaces: () => [],
      getDefaultWorkspaceId: () => undefined,
      resolveFallbackWorkspace: () => new Promise(resolve => { release = resolve }),
      getDefaultAgentId: () => 'pi',
      getDispatchSettings: () => ({
        defaultRoleId: 'default',
        roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'pi' } }],
      }),
      hasAgent: () => true,
      bindChatAgent: () => {},
    })
    const pending = slowTracker.dispatch({ task: 'slow lookup' })
    expect(slowTracker.activeCount()).toBe(1)
    slowTracker.dispose()
    release({ id: 'ws-general', title: 'NTR 通用', path: join(dir, 'general'), isGeneral: true })
    expect(await pending).toMatchObject({ ok: false, error: 'dispatch_unavailable' })
    expect(slowTracker.activeCount()).toBe(0)
  })
})
