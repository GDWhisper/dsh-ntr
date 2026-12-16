import { join } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import type { ContentBlock, SessionUpdate } from '@agentclientprotocol/sdk'
import { EventHub, buildAdapterModelId, composeLocalReprompt, isAcpToolContinuation, isCompactCommand, localRepromptHandoff, parseCatalogOptions, randomUUID, selectForwardPrompt, extractSessionTitlePlaceholder, isAbsolutePath, splitAdapterModelId } from '../impl.ts'
import type {
  DelegateLiveOptions,
  PendingPermissionView,
  RosterPresetRow,
} from '../impl.ts'
import type {
  AcpAgentCatalog, AcpAgentDef, AcpApprovalDeadlines, AcpAuthRegion, AcpConversationChoice, AcpPresetStatus, AcpSharedMcpSettings, AcpTagHalo, AgentCatalogResult, AgentInstallResult, AgentProbeModelsResult, AgentSaveMode, AgentSaveResult, AgentSkillsResult, AgentTestResult, AgentUsageResult, AgentView, ChatReleaseResult, ChatSessionView, ChatTranscriptView, DetectedAgentInfo, ElicitationOutcome, GenerateOptions,
  LlmResolvedModelInfo,
  AcpIdleRelease, ActiveTurnView, ApprovalDeadlineKey, ApprovalDeadlinePatch, PendingElicitationView, PermissionAnswersInput, PermissionTimeoutMode, PluginReleaseNotes, PluginUpdateState, SaveGateFlushResult, SaveGateStatus, SessionView, SharedMcpSetPayload, StreamChunk,
  AcpAdvisorPatch, AcpAdvisorRpcFace, AcpAdvisorSettings,
  AcpDelegateAgentDefaults, AcpDelegateConfig, AcpDelegatePolicy, AcpDelegateSettings, AcpStartSessionOpts, DelegateGuidance, DelegateSetPayload,
  SubagentDetailResult, SubagentRecord,
} from '../protocol.ts'
import { SESSION_TITLE_PREFIX, advisorToolActive } from '../protocol.ts'
import type { AcpSaveGate } from '../save-gate.ts'
import type { UpdateService } from '../update.ts'; import type { HostMcpSnapshot } from './host-mcp.ts'
import {
  bridgeKey,
  type BridgeScope,
} from './identity.ts'

import type {
  AcpModeResolver,
  BridgeReleaseReport,
  BridgeTuning,
  DisplayedChatDefaults,
  DshAgentLike,
  SessionWorkspaceResolver,
  SubagentCatalogReporter,
} from './types.ts'

import {
  chatWorkspaceRoot,
  migrateLegacyState,
} from './state-paths.ts'

import {
  BACKGROUND_REPORT_LOST_TEXT,
  backgroundReportOf,
  localChildRegistry,
  routeBindingRegistry,
} from './registries.ts'
import { TurnStreamController, activeDrain } from './turn-stream.ts'
import {
  RETIRED_AMBIENT_RECENT_MIN_MS,
  codebuddyMetaOf,
  expireAmbientDrain,
  hasRecentRetiredAmbient,
  silenceWindowsOf,
} from './turn-facts.ts'
import type { LiveSession } from './turn-stream.ts'
import {
  agentRefusalDetail,
  clearSessionRefusals,
  snapshot,
} from './shape.ts'
import {
  applyRefusalFailure,
  plainErrorOf,
  settleClassifiedRefusal,
  resolveAgyStoreContext,
  resolveAgyTurnFailureFromRejection,
  resolveAgyTurnFailureFromResponse,
  sampleAgyDbBaseline,
} from './agy-failure.ts'
import { DEFAULT_TUNING } from './tuning.ts'
import { AgyLateOutputService } from './agy-late-output.ts'
import { OpenCodeLateOutputService } from './opencode-late-output.ts'
import { agyStoreRoot, isAntigravityAgent } from './agy-transcript.ts'
import { ArchiveReleaseService } from './archive-release-service.ts'
import { AgentBridge } from './agent-bridge.ts'
import { BridgeRegistryService } from './bridge-registry-service.ts'
import { BridgeRpcService } from './bridge-rpc-service.ts'
import { TurnWatchdogService } from './turn-watchdog-service.ts'
import { ModelCatalogService } from './catalog-service.ts'
import { createAgySubagentAdapter } from './agy-subagents.ts'
import { openCodeDbPath } from './opencode-db.ts'
import { createOpenCodeSubagentAdapter } from './opencode-subagents.ts'
import { SubagentService, createSubagentPollWirings } from './subagent-service.ts'
import { SettingsService } from './settings-service.ts'
import { ChatChoiceService } from './chat-choice-service.ts'
import { AgentAdminService } from './agent-admin-service.ts'
import { createAuthService, type AuthService } from './auth-service.ts'
import { SessionRegistryService } from './session-registry-service.ts'
import { PersistenceService } from './persistence-service.ts'
import { AutoDefaultService, type AutoDefaultAnswer } from './auto-default-service.ts'
import { SkillsService } from './skills-service.ts'; import { AgyUsageService } from './agy-usage-service.ts'; import { SessionBootService } from './session-boot-service.ts'
import { describeError } from './errors.ts'
import { hasPromptSlot, lifecycleOf } from './session-lifecycle.ts'
import { DiagnosticsFacade } from './diagnostics-facade.ts'
import type { ChildPromptAdmission } from '../impl/interop-contract.ts'
import type { AgentMessageForward } from './agent-message-forward.ts'
import { AcpChildTurnWatchdog } from './acp-child-watchdog.ts'
import { LocalChildRepromptService } from './local-child-reprompt.ts'
import { InteropTokenStore, createInteropBridgeSeam } from './interop-mcp-tokens.ts'
import type { AcpChildPolicyService } from './delegate-policy.ts'

/** Routes host session ids to their owning bridge. */
export class BridgeManager {
  /** Bridge registry + lifecycle cluster (see `BridgeRegistryService`): the process table, the stop gate, the status aggregate and the teardown paths; `makeBridge` stays here (it wires the manager's callbacks into every `AgentBridge`) and the service reaches it through host callbacks. */
  private readonly bridgeRegistry: BridgeRegistryService
  /** The service's OWN Map instances under the historical field names: tests read them through the manager and patch `Map.prototype.set` on the instance, so these must stay getters onto the same maps, never copies. */
  private get bridges(): Map<string, AgentBridge> {
    return this.bridgeRegistry.bridges
  }
  private get bridgeScopes(): Map<string, BridgeScope> {
    return this.bridgeRegistry.bridgeScopes
  }
  private readonly defsMap = new Map<string, AcpAgentDef>()
  /** In-memory root-session bearer tokens for built-in `dsh-acp-subagents`. */
  readonly interopTokens = new InteropTokenStore()
  private interopUrlEnsurer?: () => Promise<string | undefined>
  /** Model catalog + probe cluster; owns the catalog file and fork capability cache. */
  private readonly catalog: ModelCatalogService
  /** Official `agy usage --json` reads; account quota is agent-scoped, never session usage. */ private readonly usage: AgyUsageService
  /** Settings + tuning cluster; owns the persisted preferences, the status cards and the hot application of both tuning windows (see `SettingsService`). */
  private readonly settings: SettingsService
  /** The entry-wired `acp_delegate` registration seam: sync reconciles the tool registration + force mask; the availability getters feed `delegateSettings`. */
  private delegateRegistration?: { sync(): void; readonly toolAvailable: boolean; readonly restrictAvailable: boolean; readonly continuableAvailable?: boolean }
  /** Advisor RPC face wired by the host entry (settings + runtime; see `AcpAdvisorRpcFace`). */
  advisor?: AcpAdvisorRpcFace
  /** Chat-choice cluster: the conversation's bottom-bar selection, the request-path route pin and the ACP-mode verdict cache (see `ChatChoiceService`); it operates on the session registry's pick map (passed by reference). */
  private readonly choices: ChatChoiceService
  /** Chat-session registry + conversation binding + first-turn lock (see `SessionRegistryService`): the DSH session records, the persisted picks and the lock helpers; the process table and the start / resume / retry flows stay here and the service reaches them through host callbacks. */
  private readonly registry: SessionRegistryService
  /** Agent-definition administration + the save gate (see `AgentAdminService`): the delete tombstones, the delete / save generations and the `save/*` gate state machine; the registry (`defsMap`) and the bridge table stay here and reach the service as host callbacks. */
  private readonly admin: AgentAdminService
  /** The login surface (see `AuthService`): `agent/auth-methods` / `agent/authenticate` / `agent/auth-logout`, its method + logout-capability caches and the `lastAuthAt` record. Public because `dispatchRpc` reads the three RPC entry points straight off it. */
  readonly auth: AuthService
  /** Archive-release cluster (see `ArchiveReleaseService`); its entry points stay on the manager. */
  private readonly archive: ArchiveReleaseService
  /**
   * `agents.json` persistence (see `PersistenceService`): where the state file
   * lives, its tolerant restore and its strict / best-effort writes. Every
   * cluster's persisted shape is read and written through it, so the file's key
   * order and its "absent while never written" rules have ONE owner.
   */
  private readonly persistence: PersistenceService
  /** `agent/skills` answers (see `SkillsService`): the per-agent + workspace scan cache. */
  private readonly skills: SkillsService
  /** Failure diagnostics (see `DiagnosticsFacade`): the settings page's snapshot and its bounded retained reports. */
  private readonly diagnostics: DiagnosticsFacade
  /**
   * Tuning in force, defaults applied. The approval deadline and idle window are
   * rewritten IN PLACE by `SettingsService` (via `replaceTuning`), so this is a live
   * object rather than the constructor's parameter: bridges built afterwards
   * inherit the rewrite, not the boot-time value.
   */
  private readonly tuning: Required<BridgeTuning>
  /**
   * Turn watchdog + turn-stream index cluster (see `TurnWatchdogService`). The
   * index Map stays reachable through `turnStreams` (the service's OWN instance)
   * because tests introspect it through the manager.
   */
  private readonly watchdog: TurnWatchdogService
  private get turnStreams(): Map<string, TurnStreamController> {
    return this.watchdog.turnStreams
  }
  /**
   * The `/acp` RPC face (see `BridgeRpcService`); the stalled-turn reclaim it
   * calls stays here because the chat plane shares it.
   */
  private readonly rpc: BridgeRpcService
  /**
   * Session boot / resume cluster (see `SessionBootService`): the chat
   * acquisition, the explicit resume gesture, the stalled-turn reclaim and the
   * steer's cancel-then-resend gate. `streamPrompt`, the RPC face and the tests
   * call them here.
   */
  private readonly boot: SessionBootService
  /** The derived fallback route when no explicit default is set (see `AutoDefaultService`). */
  private readonly autoDefault: AutoDefaultService
  /** Local-child admission, policy, prompt budget and post-boot choice seams. */
  private childForward?: AgentMessageForward
  private childPolicy?: AcpChildPolicyService
  private childWatchdog?: AcpChildTurnWatchdog
  private childSessionSetup?: (session: LiveSession, childId: string) => void | Promise<void>
  private readonly childReprompts = new LocalChildRepromptService()

  setChildSessionSetup(setup: (session: LiveSession, childId: string) => void | Promise<void>): void {
    this.childSessionSetup = setup
  }

  setChildInterop(forward: AgentMessageForward, policy: AcpChildPolicyService): void {
    this.childForward = forward
    this.childPolicy = policy
    this.childWatchdog ??= new AcpChildTurnWatchdog({
      hub: this.hub, timeoutMs: () => this.delegateConfig().timeoutMs,
      cancel: session => { this.bridgeOwning(session.agentId, session.sessionId)?.cancel(session) },
    })
  }

