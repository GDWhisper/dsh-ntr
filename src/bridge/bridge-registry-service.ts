/**
 * Bridge registry + lifecycle: the process table (`bridges` / `bridgeScopes`),
 * the stop gate (`stoppingAgents`), the startup-failure notice dedupe
 * (`noticedBridgeFailures`), and every lookup / teardown path built on them.
 *
 * The manager keeps `makeBridge` (it wires the manager's own callbacks into
 * every `AgentBridge`) and the turn-stream index; every capability this cluster
 * needs arrives through {@link BridgeRegistryHost}, so this module never
 * imports `manager.ts` or `bridge.ts`. The manager keeps same-named delegates
 * and getters onto the SAME Map instances, because tests introspect and patch
 * them through the manager.
 */
import { randomUUID } from 'node:crypto'
import type { EventHub } from '../impl.ts'
import { AcpError } from '../impl.ts'
import type { AcpAgentDef, AgentLogoutView, AgentView, ChatReleaseResult, SessionView } from '../protocol.ts'
import { SHUTDOWN_BUDGET_MS } from './agent-bridge.ts'
import type { AgentBridge } from './agent-bridge.ts'
import type { BridgeReleaseReport, BridgeReleasedEntry, BridgeSkippedEntry } from './types.ts'
import type { ModelCatalogService } from './catalog-service.ts'
import { bridgeKey, isSingleSessionProtocolAgent, shouldIsolateScope, type BridgeScope } from './identity.ts'
import { localChildRegistry } from './registries.ts'
import { revokeAssistantMcpAgent } from './mcp.ts'
import { lifecycleOf } from './session-lifecycle.ts'
import type { SessionRegistryService } from './session-registry-service.ts'
import type { LiveSession, TurnStreamController } from './turn-stream.ts'
import type { AdvisorAcpSessionRestore } from './advisor-acp-session.ts'

/**
 * The manager capabilities this service leans on. Every member is a callback,
 * a getter or an already-built sibling service, so the service holds no
 * reference to `BridgeManager` itself.
 */
export interface BridgeRegistryHost {
  /** The host event stream the status frames and failure notices are published on. */
  readonly hub: EventHub
  /** The configured definition, or `undefined` when the registry does not own the id. */
  defOf(agentId: string): AcpAgentDef | undefined
  /** Every configured definition, in roster order (the `agentViews` walk). */
  defs(): Iterable<AcpAgentDef>
  /**
   * Build one child bridge with the manager's callback wiring. Stays on the
   * manager because it closes over the catalog, persistence, subagent and
   * late-output clusters; the registry only supplies the connection-lost
   * handler and the catalog / persistence observers a real holder needs.
   */
  makeBridge(
    def: AcpAgentDef,
    onConnectionLost: (bridge: AgentBridge, reason: string) => void,
    onCatalog?: (agentId: string, configOptions: unknown, shapeOnly?: boolean, modes?: SessionView['modes'], modesShapeOnly?: boolean) => void,
    onCommands?: (agentId: string, commands: NonNullable<SessionView['availableCommands']>) => void,
    onSessionsDirty?: () => void,
    onForkCapability?: (agentId: string, supported: boolean) => void,
    scope?: BridgeScope,
    onAuthMethods?: (agentId: string, methods: unknown[]) => void,
  ): AgentBridge
  /** The catalog cluster a new holder's observations are absorbed into. */
  readonly catalog: ModelCatalogService
  /** Absorb one agent's advertised login methods into the login cache. */
  noteAuthMethods?(agentId: string, methods: unknown[]): void
  /**
   * The login surface's observed state for one agent (memory-only; see
   * `AuthService`). Stamped onto every `AgentView` so the `agents/list`
   * snapshot restores a fresh page's strip without waiting for a flip.
   * Optional seam like `noteAuthMethods`: absent = views carry no state.
   */
  authStateOf?(agentId: string): 'authenticated' | 'unauthenticated' | undefined
  /**
   * The VERIFIED logout entry for one agent (see `AuthService.logoutViewOf`),
   * stamped onto every `AgentView` like the state above. Optional seam: absent
   * = views carry no logout entry and the panel renders none.
   */
  logoutOf?(def: AcpAgentDef): AgentLogoutView | undefined
  /** Rewrite `agents.json` after the session records changed. */
  persistAgents(): void
  /** The chat-session registry whose records a stop drops. */
  readonly registry: SessionRegistryService
  /** Tear down the turn streams a predicate matches (death / stop / shutdown). */
  disposeTurnStreamsOf(match: (controller: TurnStreamController) => boolean): void
  /** Clear the stall watchdog's scan timer (host shutdown only). */
  disarmStallTimer(): void
  /** Whether the on-demand advisor tool's per-session MCP server is active (forces chat/probe isolation). */
  advisorToolActive?(scope?: BridgeScope): boolean
  prepareAdvisorSession?(dshSessionId: string): Promise<unknown> | undefined
  /** Revoke all chat-interop caller tokens bound to `agentId`. */
  revokeInteropAgent?(agentId: string): void
  /** Revoke all chat-interop caller tokens (host shutdown). */
  revokeAllInterop?(): void
  /**
   * Persist the evidence behind a failure worth keeping (see `triggerForFailure`).
   *
   * Optional so a test double can omit it. MUST NOT throw: it runs inside the
   * process-death path, where an exception would escape into a child's `exit`
   * handler.
   */
  recordFailure?(input: { agentId: string; sessionIds?: readonly string[]; message: string; code?: string }): string | undefined
}

