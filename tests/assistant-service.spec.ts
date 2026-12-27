import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_ASSISTANT_SETTINGS, type AssistantSettings } from '../src/protocol/assistant.ts'
import { AssistantBindingStore } from '../src/bridge/assistant-store.ts'
import { AssistantService, type AssistantAcpPort } from '../src/bridge/assistant-service.ts'

function createFakePort(overrides: Partial<AssistantAcpPort> = {}) {
  let seq = 0
  const calls: string[] = []
  const optionsBySession = new Map<string, { configOptions?: unknown[] }>()
  const port: AssistantAcpPort = {
    defOf: id => (id === 'a1' || id === 'a2' ? { id, command: `${id}-cli` } : undefined),
    resolvedDefaultAgent: () => 'a1',
    startSession: vi.fn(async (agentId: string, cwd: string, opts) => {
      calls.push(`start:${agentId}:${String(opts?.hidden)}`)
      const sessionId = `host-${String(++seq)}`
      optionsBySession.set(sessionId, {
        configOptions: [
          { id: 'model', category: 'model', type: 'select', currentValue: 'm1', options: [{ value: 'm1' }, { value: 'm2' }] },
          { id: 'thought', category: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'low' }, { value: 'high' }] },
        ],
      })
      return { sessionId, cwd }
    }),
    ensureLive: vi.fn(async (sessionId: string) => {
      calls.push(`resume:${sessionId}`)
    }),
    acpSessionId: sessionId => `acp-${sessionId}`,
    sessionOptions: sessionId => optionsBySession.get(sessionId),
    setConfigOption: vi.fn(async (sessionId: string, configId: string, value: string) => {
      calls.push(`cfg:${sessionId}:${configId}=${value}`)
    }),
    prompt: vi.fn(async (sessionId: string, text: string) => {
      calls.push(`prompt:${sessionId}:${text}`)
      return { turnId: 'turn-1' }
    }),
    cancel: vi.fn(async (sessionId: string) => {
      calls.push(`cancel:${sessionId}`)
    }),
    closeSession: vi.fn(async (sessionId: string) => {
      calls.push(`close:${sessionId}`)
    }),
    ...overrides,
  }
  return { port, calls, optionsBySession }
}

