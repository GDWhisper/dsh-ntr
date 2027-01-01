import { AcpError, EventHub, splitAdapterModelId } from '../impl.ts'
import type {
  AcpAdvisorRpcFace,
  AcpAgentDef,
  ActiveTurnView,
  AgentProbeModelsResult,
} from '../protocol.ts'
import { advisorToolActive, advisorToolAvailable, isDoubaoCommand } from '../protocol.ts'
import type { BridgeScope } from './identity.ts'
import type {
  AdvisorSessionHooks,
  BridgeTuning,
  DshArchiveResolver,
  DshArchivedDeleteResolver,
  DshSessionExistsResolver,
  DshSessionTitlesResolver,
  SessionWorkspaceResolver,
} from './types.ts'
import {
  chatWorkspaceRoot,
  migrateLegacyState,
} from './state-paths.ts'
import {
  localChildRegistry,
  routeBindingRegistry,
} from './registries.ts'
import { silenceWindowsOf } from './turn-facts.ts'
import type { LiveSession } from './turn-stream.ts'
import { resolveAgyStoreContext } from './agy-failure.ts'
import { AgyLateOutputService } from './agy-late-output.ts'
import { OpenCodeLateOutputService } from './opencode-late-output.ts'
import { PiLateOutputService } from './pi-late-output.ts'
import { piAgentDir } from './pi-subagents-files.ts'
import { agyStoreRoot, isAntigravityAgent } from './agy-transcript.ts'
import { ArchiveReleaseService } from './archive-release-service.ts'
import { AgentBridge } from './agent-bridge.ts'
import { BridgeRegistryService, type BridgeRegistryHost } from './bridge-registry-service.ts'
import { BridgeRpcService } from './bridge-rpc-service.ts'
import { TurnWatchdogService } from './turn-watchdog-service.ts'
import { ModelCatalogService } from './catalog-service.ts'
import { openCodeDbPath } from './opencode-db.ts'
import { SubagentService, createSubagentPollWirings } from './subagent-service.ts'
import { SettingsService } from './settings-service.ts'
import { ChatChoiceService } from './chat-choice-service.ts'
import { AgentAdminService } from './agent-admin-service.ts'
import { createAuthService, type AuthService } from './auth-service.ts'
import { SessionRegistryService } from './session-registry-service.ts'
import { SessionAdminService, collectSessionAdminCwds } from './session-admin-service.ts'
import { PersistenceService } from './persistence-service.ts'
import { AutoDefaultService } from './auto-default-service.ts'
import { SkillsService } from './skills-service.ts'
import { AgyUsageService } from './agy-usage-service.ts'
import { DoubaoQuotaService } from './doubao-quota-service.ts'
import { DoubaoModelRatesService } from './doubao-model-rates.ts'
import { DoubaoLoginService } from './doubao-login-service.ts'
import { registerAcpV2QuotaListener } from './acp-v2-quota-hub.ts'
import { SessionBootService } from './session-boot-service.ts'
import { hasPromptSlot, lifecycleOf } from './session-lifecycle.ts'
import { DiagnosticsFacade } from './diagnostics-facade.ts'
import type { InteropTokenStore } from './interop-mcp-tokens.ts'

export interface ManagerWiringHost {
  makeBridge: BridgeRegistryHost['makeBridge']
  initLateOutputState(session: LiveSession): void
  workspaceResolver(): SessionWorkspaceResolver | undefined
  advisor(): AcpAdvisorRpcFace | undefined
  syncDelegateRegistration(): void
  syncDefaultRoute(): void
  activeTurnViews(): ActiveTurnView[]
  stopAgent(agentId: string, persist?: boolean, keepReleased?: boolean): Promise<void>
  probeAgentModels(agentId: string): Promise<AgentProbeModelsResult>
  /** Native session admin: advisor ownership/invalidation hooks, wired by the host entry. */
  advisorSessionHooks(): AdvisorSessionHooks | undefined
  /** Native session admin: fresh per-request DSH existence probe factory, wired by the host entry. */
  dshSessionExistsResolver(): DshSessionExistsResolver | undefined
  /** Native session admin: per-request host for deleting archived DSH conversations too. */
  dshArchivedDeleteResolver(): DshArchivedDeleteResolver | undefined
  /** Native session admin: optional per-request title lookup for linked DSH conversations. */
  dshSessionTitlesResolver?(): DshSessionTitlesResolver | undefined
  /** Native session admin: optional per-request host for archiving unarchived DSH conversations. */
  dshArchiveResolver?(): DshArchiveResolver | undefined
}

