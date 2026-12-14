/**
 * Advisor mode host service (stage 1: native sessions × native model advisor).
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
 * The advisor call itself is a one-shot tool-less `LlmRuntime.stream` request
 * (physical read-only, D6) with its own timeout budget, fallback chain, model
 * lock, structured logging (D17/R5) and transient overlay frames (D13/D18).
 */

import type {
  AcpAdvisorCallLog,
  AcpAdvisorModelInfo,
  AcpAdvisorModelOption,
  AcpAdvisorSessionState,
  AcpAdvisorSettings,
} from '../protocol.ts'
import {
  advisorModelKey,
} from '../protocol.ts'
import {
  AcpError,
  EventHub,
  parseAdvisorVerdict,
  resolveAdvisorEffort,
  advisorReviewNote,
  advisorSystemPrompt,
  buildAdvisorRelayMessage,
  buildAdvisorTranscript,
  sessionAgentPreset,
  type AdvisorMessageLike,
} from '../impl.ts'
import { ACP_PRESET_ID } from './state-paths.ts'
import { readAdvisorSessionRecord, appendAdvisorSessionRecord } from './advisor-record.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    advisor: true
  }
}

export interface AdvisorLlmUsage {
  inputTokens?: number
  outputTokens?: number
}

export interface AdvisorLlmChunk {
  type?: string
  index?: number
  text?: string
  block?: { type?: string; text?: string } | null
  usage?: AdvisorLlmUsage
  reason?: { kind?: string; failure?: { message?: string; code?: string } }
}

export interface AdvisorLlmModelInfoLike {
  context?: { contextWindow?: number }
  reasoning?: { efforts?: ReadonlyArray<{ id?: string } | string>; defaultEffort?: string }
  inputModalities?: readonly string[]
}

export interface AdvisorLlmLike {
  stream(options: {
    provider: string
    model: string
    system?: string
    messages: Array<{ role: 'user'; content: unknown[] }>
    reasoningEffort?: string
    signal?: AbortSignal
    purpose?: string
  }): AsyncIterable<AdvisorLlmChunk>
  resolveModelInfo?(provider: string, model: string, signal?: AbortSignal): Promise<AdvisorLlmModelInfoLike>
  listProviders?(): ReadonlyArray<{ id?: string; name?: string }>
  listModels?(provider: string): Promise<ReadonlyArray<{ id?: string; name?: string }>>
}

export interface AdvisorSessionLike {
  header?: { origin?: unknown; delegationDepth?: unknown; cwd?: unknown; agentPreset?: unknown }
  id?: unknown
  seq?: number
  events?: readonly unknown[]
  snapshotEvents?(): readonly unknown[]
  readEvents?(fromSeq?: number, toSeqExclusive?: number): Promise<readonly unknown[]>
  deriveMessages?(): readonly AdvisorMessageLike[]
}

export interface AdvisorAgentLike {
  session?: AdvisorSessionLike
  steer?(message: unknown): void
  send?(message: unknown, target: 'next-turn' | 'next-step', wakeup: boolean): void
}

export interface AdvisorSessionStoreLike {
  get?(sessionId: unknown): unknown
}

export interface AcpAdvisorHost {
  hub: EventHub
  /** Effective global advisor settings (read live; hot changes apply next review). */
  settings: () => AcpAdvisorSettings
  /** The host LLM runtime (`ctx.get('llm')`), probed per call. */
  getLlm: () => AdvisorLlmLike | undefined
  /** Subscribe to a host event; returns the disposer when the host returns one. */
  onEvent: (name: string, listener: (...args: never[]) => unknown) => unknown
  /** Live session store (`ctx.sessions`), for the per-session switch RPCs. */
  sessions: () => AdvisorSessionStoreLike | undefined
  /** Bounded workspace diff capture; absent in tests without git. */
  readWorkspaceDiff?: (cwd: string | undefined, signal?: AbortSignal) => Promise<string | undefined>
  now?: () => number
  newId?: () => string
  record?: {
    read: (session: unknown) => Promise<boolean | undefined>
    append: (session: unknown, enabled: boolean) => Promise<boolean>
  }
}

