/**
 * The ACP model catalog's browser half, lifted out of `AcpStore` (split plan
 * P3b): the cached/persisted catalog snapshot, the explicit probe, the ready-to-
 * render seat surface, the exposure filter writes and the invalidation hook.
 *
 * Nothing here spawns: `agent/catalog` answers from the host's memory and
 * `agent/cached-models` reads the persisted file. Only `probeModels` asks the
 * host to start a process — an explicit gesture, never a side effect of opening
 * a page — and it is the one call that also updates the settings card's probe
 * state.
 *
 * The service never imports the facade; the RPC face, the snapshot, the label
 * resolver, `flashError` and the roster `resync` arrive through
 * {@link CatalogHost}.
 */

import type { AcpEvent, AgentCatalogResult, AgentProbeModelsResult, AgentView } from '../../protocol.ts'
import type { UiState } from './state.ts'

/** What the catalog service needs from the store, injected. */
export interface CatalogHost {
  /** The `/acp` RPC face (the store's own `call`, code-preserving errors included). */
  call<T>(endpoint: string, payload?: unknown): Promise<T>
  /** Commit one snapshot patch and notify listeners — the store's single writer. */
  mutate(patch: Partial<UiState>): void
  /** The current snapshot (reads only). */
  state(): UiState
  /** The store's locale-bound label resolver (a stable reference across renders). */
  label(zh: string, en: string): string
  /** Surface an action failure in the settings page's notice line. */
  flashError(error: unknown): void
  /** Re-read the roster and every settings-card snapshot after a write landed. */
  resync(): Promise<void>
}

export class CatalogService {
  /** In-flight `agent/catalog` reads, keyed by agent id. */
  private readonly seatCatalogReads = new Set<string>()
  /** In-flight `agent/cached-models` reads, keyed by agent id. */
  private readonly cachedModelReads = new Set<string>()

  constructor(private readonly host: CatalogHost) {}

  /**
   * Seed one agent's model list from the host's PERSISTENT catalog cache
   * (`agent/cached-models`, memory-only: it never spawns).
   *
   * The settings card used to learn a catalog only from `agent/probe-models`,
   * so its list stayed blank until the user clicked 「检测可用模型」 on every
   * visit — including the models already configured, which are known from the
   * agent definition and the on-disk catalog. This read fills the list on
   * mount; the probe stays the explicit REFRESH (add what the agent newly
   * publishes, drop what it stopped advertising).
   */
  async loadCachedModels(agentId: string): Promise<void> {
    if (this.host.state().modelCatalogs[agentId] !== undefined || this.cachedModelReads.has(agentId)) return
    this.cachedModelReads.add(agentId)
    try {
      const result = await this.host.call<AgentProbeModelsResult | null>('agent/cached-models', { agentId })
      // `null` = this agent never published a catalog. A probe may have landed
      // while this read was in flight; a fresh probe always wins.
      if (result === null || result === undefined || this.host.state().modelCatalogs[agentId] !== undefined) return
      this.host.mutate({ modelCatalogs: { ...this.host.state().modelCatalogs, [agentId]: result } })
    } catch {
      // Older host without the endpoint, or an agent deleted meanwhile: the
      // list falls back to the selection alone, exactly as before a probe.
    } finally {
      this.cachedModelReads.delete(agentId)
    }
  }

  /**
   * Re-read one agent's persistent catalog even though a snapshot is cached.
   *
   * The settings card compares `exposedModels` against this snapshot to tell
   * "checked but withdrawn" apart from "checked and published". A snapshot that
   * lags the host inverts that comparison: auto-discovery appends the models the
   * agent just published on the HOST, so against a stale snapshot every brand
   * new model reads as withdrawn, with a one-click delete under it. Called from
   * the frames that mean "the host's catalog moved" (`catalog/updated` /
   * `agent/exposure`), still memory-only on this side — never a probe.
   *
   * A failed or empty re-read keeps the snapshot it already has: dropping it to
   * `undefined` would be worse than a stale answer, because the card would stop
   * being able to tell withdrawn from published at all (see `catalogKnown`).
   */
  async refreshCachedModels(agentId: string): Promise<void> {
    if (this.cachedModelReads.has(agentId)) return
    this.cachedModelReads.add(agentId)
    try {
      const result = await this.host.call<AgentProbeModelsResult | null>('agent/cached-models', { agentId })
      if (result === null || result === undefined) return
      this.host.mutate({ modelCatalogs: { ...this.host.state().modelCatalogs, [agentId]: result } })
    } catch {
      // Older host without the endpoint: keep whatever snapshot is there.
    } finally {
      this.cachedModelReads.delete(agentId)
    }
  }

