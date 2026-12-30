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
  /**
   * The bucket's total limit, when the agent reports absolute counts. Paired
   * with `usedAmount`, the card shows the concrete `已用 X / 上限 Y` numbers
   * instead of hiding them behind a rounded percentage.
   */
  limitAmount?: number
  /** UTC reset timestamp; absent for disabled or not-yet-known buckets. */
  resetTime?: string
  /**
   * UTC expiry timestamp when the quota runs out instead of resetting (for
   * example Doubao gift credits). For an aggregated window this is the
   * earliest expiry among its entries.
   */
  expiresAt?: string
  /** The agent explicitly disabled/unavailabled this bucket for the account. */
  disabled?: boolean
}

/**
 * One credit grant / quota entry in an agent's per-entry detail list. The
 * card lists these behind a collapsible toggle instead of merging them into a
 * single bucket.
 */
export interface AgentUsageDetail {
  id: string
  name: string
  remainingFraction?: number
  remainingAmount?: number
  usedAmount?: number
  limitAmount?: number
  /** UTC expiry timestamp of this entry, when the agent reports one. */
  expiresAt?: string
}

export interface AgentUsageGroup {
  name: string
  description?: string
  buckets: AgentUsageBucket[]
}

export type AgentUsageStatus = 'ok' | 'unsupported' | 'error'

/**
 * A quota source that needs a separate web-session authorization before it can
 * read anything (Doubao exposes no ACP/CLI quota API; its plan quota is read
 * from the Doubao website with the user's web cookie).
 */
export type AgentUsageWebAuth = 'doubao'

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
  /**
   * Human-readable, credential-free failure/unsupported explanation, or an
   * advisory note attached to an ok result (e.g. unverified extra packages).
   */
  message?: string
  /**
   * Safe https link to the agent's own quota-detail page, when its quota source
   * provides one. The card renders it as an external link; absent otherwise.
   */
  detailUrl?: string
  /**
   * Per-entry detail rows (for example Doubao credit grants with individual
   * expiry times), sorted soonest-expiring first by the host.
   */
  details?: AgentUsageDetail[]
  /** Doubao daily check-in state read alongside the quota; absent when not read or not Doubao. */
  checkin?: DoubaoCheckinInfo
  /** True when the agent is not running yet (transient; must not start the client's 5m throttle). */
  notReady?: boolean
  /**
   * Set when the card must offer the web authorization gesture (missing or
   * expired web cookie). The card renders the explanation and buttons itself;
   * `status` distinguishes "never authorized" (`unsupported`) from "expired"
   * (`error`).
   */
  webAuth?: AgentUsageWebAuth
}

/** Lifecycle of the Doubao web-quota authorization flow. */
export type DoubaoQuotaAuthState = 'idle' | 'pending' | 'verified' | 'failed' | 'browser-missing'

/** One answer of the Doubao web-quota authorization surface. */
export interface DoubaoQuotaAuthStatus {
  state: DoubaoQuotaAuthState
  /** Credential-free reason for `failed` / `browser-missing`. */
  message?: string
}

/**
 * The four `/acp` gestures behind the Doubao web-quota card. `status` is a
 * synchronous read of the host-side flow; `start` opens the throwaway browser
 * profile, `cancel` closes it, `paste` verifies a hand-copied cookie.
 */
export interface DoubaoQuotaAuthSurface {
  start(): Promise<DoubaoQuotaAuthStatus>
  status(): DoubaoQuotaAuthStatus
  cancel(): DoubaoQuotaAuthStatus
  paste(cookie: string): Promise<DoubaoQuotaAuthStatus>
  /** Explicit single-shot safe check-in via an owned throwaway browser. */
  checkin?(): Promise<DoubaoCheckinActionResult>
}

/**
 * Doubao daily check-in summary. `claimable` is the only state that may offer
 * an automatic claim; every other state is read-only.
 */
export type DoubaoCheckinState = 'checked' | 'claimable' | 'unavailable' | 'inactive'

export interface DoubaoCheckinInfo {
  state: DoubaoCheckinState
  /** Today's reward (credits), when reported. */
  rewardAmount?: number
  /** Consecutive check-in days, when reported. */
  streak?: number
  /** Last check-in date reported by Doubao, when present. */
  lastDate?: string
  /** Doubao recorded the check-in but failed to grant the reward. */
  rewardFailed?: boolean
}

export type DoubaoCheckinActionState = 'claimed' | 'already' | 'ineligible' | 'failed'

export interface DoubaoCheckinActionResult {
  state: DoubaoCheckinActionState
  rewardAmount?: number
  message?: string
}

export interface AgentUsagePayload {
  agentId: string
  /** Bypass the host's short cache; used by the card's explicit refresh button. */
  refresh?: boolean
}