  /** Whether NTR currently owns a prompt/settle slot for one child conversation. */
  childTurnBusy(dshSessionId: string, agentId: string): boolean {
    const session = this.registry.sessionAt(dshSessionId, agentId)
    return session !== undefined && (session.running || hasPromptSlot(session) || session.turnSlot !== undefined)
  }

  /** Whether this local child's live ACP prompt can still be replaced. */
  canReplaceLocalChildTurn(dshSessionId: string, agentId: string): boolean {
    const session = this.registry.sessionAt(dshSessionId, agentId)
    return this.childReprompts.canReplace(session, this.turnStreamFor(dshSessionId))
  }

  /** Capture the handoff, then interrupt the host turn while preserving its inbox. */
  replaceLocalChildTurn(dshSessionId: string, agentId: string, messageId: string | undefined, interrupt: () => void): boolean {
    const session = this.registry.sessionAt(dshSessionId, agentId)
    const controller = this.turnStreamFor(dshSessionId)
    if (session === undefined || controller === undefined) return false
    const reprompt = this.childReprompts.prepare(session, controller, messageId)
    if (reprompt === undefined) return false
    try {
      interrupt()
      return true
    } catch (error) {
      this.childReprompts.clear(session)
      throw error
    }
  }

  /** Start watching a closed chat turn's transcript / DB (`AgyLateOutputService` / `OpenCodeLateOutputService`). */
  armLateOutputWatch(session: LiveSession, closedAt: number): void {
    this.lateOutput.arm(session, closedAt)
    this.openCodeLateOutput.arm(session, closedAt)
  }

  /**
   * Initialise the Antigravity-only transient sets on a NEW session: tool-call
   * replay deduplication and the late-output watch only exist for this agent.
   */
  private initLateOutputState(session: LiveSession): void {
    if (!this.lateOutput.isAgentFor(session.agentId)) return
    session.knownToolCalls ??= new Set<string>()
    session.turnToolCalls ??= new Set<string>()
  }

