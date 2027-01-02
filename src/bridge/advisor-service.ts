/**
 * Advisor mode host service (stages 1–4: native and NTR root sessions ×
 * native model / ACP agent advisor).
 *
 * Owns the runtime-enforced review cadence on the host's native agent loop:
 * - `agent/pre-step` (waterfall): counts completed model steps, runs a mid-work
 *   review when due and injects advice through `{ kind: 'enter', messages }`.
 * - `agent/turn-stopping` (serial): delivery-time review; advice goes through
 *   `agent.steer(...)` so the turn stays open for the model to answer it.
 * - `agent/inbox/inserted`: a real user message zeroes the step cursor and
 *   aborts any in-flight review (D9 / D12).
 * - `session/event`: compaction end / summary marks a pending re-review (D21).
 *
 * Two advisor channels share this trigger core: the native model channel is a
 * one-shot tool-less `LlmRuntime.stream` request (physical read-only, D6); the
 * ACP channel runs a temporary ACP session on a configured agent sharing the
 * reviewed workspace (R13 / Q11). Both use the same timeout budget, fallback
 * chain, model lock, structured logging (D17/R5) and transient overlay frames.
 */

import type {
  AcpAdvisorCallLog,
  AcpAdvisorDeliveryStatus,
  AcpAdvisorDeliveryTiming,
  AcpAdvisorMode,
  AcpAdvisorModelInfo,
  AcpAdvisorModelsResult,
  AcpAdvisorPatch,
  AcpAdvisorReviewPhase,
  AcpAdvisorSessionConfig,
  AcpAdvisorSessionPatch,
  AcpAdvisorSessionRoute,
  AcpAdvisorSessionState,
  AcpAdvisorSettings,
  AcpAdvisorTestResult,
  AcpAdvisorTrigger,
} from '../protocol.ts'
import {
  DOUBAO_CAPABILITY_COPY,
  DOUBAO_CAPABILITY_ERROR_CODE,
  advisorAvailable,
  advisorChannelConfigured,
  advisorPresetAllowed,
  advisorSessionSettings,
  advisorToolActive,
  advisorToolAvailable,
  isDoubaoProgramCommand,
} from '../protocol.ts'
import {
  AcpError,
  EventHub,
  buildAdvisorRelayMessage,
  isAdvisorRelaySource,
} from '../impl.ts'
import type { AdvisorMessageLike } from '../impl.ts'
import { appendAdvisorSessionConfig } from './advisor-record.ts'
import { AdvisorSessionCache } from './advisor-session-cache.ts'
import { AcpAdvisorAcpRunner, type AdvisorAcpPort } from './advisor-acp.ts'
import { advisorCompactionSignal, advisorSettingsContextKey, hiddenWorkspaceReleaseSessionId } from './advisor-acp-session.ts'
import { AcpAdvisorNativeRunner } from './advisor-native.ts'
import { AdvisorActivityStore, type AdvisorActivityInput } from './advisor-activity.ts'
import { AdvisorConsultSurface } from './advisor-consult.ts'
import {
  advisorNoticeEvent,
  advisorSessionUpdatedEvent,
} from './advisor-events.ts'
import { AdvisorReviewingRelay } from './advisor-reviewing.ts'
import { describeAdvisorError, toolCallAfterLastRelay } from './advisor-session-facts.ts'
import { AdvisorNtrController } from './advisor-ntr-controller.ts'
import { AdvisorReviewRunner, type AdvisorReviewOptions } from './advisor-review-runner.ts'
import { emitAdvisorWorkspaceChanged } from './advisor-workspace.ts'
import { AdvisorRpcSurface, type AdvisorActiveReviewEntry } from './advisor-rpc.ts'
import type {
  AcpAdvisorHost,
  AdviceReceipt,
  AdvisorAgentLike,
  AdvisorLlmLike,
  AdvisorLlmModelInfoLike,
  AdvisorNtrPort,
  AdvisorReviewFacts,
  AdvisorSessionLike,
  AdvisorSessionStoreLike,
  AdvisorState,
  ReviewResult,
} from './advisor-types.ts'
export type { AcpAdvisorHost } from './advisor-types.ts'
import {
  advisorEffectiveRoute,
  advisorRouteKey,
  cloneAdvisorSessionRoute,
  sameAdvisorRoute,
  syncAdvisorEpoch,
} from './advisor-types.ts'

export type {
  AdvisorAgentLike,
  AdvisorLlmChunk,
  AdvisorLlmLike,
  AdvisorLlmModelInfoLike,
  AdvisorNtrPort,
  AdvisorSessionLike,
  AdvisorSessionStoreLike,
} from './advisor-types.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    advisor: true
  }
}

function isAdvisorRelayMessage(message: unknown): boolean {
  if (message === null || typeof message !== 'object') return false
  return isAdvisorRelaySource((message as { source?: unknown }).source)
}

export class AcpAdvisorService {
  private readonly states = new WeakMap<object, AdvisorState>()
  private readonly sessionCache: AdvisorSessionCache
  private readonly sessionWrites = new WeakMap<object, Promise<unknown>>()
  private readonly activeReviews = new Map<string, AdvisorActiveReviewEntry>()
  private readonly controllers = new Set<AbortController>()
  private readonly controllerOwners = new Map<AbortController, AdvisorSessionLike>()
  private readonly activityStore = new AdvisorActivityStore()
  private reviewing: AdvisorReviewingRelay
  private readonly ntrController: AdvisorNtrController
  private readonly rpc: AdvisorRpcSurface
  private readonly consultSurface: AdvisorConsultSurface
  private readonly reviewRunner: AdvisorReviewRunner
  private readonly hiddenSessions = new Set<string>()
  private readonly nativeRunner = new AcpAdvisorNativeRunner()
  private readonly acpRunner: AcpAdvisorAcpRunner
  private nextReviewId = 1
  private attached = false
  private lastMode: AcpAdvisorMode | undefined
  private settingsContextKey: string | undefined
  private modeEpoch = 0

