/**
 * NTR advisor trigger and advice delivery (stages 3–4): tool-cadence counting
 * while enabled, review dispatch, mid-turn steering, late-advice confirmation
 * (Q10) and settlement-notice parking/restoration (Q4-b).
 */

import {
  AcpAdvisorDeliveryStatus,
  AcpAdvisorDeliveryTiming,
  AcpAdvisorReviewPhase,
  AcpAdvisorSettings,
  AcpAdvisorTrigger,
  advisorAvailable,
  advisorChannelConfigured,
} from '../protocol.ts'
import { buildAdvisorRelayMessage } from '../impl.ts'
import type { AdvisorMessageLike } from '../impl.ts'
import type {
  AdviceReceipt,
  AdvisorAgentLike,
  AdvisorReviewFacts,
  AdvisorSessionLike,
  AdvisorState,
  ReviewResult,
} from './advisor-types.ts'
import { advisorEffectiveRoute, advisorRouteKey } from './advisor-types.ts'

interface PendingNtrAdvice {
  key: string
  dshSessionId: string
  session: AdvisorSessionLike
  state: AdvisorState
  reviewId: string
  message: unknown
  result: { text: string; meta: AdviceReceipt }
  userEpoch: number
}

export interface AdvisorNtrControllerDeps {
  settings(session?: AdvisorSessionLike): AcpAdvisorSettings
  getSession(dshSessionId: string): AdvisorSessionLike | undefined
  ntrAgent(dshSessionId: string): AdvisorAgentLike | undefined
  ntrMessages?(dshSessionId: string, base: readonly AdvisorMessageLike[]): readonly AdvisorMessageLike[]
  stateFor(session: AdvisorSessionLike): AdvisorState
  isNtr(session: AdvisorSessionLike): boolean
  reviewEnabled(session: AdvisorSessionLike, settings?: AcpAdvisorSettings): Promise<boolean>
  review(opts: {
    session: AdvisorSessionLike
    state: AdvisorState
    kind: 'mid' | 'final'
    settings: AcpAdvisorSettings
    messages?: readonly AdvisorMessageLike[]
    trigger: AcpAdvisorTrigger
    delivery: AcpAdvisorDeliveryTiming
    facts?: AdvisorReviewFacts
  }): Promise<ReviewResult>
  emitAdviceLog(
    session: AdvisorSessionLike,
    result: { text: string; meta: AdviceReceipt },
    opts: {
      trigger: AcpAdvisorTrigger
      phase: AcpAdvisorReviewPhase
      delivery: AcpAdvisorDeliveryTiming
      deliveryStatus: AcpAdvisorDeliveryStatus
      failureReason?: string
    },
  ): void
  now(): number
  newId(): string
}

export class AdvisorNtrController {
  private readonly pendingAdvices = new Map<string, PendingNtrAdvice>()

  constructor(private readonly deps: AdvisorNtrControllerDeps) {}

  private maxInterventions(state: AdvisorState, settings: AcpAdvisorSettings): boolean {
    return state.interventionsThisTurn < settings.maxInterventions
  }

  handleToolCompleted(dshSessionId: string): void {
    const session = this.deps.getSession(dshSessionId)
    if (session === undefined || !this.deps.isNtr(session)) return
    const state = this.deps.stateFor(session)
    state.ntrTurnTools = (state.ntrTurnTools ?? 0) + 1
    // Count only while the global switch AND this conversation are actually
    // enabled. Tool completions while off are never spent on the next cadence.
    void this.noteToolCompleted(session, state)
  }

  private async noteToolCompleted(session: AdvisorSessionLike, state: AdvisorState): Promise<void> {
    try {
      const initial = this.deps.settings()
      if (!advisorAvailable(initial) || initial.mode !== 'proactive') return
      if (!(await this.deps.reviewEnabled(session, initial))) return
      // Re-read the switches AFTER the awaited record load: a switch turned
      // off during the await must not spend this tool completion.
      const live = this.deps.settings(session)
      if (!advisorAvailable(live) || live.mode !== 'proactive' || !advisorChannelConfigured(live)) return
      if (!this.deps.isNtr(session)) return
      state.ntrTools = (state.ntrTools ?? 0) + 1
      if (state.ntrScheduled === true || state.inflight !== undefined) return
      state.ntrScheduled = true
      void Promise.resolve().then(() => this.runReview(session, state))
    } catch { /* a tool frame must never break the review loop */ }
  }

