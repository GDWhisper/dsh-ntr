/**
 * Reload this plugin in place through the harness plugin manager.
 *
 * WHY a toggle: the host offers plugins no "restart DSH" surface (its own
 * manager only reports `restart-required` and tells the user to restart), and
 * this plugin never ends the host process. What the manager does expose — the
 * operation its own Plugins panel uses — is `setBundleEnabled`, and under the
 * host's HMR that is a true reload: deselecting the bundle unloads its
 * entries, HMR evicts its modules, and selecting it again imports them afresh
 * from disk. Every file write stays the manager's.
 *
 * The request that triggers this is cut in half by design. The disable step
 * unloads the very plugin serving the RPC, so the handler's continuation runs
 * inside a disposed plugin: everything it needs is captured before the toggle,
 * and the response may or may not reach the browser. The client treats a cut
 * response as "reload in progress" and waits for the event stream to return
 * (the same contract as `plugin/update-apply` under HMR).
 *
 * Invariant: whenever this service answers without `disabled`, the bundle's
 * selection on disk is enabled. A deselection the host only saved for its next
 * start (`restart-required`) or a reconcile this plugin's own HMR guard
 * deferred (a turn started after the busy check; the manager then answers
 * `applied` for a change that did not happen) would otherwise silently keep
 * NTR out of that start.
 */

import type { PluginBundleReloadState } from './protocol.ts'
import { UPDATE_PACKAGE, describeFieldError, messageOf, unwrapInstallResult } from './update.ts'
import type { UpdateInstallResult } from './update.ts'

/** The plugin-manager face this service needs. Probed, never assumed. */
export interface BundleReloadManagerLike {
  setBundleEnabled?(name: string, enabled: boolean): Promise<UpdateInstallResult | undefined>
}

export interface BundleReloadOptions {
  /** Re-probed on every call so a late-loading service is picked up. */
  resolveManager(): BundleReloadManagerLike | undefined
  /** Whether the profile runs the host's HMR service; without it a toggle only lands on disk. */
  hasHmr(): boolean
  /** True while work must not be interrupted: an ACP turn, an install in flight. */
  isBusy(): boolean
  /** Flips once this plugin instance was unloaded — the proof the disable step really happened. */
  isUnloaded(): boolean
  /**
   * A line on the host process console, the one channel that outlives this
   * plugin. Once unloaded, nothing of the plugin's own (its SSE, its settings
   * page) can report a failed re-enable.
   */
  warn?(message: string): void
}

type Toggle = (enabled: boolean) => Promise<UpdateInstallResult | undefined>

/** `disabled` is present only when the selection could not be put back. */
type Selection = { disabled?: true }

/** Where the user restores the bundle by hand when a reload could not. */
const RECOVERY = 're-enable dsh-ntr in the host Plugins panel'

export class BundleReloadService {
  private reloading = false

  constructor(private readonly options: BundleReloadOptions) {}

  private warn(message: string): void {
    try { this.options.warn?.(`bundle reload: ${message}`) } catch { /* logging must never steer the reload */ }
  }

  async reload(): Promise<PluginBundleReloadState> {
    if (this.reloading) return { status: 'busy', message: 'a reload is already in progress' }
    this.reloading = true
    try {
      return await this.run()
    } finally {
      // Moot once the instance was unloaded; it guards the refusals above.
      this.reloading = false
    }
  }

