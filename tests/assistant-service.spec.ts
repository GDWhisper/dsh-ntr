import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_ASSISTANT_SETTINGS, type AssistantSettings } from '../src/protocol/assistant.ts'
import { AssistantBindingStore } from '../src/bridge/assistant-store.ts'
import { AssistantAcpHistoryStore } from '../src/bridge/assistant-acp-history-store.ts'
import { formatAssistantAcpInstructionsEnvelope } from '../src/bridge/assistant-tools.ts'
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
    settings = { ...DEFAULT_ASSISTANT_SETTINGS, channel: 'acp' }
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('starts one hidden session, hides it from SSE, resumes after restart, and rotates on route change', async () => {
    const { port, calls } = createFakePort()
    const historyStore = new AssistantAcpHistoryStore(join(dir, 'assistant-acp-history.json'))
    const envelope = formatAssistantAcpInstructionsEnvelope()
    const svc = new AssistantService({
      port,
      bindingStore: store,
      acpHistoryStore: historyStore,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
      now: () => 1000,
    })

    expect(svc.getBindingView()).toMatchObject({ state: 'ready', agentId: 'a1' })
    const r1 = await svc.sendPrompt('hello')
    expect(r1).toEqual({ ok: true, sessionId: 'host-1', turnId: 'turn-1' })
    expect(svc.hidesSession('host-1')).toBe(true)
    expect(calls).toEqual(['start:a1:true', `prompt:host-1:${envelope}\n\nhello`])
    // Release the turn latch just like the bridge emits turn/end.
    svc.noteTurnEnd('host-1', 'turn-1')

    // Simulate host restart: new service instance loads persisted binding and history store and calls ensureLive without re-injecting instructions.
    const restarted = new AssistantService({
      port,
      bindingStore: store,
      acpHistoryStore: historyStore,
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

    // Changing override agent/model/effort rotates the hidden session cleanly and re-injects instructions for the new session.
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
      `prompt:host-2:${envelope}\n\nswitch`,
    ])
  })

  it('keeps instructions pending on prompt failure and clears injectedInstructionsSessionId on reset/close', async () => {
    const historyStore = new AssistantAcpHistoryStore(join(dir, 'assistant-acp-history.json'))
    const envelope = formatAssistantAcpInstructionsEnvelope()
    let failOnce = true
    const prompt = vi.fn(async (sessionId: string, text: string) => {
      if (failOnce) {
        failOnce = false
        throw new Error('transient boom')
      }
      void sessionId
      void text
      return { turnId: 't-ok' }
    })
    const { port } = createFakePort({ prompt })
    const svc = new AssistantService({
      port,
      bindingStore: store,
      acpHistoryStore: historyStore,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
      now: () => 1000,
    })

    expect(await svc.sendPrompt('first')).toMatchObject({ ok: false })
    expect(historyStore.load().injectedInstructionsSessionId).toBeUndefined()

    expect(await svc.sendPrompt('retry')).toMatchObject({ ok: true })
    expect(prompt.mock.calls[1]?.[1]).toBe(`${envelope}\n\nretry`)
    expect(historyStore.load().injectedInstructionsSessionId).toBe('host-1')
    svc.noteTurnEnd('host-1', 't-ok')

    // Second turn in the same session omits the envelope.
    expect(await svc.sendPrompt('second')).toMatchObject({ ok: true })
    expect(prompt.mock.calls[2]?.[1]).toBe('second')
    svc.noteTurnEnd('host-1', 't-ok')

    // Closing clears injectedInstructionsSessionId even when memory was never injected.
    svc.noteClosed('host-1')
    expect(historyStore.load().injectedInstructionsSessionId).toBeUndefined()

    // Reset also clears it cleanly for a fresh session.
    expect(await svc.sendPrompt('after-close')).toMatchObject({ ok: true })
    expect(prompt.mock.calls[3]?.[1]).toBe(`${envelope}\n\nafter-close`)
    svc.noteTurnEnd('host-2', 't-ok')
    expect(await svc.reset()).toMatchObject({ ok: true })
    expect(historyStore.load().injectedInstructionsSessionId).toBeUndefined()
  })

  it('orders instructions before memory and text, prepends them on attachment-only first turns, and clears on invalidate/failed rotation/stale completion', async () => {
    const historyStore = new AssistantAcpHistoryStore(join(dir, 'assistant-acp-history.json'))
    const envelope = formatAssistantAcpInstructionsEnvelope()
    const memBlock = '<assistant-memory>\nprefer terse answers\n</assistant-memory>'

    // 1. Attachment-only first turn prepends `<assistant-instructions>` before attachment blocks.
    const attPrompt = vi.fn(async () => ({ turnId: 't-att-1' }))
    const { port: attPort } = createFakePort({ prompt: attPrompt })
    const attSvc = new AssistantService({
      port: attPort,
      bindingStore: store,
      acpHistoryStore: historyStore,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
      getMemoryContext: () => ({ text: memBlock, hash: 'mem-1' }),
      now: () => 1000,
    })
    const note = Buffer.from('hello file', 'utf-8')
    expect(await attSvc.sendPrompt('', [
      { kind: 'file', name: 'note.txt', mimeType: 'text/plain', data: note.toString('base64'), bytes: note.byteLength },
    ])).toMatchObject({ ok: true })
    const blocks = (attPrompt.mock.calls[0] as unknown as [string, Array<{ type: string; text?: string }>])[1]
    expect(blocks[0]).toMatchObject({ type: 'text', text: `${envelope}\n\n${memBlock}` })
    expect(blocks.some(b => b.type === 'resource')).toBe(true)
    expect(historyStore.load().injectedInstructionsSessionId).toBe('host-1')
    attSvc.noteTurnEnd('host-1', 't-att-1')

    // 2. invalidateByAcpSessionId clears injectedInstructionsSessionId even when memory was never injected.
    const noMemHistory = new AssistantAcpHistoryStore(join(dir, 'no-mem-history.json'))
    const noMemStore = new AssistantBindingStore(join(dir, 'no-mem-bindings.json'))
    let resolveStale!: (v: { turnId: string }) => void
    let useDeferred = false
    const nmPrompt = vi.fn(async () => (
      useDeferred
        ? await new Promise<{ turnId: string }>(resolve => { resolveStale = resolve })
        : { turnId: 't-nm' }
    ))
    let failStart = false
    const { port: nmPort } = createFakePort({
      prompt: nmPrompt,
      closeSession: vi.fn(async () => {
        throw Object.assign(new Error('unknown_session: gone'), { code: 'unknown_session' })
      }),
      startSession: vi.fn(async (agentId: string, cwd: string) => {
        if (failStart) throw new Error('spawn failed')
        void agentId
        return { sessionId: 'host-nm-1', cwd }
      }),
    })
    const nmSvc = new AssistantService({
      port: nmPort,
      bindingStore: noMemStore,
      acpHistoryStore: noMemHistory,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
      now: () => 2000,
    })
    expect(await nmSvc.sendPrompt('seed')).toMatchObject({ ok: true })
    expect(noMemHistory.load().injectedInstructionsSessionId).toBe('host-nm-1')
    nmSvc.noteTurnEnd('host-nm-1', 't-nm')

    expect(nmSvc.invalidateByAcpSessionId('a1', 'acp-host-nm-1')).toBe(true)
    expect(noMemHistory.load().injectedInstructionsSessionId).toBeUndefined()

    // 3. Stale prompt resolving after lifecycle change does NOT commit injectedInstructionsSessionId.
    useDeferred = true
    const pending = nmSvc.sendPrompt('stale')
    await vi.waitFor(() => { expect(nmPrompt).toHaveBeenCalledTimes(2) })
    nmSvc.noteClosed('host-nm-1')
    resolveStale({ turnId: 't-stale' })
    expect(await pending).toMatchObject({ ok: false, error: 'cancelled' })
    expect(noMemHistory.load().injectedInstructionsSessionId).toBeUndefined()

    // 4. Rotation clears injectedInstructionsSessionId right after bindingStore.delete() even if new start fails.
    useDeferred = false
    expect(await nmSvc.sendPrompt('reseed')).toMatchObject({ ok: true })
    expect(noMemHistory.load().injectedInstructionsSessionId).toBe('host-nm-1')
    nmSvc.noteTurnEnd('host-nm-1', 't-nm')
    failStart = true
    settings = { ...settings, overrideAgentId: 'a2' }
    expect(await nmSvc.sendPrompt('rotate-fail')).toMatchObject({ ok: false })
    expect(noMemHistory.load().injectedInstructionsSessionId).toBeUndefined()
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

  it('publishes waking provisional bubbles immediately when resuming a released session, tracks non-text activity, and rolls back on cancel', async () => {
    let resolveResume!: () => void
    const onMessagesChange = vi.fn()
    const onBindingChange = vi.fn()
    const { port } = createFakePort({
      ensureLive: vi.fn(async () => {
        await new Promise<void>(resolve => { resolveResume = resolve })
      }),
    })
    const initial = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
      now: () => 1000,
    })
    expect(await initial.sendPrompt('seed')).toMatchObject({ ok: true, sessionId: 'host-1' })
    initial.noteTurnEnd('host-1', 'turn-1')

    const restarted = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
      onMessagesChange,
      onBindingChange,
      now: () => 2000,
    })
    expect(restarted.getBindingView().state).toBe('released')

    const sending = restarted.sendPrompt('wake me up')
    // Even before ensureLive finishes, user bubble + waking placeholder + waking state are live.
    expect(restarted.getBindingView().state).toBe('waking')
    expect(onMessagesChange).toHaveBeenCalledWith(true)
    expect(restarted.getMessages()).toEqual([
      expect.objectContaining({ role: 'user', text: 'wake me up', status: 'done' }),
      expect.objectContaining({ role: 'assistant', text: '', status: 'streaming', activity: 'waking' }),
    ])

    // While ensureLive is in flight, replayed history updates must not touch the provisional bubble.
    await vi.waitFor(() => { expect(resolveResume).toBeTypeOf('function') })
    expect(restarted.noteUpdate('host-1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'stale history' } })).toBe(false)

    resolveResume()
    expect(await sending).toMatchObject({ ok: true, sessionId: 'host-1', turnId: 'turn-1' })
    expect(restarted.getBindingView().state).toBe('ready')
    expect(restarted.getMessages()[1]).toMatchObject({ status: 'streaming', activity: 'thinking' })

    // Thought chunks capture reasoning text without changing activity when already thinking.
    expect(restarted.noteUpdate('host-1', { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hm' } })).toBe(true)
    expect(restarted.getMessages()[1]).toMatchObject({ activity: 'thinking', reasoning: 'hm' })
    expect(restarted.noteUpdate('host-1', { sessionUpdate: 'tool_call', title: 'Read config' })).toBe(true)
    expect(restarted.getMessages()[1]).toMatchObject({ activity: 'tool', activityLabel: 'Read config' })
    expect(restarted.noteUpdate('host-1', { sessionUpdate: 'tool_call_update', status: 'completed' })).toBe(true)
    expect(restarted.getMessages()[1]).toMatchObject({ activity: 'thinking' })
    expect(restarted.getMessages()[1]?.activityLabel).toBeUndefined()

    // Tool activity while prose has started shows tool hint, then clears when prose resumes or turn ends.
    expect(restarted.noteUpdate('host-1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working' } })).toBe(true)
    expect(restarted.getMessages()[1]?.activity).toBeUndefined()
    expect(restarted.noteUpdate('host-1', { sessionUpdate: 'tool_call', _meta: { 'codebuddy.ai/toolName': 'Bash' } })).toBe(true)
    expect(restarted.getMessages()[1]).toMatchObject({ text: 'Working', activity: 'tool', activityLabel: 'Bash' })
    expect(restarted.noteUpdate('host-1', { sessionUpdate: 'tool_call_update', status: 'completed' })).toBe(true)
    expect(restarted.getMessages()[1]?.activity).toBeUndefined()

    restarted.noteTurnEnd('host-1', 'turn-1')
    expect(restarted.getMessages()[1]).toMatchObject({ text: 'Working', status: 'done' })
    expect(restarted.getMessages()[1]?.activity).toBeUndefined()

    // Cancelling while waking rolls back provisional bubbles immediately without waiting for ensureLive.
    restarted.noteReleased('host-1')
    let releaseCancelledResume!: () => void
    port.ensureLive = vi.fn(async () => {
      await new Promise<void>(resolve => { releaseCancelledResume = resolve })
    })
    const cancelledSend = restarted.sendPrompt('never mind')
    await vi.waitFor(() => { expect(releaseCancelledResume).toBeTypeOf('function') })
    expect(restarted.getMessages()).toHaveLength(4)
    expect(restarted.getBindingView().state).toBe('waking')
    expect(await restarted.cancel()).toEqual({ ok: true })
    expect(restarted.getMessages()).toHaveLength(2)
    expect(restarted.getBindingView().state).toBe('released')
    releaseCancelledResume()
    expect(await cancelledSend).toMatchObject({ ok: false, error: 'cancelled' })
    expect(restarted.getMessages()).toHaveLength(2)
  })

  it('clears waking state before error/lifecycle rollbacks, aborts rotation cleanly on cancel, preserves tool labels on bare updates, and strips transient activity from history', async () => {
    const savedHistories: Array<{ messages: Array<{ activity?: string; activityLabel?: string; status?: string }> }> = []
    const acpHistoryStore = {
      load: () => ({ messages: [] }),
      save: (h: { messages: Array<{ activity?: string; activityLabel?: string; status?: string }> }) => {
        savedHistories.push(h)
        return { ok: true as const }
      },
      clear: () => ({ ok: true as const }),
    }
    const { port } = createFakePort()
    const svc = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      acpHistoryStore: acpHistoryStore as never,
      workspaceDir: () => wsDir,
      now: () => 3000,
    })

    // Seed an active session and check bare tool_call_update + interleaved thought + history strip.
    expect(await svc.sendPrompt('seed')).toMatchObject({ ok: true, sessionId: 'host-1' })
    expect(svc.noteUpdate('host-1', { sessionUpdate: 'tool_call', title: 'Read config' })).toBe(true)
    expect(svc.noteUpdate('host-1', { sessionUpdate: 'tool_call_update', status: 'in_progress' })).toBe(false)
    expect(svc.noteUpdate('host-1', { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } })).toBe(true)
    expect(svc.getMessages()[1]).toMatchObject({ activity: 'tool', activityLabel: 'Read config', reasoning: 'thinking' })
    expect(svc.noteUpdate('host-1', { sessionUpdate: 'tool_call', status: 'completed', title: 'Done' })).toBe(true)
    expect(svc.getMessages()[1]).toMatchObject({ activity: 'thinking' })
    expect(svc.getMessages()[1]?.activityLabel).toBeUndefined()
    // Ensure persisted snapshots never contain transient activity fields.
    expect(savedHistories.length).toBeGreaterThan(0)
    for (const snap of savedHistories) {
      for (const msg of snap.messages) {
        expect(msg.activity).toBeUndefined()
        expect(msg.activityLabel).toBeUndefined()
      }
    }
    svc.noteTurnEnd('host-1', 'turn-1')

    // 1) Error during ensureLive must emit binding.state === 'error' (never 'waking') on immediate onMessagesChange.
    svc.noteReleased('host-1')
    const observedStatesOnMsg: string[] = []
    const restarted = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
      onMessagesChange: immediate => {
        if (immediate) observedStatesOnMsg.push(restarted.getBindingView().state)
      },
      now: () => 4000,
    })
    port.ensureLive = vi.fn(async () => { throw new Error('resume failed') })
    expect(await restarted.sendPrompt('boom')).toMatchObject({ ok: false, error: 'provider_error' })
    expect(observedStatesOnMsg).toEqual(['waking', 'error'])
    expect(restarted.getBindingView().state).toBe('error')

    // 2) Lifecycle bump (noteReleased) while ensureLive is pending must end in 'released', never stuck 'waking'.
    let releaseStaleWake!: () => void
    observedStatesOnMsg.length = 0
    port.ensureLive = vi.fn(async () => {
      await new Promise<void>(resolve => { releaseStaleWake = resolve })
    })
    const staleWake = restarted.sendPrompt('stale')
    await vi.waitFor(() => { expect(releaseStaleWake).toBeTypeOf('function') })
    restarted.noteReleased('host-1')
    releaseStaleWake()
    expect(await staleWake).toMatchObject({ ok: false, error: 'cancelled' })
    expect(restarted.getBindingView().state).toBe('released')
    expect(observedStatesOnMsg.at(-1)).toBe('released')

    // 3) Cancelling during tryClose() on route rotation keeps old binding/messages and skips startSession.
    settings = { ...settings, overrideAgentId: 'a2' }
    let releaseClose!: () => void
    const startSpy = vi.spyOn(port, 'startSession')
    port.closeSession = vi.fn(async () => {
      await new Promise<void>(resolve => { releaseClose = resolve })
    })
    const rotating = restarted.sendPrompt('rotate cancelled')
    await vi.waitFor(() => { expect(releaseClose).toBeTypeOf('function') })
    expect(await restarted.cancel()).toEqual({ ok: true })
    releaseClose()
    expect(await rotating).toMatchObject({ ok: false, error: 'cancelled' })
    expect(store.get()?.sessionId).toBe('host-1')
    expect(startSpy).not.toHaveBeenCalled()
  })

  it('delivers task notices to the assistant model as a hidden automated turn and queues while busy', async () => {
    const { port, calls } = createFakePort()
    const svc = new AssistantService({
      port,
      bindingStore: store,
      getSettings: () => settings,
      workspaceDir: () => wsDir,
      now: () => 7000,
    })
    svc.noteTaskNotice('Project task "Release" finished', 'done')
    // The quiet UI notice is appended synchronously before the automated turn starts.
    expect(svc.getMessages().at(-1)).toMatchObject({ role: 'assistant', kind: 'notice', text: 'Project task "Release" finished' })
    await vi.waitFor(() => { expect(port.prompt).toHaveBeenCalledTimes(1) })
    const firstPrompt = vi.mocked(port.prompt).mock.calls[0]?.[1]
    expect(typeof firstPrompt).toBe('string')
    expect(firstPrompt).toContain('<task-notice>')
    expect(firstPrompt).toContain('Project task "Release" finished')
    expect(svc.getMessages().some(msg => msg.role === 'user')).toBe(false)
    expect(svc.getMessages().filter(msg => msg.status === 'streaming')).toHaveLength(1)
    expect(svc.getMessages().at(-1)).toMatchObject({ role: 'assistant', status: 'streaming' })

    // A settlement arriving mid-turn stays queued until the active turn ends.
    svc.noteTaskNotice('Second task finished', 'done')
    expect(port.prompt).toHaveBeenCalledTimes(1)
    svc.noteTurnEnd('host-1', 'turn-1')
    await vi.waitFor(() => { expect(port.prompt).toHaveBeenCalledTimes(2) })
    const secondPrompt = vi.mocked(port.prompt).mock.calls[1]?.[1]
    expect(typeof secondPrompt).toBe('string')
    expect(secondPrompt).toContain('Second task finished')
    expect(calls.filter(call => call.startsWith('prompt:'))).toHaveLength(2)
  })
})
