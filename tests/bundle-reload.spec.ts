/**
 * `plugin/reload-bundle`'s host half: the manager's bundle toggle, the gates
 * that keep a running turn (or a missing HMR) out of it, the unload probe
 * that tells a real unload from a deferred reconcile, and the invariant that
 * every non-success answer leaves the bundle selected again — or says so.
 */

import { describe, expect, it } from 'vitest'
import { BundleReloadService, type BundleReloadManagerLike } from '../src/bundle-reload.ts'
import type { UpdateInstallResult } from '../src/update.ts'

interface Harness {
  service: BundleReloadService
  /** The `enabled` argument of every `setBundleEnabled` call, in order. */
  toggles: boolean[]
  /** Queue of per-call answers; the default is a live `applied`. */
  answers: Array<(enabled: boolean) => UpdateInstallResult | undefined | Promise<UpdateInstallResult | undefined>>
  setUnloaded(value: boolean): void
  flags: { hmr: boolean; busy: boolean }
  /** Every host log line, in order. */
  logs: string[]
}

function harness(manager: Partial<BundleReloadManagerLike> = {}): Harness {
  const toggles: boolean[] = []
  const flags = { hmr: true, busy: false }
  let unloaded = false
  const answers: Harness['answers'] = []
  const face: BundleReloadManagerLike = {
    setBundleEnabled: async (name, enabled) => {
      expect(name).toBe('dsh-ntr')
      toggles.push(enabled)
      const answer = answers.shift()
      return answer === undefined ? { application: 'applied' } : answer(enabled)
    },
    ...manager,
  }
  const logs: string[] = []
  const service = new BundleReloadService({
    resolveManager: () => face,
    hasHmr: () => flags.hmr,
    isBusy: () => flags.busy,
    isUnloaded: () => unloaded,
    warn: message => { logs.push(message) },
  })
  return { service, toggles, answers, logs, setUnloaded: value => { unloaded = value }, flags }
}

