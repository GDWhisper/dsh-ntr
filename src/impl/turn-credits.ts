/**
 * Per-turn credit consumption from agent `usage_update` frames.
 *
 * WHY THIS EXISTS: the host's turn-tail "用量" pill shows DSH's token estimate,
 * not the credits the gateway actually billed. CodeBuddy publishes two facts
 * on `usage_update`: `cost: { amount, currency }` for that update, and
 * `_meta["codebuddy.ai/requestCredits"]` = `{ [requestId]: cumulative }` for
 * the request that produced it (including team-member and generation-tool
 * stages). Taking the max cumulative per request id and summing across request
 * ids is the agent's own ledger, so replayed or restated frames cannot inflate
 * the turn; `cost` is only a fallback for agents without that meta key.
 *
 * Free-model turns bill zero credits, so they never publish `cost` /
 * `requestCredits`. Their equivalent consumption arrives on `_meta.usage` as
 * `original_credit` (with `credit <= 0`); each message reports its own value,
 * so it is deduped by `codebuddy.ai/messageId` (falling back to requestId)
 * and summed across messages as the turn's free-credit ledger.
 *
 * Qoder (`qoder-agent-acp`) publishes a different ledger: `cost: { amount,
 * currency: 'credits' }` carries `result.total_credits`, the SESSION-cumulative
 * Qoder credit total rather than a per-turn charge. Per-turn consumption is
 * the delta from the baseline the session carried into this turn: the bridge
 * records the latest total on `LiveSession.creditTotal` as each frame arrives
 * (`applyDerivedSessionUpdate`) and passes it in when the next turn's
 * accumulator is built. With no baseline (a session restored from a record
 * that predates this ledger), the first cumulative frame only establishes the
 * baseline — reporting it would charge the whole history to one turn. A total
 * below the baseline means the agent-side ledger reset (for example Qoder
 * could not reconstruct historical credits); rebase silently instead of
 * emitting a bogus delta.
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

function nonNegativeFinite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** The session-cumulative Qoder credit total carried by one `usage_update`, when any. */
export function cumulativeCreditOf(update: Record<string, unknown>): number | undefined {
  if (update.sessionUpdate !== undefined && update.sessionUpdate !== 'usage_update') return undefined
  const cost = update.cost
  if (!isRecord(cost) || cost.currency !== 'credits') return undefined
  return nonNegativeFinite(cost.amount)
}

export class TurnCreditsAccumulator {
  private readonly byRequest = new Map<string, number>()
  private readonly freeByMessage = new Map<string, number>()
  private readonly seenSeqs = new Set<number>()
  private costFallback = 0
  private cumulativeCredits: number | undefined
  private readonly creditBaseline: number | undefined

  /**
   * @param creditBaseline - The session-cumulative credit total the session
   *   had already consumed before this turn began. Omit it when no baseline is
   *   known: the first cumulative frame is then used only to establish one.
   */
  constructor(creditBaseline?: number) {
    this.creditBaseline = creditBaseline
  }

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
    // Qoder's `credits` cost is the session-cumulative total, never a per-turn
    // charge: keep the highest total observed this turn for the delta below.
    const cumulative = cumulativeCreditOf(update)
    if (cumulative !== undefined) this.cumulativeCredits = Math.max(this.cumulativeCredits ?? 0, cumulative)
    const usage = meta !== undefined && isRecord(meta.usage) ? meta.usage : undefined
    if (usage !== undefined && positiveFinite(usage.credit) === undefined) {
      const original = positiveFinite(usage.original_credit)
      if (original !== undefined) {
        const key = nonEmptyString(meta?.['codebuddy.ai/messageId'])
          ?? nonEmptyString(meta?.['codebuddy.ai/requestId'])
          ?? ''
        this.freeByMessage.set(key, Math.max(this.freeByMessage.get(key) ?? 0, original))
      }
    }
  }

  /** The turn's consumption against the cumulative baseline, or `0` when it cannot be known. */
  private cumulativeDelta(): number {
    if (this.cumulativeCredits === undefined || this.creditBaseline === undefined) return 0
    if (this.cumulativeCredits < this.creditBaseline) return 0
    return this.cumulativeCredits - this.creditBaseline
  }

  /** The turn's paid credits, rounded to 2 decimals; `0` when nothing was reported. */
  total(): number {
    const raw = [...this.byRequest.values()].reduce((sum, value) => sum + value, 0)
      + this.costFallback + this.cumulativeDelta()
    return raw > 0 ? Math.round(raw * 100) / 100 : 0
  }

  /** The turn's free-model credits, rounded to 2 decimals; `0` when none were reported. */
  freeTotal(): number {
    const raw = [...this.freeByMessage.values()].reduce((sum, value) => sum + value, 0)
    return raw > 0 ? Math.round(raw * 100) / 100 : 0
  }
}