/** Routes host session ids to their owning bridge. */
export class BridgeRegistryService {
  /**
   * Process slots, keyed by `bridgeKey(agentId, scope)`. A non-per-session
   * agent folds every scope onto the bare agent id (exactly one entry, as
   * before); a per-session agent (A1) keeps one entry per chat / ephemeral /
   * probe scope, so `bridges.values()` stays the complete set and every
   * traversal keeps working unchanged.
   */
  readonly bridges = new Map<string, AgentBridge>()
  /** The scope each `bridges` entry was created for; keys are opaque and never parsed. */
  readonly bridgeScopes = new Map<string, BridgeScope>()
  /**
   * Agents whose `stopAgent` is on the stack, with an overlapping-stop counter.
   * `bridgeFor` refuses to mint a holder for them (see `stopAgent`): a message
   * arriving during the teardown's `await` must not spawn a child the snapshot
   * never saw, or that child would outlive the key sweep and leave a session
   * record no process can serve. A counter rather than a flag so two
   * overlapping stops cannot open the gate when the first one returns.
   */
  private readonly stoppingAgents = new Map<string, number>()
  /**
   * Child bridge → the startup error already written to the settings log. An
   * `error` child under a `ready` aggregate has no status-frame voice, so the
   * notice is its only surface; dedupe keeps repeated status publishes from
   * repeating the line.
   */
  private readonly noticedBridgeFailures = new WeakMap<AgentBridge, string>()

  constructor(private readonly host: BridgeRegistryHost) {}

  /**
   * The configured definition behind one id. Exposed so a caller that needs a
   * PROCESS decision before any bridge exists (the `/acp` session scope) reads
   * the same definition the registry routes with, instead of inferring the
   * binary from the id.
   */
  defOf(agentId: string): AcpAgentDef | undefined {
    return this.host.defOf(agentId)
  }

  /**
   * Resolve (or create) the bridge for one agent + scope. Creation is pure
   * bookkeeping: `ensureReady` stays lazy, so a lookup that never runs a turn
   * costs an object and nothing else.
   */
  bridgeFor(agentId: string, scope: BridgeScope): AgentBridge {
    const def = this.host.defOf(agentId)
    if (def === undefined) throw new AcpError('unknown_agent', `acp: agent "${agentId}" is not configured`)
    // A teardown owns this agent right now (see `stopAgent`): refuse even an
    // EXISTING holder — it is already in the stop snapshot and going down, so
    // handing it out would act on a dying process — and never mint a new one.
    if (this.stoppingAgents.has(agentId)) {
      throw this.stoppingError(agentId)
    }
    const scopeOptions = this.host.advisorToolActive?.(scope) === true ? { advisorTool: true } : undefined
    const key = bridgeKey(def, scope, scopeOptions)
    const effectiveScope: BridgeScope = shouldIsolateScope(def, scope, scopeOptions) ? scope : { kind: 'agent' }
    let bridge = this.bridges.get(key)
    if (bridge === undefined) {
      bridge = this.host.makeBridge(def, (b, reason) => {
        this.connectionLost(b, reason)
      }, (observedAgentId, configOptions, shapeOnly, modes, modesShapeOnly) => {
        if (shapeOnly) this.host.catalog.absorbCatalogShape(observedAgentId, configOptions)
        else this.host.catalog.absorbCatalog(observedAgentId, configOptions, undefined, modes, modesShapeOnly)
      }, (observedAgentId, commands) => {
        this.host.catalog.absorbCommands(observedAgentId, commands)
      }, () => {
        this.host.persistAgents()
      }, (observedAgentId, supported) => {
        this.host.catalog.noteForkCapability(observedAgentId, supported)
      }, effectiveScope, (observedAgentId, methods) => {
        this.host.noteAuthMethods?.(observedAgentId, methods)
      })
      this.bridges.set(key, bridge)
      this.bridgeScopes.set(key, effectiveScope)
    }
    return bridge
  }