  constructor(
    defs: readonly AcpAgentDef[],
    readonly hub: EventHub,
    private readonly transcriptMax: number,
    configStoragePath?: string,
    catalogStoragePath?: string,
    /** Auto-probe agents for model catalogs (boot + lazy); manual probes always run. */
    private readonly probeModelsOnBoot = true,
    tuning?: BridgeTuning,
    /**
     * Test seam for the Antigravity transcript path: production omits it and
     * the defaults read the launch command line. A test injects its own agent
     * predicate and store root instead of rewriting `process.env.HOME`.
     */
    private readonly lateOutputProbe?: { isAgent(def: AcpAgentDef): boolean; storeRoot(): string | undefined },
  ) {
    // Held as a live object rather than the raw parameter: the approval
    // deadline and the idle window are rewritten in place when the settings
    // page writes them (see `SettingsService`), and every bridge built
    // afterwards must inherit the rewrite instead of the boot-time value.
    this.tuning = { ...DEFAULT_TUNING, ...tuning }
    for (const def of defs) {
      this.defsMap.set(def.id, def)
    }
    this.usage = new AgyUsageService({ defOf: agentId => this.defsMap.get(agentId) })
    // Move any state left loose in the host's `~/.dsh` root into this plugin's
    // own directory BEFORE reading it (see `migrateLegacyState`). Storage paths
    // injected by a caller are that caller's business; the migration only runs
    // for the default, plugin-owned locations.
    if (configStoragePath === undefined && catalogStoragePath === undefined) {
      migrateLegacyState()
    }
    this.catalog = new ModelCatalogService({
      defOf: agentId => this.defOf(agentId),
      isAgentDeleted: agentId => this.admin.isAgentDeleted(agentId),
      bridgeForProbe: agentId => this.bridgeFor(agentId, { kind: 'probe' }),
      releaseProbe: agentId => this.pruneProbeBridge(agentId),
      advisorToolActive: () => advisorToolActive(this.settings.advisorSettings()),
      liveForkCapability: agentId => {
        for (const bridge of this.bridgesOf(agentId)) {
          if (bridge.initResult !== undefined) {
            return bridge.initResult.agentCapabilities?.sessionCapabilities?.fork != null
          }
        }
        return undefined
      },
      // Lazy closure like the auth service's own seams: the catalog is built
      // first, `this.auth` right after; exposure broadcasts only run later.
      authStateOf: agentId => this.auth.authStateOf(agentId),
      patchDef: (agentId, patch) => {
        const def = this.defsMap.get(agentId)
        if (def === undefined) return
        def.exposedModels = patch.exposedModels
      },
      persistAgents: () => this.persistence.persistAgents(),
      hub: this.hub,
    }, catalogStoragePath)
    // The chat-session registry (see `SessionRegistryService`) owns the DSH
    // session records, the conversation↔agent picks and the first-turn lock.
    // Every manager capability it needs arrives as a closure, so the service
    // never imports this module; the pick map is shared BY REFERENCE with the
    // chat-choice service below (that service owns the single write path).
    this.registry = new SessionRegistryService({
      hub: this.hub,
      defOf: agentId => this.defOf(agentId),
      subagents: {
        recordsFor: dshSessionId => this.subagents.recordsFor(dshSessionId),
        forget: dshSessionId => { this.subagents.forget(dshSessionId) },
      },
      canForkNow: agentId => this.catalog.canForkNow(agentId),
      isSharedProcessSession: session => (this.bridgeOwning(session.agentId, session.sessionId)?.scope.kind ?? 'agent') === 'agent',
      forkSession: (_agentId, parent, childDshSessionId) => this.bridgeForSession(parent).forkSession(parent, childDshSessionId),
      patchChatChoice: (dshSessionId, patch) => { this.choices.patchChatChoice(dshSessionId, patch) },
      applyChatChoice: session => this.choices.applyChatChoice(session),
      applyAgentDefaultMode: session => this.choices.applyAgentDefaultMode(session),
      syncConversationRoute: dshSessionId => { this.choices.syncConversationRoute(dshSessionId) },
      persistAgents: () => this.persistence.persistAgents(),
      closeSessionHolder: session => {
        // The session's OWN bridge, not `bridge(id)` / a map lookup by agent:
        // the agent may have been deleted while its first turn was failing, and
        // a rollback must never throw — `bridgeOwning` never creates, never
        // throws, and never routes a session to another process.
        const failed = this.bridgeOwning(session.agentId, session.sessionId)
        if (failed === undefined) return
        // Once the agent-side close has settled, drop the holder too: a failed
        // first turn leaves nothing resumable behind it (the record was
        // forgotten above), so a per-session holder would otherwise linger with
        // a live child and no session — an orphan the next message could not
        // use. `keyOfBridge` runs inside the callback so it names the holder
        // only if this bridge is still registered.
        void failed.closeSession(session, 'closed')
          .catch(() => { /* already gone */ })
          .finally(() => {
            const key = this.keyOfBridge(failed)
            if (key !== undefined) this.pruneBridge(key)
          })
      },
    })
    // Failure diagnostics (see `DiagnosticsFacade`), built BEFORE the watchdog: that one auto-writes a report when it force-finalizes a turn.
    this.diagnostics = new DiagnosticsFacade({
      defs: () => this.defsMap.values(), sessions: () => this.registry.sessions(), tuning: () => this.tuning,
      // Resolve by SESSION: an isolated agent runs one process per scope, so the agent id alone does not name the process that served a failed session.
      bridgeOwning: ({ agentId, sessionId }) => this.bridgeOwning(agentId, sessionId), version: () => this.pluginVersion(),
    })
    // The turn watchdog / turn-stream index cluster (see `TurnWatchdogService`)
    // owns the controller index and the stall scan timer. Every capability
    // arrives as a closure, so the service never imports this module; the
    // index Map stays reachable through the manager's `turnStreams` getter
    // for test introspection.
    this.watchdog = new TurnWatchdogService({
      hub: this.hub,
      bridges: () => this.bridges.values(),
      currentTuning: () => this.tuning,
      persistAgents: () => this.persistence.persistAgents(),
      recordFailure: input => this.diagnostics.recordFailure(input),
    })
    // The bridge registry / lifecycle cluster (see `BridgeRegistryService`)
    // owns the process table, the stop gate and the status aggregate. Every
    // capability arrives as a closure or an already-built sibling service, so
    // it never imports this module; the maps it owns stay reachable through
    // the manager's `bridges` / `bridgeScopes` getters for test introspection.
    this.bridgeRegistry = new BridgeRegistryService({
      hub: this.hub,
      defOf: agentId => this.defOf(agentId),
      defs: () => this.defsMap.values(),
      advisorToolActive: () => advisorToolActive(this.settings.advisorSettings()),
      makeBridge: (def, onConnectionLost, onCatalog, onCommands, onSessionsDirty, onForkCapability, scope, onAuthMethods) =>
        this.makeBridge(def, onConnectionLost, onCatalog, onCommands, onSessionsDirty, onForkCapability, scope, onAuthMethods),
      catalog: this.catalog,
      persistAgents: () => this.persistence.persistAgents(),
      registry: this.registry,
      disposeTurnStreamsOf: match => { this.watchdog.disposeTurnStreamsOf(match) },
      disarmStallTimer: () => { this.watchdog.disarmStallTimer() },
      revokeInteropAgent: agentId => { this.interopTokens.revokeAgent(agentId) },
      revokeAllInterop: () => { this.interopTokens.revokeAll() },
      recordFailure: input => this.diagnostics.recordFailure(input), // crash / failed-start reports
      noteAuthMethods: (agentId, methods) => { this.auth.noteMethods(agentId, methods) },
      // Same lazy-closure pattern as the catalog's seam above (the registry
      // is built before `this.auth`; views only stamp state after that).
      authStateOf: agentId => this.auth.authStateOf(agentId),
      logoutOf: def => this.auth.logoutViewOf(def),
    })
    // The `/acp` RPC face (see `BridgeRpcService`) needs the process table,
    // the turn-stream index, the session records and the stalled-turn reclaim
    // that stays here; every capability arrives as a sibling service or a
    // closure, so it never imports this module.
    this.rpc = new BridgeRpcService({
      hub: this.hub,
      bridgeRegistry: this.bridgeRegistry,
      watchdog: this.watchdog,
      registry: this.registry,
      prepareStalledSession: session => this.prepareStalledSession(session),
      agyStoreContext: agentId => resolveAgyStoreContext(this.defsMap.get(agentId), this.lateOutputProbe),
      // Lazy closures: the auth service is built later in this constructor,
      // but these callbacks only run on prompt paths, long after.
      clearLastAuth: agentId => { this.auth.clearLastAuth(agentId) },
      noteAuthenticated: agentId => { this.auth.noteAuthState(agentId, 'authenticated') },
    })
    // The archive-release cluster (see `ArchiveReleaseService`) needs the
    // session lookup, the turn stream, the session owner and the teardown.
    this.archive = new ArchiveReleaseService({
      registry: this.registry,
      turnStreamFor: dshSessionId => this.turnStreamFor(dshSessionId),
      bridgeOwning: (agentId, sessionId) => this.bridgeOwning(agentId, sessionId),
      disposeTurnStreamsOf: match => { this.watchdog.disposeTurnStreamsOf(match) },
    })
    // The `/` menu's skill rows (see `SkillsService`) need the agent definition
    // and the conversation's workspace root; both arrive as closures.
    this.skills = new SkillsService({
      defOf: agentId => this.defOf(agentId),
      workspaceRoot: dshSessionId => chatWorkspaceRoot(this.sessionWorkspaceResolver, dshSessionId),
    })
    // One Antigravity store-root resolution for BOTH transcript features (the
    // late-output watch and the subagent poll): production reads the launch
    // command line, tests inject the probe seam.
    const agyStoreRootOf = (def: AcpAgentDef): string | undefined =>
      lateOutputProbe === undefined ? agyStoreRoot(def) ?? undefined : lateOutputProbe.storeRoot()
    const polls = createSubagentPollWirings({
      storeRootOf: session => this.storePathOfSession(session, agyStoreRootOf),
      dbPathOf: session => this.storePathOfSession(session, def => openCodeDbPath(def)),
      tuning: () => this.tuning,
      silenceWindows: () => silenceWindowsOf(this.tuning),
    })
    polls.agyPoll.isAgent = def => (lateOutputProbe === undefined ? isAntigravityAgent(def) : lateOutputProbe.isAgent(def))
    // The subagent / background-report cluster (see `SubagentService`) needs
    // the manager's hub, live sessions, state write and ambient windows; every
    // one is passed as a closure so the service never imports this module.
    // The second argument wires the agy child-transcript poll: its silence
    // windows use the SAME derivation as the idle clock (`AgentBridge`).
    this.subagents = new SubagentService({
      hub: this.hub,
      sessions: () => this.registry.sessions(),
      persistAgents: () => this.persistence.persistAgents(),
      ambientTuning: () => this.ambientTuning,
      isExternalLateOutputWatching: session => this.lateOutput.isWatching(session) || this.openCodeLateOutput.isWatching(session),
    }, polls.agyPoll, polls.openCodePoll)
    // The late-output watch reads Antigravity's private transcript (see the
    // plan). Every manager capability arrives as a closure; the probe pair is
    // the test seam, defaults read the launch command line.
    this.lateOutput = new AgyLateOutputService({
      isAgent: def => (lateOutputProbe === undefined ? isAntigravityAgent(def) : lateOutputProbe.isAgent(def)),
      storeRoot: agyStoreRootOf,
      tuning: () => this.tuning,
      host: {
        defOf: agentId => this.defOf(agentId),
        isBusy: session => session.running || hasPromptSlot(session),
        deliver: (session, text, thought, failure) => failure === true ? this.subagents.deliverLateFailure(session, text) : this.subagents.deliverLateReport(session, text, thought),
      },
    })
    this.openCodeLateOutput = new OpenCodeLateOutputService({
      dbPath: def => openCodeDbPath(def),
      tuning: () => this.tuning,
      host: {
        defOf: agentId => this.defOf(agentId),
        isBusy: session => session.running || hasPromptSlot(session),
        deliver: (session, text, failure) => failure === true
          ? this.subagents.deliverLateFailure(session, text, { sourceLabel: "the agent's late output (read from opencode.db)" })
          : this.subagents.deliverLateReport(session, text, undefined, { echoGuard: false, sourceLabel: "the agent's late output (read from opencode.db)" }),
      },
    })
    // The settings / tuning cluster (see `SettingsService`) needs the live
    // bridges a hot write reaches, the tuning object it rewrites, the registry
    // predicate that filters a stale default and the state-file write; every
    // one is passed as a closure so the service never imports this module.
    this.settings = new SettingsService({
      hasAgent: agentId => this.defsMap.has(agentId),
      // The AGENT half only: routing needs to know where a never-bound
      // conversation starts, not which model it starts on. Reading the full
      // answer here would do the catalog work on every route rewrite.
      autoDefaultAgent: () => this.autoDefault.derivedAgentId(),
      bridges: () => this.bridges.values(),
      currentTuning: () => this.tuning,
      replaceTuning: next => { Object.assign(this.tuning, next) },
      persistAgents: () => this.persistence.persistAgents(),
      persistAgentsStrict: () => { this.persistence.persistAgents(true) },
      syncDelegateRegistration: () => { this.delegateRegistration?.sync() },
    })
    // The chat-choice cluster (see `ChatChoiceService`) needs the roster, the
    // catalog reads, the session set, the holder of a session, the two lock
    // readers and the state-file write; every one is a closure so the service
    // never imports this module. The pick map itself is owned by the session
    // registry and passed BY REFERENCE: the lock helpers and the `agents.json`
    // payload read and write it there.
    this.choices = new ChatChoiceService({
      hub: this.hub,
      defOf: agentId => this.defOf(agentId),
      catalogFor: agentId => this.catalog.catalogFor(agentId),
      reasoningMeta: agentId => this.catalog.reasoningMeta(agentId),
      modelReasoning: (agentId, modelValue) => this.catalog.modelReasoning(agentId, modelValue),
      sessions: () => this.registry.sessions(),
      bridgeForSession: session => this.bridgeForSession(session),
      chatAgentFor: dshSessionId => this.registry.chatAgentFor(dshSessionId),
      lockedAgentFor: dshSessionId => this.registry.lockedAgentFor(dshSessionId),
      persistAgents: () => this.persistence.persistAgents(),
    }, this.registry.picks)
    this.autoDefault = new AutoDefaultService({
      roster: () => [...this.defsMap.keys()], catalogFor: agentId => this.catalog.catalogFor(agentId),
      displayedDefaults: agentId => this.choices.displayedChatDefaults(agentId),
      modelReasoning: (id, modelValue) => this.catalog.modelReasoning(id, modelValue),
      persistAgents: () => this.persistence.persistAgents(),
      resolvedDefaultAgent: () => this.settings.resolvedDefaultAgent(),
    }, () => { this.syncDefaultRoute() })    // The session boot / resume cluster (see `SessionBootService`) needs the
    // session records, the process table, the turn-stream index, the picks and
    // the state-file write; every capability arrives as a sibling service or a
    // closure, so it never imports this module.
    this.boot = new SessionBootService({
      hub: this.hub,
      bridgeRegistry: this.bridgeRegistry,
      registry: this.registry,
      choices: this.choices,
      watchdog: this.watchdog,
      persistAgents: () => this.persistence.persistAgents(),
      workspaceResolver: () => this.sessionWorkspaceResolver,
      workspaceOverride: dshSessionId => dshSessionId === undefined ? undefined : localChildRegistry().get(dshSessionId)?.workspaceRoot,
      initLateOutputState: session => this.initLateOutputState(session),
      autoDefault: this.autoDefault,
    })
    // The agent-administration cluster (see `AgentAdminService`) needs the
    // registry, the bridge teardown, the strict state-file write, the live turn
    // list and the event stream; every one is a closure so the service never
    // imports this module. The tombstone / generation maps and the save gate
    // move WITH the service.
    this.admin = new AgentAdminService({
      defOf: agentId => this.defOf(agentId),
      defs: () => [...this.defsMap.values()],
      replaceDef: def => { this.defsMap.set(def.id, def); this.syncDefaultRoute() },
      removeDef: agentId => {
        this.defsMap.delete(agentId)
        // The default agent is a pointer INTO this registry: deleting its
        // target must drop the pointer too, or the file would keep naming a
        // ghost. Same for the request-path bindings and the catalog cache.
        this.settings.forgetAgent(agentId)
        for (const [dshSessionId, model] of routeBindingRegistry().conversations) {
          if (splitAdapterModelId(model).agentId === agentId) routeBindingRegistry().conversations.delete(dshSessionId)
        }
        this.catalog.forgetAgent(agentId)
        // A deletion can change the DERIVED route too — republish it.
        this.syncDefaultRoute()
      },
      hasBridge: agentId => this.bridges.has(agentId) || this.bridgesOf(agentId).length > 0,
      stopAgent: async (agentId, persist = false, keepReleased = true) => {
        // No early return on a missing process slot: delete still has to drop
        // the agent's parked records, and the registry-level stop is a no-op
        // when there is nothing to tear down.
        await this.stopAgent(agentId, persist, keepReleased)
        // `stopAgent` drops every per-scope key; the bare key is the non-A1 /
        // pre-spawn slot and is removed here as well.
        this.bridges.delete(agentId)
        this.bridgeScopes.delete(agentId)
      },
      persistAgents: (strict = false, staged) => { this.persistence.persistAgents(strict, staged) },
      activeTurnViews: () => this.activeTurnViews(),
      // (auth service constructed below, after the admin it does not depend on)
      preSpawnView: def => new AgentBridge(def, this.hub, this.transcriptMax, () => {}).view(),
      publishCatalog: (agentId, withStatus) => {
        if (withStatus) {
          const def = this.defsMap.get(agentId)
          if (def !== undefined) {
            const view = this.bridgeRegistry.aggregateView(def)
            // The aggregate is the agent's state; the view rides along only
            // when a holder exists, exactly as this frame always did.
            this.hub.broadcast({
              type: 'agent/status',
              agentId,
              state: view.state,
              ...(this.bridgesOf(agentId).length === 0 ? {} : { agent: view }),
            })
          }
        }
        this.catalog.broadcastExposure(agentId)
      },
      probeAgentModels: agentId => this.probeAgentModels(agentId),
      revokeInteropAgent: agentId => { this.interopTokens.revokeAgent(agentId) },
      hub: this.hub,
    })
    // The login surface (see `AuthService`): method probes and the
    // `authenticate` call ride the probe scope like catalog probes do, and
    // the last-login record is a strict-persist lightweight write. The def
    // objects are the registry's OWN instances, so the in-place edit is what
    // every live bridge's next request reads. All assembly lives in
    // `createAuthService` — this file only wires.
    this.auth = createAuthService({
      defOf: agentId => this.defOf(agentId),
      bridges: agentId => this.bridgesOf(agentId),
      probeBridge: agentId => this.bridgeFor(agentId, { kind: 'probe' }),
      releaseProbe: agentId => this.pruneProbeBridge(agentId),
      persistAgents: (strict = false) => { this.persistence.persistAgents(strict) },
      publishCatalog: agentId => { this.catalog.broadcastExposure(agentId) },
    })
    // The `agents.json` persistence cluster (see `PersistenceService`) owns the
    // state file itself; each cluster's persisted shape crosses as a reader +
    // an applier, so the file's key order and its absent-when-unwritten rules
    // stay in one place. The roster is shared BY REFERENCE, like the pick map:
    // the loader repairs the same `defsMap` the bridge table routes with.
    this.persistence = new PersistenceService({
      hub: this.hub,
      defs: () => this.defsMap,
      settingsPersisted: () => this.settings.persistedSettings(),
      applyPersistedSettings: parsed => { this.settings.loadPersistedSettings(parsed) },
      conversationsPersisted: () => this.registry.persistedConversations(),
      applyPersistedConversations: choices => {
        for (const [dshSessionId, choice] of choices) this.registry.setChoice(dshSessionId, choice)
        for (const dshSessionId of this.registry.choiceKeys()) this.choices.syncConversationRoute(dshSessionId)
      },
      chatSessionsPersisted: () => this.registry.persistedRows(),
      applyPersistedChatSessions: sessions => {
        for (const session of sessions) {
          this.registry.putSession(session)
          // The transient Antigravity sets are per-agent and not persisted:
          // restore must initialise them like a new / forked session does.
          this.initLateOutputState(session)
          const dshSessionId = session.dshSessionId
          if (dshSessionId === undefined) continue
          const scope: BridgeScope = session.delegatedChild === true || localChildRegistry().has(dshSessionId)
            ? { kind: 'child', dshSessionId }
            : { kind: 'chat', dshSessionId }
          this.bridgeFor(session.agentId, scope).parkReleased(session)
        }
      },
      subagentsPersisted: () => this.subagents.persistedRecords(),
      applyPersistedSubagents: raw => {
        const keep = new Set<string>()
        for (const session of this.registry.sessions()) {
          if (session.dshSessionId !== undefined && lifecycleOf(session) !== 'closed') keep.add(session.dshSessionId)
        }
        for (const dshSessionId of this.registry.choiceKeys()) keep.add(dshSessionId)
        this.subagents.restore(raw, keep)
      },
      lastUsedPersisted: () => this.autoDefault.persistedLastUsed(),
      applyPersistedLastUsed: raw => { this.autoDefault.loadPersistedLastUsed(raw) },
    }, configStoragePath, this.transcriptMax)
    this.persistence.loadPersistedAgents()
    this.catalog.loadPersistedCatalogs()
    // Persisted overrides must reach the tuning the bridges are built from,
    // not just the settings cards' readout.
    this.settings.applyDeadlineTuning()
    this.settings.applyIdleReleaseTuning()
    this.settings.applySkillsMcpTuning()
    // Delegate boot replay: a no-op until the entry wires the registration
    // seam; the entry's ctx.effect then performs the real first sync.
    this.settings.applyDelegateTuning()
    // The request-path rewrite falls back to this default for a conversation
    // the user never bound explicitly. `resolvedDefaultAgent` (explicit, else
    // derived) keeps that promise after the default is CLEARED.
    this.syncDefaultRoute()
  }

