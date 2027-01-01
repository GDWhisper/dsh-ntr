import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_ASSISTANT_SETTINGS, type AssistantSnapshot } from '../src/protocol/assistant.ts'
import {
  ASSISTANT_DISMISS_BATCH_MAX,
  ASSISTANT_PROMPT_MAX_CHARS,
  dispatchAssistantRpc,
  type AssistantRpcSurface,
} from '../src/impl/assistant-rpc.ts'

function createSurface() {
  const snapshot: AssistantSnapshot = {
    settings: { ...DEFAULT_ASSISTANT_SETTINGS },
    binding: { state: 'unconfigured' },
    items: [],
    badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'none', count: 0 },
    generatedAt: 1000,
  }
  const onChanged = vi.fn()
  const surface: AssistantRpcSurface = {
    snapshot: vi.fn(async () => snapshot),
    updateSettings: vi.fn(patch => ({ ok: true as const, settings: { ...DEFAULT_ASSISTANT_SETTINGS, floatingOrbEnabled: Boolean(patch.floatingOrbEnabled) } })),
    prompt: vi.fn(async () => ({ ok: true as const, sessionId: 's1', turnId: 't1' })),
    cancel: vi.fn(async () => ({ ok: true as const })),
    reset: vi.fn(async () => ({ ok: true as const })),
    dismiss: vi.fn(() => ({ ok: true as const })),
    dismissMany: vi.fn(() => ({ ok: true as const })),
    onChanged,
  }
  return { surface, snapshot, onChanged }
}

