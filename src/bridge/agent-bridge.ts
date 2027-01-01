import { spawn, type ChildProcess } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { Readable, Writable } from 'node:stream'
import {
  methods, ndJsonStream,
  type ClientConnection, type ContentBlock, type InitializeResponse, type McpServer,
  type SessionNotification, type SessionUpdate,
} from '@agentclientprotocol/sdk'
import {
  AcpError, ElicitationLedger, PermissionLedger, childEnv,
  isChildSessionUpdate,
  normalizePromptUsage,
  resolveSessionCwd, usableConfigOptions,
} from '../impl.ts'
import type { AcpProtocolPhase, AcpTurnUsage, EventHub } from '../impl.ts'
import {
  effectiveWriteTextFileEnabled,
  type AcpAgentDef, type AcpReleaseCause, type AgentView, type NativeSessionListPage,
  type PermissionTimeoutMode, type QuestionTimeoutMode, type SessionView,
} from '../protocol.ts'
import { perSessionLaunchArgs, perSessionLaunchEnv, type BridgeScope } from './identity.ts'
import { preparePhanthyLaunchEnv } from './phanthy-sidecar.ts'
import { prepareAgentPromptBlocks } from './doubao-image-input.ts'
import type { BridgeState, BridgeTuning, SessionWorkspaceResolver, StartAttempt } from './types.ts'
import { chatWorkspaceRoot, safeSpawnCwd } from './state-paths.ts'
import { sessionClosedEvent } from './session-events.ts'
import { disposeChild, ensureAgentExecutable, findExecutable, trackAgentChild, waitForChildExit, windowsShimLaunch } from './process.ts'
import type { AgentRequest } from './codebuddy-ask.ts'
import {
  activeDrain,
  drainOf,
  markNotice,
  openDrainGeneration,
  startDrain,
  touchDrain,
} from './turn-stream.ts'
import type { LiveSession } from './turn-stream.ts'
import {
  chunkTextOf,
  clearAmbientState,
  codebuddyMetaOf,
  isRetiredAmbientId,
  reviveAmbientId,
  silenceWindowsOf,
} from './turn-facts.ts'
import { assertLifecycle, beginTurnSlot, isSettling, lifecycleOf, markClosed, markParked, openTurnSlot, releasePromptSlot, settleTurnSlot } from './session-lifecycle.ts'
import {
  adoptSessionConfigOptions,
  applyLoadedSessionModes,
  buildAcpClient,
  buildAgentView,
  buildInitializeParams,
  buildRestoredHiddenSession,
  raceStartupTimeout,
  resetSessionForResume,
  openAcpSession,
  runForkSession,
  runProbeConfigOptions,
  type ProbeConfigOptionsRequest,
  validateForkTarget,
} from './bridge-session-ops.ts'
import { raceSessionAdminTimeout, runDeleteAgentSession, runListAgentSessions } from './session-admin-ops.ts'
import { ProbeConfigUpdateHub } from './probe-catalog-wait.ts'
import { applyDerivedSessionUpdate, snapshot } from './shape.ts'
import { mergeSessionMcpContext, prepareRootInteropMcp, resolveAssistantSessionMcp, resolveSessionMcp, toAcpMcpServers, type InteropMcpLiveTarget, type SessionMcpLiveContext } from './mcp.ts'
import type { InteropMcpBridgeSeam } from './interop-mcp-tokens.ts'
import { DEFAULT_TUNING } from './tuning.ts'
import { IdleReleaseService } from './idle-release.ts'
import { claimTurnSlot } from './turn-slot.ts'
import { authMethodViewsOf } from './auth-facts.ts'
import { PermissionHandler } from './permission-handler.ts'
import { claimAcpV2Agent, isAcpV2Agent, isDeclaredAcpV2Agent, markAcpV2Agent, unmarkAcpV2Agent } from './acp-v2-identity.ts'
import { runWithAcpV2Retry, runWithAcpV2SpawnNegotiation } from './acp-protocol-negotiation.ts'
import {
  KILL_ESCALATION_DELAY_MS,
  SESSION_ADMIN_TIMEOUT_MS,
  SESSION_CLOSE_TIMEOUT_MS,
  SHUTDOWN_BUDGET_MS,
  STALE_START_KILL_BUDGET_MS,
  STDERR_TAIL_LINES,
} from './agent-bridge-limits.ts'
export { SHUTDOWN_BUDGET_MS, TEST_EXIT_GRACE_MS } from './agent-bridge-limits.ts'

export class AgentBridge {
  state: BridgeState = 'stopped'
  initResult?: InitializeResponse
  lastError?: string
  stderrTail: string[] = []
  /** Facts about the LAST start attempt — see {@link StartAttempt}. */
  startAttempt?: StartAttempt
  /**
   * The child the current start attempt spawned.
   *
   * Held separately from {@link child} because `killChild` clears THAT one the
   * moment a start fails, and the exit facts of the child are exactly what a
   * failed connection test has to report (see `awaitStartChildExit`).
   */
  private startChild?: ChildProcess

  private child?: ChildProcess
  private conn?: ClientConnection
  /**
   * Teardown generation, bumped ONLY by a deliberate teardown (`stop` /
   * `shutdown` / `forceReset`), so a start that was already in flight can tell
   * that nobody owns its outcome any more: `spawnAndConnect` re-checks this
   * after each await and disposes the child it would otherwise have published
   * as `ready`. Without it, a teardown landing during `ensureAgentExecutable`
   * (a global npm install can take minutes) left a freshly spawned agent
   * running with no owner.
   *
   * `releaseAll` and `killChild` deliberately do NOT bump it: both are also the
   * failure path of a start's own handshake — a child dying during startup goes
   * `exit` → `connectionLost` → `releaseAll('died')` — and that start must
   * still publish `error` with its stderr tail rather than be mistaken for a
   * teardown (see `ensureReady`). It cannot leak a process either way: a crash
   * release only happens once the child exists, and `spawnAndConnect` has no
   * spawn point left after that.
   */
  private teardownEpoch = 0
  private starting?: Promise<void>
  private readonly sessions = new Map<string, LiveSession>()
  private readonly acpIndex = new Map<string, LiveSession>()
  private readonly probeCatalogUpdates = new ProbeConfigUpdateHub()
  /** Sessions whose process died but whose ACP id can be resumed via `session/load`. */
  private readonly released = new Map<string, LiveSession>()
  /** Inflight `session/load` resumes, shared so concurrent prompts don't double-resume. */
  private readonly resuming = new Map<string, Promise<LiveSession>>()
  readonly permissions = new PermissionLedger()
  readonly elicitations = new ElicitationLedger()
  private readonly startupTimeoutMs: number
  /**
   * The approval pipeline: the ONE route every `session/request_permission`
   * takes, its windows, and the structured-answer in-flight guard.
   */
  private readonly approvals: PermissionHandler
  private readonly cancelFallbackMs: number
  private readonly staleCancelRetryDelayMs: number
  private readonly staleCancelMaxRetries: number
  private readonly turnSettleMs: number
  /** How long a background drain's record still counts as live work for the idle clock. */
  private readonly ambientStaleMs: number
  /** How long an unfinished dispatch may stay silent and still count as live work. */
  private readonly backgroundDispatchSilenceMs: number
  /** How long an OPEN worker tool call may stay open before it is presumed wedged. */
  private readonly backgroundOpenToolCeilingMs: number
  /** The idle-release clock and the predicates it releases by. */
  private readonly idle: IdleReleaseService
  /** Throwaway catalog probes in flight — they hold no live session of their own. */
  private pendingProbes = 0
  /**
   * `session/prompt` requests still awaiting the agent's answer, keyed by the
   * session that owns them. A rollback can close the session the moment the
   * user aborts, which removes it from `sessions` — but the request is still on
   * air, and killing the child now would turn a user's STOP into a
   * connection-dropped ERROR. This map is the ownership proof `hasActiveWork`
   * needs once the session is gone — and the KEY is what lets the idle clock
   * tell a closed-and-abandoned request apart from a live one (see
   * `pendingPromptsOnServableSessions`).
   */
  private pendingPrompts = new Map<string, number>()
  /**
   * Host→agent session commands in flight (mode / config); not turns. Counted
   * PER SESSION: a command the wedged agent never answers must not pin the
   * bridge against reclaiming THAT session (it is exactly the state the
   * watchdog is recovering from), while another session's command still does.
   */
  private readonly pendingCommands = new Map<string, number>()
  /**
   * `session/new` requests in flight. The session does not exist in `sessions`
   * yet, so nothing else would tell a teardown (`releaseAll` / idle release)
   * that a caller is waiting on the child it is about to kill.
   */
  private pendingCreates = 0
  /**
   * `session/fork` requests in flight (the adopt path of a branched
   * conversation). Same teardown hazard as {@link pendingCreates}: until the
   * forked session is registered, nothing else would stop an idle release
   * from killing the child out from under the caller.
   */
  private pendingForks = 0
  /** cwd the CURRENT child was spawned with (undefined while there is no child). */
  private spawnCwd?: string
  /**
   * Workspace a chat session wants the agent PROCESS to run in (see
   * `ensureReady`). Some agents fix their whole workspace at process start —
   * cwd-derived project state, the environment block they show the model, the
   * files their tools may touch — so `session/new`'s cwd arrives too late for
   * them (observed on codebuddy: it logs `Workspace Path: <process cwd>` before
   * any ACP request is read). For those agents the spawn cwd is the only lever
   * there is.
   */
  private wantedSpawnCwd?: string

