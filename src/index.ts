/**
 * dsh-ntr host entry: mounts the `/acp` Connection RPC channel and the
 * `/api/acp/stream` SSE route, owns every spawned ACP child, and tears all of
 * them down with the plugin fiber. Named exports only (a default export would
 * hide the loader metadata — see harness postmortem 0001).
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ConnectionRpcHandler, HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import { ACP_PRESET_ID, AcpAdvisorBindingStore, AcpAdvisorService, AcpAdvisorToolRegistration, AcpLlmAdapter, AcpChildLifecycle, AcpChildPolicyService, AcpDelegateForceMask, AcpDelegateRegistration, AcpDelegateService, AcpLocalSubagentProvider, AcpSubagentProvider, AcpVirtualToolRegistration, AgentMessageForward, BridgeManager, NtrLlmService, PLUGIN_VERSION, SubagentRouteBinder, autoPolicyFor, createInteropMcpRuntime, delegateCwdFence, ntrAdvisorMessages, readAdvisorWorkspaceDiff, readAdvisorWorkspaceStatus, readHostMcpSources, setNtrAdvisorToolObserver, type AdvisorAgentLike, type AdvisorLlmLike, type DshAgentLike, type DelegateForceMaskCtx, type DelegateSubagentsLike, type HostMcpLoaderLike, type HostMcpManagerLike } from './bridge.ts'
import { appendExternalSubagentCatalog, delegateAgentDocs, elicitationReplayFrames, EventHub, dispatchRpc, permissionReplayFrames, sessionAgentPreset, sessionAgentPresetFromLog, validateConfig } from './impl.ts'
import { ArchiveReleaseTracker, archiveActivityFrames, sessionStopIdsOf } from './archive-release.ts'
import type { SessionActivityLike } from './archive-release.ts'
import { AcpSaveGate } from './save-gate.ts'
import { installHmrReconcileGuard } from './hmr-guard.ts'
import { createAcpSseStreamController, registerAcpSseRoute } from './sse-stream.ts'
import type { ApprovalDeadlineKey } from './protocol.ts'
import type { RosterPresetRow, SessionCatalogLike } from './impl.ts'
import { UpdateService } from './update.ts'
import { createDshSessionExistsProbe } from './bridge/session-admin-service.ts'
import { createDshArchivedDeleteHost, type DshSessionStorageLike, type DshWorkspaceRegistryLike } from './bridge/dsh-archived-delete.ts'
import { createDshArchiveHost, createDshSessionTitlesLookup, type DshArchiveWorkspaceRegistryLike } from './bridge/session-admin-helpers.ts'
import { isAdvisorMcpToolVisible } from './bridge/interop-mcp-runtime.ts'
import { installPluginReloadObserver, readPluginReloadStatus } from './reload-status.ts'
import { createAssistantHost } from './assistant-host.ts'
import type { UpdateManagerLike } from './update.ts'
import { BundleReloadService } from './bundle-reload.ts'
import type { BundleReloadManagerLike } from './bundle-reload.ts'

export const name = 'dsh-ntr'
// Deliberately minimal: every other host service is probed structurally
// (`ctx.get` + a late `ctx.inject`) so a deployment without one still loads
// this plugin. ACP permission asks are answered through this plugin's own
// ledger, so the host approval service is not a collaborator at all.
export const inject = ['webServer', 'connection']

/** Structural view of the host sandbox policy service (`@deepseek-ai/dsh-sandbox-policy`). */
interface SandboxPolicyLike {
  resolve(request: { session?: unknown }): { mode?: unknown; workspaceRoot?: unknown; additionalWritableRoots?: unknown }
}
/**
 * The Connection service's private, owner-explicit channel registration. It is
 * not on the public `HostConnectionHandle` surface (only `rpc.handle` is), but
 * `rpc.handle` is unusable from an external plugin on the 0.1.7-rc.x runtime —
 * see the registration comment in `apply`. Absent on hypothetical runtimes
 * without it: fall back to `rpc.handle` there.
 */
interface ChannelRegisteringConnection extends HostConnectionHandle {
  register?(owner: Context, channel: string, handler: ConnectionRpcHandler): () => Promise<void>
}

/** Structural view of the host session store (`@deepseek-ai/dsh-session`'s `ctx.sessions`). */
interface SessionsLike {
  get(sessionId: string): SessionCatalogLike | undefined
}

/**
 * Structural view of the host's archive-admission event face
 * (`@deepseek-ai/dsh-workspace` emits these on Cordis). Only `on` is needed:
 * a runtime without it keeps archiving, and only the release is skipped.
 */
interface HostArchiveEventsLike {
  on?(name: string, listener: (...args: unknown[]) => unknown): (() => void) | void
}

/**
 * Structural view of the host agent registry (`@deepseek-ai/dsh-agent`'s
 * `ctx.agents`), as far as an idle-drain wake needs it: `list()` exposes the
 * live agents, and `agent.session.id` identifies the conversation.
 */
interface AgentRegistryLike {
  list?: () => readonly DshAgentLike[]
  get?(sessionId: string): DshAgentLike | undefined
}

/** The host agent methods used to re-wake input preserved across an interrupt. */
interface WakingAgentLike {
  inbox: {
    nextTurn: readonly { id: string }[]
    nextStep: readonly { id: string }[]
    remove(messageId: string): boolean
    append(target: 'next-turn' | 'next-step', message: unknown): void
  }
  send(message: unknown, target: 'next-turn' | 'next-step', wakeup: boolean): void
}

/**
 * Structural view of the host session persistence service
 * (`@deepseek-ai/dsh-session-persistence`'s `ctx.sessionPersistence`). A COLD
 * session — one whose last turn predates this process — is not in
 * `ctx.sessions` (that store is live sessions only), so the only honest fact
 * source for its preset is the stored log. Read-only: a `read` handle never
 * takes ownership and races nothing.
 */
interface PersistenceLike {
  open(id: string, access: 'read' | 'write', options?: { signal?: AbortSignal }): Promise<SessionHandleLike>
}

/** Structural view of an open `SessionHandle`. */
interface SessionHandleLike {
  readonly header: { agentPreset?: unknown }
  read(offset?: number, length?: number, options?: { signal?: AbortSignal }): Promise<{ events: readonly unknown[] }>
  close(): Promise<void> | void
}

/** How many stored events the cold-read folds before giving up on scanning. */
const COLD_READ_MAX_EVENTS = 4096