describe('dispatchAssistantRpc', () => {
  it('returns undefined for non-assistant methods and reports unavailable when surface is absent', async () => {
    const { surface } = createSurface()
    expect(await dispatchAssistantRpc(surface, 'agents/list', {})).toBeUndefined()
    expect(await dispatchAssistantRpc(undefined, 'assistant/snapshot', {})).toMatchObject({
      ok: false,
      error: { code: 'assistant_unavailable' },
    })
  })

  it('dispatches valid assistant/* methods and notifies listeners after mutations', async () => {
    const { surface, snapshot, onChanged } = createSurface()

    expect(await dispatchAssistantRpc(surface, 'assistant/snapshot', {})).toEqual({ ok: true, value: snapshot })
    expect(onChanged).not.toHaveBeenCalled()

    expect(await dispatchAssistantRpc(surface, 'assistant/settings-set', { floatingOrbEnabled: true })).toEqual({
      ok: true,
      value: { settings: { ...DEFAULT_ASSISTANT_SETTINGS, floatingOrbEnabled: true } },
    })
    expect(await dispatchAssistantRpc(surface, 'assistant/prompt', { text: 'hello' })).toEqual({
      ok: true,
      value: { sessionId: 's1', turnId: 't1' },
    })
    expect(await dispatchAssistantRpc(surface, 'assistant/cancel', {})).toEqual({ ok: true, value: {} })
    expect(await dispatchAssistantRpc(surface, 'assistant/reset', {})).toEqual({ ok: true, value: {} })
    expect(await dispatchAssistantRpc(surface, 'assistant/dismiss', { sessionId: ' s1 ', cursorAt: 20 })).toEqual({ ok: true, value: {} })
    expect(surface.dismiss).toHaveBeenCalledWith('s1', 20)
    expect(await dispatchAssistantRpc(surface, 'assistant/clear-results', { entries: [{ sessionId: 's1', cursorAt: 30 }] })).toEqual({ ok: true, value: {} })
    expect(onChanged).toHaveBeenCalledTimes(6)
  })

  it('rejects invalid params, oversize payloads, unknown methods, and propagates persist_failed', async () => {
    const { surface, onChanged } = createSurface()

    expect(await dispatchAssistantRpc(surface, 'assistant/settings-set', { floatingOrbEnabled: 123 })).toMatchObject({
      ok: false,
      error: { code: 'invalid_params' },
    })
    expect(await dispatchAssistantRpc(surface, 'assistant/prompt', { text: '   ' })).toMatchObject({
      ok: false,
      error: { code: 'empty_prompt' },
    })
    const sampleAtt = {
      kind: 'image' as const,
      name: 'pic.png',
      mimeType: 'image/png',
      data: Buffer.from('abc').toString('base64'),
      bytes: 3,
    }
    expect(await dispatchAssistantRpc(surface, 'assistant/prompt', { text: '   ', attachments: [sampleAtt] })).toEqual({
      ok: true,
      value: { sessionId: 's1', turnId: 't1' },
    })
    expect(surface.prompt).toHaveBeenLastCalledWith('   ', [sampleAtt])
    expect(await dispatchAssistantRpc(surface, 'assistant/prompt', { text: 'hi', attachments: [{ ...sampleAtt, data: '###' }] })).toMatchObject({
      ok: false,
      error: { code: 'invalid_params' },
    })
    onChanged.mockClear()
    expect(await dispatchAssistantRpc(surface, 'assistant/prompt', { text: 'x'.repeat(ASSISTANT_PROMPT_MAX_CHARS + 1) })).toMatchObject({
      ok: false,
      error: { code: 'invalid_params' },
    })
    expect(await dispatchAssistantRpc(surface, 'assistant/dismiss', { sessionId: 's1', cursorAt: -1 })).toMatchObject({
      ok: false,
      error: { code: 'invalid_params' },
    })
    expect(await dispatchAssistantRpc(surface, 'assistant/clear-results', {
      entries: Array.from({ length: ASSISTANT_DISMISS_BATCH_MAX + 1 }, (_, i) => ({ sessionId: `s${String(i)}`, cursorAt: 1 })),
    })).toMatchObject({
      ok: false,
      error: { code: 'invalid_params' },
    })
    expect(await dispatchAssistantRpc(surface, 'assistant/unknown', {})).toMatchObject({
      ok: false,
      error: { code: 'unknown_method' },
    })
    expect(onChanged).not.toHaveBeenCalled()

    vi.mocked(surface.updateSettings).mockReturnValueOnce({ ok: false, error: 'persist_failed', message: 'disk full' })
    expect(await dispatchAssistantRpc(surface, 'assistant/settings-set', { floatingOrbEnabled: true })).toMatchObject({
      ok: false,
      error: { code: 'persist_failed', message: 'disk full' },
    })
    expect(onChanged).not.toHaveBeenCalled()

    // assistant/dispatch reports unavailable when omitted and validates/forwards when wired.
    expect(await dispatchAssistantRpc(surface, 'assistant/dispatch', { task: 'run' })).toMatchObject({
      ok: false,
      error: { code: 'dispatch_unavailable' },
    })
    const task = {
      id: 't1',
      sessionId: 'dsh-1',
      title: 'Run',
      workspaceId: 'ws-1',
      workspaceTitle: 'App',
      cwd: '/repo',
      agentId: 'pi',
      task: 'run',
      status: 'running' as const,
      createdAt: 1,
      updatedAt: 1,
    }
    surface.dispatch = vi.fn(async () => ({ ok: true as const, task }))
    expect(await dispatchAssistantRpc(surface, 'assistant/dispatch', { task: '  ' })).toMatchObject({
      ok: false,
      error: { code: 'invalid_params' },
    })
    expect(await dispatchAssistantRpc(surface, 'assistant/dispatch', { task: 'run', workspaceId: 'ws-1' })).toEqual({
      ok: true,
      value: { task },
    })
    expect(surface.dispatch).toHaveBeenCalledWith({ task: 'run', workspaceId: 'ws-1' })
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('validates and dispatches task follow-up and stop-task RPCs', async () => {
    const { surface, onChanged } = createSurface()
    const task = {
      id: 't1',
      sessionId: 'dsh-1',
      title: 'Run',
      workspaceId: 'ws-1',
      workspaceTitle: 'App',
      cwd: '/repo',
      agentId: 'pi',
      task: 'run',
      status: 'running' as const,
      createdAt: 1,
      updatedAt: 1,
    }

    expect(await dispatchAssistantRpc(surface, 'assistant/follow-up', { sessionId: 's1', message: 'hi' })).toMatchObject({
      ok: false,
      error: { code: 'assistant_unavailable' },
    })
    expect(await dispatchAssistantRpc(surface, 'assistant/stop-task', { sessionId: 's1' })).toMatchObject({
      ok: false,
      error: { code: 'assistant_unavailable' },
    })

    surface.followUpTask = vi.fn(async () => ({ ok: true as const, task }))
    surface.stopTask = vi.fn(async () => ({ ok: true as const }))

    expect(await dispatchAssistantRpc(surface, 'assistant/follow-up', {
      sessionId: ' s1 ',
      message: ' hi ',
      mode: 'steer',
    })).toEqual({ ok: true, value: { task } })
    expect(surface.followUpTask).toHaveBeenCalledWith({ sessionId: 's1', message: 'hi', mode: 'steer' })
    expect(await dispatchAssistantRpc(surface, 'assistant/follow-up', { sessionId: 's1', message: '   ' })).toMatchObject({
      ok: false,
      error: { code: 'invalid_params' },
    })

    expect(await dispatchAssistantRpc(surface, 'assistant/stop-task', { sessionId: ' s1 ' })).toEqual({
      ok: true,
      value: {},
    })
    expect(surface.stopTask).toHaveBeenCalledWith('s1')
    expect(await dispatchAssistantRpc(surface, 'assistant/stop-task', { sessionId: '' })).toMatchObject({
      ok: false,
      error: { code: 'invalid_params' },
    })
    expect(onChanged).toHaveBeenCalledTimes(2)

    vi.mocked(surface.stopTask).mockResolvedValueOnce({ ok: false, error: 'not_running', message: 'idle' })
    expect(await dispatchAssistantRpc(surface, 'assistant/stop-task', { sessionId: 's1' })).toMatchObject({
      ok: false,
      error: { code: 'not_running', message: 'idle' },
    })
    expect(onChanged).toHaveBeenCalledTimes(2)
  })
})
