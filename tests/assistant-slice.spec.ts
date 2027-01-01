import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssistantSlice } from '../src/client/store/assistant-slice.ts'
import { createInitialUiState, type UiState } from '../src/client/store/state.ts'
import type { AssistantSnapshot } from '../src/protocol/assistant.ts'

function makeSnapshot(overrides: Partial<AssistantSnapshot> = {}): AssistantSnapshot {
  return {
    settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
    binding: { state: 'ready', agentId: 'a1' },
    items: [],
    badge: { attention: 1, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'attention', count: 1 },
    generatedAt: 100,
    messages: [],
    ...overrides,
  }
}

describe('AssistantSlice', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  function makeHarness(callImpl: (endpoint: string, payload?: unknown) => Promise<unknown>) {
    let ui: UiState = createInitialUiState()
    const flashError = vi.fn()
    const slice = new AssistantSlice({
      call: callImpl as never,
      mutate: patch => { ui = { ...ui, ...patch } },
      state: () => ui,
      flashError,
    })
    return { slice, getState: () => ui, flashError }
  }

  it('patches streaming messages without RPC and does not regress badge on assistant/changed', async () => {
    const call = vi.fn(async (endpoint: string) => {
      if (endpoint === 'assistant/snapshot') return makeSnapshot()
      return {}
    })
    const { slice, getState } = makeHarness(call)
    await slice.refresh()
    expect(getState().assistantSupported).toBe(true)
    expect(getState().assistant?.badge).toMatchObject({ tone: 'attention', count: 1 })
    call.mockClear()

    // assistant/messages updates inline without triggering snapshot RPC.
    expect(slice.foldEvent({
      type: 'assistant/messages',
      messages: [{ id: 'a-1', role: 'assistant', text: 'streamed', createdAt: 1, status: 'streaming' }],
      binding: { state: 'ready', agentId: 'a1' },
    })).toBe(true)
    expect(getState().assistant?.messages?.[0]?.text).toBe('streamed')
    vi.advanceTimersByTime(500)
    expect(call).not.toHaveBeenCalled()

    // assistant/changed preserves displayed badge until coalesced snapshot finishes.
    expect(slice.foldEvent({
      type: 'assistant/changed',
      binding: { state: 'released', agentId: 'a1' },
      generatedAt: 200,
    })).toBe(true)
    expect(getState().assistant?.badge).toMatchObject({ tone: 'attention', count: 1 })
    expect(getState().assistant?.binding.state).toBe('released')
    vi.advanceTimersByTime(120)
    await Promise.resolve()
    expect(call).toHaveBeenCalledWith('assistant/snapshot')
  })

  it('defers the notification permission prompt until a reply has completed', async () => {
    const requestPermission = vi.fn(async () => 'granted' as NotificationPermission)
    class FakeNotification {
      static permission: NotificationPermission = 'default'
      static requestPermission = requestPermission
    }
    vi.stubGlobal('Notification', FakeNotification)
    try {
      const call = vi.fn(async (endpoint: string) => {
        if (endpoint === 'assistant/snapshot') return makeSnapshot()
        if (endpoint === 'assistant/prompt') return { sessionId: 's', turnId: 't' }
        return {}
      })
      const { slice } = makeHarness(call)
      await slice.refresh()

      await slice.sendPrompt('first')
      expect(requestPermission).not.toHaveBeenCalled()

      slice.foldEvent({
        type: 'assistant/messages',
        binding: { state: 'ready' },
        messages: [{ id: 'a-1', role: 'assistant', text: '', createdAt: 1, status: 'streaming' }],
      })
      slice.foldEvent({
        type: 'assistant/messages',
        binding: { state: 'ready' },
        messages: [{ id: 'a-1', role: 'assistant', text: 'done', createdAt: 1, status: 'done' }],
      })

      await slice.sendPrompt('second')
      expect(requestPermission).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('localizes known prompt failure codes', async () => {
    const call = vi.fn(async (endpoint: string) => {
      if (endpoint === 'assistant/snapshot') {
        return makeSnapshot({
          settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false, channel: 'acp' },
          binding: { state: 'unconfigured', channel: 'acp' },
        })
      }
      if (endpoint === 'assistant/prompt') {
        throw Object.assign(new Error('No ACP agent is configured for the assistant'), { code: 'unconfigured' })
      }
      return {}
    })
    const { slice } = makeHarness(call)
    await slice.refresh()
    expect(await slice.sendPrompt('hi')).toEqual({ ok: false, message: '尚未配置可用的 ACP 智能体' })
  })

  it('marks older hosts unsupported and clears pending refresh timers on dispose', async () => {
    const err = Object.assign(new Error('unknown endpoint assistant/snapshot'), { code: 'unknown_endpoint' })
    const call = vi.fn(async () => { throw err })
    const { slice, getState } = makeHarness(call)
    await slice.refresh()
    expect(getState().assistantSupported).toBe(false)
    expect(getState().assistant).toBeUndefined()
    expect(getState().assistantError).toBeUndefined()

    call.mockClear()
    slice.foldEvent({ type: 'assistant/changed', binding: { state: 'ready' }, generatedAt: 300 })
    slice.dispose()
    vi.advanceTimersByTime(500)
    expect(call).not.toHaveBeenCalled()
  })

  it('ignores stale failed updateSettings errors and tracks overlapping sendPrompt busy count', async () => {
    let rejectFirst!: (err: Error) => void
    let resolveSecond!: (val: unknown) => void
    let resolvePrompt1!: (val: unknown) => void
    let resolvePrompt2!: (val: unknown) => void
    let writeCount = 0
    let promptCount = 0
    const call = vi.fn((endpoint: string) => {
      if (endpoint === 'assistant/snapshot') return Promise.resolve(makeSnapshot())
      if (endpoint === 'assistant/settings-set') {
        writeCount++
        if (writeCount === 1) return new Promise((_, reject) => { rejectFirst = reject })
        return new Promise(resolve => { resolveSecond = resolve })
      }
      if (endpoint === 'assistant/prompt') {
        promptCount++
        if (promptCount === 1) return new Promise(resolve => { resolvePrompt1 = resolve })
        return new Promise(resolve => { resolvePrompt2 = resolve })
      }
      return Promise.resolve({})
    })
    const { slice, getState, flashError } = makeHarness(call)
    await slice.refresh()

    const w1 = slice.updateSettings({ sidebarPanelEnabled: false })
    const w2 = slice.updateSettings({ sidebarPanelEnabled: true })
    resolveSecond({ settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false } })
    expect(await w2).toBe(true)
    rejectFirst(new Error('stale failure'))
    expect(await w1).toBe(false)
    expect(getState().assistantError).toBeUndefined()
    expect(flashError).not.toHaveBeenCalled()

    const p1 = slice.sendPrompt('one')
    const p2 = slice.sendPrompt('two')
    expect(getState().assistantBusy).toBe(true)
    resolvePrompt1({ sessionId: 's', turnId: 't1' })
    await p1
    expect(getState().assistantBusy).toBe(true)
    resolvePrompt2({ sessionId: 's', turnId: 't2' })
    await p2
    expect(getState().assistantBusy).toBe(false)

    // Forward attachments payload only when non-empty.
    const att = { kind: 'file' as const, name: 'a.txt', mimeType: 'text/plain', data: 'aGk=', bytes: 2 }
    call.mockClear()
    const p3 = slice.sendPrompt('', [att])
    resolvePrompt2({ sessionId: 's', turnId: 't3' })
    await p3
    expect(call).toHaveBeenCalledWith('assistant/prompt', { text: '', attachments: [att] })
  })

  it('shows optimistic waking bubbles immediately for a released ACP assistant, shields against stale snapshots, and rolls back on error', async () => {
    let resolveStaleSnap!: (val: unknown) => void
    let resolveOkSnap!: (val: unknown) => void
    let rejectPrompt!: (err: Error) => void
    let resolvePrompt!: (val: unknown) => void
    let snapCount = 0
    let promptCount = 0
    const call = vi.fn((endpoint: string) => {
      if (endpoint === 'assistant/snapshot') {
        snapCount++
        if (snapCount === 1) {
          return Promise.resolve(makeSnapshot({ binding: { state: 'released', agentId: 'a1' }, messages: [] }))
        }
        if (snapCount === 2) {
          return new Promise(resolve => { resolveStaleSnap = resolve })
        }
        if (snapCount === 3) {
          return Promise.resolve(makeSnapshot({ binding: { state: 'released', agentId: 'a1' }, messages: [] }))
        }
        return new Promise(resolve => { resolveOkSnap = resolve })
      }
      if (endpoint === 'assistant/prompt') {
        promptCount++
        if (promptCount === 1) return new Promise((_, reject) => { rejectPrompt = reject })
        return new Promise(resolve => { resolvePrompt = resolve })
      }
      return Promise.resolve({})
    })
    const { slice, getState } = makeHarness(call)
    await slice.refresh()
    expect(getState().assistant?.binding.state).toBe('released')

    // Start a slow pre-send snapshot, then send a prompt while released.
    const staleRefresh = slice.refresh()
    const failedPrompt = slice.sendPrompt('first try')
    expect(getState().assistant?.binding.state).toBe('waking')
    expect(getState().assistant?.messages).toEqual([
      expect.objectContaining({ role: 'user', text: 'first try', status: 'done' }),
      expect.objectContaining({ role: 'assistant', text: '', status: 'streaming', activity: 'waking' }),
    ])

    // The pre-send snapshot arriving late must NOT wipe the optimistic bubbles or waking badge.
    resolveStaleSnap(makeSnapshot({ binding: { state: 'released', agentId: 'a1' }, messages: [] }))
    await staleRefresh
    expect(getState().assistant?.binding.state).toBe('waking')
    expect(getState().assistant?.messages).toHaveLength(2)

    // Failing the prompt rolls back optimistic bubbles and restores released state.
    rejectPrompt(new Error('wake failed'))
    expect(await failedPrompt).toEqual({ ok: false, message: 'wake failed' })
    expect(getState().assistant?.binding.state).toBe('released')
    expect(getState().assistant?.messages).toEqual([])

    // Successful prompt stays visible until authoritative assistant/messages arrives.
    const okPrompt = slice.sendPrompt('wake up')
    expect(getState().assistant?.binding.state).toBe('waking')
    expect(getState().assistant?.messages).toHaveLength(2)
    resolvePrompt({ sessionId: 's1', turnId: 't1' })
    expect(await okPrompt).toEqual({ ok: true })
    expect(getState().assistant?.messages).toHaveLength(2)
    expect(getState().assistant?.messages?.[1]).toMatchObject({ status: 'streaming', activity: 'waking' })

    // Authoritative assistant/messages replaces optimistic bubbles cleanly.
    slice.foldEvent({
      type: 'assistant/messages',
      binding: { state: 'ready', agentId: 'a1' },
      messages: [
        { id: 'u-1', role: 'user', text: 'wake up', createdAt: 1, status: 'done' },
        { id: 'a-1', role: 'assistant', text: '', createdAt: 1, status: 'streaming', activity: 'tool', activityLabel: 'Bash' },
      ],
    })
    expect(getState().assistant?.binding.state).toBe('ready')
    expect(getState().assistant?.messages?.[1]).toMatchObject({ activity: 'tool', activityLabel: 'Bash' })

    // A snapshot started before that assistant/messages event must not roll back tool activity.
    resolveOkSnap(makeSnapshot({ binding: { state: 'released', agentId: 'a1' }, messages: [] }))
    await Promise.resolve()
    expect(getState().assistant?.binding.state).toBe('ready')
    expect(getState().assistant?.messages?.[1]).toMatchObject({ activity: 'tool', activityLabel: 'Bash' })
  })

  it('sends task follow-up and stop RPCs and surfaces failures without flashing global errors', async () => {
    const call = vi.fn(async (endpoint: string) => {
      if (endpoint === 'assistant/snapshot') return makeSnapshot()
      if (endpoint === 'assistant/follow-up') return { task: { id: 't1' } }
      if (endpoint === 'assistant/stop-task') return {}
      return {}
    })
    const { slice, getState, flashError } = makeHarness(call)
    await slice.refresh()
    call.mockClear()

    expect(await slice.followUpTask('s1', '  add tests ')).toEqual({ ok: true })
    expect(call).toHaveBeenCalledWith('assistant/follow-up', { sessionId: 's1', message: '  add tests ' })
    expect(await slice.stopTask('s1')).toEqual({ ok: true })
    expect(call).toHaveBeenCalledWith('assistant/stop-task', { sessionId: 's1' })
    expect(getState().assistantError).toBeUndefined()

    call.mockImplementationOnce(async () => { throw new Error('not running') })
    expect(await slice.stopTask('s1')).toEqual({ ok: false, message: 'not running' })
    call.mockImplementationOnce(async () => { throw new Error('not a task') })
    expect(await slice.followUpTask('x', 'hi')).toEqual({ ok: false, message: 'not a task' })
    expect(flashError).not.toHaveBeenCalled()
  })

  it('raises a desktop notification only when an observed streaming reply completes', async () => {
    const created: Array<{ title: string; options?: { body?: string; tag?: string; renotify?: boolean } }> = []
    class FakeNotification {
      static permission = 'granted'
      onclick: (() => void) | null = null
      constructor(title: string, options?: { body?: string; tag?: string; renotify?: boolean }) {
        created.push({ title, options })
      }
      close(): void {}
    }
    vi.stubGlobal('Notification', FakeNotification)
    try {
      const call = vi.fn(async (endpoint: string) => {
        if (endpoint === 'assistant/snapshot') {
          return makeSnapshot({
            settings: {
              sidebarPanelEnabled: true,
              floatingOrbEnabled: false,
              notifications: { enabled: true, mode: 'always' },
            },
            messages: [{ id: 'old', role: 'assistant', text: 'old answer', createdAt: 1, status: 'done' }],
          })
        }
        return {}
      })
      const { slice } = makeHarness(call)
      await slice.refresh()
      expect(created).toHaveLength(0)

      // History already done and new done replies without an observed streaming frame stay quiet.
      slice.foldEvent({
        type: 'assistant/messages',
        binding: { state: 'ready' },
        messages: [
          { id: 'old', role: 'assistant', text: 'old answer', createdAt: 1, status: 'done' },
          { id: 'unseen', role: 'assistant', text: 'late', createdAt: 2, status: 'done' },
        ],
      })
      expect(created).toHaveLength(0)

      slice.foldEvent({
        type: 'assistant/messages',
        binding: { state: 'ready' },
        messages: [{ id: 'a-1', role: 'assistant', text: '', createdAt: 3, status: 'streaming', activity: 'thinking' }],
      })
      expect(created).toHaveLength(0)

      slice.foldEvent({
        type: 'assistant/messages',
        binding: { state: 'ready' },
        messages: [
          { id: 'a-1', role: 'assistant', text: '**完成**了，结果在 `out.txt`', createdAt: 3, status: 'done' },
          { id: 'n-1', role: 'assistant', kind: 'notice', text: '任务完成', createdAt: 4, status: 'done' },
        ],
      })
      expect(created).toEqual([
        { title: 'NTR 助理', options: { body: '完成了，结果在 out.txt', tag: 'dsh-ntr-assistant-reply', renotify: true } },
      ])

      // Replaying the same done list and notice transitions never re-notifies.
      slice.foldEvent({
        type: 'assistant/messages',
        binding: { state: 'ready' },
        messages: [
          { id: 'a-1', role: 'assistant', text: '**完成**了，结果在 `out.txt`', createdAt: 3, status: 'done' },
          { id: 'n-1', role: 'assistant', kind: 'notice', text: '', createdAt: 4, status: 'streaming' },
        ],
      })
      slice.foldEvent({
        type: 'assistant/messages',
        binding: { state: 'ready' },
        messages: [
          { id: 'a-1', role: 'assistant', text: '**完成**了，结果在 `out.txt`', createdAt: 3, status: 'done' },
          { id: 'n-1', role: 'assistant', kind: 'notice', text: '任务完成', createdAt: 4, status: 'done' },
        ],
      })
      expect(created).toHaveLength(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps the default blur timing quiet while the page is focused', async () => {
    const created: unknown[] = []
    class FakeNotification {
      static permission = 'granted'
      onclick: (() => void) | null = null
      constructor() {
        created.push(this)
      }
      close(): void {}
    }
    vi.stubGlobal('Notification', FakeNotification)
    try {
      const call = vi.fn(async (endpoint: string) => {
        if (endpoint === 'assistant/snapshot') return makeSnapshot()
        return {}
      })
      const { slice } = makeHarness(call)
      await slice.refresh()
      slice.foldEvent({
        type: 'assistant/messages',
        binding: { state: 'ready' },
        messages: [{ id: 'a-2', role: 'assistant', text: '', createdAt: 5, status: 'streaming' }],
      })
      slice.foldEvent({
        type: 'assistant/messages',
        binding: { state: 'ready' },
        messages: [{ id: 'a-2', role: 'assistant', text: 'done', createdAt: 5, status: 'done' }],
      })
      expect(created).toHaveLength(0)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
