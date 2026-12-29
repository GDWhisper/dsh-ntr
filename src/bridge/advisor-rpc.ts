/**
 * Advisor RPC read/probe surface: model catalog, model metadata, connectivity
 * test and per-session state. Extracted from the service so its event and
 * delivery core stays within the file-size budget.
 */

import type {
  AcpAdvisorActivity,
  AcpAdvisorModelInfo,
  AcpAdvisorModelOption,
  AcpAdvisorModelsResult,
  AcpAdvisorReviewPhase,
  AcpAdvisorSessionConfig,
  AcpAdvisorSessionState,
  AcpAdvisorSettings,
  AcpAdvisorTestResult,
  AcpAdvisorTrigger,
} from '../protocol.ts'
import { advisorAvailable, advisorChannelConfigured, advisorPresetAllowed, advisorSessionSettings } from '../protocol.ts'
import { isDoubaoProgramCommand } from '../protocol/doubao-capability.ts'
import type { AdvisorMessageLike } from '../impl.ts'
import type { AcpAdvisorAcpRunner, AdvisorAcpPort } from './advisor-acp.ts'
import type { AcpAdvisorNativeRunner } from './advisor-native.ts'
import { describeAdvisorError } from './advisor-session-facts.ts'
import {
  advisorEffectiveRoute,
  cloneAdvisorSessionRoute,
  type AdvisorLlmLike,
  type AdvisorLlmModelInfoLike,
  type AdvisorSessionLike,
  type AdvisorState,
  type AttemptOutcome,
  type ReviewProgress,
} from './advisor-types.ts'

export interface AdvisorActiveReviewEntry {
  reviewId: string
  startedAt: number
  phase: AcpAdvisorReviewPhase
  trigger: AcpAdvisorTrigger
  sessionId?: string
  turn?: number
  step?: number
  toolCalls?: number
}

export interface AdvisorRpcDeps {
  settings(): AcpAdvisorSettings
  getLlm(): AdvisorLlmLike | undefined
  acp(): AdvisorAcpPort | undefined
  sessions(): { get?(sessionId: unknown): unknown } | undefined
  now(): number
  stateFor(session: AdvisorSessionLike): AdvisorState
  stateOf(session: AdvisorSessionLike): AdvisorState | undefined
  sessionKind(session: AdvisorSessionLike): 'native' | 'ntr' | 'none'
  sessionPreset(session: AdvisorSessionLike): string | undefined
  sessionRecord(session: AdvisorSessionLike): Promise<AcpAdvisorSessionConfig>
  /** Launch command of the ACP agent serving this conversation (Doubao guard). */
  sessionCommand?(session: AdvisorSessionLike): string | undefined
  activitySnapshot(session: AdvisorSessionLike): AcpAdvisorActivity[] | undefined
  activeReviews(): ReadonlyMap<string, AdvisorActiveReviewEntry>
  nativeRunner: AcpAdvisorNativeRunner
  acpRunner: AcpAdvisorAcpRunner
  /** Register a temporary ACP session as hidden from the browser SSE stream. */
  onSessionHidden?: (sessionId: string) => void
  onSessionVisible?: (sessionId: string) => void
}

export class AdvisorRpcSurface {
  constructor(private readonly deps: AdvisorRpcDeps) {}

  async models(): Promise<AcpAdvisorModelsResult> {
    const llm = this.deps.getLlm()
    if (llm === undefined || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') {
      return { models: [], complete: false }
    }
    const out: AcpAdvisorModelOption[] = []
    let providers: ReadonlyArray<{ id?: string; name?: string }>
    try {
      providers = llm.listProviders() ?? []
    } catch {
      return { models: [], complete: false }
    }
    let complete = true
    for (const provider of providers) {
      const providerId = typeof provider?.id === 'string' ? provider.id : ''
      const providerName = typeof provider?.name === 'string' && provider.name !== '' ? provider.name : undefined
      // Native model channel only; ACP models come from `agent/catalog`.
      if (providerId === '' || providerId === 'acp') continue
      try {
        const models = await llm.listModels(providerId)
        for (const model of models) {
          if (typeof model?.id === 'string' && model.id !== '') {
            out.push({
              provider: providerId,
              ...(providerName === undefined ? {} : { providerName }),
              model: model.id,
              name: typeof model.name === 'string' && model.name !== '' ? model.name : model.id,
            })
          }
        }
      } catch {
        // One broken provider must not hide the rest, but makes this snapshot
        // incomplete so the browser never calls saved models stale from it.
        complete = false
      }
    }
    return { models: out, complete }
  }

