/**
 * Advisor mode browser-side writes and transient state, lifted out of AcpStore.
 *
 * Lives in its own cluster so the facade stays inside its line budget: the
 * settings write (optimistic then host-authoritative), the model catalog and
 * per-model effort metadata, the per-session switch cache, and the two
 * transient overlay frames.
 */

import type {
  AcpAdvisorModelInfo,
  AcpAdvisorModelOption,
  AcpAdvisorPatch,
  AcpAdvisorResult,
  AcpAdvisorSessionResult,
  AcpAdvisorSessionState,
  AcpAdvisorSettings,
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
    channel: raw.channel === 'acp' ? 'acp' : (raw.channel === 'native' ? 'native' : DEFAULT_ADVISOR_SETTINGS.channel),
    fallbacks: Array.isArray(raw.fallbacks) ? raw.fallbacks.map(ref => ({ ...ref })) : [],
    acpFallbacks: Array.isArray(raw.acpFallbacks) ? raw.acpFallbacks.map(ref => ({ ...ref })) : [],
    ...(raw.model === undefined ? {} : { model: { ...raw.model } }),
    ...(raw.acp === undefined ? {} : { acp: { ...raw.acp } }),
  }
}

export class AdvisorService {
  private readonly sessionLoading = new Set<string>()
  private readonly modelInfoLoading = new Set<string>()

  constructor(private readonly host: AdvisorClientHost) {}

  /** Re-read the advisor settings snapshot (called on resync / reconnect). */
  async refresh(): Promise<void> {
    try {
      const result = await this.host.call<AcpAdvisorResult>('ui/advisor')
      this.host.mutate({ advisor: normalizeAdvisor(result.advisor) })
    } catch { /* older host half: leave the last snapshot */ }
  }

  /** Fold the two advisor SSE frames; returns whether this event was one of ours. */
  foldEvent(event: AcpEvent): boolean {
    if (event.type === 'advisor/reviewing') {
      this.applyReviewing(event)
      return true
    }
    if (event.type === 'advisor/notice') {
      this.applyNotice(event)
      return true
    }
    return false
  }

  applyReviewing(event: { active: boolean; startedAt?: number }): void {
    this.host.mutate({
      advisorReview: event.active
        ? { active: true, ...(event.startedAt === undefined ? {} : { startedAt: event.startedAt }) }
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

  /** Write one settings patch: optimistic first, the host answer is the authority. */
  async setSettings(patch: AcpAdvisorPatch): Promise<void> {
    const previous = normalizeAdvisor(this.host.state().advisor)
    if (previous !== undefined) {
      const optimistic: AcpAdvisorSettings = {
        ...previous,
        fallbacks: previous.fallbacks.map(ref => ({ ...ref })),
        acpFallbacks: previous.acpFallbacks.map(ref => ({ ...ref })),
        ...(previous.model === undefined ? {} : { model: { ...previous.model } }),
        ...(previous.acp === undefined ? {} : { acp: { ...previous.acp } }),
      }
      if (patch.enabled !== undefined) optimistic.enabled = patch.enabled
      if (patch.channel !== undefined) optimistic.channel = patch.channel
      if (patch.showNativeControl !== undefined) optimistic.showNativeControl = patch.showNativeControl
      if (patch.nativeDefaultEnabled !== undefined) optimistic.nativeDefaultEnabled = patch.nativeDefaultEnabled
      if (patch.deliveryReview !== undefined) optimistic.deliveryReview = patch.deliveryReview
      if (patch.reviewEverySteps !== undefined) optimistic.reviewEverySteps = patch.reviewEverySteps
      if (patch.reviewEveryToolCalls !== undefined) optimistic.reviewEveryToolCalls = patch.reviewEveryToolCalls
      if (patch.interventionMode !== undefined) optimistic.interventionMode = patch.interventionMode
      if (patch.timeoutMs !== undefined) optimistic.timeoutMs = patch.timeoutMs
      if (patch.maxInterventions !== undefined) optimistic.maxInterventions = patch.maxInterventions
      if (patch.model !== undefined) {
        if (patch.model === null) delete optimistic.model
        else optimistic.model = { ...patch.model }
      }
      if (patch.fallbacks !== undefined) optimistic.fallbacks = patch.fallbacks.map(ref => ({ ...ref }))
      if (patch.acp !== undefined) {
        if (patch.acp === null) delete optimistic.acp
        else optimistic.acp = { ...patch.acp }
      }
      if (patch.acpFallbacks !== undefined) optimistic.acpFallbacks = patch.acpFallbacks.map(ref => ({ ...ref }))
      if (patch.reasoningEffort !== undefined) {
        if (patch.reasoningEffort === null) delete optimistic.reasoningEffort
        else optimistic.reasoningEffort = patch.reasoningEffort
      }
      this.host.mutate({ advisor: optimistic })
    }
    try {
      const result = await this.host.call<AcpAdvisorResult>('ui/advisor-set', patch)
      if (result.advisor !== undefined) this.host.mutate({ advisor: normalizeAdvisor(result.advisor) })
    } catch (error) {
      this.host.mutate({ advisor: previous })
      this.host.flashError(error)
    }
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

  async loadSession(sessionId: string): Promise<void> {
    if (this.host.state().advisorSessions[sessionId] !== undefined || this.sessionLoading.has(sessionId)) return
    this.sessionLoading.add(sessionId)
    try {
      const result = await this.host.call<AcpAdvisorSessionResult>('session/advisor', { dshSessionId: sessionId })
      if (result.advisor !== undefined) {
        this.host.mutate({
          advisorSessions: { ...this.host.state().advisorSessions, [sessionId]: result.advisor },
        })
      }
    } catch { /* older host or cold session: the composer control stays hidden */ } finally {
      this.sessionLoading.delete(sessionId)
    }
  }

  async setSession(sessionId: string, enabled: boolean): Promise<void> {
    const previous = this.host.state().advisorSessions[sessionId]
    if (previous !== undefined) {
      // Mark the optimistic write as an explicit session record so the
      // composer control (which prefers `recorded` state over the live default)
      // flips immediately; a failure restores the previous entry below.
      this.host.mutate({
        advisorSessions: { ...this.host.state().advisorSessions, [sessionId]: { ...previous, enabled, recorded: true } },
      })
    }
    try {
      const result = await this.host.call<AcpAdvisorSessionResult>('session/advisor-set', { dshSessionId: sessionId, enabled })
      if (result.advisor !== undefined) {
        this.host.mutate({
          advisorSessions: { ...this.host.state().advisorSessions, [sessionId]: result.advisor },
        })
      }
    } catch (error) {
      if (previous !== undefined) {
        this.host.mutate({
          advisorSessions: { ...this.host.state().advisorSessions, [sessionId]: previous },
        })
      }
      this.host.flashError(error)
      throw error
    }
  }
}