  /**
   * Ask the host to probe one agent's model catalog (spawn + throwaway session).
   * `model` fetches just that model's thought levels for the card, without the
   * page notice. This is an EXPLICIT gesture only: freshness is never bought
   * behind the user's back, because a probe can start an agent process.
   */
  async probeModels(agentId: string, model?: string): Promise<void> {
    const previousError = this.host.state().probeErrors[agentId]
    const current = this.host.state()
    this.host.mutate({
      probingModels: { ...current.probingModels, [agentId]: true },
      probeErrors: this.clearProbeError(agentId),
    })
    try {
      const result = await this.host.call<AgentProbeModelsResult>('agent/probe-models', model === undefined ? { agentId } : { agentId, model })
      // The seat list is a filtered view of the same catalog: drop the cached
      // one (in the same patch) and re-read below, so a fresh probe lands in an
      // open conversation too.
      const now = this.host.state()
      const seatCatalogs = { ...now.seatCatalogs }
      delete seatCatalogs[agentId]
      this.host.mutate({
        modelCatalogs: { ...now.modelCatalogs, [agentId]: result },
        seatCatalogs,
        probingModels: { ...now.probingModels, [agentId]: false },
        // A retry after the user fixed the problem must not leave the old
        // failure pinned at the top of the panel. Only drop the notice when it
        // is still ours — anything newer belongs to someone else.
        ...(previousError !== undefined && now.notice === previousError ? { notice: undefined } : {}),
      })
      void this.loadAgentCatalog(agentId)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const notice = msg.includes('unknown endpoint agent/probe-models')
        ? this.host.label('宿主服务运行着旧版本代码，请在终端重启 dsh web 服务以激活模型检测功能。', 'Host running older version. Please restart dsh web to enable model detection.')
        : msg
      const now = this.host.state()
      this.host.mutate({
        ...(model === undefined ? { notice } : {}),
        probingModels: { ...now.probingModels, [agentId]: false },
        probeErrors: { ...now.probeErrors, [agentId]: notice },
      })
    }
  }

  private clearProbeError(agentId: string): Record<string, string> {
    const probeErrors = this.host.state().probeErrors
    if (probeErrors[agentId] === undefined) return probeErrors
    const next = { ...probeErrors }
    delete next[agentId]
    return next
  }

  /**
   * Read one agent's ACP model surface (`agent/catalog`) — what the composer
   * chips and the ACP-mode model seat render. Cached per agent, because the
   * list only changes when the agent's catalog is re-probed or its exposure
   * filter is edited (both of which drop the cache below), and deduped because
   * every ACP surface asks for it on mount.
   *
   * The host answers from memory, so this is safe to call from a render effect;
   * a probe it may trigger runs in the background on the host side.
   */
  async loadAgentCatalog(agentId: string): Promise<void> {
    if (this.host.state().seatCatalogs[agentId] !== undefined || this.seatCatalogReads.has(agentId)) return
    this.seatCatalogReads.add(agentId)
    try {
      const result = await this.host.call<AgentCatalogResult>('agent/catalog', { agentId })
      this.host.mutate({ seatCatalogs: { ...this.host.state().seatCatalogs, [agentId]: result } })
    } catch {
      // An older host half, or an agent that was deleted meanwhile: the seats
      // fall back to the roster's own title and the bare agent route, which is
      // exactly what they show before a catalog exists.
    } finally {
      this.seatCatalogReads.delete(agentId)
    }
  }

  /**
   * Fold one `agent/exposure` frame: patch the settings card's copy of the
   * definition (exposure filter, resolved opt-outs, last login date) and drop
   * the seat cache, whose variants are a projection of that same filter.
   * Absent `exposedModels` is the unset default-open state, NOT an explicit
   * `[]` — the card needs the difference to show the right empty copy. The
   * opt-outs ride RESOLVED on the frame; an older host omits them, and a
   * missing field means "not opted out" (only ever persisted as `false`).
   */
  applyExposure(event: Extract<AcpEvent, { type: 'agent/exposure' }>): void {
    const exposedModels = event.exposedModels === undefined ? undefined : [...event.exposedModels]
    const skillsMcpOff = event.skillsMcpEnabled === false
    const sharedMcpOff = event.sharedMcpEnabled === false
    const detectedAgents = this.host.state().detectedAgents.map(info => {
      if (info.id !== event.agentId || info.currentConfig === undefined) return info
      const currentConfig = { ...info.currentConfig, exposedModels, autoDiscoverModels: event.autoDiscoverModels, skillsMcpEnabled: skillsMcpOff ? false : undefined, sharedMcpEnabled: sharedMcpOff ? false : undefined, nativeVisible: event.nativeVisible, allowChatDelegate: event.allowChatDelegate === true ? true : undefined, lastAuthAt: event.lastAuthAt, lastAuthMethodId: event.lastAuthMethodId }
      if (event.defaultMode === undefined) delete currentConfig.defaultMode
      else currentConfig.defaultMode = event.defaultMode
      // The login strip's release preference: written by its own lightweight
      // RPC, so this frame is how an open card learns about it. Absent = follow
      // (no grouping), which must CLEAR the key rather than keep a stale one.
      if (event.region === undefined) delete currentConfig.region
      else currentConfig.region = event.region
      // The agent's own idle window: `null` clears it (the global window
      // governs); an older host omits the field and the copy stays as it was.
      if (event.idleTimeoutMs === null) delete currentConfig.idleTimeoutMs
      else if (event.idleTimeoutMs !== undefined) currentConfig.idleTimeoutMs = event.idleTimeoutMs
      return { ...info, currentConfig }
    })
    this.invalidateSeatCatalog(event.agentId)
    // The observed login state is memory-only and rides the same frame; an
    // older host sends none, and absence must not READ as `unauthenticated`
    // — only an explicit value overwrites (an absent `authState` keeps
    // whatever this page had already observed).
    const authStatesPatch: Partial<UiState> = { detectedAgents }
    if (event.authState !== undefined) {
      authStatesPatch.authStates = { ...this.host.state().authStates, [event.agentId]: event.authState }
    }
    this.host.mutate(authStatesPatch)
  }

