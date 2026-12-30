/** Browser half of the official agy account-usage read. */

import type { AgentUsageResult } from '../../protocol.ts'
import { isAntigravityCommand, isDoubaoCommand } from '../../protocol.ts'
import type { UiState } from './state.ts'

/**
 * How long a retained quota snapshot is reused before opening the card (or
 * opening the conversation it belongs to) reads again. Under this window the
 * card renders what the page already has and spawns nothing.
 */
export const AGY_USAGE_STALE_MS = 5 * 60_000

/**
 * Passive refresh cadence: while an agy session is alive and the page is in
 * front, the snapshot is re-read this often whether or not anyone is looking.
 * A user gesture (opening the card, the refresh button) only resets this clock.
 */
export const AGY_USAGE_POLL_MS = 10 * 60_000

export interface UsageHost {
  call<T>(endpoint: string, payload?: unknown): Promise<T>
  mutate(patch: Partial<UiState>): void
  state(): UiState
  label(zh: string, en: string): string
  /** Whether the page is in front; a hidden tab never starts a read by itself. */
  visible(): boolean
}

/**
 * The agents whose quota this page keeps warm: an agy agent with at least one
 * live ACP session (not closed, not released).
 *
 * Derived from the snapshot on every frame — never a registry of its own, so a
 * release, a close or a roster edit cannot leave a stale "still polling" flag
 * behind. Agent scoped on purpose: the quota belongs to the signed-in account,
 * so two conversations of the same agent share one entry, and dropping it waits
 * for the LAST of them to release.
 */
export function usagePollAgents(state: Pick<UiState, 'agents' | 'sessions'>): string[] {
  const agents = new Set<string>()
  for (const session of state.sessions) {
    if (session.closed || session.released === true) continue
    if (agents.has(session.agentId)) continue
    const agent = state.agents.find(candidate => candidate.id === session.agentId)
    if (agent === undefined || (agent.usageAvailable !== true && !isAntigravityCommand(agent) && !isDoubaoCommand(agent))) continue
    agents.add(session.agentId)
  }
  return [...agents].sort()
}

/**
 * Per-agent quota reads whose snapshot outlives the card.
 *
 * The result stays in `UiState.agentUsage` and is dropped only when the last
 * live session of that agent releases (the account is idle again), so opening
 * the card renders instantly instead of spawning `agy usage` every time. The
 * host-side cache (`AgyUsageService`) is a separate, much shorter floor.
 */
export class UsageService {
  /** In-flight read token per agent: a superseded read must not free a newer one's slot. */
  private readonly reads = new Map<string, number>()
  /** Last read ATTEMPT per agent (success or failure) — the freshness clock. */
  private readonly attemptedAt = new Map<string, number>()
  /** Agents whose snapshot is kept warm; the scheduler's diff target. */
  private readonly warmed = new Set<string>()
  /** Bumped when an agent's snapshot is dropped, so a late read cannot revive it. */
  private readonly dropped = new Map<string, number>()
  /** Bumped on each accepted push so an in-flight pull cannot overwrite fresher data. */
  private readonly pushRev = new Map<string, number>()
  /** Refresh gestures that arrived while a read was in flight; re-run once it settles. */
  private readonly refreshQueued = new Set<string>()
  /** Reads that are themselves a refresh (a duplicate refresh gesture coalesces into them). */
  private readonly inflightRefresh = new Set<string>()
  /** One passive-read timer per warm agent; any read (tick or gesture) re-arms it. */
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** The derived live set this service last acted on, so frame floods stay free. */
  private liveKey = ''
  /** Terminal: a torn-down bundle must not be brought back by a late frame. */
  private disposed = false
  private readSeq = 0

  constructor(private readonly host: UsageHost) {}

