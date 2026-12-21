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
const MAX_STORED_IDS = 16
const OBSERVATION_WINDOW_MS = 10_000
const OBSERVATION_RETRY_MIN_MS = 250
const OBSERVATION_RETRY_MAX_MS = 3000
const WAITING_RETRY_BASE_MS = 2_000
const WAITING_RETRY_MAX_MS = 15_000
const UNVERIFIED_WAIT_CAP_MS = 60_000
const VERIFIED_WAIT_CAP_MS = 10 * 60_000
const RELOAD_STUCK_TIMEOUT_MS = 15_000

function readStoredIds(key: string): string[] {
  if (typeof sessionStorage === 'undefined') return []
  try {
    const raw = sessionStorage.getItem(key)
    if (raw === null || raw === '') return []
    try {
      const parsed: unknown = JSON.parse(raw)
      // Wrap sets in a versioned object so legacy JSON-array scalar keys
      // (e.g. `JSON.stringify([oldRev, newRev])`) are preserved as one entry.
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        && (parsed as { v?: unknown }).v === 1
        && Array.isArray((parsed as { ids?: unknown }).ids)) {
        return (parsed as { ids: unknown[] }).ids.filter((item): item is string => typeof item === 'string' && item !== '')
      }
    } catch {
      // Legacy scalar string written by earlier builds.
    }
    return [raw]
  } catch {
    return []
  }
}

function hasStoredId(key: string, value: string): boolean {
  return readStoredIds(key).includes(value)
}

function addStoredId(key: string, value: string): boolean {
  if (value === '' || typeof sessionStorage === 'undefined') return false
  try {
    const existing = readStoredIds(key)
    if (existing.includes(value)) return false
    const next = [...existing, value].slice(-MAX_STORED_IDS)
    sessionStorage.setItem(key, JSON.stringify({ v: 1, ids: next }))
    return true
  } catch {
    // Disabled storage cannot persist suppression across documents.
    return false
  }
}

