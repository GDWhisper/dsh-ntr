/**
 * On-demand advisor consultations (tool mode): one single-shot request over the
 * existing native / ACP advisor channels, returning plain advice text for the
 * calling tool. No cadence, no pending confirmation, no relay injection.
 *
 * Every failure is folded into a neutral sentence for the main model; the
 * consultation never throws. Usage and outcome stay in the advisor's own
 * activity / log stream, not in the main conversation's usage ledger.
 */

import type {
  AcpAdvisorCallLog,
  AcpAdvisorOutcome,
  AcpAdvisorSettings,
} from '../protocol.ts'
import { advisorToolActive, advisorToolAvailable } from '../protocol.ts'
import { advisorToolFailureText, type AdvisorMessageLike, type AdvisorToolFailure } from '../impl.ts'
import type { AcpAdvisorAcpRunner, AdvisorAcpPort } from './advisor-acp.ts'
import type { AcpAdvisorNativeRunner } from './advisor-native.ts'
import type { AdvisorActivityInput } from './advisor-activity.ts'
import type { AdvisorActiveReviewEntry } from './advisor-rpc.ts'
import type {
  AdvisorLlmLike,
  AdvisorReviewFacts,
  AdvisorSessionLike,
  AdvisorState,
  AttemptOutcome,
  ReviewProgress,
} from './advisor-types.ts'

export interface AdvisorConsultDeps {
  settings(session?: AdvisorSessionLike): AcpAdvisorSettings
  getLlm(): AdvisorLlmLike | undefined
  acp(): AdvisorAcpPort | undefined
  /** Effective per-session switch: global enabled + configured + session record/default. */
  sessionEnabled(session: AdvisorSessionLike, settings: AcpAdvisorSettings): Promise<boolean>
  stateFor(session: AdvisorSessionLike): AdvisorState
  sessionKind(session: AdvisorSessionLike): 'native' | 'ntr' | 'none'
  ntrMessages?(dshSessionId: string, base: readonly AdvisorMessageLike[]): readonly AdvisorMessageLike[]
  nativeRunner: AcpAdvisorNativeRunner
  acpRunner: AcpAdvisorAcpRunner
  now(): number
  newId(): string
  addController(controller: AbortController, session: AdvisorSessionLike): void
  removeController(controller: AbortController): void
  beginActiveReview(entry: AdvisorActiveReviewEntry): void
  endActiveReview(reviewId: string, sessionId?: string): void
  recordActivity(
    session: AdvisorSessionLike,
    reviewId: string,
    phase: 'consult',
    trigger: 'tool-request',
    entry: AdvisorActivityInput,
    facts?: AdvisorReviewFacts,
  ): void
  emitLog(log: AcpAdvisorCallLog, quiet: boolean): void
  readWorkspaceDiff?: (cwd: string | undefined, signal?: AbortSignal) => Promise<string | undefined>
  onSessionHidden?(sessionId: string): void
  onSessionVisible?(sessionId: string): void
  emitWorkspaceChanged?(summary: string, candidate: { agentId: string; model: string }): void
}

function failureOf(outcome: AcpAdvisorOutcome): Exclude<AdvisorToolFailure, 'disabled' | 'busy' | 'timed_out' | 'cancelled'> {
  if (outcome === 'model_unavailable') return 'model_unavailable'
  if (outcome === 'provider_error') return 'provider_error'
  return 'protocol_error'
}

export class AdvisorConsultSurface {
  constructor(private readonly deps: AdvisorConsultDeps) {}