  constructor(
    readonly def: AcpAgentDef,
    private readonly hub: EventHub,
    private readonly transcriptMax: number,
    /** Called when the connection dies so the manager can settle outstanding prompts. */
    private readonly onConnectionLost: (bridge: AgentBridge, reason: string) => void,
    /**
     * Observes `configOptions` from any real session so the manager's model
     * catalog stays warm. `shapeOnly` marks a per-session answer (a
     * `session/set_config_option` response): only the option SHAPE belongs in
     * the agent-level catalog, never its `currentValue` — see
     * {@link BridgeManager.absorbCatalogShape}. `modes` is the session's ACP
     * mode list (`session/new` / `load` / `fork`), which some agents publish
     * instead of a `mode` config option (Doubao CLI).
     */
    private readonly onCatalog?: (agentId: string, configOptions: unknown, shapeOnly?: boolean, modes?: SessionView['modes'], modesShapeOnly?: boolean) => void,
    /** Observes `availableCommands` from any real session so the agent's slash menu survives its sessions. */
    private readonly onCommands?: (agentId: string, commands: NonNullable<SessionView['availableCommands']>) => void,
    tuning?: BridgeTuning,
    /**
     * Resolved per turn: the host entry may wire the workspace reader after
     * this bridge was built.
     */
    private readonly sessionWorkspace?: () => SessionWorkspaceResolver | undefined,
    /**
     * Told whenever the SESSION RECORDS change shape (a release parks them, a
     * resume revives them): the manager persists `chatSessions` through it, so
     * a parked conversation stays resumable across a host restart (see
     * `BridgeManager.loadPersistedChatSessions`).
     */
    private readonly onSessionsDirty?: () => void,
    /**
     * Told whenever a fresh `initialize` reports the agent's
     * `sessionCapabilities.fork` bit — the LAST KNOWN fork capability the
     * manager persists and serves to the browser (the bridge's own
     * `initResult` dies with the process; the manager's copy survives it).
     */
    private readonly onForkCapability?: (agentId: string, supported: boolean) => void,
    /**
     * Told whenever a fresh `initialize` reports the agent's advertised
     * `authMethods` — the login surface's cache source. Like the fork bit,
     * the bridge's own `initResult` copy dies with the process, so the
     * manager keeps the last seen list and serves it to the login panel.
     */
    private readonly onAuthMethods?: (agentId: string, methods: unknown[]) => void,
    /**
     * When present, a status transition is broadcast by the MANAGER from the
     * AGGREGATE of every process serving the agent (A1 has several) instead of
     * this child speaking for all of them. Absent on every legacy construction
     * point, which keeps their frame byte-for-byte as it was.
     */
    private readonly onStatus?: (bridge: AgentBridge) => void,
    /**
     * Every `session/update` of a live session, BEFORE the transcript cursor
     * guard: the manager's session-level bookkeeping for detached workers and
     * background drains. It must see frames no turn controller observes any
     * more (a worker reporting after the turn that dispatched it closed).
     */
    private readonly onSessionBackgroundUpdate?: (session: LiveSession, update: SessionUpdate) => void,
    /**
     * Every `session/update` of a live session — AFTER the session-level drain
     * record was refreshed. The manager collects an IDLE drain's prose here so
     * it can wake the chat with it (see `LiveSession.backgroundReport`). Kept
     * separate from {@link onSessionBackgroundUpdate} on purpose: that one runs
     * BEFORE the drain record exists, and this one needs THIS frame's record.
     */
    private readonly onSessionDrainText?: (session: LiveSession, update: SessionUpdate) => void,
    /**
     * Terminalize every unfinished detached-worker record when a SESSION goes
     * away (close / release / force reset / process death). A closed TURN is
     * deliberately not one of these: its worker may still be running.
     */
    private readonly onSessionBackgroundTeardown?: (session: LiveSession, status: 'cancelled' | 'unknown') => void,
    /**
     * Observational subagent dispatch bookkeeping, parallel to
     * {@link onSessionBackgroundUpdate} and routed by the manager to
     * registered adapters (`agy`, `opencode`, …).
     */
    private readonly onSessionFactDispatch?: (session: LiveSession, update: SessionUpdate) => void,
    /** Live `dsh-skills` switch, read per request (see `mcpServersForSession`); absent → off. */
    private readonly skillsMcpEnabled?: () => boolean | SessionMcpLiveContext,
    /** Process isolation scope this bridge owns (`{ kind: 'agent' }` by default). */
    readonly scope: BridgeScope = { kind: 'agent' },
    /** Scoped chat-interop HTTP server + token lifecycle (optional; root chats only). */
    private readonly interopMcp?: InteropMcpBridgeSeam,
    /**
     * Told whenever a fresh `initialize` reports the agent's native session
     * management bits (`sessionCapabilities.list` / `.delete`). Same
     * last-known rule as {@link onForkCapability}: the manager persists them
     * so the settings page can decide while the process is down.
     */
    private readonly onSessionCapabilities?: (agentId: string, caps: { list: boolean; delete: boolean }) => void,
  ) {
    const merged = { ...DEFAULT_TUNING, ...tuning }
    this.startupTimeoutMs = merged.startupTimeoutMs
    this.cancelFallbackMs = merged.cancelFallbackMs
    this.staleCancelRetryDelayMs = merged.staleCancelRetryDelayMs
    this.staleCancelMaxRetries = merged.staleCancelMaxRetries
    this.turnSettleMs = merged.turnSettleMs
    this.ambientStaleMs = merged.ambientStaleMs
    const silenceWindows = silenceWindowsOf(merged)
    this.backgroundDispatchSilenceMs = silenceWindows.silenceMs
    this.backgroundOpenToolCeilingMs = silenceWindows.openToolCeilingMs
    this.approvals = new PermissionHandler({
      sessionForAcp: acpSessionId => this.acpIndex.get(acpSessionId),
      sessionById: sessionId => this.sessions.get(sessionId),
      touch: () => { this.touch() },
      agentRequest: () => this.agentRequest(),
    }, def, hub, this.permissions, {
      permissionTimeoutMs: merged.permissionTimeoutMs,
      elicitationTimeoutMs: merged.elicitationTimeoutMs,
      questionTimeoutMode: merged.questionTimeoutMode,
      permissionTimeoutMode: merged.permissionTimeoutMode,
    })
    this.idle = new IdleReleaseService({
      agentId: def.id,
      state: () => this.state,
      sessions: () => this.sessions,
      released: () => this.released,
      supportsLoad: () => this.supportsSessionLoad(),
      work: () => ({
        pendingProbes: this.pendingProbes,
        pendingCreates: this.pendingCreates,
        pendingForks: this.pendingForks,
        resuming: this.resuming.size,
        starting: this.starting !== undefined,
        pendingPrompts: this.pendingPrompts,
        pendingCommands: this.pendingCommands,
        permissionSessionIds: this.permissions.sessionIds().map(entry => entry.sessionId),
        elicitationSessionIds: this.elicitations.sessionIds().map(entry => entry.sessionId),
      }),
      release: reason => this.releaseAll(reason, 'idle'),
    }, {
      defaultIdleTimeoutMs: merged.idleTimeoutMs,
      probeIdleTimeoutMs: merged.probeIdleTimeoutMs,
      ambientStaleMs: merged.ambientStaleMs,
      dispatchSilenceMs: silenceWindows.silenceMs,
      openToolCeilingMs: silenceWindows.openToolCeilingMs,
    }, () => def.idleTimeoutMs)
  }

  /**
   * Adopt a rewritten approval deadline or mode (the settings page's write).
   * Only the window and the mode live here; every other tuning value is
   * fixed at construction, because a live bridge cannot meaningfully adopt a
   * new startup or cancel window mid-flight.
   *
   * Deliberately does NOT re-arm anything: an ask that already holds a timer
   * keeps the window it was started with, and the next ask reads the new value.
   * Re-arming would move the goalposts under a human who is already deciding.
   */
  applyApprovalDeadlines(patch: { permissionTimeoutMs?: number; elicitationTimeoutMs?: number; mode?: PermissionTimeoutMode; questionTimeoutMode?: QuestionTimeoutMode }): void {
    this.approvals.applyDeadlines(patch)
  }

  /** Whether a structured answer for this ask is on its way to the agent. */
  isAnswering(requestId: string): boolean {
    return this.approvals.isAnswering(requestId)
  }

  /**
   * Adopt a rewritten host-default idle window (the settings page's write),
   * and pick up an in-place edit of this agent's own `idleTimeoutMs` (the
   * definition is shared, so `agent/clear-idle-timeout` lands here too).
   *
   * An agent that names its own `idleTimeoutMs` keeps it (that promise is
   * about the agent, not about the deployment), and a probe-only child keeps
   * the short probe window.
   *
   * The timer is re-armed whenever the chat window actually moved, so the new
   * window governs from NOW: an already armed timer still holds the old
   * window, so a shortened window would not take effect until the old one
   * elapsed.
   */
  applyIdleRelease(defaultIdleTimeoutMs: number): void {
    this.idle.applyDefault(defaultIdleTimeoutMs)
  }

  /** The idle-release window this agent honors for its CHAT process (see `IdleReleaseService.idleTimeoutMs`). */
  private get idleTimeoutMs(): number {
    return this.idle.idleTimeoutMs
  }

  /**
   * Restart the idle-release clock. Every observable activity calls this, so a
   * bridge is only ever released after a FULL quiet window — never while it is
   * being used.
   */
  private touch(): void {
    this.idle.touch()
  }

  /** Cancel the armed idle window (teardown, or a re-arm about to happen). */
  private clearIdleTimer(): void {
    this.idle.clear()
  }

  /**
   * Claim this bridge's single prompt slot for one turn (see
   * `claimTurnSlot`): a predecessor the agent has not finished yet is waited
   * for, bounded by the settle window.
   */
  async claimTurn(session: LiveSession): Promise<{ ok: true } | { ok: false; reason: 'busy' | 'unsettled' }> {
    return claimTurnSlot(session, this.turnSettleMs)
  }

  /**
   * Mark the agent-side turn as in flight — claim the agent prompt slot and
   * open the settle gate — and hand back the settler its stream owner must
   * call once the agent is actually done with it.
   *
   * The caller must have advanced {@link LiveSession.turnSeq} to this turn's
   * generation first: the slot carries that generation, which is what lets a
   * superseded settler leave a newer turn's slot alone.
   *
   * @param session - the session whose turn is starting.
   * @returns the settler (idempotent; also used by connection loss).
   */
  beginTurn(session: LiveSession): () => void {
    const slot = beginTurnSlot(session)
    if (session.plan !== undefined && session.plan.every(e => e.status === 'completed')) {
      session.plan = undefined
      this.hub.broadcast({ type: 'session/meta', sessionId: session.sessionId, session: snapshot(session) })
    }
    this.touch()
    return () => {
      // Identity- and generation-guarded: only THIS turn's settler may release
      // the slot. A superseded turn's late settler must not clear the slot a
      // NEWER turn has already claimed.
      settleTurnSlot(session, slot)
      // The turn is over: a fresh window starts here rather than at the prompt
      // that may have started a long time ago.
      this.touch()
    }
  }

  /**
   * Open a session's settle gate without owning its turn stream: the turn's
   * stream is gone (a resume, a release) but the next prompt still waits on
   * this promise, and nothing is left that could ever resolve it. The prompt
   * slot itself goes with it: whatever held it is gone too.
   */
  private openSettleGate(session: LiveSession, turnSeq: number = session.turnSeq): void {
    openTurnSlot(session, turnSeq)
  }

  view(): AgentView {
    return buildAgentView(this.def, this.state, this.stderrTail, this.initResult, this.sessions.values(), this.idle.idleTimeoutMs)
  }
  quotaStatus(): Promise<unknown> | undefined { return this.state === 'ready' && this.conn !== undefined && (this.initResult?.agentCapabilities as Record<string, unknown> | undefined)?.quota !== undefined ? this.conn.agent.request('quota/status' as never, {}) : undefined }

