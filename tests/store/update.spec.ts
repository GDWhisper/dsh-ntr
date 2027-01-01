/**
 * The built-in updater's browser half (split plan P3b): the throttled check,
 * the single-install guard, the generation guard that keeps a stale check from
 * overwriting an install's verdict, and the older-host degradation.
 *
 * Part of the `tests/store.spec.ts` mirror: this is the whole
 * `AcpStore plugin updates` describe, moved verbatim (same title, same case
 * count).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AcpStore, type RpcCall } from '../../src/client/store.ts'

describe('AcpStore plugin updates', () => {
  it('reads the update state, throttles repeat checks, and honors force', async () => {
    let now = 1_000_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const endpoints: string[] = []
      const store = new AcpStore(async (_channel, endpoint) => {
        endpoints.push(endpoint)
        if (endpoint === 'plugin/update-check') {
          return { ok: true, value: { status: 'available', current: '0.2.1', installed: '0.2.1', latest: '9.9.9' } }
        }
        return { ok: true, value: {} }
      }, (zh) => zh)

      expect(await store.checkPluginUpdate()).toMatchObject({ status: 'available', latest: '9.9.9' })
      expect(store.getSnapshot().pluginUpdate).toMatchObject({ status: 'available', latest: '9.9.9' })
      expect(endpoints.filter(endpoint => endpoint === 'plugin/update-check')).toHaveLength(1)

      // Every settings mount inside the window answers from the held state.
      await store.checkPluginUpdate()
      expect(endpoints.filter(endpoint => endpoint === 'plugin/update-check')).toHaveLength(1)

      now += 10 * 60 * 1000
      await store.checkPluginUpdate()
      expect(endpoints.filter(endpoint => endpoint === 'plugin/update-check')).toHaveLength(2)

      // The card's own button always goes out.
      await store.checkPluginUpdate(true)
      expect(endpoints.filter(endpoint => endpoint === 'plugin/update-check')).toHaveLength(3)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('coalesces concurrent checks into one RPC, force included', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    let calls = 0
    const store = new AcpStore(async (_channel, endpoint) => {
      if (endpoint !== 'plugin/update-check') return { ok: true, value: {} }
      calls += 1
      await gate
      return { ok: true, value: { status: 'available', current: '0.2.1', installed: '0.2.1', latest: '9.9.9' } }
    }, (zh) => zh)

    const first = store.checkPluginUpdate()
    const second = store.checkPluginUpdate(true)
    expect(calls).toBe(1)
    release?.()
    expect(await first).toMatchObject({ status: 'available' })
    expect(await second).toEqual(await first)
    expect(calls).toBe(1)
  })

  it('applies the exact latest version and adopts the host answer', async () => {
    const calls: Array<{ endpoint: string; payload: unknown }> = []
    const applied = { status: 'restart-required', current: '0.2.1', installed: '9.9.9', latest: '9.9.9' }
    const store = new AcpStore(async (_channel, endpoint, payload) => {
      calls.push({ endpoint, payload })
      if (endpoint === 'plugin/update-check') {
        return { ok: true, value: { status: 'available', current: '0.2.1', installed: '0.2.1', latest: '9.9.9' } }
      }
      if (endpoint === 'plugin/update-apply') return { ok: true, value: applied }
      return { ok: true, value: {} }
    }, (zh) => zh)

    await store.checkPluginUpdate()
    expect(await store.applyPluginUpdate('9.9.9')).toEqual(applied)
    expect(store.getSnapshot().pluginUpdate).toEqual(applied)
    expect(calls.filter(call => call.endpoint === 'plugin/update-apply')).toEqual([{
      endpoint: 'plugin/update-apply', payload: { version: '9.9.9' },
    }])
    expect(store.getSnapshot().notice).toBeUndefined()
  })

  it('fires one install for a double apply', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    const endpoints: string[] = []
    const applied = { status: 'restart-required', current: '0.2.1', installed: '9.9.9', latest: '9.9.9' }
    const store = new AcpStore(async (_channel, endpoint) => {
      endpoints.push(endpoint)
      if (endpoint === 'plugin/update-check') {
        return { ok: true, value: { status: 'available', current: '0.2.1', installed: '0.2.1', latest: '9.9.9' } }
      }
      if (endpoint === 'plugin/update-apply') {
        await gate
        return { ok: true, value: applied }
      }
      return { ok: true, value: {} }
    }, (zh) => zh)

    await store.checkPluginUpdate()
    const first = store.applyPluginUpdate('9.9.9')
    const second = store.applyPluginUpdate('9.9.9')
    expect(await second).toBeUndefined()
    expect(endpoints.filter(endpoint => endpoint === 'plugin/update-apply')).toHaveLength(1)
    release?.()
    expect(await first).toEqual(applied)
  })

  it('keeps the disk-may-have-changed fact when the install response is interrupted', async () => {
    const endpoints: string[] = []
    const store = new AcpStore(async (_channel, endpoint) => {
      endpoints.push(endpoint)
      if (endpoint === 'plugin/update-check') {
        return { ok: true, value: { status: 'available', current: '0.2.1', installed: '0.2.1', latest: '9.9.9' } }
      }
      if (endpoint === 'plugin/update-apply') throw new Error('socket hang up')
      return { ok: true, value: {} }
    }, (zh) => zh)

    await store.checkPluginUpdate()
    expect(await store.applyPluginUpdate('9.9.9')).toBeUndefined()
    // The update may have completed (HMR uninstall/reinstall); never claim
    // the disk did not change, and never claim the new version is installed.
    const state = store.getSnapshot().pluginUpdate
    expect(state).toMatchObject({
      status: 'restart-required', current: '0.2.1', latest: '9.9.9', message: 'socket hang up',
    })
    // The disk version is unknown, not a fact: no `installed` may survive.
    expect(state?.installed).toBeUndefined()
    expect(store.getSnapshot().notice).toBe('更新请求已中断；请刷新页面确认当前版本。')
    // The throttle was reset, so the next ordinary check really asks the host
    // instead of serving this unknown verdict for ten minutes.
    const checksBefore = endpoints.filter(endpoint => endpoint === 'plugin/update-check').length
    await store.checkPluginUpdate()
    expect(endpoints.filter(endpoint => endpoint === 'plugin/update-check').length).toBe(checksBefore + 1)
  })

  it('drops a check that lands after an apply started (generation guard)', async () => {
    let releaseCheck: (() => void) | undefined
    const gate = new Promise<void>(resolve => { releaseCheck = resolve })
    const applied = { status: 'applied', current: '0.2.1', installed: '9.9.9', latest: '9.9.9' }
    const store = new AcpStore(async (_channel, endpoint) => {
      if (endpoint === 'plugin/update-check') {
        await gate
        return { ok: true, value: { status: 'available', current: '0.2.1', installed: '0.2.1', latest: '9.9.9' } }
      }
      if (endpoint === 'plugin/update-apply') return { ok: true, value: applied }
      return { ok: true, value: {} }
    }, (zh) => zh)

    const check = store.checkPluginUpdate()
    expect(await store.applyPluginUpdate('9.9.9')).toEqual(applied)
    releaseCheck?.()
    // The pre-install read answers `available`; it must not overwrite the
    // install's verdict.
    expect(await check).toBeUndefined()
    expect(store.getSnapshot().pluginUpdate).toEqual(applied)
  })

  it('drops a check that started during an install and lands after it settles', async () => {
    let releaseApply: (() => void) | undefined
    const applyGate = new Promise<void>(resolve => { releaseApply = resolve })
    let releaseCheck: (() => void) | undefined
    const checkGate = new Promise<void>(resolve => { releaseCheck = resolve })
    const applied = { status: 'applied', current: '0.2.1', installed: '9.9.9', latest: '9.9.9' }
    const store = new AcpStore(async (_channel, endpoint) => {
      if (endpoint === 'plugin/update-check') {
        await checkGate
        // The host saw the install in progress; this answer is stale by the
        // time it lands.
        return { ok: true, value: { status: 'applying', current: '0.2.1' } }
      }
      if (endpoint === 'plugin/update-apply') {
        await applyGate
        return { ok: true, value: applied }
      }
      return { ok: true, value: {} }
    }, (zh) => zh)

    const apply = store.applyPluginUpdate('9.9.9')
    const check = store.checkPluginUpdate()
    releaseApply?.()
    expect(await apply).toEqual(applied)
    releaseCheck?.()
    expect(await check).toBeUndefined()
    expect(store.getSnapshot().pluginUpdate).toEqual(applied)
  })

  it('treats a host without the endpoint as a silent degradation', async () => {
    const store = new AcpStore(async () => ({
      ok: false, error: { code: 'unknown_endpoint', message: 'acp: unknown endpoint plugin/update-check' },
    }), (zh) => zh)

    expect(await store.checkPluginUpdate()).toBeUndefined()
    expect(store.getSnapshot().pluginUpdate).toBeUndefined()
    // An older host is a normal deployment, not an error to flash.
    expect(store.getSnapshot().notice).toBeUndefined()
  })

  it.each(['bad_payload', 'unknown_endpoint', 'unsupported'] as const)(
    'clears reload intent without prompting when apply fails before install (%s)',
    async code => {
      const store = new AcpStore(async (_channel, endpoint) => {
        if (endpoint === 'plugin/update-check') {
          return { ok: true, value: { status: 'available', current: '0.2.1', installed: '0.2.1', latest: '9.9.9' } }
        }
        return { ok: false, error: { code, message: 'rejected before install' } }
      }, zh => zh)
      const clearSpy = vi.spyOn(store.pluginReload, 'clearPrepared')
      const reqSpy = vi.spyOn(store.pluginReload, 'request')

      await store.checkPluginUpdate()
      expect(await store.applyPluginUpdate('9.9.9')).toBeUndefined()
      expect(clearSpy).toHaveBeenCalledTimes(1)
      expect(reqSpy).not.toHaveBeenCalled()
      expect(store.getSnapshot().pluginUpdate).toMatchObject({ status: 'failed', current: '0.2.1', installed: '0.2.1' })
      expect(store.getSnapshot().notice).toBeUndefined()
    },
  )
})

/**
 * The in-place plugin reload (`plugin/reload-bundle`, `UpdateService.reloadPlugin`):
 * the browser half of `src/bundle-reload.ts`. The disable step unloads the
 * plugin serving the request, so the response is often cut — the service then
 * reads the outcome off the event stream (down, then back) instead.
 */