  constructor(private readonly host: AcpAdvisorHost) {
    this.acpRunner = new AcpAdvisorAcpRunner(this.host.bindingStore)
    this.reviewing = new AdvisorReviewingRelay(this.host.hub, () => this.now())
    this.sessionCache = new AdvisorSessionCache({
      read: this.host.record?.read,
      ...(this.host.defaultPreset === undefined ? {} : { defaultPreset: this.host.defaultPreset }),
    })
    this.ntrController = new AdvisorNtrController({
      settings: session => this.settingsForSession(session),
      getSession: dshSessionId => this.liveSession(dshSessionId),
      ntrAgent: dshSessionId => this.host.ntrAgent?.(dshSessionId),
      ...(this.host.ntr === undefined ? {} : {
        ntrMessages: (dshSessionId: string, base: readonly AdvisorMessageLike[]) => this.host.ntr!.messages(dshSessionId, base),
      }),
      stateFor: session => this.stateFor(session),
      isNtr: session => this.sessionCache.kindOf(session) === 'ntr',
      reviewEnabled: (session, settings) => this.proactiveEnabled(session, settings),
      review: opts => this.review(opts),
      emitAdviceLog: (session, result, opts) => { this.emitAdviceLog(session, result, opts) },
      now: () => this.now(),
      newId: () => this.newId(),
    })
    this.rpc = new AdvisorRpcSurface({
      settings: () => this.host.settings(),
      getLlm: () => this.host.getLlm(),
      acp: () => this.host.acp,
      sessions: () => this.host.sessions(),
      now: () => this.now(),
      stateFor: session => this.stateFor(session),
      stateOf: session => this.states.get(session as object),
      sessionKind: session => this.sessionCache.kindOf(session),
      sessionPreset: session => this.sessionCache.presetOf(session),
      sessionRecord: session => this.sessionCache.record(session),
      sessionCommand: session => this.sessionCommand(session),
      activitySnapshot: session => this.activityStore.snapshot(session as object),
      activeReviews: () => this.activeReviews,
      nativeRunner: this.nativeRunner,
      acpRunner: this.acpRunner,
      onSessionHidden: id => { this.hiddenSessions.add(id) },
      onSessionVisible: id => { this.hiddenSessions.delete(id) },
    })
    this.consultSurface = new AdvisorConsultSurface({
      settings: session => this.settingsForSession(session),
      getLlm: () => this.host.getLlm(),
      acp: () => this.host.acp,
      sessionEnabled: (session, settings) => this.reviewEnabled(session, settings),
      stateFor: session => this.stateFor(session),
      sessionKind: session => this.sessionCache.kindOf(session),
      ...(this.host.ntr === undefined ? {} : {
        ntrMessages: (dshSessionId: string, base: readonly AdvisorMessageLike[]) => this.host.ntr!.messages(dshSessionId, base),
      }),
      nativeRunner: this.nativeRunner,
      acpRunner: this.acpRunner,
      now: () => this.now(),
      newId: () => this.newId(),
      addController: (controller, session) => {
        this.controllers.add(controller)
        this.controllerOwners.set(controller, session)
      },
      removeController: controller => {
        this.controllers.delete(controller)
        this.controllerOwners.delete(controller)
      },
      beginActiveReview: entry => { this.beginActiveReview(entry) },
      endActiveReview: (reviewId, sessionId) => { this.endActiveReview(reviewId, sessionId) },
      recordActivity: (session, reviewId, phase, trigger, entry, facts) => {
        this.recordActivity(session, reviewId, phase, trigger, entry, facts)
      },
      emitLog: (log, quiet) => { this.emitLog(log, quiet) },
      ...(this.host.readWorkspaceDiff === undefined ? {} : { readWorkspaceDiff: this.host.readWorkspaceDiff }),
      onSessionHidden: id => { this.hiddenSessions.add(id) },
      onSessionVisible: id => { this.hiddenSessions.delete(id) },
      emitWorkspaceChanged: (summary, candidate) => { emitAdvisorWorkspaceChanged(this.host.hub, summary, candidate) },
    })
    this.reviewRunner = new AdvisorReviewRunner({
      hub: this.host.hub,
      getLlm: () => this.host.getLlm(),
      acp: () => this.host.acp,
      ...(this.host.readWorkspaceDiff === undefined ? {} : { readWorkspaceDiff: this.host.readWorkspaceDiff }),
      sessionKind: session => this.sessionCache.kindOf(session),
      nativeRunner: this.nativeRunner,
      acpRunner: this.acpRunner,
      now: () => this.now(),
      nextReviewId: () => String(this.nextReviewId++),
      trackController: (controller, session) => {
        this.controllers.add(controller)
        this.controllerOwners.set(controller, session)
      },
      untrackController: controller => {
        this.controllers.delete(controller)
        this.controllerOwners.delete(controller)
      },
      beginActiveReview: entry => { this.beginActiveReview(entry) },
      endActiveReview: (reviewId, sessionId) => { this.endActiveReview(reviewId, sessionId) },
      recordActivity: (session, reviewId, phase, trigger, entry, facts) => {
        this.recordActivity(session, reviewId, phase, trigger, entry, facts)
      },
      emitLog: (log, quiet) => { this.emitLog(log, quiet) },
      onSessionHidden: id => { this.hiddenSessions.add(id) },
      onSessionVisible: id => { this.hiddenSessions.delete(id) },
      onChainFailed: () => {
        try { this.host.hub.broadcast({ type: 'advisor/notice', kind: 'chain_failed', at: this.now() }) } catch { /* ignore */ }
      },
    })
    try {
      const initial = this.host.settings()
      this.lastMode = initial.mode
      this.settingsContextKey = advisorSettingsContextKey(initial)
    } catch { this.lastMode = undefined }
  }

  private isAborted(signal: AbortSignal | undefined): boolean {
    return signal?.aborted === true
  }

