// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AcpStore } from '../src/client/store.ts'
import { installPluginReloadGuard, pagePluginReplacement, PluginReloadPrompt } from '../src/client/plugin-reload.tsx'
import { installPluginReloadObserver, readPluginReloadStatus } from '../src/reload-status.ts'
import type { PluginReloadStatus } from '../src/protocol.ts'

let bootDescriptor: PropertyDescriptor | undefined
const stores = new Set<AcpStore>()
const disposers: (() => void)[] = []
beforeEach(() => {
  vi.useFakeTimers()
  sessionStorage.clear()
  bootDescriptor = Object.getOwnPropertyDescriptor(window, '__DSH_BOOT__')
})
afterEach(() => {
  cleanup()
  for (const store of stores) store.dispose()
  stores.clear()
  for (const dispose of disposers.splice(0)) dispose()
  if (bootDescriptor === undefined) delete (window as { __DSH_BOOT__?: unknown }).__DSH_BOOT__
  else Object.defineProperty(window, '__DSH_BOOT__', bootDescriptor)
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function fixture(initial: PluginReloadStatus = { activities: [], complete: true }) {
  let status = initial
  let risks: string[] = []
  let version = '0.9.0'
  const endpoints: string[] = []
  const reload = vi.fn()
  const persist = vi.fn()
  const store = new AcpStore(async (_channel, endpoint) => {
    endpoints.push(endpoint)
    if (endpoint === 'plugin/reload-status') return { ok: true, value: { installationTracking: true, ...status } }
    if (endpoint === 'plugin/version') return { ok: true, value: { version } }
    if (endpoint === 'plugin/update-apply') return { ok: true, value: { status: 'applied', current: '0.8.3', installed: '0.9.0' } }
    return { ok: true, value: {} }
  }, zh => zh)
  stores.add(store)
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

describe('first upgrade without an old-client reload marker', () => {
  const release = { version: '0.3.0-rc.4', commit: 'host-build' }
  const boot = { release, entries: [{ id: 'dsh-ntr', rev: 'old-artifact' }] }
  const manifest = { release, modules: [{ id: 'dsh-ntr', rev: 'new-artifact' }] }
  const applied = { operationId: 'install-1', application: 'applied' as const, version: '0.9.0', revision: 'new-artifact' }

  function pageHost(initial: { syncing: boolean; failures: { id: string }[] } = { syncing: false, failures: [] }) {
    let snapshot = initial
    const listeners = new Set<() => void>()
    const modules = { manifest, entries: { state: {
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    } } }
    const ctx = {
      get: (name: string) => name === 'modules' ? modules : {
        list: { getSnapshot: () => ({ byId: {} }) },
        retainInfo: () => ({ getSnapshot: () => ({ retainedBy: {} }) }),
      },
      effect: (setup: () => (() => void) | undefined) => { const dispose = setup(); if (dispose) disposers.push(dispose) },
    }
    Object.defineProperty(window, '__DSH_BOOT__', { configurable: true, writable: true, value: boot })
    return { ctx, modules, update: (next: typeof snapshot) => { snapshot = next; for (const listener of listeners) listener() } }
  }

  it('recognizes only a changed existing artifact within the same host release', () => {
    expect(pagePluginReplacement(boot, manifest)).toEqual({ key: JSON.stringify(['old-artifact', 'new-artifact']), revision: 'new-artifact' })
    expect(pagePluginReplacement(boot, { release, modules: boot.entries })).toBeUndefined()
    expect(pagePluginReplacement({ release, entries: [] }, manifest)).toBeUndefined()
    expect(pagePluginReplacement(boot, { release, modules: [{ id: 'another-plugin', rev: 'new-artifact' }] })).toBeUndefined()
    expect(pagePluginReplacement(boot, { ...manifest, release: { version: '0.3.0-rc.5' } })).toBeUndefined()
    expect(pagePluginReplacement(undefined, manifest)).toBeUndefined()
    expect(pagePluginReplacement(boot, {})).toBeUndefined()
  })

  it('shows the refresh prompt on the first old-release upgrade without requiring a marker', async () => {
    const f = fixture({ complete: true, activities: [{ sessionId: 'other', kind: 'job', label: '后台任务', count: 1 }], installation: applied })
    const host = pageHost()
    expect(sessionStorage.getItem('dsh-ntr.pending-page-reload')).toBeNull()
    installPluginReloadGuard(host.ctx as never, f.store)
    await f.store.pluginReload.check()
    expect(f.store.getSnapshot().pluginReload).toMatchObject({ version: '0.9.0', verified: true, phase: 'waiting', installation: 'applied' })
    render(<PluginReloadPrompt acp={f.store} />)
    expect(screen.getByRole('region', { name: '升级后页面刷新' })).toBeDefined()
    expect(screen.getByRole('list', { name: '任务占用' }).textContent).toContain('后台任务')
    fireEvent.click(screen.getByRole('button', { name: '强制刷新' }))
    expect(f.reload).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '确认强制刷新' }))
    expect(f.reload).toHaveBeenCalledTimes(1)
  })

  it.each(['force', 'automatic'] as const)('does not repeat after %s reload when the boot revision changes but the target does not', async method => {
    const f = fixture({ complete: true, activities: [], installation: applied })
    installPluginReloadGuard(pageHost().ctx as never, f.store)
    await f.store.pluginReload.check()
    if (method === 'force') {
      render(<PluginReloadPrompt acp={f.store} />)
      fireEvent.click(screen.getByRole('button', { name: '强制刷新' }))
      expect(f.reload).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: '确认强制刷新' }))
      cleanup()
    } else await vi.advanceTimersByTimeAsync(5000)
    expect(f.reload).toHaveBeenCalledTimes(1)
    f.store.dispose()
    const next = fixture({ complete: true, activities: [], installation: applied })
    const host = pageHost()
    Object.defineProperty(window, '__DSH_BOOT__', { configurable: true, value: { release, entries: [{ id: 'dsh-ntr', rev: 'intermediate-artifact' }] } })
    installPluginReloadGuard(host.ctx as never, next.store)
    host.update({ syncing: false, failures: [] })
    expect(next.store.getSnapshot().pluginReload).toBeUndefined()
    await vi.advanceTimersByTimeAsync(10000)
    expect(next.reload).not.toHaveBeenCalled()
    expect(next.endpoints).toEqual([])
    host.modules.manifest = { release, modules: [{ id: 'dsh-ntr', rev: 'later-artifact' }] }
    host.update({ syncing: false, failures: [] })
    await vi.advanceTimersByTimeAsync(0)
    expect(next.store.getSnapshot().pluginReload?.unconfirmed).toBe(true)
    await vi.advanceTimersByTimeAsync(10000)
    expect(next.store.getSnapshot().pluginReload).toBeUndefined()
    expect(next.reload).not.toHaveBeenCalled()
  })

  it('remembers a direct forced reload without relying on the confirmation button to pause first', async () => {
    const f = fixture({ complete: true, activities: [], installation: applied })
    installPluginReloadGuard(pageHost().ctx as never, f.store)
    await f.store.pluginReload.check()
    f.store.pluginReload.force()
    expect(f.reload).toHaveBeenCalledTimes(1)
    const next = fixture()
    installPluginReloadGuard(pageHost().ctx as never, next.store)
    expect(next.store.getSnapshot().pluginReload).toBeUndefined()
  })

  it('does not acknowledge a revision when the reload call fails', async () => {
    const f = fixture({ complete: true, activities: [], installation: applied })
    installPluginReloadGuard(pageHost().ctx as never, f.store)
    await f.store.pluginReload.check()
    f.reload.mockImplementationOnce(() => { throw new Error('reload unavailable') })
    f.store.pluginReload.force()
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('paused')
    f.store.dispose()
    const next = fixture({ complete: true, activities: [], installation: applied })
    installPluginReloadGuard(pageHost().ctx as never, next.store)
    expect(next.store.getSnapshot().pluginReload?.replacement?.revision).toBe('new-artifact')
  })

  it('dismisses the prompt on Later and still allows an explicit reload request', async () => {
    const f = fixture({ complete: true, activities: [], installation: applied })
    const host = pageHost()
    installPluginReloadGuard(host.ctx as never, f.store)
    await f.store.pluginReload.check()
    render(<PluginReloadPrompt acp={f.store} />)
    fireEvent.click(screen.getByRole('button', { name: '稍后刷新' }))
    expect(screen.queryByRole('region', { name: '升级后页面刷新' })).toBeNull()
    host.update({ syncing: false, failures: [] })
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.reload).not.toHaveBeenCalled()
    expect(f.store.getSnapshot().pluginReload).toBeUndefined()
    await act(async () => { f.store.pluginReload.request('0.9.0'); await f.store.pluginReload.check() })
    expect(screen.getByRole('region', { name: '升级后页面刷新' })).toBeDefined()
  })

  it('waits for native module reconciliation to settle before creating the prompt', async () => {
    const f = fixture({ complete: true, activities: [], installation: applied })
    const host = pageHost({ syncing: true, failures: [] })
    installPluginReloadGuard(host.ctx as never, f.store)
    expect(f.store.getSnapshot().pluginReload).toBeUndefined()
    host.update({ syncing: false, failures: [{ id: 'dsh-ntr' }] })
    expect(f.store.getSnapshot().pluginReload).toBeUndefined()
    host.update({ syncing: false, failures: [] })
    await f.store.pluginReload.check()
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('countdown')
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.reload).toHaveBeenCalledTimes(1)
  })

  it('keeps a bare replacement hidden until the host reports the matching installation', async () => {
    const f = fixture()
    installPluginReloadGuard(pageHost().ctx as never, f.store)
    render(<PluginReloadPrompt acp={f.store} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(f.store.getSnapshot().pluginReload).toMatchObject({ verified: false, installation: 'pending', unconfirmed: true })
    expect(screen.queryByRole('region', { name: '升级后页面刷新' })).toBeNull()
    expect(f.reload).not.toHaveBeenCalled()
    f.setStatus({ complete: true, activities: [], installation: applied })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(screen.getByText('插件已更新 v0.9.0')).toBeDefined()
    expect(f.store.getSnapshot().pluginReload).toMatchObject({ verified: true, unconfirmed: false })
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(f.reload).toHaveBeenCalledTimes(1)
  })

  it('ignores a replacement when the host cannot report installations', async () => {
    const f = fixture({ complete: true, activities: [], installationTracking: false })
    installPluginReloadGuard(pageHost().ctx as never, f.store)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(f.store.getSnapshot().pluginReload).toBeUndefined()
    const calls = f.endpoints.length
    expect(calls).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.endpoints).toHaveLength(calls)
    expect(f.reload).not.toHaveBeenCalled()
  })

  it('keeps an explicit reload request visible without installation tracking', async () => {
    const f = fixture({ complete: true, activities: [], installationTracking: false })
    f.store.pluginReload.request('0.9.0')
    await f.store.pluginReload.check()
    expect(f.store.getSnapshot().pluginReload).toMatchObject({ version: '0.9.0', verified: true, phase: 'countdown' })
    render(<PluginReloadPrompt acp={f.store} />)
    expect(screen.getByText('插件已更新 v0.9.0')).toBeDefined()
  })

  it('lets an explicit reload request take over a hidden replacement observation', async () => {
    const f = fixture({ complete: true, activities: [] })
    installPluginReloadGuard(pageHost().ctx as never, f.store)
    render(<PluginReloadPrompt acp={f.store} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(screen.queryByRole('region', { name: '升级后页面刷新' })).toBeNull()
    await act(async () => { f.store.pluginReload.request('0.9.0'); await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByText('插件已更新 v0.9.0')).toBeDefined()
    expect(f.store.getSnapshot().pluginReload).toMatchObject({ version: '0.9.0', verified: true })
    expect(f.store.getSnapshot().pluginReload?.unconfirmed).toBeUndefined()
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(f.reload).toHaveBeenCalledTimes(1)
  })

  it('stops hidden observation when the store is disposed', async () => {
    const f = fixture({ complete: true, activities: [] })
    installPluginReloadGuard(pageHost().ctx as never, f.store)
    await vi.advanceTimersByTimeAsync(250)
    f.store.dispose()
    const calls = f.endpoints.length
    await vi.advanceTimersByTimeAsync(20000)
    expect(f.endpoints).toHaveLength(calls)
    expect(f.reload).not.toHaveBeenCalled()
  })

  it('stops checking silently when no installation record matches the replacement', async () => {
    const f = fixture({ complete: true, activities: [] })
    installPluginReloadGuard(pageHost().ctx as never, f.store)
    render(<PluginReloadPrompt acp={f.store} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(9000) })
    expect(f.store.getSnapshot().pluginReload?.unconfirmed).toBe(true)
    expect(screen.queryByRole('region', { name: '升级后页面刷新' })).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(f.store.getSnapshot().pluginReload).toBeUndefined()
    const calls = f.endpoints.length
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.endpoints).toHaveLength(calls)
    expect(f.reload).not.toHaveBeenCalled()
  })

  it('rejects an installation record belonging to another artifact or runtime version', async () => {
    const f = fixture({ complete: true, activities: [], installation: { ...applied, revision: 'another-artifact' } })
    installPluginReloadGuard(pageHost().ctx as never, f.store)
    await f.store.pluginReload.check()
    expect(f.store.getSnapshot().pluginReload?.verified).toBe(false)
    f.setStatus({ complete: true, activities: [], installation: applied })
    f.setVersion('0.8.3')
    await f.store.pluginReload.check()
    await vi.advanceTimersByTimeAsync(6000)
    expect(f.reload).not.toHaveBeenCalled()
  })

  it.each(['failed', 'cancelled', 'overridden', 'unknown', 'restart-required'] as const)('keeps %s outcomes visible without auto-refreshing', async application => {
    const f = fixture({ complete: true, activities: [], installation: { ...applied, application } })
    installPluginReloadGuard(pageHost().ctx as never, f.store)
    await f.store.pluginReload.check()
    expect(f.store.getSnapshot().pluginReload).toMatchObject({ verified: false, phase: 'paused' })
    render(<PluginReloadPrompt acp={f.store} />)
    expect(screen.getByRole('button', { name: '强制刷新' })).toBeDefined()
    expect(screen.getByRole('status').textContent).toContain(application === 'restart-required' ? '升级需要重启 DSH' : '暂停自动刷新')
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.reload).not.toHaveBeenCalled()
  })

  it('does not show a prompt on cold startup, first installation, or a dismissed replacement', async () => {
    const f = fixture({ complete: true, activities: [], installation: applied })
    const host = pageHost()
    Object.defineProperty(window, '__DSH_BOOT__', { configurable: true, value: { release, entries: manifest.modules } })
    installPluginReloadGuard(host.ctx as never, f.store)
    expect(f.store.getSnapshot().pluginReload).toBeUndefined()
    Object.defineProperty(window, '__DSH_BOOT__', { configurable: true, value: { release, entries: [] } })
    host.update({ syncing: false, failures: [] })
    expect(f.store.getSnapshot().pluginReload).toBeUndefined()
    Object.defineProperty(window, '__DSH_BOOT__', { configurable: true, value: boot })
    host.update({ syncing: false, failures: [] })
    await f.store.pluginReload.check()
    f.store.pluginReload.pause()
    const again = fixture({ complete: true, activities: [], installation: applied })
    installPluginReloadGuard(pageHost().ctx as never, again.store)
    expect(again.store.getSnapshot().pluginReload).toBeUndefined()
    host.update({ syncing: false, failures: [] })
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('paused')
  })

  it('ignores unsupported native module-observer shapes', () => {
    const f = fixture()
    const host = pageHost()
    const unknown = { get: (name: string) => name === 'modules' ? { manifest, entries: { state: {} } } : host.ctx.get(name) }
    expect(() => installPluginReloadGuard(unknown as never, f.store)).not.toThrow()
    expect(f.store.getSnapshot().pluginReload).toBeUndefined()
    installPluginReloadGuard(host.ctx as never, f.store)
    f.store.pluginReload.dismiss()
    host.update({ syncing: undefined as never, failures: [] })
    expect(f.store.getSnapshot().pluginReload).toBeUndefined()
  })

  it('releases the native entry observer with the plugin effect', () => {
    const f = fixture()
    const host = pageHost({ syncing: true, failures: [] })
    installPluginReloadGuard(host.ctx as never, f.store)
    for (const dispose of disposers.splice(0)) dispose()
    host.update({ syncing: false, failures: [] })
    expect(f.store.getSnapshot().pluginReload).toBeUndefined()
  })

  it('isolates throwing modules state/manifest and keeps subscription cleanup armed', async () => {
    const f = fixture()
    const listeners = new Set<() => void>()
    const brokenManifest = {
      get manifest() { throw new Error('manifest exploded') },
      entries: { state: {
        getSnapshot: () => ({ syncing: false, failures: [] }),
        subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      } },
    }
    const ctx = {
      get: (name: string) => name === 'modules' ? brokenManifest : {
        list: { getSnapshot: () => ({ byId: {} }) },
        retainInfo: () => ({ getSnapshot: () => ({ retainedBy: {} }) }),
      },
      effect: (setup: () => (() => void) | undefined) => { const dispose = setup(); if (dispose) disposers.push(dispose) },
    }
    expect(() => installPluginReloadGuard(ctx as never, f.store)).not.toThrow()
    expect(listeners.size).toBe(1)
    for (const dispose of disposers.splice(0)) dispose()
    expect(listeners.size).toBe(0)

    const throwingSnapshot = {
      get: (name: string) => name === 'modules' ? {
        manifest,
        entries: { state: {
          getSnapshot: () => { throw new Error('snapshot exploded') },
          subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
        } },
      } : {
        list: { getSnapshot: () => ({ byId: {} }) },
        retainInfo: () => ({ getSnapshot: () => ({ retainedBy: {} }) }),
      },
      effect: (setup: () => (() => void) | undefined) => { const dispose = setup(); if (dispose) disposers.push(dispose) },
    }
    expect(() => installPluginReloadGuard(throwingSnapshot as never, f.store)).not.toThrow()
    expect(listeners.size).toBe(1)
    for (const dispose of disposers.splice(0)) dispose()
    expect(listeners.size).toBe(0)
    await start(f.store)
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('countdown')
  })

  it('acknowledges manifest and host revisions after a regular applied update reload', async () => {
    const f = fixture({ complete: true, activities: [], installation: applied })
    const host = pageHost({ syncing: true, failures: [] })
    installPluginReloadGuard(host.ctx as never, f.store)
    await f.store.applyPluginUpdate('0.9.0')
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.reload).toHaveBeenCalledTimes(1)
    f.store.dispose()

    const next = fixture({ complete: true, activities: [], installation: applied })
    installPluginReloadGuard(pageHost().ctx as never, next.store)
    expect(next.store.getSnapshot().pluginReload).toBeUndefined()
  })

  it('stores dismissed keys and reloaded revisions as bounded sets while reading legacy scalar values', async () => {
    const legacyKey = JSON.stringify(['old-artifact', 'new-artifact'])
    sessionStorage.setItem('dsh-ntr.dismissed-page-replacement', legacyKey)
    const legacyDismissed = fixture({ complete: true, activities: [], installation: applied })
    installPluginReloadGuard(pageHost().ctx as never, legacyDismissed.store)
    expect(legacyDismissed.store.getSnapshot().pluginReload).toBeUndefined()
    legacyDismissed.store.dispose()
    sessionStorage.clear()

    sessionStorage.setItem('dsh-ntr.reloaded-page-revision', 'new-artifact')
    const legacy = fixture({ complete: true, activities: [], installation: applied })
    installPluginReloadGuard(pageHost().ctx as never, legacy.store)
    expect(legacy.store.getSnapshot().pluginReload).toBeUndefined()
    legacy.store.dispose()
    sessionStorage.clear()

    for (let i = 1; i <= 18; i++) {
      const rev = `rev-${i}`
      const fi = fixture({ complete: true, activities: [], installation: { ...applied, revision: rev } })
      const hi = pageHost()
      hi.modules.manifest = { release, modules: [{ id: 'dsh-ntr', rev }] }
      installPluginReloadGuard(hi.ctx as never, fi.store)
      await fi.store.pluginReload.check()
      fi.store.pluginReload.force()
      fi.store.dispose()
    }
    const stored = JSON.parse(sessionStorage.getItem('dsh-ntr.reloaded-page-revision') ?? '{}') as { v: number; ids: string[] }
    expect(stored.v).toBe(1)
    expect(stored.ids).toHaveLength(16)
    expect(stored.ids[0]).toBe('rev-3')
    expect(stored.ids[15]).toBe('rev-18')

    // Suppressed entries survive a stale boot graph.
    const check18 = fixture({ complete: true, activities: [], installation: { ...applied, revision: 'rev-18' } })
    const hc18 = pageHost()
    hc18.modules.manifest = { release, modules: [{ id: 'dsh-ntr', rev: 'rev-18' }] }
    installPluginReloadGuard(hc18.ctx as never, check18.store)
    expect(check18.store.getSnapshot().pluginReload).toBeUndefined()
    check18.store.dispose()
  })

  it('recovers from a cancelled reload after timeout, rolls back only newly added revisions, and commits on pagehide', async () => {
    const readIds = (): string[] => (JSON.parse(sessionStorage.getItem('dsh-ntr.reloaded-page-revision') ?? '{"ids":[]}') as { ids: string[] }).ids
    sessionStorage.setItem('dsh-ntr.reloaded-page-revision', JSON.stringify({ v: 1, ids: ['earlier-rev'] }))
    const f = fixture({ complete: true, activities: [], installation: applied })
    installPluginReloadGuard(pageHost().ctx as never, f.store)
    await f.store.pluginReload.check()
    f.store.pluginReload.force()
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('reloading')
    expect(readIds()).toEqual(['earlier-rev', 'new-artifact'])
    f.store.pluginReload.pause()
    f.store.pluginReload.dismiss()
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('reloading')

    await vi.advanceTimersByTimeAsync(15_000)
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('paused')
    expect(readIds()).toEqual(['earlier-rev'])

    // A late pagehide (user eventually confirmed beforeunload) re-records the revision.
    window.dispatchEvent(new Event('pagehide'))
    expect(readIds()).toEqual(['earlier-rev', 'new-artifact'])
    f.store.dispose()

    // A new request clears any lingering pagehide listener from a previous timeout.
    sessionStorage.clear()
    const fStale = fixture({ complete: true, activities: [], installation: applied })
    installPluginReloadGuard(pageHost().ctx as never, fStale.store)
    await fStale.store.pluginReload.check()
    fStale.store.pluginReload.force()
    await vi.advanceTimersByTimeAsync(15_000)
    fStale.store.pluginReload.request('0.9.1', false)
    window.dispatchEvent(new Event('pagehide'))
    expect(readIds()).toEqual([])
    fStale.store.dispose()

    // Direct pagehide before timeout cancels recovery and preserves reloading state.
    const f2 = fixture({ complete: true, activities: [], installation: { ...applied, revision: 'rev-2' } })
    const h2 = pageHost()
    h2.modules.manifest = { release, modules: [{ id: 'dsh-ntr', rev: 'rev-2' }] }
    installPluginReloadGuard(h2.ctx as never, f2.store)
    await f2.store.pluginReload.check()
    f2.store.pluginReload.force()
    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(f2.store.getSnapshot().pluginReload?.phase).toBe('reloading')
    expect(readIds()).toContain('rev-2')
  })

  it('does not acknowledge manifest revisions for unverified regular reloads or stale host revisions', async () => {
    const f = fixture({ complete: true, activities: [], installation: applied })
    const host = pageHost({ syncing: true, failures: [] })
    installPluginReloadGuard(host.ctx as never, f.store)
    f.setVersion('0.8.3')
    f.store.pluginReload.request('0.9.0', false)
    await f.store.pluginReload.check()
    f.setStatus({ complete: true, activities: [] })
    await f.store.pluginReload.check()
    f.store.pluginReload.force()
    expect(sessionStorage.getItem('dsh-ntr.reloaded-page-revision')).toBeNull()
  })

  it('pauses polling while document is hidden and resumes on visibilitychange', async () => {
    const f = fixture({ complete: true, activities: [{ sessionId: 'other', kind: 'job', count: 1 }] })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    try {
      await start(f.store)
      expect(f.store.getSnapshot().pluginReload?.phase).toBe('waiting')
      const before = f.endpoints.filter(e => e === 'plugin/reload-status').length
      await vi.advanceTimersByTimeAsync(20_000)
      expect(f.endpoints.filter(e => e === 'plugin/reload-status')).toHaveLength(before)

      f.setStatus({ complete: true, activities: [] })
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
      expect(f.endpoints.filter(e => e === 'plugin/reload-status').length).toBeGreaterThan(before)
      expect(f.store.getSnapshot().pluginReload?.phase).toBe('countdown')
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    }
  })

  it('backs off and pauses unverified waits instead of polling forever', async () => {
    const f = fixture()
    f.setVersion('0.8.3')
    await start(f.store)
    expect(f.store.getSnapshot().pluginReload).toMatchObject({ verified: false, phase: 'waiting' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('paused')
    const afterPause = f.endpoints.filter(e => e === 'plugin/reload-status').length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(f.endpoints.filter(e => e === 'plugin/reload-status')).toHaveLength(afterPause)
    expect(sessionStorage.getItem('dsh-ntr.dismissed-page-replacement')).toBeNull()
  })

  it('stops polling verified waits after the maximum wait cap without dismissing the prompt', async () => {
    const f = fixture({ complete: true, activities: [{ sessionId: 'other', kind: 'job', count: 1 }] })
    await start(f.store)
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('waiting')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('paused')
    const afterPause = f.endpoints.filter(e => e === 'plugin/reload-status').length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(f.endpoints.filter(e => e === 'plugin/reload-status')).toHaveLength(afterPause)
  })
})