describe('AssistantService', () => {
  let dir: string
  let store: AssistantBindingStore
  let settings: AssistantSettings
  let wsDir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-assistant-svc-'))
    store = new AssistantBindingStore(join(dir, 'assistant-bindings.json'))
    wsDir = join(dir, 'workspaces', 'assistant')
    settings = { ...DEFAULT_ASSISTANT_SETTINGS }
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('starts one hidden session, hides it from SSE, resumes after restart, and rotates on route change', async () => {
    const { port, calls } = createFakePort()
    const svc = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
      now: () => 1000,
    })

    expect(svc.getBindingView()).toMatchObject({ state: 'ready', agentId: 'a1' })
    const r1 = await svc.sendPrompt('hello')
    expect(r1).toEqual({ ok: true, sessionId: 'host-1', turnId: 'turn-1' })
    expect(svc.hidesSession('host-1')).toBe(true)
    expect(calls).toEqual(['start:a1:true', 'prompt:host-1:hello'])
    // Release the turn latch just like the bridge emits turn/end.
    svc.noteTurnEnd('host-1', 'turn-1')

    // Simulate host restart: new service instance loads persisted binding and calls ensureLive.
    const restarted = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
      now: () => 2000,
    })
    expect(restarted.hidesSession('host-1')).toBe(true)
    expect(restarted.getBindingView().state).toBe('released')
    const r2 = await restarted.sendPrompt('again')
    expect(r2).toEqual({ ok: true, sessionId: 'host-1', turnId: 'turn-1' })
    expect(calls.slice(2)).toEqual(['resume:host-1', 'prompt:host-1:again'])
    restarted.noteTurnEnd('host-1', 'turn-1')

    // Changing override agent/model/effort rotates the hidden session cleanly.
    settings = { ...settings, overrideAgentId: 'a2', overrideModel: 'm2', overrideEffort: 'high' }
    const r3 = await restarted.sendPrompt('switch')
    expect(r3).toEqual({ ok: true, sessionId: 'host-2', turnId: 'turn-1' })
    expect(restarted.hidesSession('host-1')).toBe(false)
    expect(restarted.hidesSession('host-2')).toBe(true)
    expect(calls.slice(4)).toEqual([
      'close:host-1',
      'start:a2:true',
      'cfg:host-2:model=m2',
      'cfg:host-2:thought=high',
      'prompt:host-2:switch',
    ])
  })

  it('keeps turn latched after prompt returns until noteTurnEnd, ignores unknown_session on close, and clears dead binding on noteClosed', async () => {
    const { port } = createFakePort({
      closeSession: vi.fn(async () => { throw Object.assign(new Error('unknown_session: gone'), { code: 'unknown_session' }) }),
    })
    const svc = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
    })

    const sent = await svc.sendPrompt('background')
    expect(sent).toEqual({ ok: true, sessionId: 'host-1', turnId: 'turn-1' })
    // BridgeRpcService.prompt returned immediately, so overlapping calls must stay blocked until noteTurnEnd.
    expect(await svc.sendPrompt('overlap')).toMatchObject({ ok: false, error: 'turn_in_flight' })
    expect(await svc.reset()).toMatchObject({ ok: false, error: 'turn_in_flight' })

    svc.noteTurnEnd('host-1', 'turn-1')
    expect(await svc.reset()).toEqual({ ok: true })
    expect(store.get()).toBeUndefined()
    expect(svc.hidesSession('host-1')).toBe(false)

    // Genuine close clears the persisted binding so the next prompt starts fresh.
    await svc.sendPrompt('reopen')
    svc.noteClosed('host-2')
    expect(store.get()).toBeUndefined()
    expect(svc.hidesSession('host-2')).toBe(false)
  })

  it('keeps orphan hidden on save+close failure and handles rotation/delete failures cleanly', async () => {
    let failClose = true
    const { port } = createFakePort({
      closeSession: vi.fn(async () => {
        if (failClose) throw new Error('close boom')
      }),
    })
    const saveSpy = vi.spyOn(store, 'save').mockReturnValueOnce({ ok: false, error: 'persist_failed', message: 'disk full' })
    const svc = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
    })

    const failed = await svc.sendPrompt('hi')
    expect(failed).toMatchObject({ ok: false, error: 'persist_failed' })
    // Orphan must remain hidden until a later reap succeeds.
    expect(svc.hidesSession('host-1')).toBe(true)
    saveSpy.mockRestore()
    failClose = false
    expect(await svc.sendPrompt('retry')).toEqual({ ok: true, sessionId: 'host-2', turnId: 'turn-1' })
    expect(svc.hidesSession('host-1')).toBe(false)
    svc.noteTurnEnd('host-2', 'turn-1')

    // Reset clears live pointer even if binding delete fails (while keeping id hidden).
    const delSpy = vi.spyOn(store, 'delete').mockReturnValueOnce({ ok: false, error: 'persist_failed', message: 'ro' })
    expect(await svc.reset()).toMatchObject({ ok: false, error: 'persist_failed' })
    expect(svc.hidesSession('host-2')).toBe(true)
    expect(svc.getBindingView().state).toBe('released')
    delSpy.mockRestore()
  })

  it('refuses unavailable agent, model, or effort explicitly without falling back or sending prompt', async () => {
    const { port } = createFakePort({ resolvedDefaultAgent: () => undefined })
    const svc = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
    })

    expect(svc.getBindingView().state).toBe('unconfigured')
    expect(await svc.sendPrompt('hi')).toMatchObject({ ok: false, error: 'unconfigured' })

    settings = { ...settings, overrideAgentId: 'ghost' }
    expect(await svc.sendPrompt('hi')).toMatchObject({ ok: false, error: 'agent_unavailable' })

    settings = { ...settings, overrideAgentId: 'a1', overrideModel: 'missing-model' }
    const badModel = await svc.sendPrompt('hi')
    expect(badModel).toMatchObject({ ok: false, error: 'model_unavailable' })
    expect(port.prompt).not.toHaveBeenCalled()

    settings = { ...settings, overrideAgentId: 'a1', overrideModel: 'm1', overrideEffort: 'extreme' }
    const badEffort = await svc.sendPrompt('hi')
    expect(badEffort).toMatchObject({ ok: false, error: 'effort_unavailable' })
    expect(port.prompt).not.toHaveBeenCalled()

    // Error scoped to previous route must not leak onto a new route.
    settings = { ...settings, overrideAgentId: 'a2', overrideModel: undefined, overrideEffort: undefined }
    expect(svc.getBindingView()).toMatchObject({ state: 'ready', agentId: 'a2' })
  })

  it('rejects overlapping prompts and reset while a turn is in flight, and resets cleanly afterwards', async () => {
    let releasePrompt!: () => void
    const { port } = createFakePort({
      prompt: vi.fn(async () => {
        await new Promise<void>(resolve => { releasePrompt = resolve })
        return { turnId: 'turn-slow' }
      }),
    })
    const svc = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
    })

    const first = svc.sendPrompt('first')
    await vi.waitFor(() => { expect(releasePrompt).toBeTypeOf('function') })
    expect(await svc.sendPrompt('second')).toMatchObject({ ok: false, error: 'turn_in_flight' })
    expect(await svc.reset()).toMatchObject({ ok: false, error: 'turn_in_flight' })

    releasePrompt()
    expect(await first).toEqual({ ok: true, sessionId: 'host-1', turnId: 'turn-slow' })
    svc.noteTurnEnd('host-1', 'turn-slow')
    expect(await svc.reset()).toEqual({ ok: true })
    expect(svc.hidesSession('host-1')).toBe(false)
    expect(store.get()).toBeUndefined()
  })

  it('tracks streamed assistant messages, finalizes terminal statuses, ignores child chunks, and clears on reset', async () => {
    const { port } = createFakePort()
    const svc = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
      now: () => 2000,
    })

    expect(await svc.sendPrompt('summarize')).toMatchObject({ ok: true, sessionId: 'host-1', turnId: 'turn-1' })
    expect(svc.getMessages()).toHaveLength(2)
    expect(svc.getMessages()[1]).toMatchObject({ role: 'assistant', text: '', status: 'streaming' })

    expect(svc.noteUpdate('other-session', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'bad' } })).toBe(false)
    expect(svc.noteUpdate('host-1', { sessionUpdate: 'agent_message_chunk', _meta: { 'codebuddy.ai/parentToolCallId': 't-1' }, content: { type: 'text', text: 'nested' } })).toBe(false)
    expect(svc.noteUpdate('host-1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello ' } })).toBe(true)
    expect(svc.noteUpdate('host-1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world' } })).toBe(true)

    svc.noteTurnEnd('host-1', 'turn-1')
    expect(svc.getMessages()[1]).toMatchObject({ text: 'Hello world', status: 'done' })

    expect(await svc.sendPrompt('fail')).toMatchObject({ ok: true })
    svc.noteTurnEnd('host-1', 'turn-1', undefined, 'boom')
    expect(svc.getMessages()[3]).toMatchObject({ text: 'boom', status: 'error' })

    expect(await svc.reset()).toEqual({ ok: true })
    expect(svc.getMessages()).toEqual([])
  })

  it('invalidates only the matching ACP session binding', async () => {
    const { port } = createFakePort()
    const svc = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
      now: () => 3000,
    })

    await svc.sendPrompt('hi')
    expect(svc.invalidateByAcpSessionId('a1', 'wrong-acp')).toBe(false)
    expect(store.get()).toBeDefined()
    expect(svc.invalidateByAcpSessionId('a1', 'acp-host-1')).toBe(true)
    expect(store.get()).toBeUndefined()
    expect(svc.hidesSession('host-1')).toBe(false)
  })

  it('closes cancelled mid-start session without persisting, blocks overlapping reset, and clears messages on route rotation', async () => {
    let releaseStart!: () => void
    const closed: string[] = []
    const { port } = createFakePort({
      startSession: vi.fn(async (_agentId: string, cwd: string) => {
        if (releaseStart === undefined) {
          await new Promise<void>(resolve => { releaseStart = resolve })
          return { sessionId: 'late-start', cwd }
        }
        return { sessionId: 'clean-start', cwd }
      }),
      closeSession: vi.fn(async (sessionId: string) => {
        closed.push(sessionId)
      }),
    })
    const svc = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
      now: () => 4000,
    })

    const p = svc.sendPrompt('start me')
    await vi.waitFor(() => { expect(releaseStart).toBeTypeOf('function') })
    await svc.cancel()
    releaseStart()
    expect(await p).toMatchObject({ ok: false, error: 'cancelled' })
    expect(closed).toContain('late-start')
    expect(store.get()).toBeUndefined()
    expect(svc.hidesSession('late-start')).toBe(false)

    // Route rotation clears previous session's messages.
    expect(await svc.sendPrompt('hello a1')).toMatchObject({ ok: true, sessionId: 'clean-start' })
    svc.noteTurnEnd('clean-start', 'turn-1')
    expect(svc.getMessages()).toHaveLength(2)
    settings = { ...settings, overrideAgentId: 'a2' }
    expect(await svc.sendPrompt('hello a2')).toMatchObject({ ok: true })
    expect(svc.getMessages()).toHaveLength(2)
    expect(svc.getMessages()[0]).toMatchObject({ role: 'user', text: 'hello a2' })
  })

  it('invalidates only the deleted agent binding, aborts mid-override sends on invalidation, and records cancelled task notices', async () => {
    let releaseOverride!: () => void
    const prompt = vi.fn(async () => ({ turnId: 't-1' }))
    const { port } = createFakePort({
      setConfigOption: vi.fn(async () => {
        await new Promise<void>(resolve => { releaseOverride = resolve })
      }),
      prompt,
    })
    const svc = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
      now: () => 5000,
    })
    settings = { ...settings, overrideAgentId: 'a1', overrideModel: 'm2' }
    const inflight = svc.sendPrompt('hello')
    await vi.waitFor(() => { expect(releaseOverride).toBeTypeOf('function') })
    expect(svc.invalidateAgent('other-agent')).toBe(false)
    expect(store.get()).toBeDefined()
    expect(svc.invalidateAgent('a1')).toBe(true)
    expect(store.get()).toBeUndefined()
    releaseOverride()
    expect(await inflight).toMatchObject({ ok: false, error: 'cancelled' })
    expect(prompt).not.toHaveBeenCalled()

    svc.noteTaskNotice('Task aborted by host restart', 'cancelled')
    expect(svc.getMessages().at(-1)).toMatchObject({
      role: 'assistant',
      status: 'cancelled',
      text: 'Task aborted by host restart',
    })
  })

  it('sends attachment-only prompts as ContentBlock[] and strips raw base64 from message views', async () => {
    const prompt = vi.fn(async () => ({ turnId: 't-att' }))
    const { port } = createFakePort({ prompt })
    const svc = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
      now: () => 6000,
    })

    const rawBytes = Buffer.from('note body', 'utf-8')
    const base64 = rawBytes.toString('base64')
    const res = await svc.sendPrompt('', [
      { kind: 'file', name: 'note.txt', mimeType: 'text/plain', data: base64, bytes: rawBytes.byteLength },
    ])
    expect(res).toMatchObject({ ok: true, turnId: 't-att' })
    expect(prompt).toHaveBeenCalledTimes(1)
    const sentPayload = (prompt.mock.calls[0] as unknown as [string, unknown[]])[1]
    expect(Array.isArray(sentPayload)).toBe(true)
    expect(sentPayload.some(block => (block as { type?: string }).type === 'resource')).toBe(true)

    const userMsg = svc.getMessages()[0]
    expect(userMsg).toMatchObject({
      role: 'user',
      text: '',
      attachments: [{ kind: 'file', name: 'note.txt', mimeType: 'text/plain', bytes: rawBytes.byteLength }],
    })
    expect(JSON.stringify(userMsg)).not.toContain(base64)
  })

  it('rolls back provisional messages and uploaded files when port.prompt rejects with image_unsupported', async () => {
    const { readdirSync, existsSync } = await import('node:fs')
    const { join } = await import('node:path')
    const prompt = vi.fn(async () => {
      throw Object.assign(new Error('agent does not support image input'), { code: 'image_unsupported' })
    })
    const { port } = createFakePort({ prompt })
    const svc = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
      now: () => 7000,
    })

    const txtBytes = Buffer.from('rollback me', 'utf-8')
    const imgBytes = Buffer.from('fake-png')
    const res = await svc.sendPrompt('describe', [
      { kind: 'file', name: 'ctx.txt', mimeType: 'text/plain', data: txtBytes.toString('base64'), bytes: txtBytes.byteLength },
      { kind: 'image', name: 'shot.png', mimeType: 'image/png', data: imgBytes.toString('base64'), bytes: imgBytes.byteLength },
    ])
    expect(res).toMatchObject({ ok: false, error: 'image_unsupported' })
    expect(svc.getMessages()).toHaveLength(0)
    const attDir = join(wsDir, '.attachments')
    if (existsSync(attDir)) expect(readdirSync(attDir)).toHaveLength(0)
  })
})