  private async runReview(session: AdvisorSessionLike, state: AdvisorState): Promise<void> {
    let ran = false
    try {
      if (state.inflight !== undefined) return
      const initial = this.deps.settings()
      if (!advisorAvailable(initial) || initial.mode !== 'proactive') return
      if ((state.ntrTools ?? 0) < initial.reviewEveryToolCalls) return
      if (!(await this.deps.reviewEnabled(session, initial))) return
      const live = this.deps.settings(session)
      if (!advisorAvailable(live) || live.mode !== 'proactive') return
      if (!(await this.deps.reviewEnabled(session, live))) return
      const settings = this.deps.settings(session)
      if (!advisorAvailable(settings) || settings.mode !== 'proactive' || !advisorChannelConfigured(settings)) return
      if ((state.ntrTools ?? 0) < settings.reviewEveryToolCalls) return
      if (!this.maxInterventions(state, settings)) return
      if (state.inflight !== undefined) return
      const reviewTurn = state.ntrActiveTurn
      const userEpoch = state.ntrUserEpoch ?? 0
      const routeKey = advisorRouteKey(advisorEffectiveRoute(settings))
      const facts: AdvisorReviewFacts = {
        ...(reviewTurn === undefined ? {} : { turn: reviewTurn }),
        toolCalls: state.ntrTurnTools ?? 0,
      }
      const base = this.derivedMessages(session)
      const dshSessionId = typeof session.id === 'string' && session.id !== '' ? session.id : undefined
      const messages = dshSessionId === undefined || this.deps.ntrMessages === undefined
        ? base
        : this.deps.ntrMessages(dshSessionId, base)
      ran = true
      const result = await this.deps.review({
        session, state, kind: 'mid', settings, messages, trigger: 'tool-cadence', delivery: 'mid-turn', facts,
      })
      if (result.kind !== 'advice') return
      await this.deliverAdvice(session, state, result, reviewTurn, userEpoch, routeKey)
    } catch {
      // A review must never break a turn.
    } finally {
      if (state.ntrSettlementTurn === undefined) this.restoreSettlements(session, state)
      state.ntrScheduled = false
      if (ran) state.ntrTools = 0
    }
  }

  private derivedMessages(session: AdvisorSessionLike): readonly AdvisorMessageLike[] {
    try {
      if (typeof session.deriveMessages !== 'function') return []
      const messages = session.deriveMessages()
      return Array.isArray(messages) ? messages : []
    } catch {
      return []
    }
  }

  private beginSettlementTurn(session: AdvisorSessionLike, state: AdvisorState, turn: number): boolean {
    if (state.ntrSettlementTurn !== undefined) return false
    if (state.ntrActiveTurn !== undefined || state.ntrLastEnd?.kind !== 'completed') return false
    const hasPending = this.hasPendingAdvice(session)
    if (state.inflight === undefined && !hasPending) return false
    const dshSessionId = typeof session.id === 'string' && session.id !== '' ? session.id : undefined
    if (dshSessionId === undefined) return false
    const inbox = this.deps.ntrAgent(dshSessionId)?.inbox
    if (inbox === undefined) return false
    const pending = [...inbox.nextStep, ...inbox.nextTurn]
    if (pending.length === 0) return false
    if (!pending.every(message => message.source?.kind === 'subagent-settled')) return false
    state.ntrSettlementTurn = turn
    if (hasPending) {
      // With advice awaiting confirmation the settlement turn is allowed to
      // run normally, so it owns a fresh active turn for its own reviews.
      state.ntrActiveTurn = turn
      state.ntrLastEnd = undefined
      state.ntrTools = 0
      state.ntrTurnTools = 0
    }
    return true
  }

