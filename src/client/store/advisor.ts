/**
 * Advisor mode browser-side writes and transient state, lifted out of AcpStore.
 *
 * Lives in its own cluster so the facade stays inside its line budget: the
 * settings write (optimistic then host-authoritative), the model catalog and
 * per-model effort metadata, the per-session switch cache, and the two
 * transient overlay frames.
 *
 * Writes are latest-request-wins per field: both stale success snapshots and
 * stale failure rollbacks must never overwrite a newer operation (ADV-C02).
 */

import type {
  AcpAdvisorModelInfo,
  AcpAdvisorModelOption,
  AcpAdvisorPatch,
  AcpAdvisorResult,
  AcpAdvisorReviewPhase,
  AcpAdvisorSessionResult,
  AcpAdvisorSessionState,
  AcpAdvisorSettings,
  AcpAdvisorTestResult,
  AcpAdvisorTrigger,
  AcpEvent,
} from '../../protocol.ts'
import { DEFAULT_ADVISOR_SETTINGS, advisorModelKey } from '../../protocol.ts'
import type { UiState } from './state.ts'

export interface AdvisorClientHost {
  call<T>(endpoint: string, payload?: unknown): Promise<T>
  mutate(patch: Partial<UiState>): void
  state(): UiState
  flashError(error: unknown): void
}

/** Fill fields a stage-1 host half may omit so the card never reads undefined lists. */
function normalizeAdvisor(raw: AcpAdvisorSettings | undefined): AcpAdvisorSettings | undefined {
  if (raw === undefined) return undefined
  return {
    ...DEFAULT_ADVISOR_SETTINGS,
    ...raw,
    mode: raw.mode === 'tool' ? 'tool' : 'proactive',
    channel: raw.channel === 'acp' ? 'acp' : (raw.channel === 'native' ? 'native' : DEFAULT_ADVISOR_SETTINGS.channel),
    fallbacks: Array.isArray(raw.fallbacks) ? raw.fallbacks.map(ref => ({ ...ref })) : [],
    acpFallbacks: Array.isArray(raw.acpFallbacks) ? raw.acpFallbacks.map(ref => ({ ...ref })) : [],
    ...(raw.model === undefined ? {} : { model: { ...raw.model } }),
    ...(raw.acp === undefined ? {} : { acp: { ...raw.acp } }),
  }
}

function cloneAdvisor(settings: AcpAdvisorSettings): AcpAdvisorSettings {
  return {
    ...settings,
    fallbacks: settings.fallbacks.map(ref => ({ ...ref })),
    acpFallbacks: settings.acpFallbacks.map(ref => ({ ...ref })),
    ...(settings.model === undefined ? {} : { model: { ...settings.model } }),
    ...(settings.acp === undefined ? {} : { acp: { ...settings.acp } }),
  }
}

function cloneSessionState(state: AcpAdvisorSessionState): AcpAdvisorSessionState {
  return structuredClone(state)
}

type AdvisorSettingKey = keyof AcpAdvisorSettings & keyof AcpAdvisorPatch

const SETTINGS_PATCH_KEYS: readonly AdvisorSettingKey[] = [
  'enabled',
  'mode',
  'channel',
  'model',
  'fallbacks',
  'acp',
  'acpFallbacks',
  'reasoningEffort',
  'showNativeControl',
  'nativeDefaultEnabled',
  'reviewEverySteps',
  'reviewEveryToolCalls',
  'interventionMode',
  'deliveryReview',
  'timeoutMs',
  'maxInterventions',
]

function cloneSettingValue(key: AdvisorSettingKey, value: unknown): unknown {
  if (value === undefined || value === null) return undefined
  if (key === 'model' || key === 'acp') return { ...(value as Record<string, unknown>) }
  if (key === 'fallbacks' || key === 'acpFallbacks') {
    return Array.isArray(value) ? value.map(item => (item !== null && typeof item === 'object' ? { ...(item as Record<string, unknown>) } : item)) : []
  }
  return value
}