  /** Every bridge currently serving one configured agent (one entry unless A1). */
  bridgesOf(agentId: string): AgentBridge[] {
    const result: AgentBridge[] = []
    for (const bridge of this.bridges.values()) {
      if (bridge.def?.id === agentId) result.push(bridge)
    }
    return result
  }

  /** The legacy single-slot lookup; non-per-session agents keep the exact old key. */
  bridge(agentId: string): AgentBridge {
    return this.bridgeFor(agentId, { kind: 'agent' })
  }

  /** Every session id this bridge owns right now (live + parked), for isolation checks. */
  sessionIdsOf(bridge: AgentBridge): Set<string> {
    const ids = new Set<string>()
    for (const session of bridge.sessionList) ids.add(session.sessionId)
    for (const session of bridge.releasedList) ids.add(session.sessionId)
    return ids
  }

  /**
   * The conversations that were DEPENDING on this process when it failed.
   *
   * Deliberately NOT `sessionIdsOf`: that one exists for isolation and cleanup,
   * so it also lists PARKED sessions (which no longer depend on the process) and
   * omits one mid-recovery (which does — `sessionIdsOf` only sees a session once
   * `session/load` put it back in `sessions`, and a create is only a pending
   * counter until `session/new` answers).
   *
   * For a failure report the question is "who was affected", so parked sessions
   * are excluded and in-flight recovery is included. A first create has no id
   * yet, so it contributes nothing.
   */
  affectedSessionIdsOf(bridge: AgentBridge): Set<string> {
    const ids = new Set<string>()
    for (const session of bridge.sessionList) ids.add(session.sessionId)
    for (const session of this.host.registry.sessions()) {
      if (session.agentId !== bridge.def.id) continue
      if (bridge.inflightResume(session.sessionId) !== undefined) ids.add(session.sessionId)
    }
    return ids
  }

  /** The key a bridge is registered under, for pruning by key. */
  keyOfBridge(bridge: AgentBridge): string | undefined {
    for (const [key, value] of this.bridges) {
      if (value === bridge) return key
    }
    return undefined
  }

  /**
   * Every session record any bridge currently holds (live + parked), for the
   * native-session ownership scan. The caller de-duplicates by `sessionId`
   * when combining this with the session registry's own list.
   */
  snapshotSessions(): LiveSession[] {
    const out: LiveSession[] = []
    for (const bridge of this.bridges.values()) out.push(...bridge.sessionList, ...bridge.releasedList)
    return out
  }

  /**
   * Drop parked records naming one agent-side session and prune the holders
   * they leave empty. Returns how many records were dropped. The shared
   * `{ kind: 'agent' }` slot is never pruned (see `pruneBridge`), so this can
   * only reclaim isolated holders.
   */
  dropReleasedFor(agentId: string, acpSessionId: string): number {
    let dropped = 0
    for (const bridge of this.bridgesOf(agentId)) {
      for (const session of bridge.releasedList) {
        if (session.acpSessionId !== acpSessionId) continue
        if (bridge.dropReleased(session.sessionId)) dropped += 1
      }
      const key = this.keyOfBridge(bridge)
      if (key !== undefined) this.pruneBridge(key)
    }
    return dropped
  }

  /** Whether a stop currently owns this agent (see `stopAgent`). */
  isStopping(agentId: string): boolean {
    return this.stoppingAgents.has(agentId)
  }

  /**
   * The bridge that OWNS a session right now: live, parked, or resuming. Never
   * throws and never creates, so a lookup for a session that is already gone
   * cannot resurrect a process. A stop does NOT change this answer: acquisition
   * entry points check {@link isStopping} themselves, while read and teardown
   * paths still need the holder they find here.
   */
  bridgeOwning(agentId: string, sessionId: string): AgentBridge | undefined {
    for (const bridge of this.bridges.values()) {
      if (bridge.def.id !== agentId) continue
      if (bridge.hasSession(sessionId) !== undefined) return bridge
      if (bridge.hasReleased(sessionId) !== undefined) return bridge
      // A resume is the third ownership state the comment above promises:
      // `doResumeSession` clears `released` before `session/load` and only
      // registers the session after its response, so for that whole request
      // the record is in neither map. Reporting it owner-less here would let
      // `getOrCreateDshSession` forget a healthy conversation mid-recovery.
      if (bridge.inflightResume(sessionId) !== undefined) return bridge
    }
    return undefined
  }