  private sendRelay(session: AdvisorSessionLike, state: AdvisorState, message: unknown): { ok: true } | { ok: false; reason: string } {
    const dshSessionId = typeof session.id === 'string' && session.id !== '' ? session.id : undefined
    if (dshSessionId === undefined) return { ok: false, reason: 'session id unavailable' }
    const agent = this.deps.ntrAgent(dshSessionId)
    if (agent === undefined) return { ok: false, reason: 'agent unavailable' }
    try {
      if (typeof agent.steer === 'function') agent.steer(message)
      else if (typeof agent.send === 'function') agent.send(message, 'next-step', true)
      else return { ok: false, reason: 'agent has no steer or send method' }
    } catch (error) {
      return { ok: false, reason: this.describeError(error) }
    }
    state.interventionsThisTurn += 1
    return { ok: true }
  }

  private parkSettlements(session: AdvisorSessionLike, state: AdvisorState): void {
    const dshSessionId = typeof session.id === 'string' && session.id !== '' ? session.id : undefined
    if (dshSessionId === undefined) return
    const agent = this.deps.ntrAgent(dshSessionId)
    const inbox = agent?.inbox
    if (inbox === undefined) return
    const pending = [...inbox.nextStep, ...inbox.nextTurn]
    if (pending.length === 0) return
    if (!pending.every(message => message.source?.kind === 'subagent-settled')) return
    const parked: unknown[] = []
    for (const message of pending) {
      if (typeof message.id !== 'string' || message.id === '') continue
      if (inbox.remove(message.id)) parked.push(message)
    }
    if (parked.length > 0) {
      state.ntrParkedSettlements = [...(state.ntrParkedSettlements ?? []), ...parked]
    }
  }

  private restoreSettlements(session: AdvisorSessionLike, state: AdvisorState): void {
    const parked = state.ntrParkedSettlements
    if (parked === undefined || parked.length === 0) return
    const dshSessionId = typeof session.id === 'string' && session.id !== '' ? session.id : undefined
    if (dshSessionId === undefined) return
    const agent = this.deps.ntrAgent(dshSessionId)
    const remaining: unknown[] = []
    for (const message of parked) {
      if (!this.deliverSettlement(agent, message)) remaining.push(message)
    }
    state.ntrParkedSettlements = remaining.length === 0 ? undefined : remaining
  }

  private deliverSettlement(agent: AdvisorAgentLike | undefined, message: unknown): boolean {
    if (agent === undefined) return false
    if (typeof agent.send === 'function') {
      try {
        agent.send(message, 'next-turn', true)
        return true
      } catch { /* fall through to the inbox append below */ }
    }
    const inbox = agent.inbox
    if (inbox === undefined || typeof inbox.append !== 'function') return false
    try {
      inbox.append('next-turn', message)
      return true
    } catch {
      return false
    }
  }

  private abortInflight(session: AdvisorSessionLike, state: AdvisorState): void {
    const inflight = state.inflight
    if (inflight !== undefined) {
      state.inflight = undefined
      try { inflight.controller.abort() } catch { /* ignore */ }
    }
    state.ntrScheduled = false
    this.restoreSettlements(session, state)
  }

