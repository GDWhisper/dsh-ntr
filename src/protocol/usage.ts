/**
 * Account-quota read by the official `agy usage --json` command.
 *
 * This is deliberately separate from `SessionView.usage` (context occupancy)
 * and turn token usage: these buckets are shared by the signed-in agy account
 * across the CLI, ACP hosts and IDE, not by one DSH conversation.
 *
 * Pure contract only: no Node APIs, no SDK runtime values, no credentials.
 */

export interface AgentUsageBucket {
  /** Stable agy bucket id, for example `gemini-5h` or `3p-weekly`. */
  id: string
  /** agy's own display name. */
  name: string
  /** agy's window id (`5h`, `weekly`, or a future value). */
  window: string
  /** Remaining share in [0, 1], when agy reports a percentage-style bucket. */
  remainingFraction?: number
  /** Remaining absolute amount, when agy reports a credit-style bucket. */
  remainingAmount?: number
  /** UTC reset timestamp; absent for disabled or not-yet-known buckets. */
  resetTime?: string
  /** agy explicitly disabled this bucket for the account. */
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
}

export interface AgentUsagePayload {
  agentId: string
  /** Bypass the host's short cache; used by the card's explicit refresh button. */
  refresh?: boolean
}