  private makeBridge(
    def: AcpAgentDef,
    onConnectionLost: (bridge: AgentBridge, reason: string) => void,
    onCatalog?: (agentId: string, configOptions: unknown, shapeOnly?: boolean) => void,
    onCommands?: (agentId: string, commands: NonNullable<SessionView['availableCommands']>) => void,
    onSessionsDirty?: () => void,
    onForkCapability?: (agentId: string, supported: boolean) => void,
    scope: BridgeScope = { kind: 'agent' },
    onAuthMethods?: (agentId: string, methods: unknown[]) => void,
  ): AgentBridge {
    return new AgentBridge(def, this.hub, this.transcriptMax, onConnectionLost, onCatalog, onCommands, this.tuning, () => this.sessionWorkspaceResolver, onSessionsDirty, onForkCapability, onAuthMethods, bridge => {
      this.bridgeRegistry.publishAgentStatus(bridge.def.id)
      this.bridgeRegistry.noticeBridgeFailure(bridge)
    }, (session, update) => this.subagents.trackSessionBackgroundDispatch(session, update), (session, update) => this.subagents.trackBackgroundDrainText(session, update), (session, status) => {
      // A session teardown that skips `clearAmbientState` must still stop the
      // transcript watch: its writer is the process that is going away. The
      // subagent poll reads the same process's transcripts — same rule.
      this.lateOutput.disarm(session)
      this.openCodeLateOutput.disarm(session)
      this.subagents.disarmFactPolls(session)
      this.subagents.terminalizeSessionDispatches(session, status)
    }, (session, update) => {
      this.subagents.trackFactDispatch(session, this.defsMap.get(session.agentId), update)
    }, () => this.settings.sessionMcpContext(), scope, createInteropBridgeSeam(this.interopTokens, () => this.interopUrlEnsurer, () => advisorToolActive(this.settings.advisorSettings())))
  }

  /** Configured agent definition by id (used by `InteropMcpAccessGate`). */
  defOf(agentId: string): AcpAgentDef | undefined { return this.defsMap.get(agentId) }

  /** Resolve a per-agent store path for a session, or `undefined` for an unknown agent. */
  private storePathOfSession(session: LiveSession, resolve: (def: AcpAgentDef) => string | undefined): string | undefined {
    const def = this.defsMap.get(session.agentId)
    return def === undefined ? undefined : resolve(def)
  }
  /** Register the host loopback HTTP MCP endpoint url ensurer for `dsh-acp-subagents`. */
  setInteropMcpUrl(ensurer?: () => Promise<string | undefined>): void { this.interopUrlEnsurer = ensurer }

  /**
   * Let the host resolve a chat session's workspace root — the sidebar's
   * selected workspace, which the agent's session and its process both run in.
   */
  setSessionWorkspaceResolver(resolver?: SessionWorkspaceResolver): void { this.sessionWorkspaceResolver = resolver }
  setAttachmentResolver(resolver?: unknown): void { this.attachmentResolver = resolver }
  setAcpModeResolver(resolver?: AcpModeResolver): void { this.choices.setAcpModeResolver(resolver) }

  /**
   * Optional host integration: report a detached ACP worker as an EXTERNAL
   * child in the parent chat session's subagent catalog. Display-only — the
   * host renders it as a read-only "external task" row with no child session,
   * activity or continuation. An absent reporter is a no-op.
   */
  setSubagentCatalogReporter(reporter?: SubagentCatalogReporter): void {
    this.subagents.setCatalogReporter(reporter)
  }

  /**
   * Wire the host's chat-agent lookup, so an IDLE background drain can wake its
   * conversation. A CodeBuddy drain runs AFTER the prompt response (its documented
   * `unsolicitedTurn` shape), so under "settle at the response" nothing drives its
   * prose: the manager injects one hidden user message through the host agent's
   * `followup` and the adapter answers it with the collected report (no ACP prompt
   * — the agent already produced the text). Absent resolver: transcript-only.
   */
  setDshAgentResolver(resolver?: (dshSessionId: string) => DshAgentLike | undefined): void {
    this.subagents.setDshAgentResolver(resolver)
  }

  /**
   * Hand one detached worker to the host catalog (see `SubagentService`).
   * Returns whether a reporter handled it; a missing chat id or reporter
   * leaves the dispatch unclaimed so a later wire update can retry.
   */
  reportSubagentCatalog(session: LiveSession, childId: string, label: string): boolean {
    return this.subagents.reportSubagentCatalog(session, childId, label)
  }

  /**
   * Record external-worker lifecycle rows for one conversation (see
   * `SubagentService`). A `subagents/record` frame goes out only when the
   * caller says the status changed; the state file is rewritten once per batch.
   */
  noteSubagentRecords(records: readonly SubagentRecord[], options: { announce: boolean; persist: boolean }): void {
    this.subagents.noteSubagentRecords(records, options)
  }

  /**
   * Terminalize every unfinished dispatch of a SESSION that goes away
   * (close / release / force reset / process death), or of a turn the user
   * cancelled / that failed (see `SubagentService`).
   */
  terminalizeSessionDispatches(
    session: LiveSession,
    status: 'cancelled' | 'unknown',
    onlyIds?: ReadonlySet<string>,
  ): void {
    this.subagents.terminalizeSessionDispatches(session, status, onlyIds)
  }

  /**
   * The plugin's own lifecycle records for one conversation (see
   * `SubagentService.subagentsFor`).
   */
  subagentsFor(dshSessionId: string): SubagentRecord[] {
    return this.subagents.subagentsFor(dshSessionId)
  }

  /**
   * Raw transcript entries for ONE external worker — the detail view's
   * on-demand read (see `SubagentService.subagentsDetail`).
   */
  subagentsDetail(dshSessionId: string, childId: string): SubagentDetailResult {
    return this.subagents.subagentsDetail(dshSessionId, childId)
  }

  /** The agent skills one conversation can use (`agent/skills`; see `SkillsService`). */
  async agentSkills(dshSessionId: string, agentId: string): Promise<AgentSkillsResult> {
    return this.skills.agentSkills(dshSessionId, agentId)
  }

  /**
   * Whether ONE DSH chat session runs the ACP agent preset, asked by chat
   * session id (see `ChatChoiceService.chatSessionAcpMode`, which owns the
   * verdict cache).
   */
  chatSessionAcpMode(dshSessionId: string): boolean {
    return this.choices.chatSessionAcpMode(dshSessionId)
  }

  /**
   * The awaitable form of `chatSessionAcpMode`, served by the `session/chat-list`
   * RPC (see `ChatChoiceService.chatSessionAcpModeAnswer`).
   */
  async chatSessionAcpModeAnswer(dshSessionId: string): Promise<boolean> {
    return this.choices.chatSessionAcpModeAnswer(dshSessionId)
  }

  /** Drop cached ACP-mode verdicts: one session's, or all of them. */
  invalidateAcpMode(dshSessionId?: string): void {
    this.choices.invalidateAcpMode(dshSessionId)
  }

  /**
   * The ACP agent sessions backing one DSH chat session (see
   * `SessionRegistryService.chatSessions`). The composer offers the agent's OWN modes
   * next to the host's Access mode control: "how the agent works" vs "what it may
   * touch", the split that keeps the two from reading as duplicates.
   */
  chatSessions(dshSessionId: string): ChatSessionView[] {
    return this.registry.chatSessions(dshSessionId)
  }

  /**
   * Adopt the ACP side of a branched conversation — the agent's own
   * `session/fork` of the parent's live ACP session, then the child's binding
   * (see `SessionRegistryService.adoptForkedSession`). Failure stays
   * all-or-nothing.
   */
  async adoptForkedSession(childDshSessionId: string, parentDshSessionId: string): Promise<{ sessionId: string; acpSessionId: string }> {
    const adopted = await this.registry.adoptForkedSession(childDshSessionId, parentDshSessionId)
    // A fork is the fourth session-creation point: the child needs the same
    // Antigravity-only transient state a fresh chat session gets.
    for (const session of this.registry.sessionsOf(childDshSessionId)) this.initLateOutputState(session)
    return adopted
  }

  /**
   * Bind one DSH chat session to an ACP agent — the plugin's OWN
   * conversation↔agent mapping, never a host model route. Once the first ACP
   * turn has run the conversation is locked to its agent (see
   * `SessionRegistryService.bindChatAgent`).
   */
  bindChatAgent(dshSessionId: string, agentId: string): void {
    return this.registry.bindChatAgent(dshSessionId, agentId)
  }

  /** The ACP agent a chat session was last pointed at (see `SessionRegistryService`). */
  chatAgentFor(dshSessionId: string): string | undefined {
    return this.registry.chatAgentFor(dshSessionId)
  }

  /** The agent a conversation is LOCKED to, if its first ACP turn has run (see `SessionRegistryService`). */
  lockedAgentFor(dshSessionId: string): string | undefined {
    return this.registry.lockedAgentFor(dshSessionId)
  }

  /**
   * The conversation's persisted pick (agent + model + thought level), readable
   * BEFORE the conversation has ever run a turn (see
   * `ChatChoiceService.chatChoice`).
   */
  chatChoice(dshSessionId: string): AcpConversationChoice | undefined {
    return this.choices.chatChoice(dshSessionId)
  }

  /**
   * Record one field of a conversation's pick and persist it. Kept as the
   * manager's receipt for the picker tests, which drive it through an
   * `unknown` cast; the single-write-path rule lives in
   * `ChatChoiceService.patchChatChoice`.
   */
  patchChatChoice(
    dshSessionId: string,
    patch: Partial<AcpConversationChoice>,
  ): void {
    this.choices.patchChatChoice(dshSessionId, patch)
  }

  /** Switch the bound agent's model for one chat session (`agentId@choice`). */
  async setChatSessionModel(dshSessionId: string, modelId: string): Promise<void> {
    return this.choices.setChatSessionModel(dshSessionId, modelId)
  }

  /**
   * Switch the reasoning effort for one chat session (see
   * `ChatChoiceService.setChatSessionEffort`).
   */
  async setChatSessionEffort(dshSessionId: string, effort: string | undefined, agentId?: string): Promise<void> {
    return this.choices.setChatSessionEffort(dshSessionId, effort, agentId)
  }

  /**
   * Set one of the agent's EXTRA config options for one chat session (see
   * `ChatChoiceService.setChatSessionConfig`).
   */
  async setChatSessionConfig(dshSessionId: string, configId: string, value: string | boolean, agentId?: string): Promise<void> {
    return this.choices.setChatSessionConfig(dshSessionId, configId, value, agentId)
  }

  /**
   * Every ACP session's transcript that belongs to one DSH chat session — the
   * conversation's REAL agent stream view tab (see
   * `SessionRegistryService.chatTranscripts`). Read-only: it never spawns and
   * never resumes.
   */
  chatTranscripts(dshSessionId: string, afterSeq?: number): ChatTranscriptView[] {
    return this.registry.chatTranscripts(dshSessionId, afterSeq)
  }

  /**
   * Switch one chat-bound session's ACP mode (see
   * `ChatChoiceService.setChatSessionMode`).
   */
  async setChatSessionMode(dshSessionId: string, modeId: string, agentId?: string): Promise<void> {
    return this.choices.setChatSessionMode(dshSessionId, modeId, agentId)
  }