  async modelInfo(provider: string, model: string): Promise<AcpAdvisorModelInfo | undefined> {
    const llm = this.deps.getLlm()
    if (llm === undefined || typeof llm.resolveModelInfo !== 'function') return undefined
    try {
      const info = await llm.resolveModelInfo(provider, model)
      const efforts = this.effortIds(info)
      const defaultEffort = typeof info?.reasoning?.defaultEffort === 'string' ? info.reasoning.defaultEffort : undefined
      return {
        efforts,
        ...(defaultEffort === undefined ? {} : { defaultEffort }),
        ...(typeof info?.context?.contextWindow === 'number' && info.context.contextWindow > 0 ? { contextWindow: info.context.contextWindow } : {}),
        ...(Array.isArray(info?.inputModalities) ? { inputModalities: [...info.inputModalities] } : {}),
      }
    } catch {
      return undefined
    }
  }

  /**
   * Whether `effort` is explicitly offered by the target route's model.
   * Incomplete routes, models with no published levels, and uncached/unresolvable
   * models all return `false` so a stale level from a previous model is never
   * silently carried onto a new one.
   */
  async routeOffersEffort(
    route: Pick<AcpAdvisorSettings, 'channel' | 'model' | 'acp'>,
    effort: string,
  ): Promise<boolean> {
    if (route.channel === 'native') {
      if (route.model === undefined) return false
      const info = await this.modelInfo(route.model.provider, route.model.model)
      return info?.efforts.includes(effort) === true
    }
    const agentId = route.acp?.agentId
    const model = route.acp?.model
    if (agentId === undefined || model === undefined) return false
    const reasoning = this.deps.acp()?.modelReasoning?.(agentId, model)
    return reasoning !== null && reasoning !== undefined
      && reasoning.efforts.some(entry => entry.id === effort)
  }