describe('host installation completion observer', () => {
  function observer(readGraph = () => ({ entries: [{ id: 'dsh-ntr', rev: 'new-artifact' }] })) {
    let listener: ((operation: unknown) => void) | undefined
    const ctx = {
      get: () => ({ graph: readGraph }),
      on: (_name: string, callback: (operation: unknown) => void) => { listener = callback; return () => { listener = undefined } },
      effect: (setup: () => (() => void) | undefined) => { const dispose = setup(); if (dispose) disposers.push(dispose) },
    }
    const read = installPluginReloadObserver(ctx as never)
    return { read, emit: (operation: unknown) => { listener?.(operation) } }
  }
  const settled = { id: 'install-1', reason: 'install', target: 'dsh-ntr', version: '0.9.0', phase: 'settled', application: 'applied' }

  it('captures the native completion and binds it to the installed client artifact', () => {
    const host = observer()
    host.emit({ ...settled, phase: 'started' })
    expect(host.read()).toBeUndefined()
    host.emit(settled)
    expect(host.read()).toEqual({ operationId: 'install-1', application: 'applied', version: '0.9.0', revision: 'new-artifact' })
    host.emit({ ...settled, id: 'next-install', phase: 'started' })
    expect(host.read()).toBeUndefined()
  })

  it('publishes installation tracking and completion even when task services are unavailable', async () => {
    const host = observer()
    host.emit(settled)
    const status = await readPluginReloadStatus({ get: () => undefined } as never, [], host.read)
    expect(status).toMatchObject({ complete: false, installationTracking: true, installation: { operationId: 'install-1', revision: 'new-artifact', application: 'applied' } })
    const unavailable = installPluginReloadObserver({ effect: vi.fn() } as never)
    expect(await readPluginReloadStatus({ get: () => undefined } as never, [], unavailable)).toEqual({ complete: false, activities: [], installationTracking: false })
  })

  it('reports unavailable tracking when the runtime has no event listener API', () => {
    const effect = vi.fn()
    const read = installPluginReloadObserver({ effect } as never)
    expect(read.available).toBe(false)
    expect(read()).toBeUndefined()
    expect(effect).not.toHaveBeenCalled()
  })

  it('does not turn removal, another package or malformed events into installation success', () => {
    const host = observer()
    for (const value of [null, {}, { ...settled, reason: 'remove' }, { ...settled, target: 'another-plugin' }, { ...settled, application: 'future-result' }]) host.emit(value)
    expect(host.read()).toBeUndefined()
  })

  it('reports unknown outcomes and does not guess a missing artifact revision', () => {
    const host = observer(() => { throw new Error('graph unavailable') })
    host.emit({ ...settled, phase: 'unknown' })
    expect(host.read()).toEqual({ operationId: 'install-1', application: 'unknown', version: '0.9.0' })
    for (const dispose of disposers.splice(0)) dispose()
    host.emit(settled)
    expect(host.read()?.application).toBe('unknown')
  })

  it('refreshes a lagging or missing revision within the settle grace window and latches once updated', () => {
    let rev: string | undefined = 'old-artifact'
    let now = 1_000
    let listener: ((operation: unknown) => void) | undefined
    const ctx = {
      get: () => ({ graph: () => ({ entries: rev === undefined ? [] : [{ id: 'dsh-ntr', rev }] }) }),
      on: (_name: string, callback: (operation: unknown) => void) => { listener = callback; return () => { listener = undefined } },
      effect: (setup: () => (() => void) | undefined) => { const dispose = setup(); if (dispose) disposers.push(dispose) },
    }
    const read = installPluginReloadObserver(ctx as never, () => now)
    listener?.({ ...settled, phase: 'started' })
    listener?.(settled)
    expect(read()?.revision).toBe('old-artifact')
    rev = 'new-artifact'
    now += 500
    expect(read()?.revision).toBe('new-artifact')
    // Once updated past startedRevision, a later HMR rebuild must not inherit this installation.
    rev = 'later-dev-rebuild'
    now += 500
    expect(read()?.revision).toBe('new-artifact')

    // A second install missing `started` must not reuse the prior install's startedRevision.
    rev = 'rev-1'
    listener?.({ ...settled, id: 'install-1b', phase: 'started' })
    rev = 'rev-2'
    listener?.({ ...settled, id: 'install-2' })
    expect(read()?.revision).toBe('rev-2')
    rev = 'rev-2-updated'
    now += 500
    expect(read()?.revision).toBe('rev-2-updated')

    // Missing started event + lagging applied revision expires after the grace window.
    rev = 'old-2'
    const read2 = installPluginReloadObserver(ctx as never, () => now)
    listener?.({ ...settled, id: 'install-2b' })
    expect(read2()?.revision).toBe('old-2')
    now += 16_000
    rev = 'too-late-rev'
    expect(read2()?.revision).toBe('old-2')

    // Missing revision at settle recovers once graph() populates inside the grace window.
    rev = undefined
    const read3 = installPluginReloadObserver(ctx as never, () => now)
    listener?.({ ...settled, id: 'install-3', phase: 'unknown' })
    expect(read3()?.revision).toBeUndefined()
    rev = 'recovered-rev'
    now += 1_000
    expect(read3()?.revision).toBe('recovered-rev')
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

  it('ignores non-text, hidden, disabled, and readonly inputs while keeping contenteditable editing checks', async () => {
    const f = fixture()
    installPluginReloadGuard(pageHost() as never, f.store)
    render(<>
      <input type="hidden" defaultValue="csrf-token" />
      <input type="button" defaultValue="Click" />
      <input type="submit" defaultValue="Send" />
      <input type="reset" defaultValue="Reset" />
      <input type="range" defaultValue="50" />
      <input type="color" defaultValue="#ff0000" />
      <input type="HIDDEN" defaultValue="normalized-hidden" />
      <input type="text" readOnly defaultValue="prefilled" />
      <input type="text" disabled defaultValue="disabled" />
      <textarea readOnly defaultValue="readonly text" />
    </>)
    await start(f.store)
    expect(f.store.getSnapshot().pluginReload?.risks).toEqual([])
    expect(f.store.getSnapshot().pluginReload?.phase).toBe('countdown')

    cleanup()
    render(<div contentEditable="TRUE" suppressContentEditableWarning>未保存草稿</div>)
    await start(f.store)
    expect(f.store.getSnapshot().pluginReload?.risks).toEqual(['editing'])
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
        : name === 'workspaceRegistry' ? { list: () => [{ sessionIds: ['s1', 'background'] }] }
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

  it('falls back activity labels to sessionId when host Session rows carry no title', async () => {
    const ctx = host()
    const status = await readPluginReloadStatus({
      ...ctx,
      get: (name: string) => name === 'sessions' ? { list: () => [{ id: 's1' }] }
        : name === 'workspaceRegistry' ? { list: () => [{ sessionIds: ['s1'] }] }
        : name === 'agents' ? { list: () => [{ session: { id: 'agent-sess' }, status: 'running' }] } : undefined,
      waterfall: vi.fn(async (_name: string, request: { sessionId: string }) => [{ kind: 'turn' }]),
    } as never, [])
    expect(status.complete).toBe(true)
    for (const activity of status.activities) expect(typeof activity.label).toBe('string')
    expect(status.activities.find(a => a.kind === 'turn' && a.sessionId === 's1')?.label).toBe('s1')
    expect(status.activities.find(a => a.sessionId === 'agent-sess')?.label).toBe('agent-sess')
  })

  it('falls back to the legacy workspace key when workspaceRegistry is absent', async () => {
    const ctx = host()
    const baseGet = ctx.get
    const status = await readPluginReloadStatus({
      ...ctx,
      get: (name: string) => name === 'workspaceRegistry' ? undefined
        : name === 'workspace' ? baseGet('workspaceRegistry') : baseGet(name),
    } as never, [])
    expect(status.complete).toBe(true)
    expect(status.activities).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'job', sessionId: 'background', count: 2 }),
      expect.objectContaining({ kind: 'schedule', sessionId: 'background' }),
    ]))
  })

  it('falls back to workspace when workspaceRegistry has no list method', async () => {
    const ctx = host()
    const baseGet = ctx.get
    const status = await readPluginReloadStatus({
      ...ctx,
      get: (name: string) => {
        if (name === 'workspaceRegistry') return {}
        if (name === 'workspace') return baseGet('workspaceRegistry')
        return baseGet(name)
      },
    } as never, [])
    expect(status.complete).toBe(true)
    expect(status.activities).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'job', sessionId: 'background', count: 2 }),
      expect.objectContaining({ kind: 'schedule', sessionId: 'background' }),
    ]))
  })

  it('falls back when the workspaceRegistry lookup throws', async () => {
    const ctx = host()
    const get = vi.fn((name: string) => {
      if (name === 'workspaceRegistry') throw new Error('unavailable service')
      return name === 'workspace' ? ctx.get('workspaceRegistry') : ctx.get(name)
    })
    const status = await readPluginReloadStatus({ ...ctx, get } as never, [])
    expect(status.complete).toBe(true)
    expect(get).toHaveBeenCalledWith('workspace')
    expect(status.activities).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'job', sessionId: 'background', count: 2 }),
    ]))
  })

  it('stops probing after finding workspaceRegistry', async () => {
    const ctx = host()
    const get = vi.fn((name: string) => {
      if (name === 'workspace') throw new Error('obsolete service')
      return ctx.get(name)
    })
    expect((await readPluginReloadStatus({ ...ctx, get } as never, [])).complete).toBe(true)
    expect(get).not.toHaveBeenCalledWith('workspace')
  })

  it('does not report idle when a provider fails or services are missing', async () => {
    const ctx = host()
    ctx.waterfall.mockRejectedValue(new Error('provider unavailable'))
    expect((await readPluginReloadStatus(ctx as never, [])).complete).toBe(false)
    expect(await readPluginReloadStatus({ get: () => undefined } as never, [])).toEqual({ complete: false, activities: [] })
    expect(await readPluginReloadStatus({ get: (name: string) => name === 'workspaceRegistry' ? {} : ctx.get(name), waterfall: vi.fn(async () => []) } as never, [])).toEqual({ complete: false, activities: [] })
  })
})