  /**
   * Bring one chat conversation's released session back on the USER's explicit
   * gesture (see `SessionBootService.resumeChatSession`).
   */
  async resumeChatSession(dshSessionId: string): Promise<void> {
    return this.boot.resumeChatSession(dshSessionId)
  }

  /** Wire the harness's preset roster (`ctx.agentPresets`) into `presetStatus` (see `SettingsService`). */
  setPresetRosterReader(reader?: () => Promise<readonly RosterPresetRow[] | undefined>): void {
    this.settings.setPresetRosterReader(reader)
  }

  /** Read-only state of the ACP-mode preset in the harness's own roster (see `SettingsService`). */
  async presetStatus(): Promise<AcpPresetStatus | undefined> {
    return this.settings.presetStatus()
  }

  /** The installed package's version (the settings page's badge). */
  pluginVersion(): string {
    return this.settings.pluginVersion()
  }

  /** Failure diagnostics (see `DiagnosticsFacade`). ONE accessor, because this file is under the line-count ratchet. */
  get diagnosticsFacade(): DiagnosticsFacade { return this.diagnostics }

  /** Wire the built-in updater (host entry only; absent in pure tests). */
  setUpdateService(service?: UpdateService): void {
    this.settings.setUpdateService(service)
  }

  /** Registry check for the settings card; `unsupported` when no updater is wired. */
  async pluginUpdateCheck(): Promise<PluginUpdateState> {
    return this.settings.pluginUpdateCheck()
  }

  /** Delegate one install to the host plugin manager; never touches files itself. */
  async pluginUpdateApply(version: string): Promise<PluginUpdateState> {
    return this.settings.pluginUpdateApply(version)
  }

  /** One version's release notes for the update card's preview (see `SettingsService`). */
  async pluginReleaseNotes(version: string, refresh = false): Promise<PluginReleaseNotes> {
    return this.settings.pluginReleaseNotes(version, refresh)
  }

  // ---- Turn watchdog & turn-stream index (owned by `TurnWatchdogService`) ----

  /**
   * Thin delegates: the controller index, stall watchdog, live-turn reads and
   * tuning snapshots live in `turn-watchdog-service.ts`; names and signatures stay
   * put because the adapter, the RPC handlers, the save gate and the tests call
   * them on the manager.
   */
  turnStreamFor(dshSessionId: string): TurnStreamController | undefined {
    return this.watchdog.turnStreamFor(dshSessionId)
  }

  rememberTurnStream(dshSessionId: string, controller: TurnStreamController): void {
    this.watchdog.rememberTurnStream(dshSessionId, controller)
  }

  forgetTurnStream(controller: TurnStreamController): void {
    this.watchdog.forgetTurnStream(controller)
  }


  get ambientTuning(): { quietMs: number; maxMs: number } {
    return this.watchdog.ambientTuning
  }

  get backgroundTuning(): { taskMaxMs: number; toolMaxMs: number; ceilingMs: number; graceMs: number } {
    return this.watchdog.backgroundTuning
  }

  pendingPermissionViews(): PendingPermissionView[] { return this.watchdog.pendingPermissionViews() }
  pendingElicitationViews(): PendingElicitationView[] { return this.watchdog.pendingElicitationViews() }

  hasActiveTurns(): boolean {
    return this.watchdog.hasActiveTurns()
  }

  activeTurnViews(): ActiveTurnView[] {
    return this.watchdog.activeTurnViews()
  }

  noteSessionBurst(session: LiveSession, outputTokens: number, burstMs: number): void {
    this.watchdog.noteSessionBurst(session, outputTokens, burstMs)
  }

  // ---- Archive release (owned by `ArchiveReleaseService`) ----

  /**
   * Thin delegates: the host's archiving waterfalls call these on the manager,
   * while the facts, the stop and the parking decision live in
   * `archive-release-service.ts`. Names and signatures stay put.
   */
  archiveActivityFacts(dshSessionId: string): { acpSessionId: string }[] {
    return this.archive.archiveActivityFacts(dshSessionId)
  }

  cancelArchivedSession(dshSessionId: string): void {
    this.archive.cancelArchivedSession(dshSessionId)
  }

  releaseArchivedSession(dshSessionId: string): 'released' | 'busy' | 'none' | 'unsupported' {
    return this.archive.releaseArchivedSession(dshSessionId)
  }

  // ---- Agent-definition administration (owned by `AgentAdminService`) ----

  /**
   * Thin delegates: the RPC handlers, the settings page and the tests call
   * these on the manager, but the tombstone / generation bookkeeping and the
   * save gate live in `agent-admin-service.ts`. Names and signatures stay put.
   */

  /**
   * Wire the profile-save gate (host entry only), exposed as the `acpSaveGate`
   * service so `dsh-settings` / `dsh-hmr` can ask before they write or replace the
   * plugin; absent in pure bridge tests, where the RPC surface answers "save now".
   */
  setSaveGate(gate?: AcpSaveGate): void {
    this.admin.setSaveGate(gate)
  }

  /** Current gate state; the RPC/SSE surface and the settings page read it. */
  saveGateStatus(): SaveGateStatus {
    return this.admin.saveGateStatus()
  }

  /**
   * Global explicit "强制保存": execute EVERY queued write now.
   *
   * The only caller of {@link AcpSaveGate.forceFlush}. A per-agent `agent/save`
   * with `mode: 'force'` deliberately does NOT come here: that gesture was
   * approved from one agent's dialog and may only drop that agent's own write.
   */
  async saveGateFlush(): Promise<SaveGateFlushResult> {
    return this.admin.saveGateFlush()
  }

  /** Cancel one label's held write (the settings form's "I kept editing" path). */
  saveGateCancel(label: string): number {
    return this.admin.saveGateCancel(label)
  }

  /** Re-run a failed/expired held write (the failure banner's retry gesture). */
  saveGateRetry(label: string): boolean {
    return this.admin.saveGateRetry(label)
  }

  /** Host query: wait bounded for the ACP plane to become idle. */
  async saveGateWaitIdle(timeoutMs?: number): Promise<boolean> {
    return this.admin.saveGateWaitIdle(timeoutMs)
  }

  /** Auto-spawning probes are suppressed under test runners so suites stay deterministic. */
  private readonly autoProbeEnabled = process.env.VITEST === undefined && process.env.NODE_ENV !== 'test'

  // ---- Model catalog (owned by `ModelCatalogService`) ----

  /**
   * Thin delegates to the catalog service: the model catalog / probe cluster lives
   * in `catalog-service.ts`, but these entry points are part of the manager's public
   * surface (RPC handlers, the LLM adapter and tests read them).
   */
  catalogFor(agentId: string): AcpAgentCatalog | undefined {
    return this.catalog.catalogFor(agentId)
  }

  cachedAgentModels(agentId: string): AgentProbeModelsResult | undefined {
    return this.catalog.cachedAgentModels(agentId)
  }
  agentUsage(agentId: string, refresh = false): Promise<AgentUsageResult> { return this.usage.get(agentId, refresh) }
  async probeAgentModels(agentId: string, model?: string): Promise<AgentProbeModelsResult> {
    return this.catalog.probeAgentModels(agentId, model)
  }

  bootstrapCatalogs(): void {
    this.catalog.bootstrapCatalogs()
  }

  agentCatalog(agentId: string): AgentCatalogResult {
    return this.catalog.agentCatalog(agentId)
  }

  resolveAdapterModel(provider: string, model: string): LlmResolvedModelInfo {
    return this.catalog.resolveAdapterModel(provider, model)
  }

  // ---- Bridge registry & lifecycle (owned by `BridgeRegistryService`) ----

  /**
   * Thin delegates: the process table, the stop gate, the status aggregate and
   * the teardown paths live in `bridge-registry-service.ts`. The RPC handlers,
   * the adapter and the tests call these on the manager, so their signatures
   * stay put.
   */
  private bridgeFor(agentId: string, scope: BridgeScope): AgentBridge { return this.bridgeRegistry.bridgeFor(agentId, scope) }
  private bridgesOf(agentId: string): AgentBridge[] { return this.bridgeRegistry.bridgesOf(agentId) }
  private keyOfBridge(bridge: AgentBridge): string | undefined { return this.bridgeRegistry.keyOfBridge(bridge) }
  private bridgeOwning(agentId: string, sessionId: string): AgentBridge | undefined { return this.bridgeRegistry.bridgeOwning(agentId, sessionId) }
  private bridgeForSession(session: LiveSession): AgentBridge { return this.bridgeRegistry.bridgeForSession(session) }
  private pruneBridge(key: string): void { this.bridgeRegistry.pruneBridge(key) }

  /**
   * Release one agent's probe-scope bridge (the catalog probe and the login
   * probe share this shape): prune the scoped key, then sweep the bare
   * `${agentId}\u0000probe` key in case `allowChatDelegate` was toggled
   * mid-probe and the holder was registered under the other keying.
   *
   * A deleted definition has no `command` left to key from, so the shared-slot
   * key (a probe on a non-isolated agent folds onto the bare id) and the
   * isolated probe key are both swept by name — the two possibilities the
   * definition would have chosen between.
   */
  private pruneProbeBridge(agentId: string): void {
    const def = this.defsMap.get(agentId)
    if (def === undefined) this.pruneBridge(agentId)
    else this.pruneBridge(bridgeKey(def, { kind: 'probe' }, { advisorTool: advisorToolActive(this.settings.advisorSettings()) }))
    this.pruneBridge(`${agentId}\u0000probe`)
  }
  private async locateOrResume(sessionId: string): Promise<{ bridge: AgentBridge; session: LiveSession }> { return this.bridgeRegistry.locateOrResume(sessionId) }

  agentViews(): AgentView[] {
    return this.bridgeRegistry.agentViews()
  }

  async stopAgent(agentId: string, persist = true, keepReleased = true): Promise<void> {
    return this.bridgeRegistry.stopAgent(agentId, persist, keepReleased)
  }

  /** On-demand idle release behind `acp_release` (see `BridgeRegistryService.releaseIdle`). */
  releaseIdleProcesses(agentId?: string): BridgeReleaseReport {
    return this.bridgeRegistry.releaseIdle(agentId)
  }

  /** Park one conversation's agent process on the user's gesture (see `BridgeRegistryService.releaseChatSession`). */
  releaseChatSession(dshSessionId: string): ChatReleaseResult { return this.bridgeRegistry.releaseChatSession(dshSessionId) }

  async shutdownAll(): Promise<void> {
    this.childWatchdog?.dispose()
    return this.bridgeRegistry.shutdownAll().finally(() => { this.registry.dispose() })
  }

  /** Host-agent detection: the registry snapshot is the only input. */
  async detectAgents(): Promise<DetectedAgentInfo[]> {
    return this.admin.detectAgents()
  }

  /** Run one agent's verified install command (the settings row's install gesture). */
  async installAgent(agentId: string, expectedCommand?: string): Promise<AgentInstallResult> {
    return this.admin.installAgent(agentId, expectedCommand)
  }

  /** Save one definition; the gate semantics live in `AgentAdminService.saveAgent`. */
  async saveAgent(def: AcpAgentDef, mode: AgentSaveMode = 'direct'): Promise<AgentSaveResult> {
    const result = await this.admin.saveAgent(def, mode)
    this.delegateRegistration?.sync() // the roster (id / title) must reach the NEXT request header
    return result
  }

  /** Lightweight model-visibility update: no process restart. */
  async setExposedModels(agentId: string, exposedModels: readonly string[] | undefined): Promise<void> {
    return this.admin.setExposedModels(agentId, exposedModels)
  }