  private async deliverAdvice(
    session: AdvisorSessionLike,
    state: AdvisorState,
    result: { text: string; meta: AdviceReceipt },
    reviewTurn: number | undefined,
    userEpoch: number,
    routeKey: string,
  ): Promise<void> {
    const trigger: AcpAdvisorTrigger = 'tool-cadence'
    const initialTiming: AcpAdvisorDeliveryTiming = reviewTurn !== undefined && state.ntrActiveTurn === reviewTurn
      ? 'mid-turn'
      : 'final-turn'
    const drop = (reason: string, timing: AcpAdvisorDeliveryTiming = initialTiming): void => {
      this.deps.emitAdviceLog(session, result, {
        trigger, phase: timing === 'mid-turn' ? 'mid' : 'final', delivery: timing, deliveryStatus: 'dropped', failureReason: reason,
      })
    }
    const live = this.deps.settings(session)
    if (!advisorAvailable(live) || live.mode !== 'proactive' || !advisorChannelConfigured(live)) { drop('advisor disabled'); return }
    if (advisorRouteKey(advisorEffectiveRoute(live)) !== routeKey) { drop('advisor route changed'); return }
    const dshSessionId = typeof session.id === 'string' && session.id !== '' ? session.id : undefined
    if (dshSessionId === undefined) {
      this.deps.emitAdviceLog(session, result, {
        trigger, phase: initialTiming === 'mid-turn' ? 'mid' : 'final', delivery: initialTiming, deliveryStatus: 'failed', failureReason: 'session id unavailable',
      })
      return
    }
    if (this.deps.getSession(dshSessionId) === undefined) { drop('session closed'); return }
    if (!(await this.deps.reviewEnabled(session, live))) { drop('advisor disabled'); return }
    if (this.deps.getSession(dshSessionId) === undefined) { drop('session closed'); return }
    const current = this.deps.settings(session)
    if (!advisorAvailable(current) || current.mode !== 'proactive' || !advisorChannelConfigured(current)) { drop('advisor disabled'); return }
    if (advisorRouteKey(advisorEffectiveRoute(current)) !== routeKey) { drop('advisor route changed'); return }
    if (!(await this.deps.reviewEnabled(session, current))) { drop('advisor disabled'); return }
    if ((state.ntrUserEpoch ?? 0) !== userEpoch) { drop('superseded by user input'); return }
    if (state.interventionsThisTurn >= current.maxInterventions) { drop('intervention cap reached'); return }
    const agent = this.deps.ntrAgent(dshSessionId)
    if (agent === undefined) {
      this.deps.emitAdviceLog(session, result, {
        trigger, phase: initialTiming === 'mid-turn' ? 'mid' : 'final', delivery: initialTiming, deliveryStatus: 'failed', failureReason: 'agent unavailable',
      })
      return
    }
    const active = reviewTurn !== undefined
      ? state.ntrActiveTurn === reviewTurn
      : agent.status !== 'idle'
    const ended = reviewTurn !== undefined
      ? state.ntrActiveTurn === undefined
        && state.ntrLastEnd?.turn === reviewTurn
        && state.ntrLastEnd.kind === 'completed'
      : agent.status === 'idle' && state.ntrLastEnd === undefined
    const timing: AcpAdvisorDeliveryTiming = active ? 'mid-turn' : 'final-turn'
    const phase: AcpAdvisorReviewPhase = active ? 'mid' : 'final'
    if (!active && !ended) { drop('turn changed before delivery', timing); return }
    if (!active) {
      // Q10 (2026-12-15): advice produced after the turn ended normally is
      // never injected automatically; it waits for explicit user confirmation.
      const reviewId = result.meta.reviewId ?? this.deps.newId()
      const relay = buildAdvisorRelayMessage(result.text, 'final', () => this.deps.newId())
      const key = this.pendingKey(dshSessionId, reviewId)
      this.pendingAdvices.set(key, {
        key,
        dshSessionId,
        session,
        state,
        reviewId,
        message: relay,
        result: { text: result.text, meta: result.meta },
        userEpoch,
      })
      this.deps.emitAdviceLog(session, result, { trigger, phase, delivery: timing, deliveryStatus: 'pending_confirmation' })
      return
    }
    const relay = buildAdvisorRelayMessage(result.text, 'mid', () => this.deps.newId())
    const sent = this.sendRelay(session, state, relay)
    if (sent.ok) {
      this.deps.emitAdviceLog(session, result, { trigger, phase, delivery: timing, deliveryStatus: 'injected' })
    } else {
      this.deps.emitAdviceLog(session, result, { trigger, phase, delivery: timing, deliveryStatus: 'failed', failureReason: sent.reason })
    }
  }

  private pendingKey(dshSessionId: string, reviewId: string): string {
    return `${dshSessionId}\u0000${reviewId}`
  }