  /**
   * Read one agent's quota. Without `refresh` the call is a no-op while the
   * snapshot is younger than {@link AGY_USAGE_STALE_MS} (a failure counts too:
   * a broken agy must not be spawned again on every hover). A read that lands
   * restarts the passive clock, so a user gesture defers the next tick instead
   * of racing it.
   */
  async loadAgentUsage(agentId: string, refresh = false): Promise<void> {
    if (this.disposed) return
    if (this.reads.has(agentId)) {
      // A gesture that must bypass the throttle cannot be dropped behind an
      // in-flight read (e.g. authorizing while the mount read is still running):
      // remember it and re-run once that read settles. Two refreshes still
      // coalesce — the in-flight one already is the refresh they asked for.
      if (refresh && !this.inflightRefresh.has(agentId)) this.refreshQueued.add(agentId)
      return
    }
    if (!refresh && !this.stale(agentId)) return
    const token = (this.readSeq += 1)
    this.reads.set(agentId, token)
    if (refresh) this.inflightRefresh.add(agentId)
    else this.inflightRefresh.delete(agentId)
    const generation = this.dropped.get(agentId) ?? 0
    const startPush = this.pushRev.get(agentId) ?? 0
    let notReady = false
    this.host.mutate({ loadingAgentUsage: { ...this.host.state().loadingAgentUsage, [agentId]: true } })
    try {
      const result = await this.host.call<AgentUsageResult>('agent/usage', { agentId, ...(refresh ? { refresh: true } : {}) })
      if (this.superseded(agentId, generation)) return
      notReady = result.notReady === true
      if ((this.pushRev.get(agentId) ?? 0) !== startPush) return
      this.host.mutate({ agentUsage: { ...this.host.state().agentUsage, [agentId]: result } })
    } catch (error) {
      if (this.superseded(agentId, generation)) return
      if ((this.pushRev.get(agentId) ?? 0) !== startPush) return
      const raw = error instanceof Error ? error.message : String(error)
      const message = raw.includes('unknown endpoint agent/usage')
        ? this.host.label('宿主服务运行着旧版本代码，请重启 dsh web 以启用用量查询。', 'Host running older code. Restart dsh web to enable usage queries.')
        : this.host.label('用量查询失败，请稍后重试。', 'Usage query failed. Please try again.')
      const previous = this.host.state().agentUsage[agentId]
      this.host.mutate({
        agentUsage: {
          ...this.host.state().agentUsage,
          [agentId]: {
            agentId,
            status: 'error',
            groups: previous?.groups ?? [],
            ...(previous?.fetchedAt === undefined ? {} : { fetchedAt: previous.fetchedAt }),
            message,
          },
        },
      })
    } finally {
      // Only the read that still owns the slot may free it: a release mid-read
      // hands the agent back to a new conversation, whose read owns a new token.
      const owner = this.reads.get(agentId) === token
      if (owner) {
        this.reads.delete(agentId)
        this.inflightRefresh.delete(agentId)
      }
      if (!this.superseded(agentId, generation)) {
        // A transient `not-ready` answer must not start the 5m throttle or the
        // first live session will stay stuck until the user manually refreshes.
        if (!notReady && (this.pushRev.get(agentId) ?? 0) === startPush) {
          this.attemptedAt.set(agentId, Date.now())
        }
        this.host.mutate({ loadingAgentUsage: { ...this.host.state().loadingAgentUsage, [agentId]: false } })
        if (this.warmed.has(agentId)) this.arm(agentId)
      }
      const queued = owner ? this.refreshQueued.delete(agentId) : false
      if (queued && !this.disposed && !this.superseded(agentId, generation)) {
        void this.loadAgentUsage(agentId, true)
      }
    }
  }

