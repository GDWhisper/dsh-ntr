/**
 * Per-turn credit consumption from CodeBuddy's own `usage_update` frames.
 *
 * WHY THIS EXISTS: the host's turn-tail "用量" pill shows DSH's token estimate,
 * not the credits the CodeBuddy gateway actually billed. CodeBuddy publishes
 * two facts on `usage_update`: `cost: { amount, currency }` for that update,
 * and `_meta["codebuddy.ai/requestCredits"]` = `{ [requestId]: cumulative }`
 * for the request that produced it (including team-member and generation-tool
 * stages). Taking the max cumulative per request id and summing across request
 * ids is the agent's own ledger, so replayed or restated frames cannot inflate
 * the turn; `cost` is only a fallback for agents without that meta key.
 *
 * Pure on purpose (no Node APIs, no SDK runtime values): host-half logic under
 * `src/impl/`, consumed by `TurnStreamController` and covered by `tests/impl/`.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function positiveFinite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

export class TurnCreditsAccumulator {
  private readonly byRequest = new Map<string, number>()
  private readonly seenSeqs = new Set<number>()
  private costFallback = 0

  /** Observe one live `usage_update` frame; `seq` makes observation idempotent. */
  observe(update: Record<string, unknown>, seq?: number): void {
    if (seq !== undefined) {
      if (this.seenSeqs.has(seq)) return
      this.seenSeqs.add(seq)
    }
    if (update.sessionUpdate !== undefined && update.sessionUpdate !== 'usage_update') return
    const meta = isRecord(update._meta) ? update._meta : undefined
    const credits = meta?.['codebuddy.ai/requestCredits']
    if (isRecord(credits)) {
      for (const [requestId, value] of Object.entries(credits)) {
        const amount = positiveFinite(value)
        if (amount === undefined) continue
        this.byRequest.set(requestId, Math.max(this.byRequest.get(requestId) ?? 0, amount))
      }
    }
    const cost = update.cost
    // CodeBuddy's credit cost uses an empty currency; a priced currency (e.g.
    // USD) is not the account's credit unit and must not be shown as 积分.
    if (isRecord(cost) && cost.currency === '' && !isRecord(credits)) {
      const amount = positiveFinite(cost.amount)
      if (amount !== undefined) this.costFallback += amount
    }
  }

  /** The turn's total credits, rounded to 2 decimals; `0` when nothing was reported. */
  total(): number {
    const raw = [...this.byRequest.values()].reduce((sum, value) => sum + value, 0) + this.costFallback
    return raw > 0 ? Math.round(raw * 100) / 100 : 0
  }
}
