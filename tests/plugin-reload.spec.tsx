// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AcpStore } from '../src/client/store.ts'
import { installPluginReloadGuard, PluginReloadPrompt } from '../src/client/plugin-reload.tsx'
import { readPluginReloadStatus } from '../src/reload-status.ts'
import type { PluginReloadStatus } from '../src/protocol.ts'

beforeEach(() => { vi.useFakeTimers(); sessionStorage.clear() })
afterEach(() => { cleanup(); vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks() })

function fixture(initial: PluginReloadStatus = { activities: [], complete: true }) {
  let status = initial
  let risks: string[] = []
  let version = '0.9.0'
  const endpoints: string[] = []
  const reload = vi.fn()
  const persist = vi.fn()
  const store = new AcpStore(async (_channel, endpoint) => {
    endpoints.push(endpoint)
    if (endpoint === 'plugin/reload-status') return { ok: true, value: status }
    if (endpoint === 'plugin/version') return { ok: true, value: { version } }
    if (endpoint === 'plugin/update-apply') return { ok: true, value: { status: 'applied', current: '0.8.3', installed: '0.9.0' } }
    return { ok: true, value: {} }
  }, zh => zh)
  store.pluginReload.setPageGuard(() => risks, persist, reload)
  return { store, reload, persist, endpoints, setVersion: (next: string) => { version = next }, setStatus: (next: PluginReloadStatus) => { status = next }, setRisks: (next: string[]) => { risks = next } }
}

async function start(store: AcpStore, verified = true) {
  store.pluginReload.request('0.9.0', verified)
  await store.pluginReload.check()
}