function readSetting(settings: AcpAdvisorSettings | undefined, key: AdvisorSettingKey): unknown {
  if (settings === undefined) return undefined
  return cloneSettingValue(key, (settings as unknown as Record<string, unknown>)[key])
}

function writeSetting(settings: AcpAdvisorSettings, key: AdvisorSettingKey, value: unknown): void {
  const row = settings as unknown as Record<string, unknown>
  if (value === undefined) delete row[key]
  else row[key] = cloneSettingValue(key, value)
}

function normalizePatchValue(key: AdvisorSettingKey, raw: unknown): unknown {
  if (raw === null) return undefined
  return cloneSettingValue(key, raw)
}

interface SettingsFieldOp {
  seq: number
  key: AdvisorSettingKey
  status: 'pending' | 'succeeded' | 'failed'
  value: unknown
  previous: unknown
  confirmed?: unknown
  confirmedSet: boolean
}

interface SessionSwitchOp {
  seq: number
  status: 'pending' | 'succeeded' | 'failed'
  optimistic?: AcpAdvisorSessionState
  previous?: AcpAdvisorSessionState
  confirmed?: AcpAdvisorSessionState
}

export class AdvisorService {
  private readonly sessionLoading = new Set<string>()
  private readonly sessionLoadSeq = new Map<string, number>()
  private readonly modelInfoLoading = new Set<string>()
  private settingsSeq = 0
  private sessionSeq = 0
  private settingsReadSeq = 0
  private settingsWriteStartedSeq = 0
  private readonly sessionReadSeq = new Map<string, number>()
  private readonly sessionWriteStartedSeq = new Map<string, number>()
  private readonly settingsFields = new Map<AdvisorSettingKey, SettingsFieldOp[]>()
  private readonly sessionOps = new Map<string, SessionSwitchOp[]>()

  constructor(private readonly host: AdvisorClientHost) {}

  /** Re-read the advisor settings snapshot (called on resync / reconnect). */
  async refresh(): Promise<void> {
    const readSeq = ++this.settingsReadSeq
    const writeAtStart = this.settingsWriteStartedSeq
    try {
      const result = await this.host.call<AcpAdvisorResult>('ui/advisor')
      if (readSeq !== this.settingsReadSeq || this.settingsWriteStartedSeq > writeAtStart) return
      const snapshot = normalizeAdvisor(result.advisor)
      this.host.mutate({ advisor: snapshot })
      // The snapshot is now authoritative for every settled field; keeping
      // older confirmed ops would make a later failed write roll back to a
      // value the host no longer has.
      if (snapshot !== undefined) this.pruneSettledSettingsOps()
    } catch { /* older host half: leave the last snapshot */ }
  }

  /** Fold the two advisor SSE frames; returns whether this event was one of ours. */
  foldEvent(event: AcpEvent): boolean {
    if (event.type === 'advisor/reviewing') {
      this.applyReviewing(event)
      if (!event.active && event.dshSessionId !== undefined) void this.loadSession(event.dshSessionId, true)
      return true
    }
    if (event.type === 'advisor/notice') {
      this.applyNotice(event)
      return true
    }
    return false
  }

  applyReviewing(event: {
    active: boolean
    startedAt?: number
    reviewId?: string
    dshSessionId?: string
    phase?: AcpAdvisorReviewPhase
    trigger?: AcpAdvisorTrigger
  }): void {
    this.host.mutate({
      advisorReview: event.active
        ? {
          active: true,
          ...(event.startedAt === undefined ? {} : { startedAt: event.startedAt }),
          ...(event.reviewId === undefined ? {} : { reviewId: event.reviewId }),
          ...(event.dshSessionId === undefined ? {} : { dshSessionId: event.dshSessionId }),
          ...(event.phase === undefined ? {} : { phase: event.phase }),
          ...(event.trigger === undefined ? {} : { trigger: event.trigger }),
        }
        : undefined,
    })
  }

