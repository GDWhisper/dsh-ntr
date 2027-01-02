import type {
  AcpAdvisorCallLog,
  AcpAdvisorSettings,
  AcpAdvisorTrigger,
  AcpAdvisorReviewPhase,
  AcpAdvisorDeliveryTiming,
} from '../protocol.ts'
import type { EventHub } from '../impl.ts'
import type { AcpAdvisorAcpRunner, AdvisorAcpPort } from './advisor-acp.ts'
import type { AcpAdvisorNativeRunner } from './advisor-native.ts'
import type { AdvisorActivityInput } from './advisor-activity.ts'
import type { AdvisorActiveReviewEntry } from './advisor-rpc.ts'
import { emitAdvisorWorkspaceChanged, ntrWorkspaceQuiet } from './advisor-workspace.ts'
import type {
  AdviceReceipt,
  AdvisorAgentLike,
  AdvisorLlmLike,
  AdvisorReviewFacts,
  AdvisorSessionLike,
  AdvisorState,
  AttemptOutcome,
  ReviewProgress,
  ReviewResult,
  SkipEntry,
} from './advisor-types.ts'
import type { AdvisorMessageLike } from '../impl.ts'

export interface AdvisorReviewRunnerDeps {
  hub: EventHub
  getLlm: () => AdvisorLlmLike | undefined
  acp: () => AdvisorAcpPort | undefined
  readWorkspaceDiff?: (cwd: string | undefined, signal?: AbortSignal) => Promise<string | undefined>
  sessionKind: (session: AdvisorSessionLike) => 'native' | 'ntr' | 'none'
  nativeRunner: AcpAdvisorNativeRunner
  acpRunner: AcpAdvisorAcpRunner
  now: () => number
  nextReviewId: () => string
  trackController: (controller: AbortController, session: AdvisorSessionLike) => void
  untrackController: (controller: AbortController) => void
  beginActiveReview: (entry: AdvisorActiveReviewEntry) => void
  endActiveReview: (reviewId: string, sessionId?: string) => void
  recordActivity: (
    session: AdvisorSessionLike,
    reviewId: string,
    phase: AcpAdvisorReviewPhase,
    trigger: AcpAdvisorTrigger,
    entry: AdvisorActivityInput,
    facts?: AdvisorReviewFacts,
  ) => void
  emitLog: (log: AcpAdvisorCallLog, quiet: boolean) => void
  onSessionHidden: (id: string) => void
  onSessionVisible: (id: string) => void
  onChainFailed: () => void
}

export interface AdvisorReviewOptions {
  agent?: AdvisorAgentLike
  session: AdvisorSessionLike
  state: AdvisorState
  kind: 'mid' | 'final'
  signal?: AbortSignal
  settings: AcpAdvisorSettings
  messages?: readonly AdvisorMessageLike[]
  trigger: AcpAdvisorTrigger
  delivery: AcpAdvisorDeliveryTiming
  facts?: AdvisorReviewFacts
}

export class AdvisorReviewRunner {
  constructor(private readonly deps: AdvisorReviewRunnerDeps) {}