describe('post-update page reload', () => {
  it('shows a countdown after an applied update and reloads exactly once after a fresh idle check', async () => {
    const f = fixture()
    await f.store.applyPluginUpdate('0.9.0')
    await f.store.pluginReload.check()
    expect(f.store.getSnapshot().pluginReload).toMatchObject({ phase: 'countdown', seconds: 5, verified: true })
    await vi.advanceTimersByTimeAsync(4000)
    expect(f.reload).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.reload).toHaveBeenCalledTimes(1)
    expect(f.persist).toHaveBeenCalledTimes(1)
    expect(f.endpoints.filter(e => e === 'plugin/reload-status').length).toBeGreaterThanOrEqual(2)
    await vi.advanceTimersByTimeAsync(10000)
    f.store.pluginReload.request('0.9.0')
    expect(f.reload).toHaveBeenCalledTimes(1)
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('reloading')
  })

  it('waits for tasks from other sessions and starts the countdown only when they finish', async () => {
    const f = fixture({ complete: true, activities: [{ sessionId: 'other', kind: 'job', label: '后台构建', count: 2 }] })
    await start(f.store)
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('waiting')
    await vi.advanceTimersByTimeAsync(6000)
    expect(f.reload).not.toHaveBeenCalled()
    f.setStatus({ complete: true, activities: [] })
    await vi.advanceTimersByTimeAsync(2000)
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('countdown')
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.reload).toHaveBeenCalledTimes(1)
  })

  it('does not reload if a task starts during the countdown', async () => {
    const f = fixture()
    await start(f.store)
    f.setStatus({ complete: true, activities: [{ sessionId: 's1', kind: 'turn', count: 1 }] })
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.reload).not.toHaveBeenCalled()
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('waiting')
  })

  it('fails closed on unknown activity, invalid responses, and local attachments', async () => {
    const f = fixture({ complete: false, activities: [] })
    await start(f.store)
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.reload).not.toHaveBeenCalled()
    f.setStatus({ complete: true, activities: [] })
    f.setRisks(['attachments'])
    await f.store.pluginReload.check()
    expect(f.store.getSnapshot().pluginReload).toMatchObject({ phase: 'waiting', risks: ['attachments'] })
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.reload).not.toHaveBeenCalled()
  })

  it('pauses the countdown and disposes pending timers', async () => {
    const f = fixture()
    await start(f.store)
    f.store.pluginReload.pause()
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.reload).not.toHaveBeenCalled()
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('paused')
    await f.store.pluginReload.check()
    f.store.dispose()
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.reload).not.toHaveBeenCalled()
  })

  it('requires explicit confirmation to force reload without stopping or reinstalling anything', async () => {
    const f = fixture({ complete: true, activities: [{ sessionId: 'other', kind: 'subagent', label: '独立任务', count: 1 }] })
    await start(f.store)
    render(<PluginReloadPrompt acp={f.store} />)
    expect(screen.getByRole('region', { name: '升级后页面刷新' })).toBeDefined()
    expect(screen.getByRole('list', { name: '任务占用' }).textContent).toContain('独立任务')
    fireEvent.click(screen.getByRole('button', { name: '强制刷新' }))
    expect(f.reload).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('无法保证任务不受影响')
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    expect(f.reload).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '强制刷新' }))
    fireEvent.click(screen.getByRole('button', { name: '确认强制刷新' }))
    expect(f.reload).toHaveBeenCalledTimes(1)
    expect(f.endpoints.every(e => e === 'plugin/reload-status' || e === 'plugin/version')).toBe(true)
  })

  it('keeps unknown activity visible and offers force reload or retry', async () => {
    const f = fixture({ complete: false, activities: [] })
    await start(f.store)
    render(<PluginReloadPrompt acp={f.store} />)
    expect(screen.getByRole('status').textContent).toContain('无法确认任务占用')
    expect(screen.getByRole('button', { name: '强制刷新' })).toBeDefined()
    expect(screen.getByRole('button', { name: '重新检查' })).toBeDefined()
  })

  it('does not claim an interrupted install succeeded until the target version is confirmed', async () => {
    const f = fixture()
    await start(f.store, false)
    expect(f.store.getSnapshot().pluginReload?.verified).toBe(true)
    expect(f.endpoints).toContain('plugin/version')
    expect(f.reload).not.toHaveBeenCalled()
  })

  it('does not auto-refresh while the installed target is not yet running in the host', async () => {
    const f = fixture()
    f.setVersion('0.8.3')
    await start(f.store)
    expect(f.store.getSnapshot().pluginReload).toMatchObject({ verified: false, phase: 'waiting' })
    await vi.advanceTimersByTimeAsync(6000)
    expect(f.reload).not.toHaveBeenCalled()
    f.setVersion('0.9.0')
    await f.store.pluginReload.check()
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('countdown')
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.reload).toHaveBeenCalledTimes(1)
  })

  it('preserves the reload intent across client replacement and clears it before refreshing', async () => {
    const first = fixture()
    first.store.pluginReload.prepare('0.9.0')
    first.store.dispose()
    const next = fixture()
    await next.store.pluginReload.check()
    expect(next.store.getSnapshot().pluginReload).toMatchObject({ version: '0.9.0', verified: true, phase: 'countdown' })
    await vi.advanceTimersByTimeAsync(5000)
    expect(next.reload).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem('dsh-ntr.pending-page-reload')).toBeNull()
  })

  it('ignores a late idle result after the user pauses', async () => {
    let release!: (value: { ok: true; value: PluginReloadStatus }) => void
    const pending = new Promise<{ ok: true; value: PluginReloadStatus }>(resolve => { release = resolve })
    const store = new AcpStore(async () => pending, zh => zh)
    const reload = vi.fn()
    store.pluginReload.setPageGuard(() => [], () => {}, reload)
    store.pluginReload.request('0.9.0')
    store.pluginReload.pause()
    release({ ok: true, value: { complete: true, activities: [] } })
    await vi.advanceTimersByTimeAsync(10000)
    expect(reload).not.toHaveBeenCalled()
    expect(store.getSnapshot().pluginReload?.phase).toBe('paused')
  })

  it('times out a stuck task query without auto-refreshing', async () => {
    const store = new AcpStore(async () => new Promise(() => {}), zh => zh)
    const reload = vi.fn()
    store.pluginReload.setPageGuard(() => [], () => {}, reload)
    store.pluginReload.request('0.9.0')
    await vi.advanceTimersByTimeAsync(5000)
    expect(store.getSnapshot().pluginReload).toMatchObject({ complete: false, phase: 'waiting' })
    expect(reload).not.toHaveBeenCalled()
  })
})