  // Cold boot parks records before advisor wiring; upgrade only parked shared holders.
  bridgeForSession(session: LiveSession): AgentBridge {
    const owning = this.bridgeOwning(session.agentId, session.sessionId)
    if (owning !== undefined && (owning.scope.kind !== 'agent' || lifecycleOf(session) !== 'parked'
      || owning.inflightResume(session.sessionId) !== undefined || session.dshSessionId === undefined)) return owning
    if (session.dshSessionId !== undefined) {
      const scope: BridgeScope = session.delegatedChild === true || localChildRegistry().has(session.dshSessionId)
        ? { kind: 'child', dshSessionId: session.dshSessionId }
        : { kind: 'chat', dshSessionId: session.dshSessionId }
      if (owning !== undefined && (scope.kind !== 'chat' || this.host.advisorToolActive?.(scope) !== true)) return owning
      const target = this.bridgeFor(session.agentId, scope)
      if (owning !== undefined && target !== owning) {
        owning.takeReleased(session.sessionId)
        target.parkReleased(session)
      }
      return target
    }
    throw new AcpError('unknown_session', `acp: no bridge owns session ${session.sessionId}`)
  }

  /**
   * Drop an isolated holder once nothing a later turn could resume is left in
   * it. A parked record keeps the holder alive; a non-A1 shared `{ kind: 'agent' }`
   * slot (`key === agentId`) is never dropped because it IS the agent's shared
   * process slot.
   */
  pruneBridge(key: string): void {
    const bridge = this.bridges.get(key)
    if (bridge === undefined) return
    if (key === bridge.def.id && !isSingleSessionProtocolAgent(bridge.def)) return
    if (!bridge.isDiscardable()) return
    this.bridges.delete(key)
    this.bridgeScopes.delete(key)
    // Dropping the last reference must take the child with it: `isDiscardable`
    // means this holder has no live / parked session and no work left, so
    // nothing can use the process again — leaving it running would orphan it
    // with no owner and no idle timer. `stop` is fire-and-forget here exactly
    // like every non-shutdown teardown (see `killChild`).
    if (bridge.state !== 'stopped') {
      void bridge.stop('agent-stopped').catch(() => { /* already gone */ })
    }
  }

  pruneProbeBridge(agentId: string): void {
    const def = this.host.defOf(agentId)
    if (def === undefined) this.pruneBridge(agentId)
    else this.pruneBridge(bridgeKey(def, { kind: 'probe' }, { advisorTool: this.host.advisorToolActive?.({ kind: 'probe' }) === true }))
    this.pruneBridge(`${agentId}\u0000probe`)
  }

  find(sessionId: string): { bridge: AgentBridge; session: LiveSession } {
    for (const bridge of this.bridges.values()) {
      const session = bridge.hasSession(sessionId)
      if (session !== undefined) return { bridge, session }
    }
    throw new AcpError('unknown_session', `acp: no live session ${sessionId}`)
  }

  tryLocate(sessionId: string): { bridge: AgentBridge; session: LiveSession } | undefined {
    try {
      return this.find(sessionId)
    } catch {
      return undefined
    }
  }

  /**
   * Locate a session for an interaction, resuming it first when it was
   * released by an agent crash ("send to recover"). Resuming spawns a fresh
   * process and runs `session/load`, so the first prompt after a crash pays
   * the restart cost once and the conversation continues.
   */
  async locateOrResume(sessionId: string): Promise<{ bridge: AgentBridge; session: LiveSession }> {
    for (const bridge of this.bridges.values()) {
      const session = bridge.hasSession(sessionId)
      if (session !== undefined) {
        // A holder that is already going down must not serve this interaction.
        if (this.stoppingAgents.has(bridge.def.id)) throw this.stoppingError(bridge.def.id)
        return { bridge, session }
      }
    }
    for (const bridge of this.bridges.values()) {
      const released = bridge.hasReleased(sessionId)
      if (released !== undefined) {
        // The row was kept by `stopAgent(keepReleased)`, but the process that
        // parked it is mid-teardown: lending it would resume into a doomed
        // connection. Refuse with the same gate as a fresh acquisition.
        if (released.dshSessionId !== undefined) await this.host.prepareAdvisorSession?.(released.dshSessionId)
        if (this.stoppingAgents.has(bridge.def.id)) throw this.stoppingError(bridge.def.id)
        if (lifecycleOf(released) !== 'parked') return this.locateOrResume(sessionId)
        const owner = this.bridgeForSession(released)
        owner.takeReleased(sessionId)
        const session = await owner.resumeSession(released)
        return { bridge: owner, session }
      }
      const inflight = bridge.inflightResume(sessionId)
      if (inflight !== undefined) {
        if (this.stoppingAgents.has(bridge.def.id)) throw this.stoppingError(bridge.def.id)
        return { bridge, session: await inflight }
      }
    }
    throw new AcpError('unknown_session', `acp: no live session ${sessionId}`)
  }