  private now(): number { return this.host.now?.() ?? Date.now() }
  private newId(): string { return this.host.newId?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` }

  /** Whether a temporary ACP advisor session id must stay out of the browser stream (D17/R13). */
  hidesSession(sessionId: string): boolean {
    return this.hiddenSessions.has(sessionId)
  }

  /** Register the host event listeners; returns the disposer. */
  attach(): () => void {
    if (this.attached) return () => {}
    this.attached = true
    const disposers: Array<() => void> = []
    const listen = (name: string, listener: (...args: never[]) => unknown): void => {
      try {
        const dispose = this.host.onEvent(name, listener)
        if (typeof dispose === 'function') disposers.push(dispose as () => void)
      } catch { /* missing event face must not break plugin load */ }
    }
    listen('agent/pre-step', ((raw: unknown, next: () => Promise<unknown>) => this.handlePreStep(raw, next)) as never)
    listen('agent/turn-stopping', ((raw: unknown) => this.handleTurnStopping(raw)) as never)
    listen('agent/inbox/inserted', ((raw: unknown) => { this.handleInboxInserted(raw) }) as never)
    listen('session/event', ((session: unknown, event: unknown) => { this.handleSessionEvent(session, event) }) as never)
    // Host-side session removal / agent disposal: the real DSH deletion signal
    // (`session/disposed` from the session store, paired with `agent/disposed`
    // from the agent loop). Neither the plugin hub's `session/closed` (which
    // names an ACP session id) nor a missing session at delivery time can
    // cancel an in-flight review, so this is the only path that stops it at
    // once and tears down pending Q10 advice.
    listen('session/disposed', ((session: unknown) => {
      this.revokeSessionWork(session as AdvisorSessionLike)
    }) as never)
    listen('agent/disposed', ((raw: unknown) => {
      const agent = (raw as { agent?: AdvisorAgentLike } | undefined)?.agent
      if (agent?.session !== undefined) this.revokeSessionWork(agent.session)
    }) as never)
    try {
      const unsubscribe = this.host.hub.subscribe(event => {
        if (event.type === 'session/closed') {
          if (event.dshSessionId !== undefined) this.revokeSessionWork(undefined, event.dshSessionId)
          if (typeof event.sessionId === 'string' && event.sessionId !== '') {
            this.acpRunner.invalidateBySessionId(event.sessionId)
            this.hiddenSessions.delete(event.sessionId)
          }
        }
        const hiddenRelease = hiddenWorkspaceReleaseSessionId(event, this.hiddenSessions)
        if (hiddenRelease !== undefined) this.acpRunner.invalidateBySessionId(hiddenRelease)
      })
      if (typeof unsubscribe === 'function') disposers.push(unsubscribe)
    } catch { /* missing hub face must not break plugin load */ }
    if (this.host.ntr !== undefined) {
      try {
        const dispose = this.host.ntr.onToolCompleted(dshSessionId => this.ntrController.handleToolCompleted(dshSessionId))
        if (typeof dispose === 'function') disposers.push(dispose)
      } catch { /* missing bridge seam must not break plugin load */ }
    }
    return () => {
      this.attached = false
      for (const dispose of disposers) {
        try { dispose() } catch { /* teardown continues */ }
      }
      this.dispose()
    }
  }

  /** Abort every in-flight review and clear the global overlay state. */
  dispose(): void {
    // Detach first: aborting would drop in-flight bindings and send session/close.
    // Host shutdown only parks/kills; durable checkpoints stay loadable on next boot.
    this.acpRunner.detach()
    for (const controller of this.controllers) {
      try { controller.abort() } catch { /* ignore */ }
    }
    this.controllers.clear()
    this.activeReviews.clear()
    this.reviewing.reset()
  }

  // ---- RPC helpers -------------------------------------------------------

  async models(): Promise<AcpAdvisorModelsResult> { return this.rpc.models() }

  async modelInfo(provider: string, model: string): Promise<AcpAdvisorModelInfo | undefined> {
    return this.rpc.modelInfo(provider, model)
  }

  /**
   * Drop an inherited global `reasoningEffort` when a settings patch moves the
   * active channel or model to one that does not offer it. Explicit effort
   * writes in the same patch are always honored verbatim.
   */
  async sanitizeSettingsPatch(patch: AcpAdvisorPatch): Promise<AcpAdvisorPatch> {
    if (patch.reasoningEffort !== undefined) return patch
    if (patch.channel === undefined && patch.model === undefined && patch.acp === undefined) return patch
    const current = this.host.settings()
    if (current.reasoningEffort === undefined) return patch
    const nextChannel = patch.channel ?? current.channel
    const nextModel = patch.model === undefined ? current.model : (patch.model === null ? undefined : patch.model)
    const nextAcp = patch.acp === undefined ? current.acp : (patch.acp === null ? undefined : patch.acp)
    const nextRoute = { channel: nextChannel, model: nextModel, acp: nextAcp }
    if (sameAdvisorRoute(advisorEffectiveRoute(current), advisorEffectiveRoute(nextRoute))) return patch
    const supported = await this.rpc.routeOffersEffort(nextRoute, current.reasoningEffort)
    return supported ? patch : { ...patch, reasoningEffort: null }
  }

  async test(): Promise<AcpAdvisorTestResult> { return this.rpc.test() }

  /** Run one on-demand (tool mode) consultation; always resolves with advice or a neutral sentence. */
  async consult(session: AdvisorSessionLike | undefined, signal?: AbortSignal): Promise<string> {
    return await this.consultSurface.consult(session, signal)
  }

  /** An agent definition was saved or deleted: its long-lived advisor sessions are stale. */
  invalidateAgent(agentId: string): void {
    this.acpRunner.invalidateAgent(agentId)
  }

  /** Best-effort fallback after a native session delete: drop bindings naming that agent + agent-side session. */
  invalidateByAcpSessionId(agentId: string, acpSessionId: string): void {
    this.acpRunner.invalidateByAcpSessionId(agentId, acpSessionId)
  }

  /** An archived conversation drops its advisor review work and persisted checkpoint cache. */
  onSessionArchived(dshSessionId: string): void {
    this.revokeSessionWork(undefined, dshSessionId)
  }

  /** Launch command of the ACP agent serving this conversation, when known. */
  private sessionCommand(session: AdvisorSessionLike): string | undefined {
    try { return this.host.sessionCommand?.(session) } catch { return undefined }
  }

  /** Doubao never gets the on-demand advisor MCP tool: any non-empty MCP list fails its session/new. */
  private onDemandLocked(session: AdvisorSessionLike, mode: AcpAdvisorSettings['mode']): boolean {
    return mode === 'tool' && this.sessionCache.kindOf(session) === 'ntr' && isDoubaoProgramCommand(this.sessionCommand(session))
  }

  /** Whether the on-demand tool may be used for this live root conversation. */
  async toolEligible(session: AdvisorSessionLike, kind?: 'native' | 'ntr'): Promise<boolean> {
    const settings = this.host.settings()
    if (!advisorToolAvailable(settings)) return false
    const sessionKind = this.sessionCache.kindOf(session)
    if (sessionKind === 'none') return false
    if (kind !== undefined && sessionKind !== kind) return false
    if (this.onDemandLocked(session, settings.mode)) return false
    return await this.reviewEnabled(session, settings)
  }

  async prepareSession(dshSessionId: string): Promise<void> {
    const session = this.liveSession(dshSessionId)
    if (session === undefined || this.sessionCache.kindOf(session) !== 'ntr') return
    const writing = this.sessionWrites.get(session)
    if (writing !== undefined) await writing.catch(() => undefined)
    await this.sessionCache.record(session)
  }

  sessionToolAvailable(dshSessionId: string): boolean {
    const session = this.liveSession(dshSessionId)
    const settings = this.host.settings()
    return session !== undefined && this.sessionCache.kindOf(session) === 'ntr'
      && advisorToolAvailable(settings)
      && advisorPresetAllowed(this.sessionCache.presetOf(session), settings.visiblePresets)
      && !this.onDemandLocked(session, settings.mode)
  }

  sessionToolActive(dshSessionId: string): boolean {
    const session = this.liveSession(dshSessionId)
    if (session === undefined || this.sessionCache.kindOf(session) !== 'ntr') return false
    const settings = this.settingsForSession(session)
    return advisorToolActive(settings)
      && advisorPresetAllowed(this.sessionCache.presetOf(session), settings.visiblePresets)
      && !this.onDemandLocked(session, settings.mode)
  }

  async sessionState(dshSessionId: string): Promise<AcpAdvisorSessionState | undefined> {
    return this.rpc.sessionState(dshSessionId)
  }

  private recordActivity(
    session: AdvisorSessionLike,
    reviewId: string,
    phase: AcpAdvisorReviewPhase,
    trigger: AcpAdvisorTrigger,
    entry: AdvisorActivityInput,
    facts?: AdvisorReviewFacts,
  ): void {
    const sessionId = typeof session.id === 'string' && session.id !== '' ? session.id : ''
    const sessionKind = this.sessionCache.kindOf(session) === 'ntr' ? 'ntr' : 'native'
    const merged: AdvisorActivityInput = {
      ...entry,
      ...(facts?.turn === undefined ? {} : { turn: facts.turn }),
      ...(facts?.step === undefined ? {} : { step: facts.step }),
      ...(facts?.toolCalls === undefined ? {} : { toolCalls: facts.toolCalls }),
    }
    this.activityStore.record(session as object, {
      id: this.newId(), now: this.now(), reviewId, sessionId, phase, trigger, sessionKind, entry: merged,
    })
    this.notifySessionUpdated(sessionId === '' ? undefined : sessionId)
  }

  private notifySessionUpdated(sessionId: string | undefined): void {
    if (sessionId === undefined || sessionId === '') return
    try { this.host.hub.broadcast(advisorSessionUpdatedEvent(sessionId)) } catch { /* ignore */ }
  }

  private beginActiveReview(entry: AdvisorActiveReviewEntry): void {
    this.activeReviews.set(entry.reviewId, entry)
    this.reviewing.sync(this.activeReviews.values())
    this.notifySessionUpdated(entry.sessionId)
  }

  private endActiveReview(reviewId: string, sessionId?: string): void {
    const entry = this.activeReviews.get(reviewId)
    this.activeReviews.delete(reviewId)
    this.reviewing.sync(this.activeReviews.values(), sessionId ?? entry?.sessionId)
    if (entry !== undefined) this.notifySessionUpdated(entry.sessionId ?? sessionId)
  }

  async setSession(
    dshSessionId: string,
    enabled: boolean | null | undefined,
    route?: AcpAdvisorSessionRoute | null,
    reasoningEffort?: string | null,
  ): Promise<AcpAdvisorSessionState | undefined> {
    const sessions = this.host.sessions()
    if (sessions === undefined || typeof sessions.get !== 'function') return undefined
    let session: AdvisorSessionLike | undefined
    try { session = sessions.get(dshSessionId) as AdvisorSessionLike | undefined } catch { session = undefined }
    if (session === undefined || session === null) throw new AcpError('session_missing', 'acp: session is not live')
    if (this.sessionCache.kindOf(session) === 'none') throw new AcpError('advisor_unavailable', 'acp: advisor applies only to root conversations')
    if (enabled === undefined && route === undefined && reasoningEffort === undefined) return this.sessionState(dshSessionId)
    const target = session
    const previous = this.sessionWrites.get(target) ?? Promise.resolve()
    const writing = previous.catch(() => undefined).then(() => this.writeSessionConfig(target, dshSessionId, enabled, route, reasoningEffort))
    this.sessionWrites.set(target, writing)
    try {
      return await writing
    } finally {
      if (this.sessionWrites.get(target) === writing) this.sessionWrites.delete(target)
    }
  }

  private async writeSessionConfig(
    session: AdvisorSessionLike,
    dshSessionId: string,
    enabled: boolean | null | undefined,
    route: AcpAdvisorSessionRoute | null | undefined,
    reasoningEffort: string | null | undefined,
  ): Promise<AcpAdvisorSessionState | undefined> {
    const previous = await this.sessionCache.record(session)
    const settings = this.host.settings()
    if (enabled === true && this.onDemandLocked(session, settings.mode)) {
      throw new AcpError(DOUBAO_CAPABILITY_ERROR_CODE, DOUBAO_CAPABILITY_COPY.advisorOnDemand.en)
    }
    const nextRoute = route === undefined ? previous.route : (route === null ? undefined : route)
    const previousEffectiveRoute = advisorEffectiveRoute(advisorSessionSettings(settings, previous.route))
    const nextEffectiveRoute = advisorEffectiveRoute(advisorSessionSettings(settings, nextRoute))
    const effectiveRouteChanged = route !== undefined && !sameAdvisorRoute(previousEffectiveRoute, nextEffectiveRoute)
    let effectiveReasoningEffort = reasoningEffort
    if (effectiveReasoningEffort === undefined && effectiveRouteChanged && previous.reasoningEffort !== undefined) {
      const supported = await this.rpc.routeOffersEffort(nextEffectiveRoute, previous.reasoningEffort)
      if (!supported) effectiveReasoningEffort = null
    }
    const patch: AcpAdvisorSessionPatch = {
      ...(enabled === undefined ? {} : { enabled }),
      ...(route === undefined ? {} : { route: route === null ? null : cloneAdvisorSessionRoute(route) }),
      ...(effectiveReasoningEffort === undefined ? {} : { reasoningEffort: effectiveReasoningEffort }),
    }
    const append = this.host.record?.append ?? appendAdvisorSessionConfig
    const ok = await append(session, patch)
    if (!ok) throw new AcpError('persist_failed', 'acp: advisor session config could not be saved')
    const routeChanged = route !== undefined && !sameAdvisorRoute(previous.route, route === null ? undefined : route)
    const next: AcpAdvisorSessionConfig = {}
    if (previous.enabled !== undefined) next.enabled = previous.enabled
    if (previous.route !== undefined) next.route = cloneAdvisorSessionRoute(previous.route)
    if (previous.reasoningEffort !== undefined) next.reasoningEffort = previous.reasoningEffort
    if (enabled !== undefined) {
      if (enabled === null) delete next.enabled
      else next.enabled = enabled
    }
    if (route !== undefined) {
      if (route === null) delete next.route
      else next.route = cloneAdvisorSessionRoute(route)
    }
    if (effectiveReasoningEffort !== undefined) {
      if (effectiveReasoningEffort === null) delete next.reasoningEffort
      else next.reasoningEffort = effectiveReasoningEffort
    }
    const effortChanged = effectiveReasoningEffort !== undefined && previous.reasoningEffort !== next.reasoningEffort
    this.sessionCache.setRecord(session, next)
    this.acpRunner.invalidate(session)
    const liveSettings = this.host.settings()
    const effectiveSettings = advisorSessionSettings(liveSettings, next.route, next.reasoningEffort)
    const effectiveEnabled = advisorAvailable(liveSettings)
      && advisorPresetAllowed(this.sessionCache.presetOf(session), liveSettings.visiblePresets)
      && (next.enabled ?? liveSettings.nativeDefaultEnabled) === true
      && advisorChannelConfigured(effectiveSettings)
    const state = this.states.get(session as object)
    if (state !== undefined) {
      // Turning either way or changing the route is a cadence boundary: the
      // NTR tool counter starts from zero (tools completed before never count).
      state.ntrTools = 0
      if (routeChanged) {
        state.ntrScheduled = false
        delete state.lock
        delete state.acpLock
      }
      if (effortChanged) {
        // Locks remember the effort the attempt actually used; an effort change
        // must not keep the old level pinned to the end of the session.
        delete state.lock
        delete state.acpLock
      }
      if ((routeChanged || effortChanged || !effectiveEnabled) && state.inflight !== undefined) {
        const controller = state.inflight.controller
        state.inflight = undefined
        try { controller.abort() } catch { /* ignore */ }
      }
    }
    if (routeChanged) this.ntrController.clearPendingForSession(session, 'advisor route changed')
    else if (!effectiveEnabled) this.ntrController.clearPendingForSession(session, 'advisor disabled')
    try { this.host.onSessionSwitchChanged?.(session) } catch { /* exposure sync must not fail the RPC */ }
    this.notifySessionUpdated(dshSessionId)
    return this.sessionState(dshSessionId)
  }

  private sessionEffectivelyEnabled(session: AdvisorSessionLike, global: AcpAdvisorSettings): boolean {
    const config = this.sessionCache.recorded(session) ?? {}
    const effective = advisorSessionSettings(global, config.route, config.reasoningEffort)
    return advisorAvailable(global)
      && advisorPresetAllowed(this.sessionCache.presetOf(session), global.visiblePresets)
      && !this.onDemandLocked(session, global.mode)
      && (config.enabled ?? global.nativeDefaultEnabled) === true
      && advisorChannelConfigured(effective)
  }

  /**
   * Hot settings changes reach the service through the host wiring. Hiding the
   * advisor cancels every in-flight review; otherwise only conversations whose
   * effective route stopped being enabled are cancelled. Delivery checks also
   * re-read the live per-session route so a late resolution can never revive
   * advice for an obsolete route.
   */
  onSettingsChanged(): void {
    let settings: AcpAdvisorSettings | undefined
    try { settings = this.host.settings() } catch { settings = undefined }
    if (settings !== undefined) {
      const key = advisorSettingsContextKey(settings)
      if (this.settingsContextKey !== undefined && key !== this.settingsContextKey) this.acpRunner.invalidateAll()
      this.settingsContextKey = key
    }
    const modeChanged = settings !== undefined && this.lastMode !== undefined && settings.mode !== this.lastMode
    if (settings !== undefined) this.lastMode = settings.mode
    if (modeChanged) {
      this.modeEpoch += 1
      for (const controller of this.controllers) {
        const session = this.controllerOwners.get(controller)
        if (session !== undefined) {
          const state = this.states.get(session as object)
          if (state?.inflight?.controller === controller) state.inflight = undefined
          if (state !== undefined) state.ntrScheduled = false
        }
        try { controller.abort() } catch { /* ignore */ }
      }
      this.ntrController.clearAllPending('advisor mode changed')
    }
    if (settings === undefined) return
    if (!advisorAvailable(settings)) {
      for (const controller of [...this.controllers]) {
        const session = this.controllerOwners.get(controller)
        if (session !== undefined) {
          const state = this.states.get(session as object)
          if (state?.inflight?.controller === controller) state.inflight = undefined
          if (state !== undefined) state.ntrScheduled = false
        }
        try { controller.abort() } catch { /* ignore */ }
      }
      this.ntrController.clearAllPending('advisor disabled')
      return
    }
    for (const [controller, session] of [...this.controllerOwners.entries()]) {
      if (this.sessionEffectivelyEnabled(session, settings)) continue
      const state = this.states.get(session as object)
      if (state?.inflight?.controller === controller) state.inflight = undefined
      if (state !== undefined) state.ntrScheduled = false
      try { controller.abort() } catch { /* ignore */ }
    }
    this.ntrController.clearAllPending('advisor disabled', session => !this.sessionEffectivelyEnabled(session, settings))
  }

  /** Stop only the in-flight review for one conversation (never the main task). */
  async stopReview(dshSessionId: string): Promise<void> {
    const session = this.liveSession(dshSessionId)
    if (session !== undefined) {
      const state = this.states.get(session as object)
      if (state?.inflight !== undefined) {
        try { state.inflight.controller.abort() } catch { /* ignore */ }
      }
    }
    return Promise.resolve()
  }

  /**
   * Confirm or reject a late advice awaiting user confirmation (Q10).
   * When no pending advice matches the id this is a no-op that still reports
   * the live session state.
   */
  async settleAdvice(dshSessionId: string, reviewId: string, accept: boolean): Promise<AcpAdvisorSessionState | undefined> {
    await this.ntrController.settle(dshSessionId, reviewId, accept)
    return this.sessionState(dshSessionId)
  }

  private liveSession(dshSessionId: string): AdvisorSessionLike | undefined {
    const sessions = this.host.sessions()
    if (sessions === undefined || typeof sessions.get !== 'function') return undefined
    try { return sessions.get(dshSessionId) as AdvisorSessionLike | undefined } catch { return undefined }
  }

  // ---- Event handlers ----------------------------------------------------

  private async handlePreStep(raw: unknown, next: () => Promise<unknown>): Promise<unknown> {
    const decision = await next()
    try {
      const payload = raw as { agent?: AdvisorAgentLike; messages?: unknown[]; turn?: unknown; step?: unknown; signal?: AbortSignal }
      const agent = payload?.agent
      const session = agent?.session
      const turn = typeof payload?.turn === 'number' ? payload.turn : undefined
      const step = typeof payload?.step === 'number' ? payload.step : undefined
      if (agent === undefined || session === undefined || turn === undefined || step === undefined) return decision
      const sessionType = this.sessionCache.kindOf(session)
      const mode = this.host.settings().mode
      if (sessionType === 'ntr') {
        const ntrState = this.stateFor(session)
        syncAdvisorEpoch(ntrState, this.modeEpoch)
        if (mode !== 'proactive') return decision
        if (ntrState.ntrSettlementTurn === turn && decision !== null && typeof decision === 'object'
          && (decision as { kind?: unknown }).kind === 'enter') {
          const enter = decision as { messages?: unknown[] }
          const claimed = Array.isArray(enter.messages) ? enter.messages : []
          const settlements = claimed.filter(message => {
            const source = (message as { source?: { kind?: unknown } } | undefined)?.source
            return source?.kind === 'subagent-settled'
          })
          const onlyContext = claimed.every(message => {
            const source = (message as { source?: { kind?: unknown } } | undefined)?.source
            const kind = source?.kind
            return kind !== 'user' && kind !== 'agent-message'
          })
          if (onlyContext) {
            if (settlements.length === 0) return decision
            // While late advice waits for user confirmation the host queue is
            // not parked: let the settlement-only turn run normally and keep
            // the pending advice alive for confirmation.
            if (this.ntrController.hasPendingAdvice(session)) return decision
            ntrState.ntrParkedSettlements = [...(ntrState.ntrParkedSettlements ?? []), ...settlements]
            return { ...enter, messages: [] }
          }
          // A real user/interop message joined the synthetic turn: treat it as
          // an ordinary turn (user priority aborts the in-flight review).
          ntrState.ntrSettlementTurn = undefined
          if (ntrState.inflight !== undefined) {
            const controller = ntrState.inflight.controller
            ntrState.inflight = undefined
            try { controller.abort() } catch { /* ignore */ }
          }
          ntrState.ntrActiveTurn = turn
          ntrState.ntrLastEnd = undefined
          ntrState.ntrTools = 0
          ntrState.ntrTurnTools = 0
        }
        return decision
      }
      if (sessionType !== 'native') return decision
      const state = this.stateFor(session)
      syncAdvisorEpoch(state, this.modeEpoch)
      if (state.turn !== turn) {
        state.turn = turn
        state.lastStepNumber = 0
        state.excludedSteps = 0
        if (mode === 'proactive') {
          state.lastReviewStep = 0
          state.steeredAtStep = undefined
          state.steerPendingClaim = false
          state.steerClaimStep = undefined
          state.interventionsThisTurn = 0
          state.resetOnNextPreStep = false
        }
      }
      state.lastStepNumber = step
      if (mode !== 'proactive') return decision
      // A steered-reply step is excluded from the cadence only when it carried
      // NO tool calls (a plain reply to the steer); a tool-calling reply is
      // ordinary work and counts (R1). The decision is made at the first
      // pre-step after the claim step finished.
      if (state.steerClaimStep !== undefined && step > state.steerClaimStep) {
        state.steerClaimStep = undefined
        if (!toolCallAfterLastRelay(session)) state.excludedSteps += 1
      }
      const completed = step - 1 - state.excludedSteps
      if (state.resetOnNextPreStep) {
        state.lastReviewStep = completed
        state.resetOnNextPreStep = false
      }
      if (state.steerPendingClaim && Array.isArray(payload.messages) && payload.messages.some(isAdvisorRelayMessage)) {
        state.steerPendingClaim = false
        state.steerClaimStep = step
      }
      const enter = decision as { kind?: unknown; messages?: unknown[] }
      if (enter === null || typeof enter !== 'object' || enter.kind !== 'enter') return decision
      if (payload.signal?.aborted === true) return decision
      if (state.inflight !== undefined) return decision
      const resolved = await this.proactiveSettings(session)
      if (!resolved.enabled) return decision
      const settings = resolved.settings
      if (!this.isWithinBudget(state, settings)) return decision
      const due = state.pendingCompaction || completed - state.lastReviewStep >= settings.reviewEverySteps
      if (!due) return decision
      const trigger: AcpAdvisorTrigger = state.pendingCompaction ? 'compaction' : 'step-cadence'
      state.pendingCompaction = false
      state.steeredAtStep = undefined
      const routeKey = advisorRouteKey(advisorEffectiveRoute(settings))
      const facts: AdvisorReviewFacts = {
        ...(state.turn === undefined ? {} : { turn: state.turn }),
        step: state.lastStepNumber - 1,
      }
      const result = await this.review({
        agent, session, state, kind: 'mid', signal: payload.signal, settings, trigger, delivery: 'mid-turn', facts,
      })
      state.lastReviewStep = completed
      if (result.kind === 'advice') {
        // Re-check the live switch, session route and budget after the await:
        // a switch turned off or a route changed mid-review must drop the
        // produced advice.
        if (this.isAborted(payload.signal)) {
          this.emitAdviceLog(session, result, { trigger, phase: 'mid', delivery: 'mid-turn', deliveryStatus: 'dropped', failureReason: 'turn aborted' })
          return decision
        }
        const live = await this.proactiveSettings(session)
        if (!live.enabled) {
          this.emitAdviceLog(session, result, { trigger, phase: 'mid', delivery: 'mid-turn', deliveryStatus: 'dropped', failureReason: 'advisor disabled' })
          return decision
        }
        if (advisorRouteKey(advisorEffectiveRoute(live.settings)) !== routeKey) {
          this.emitAdviceLog(session, result, { trigger, phase: 'mid', delivery: 'mid-turn', deliveryStatus: 'dropped', failureReason: 'advisor route changed' })
          return decision
        }
        if (!this.isWithinBudget(state, live.settings)) {
          this.emitAdviceLog(session, result, { trigger, phase: 'mid', delivery: 'mid-turn', deliveryStatus: 'dropped', failureReason: 'intervention cap reached' })
          return decision
        }
        const message = buildAdvisorRelayMessage(result.text, 'mid', () => this.newId())
        state.interventionsThisTurn += 1
        const messages = Array.isArray(enter.messages) ? enter.messages : []
        this.emitAdviceLog(session, result, { trigger, phase: 'mid', delivery: 'mid-turn', deliveryStatus: 'injected' })
        return { ...enter, messages: [...messages, message] }
      }
      return decision
    } catch {
      return decision
    }
  }

  private async handleTurnStopping(raw: unknown): Promise<void> {
    try {
      const payload = raw as { agent?: AdvisorAgentLike; turn?: unknown; signal?: AbortSignal }
      const agent = payload?.agent
      const session = agent?.session
      if (agent === undefined || session === undefined) return
      if (this.sessionCache.kindOf(session) !== 'native') return
      const mode = this.host.settings().mode
      if (mode !== 'proactive') return
      const state = this.stateFor(session)
      syncAdvisorEpoch(state, this.modeEpoch)
      const turn = typeof payload?.turn === 'number' ? payload.turn : undefined
      if (turn !== undefined && state.turn !== turn) {
        state.turn = turn
        state.lastReviewStep = 0
        state.steeredAtStep = undefined
        state.steerPendingClaim = false
        state.steerClaimStep = undefined
        state.excludedSteps = 0
        state.interventionsThisTurn = 0
        state.lastStepNumber = 0
        state.resetOnNextPreStep = false
      }
      if (payload?.signal?.aborted === true) return
      if (state.inflight !== undefined) return
      const resolved = await this.proactiveSettings(session)
      if (!resolved.enabled) return
      const settings = resolved.settings
      if (!settings.deliveryReview) return
      if (!this.isWithinBudget(state, settings)) return
      const completed = state.lastStepNumber - state.excludedSteps
      const stepsSince = completed - state.lastReviewStep
      const due = stepsSince >= 1 || state.pendingCompaction
      if (!due) return
      if (state.steeredAtStep !== undefined && state.pendingCompaction !== true && !toolCallAfterLastRelay(session)) return
      const trigger: AcpAdvisorTrigger = state.pendingCompaction ? 'compaction' : 'step-cadence'
      const routeKey = advisorRouteKey(advisorEffectiveRoute(settings))
      const facts: AdvisorReviewFacts = {
        ...(state.turn === undefined ? {} : { turn: state.turn }),
        step: state.lastStepNumber,
      }
      const result = await this.review({
        agent, session, state, kind: 'final', signal: payload?.signal, settings, trigger, delivery: 'final-turn', facts,
      })
      state.lastReviewStep = completed
      state.pendingCompaction = false
      if (result.kind === 'advice') {
        if (this.isAborted(payload?.signal)) {
          this.emitAdviceLog(session, result, { trigger, phase: 'final', delivery: 'final-turn', deliveryStatus: 'dropped', failureReason: 'turn aborted' })
          return
        }
        const live = await this.proactiveSettings(session)
        if (!live.enabled) {
          this.emitAdviceLog(session, result, { trigger, phase: 'final', delivery: 'final-turn', deliveryStatus: 'dropped', failureReason: 'advisor disabled' })
          return
        }
        if (advisorRouteKey(advisorEffectiveRoute(live.settings)) !== routeKey) {
          this.emitAdviceLog(session, result, { trigger, phase: 'final', delivery: 'final-turn', deliveryStatus: 'dropped', failureReason: 'advisor route changed' })
          return
        }
        if (!this.isWithinBudget(state, live.settings)) {
          this.emitAdviceLog(session, result, { trigger, phase: 'final', delivery: 'final-turn', deliveryStatus: 'dropped', failureReason: 'intervention cap reached' })
          return
        }
        const message = buildAdvisorRelayMessage(result.text, 'final', () => this.newId())
        const delivered = this.steerNative(agent, message)
        if (!delivered.ok) {
          this.emitAdviceLog(session, result, { trigger, phase: 'final', delivery: 'final-turn', deliveryStatus: 'failed', failureReason: delivered.reason })
          return
        }
        state.interventionsThisTurn += 1
        state.steeredAtStep = completed
        state.steerPendingClaim = true
        this.emitAdviceLog(session, result, { trigger, phase: 'final', delivery: 'final-turn', deliveryStatus: 'injected' })
      }
    } catch { /* never break turn teardown */ }
  }

  private handleInboxInserted(raw: unknown): void {
    const payload = raw as { agent?: AdvisorAgentLike; message?: { source?: { kind?: unknown; form?: unknown } } }
    const session = payload?.agent?.session
    if (session === undefined) return
    const itemKind = this.sessionCache.kindOf(session)
    const source = payload.message?.source
    const sourceKind = source?.kind
    // Real user input only (source absent counts as the person — R2). Our own
    // advisor relay carries kind dsh-ntr and must neither reset nor abort.
    if (sourceKind !== undefined && sourceKind !== 'user') return
    if (itemKind === 'ntr') {
      const ntrState = this.stateFor(session)
      const ntrInflight = ntrState.inflight
      if (ntrInflight !== undefined) {
        try { ntrInflight.controller.abort() } catch { /* ignore */ }
      }
      this.ntrController.onUserInput(session)
      return
    }

    if (itemKind !== 'native') return
    const state = this.states.get(session as object)
    if (state === undefined) return
    state.resetOnNextPreStep = true
    state.lastReviewStep = state.lastStepNumber
    state.steeredAtStep = undefined
    state.steerPendingClaim = false
    state.steerClaimStep = undefined
    state.excludedSteps = 0
    const inflight = state.inflight
    if (inflight !== undefined) {
      try { inflight.controller.abort() } catch { /* ignore */ }
    }
  }

  private handleSessionEvent(rawSession: unknown, rawEvent: unknown): void {
    try {
      if (rawSession === null || typeof rawSession !== 'object') return
      const event = rawEvent as { type?: unknown; data?: unknown } | undefined
      if (event === undefined || event === null) return
      const session = rawSession as AdvisorSessionLike
      if (event.type === 'agent-preset/selected') {
        this.sessionCache.invalidateKind(session)
        this.acpRunner.invalidate(session)
        try { this.host.onSessionKindChanged?.(session) } catch { /* observer failures stay contained */ }
        this.onSettingsChanged()
        if (typeof session.id === 'string' && session.id !== '') this.notifySessionUpdated(session.id)
      }
      const sessionType = this.sessionCache.kindOf(session)
      if (advisorCompactionSignal(event.type, event.data)) this.acpRunner.invalidate(session)
      if (sessionType === 'ntr') {
        this.ntrController.handleSessionEvent(session, event)
        return
      }
      if (sessionType !== 'native') return
      if (event.type !== 'compaction/end' && event.type !== 'compaction/summary') return
      if (!advisorCompactionSignal(event.type, event.data)) return
      if (this.host.settings().mode !== 'proactive') return
      const state = this.stateFor(session)
      state.pendingCompaction = true
    } catch { /* observer failures stay contained */ }
  }

  private revokeSessionWork(session: AdvisorSessionLike | undefined, fallbackId?: string): void {
    const sessionId = typeof session?.id === 'string' && session.id !== ''
      ? session.id
      : fallbackId
    const targets = new Set<object>()
    if (session !== undefined) targets.add(session as object)
    if (sessionId !== undefined) {
      const live = this.liveSession(sessionId)
      if (live !== undefined) targets.add(live as object)
    }
    for (const target of targets) this.acpRunner.invalidate(target as AdvisorSessionLike)
    if (sessionId !== undefined) this.acpRunner.invalidateByReviewedId(sessionId)
    for (const key of targets) {
      const state = this.states.get(key)
      if (state === undefined) continue
      state.ntrTools = 0
      state.ntrTurnTools = 0
      state.ntrScheduled = false
      if (state.inflight !== undefined) {
        const controller = state.inflight.controller
        state.inflight = undefined
        try { controller.abort() } catch { /* ignore */ }
      }
    }
    for (const [controller, owner] of [...this.controllerOwners.entries()]) {
      const ownerId = typeof owner.id === 'string' && owner.id !== '' ? owner.id : undefined
      if (!targets.has(owner as object) && (sessionId === undefined || ownerId !== sessionId)) continue
      const ownerState = this.states.get(owner as object)
      if (ownerState !== undefined) {
        ownerState.ntrTools = 0
        ownerState.ntrTurnTools = 0
        ownerState.ntrScheduled = false
        if (ownerState.inflight?.controller === controller) ownerState.inflight = undefined
      }
      try { controller.abort() } catch { /* ignore */ }
    }
    let removed = false
    for (const [reviewId, entry] of [...this.activeReviews.entries()]) {
      if (sessionId === undefined || entry.sessionId !== sessionId) continue
      this.activeReviews.delete(reviewId)
      removed = true
    }
    if (session !== undefined) this.ntrController.clearPendingForSession(session, 'session closed')
    if (sessionId !== undefined) this.ntrController.clearPendingForSessionId(sessionId, 'session closed')
    if (removed) {
      this.reviewing.sync(this.activeReviews.values(), sessionId)
      this.notifySessionUpdated(sessionId)
    }
  }

  // ---- Eligibility / session switch --------------------------------------

  private async resolveSessionSettings(
    session: AdvisorSessionLike,
    base: AcpAdvisorSettings,
  ): Promise<{ settings: AcpAdvisorSettings; config: AcpAdvisorSessionConfig; enabled: boolean }> {
    const config = await this.sessionCache.record(session)
    const settings = advisorSessionSettings(base, config.route, config.reasoningEffort)
    const enabled = advisorAvailable(base)
      && advisorPresetAllowed(this.sessionCache.presetOf(session), base.visiblePresets)
      && !this.onDemandLocked(session, base.mode)
      && (config.enabled ?? base.nativeDefaultEnabled) === true
      && advisorChannelConfigured(settings)
    return { settings, config, enabled }
  }

  private async reviewEnabled(session: AdvisorSessionLike, settings: AcpAdvisorSettings = this.host.settings()): Promise<boolean> {
    return (await this.resolveSessionSettings(session, settings)).enabled
  }

  private async proactiveSettings(
    session: AdvisorSessionLike,
    global?: AcpAdvisorSettings,
  ): Promise<{ settings: AcpAdvisorSettings; enabled: boolean }> {
    const base = global ?? this.host.settings()
    const resolved = await this.resolveSessionSettings(session, base)
    return { settings: resolved.settings, enabled: base.mode === 'proactive' && resolved.enabled }
  }

  private async proactiveEnabled(session: AdvisorSessionLike, settings: AcpAdvisorSettings = this.host.settings()): Promise<boolean> {
    return settings.mode === 'proactive' && await this.reviewEnabled(session, settings)
  }

  private settingsForSession(session?: AdvisorSessionLike): AcpAdvisorSettings {
    const global = this.host.settings()
    if (session === undefined) return global
    const config = this.sessionCache.recorded(session)
    if (config === undefined || (config.route === undefined && config.reasoningEffort === undefined)) return global
    return advisorSessionSettings(global, config.route, config.reasoningEffort)
  }

  private isWithinBudget(state: AdvisorState, settings: AcpAdvisorSettings): boolean {
    return state.interventionsThisTurn < settings.maxInterventions
  }

  private stateFor(session: AdvisorSessionLike): AdvisorState {
    const key = session as object
    let state = this.states.get(key)
    if (state === undefined) {
      state = {
        modeEpoch: this.modeEpoch,
        lastStepNumber: 0,
        lastReviewStep: 0,
        steerPendingClaim: false,
        excludedSteps: 0,
        interventionsThisTurn: 0,
        ntrTools: 0,
        ntrUserEpoch: 0,
        resetOnNextPreStep: false,
        pendingCompaction: false,
      }
      this.states.set(key, state)
    }
    syncAdvisorEpoch(state, this.modeEpoch)
    return state
  }

  private steerNative(agent: AdvisorAgentLike, message: unknown): { ok: true } | { ok: false; reason: string } {
    try {
      if (typeof agent.steer === 'function') agent.steer(message)
      else if (typeof agent.send === 'function') agent.send(message, 'next-step', true)
      else return { ok: false, reason: 'agent has no steer or send method' }
      return { ok: true }
    } catch (error) {
      return { ok: false, reason: describeAdvisorError(error) }
    }
  }

  private emitAdviceLog(
    session: AdvisorSessionLike,
    result: { text: string; meta: AdviceReceipt },
    opts: {
      trigger: AcpAdvisorTrigger
      phase: AcpAdvisorReviewPhase
      delivery: AcpAdvisorDeliveryTiming
      deliveryStatus: AcpAdvisorDeliveryStatus
      failureReason?: string
    },
  ): void {
    const quiet = opts.deliveryStatus === 'injected' || opts.deliveryStatus === 'produced' || opts.deliveryStatus === 'pending_confirmation'
    const sessionId = typeof session.id === 'string' && session.id !== '' ? session.id : undefined
    const failure = opts.failureReason === undefined ? undefined : `${opts.deliveryStatus}: ${opts.failureReason}`
    this.activityStore.updateDelivery(session as object, result.meta.reviewId, opts.deliveryStatus, opts.failureReason)
    this.notifySessionUpdated(sessionId)
    this.emitLog({
      outcome: 'advice',
      durationMs: result.meta.durationMs,
      ...(result.meta.inputTokens === undefined ? {} : { inputTokens: result.meta.inputTokens }),
      ...(result.meta.outputTokens === undefined ? {} : { outputTokens: result.meta.outputTokens }),
      ...(result.meta.cacheReadTokens === undefined ? {} : { cacheReadTokens: result.meta.cacheReadTokens }),
      ...(result.meta.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: result.meta.cacheWriteTokens }),
      provider: result.meta.provider,
      model: result.meta.model,
      trigger: opts.trigger,
      phase: opts.phase,
      delivery: opts.delivery,
      deliveryStatus: opts.deliveryStatus,
      advice: result.text,
      ...(opts.failureReason === undefined ? {} : { failureReason: opts.failureReason }),
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(result.meta.reviewId === undefined ? {} : { reviewId: result.meta.reviewId }),
      ...(failure === undefined ? (result.meta.detail === undefined ? {} : { detail: result.meta.detail }) : { detail: failure }),
    }, quiet)
  }

  // ---- Review orchestration ----------------------------------------------

  private async review(opts: AdvisorReviewOptions): Promise<ReviewResult> {
    return this.reviewRunner.run(opts)
  }

  private emitLog(log: AcpAdvisorCallLog, quiet: boolean): void {
    try { this.host.hub.broadcast(advisorNoticeEvent(log, quiet)) } catch { /* logging must never break a review */ }
  }
}