  /**
   * The last startup / connection error. The manager folds it into the
   * aggregated status frame (see `BridgeRegistryService.publishAgentStatus`); the
   * bridge itself only puts it on its own frame when it has no manager.
   */
  get errorText(): string | undefined {
    return this.lastError
  }

  /** Work a teardown would interrupt (see `IdleReleaseService.hasActiveWork`). */

  /**
   * Active work on this bridge EXCEPT `session`'s own (see
   * `IdleReleaseService.hasOtherActiveWork`): what a restart-carrying reclaim
   * would destroy.
   */
  hasOtherActiveWork(session: LiveSession): boolean {
    return this.idle.hasOtherActiveWork(session)
  }


  /** Nothing is left here that a later turn could resume (see `IdleReleaseService.isDiscardable`). */
  isDiscardable(): boolean {
    return this.idle.isDiscardable()
  }

  /** A turn is in flight on any of this bridge's sessions (see `IdleReleaseService.hasActiveTurn`). */
  hasActiveTurn(): boolean {
    return this.idle.hasActiveTurn()
  }

  /** The idle timer's own eligibility, plus the reason an on-demand release must skip. */
  idleReleaseBlocker(): 'busy' | 'no-resume' | undefined {
    return this.idle.blocker()
  }

  /** Whether the agent advertises `session/load`, i.e. a parked session can come back. */
  supportsSessionLoad(): boolean {
    return this.initResult?.agentCapabilities?.loadSession === true
  }

  /**
   * Archive release is the same park as an idle release, but it may fire while
   * the conversation is quiet even if OTHER conversations on this process are
   * live (see `IdleReleaseService.canReleaseForArchive`).
   */
  canReleaseForArchive(): boolean {
    return this.idle.canReleaseForArchive()
  }

  /**
   * Memoized spawn + `initialize`; failures reset so the next call can retry.
   *
   * @param spawnCwd - the workspace the caller needs the PROCESS to run in; a
   *   chat session passes its DSH session workspace. A ready child cannot be
   *   moved (its cwd is fixed at spawn), so a quiet bridge — nothing above to
   *   lose — is restarted in the wanted workspace instead of inheriting the
   *   directory some probe happened to spawn it in. A busy bridge keeps the
   *   child it has: `session/new` still tells the agent where that session
   *   lives, and killing a live conversation to move a process never is worth
   *   it.
   */
  ensureReady(spawnCwd?: string): Promise<void> {
    if (spawnCwd !== undefined) {
      this.wantedSpawnCwd = spawnCwd
      if (this.state === 'ready' && this.conn !== undefined && this.spawnCwd !== spawnCwd && this.idle.isQuiet()) {
        const reason = `agent "${this.def.id}" restarts in ${spawnCwd} (the workspace of the session using it)`
        this.hub.broadcast({ type: 'agent/notice', agentId: this.def.id, level: 'info', text: `acp: ${reason}` })
        this.releaseAll(reason, 'workspace')
      }
    }
    if (this.state === 'ready' && this.conn !== undefined) return Promise.resolve()
    if (this.starting !== undefined) return this.starting
    const epoch = this.teardownEpoch
    this.state = 'starting'
    this.publishStatus()
    const started = this.spawnAndNegotiate(epoch)
      .then(() => {
        // A teardown landed while the handshake was in flight: it owns the
        // bridge now, and `spawnAndConnect` has already disposed whatever it
        // spawned. Publishing `ready` here would paint a live status back over
        // the stopped bridge. `state` catches the one teardown that does NOT
        // bump the epoch — a crash release (`releaseAll`): without it, a
        // handshake that resolved just as the child died would paint `ready`
        // over the `stopped` that the crash left behind.
        if (this.teardownEpoch !== epoch || this.state !== 'starting') return
        this.state = 'ready'
        this.lastError = undefined
        this.publishStatus()
        // Start the idle clock only from a READY process: `starting` may take
        // the whole startup budget and must not race the release.
        this.touch()
      })
      .catch((error: unknown) => {
        // Same guard: a start nobody owns any more must not publish its
        // outcome. A start's OWN failure — `withStartupTimeout`, or the child
        // dying mid-handshake (which runs through `releaseAll`) — still reaches
        // the lines below and publishes `error` with its stderr tail; neither
        // of those paths bumps the epoch.
        if (this.teardownEpoch !== epoch) {
          // Publish nothing, but keep the caller's error contract: every
          // interrupted start has always surfaced as `agent_unreachable`.
          throw new AcpError('agent_unreachable', `acp: agent "${this.def.id}" failed to start: ${error instanceof Error ? error.message : String(error)}`)
        }
        this.state = 'error'
        this.lastError = error instanceof Error ? error.message : String(error)
        this.clearIdleTimer()
        this.killChild()
        this.publishStatus()
        throw new AcpError('agent_unreachable', `acp: agent "${this.def.id}" failed to start: ${this.lastError}`)
      })
      .finally(() => {
        // Only clear a slot that is still OURS: a teardown may have cleared it
        // (and a fresh `ensureReady` may already hold it).
        if (this.starting === started) this.starting = undefined
      })
    this.starting = started
    return started
  }

  /** Drop the current connection/process so the next start can use another ACP version. */
  private resetConnectionForProtocolSwitch(): void {
    this.conn?.close()
    this.conn = undefined
    this.killChild()
    this.initResult = undefined
    this.state = 'stopped'
    this.clearIdleTimer()
  }

  /** Wiring callbacks for the ACP v2 negotiation helpers. */
  private protocolCtx(spawnCwd?: string) {
    return {
      owner: this,
      isV2: () => isAcpV2Agent(this.def),
      declaredV2: () => isDeclaredAcpV2Agent(this.def),
      mark: () => { markAcpV2Agent(this.def, this) },
      claim: () => { claimAcpV2Agent(this.def, this) },
      unmark: () => unmarkAcpV2Agent(this.def, this),
      canSwitch: () => this.sessions.size === 0,
      reset: () => this.resetConnectionForProtocolSwitch(),
      restart: () => this.ensureReady(spawnCwd),
    }
  }

  private spawnAndNegotiate(epoch: number): Promise<void> {
    return runWithAcpV2SpawnNegotiation({
      ...this.protocolCtx(),
      setStarting: () => { this.state = 'starting' },
      initProtocolVersion: () => this.initResult?.protocolVersion,
    }, epoch, () => this.spawnAndConnect(epoch))
  }

  private withAcpV2Retry<T>(work: () => Promise<T>, spawnCwd?: string, phase?: AcpProtocolPhase): Promise<T> {
    return runWithAcpV2Retry({ ...this.protocolCtx(spawnCwd), phase }, work)
  }