  hasPendingAdvice(session: AdvisorSessionLike): boolean {
    const sessionId = typeof session.id === 'string' && session.id !== '' ? session.id : undefined
    for (const pending of this.pendingAdvices.values()) {
      if (pending.session === session || (sessionId !== undefined && pending.dshSessionId === sessionId)) return true
    }
    return false
  }

  clearPendingForSession(session: AdvisorSessionLike, reason: string): void {
    const sessionId = typeof session.id === 'string' && session.id !== '' ? session.id : undefined
    for (const pending of [...this.pendingAdvices.values()]) {
      if (pending.session !== session && (sessionId === undefined || pending.dshSessionId !== sessionId)) continue
      this.dropPending(pending, reason)
    }
  }

  clearPendingForSessionId(dshSessionId: string, reason: string): void {
    for (const pending of [...this.pendingAdvices.values()]) {
      if (pending.dshSessionId !== dshSessionId) continue
      this.dropPending(pending, reason)
    }
  }

  private dropPending(pending: PendingNtrAdvice, reason: string): void {
    this.pendingAdvices.delete(pending.key)
    this.deps.emitAdviceLog(pending.session, pending.result, {
      trigger: 'tool-cadence', phase: 'final', delivery: 'final-turn', deliveryStatus: 'dropped', failureReason: reason,
    })
  }

  clearAllPending(reason: string, shouldClear: (session: AdvisorSessionLike) => boolean = () => true): void {
    for (const pending of [...this.pendingAdvices.values()]) {
      if (!shouldClear(pending.session)) continue
      this.dropPending(pending, reason)
    }
  }

  async settle(dshSessionId: string, reviewId: string, accept: boolean): Promise<void> {
    const key = this.pendingKey(dshSessionId, reviewId)
    const pending = this.pendingAdvices.get(key)
    if (pending === undefined) return
    this.pendingAdvices.delete(key)
    if (!accept) {
      this.deps.emitAdviceLog(pending.session, pending.result, {
        trigger: 'tool-cadence', phase: 'final', delivery: 'final-turn', deliveryStatus: 'dropped', failureReason: 'rejected by user',
      })
      return
    }
    const live = this.deps.settings(pending.session)
    if (!advisorAvailable(live) || live.mode !== 'proactive' || !advisorChannelConfigured(live)
      || !(await this.deps.reviewEnabled(pending.session, live))) {
      this.deps.emitAdviceLog(pending.session, pending.result, {
        trigger: 'tool-cadence', phase: 'final', delivery: 'final-turn', deliveryStatus: 'dropped', failureReason: 'advisor disabled',
      })
      return
    }
    const current = this.deps.settings(pending.session)
    if (!advisorAvailable(current) || current.mode !== 'proactive' || !advisorChannelConfigured(current)
      || !(await this.deps.reviewEnabled(pending.session, current))) {
      this.deps.emitAdviceLog(pending.session, pending.result, {
        trigger: 'tool-cadence', phase: 'final', delivery: 'final-turn', deliveryStatus: 'dropped', failureReason: 'advisor disabled',
      })
      return
    }
    if (this.deps.getSession(dshSessionId) === undefined) {
      this.deps.emitAdviceLog(pending.session, pending.result, {
        trigger: 'tool-cadence', phase: 'final', delivery: 'final-turn', deliveryStatus: 'dropped', failureReason: 'session closed',
      })
      return
    }
    if ((pending.state.ntrUserEpoch ?? 0) !== pending.userEpoch) {
      this.deps.emitAdviceLog(pending.session, pending.result, {
        trigger: 'tool-cadence', phase: 'final', delivery: 'final-turn', deliveryStatus: 'dropped', failureReason: 'superseded by user input',
      })
      return
    }
    if (pending.state.interventionsThisTurn >= current.maxInterventions) {
      this.deps.emitAdviceLog(pending.session, pending.result, {
        trigger: 'tool-cadence', phase: 'final', delivery: 'final-turn', deliveryStatus: 'dropped', failureReason: 'intervention cap reached',
      })
      return
    }
    const sent = this.sendRelay(pending.session, pending.state, pending.message)
    if (sent.ok) {
      this.deps.emitAdviceLog(pending.session, pending.result, {
        trigger: 'tool-cadence', phase: 'final', delivery: 'final-turn', deliveryStatus: 'injected',
      })
    } else {
      this.deps.emitAdviceLog(pending.session, pending.result, {
        trigger: 'tool-cadence', phase: 'final', delivery: 'final-turn', deliveryStatus: 'failed', failureReason: sent.reason,
      })
    }
  }