  /**
   * Bring a hidden advisor session live. After a host restart no in-memory
   * record exists yet, so rebuild the parked record from the durable binding
   * (same host-minted id, same agent-side ACP session id and cwd) and let
   * `locateOrResume` run `session/load` through the normal retry path.
   */
  async ensureAdvisorSessionLive(sessionId: string, restore?: AdvisorAcpSessionRestore): Promise<void> {
    let known = false
    for (const bridge of this.bridges.values()) {
      if (bridge.hasSession(sessionId) !== undefined || bridge.hasReleased(sessionId) !== undefined || bridge.inflightResume(sessionId) !== undefined) {
        known = true
        break
      }
    }
    if (!known) {
      if (restore === undefined) throw new AcpError('unknown_session', `acp: no live session ${sessionId}`)
      if (this.stoppingAgents.has(restore.agentId)) throw this.stoppingError(restore.agentId)
      const def = this.defOf(restore.agentId)
      if (def === undefined) throw new AcpError('unknown_agent', `acp: agent "${restore.agentId}" is not configured`)
      // A1 agents keep one session per process: a restored session starts a
      // fresh ephemeral holder, exactly like the original `startSession`.
      const scope: BridgeScope = restore.assistantScope === true
        ? { kind: 'assistant' }
        : isSingleSessionProtocolAgent(def)
          ? { kind: 'ephemeral', token: randomUUID() }
          : { kind: 'agent' }
      const bridge = this.bridgeFor(restore.agentId, scope)
      bridge.restoreHiddenSession({ sessionId, acpSessionId: restore.acpSessionId, cwd: restore.cwd })
    }
    await this.locateOrResume(sessionId)
  }

  /** The one refusal every acquisition path gives while a stop owns the agent. */
  private stoppingError(agentId: string): AcpError {
    return new AcpError('agent_stopping', `acp: agent "${agentId}" is stopping; send again once it has stopped`)
  }

  connectionLost(bridge: AgentBridge, reason: string): void {
    // A dead process cannot settle its prompt: the turn streams riding it end
    // here (their `runPrompt` promise also rejects into settle, but this also
    // covers a promise the connection teardown leaves pending).
    // Only THIS bridge's sessions: an A1 agent's other conversations ride their
    // own processes, and matching by `agentId` would abort turns that are still
    // running fine. `releaseAll` below is already per-bridge (`parkSessions`
    // walks this instance's own `sessions`).
    // Read the state FIRST: `releaseAll` below sets it to `stopped`.
    const wasReady = bridge.state === 'ready'
    const owned = this.sessionIdsOf(bridge)
    // For the REPORT, a narrower question than isolation: which conversations
    // were DEPENDING on this process. `sessionIdsOf` also counts parked sessions
    // (no longer depending on it) and misses one mid-recovery (which does).
    const affected = this.affectedSessionIdsOf(bridge)
    // Capture BEFORE `releaseAll`: it parks the sessions, which clears each one's
    // open tool calls and its activity stamp — the two facts that say what the
    // agent was doing when it died. A crash is one event with many victims, so
    // the report names every conversation this process served.
    //
    // A process that dies while still STARTING is a failed start, not a crash:
    // it never served a turn, and `noticeBridgeFailure` publishes (and records)
    // that failure once the error state lands. Recording it here as
    // `agent_crashed` would both mislabel a "program not installed" as a crash
    // and write one extra report per retry.
    if (wasReady) {
      this.host.recordFailure?.({
        agentId: bridge.def.id,
        ...(affected.size === 0 ? {} : { sessionIds: [...affected] }),
        message: reason,
        code: 'AGENT_CRASHED',
      })
    }
    this.host.disposeTurnStreamsOf(controller => owned.has(controller.session.sessionId))
    bridge.releaseAll(reason, 'died')
  }

  /**
   * One agent's status as every process serving it adds up. A1 gives an agent
   * several children (one per conversation, one per probe), so the browser
   * needs a single answer: any live child means `ready`; only when none is
   * live does `starting` / `error` surface; nothing at all means `stopped`.
   * The BASE view (the first child in the winning state) carries the identity
   * fields; `liveSessions` is the union across every child.
   */
  aggregateView(def: AcpAgentDef): AgentView {
    const bridges = this.bridgesOf(def.id)
    // The observed login state is per-AGENT (the login surface's map), not
    // per-process, so it stamps every aggregate shape here — including the
    // zero-holder pre-spawn view below, which otherwise reports no state
    // for an agent that WAS observed before its process was released.
    const authState = this.host.authStateOf?.(def.id)
    // Same per-AGENT rule for the logout entry: it answers from the login
    // surface's cache, so it must survive a released process too.
    const logout = this.host.logoutOf?.(def)
    if (bridges.length === 0) {
      // Field-for-field the pre-spawn shape a non-A1 agent has always
      // reported: "not started yet" must not become a different shape.
      const view = this.host.makeBridge(def, () => { /* pre-spawn */ }).view()
      return { ...view, ...(authState === undefined ? {} : { authState }), ...(logout === undefined ? {} : { logout }) }
    }
    const views = bridges.map(bridge => bridge.view())
    const state: AgentView['state'] =
      views.some(view => view.state === 'ready') ? 'ready'
        : views.some(view => view.state === 'starting') ? 'starting'
          : views.some(view => view.state === 'error') ? 'error'
            : 'stopped'
    const base = views.find(view => view.state === state) ?? views[0]
    const liveSessions = new Set<string>()
    let usageAvailable = false
    for (const view of views) {
      for (const sessionId of view.liveSessions) liveSessions.add(sessionId)
      if (view.usageAvailable === true) usageAvailable = true
    }
    // `stderrTail` rides along only when the AGGREGATE is `error`, and then
    // `base` is an error view — its tail is the right diagnostic. A ready
    // aggregate must never inherit a stale tail from a failed sibling.
    return {
      ...base,
      state,
      liveSessions: [...liveSessions],
      ...(usageAvailable ? { usageAvailable: true } : {}),
      ...(authState === undefined ? {} : { authState }),
      ...(logout === undefined ? {} : { logout }),
    }
  }