interface AdvisorInflight {
  controller: AbortController
}

interface AdvisorState {
  turn?: number
  /** Last pre-step step number observed (equals completed steps at turn-stopping). */
  lastStepNumber: number
  /** Completed-step cursor at the last review / reset boundary. */
  lastReviewStep: number
  /** Step number when the last turn-stopping review issued a steer (R1). */
  steeredAtStep?: number
  /** A turn-stopping steer awaits the pre-step that claims its relay message. */
  steerPendingClaim: boolean
  /** Host step number that claimed the steered relay (finalized at the next pre-step). */
  steerClaimStep?: number
  /** Completed steps excluded because they answered a delivery-review steer (R1). */
  excludedSteps: number
  interventionsThisTurn: number
  /** A real user message arrived; zero the cursor precisely at the next pre-step. */
  resetOnNextPreStep: boolean
  /** Compaction end/summary observed; review at the next pre-step (R7). */
  pendingCompaction: boolean
  inflight?: AdvisorInflight
  /** Locked model (and effort, null = model default) after a fallback success (D18). */
  lock?: { provider: string; model: string; effort: string | null }
}

interface RecordCacheEntry {
  loaded: boolean
  value?: boolean
  loading?: Promise<boolean | undefined>
}

type ReviewResult = { kind: 'advice'; text: string } | { kind: 'none' }

interface SkipEntry {
  candidate: { provider: string; model: string }
  outcome: 'model_unavailable' | 'provider_error'
  reason: string
}

interface ReviewProgress {
  lastModel?: { provider: string; model: string }
  skips: SkipEntry[]
}

type AttemptOutcome =
  | { kind: 'success'; advice?: string }
  | { kind: 'full_failure'; outcome: 'model_unavailable' | 'provider_error'; lastModel?: { provider: string; model: string }; skips: SkipEntry[]; detail?: string }
  | { kind: 'stopped' }
  | { kind: 'cancelled' }

const SOURCE_KIND = 'dsh-ntr'
const SOURCE_FORM = 'relay'

function isAdvisorRelayMessage(message: unknown): boolean {
  if (message === null || typeof message !== 'object') return false
  const source = (message as { source?: { kind?: unknown; form?: unknown } }).source
  return source?.kind === SOURCE_KIND && source?.form === SOURCE_FORM
}

export class AcpAdvisorService {
  private readonly states = new WeakMap<object, AdvisorState>()
  private readonly records = new WeakMap<object, RecordCacheEntry>()
  private readonly eligibility = new WeakMap<object, boolean>()
  private readonly activeReviews = new Map<number, number>()
  private readonly controllers = new Set<AbortController>()
  private nextReviewId = 1
  private reviewingActive = false
  private attached = false

  constructor(private readonly host: AcpAdvisorHost) {}

