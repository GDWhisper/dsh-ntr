/**
 * The built-in updater's browser half, lifted out of `AcpStore` (split plan
 * P3b): the throttled `plugin/update-check` read, the explicit
 * `plugin/update-apply` install and the per-version `plugin/release-notes`
 * preview.
 *
 * All three are cached here, not in `UiState`: the throttle windows, the shared
 * in-flight reads and the apply generation guard only decide which host answer
 * may land. What a surface renders still travels through
 * {@link UpdateHost.mutate}, so the notification timing is the facade's.
 *
 * The service never imports the facade; the RPC face, the snapshot, the label
 * resolver and the notice writer arrive through {@link UpdateHost}.
 */

import type { PluginBundleReloadState, PluginReleaseNotes, PluginUpdateState } from '../../protocol.ts'
import { pluginReleaseUrl } from '../../protocol.ts'
import type { UiState } from './state.ts'

/** How long one version's release notes are reused before asking the host again. */
const PLUGIN_RELEASE_NOTES_TTL_MS = 10 * 60 * 1000
/** A body-less answer is retried sooner: the next open may hit a working GitHub. */
const PLUGIN_RELEASE_NOTES_FAILURE_TTL_MS = 60 * 1000
/**
 * How long a fetched update state stays fresh. The settings panel asks on every
 * mount; without this, every open would hit the registry. A forced check (the
 * card's own button) always goes out.
 */
const PLUGIN_UPDATE_TTL_MS = 10 * 60 * 1000
/**
 * How long a cut reload request waits for the event stream to drop and return
 * before the outcome is reported as unknown. The stream reconnects with
 * backoff (1–10s), so this covers a handful of attempts around a real unload.
 */
const PLUGIN_RELOAD_SETTLE_MS = 30_000
/** Upper bound on the reload request itself (the host may queue on the profile file lock). */
const PLUGIN_RELOAD_RPC_DEADLINE_MS = 60_000
/**
 * A confirmed reload usually replaces the page-side plugin as well (the host's
 * client HMR re-adds the bundle row and rebuilds this store), so the success
 * cannot travel in component state. The marker carries it across that
 * replacement: the next store instance's first read consumes it, and only
 * while fresh.
 */
const BUNDLE_RELOAD_MARKER_KEY = 'dsh-ntr.bundle-reload'
const BUNDLE_RELOAD_MARKER_TTL_MS = 30_000

/** Where the NTR settings dialog stood when the reload was confirmed, so its replacement reopens it. */
export interface BundleReloadResume {
  page: string
  fromHost: boolean
}

/** What the replacement instance learns from the marker: fresh, with the dialog to restore when there was one. */
export interface BundleReloadReplacement {
  resume?: BundleReloadResume
}

function writeReloadMarker(resume: BundleReloadResume | undefined): void {
  try {
    sessionStorage.setItem(BUNDLE_RELOAD_MARKER_KEY, JSON.stringify({ at: Date.now(), ...(resume === undefined ? {} : { resume }) }))
  } catch { /* disabled storage: no confirmation, nothing else changes */ }
}

function dropReloadMarker(): void {
  try { sessionStorage.removeItem(BUNDLE_RELOAD_MARKER_KEY) } catch { /* nothing to drop */}
}

/** Consume the marker; a replacement only when it is fresh enough to be this page's own reload. */
function readFreshReloadMarker(): BundleReloadReplacement | undefined {
  try {
    const raw = sessionStorage.getItem(BUNDLE_RELOAD_MARKER_KEY)
    if (raw === null) return undefined
    dropReloadMarker()
    const parsed = JSON.parse(raw) as { at?: unknown; resume?: unknown } | number
    // A marker written before the payload existed is a bare timestamp.
    const at = typeof parsed === 'number' ? parsed : parsed?.at
    // A stamp from the future is not this page's own reload either.
    const age = typeof at === 'number' && Number.isFinite(at) ? Date.now() - at : Number.NaN
    if (!(age >= 0) || age >= BUNDLE_RELOAD_MARKER_TTL_MS) return undefined
    const resume = typeof parsed === 'object' && parsed !== null ? parsed.resume as Partial<BundleReloadResume> | undefined : undefined
    // The page is only screened for shape here; whether it is one of the
    // settings pages is the client entry's call (it owns the list).
    return typeof resume?.page === 'string' && resume.page !== ''
      ? { resume: { page: resume.page, fromHost: resume.fromHost === true } }
      : {}
  } catch {
    return undefined
  }
}