  private async run(): Promise<PluginBundleReloadState> {
    if (!this.options.hasHmr()) {
      return {
        status: 'restart-required',
        restartReason: 'no-hmr',
        message: 'this profile does not run the host hot reloader; restart DSH instead',
      }
    }
    if (this.options.isBusy()) return { status: 'busy', message: 'an ACP turn or a plugin install is in progress' }
    const manager = this.options.resolveManager()
    const setBundleEnabled = manager?.setBundleEnabled
    if (manager === undefined || setBundleEnabled === undefined) {
      return { status: 'unsupported', message: 'host does not expose the plugin manager' }
    }
    // Bound before the toggle: after the disable step this plugin's context is
    // disposed and must not be read again.
    const toggle: Toggle = enabled => setBundleEnabled.call(manager, UPDATE_PACKAGE, enabled)
    this.warn('deselecting dsh-ntr; it comes back through the reselect that follows')
    let disabled: UpdateInstallResult | undefined
    let thrown: string | undefined
    try {
      disabled = unwrapInstallResult(await toggle(false))
    } catch (error) {
      // A throw is no proof that nothing happened: a cut transport lands
      // here after the manager already ran the operation.
      thrown = messageOf(error)
    }
    // The probe, not the result's shape, decides what happened: an instance
    // that was unloaded must be re-enabled whatever the answer looked like.
    if (!this.options.isUnloaded()) {
      // Nothing was unloaded: the host saved the deselection for its next
      // start, or the reconcile was deferred behind a turn that began after
      // the busy check. Put the selection back before saying so.
      const selection = await this.restore(toggle)
      if (this.options.isUnloaded()) {
        // The deferred reconcile landed while the reselect was in flight, and
        // the reselect did not confirm the selection: unloaded, and possibly
        // still deselected — the one answer here that must carry `disabled`.
        if (selection.disabled === true) {
          this.warn(`dsh-ntr is unloaded and the reselect did not confirm the selection; ${RECOVERY}`)
          return {
            status: 'failed',
            disabled: true,
            message: 'the plugin is unloaded and the reselect did not confirm the selection',
          }
        }
        return { status: 'applied' }
      }
      if (selection.disabled === true) this.warn(`the deselection could not be reverted; ${RECOVERY}`)
      if (thrown !== undefined) return { status: 'failed', ...selection, message: `could not disable the plugin: ${thrown}` }
      if (disabled?.error !== undefined) return { status: 'failed', ...selection, message: describeFieldError(disabled.error) }
      if (disabled?.application === 'restart-required') {
        return {
          status: 'restart-required',
          restartReason: disabled.restartReason ?? 'no-hmr',
          ...selection,
          message: 'the host could not apply the change now',
        }
      }
      if (disabled?.application === 'applied') {
        return { status: 'busy', ...selection, message: 'an ACP turn started during the reload; nothing was reloaded' }
      }
      return { status: 'failed', ...selection, message: `the plugin manager answered ${disabled?.application ?? 'no result'}` }
    }
    // Unloaded: from here on the plugin only comes back through the enable step.
    let enabled: UpdateInstallResult | undefined
    let failure: string | undefined
    try {
      enabled = unwrapInstallResult(await toggle(true))
    } catch (error) {
      failure = messageOf(error)
    }
    if (failure === undefined && enabled !== undefined && enabled.error !== undefined) failure = describeFieldError(enabled.error)
    if (failure !== undefined) {
      this.warn(`dsh-ntr is unloaded and could not be re-enabled: ${failure}; ${RECOVERY}`)
      return { status: 'failed', disabled: true, message: `the plugin is unloaded and could not be re-enabled: ${failure}` }
    }
    if (enabled?.application === 'applied') return { status: 'applied' }
    if (enabled?.application === 'restart-required') {
      this.warn(`dsh-ntr is unloaded and only loads again at the next start (${enabled.restartReason ?? 'no-hmr'}); ${RECOVERY}`)
      return {
        status: 'restart-required',
        restartReason: enabled.restartReason ?? 'no-hmr',
        disabled: true,
        message: 'the plugin is unloaded and loads again at the next start',
      }
    }
    this.warn(`dsh-ntr is unloaded; the plugin manager answered ${enabled?.application ?? 'no result'}; ${RECOVERY}`)
    return { status: 'failed', disabled: true, message: `the plugin is unloaded; the plugin manager answered ${enabled?.application ?? 'no result'}` }
  }

  /** Select the bundle again; the answer says when that could not be made true. */
  private async restore(toggle: Toggle): Promise<Selection> {
    try {
      const result = unwrapInstallResult(await toggle(true))
      if (result !== undefined && result.error === undefined
        && (result.application === 'applied' || result.application === 'restart-required')) return {}
    } catch {
      // Reported through the return value: the caller's answer is what the user sees.
    }
    return { disabled: true }
  }
}