  /** Toggle auto-discovery of newly published models; no process restart. */
  async setAutoDiscoverModels(agentId: string, autoDiscoverModels: boolean): Promise<void> {
    return this.admin.setAutoDiscoverModels(agentId, autoDiscoverModels)
  }

  async setNativeVisible(agentId: string, nativeVisible: boolean): Promise<void> { return this.admin.setNativeVisible(agentId, nativeVisible) }
  async setChatDelegate(agentId: string, allowChatDelegate: boolean): Promise<void> { return this.admin.setChatDelegate(agentId, allowChatDelegate) }
  async setSkillsMcp(agentId: string, skillsMcpEnabled: boolean): Promise<void> { return this.admin.setSkillsMcp(agentId, skillsMcpEnabled) }
  async setSharedMcpAgent(agentId: string, sharedMcpEnabled: boolean): Promise<void> { return this.admin.setSharedMcp(agentId, sharedMcpEnabled) }

  /** Per-agent default chat mode; in-place edit, strictly persisted, no restart. */
  async setDefaultMode(agentId: string, defaultMode?: string): Promise<void> {
    return this.admin.setDefaultMode(agentId, defaultMode)
  }

  /** Login panel release preference; in-place edit, strictly persisted, no restart. */
  async setRegion(agentId: string, region?: AcpAuthRegion): Promise<void> {
    return this.admin.setRegion(agentId, region)
  }

  /** Delete one definition and every pointer into it. */
  async deleteAgent(agentId: string): Promise<void> {
    await this.admin.deleteAgent(agentId)
    this.delegateRegistration?.sync()
  }

  /** Probe a throwaway process built from raw form values. */
  async testAgent(def: AcpAgentDef): Promise<AgentTestResult> {
    return this.admin.testAgent(def)
  }

  // ---- /acp RPC face (owned by `BridgeRpcService`) ----

  /**
   * Thin delegates: the `/acp` session / turn / permission RPCs live in
   * `bridge-rpc-service.ts`. `dispatchRpc` and the tests call these on the
   * manager, so their names and signatures stay put.
   */
  async startSession(agentId: string, cwd: string | undefined, opts?: AcpStartSessionOpts): Promise<{ sessionId: string; cwd: string }> {
    return this.rpc.startSession(agentId, cwd, opts)
  }

  async prompt(sessionId: string, prompt: string | ContentBlock[]): Promise<{ turnId: string }> {
    return this.rpc.prompt(sessionId, prompt)
  }

  /** The late answer landed (or failed): the turn is no longer an orphan. */
  private clearOrphanPrompt(session: LiveSession, turnGen: number): void {
    this.rpc.clearOrphanPrompt(session, turnGen)
  }

  async cancel(sessionId: string): Promise<void> {
    return this.rpc.cancel(sessionId)
  }

  async closeSession(sessionId: string): Promise<void> {
    return this.rpc.closeSession(sessionId)
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    return this.rpc.setMode(sessionId, modeId)
  }

  async setConfigOption(sessionId: string, configId: string, value: string | boolean): Promise<void> {
    return this.rpc.setConfigOption(sessionId, configId, value)
  }

  respondPermission(requestId: string, optionId: string | undefined, answers?: PermissionAnswersInput): Promise<void> {
    return this.rpc.respondPermission(requestId, optionId, answers)
  }
  respondElicitation(requestId: string, outcome: ElicitationOutcome): void { this.rpc.respondElicitation(requestId, outcome) }

  transcript(sessionId: string, afterSeq: number | undefined): { session: unknown; entries: Array<{ seq: number; update: unknown }> } {
    return this.rpc.transcript(sessionId, afterSeq)
  }

  sessions(): unknown[] {
    return this.rpc.sessions()
  }

  /** The EXPLICIT default only — a derived fallback must never reach the badge. */
  defaultAgent(): string | undefined { return this.settings.defaultAgent() }
  /** The derived route (no explicit default) + the ONE `defaultModel` writer. */
  autoDefaultAgent(): AutoDefaultAnswer { return this.autoDefault.autoDefault() }
  syncDefaultRoute(): void { routeBindingRegistry().defaultModel = this.autoDefault.resolvedDefaultAgent() }  async setDefaultAgent(agentId: string | undefined): Promise<void> {
    await this.settings.setDefaultAgent(agentId); this.syncDefaultRoute()
  }
  /** The agent tag's halo preference (composer display, plugin-private). */
  tagHalo(): AcpTagHalo {
    return this.settings.tagHalo()
  }
  async setTagHalo(halo: AcpTagHalo): Promise<void> {
    return this.settings.setTagHalo(halo)
  }

  /** Whether generated NTR session titles carry the badge (settings page toggle). */
  sessionTitlePrefix(): boolean {
    return this.settings.sessionTitlePrefix()
  }

  async setSessionTitlePrefix(value: boolean): Promise<void> {
    return this.settings.setSessionTitlePrefix(value)
  }

  /** Declare the deployment baseline for the idle-release window (see `SettingsService`). */
  setConfiguredIdleRelease(idleTimeoutMs: number | undefined): void {
    this.settings.setConfiguredIdleRelease(idleTimeoutMs)
  }

  /** Declare the deployment baseline for the approval deadline (see `SettingsService`). */
  setConfiguredApprovalDeadlines(values: Partial<Record<ApprovalDeadlineKey, number>>, mode?: PermissionTimeoutMode): void {
    this.settings.setConfiguredApprovalDeadlines(values, mode)
  }

  /** The approval deadline in force, plus the facts that explain it (see `SettingsService`). */
  approvalDeadlines(): AcpApprovalDeadlines {
    return this.settings.approvalDeadlines()
  }

  /** The idle-release window in force, plus the deployment baseline (see `SettingsService`). */
  idleRelease(): AcpIdleRelease {
    return this.settings.idleRelease()
  }

  /** Write the idle-release window (hot; see `SettingsService`). */
  async setIdleRelease(idleTimeoutMs: number | undefined, reset = false): Promise<void> {
    return this.settings.setIdleRelease(idleTimeoutMs, reset)
  }

  /** Write the approval deadline or mode (hot; see `SettingsService`). */
  async setApprovalDeadlines(patch: ApprovalDeadlinePatch, reset = false): Promise<void> {
    return this.settings.setApprovalDeadlines(patch, reset)
  }

  // ---- delegate face (settings + session policy; the registration seam is wired by the entry) ----

  delegateSettings(): AcpDelegateSettings | undefined { const s = this.settings.delegateSettings(); return { ...s, toolAvailable: this.delegateRegistration?.toolAvailable ?? false, restrictAvailable: this.delegateRegistration?.restrictAvailable ?? false, ...(this.delegateRegistration?.continuableAvailable === undefined ? {} : { continuableAvailable: this.delegateRegistration.continuableAvailable }) } }

  setDelegateSettings(patch: DelegateSetPayload): Promise<void> { return this.settings.setDelegateSettings(patch) }

  advisorSettings(): AcpAdvisorSettings { return this.settings.advisorSettings() }
  setAdvisorSettings(patch: AcpAdvisorPatch): Promise<void> { return this.settings.setAdvisorSettings(patch) }

  setConfiguredDelegate(config: AcpDelegateConfig | undefined): void { this.settings.setConfiguredDelegate(config) }

  delegateConfig(): { guidance: DelegateGuidance; timeoutMs: number; defaultAgent?: string; agentDefaults: Record<string, AcpDelegateAgentDefaults> } { const { guidance, timeoutMs, defaultAgent, agentDefaults } = this.settings.delegateSettings(); return { guidance, timeoutMs, ...(defaultAgent === undefined ? {} : { defaultAgent }), agentDefaults: agentDefaults ?? {} } }

  sessionOptions(sessionId: string): DelegateLiveOptions | undefined { const session = this.bridgeRegistry.tryLocate(sessionId)?.session; return session === undefined ? undefined : { configOptions: session.configOptions, ...(session.modes === undefined ? {} : { modes: { availableModes: session.modes.availableModes ?? [] } }) } }

  setPermissionPolicy(sessionId: string, policy: AcpDelegatePolicy): void { this.rpc.setPermissionPolicy(sessionId, policy) }

  setDelegateRegistration(reg: { sync(): void; readonly toolAvailable: boolean; readonly restrictAvailable: boolean; readonly continuableAvailable?: boolean }): void { this.delegateRegistration = reg }

  skillsMcpEnabled(): boolean { return this.settings.skillsMcpEnabled() }
  async setSkillsMcpEnabled(value: boolean): Promise<void> { return this.settings.setSkillsMcpEnabled(value) }
  setHostMcpReader(reader?: () => HostMcpSnapshot): void { this.settings.setHostMcpReader(reader) }
  sharedMcp(): AcpSharedMcpSettings { return this.settings.sharedMcp() }
  async setSharedMcp(patch: SharedMcpSetPayload): Promise<void> { return this.settings.setSharedMcp(patch) }

  /**
   * External-worker lifecycle records plus the idle-drain report wake-ups.
   * Owned by {@link SubagentService}; the manager keeps the public entry points
   * (RPC handlers, the adapter and tests read them here) as thin delegates.
   */
  private readonly subagents: SubagentService
  /**
   * The Antigravity transcript watch (see `docs/plan/archive/antigravity-late-output.md`):
   * armed by a chat turn that ended on its own, disarmed at every lifecycle
   * boundary and by the bridge teardown. It only DELIVERS; it never closes a
   * turn, kills a process or changes `running`.
   */
  private readonly lateOutput: AgyLateOutputService
  private readonly openCodeLateOutput: OpenCodeLateOutputService
  private sessionWorkspaceResolver?: SessionWorkspaceResolver
  private attachmentResolver?: unknown

  // ---- Session boot & resume (owned by `SessionBootService`) ----

  /**
   * Thin delegates: the chat acquisition, the stalled-turn reclaim and the
   * steer's cancel-then-resend gate live in `session-boot-service.ts`.
   * `streamPrompt`, the RPC face and the tests call these on the manager, so
   * their names and signatures stay put.
   */
  async getOrCreateDshSession(dshSessionId: string | undefined, agentId: string, cwd?: string): Promise<LiveSession> {
    return this.boot.getOrCreateDshSession(dshSessionId, agentId, cwd)
  }

  private async prepareStalledSession(session: LiveSession): Promise<{ ok: true; reset?: boolean } | { ok: false; message: string }> {
    return this.boot.prepareStalledSession(session)
  }

  private async reclaimChatPrompt(
    session: LiveSession,
    controller: TurnStreamController,
    signal?: AbortSignal,
  ): Promise<'ok' | 'aborted'> {
    return this.boot.reclaimChatPrompt(session, controller, signal)
  }

