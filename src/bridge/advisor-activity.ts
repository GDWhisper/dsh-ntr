/**
 * Bounded session-local advisor activity (most recent first). The service
 * records every terminal review here; advice delivery receipts update the
 * matching entry in place so the browser's "latest review" / pending advice
 * card reflects the real outcome instead of a log guess.
 */

import type {
  AcpAdvisorActivity,
  AcpAdvisorCallLog,
  AcpAdvisorDeliveryStatus,
  AcpAdvisorReviewPhase,
  AcpAdvisorTrigger,
} from '../protocol.ts'

export interface AdvisorActivityInput {
  outcome: AcpAdvisorCallLog['outcome']
  durationMs: number
  delivery?: AcpAdvisorDeliveryStatus
  provider?: string
  model?: string
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  advice?: string
  effort?: string
  cadenceCompleted?: number
  cadenceTarget?: number
  turn?: number
  step?: number
  toolCalls?: number
  input?: AcpAdvisorActivity['input']
  failureReason?: string
  detail?: string
}

const MAX_ACTIVITY = 20

export class AdvisorActivityStore {
  private readonly activities = new WeakMap<object, AcpAdvisorActivity[]>()

  record(
    session: object,
    opts: {
      id: string
      now: number
      reviewId: string
      sessionId: string
      phase: AcpAdvisorReviewPhase
      trigger: AcpAdvisorTrigger
      sessionKind: 'native' | 'ntr'
      entry: AdvisorActivityInput
    },
  ): void {
    const input = opts.entry
    const activity: AcpAdvisorActivity = {
      id: opts.id,
      reviewId: opts.reviewId,
      sessionId: opts.sessionId,
      at: opts.now,
      phase: opts.phase,
      trigger: opts.trigger,
      sessionKind: opts.sessionKind,
      outcome: input.outcome,
      durationMs: input.durationMs,
      delivery: input.delivery ?? 'produced',
      ...(input.provider === undefined ? {} : { provider: input.provider }),
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.inputTokens === undefined ? {} : { inputTokens: input.inputTokens }),
      ...(input.outputTokens === undefined ? {} : { outputTokens: input.outputTokens }),
      ...(input.cacheReadTokens === undefined ? {} : { cacheReadTokens: input.cacheReadTokens }),
      ...(input.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: input.cacheWriteTokens }),
      ...(input.advice === undefined ? {} : { advice: input.advice }),
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      ...(input.cadenceCompleted === undefined ? {} : { cadenceCompleted: input.cadenceCompleted }),
      ...(input.cadenceTarget === undefined ? {} : { cadenceTarget: input.cadenceTarget }),
      ...(input.turn === undefined ? {} : { turn: input.turn }),
      ...(input.step === undefined ? {} : { step: input.step }),
      ...(input.toolCalls === undefined ? {} : { toolCalls: input.toolCalls }),
      ...(input.failureReason === undefined ? {} : { failureReason: input.failureReason }),
      ...(input.detail === undefined ? {} : { detail: input.detail }),
      ...(input.input === undefined ? {} : { input: { ...input.input } }),
    }
    const list = this.activities.get(session) ?? []
    list.unshift(activity)
    if (list.length > MAX_ACTIVITY) list.length = MAX_ACTIVITY
    this.activities.set(session, list)
  }

  updateDelivery(
    session: object,
    reviewId: string | undefined,
    delivery: AcpAdvisorDeliveryStatus,
    failureReason?: string,
  ): void {
    if (reviewId === undefined) return
    const entry = this.activities.get(session)?.find(item => item.reviewId === reviewId)
    if (entry === undefined) return
    entry.delivery = delivery
    if (failureReason !== undefined) entry.failureReason = failureReason
    else delete entry.failureReason
  }

  snapshot(session: object): AcpAdvisorActivity[] | undefined {
    const list = this.activities.get(session)
    if (list === undefined || list.length === 0) return undefined
    return list.map(entry => ({
      ...entry,
      ...(entry.input === undefined ? {} : { input: { ...entry.input } }),
    }))
  }
}