describe('page reload loss guards', () => {
  function pageHost(attachments = false) {
    return { get: () => ({
      list: { getSnapshot: () => ({ byId: { current: {}, other: {} } }) },
      retainInfo: (id: string) => ({ getSnapshot: () => ({ retainedBy: { draft: attachments && id === 'other' ? 1 : 0 } }) }),
    }) }
  }

  it('detects attachments retained by another conversation', async () => {
    const f = fixture()
    installPluginReloadGuard(pageHost(true) as never, f.store)
    await start(f.store)
    expect(f.store.getSnapshot().pluginReload).toMatchObject({ phase: 'waiting', risks: ['attachments'] })
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.reload).not.toHaveBeenCalled()
  })

  it('defers for unfinished text, open dialogs and prompt focus', async () => {
    const f = fixture()
    installPluginReloadGuard(pageHost() as never, f.store)
    render(<><textarea defaultValue="未保存内容" /><div role="dialog">编辑中</div><section className="ntr-plugin-reload"><button>稍后</button></section></>)
    screen.getByRole('button', { name: '稍后' }).focus()
    await start(f.store)
    expect(f.store.getSnapshot().pluginReload?.risks).toEqual(expect.arrayContaining(['editing', 'dialog', 'focus']))
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('waiting')
  })

  it('does not infer safety when the page session source is unavailable', async () => {
    const f = fixture()
    installPluginReloadGuard({ get: () => undefined } as never, f.store)
    await start(f.store)
    expect(f.store.getSnapshot().pluginReload).toMatchObject({ complete: false, phase: 'waiting', risks: ['unknown'] })
  })
})

describe('host reload activity snapshot', () => {
  function host() {
    return {
      get: (name: string) => name === 'sessions' ? { list: () => [{ id: 's1', title: '当前会话' }] }
        : name === 'workspace' ? { list: () => [{ sessionIds: ['s1', 'background'] }] }
        : name === 'agents' ? { list: () => [{ session: { id: 's1' }, status: 'running' }] } : undefined,
      waterfall: vi.fn(async (_name: string, request: { sessionId: string }) => request.sessionId === 'background'
        ? [{ kind: 'job', items: [{ label: 'job1' }, { label: 'job2' }] }, { kind: 'schedule' }] : [{ kind: 'turn' }]),
    }
  }

  it('combines native, ACP, background jobs and schedules across sessions', async () => {
    const ctx = host()
    const status = await readPluginReloadStatus(ctx as never, [{ sessionId: 'acp1', agentId: 'claude', dshSessionId: 's1' }])
    expect(status.complete).toBe(true)
    expect(status.activities).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'acp', sessionId: 's1' }),
      expect.objectContaining({ kind: 'turn', sessionId: 's1' }),
      expect.objectContaining({ kind: 'job', sessionId: 'background', count: 2 }),
      expect.objectContaining({ kind: 'schedule', sessionId: 'background' }),
    ]))
    expect(status.activities.filter(a => a.kind === 'turn')).toHaveLength(1)
    expect(ctx.waterfall).toHaveBeenCalledWith('workspace/session-activity', { sessionId: 'background' }, expect.any(Function))
  })

  it('does not report idle when a provider fails or services are missing', async () => {
    const ctx = host()
    ctx.waterfall.mockRejectedValue(new Error('provider unavailable'))
    expect((await readPluginReloadStatus(ctx as never, [])).complete).toBe(false)
    expect(await readPluginReloadStatus({ get: () => undefined } as never, [])).toEqual({ complete: false, activities: [] })
  })
})