/** What the update service needs from the store, injected. */
export interface UpdateHost {
  /** The `/acp` RPC face (the store's own `call`, code-preserving errors included). */
  call<T>(endpoint: string, payload?: unknown): Promise<T>
  /** Commit one snapshot patch and notify listeners — the store's single writer. */
  mutate(patch: Partial<UiState>): void
  /** The current snapshot (reads only). */
  state(): UiState
  /** The store's locale-bound label resolver (a stable reference across renders). */
  label(zh: string, en: string): string
  /** Re-read the host snapshot — used when the host half was replaced under the page. */
  resync(): void | Promise<void>
  /** Snapshot change notifications; the reload waits on `stream` through them. */
  subscribe(listener: () => void): () => void
  prepareReload?(version: string): void
  clearReloadIntent?(): void
  requestReload?(version?: string, verified?: boolean): void
  /**
   * Reload the page once the host half is a new instance. The host-side toggle
   * is not always followed by the page's own HMR re-importing the bundle (its
   * plugin-event stream can be unavailable, e.g. from the desktop shell's
   * `dsh-app://` origin), so the reload is finished the way the dsh-tela
   * plugin does it: re-bootstrap the page against the new host. Absent when
   * there is no page to reload (tests, a non-browser caller).
   */
  reloadPage?(): void
}

export class UpdateService {
  /** When {@link UiState.pluginUpdate} was last read from the host (epoch ms). */
  private fetchedAt = 0
  /**
   * The shared in-flight `plugin/update-check`. The settings section mounts
   * twice (both entries) and the update popover asks too; without this, two
   * mounts in the same tick each fire their own registry read.
   */
  private inflight?: Promise<PluginUpdateState | undefined>
  /** Re-entry guard for `plugin/update-apply` (a double click is one install). */
  private applying = false
  /** Re-entry guard for `plugin/reload-bundle`; excludes an install in either direction. */
  private reloading = false
  /** Whether this store instance already asked whether it is a reload's replacement. */
  private reloadConfirmationRead = false
  /** When this instance learned it is a reload's replacement; the confirmation is only shown while fresh. */
  private confirmedAt?: number
  /** Set when the store is torn down (a hot reload installs a new one). */
  private disposed = false
  /** The in-flight stream wait of a cut reload, so `dispose()` can end it. */
  private endReloadWait?: (state: PluginBundleReloadState) => void
  /** The resume payload of the reload in flight, re-stamped before the page reloads. */
  private pendingResume?: BundleReloadResume
  /**
   * Update read generation. An apply bumps it so a check that was already in
   * flight (started before the install) cannot land afterwards and overwrite
   * the install's verdict with the pre-install `available`.
   */
  private generation = 0
  /** One version's release notes, so reopening the card does not re-read GitHub. */
  private readonly releaseNotesCache = new Map<string, { at: number; notes: PluginReleaseNotes }>()
  /** Shared in-flight `plugin/release-notes` reads, keyed by version. */
  private readonly releaseNotesInflight = new Map<string, Promise<PluginReleaseNotes | undefined>>()

  constructor(private readonly host: UpdateHost) {}

  /**
   * Read the plugin's update state (`plugin/update-check`). Throttled to ten
   * minutes unless `force`: the settings panel asks on mount, and every
   * remount must not hit the registry.
   *
   * An older host serves no such endpoint (`unknown endpoint`). That is a
   * normal degradation, not an error worth a notice: the answer is `undefined`
   * and the panel simply keeps its update entry hidden.
   */
  async checkPluginUpdate(force = false): Promise<PluginUpdateState | undefined> {
    // One read for every caller while it is in flight, force included: the
    // settings page and the popover mounting together must not hit the
    // registry twice.
    if (this.inflight !== undefined) return this.inflight
    const current = this.host.state().pluginUpdate
    if (!force && current !== undefined && Date.now() - this.fetchedAt < PLUGIN_UPDATE_TTL_MS) {
      return current
    }
    const generation = this.generation
    const inflight = this.readPluginUpdate(generation)
    this.inflight = inflight
    try {
      return await inflight
    } finally {
      this.inflight = undefined
    }
  }