  async *streamPrompt(options: GenerateOptions, preparedDefaultEffort?: string | null): AsyncIterable<StreamChunk> {
    // Explicit bindings outrank replayed headers; a locked conversation keeps
    // the agent holding its context, with its persisted model as the fallback.
    const lockedTo = options.sessionId === undefined ? undefined : this.lockedAgentFor(options.sessionId)
    const routed = options.sessionId === undefined ? undefined : this.choices.conversationRouteModel(options.sessionId)
    const model = options.sessionId === undefined
      ? options.model
      : lockedTo !== undefined
        ? (routed !== undefined && splitAdapterModelId(routed).agentId === lockedTo
          ? routed
          : this.choices.chatChoice(options.sessionId)?.modelId ?? lockedTo)
        : routed ?? options.model
    const { agentId, choice: requestedChoice } = splitAdapterModelId(model)
    let choice = requestedChoice
    const def = this.defsMap.get(agentId)
    if (def === undefined) {
      yield {
        type: 'finish',
        reason: { kind: 'error', failure: { message: `acp: agent "${agentId}" is not configured`, code: 'unknown_agent' } },
      }
      return
    }

    // Auxiliary host calls ride the logged route but must never spend an ACP turn.
    if (options.purpose !== undefined) {
      // Answer a parseable title locally; no ACP turn/session is spent. The
      // placeholder supports hosts whose title fallback never fires (issue #11).
      if (options.purpose === 'session-title') {
        const title = extractSessionTitlePlaceholder(
          options.messages ?? [],
          this.settings.sessionTitlePrefix() ? SESSION_TITLE_PREFIX : '',
        )
        if (title !== undefined) {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: title }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: title } }
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
      }
      // Compaction and unparseable titles stay refused before spawning anything,
      // preserving the host's fallback path.
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            message: `acp: "${options.purpose}" is an auxiliary harness call, not a conversation turn — an ACP agent cannot serve it`,
            code: 'unsupported_purpose',
          },
        },
      }
      return
    }

    // Anonymous model calls are host-internal: forwarding would spend a hidden
    // ACP turn with tools. Real chats have a session id; title/compaction have
    // `purpose` and were handled above.
    if (!options.sessionId) {
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            message: 'acp: host-internal auxiliary model calls without a session are not forwarded to the ACP agent',
            code: 'unsupported_auxiliary_call',
          },
        },
      }
      return
    }

    // An idle background drain became a chat turn: answer its collected report
    // locally rather than send a second prompt. A lost report still closes here
    // with a notice; falling through would duplicate the last real message.
    const wake = backgroundReportOf(options.messages ?? [])
    if (wake !== undefined) {
      const text = wake.kind === 'report' ? wake.text : BACKGROUND_REPORT_LOST_TEXT
      // A replay of an Antigravity late report is about to reach the user: from
      // here the echo guard may swallow the SAME text the agent replays on the
      // next prompt. Only the step that actually yields the report records it —
      // a wake the FIFO skipped shows nothing, so its next replay must show the
      // old answer again (fail-open, never a double swallow).
      if (wake.kind === 'report') {
        const late = this.registry.sessionAt(options.sessionId, agentId)
        if (late !== undefined) {
          const pending = late.pendingLateEcho
          if (pending !== undefined && pending.report === text) {
            // The guard key is the UNMARKED truncated prefix: the agent replays
            // the original answer, never our truncation marker. The record is
            // event-bound from here: the next turn's close retires it.
            late.lateEcho = { text: pending.guard, thought: pending.thought, at: Date.now() }
            late.pendingLateEcho = undefined
          }
        }
      }
      if (wake.kind === 'lost') {
        this.hub.broadcast({
          type: 'agent/notice',
          agentId,
          level: 'info',
          text: 'acp: a background report wake arrived without its report; answering locally (the full output is in the ACP transcript view)',
        })
      }
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }

    // A segmented tool-bearing turn arrives as MANY driver steps. The host
    // loop starts a next step whenever the settled assistant message contains
    // `tool-call` blocks — which is exactly what the ACP agent's cards are —
    // feeding it the staged tool results. Each such step RESUMES the same
    // in-flight `session/prompt` from the transcript cursor: nothing is sent
    // to the ACP agent (it runs its own loop inside ONE prompt call — see
    // `isAcpToolContinuation` and docs/acp-convergence.md §1.7).
    if (isAcpToolContinuation(options.messages ?? [])) {
      const controller = options.sessionId === undefined ? undefined : this.turnStreamFor(options.sessionId)
      if (controller === undefined || controller.stale) {
        // No in-flight turn of ours owns these staged results (a foreign
        // continuation, or one that outlived its turn): answer with one
        // closing message instead of touching the agent.
        const line = `\n[dsh-ntr] this conversation has no in-flight ACP turn to resume; the tool details are in the ACP transcript view.\n`
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: line }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: line } }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      const segment = controller.startSegment()
      const onAbort = () => {
        // Same rule as the main turn's abort: an abort must never CREATE a
        // process, and a missing owner means there is nothing left to cancel
        // (a stop in flight or a rolled-back first turn).
        const owner = this.bridgeOwning(controller.session.agentId, controller.session.sessionId)
        if (owner !== undefined) void owner.cancel(controller.session)
        controller.abortActiveSegment()
      }
      if (options.signal?.aborted) onAbort()
      else options.signal?.addEventListener('abort', onAbort, { once: true })
      try {
        yield* segment.queue
      } finally {
        options.signal?.removeEventListener('abort', onAbort)
        // The FINAL continuation step retires the controller: settle ran, this
        // segment closed, and no further continuation can come for its cards.
        if (controller.hasSettled && segment.finished) controller.dispose()
      }
      return
    }

    // Forward the person's own words: the host folds its context sections
    // (AGENTS.md digest, skill catalog, runtime snapshot) after the claimed user
    // batch precisely so a consumer can tell them apart by `source` — see
    const workspaceRoot = chatWorkspaceRoot(this.sessionWorkspaceResolver, options.sessionId)
    const defaultReadFile = (p: string) => {
      try {
        if (existsSync(p)) return readFileSync(p)
        if (workspaceRoot !== undefined && !isAbsolutePath(p)) {
          const joined = join(workspaceRoot, p)
          if (existsSync(joined)) return readFileSync(joined)
        }
      } catch {}
      return undefined
    }

    const resolver = this.attachmentResolver
    const attachmentContext = resolver !== undefined && typeof resolver === 'object' && resolver !== null
      ? Object.assign(Object.create(resolver), {
          readFile: (p: string) => {
            if (typeof (resolver as { readFile?: unknown }).readFile === 'function') {
              try {
                const res = (resolver as { readFile: (p: string) => unknown }).readFile(p)
                if (res !== undefined) return res
              } catch {}
            }
            return defaultReadFile(p)
          },
        })
      : {
          readFile: defaultReadFile,
        }

    const selection = selectForwardPrompt(options.messages ?? [], attachmentContext, { allowInteropMessages: this.childForward !== undefined })
    if (selection.kind === 'no-user-input') {
      // An injected-context wake: nothing the user said, nothing to send.
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if (selection.kind === 'empty') {
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: { message: 'acp: this request carries no user message to forward', code: 'empty_prompt' },
        },
      }
      return
    }

    let childAdmission: ChildPromptAdmission | undefined
    if (this.childForward !== undefined) {
      childAdmission = this.childForward.admit(options, selection)
      if (childAdmission?.kind === 'deny') {
        yield {
          type: 'finish',
          reason: { kind: 'error', failure: { message: childAdmission.message, code: childAdmission.code } },
        }
        return
      }
    }

    // Capture BEFORE `getOrCreateDshSession`: boot/resume/`config_option_update` can move `modelDefaultEffort`.
    const defaultEffortAtStart = preparedDefaultEffort === undefined ? this.choices.modelDefaultEffort(agentId) : (preparedDefaultEffort ?? undefined)
    let session: LiveSession
    // Reclaim an orphaned prompt before acquiring the same session key.
    const stalled = this.registry.sessionAt(options.sessionId, agentId)
    if (stalled !== undefined && stalled.orphanPromptTurnSeq !== undefined) {
      const prepared = await this.prepareStalledSession(stalled)
      if (!prepared.ok) {
        yield {
          type: 'finish',
          reason: { kind: 'error', failure: { message: prepared.message, code: 'agent_unresponsive' } },
        }
        return
      }
    }
    try {
      session = await this.getOrCreateDshSession(options.sessionId, agentId)
    } catch (err) {
      yield {
        type: 'finish',
        reason: { kind: 'error', failure: { message: describeError(err), code: 'session_init_failed' } },
      }
      return
    }
    if (childAdmission?.kind === 'allow') {
      try {
        await this.childSessionSetup?.(session, childAdmission.childId)
      } catch (err) {
        const code = typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : 'session_init_failed'
        if (session.provisionalLock === true) this.registry.rollbackFirstTurn(session)
        yield { type: 'finish', reason: { kind: 'error', failure: { message: describeError(err), code } } }
        return
      }
      choice = session.choice
    }
    const repromptSession = childAdmission?.kind === 'allow' ? session : undefined
    const pendingReprompt = repromptSession === undefined ? undefined : this.childReprompts.matching(repromptSession, selection.id)
    let replacementPartialText = pendingReprompt?.partialText

    // Refuse a stale pick before spending a turn; keep its name in the error.
    const blockedModel = this.choices.staleModelChoice(session, choice)
    if (blockedModel !== undefined) {
      // A zero-output first turn hands the conversation back.
      if (session.provisionalLock === true) this.registry.rollbackFirstTurn(session)
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            message: `acp: the selected model "${blockedModel}" is not offered by agent "${agentId}" any more; choose another model and send again`,
            code: 'model_unavailable',
          },
        },
      }
      return
    }

    const hasImages = (selection.images?.length ?? 0) > 0 || (selection.content?.some(b => b.type === 'image') ?? false)
    if (hasImages && this.bridgeForSession(session).initResult?.agentCapabilities?.promptCapabilities?.image !== true) {
      if (session.provisionalLock === true) this.registry.rollbackFirstTurn(session)
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            message: `acp: agent "${agentId}" does not support image input`,
            code: 'image_unsupported',
          },
        },
      }
      return
    }

    // An aborted turn still occupies the agent slot until cancel is acknowledged.
    let claim = await this.bridgeForSession(session).claimTurn(session)
    if (!claim.ok) {
      const localReprompt = childAdmission?.kind === 'allow' && pendingReprompt !== undefined
      const chatController = options.sessionId !== undefined && (claim.reason === 'busy' || localReprompt)
        ? this.turnStreamFor(options.sessionId)
        : undefined
      const controllerMatches = chatController !== undefined && !chatController.stale && chatController.session === session
      if (options.sessionId !== undefined && (controllerMatches || (localReprompt && claim.reason === 'unsettled'))) {
        // Only a local child's replacement carries the interrupted text; an
        // ordinary chat prompt must stay exactly the person's words.
        if (chatController !== undefined && controllerMatches && replacementPartialText === undefined && childAdmission?.kind === 'allow') {
          replacementPartialText = chatController.handoffText
        }
        const reclaimed = controllerMatches
          ? await this.reclaimChatPrompt(session, chatController, options.signal)
          : await this.boot.waitForSettleGate(session, options.signal)
        if (reclaimed === 'aborted') {
          if (repromptSession !== undefined) this.childReprompts.clear(repromptSession)
          yield {
            type: 'finish',
            reason: { kind: 'aborted', failure: { message: 'aborted', code: 'ABORTED' } },
          }
          return
        }
        // A zero-output first turn closed and forgot its provisional session.
        if (lifecycleOf(session) !== 'live') {
          try {
            session = await this.getOrCreateDshSession(options.sessionId, agentId)
          } catch (err) {
            if (repromptSession !== undefined) this.childReprompts.clear(repromptSession)
            yield {
              type: 'finish',
              reason: { kind: 'error', failure: { message: describeError(err), code: 'session_init_failed' } },
            }
            return
          }
          if (childAdmission?.kind === 'allow') {
            try {
              await this.childSessionSetup?.(session, childAdmission.childId)
            } catch (err) {
              const code = typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : 'session_init_failed'
              if (session.provisionalLock === true) this.registry.rollbackFirstTurn(session)
              if (repromptSession !== undefined) this.childReprompts.clear(repromptSession)
              yield { type: 'finish', reason: { kind: 'error', failure: { message: describeError(err), code } } }
              return
            }
            choice = session.choice
          }
        }
        claim = await this.bridgeForSession(session).claimTurn(session)
      }
      if (!claim.ok) {
        if (repromptSession !== undefined) this.childReprompts.clear(repromptSession)
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              message: claim.reason === 'busy'
                ? 'acp: this session already has a prompt in flight'
                : 'acp: the agent is still finishing the previous (cancelled) turn; send again in a moment',
              code: 'turn_in_flight',
            },
          },
        }
        return
      }
    }
    if (childAdmission?.kind === 'allow') {
      if (repromptSession !== undefined) this.childReprompts.consume(repromptSession, selection.id)
      this.childPolicy?.initialize(session, childAdmission)
    }

    // Same-agent switches keep one ACP session; another agent uses the scoped key.
    // An adapter-defaulted effort is not a user choice and must not be recorded.
    const requestedEffort = options.reasoningEffort
    const turnEffort = requestedEffort !== undefined && requestedEffort === defaultEffortAtStart ? undefined : requestedEffort
    const aligned = await this.choices.alignSessionConfig(session, choice, turnEffort)
    // A config update may have landed during alignment; never run a stale model.
    if (aligned.modelStale) {
      if (session.provisionalLock === true) this.registry.rollbackFirstTurn(session)
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            message: `acp: the selected model "${choice ?? ''}" is not offered by agent "${agentId}" any more; choose another model and send again`,
            code: 'model_unavailable',
          },
        },
      }
      return
    }
    // Record the live route for `session/chat-list`. A bare route must not
    // overwrite the conversation pick, and a defaulted effort is not a choice.
    const recorded = options.sessionId === undefined ? undefined : this.choices.chatChoice(options.sessionId)
    const recordedModel = recorded !== undefined && recorded.agentId === agentId ? recorded.modelId : undefined
    // Without a pick, report the session's live model rather than the bare route.
    const liveModel = parseCatalogOptions(session.configOptions).model?.currentValue
    const fallbackModel = liveModel !== null && liveModel !== undefined && liveModel !== ''
      ? buildAdapterModelId(agentId, liveModel)
      : model
    const effectiveModel = choice !== undefined ? model : recordedModel ?? fallbackModel
    session.modelId = effectiveModel
    session.choice = choice ?? splitAdapterModelId(effectiveModel).choice
    if (aligned.effortStale) session.reasoningEffort = undefined
    else if (turnEffort !== undefined) session.reasoningEffort = turnEffort
    // The route is now REAL: it becomes the no-explicit-default route.
    if (session.delegatedChild !== true) this.autoDefault.noteUsed(agentId, session.modelId, session.reasoningEffort)
    const promptText = selection.text

    // Re-resolve the ACP-preset verdict every turn; it reports UI mode only.
    if (session.dshSessionId !== undefined) {
      const resolved = await this.choices.resolveAcpMode(session.dshSessionId)
      session.acpMode = resolved === true
      // A preset selection may have moved the log; invalidate the cached verdict.
      this.choices.invalidateAcpMode(session.dshSessionId)
    } else {
      session.acpMode = false
    }

    session.running = true
    this.childReprompts.clear(session)
    session.turnSeq += 1
    const turnGen = session.turnSeq
    session.lastAgentActivityAt = Date.now()
    session.activeToolCalls.clear()
    // A new turn owns the session; stale reclaim markers must not suppress it.
    session.reclaimedTurnSeq = undefined
    this.watchdog.armStallTimer()
    const turnId = randomUUID()
    this.hub.broadcast({
      type: 'turn/start',
      sessionId: session.sessionId,
      ...(session.dshSessionId === undefined ? {} : { dshSessionId: session.dshSessionId }),
      turnId,
      text: promptText,
    })

    // One controller spans all driver segments of this agent-side prompt.
    const endTurn = this.bridgeForSession(session).beginTurn(session)
    const controller = new TurnStreamController(
      this,
      this.hub,
      session,
      turnId,
      endTurn,
      victim => this.registry.rollbackFirstTurn(victim),
      isCompactCommand(promptText),
    )
    if (session.dshSessionId !== undefined) this.rememberTurnStream(session.dshSessionId, controller)
    // Attach after indexing so a retired controller cannot clear the new one.
    session.turnController = controller
    const segment = controller.startSegment()
    const onAbort = (): void => {
      if (controller.stale) return
      // An abort must never create a process for a pruned holder.
      const owner = this.bridgeOwning(session.agentId, session.sessionId)
      if (owner !== undefined) void owner.cancel(session)
      controller.abortActiveSegment()
    }

    if (options.signal?.aborted) {
      onAbort()
    } else {
      options.signal?.addEventListener('abort', onAbort, { once: true })
      // The agent-side prompt owns the slot until response or settlement.
      const handoff = localRepromptHandoff(replacementPartialText)
      const promptBlocks: ContentBlock[] = selection.content && selection.content.length > 0
        ? [...(handoff === undefined ? [] : [{ type: 'text' as const, text: handoff }]), ...selection.content as ContentBlock[]]
        : [{ type: 'text', text: composeLocalReprompt(replacementPartialText, promptText) }]

      const promptBridge = this.bridgeForSession(session)
      const agyBaseline = sampleAgyDbBaseline(
        resolveAgyStoreContext(this.defsMap.get(agentId), this.lateOutputProbe),
        session.acpSessionId,
      )
      const stopChildBudget = childAdmission?.kind === 'allow'
        ? this.childWatchdog?.start(session, (message, code) => controller.settle({ kind: 'error', message, code })) : undefined
      promptBridge.runPrompt(session, promptBlocks, turnId, turnGen)
        .then(result => {
          if (session.reclaimedTurnSeq === turnGen) {
            session.reclaimedTurnSeq = undefined
            return
          }
          const responseMeta = codebuddyMetaOf({ _meta: result.meta })
          const refusal = result.stopReason === 'refusal' ? agentRefusalDetail(result.meta) : undefined
          const resolvedFailure = resolveAgyTurnFailureFromResponse(
            agentId,
            agyBaseline,
            result,
            result.stopReason !== 'cancelled' && !controller.hasAgentProse,
            this.hub,
          )
          const classified = applyRefusalFailure(resolvedFailure, session, this.hub, id => this.auth.clearLastAuth(id))
          if (classified !== undefined) {
            settleClassifiedRefusal(outcome => controller.settle(outcome), classified)
            return
          }
          clearSessionRefusals(this.hub, session)
          // An answered prompt is the strongest login evidence there is
          // (it proves the credential the agent holds right now); the
          // note announces only on a CHANGE, so steady chatting is silent.
          // A CANCELLED turn is no evidence either way — the user stopped
          // it, possibly before the agent touched a credential — mirroring
          // the `shouldInspectDb` exclusion just above.
          if (resolvedFailure?.kind !== 'error' && result.stopReason !== 'cancelled') this.auth.noteAuthState(session.agentId, 'authenticated')
          if (resolvedFailure?.kind === 'error') {
            controller.settle({ kind: 'error', message: resolvedFailure.message, ...(resolvedFailure.code === undefined ? {} : { code: resolvedFailure.code }) })
            return
          }
          // A DETACHED-WORKER DRAIN: every dispatched worker already reported
          // and the drain that carries its report is imminent, so keep this
          // turn open for that last window (see `holdForBackgroundDispatch`).
          // A worker STILL RUNNING does NOT hold the turn: the user keeps
          // talking, and the worker's report lands in the transcript / NTR
          // view when it finishes (CodeBuddy's own "已派…" answer closes here).
          //
          // The decision comes BEFORE `adoptTurnRequestId`: adopting the id
          // would clear the updates the drain streamed while this turn's own id
          // was unknown, and those are exactly the ones the hold must fold.
          const holdDispatch = controller.detachedHoldWanted(this.tuning.backgroundHoldWorkerPhase === true)
            && lifecycleOf(session) === 'live'
            && result.stopReason !== 'cancelled'
          if (!holdDispatch && responseMeta?.conversationRequestId !== undefined) {
            // The response names the conversation turn it queued: an instant
            // answer that still carries one is a real (if silent) turn, and its
            // prose can be told apart from a background drain's.
            controller.adoptTurnRequestId(responseMeta.conversationRequestId)
          }
          // An announced drain that has shown NO sign of life for the staleness
          // window is over, even though nothing said so (CodeBuddy never sends
          // `session_end`). Keeping the record would make a later instant answer
          // with no conversation request id look steered, and hold a normal turn
          // open against a drain that is never coming back. RETIRE the id
          // first, so a late update or a response naming it is never adopted as
          // this session's own turn; then forget the record (the notice de-dupe
          // set with it) so this response settles normally.
          let active = activeDrain(session.drains)
          if (active !== undefined && Date.now() - active.lastActivityAt > this.tuning.ambientStaleMs) {
            expireAmbientDrain(session)
            active = undefined
          }
          if (holdDispatch) {
            // The response may name one run while an announcement named
            // another; the hold accepts both (see `BackgroundHold.acceptedIds`).
            controller.holdForBackgroundDispatch(
              result.stopReason,
              responseMeta?.conversationRequestId ?? responseMeta?.requestId,
            )
            return
          }
          // An instant answer with NO conversation request id, while the agent
          // announced a background drain this turn has not spoken into: the
          // prompt was folded into that drain (CodeBuddy's multitask). The
          // response is a formality — keep the turn open until the drain speaks.
          if (active !== undefined
            && lifecycleOf(session) === 'live'
            && result.stopReason !== 'cancelled'
            && responseMeta?.conversationRequestId === undefined
            && !controller.hasAgentProse) {
            controller.awaitAmbient(active.requestId, result.stopReason)
            return
          }
          // No ambient record to wait on, but a drain this session stopped
          // waiting on was retired moments ago: the run may have taken this
          // prompt WITHOUT re-announcing itself. The turn cannot be held open
          // (nothing names the drain), but a silent close must say the output
          // may be in the transcript instead of blaming the agent.
          if (active === undefined
            && result.stopReason !== 'cancelled'
            && responseMeta?.conversationRequestId === undefined
            && hasRecentRetiredAmbient(session, Math.max(this.tuning.ambientQuietMs * 2, RETIRED_AMBIENT_RECENT_MIN_MS))) {
            controller.noteRecentRetiredDrain()
          }
          controller.settle(result.stopReason === 'cancelled'
            ? { kind: 'cancelled', ...(result.usage !== undefined ? { usage: result.usage } : {}) }
            // A refusal carries the agent's own reason (`agentRefusalDetail`),
            // and the zero-output line quotes it: a quota was already settled
            // above as an error, so what reaches here is the agent declining
            // the work and saying why.
            : {
              kind: 'stop',
              stopReason: result.stopReason,
              ...(refusal !== undefined ? { refusal: refusal.message } : {}),
              ...(result.usage !== undefined ? { usage: result.usage } : {}),
            })
        })
        .catch((err: unknown) => {
          if (session.reclaimedTurnSeq === turnGen) {
            session.reclaimedTurnSeq = undefined
            return
          }
          const failure = resolveAgyTurnFailureFromRejection(agentId, agyBaseline, err, this.hub)
          const classified = applyRefusalFailure(failure, session, this.hub, id => this.auth.clearLastAuth(id))
          if (classified !== undefined) {
            settleClassifiedRefusal(outcome => controller.settle(outcome), classified)
            return
          }
          const plain = plainErrorOf(failure)
          controller.settle({ kind: 'error', message: plain.message, ...(plain.code === undefined ? {} : { code: plain.code }) })
        })
        // The agent's own answer closed the turn: whatever the watchdog marked
        // orphaned has just reported back and no longer needs a reclaim.
        .finally(() => {
          stopChildBudget?.()
          if (session.reclaimedTurnSeq === turnGen) session.reclaimedTurnSeq = undefined
          this.clearOrphanPrompt(session, turnGen)
          // A rollback during this turn could not prune the holder while the
          // agent was still answering (`hasActiveWork` counts the outstanding
          // prompt). Now that it settled, retry — this is the only second chance
          // a closed-and-forgotten session gets.
          const key = this.keyOfBridge(promptBridge)
          if (key !== undefined) this.pruneBridge(key)
        })
    }

    try {
      yield* segment.queue
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
      // The FIRST segment never retires its controller here: a card-bearing
      // turn keeps it indexed so its continuation steps can resume the prompt,
      // and a card-less or cancelled one already disposed itself in `settle`.
    }
  }
}