function removeStoredIds(key: string, values: readonly string[]): void {
  if (values.length === 0 || typeof sessionStorage === 'undefined') return
  try {
    const drop = new Set(values)
    const next = readStoredIds(key).filter(item => !drop.has(item))
    if (next.length === 0) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, JSON.stringify({ v: 1, ids: next }))
  } catch {
    // Disabled storage cannot be cleaned up.
  }
}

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
  private waitingDeadline?: number
  private waitingAttempt = 0
  private waitingKind?: 'verified' | 'unverified'
  private lastHostRevision?: string
  private lastHostRevisionVersion?: string
  private lastHostRevisionApplied = false
  private stopVisibility?: () => void
  private reloadRecoveryTimer?: ReturnType<typeof setTimeout>
  private stopPageHide?: () => void
  private readRisks?: () => string[]
  private readCurrentRevision?: () => string | undefined
  private persistDrafts?: () => void
  private reload = (): void => { window.location.reload() }

  constructor(private readonly host: ReloadHost) {}

  setPageGuard(
    readRisks: () => string[],
    persistDrafts?: () => void,
    reload?: () => void,
    readCurrentRevision?: () => string | undefined,
  ): void {
    this.readRisks = readRisks
    this.persistDrafts = persistDrafts
    if (reload !== undefined) this.reload = reload
    if (readCurrentRevision !== undefined) this.readCurrentRevision = readCurrentRevision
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
    if (hasStoredId(DISMISSED_REPLACEMENT_KEY, replacement.key) || hasStoredId(RELOADED_REVISION_KEY, replacement.revision)) return
    this.observationDeadline = Date.now() + OBSERVATION_WINDOW_MS
    this.observationAttempt = 0
    this.request(undefined, false, replacement)
  }

  request(version?: string, verified = true, replacement?: PluginPageReplacement): void {
    if (this.disposed || this.host.state().pluginReload?.phase === 'reloading') return
    this.clearTimer()
    this.clearReloadRecovery()
    this.resetWaiting()
    this.lastHostRevision = undefined
    this.lastHostRevisionVersion = undefined
    this.lastHostRevisionApplied = false
    this.generation++
    this.host.mutate({ pluginReload: { version, verified, phase: 'checking', activities: [], complete: false, risks: [],
      ...(replacement === undefined ? {} : { replacement, installation: 'pending' as const, unconfirmed: true }) } })
    void this.check()
  }

  pause(): void {
    if (this.disposed || this.host.state().pluginReload?.phase === 'reloading') return
    this.clearPrepared()
    this.clearTimer()
    this.clearReloadRecovery()
    this.resetWaiting()
    this.generation++
    const current = this.host.state().pluginReload
    if (current?.replacement !== undefined) addStoredId(DISMISSED_REPLACEMENT_KEY, current.replacement.key)
    if (current !== undefined) this.host.mutate({ pluginReload: { ...current, phase: 'paused', seconds: undefined } })
  }

  dismiss(): void {
    if (this.disposed || this.host.state().pluginReload?.phase === 'reloading') return
    this.pause()
    this.host.mutate({ pluginReload: undefined })
  }

  async check(reloadOnIdle = false, fromPoll = false): Promise<void> {
    const current = this.host.state().pluginReload
    if (this.disposed || current === undefined || current.phase === 'reloading') return
    this.clearTimer()
    if (!fromPoll) this.resetWaiting()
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
        if (status !== undefined) {
          if (typeof status.installation?.revision === 'string' && status.installation.revision !== '') {
            this.lastHostRevision = status.installation.revision
            this.lastHostRevisionVersion = status.installation.version
            this.lastHostRevisionApplied = status.installation.application === 'applied'
          } else {
            this.lastHostRevision = undefined
            this.lastHostRevisionVersion = undefined
            this.lastHostRevisionApplied = false
          }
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
          this.timer = setTimeout(() => { void this.check(false, true) }, Math.min(delay, remaining))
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
    const hidden = typeof document !== 'undefined' && document.hidden
    const blocked = !complete || !verified || activities.length > 0 || risks.length > 0 || hidden
    const terminal = installation === 'restart-required' || installation === 'failed' || installation === 'unknown'
    const nextBase = {
      ...current,
      ...(current.unconfirmed === true ? { unconfirmed: false } : {}),
      version, verified, complete, activities, risks,
      ...(installation === undefined ? {} : { installation }),
    }
    if (!complete || terminal) {
      this.resetWaiting()
      this.host.mutate({ pluginReload: { ...nextBase, phase: terminal ? 'paused' : 'waiting', seconds: undefined } })
      return
    }
    if (!blocked && reloadOnIdle) {
      this.resetWaiting()
      this.performReload(nextBase)
      return
    }
    if (!blocked) {
      this.resetWaiting()
      this.host.mutate({ pluginReload: { ...nextBase, phase: 'countdown', seconds: 5 } })
      this.tick(generation)
      return
    }
    if (hidden) {
      this.host.mutate({ pluginReload: { ...nextBase, phase: 'waiting', seconds: undefined } })
      this.watchVisibility(generation)
      return
    }
    const kind: 'verified' | 'unverified' = verified ? 'verified' : 'unverified'
    if (this.waitingKind !== kind || this.waitingDeadline === undefined) {
      this.waitingKind = kind
      this.waitingDeadline = Date.now() + (kind === 'verified' ? VERIFIED_WAIT_CAP_MS : UNVERIFIED_WAIT_CAP_MS)
      this.waitingAttempt = 0
    }
    const remaining = this.waitingDeadline - Date.now()
    if (remaining <= 0) {
      this.resetWaiting()
      this.host.mutate({ pluginReload: { ...nextBase, phase: 'paused', seconds: undefined } })
      return
    }
    this.host.mutate({ pluginReload: { ...nextBase, phase: 'waiting', seconds: undefined } })
    const rawDelay = this.waitingAttempt < 4
      ? WAITING_RETRY_BASE_MS
      : Math.min(WAITING_RETRY_BASE_MS * 2 ** (this.waitingAttempt - 3), WAITING_RETRY_MAX_MS)
    this.waitingAttempt++
    this.timer = setTimeout(() => { void this.check(false, true) }, Math.min(rawDelay, remaining))
  }

  force(): void {
    if (this.disposed || this.host.state().pluginReload === undefined) return
    this.clearTimer()
    this.resetWaiting()
    this.generation++
    this.performReload()
  }

  dispose(): void {
    this.disposed = true
    this.generation++
    this.clearTimer()
    this.clearReloadRecovery()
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

  private revisionsToAcknowledge(current: PluginReloadState): string[] {
    if (current.replacement !== undefined) return [current.replacement.revision]
    if (current.verified !== true || (current.installation !== undefined && current.installation !== 'applied')) return []
    const out: string[] = []
    if (this.lastHostRevision !== undefined && this.lastHostRevisionApplied
      && (current.version === undefined || this.lastHostRevisionVersion === current.version)) {
      out.push(this.lastHostRevision)
    }
    try {
      const manifestRev = this.readCurrentRevision?.()
      if (typeof manifestRev === 'string' && manifestRev !== '' && !out.includes(manifestRev)) out.push(manifestRev)
    } catch {
      // Optional manifest reader must not block reload.
    }
    return out
  }

  private performReload(override?: PluginReloadState): void {
    const current = override ?? this.host.state().pluginReload
    if (current === undefined || current.phase === 'reloading') return
    this.clearReloadRecovery()
    const targetRevisions = this.revisionsToAcknowledge(current)
    const addedRevisions: string[] = []
    try {
      this.persistDrafts?.()
      this.clearPrepared()
      this.host.mutate({ pluginReload: { ...current, phase: 'reloading', seconds: undefined } })
      this.reload()
      // Record right after reload() returns for fast teardown / test doubles;
      // the recovery timer rolls newly added entries back if navigation is cancelled.
      for (const rev of targetRevisions) {
        if (addStoredId(RELOADED_REVISION_KEY, rev)) addedRevisions.push(rev)
      }
      this.armReloadRecovery(targetRevisions, addedRevisions)
    } catch {
      removeStoredIds(RELOADED_REVISION_KEY, addedRevisions)
      this.host.mutate({ pluginReload: { ...current, phase: 'paused', complete: false, seconds: undefined } })
    }
  }

  private armReloadRecovery(allRevisions: readonly string[], addedRevisions: readonly string[]): void {
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const onPageHide = (event: Event): void => {
        if ((event as { persisted?: unknown }).persisted === true) return
        for (const rev of allRevisions) addStoredId(RELOADED_REVISION_KEY, rev)
        this.clearReloadRecovery()
      }
      window.addEventListener('pagehide', onPageHide)
      this.stopPageHide = () => { window.removeEventListener('pagehide', onPageHide) }
    }
    this.reloadRecoveryTimer = setTimeout(() => {
      this.reloadRecoveryTimer = undefined
      if (this.disposed) return
      const latest = this.host.state().pluginReload
      if (latest?.phase !== 'reloading') return
      removeStoredIds(RELOADED_REVISION_KEY, addedRevisions)
      this.host.mutate({ pluginReload: { ...latest, phase: 'paused', seconds: undefined } })
    }, RELOAD_STUCK_TIMEOUT_MS)
  }

  private clearReloadRecovery(): void {
    if (this.reloadRecoveryTimer !== undefined) clearTimeout(this.reloadRecoveryTimer)
    this.reloadRecoveryTimer = undefined
    this.stopPageHide?.()
    this.stopPageHide = undefined
  }

  private watchVisibility(generation: number): void {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return
    const onVisibility = (): void => {
      if (this.disposed || generation !== this.generation || document.hidden) return
      this.clearVisibilityWatch()
      void this.check(false, true)
    }
    document.addEventListener('visibilitychange', onVisibility)
    this.stopVisibility = () => { document.removeEventListener('visibilitychange', onVisibility) }
  }

  private clearVisibilityWatch(): void {
    this.stopVisibility?.()
    this.stopVisibility = undefined
  }

  private resetWaiting(): void {
    this.waitingDeadline = undefined
    this.waitingAttempt = 0
    this.waitingKind = undefined
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    this.clearVisibilityWatch()
  }
}