  /** Fold one host-pushed `agent/usage` update (ACP v2 `quota/status_update`). */
  applyPush(result: AgentUsageResult): void {
    if (this.disposed) return
    const existing = this.host.state().agentUsage[result.agentId]
    if (!this.warmed.has(result.agentId) && existing === undefined) return
    if (existing?.fetchedAt !== undefined && result.fetchedAt !== undefined && result.fetchedAt < existing.fetchedAt) return
    const next: AgentUsageResult = result.status !== 'ok' && existing !== undefined && existing.groups.length > 0
      ? { ...result, groups: existing.groups, fetchedAt: existing.fetchedAt }
      : result
    this.pushRev.set(result.agentId, (this.pushRev.get(result.agentId) ?? 0) + 1)
    this.attemptedAt.set(result.agentId, Date.now())
    this.host.mutate({ agentUsage: { ...this.host.state().agentUsage, [result.agentId]: next } })
    if (this.warmed.has(result.agentId)) this.arm(result.agentId)
  }

  /**
   * Follow the snapshot: a newly live agy agent reads once right away (that
   * read IS the "conversation started" trigger) and joins the cadence; an agent
   * whose last session released leaves it and loses its retained snapshot.
   */
  sync(state: Pick<UiState, 'agents' | 'sessions'>): void {
    if (this.disposed) return
    const live = usagePollAgents(state)
    const key = live.join('\u0000')
    if (key === this.liveKey) return
    this.liveKey = key
    for (const agentId of [...this.warmed]) {
      if (live.includes(agentId)) continue
      this.warmed.delete(agentId)
      this.forget(agentId)
    }
    for (const agentId of live) {
      if (this.warmed.has(agentId)) continue
      this.warmed.add(agentId)
      this.arm(agentId)
      void this.loadAgentUsage(agentId)
    }
  }

  /**
   * Stop the cadence for good (plugin teardown / hot reload); retained
   * snapshots stay readable. Terminal: a frame that still reaches the old store
   * after this must not start a second poller on the same account.
   */
  dispose(): void {
    this.disposed = true
    for (const agentId of [...this.timers.keys()]) this.dropTimer(agentId)
    this.warmed.clear()
    this.refreshQueued.clear()
    this.inflightRefresh.clear()
    this.liveKey = ''
  }

  /** Drop one agent's retained snapshot and mark it superseded for in-flight reads. */
  private forget(agentId: string): void {
    this.dropTimer(agentId)
    this.attemptedAt.delete(agentId)
    this.refreshQueued.delete(agentId)
    this.inflightRefresh.delete(agentId)
    this.dropped.set(agentId, (this.dropped.get(agentId) ?? 0) + 1)
    // A conversation that comes back (resume, or a new one) must be able to read
    // at once instead of waiting out the read its predecessor left in flight.
    this.reads.delete(agentId)
    const { agentUsage, loadingAgentUsage } = this.host.state()
    if (agentUsage[agentId] === undefined && loadingAgentUsage[agentId] === undefined) return
    const nextUsage = { ...agentUsage }
    delete nextUsage[agentId]
    const nextLoading = { ...loadingAgentUsage }
    delete nextLoading[agentId]
    this.host.mutate({ agentUsage: nextUsage, loadingAgentUsage: nextLoading })
  }

  private superseded(agentId: string, generation: number): boolean {
    return (this.dropped.get(agentId) ?? 0) !== generation
  }

  private stale(agentId: string): boolean {
    if (this.host.state().agentUsage[agentId] === undefined) return true
    const at = this.attemptedAt.get(agentId)
    return at === undefined || Date.now() - at >= AGY_USAGE_STALE_MS
  }

  /** (Re)start one agent's passive clock — from its join, or from any settled read. */
  private arm(agentId: string): void {
    if (this.disposed) return
    this.dropTimer(agentId)
    this.timers.set(agentId, setTimeout(() => { this.tick(agentId) }, AGY_USAGE_POLL_MS))
  }

  private dropTimer(agentId: string): void {
    const timer = this.timers.get(agentId)
    if (timer === undefined) return
    clearTimeout(timer)
    this.timers.delete(agentId)
  }

  private tick(agentId: string): void {
    this.timers.delete(agentId)
    if (this.disposed || !this.warmed.has(agentId)) return
    // Keep the clock running even while hidden; a hidden page spawns nothing.
    this.arm(agentId)
    if (!this.host.visible()) return
    void this.loadAgentUsage(agentId)
  }
}