  private async readPluginUpdate(generation: number): Promise<PluginUpdateState | undefined> {
    try {
      const pluginUpdate = await this.host.call<PluginUpdateState>('plugin/update-check')
      // An install started while this read was in flight: its answer is
      // already stale, and the install's verdict owns the state now.
      if (generation !== this.generation) return undefined
      this.fetchedAt = Date.now()
      this.host.mutate({ pluginUpdate })
      return pluginUpdate
    } catch {
      return undefined
    }
  }

  /**
   * Install one exact version (`plugin/update-apply`). The status flips to
   * `applying` first so the badge answers the click; the host's answer then
   * becomes the state.
   *
   * A failed call does NOT prove the install did not happen: on an HMR host
   * the update uninstalls the plugin before reinstalling it, which can cut the
   * response. Whatever the error, the disk may already carry the new version,
   * so the state becomes `restart-required` (the one neutral verdict for "the
   * running code is not the disk's") with `installed` dropped (unknown, not a
   * fact to display) and the notice asks for a reload rather than restoring
   * `available` and pretending nothing changed.
   */
  async applyPluginUpdate(version: string): Promise<PluginUpdateState | undefined> {
    if (this.applying || this.reloading) return undefined
    this.applying = true
    // Any check already in flight predates the install; its answer must not
    // land on top of the install's verdict.
    this.generation += 1
    const previous = this.host.state().pluginUpdate
    if (previous !== undefined) {
      this.host.mutate({ pluginUpdate: { ...previous, status: 'applying' } })
    }
    this.host.prepareReload?.(version)
    try {
      const pluginUpdate = await this.host.call<PluginUpdateState>('plugin/update-apply', { version })
      this.fetchedAt = Date.now()
      this.host.mutate({ pluginUpdate })
      if (pluginUpdate.status === 'applied') this.host.requestReload?.(pluginUpdate.installed ?? version, true)
      else this.host.clearReloadIntent?.()
      return pluginUpdate
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const code = (error as { code?: unknown } | null)?.code
      // Pre-install rejections never began modifying the bundle, so do not
      // leave a stale reload intent armed for the next ten minutes.
      if (code === 'bad_payload' || code === 'unknown_endpoint' || code === 'unsupported') {
        this.host.clearReloadIntent?.()
        const failed: PluginUpdateState = previous !== undefined
          ? { ...previous, status: 'failed', message }
          : { status: 'failed', current: this.host.state().pluginVersion ?? '?', message }
        this.fetchedAt = 0
        this.host.mutate({ pluginUpdate: failed })
        return undefined
      }
      // The disk state is UNKNOWN here: the install may have completed before
      // the response was cut. Keep `latest` for display, drop `installed` so no
      // surface can claim a disk version we never read, and reset the throttle
      // so the next check actually asks the host instead of serving this
      // unknown verdict for ten minutes.
      const interrupted: PluginUpdateState = previous !== undefined
        ? { ...previous, status: 'restart-required', installed: undefined, message }
        : { status: 'restart-required', current: this.host.state().pluginVersion ?? '?', message }
      this.fetchedAt = 0
      this.host.mutate({
        pluginUpdate: interrupted,
        notice: this.host.label(
          '更新请求已中断；请刷新页面确认当前版本。',
          'The update request was interrupted. Reload the page to confirm the installed version.',
        ),
      })
      this.host.requestReload?.(version, false)
      return undefined
    } finally {
      // Invalidate reads that STARTED during the install: their "applying"
      // answer would otherwise land on top of this call's final verdict.
      this.generation += 1
      this.applying = false
    }
  }