  /**
   * Broadcast ONE `agent/status` frame built from the aggregate of every
   * process serving the agent. For a non-A1 agent there is exactly one child,
   * so the frame is byte-for-byte the one the bridge used to publish itself:
   * same `state`, same `error` (when it carries one), same `agent` view.
   *
   * A pruned child is already gone from `bridgesOf` when its `stop` reports —
   * that is deliberate: a closing probe must not flash the whole agent
   * `stopped` while its conversations are still live.
   */
  publishAgentStatus(agentId: string): void {
    const def = this.host.defOf(agentId)
    if (def === undefined) return
    const view = this.aggregateView(def)
    const bridges = this.bridgesOf(agentId)
    // The error belongs to the child that produced the winning state; a
    // lingering error on a stopped sibling must not colour a ready agent. No
    // second fallback: a ready aggregate whose own children carry no error must
    // publish NO `error` field, never another child's stale text.
    const error = bridges.find(bridge => bridge.state === view.state && bridge.errorText !== undefined)?.errorText
    this.host.hub.broadcast({
      type: 'agent/status',
      agentId,
      state: view.state,
      ...(error === undefined ? {} : { error }),
      agent: view,
    })
  }

  agentViews(): AgentView[] {
    return [...this.host.defs()].map(def => this.aggregateView(def))
  }

  /**
   * One log line per distinct startup failure of one child. The aggregate
   * `agent/status` deliberately stays `ready` while ANY sibling serves, so a
   * failed child's error is invisible there; without this notice the user only
   * sees "one conversation does not work". Deduped per bridge instance + text:
   * `publishStatus` fires on every transition and must not spam the log.
   */
  noticeBridgeFailure(bridge: AgentBridge): void {
    const error = bridge.errorText
    if (bridge.state !== 'error' || error === undefined) return
    if (this.noticedBridgeFailures.get(bridge) === error) return
    this.noticedBridgeFailures.set(bridge, error)
    // The dedupe above is also the gate for the report: a failed start retries on
    // every message, so recording per attempt would fill the directory with the
    // same launch error. A start that never reached a session names no session.
    const owned = this.affectedSessionIdsOf(bridge)
    this.host.recordFailure?.({
      agentId: bridge.def.id,
      ...(owned.size === 0 ? {} : { sessionIds: [...owned] }),
      // `errorText` is what the UI shows, but when the child dies mid-handshake
      // that is only "ACP connection closed" — the line that actually names the
      // problem (`spawn ENOENT`, a non-zero exit) lives on the start attempt.
      message: this.startFailureMessage(bridge, error),
      code: 'START_FAILED',
    })
    this.host.hub.broadcast({
      type: 'agent/notice',
      agentId: bridge.def.id,
      level: 'error',
      text: `acp: agent "${bridge.def.id}" failed to start: ${error}`,
    })
  }

  /**
   * The most specific text a failed start can offer.
   *
   * The start attempt records why the PROCESS failed (a spawn error, an exit
   * code) separately from the error the UI finally shows, and only the first
   * one names a wrong command or a missing binary.
   */
  private startFailureMessage(bridge: AgentBridge, fallback: string): string {
    const attempt = bridge.startAttempt
    if (attempt?.spawnError !== undefined) {
      const code = attempt.spawnError.code === undefined ? '' : ` (${attempt.spawnError.code})`
      return `spawn error${code}: ${attempt.spawnError.message}`
    }
    if (attempt?.exit !== undefined) {
      return `agent process exited (code=${String(attempt.exit.code)}, signal=${String(attempt.exit.signal)}): ${fallback}`
    }
    return fallback
  }