  /**
   * @param epoch - `teardownEpoch` captured when this start claimed the bridge.
   *   Every await below is a window in which a teardown can land; a stale start
   *   owns nothing and must leave no process behind (see `teardownEpoch`).
   */
  private async spawnAndConnect(epoch: number): Promise<void> {
    this.stderrTail = []
    // The attempt record starts here and is filled in as the start progresses;
    // a failure reads it back to name the cause (see `StartAttempt`).
    const attempt: StartAttempt = {
      command: this.def.command,
      // Flipped by the install step itself, not by the definition: see
      // `StartAttempt.installTried`.
      installTried: false,
      spawned: false,
      timedOut: false,
    }
    this.startAttempt = attempt
    // Resolve (and, with npmPackage, auto-install) the executable before the
    // spawn; the resolved absolute path also pins the lookup to the host PATH
    // plus the well-known extra dirs, not the child env the agent may override.
    const { command } = await ensureAgentExecutable(
      this.def,
      undefined,
      line => this.noteStderr(line),
      () => { attempt.installTried = true },
    )
    // Re-resolved (not taken from the answer above) because the install may have
    // JUST made the program resolvable: this is exactly the question "did the
    // host find a program to launch", which is what tells "not installed"
    // apart from "the launch command is wrong".
    attempt.executablePath = findExecutable(this.def.command)
    // A teardown landed while the executable was being resolved — a global
    // install can hold this await for minutes. Nothing has been spawned yet, so
    // there is nothing to reap; just refuse to create the process.
    if (this.teardownEpoch !== epoch) return
    const cwd = safeSpawnCwd(this.def, this.wantedSpawnCwd)
    this.spawnCwd = cwd
    const launch = windowsShimLaunch(command, perSessionLaunchArgs(this.def.args ?? [], this.def))
    // Phanthy Code is only authorized through PhanthyWork's sidecar proxy;
    // resolve (and, if needed, start) that proxy before spawning. Every other
    // agent gets its env back untouched, and the await opens a teardown window
    // like the executable resolution above; the cancellation probe stops the
    // sidecar wait as soon as this attempt is torn down.
    const childEnvironment = await preparePhanthyLaunchEnv(
      this.def,
      perSessionLaunchEnv(childEnv(process.env, this.def.env ?? {}), this.def),
      { log: line => this.noteStderr(line), isCancelled: () => this.teardownEpoch !== epoch },
    )
    if (this.teardownEpoch !== epoch) return
    let child: ChildProcess
    try {
      child = spawn(launch.command, launch.args, {
        cwd,
        env: childEnvironment,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        shell: false,
        // A console child of a GUI host (the desktop app) would otherwise pop a
        // console window on every spawn.
        windowsHide: true,
        ...(launch.verbatim ? { windowsVerbatimArguments: true } : {}),
      })
    } catch (error) {
      // `spawn` rejects an unusable option set SYNCHRONOUSLY (an invalid `env`
      // value, a bad option type). Record that like the async `error` event
      // below, or the verdict would blame the install / PATH for a launch the
      // host refused to attempt at all.
      attempt.spawnError = {
        code: (error as NodeJS.ErrnoException).code,
        message: error instanceof Error ? error.message : String(error),
      }
      throw error
    }
    this.child = child
    this.startChild = child
    attempt.spawned = true
    trackAgentChild(child)
    child.on('error', (error) => {
      // The FACT is recorded before the identity guard: this attempt's own
      // record is not shared with a replacement child, and a start that was
      // already torn down still has to report WHY it failed. Only the teardown
      // below needs the guard — a stale event must not kill a fresh process.
      attempt.spawnError = { code: (error as NodeJS.ErrnoException).code, message: error.message }
      // Identity guard: a stale event from a PREVIOUS child must not tear down
      // a connection that replaced it (an `exit` can land after the respawn
      // already started and would otherwise kill the fresh process).
      if (this.child !== child) return
      this.noteStderr(`spawn error: ${error.message}`)
      // A spawn error while STARTING is a failed START, not a crash: the process
      // never ran a turn. `ensureReady`'s catch publishes that failure (and its
      // `agent_unreachable` error) itself, so routing it through
      // `connectionLost` here would both mislabel it and make a retried start
      // write one report per attempt.
      if (this.state === 'ready') this.onConnectionLost(this, `spawn error: ${error.message}`)
    })
    child.on('exit', (code, signal) => {
      // Before the guard, for the same reason as the spawn error above: a child
      // that dies during the handshake closes its stdio FIRST, so the pending
      // `initialize` is already rejected (and `killChild` has already cleared
      // `this.child`) by the time this lands — the guard would swallow the one
      // fact that names a wrong launch command.
      attempt.exit = { code, signal }
      if (this.child !== child) return // stale event from a replaced child
      this.noteStderr(`[process exited code=${String(code)} signal=${String(signal)}]`)
      if (this.state === 'ready' || this.state === 'starting') {
        this.onConnectionLost(this, `agent process exited (code=${String(code)}, signal=${String(signal)})`)
      }
    })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      for (const line of chunk.split('\n')) this.noteStderr(line)
    })
    if (child.stdin === null || child.stdout === null) {
      throw new Error('agent child dropped piped stdio')
    }
    const stream = ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    )
    const writeTextFile = effectiveWriteTextFileEnabled(this.def)
    const app = buildAcpClient({
      def: this.def,
      hub: this.hub,
      elicitations: this.elicitations,
      allowHiddenElicitations: this.scope.kind === 'assistant',
      acpIndex: this.acpIndex,
      elicitationTimeoutMs: () => this.approvals.elicitationWindowMs,
      onSessionUpdate: params => { this.handleSessionUpdate(params) },
      onPermissionRequest: (acpSessionId, toolCall, options, signal) => this.approvals.handle(acpSessionId, toolCall, options, signal),
      onAcpV2Fact: (acpSessionId, update) => { const live = this.acpIndex.get(acpSessionId); if (live !== undefined && lifecycleOf(live) !== 'closed') this.onSessionFactDispatch?.(live, update as SessionUpdate) },
      touch: () => { this.touch() },
      sessionWorkspace: this.sessionWorkspace,
    }, writeTextFile)
    const conn = app.connect(stream)
    this.conn = conn
    void conn.closed.then(() => {
      if (this.conn === conn && (this.state === 'ready')) {
        this.onConnectionLost(this, 'ACP connection closed')
      }
    })
    const init = await this.withStartupTimeout(
      conn.agent.request(methods.agent.initialize, buildInitializeParams(this.def, writeTextFile)),
      'initialize',
      attempt,
    )
    // The second — and widest — window: `initialize` waits up to the startup
    // budget, and a shutdown / stop during it already dropped the connection and
    // killed the child we spawned. That child is OURS even though the bridge no
    // longer points at it, so dispose it with the awaitable kill instead of
    // leaving a process nobody can reach.
    if (this.teardownEpoch !== epoch) {
      // Only when it is still the CURRENT connection: a newer one belongs to a
      // fresh start and must not be closed from here.
      if (this.conn === conn) {
        this.conn = undefined
        conn.close()
      }
      if (this.child === child) {
        this.child = undefined
        this.spawnCwd = undefined
      }
      await disposeChild(child, STALE_START_KILL_BUDGET_MS)
      return
    }
    this.initResult = init
    // The fork capability is agent knowledge that must outlive the process:
    // report it so the manager can persist a LAST KNOWN copy and serve the
    // browser's branch button after a release (`initResult` itself dies here).
    this.onForkCapability?.(this.def.id, this.initResult?.agentCapabilities?.sessionCapabilities?.fork != null)
    // Native session management is the same kind of last-known fact: the
    // process that answered may be released long before the settings page
    // asks, and the page must not spawn one just to read a capability bit.
    this.onSessionCapabilities?.(this.def.id, {
      list: this.initResult?.agentCapabilities?.sessionCapabilities?.list != null,
      delete: this.initResult?.agentCapabilities?.sessionCapabilities?.delete != null,
    })
    // Same rule for the advertised login methods: report the raw list so the
    // manager's cache survives this process and the panel can offer the login
    // gesture without spawning anything.
    const advertised = (this.initResult as { authMethods?: unknown } | undefined)?.authMethods
    if (Array.isArray(advertised)) this.onAuthMethods?.(this.def.id, advertised)
  }

  /**
   * This bridge's advertised login methods from its live `initialize`, or
   * `undefined` when the process has not answered yet. The login surface
   * reads the cache; a cold read spawns through the probe scope instead.
   */
  authMethods(): import('../protocol.ts').AgentAuthMethodView[] | undefined {
    const advertised = (this.initResult as { authMethods?: unknown } | undefined)?.authMethods
    if (!Array.isArray(advertised)) return undefined
    // The def goes along for the release classification (`region`): the
    // program name is the only evidence the login panel can group by.
    return authMethodViewsOf(advertised, this.def)
  }

  /**
   * Call the agent's `authenticate` for one agent-kind method. The login
   * service owns the classification rules (terminal methods never reach
   * here, api-key-class methods never get a button); this is the wire call
   * only — method id, nothing else. Credentials never pass through here.
   */
  async authenticate(methodId: string): Promise<void> {
    await this.ensureReady()
    const conn = this.conn
    if (conn === undefined) throw new AcpError('agent_unreachable', 'acp: connection is not open')
    await conn.agent.request(methods.agent.authenticate, { methodId })
  }

  /**
   * Whether this connection's `initialize` declared the ACP logout
   * capability (`agentCapabilities.auth.logout`), or `undefined` while the
   * process has not answered yet. The login service keeps the last answer so
   * the panel can offer the gesture after a release.
   */
  logoutSupported(): boolean | undefined {
    if (this.initResult === undefined) return undefined
    return this.initResult.agentCapabilities?.auth?.logout != null
  }

  /** Call the agent's ACP `logout` (empty request, empty answer). Wire call only. */
  async logout(): Promise<void> {
    await this.ensureReady()
    const conn = this.conn
    if (conn === undefined) throw new AcpError('agent_unreachable', 'acp: connection is not open')
    await conn.agent.request(methods.agent.logout, {})
  }

  /**
   * Bound one agent-startup request (`initialize`, `session/new`,
   * `session/load`). The SDK's `cancellationSignal` is cooperative — a wedged
   * agent never answers `$/cancel_request` either — so the only real timeout
   * is a race, and the losing call tears the child down: a process that stops
   * answering protocol requests is dead for every session it owns.
   */
  private withStartupTimeout<T>(request: Promise<T>, what: string, attempt?: StartAttempt): Promise<T> {
    return raceStartupTimeout(request, what, this.startupTimeoutMs, this.def.id, this.stderrTail, () => { this.killChild() }, attempt)
  }

  /**
   * Wait — briefly — for the current start's child to report its `exit`, so a
   * failure verdict can name the code the process died with.
   *
   * WHY a bounded WAIT instead of a read: a child that dies during the ACP
   * handshake closes its stdio FIRST. The SDK therefore rejects the pending
   * `initialize` (reporting "ACP connection closed") before Node delivers
   * `exit`, and the start's own teardown clears the child in that same window.
   * Reading the record at the rejection would miss the exit code — the single
   * most useful fact about a launch command that is wrong.
   *
   * Never rejects, and never outlasts its budget: a process that is gone
   * reports promptly, and a wedged one must not delay the verdict.
   */
  async awaitStartChildExit(budgetMs: number): Promise<void> {
    // Only a start that actually reached `spawn` has a child whose exit is
    // worth waiting for; a start that died while resolving (a failed install)
    // must not sit on the previous child for the whole grace window.
    if (this.startAttempt?.spawned !== true) return
    const child = this.startChild
    if (child === undefined) return
    if (child.exitCode !== null || child.signalCode !== null) return
    await waitForChildExit(child, budgetMs)
  }

  private applyDerived(session: LiveSession, update: SessionUpdate): void { applyDerivedSessionUpdate(session, this.def?.id, update, this.onCatalog, this.onCommands) }

  private noteStderr(line: string): void {
    if (line === '') return
    // Stderr is what a misbehaving agent says about itself: keep the whole line
    // (a stack trace or an activation error is exactly the line that gets cut).
    this.stderrTail.push(line)
    if (this.stderrTail.length > STDERR_TAIL_LINES) this.stderrTail.splice(0, this.stderrTail.length - STDERR_TAIL_LINES)
  }

  private publishStatus(): void {
    // A1: one child's transition must not speak for the whole agent — hand it
    // to the manager, which folds every child into one frame. With a single
    // child that frame is the identical one this method used to send.
    if (this.onStatus !== undefined) {
      this.onStatus(this)
      return
    }
    this.hub.broadcast({ type: 'agent/status', agentId: this.def.id, state: this.state, ...(this.lastError === undefined ? {} : { error: this.lastError }), agent: this.view() })
  }

  /**
   * @param cwd - the ACP session's cwd (validated against the agent's roots).
   * @param extraRoots - roots trusted for THIS session only (a chat session's
   *   DSH workspace; see `resolveSessionCwd`).
   * @param spawnCwd - where the agent PROCESS should run; see `ensureReady`.
   */
  async createSession(
    cwd: string | undefined,
    extraRoots: readonly string[] = [],
    spawnCwd?: string,
    sessionMeta?: { dshSessionId?: string; delegatedChild?: boolean; hidden?: boolean; alignSpawnCwd?: boolean },
  ): Promise<LiveSession> {
    // Readiness (and its possible restart into `spawnCwd`, see `ensureReady`)
    // comes FIRST: `isQuiet` must not count THIS call's in-flight `session/new`
    // against that move, or a fresh conversation could never bring a quiet
    // process into its workspace. The counter is bumped in the same microtask
    // that resumes here, so no idle-release timer can slip into the gap.
    await this.ensureReady(spawnCwd)
    // Counted while the request is in flight: until `sessions.set` runs, the
    // session is invisible to every teardown predicate, and a release that
    // killed the child here would strand this promise on a dead connection.
    this.pendingCreates += 1
    try {
      return await this.withAcpV2Retry(() => openAcpSession({
        def: this.def,
        scope: this.scope,
        conn: () => this.conn,
        initResult: this.initResult,
        interopMcp: this.interopMcp,
        transcriptMax: this.transcriptMax,
        withStartupTimeout: (request, what) => this.withStartupTimeout(request, what),
        mcpServersForSession: interop => this.mcpServersForSession(interop),
        onCatalog: this.onCatalog,
        registerLiveSession: session => { this.registerLiveSession(session) },
      }, cwd, extraRoots, sessionMeta), spawnCwd)
    } finally {
      this.pendingCreates -= 1
      this.touch()
    }
  }

  /** Every session-creating request sends this ONE list, read at request time (AGENTS.md rule 32; assistant scope keeps only `dsh-assistant`). */
  private mcpServersForSession(interop?: InteropMcpLiveTarget): McpServer[] {
    return toAcpMcpServers(this.scope.kind === 'assistant' ? resolveAssistantSessionMcp(this.def, interop) : resolveSessionMcp(this.def, mergeSessionMcpContext(this.skillsMcpEnabled?.(), interop)))
  }

  private registerLiveSession(session: LiveSession): void {
    this.sessions.set(session.sessionId, session)
    this.acpIndex.set(session.acpSessionId, session)
    // First real session on this bridge: from here the process lives by the
    // agent's own residency rules, not the probe window it was born under.
    // Any armed timer computed its delay from the old window — drop it so the
    // touch below re-arms with the effective one.
    this.clearIdleTimer()
    this.idle.noteHostedSession()
    this.hub.broadcast({ type: 'session/created', sessionId: session.sessionId, session: snapshot(session) })
    this.touch()
  }


  /**
   * Spawn a throwaway ACP session purely to read its `configOptions` (the
   * model catalog probe). Deliberately bypasses the live-session bookkeeping
   * so probe sessions never surface in the browser session list.
   *
   * THE PROBE SENDS THE AGENT'S OWN MCP LIST, not an empty one (AGENTS.md rule
   * 32): measured against codebuddy, servers handed to `session/new` land in
   * the agent PROCESS's dynamic MCP scope, so an empty list would evict the
   * MCP servers of live sessions on the same connection.
   */
  async probeConfigOptions(model?: string, options?: ProbeConfigOptionsRequest): Promise<unknown[]> {
    // A probe is the reason an agent process can be resident with NOTHING else
    // going on: it opens a session it deliberately never registers, so the
    // probe itself is the only thing keeping it from being idle-released.
    this.pendingProbes += 1
    try {
      return await this.withAcpV2Retry(() => runProbeConfigOptions({
        def: this.def,
        conn: () => this.conn,
        ensureReady: () => this.ensureReady(),
        withStartupTimeout: (request, what) => this.withStartupTimeout(request, what),
        mcpServersForSession: () => this.mcpServersForSession(),
        probeConfigUpdates: this.probeCatalogUpdates,
      }, model, options), undefined, 'probe')
    } finally {
      this.pendingProbes -= 1
      this.touch()
    }
  }

  /**
   * Run one native-session-management call under the probe guard.
   *
   * `pendingProbes` is bumped BEFORE `ensureReady()` (same reason as
   * `probeConfigOptions`): between readiness and the request there is no
   * session and no counter, so an idle release could otherwise kill the child
   * under the call. The caller (the session admin service) owns
   * `releaseProbe` in its own `finally`.
   */
  private async runSessionAdmin<T>(work: () => Promise<T>): Promise<T> {
    this.pendingProbes += 1
    try {
      return await this.withAcpV2Retry(work, undefined, 'admin')
    } finally {
      this.pendingProbes -= 1
      this.touch()
    }
  }

  /** List the agent's OWN saved sessions through the probe-safe wire path. */
  listAgentSessions(input: { cwd?: string; cursor?: string }): Promise<NativeSessionListPage> {
    return this.runSessionAdmin(() => runListAgentSessions(this, () => this.conn, input))
  }

  /** Delete one agent-side session through the same probe-safe wire path. */
  deleteAgentSession(sessionId: string): Promise<void> {
    return this.runSessionAdmin(() => runDeleteAgentSession(this, () => this.conn, sessionId))
  }

  /** Native session management timeout: gives up waiting, never kills the connection. */
  withSessionAdminTimeout<T>(request: Promise<T>, what: string): Promise<T> {
    return raceSessionAdminTimeout(request, what, SESSION_ADMIN_TIMEOUT_MS, this.def.id)
  }

  /**
   * Fork one live session through the agent's own `session/fork` (the
   * UNSTABLE fourth session-creation point). The child runs in the parent's
   * cwd and sends the SAME `mcpServers` list as `session/new` / `session/load`
   * (AGENTS.md rule 32). Counted in {@link pendingForks} while in flight so an
   * idle release cannot kill the child out from under the caller.
   */
  async forkSession(parent: LiveSession, dshSessionId: string): Promise<LiveSession> {
    const { conn, resolved } = validateForkTarget(this.def, this.scope, this.initResult, this.conn, parent.cwd)
    this.pendingForks += 1
    try {
      return await runForkSession({
        def: this.def,
        transcriptMax: this.transcriptMax,
        conn,
        withStartupTimeout: (request, what) => this.withStartupTimeout(request, what),
        mcpServersForSession: () => this.mcpServersForSession(),
        hasAcpSession: acpSessionId => this.acpIndex.has(acpSessionId),
        registerLiveSession: (session, configOptions) => {
          // The fork answer's config options are the AGENT-LEVEL surface too (the
          // same feed `session/new` provides): absorb them so the composer chips
          // of the fresh conversation render without a probe.
          if (this.onCatalog !== undefined && (usableConfigOptions(configOptions) || session.modes !== undefined)) {
            this.onCatalog(this.def.id, configOptions, undefined, session.modes, true)
          }
          this.registerLiveSession(session)
        },
      }, parent, dshSessionId, resolved)
    } finally {
      this.pendingForks -= 1
      this.touch()
    }
  }

  /**
   * Fire one prompt turn. Returns after the agent settles the turn; the caller
   * (manager) keeps the UI informed through broadcast events, so the RPC that
   * started the turn can answer `accepted` immediately.
   *
   * A `cancelled` stop on a turn the user never cancelled is the stale-cancel
   * swallow (the agent is still cleaning up the PREVIOUS cancel and answers
   * the new prompt from it — observed on codebuddy, which drops the message
   * without generating a turn). The same prompt is resent after
   * {@link BridgeTuning.staleCancelRetryDelayMs}, out-waiting the cleanup
   * window, bounded by {@link BridgeTuning.staleCancelMaxRetries}; a genuinely
   * requested cancel (`cancelRequestedAtTurn` still names this generation)
   * returns as-is — checked BOTH before the delay and after it, so a second
   * stop click inside the retry window does not resend the prompt the user
   * just stopped.
   *
   * `turnGen` is the {@link LiveSession.turnSeq} this prompt was sent for. A
   * stale-cancel resend is only allowed while that generation still owns the
   * session: once a successor turn began (the cancel fallback finalized this
   * one and the user moved on), resending would race a second `session/prompt`
   * into the successor's turn. The late answer is returned as-is instead.
   *
   * The RESPONSE's `_meta` travels with the stop reason: it is the only place
   * an agent says whether the prompt actually queued a conversation turn (see
   * `CodebuddyMeta.conversationRequestId`), which decides whether an instant
   * answer was the turn ending or a fold into a background drain.
   */
  async runPrompt(session: LiveSession, prompt: string | ContentBlock[], turnId: string, turnGen: number): Promise<{ stopReason: string; meta?: Record<string, unknown>; usage?: AcpTurnUsage }> {
    const conn = this.conn
    if (conn === undefined || lifecycleOf(session) !== 'live') throw new AcpError('session_closed', 'acp: session is closed')
    this.touch()

    const blocks = await prepareAgentPromptBlocks(this, prompt)
    if (this.conn !== conn || lifecycleOf(session) !== 'live') throw new AcpError('session_closed', 'acp: session is closed')
    if (session.turnSeq !== turnGen || session.cancelRequestedAtTurn === session.turnSeq) return { stopReason: 'cancelled' }

    for (let attempt = 0; ; attempt += 1) {
      const promptSessionId = session.sessionId
      this.pendingPrompts.set(promptSessionId, (this.pendingPrompts.get(promptSessionId) ?? 0) + 1)
      // The response is activity too: the idle window must start at the turn's
      // END, not at the prompt that may have started a long time ago.
      const result = await conn.agent.request(methods.agent.session.prompt, {
        sessionId: session.acpSessionId,
        prompt: blocks,
      }).finally(() => {
        // Decrement on the response OR the failure: a killed connection must
        // not leave this bridge permanently "busy" and unprunable.
        const remaining = (this.pendingPrompts.get(promptSessionId) ?? 1) - 1
        if (remaining > 0) this.pendingPrompts.set(promptSessionId, remaining)
        else this.pendingPrompts.delete(promptSessionId)
        this.touch()
      })
      const answered = () => {
        const usage = normalizePromptUsage(result.usage)
        return {
          stopReason: result.stopReason,
          ...(result._meta !== undefined && result._meta !== null ? { meta: result._meta } : {}),
          ...(usage !== undefined ? { usage } : {}),
        }
      }
      if (result.stopReason !== 'cancelled' || session.cancelRequestedAtTurn === session.turnSeq) {
        return answered()
      }
      // The turn this answer belongs to no longer owns the session (a cancel
      // fallback finalized it and a successor began): resending would fire a
      // second `session/prompt` into the successor's turn.
      if (session.turnSeq !== turnGen) return answered()
      if (attempt >= this.staleCancelMaxRetries) return answered()
      await new Promise(resolve => setTimeout(resolve, this.staleCancelRetryDelayMs))
      if (lifecycleOf(session) === 'closed' || this.conn !== conn) throw new AcpError('session_closed', 'acp: session is closed')
      // Re-check after the delay: the successor may have started while waiting.
      if (session.turnSeq !== turnGen) return answered()
      // ...and a SECOND stop during the delay names this same generation. The
      // user already said stop, so the stale-cancel answer is not a swallow to
      // out-wait anymore: resending would make the agent run the prompt the
      // user just stopped (the double-click case). Return as-is.
      if (session.cancelRequestedAtTurn === session.turnSeq) return answered()
      this.touch()
    }
  }

  async cancel(session: LiveSession): Promise<void> {
    if (this.conn === undefined) return
    this.touch()
    // Name the generation this cancel belongs to, so `runPrompt` can tell a
    // real cancel apart from a stale one and the fallback timer can tell its
    // own turn apart from a later one.
    session.cancelRequestedAtTurn = session.turnSeq
    await this.conn.agent.notify(methods.agent.session.cancel, { sessionId: session.acpSessionId }).catch(() => { /* best effort */ })
    // The ACP spec's counterpart to the notification we just sent: a client that
    // cancels MUST answer every pending `session/request_permission` with
    // `cancelled`. Leaving them open would hold the agent's tool call blocked on
    // an answer that can no longer arrive — the turn is over, the human's
    // decision is "stop". OmniTerm does the same from `AcpClient::cancel`
    // (`PermissionManager::cancel_all`).
    this.settlePermissions(session)
    this.armCancelFallback(session)
  }

  /**
   * An agent that ignores the `session/cancel` notification must not wedge the
   * session in `running` forever (every later prompt would fail with
   * `turn_in_flight`), nor leave the adapter turn's settle gate hanging (every
   * later prompt would fail with `unsettled`). Force-finalize the turn after
   * the grace period; the real `session/prompt` response may still arrive
   * later and is folded in by the manager as usual.
   *
   * The timer is generation-guarded: it belongs to the turn `cancel` was
   * called for. If that turn already ended and a LATER turn is on air (the
   * agent settled late, the user moved on), firing would murder the innocent
   * successor — so a moved-on {@link LiveSession.turnSeq} disarms it.
   */
  private armCancelFallback(session: LiveSession): void {
    if (this.cancelFallbackMs <= 0) return
    const turnGen = session.turnSeq
    const timer = setTimeout(() => {
      this.finalizeTurn(
        session,
        turnGen,
        `agent "${this.def.id}" did not respond to the cancel request within ${String(Math.round(this.cancelFallbackMs / 1000))}s; the turn was force-finalized`,
      )
    }, this.cancelFallbackMs)
    timer.unref?.()
  }

  /**
   * Force the local end of one turn whose agent never acknowledged it: clear
   * `running`, open the settle gate, and end the turn. Shared by the cancel
   * fallback and the stall watchdog.
   *
   * A live controller owns the turn's streaming face — its segment queue, its
   * ambient clocks and its `turn/end` id. Ending the turn behind its back
   * would leave the driver step parked on an open queue, and the controller's
   * own timers would later broadcast a SECOND `turn/end` for a turn already
   * closed. So when the session still points at a current controller, the
   * force goes THROUGH it (`forceFinalize`), which runs the same closing work
   * as a normal settle exactly once. Only a turn with no live controller (an
   * `/acp`-RPC turn, or one already retired) falls back to the local broadcast
   * with `turnId: ''` — there is no stream whose id could be named.
   *
   * Generation-guarded: a turn that already ended — or that a later turn
   * superseded — is not this call's to finalize. Returns whether it acted; a
   * `false` means the caller was late and must leave the session alone.
   */
  finalizeTurn(session: LiveSession, turnGen: number, message: string): boolean {
    if (lifecycleOf(session) === 'closed' || session.turnSeq !== turnGen) return false
    const controller = session.turnController
    if (controller !== undefined && !controller.stale) {
      controller.forceFinalize({ kind: 'error', message })
      return true
    }
    // Nothing is in flight anymore (the turn settled on its own): nothing to
    // finalize. A still-pending settle gate counts as in flight even though
    // the stream is gone — that gate is what the next prompt waits on.
    if (!session.running && !isSettling(session)) return false
    session.running = false
    this.openSettleGate(session, turnGen)
    this.hub.broadcast({
      type: 'turn/end',
      sessionId: session.sessionId,
      turnId: '',
      error: message,
    })
    return true
  }

  /**
   * Bring a released session back on a fresh agent process via
   * `session/load` ("send to recover"). Concurrent callers share one inflight
   * resume. The agent replays its history as fresh `session/update`s while
   * the load request is still in flight, so the session re-registers with the
   * update router and broadcasts `session/reset` BEFORE the request goes out;
   * on failure the record is parked back into the released map so a later
   * prompt can retry.
   */
  resumeSession(session: LiveSession): Promise<LiveSession> {
    const inflight = this.resuming.get(session.sessionId)
    if (inflight !== undefined) return inflight
    // An inflight resume also counts as work (see `releaseIfIdle`).
    this.touch()
    const attempt = (session.resumeAttempt ?? 0) + 1
    session.resumeAttempt = attempt
    const promise = this.doResumeSession(session, attempt).finally(() => {
      this.resuming.delete(session.sessionId)
    })
    this.resuming.set(session.sessionId, promise)
    return promise
  }

  private async doResumeSession(session: LiveSession, attempt: number): Promise<LiveSession> {
    const epoch = this.teardownEpoch
    let issuedTokenHash: string | undefined
    try {
      // The cwd was validated when the session was created, but allowed roots
      // may have narrowed since; re-check before handing the path back. A chat
      // session's cwd is its DSH workspace (never in the agent's own roots), so
      // that root has to be re-trusted here too — otherwise a crash would park
      // the session in `released` forever with `cwd_denied`. The same workspace
      // is what the resumed process must RUN in, or an agent that reads its
      // workspace from its own cwd would come back in the plugin's sandbox.
      const workspaceRoot = chatWorkspaceRoot(this.sessionWorkspace?.(), session.dshSessionId)
      // ...but the host projection is not always this conversation's directory:
      // a delegated child works in its own `cwd` while the projection reports the
      // PARENT's workspace, and agents can key their whole project scope on the
      // directory the PROCESS started in — resuming them elsewhere silently opens
      // an EMPTY agent-side session that still answers "success".
      const processCwd = session.delegatedChild === true || session.alignSpawnCwd === true ? session.cwd : workspaceRoot
      await this.ensureReady(processCwd)
      // The CONNECTION first: a teardown that landed during the start leaves no
      // `initResult` either, and reporting that as `resume_unsupported` would
      // blame the agent for a capability it may well have. "The bridge is not
      // up" is the honest answer.
      if (this.conn === undefined) throw new AcpError('agent_unreachable', 'acp: connection is not open')
      // The capability comes from the FRESH initialize: after a crash the
      // bridge restarts the process, so check the (new) initResult here. A v1
      // compatibility shim (ACP v2-only agents) omits agentCapabilities
      // entirely; let the load attempt speak so a v2-only rejection can drive
      // protocol auto-negotiation below.
      if (this.initResult?.agentCapabilities !== undefined && this.initResult.agentCapabilities.loadSession !== true) {
        throw new AcpError('resume_unsupported', `acp: agent "${this.def.id}" does not advertise the loadSession capability; start a new session`)
      }
      // Trust what creation trusted (own cwd / DSH workspace), not just the
      // current host projection: narrowed roots must not deny an existing cwd.
      const trustedRoots = [workspaceRoot, processCwd].filter((root): root is string => root !== undefined && root !== '')
      const resolved = resolveSessionCwd(this.def, session.cwd, p => realpathSync(p), trustedRoots)
      resetSessionForResume(session, resolved, this.transcriptMax)
      this.openSettleGate(session)
      // Route replay updates into the fresh transcript while the load request
      // is in flight, and let the browser drop its blocks/watermark first.
      this.acpIndex.set(session.acpSessionId, session)
      this.hub.broadcast({ type: 'session/reset', sessionId: session.sessionId, session: snapshot(session) })
      // The whole replay lands before the response (ACP): flag the window so
      // replayed dispatches read as history, not new work. Cleared on failure
      // too — a parked session must not carry a stuck window into its retry.
      const prepared = await prepareRootInteropMcp(
        this.def, this.scope, this.initResult, this.interopMcp, session.dshSessionId, session.delegatedChild,
      )
      issuedTokenHash = prepared.issuedTokenHash
      session.loadingHistory = true
      const result = await this.withAcpV2Retry(async () => {
        const live = this.conn
        if (live === undefined) throw new AcpError('agent_unreachable', 'acp: connection is not open')
        return await this.withStartupTimeout(
          live.agent.request(methods.agent.session.load, { sessionId: session.acpSessionId, cwd: resolved, mcpServers: this.mcpServersForSession(prepared.target) }),
          'session/load',
        )
      }, processCwd, 'session-load').finally(() => { session.loadingHistory = false })
      // A teardown or a newer attempt may have taken over while the load was in
      // flight: registering now would strand the record on a swept bridge.
      if (this.teardownEpoch !== epoch || session.resumeAttempt !== attempt) {
        throw new AcpError('agent_stopping', `acp: the resume of session "${session.sessionId}" was abandoned; send again once it is settled`)
      }
      applyLoadedSessionModes(session, result.modes, result.configOptions)
      if (usableConfigOptions(result.configOptions)) adoptSessionConfigOptions(session, result.configOptions)
      // The load answer is the agent-level surface too; a modes-only agent
      // (Doubao) publishes its permission list here and nowhere else.
      if (this.onCatalog !== undefined && (usableConfigOptions(result.configOptions) || session.modes !== undefined)) {
        this.onCatalog(this.def.id, result.configOptions, undefined, session.modes, true)
      }
      this.sessions.set(session.sessionId, session)
      this.released.delete(session.sessionId)
      assertLifecycle(session, this.released)
      // Same flip as `createSession`: a registered session makes this a chat
      // process; re-arm the idle clock on the agent's own window.
      this.clearIdleTimer()
      this.idle.noteHostedSession()
      this.touch()
      // Republish so configOptions/modes observed on load reach the browser.
      this.hub.broadcast({ type: 'session/meta', sessionId: session.sessionId, session: snapshot(session) })
      this.onSessionsDirty?.()
      return session
    } catch (error) {
      if (issuedTokenHash !== undefined) this.interopMcp?.revokeTokenHash(issuedTokenHash)
      // Only the CURRENT attempt may park/clear (a newer resume owns the record).
      if (session.resumeAttempt === attempt) {
        this.acpIndex.delete(session.acpSessionId)
        this.sessions.delete(session.sessionId)
        const releasedAt = Date.now()
        markParked(session, this.released, { cause: 'resume-failed', reason: 'resume failed', at: releasedAt })
        this.hub.broadcast({ type: 'session/released', sessionId: session.sessionId, session: snapshot(session), reason: 'resume failed', cause: 'resume-failed', releasedAt })
        this.onSessionsDirty?.()
      }
      throw error
    }
  }

  /**
   * Release all live sessions (process died or went idle): keep them resumable,
   * settle permissions, drop the connection.
   *
   * Deliberately does NOT bump `teardownEpoch`: a child's death during startup
   * runs through `connectionLost` into this method, and that start must still
   * publish `error` with its stderr tail — the settings card expands on exactly
   * that pair (see `view` / `teardownEpoch`).
   */
  releaseAll(reason: string, cause: AcpReleaseCause): void {
    this.clearIdleTimer()
    this.parkSessions(reason, cause)
    this.conn?.close()
    this.conn = undefined
    this.killChild()
    this.state = 'stopped'
    this.initResult = undefined
    this.publishStatus()
  }

  /**
   * Park every live session as RELEASED — resumable through `session/load`,
   * never destroyed — and persist the records.
   *
   * This is the local half shared by `releaseAll` (crash / idle / workspace) and
   * `shutdown` (host exit): those paths differ only in what happens to the child
   * afterwards. A session whose lifecycle is `closed` is skipped — its record
   * belongs to `closeSession`, and parking it would let a resume resurrect a
   * conversation that is being destroyed (constraint 10).
   *
   * Returns how many sessions were parked, so a shutdown with nothing to park
   * does not rewrite the state file (a second `shutdownAll` must not erase the
   * records the first one persisted).
   */
  private parkSessions(reason: string, cause: AcpReleaseCause): number {
    let parked = 0
    const releasedAt = Date.now()
    for (const session of [...this.sessions.values()]) {
      // A session already being closed is `closeSession`'s to delete. Parking
      // it would mark it resumable, and `doResumeSession` marks the record live
      // again — an idle release resurrecting a closed session.
      if (lifecycleOf(session) === 'closed') continue
      if (cause === 'idle' && session.hidden === true && !this.supportsSessionLoad()) {
        // Hidden advisor sessions are disposable and cannot be resumed without
        // session/load: an idle release must close them, not park them forever.
        void this.closeSession(session, 'closed').catch(() => undefined)
        continue
      }
      // The process that owed the turn is gone, so no worker is still running:
      // every still-open dispatch becomes `unknown` before the turn/end below.
      this.onSessionBackgroundTeardown?.(session, 'unknown')
      if (session.running) {
        session.running = false
        this.hub.broadcast({ type: 'turn/end', sessionId: session.sessionId, turnId: '', error: reason })
      }
      // The process that owed the turn is gone: leaving its settle gate closed
      // would make the next prompt wait for an answer that can no longer come.
      this.openSettleGate(session)
      // No call from the dead process can still be running: drop the tool set
      // so a resumed turn starts on the plain window. A background drain died
      // with it, and a stale ambient would misclassify the NEXT prompt.
      session.activeToolCalls.clear()
      clearAmbientState(session)
      markParked(session, this.released, { cause, reason, at: releasedAt })
      if (session.dshSessionId !== undefined) this.interopMcp?.revokeSession(session.dshSessionId)
      this.settlePermissions(session)
      this.hub.broadcast({ type: 'session/released', sessionId: session.sessionId, session: snapshot(session), reason, cause, releasedAt })
      parked += 1
    }
    this.sessions.clear()
    this.acpIndex.clear()
    // The parked records are what keeps them resumable after a host restart —
    // persist now, while their transcripts (the `hasHistory` evidence) are
    // still the ones they were parked with.
    if (parked > 0) this.onSessionsDirty?.()
    return parked
  }

  /** Detach one released session record for a resume attempt. */
  takeReleased(sessionId: string): LiveSession | undefined {
    // Detached, not destroyed: lifecycle stays 'parked' until the resume marks it live.
    const session = this.released.get(sessionId)
    if (session === undefined) return undefined
    this.released.delete(sessionId)
    return session
  }

  /** Drop a released session record for good (the session was closed, not merely stopped). */
  dropReleased(sessionId: string): boolean {
    // The record is discarded; its lifecycle stays 'parked' for any reader that still holds it.
    return this.released.delete(sessionId)
  }

  /**
   * Register a session record restored from disk as already parked: a host
   * restart killed every process, so it comes back exactly as `releaseAll`
   * would have left it — resumable via `session/load`, never live.
   */
  parkReleased(session: LiveSession): void {
    markParked(session, this.released)
  }

  /**
   * Re-create a hidden advisor session parked by a previous host process so
   * `resumeSession` can bring it back through `session/load`. The host-minted
   * session id and the agent-side ACP session id are both durable facts; the
   * restored record starts parked and carries the same cwd/spawn alignment
   * the original create used.
   */
  restoreHiddenSession(input: { sessionId: string; acpSessionId: string; cwd: string }): LiveSession {
    const existing = this.sessions.get(input.sessionId) ?? this.released.get(input.sessionId)
    if (existing !== undefined) return existing
    const session = buildRestoredHiddenSession({ ...input, agentId: this.def.id, transcriptMax: this.transcriptMax })
    markParked(session, this.released)
    return session
  }

  get releasedList(): LiveSession[] {
    return [...this.released.values()]
  }

  hasReleased(sessionId: string): LiveSession | undefined {
    return this.released.get(sessionId)
  }

  inflightResume(sessionId: string): Promise<LiveSession> | undefined {
    return this.resuming.get(sessionId)
  }

  /** Run one host→agent command as work, so an idle teardown cannot cut it. */
  private async runCommand<T>(session: LiveSession, request: () => Promise<T>): Promise<T> {
    this.pendingCommands.set(session.sessionId, (this.pendingCommands.get(session.sessionId) ?? 0) + 1)
    this.touch()
    try {
      return await request()
    } finally {
      const remaining = (this.pendingCommands.get(session.sessionId) ?? 1) - 1
      if (remaining > 0) this.pendingCommands.set(session.sessionId, remaining)
      else this.pendingCommands.delete(session.sessionId)
      this.touch()
    }
  }

  async setMode(session: LiveSession, modeId: string): Promise<void> {
    const conn = this.conn
    if (conn === undefined) throw new AcpError('agent_unreachable', 'acp: connection is not open')
    await this.runCommand(session, () => conn.agent.request(methods.agent.session.setMode, { sessionId: session.acpSessionId, modeId }))
    // Well-behaved agents push `current_mode_update`, but the spec does not
    // require it — apply locally so the browser selector never goes stale.
    if (session.modes !== undefined) session.modes = { ...session.modes, currentModeId: modeId }
    this.hub.broadcast({ type: 'session/meta', sessionId: session.sessionId, session: snapshot(session) })
  }

  async setConfigOption(session: LiveSession, configId: string, value: string | boolean): Promise<void> {
    const conn = this.conn
    if (conn === undefined) throw new AcpError('agent_unreachable', 'acp: connection is not open')
    // A toggle must say so on the wire: the request union discriminates on
    // `type`, and a bare boolean `value` is not a select value id.
    const params = typeof value === 'boolean'
      ? { sessionId: session.acpSessionId, configId, value, type: 'boolean' as const }
      : { sessionId: session.acpSessionId, configId, value }
    const result = await this.runCommand(session, () => conn.agent.request(methods.agent.session.setConfigOption, params)) as { configOptions?: unknown }
    // The response carries the full authoritative option set; some agents
    // (pi-acp observed) never re-notify after a client-driven set. It feeds the
    // SESSION snapshot first — `currentValue` in a per-session answer describes
    // this session's pick, and promoting it to the catalog would turn the
    // seat's own choice into `reasoning.defaultEffort` for every other
    // conversation (and back onto itself next turn). The option SHAPE still
    // reaches the agent-level catalog (`shapeOnly`): this response is often the
    // only place an agent publishes how its option set changes with the model
    // (opencode offers `thought_level` just for models with variants), and the
    // composer's thought chip is driven by the catalog.
    if (usableConfigOptions(result.configOptions)) {
      adoptSessionConfigOptions(session, result.configOptions)
      this.onCatalog?.(this.def.id, result.configOptions, true)
    }
    this.hub.broadcast({ type: 'session/meta', sessionId: session.sessionId, session: snapshot(session) })
  }


  async closeSession(session: LiveSession, reason: 'closed' | 'agent-stopped' | 'agent-died'): Promise<void> {
    if (lifecycleOf(session) === 'closed') return
    markClosed(session, this.released)
    // The session is going away: whatever background drain it announced ends
    // with it (a re-created session must not inherit a stale ambient).
    clearAmbientState(session)
    // ...and so does every still-open dispatch record of this session; a closed
    // session is not a cancelled worker.
    this.onSessionBackgroundTeardown?.(session, 'unknown')
    // ...and so does its prompt slot: nothing may keep rejecting a new prompt
    // for a record that is being deleted. The SLOT's own generation is passed,
    // not the session's: when `turnSeq` advanced without a rebuilt slot, the
    // generation guard would otherwise leave `promptHeld` on a closed record.
    // The settle gate is NOT opened here — do not assume it was already open.
    releasePromptSlot(session, session.turnSlot?.turnSeq)
    // Closing a session is activity of its own: restart the idle window here
    // rather than at the prompt that opened it.
    this.touch()
    // Answer every outstanding ask BEFORE `session/close` is awaited: an agent
    // blocked on an unanswered `session/request_permission` would otherwise be
    // able to hold the close open indefinitely.
    this.settlePermissions(session)
    if (session.dshSessionId !== undefined) this.interopMcp?.revokeSession(session.dshSessionId)
    const conn = this.conn
    if (conn !== undefined && this.state === 'ready') {
      // `session/close` is an optional capability; the local teardown stands
      // regardless. Bound the wait: a wedged agent that ignores the request
      // must not hang the caller (the stall reclaim stops through here), so
      // the request is raced against a timeout and left behind if it loses.
      const close = conn.agent.request(methods.agent.session.close, { sessionId: session.acpSessionId }).catch(() => { /* unsupported */ })
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          close,
          new Promise<void>(resolve => {
            timer = setTimeout(resolve, SESSION_CLOSE_TIMEOUT_MS)
            timer.unref?.()
          }),
        ])
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    }
    this.sessions.delete(session.sessionId)
    this.acpIndex.delete(session.acpSessionId)
    this.hub.broadcast(sessionClosedEvent(session, reason))
  }

  get sessionList(): LiveSession[] {
    return [...this.sessions.values()]
  }

  hasSession(sessionId: string): LiveSession | undefined {
    return this.sessions.get(sessionId)
  }

  /** Kill the child and drop every local session bound to this connection. */
  async stop(reason: 'closed' | 'agent-stopped' | 'agent-died' = 'agent-stopped'): Promise<void> {
    // Deliberate teardown: an in-flight start owns nothing any more, and must
    // not be able to publish `ready` over the stopped state that follows.
    this.teardownEpoch += 1
    // Drop the memoized start: a later `ensureReady` must not adopt a promise
    // whose result was already discarded. That promise's own `finally`
    // re-checks identity, so it cannot clear a NEWER start's slot.
    this.starting = undefined
    this.clearIdleTimer()
    for (const session of [...this.sessions.values()]) {
      await this.closeSession(session, reason)
    }
    // A deliberate stop is not a crash: closed sessions stay destroyed. Parked
    // registry rows are `stopAgent`'s call; an abandoned resume's catch may park
    // into this holder, which the next message resumes on a fresh one.
    this.released.clear()
    this.conn?.close()
    this.conn = undefined
    await Promise.allSettled([...this.resuming.values()])
    this.killChild()
    this.state = 'stopped'
    this.initResult = undefined
    this.publishStatus()
  }

  /**
   * Drop every live session record and kill the child WITHOUT asking the agent
   * to close them. `stop` sends `session/close` per session, and a wedged agent
   * that ignores it would hang the caller (the stall reclaim) — the very agent
   * this teardown exists to get rid of. The local teardown is what frees the
   * sessions, so it runs unconditionally and immediately.
   *
   * Deliberately does NOT clear `released`: those records are constraint 10's
   * — a released session survives a process death and is resumed by its next
   * message. This is a stop, not a discard.
   */
  forceReset(reason: 'agent-stopped'): void {
    this.teardownEpoch += 1
    this.starting = undefined
    this.clearIdleTimer()
    for (const session of [...this.sessions.values()]) {
      markClosed(session, this.released)
      if (session.dshSessionId !== undefined) this.interopMcp?.revokeSession(session.dshSessionId)
      this.settlePermissions(session)
      this.openSettleGate(session)
      session.activeToolCalls.clear()
      // A forced teardown never closes its turn: every still-open dispatch
      // becomes `unknown` here.
      this.onSessionBackgroundTeardown?.(session, 'unknown')
      clearAmbientState(session)
      this.sessions.delete(session.sessionId)
      this.acpIndex.delete(session.acpSessionId)
      this.hub.broadcast(sessionClosedEvent(session, reason))
    }
    this.conn?.close()
    this.conn = undefined
    this.killChild()
    this.state = 'stopped'
    this.initResult = undefined
    this.publishStatus()
  }

  /**
   * Fire-and-forget kill for the NON-teardown paths: idle release, workspace
   * move, crash handling, `forceReset`, and a start's own failure. None of them
   * may block on a dying process, and CRASH ≠ DESTROY (constraint 10): the
   * sessions were already parked by the caller, this only takes the process
   * away. The awaitable variant is `killChildAndWait`, used by host shutdown.
   */
  private killChild(): void {
    const child = this.child
    this.child = undefined
    // No child, no recorded spawn cwd: the next spawn decides its own (see
    // `spawnAndConnect`). Leaving it behind would make `ensureReady` believe a
    // process is still running in that directory.
    this.spawnCwd = undefined
    if (child === undefined) return
    void disposeChild(child, KILL_ESCALATION_DELAY_MS)
  }

  /**
   * Take the current child away and WAIT until it is gone (bounded). Only the
   * host shutdown path uses this — every other teardown must stay
   * fire-and-forget.
   *
   * Always resolves: a teardown that could hang on an agent ignoring SIGTERM
   * would be worse than a leaked process, and the process-exit reaper
   * (`reapLiveChildren`) still holds the pid if even the escalation loses.
   */
  private async killChildAndWait(budgetMs: number): Promise<void> {
    const child = this.child
    this.child = undefined
    this.spawnCwd = undefined
    if (child === undefined) return
    await disposeChild(child, budgetMs)
  }

  /**
   * Host shutdown: park every live session as RELEASED (resumable, exactly as a
   * crash would leave it), then WAIT for the child to die.
   *
   * Deliberately not `stop`: `stop` asks every live session's agent to
   * `session/close` and then clears this bridge's released records, destroying
   * the LIVE conversations (a parked row survives via `stopAgent`). A host
   * shutdown is not the user's "stop this agent" gesture:
   * the host is coming back, and the conversations must come back with it
   * (constraint 10, plus the `chatSessions` records that outlive the restart).
   * Skipping the per-session RPC is also what keeps teardown bounded: N sessions
   * would otherwise spend up to N × SESSION_CLOSE_TIMEOUT_MS before the child
   * was even signalled, and the process is about to die anyway — "the agent
   * forgot this session" costs nothing a `session/load` cannot rebuild.
   *
   * Always resolves: `budgetMs` bounds the WHOLE kill — parking is synchronous,
   * the graceful wait and the escalation both come out of the same deadline,
   * and whatever still lives after it is the exit reaper's.
   */
  async shutdown(budgetMs: number = SHUTDOWN_BUDGET_MS): Promise<void> {
    const deadline = Date.now() + Math.max(0, budgetMs)
    // A deliberate teardown: an in-flight start must not publish `ready` (or
    // leave its process running) over the stopped state this leaves behind.
    this.teardownEpoch += 1
    this.starting = undefined
    this.clearIdleTimer()
    this.parkSessions('the host is shutting down', 'shutdown')
    this.conn?.close()
    this.conn = undefined
    this.state = 'stopped'
    this.initResult = undefined
    this.publishStatus()
    await this.killChildAndWait(Math.max(0, deadline - Date.now()))
  }

  /**
   * The bridge's narrow extension channel, or `undefined` with no connection.
   *
   * The connection belongs to this bridge alone, which is why the answer path
   * has to come through here rather than through the RPC service. Used by the
   * CodeBuddy question answer AND the auth service's read-only login-state
   * probe (`codebuddy-auth.ts`).
   */
  agentRequest(): AgentRequest | undefined {
    // The connection object exists while `initialize` is still in flight; an
    // extension request sent then would race the handshake. Only a READY
    // bridge may answer.
    const conn = this.conn
    if (conn === undefined || this.state !== 'ready') return undefined
    return (method, params) => conn.agent.request(method as never, params as never) as Promise<unknown>
  }

  /**
   * Answer one pending structured question from the browser (see
   * `PermissionHandler.respondQuestion`).
   */
  async respondCodebuddyQuestion(requestId: string, rawAnswers: unknown): Promise<void> {
    return this.approvals.respondQuestion(requestId, rawAnswers)
  }

  private settlePermissions(session: LiveSession): void {
    this.permissions.settleFor(p => p.sessionId === session.sessionId)
    this.elicitations.settleFor(e => e.sessionId === session.sessionId)
  }

  private handleSessionUpdate(params: SessionNotification): void {
    const session = this.acpIndex.get(params.sessionId)
    if (session === undefined) {
      this.probeCatalogUpdates.notify(params)
      return // update for a session already closed locally, or a probe session
    }
    // `closeSession` marks the record synchronously and then awaits the
    // agent's `session/close`; an update racing that wait must not revive
    // activity (e.g. report a new dispatch) on a record already going away.
    if (lifecycleOf(session) === 'closed') return
    // Detached-worker / drain bookkeeping runs BEFORE the turn controller and
    // the cursor: a worker may report after the turn that dispatched it closed,
    // and the session-level record is the only place that fact can land.
    this.onSessionBackgroundUpdate?.(session, params.update)
    // Observational dispatch recognition runs in parallel: own maps, own rules.
    this.onSessionFactDispatch?.(session, params.update)
    // Any update is the agent speaking: restart the stall clock here. A
    // tool-call status also says whether the agent is inside a long-running
    // tool, which earns the wider watchdog window.
    session.lastAgentActivityAt = Date.now()
    const kind = params.update.sessionUpdate
    const meta = codebuddyMetaOf(params.update)
    // History replay (same two signals as the dispatch tracker): a replayed
    // drain announcement must not rebuild a live ambient, and replayed tool
    // frames must not leave calls open in the stall watchdog's set — the
    // replay never sends their terminal frame. Derived display state, the
    // transcript and the broadcast below still take every frame.
    const replay = session.loadingHistory === true || meta?.historyReplay === true
    // A RETIRED drain that speaks again is alive, not retired. Un-retire it
    // BEFORE this update is classified and rebuild the ambient record: the run
    // may never re-announce itself, yet the next prompt folded into it must
    // still be recognised as steered and receive the drain's text. A
    // re-announcement below does the same for its id.
    //
    // `retiredDrain` only drives the revive below: an already-consumed run
    // stays transcript-only for the idle collector (its `DrainRecord.consumedBy`),
    // so this frame cannot open a second answer after its deferral.
    const retiredDrain = !replay && meta?.requestId !== undefined && isRetiredAmbientId(session, meta.requestId)
    if (retiredDrain && meta?.requestId !== undefined) {
      reviveAmbientId(session, meta.requestId)
      const previous = activeDrain(session.drains)
      session.drains = startDrain(session.drains, meta.requestId, previous?.startedAt ?? Date.now(), Date.now(), previous?.sawOutput ?? false)
    }
    if (!replay && meta?.unsolicitedTurn !== undefined) {
      // The agent started a background turn on its own: remember it so a
      // prompt the agent folds into it (answered instantly, no conversation
      // request id) can be kept open until the drain speaks. Announced once per
      // request id — a repeated announcement is the same run, not news.
      const run = meta.unsolicitedTurn
      // EVERY drain of one user request shares this id (conversation-scoped): a
      // new announcement after an idle-wake delivery opens a fresh generation.
      session.drains = openDrainGeneration(session.drains, run.requestId)
      // A re-announcement also revives a drain whose wait already closed: the
      // same run is alive, and the notice de-dupe ring keeps it silent.
      reviveAmbientId(session, run.requestId)
      session.drains = startDrain(session.drains, run.requestId, Date.now(), Date.now(), false)
      if (drainOf(session.drains, run.requestId)?.noticeSent !== true) {
        session.drains = markNotice(session.drains, run.requestId)
        this.hub.broadcast({
          type: 'agent/notice',
          agentId: session.agentId,
          level: 'info',
          text: `acp: agent "${this.def.id}" started a background task turn (${run.reason ?? 'unsolicited'}); its output will appear in the ACP transcript view, or in the turn that was waiting for it.`,
        })
      }
    }
    const liveDrain = replay ? undefined : activeDrain(session.drains)
    if (liveDrain !== undefined && meta?.requestId === liveDrain.requestId) {
      // The run is alive: refresh the staleness clock on ANY update it owns,
      // not just prose (a tool-heavy stretch is still the drain working).
      const sawText = (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk')
        && chunkTextOf((params.update as { content?: unknown }).content) !== ''
      touchDrain(session.drains, liveDrain.requestId, Date.now(), sawText)
    }
    // The drain record above is THIS frame's: the manager collects an IDLE
    // drain's prose from here (a steered prompt or a hold already consumes it,
    // and the collector checks that before taking anything).
    this.onSessionDrainText?.(session, params.update)
    if (!replay && !isChildSessionUpdate(params.update) && (kind === 'tool_call' || kind === 'tool_call_update')) {
      const { toolCallId, status } = params.update as { toolCallId: string; status?: string | null }
      // Antigravity replays a COMPLETED turn's tool frames on the next prompt.
      // A known id must not re-open the stall watchdog's long tool window: the
      // replay reports no terminal frame for the call, so counting it would
      // leave the id in `activeToolCalls` until the session dies — lifting the
      // window from `turnStallMs` to `turnStallToolMs`. The id is still recorded
      // for THIS turn so it can rotate into the completed-turn set at close.
      const replayed = session.knownToolCalls?.has(toolCallId) === true
      if (session.turnToolCalls !== undefined && typeof toolCallId === 'string' && toolCallId !== '') {
        session.turnToolCalls.add(toolCallId)
      }
      if (!replayed) {
        if (status === 'completed' || status === 'failed') session.activeToolCalls.delete(toolCallId)
        else if (status === 'pending' || status === 'in_progress') session.activeToolCalls.add(toolCallId)
        // A `tool_call` without a status is a call the agent just announced and
        // has not finished: count it as in flight. On an UPDATE the status is
        // optional, and an absent one carries no news either way.
        else if (kind === 'tool_call' && (status === undefined || status === null)) session.activeToolCalls.add(toolCallId)
      }
    }
    this.applyDerived(session, params.update)
    const seq = session.transcript.append(params.update)
    this.hub.broadcast({ type: 'session/update', sessionId: session.sessionId, seq, update: params.update })
  }

}
