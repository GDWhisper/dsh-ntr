import type { PluginReloadStatus } from '../../protocol.ts'
import type { UiState } from './state.ts'

export interface PluginPageReplacement {
  key: string
  revision: string
}

export interface PluginReloadState {
  version?: string
  verified: boolean
  phase: 'checking' | 'waiting' | 'countdown' | 'paused' | 'reloading'
  activities: PluginReloadStatus['activities']
  complete: boolean
  risks: string[]
  seconds?: number
  replacement?: PluginPageReplacement
  installation?: 'pending' | 'applied' | 'restart-required' | 'failed' | 'unknown'
  /** True while a bare page replacement still waits for a matching host installation record. */
  unconfirmed?: boolean
}

const RELOAD_INTENT_KEY = 'dsh-ntr.pending-page-reload'
const DISMISSED_REPLACEMENT_KEY = 'dsh-ntr.dismissed-page-replacement'
const RELOADED_REVISION_KEY = 'dsh-ntr.reloaded-page-revision'
const OBSERVATION_WINDOW_MS = 10_000
const OBSERVATION_RETRY_MIN_MS = 250
const OBSERVATION_RETRY_MAX_MS = 3000

interface ReloadHost {
  call<T>(endpoint: string, payload?: unknown): Promise<T>
  state(): UiState
  mutate(patch: Partial<UiState>): void
}

export class PluginReloadService {
  private generation = 0
  private timer?: ReturnType<typeof setTimeout>
  private readonly queryTimers = new Set<ReturnType<typeof setTimeout>>()
  private disposed = false
  private lastReplacementKey?: string
  private observationDeadline?: number
  private observationAttempt = 0
  private readRisks?: () => string[]
  private persistDrafts?: () => void
  private reload = (): void => { window.location.reload() }

  constructor(private readonly host: ReloadHost) {}

  setPageGuard(readRisks: () => string[], persistDrafts?: () => void, reload?: () => void): void {
    this.readRisks = readRisks
    this.persistDrafts = persistDrafts
    if (reload !== undefined) this.reload = reload
    if (typeof sessionStorage === 'undefined') return
    try {
      const raw = sessionStorage.getItem(RELOAD_INTENT_KEY)
      if (raw === null) return
      const intent = JSON.parse(raw) as { version?: unknown; at?: unknown }
      if (typeof intent.version === 'string' && /^\d+\.\d+\.\d+$/.test(intent.version)
        && typeof intent.at === 'number' && Date.now() - intent.at >= 0 && Date.now() - intent.at < 10 * 60 * 1000) this.request(intent.version, false)
      else this.clearPrepared()
    } catch {
      this.clearPrepared()
    }
  }