class ReloadEventSource {
  static instances: ReloadEventSource[] = []
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 2
  readyState = ReloadEventSource.CONNECTING
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  constructor(readonly url: string) { ReloadEventSource.instances.push(this) }
  emitOpen(): void { this.readyState = ReloadEventSource.OPEN; this.onopen?.() }
  emitClosedError(): void { this.readyState = ReloadEventSource.CLOSED; this.onerror?.() }
  close(): void { this.readyState = ReloadEventSource.CLOSED }
}

describe('AcpStore plugin bundle reload', () => {
  const originalEventSource = globalThis.EventSource

  beforeEach(() => {
    ReloadEventSource.instances = []
    ;(globalThis as unknown as { EventSource: unknown }).EventSource = ReloadEventSource
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    ;(globalThis as unknown as { EventSource: unknown }).EventSource = originalEventSource
  })

  /** A live store whose `/acp` face answers `reload` for `plugin/reload-bundle` and records the rest. */
  function liveStore(reload: () => Promise<unknown>): { store: AcpStore; endpoints: string[] } {
    const endpoints: string[] = []
    const store = new AcpStore(async (_channel, endpoint) => {
      endpoints.push(endpoint)
      if (endpoint === 'plugin/reload-bundle') return reload() as Promise<Awaited<ReturnType<RpcCall>>>
      if (endpoint === 'plugin/update-check') return { ok: true, value: { status: 'current', current: '0.2.1' } }
      return { ok: true, value: {} }
    }, (zh) => zh)
    store.start()
    ReloadEventSource.instances[0].emitOpen()
    expect(store.getSnapshot().stream).toBe('live')
    return { store, endpoints }
  }

  const cut = { ok: false, error: { code: 'fixture_error', message: 'request aborted' } }

  /** Let the rejected RPC reach the stream wait before the test drives the stream. */
  async function settleIntoWait(): Promise<void> {
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
  }

  it('answers the host state and re-reads the host after an applied reload', async () => {
    const { store, endpoints } = liveStore(async () => ({ ok: true, value: { status: 'applied' } }))
    const before = endpoints.length
    expect(await store.updateService.reloadPlugin()).toEqual({ status: 'applied' })
    // The host half is a new instance: a snapshot refresh and a forced check.
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(endpoints.slice(before)).toContain('agents/list')
    expect(endpoints.slice(before)).toContain('plugin/update-check')
    expect(store.getSnapshot().pluginUpdate).toMatchObject({ status: 'current' })
  })

  it('reloads the page after a confirmed reload when the entry supplies a page reloader', async () => withSessionStorage(async () => {
    const reloads: number[] = []
    const endpoints: string[] = []
    const store = new AcpStore(async (_channel, endpoint) => {
      endpoints.push(endpoint)
      if (endpoint === 'plugin/reload-bundle') return { ok: true, value: { status: 'applied' } }
      return { ok: true, value: {} }
    }, (zh) => zh, undefined, () => { reloads.push(1) })
    store.start()
    ReloadEventSource.instances[0].emitOpen()
    const before = endpoints.length
    expect(await store.updateService.reloadPlugin({ resume: { page: 'logs', fromHost: true } })).toEqual({ status: 'applied' })
    expect(reloads).toHaveLength(1)
    // The page is the replacement: no in-place resync races the navigation.
    expect(endpoints.slice(before).filter(endpoint => endpoint !== 'plugin/reload-bundle')).toEqual([])
    // The marker survived for the reloaded page: the dialog reopens and the footer reports the reload.
    expect(new AcpStore(async () => ({ ok: true, value: {} }), (zh) => zh).updateService.takeReloadConfirmation())
      .toEqual({ resume: { page: 'logs', fromHost: true } })
  }))

  it('reloads the page after a cut response settles on the returning stream', async () => withSessionStorage(async () => {
    const reloads: number[] = []
    const store = new AcpStore(async (_channel, endpoint) => {
      if (endpoint === 'plugin/reload-bundle') return cut
      return { ok: true, value: {} }
    }, (zh) => zh, undefined, () => { reloads.push(1) })
    store.start()
    ReloadEventSource.instances[0].emitOpen()
    const pending = store.updateService.reloadPlugin()
    await settleIntoWait()
    ReloadEventSource.instances[0].emitClosedError()
    await vi.advanceTimersByTimeAsync(1_000)
    ReloadEventSource.instances[1].emitOpen()
    await expect(pending).resolves.toMatchObject({ status: 'applied' })
    expect(reloads).toHaveLength(1)
    expect(new AcpStore(async () => ({ ok: true, value: {} }), (zh) => zh).updateService.takeReloadConfirmation()).toEqual({})
  }))

  it('never reloads the page on a refusal', async () => {
    const reloads: number[] = []
    const store = new AcpStore(async () => ({ ok: true, value: { status: 'busy', message: 'an ACP turn is running' } }),
      (zh) => zh, undefined, () => { reloads.push(1) })
    store.start()
    ReloadEventSource.instances[0].emitOpen()
    expect(await store.updateService.reloadPlugin()).toEqual({ status: 'busy', message: 'an ACP turn is running' })
    expect(reloads).toEqual([])
  })

  it('passes a refusal straight through', async () => {
    const { store } = liveStore(async () => ({ ok: true, value: { status: 'busy', message: 'an ACP turn is running' } }))
    expect(await store.updateService.reloadPlugin()).toEqual({ status: 'busy', message: 'an ACP turn is running' })
  })

  it.each([
    ['unknown_endpoint', 'unsupported'],
    ['unsupported', 'unsupported'],
    ['bad_payload', 'failed'],
  ] as const)('settles at once on a %s refusal that predates the toggle', async (code, status) => {
    const { store, endpoints } = liveStore(async () => ({ ok: false, error: { code, message: 'no such endpoint' } }))
    const before = endpoints.length
    expect(await store.updateService.reloadPlugin()).toEqual({ status, message: 'no such endpoint' })
    // Nothing was toggled: no stream wait, no re-read beyond the request itself.
    expect(endpoints.slice(before).filter(endpoint => endpoint !== 'plugin/reload-bundle')).toEqual([])
  })

  it('waits for the event stream to drop and return when the unload cuts the response', async () => {
    const { store, endpoints } = liveStore(async () => cut)
    const before = endpoints.length
    const pending = store.updateService.reloadPlugin()
    await settleIntoWait()
    // Still unanswered while the stream is up.
    let answered = false
    void pending.then(() => { answered = true })
    await settleIntoWait()
    expect(answered).toBe(false)

    ReloadEventSource.instances[0].emitClosedError()
    expect(store.getSnapshot().stream).toBe('down')
    await vi.advanceTimersByTimeAsync(0)
    expect(answered).toBe(false)

    // The backoff reconnect reaches the new instance, which re-registers the route.
    await vi.advanceTimersByTimeAsync(1_000)
    ReloadEventSource.instances[1].emitOpen()
    expect(store.getSnapshot().stream).toBe('live')
    await expect(pending).resolves.toMatchObject({ status: 'applied' })
    expect(endpoints.slice(before)).toContain('plugin/update-check')
  })

  it('reports an unknown outcome when the stream never returns', async () => {
    const { store } = liveStore(async () => cut)
    const pending = store.updateService.reloadPlugin()
    await settleIntoWait()
    ReloadEventSource.instances[0].emitClosedError()
    // Every reconnect attempt below hits a route the unloaded plugin no longer serves.
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(pending).resolves.toMatchObject({
      status: 'failed',
      message: expect.stringContaining('did not settle within 30s'),
    })
  })

  it('proves nothing from a stream that never dropped', async () => {
    const { store } = liveStore(async () => cut)
    const pending = store.updateService.reloadPlugin()
    await settleIntoWait()
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(pending).resolves.toMatchObject({ status: 'failed' })
  })

  /** Node has no storage: an in-memory sessionStorage for the marker cases. */
  function withSessionStorage<T>(run: () => Promise<T>): Promise<T> {
    const mem = new Map<string, string>()
    const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => mem.get(key) ?? null,
        setItem: (key: string, value: string) => { mem.set(key, value) },
        removeItem: (key: string) => { mem.delete(key) },
      },
    })
    return run().finally(() => {
      if (original === undefined) delete (globalThis as { sessionStorage?: unknown }).sessionStorage
      else Object.defineProperty(globalThis, 'sessionStorage', original)
    })
  }

  it('leaves a marker that only the next store instance reads, once', async () => withSessionStorage(async () => {
    const { store } = liveStore(async () => ({ ok: true, value: { status: 'applied' } }))
    expect(store.updateService.takeReloadConfirmation()).toBeUndefined()
    expect(await store.updateService.reloadPlugin()).toEqual({ status: 'applied' })
    // The request's own instance never confirms itself, marker or not.
    expect(store.updateService.takeReloadConfirmation()).toBeUndefined()

    // The host's client HMR rebuilt the plugin: a fresh store reads it once.
    const replacement = new AcpStore(async () => ({ ok: true, value: {} }), (zh) => zh)
    expect(await replacement.updateService.takeReloadConfirmation()).toEqual({})
    expect(replacement.updateService.reloadConfirmed).toBe(true)
    expect(replacement.updateService.takeReloadConfirmation()).toBeUndefined()
    // The marker was consumed: a later instance is not a reload's replacement.
    expect(new AcpStore(async () => ({ ok: true, value: {} }), (zh) => zh).updateService.takeReloadConfirmation()).toBeUndefined()
    // The confirmation is news only while the window lasts.
    const now = Date.now()
    vi.setSystemTime(now + 31_000)
    expect(replacement.updateService.reloadConfirmed).toBe(false)
    vi.setSystemTime(now)
  }))

  it('drops the marker on a refusal', async () => withSessionStorage(async () => {
    const { store } = liveStore(async () => ({ ok: true, value: { status: 'busy' } }))
    expect(await store.updateService.reloadPlugin()).toEqual({ status: 'busy' })
    expect(new AcpStore(async () => ({ ok: true, value: {} }), (zh) => zh).updateService.takeReloadConfirmation()).toBeUndefined()
  }))

  it('ignores a stale marker', async () => withSessionStorage(async () => {
    sessionStorage.setItem('dsh-ntr.bundle-reload', String(Date.now() - 31_000))
    expect(new AcpStore(async () => ({ ok: true, value: {} }), (zh) => zh).updateService.takeReloadConfirmation()).toBeUndefined()
  }))

  it('carries the settings dialog the reload started from, and reads a legacy bare-timestamp marker', async () => withSessionStorage(async () => {
    const { store } = liveStore(async () => cut)
    const pending = store.updateService.reloadPlugin({ resume: { page: 'logs', fromHost: true } })
    await settleIntoWait()
    store.dispose()
    await pending
    const replacement = new AcpStore(async () => ({ ok: true, value: {} }), (zh) => zh)
    expect(replacement.updateService.takeReloadConfirmation()).toEqual({ resume: { page: 'logs', fromHost: true } })

    // Written before the payload existed: still a replacement, with nothing to reopen.
    sessionStorage.setItem('dsh-ntr.bundle-reload', String(Date.now()))
    expect(new AcpStore(async () => ({ ok: true, value: {} }), (zh) => zh).updateService.takeReloadConfirmation()).toEqual({})
  }))

  it.each([
    ['null', 'null', undefined],
    ['not JSON', '{bad', undefined],
    ['empty', '', undefined],
    ['a string at', JSON.stringify({ at: 'x' }), undefined],
    ['a stamp from the future', JSON.stringify({ at: Date.now() + 60_000 }), undefined],
    // Fresh, but nothing usable to reopen: a replacement with no page.
    ['a resume that is a string', JSON.stringify({ at: Date.now(), resume: 'logs' }), {}],
    ['a resume with an empty page', JSON.stringify({ at: Date.now(), resume: { page: '' } }), {}],
  ])('consumes a hostile marker (%s) without throwing, reopening nothing', async (_name, raw, expected) => withSessionStorage(async () => {
    sessionStorage.setItem('dsh-ntr.bundle-reload', raw)
    const store = new AcpStore(async () => ({ ok: true, value: {} }), (zh) => zh)
    expect(store.updateService.takeReloadConfirmation()).toEqual(expected)
    expect(sessionStorage.getItem('dsh-ntr.bundle-reload')).toBeNull()
  }))

  it('normalizes the resume payload to a boolean fromHost', async () => withSessionStorage(async () => {
    sessionStorage.setItem('dsh-ntr.bundle-reload', JSON.stringify({ at: Date.now(), resume: { page: 'logs', fromHost: 'yes' } }))
    expect(new AcpStore(async () => ({ ok: true, value: {} }), (zh) => zh).updateService.takeReloadConfirmation()).toEqual({ resume: { page: 'logs', fromHost: false } })
  }))

  it('does not turn a rejection that lands after the deadline into an unhandled one', async () => {
    let rejectRpc: ((error: Error) => void) | undefined
    const { store } = liveStore(() => new Promise((_resolve, reject) => { rejectRpc = reject }))
    const pending = store.updateService.reloadPlugin()
    await settleIntoWait()
    await vi.advanceTimersByTimeAsync(60_000)
    await settleIntoWait()
    // Past the deadline the stream decides; it never drops, so the answer is the timeout.
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(pending).resolves.toMatchObject({ status: 'failed', message: expect.stringContaining('may still perform this reload later') })
    // The host answers much later with a failure: swallowed by the finished race.
    rejectRpc!(new Error('late failure'))
    await settleIntoWait()
  })

  it('ignores a resume payload without a page', async () => withSessionStorage(async () => {
    sessionStorage.setItem('dsh-ntr.bundle-reload', JSON.stringify({ at: Date.now(), resume: { fromHost: true } }))
    expect(new AcpStore(async () => ({ ok: true, value: {} }), (zh) => zh).updateService.takeReloadConfirmation()).toEqual({})
  }))

  it('cleans up after the stream wait settles: no timer, no listener', async () => {
    const { store } = liveStore(async () => cut)
    const unsubscribes: Array<() => void> = []
    const subscribe = store.subscribe.bind(store)
    vi.spyOn(store, 'subscribe').mockImplementation(listener => {
      const stop = vi.fn(subscribe(listener))
      unsubscribes.push(stop)
      return stop
    })
    const pending = store.updateService.reloadPlugin()
    await settleIntoWait()
    expect(unsubscribes).toHaveLength(1)
    ReloadEventSource.instances[0].emitClosedError()
    const baseline = vi.getTimerCount()
    await vi.advanceTimersByTimeAsync(1_000)
    ReloadEventSource.instances[1].emitOpen()
    await expect(pending).resolves.toMatchObject({ status: 'applied' })
    expect(unsubscribes[0]).toHaveBeenCalledTimes(1)
    // Only the stream client's own timers remain: the 30s wait is gone.
    expect(vi.getTimerCount()).toBeLessThanOrEqual(baseline)
  })

  it('lets the replacement confirm when the store is disposed mid-wait', async () => withSessionStorage(async () => {
    const { store } = liveStore(async () => cut)
    const pending = store.updateService.reloadPlugin()
    await settleIntoWait()
    ReloadEventSource.instances[0].emitClosedError()
    // The host's client HMR tears this store down while the cut request is still unanswered.
    store.dispose()
    await expect(pending).resolves.toMatchObject({ status: 'failed', message: 'the page-side plugin was replaced while waiting' })
    // The marker survives for the replacement, and the dead store keeps no timer.
    expect(sessionStorage.getItem('dsh-ntr.bundle-reload')).not.toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    expect(await store.updateService.reloadPlugin()).toBeUndefined()
    expect(new AcpStore(async () => ({ ok: true, value: {} }), (zh) => zh).updateService.takeReloadConfirmation()).toEqual({})
  }))

  it('is callable again once a reload settled', async () => {
    let answer = 0
    const { store } = liveStore(async () => ({ ok: true, value: { status: ++answer === 1 ? 'busy' : 'applied' } }))
    expect(await store.updateService.reloadPlugin()).toEqual({ status: 'busy' })
    expect(await store.updateService.reloadPlugin()).toEqual({ status: 'applied' })
  })

  it('gives up on a request that never answers and lets the stream decide', async () => {
    let release: (() => void) | undefined
    const { store } = liveStore(() => new Promise(resolve => { release = () => { resolve({ ok: true, value: { status: 'applied' } }) } }))
    const pending = store.updateService.reloadPlugin()
    await settleIntoWait()
    await vi.advanceTimersByTimeAsync(59_000)
    let answered = false
    void pending.then(() => { answered = true })
    await settleIntoWait()
    expect(answered).toBe(false)
    // Past the deadline the request counts as cut: the wait is on the stream now.
    await vi.advanceTimersByTimeAsync(1_000)
    await settleIntoWait()
    ReloadEventSource.instances[0].emitClosedError()
    await vi.advanceTimersByTimeAsync(1_000)
    ReloadEventSource.instances[1].emitOpen()
    await expect(pending).resolves.toMatchObject({ status: 'applied' })
    release!()
  })

  it('ends a hanging request when the store is disposed, keeping the marker', async () => withSessionStorage(async () => {
    const { store } = liveStore(() => new Promise(() => {}))
    const pending = store.updateService.reloadPlugin()
    await settleIntoWait()
    store.dispose()
    await expect(pending).resolves.toMatchObject({ status: 'failed' })
    expect(sessionStorage.getItem('dsh-ntr.bundle-reload')).not.toBeNull()
  }))

  it('keeps an install and a reload from interleaving, in both directions', async () => {
    let release: (() => void) | undefined
    const { store } = liveStore(() => new Promise(resolve => { release = () => { resolve({ ok: true, value: { status: 'busy' } }) } }))
    const pending = store.updateService.reloadPlugin()
    await settleIntoWait()
    expect(await store.applyPluginUpdate('9.9.9')).toBeUndefined()
    expect(await store.updateService.reloadPlugin()).toBeUndefined()
    release!()
    expect(await pending).toEqual({ status: 'busy' })
  })
})