  onUserInput(session: AdvisorSessionLike): void {
    const state = this.deps.stateFor(session)
    state.ntrTools = 0
    state.ntrTurnTools = 0
    state.interventionsThisTurn = 0
    state.ntrUserEpoch = (state.ntrUserEpoch ?? 0) + 1
    state.ntrLastEnd = undefined
    this.clearPendingForSession(session, 'superseded by user input')
  }

  handleSessionEvent(session: AdvisorSessionLike, event: { type?: unknown; data?: unknown }): void {
    if (event.type !== 'turn/start' && event.type !== 'turn/end') return
    const data = event.data as { turn?: unknown; reason?: { kind?: unknown } } | undefined
    const turn = typeof data?.turn === 'number' ? data.turn : undefined
    if (turn === undefined) return
    const state = this.deps.stateFor(session)
    if (event.type === 'turn/start') {
      if (state.ntrSettlementTurn !== undefined && state.ntrSettlementTurn !== turn) state.ntrSettlementTurn = undefined
      if (this.beginSettlementTurn(session, state, turn)) {
        if (!this.hasPendingAdvice(session)) this.clearPendingForSession(session, 'new turn started')
        return
      }
      if (state.inflight !== undefined) {
        try { state.inflight.controller.abort() } catch { /* ignore */ }
      }
      state.ntrActiveTurn = turn
      state.ntrTools = 0
      state.ntrTurnTools = 0
      state.ntrLastEnd = undefined
      this.clearPendingForSession(session, 'new turn started')
      return
    }
    if (state.ntrSettlementTurn === turn) {
      const reasonKind = typeof data?.reason?.kind === 'string' ? data.reason.kind : ''
      const liveSettlement = state.ntrActiveTurn === turn
      state.ntrSettlementTurn = undefined
      state.ntrTools = 0
      if (liveSettlement) {
        state.ntrActiveTurn = undefined
        if (reasonKind === 'completed') {
          state.ntrLastEnd = { turn, kind: 'completed' }
          if (state.inflight !== undefined) this.parkSettlements(session, state)
          else this.restoreSettlements(session, state)
        } else {
          state.ntrLastEnd = { turn, kind: 'other' }
          this.clearPendingForSession(session, 'turn ended before delivery')
          this.abortInflight(session, state)
        }
        return
      }
      if (reasonKind !== 'completed') {
        state.ntrLastEnd = { turn, kind: 'other' }
        this.clearPendingForSession(session, 'turn ended before delivery')
        this.abortInflight(session, state)
        return
      }
      if (state.inflight === undefined) {
        setTimeout(() => {
          if (state.ntrSettlementTurn === undefined) this.restoreSettlements(session, state)
        }, 0)
      }
      return
    }
    const reasonKind = typeof data?.reason?.kind === 'string' ? data.reason.kind : ''
    if (reasonKind === 'completed') {
      state.ntrLastEnd = { turn, kind: 'completed' }
      state.ntrActiveTurn = undefined
      state.ntrTools = 0
      if (state.inflight !== undefined) this.parkSettlements(session, state)
      else this.restoreSettlements(session, state)
      return
    }
    state.ntrLastEnd = { turn, kind: 'other' }
    if (state.ntrActiveTurn === turn) state.ntrActiveTurn = undefined
    state.ntrTools = 0
    this.clearPendingForSession(session, 'turn ended before delivery')
    this.abortInflight(session, state)
  }

  private describeError(error: unknown): string {
    if (error instanceof Error) return error.message
    return typeof error === 'string' ? error : 'unknown error'
  }
}