  private now(): number { return this.host.now?.() ?? Date.now() }
  private newId(): string { return this.host.newId?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` }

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
    for (const controller of this.controllers) {
      try { controller.abort() } catch { /* ignore */ }
    }
    this.controllers.clear()
    this.activeReviews.clear()
    if (this.reviewingActive) {
      this.reviewingActive = false
      try { this.host.hub.broadcast({ type: 'advisor/reviewing', active: false }) } catch { /* ignore */ }
    }
  }

  // ---- RPC helpers -------------------------------------------------------

  async models(): Promise<AcpAdvisorModelOption[]> {
    const llm = this.host.getLlm()
    if (llm === undefined || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return []
    const out: AcpAdvisorModelOption[] = []
    let providers: ReadonlyArray<{ id?: string; name?: string }> = []
    try { providers = llm.listProviders() ?? [] } catch { providers = [] }
    for (const provider of providers) {
      const providerId = typeof provider?.id === 'string' ? provider.id : ''
      // Stage 1 is the NATIVE model advisor; the plugin's own ACP route is not
      // a native provider (ACP advisors come through their own channel later).
      if (providerId === '' || providerId === 'acp') continue
      try {
        const models = await llm.listModels(providerId)
        for (const model of models) {
          if (typeof model?.id === 'string' && model.id !== '') {
            out.push({ provider: providerId, model: model.id, name: typeof model.name === 'string' && model.name !== '' ? model.name : model.id })
          }
        }
      } catch { /* one broken provider must not hide the rest */ }
    }
    return out
  }

  async modelInfo(provider: string, model: string): Promise<AcpAdvisorModelInfo | undefined> {
    const llm = this.host.getLlm()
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

  async sessionState(dshSessionId: string): Promise<AcpAdvisorSessionState | undefined> {
    const sessions = this.host.sessions()
    if (sessions === undefined || typeof sessions.get !== 'function') return undefined
    let session: AdvisorSessionLike | undefined
    try { session = sessions.get(dshSessionId) as AdvisorSessionLike | undefined } catch { session = undefined }
    const settings = this.host.settings()
    const configured = settings.model !== undefined
    if (session === undefined || session === null) return { eligible: false, visible: false, enabled: false, configured }
    const eligible = this.isEligible(session)
    const recorded = await this.sessionRecord(session)
    const enabled = eligible ? (recorded ?? settings.nativeDefaultEnabled) : false
    return {
      eligible,
      visible: eligible && settings.showNativeControl,
      enabled,
      ...(recorded === undefined ? {} : { recorded: true }),
      configured,
    }
  }

  async setSession(dshSessionId: string, enabled: boolean): Promise<AcpAdvisorSessionState | undefined> {
    const sessions = this.host.sessions()
    if (sessions === undefined || typeof sessions.get !== 'function') return undefined
    let session: AdvisorSessionLike | undefined
    try { session = sessions.get(dshSessionId) as AdvisorSessionLike | undefined } catch { session = undefined }
    if (session === undefined || session === null) throw new AcpError('session_missing', 'acp: session is not live')
    if (!this.isEligible(session)) throw new AcpError('advisor_unavailable', 'acp: advisor applies only to root native sessions')
    const append = this.host.record?.append ?? appendAdvisorSessionRecord
    const ok = await append(session, enabled)
    if (!ok) throw new AcpError('persist_failed', 'acp: advisor session switch could not be saved')
    this.records.set(session as object, { loaded: true, value: enabled })
    return this.sessionState(dshSessionId)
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
      if (!this.isEligible(session)) return decision
      const state = this.stateFor(session)
      if (state.turn !== turn) {
        state.turn = turn
        state.lastReviewStep = 0
        state.steeredAtStep = undefined
        state.steerPendingClaim = false
        state.steerClaimStep = undefined
        state.excludedSteps = 0
        state.interventionsThisTurn = 0
        state.resetOnNextPreStep = false
      }
      state.lastStepNumber = step
      // A steered-reply step is excluded from the cadence only when it carried
      // NO tool calls (a plain reply to the steer); a tool-calling reply is
      // ordinary work and counts (R1). The decision is made at the first
      // pre-step after the claim step finished.
      if (state.steerClaimStep !== undefined && step > state.steerClaimStep) {
        state.steerClaimStep = undefined
        if (!this.toolCallAfterLastRelay(session)) state.excludedSteps += 1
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
      if (!(await this.reviewEnabled(session))) return decision
      const settings = this.host.settings()
      if (!this.isWithinBudget(state, settings)) return decision
      const due = state.pendingCompaction || completed - state.lastReviewStep >= settings.reviewEverySteps
      if (!due) return decision
      state.pendingCompaction = false
      state.steeredAtStep = undefined
      const result = await this.review({ agent, session, state, kind: 'mid', signal: payload.signal, settings })
      state.lastReviewStep = completed
      if (result.kind === 'advice') {
        const message = buildAdvisorRelayMessage(result.text, 'mid', () => this.newId())
        state.interventionsThisTurn += 1
        const messages = Array.isArray(enter.messages) ? enter.messages : []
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
      if (!this.isEligible(session)) return
      const state = this.stateFor(session)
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
      if (!(await this.reviewEnabled(session))) return
      const settings = this.host.settings()
      if (!settings.deliveryReview) return
      if (!this.isWithinBudget(state, settings)) return
      const completed = state.lastStepNumber - state.excludedSteps
      const stepsSince = completed - state.lastReviewStep
      const due = stepsSince >= 1 || state.pendingCompaction
      if (!due) return
      if (state.steeredAtStep !== undefined && state.pendingCompaction !== true && !this.toolCallAfterLastRelay(session)) return
      const result = await this.review({ agent, session, state, kind: 'final', signal: payload?.signal, settings })
      state.lastReviewStep = completed
      state.pendingCompaction = false
      if (result.kind === 'advice') {
        const message = buildAdvisorRelayMessage(result.text, 'final', () => this.newId())
        state.interventionsThisTurn += 1
        state.steeredAtStep = completed
        state.steerPendingClaim = true
        try {
          if (typeof agent.steer === 'function') agent.steer(message)
          else if (typeof agent.send === 'function') agent.send(message, 'next-step', true)
        } catch { /* the turn still closes cleanly */ }
      }
    } catch { /* never break turn teardown */ }
  }

  private handleInboxInserted(raw: unknown): void {
    const payload = raw as { agent?: AdvisorAgentLike; message?: { source?: { kind?: unknown; form?: unknown } } }
    const session = payload?.agent?.session
    if (session === undefined) return
    const state = this.states.get(session as object)
    if (state === undefined) return
    const source = payload.message?.source
    const kind = source?.kind
    // Real user input only (source absent counts as the person — R2). Our own
    // advisor relay carries kind dsh-ntr and must neither reset nor abort.
    if (kind !== undefined && kind !== 'user') return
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
      if (event.type !== 'compaction/end' && event.type !== 'compaction/summary') return
      if (event.type === 'compaction/end') {
        const data = event.data as { error?: unknown } | undefined
        if (data !== undefined && data !== null && data.error !== undefined && data.error !== null) return
      }
      const session = rawSession as AdvisorSessionLike
      if (!this.isEligible(session)) return
      const state = this.stateFor(session)
      state.pendingCompaction = true
    } catch { /* observer failures stay contained */ }
  }

  // ---- Eligibility / session switch --------------------------------------

  private isEligible(session: AdvisorSessionLike | undefined): boolean {
    if (session === undefined || session === null || typeof session !== 'object') return false
    const cached = this.eligibility.get(session as object)
    if (cached !== undefined) return cached
    let ok = false
    try {
      const header = session.header
      if (header !== null && typeof header === 'object') {
        const depth = typeof header.delegationDepth === 'number' ? header.delegationDepth : 0
        if (header.origin !== 'subagent' && depth <= 0) {
          ok = sessionAgentPreset(session as never) !== ACP_PRESET_ID
        }
      }
    } catch {
      ok = false
    }
    this.eligibility.set(session as object, ok)
    return ok
  }

  private sessionRecord(session: AdvisorSessionLike): Promise<boolean | undefined> {
    const key = session as object
    let entry = this.records.get(key)
    if (entry === undefined) {
      entry = { loaded: false }
      this.records.set(key, entry)
    }
    if (entry.loaded) return Promise.resolve(entry.value)
    if (entry.loading === undefined) {
      const read = this.host.record?.read ?? readAdvisorSessionRecord
      const current = entry
      current.loading = Promise.resolve()
        .then(() => read(session))
        .catch(() => undefined)
        .then(value => {
          current.value = value
          current.loaded = true
          current.loading = undefined
          return value
        })
    }
    return entry.loading ?? Promise.resolve(entry.value)
  }

  private async reviewEnabled(session: AdvisorSessionLike): Promise<boolean> {
    const settings = this.host.settings()
    if (!settings.enabled || settings.model === undefined) return false
    const recorded = await this.sessionRecord(session)
    return recorded ?? settings.nativeDefaultEnabled
  }

  private isWithinBudget(state: AdvisorState, settings: AcpAdvisorSettings): boolean {
    return state.interventionsThisTurn < settings.maxInterventions
  }

  private stateFor(session: AdvisorSessionLike): AdvisorState {
    const key = session as object
    let state = this.states.get(key)
    if (state === undefined) {
      state = {
        lastStepNumber: 0,
        lastReviewStep: 0,
        steerPendingClaim: false,
        excludedSteps: 0,
        interventionsThisTurn: 0,
        resetOnNextPreStep: false,
        pendingCompaction: false,
      }
      this.states.set(key, state)
    }
    return state
  }

  /** R1: did any step after the last relay message contain a tool call? */
  private toolCallAfterLastRelay(session: AdvisorSessionLike): boolean {
    try {
      if (typeof session.deriveMessages !== 'function') return false
      const messages = session.deriveMessages()
      let lastRelay = -1
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index]
        const source = message?.source as { kind?: unknown; form?: unknown } | undefined
        if (message?.role === 'user' && source?.kind === SOURCE_KIND && source?.form === SOURCE_FORM) {
          lastRelay = index
          break
        }
      }
      if (lastRelay < 0) return false
      for (let index = lastRelay + 1; index < messages.length; index += 1) {
        const message = messages[index]
        if (message?.role !== 'assistant') continue
        const content = Array.isArray(message.content) ? message.content : []
        if (content.some(block => block?.type === 'tool-call')) return true
      }
      return false
    } catch {
      return false
    }
  }

  // ---- Review engine -----------------------------------------------------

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

  private candidateChain(settings: AcpAdvisorSettings, state: AdvisorState): Array<{ provider: string; model: string }> {
    const refs: Array<{ provider: string; model: string }> = []
    if (settings.model !== undefined && settings.model.provider !== 'acp') {
      refs.push({ provider: settings.model.provider, model: settings.model.model })
    }
    for (const ref of settings.fallbacks) {
      if (ref.provider !== 'acp') refs.push({ provider: ref.provider, model: ref.model })
    }
    if (state.lock !== undefined) {
      const lockKey = `${state.lock.provider}\u0000${state.lock.model}`
      const index = refs.findIndex(ref => `${ref.provider}\u0000${ref.model}` === lockKey)
      if (index >= 0) return refs.slice(index)
      const locked = { provider: state.lock.provider, model: state.lock.model }
      const seen = new Set([lockKey])
      const out = [locked]
      for (const ref of settings.fallbacks) {
        const key = `${ref.provider}\u0000${ref.model}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push({ provider: ref.provider, model: ref.model })
      }
      return out
    }
    const seen = new Set<string>()
    return refs.filter(ref => {
      const key = `${ref.provider}\u0000${ref.model}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }

  private async review(opts: {
    agent: AdvisorAgentLike
    session: AdvisorSessionLike
    state: AdvisorState
    kind: 'mid' | 'final'
    signal?: AbortSignal
    settings: AcpAdvisorSettings
  }): Promise<ReviewResult> {
    const { session, state, kind, signal, settings } = opts
    if (state.inflight !== undefined) return { kind: 'none' }
    const startedAt = this.now()
    const controller = new AbortController()
    state.inflight = { controller }
    this.controllers.add(controller)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try { controller.abort() } catch { /* ignore */ }
    }, Math.max(1, settings.timeoutMs))
    const onTurnAbort = (): void => { try { controller.abort() } catch { /* ignore */ } }
    signal?.addEventListener('abort', onTurnAbort, { once: true })
    const reviewId = this.nextReviewId++
    this.activeReviews.set(reviewId, startedAt)
    this.broadcastReviewing()
    const llm = this.host.getLlm()
    const progress: ReviewProgress = { skips: [] }
    // The hard bound (D12): the main loop must continue at the deadline even
    // when an adapter ignores its AbortSignal — race the work against the
    // abort signal and discard whatever resolves late.
    const stoppedToken = new Promise<'stopped'>(resolve => {
      if (controller.signal.aborted) { resolve('stopped'); return }
      controller.signal.addEventListener('abort', () => { resolve('stopped') }, { once: true })
    })
    try {
      if (llm === undefined || typeof llm.stream !== 'function') {
        this.emitLog({
          outcome: 'model_unavailable',
          durationMs: Math.max(0, this.now() - startedAt),
          detail: 'host LLM service is unavailable',
        }, true)
        this.host.hub.broadcast({ type: 'advisor/notice', kind: 'chain_failed', at: this.now() })
        return { kind: 'none' }
      }
      const work = this.executeReview({ llm, session, state, kind, settings, controller, signal, startedAt, progress })
      void work.catch(() => undefined)
      const raced = await Promise.race([
        work.then(
          result => ({ tag: 'result' as const, result }),
          () => ({ tag: 'result' as const, result: { kind: 'cancelled' } as AttemptOutcome }),
        ),
        stoppedToken.then(() => ({ tag: 'stopped' as const })),
      ])
      if (raced.tag === 'stopped' || raced.result.kind === 'stopped') {
        if (timedOut) {
          this.flushSkips(progress.skips, startedAt)
          this.emitLog({
            outcome: 'timed_out',
            durationMs: Math.max(0, this.now() - startedAt),
            ...(progress.lastModel === undefined ? {} : { provider: progress.lastModel.provider, model: progress.lastModel.model }),
          }, false)
        }
        return { kind: 'none' }
      }
      const result = raced.result
      if (result.kind === 'success') {
        return result.advice === undefined ? { kind: 'none' } : { kind: 'advice', text: result.advice }
      }
      if (result.kind === 'full_failure') {
        // Full-chain failure (D18 / R5): ONE quiet log + the overlay notice;
        // buffered per-model skip lines are NOT emitted (no unread dot).
        this.emitLog({
          outcome: result.outcome,
          durationMs: Math.max(0, this.now() - startedAt),
          ...(result.lastModel === undefined ? {} : { provider: result.lastModel.provider, model: result.lastModel.model }),
          detail: result.detail ?? 'all advisor candidate models failed',
        }, true)
        this.host.hub.broadcast({ type: 'advisor/notice', kind: 'chain_failed', at: this.now() })
        return { kind: 'none' }
      }
      return { kind: 'none' }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onTurnAbort)
      this.controllers.delete(controller)
      if (state.inflight?.controller === controller) state.inflight = undefined
      this.activeReviews.delete(reviewId)
      this.broadcastReviewing()
    }
  }

  private async executeReview(args: {
    llm: AdvisorLlmLike
    session: AdvisorSessionLike
    state: AdvisorState
    kind: 'mid' | 'final'
    settings: AcpAdvisorSettings
    controller: AbortController
    signal?: AbortSignal
    startedAt: number
    progress: ReviewProgress
  }): Promise<AttemptOutcome> {
    const { llm, session, state, kind, settings, controller, signal, startedAt, progress } = args
    const isStopped = (): boolean => this.stopped(controller.signal, signal)
    if (isStopped()) return { kind: 'stopped' }
    const messages = this.deriveMessages(session)
    let diffText: string | undefined
    if (this.host.readWorkspaceDiff !== undefined) {
      try {
        const cwd = typeof session.header?.cwd === 'string' ? session.header.cwd : undefined
        diffText = await this.host.readWorkspaceDiff(cwd, controller.signal)
      } catch { diffText = undefined }
    }
    if (isStopped()) return { kind: 'stopped' }
    const chain = this.candidateChain(settings, state)
    if (chain.length === 0) {
      return { kind: 'full_failure', outcome: 'model_unavailable', skips: [], detail: 'no advisor model configured' }
    }
    let lastFailure: 'model_unavailable' | 'provider_error' = 'model_unavailable'
    let lastModel: { provider: string; model: string } | undefined
    for (let index = 0; index < chain.length; index += 1) {
      if (isStopped()) return { kind: 'stopped' }
      const candidate = chain[index]
      lastModel = { provider: candidate.provider, model: candidate.model }
      progress.lastModel = lastModel
      const moreCandidates = index < chain.length - 1
      const fromLock = state.lock !== undefined
        && state.lock.provider === candidate.provider
        && state.lock.model === candidate.model
      // 1. Resolve model metadata (window, efforts, image modality).
      let info: AdvisorLlmModelInfoLike | undefined
      if (typeof llm.resolveModelInfo === 'function') {
        try {
          info = await llm.resolveModelInfo(candidate.provider, candidate.model, controller.signal)
        } catch (error) {
          if (isStopped()) return { kind: 'stopped' }
          lastFailure = 'model_unavailable'
          if (moreCandidates) {
            progress.skips.push({ candidate, outcome: 'model_unavailable', reason: `model could not be resolved: ${this.describeError(error)}` })
            continue
          }
          break
        }
      }
      if (isStopped()) return { kind: 'stopped' }
      // 2. Effort fallback (locked once chosen for a model).
      let effort: string | undefined
      let downgraded = false
      if (fromLock && state.lock !== undefined) {
        effort = state.lock.effort === null ? undefined : state.lock.effort
      } else {
        const resolved = resolveAdvisorEffort(settings.reasoningEffort, this.effortIds(info))
        effort = resolved.effort
        downgraded = resolved.downgraded
      }
      const seesImages = Array.isArray(info?.inputModalities) && info.inputModalities.includes('image')
      // 3. Build the request.
      const system = advisorSystemPrompt(settings.interventionMode, seesImages)
      const transcript = buildAdvisorTranscript({
        messages,
        systemPrompt: system,
        note: advisorReviewNote(kind),
        seesImages,
        contextWindow: info?.context?.contextWindow,
        diffText,
      })
      const content: unknown[] = [{ type: 'text', text: transcript.text }, ...transcript.images]
      // 4. Stream.
      let finishKind = 'stop'
      let failureMessage: string | undefined
      let usageInput: number | undefined
      let usageOutput: number | undefined
      const deltas = new Map<number, string>()
      const blocks = new Map<number, string>()
      let threw: string | undefined
      try {
        const stream = llm.stream({
          provider: candidate.provider,
          model: candidate.model,
          system,
          messages: [{ role: 'user', content }],
          ...(effort === undefined ? {} : { reasoningEffort: effort }),
          signal: controller.signal,
          purpose: 'advisor',
        })
        for await (const chunk of stream) {
          if (isStopped()) break
          if (chunk === null || typeof chunk !== 'object') continue
          if (chunk.type === 'text-delta' && typeof chunk.text === 'string' && typeof chunk.index === 'number') {
            deltas.set(chunk.index, (deltas.get(chunk.index) ?? '') + chunk.text)
          } else if (chunk.type === 'block-end' && typeof chunk.index === 'number'
            && chunk.block !== null && typeof chunk.block === 'object'
            && chunk.block.type === 'text' && typeof chunk.block.text === 'string') {
            blocks.set(chunk.index, chunk.block.text)
          } else if (chunk.type === 'usage' && chunk.usage !== undefined && chunk.usage !== null) {
            if (typeof chunk.usage.inputTokens === 'number') usageInput = chunk.usage.inputTokens
            if (typeof chunk.usage.outputTokens === 'number') usageOutput = chunk.usage.outputTokens
          } else if (chunk.type === 'finish') {
            finishKind = typeof chunk.reason?.kind === 'string' ? chunk.reason.kind : 'error'
            failureMessage = chunk.reason?.failure?.message
          }
        }
      } catch (error) {
        threw = this.describeError(error)
      }
      if (isStopped()) return { kind: 'stopped' }
      if (threw !== undefined || finishKind === 'error' || finishKind === 'aborted') {
        lastFailure = 'provider_error'
        if (moreCandidates) {
          progress.skips.push({ candidate, outcome: 'provider_error', reason: threw ?? failureMessage ?? `finish: ${finishKind}` })
          continue
        }
        break
      }
      const text = this.assembleText(blocks, deltas)
      const verdict = parseAdvisorVerdict(text)
      if (verdict.kind === 'empty') {
        lastFailure = 'provider_error'
        if (moreCandidates) {
          progress.skips.push({ candidate, outcome: 'provider_error', reason: 'advisor returned an empty answer' })
          continue
        }
        break
      }
      if (isStopped()) return { kind: 'stopped' }
      // Success: skipped fallbacks become perceptible, then the quiet outcome log.
      this.flushSkips(progress.skips, startedAt)
      if (!fromLock && downgraded) {
        this.emitLog({
          outcome: verdict.kind === 'no_concerns' ? 'no_concerns' : 'advice',
          durationMs: Math.max(0, this.now() - startedAt),
          provider: candidate.provider,
          model: candidate.model,
          detail: `reasoning effort fallback: ${settings.reasoningEffort ?? ''} → ${effort ?? 'model default'}`,
        }, false)
      }
      state.lock = { provider: candidate.provider, model: candidate.model, effort: effort === undefined ? null : effort }
      this.emitLog({
        outcome: verdict.kind === 'no_concerns' ? 'no_concerns' : 'advice',
        durationMs: Math.max(0, this.now() - startedAt),
        ...(usageInput === undefined ? {} : { inputTokens: usageInput }),
        ...(usageOutput === undefined ? {} : { outputTokens: usageOutput }),
        provider: candidate.provider,
        model: candidate.model,
      }, true)
      return verdict.kind === 'advice' ? { kind: 'success', advice: verdict.text } : { kind: 'success' }
    }
    if (isStopped()) return { kind: 'stopped' }
    return {
      kind: 'full_failure',
      outcome: lastFailure,
      ...(lastModel === undefined ? {} : { lastModel }),
      skips: progress.skips,
    }
  }

  private flushSkips(skips: SkipEntry[], startedAt: number): void {
    for (const skip of skips) {
      this.emitLog({
        outcome: skip.outcome,
        durationMs: Math.max(0, this.now() - startedAt),
        provider: skip.candidate.provider,
        model: skip.candidate.model,
        detail: `skipped: ${skip.reason}`,
      }, false)
    }
    skips.length = 0
  }

  private stopped(reviewSignal: AbortSignal, turnSignal: AbortSignal | undefined): boolean {
    return reviewSignal.aborted || turnSignal?.aborted === true
  }

  private deriveMessages(session: AdvisorSessionLike): readonly AdvisorMessageLike[] {
    try {
      if (typeof session.deriveMessages !== 'function') return []
      const messages = session.deriveMessages()
      return Array.isArray(messages) ? messages : []
    } catch {
      return []
    }
  }

  private assembleText(blocks: ReadonlyMap<number, string>, deltas: ReadonlyMap<number, string>): string {
    const indices = [...new Set([...blocks.keys(), ...deltas.keys()])].sort((a, b) => a - b)
    let text = ''
    for (const index of indices) text += blocks.get(index) ?? deltas.get(index) ?? ''
    return text
  }

  private describeError(error: unknown): string {
    if (error instanceof Error) return error.message
    return typeof error === 'string' ? error : 'unknown error'
  }

  private broadcastReviewing(): void {
    if (this.activeReviews.size === 0) {
      if (!this.reviewingActive) return
      this.reviewingActive = false
      try { this.host.hub.broadcast({ type: 'advisor/reviewing', active: false }) } catch { /* ignore */ }
      return
    }
    let earliest = Number.POSITIVE_INFINITY
    for (const startedAt of this.activeReviews.values()) earliest = Math.min(earliest, startedAt)
    this.reviewingActive = true
    try {
      this.host.hub.broadcast({ type: 'advisor/reviewing', active: true, startedAt: earliest === Number.POSITIVE_INFINITY ? this.now() : earliest })
    } catch { /* ignore */ }
  }

  private emitLog(log: AcpAdvisorCallLog, quiet: boolean): void {
    const model = log.model === undefined ? '' : (log.provider === undefined ? log.model : `${log.provider}/${log.model}`)
    const detail = log.detail === undefined ? '' : ` — ${log.detail}`
    const tokenPart = log.inputTokens === undefined && log.outputTokens === undefined
      ? ''
      : ` (${String(log.inputTokens ?? '?')}→${String(log.outputTokens ?? '?')} tokens)`
    const text = `advisor: ${log.outcome}${detail}${model === '' ? '' : ` [${model}]`}${tokenPart} (${String(log.durationMs)}ms)`
    try {
      this.host.hub.broadcast({
        type: 'agent/notice',
        agentId: 'advisor',
        level: log.outcome === 'timed_out' || log.outcome === 'provider_error' || log.outcome === 'model_unavailable' ? 'error' : 'info',
        text,
        ...(quiet ? { quiet: true } : {}),
        advisor: log,
      })
    } catch { /* logging must never break a review */ }
  }
}
