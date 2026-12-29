/**
 * Reviewing-overlay frame relay for `AcpAdvisorService`: tracks whether any
 * review is active and keeps the single `advisor/reviewing` frame in sync with
 * the active-review map. Extracted so the service stays inside the file-size
 * budget.
 */

import type { AcpEvent } from '../protocol.ts'
import { advisorReviewingActiveEvent } from './advisor-events.ts'
import type { AdvisorActiveReviewEntry } from './advisor-rpc.ts'

export class AdvisorReviewingRelay {
  private active = false

  constructor(
    private readonly hub: { broadcast(event: AcpEvent): void },
    private readonly now: () => number,
  ) {}

  /** Recompute the frame from the live map; `endedSessionId` names a review that just ended. */
  sync(entries: Iterable<AdvisorActiveReviewEntry>, endedSessionId?: string): void {
    let earliest: AdvisorActiveReviewEntry | undefined
    for (const entry of entries) {
      if (earliest === undefined || entry.startedAt < earliest.startedAt) earliest = entry
    }
    if (earliest === undefined) {
      if (!this.active) return
      this.active = false
      try {
        this.hub.broadcast({
          type: 'advisor/reviewing',
          active: false,
          ...(endedSessionId === undefined ? {} : { dshSessionId: endedSessionId }),
        })
      } catch { /* ignore */ }
      return
    }
    this.active = true
    try { this.hub.broadcast(advisorReviewingActiveEvent(earliest, this.now())) } catch { /* ignore */ }
  }

  /** Teardown: clear an active frame, if one was ever shown. */
  reset(): void {
    if (!this.active) return
    this.active = false
    try { this.hub.broadcast({ type: 'advisor/reviewing', active: false }) } catch { /* ignore */ }
  }
}