  /**
   * Reload this plugin in place (`plugin/reload-bundle`): the host half
   * deselects and reselects its own bundle, which under HMR unloads and
   * re-imports it. The disable step unloads the very plugin serving the
   * request, so a cut response is the shape of the normal success path, not
   * a failure: the service then waits for the event stream to drop and return
   * (the new instance re-registers the route) before answering `applied`.
   * Only a refusal that provably predates the toggle (an older host half, a
   * malformed call) or a definite host answer settles at once.
   *
   * `reloading` and `applying` exclude each other: while a reload runs an
   * install is refused (and the other way round), so the two manager
   * operations never interleave.
   */
  async reloadPlugin(options: { resume?: BundleReloadResume } = {}): Promise<PluginBundleReloadState | undefined> {
    if (this.disposed || this.applying || this.reloading) return undefined
    this.reloading = true
    this.pendingResume = options.resume
    writeReloadMarker(options.resume)
    try {
      let state: PluginBundleReloadState
      try {
        state = await this.callReload()
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code
        const message = error instanceof Error ? error.message : String(error)
        if (code === 'unknown_endpoint' || code === 'unsupported') { dropReloadMarker(); return { status: 'unsupported', message } }
        if (code === 'bad_payload') { dropReloadMarker(); return { status: 'failed', message } }
        state = await this.awaitStreamReturn()
      }
      // A refusal answers in place (nothing was replaced): the marker must
      // not outlive it. A disposed store leaves it to its replacement.
      if (state.status !== 'applied') { if (!this.disposed) dropReloadMarker() }
      else this.afterReload()
      return state
    } finally {
      this.pendingResume = undefined
      this.reloading = false
    }
  }

  /**
   * The store is torn down (a hot reload installs a new one): end the stream
   * wait of a cut reload. Its answer is moot — the component is gone — but the
   * marker stays, because the replacement is what confirms the reload.
   */
  dispose(): void {
    this.disposed = true
    this.endReloadWait?.({ status: 'failed', message: 'the page-side plugin was replaced while waiting' })
  }

  /**
   * Once per store instance: what this instance inherits as the replacement a
   * confirmed reload caused. A refusal or a stale marker answers undefined.
   * Read by the client entry, before any component mounts: the entry reopens
   * the dialog the reload started from, and that dialog is where the footer
   * that confirms the reload lives.
   */
  takeReloadConfirmation(): BundleReloadReplacement | undefined {
    if (this.reloadConfirmationRead) return undefined
    this.reloadConfirmationRead = true
    const replacement = readFreshReloadMarker()
    if (replacement !== undefined) this.confirmedAt = Date.now()
    return replacement
  }

  /** Whether this instance is a reload's replacement, for as long as the confirmation is still news. */
  get reloadConfirmed(): boolean {
    return this.confirmedAt !== undefined && Date.now() - this.confirmedAt < BUNDLE_RELOAD_MARKER_TTL_MS
  }