  /**
   * Restore observed login states from a roster snapshot (`agents/list`).
   *
   * The host broadcasts `authState` only on CHANGE, so a page that opens (or
   * reconnects) after the flip would otherwise never learn it. Each view's
   * explicit `authState` overwrites this page's copy; a view without one
   * (older host, or agent never observed) leaves the existing entry alone —
   * absence is never read as `unauthenticated`. A no-op read (no view carries
   * a state) keeps the current map object so memoized rows stay put.
   */
  noteRosterViews(views: readonly AgentView[]): void {
    const current = this.host.state().authStates
    let next: UiState['authStates'] | undefined
    for (const view of views) {
      if (view.authState === undefined || view.authState === current[view.id]) continue
      next ??= { ...current }
      next[view.id] = view.authState
    }
    if (next !== undefined) this.host.mutate({ authStates: next })
  }

  /** Drop one agent's cached seat catalog (its model surface just changed). */
  invalidateSeatCatalog(agentId: string): void {
    const seatCatalogs = this.host.state().seatCatalogs
    if (seatCatalogs[agentId] === undefined) return
    const next = { ...seatCatalogs }
    delete next[agentId]
    this.host.mutate({ seatCatalogs: next })
  }

  /**
   * Persist the ACP-seat model filter for one agent. `undefined` DELETES the
   * field — the default-open state, where every model the agent publishes is
   * offered. An explicit array (including `[]`, which lists nothing but the
   * base / currently-in-force row) is the user's narrowing. Uses the dedicated
   * lightweight RPC so the agent process and its live sessions are never
   * restarted.
   */
  async setExposedModels(agentId: string, exposedModels: string[] | undefined): Promise<void> {
    try {
      await this.host.call('agent/set-exposed-models', {
        agentId,
        ...(exposedModels === undefined ? {} : { exposedModels }),
      })
      await this.host.resync()
      // The seats render the filtered list, so an edited filter has to be
      // re-read or the open conversation keeps offering the old set.
      this.invalidateSeatCatalog(agentId)
      void this.loadAgentCatalog(agentId)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const notice = msg.includes('unknown endpoint agent/set-exposed-models')
        ? this.host.label('宿主服务运行着旧版本代码，请在终端重启 dsh web 服务以启用模型筛选功能。', 'Host running older version. Please restart dsh web to enable model filtering.')
        : msg
      this.host.mutate({ notice })
      throw error
    }
  }

  /**
   * Persist the auto-discovery switch for one agent. Lightweight like
   * {@link setExposedModels}: no process restart, and the current selection is
   * left exactly as it is.
   */
  async setAutoDiscoverModels(agentId: string, autoDiscoverModels: boolean): Promise<void> {
    try {
      await this.host.call('agent/set-auto-discover-models', { agentId, autoDiscoverModels })
      await this.host.resync()
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const notice = msg.includes('unknown endpoint agent/set-auto-discover-models')
        ? this.host.label('宿主服务运行着旧版本代码，请在终端重启 dsh web 服务以启用自动发现功能。', 'Host running older version. Please restart dsh web to enable auto-discovery.')
        : msg
      this.host.mutate({ notice })
      throw error
    }
  }

  /**
   * Persist the native-selector visibility switch for one agent — whether DSH's
   * own model catalog (and every other plugin reading it) advertises this
   * agent's models. Lightweight like {@link setAutoDiscoverModels}: no process
   * restart, and the current selection is left exactly as it is. Off is the
   * default, so only the explicit opt-in is ever stored.
   */
  async setNativeVisible(agentId: string, nativeVisible: boolean): Promise<void> {
    try {
      await this.host.call('agent/set-native-visible', { agentId, nativeVisible })
      await this.host.resync()
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const notice = msg.includes('unknown endpoint agent/set-native-visible')
        ? this.host.label('宿主服务运行着旧版本代码，请在终端重启 dsh web 服务以启用原生选择器可见性。', 'Host running older version. Please restart dsh web to enable native-selector visibility.')
        : msg
      this.host.mutate({ notice })
      throw error
    }
  }
}