  async run(opts: AdvisorReviewOptions): Promise<ReviewResult> {
    const { session, state, kind, signal, settings, trigger, delivery } = opts
    const facts = opts.facts
    const deps = this.deps
    if (state.inflight !== undefined) return { kind: 'none' }
    const startedAt = deps.now()
    const controller = new AbortController()
    state.inflight = { controller }
    deps.trackController(controller, session)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try { controller.abort() } catch { /* ignore */ }
    }, Math.max(1, settings.timeoutMs))
    const onTurnAbort = (): void => { try { controller.abort() } catch { /* ignore */ } }
    signal?.addEventListener('abort', onTurnAbort, { once: true })
    const reviewId = deps.nextReviewId()
    const sessionId = typeof session.id === 'string' && session.id !== '' ? session.id : undefined
    deps.beginActiveReview({
      reviewId,
      startedAt,
      phase: kind,
      trigger,
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(facts?.turn === undefined ? {} : { turn: facts.turn }),
      ...(facts?.step === undefined ? {} : { step: facts.step }),
      ...(facts?.toolCalls === undefined ? {} : { toolCalls: facts.toolCalls }),
    })
    const recordActivity = (entry: AdvisorActivityInput): void => {
      deps.recordActivity(session, reviewId, kind, trigger, entry, facts)
    }
    const progress: ReviewProgress = { skips: [] }
    // The hard bound (D12): the main loop must continue at the deadline even
    // when a channel ignores its abort signal — race the work against the
    // abort signal and discard whatever resolves late.
    const stoppedToken = new Promise<'stopped'>(resolve => {
      if (controller.signal.aborted) { resolve('stopped'); return }
      controller.signal.addEventListener('abort', () => { resolve('stopped') }, { once: true })
    })
    const now = (): number => deps.now()
    const emitLog = (log: AcpAdvisorCallLog, quiet: boolean): void => {
      deps.emitLog({
        ...log,
        trigger: log.trigger ?? trigger,
        phase: log.phase ?? kind,
        delivery: log.delivery ?? delivery,
        ...(log.sessionId === undefined && sessionId !== undefined ? { sessionId } : {}),
      }, quiet)
    }
    try {
      let work: Promise<AttemptOutcome> | undefined
      if (settings.channel === 'acp') {
        const acp = deps.acp()
        if (acp === undefined) {
          const durationMs = Math.max(0, deps.now() - startedAt)
          emitLog({
            outcome: 'model_unavailable',
            durationMs,
            detail: 'host ACP channel is unavailable',
          }, true)
          recordActivity({
            outcome: 'model_unavailable', durationMs, detail: 'host ACP channel is unavailable',
          })
          deps.onChainFailed()
          return { kind: 'none' }
        }
        // R13 visibility is only informative when nothing else could have
        // written the workspace. During an NTR turn the reviewed agent keeps
        // running while the advisor reviews, so its own writes must not be
        // reported as the advisor's; a quiet window (no turn/tool/user-input
        // progress since the attempt began) still reports.
        const ntrGuard = deps.sessionKind(session) === 'ntr'
          ? {
            tools: state.ntrTools ?? 0,
            epoch: state.ntrUserEpoch ?? 0,
            lastEndTurn: state.ntrLastEnd?.turn,
            lastEndKind: state.ntrLastEnd?.kind,
          }
          : undefined
        work = deps.acpRunner.execute({
          acp,
          session,
          state,
          kind,
          settings,
          controller,
          ...(signal === undefined ? {} : { signal }),
          startedAt,
          progress,
          now,
          emitLog,
          ...(deps.readWorkspaceDiff === undefined ? {} : { readWorkspaceDiff: deps.readWorkspaceDiff }),
          ...(opts.messages === undefined ? {} : { messages: opts.messages }),
          sessionKind: deps.sessionKind(session),
          onSessionHidden: id => { deps.onSessionHidden(id) },
          onSessionVisible: id => { deps.onSessionVisible(id) },
          onWorkspaceChanged: (summary, candidate) => {
            if (ntrGuard !== undefined && !ntrWorkspaceQuiet(state, ntrGuard)) return
            emitAdvisorWorkspaceChanged(deps.hub, summary, candidate)
          },
        })
      } else {
        const llm = deps.getLlm()
        if (llm === undefined || typeof llm.stream !== 'function') {
          const durationMs = Math.max(0, deps.now() - startedAt)
          emitLog({
            outcome: 'model_unavailable',
            durationMs,
            detail: 'host LLM service is unavailable',
          }, true)
          recordActivity({
            outcome: 'model_unavailable', durationMs, detail: 'host LLM service is unavailable',
          })
          deps.onChainFailed()
          return { kind: 'none' }
        }
        work = deps.nativeRunner.execute({
          llm,
          session,
          state,
          kind,
          settings,
          controller,
          ...(signal === undefined ? {} : { signal }),
          startedAt,
          progress,
          now,
          emitLog,
          ...(deps.readWorkspaceDiff === undefined ? {} : { readWorkspaceDiff: deps.readWorkspaceDiff }),
          ...(opts.messages === undefined ? {} : { messages: opts.messages }),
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
      if (raced.tag === 'stopped' || raced.result.kind === 'stopped') {
        if (timedOut) {
          this.flushSkips(progress.skips, startedAt, emitLog)
          const durationMs = Math.max(0, deps.now() - startedAt)
          emitLog({
            outcome: 'timed_out',
            durationMs,
            ...(progress.lastModel === undefined ? {} : { provider: progress.lastModel.provider, model: progress.lastModel.model }),
          }, false)
          recordActivity({
            outcome: 'timed_out',
            durationMs,
            ...(progress.lastModel === undefined ? {} : { provider: progress.lastModel.provider, model: progress.lastModel.model }),
          })
        }
        return { kind: 'none' }
      }
      const result = raced.result
      if (result.kind === 'success') {
        if (result.advice === undefined) {
          const meta: AdviceReceipt = {
            ...(result.meta ?? {
              provider: progress.lastModel?.provider ?? '',
              model: progress.lastModel?.model ?? '',
              durationMs: Math.max(0, deps.now() - startedAt),
            }),
            reviewId,
          }
          recordActivity({
            outcome: 'no_concerns',
            durationMs: meta.durationMs,
            ...(meta.provider === '' ? {} : { provider: meta.provider }),
            ...(meta.model === '' ? {} : { model: meta.model }),
            ...(meta.inputTokens === undefined ? {} : { inputTokens: meta.inputTokens }),
            ...(meta.outputTokens === undefined ? {} : { outputTokens: meta.outputTokens }),
            ...(meta.cacheReadTokens === undefined ? {} : { cacheReadTokens: meta.cacheReadTokens }),
            ...(meta.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: meta.cacheWriteTokens }),
            ...(meta.effort === undefined ? {} : { effort: meta.effort }),
            ...(meta.input === undefined ? {} : { input: meta.input }),
            ...(meta.detail === undefined ? {} : { detail: meta.detail }),
          })
          return { kind: 'none' }
        }
        const meta: AdviceReceipt = {
          ...(result.meta ?? {
            provider: progress.lastModel?.provider ?? '',
            model: progress.lastModel?.model ?? '',
            durationMs: Math.max(0, deps.now() - startedAt),
          }),
          reviewId,
        }
        recordActivity({
          outcome: 'advice',
          durationMs: meta.durationMs,
          ...(meta.provider === '' ? {} : { provider: meta.provider }),
          ...(meta.model === '' ? {} : { model: meta.model }),
          ...(meta.inputTokens === undefined ? {} : { inputTokens: meta.inputTokens }),
          ...(meta.outputTokens === undefined ? {} : { outputTokens: meta.outputTokens }),
          ...(meta.cacheReadTokens === undefined ? {} : { cacheReadTokens: meta.cacheReadTokens }),
          ...(meta.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: meta.cacheWriteTokens }),
          advice: result.advice,
          delivery: 'produced',
          ...(meta.effort === undefined ? {} : { effort: meta.effort }),
          ...(meta.input === undefined ? {} : { input: meta.input }),
          ...(meta.detail === undefined ? {} : { detail: meta.detail }),
        })
        return { kind: 'advice', text: result.advice, meta }
      }
      if (result.kind === 'full_failure') {
        if (result.outcome === 'protocol_error') {
          // Strict verdict / protocol errors: fail open, leave a perceptible
          // trace, never inject and never auto-retry another candidate.
          this.flushSkips(progress.skips, startedAt, emitLog)
          const durationMs = Math.max(0, deps.now() - startedAt)
          const detail = result.detail ?? 'advisor answer failed the structured verdict protocol'
          emitLog({
            outcome: 'protocol_error',
            durationMs,
            ...(result.lastModel === undefined ? {} : { provider: result.lastModel.provider, model: result.lastModel.model }),
            detail,
          }, false)
          recordActivity({
            outcome: 'protocol_error',
            durationMs,
            ...(result.lastModel === undefined ? {} : { provider: result.lastModel.provider, model: result.lastModel.model }),
            detail,
          })
          return { kind: 'none' }
        }
        // Full-chain failure (D18 / R5): ONE quiet log + the overlay notice;
        // buffered per-model skip lines are NOT emitted (no unread dot).
        const durationMs = Math.max(0, deps.now() - startedAt)
        const detail = result.detail === undefined
          ? 'all advisor candidate models failed'
          : `all advisor candidate models failed: ${result.detail}`
        emitLog({
          outcome: result.outcome,
          durationMs,
          ...(result.lastModel === undefined ? {} : { provider: result.lastModel.provider, model: result.lastModel.model }),
          detail,
        }, true)
        recordActivity({
          outcome: result.outcome,
          durationMs,
          ...(result.lastModel === undefined ? {} : { provider: result.lastModel.provider, model: result.lastModel.model }),
          detail,
        })
        deps.onChainFailed()
        return { kind: 'none' }
      }
      return { kind: 'none' }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onTurnAbort)
      deps.untrackController(controller)
      if (state.inflight?.controller === controller) state.inflight = undefined
      deps.endActiveReview(reviewId, sessionId)
    }
  }

  private flushSkips(
    skips: SkipEntry[],
    startedAt: number,
    emitLog: (log: AcpAdvisorCallLog, quiet: boolean) => void,
  ): void {
    for (const skip of skips) {
      emitLog({
        outcome: skip.outcome,
        durationMs: Math.max(0, this.deps.now() - startedAt),
        provider: skip.candidate.provider,
        model: skip.candidate.model,
        detail: `skipped: ${skip.reason}`,
      }, false)
    }
    skips.length = 0
  }
}