  /**
   * Kill this agent's process and forget the records of the sessions it closes.
   *
   * `persist` (default) writes `agents.json` before returning. The rows of the
   * sessions this stop closes are removed and MUST be persisted as removed:
   * their agent-side sessions got `session/close`, so a row left behind would
   * resurrect a destroyed conversation on the next host restart. Save and
   * delete pass `false` because each performs its own strict registry write
   * immediately afterwards; a second best-effort write there would race the
   * definition it is about to replace.
   *
   * `keepReleased` (default) spares the parked rows: a stop sends
   * `session/close` only for the live ones, so a parked record's agent-side
   * session survives the stop and the row stays the conversation's only path
   * back to it. Delete passes `false` — it removes the agent itself.
   */
  async stopAgent(agentId: string, persist = true, keepReleased = true): Promise<void> {
    // Close the gate FIRST, synchronously and before the snapshot: from here
    // until this call returns, `bridgeFor` refuses to mint or hand out a holder
    // for this agent. Without it a message arriving during the `await` below
    // could spawn a child the snapshot never saw, and the key sweep would then
    // delete its holder — leaving an orphan process plus a live session record
    // that no bridge serves (the next prompt would fail on a dead
    // `acpSessionId`).
    this.stoppingAgents.set(agentId, (this.stoppingAgents.get(agentId) ?? 0) + 1)
    this.host.revokeInteropAgent?.(agentId)
    revokeAssistantMcpAgent(agentId)
    try {
      // A1 gives one agent several processes; collect every one of them first so
      // the teardown covers the whole set instead of the old single slot. The
      // KEY travels with each snapshot entry: only those keys may be swept
      // afterwards, never a key a later create re-registered.
      const entries: { key: string; bridge: AgentBridge }[] = []
      for (const [key, bridge] of this.bridges) {
        if (bridge.def?.id === agentId) entries.push({ key, bridge })
      }
      const bridges = entries.map(entry => entry.bridge)
      // The streams to kill are the sessions THIS agent owns — live, parked, or
      // still chat-keyed. Matching on `agentId` would tear down a stream that a
      // differently-scoped child of the same agent still serves.
      const owned = new Set<string>()
      for (const bridge of bridges) {
        for (const sessionId of this.sessionIdsOf(bridge)) owned.add(sessionId)
      }
      // Sessions mid-recovery are `live` in the registry but not yet in the
      // bridge's `sessions` map, so this stop cannot `session/close` them.
      // Their rows must survive or the conversation is lost (constraint 10);
      // delete still drops everything.
      const resuming = new Set<string>()
      if (keepReleased) {
        for (const session of this.host.registry.sessions()) {
          if (session.agentId !== agentId) continue
          if (bridges.some(bridge => bridge.inflightResume(session.sessionId) !== undefined)) {
            resuming.add(session.sessionId)
          }
        }
      }
      for (const sessionId of this.host.registry.dropSessionsOfAgent(agentId, keepReleased, resuming)) owned.add(sessionId)
      this.host.disposeTurnStreamsOf(controller => owned.has(controller.session.sessionId))
      if (persist) this.host.persistAgents()
      // One stop per process, all at once: the children are independent, so the
      // wall clock is the slowest single teardown rather than their sum.
      await Promise.allSettled(bridges.map(bridge => bridge.stop('agent-stopped')))
      // Delete exactly the snapshot keys. The identity check is defensive (the
      // gate already makes a mid-stop registration impossible): a key now
      // holding a DIFFERENT bridge is not ours to delete.
      for (const { key, bridge } of entries) {
        if (this.bridges.get(key) !== bridge) continue
        this.bridges.delete(key)
        this.bridgeScopes.delete(key)
      }
    } finally {
      const remaining = (this.stoppingAgents.get(agentId) ?? 1) - 1
      if (remaining <= 0) this.stoppingAgents.delete(agentId)
      else this.stoppingAgents.set(agentId, remaining)
    }
  }

  /**
   * ON-DEMAND idle release (the `acp_release` tool): park every releasable
   * process NOW instead of waiting out the idle timer. Eligibility is the
   * bridge's own idle rule (constraint 19) — it never interrupts work and
   * never parks a session the agent could not reload. The released holder
   * stays in the table as a stopped process slot (A1 session holders are
   * pruned when discardable), so the next message resumes through
   * `session/load` exactly like an idle release.
   */
  releaseIdle(agentId?: string): BridgeReleaseReport {
    const released: BridgeReleasedEntry[] = []
    const skipped: BridgeSkippedEntry[] = []
    // Snapshot first: releasing mutates the map (pruneBridge below).
    const entries: Array<{ key: string; bridge: AgentBridge }> = []
    for (const [key, bridge] of this.bridges) {
      if (bridge.state !== 'ready') continue
      if (agentId !== undefined && bridge.def?.id !== agentId) continue
      entries.push({ key, bridge })
    }
    for (const { key, bridge } of entries) {
      const blocker = bridge.idleReleaseBlocker()
      if (blocker !== undefined) {
        skipped.push({ agentId: bridge.def.id, reason: blocker })
        continue
      }
      const sessions = bridge.sessionList.length
      bridge.releaseAll(`released on request of the main agent (${String(sessions)} sessions)`, 'idle')
      released.push({ agentId: bridge.def.id, sessions })
      this.pruneBridge(key)
    }
    return { released, skipped }
  }

