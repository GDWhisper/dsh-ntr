/**
 * A turn's burst metric: the prose-rate tracker plus the throttled live push
 * and the single final frame. Fed ONLY from live hub frames — segment replay
 * must never touch it, because every event was already counted once on arrival
 * and replay would double the numerator and the gaps.
 *
 * Extracted from `turn-stream.ts` (P5 split); the numbers are the same and are
 * only ever read back by the controller's `closeTurn` (which finalizes before
 * `turn/end`). Constraint 36: this metric never feeds `usage`.
 */
import type { AcpEvent } from '../protocol.ts'
import { MIN_BURST_MS, TurnTpsTracker } from '../tps.ts'
import type { LiveSession } from './live-session.ts'
import { chunkTextOf } from './turn-facts.ts'

/** How often a running turn's live burst aggregate is pushed to the browser. */
const TPS_PUSH_INTERVAL_MS = 1000

export interface TurnBurstHost {
  readonly session: LiveSession
  readonly turnId: string
  /** Broadcast one frame on the manager's hub. */
  broadcast(frame: Extract<AcpEvent, { type: 'turn/metrics' }>): void
  /** Persist a finished turn's measurable burst into the session. */
  noteBurst(outputTokens: number, burstMs: number): void
}

export class TurnBurstMeter {
  /** Burst tracker for this turn, fed from the LIVE hub frames only. */
  private readonly tps = new TurnTpsTracker()
  private seq: number
  private lastPushAt = 0

  constructor(private readonly host: TurnBurstHost, seq: number) {
    this.seq = seq
  }

  /** A permission ask / expiry breaks the burst: that gap is not model output. */
  noteBreak(): void {
    this.tps.onBreak()
  }

  /** Feed one live update into the turn's burst tracker. Never called by replay. */
  observe(typed: { seq: number; update: unknown }): void {
    if (typed.seq <= this.seq) return
    this.seq = typed.seq
    const update = typed.update as Record<string, unknown>
    const kind = String(update.sessionUpdate ?? '')
    if (kind === 'agent_thought_chunk' || kind === 'agent_message_chunk') {
      const text = chunkTextOf(update.content)
      if (text === '') return
      this.tps.onProse(text, Date.now())
      this.pushLive()
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      this.tps.onBreak()
    }
  }

  /** Throttled live aggregate so the dock's speed moves during a long turn. */
  private pushLive(): void {
    const session = this.host.session
    const dshSessionId = session.dshSessionId
    if (dshSessionId === undefined) return
    const now = Date.now()
    if (now - this.lastPushAt < TPS_PUSH_INTERVAL_MS) return
    const snap = this.tps.snapshot()
    if (snap.outputTokens <= 0 || snap.burstMs < MIN_BURST_MS) return
    this.lastPushAt = now
    const base = session.burst ?? { outputTokens: 0, burstMs: 0 }
    this.host.broadcast({
      type: 'turn/metrics',
      sessionId: session.sessionId,
      dshSessionId,
      turnId: this.host.turnId,
      outputTokens: base.outputTokens + snap.outputTokens,
      burstMs: base.burstMs + snap.burstMs,
      final: false,
    })
  }

  /** Close the turn's metrics: persist the measurable part, then broadcast it. */
  finalize(): void {
    const session = this.host.session
    const dshSessionId = session.dshSessionId
    if (dshSessionId === undefined) return
    const snap = this.tps.snapshot()
    if (snap.outputTokens > 0 && snap.burstMs >= MIN_BURST_MS) {
      this.host.noteBurst(snap.outputTokens, snap.burstMs)
    }
    const aggregate = session.burst ?? { outputTokens: 0, burstMs: 0 }
    this.host.broadcast({
      type: 'turn/metrics',
      sessionId: session.sessionId,
      dshSessionId,
      turnId: this.host.turnId,
      outputTokens: aggregate.outputTokens,
      burstMs: aggregate.burstMs,
      final: true,
    })
  }
}