  applyNotice(event: { kind: 'chain_failed'; at: number }): void {
    this.host.mutate({ advisorNotice: { kind: event.kind, at: event.at } })
  }

  dismissNotice(at?: number): void {
    const current = this.host.state().advisorNotice
    if (current === undefined) return
    if (at !== undefined && current.at !== at) return
    this.host.mutate({ advisorNotice: undefined })
  }

  private findSettingsOp(seq: number, key: AdvisorSettingKey): SettingsFieldOp | undefined {
    const ops = this.settingsFields.get(key)
    if (ops === undefined) return undefined
    for (let index = ops.length - 1; index >= 0; index -= 1) {
      if (ops[index].seq === seq) return ops[index]
    }
    return undefined
  }

  private effectiveSettingField(key: AdvisorSettingKey): { present: boolean; value: unknown } {
    const ops = this.settingsFields.get(key)
    if (ops === undefined || ops.length === 0) return { present: false, value: undefined }
    for (let index = ops.length - 1; index >= 0; index -= 1) {
      const op = ops[index]
      if (op.status === 'failed') continue
      if (op.status === 'succeeded' && op.confirmedSet) {
        return { present: op.confirmed !== undefined, value: op.confirmed }
      }
      return { present: op.value !== undefined, value: op.value }
    }
    const first = ops[0]
    return { present: first.previous !== undefined, value: first.previous }
  }

  private pruneSettledSettingsOps(): void {
    for (const [key, ops] of [...this.settingsFields.entries()]) {
      if (ops.some(op => op.status === 'pending')) continue
      this.settingsFields.delete(key)
    }
  }

  private pruneSettledSessionOps(sessionId: string): void {
    const ops = this.sessionOps.get(sessionId)
    if (ops === undefined || ops.some(op => op.status === 'pending')) return
    this.sessionOps.delete(sessionId)
  }

  private syncSettingsFields(keys: readonly AdvisorSettingKey[], snapshot?: AcpAdvisorSettings): void {
    const current = normalizeAdvisor(this.host.state().advisor) ?? snapshot
    if (current === undefined) return
    const next = cloneAdvisor(current)
    for (const key of keys) {
      const effective = this.effectiveSettingField(key)
      writeSetting(next, key, effective.present ? effective.value : undefined)
    }
    this.host.mutate({ advisor: next })
  }

  /** Write one settings patch: optimistic first, latest request wins per field. */
  async setSettings(patch: AcpAdvisorPatch): Promise<void> {
    const previous = normalizeAdvisor(this.host.state().advisor)
    const keys = SETTINGS_PATCH_KEYS.filter(key => patch[key] !== undefined)
    const seq = ++this.settingsSeq
    this.settingsWriteStartedSeq = seq
    if (previous !== undefined) {
      const optimistic = cloneAdvisor(previous)
      for (const key of keys) {
        const raw = patch[key]
        writeSetting(optimistic, key, normalizePatchValue(key, raw))
      }
      this.host.mutate({ advisor: optimistic })
    }
    for (const key of keys) {
      const ops = this.settingsFields.get(key) ?? []
      ops.push({
        seq,
        key,
        status: 'pending',
        value: normalizePatchValue(key, patch[key]),
        previous: readSetting(previous, key),
        confirmedSet: false,
      })
      this.settingsFields.set(key, ops)
    }
    try {
      const result = await this.host.call<AcpAdvisorResult>('ui/advisor-set', patch)
      const snapshot = normalizeAdvisor(result.advisor)
      for (const key of keys) {
        const op = this.findSettingsOp(seq, key)
        if (op === undefined) continue
        op.status = 'succeeded'
        if (snapshot !== undefined) {
          op.confirmed = readSetting(snapshot, key)
          op.confirmedSet = true
        }
      }
      if (keys.length === 0) {
        if (snapshot !== undefined) this.host.mutate({ advisor: snapshot })
        return
      }
      this.syncSettingsFields(keys, snapshot)
    } catch (error) {
      for (const key of keys) {
        const op = this.findSettingsOp(seq, key)
        if (op !== undefined) op.status = 'failed'
      }
      if (keys.length > 0) this.syncSettingsFields(keys)
      this.host.flashError(error)
    }
  }