  /**
   * Run one on-demand consultation for a live root conversation. Always
   * resolves with a non-empty text safe to hand back as a tool result.
   */
  async consult(session: AdvisorSessionLike | undefined, signal?: AbortSignal): Promise<string> {
    if (session === undefined || session === null) return advisorToolFailureText('disabled')
    const initial = this.deps.settings()
    if (!advisorToolAvailable(initial)) return advisorToolFailureText('disabled')
    if (this.deps.sessionKind(session) === 'none') return advisorToolFailureText('disabled')
    if (!(await this.deps.sessionEnabled(session, initial))) return advisorToolFailureText('disabled')
    const live = this.deps.settings(session)
    if (!advisorToolActive(live) || !(await this.deps.sessionEnabled(session, live))) {
      return advisorToolFailureText('disabled')
    }

    const state = this.deps.stateFor(session)
    if (state.inflight !== undefined) return advisorToolFailureText('busy')
    const kind = this.deps.sessionKind(session)
    const facts: AdvisorReviewFacts = {}
    if (kind === 'ntr') {
      if (state.ntrActiveTurn !== undefined) facts.turn = state.ntrActiveTurn
      facts.toolCalls = state.ntrTurnTools ?? 0
    } else {
      if (state.turn !== undefined) facts.turn = state.turn
      if (state.lastStepNumber > 0) facts.step = state.lastStepNumber - 1
    }
    const startedAt = this.deps.now()
    const controller = new AbortController()
    state.inflight = { controller }
    this.deps.addController(controller, session)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try { controller.abort() } catch { /* ignore */ }
    }, Math.max(1, live.timeoutMs))
    const onCallerAbort = (): void => { try { controller.abort() } catch { /* ignore */ } }
    signal?.addEventListener('abort', onCallerAbort, { once: true })
    const reviewId = this.deps.newId()
    const sessionId = typeof session.id === 'string' && session.id !== '' ? session.id : undefined
    this.deps.beginActiveReview({
      reviewId,
      startedAt,
      phase: 'consult',
      trigger: 'tool-request',
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(facts.turn === undefined ? {} : { turn: facts.turn }),
      ...(facts.step === undefined ? {} : { step: facts.step }),
      ...(facts.toolCalls === undefined ? {} : { toolCalls: facts.toolCalls }),
    })
    const recordActivity = (entry: AdvisorActivityInput): void => {
      this.deps.recordActivity(session, reviewId, 'consult', 'tool-request', entry, facts)
    }
    const progress: ReviewProgress = { skips: [] }
    const emitLog = (log: AcpAdvisorCallLog, quiet: boolean): void => {
      this.deps.emitLog({
        ...log,
        trigger: log.trigger ?? 'tool-request',
        phase: log.phase ?? 'consult',
        delivery: log.delivery ?? 'tool-result',
        ...(log.sessionId === undefined && sessionId !== undefined ? { sessionId } : {}),
      }, quiet)
    }
    const elapsed = (): number => Math.max(0, this.deps.now() - startedAt)
    const stoppedToken = new Promise<'stopped'>(resolve => {
      if (controller.signal.aborted) { resolve('stopped'); return }
      controller.signal.addEventListener('abort', () => { resolve('stopped') }, { once: true })
    })
    const finishFailure = (failure: Exclude<AdvisorToolFailure, 'disabled' | 'busy'>, detail?: string): string => {
      const durationMs = elapsed()
      const outcome = failure
      emitLog({
        outcome,
        durationMs,
        ...(progress.lastModel === undefined ? {} : { provider: progress.lastModel.provider, model: progress.lastModel.model }),
        ...(detail === undefined ? {} : { detail }),
      }, failure === 'cancelled' || failure === 'model_unavailable' || failure === 'provider_error')
      recordActivity({
        outcome,
        durationMs,
        ...(progress.lastModel === undefined ? {} : { provider: progress.lastModel.provider, model: progress.lastModel.model }),
        ...(detail === undefined ? {} : { detail }),
      })
      return advisorToolFailureText(failure)
    }
    try {
      try {
        if (signal?.aborted === true) return finishFailure('cancelled')
        let work: Promise<AttemptOutcome>
        if (live.channel === 'acp') {
          const acp = this.deps.acp()
          if (acp === undefined) return finishFailure('model_unavailable', 'host ACP channel is unavailable')
          const base = this.deriveMessages(session)
          const messages = kind === 'ntr' && sessionId !== undefined && this.deps.ntrMessages !== undefined
            ? this.deps.ntrMessages(sessionId, base)
            : base
          work = this.deps.acpRunner.execute({
            acp,
            session,
            state,
            kind: 'consult',
            sessionKind: this.deps.sessionKind(session),
            settings: live,
            controller,
            ...(signal === undefined ? {} : { signal }),
            startedAt,
            progress,
            now: this.deps.now,
            emitLog,
            ...(this.deps.readWorkspaceDiff === undefined ? {} : { readWorkspaceDiff: this.deps.readWorkspaceDiff }),
            ...(this.deps.onSessionHidden === undefined ? {} : { onSessionHidden: this.deps.onSessionHidden }),
            ...(this.deps.onSessionVisible === undefined ? {} : { onSessionVisible: this.deps.onSessionVisible }),
            ...(this.deps.emitWorkspaceChanged === undefined ? {} : {
              onWorkspaceChanged: (summary, candidate) => { this.deps.emitWorkspaceChanged?.(summary, candidate) },
            }),
            messages,
          })
        } else {
          const llm = this.deps.getLlm()
          if (llm === undefined || typeof llm.stream !== 'function') {
            return finishFailure('model_unavailable', 'host LLM service is unavailable')
          }
          const base = this.deriveMessages(session)
          const messages = kind === 'ntr' && sessionId !== undefined && this.deps.ntrMessages !== undefined
            ? this.deps.ntrMessages(sessionId, base)
            : base
          work = this.deps.nativeRunner.execute({
            llm,
            session,
            state,
            kind: 'consult',
            settings: live,
            controller,
            ...(signal === undefined ? {} : { signal }),
            startedAt,
            progress,
            now: this.deps.now,
            emitLog,
            ...(this.deps.readWorkspaceDiff === undefined ? {} : { readWorkspaceDiff: this.deps.readWorkspaceDiff }),
            messages,
          })
        }
        void work.catch(() => undefined)
        const raced = await Promise.race([
          work.then(
            result => ({ tag: 'result' as const, result }),
            () => ({ tag: 'result' as const, result: { kind: 'cancelled' } as AttemptOutcome }),
          ),
          stoppedToken.then(() => ({ tag: 'stopped' as const })),
        ])
        if (raced.tag === 'stopped' || raced.result.kind === 'stopped' || raced.result.kind === 'cancelled') {
          if (timedOut) return finishFailure('timed_out', 'advisor consultation timed out')
          return finishFailure('cancelled')
        }
        const result = raced.result
        if (result.kind === 'success') {
          if (result.advice === undefined || result.advice.trim() === '') {
            this.flushSkips(progress.skips, emitLog)
            return finishFailure('protocol_error', 'protocol error: empty answer')
          }
          const meta = result.meta
          const durationMs = meta?.durationMs ?? elapsed()
          const provider = meta?.provider ?? progress.lastModel?.provider
          const model = meta?.model ?? progress.lastModel?.model
          emitLog({
            outcome: 'advice',
            durationMs,
            ...(provider === undefined ? {} : { provider }),
            ...(model === undefined ? {} : { model }),
            ...(meta?.inputTokens === undefined ? {} : { inputTokens: meta.inputTokens }),
            ...(meta?.outputTokens === undefined ? {} : { outputTokens: meta.outputTokens }),
            ...(meta?.cacheReadTokens === undefined ? {} : { cacheReadTokens: meta.cacheReadTokens }),
            ...(meta?.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: meta.cacheWriteTokens }),
            deliveryStatus: 'returned',
            advice: result.advice,
            ...(meta?.reviewId === undefined ? {} : { reviewId: meta.reviewId }),
            ...(meta?.detail === undefined ? {} : { detail: meta.detail }),
          }, true)
          recordActivity({
            outcome: 'advice',
            durationMs,
            ...(provider === undefined ? {} : { provider }),
            ...(model === undefined ? {} : { model }),
            ...(meta?.inputTokens === undefined ? {} : { inputTokens: meta.inputTokens }),
            ...(meta?.outputTokens === undefined ? {} : { outputTokens: meta.outputTokens }),
            ...(meta?.cacheReadTokens === undefined ? {} : { cacheReadTokens: meta.cacheReadTokens }),
            ...(meta?.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: meta.cacheWriteTokens }),
            advice: result.advice,
            delivery: 'returned',
            ...(meta?.effort === undefined ? {} : { effort: meta.effort }),
            ...(meta?.input === undefined ? {} : { input: meta.input }),
            ...(meta?.detail === undefined ? {} : { detail: meta.detail }),
          })
          return result.advice
        }
        if (result.kind === 'full_failure') {
          if (result.outcome === 'protocol_error') this.flushSkips(progress.skips, emitLog)
          return finishFailure(failureOf(result.outcome), result.detail)
        }
        return finishFailure('cancelled')
      } catch (error) {
        return finishFailure('provider_error', error instanceof Error ? error.message : String(error))
      }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onCallerAbort)
      this.deps.removeController(controller)
      if (state.inflight?.controller === controller) state.inflight = undefined
      this.deps.endActiveReview(reviewId, sessionId)
    }
  }

  private deriveMessages(session: AdvisorSessionLike): readonly AdvisorMessageLike[] {
    try {
      if (typeof session.deriveMessages !== 'function') return []
      const messages = session.deriveMessages()
      return Array.isArray(messages) ? messages : []
    } catch {
      return []
    }
  }

  private flushSkips(skips: ReviewProgress['skips'], emitLog: (log: AcpAdvisorCallLog, quiet: boolean) => void): void {
    for (const skip of skips) {
      emitLog({
        outcome: skip.outcome,
        durationMs: 0,
        provider: skip.candidate.provider,
        model: skip.candidate.model,
        detail: `skipped: ${skip.reason}`,
      }, false)
    }
    skips.length = 0
  }
}