export interface ManagerWiringInput {
  hub: EventHub
  defsMap: Map<string, AcpAgentDef>
  tuning: Required<BridgeTuning>
  transcriptMax: number
  interopTokens: InteropTokenStore
  configStoragePath?: string
  catalogStoragePath?: string
  lateOutputProbe?: { isAgent(def: AcpAgentDef): boolean; storeRoot(): string | undefined }
  host: ManagerWiringHost
}

export interface ManagerServices {
  usage: AgyUsageService
  /** Doubao web-session quota: credential file + browser authorization flow. */
  doubaoQuota: DoubaoQuotaService
  /** Doubao CLI QR sign-in driven from the login panel (`doubao/login-*`). */
  doubaoLogin: DoubaoLoginService
  catalog: ModelCatalogService
  registry: SessionRegistryService
  diagnostics: DiagnosticsFacade
  watchdog: TurnWatchdogService
  bridgeRegistry: BridgeRegistryService
  rpc: BridgeRpcService
  archive: ArchiveReleaseService
  skills: SkillsService
  subagents: SubagentService
  lateOutput: AgyLateOutputService
  openCodeLateOutput: OpenCodeLateOutputService
  piLateOutput: PiLateOutputService
  settings: SettingsService
  choices: ChatChoiceService
  autoDefault: AutoDefaultService
  boot: SessionBootService
  admin: AgentAdminService
  auth: AuthService
  persistence: PersistenceService
  sessionAdmin: SessionAdminService
}

/**
 * Assemble the bridge manager's service graph in its exact construction order,
 * preserving every lazy closure capture and shared mutable map reference
 * (`defsMap`, `tuning`, and `registry.picks`).
 */