describe('BundleReloadService', () => {
  it('reloads through the manager: deselect, unload, reselect', async () => {
    const h = harness()
    // The disable step unloads the plugin before its answer arrives.
    h.answers.push(() => {
      h.setUnloaded(true)
      return { application: 'applied' }
    })
    await expect(h.service.reload()).resolves.toEqual({ status: 'applied' })
    expect(h.toggles).toEqual([false, true])
  })

  it('unwraps the remote envelope the manager may answer through', async () => {
    const h = harness()
    h.answers.push(() => {
      h.setUnloaded(true)
      return { ok: true, value: { application: 'applied' } } as unknown as UpdateInstallResult
    })
    await expect(h.service.reload()).resolves.toEqual({ status: 'applied' })
  })

  it('refuses without HMR before touching the manager', async () => {
    const h = harness()
    h.flags.hmr = false
    await expect(h.service.reload()).resolves.toMatchObject({ status: 'restart-required', restartReason: 'no-hmr' })
    expect(h.toggles).toEqual([])
  })

  it('refuses while a turn (or an install) is busy before touching the manager', async () => {
    const h = harness()
    h.flags.busy = true
    await expect(h.service.reload()).resolves.toMatchObject({ status: 'busy' })
    expect(h.toggles).toEqual([])
  })

  it('answers unsupported on a host whose manager cannot toggle bundles', async () => {
    const h = harness({ setBundleEnabled: undefined })
    await expect(h.service.reload()).resolves.toMatchObject({ status: 'unsupported' })
    expect(h.toggles).toEqual([])
  })

  it('refuses a re-entry while a reload is in flight', async () => {
    const h = harness()
    let release: (() => void) | undefined
    h.answers.push(async () => {
      await new Promise<void>(resolve => { release = resolve })
      h.setUnloaded(true)
      return { application: 'applied' }
    })
    const first = h.service.reload()
    await expect(h.service.reload()).resolves.toMatchObject({ status: 'busy' })
    release!()
    await expect(first).resolves.toEqual({ status: 'applied' })
    expect(h.toggles).toEqual([false, true])
  })

  it('reports the disable failure and leaves the selection alone', async () => {
    const h = harness()
    h.answers.push(() => ({ application: 'failed', error: { code: 'EACCES', diagnostic: 'profile manifest is read-only' } }))
    const result = await h.service.reload()
    expect(result).toMatchObject({ status: 'failed', message: 'EACCES: profile manifest is read-only' })
    expect(result.disabled).toBeUndefined()
    // The selection is put back even after a refusal: a failed reconcile can
    // leave the deselection saved.
    expect(h.toggles).toEqual([false, true])
  })

  it('reports a thrown disable step and restores the selection', async () => {
    const h = harness()
    // The service cannot tell whether a throw landed before or after the
    // manifest write, so the selection is restored anyway.
    h.answers.push(() => { throw new Error('manager disposed') })
    const result = await h.service.reload()
    expect(result).toMatchObject({ status: 'failed', message: 'could not disable the plugin: manager disposed' })
    expect(result.disabled).toBeUndefined()
    expect(h.toggles).toEqual([false, true])
  })

  it('re-enables when the disable step threw because the unload cut the transport', async () => {
    const h = harness()
    h.answers.push(() => {
      h.setUnloaded(true)
      throw new Error('request aborted')
    })
    await expect(h.service.reload()).resolves.toEqual({ status: 'applied' })
    expect(h.toggles).toEqual([false, true])
  })

  it('tells a deferred reconcile (a turn raced in) from a real unload and restores the selection', async () => {
    const h = harness()
    // The HMR guard answers `applied` for a reconcile it only deferred: the
    // plugin keeps running, so the probe stays false.
    await expect(h.service.reload()).resolves.toMatchObject({ status: 'busy' })
    expect(h.toggles).toEqual([false, true])
  })

  it('answers restart-required with the host reason when the deselection was only saved', async () => {
    const h = harness()
    h.answers.push(() => ({ application: 'restart-required', restartReason: 'package-moved' }))
    const result = await h.service.reload()
    expect(result).toMatchObject({ status: 'restart-required', restartReason: 'package-moved' })
    expect(result.disabled).toBeUndefined()
    expect(h.toggles).toEqual([false, true])
  })

  it('answers applied when the restore itself replaced the plugin', async () => {
    const h = harness()
    h.answers.push(() => ({ application: 'restart-required', restartReason: 'package-moved' }))
    // The reselect's reconcile found newer files and replaced the plugin.
    h.answers.push(() => {
      h.setUnloaded(true)
      return { application: 'applied' }
    })
    await expect(h.service.reload()).resolves.toEqual({ status: 'applied' })
    expect(h.toggles).toEqual([false, true])
  })

  it('flags the bundle disabled when the plugin unloads mid-restore but the reselect fails', async () => {
    const h = harness()
    h.answers.push(() => ({ application: 'restart-required', restartReason: 'package-moved' }))
    // The deferred reconcile landed while the reselect was in flight, and the
    // reselect itself failed: unloaded and possibly still deselected.
    h.answers.push(() => {
      h.setUnloaded(true)
      throw new Error('profile locked')
    })
    await expect(h.service.reload()).resolves.toMatchObject({
      status: 'failed',
      disabled: true,
      message: 'the plugin is unloaded and the reselect did not confirm the selection',
    })
    expect(h.logs.at(-1)).toContain('re-enable dsh-ntr in the host Plugins panel')
    expect(h.toggles).toEqual([false, true])
  })

  it('flags the bundle disabled when the restore fails', async () => {
    const h = harness()
    h.answers.push(() => ({ application: 'restart-required', restartReason: 'package-moved' }))
    h.answers.push(() => ({ application: 'failed', error: { code: 'EACCES', diagnostic: 'manifest locked' } }))
    const result = await h.service.reload()
    expect(result).toMatchObject({ status: 'restart-required', disabled: true })
    expect(h.toggles).toEqual([false, true])
  })

  it('flags the bundle disabled when the reselect fails after a real unload', async () => {
    const h = harness()
    h.answers.push(() => {
      h.setUnloaded(true)
      return { application: 'applied' }
    })
    h.answers.push(() => { throw new Error('host-module') })
    await expect(h.service.reload()).resolves.toMatchObject({
      status: 'failed',
      disabled: true,
      message: 'the plugin is unloaded and could not be re-enabled: host-module',
    })
  })

  it('reports a reselect error with the bundle disabled', async () => {
    const h = harness()
    h.answers.push(() => {
      h.setUnloaded(true)
      return { application: 'applied' }
    })
    h.answers.push(() => ({ application: 'restart-required', restartReason: 'unmanaged-plugin', error: { code: 'X', diagnostic: 'boom' } }))
    await expect(h.service.reload()).resolves.toMatchObject({
      status: 'failed',
      disabled: true,
      message: 'the plugin is unloaded and could not be re-enabled: X: boom',
    })
  })

  it('re-enables on the probe alone, whatever the disable answer looked like', async () => {
    const h = harness()
    // Unloaded in spite of an error-shaped answer: the probe is the authority.
    h.answers.push(() => {
      h.setUnloaded(true)
      return { application: 'failed', error: { code: 'WEIRD' } }
    })
    await expect(h.service.reload()).resolves.toEqual({ status: 'applied' })
    expect(h.toggles).toEqual([false, true])
  })

  it('answers failed with no result when the manager goes silent after the unload', async () => {
    const h = harness()
    h.answers.push(() => {
      h.setUnloaded(true)
      return undefined
    })
    h.answers.push(() => undefined)
    await expect(h.service.reload()).resolves.toMatchObject({
      status: 'failed',
      disabled: true,
      message: 'the plugin is unloaded; the plugin manager answered no result',
    })
  })

  it('logs the deselect before the toggle, so a reload that never returns leaves a trace', async () => {
    const h = harness()
    h.answers.push(() => {
      h.setUnloaded(true)
      return { application: 'applied' }
    })
    await h.service.reload()
    expect(h.logs).toEqual(['bundle reload: deselecting dsh-ntr; it comes back through the reselect that follows'])
  })

  it('logs where to recover when the reselect fails after a real unload', async () => {
    const h = harness()
    h.answers.push(() => {
      h.setUnloaded(true)
      return { application: 'applied' }
    })
    h.answers.push(() => ({ application: 'failed', error: { code: 'EACCES', diagnostic: 'manifest locked' } }))
    await h.service.reload()
    expect(h.logs.at(-1)).toBe('bundle reload: dsh-ntr is unloaded and could not be re-enabled: EACCES: manifest locked; re-enable dsh-ntr in the host Plugins panel')
  })

  it('maps a reselect the host only saved to restart-required and logs it', async () => {
    const h = harness()
    h.answers.push(() => {
      h.setUnloaded(true)
      return { application: 'applied' }
    })
    h.answers.push(() => ({ application: 'restart-required', restartReason: 'unmanaged-plugin' }))
    await expect(h.service.reload()).resolves.toEqual({
      status: 'restart-required',
      restartReason: 'unmanaged-plugin',
      disabled: true,
      message: 'the plugin is unloaded and loads again at the next start',
    })
    expect(h.logs.at(-1)).toContain('unmanaged-plugin')
  })

  it('falls back to no-hmr when a saved reselect carries no reason', async () => {
    const h = harness()
    h.answers.push(() => {
      h.setUnloaded(true)
      return { application: 'applied' }
    })
    h.answers.push(() => ({ application: 'restart-required' }))
    await expect(h.service.reload()).resolves.toMatchObject({ status: 'restart-required', restartReason: 'no-hmr', disabled: true })
  })

  it('carries disabled through a thrown disable step whose restore also fails', async () => {
    const h = harness()
    h.answers.push(() => { throw new Error('manager disposed') })
    h.answers.push(() => { throw new Error('lock timeout') })
    const result = await h.service.reload()
    expect(result).toMatchObject({ status: 'failed', disabled: true, message: 'could not disable the plugin: manager disposed' })
    expect(h.logs.at(-1)).toContain('the deselection could not be reverted')
  })

  it('answers busy without a recovery log when the deferred reconcile restores cleanly', async () => {
    const h = harness()
    const result = await h.service.reload()
    expect(result).toMatchObject({ status: 'busy' })
    expect(result.disabled).toBeUndefined()
    expect(h.logs).toHaveLength(1)
  })

  it('resets its re-entry guard, so two reloads in a row both run', async () => {
    const h = harness()
    h.answers.push(() => {
      h.setUnloaded(true)
      return { application: 'applied' }
    })
    await expect(h.service.reload()).resolves.toEqual({ status: 'applied' })
    h.setUnloaded(false)
    h.answers.push(() => {
      h.setUnloaded(true)
      return { application: 'applied' }
    })
    await expect(h.service.reload()).resolves.toEqual({ status: 'applied' })
    expect(h.toggles).toEqual([false, true, false, true])
  })
})
