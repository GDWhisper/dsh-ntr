/**
 * Account-quota read from an agent (`agy usage --json` or ACP v2 `quota/status`).
 *
 * This is deliberately separate from `SessionView.usage` (context occupancy)
 * and turn token usage: these buckets are shared by the signed-in account
 * across the CLI, ACP hosts and IDE (except a session-scoped pool an agent
 * explicitly includes, such as Qoder's `session` credits meter).
 *
 * Pure contract only: no Node APIs, no SDK runtime values, no credentials.
 */

export interface AgentUsageBucket {
  /** Stable bucket id, for example `gemini-5h`, `3p-weekly`, or `plan-usage`. */
  id: string
  /** Display name for this bucket. */
  name: string
  /** Window id (`5h`, `weekly`, `session`, or a future value). */
  window: string
  /** Remaining share in [0, 1], when the agent reports a percentage/limit bucket. */
  remainingFraction?: number
  /** Remaining absolute amount, when the agent reports a credit-style bucket. */
  remainingAmount?: number
  /** Used amount when only consumption (no limit/remaining) is reported. */
  usedAmount?: number
  /** UTC reset timestamp; absent for disabled or not-yet-known buckets. */
  resetTime?: string
  /** The agent explicitly disabled/unavailabled this bucket for the account. */
  disabled?: boolean
}

export interface AgentUsageGroup {
  name: string
  description?: string
  buckets: AgentUsageBucket[]
}

export type AgentUsageStatus = 'ok' | 'unsupported' | 'error'

/**
 * One `agent/usage` answer. Failures are values rather than transport errors so
 * the card can explain them in place and keep the last good snapshot visible.
 */
export interface AgentUsageResult {
  agentId: string
  status: AgentUsageStatus
  /** Epoch ms of the completed host read; absent before the first attempt. */
  fetchedAt?: number
  groups: AgentUsageGroup[]
  /** Human-readable, credential-free failure/unsupported explanation. */
  message?: string
  /** True when the agent is not running yet (transient; must not start the client's 5m throttle). */
  notReady?: boolean
}

export interface AgentUsagePayload {
  agentId: string
  /** Bypass the host's short cache; used by the card's explicit refresh button. */
  refresh?: boolean
}