  /** Explicit connectivity test: no real conversation, workspace diff or relay. */
  async test(): Promise<AcpAdvisorTestResult> {
    const settings = this.deps.settings()
    const startedAt = this.deps.now()
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort() }, settings.timeoutMs)
    const progress: ReviewProgress = { skips: [] }
    const messages: AdvisorMessageLike[] = [{
      role: 'user', source: { kind: 'user' },
      content: [{
        type: 'text',
        text: settings.mode === 'tool'
          ? 'Connectivity check: this is a synthetic request, not a real task. Reply with a short confirmation that the advisor path works.'
          : 'Connectivity check: this is a synthetic request, not a real task. Reply with the required no-concerns verdict.',
      }],
    }]
    const kind = settings.mode === 'tool' ? 'consult' : 'mid'
    const state = this.deps.stateFor({})
    const stopped = new Promise<AttemptOutcome>(resolve => {
      controller.signal.addEventListener('abort', () => { resolve({ kind: 'stopped' }) }, { once: true })
    })
    try {
      if (settings.channel === 'native') {
        const llm = this.deps.getLlm()
        if (llm === undefined) return { ok: false, outcome: 'model_unavailable', durationMs: this.deps.now() - startedAt, detail: 'host LLM service is unavailable' }
        const result = await Promise.race([this.deps.nativeRunner.execute({
          llm, session: {}, state, kind, settings, controller, startedAt, progress, now: () => this.deps.now(), emitLog: () => {}, messages, probe: true,
        }), stopped])
        return this.testResult(result, this.deps.now() - startedAt)
      }
      const acp = this.deps.acp()
      if (acp === undefined) return { ok: false, outcome: 'model_unavailable', durationMs: this.deps.now() - startedAt, detail: 'host ACP channel is unavailable' }
      const result = await Promise.race([this.deps.acpRunner.execute({
        acp, session: {}, state, kind, settings, controller, startedAt, progress, now: () => this.deps.now(), emitLog: () => {}, messages, probe: true,
        ...(this.deps.onSessionHidden === undefined ? {} : { onSessionHidden: this.deps.onSessionHidden }),
        ...(this.deps.onSessionVisible === undefined ? {} : { onSessionVisible: this.deps.onSessionVisible }),
      }), stopped])
      return this.testResult(result, this.deps.now() - startedAt)
    } catch (error) {
      return { ok: false, outcome: controller.signal.aborted ? 'timed_out' : 'provider_error', durationMs: this.deps.now() - startedAt, detail: describeAdvisorError(error) }
    } finally {
      clearTimeout(timer)
    }
  }

  private testResult(result: AttemptOutcome, elapsedMs: number): AcpAdvisorTestResult {
    if (result.kind === 'success') {
      return { ok: true, outcome: result.advice === undefined ? 'no_concerns' : 'advice', durationMs: elapsedMs, ...(result.meta ?? {}) }
    }
    if (result.kind === 'full_failure') return { ok: false, outcome: result.outcome, durationMs: elapsedMs, detail: result.detail ?? 'advisor test failed', ...(result.lastModel ?? {}) }
    return { ok: false, outcome: 'timed_out', durationMs: elapsedMs, detail: 'advisor test was cancelled or timed out' }
  }

  async sessionState(dshSessionId: string): Promise<AcpAdvisorSessionState | undefined> {
    const sessions = this.deps.sessions()
    if (sessions === undefined || typeof sessions.get !== 'function') return undefined
    let session: AdvisorSessionLike | undefined
    try { session = sessions.get(dshSessionId) as AdvisorSessionLike | undefined } catch { session = undefined }
    const settings = this.deps.settings()
    const configured = advisorChannelConfigured(advisorSessionSettings(settings))
    if (session === undefined || session === null) return { eligible: false, visible: false, enabled: false, configured }
    const kind = this.deps.sessionKind(session)
    const eligible = kind !== 'none'
    const preset = eligible ? this.deps.sessionPreset(session) : undefined
    const allowed = eligible && advisorPresetAllowed(preset, settings.visiblePresets)
    const config = await this.deps.sessionRecord(session)
    const effective = advisorSessionSettings(settings, config.route, config.reasoningEffort)
    const recorded = config.enabled
    const onDemandLocked = isDoubaoProgramCommand(this.deps.sessionCommand?.(session))
    const lockedNow = kind === 'ntr' && onDemandLocked && settings.mode === 'tool'
    const enabled = allowed && !lockedNow ? (recorded ?? settings.nativeDefaultEnabled) : false
    const state = this.deps.stateOf(session)
    const active = allowed ? this.activeReviewFor(session) : undefined
    const activity = this.deps.activitySnapshot(session)
    const sessionId = typeof session.id === 'string' && session.id !== '' ? session.id : undefined
    return {
      eligible,
      mode: settings.mode,
      visible: allowed && advisorAvailable(settings),
      enabled,
      ...(recorded === undefined ? {} : { recorded: true, sessionEnabled: lockedNow ? false : recorded }),
      ...(config.route === undefined ? {} : { sessionRoute: cloneAdvisorSessionRoute(config.route) }),
      ...(config.reasoningEffort === undefined ? {} : { sessionEffort: config.reasoningEffort }),
      ...(effective.reasoningEffort === undefined ? {} : { reasoningEffort: effective.reasoningEffort }),
      route: advisorEffectiveRoute(effective),
      ...(active === undefined ? {} : { review: active }),
      ...(activity === undefined ? {} : { activity }),
      ...(state === undefined ? {} : {
        cadenceCompleted: kind === 'ntr' ? (state.ntrTools ?? 0) : state.lastStepNumber - state.excludedSteps,
        cadenceTarget: kind === 'ntr' ? effective.reviewEveryToolCalls : effective.reviewEverySteps,
      }),
      ...(sessionId === undefined ? {} : { sessionId }),
      configured: advisorChannelConfigured(effective),
      masterEnabled: advisorAvailable(settings),
      ...(eligible ? { preset: preset ?? null } : {}),
      ...(kind === 'ntr' ? { ntr: true as const } : {}),
      ...(lockedNow ? { onDemandLocked: true as const } : {}),
    }
  }

  private activeReviewFor(session: AdvisorSessionLike): AcpAdvisorSessionState['review'] | undefined {
    const sessionId = typeof session.id === 'string' && session.id !== '' ? session.id : undefined
    for (const entry of this.deps.activeReviews().values()) {
      if (sessionId !== undefined ? entry.sessionId === sessionId : entry.sessionId === undefined) {
        return {
          reviewId: entry.reviewId,
          startedAt: entry.startedAt,
          phase: entry.phase,
          trigger: entry.trigger,
          ...(entry.turn === undefined ? {} : { turn: entry.turn }),
          ...(entry.step === undefined ? {} : { step: entry.step }),
          ...(entry.toolCalls === undefined ? {} : { toolCalls: entry.toolCalls }),
        }
      }
    }
    return undefined
  }

  private effortIds(info: AdvisorLlmModelInfoLike | undefined): string[] {
    const efforts = info?.reasoning?.efforts
    if (!Array.isArray(efforts)) return []
    const out: string[] = []
    for (const effort of efforts) {
      if (typeof effort === 'string' && effort !== '') out.push(effort)
      else if (effort !== null && typeof effort === 'object' && typeof effort.id === 'string' && effort.id !== '') out.push(effort.id)
    }
    return out
  }
}