export function apply(ctx: Context, config?: unknown): void {
  const resolved = validateConfig(config)
  const hub = new EventHub()
  const readInstallation = installPluginReloadObserver(ctx)
  const manager = new BridgeManager(
    resolved.agents,
    hub,
    resolved.transcriptMaxEntries ?? 600,
    undefined,
    undefined,
    resolved.probeModelsOnBoot ?? true,
    {
      startupTimeoutMs: resolved.startupTimeoutMs,
      permissionTimeoutMs: resolved.permissionTimeoutMs,
      ...(resolved.elicitationTimeoutMs === undefined ? {} : { elicitationTimeoutMs: resolved.elicitationTimeoutMs }),
      permissionTimeoutMode: resolved.permissionTimeoutMode,
      cancelFallbackMs: resolved.cancelFallbackMs,
      staleCancelRetryDelayMs: resolved.staleCancelRetryDelayMs,
      staleCancelMaxRetries: resolved.staleCancelMaxRetries,
      turnStallMs: resolved.turnStallMs,
      turnStallToolMs: resolved.turnStallToolMs,
      turnStallTickMs: resolved.turnStallTickMs,
      idleTimeoutMs: resolved.idleTimeoutMs,
      // Only forward an EXPLICIT value: an absent key must keep the tuning
      // default (on), not override it with `undefined`.
      ...(resolved.agyLateOutput === undefined ? {} : { agyLateOutput: resolved.agyLateOutput }),
      ...(resolved.agyLateOutputMaxMs === undefined ? {} : { agyLateOutputMaxMs: resolved.agyLateOutputMaxMs }),
      ...(resolved.agyLateOutputCeilingMs === undefined ? {} : { agyLateOutputCeilingMs: resolved.agyLateOutputCeilingMs }),
    },
  )
  const adapter = new AcpLlmAdapter(manager)
  /**
   * Profile-save gate: the host settings service and profile HMR ask this
   * before they write / replace plugins. The plugin exposes it as the
   * `acpSaveGate` Cordis service; turn boundaries drive its queue.
   */
  const saveGate = new AcpSaveGate(
    {
      hasActiveTurns: () => manager.hasActiveTurns(),
      activeTurnViews: () => manager.activeTurnViews(),
    },
    status => hub.broadcast({ type: 'save/status', status }),
  )
  manager.setSaveGate(saveGate)
  // A host half without `ctx.provide` (older Cordis or a structural test
  // double) keeps the RPC/SSE face; only the host-service seam is absent.
  if (typeof ctx.provide === 'function') ctx.provide('acpSaveGate', saveGate)
  ctx.effect(() => {
    const unsubscribe = hub.subscribe(event => {
      if (event.type === 'turn/start'
        || event.type === 'turn/end'
        || event.type === 'session/released'
        || event.type === 'session/closed') {
        saveGate.sync()
      }
    })
    return () => { unsubscribe() }
  }, 'dsh-ntr: save gate turn tracking')
  ctx.effect(() => () => {
    saveGate.dispose()
    manager.setSaveGate(undefined)
  }, 'dsh-ntr: save gate teardown')

  /**
   * Archive release: the host's workspace registry asks every provider whether
   * a conversation still has work before archiving it, and writes the archive
   * set into the `workspace` domain afterwards. That write is the ONLY signal
   * a plain (idle) archive produces, so the plugin drains its pending releases
   * from it instead of polling the sidebar.
   *
   * The event face is structural: `@deepseek-ai/dsh-workspace` is not a
   * dependency, and a host without these events keeps archiving exactly as
   * before — only the release is skipped.
   */
  let onArchivedAdvisorSession: ((dshSessionId: string) => void) | undefined
  let onAssistantDomainChanged: (() => void) | undefined
  const archiveReleases = new ArchiveReleaseTracker({
    release: dshSessionId => {
      const verdict = manager.releaseArchivedSession(dshSessionId)
      if (verdict !== 'busy') {
        try { onArchivedAdvisorSession?.(dshSessionId) } catch { /* never break archive release */ }
      }
      return verdict
    },
  })
  ctx.effect(() => {
    const events = ctx as unknown as HostArchiveEventsLike
    if (typeof events.on !== 'function') return () => { archiveReleases.dispose() }
    const disposers: Array<() => void> = []
    const listen = (name: string, listener: (...args: unknown[]) => unknown): void => {
      try {
        const dispose = events.on?.(name, listener)
        if (typeof dispose === 'function') disposers.push(dispose)
      } catch {
        // An unusable event face is no better than none: archiving still works.
      }
    }
    // Archive admission: answer with the host's own `turn` family while this
    // conversation has an ACP turn, an unanswered prompt or a pending approval.
    listen('workspace/session-activity', async (...args: unknown[]) => {
      const request = args[0] as { sessionId?: unknown } | undefined
      const next = args[1]
      // Do not swallow a failing downstream provider: an error there means the
      // activity is unknown, and reporting "none" would let the archive proceed.
      const rest: readonly SessionActivityLike[] = typeof next === 'function'
        ? await (next as () => Promise<readonly SessionActivityLike[]>)()
        : []
      if (typeof request?.sessionId !== 'string') return rest
      try {
        return archiveActivityFrames(manager.archiveActivityFacts(request.sessionId).length > 0, rest)
      } catch {
        return rest
      }
    })
    // "Stop and archive": the archive write is already durable, so the turn is
    // cancelled without waiting for the agent to acknowledge it.
    listen('workspace/session-stop', (...args: unknown[]) => {
      for (const sessionId of sessionStopIdsOf(args[0])) {
        try { manager.cancelArchivedSession(sessionId) } catch { /* never break the host's stop */ }
      }
    })
    // The archive set is a workspace-domain global write; anything else is not ours.
    listen('domain/changed', (...args: unknown[]) => {
      try { archiveReleases.onDomainChange(args[0]) } catch { /* never break the host's write */ }
      try {
        const ev = args[0] as { domain?: unknown } | undefined
        if (ev?.domain === 'workspace') onAssistantDomainChanged?.()
      } catch { /* never break the host's write */ }
    })
    // Draining is event-driven: every frame that can mean "work settled" asks
    // the tracker again. No timer, no interval.
    //
    // `turn/end` is broadcast BEFORE the turn clears `running` (the turn stream
    // announces the boundary first and flips the flag after), so a synchronous
    // pump would read the just-finished turn as busy. A microtask runs after
    // that synchronous tail, and the timeout path of an archive never waits on
    // it: the next frame simply finds the pending id gone.
    const unsubscribe = hub.subscribe(event => {
      if (event.type === 'turn/end'
        || event.type === 'session/released'
        || event.type === 'session/closed'
        || event.type === 'agent/status') queueMicrotask(() => { archiveReleases.pump() })
    })
    return () => {
      unsubscribe()
      for (const dispose of disposers) {
        try { dispose() } catch { /* teardown must continue */ }
      }
      archiveReleases.dispose()
    }
  }, 'dsh-ntr: archive release')

  /**
   * Hot-reload guard (Q): wrap the HMR service's public `reconcileProfile`.
   * `refresh` calls that instance method from its `runExclusive` transaction;
   * while a turn is active we return a valid empty reconciliation immediately,
   * then retry the original method after idle. No host file is changed, and a
   * missing / reshaped service simply leaves HMR alone.
   */
  let restoreHmrGuard: (() => void) | undefined
  let hmrDeferred = false
  const installHmrGuard = (): void => {
    if (restoreHmrGuard !== undefined) return
    const hmr = typeof ctx.get === 'function' ? ctx.get('hmr') : undefined
    if (hmr === undefined) return
    const handle = installHmrReconcileGuard(hmr, saveGate, {
      logger: ctx.logger,
      // A failed retry must not sit on the idle listener alone: back off and
      // try again, and say so once the bound is reached. Both the exhaustion
      // report and the never-idle deadline land in the runtime log.
      retryDelayMs: 1_000,
      notify: message => {
        hmrDeferred = true
        hub.broadcast({ type: 'agent/notice', agentId: 'hmr', level: 'info', text: `acp: ${message}` })
      },
      onSettled: () => {
        hmrDeferred = false
        hub.broadcast({ type: 'hmr/settled' })
      },
    })
    // A degraded attempt (missing reconcileProfile / runExclusive, a frozen
    // service, a read-only property) leaves the HMR service untouched. Not
    // recording it is what lets a later `ctx.inject(['hmr'])` retry once the
    // service recovers.
    if (!handle.installed) return
    restoreHmrGuard = handle
  }
  installHmrGuard()
  if (typeof ctx.inject === 'function') {
    // HMR may load after this plugin; late arrival must still install.
    ctx.inject(['hmr'], () => { installHmrGuard() })
  }
  ctx.effect(() => () => {
    if (hmrDeferred) {
      hmrDeferred = false
      hub.broadcast({ type: 'hmr/settled' })
    }
    restoreHmrGuard?.()
    restoreHmrGuard = undefined
  }, 'dsh-ntr: hmr hot-reload guard')
  // Built-in update: the plugin never downloads or swaps files itself. The
  // harness plugin manager owns the install; this only relays its facts.
  // `resolveManager` re-probes on every call so a late-loading service is
  // picked up without an `inject` dependency (a host without it must still
  // load this plugin, and then reports `unsupported`).
  const updateService = new UpdateService({
    resolveManager: () => (typeof ctx.get === 'function' ? ctx.get('pluginManager') : undefined) as UpdateManagerLike | undefined,
    currentVersion: PLUGIN_VERSION,
    isBusy: () => manager.hasActiveTurns(),
  })
  manager.setUpdateService(updateService)
  // Reload this plugin in place (the settings footer's button): the manager's
  // own bundle toggle under HMR, never a host restart (see bundle-reload.ts).
  // The trace goes to the process console, not `ctx.logger`: the host's
  // logger only feeds an in-memory buffer that nothing prints in the web
  // profile, and a failed re-enable is reported after this plugin — its
  // settings page, its SSE — is already gone.
  let bundleUnloaded = false
  ctx.effect(() => () => { bundleUnloaded = true }, 'dsh-ntr: bundle reload probe')
  const bundleReload = new BundleReloadService({
    resolveManager: () => (typeof ctx.get === 'function' ? ctx.get('pluginManager') : undefined) as BundleReloadManagerLike | undefined,
    hasHmr: () => typeof ctx.get === 'function' && ctx.get('hmr') !== undefined,
    isBusy: () => updateService.isApplying() || manager.hasActiveTurns(),
    isUnloaded: () => bundleUnloaded,
    warn: message => { console.warn(`dsh-ntr: ${message}`) },
  })
  // The RAW patch-file deadlines, before validation filled the defaults in.
  // `validateConfig` returns a number for every knob, so the validated object
  // cannot tell "the deployment asked for 10 minutes" from "the deployment said
  // nothing and 5 minutes is the built-in default" — and the settings card has
  // to say which of the two the user is looking at (and what the reset button
  // returns to). Only the keys the file actually names are declared.
  const rawConfig = (config ?? {}) as Record<string, unknown>
  const configuredDeadlines: Partial<Record<ApprovalDeadlineKey, number>> = {}
  // The window the file actually named — the new key, or the legacy one it
  // folded into (same order `validateConfig` resolves them in, so the card's
  // baseline and the running value never disagree).
  const rawWindow = rawConfig.permissionTimeoutMs
    ?? rawConfig.nativeApprovalTimeoutMs
    ?? rawConfig.permissionFallbackTimeoutMs
  if (typeof rawWindow === 'number' && Number.isFinite(rawWindow)) {
    configuredDeadlines.permissionTimeoutMs = rawWindow
  }
  if (typeof rawConfig.elicitationTimeoutMs === 'number' && Number.isFinite(rawConfig.elicitationTimeoutMs)) {
    configuredDeadlines.elicitationTimeoutMs = rawConfig.elicitationTimeoutMs
  }
  // The mode is declared the same way: only when the file actually names it.
  const configuredMode = rawConfig.permissionTimeoutMode === 'abort' || rawConfig.permissionTimeoutMode === 'auto' || rawConfig.permissionTimeoutMode === 'wait'
    ? rawConfig.permissionTimeoutMode
    : undefined
  manager.setConfiguredApprovalDeadlines(configuredDeadlines, configuredMode)

  // The idle-release baseline the settings page's pick outranks. Only the
  // raw value counts: `validateConfig` fills a default in, so the
  // validated number cannot tell "the file says 10 minutes" from
  // "the file says nothing, so 30 minutes applies".
  const configuredIdleTimeoutMs = typeof rawConfig.idleTimeoutMs === 'number' ? rawConfig.idleTimeoutMs : undefined
  manager.setConfiguredIdleRelease(configuredIdleTimeoutMs)
  // The delegate baseline: `validateDelegateConfig` keeps only the keys the
  // patch file names, so the settings page's picks outrank it per key.
  manager.setConfiguredDelegate(resolved.delegate)
  // acp_delegate (docs/plan/acp-delegate-native-subagent.md): one self-contained
  // task per call to a configured ACP agent, in its OWN process. The modules
  // never import the manager — every capability arrives as a closure here.
  const delegateNotify = (text: string, agentId?: string): void => { manager.hub.broadcast({ type: 'agent/notice', agentId: agentId ?? manager.defaultAgent() ?? 'acp', level: 'info', text }) }
  // Type-only cast: cordis 4.1.0's Context.on generic overloads don't unify with the mask's structural face; its runtime probes (typeof on + try/catch) guard every call.
  const delegateForceMask = new AcpDelegateForceMask({ ctx: ctx as unknown as DelegateForceMaskCtx, notify: delegateNotify })
  const delegateService = new AcpDelegateService({
    hub: manager.hub,
    agents: () => manager.agentViews(),
    defaultAgent: () => manager.defaultAgent(),
    delegateConfig: () => manager.delegateConfig(),
    startSession: (agentId, cwd, opts) => manager.startSession(agentId, cwd, opts),
    validateCwd: delegateCwdFence(() => manager.agentViews()),
    sessionWorkspace: dshSessionId => manager.resolveSessionWorkspace(dshSessionId),
    setPermissionPolicy: (sessionId, policy) => manager.setPermissionPolicy(sessionId, policy),
    sessionOptions: sessionId => manager.sessionOptions(sessionId),
    setMode: (sessionId, modeId) => manager.setMode(sessionId, modeId),
    setConfigOption: (sessionId, configId, value) => manager.setConfigOption(sessionId, configId, value),
    notify: delegateNotify,
    defOf: agentId => manager.defOf(agentId),
    prompt: (sessionId, text) => manager.prompt(sessionId, text),
    cancel: sessionId => manager.cancel(sessionId),
    closeSession: sessionId => manager.closeSession(sessionId),
    transcript: (sessionId, afterSeq) => manager.transcript(sessionId, afterSeq),
  })
  // Provide `ntrLlm` after `delegateService` exists so no synchronous consumer
  // during `ctx.provide` can hit the `delegateService` TDZ.
  const ntrLlm = new NtrLlmService({
    hub,
    agentViews: () => manager.agentViews(),
    agentCatalog: agentId => manager.agentCatalog(agentId),
    defOf: agentId => manager.defOf(agentId),
    startSession: (agentId, cwd, opts) => manager.startSession(agentId, cwd, opts),
    setPermissionPolicy: (sessionId, policy) => manager.setPermissionPolicy(sessionId, policy),
    sessionOptions: sessionId => manager.sessionOptions(sessionId),
    setConfigOption: (sessionId, configId, value) => manager.setConfigOption(sessionId, configId, value),
    prompt: (sessionId, prompt) => manager.prompt(sessionId, prompt),
    cancel: sessionId => manager.cancel(sessionId),
    closeSession: sessionId => manager.closeSession(sessionId),
    transcript: (sessionId, afterSeq) => manager.transcript(sessionId, afterSeq),
    serialize: (agentId, command, signal, task) => delegateService.runSerialized(agentId, command, signal, task),
  })
  if (typeof ctx.provide === 'function') ctx.provide('ntrLlm', ntrLlm)
  /**
   * The optional native subagent seam (`ctx.subagents`, host 0.2.2+). Probed
   * structurally and NEVER injected at the top level: an old host without it
   * keeps the legacy synchronous delegate shell. When present, the plugin
   * registers the `acp` and `acp-local` providers (effect-scoped disposers)
   * and the tool registers the async activation shell; the seam is re-judged on every
   * registration sync and on late arrival.
   */
  const probeSubagents = (): DelegateSubagentsLike | undefined => {
    let raw: unknown
    try { raw = typeof ctx.get === 'function' ? ctx.get('subagents') : undefined } catch { return undefined }
    if (raw === null || typeof raw !== 'object') return undefined
    const service = raw as Partial<DelegateSubagentsLike>
    if (typeof service.registerProvider !== 'function' || typeof service.startActivation !== 'function') return undefined
    return service as DelegateSubagentsLike
  }
  const delegateProvider = new AcpSubagentProvider({ service: delegateService })
  const localProvider = new AcpLocalSubagentProvider()
  let providerDisposers: Array<() => void> = []
  const wireSubagentProvider = (): void => {
    if (providerDisposers.length > 0) return
    const subagents = probeSubagents()
    if (subagents === undefined) return
    const registered: Array<() => void> = []
    try {
      for (const provider of [delegateProvider, localProvider]) {
        const disposer = subagents.registerProvider(provider)
        registered.push(typeof disposer === 'function' ? disposer as () => void : () => {})
      }
      providerDisposers = registered
    } catch (error) {
      for (const dispose of registered) {
        try { dispose() } catch { /* registration rollback */ }
      }
      delegateNotify(`acp: subagent provider registration failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  // Provider registration runs BEFORE the tool registration's first sync: a
  // native shell whose provider is not registered yet would answer NO_PROVIDER.
  ctx.effect(() => {
    wireSubagentProvider()
    return () => {
      const disposers = providerDisposers
      providerDisposers = []
      for (const disposer of disposers) {
        try { disposer() } catch { /* teardown never throws */ }
      }
    }
  }, 'dsh-ntr: acp subagent provider')
  const delegateRegistration = new AcpDelegateRegistration({
    ctx,
    service: delegateService,
    config: () => manager.delegateConfig(),
    forceMask: delegateForceMask,
    notify: delegateNotify,
    subagents: probeSubagents,
    continuableAvailable: () => {
      try { return ctx.get('sessionPersistence') !== undefined && ctx.get('sessionQuery') !== undefined } catch { return false }
    },
    // The schema's roster (per-agent description + delegation defaults) read
    // live from the manager; the registration hashes it into its signature so
    // an edit lands in the next request header.
    roster: () => delegateAgentDocs(manager.agentViews(), manager.delegateSettings()?.agentDefaults),
    // `acp_release`: the same idle release the timer runs, on demand.
    release: {
      agents: () => manager.agentViews().map(view => ({ id: view.id, title: view.title })),
      release: async agentId => manager.releaseIdleProcesses(agentId),
    },
  })
  manager.setDelegateRegistration(delegateRegistration)
  const childPolicy = new AcpChildPolicyService({
    hub,
    setPermissionPolicy: (sessionId, policy) => manager.setPermissionPolicy(sessionId, policy),
    autoPolicy: agentId => autoPolicyFor(agentId, manager.defOf(agentId)?.command),
    notify: delegateNotify,
  })
  const childForward = new AgentMessageForward({
    isBusy: (dshSessionId, agentId) => manager.childTurnBusy(dshSessionId, agentId),
    canReplace: (dshSessionId, agentId) => manager.canReplaceLocalChildTurn(dshSessionId, agentId),
    replaceBusyChild: followUp => {
      const subagents = probeSubagents()
      const interrupt = subagents?.interrupt
      if (typeof interrupt !== 'function') return
      const agents = (typeof ctx.get === 'function' ? ctx.get('agents') : undefined) as AgentRegistryLike | undefined
      const child = agents?.get?.(followUp.childId) as WakingAgentLike | undefined
      const replace = (authority: { kind: 'user' } | { kind: 'ancestor'; agent: object }): void => {
        try {
          manager.replaceLocalChildTurn(followUp.childId, followUp.targetAgentId, followUp.messageId, () => {
            interrupt.call(subagents, followUp.childId, authority as never)
            if (child === undefined || followUp.messageId === undefined) return
            const message = [...child.inbox.nextTurn, ...child.inbox.nextStep].find(item => item.id === followUp.messageId)
            if (message === undefined) return
            if (!child.inbox.remove(message.id)) return
            try {
              child.send(message, 'next-turn', true)
            } catch {
              // The wake failed; restore the message rather than dropping it.
              child.inbox.append('next-turn', message)
            }
          })
        } catch {
          // A refused interrupt leaves the queued message for the next host turn.
        }
      }
      if (followUp.sourceKind === 'user') {
        replace({ kind: 'user' })
        return
      }
      const sender = agents?.get?.(followUp.senderSessionId)
      if (sender !== undefined) replace({ kind: 'ancestor', agent: sender })
    },
    resolveName: (sender, name, signal) => {
      const subagents = probeSubagents()
      if (subagents?.resolveName === undefined) throw new Error('acp-local: host cannot resolve subagent names')
      return subagents.resolveName(sender as never, name, signal)
    },
  })
  manager.setChildInterop(childForward, childPolicy)
  const onEvent = typeof ctx.on === 'function'
    ? ctx.on.bind(ctx) as (event: string, listener: (...args: never[]) => unknown) => unknown
    : (_event: string, _listener: (...args: never[]) => unknown): (() => void) => () => {}
  const interopEvents = {
    get: (name: string) => { try { return ctx.get(name) } catch { return undefined } },
    on: (event: string, listener: (payload: unknown) => unknown) => onEvent(event, listener as (...args: never[]) => unknown),
  }
  const routeBinder = new SubagentRouteBinder({
    ctx: interopEvents,
    patchChatChoice: (dshSessionId, patch) => manager.patchChatChoice(dshSessionId, patch),
    chatChoice: dshSessionId => manager.chatChoice(dshSessionId),
    delegateDefaults: agentId => {
      const defaults = manager.delegateConfig().agentDefaults[agentId]
      return {
        ...(defaults?.model === undefined ? {} : { model: defaults.model }),
        ...(defaults?.effort === undefined ? {} : { effort: defaults.effort }),
        ...(defaults?.mode === undefined ? {} : { mode: defaults.mode }),
      }
    },
    notify: delegateNotify,
  })
  manager.setChildSessionSetup((session, childId) => routeBinder.initializeSession(session, childId))
  const childLifecycle = new AcpChildLifecycle({
    ctx: interopEvents,
    reportAudit: childId => childPolicy.reportAudit(childId),
  })
  const offPreExecute = onEvent('tools/pre-execute', async (exec: unknown, next: () => Promise<unknown>) => childForward.beforeTool(
    exec as unknown as import('./bridge.ts').SendMessageExecutionLike,
    next as () => Promise<import('./bridge.ts').PreToolDecisionLike>,
  ))
  const offInboxInserted = onEvent('agent/inbox/inserted', (payload: unknown) => childForward.onInboxInserted(payload))
  ctx.effect(() => () => {
    if (typeof offPreExecute === 'function') offPreExecute()
    if (typeof offInboxInserted === 'function') offInboxInserted()
    childLifecycle.dispose()
    routeBinder.dispose()
    childPolicy.dispose()
  }, 'dsh-ntr: acp local continuable children')
  // Advisor mode (stages 1–4: native/NTR root sessions × native model / ACP
  // agent advisor). The service listens to the host's agent loop events (and
  // the manager's filtered NTR tool-completion seam), runs the native channel
  // through `ctx.get('llm')` or the ACP channel through a temporary ACP session
  // on the manager, and owns the per-session plugin record. Settings stay in
  // the manager/SettingsService; the service reads them live on every review,
  // so a settings write needs no restart.
  const hostAgentFor = (dshSessionId: string): AdvisorAgentLike | undefined => {
    try {
      const agents = (typeof ctx.get === 'function' ? ctx.get('agents') : undefined) as AgentRegistryLike | undefined
      const direct = agents?.get?.(dshSessionId)
      if (direct !== undefined) return direct as unknown as AdvisorAgentLike
      for (const candidate of agents?.list?.() ?? []) {
        if (candidate?.session?.id === dshSessionId) return candidate as unknown as AdvisorAgentLike
      }
    } catch { /* optional host seam */ }
    return undefined
  }
  let advisorToolRegistration: AcpAdvisorToolRegistration | undefined
  const advisorBindingStore = new AcpAdvisorBindingStore()
  const advisor = new AcpAdvisorService({
    hub,
    settings: () => manager.advisorSettings(),
    defaultPreset: () => manager.defaultPresetId(),
    bindingStore: advisorBindingStore,
    sessionCommand: session => {
      const dshSessionId = typeof session.id === 'string' && session.id !== '' ? session.id : undefined
      if (dshSessionId === undefined) return undefined
      const agentId = manager.chatAgentFor(dshSessionId)
        ?? manager.chatChoice(dshSessionId)?.agentId
        ?? manager.lockedAgentFor(dshSessionId)
        ?? manager.defaultAgent()
        ?? manager.autoDefaultAgent().agentId
      return agentId === undefined ? undefined : manager.defOf(agentId)?.command
    },
    onSessionSwitchChanged: () => { advisorToolRegistration?.sync() },
    onSessionKindChanged: () => { advisorToolRegistration?.sync() },
    getLlm: () => {
      try { return (typeof ctx.get === 'function' ? ctx.get('llm') : undefined) as unknown as AdvisorLlmLike | undefined } catch { return undefined }
    },
    onEvent: (name, listener) => onEvent(name, listener as (...args: never[]) => unknown),
    sessions: () => {
      try { return (typeof ctx.get === 'function' ? ctx.get('sessions') : undefined) as never } catch { return undefined }
    },
    readWorkspaceDiff: readAdvisorWorkspaceDiff,
    ntr: {
      messages: (dshSessionId, base) => ntrAdvisorMessages(manager, dshSessionId, base),
      onToolCompleted: sink => setNtrAdvisorToolObserver(manager, sink),
    },
    ntrAgent: dshSessionId => hostAgentFor(dshSessionId),
    acp: {
      defOf: agentId => manager.defOf(agentId),
      modelReasoning: (agentId, modelValue) => {
        if (manager.defOf(agentId) === undefined) return undefined
        const catalog = manager.agentCatalog(agentId)
        if (modelValue !== undefined && catalog.reasoningByModel !== undefined
          && Object.prototype.hasOwnProperty.call(catalog.reasoningByModel, modelValue)) {
          return catalog.reasoningByModel[modelValue]
        }
        return modelValue === undefined || catalog.currentModel?.value === modelValue
          ? catalog.reasoning
          : undefined
      },
      startSession: (agentId, cwd, opts) => manager.startSession(agentId, cwd, opts),
      setPermissionPolicy: (sessionId, policy) => manager.setPermissionPolicy(sessionId, policy),
      sessionOptions: sessionId => manager.sessionOptions(sessionId),
      acpSessionId: sessionId => manager.acpSessionIdOf(sessionId),
      setConfigOption: (sessionId, configId, value) => manager.setConfigOption(sessionId, configId, value),
      prompt: (sessionId, text) => manager.prompt(sessionId, text),
      ensureLive: (sessionId, restore) => manager.ensureSessionLive(sessionId, restore),
      cancel: sessionId => manager.cancel(sessionId),
      closeSession: sessionId => manager.closeSession(sessionId),
      transcript: (sessionId, afterSeq) => manager.transcript(sessionId, afterSeq),
      transcriptHead: sessionId => manager.transcriptHead(sessionId),
      subscribe: sink => hub.subscribe(sink),
      readWorkspaceStatus: readAdvisorWorkspaceStatus,
      serialize: (agentId, command, signal, task) => delegateService.runSerialized(agentId, command, signal, task),
    },
  })
  let advisorSettingsWrite: Promise<void> = Promise.resolve()
  manager.advisor = {
    settings: () => manager.advisorSettings(),
    setSettings: patch => {
      const next = advisorSettingsWrite.catch(() => undefined).then(async () => {
        const sanitized = await advisor.sanitizeSettingsPatch(patch)
        await manager.setAdvisorSettings(sanitized)
        advisor.onSettingsChanged()
        advisorToolRegistration?.sync()
      })
      advisorSettingsWrite = next
      return next
    },
    models: () => advisor.models(),
    presets: () => manager.presetOptions(),
    modelInfo: (provider, model) => advisor.modelInfo(provider, model),
    test: () => advisor.test(),
    sessionState: dshSessionId => advisor.sessionState(dshSessionId),
    prepareSession: dshSessionId => advisor.prepareSession(dshSessionId),
    sessionToolActive: dshSessionId => advisor.sessionToolActive(dshSessionId),
    setSession: (dshSessionId, enabled, route, reasoningEffort) => advisor.setSession(dshSessionId, enabled, route, reasoningEffort),
    stopReview: dshSessionId => advisor.stopReview(dshSessionId),
    settleAdvice: (dshSessionId, reviewId, accept) => advisor.settleAdvice(dshSessionId, reviewId, accept),
    invalidateAgent: agentId => {
      advisor.invalidateAgent(agentId)
      if (manager.defOf(agentId) === undefined) assistantHost.invalidateAgent(agentId)
    },
  }
  const assistantHost = createAssistantHost({
    ctx,
    hub,
    manager,
    isHiddenByOthers: sessionId => advisor.hidesSession(sessionId) || ntrLlm.hidesSession(sessionId),
  })
  onAssistantDomainChanged = () => { assistantHost.onDomainChanged() }
  const mergeOwnership = (
    a: 'owned' | 'none' | 'unverified',
    b: 'owned' | 'none' | 'unverified',
  ): 'owned' | 'none' | 'unverified' => {
    if (a === 'owned' || b === 'owned') return 'owned'
    if (a === 'unverified' || b === 'unverified') return 'unverified'
    return 'none'
  }
  // Native session management: protect and clean up both advisor and assistant hidden bindings.
  manager.setAdvisorSessionHooks({
    inspectByAcpSessionId: (agentId, acpSessionId) => mergeOwnership(
      advisorBindingStore.inspectByAcpSessionId(agentId, acpSessionId),
      assistantHost.inspectByAcpSessionId(agentId, acpSessionId),
    ),
    invalidateByAcpSessionId: (agentId, acpSessionId) => {
      advisor.invalidateByAcpSessionId(agentId, acpSessionId)
      assistantHost.invalidateByAcpSessionId(agentId, acpSessionId)
    },
  })
  ctx.effect(() => () => {
    onAssistantDomainChanged = undefined
    assistantHost.dispose()
  }, 'dsh-ntr: personal assistant')
  onArchivedAdvisorSession = dshSessionId => { advisor.onSessionArchived(dshSessionId) }
  ctx.effect(() => {
    const dispose = advisor.attach()
    return () => {
      onArchivedAdvisorSession = undefined
      manager.advisor = undefined
      manager.setAdvisorSessionHooks(undefined)
      dispose()
    }
  }, 'dsh-ntr: advisor mode')
  const advisorToolInject = typeof ctx.inject === 'function'
    ? ctx.inject.bind(ctx) as unknown as (names: string[], callback: () => void) => unknown
    : undefined
  advisorToolRegistration = new AcpAdvisorToolRegistration({
    ctx: {
      get: (name: string) => {
        try { return typeof ctx.get === 'function' ? ctx.get(name) : undefined } catch { return undefined }
      },
      on: (event: string, listener: (payload: unknown) => void) =>
        onEvent(event, listener as (...args: never[]) => unknown),
      ...(advisorToolInject === undefined ? {} : { inject: advisorToolInject }),
    },
    settings: () => manager.advisorSettings(),
    eligible: session => advisor.toolEligible(session, 'native'),
    consult: (session, signal) => advisor.consult(session, signal),
    notify: delegateNotify,
  })
  ctx.effect(() => {
    advisorToolRegistration?.sync()
    return () => {
      advisorToolRegistration?.dispose()
      advisorToolRegistration = undefined
    }
  }, 'dsh-ntr: advisor native tool')
  const interopRuntime = createInteropMcpRuntime({
    tokens: manager.interopTokens,
    serverVersion: PLUGIN_VERSION || '0.0.0',
    continuableAvailable: () => {
      try {
        return probeSubagents() !== undefined
          && ctx.get('sessionPersistence') !== undefined
          && ctx.get('sessionQuery') !== undefined
      } catch { return false }
    },
    defOf: agentId => manager.defOf(agentId),
    agentViews: () => manager.agentViews(),
    delegateSettings: () => manager.delegateSettings(),
    resolveDelegate: (args, exec) => delegateService.resolve(args, exec as never),
    validateLocalCwd: resolved => delegateService.validateLocalCwd(resolved),
    childTurnBusy: (dshSessionId, agentId) => manager.childTurnBusy(dshSessionId, agentId),
    canReplaceLocalChildTurn: (dshSessionId, agentId) => manager.canReplaceLocalChildTurn(dshSessionId, agentId),
    isTurnActive: dshSessionId => {
      const controller = manager.turnStreamFor(dshSessionId)
      return controller !== undefined && !controller.isTurnClosed
    },
    setInteropMcpUrl: ensurer => manager.setInteropMcpUrl(ensurer),
    getCtxService: name => { try { return typeof ctx.get === 'function' ? ctx.get(name as never) : undefined } catch { return undefined } },
    onEvent: (event, listener) => onEvent(event, listener as (...args: never[]) => unknown),
    probeSubagents: () => probeSubagents() as ReturnType<Parameters<typeof createInteropMcpRuntime>[0]['probeSubagents']>,
    // Keep issued chat connections reachable while the advisor route is edited.
    advisorToolActive: dshSessionId => {
      try { return advisor.sessionToolAvailable(dshSessionId) } catch { return false }
    },
    advisorAvailable: async dshSessionId => isAdvisorMcpToolVisible(await advisor.sessionState(dshSessionId)),
    advisorConsult: (callerAgent, signal) => advisor.consult(callerAgent.session, signal),
    delegateAvailable: agentId => agentId !== undefined && manager.defOf(agentId)?.allowChatDelegate === true,
  })

  ctx.effect(() => () => interopRuntime.dispose(), 'dsh-ntr: acp chat-interop mcp server')

  // Registration lifecycle: this initial sync is the REAL first registration
  // (the manager's boot replay ran before the seam was wired); unload / HMR
  // disposes the tool insertion and every force mask. Late tools / agents
  // services are handled inside registration / forceMask (probe + ctx.inject).
  ctx.effect(() => {
    delegateRegistration.sync()
    return () => { delegateRegistration.dispose() }
  }, 'dsh-ntr: acp delegate registration')
  // Conditional global registration for `dsh_ntr__acp_tool_call`: lets
  // native-visible ACP sessions in non-NTR native-executor presets (such as
  // `standard`) execute display cards instead of recording `UNKNOWN_TOOL`,
  // while non-ACP steps stay clean — through step-time `when` on 0.2.2+ hosts
  // (`tools.resolve`) and through a per-Agent `tools.include` source on 0.3.0.
  const virtualToolRegistration = new AcpVirtualToolRegistration({
    ctx,
    notify: delegateNotify,
  })
  ctx.effect(() => {
    virtualToolRegistration.sync()
    return () => { virtualToolRegistration.dispose() }
  }, 'dsh-ntr: acp virtual tool registration')
  if (typeof ctx.inject === 'function') {
    // Late subagent seam: register the provider AND re-judge the tool shell.
    ctx.inject(['subagents'], () => {
      wireSubagentProvider()
      delegateRegistration.sync()
    })
  }

  // Boot hook kept only so this entry point's shape does not change:
  // `bootstrapCatalogs` is intentionally empty — boot never spawns an agent,
  // in any environment and for any `probeModelsOnBoot` value. Catalogs fill
  // from a gesture instead (a real session, `agent/probe-models`, or an
  // on-disk cache — see `BridgeManager.bootstrapCatalogs` / `agentCatalog`).
  manager.bootstrapCatalogs()

  /**
   * ACP 模式 preset status.
   *
   * The preset is a DECLARATION this package ships — `presets/acp/acp.patch.yml`
   * is one of our own `dsh.bundle.patch` files, so the harness composes the
   * `preset-acp` roster row with no install step. Nothing here copies files:
   * the legacy `~/.dsh/.agent-presets/<id>` directory is no longer read by the
   * harness at all, which is exactly why a copy there proves nothing.
   *
   * What the panel can still need is the roster's own verdict — the declaration
   * stays visible with a diagnostic when its activation fails — so the registry
   * service is probed (never injected: a missing service must not fail loading)
   * and read lazily. `list()` is never called during this activation: the
   * registry settles the Host tree while auditing a definition, so reading the
   * roster inside our own row would wait on ourselves.
   */
  const wirePresetRoster = (): void => {
    const roster = (typeof ctx.get === 'function' ? ctx.get('agentPresets') : undefined) as {
      list?(): Promise<readonly RosterPresetRow[]>
      defaultId?: unknown
    } | undefined
    const list = roster?.list
    if (roster === undefined || typeof list !== 'function') return
    manager.setPresetRosterReader(() => list.call(roster))
    manager.setPresetDefaultReader(() => {
      try {
        const id = roster.defaultId
        return typeof id === 'string' && id !== '' ? id : undefined
      } catch {
        return undefined
      }
    })
  }

  wirePresetRoster()
  if (typeof ctx.inject === 'function') {
    // Late arrival: the registry may still be loading when this plugin applies.
    ctx.inject(['agentPresets'], () => { wirePresetRoster() })
  }

  /**
   * Optional host MCP sources — `ctx.mcpManager` (DSH 0.2.2+) and the loader's
   * `dsh-mcp-client` rows — probed structurally and never declared in top-level
   * `inject` so older hosts keep loading this plugin. The reader resolves both
   * services afresh on every read, so it never answers from a stale view of a
   * service that has since been replaced.
   */
  const wireHostMcp = (): void => {
    const probe = (key: string): unknown => (typeof ctx.get === 'function' ? ctx.get(key) : undefined)
    if (probe('mcpManager') === undefined && probe('loader') === undefined) return
    manager.setHostMcpReader((excluded) => readHostMcpSources({
      mcpManager: probe('mcpManager') as HostMcpManagerLike | undefined,
      loader: probe('loader') as HostMcpLoaderLike | undefined,
    }, excluded))
  }
  wireHostMcp()
  if (typeof ctx.inject === 'function') {
    // Late arrival: either source may still be loading when this plugin applies.
    for (const service of ['mcpManager', 'loader']) ctx.inject([service], () => { wireHostMcp() })
  }

  /**
   * Workspace routing: the sidebar's selected workspace IS the chat session's
   * workspace, so the agent's session and its process both run there (see
   * `chatWorkspaceRoot` and `getOrCreateDshSession`).
   *
   * This is the ONLY host state the turn path still needs. It used to also
   * resolve the session's access mode so the host could arbitrate the agent's
   * permission asks — that mapping is retired: an ACP agent is fully
   * autonomous, its `session/request_permission` is mapped to the user
   * unchanged, and DSH's sandbox has no reach into the agent's own process
   * anyway. See docs/acp-convergence.md §2.3.
   */
  const wireWorkspace = (): void => {
    const sandboxPolicy = (typeof ctx.get === 'function' ? ctx.get('sandboxPolicy') : undefined) as SandboxPolicyLike | undefined
    const sessions = (typeof ctx.get === 'function' ? ctx.get('sessions') : undefined) as SessionsLike | undefined
    if (sandboxPolicy === undefined || sessions === undefined) return
    manager.setSessionWorkspaceResolver(dshSessionId => {
      try {
        const session = sessions.get(dshSessionId)
        if (session === undefined) return undefined
        const policy = sandboxPolicy.resolve({ session })
        const root = typeof policy?.workspaceRoot === 'string' && policy.workspaceRoot !== '' ? policy.workspaceRoot : undefined
        const additionalRoots = (Array.isArray(policy?.additionalWritableRoots) ? policy.additionalWritableRoots : [])
          .filter((item): item is string => typeof item === 'string' && item !== '')
        if (root === undefined && additionalRoots.length === 0) return undefined
        return {
          ...(root !== undefined ? { workspaceRoot: root } : {}),
          ...(additionalRoots.length > 0 ? { additionalRoots } : {}),
        }
      } catch {
        // A lookup failure must never break a turn.
        return undefined
      }
    })
  }

  /**
   * ACP-mode resolver wiring: whether a chat session runs the ACP agent preset.
   * Read from the session log rather than from a marker we set ourselves, so it
   * cannot drift from the roster.
   *
   * THREE fact sources, newest-wins: the live session store (`ctx.sessions`,
   * in-memory log, always fresh) — then the persistence store, because a
   * session whose last turn predates this process is not live anywhere and the
   * browser's surfaces ask exactly such cold sessions — then nothing
   * (`undefined`, which every consumer reads as "not ACP", the allowed
   * failure mode).
   */
  const wireAcpMode = (): void => {
    const sessions = (typeof ctx.get === 'function' ? ctx.get('sessions') : undefined) as SessionsLike | undefined
    if (sessions === undefined) return
    manager.setAcpModeResolver(dshSessionId => {
      try {
        const session = sessions.get(dshSessionId)
        // An event-less session object proves nothing: `sessions.get` hands
        // back placeholders for ids it has not hydrated (a restarted process
        // serves empty stubs for cold sessions), and folding an empty log
        // reads as the default preset — a guess, not a fact. Only a log with
        // rows may answer synchronously; anything else falls through to the
        // persisted log, which is the authoritative fold.
        if (session !== undefined && (session.events?.length ?? 0) > 0) {
          return sessionAgentPreset(session) === ACP_PRESET_ID
        }
      } catch {
        // Fall through to the cold read.
      }
      return coldAcpMode(dshSessionId)
    })
  }

  /**
   * The ACP-preset verdict for a COLD session, read from the persistence
   * store. The read handle observes the log without taking ownership (another
   * writer, live or in another process, is untouched); the header plus the
   * last `agent-preset/selected` event are the whole fold — the same
   * newest-selection-wins rule the host's own `resolveSessionPreset` applies.
   * Returns `undefined` when the service is absent, the session is unknown, or
   * anything throws: a failed lookup must never read as "definitely not ACP".
   */
  const coldAcpMode = async (dshSessionId: string): Promise<boolean | undefined> => {
    const persistence = (typeof ctx.get === 'function' ? ctx.get('sessionPersistence') : undefined) as PersistenceLike | undefined
    if (persistence === undefined || typeof persistence.open !== 'function') return undefined
    try {
      const handle = await persistence.open(dshSessionId, 'read')
      try {
        const tail = await handle.read(0, COLD_READ_MAX_EVENTS)
        return sessionAgentPresetFromLog(handle.header?.agentPreset, tail?.events ?? []) === ACP_PRESET_ID
      } finally {
        await handle.close()
      }
    } catch {
      return undefined
    }
  }

  /**
   * Optional host integration: record detached ACP workers as EXTERNAL
   * children in the parent chat session's subagent catalog. Display-only — the
   * host renders them as read-only "external task" rows with no child
   * session, activity or continuation — and is skipped silently on hosts
   * without the catalog event.
   */
  const wireSubagentCatalog = (): void => {
    const sessions = (typeof ctx.get === 'function' ? ctx.get('sessions') : undefined) as SessionsLike | undefined
    if (sessions === undefined) return
    manager.setSubagentCatalogReporter((dshSessionId, childId, label) => {
      let session: SessionCatalogLike | undefined
      try {
        session = sessions.get(dshSessionId)
      } catch {
        return
      }
      appendExternalSubagentCatalog(session, childId, label)
    })
  }

  /**
   * Optional host integration: let an IDLE CodeBuddy background drain wake its
   * conversation. The host registry is probed structurally — a deployment
   * without `ctx.agents` keeps the transcript-only behavior.
   */
  const wireChatAgent = (): void => {
    const agents = (typeof ctx.get === 'function' ? ctx.get('agents') : undefined) as AgentRegistryLike | undefined
    if (agents === undefined || typeof agents.list !== 'function') return
    manager.setDshAgentResolver(dshSessionId => {
      try {
        for (const agent of agents.list?.() ?? []) {
          if (agent?.session?.id === dshSessionId) return agent
        }
      } catch {}
      return undefined
    })
  }

  /**
   * Native session management: whether a DSH conversation still exists.
   *
   * Wired UNCONDITIONALLY (never `ctx.inject`: Cordis would wait for all
   * three services at once). Every service is probed on demand inside the
   * resolver, and each list / delete request gets a fresh snapshot probe.
   */
  const wireDshSessionExistence = (): void => {
    const probe = (key: string): unknown => {
      try { return typeof ctx.get === 'function' ? ctx.get(key) : undefined } catch { return undefined }
    }
    /** The service key is `workspaceRegistry`; `workspace` is the old spelling. */
    const readWorkspaceRegistry = (): DshWorkspaceRegistryLike | undefined => {
      for (const name of ['workspaceRegistry', 'workspace'] as const) {
        const candidate = probe(name) as DshWorkspaceRegistryLike | undefined
        if (candidate === undefined) continue
        try {
          // A registry that is registered but not started yet throws from this
          // getter; keep the old fail-closed existence probe instead of failing
          // the caps/list/delete request.
          if (Array.isArray(candidate.archivedSessionIds)) return candidate
        } catch { /* try the legacy service key */ }
      }
      return undefined
    }
    manager.setDshSessionExistsResolver(() => {
      const sessions = probe('sessions') as SessionsLike | undefined
      const sessionQuery = probe('sessionQuery') as { listSessions?: () => Promise<readonly unknown[]> } | undefined
      const sessionPersistence = probe('sessionPersistence') as { stat?: (id: string) => unknown } | undefined
      const workspaceRegistry = readWorkspaceRegistry()
      const archivedSessionIds = (): Iterable<string> | undefined => {
        const raw = workspaceRegistry?.archivedSessionIds
        if (!Array.isArray(raw)) return undefined
        return raw.filter((id): id is string => typeof id === 'string')
      }
      return createDshSessionExistsProbe({
        ...(sessions === undefined ? {} : { liveSession: (id: string) => sessions.get(id) }),
        ...(sessionQuery === undefined ? {} : { sessionQuery }),
        ...(sessionPersistence === undefined ? {} : { sessionPersistence }),
        archivedSessionIds,
      })
    })
    // DSH has no UI-level session delete; its session-persistence seam does
    // (`reserveDeletion`). Wire the optional host face that deletes the
    // archived DSH conversations too; an older host simply reports unsupported.
    manager.setDshArchivedDeleteResolver(() => createDshArchivedDeleteHost({
      sessionPersistence: probe('sessionPersistence') as DshSessionStorageLike | undefined,
      workspaceRegistry: readWorkspaceRegistry(),
    }))
    manager.setDshSessionTitlesResolver(() => createDshSessionTitlesLookup({
      sessionQuery: probe('sessionQuery') as { readTitleSnapshots?: (ids: readonly string[]) => Promise<readonly unknown[]> } | undefined,
    }))
    manager.setDshArchiveResolver(() => createDshArchiveHost(
      readWorkspaceRegistry() as DshArchiveWorkspaceRegistryLike | undefined,
    ))
  }

  wireWorkspace()
  wireDshSessionExistence()
  if (typeof ctx.inject === 'function') {
    // Late arrival for the workspace collaborators: a deployment missing one
    // service must not fail this plugin's activation.
    ctx.inject(['sandboxPolicy', 'sessions'], () => {
      wireWorkspace()
    })
  }
  // The ACP-preset verdict only needs the session store (live) and the
  // persistence store (cold); the sandbox knobs are NOT its dependencies.
  wireAcpMode()
  wireSubagentCatalog()
  wireChatAgent()
  if (typeof ctx.inject === 'function') {
    ctx.inject(['sessions'], () => {
      wireAcpMode()
      wireSubagentCatalog()
    })
    ctx.inject(['agents'], () => {
      wireChatAgent()
    })
  }

  const wireAttachments = (injectedCtx?: Context): void => {
    const c = injectedCtx ?? ctx
    let attachments: unknown
    try {
      if (typeof c.get === 'function') {
        attachments = c.get('attachments') ?? c.get('attachmentService')
      }
    } catch {}
    try {
      if (attachments === undefined) {
        attachments = (c as unknown as Record<string, unknown>).attachments ?? (c as unknown as Record<string, unknown>).attachmentService
      }
    } catch {}
    if (attachments !== undefined) {
      manager.setAttachmentResolver(attachments)
    } else {
      manager.setAttachmentResolver(c)
    }
  }
  wireAttachments()
  if (typeof ctx.inject === 'function') {
    ctx.inject(['attachments'], injectedCtx => { wireAttachments(injectedCtx) })
    ctx.inject(['attachmentService'], injectedCtx => { wireAttachments(injectedCtx) })
  }

  /** Registration handle: callable disposer, plus `replace` to re-announce routes. */
  interface LlmAdapterHandle {
    (): void
  }

  interface LlmService {
    registerAdapter(providers: string[], adapter: unknown): LlmAdapterHandle
  }

  const registerLlm = (llmHandle: LlmService): void => {
    ctx.effect(
      () => {
        // The route exists so the host's driver can reach this adapter at all:
        // `adapter.stream()` is the ONLY path by which anything lands in DSH's
        // session log, and the log is what the native chat plane renders from
        // (see docs/acp-convergence.md §1.2-1.3). By default `listModels('acp')`
        // advertises nothing; agents that explicitly opt into `nativeVisible`
        // publish their `exposedModels`-filtered variants (advisory only).
        const handle = llmHandle.registerAdapter(['acp'], adapter)
        const emit = (ctx as unknown as { emit?: unknown }).emit
        const unsubscribe = typeof emit === 'function'
          ? hub.subscribe(event => {
            if (
              event.type === 'agent/exposure'
              || event.type === 'catalog/updated'
              || (event.type === 'agent/status' && event.state === 'stopped')
            ) {
              ;(emit as (this: Context, name: string, provider: string) => void).call(ctx, 'llm/models-updated', 'acp')
            }
          })
          : undefined
        return () => {
          unsubscribe?.()
          if (typeof handle === 'function') handle()
        }
      },
      'dsh-ntr: acp llm adapter',
    )
  }

  const llmService = (typeof ctx.get === 'function' ? ctx.get('llm') : (ctx as unknown as { llm?: LlmService }).llm) as LlmService | undefined
  if (llmService && typeof llmService.registerAdapter === 'function') {
    registerLlm(llmService)
  } else if (typeof ctx.inject === 'function') {
    ctx.inject(['llm'], (innerCtx: Context) => {
      const innerLlm = (typeof innerCtx.get === 'function' ? innerCtx.get('llm') : (innerCtx as unknown as { llm?: LlmService }).llm) as LlmService | undefined
      if (innerLlm && typeof innerLlm.registerAdapter === 'function') {
        registerLlm(innerLlm)
      }
    })
  }

  const isSessionHidden = (sessionId: string): boolean =>
    advisor.hidesSession(sessionId) || ntrLlm.hidesSession(sessionId) || assistantHost.hidesSession(sessionId)

  const sseStreams = createAcpSseStreamController({
    hub,
    pendingPermissionViews: () => manager.pendingPermissionViews(),
    pendingElicitationViews: () => manager.pendingElicitationViews(),
    isHmrDeferred: () => hmrDeferred,
    suppress: event => {
      if (event.type === 'session/created' && event.session.hidden === true) return true
      const sessionId = (event as { sessionId?: unknown }).sessionId
      return typeof sessionId === 'string' && isSessionHidden(sessionId)
    },
    isSessionHidden,
  })

  ctx.effect(
    () => {
      const handler: ConnectionRpcHandler = (endpoint, payload, signal) => {
        if (signal.aborted) return Promise.resolve({ ok: false, error: { code: 'aborted', message: 'acp: request aborted', details: {} } })
        return dispatchRpc(manager, endpoint, payload, {
          streamEpoch: sseStreams.epoch,
          readReloadStatus: () => readPluginReloadStatus(ctx, manager.activeTurnViews(), readInstallation),
          reloadBundle: () => bundleReload.reload(),
          assistant: assistantHost.rpcSurface,
          isSessionHidden,
        })
      }
      const connection = ctx.connection as ChannelRegisteringConnection
      // `rpc.handle` binds the route owner through Connection's traceable shadow,
      // which re-roots service lookups at the Connection service's own scope — a
      // scope that does not inject `webServer`. On the desktop 0.1.7-rc.2
      // composition that read dies with `cannot get property "webServer" without
      // inject`, the entry fails to activate, and every /acp POST falls through
      // to the static 405 fallback. `register` takes the owning context
      // explicitly, so pass ours — it declares webServer.
      //
      // The probe is presence-only (the method is private, so there is no type to
      // check against), so treat surprises conservatively: a `register` that
      // throws counts as absent (nothing was registered → use the documented
      // path), while one that returns something other than the disposer this
      // effect needs is kept anyway (the channel works; re-registering it through
      // the fallback would register twice) with a no-op disposer.
      if (typeof connection.register === 'function') {
        try {
          const disposer = connection.register(ctx, '/acp', handler)
          return typeof disposer === 'function' ? disposer : () => Promise.resolve()
        } catch { /* an unusable `register` is no better than none */ }
      }
      return connection.rpc.handle('/acp', handler)
    },
    'dsh-ntr: /acp rpc channel',
  )

  ctx.effect(
    () => {
      const unregister = registerAcpSseRoute(ctx, sseStreams)
      return () => {
        if (typeof unregister === 'function') unregister()
        sseStreams.closeAll()
      }
    },
    'dsh-ntr: /api/acp/stream SSE route',
  )

  ctx.effect(
    () => async () => {
      await manager.shutdownAll()
    },
    'dsh-ntr: child teardown',
  )
}