  async test(): Promise<AcpAdvisorTestResult> {
    const answer = await this.host.call<{ result: AcpAdvisorTestResult }>('ui/advisor-test')
    return answer.result
  }

  async refreshModels(): Promise<void> {
    try {
      const result = await this.host.call<{ models?: AcpAdvisorModelOption[]; complete?: boolean }>('ui/advisor-models')
      // Keep `undefined` as "never read": a malformed/older answer is no
      // evidence that saved models disappeared. A complete empty array is.
      if (Array.isArray(result.models)) {
        this.host.mutate({
          advisorModels: result.models,
          advisorModelsComplete: result.complete === true,
        })
      }
    } catch { /* keep the last known catalog (or unknown); a failed read must not mark models stale */ }
  }

  async ensureModelInfo(provider: string, model: string): Promise<void> {
    const key = advisorModelKey({ provider, model })
    if (this.host.state().advisorModelInfo?.[key] !== undefined || this.modelInfoLoading.has(key)) return
    this.modelInfoLoading.add(key)
    try {
      const result = await this.host.call<{ info?: AcpAdvisorModelInfo }>('ui/advisor-model-info', { provider, model })
      if (result.info !== undefined) {
        this.host.mutate({
          advisorModelInfo: { ...(this.host.state().advisorModelInfo ?? {}), [key]: result.info },
        })
      }
    } catch { /* older host or resolve failure: effort selector stays on follow-model */ } finally {
      this.modelInfoLoading.delete(key)
    }
  }

  async loadSession(sessionId: string, force = false): Promise<void> {
    if (!force && (this.host.state().advisorSessions[sessionId] !== undefined || this.sessionLoading.has(sessionId))) return
    // A forced reload supersedes an in-flight non-forced read instead of being
    // dropped; `sessionReadSeq` keeps the older response from overwriting it.
    // The loading lock is keyed to the load generation (not `sessionReadSeq`,
    // which `stopReview` / `settleAdvice` also advance).
    this.sessionLoading.add(sessionId)
    const readSeq = (this.sessionReadSeq.get(sessionId) ?? 0) + 1
    const loadSeq = (this.sessionLoadSeq.get(sessionId) ?? 0) + 1
    const writeAtStart = this.sessionWriteStartedSeq.get(sessionId) ?? 0
    this.sessionReadSeq.set(sessionId, readSeq)
    this.sessionLoadSeq.set(sessionId, loadSeq)
    try {
      const result = await this.host.call<AcpAdvisorSessionResult>('session/advisor', { dshSessionId: sessionId })
      if (this.sessionReadSeq.get(sessionId) !== readSeq || (this.sessionWriteStartedSeq.get(sessionId) ?? 0) > writeAtStart) return
      if (result.advisor !== undefined) {
        this.host.mutate({
          advisorSessions: { ...this.host.state().advisorSessions, [sessionId]: result.advisor },
        })
        this.pruneSettledSessionOps(sessionId)
      }
    } catch { /* older host or cold session: the composer control stays hidden */ } finally {
      if (this.sessionLoadSeq.get(sessionId) === loadSeq) this.sessionLoading.delete(sessionId)
    }
  }