  prepare(version: string): void {
    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(RELOAD_INTENT_KEY, JSON.stringify({ version, at: Date.now() }))
    } catch {
      // Storage is optional; the live page still shows the reload prompt.
    }
  }

  clearPrepared(): void {
    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(RELOAD_INTENT_KEY)
    } catch {
      // Disabled storage cannot carry a reload intent into another page.
    }
  }

  observeReplacement(replacement: PluginPageReplacement): void {
    if (this.disposed || this.host.state().pluginReload !== undefined || this.lastReplacementKey === replacement.key) return
    this.lastReplacementKey = replacement.key
    try {
      if (typeof sessionStorage !== 'undefined' && (sessionStorage.getItem(DISMISSED_REPLACEMENT_KEY) === replacement.key
        || sessionStorage.getItem(RELOADED_REVISION_KEY) === replacement.revision)) return
    } catch (_storageUnavailable) {
      // The instance-local key still suppresses duplicate observations.
    }
    this.observationDeadline = Date.now() + OBSERVATION_WINDOW_MS
    this.observationAttempt = 0
    this.request(undefined, false, replacement)
  }

  request(version?: string, verified = true, replacement?: PluginPageReplacement): void {
    if (this.disposed || this.host.state().pluginReload?.phase === 'reloading') return
    this.clearTimer()
    this.generation++
    this.host.mutate({ pluginReload: { version, verified, phase: 'checking', activities: [], complete: false, risks: [],
      ...(replacement === undefined ? {} : { replacement, installation: 'pending' as const, unconfirmed: true }) } })
    void this.check()
  }

  pause(): void {
    this.clearPrepared()
    this.clearTimer()
    this.generation++
    const current = this.host.state().pluginReload
    if (current?.replacement !== undefined) {
      try {
        if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(DISMISSED_REPLACEMENT_KEY, current.replacement.key)
      } catch (_storageUnavailable) {
        // The paused state remains authoritative for this instance.
      }
    }
    if (current !== undefined) this.host.mutate({ pluginReload: { ...current, phase: 'paused', seconds: undefined } })
  }

  dismiss(): void {
    this.pause()
    this.host.mutate({ pluginReload: undefined })
  }

  async check(reloadOnIdle = false): Promise<void> {
    const current = this.host.state().pluginReload
    if (this.disposed || current === undefined || current.phase === 'reloading') return
    this.clearTimer()
    const generation = ++this.generation
    if (current.unconfirmed !== true) this.host.mutate({ pluginReload: { ...current, phase: 'checking', seconds: undefined } })
    let complete = false
    let activities: PluginReloadStatus['activities'] = []
    let verified = current.verified
    let version = current.version
    let installation = current.installation
    let hostStatus: PluginReloadStatus | undefined
    try {
      let timeout: ReturnType<typeof setTimeout> | undefined
      try {
        const snapshot = await Promise.race([
          Promise.all([
            this.host.call<PluginReloadStatus>('plugin/reload-status'),
            current.version !== undefined || current.replacement !== undefined ? this.host.call<{ version?: string }>('plugin/version') : Promise.resolve(undefined),
          ]),
          new Promise<undefined>(resolve => {
            timeout = setTimeout(() => resolve(undefined), 5000)
            this.queryTimers.add(timeout)
          }),
        ])
        const status = snapshot?.[0]
        hostStatus = status
        if (typeof status?.complete === 'boolean' && Array.isArray(status.activities)
          && status.activities.every(item => typeof item.sessionId === 'string' && typeof item.kind === 'string' && typeof item.count === 'number')) {
          complete = status.complete
          activities = status.activities
        }
        if (current.replacement !== undefined) {
          const result = status?.installation
          const matches = result?.revision === current.replacement.revision
          const application = matches ? result?.application : undefined
          installation = status?.installationTracking !== true ? 'unknown'
            : application === 'applied' || application === 'restart-required' || application === 'unknown'
              ? application : application === 'failed' || application === 'cancelled' || application === 'overridden' ? 'failed' : 'pending'
          version = matches && typeof result?.version === 'string' && result.version !== '' ? result.version : undefined
          verified = installation === 'applied' && version !== undefined && snapshot?.[1]?.version === version
        } else {
          verified = version !== undefined && snapshot?.[1]?.version === version
        }
      } finally {
        if (timeout !== undefined) { clearTimeout(timeout); this.queryTimers.delete(timeout) }
      }
    } catch {
      complete = false
    }
    if (this.disposed || generation !== this.generation) return
    if (current.unconfirmed === true) {
      const evidence = current.replacement !== undefined && hostStatus?.installationTracking === true
        && hostStatus.installation?.revision === current.replacement.revision
      if (!evidence) {
        if (hostStatus !== undefined && hostStatus.installationTracking !== true) {
          this.observationDeadline = undefined
          this.host.mutate({ pluginReload: undefined })
          return
        }
        const remaining = (this.observationDeadline ?? 0) - Date.now()
        if (remaining > 0) {
          const delay = Math.min(OBSERVATION_RETRY_MIN_MS * 2 ** this.observationAttempt, OBSERVATION_RETRY_MAX_MS)
          this.observationAttempt++
          this.timer = setTimeout(() => { void this.check() }, Math.min(delay, remaining))
          return
        }
        this.observationDeadline = undefined
        this.host.mutate({ pluginReload: undefined })
        return
      }
      this.observationDeadline = undefined
    }
    let risks: string[] = []
    try {
      if (this.readRisks === undefined) complete = false
      else risks = this.readRisks()
    } catch {
      complete = false
    }
    if (risks.includes('unknown')) complete = false
    const blocked = !complete || !verified || activities.length > 0 || risks.length > 0 || (typeof document !== 'undefined' && document.hidden)
    const terminal = installation === 'restart-required' || installation === 'failed' || installation === 'unknown'
    this.host.mutate({ pluginReload: { ...current, ...(current.unconfirmed === true ? { unconfirmed: false } : {}),
      version, verified, complete, activities, risks,
      ...(installation === undefined ? {} : { installation }),
      phase: terminal ? 'paused' : blocked ? 'waiting' : 'countdown', seconds: blocked || terminal ? undefined : 5 } })
    if (!complete || terminal) return
    if (!blocked && reloadOnIdle) { this.performReload(); return }
    if (blocked) this.timer = setTimeout(() => { void this.check() }, 2000)
    else this.tick(generation)
  }

  force(): void {
    if (this.disposed || this.host.state().pluginReload === undefined) return
    this.clearTimer()
    this.generation++
    this.performReload()
  }

  dispose(): void {
    this.disposed = true
    this.generation++
    this.clearTimer()
    for (const timer of this.queryTimers) clearTimeout(timer)
    this.queryTimers.clear()
  }

  private tick(generation: number): void {
    this.timer = setTimeout(() => {
      if (this.disposed || generation !== this.generation) return
      const current = this.host.state().pluginReload
      if (current?.phase !== 'countdown') return
      if ((current.seconds ?? 0) <= 1) {
        void this.check(true)
        return
      }
      this.host.mutate({ pluginReload: { ...current, seconds: current.seconds! - 1 } })
      this.tick(generation)
    }, 1000)
  }

  private performReload(): void {
    const current = this.host.state().pluginReload
    if (current === undefined || current.phase === 'reloading') return
    try {
      this.persistDrafts?.()
      this.clearPrepared()
      this.host.mutate({ pluginReload: { ...current, phase: 'reloading', seconds: undefined } })
      this.reload()
      // Navigation commits after this script; a throwing reload must not acknowledge the revision.
      try {
        if (current.replacement !== undefined && typeof sessionStorage !== 'undefined') sessionStorage.setItem(RELOADED_REVISION_KEY, current.replacement.revision)
      } catch (_storageUnavailable) {
        // Disabled storage cannot suppress observations in the next document.
      }
    } catch {
      this.host.mutate({ pluginReload: { ...current, phase: 'paused', complete: false, seconds: undefined } })
    }
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
  }
}
