/**
 * Shared host-side advisor types (stages 1–4).
 *
 * The two advisor channels (native LLM vs ACP agent) and the trigger service
 * that owns cadence, timeout budget, overlay frames and logging share these
 * shapes. Kept out of `advisor-service.ts` so both channel implementations can
 * import them without a cycle.
 */

import type { AdvisorMessageLike, EventHub } from '../impl.ts'
import type {
  AcpAdvisorAcpConfig,
  AcpAdvisorSessionConfig,
  AcpAdvisorSessionPatch,
  AcpAdvisorSessionRoute,
  AcpAdvisorSettings,
} from '../protocol.ts'
import type { AdvisorAcpPort } from './advisor-acp.ts'
import type { AcpAdvisorBindingStore } from './advisor-acp-store.ts'

export interface AdvisorLlmUsage {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

export interface AdvisorLlmChunk {
  type?: string
  index?: number
  text?: string
  block?: { type?: string; text?: string } | null
  usage?: AdvisorLlmUsage
  reason?: { kind?: string; failure?: { message?: string; code?: string; status?: number } }
}

export interface AdvisorLlmModelInfoLike {
  context?: { contextWindow?: number }
  reasoning?: { efforts?: ReadonlyArray<{ id?: string } | string>; defaultEffort?: string }
  inputModalities?: readonly string[]
}

/** Route-owned image pricing (host `LlmImageRequestPricing`); older hosts omit it. */
export interface AdvisorImagePricingLike {
  priceImages(images: readonly unknown[]): ReadonlyArray<{ visualTokens?: number; text?: string }>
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
  imageRequestPricing?(provider: string, model: string): AdvisorImagePricingLike | undefined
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

export interface AdvisorInboxMessageLike {
  id?: unknown
  source?: { kind?: unknown; form?: unknown }
}

export interface AdvisorAgentLike {
  session?: AdvisorSessionLike
  status?: 'idle' | 'running'
  steer?(message: unknown): void
  send?(message: unknown, target: 'next-turn' | 'next-step', wakeup: boolean): void
  inbox?: {
    nextTurn: readonly AdvisorInboxMessageLike[]
    nextStep: readonly AdvisorInboxMessageLike[]
    remove(messageId: string): boolean
    append(target: 'next-turn' | 'next-step', message: unknown): void
  }
}

/** Host-level bridge seam for NTR sessions (stage 3). */
export interface AdvisorNtrPort {
  /** Append uncommitted ACP transcript updates to the host's derived messages. */
  messages(dshSessionId: string, base: readonly AdvisorMessageLike[]): readonly AdvisorMessageLike[]
  /** Register the filtered parent tool-completion observer; returns a disposer. */
  onToolCompleted(sink: (dshSessionId: string) => void): () => void
}

export interface AdvisorSessionStoreLike {
  get?(sessionId: unknown): unknown
}

export interface AcpAdvisorHost {
  hub: EventHub
  /** Effective global advisor settings (read live; hot changes apply next review). */
  settings: () => AcpAdvisorSettings
  /** Current deployment default agent preset id (fallback for blank sessions). */
  defaultPreset?: () => string | undefined
  /** The host LLM runtime (`ctx.get('llm')`), probed per call. */
  getLlm: () => AdvisorLlmLike | undefined
  /** Subscribe to a host event; returns the disposer when the host returns one. */
  onEvent: (name: string, listener: (...args: never[]) => unknown) => unknown
  /** Live session store (`ctx.sessions`), for the per-session switch RPCs. */
  sessions: () => AdvisorSessionStoreLike | undefined
  /** Bounded workspace diff capture; absent in tests without git. */
  readWorkspaceDiff?: (cwd: string | undefined, signal?: AbortSignal) => Promise<string | undefined>
  /** ACP agent channel port; absent = ACP channel unavailable (fail-open). */
  acp?: AdvisorAcpPort
  /** Durable cache of reusable ACP advisor bindings; absent = reuse stays in-process only. */
  bindingStore?: AcpAdvisorBindingStore
  /** NTR-side seam (live transcript tail + filtered tool completion hook). */
  ntr?: AdvisorNtrPort
  /** Resolve the live host agent for an NTR conversation (advice injection). */
  ntrAgent?: (dshSessionId: string) => AdvisorAgentLike | undefined
  /**
   * The launch command of the ACP agent serving this conversation (when the
   * session runs on NTR). Used to detect Doubao conversations, whose sessions
   * cannot receive the on-demand advisor MCP tool.
   */
  sessionCommand?: (session: AdvisorSessionLike) => string | undefined
  now?: () => number
  newId?: () => string
  record?: {
    read: (session: unknown) => Promise<AcpAdvisorSessionConfig | undefined>
    append: (session: unknown, patch: AcpAdvisorSessionPatch) => Promise<boolean>
  }
  /** The per-session advisor switch changed; wake any native tool-visibility reconciliation. */
  onSessionSwitchChanged?: (session: AdvisorSessionLike) => void
  /** The session's preset changed (native <-> NTR); wake tool-visibility reconciliation too. */
  onSessionKindChanged?: (session: AdvisorSessionLike) => void
}

/** Lock for the native model channel (D18): first success sticks for the session. */
export interface AdvisorNativeLock {
  provider: string
  model: string
  effort: string | null
}

/** Lock for the ACP agent channel (D18 / Q11): first successful pair sticks. */
export interface AdvisorAcpLock {
  agentId: string
  model: string
  effort: string | null
}

export interface AdvisorInflight {
  controller: AbortController
}

export interface AdvisorReviewFacts {
  turn?: number
  step?: number
  toolCalls?: number
}

function cloneAcpConfig(acp: AcpAdvisorAcpConfig): AcpAdvisorAcpConfig {
  const out: AcpAdvisorAcpConfig = {}
  if (acp.agentId !== undefined) out.agentId = acp.agentId
  if (acp.model !== undefined) out.model = acp.model
  return out
}

export function cloneAdvisorSessionRoute(route: AcpAdvisorSessionRoute): AcpAdvisorSessionRoute {
  const out: AcpAdvisorSessionRoute = { channel: route.channel }
  if (route.model !== undefined) out.model = { provider: route.model.provider, model: route.model.model }
  if (route.acp !== undefined) out.acp = cloneAcpConfig(route.acp)
  return out
}

export function advisorEffectiveRoute(
  settings: Pick<AcpAdvisorSettings, 'channel' | 'model' | 'acp'>,
): AcpAdvisorSessionRoute {
  const route: AcpAdvisorSessionRoute = { channel: settings.channel }
  if (settings.model !== undefined) route.model = { provider: settings.model.provider, model: settings.model.model }
  if (settings.acp !== undefined) route.acp = cloneAcpConfig(settings.acp)
  return route
}

export function advisorRouteKey(route: AcpAdvisorSessionRoute | undefined): string {
  if (route === undefined) return ''
  return JSON.stringify([
    route.channel,
    route.model?.provider ?? null,
    route.model?.model ?? null,
    route.acp?.agentId ?? null,
    route.acp?.model ?? null,
  ])
}

export function sameAdvisorRoute(a: AcpAdvisorSessionRoute | undefined, b: AcpAdvisorSessionRoute | undefined): boolean {
  return advisorRouteKey(a) === advisorRouteKey(b)
}

export interface AdvisorState {
  /** Mode epoch this session's cadence state was reconciled under (lazy reset on a mode switch). */
  modeEpoch?: number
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
  /** Completed tool calls since the last reset boundary (NTR cadence, D9). */
  ntrTools?: number
  /** Completed tool calls in the open NTR turn, never reset by a review. */
  ntrTurnTools?: number
  /** A due-check is scheduled for the next microtask (coalesces parallel completions). */
  ntrScheduled?: boolean
  /** Host turn number currently open for this NTR session (from session/event turn/start). */
  ntrActiveTurn?: number
  /** How the most recent host turn ended, for late-advice delivery (Q10). */
  ntrLastEnd?: { turn: number; kind: 'completed' | 'other' }
  /** Monotonic real-user-input epoch; stale reviews compare it before injecting. */
  ntrUserEpoch?: number
  /** Deferred settlement notices parked while a normal turn's last review is still in flight. */
  ntrParkedSettlements?: unknown[]
  /** Host turn that carries only settlement notices parked away from a late-review continuation. */
  ntrSettlementTurn?: number
  /** A real user message arrived; zero the cursor precisely at the next pre-step. */
  resetOnNextPreStep: boolean
  /** Compaction end/summary observed; review at the next pre-step (R7). */
  pendingCompaction: boolean
  inflight?: AdvisorInflight
  /** Locked native model (and effort, null = model default) after a fallback success (D18). */
  lock?: AdvisorNativeLock
  /** Locked ACP (agent, model, effort) after a success (D18 / Q11). */
  acpLock?: AdvisorAcpLock
}

/** One skipped candidate, buffered until the chain's outcome is known. */
export interface SkipEntry {
  candidate: { provider: string; model: string }
  outcome: 'model_unavailable' | 'provider_error'
  reason: string
}

export interface ReviewProgress {
  lastModel?: { provider: string; model: string }
  skips: SkipEntry[]
  elapsedMs?: number
}

export interface AdviceReceipt {
  provider: string
  model: string
  durationMs: number
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reviewId?: string
  effort?: string
  input?: { included: number; omitted: number; diffIncluded: boolean; imagesIncluded: number; imagesOmitted: number }
  /** Non-fatal downgrade note carried into the success log (e.g. text-only retry). */
  detail?: string
}

export type AttemptOutcome =
  | { kind: 'success'; advice?: string; meta?: AdviceReceipt }
  | { kind: 'full_failure'; outcome: 'model_unavailable' | 'provider_error' | 'protocol_error'; lastModel?: { provider: string; model: string }; skips: SkipEntry[]; detail?: string }
  | { kind: 'stopped' }
  | { kind: 'cancelled' }

export type ReviewResult = { kind: 'advice'; text: string; meta: AdviceReceipt } | { kind: 'none' }

/** Reconcile a session's cadence state with the service mode epoch; a mode switch always restarts from zero. */
export function syncAdvisorEpoch(state: AdvisorState, epoch: number): boolean {
  if (state.modeEpoch === epoch) return false
  state.modeEpoch = epoch
  state.turn = undefined
  state.lastStepNumber = 0
  state.lastReviewStep = 0
  state.steeredAtStep = undefined
  state.steerPendingClaim = false
  state.steerClaimStep = undefined
  state.excludedSteps = 0
  state.interventionsThisTurn = 0
  state.ntrTools = 0
  state.ntrScheduled = false
  state.pendingCompaction = false
  state.resetOnNextPreStep = false
  return true
}