export function wireManagerServices(input: ManagerWiringInput): ManagerServices {
  const {
    hub,
    defsMap,
    tuning,
    transcriptMax,
    interopTokens,
    configStoragePath,
    catalogStoragePath,
    lateOutputProbe,
    host,
  } = input
  const defOf = (agentId: string): AcpAgentDef | undefined => defsMap.get(agentId)
  const storePathOfSession = (
    session: LiveSession,
    resolve: (def: AcpAgentDef) => string | undefined,
  ): string | undefined => {
    const def = defsMap.get(session.agentId)
    return def === undefined ? undefined : resolve(def)
  }

  let bridgeRegistry!: BridgeRegistryService
  let settings!: SettingsService
  let choices!: ChatChoiceService
  let admin!: AgentAdminService
  let auth!: AuthService
  let persistence!: PersistenceService
  let subagents!: SubagentService
  let lateOutput!: AgyLateOutputService
  let openCodeLateOutput!: OpenCodeLateOutputService
  let piLateOutput!: PiLateOutputService
  let autoDefault!: AutoDefaultService
  let boot!: SessionBootService

  // Doubao per-model 倍率 tags: cached across restarts, refreshed only on
  // explicit gestures (cookie authorization, usage-card refresh, model probe).
  const doubaoModelRates = new DoubaoModelRatesService({
    onUpdated: () => {
      const updatedAt = Date.now()
      for (const def of defsMap.values()) {
        if (isDoubaoCommand(def)) hub.broadcast({ type: 'catalog/updated', agentId: def.id, updatedAt })
      }
    },
  })
  const doubaoQuota = new DoubaoQuotaService({
    modelRates: doubaoModelRates,
    doubaoProgram: () => {
      for (const def of defsMap.values()) {
        if (isDoubaoCommand(def)) return { command: def.command, ...(def.env === undefined ? {} : { env: def.env }) }
      }
      return undefined
    },
  })
  const usage = new AgyUsageService({
    defOf: agentId => defsMap.get(agentId),
    acpV2Quota: async agentId => {
      const candidates = bridgeRegistry.bridgesOf(agentId)
      const ready = candidates.filter(bridge => bridge.state === 'ready')
      if (ready.length === 0) return { status: 'not-ready' }
      const ordered = [...ready.filter(b => b.scope.kind !== 'probe'), ...ready.filter(b => b.scope.kind === 'probe')]
      let lastError: unknown
      let attempted = false
      for (const bridge of ordered) {
        const req = bridge.quotaStatus()
        if (req === undefined) continue
        attempted = true
        try {
          return { status: 'ok', raw: await req }
        } catch (error) {
          lastError = error
        }
      }
      if (attempted) throw lastError
      return { status: 'unsupported' }
    },
    onUsageUpdate: result => {
      hub.broadcast({ type: 'agent/usage', usage: result })
    },
    doubaoQuota,
  })
  registerAcpV2QuotaListener(hub, (agentId, params) => { usage.notePush(agentId, params) })
  // Move any state left loose in the host's `~/.dsh` root into this plugin's
  // own directory BEFORE reading it (see `migrateLegacyState`). Storage paths
  // injected by a caller are that caller's business; the migration only runs
  // for the default, plugin-owned locations.
  if (configStoragePath === undefined && catalogStoragePath === undefined) {
    migrateLegacyState()
  }
  const catalog = new ModelCatalogService({
    defOf: agentId => defOf(agentId),
    isAgentDeleted: agentId => admin.isAgentDeleted(agentId),
    bridgeForProbe: agentId => bridgeRegistry.bridgeFor(agentId, { kind: 'probe' }),
    releaseProbe: agentId => bridgeRegistry.pruneProbeBridge(agentId),
    modelRateOf: (agentId, modelValue) => {
      const def = defOf(agentId)
      return def !== undefined && isDoubaoCommand(def) ? doubaoModelRates.rateOf(modelValue) : undefined
    },
    onModelsProbed: agentId => {
      const def = defOf(agentId)
      if (def !== undefined && isDoubaoCommand(def)) {
        doubaoQuota.refreshModelRates({ command: def.command, ...(def.env === undefined ? {} : { env: def.env }) })
      }
    },
    advisorToolActive: () => advisorToolActive(settings.advisorSettings()),
    liveForkCapability: agentId => {
      for (const bridge of bridgeRegistry.bridgesOf(agentId)) {
        if (bridge.initResult !== undefined) {
          return bridge.initResult.agentCapabilities?.sessionCapabilities?.fork != null
        }
      }
      return undefined
    },
    // Lazy closure like the auth service's own seams: the catalog is built
    // first, `auth` right after; exposure broadcasts only run later.
    authStateOf: agentId => auth.authStateOf(agentId),
    patchDef: (agentId, patch) => {
      const def = defsMap.get(agentId)
      if (def === undefined) return
      def.exposedModels = patch.exposedModels
    },
    persistAgents: () => persistence.persistAgents(),
    hub,
  }, catalogStoragePath)
  // The chat-session registry (see `SessionRegistryService`) owns the DSH
  // session records, the conversation↔agent picks and the first-turn lock.
  // Every manager capability it needs arrives as a closure, so the service
  // never imports this module; the pick map is shared BY REFERENCE with the
  // chat-choice service below (that service owns the single write path).
  const registry = new SessionRegistryService({
    hub,
    defOf: agentId => defOf(agentId),
    defaultAgentId: () => settings.resolvedDefaultAgent(),
    subagents: {
      recordsFor: dshSessionId => subagents.recordsFor(dshSessionId),
      forget: dshSessionId => { subagents.forget(dshSessionId) },
    },
    canForkNow: agentId => catalog.canForkNow(agentId),
    isSharedProcessSession: session => (bridgeRegistry.bridgeOwning(session.agentId, session.sessionId)?.scope.kind ?? 'agent') === 'agent',
    forkSession: (_agentId, parent, childDshSessionId) => bridgeRegistry.bridgeForSession(parent).forkSession(parent, childDshSessionId),
    patchChatChoice: (dshSessionId, patch) => { choices.patchChatChoice(dshSessionId, patch) },
    applyChatChoice: session => choices.applyChatChoice(session),
    applyAgentDefaultMode: session => choices.applyAgentDefaultMode(session),
    syncConversationRoute: dshSessionId => { choices.syncConversationRoute(dshSessionId) },
    persistAgents: () => persistence.persistAgents(),
    closeSessionHolder: session => {
      // The session's OWN bridge, not `bridge(id)` / a map lookup by agent:
      // the agent may have been deleted while its first turn was failing, and
      // a rollback must never throw — `bridgeOwning` never creates, never
      // throws, and never routes a session to another process.
      const failed = bridgeRegistry.bridgeOwning(session.agentId, session.sessionId)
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
          const key = bridgeRegistry.keyOfBridge(failed)
          if (key !== undefined) bridgeRegistry.pruneBridge(key)
        })
    },
    dropReleasedHolder: (agentId, acpSessionId) => { bridgeRegistry.dropReleasedFor(agentId, acpSessionId) },
  })
  // Failure diagnostics (see `DiagnosticsFacade`), built BEFORE the watchdog: that one auto-writes a report when it force-finalizes a turn.
  const diagnostics = new DiagnosticsFacade({
    defs: () => defsMap.values(),
    sessions: () => registry.sessions(),
    tuning: () => tuning,
    // Resolve by SESSION: an isolated agent runs one process per scope, so the agent id alone does not name the process that served a failed session.
    bridgeOwning: ({ agentId, sessionId }) => bridgeRegistry.bridgeOwning(agentId, sessionId),
    version: () => settings.pluginVersion(),
  })
  // The turn watchdog / turn-stream index cluster (see `TurnWatchdogService`)
  // owns the controller index and the stall scan timer. Every capability
  // arrives as a closure, so the service never imports this module; the
  // index Map stays reachable through the manager's `turnStreams` getter
  // for test introspection.
  const watchdog = new TurnWatchdogService({
    hub,
    bridges: () => bridgeRegistry.bridges.values(),
    currentTuning: () => tuning,
    persistAgents: () => persistence.persistAgents(),
    recordFailure: input => diagnostics.recordFailure(input),
  })
  // The bridge registry / lifecycle cluster (see `BridgeRegistryService`)
  // owns the process table, the stop gate and the status aggregate. Every
  // capability arrives as a closure or an already-built sibling service, so
  // it never imports this module; the maps it owns stay reachable through
  // the manager's `bridges` / `bridgeScopes` getters for test introspection.
  bridgeRegistry = new BridgeRegistryService({
    hub,
    defOf: agentId => defOf(agentId),
    defs: () => defsMap.values(),
    advisorToolActive: scope => advisorToolActive(settings.advisorSettings())
      || (scope?.kind === 'chat' && host.advisor()?.sessionToolActive?.(scope.dshSessionId) === true),
    prepareAdvisorSession: id => advisorToolAvailable(settings.advisorSettings()) ? host.advisor()?.prepareSession?.(id) : undefined,
    makeBridge: (def, onConnectionLost, onCatalog, onCommands, onSessionsDirty, onForkCapability, scope, onAuthMethods) =>
      host.makeBridge(def, onConnectionLost, onCatalog, onCommands, onSessionsDirty, onForkCapability, scope, onAuthMethods),
    catalog,
    persistAgents: () => persistence.persistAgents(),
    registry,
    disposeTurnStreamsOf: match => { watchdog.disposeTurnStreamsOf(match) },
    disarmStallTimer: () => { watchdog.disarmStallTimer() },
    revokeInteropAgent: agentId => { interopTokens.revokeAgent(agentId) },
    revokeAllInterop: () => { interopTokens.revokeAll() },
    recordFailure: input => diagnostics.recordFailure(input), // crash / failed-start reports
    noteAuthMethods: (agentId, methods) => { auth.noteMethods(agentId, methods) },
    // Same lazy-closure pattern as the catalog's seam above (the registry
    // is built before `auth`; views only stamp state after that).
    authStateOf: agentId => auth.authStateOf(agentId),
    logoutOf: def => auth.logoutViewOf(def),
  })
  // The `/acp` RPC face (see `BridgeRpcService`) needs the process table,
  // the turn-stream index, the session records and the stalled-turn reclaim;
  // every capability arrives as a sibling service or a closure, so it never
  // imports the manager module.
  const rpc = new BridgeRpcService({
    hub,
    bridgeRegistry,
    watchdog,
    registry,
    prepareStalledSession: session => boot.prepareStalledSession(session),
    agyStoreContext: agentId => resolveAgyStoreContext(defsMap.get(agentId), lateOutputProbe),
    // Lazy closures: the auth service is built later in this function,
    // but these callbacks only run on prompt paths, long after.
    clearLastAuth: agentId => { auth.clearLastAuth(agentId) },
    noteAuthenticated: agentId => { auth.noteAuthState(agentId, 'authenticated') },
  })
  // The archive-release cluster (see `ArchiveReleaseService`) needs the
  // session lookup, the turn stream, the session owner and the teardown.
  const archive = new ArchiveReleaseService({
    registry,
    turnStreamFor: dshSessionId => watchdog.turnStreamFor(dshSessionId),
    bridgeOwning: (agentId, sessionId) => bridgeRegistry.bridgeOwning(agentId, sessionId),
    disposeTurnStreamsOf: match => { watchdog.disposeTurnStreamsOf(match) },
  })
  // The `/` menu's skill rows (see `SkillsService`) need the agent definition
  // and the conversation's workspace root; both arrive as closures.
  const skills = new SkillsService({
    defOf: agentId => defOf(agentId),
    workspaceRoot: dshSessionId => chatWorkspaceRoot(host.workspaceResolver(), dshSessionId),
  })
  // One Antigravity store-root resolution for BOTH transcript features (the
  // late-output watch and the subagent poll): production reads the launch
  // command line, tests inject the probe seam.
  const agyStoreRootOf = (def: AcpAgentDef): string | undefined =>
    lateOutputProbe === undefined ? agyStoreRoot(def) ?? undefined : lateOutputProbe.storeRoot()
  const polls = createSubagentPollWirings({
    storeRootOf: session => storePathOfSession(session, agyStoreRootOf),
    dbPathOf: session => storePathOfSession(session, def => openCodeDbPath(def)),
    piAgentDirOf: session => storePathOfSession(session, def => piAgentDir(def)),
    tuning: () => tuning,
    silenceWindows: () => silenceWindowsOf(tuning),
  })
  polls.agyPoll.isAgent = def => (lateOutputProbe === undefined ? isAntigravityAgent(def) : lateOutputProbe.isAgent(def))
  // The subagent / background-report cluster (see `SubagentService`) needs
  // the manager's hub, live sessions, state write and ambient windows; every
  // one is passed as a closure so the service never imports the manager.
  // The second argument wires the agy child-transcript poll: its silence
  // windows use the SAME derivation as the idle clock (`AgentBridge`).
  subagents = new SubagentService({
    hub,
    sessions: () => registry.sessions(),
    persistAgents: () => persistence.persistAgents(),
    ambientTuning: () => watchdog.ambientTuning,
    isExternalLateOutputWatching: session =>
      lateOutput.isWatching(session) || openCodeLateOutput.isWatching(session) || piLateOutput.isWatching(session),
  }, polls.agyPoll, polls.openCodePoll, polls.piPoll)
  // The late-output watch reads Antigravity's private transcript. Every
  // manager capability arrives as a closure; the probe pair is the test
  // seam, defaults read the launch command line.
  lateOutput = new AgyLateOutputService({
    isAgent: def => (lateOutputProbe === undefined ? isAntigravityAgent(def) : lateOutputProbe.isAgent(def)),
    storeRoot: agyStoreRootOf,
    tuning: () => tuning,
    host: {
      defOf: agentId => defOf(agentId),
      isBusy: session => session.running || hasPromptSlot(session),
      deliver: (session, text, thought, failure) => failure === true ? subagents.deliverLateFailure(session, text) : subagents.deliverLateReport(session, text, thought),
    },
  })
  openCodeLateOutput = new OpenCodeLateOutputService({
    dbPath: def => openCodeDbPath(def),
    tuning: () => tuning,
    host: {
      defOf: agentId => defOf(agentId),
      isBusy: session => session.running || hasPromptSlot(session),
      deliver: (session, text, failure) => failure === true
        ? subagents.deliverLateFailure(session, text, { sourceLabel: "the agent's late output (read from opencode.db)" })
        : subagents.deliverLateReport(session, text, undefined, { echoGuard: false, sourceLabel: "the agent's late output (read from opencode.db)" }),
    },
  })
  piLateOutput = new PiLateOutputService({
    agentDir: def => piAgentDir(def),
    tuning: () => tuning,
    silenceWindows: () => silenceWindowsOf(tuning),
    host: {
      defOf: agentId => defOf(agentId),
      isBusy: session => session.running || hasPromptSlot(session),
      deliver: (session, text, failure) => failure === true
        ? subagents.deliverLateFailure(session, text, { sourceLabel: "the agent's late output (read from pi session)" })
        : subagents.deliverLateReport(session, text, undefined, { echoGuard: false, sourceLabel: "the agent's late output (read from pi session)" }),
    },
  })
  // The settings / tuning cluster (see `SettingsService`) needs the live
  // bridges a hot write reaches, the tuning object it rewrites, the registry
  // predicate that filters a stale default and the state-file write; every
  // one is passed as a closure so the service never imports the manager.
  settings = new SettingsService({
    hasAgent: agentId => defsMap.has(agentId),
    // The AGENT half only: routing needs to know where a never-bound
    // conversation starts, not which model it starts on. Reading the full
    // answer here would do the catalog work on every route rewrite.
    autoDefaultAgent: () => autoDefault.derivedAgentId(),
    bridges: () => bridgeRegistry.bridges.values(),
    currentTuning: () => tuning,
    replaceTuning: next => { Object.assign(tuning, next) },
    persistAgents: () => persistence.persistAgents(),
    persistAgentsStrict: () => { persistence.persistAgents(true) },
    syncDelegateRegistration: () => { host.syncDelegateRegistration() },
  })
  // The chat-choice cluster (see `ChatChoiceService`) needs the roster, the
  // catalog reads, the session set, the holder of a session, the two lock
  // readers and the state-file write; every one is a closure so the service
  // never imports the manager. The pick map itself is owned by the session
  // registry and passed BY REFERENCE: the lock helpers and the `agents.json`
  // payload read and write it there.
  choices = new ChatChoiceService({
    hub,
    defOf: agentId => defOf(agentId),
    catalogFor: agentId => catalog.catalogFor(agentId),
    reasoningMeta: agentId => catalog.reasoningMeta(agentId),
    modelReasoning: (agentId, modelValue) => catalog.modelReasoning(agentId, modelValue),
    sessions: () => registry.sessions(),
    bridgeForSession: session => bridgeRegistry.bridgeForSession(session),
    chatAgentFor: dshSessionId => registry.chatAgentFor(dshSessionId),
    lockedAgentFor: dshSessionId => registry.lockedAgentFor(dshSessionId),
    autoDefault: () => autoDefault.autoDefault(),
    persistAgents: () => persistence.persistAgents(),
  }, registry.picks)
  autoDefault = new AutoDefaultService({
    roster: () => [...defsMap.keys()],
    catalogFor: agentId => catalog.catalogFor(agentId),
    displayedDefaults: agentId => choices.displayedChatDefaults(agentId),
    modelReasoning: (id, modelValue) => catalog.modelReasoning(id, modelValue),
    persistAgents: () => persistence.persistAgents(),
    resolvedDefaultAgent: () => settings.resolvedDefaultAgent(),
  }, () => { host.syncDefaultRoute() })
  // The session boot / resume cluster (see `SessionBootService`) needs the
  // session records, the process table, the turn-stream index, the picks and
  // the state-file write; every capability arrives as a sibling service or a
  // closure, so it never imports the manager.
  boot = new SessionBootService({
    hub,
    bridgeRegistry,
    registry,
    choices,
    watchdog,
    persistAgents: () => persistence.persistAgents(),
    prepareAdvisorSession: id => advisorToolAvailable(settings.advisorSettings()) ? host.advisor()?.prepareSession?.(id) : undefined,
    workspaceResolver: () => host.workspaceResolver(),
    workspaceOverride: dshSessionId => dshSessionId === undefined ? undefined : localChildRegistry().get(dshSessionId)?.workspaceRoot,
    initLateOutputState: session => host.initLateOutputState(session),
    autoDefault,
  })
  // The agent-administration cluster (see `AgentAdminService`) needs the
  // registry, the bridge teardown, the strict state-file write, the live turn
  // list and the event stream; every one is a closure so the service never
  // imports the manager. The tombstone / generation maps and the save gate
  // move WITH the service.
  admin = new AgentAdminService({
    defOf: agentId => defOf(agentId),
    defs: () => [...defsMap.values()],
    replaceDef: def => { defsMap.set(def.id, def); host.syncDefaultRoute() },
    removeDef: agentId => {
      defsMap.delete(agentId)
      // The default agent is a pointer INTO this registry: deleting its
      // target must drop the pointer too, or the file would keep naming a
      // ghost. Same for the request-path bindings and the catalog cache.
      settings.forgetAgent(agentId)
      for (const [dshSessionId, model] of routeBindingRegistry().conversations) {
        if (splitAdapterModelId(model).agentId === agentId) routeBindingRegistry().conversations.delete(dshSessionId)
      }
      catalog.forgetAgent(agentId)
      // A deletion can change the DERIVED route too — republish it.
      host.syncDefaultRoute()
    },
    hasBridge: agentId => bridgeRegistry.bridges.has(agentId) || bridgeRegistry.bridgesOf(agentId).length > 0,
    stopAgent: async (agentId, persist = false, keepReleased = true) => {
      // No early return on a missing process slot: delete still has to drop
      // the agent's parked records, and the registry-level stop is a no-op
      // when there is nothing to tear down.
      await host.stopAgent(agentId, persist, keepReleased)
      // `stopAgent` drops every per-scope key; the bare key is the non-A1 /
      // pre-spawn slot and is removed here as well.
      bridgeRegistry.bridges.delete(agentId)
      bridgeRegistry.bridgeScopes.delete(agentId)
    },
    persistAgents: (strict = false, staged) => { persistence.persistAgents(strict, staged) },
    activeTurnViews: () => host.activeTurnViews(),
    // (auth service constructed below, after the admin it does not depend on)
    preSpawnView: def => new AgentBridge(def, hub, transcriptMax, () => {}).view(),
    publishCatalog: (agentId, withStatus) => {
      if (withStatus) {
        const def = defsMap.get(agentId)
        if (def !== undefined) {
          const view = bridgeRegistry.aggregateView(def)
          // The aggregate is the agent's state; the view rides along only
          // when a holder exists, exactly as this frame always did.
          hub.broadcast({
            type: 'agent/status',
            agentId,
            state: view.state,
            ...(bridgeRegistry.bridgesOf(agentId).length === 0 ? {} : { agent: view }),
          })
        }
      }
      catalog.broadcastExposure(agentId)
    },
    reapplyIdleRelease: () => { settings.applyIdleReleaseTuning() },
    probeAgentModels: agentId => host.probeAgentModels(agentId),
    revokeInteropAgent: agentId => { interopTokens.revokeAgent(agentId) },
    hub,
  })
  // The login surface (see `AuthService`): method probes and the
  // `authenticate` call ride the probe scope like catalog probes do, and
  // the last-login record is a strict-persist lightweight write. The def
  // objects are the registry's OWN instances, so the in-place edit is what
  // every live bridge's next request reads. All assembly lives in
  // `createAuthService` — this file only wires.
  auth = createAuthService({
    defOf: agentId => defOf(agentId),
    bridges: agentId => bridgeRegistry.bridgesOf(agentId),
    probeBridge: agentId => bridgeRegistry.bridgeFor(agentId, { kind: 'probe' }),
    releaseProbe: agentId => bridgeRegistry.pruneProbeBridge(agentId),
    persistAgents: (strict = false) => { persistence.persistAgents(strict) },
    publishCatalog: agentId => { catalog.broadcastExposure(agentId) },
  })
  // Doubao's QR sign-in: the CLI prints a PNG path (`login --qr=png`); the
  // panel shows that image directly. A completed flow records the login
  // through the same bookkeeping `agent/authenticate` uses.
  const doubaoLogin = new DoubaoLoginService({
    defOf: agentId => defOf(agentId),
    onAuthenticated: agentId => { auth.noteLoginCompleted(agentId, 'doubao-qr') },
  })
  // The `agents.json` persistence cluster (see `PersistenceService`) owns the
  // state file itself; each cluster's persisted shape crosses as a reader +
  // an applier, so the file's key order and its absent-when-unwritten rules
  // stay in one place. The roster is shared BY REFERENCE, like the pick map:
  // the loader repairs the same `defsMap` the bridge table routes with.
  persistence = new PersistenceService({
    hub,
    defs: () => defsMap,
    settingsPersisted: () => settings.persistedSettings(),
    applyPersistedSettings: parsed => { settings.loadPersistedSettings(parsed) },
    conversationsPersisted: () => registry.persistedConversations(),
    applyPersistedConversations: persistedChoices => {
      for (const [dshSessionId, choice] of persistedChoices) registry.setChoice(dshSessionId, choice)
      for (const dshSessionId of registry.choiceKeys()) choices.syncConversationRoute(dshSessionId)
    },
    chatSessionsPersisted: () => registry.persistedRows(),
    applyPersistedChatSessions: sessions => {
      for (const session of sessions) {
        registry.putSession(session)
        // The transient Antigravity sets are per-agent and not persisted:
        // restore must initialise them like a new / forked session does.
        host.initLateOutputState(session)
        const dshSessionId = session.dshSessionId
        if (dshSessionId === undefined) continue
        const scope: BridgeScope = session.delegatedChild === true || localChildRegistry().has(dshSessionId)
          ? { kind: 'child', dshSessionId }
          : { kind: 'chat', dshSessionId }
        bridgeRegistry.bridgeFor(session.agentId, scope).parkReleased(session)
      }
    },
    subagentsPersisted: () => subagents.persistedRecords(),
    applyPersistedSubagents: raw => {
      const keep = new Set<string>()
      for (const session of registry.sessions()) {
        if (session.dshSessionId !== undefined && lifecycleOf(session) !== 'closed') keep.add(session.dshSessionId)
      }
      for (const dshSessionId of registry.choiceKeys()) keep.add(dshSessionId)
      subagents.restore(raw, keep)
    },
    lastUsedPersisted: () => autoDefault.persistedLastUsed(),
    applyPersistedLastUsed: raw => { autoDefault.loadPersistedLastUsed(raw) },
  }, configStoragePath, transcriptMax)

  // Native session management (`session/list` / `session/delete`): probe-
  // scoped wire calls plus ownership / orphan-cleanup orchestration. Every
  // capability arrives as a closure so the service never imports the manager.
  const sessionAdmin = new SessionAdminService({
    defOf: agentId => defOf(agentId),
    isAgentDeleted: agentId => admin.isAgentDeleted(agentId),
    liveBridgeCaps: agentId => {
      for (const bridge of bridgeRegistry.bridgesOf(agentId)) {
        if (bridge.initResult === undefined) continue
        const caps = bridge.initResult.agentCapabilities?.sessionCapabilities
        return { list: caps?.list != null, delete: caps?.delete != null }
      }
      return undefined
    },
    cachedBridgeCaps: agentId => catalog.sessionCapsOf(agentId),
    probeBridge: agentId => bridgeRegistry.bridgeFor(agentId, { kind: 'probe' }),
    releaseProbe: agentId => bridgeRegistry.pruneProbeBridge(agentId),
    localSessions: () => {
      const seen = new Set<string>()
      const out: LiveSession[] = []
      const add = (session: LiveSession): void => {
        if (seen.has(session.sessionId)) return
        seen.add(session.sessionId)
        out.push(session)
      }
      for (const session of registry.sessions()) add(session)
      for (const session of bridgeRegistry.snapshotSessions()) add(session)
      return out
    },
    advisorOwnership: (agentId, acpSessionId) => host.advisorSessionHooks()?.inspectByAcpSessionId(agentId, acpSessionId) ?? 'none',
    beginDshSessionExistenceCheck: () => host.dshSessionExistsResolver()?.() ?? (async () => 'unknown' as const),
    canDeleteArchivedDsh: () => host.dshArchivedDeleteResolver()?.()?.supported === true,
    deleteArchivedDsh: async dshSessionIds => {
      const deleter = host.dshArchivedDeleteResolver()?.()
      if (deleter === undefined) {
        throw new AcpError('session_delete_unsupported', 'acp: this host cannot delete archived DSH conversations')
      }
      return deleter.delete(dshSessionIds)
    },
    lookupDshSessionTitles: async dshSessionIds => {
      const lookup = host.dshSessionTitlesResolver?.()?.()
      return lookup === undefined ? new Map() : lookup(dshSessionIds)
    },
    canArchiveDsh: () => host.dshArchiveResolver?.()?.()?.supported === true,
    archiveDsh: async dshSessionIds => {
      const archiver = host.dshArchiveResolver?.()?.()
      if (archiver === undefined || !archiver.supported) {
        throw new AcpError('unsupported', 'acp: this host cannot archive DSH conversations from Session management')
      }
      return archiver.archive(dshSessionIds)
    },
    knownCwds: agentId => collectSessionAdminCwds(agentId, defOf(agentId), registry.sessions()),
    pruneOrphanRecords: (agentId, acpSessionId, goneDshSessionIds) =>
      registry.forgetConfirmedGoneAcpSession(agentId, acpSessionId, goneDshSessionIds),
    invalidateAdvisorBinding: (agentId, acpSessionId) => { host.advisorSessionHooks()?.invalidateByAcpSessionId(agentId, acpSessionId) },
    hub,
  })

  return {
    usage,
    doubaoQuota,
    doubaoLogin,
    catalog,
    registry,
    diagnostics,
    watchdog,
    bridgeRegistry,
    rpc,
    archive,
    skills,
    subagents,
    lateOutput,
    openCodeLateOutput,
    piLateOutput,
    settings,
    choices,
    autoDefault,
    boot,
    admin,
    auth,
    persistence,
    sessionAdmin,
  }
}