  /**
   * Park the agent process behind ONE conversation on the user's gesture (the
   * sidebar session menu's release action).
   *
   * Same eligibility rule as the idle timer and `acp_release` — a turn,
   * approval, command or start in flight refuses the whole gesture, and an
   * agent that cannot reload a parked session refuses too — but scoped to the
   * bridges THIS conversation occupies instead of every process of the agent.
   *
   * All-or-nothing: when the conversation's records live on several processes
   * (an agent switch), one busy process and one releasable one would otherwise
   * leave the conversation half parked. One reason, nothing torn down.
   *
   * A SHARED process parks its sibling conversations as well — the park is
   * process-wide (one child, one `releaseAll`) and they stay resumable through
   * `session/load` exactly as an idle release leaves them. The parked ids
   * travel back so the browser can update its session rows without waiting for
   * the `session/released` frames.
   */
  releaseChatSession(dshSessionId: string): ChatReleaseResult {
    const records = this.host.registry.sessionsOf(dshSessionId)
    if (records.length === 0) return { status: 'none' }
    const live = records.filter(session => lifecycleOf(session) !== 'parked')
    if (live.length === 0) return { status: 'none' }
    const entries = new Map<string, AgentBridge>()
    for (const session of live) {
      const bridge = this.bridgeOwning(session.agentId, session.sessionId)
      const key = bridge === undefined ? undefined : this.keyOfBridge(bridge)
      // A live record must have a holder. Anything else is a transition this
      // call cannot reason about; the conservative answer is `busy`, the same
      // one the archive release gives on its own failure path.
      if (bridge === undefined || key === undefined) return { status: 'busy' }
      entries.set(key, bridge)
    }
    for (const bridge of entries.values()) {
      // A process still starting (or already failed) has no `initResult` yet:
      // its `loadSession` support is unknown, not absent.
      if (this.stoppingAgents.has(bridge.def.id) || bridge.state !== 'ready') return { status: 'busy' }
      const blocker = bridge.idleReleaseBlocker()
      if (blocker === 'busy') return { status: 'busy' }
      if (blocker === 'no-resume') return { status: 'no-resume' }
    }
    // Every session this call is about to park loses its turn stream: a
    // continuation step arriving after the park must not resume a turn the
    // agent can no longer answer. This must cover the SIBLING conversations a
    // shared process also serves — they are parked by the same `releaseAll`,
    // and a controller left behind would keep reporting an active turn for a
    // process that no longer exists (the same sweep `connectionLost` does).
    const owned = new Set<string>()
    for (const bridge of entries.values()) {
      for (const session of bridge.sessionList) owned.add(session.sessionId)
    }
    this.host.disposeTurnStreamsOf(controller => owned.has(controller.session.sessionId))
    const sessions: string[] = []
    for (const [key, bridge] of entries) {
      for (const session of bridge.sessionList) {
        // A session mid-close is skipped by `parkSessions`; reporting its id
        // would make the browser mark a conversation released that is really
        // being destroyed.
        if (lifecycleOf(session) !== 'closed') sessions.push(session.sessionId)
      }
      bridge.releaseAll('released from the session menu', 'manual')
      this.pruneBridge(key)
    }
    return { status: 'released', sessions }
  }

  /**
   * Host shutdown: park every conversation, then make sure no agent child
   * outlives the host. Bridges run CONCURRENTLY against one bounded budget, so a
   * single wedged agent cannot spend every other bridge's slice too.
   *
   * `/acp`'s "stop this agent" gesture is `stopAgent` → `stop`, which is a
   * different promise: it closes the sessions on purpose. See
   * `AgentBridge.shutdown` for why host exit must not.
   */
  async shutdownAll(): Promise<void> {
    this.host.disarmStallTimer()
    this.host.revokeAllInterop?.()
    this.host.disposeTurnStreamsOf(() => true)
    // NOT cleared before the shutdown: `persistAgents` (called from
    // `parkSessions`) writes the parked records out of the session registry, and
    // that write is what keeps the conversations resumable across the restart.
    //
    // `allSettled`, not `all`: one bridge's failure must neither skip the
    // others nor reject a disposer that never asked for an answer. And NOT
    // cleared afterwards either: a late `persistAgents` would then write
    // `chatSessions: []` and erase exactly what the shutdown just saved. These
    // records are terminal — nothing reads them again after disposal.
    await Promise.allSettled([...this.bridges.values()].map(b => b.shutdown(SHUTDOWN_BUDGET_MS)))
  }
}