  /**
   * One reload request, bounded: a host stuck on the profile file lock must
   * not leave the button "reloading" forever. Past the deadline the request
   * counts as cut, and the stream decides; a disposed store ends it at once.
   */
  private async callReload(): Promise<PluginBundleReloadState> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let endWait: () => void = () => {}
    try {
      return await Promise.race([
        this.host.call<PluginBundleReloadState>('plugin/reload-bundle'),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => { reject(new Error('the reload request did not answer within 60s')) }, PLUGIN_RELOAD_RPC_DEADLINE_MS)
          this.endReloadWait = () => { reject(new Error('the page-side plugin was replaced while waiting')) }
          endWait = () => { this.endReloadWait = undefined }
        }),
      ])
    } finally {
      clearTimeout(timer)
      endWait()
    }
  }

  /**
   * Wait for the event stream to drop and come back. A stream that never
   * dropped proves nothing (the cut may have been a network fault), so only
   * the full transition counts; the deadline reports the outcome as unknown
   * and points at the host's own Plugins panel, the one place that can show
   * whether the bundle is still enabled.
   */
  private awaitStreamReturn(): Promise<PluginBundleReloadState> {
    if (this.disposed) return Promise.resolve({ status: 'failed', message: 'the page-side plugin was replaced while waiting' })
    return new Promise(resolve => {
      // A stream that was already down counts as dropped: the unload can drop
      // it before the fetch error lands. It also means a stream that reopened
      // against the still-old instance proves nothing — accepted, the settle
      // is the host's own answer either way.
      let dropped = this.host.state().stream !== 'live'
      let stop = (): void => {}
      const finish = (state: PluginBundleReloadState): void => {
        clearTimeout(timer)
        stop()
        this.endReloadWait = undefined
        resolve(state)
      }
      const timer = setTimeout(() => {
        finish({
          status: 'failed',
          // The host may simply be slow (a profile file lock): it can still run
          // the reload after this answer, so the user is told as much.
          message: 'the reload did not settle within 30s; if the plugin stays unresponsive, check that dsh-ntr is enabled in the host Plugins panel (the host may still perform this reload later)',
        })
      }, PLUGIN_RELOAD_SETTLE_MS)
      stop = this.host.subscribe(() => {
        const live = this.host.state().stream === 'live'
        if (!live) { dropped = true; return }
        if (dropped) finish({ status: 'applied', message: 'the reload response was cut by the unload' })
      })
      this.endReloadWait = finish
    })
  }

  /**
   * The host half is a new instance: nothing read before the reload describes
   * it. A page reloads (the replacement reads the marker, reopens the dialog
   * and reports the outcome); without one (tests, a non-browser caller) the
   * snapshot is re-read in place instead.
   */
  private afterReload(): void {
    if (this.disposed) return
    if (this.host.reloadPage !== undefined) {
      // The settle may have taken the RPC deadline plus the stream wait: a
      // marker stamped at the click would be past its TTL when the reloaded
      // page reads it, so it is stamped again for the page about to boot.
      writeReloadMarker(this.pendingResume)
      this.host.reloadPage()
      return
    }
    this.generation += 1
    this.fetchedAt = 0
    void this.host.resync()
    void this.checkPluginUpdate(true)
  }

  /**
   * One version's release notes (`plugin/release-notes`), cached per version
   * for ten minutes (a body-less answer for one minute); `force` skips the
   * window AND sends `refresh: true` so the host's own cache is bypassed too —
   * otherwise the card's retry would read the same failure back.
   *
   * An older host has no such endpoint, and a transport failure says nothing
   * about the release: both answer a body-less result carrying the release
   * PAGE, which this module can derive without a network. That is a normal
   * degradation, not an error worth a notice — the link still works.
   *
   * The host's answer is remote data: a body that is not a string is dropped,
   * and only an http(s) page becomes a link, so nothing else can reach the
   * renderer.
   */
  async loadPluginReleaseNotes(version: string, force = false): Promise<PluginReleaseNotes | undefined> {
    if (!force) {
      const cached = this.releaseNotesCache.get(version)
      if (cached !== undefined) {
        const ttl = cached.notes.source === 'none'
          ? PLUGIN_RELEASE_NOTES_FAILURE_TTL_MS
          : PLUGIN_RELEASE_NOTES_TTL_MS
        if (Date.now() - cached.at < ttl) return cached.notes
      }
    }
    const inflight = this.releaseNotesInflight.get(version)
    if (inflight !== undefined) return inflight
    const read = (async (): Promise<PluginReleaseNotes> => {
      const page = pluginReleaseUrl(version)
      let notes: PluginReleaseNotes
      try {
        const value = await this.host.call<PluginReleaseNotes>(
          'plugin/release-notes',
          force ? { version, refresh: true } : { version },
        )
        notes = {
          version,
          url: typeof value.url === 'string' && /^https?:\/\//i.test(value.url) ? value.url : page,
          source: value.source === 'github' || value.source === 'changelog' ? value.source : 'none',
          ...(typeof value.body === 'string' ? { body: value.body } : {}),
          ...(value.truncated === true ? { truncated: true } : {}),
          ...(typeof value.message === 'string' ? { message: value.message } : {}),
        }
      } catch {
        notes = { version, url: page, source: 'none' }
      }
      this.releaseNotesCache.set(version, { at: Date.now(), notes })
      return notes
    })()
    this.releaseNotesInflight.set(version, read)
    try {
      return await read
    } finally {
      this.releaseNotesInflight.delete(version)
    }
  }
}