  private applyEffectiveSession(sessionId: string): void {
    const ops = this.sessionOps.get(sessionId)
    const current = this.host.state().advisorSessions
    const has = Object.prototype.hasOwnProperty.call(current, sessionId)
    if (ops === undefined || ops.length === 0) return
    let effective: AcpAdvisorSessionState | undefined
    let resolved = false
    for (let index = ops.length - 1; index >= 0; index -= 1) {
      const op = ops[index]
      if (op.status === 'failed') continue
      if (op.status === 'succeeded') {
        if (op.confirmed !== undefined) { effective = op.confirmed; resolved = true; break }
        if (op.optimistic !== undefined) { effective = op.optimistic; resolved = true; break }
        continue
      }
      if (op.optimistic !== undefined) { effective = op.optimistic; resolved = true; break }
    }
    if (!resolved) effective = ops[0].previous
    if (effective === undefined) {
      if (!has) return
      const next = { ...current }
      delete next[sessionId]
      this.host.mutate({ advisorSessions: next })
      return
    }
    this.host.mutate({
      advisorSessions: { ...current, [sessionId]: cloneSessionState(effective) },
    })
  }

  private beginSessionRead(sessionId: string): void {
    this.sessionReadSeq.set(sessionId, (this.sessionReadSeq.get(sessionId) ?? 0) + 1)
  }

  async stopReview(sessionId: string): Promise<void> {
    this.beginSessionRead(sessionId)
    try {
      const result = await this.host.call<AcpAdvisorSessionResult>('session/advisor-stop', { dshSessionId: sessionId })
      if (result.advisor !== undefined) {
        this.host.mutate({
          advisorSessions: { ...this.host.state().advisorSessions, [sessionId]: result.advisor },
        })
      }
    } catch (error) {
      this.host.flashError(error)
      throw error
    }
  }

  async settleAdvice(sessionId: string, reviewId: string, accept: boolean): Promise<void> {
    this.beginSessionRead(sessionId)
    try {
      const result = await this.host.call<AcpAdvisorSessionResult>('session/advisor-settle', { dshSessionId: sessionId, reviewId, accept })
      if (result.advisor !== undefined) {
        this.host.mutate({
          advisorSessions: { ...this.host.state().advisorSessions, [sessionId]: result.advisor },
        })
      }
    } catch (error) {
      this.host.flashError(error)
      throw error
    }
  }

  async setSession(sessionId: string, enabled: boolean | null): Promise<void> {
    const previousRaw = this.host.state().advisorSessions[sessionId]
    const previous = previousRaw === undefined ? undefined : cloneSessionState(previousRaw)
    const defaultEnabled = this.host.state().advisor?.nativeDefaultEnabled ?? true
    const optimistic = previous === undefined ? undefined : enabled === null
      ? { ...cloneSessionState(previous), enabled: defaultEnabled, recorded: undefined, sessionEnabled: undefined }
      : { ...cloneSessionState(previous), enabled, recorded: true, sessionEnabled: enabled }
    if (optimistic !== undefined) {
      // Mark the optimistic write as an explicit session record so the
      // composer control (which prefers `recorded` state over the live default)
      // flips immediately; effective state resolves latest-request-wins below.
      this.host.mutate({
        advisorSessions: { ...this.host.state().advisorSessions, [sessionId]: optimistic },
      })
    }
    const seq = ++this.sessionSeq
    this.sessionWriteStartedSeq.set(sessionId, seq)
    const ops = this.sessionOps.get(sessionId) ?? []
    const op: SessionSwitchOp = {
      seq,
      status: 'pending',
      ...(optimistic === undefined ? {} : { optimistic: cloneSessionState(optimistic) }),
      ...(previous === undefined ? {} : { previous: cloneSessionState(previous) }),
    }
    ops.push(op)
    this.sessionOps.set(sessionId, ops)
    try {
      const result = await this.host.call<AcpAdvisorSessionResult>('session/advisor-set', { dshSessionId: sessionId, enabled })
      op.status = 'succeeded'
      if (result.advisor !== undefined) op.confirmed = cloneSessionState(result.advisor)
      this.applyEffectiveSession(sessionId)
    } catch (error) {
      op.status = 'failed'
      this.applyEffectiveSession(sessionId)
      this.host.flashError(error)
      throw error
    }
  }
}
