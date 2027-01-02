/**
 * Advisor mode contracts shared by the host half and the browser half.
 *
 * The advisor reviews a root conversation on a runtime-enforced cadence and
 * speaks only when it finds a problem. Everything here is pure types, constants
 * and tiny helpers so both bundles can import it.
 */

/** One native model route the advisor may call (LLM provider + model id). */
export interface AcpAdvisorModelRef {
  provider: string
  model: string
}

/** Which backend answers the advisor's request (D6). */
export type AcpAdvisorChannel = 'native' | 'acp'
export const ADVISOR_CHANNELS: readonly AcpAdvisorChannel[] = ['native', 'acp']

export type AcpAdvisorDefaultState = 'hidden' | 'off' | 'on'
export const ADVISOR_DEFAULT_STATES: readonly AcpAdvisorDefaultState[] = ['hidden', 'off', 'on']

export interface AcpAdvisorSessionRoute {
  channel: AcpAdvisorChannel
  model?: AcpAdvisorModelRef
  acp?: AcpAdvisorAcpConfig
}

export interface AcpAdvisorSessionConfig {
  enabled?: boolean
  route?: AcpAdvisorSessionRoute
  /** Explicit reasoning-effort override for this conversation; absent follows the global advisor setting. */
  reasoningEffort?: string
}

export interface AcpAdvisorSessionPatch {
  enabled?: boolean | null
  route?: AcpAdvisorSessionRoute | null
  /** `null` clears the session override (follow the global setting). */
  reasoningEffort?: string | null
}

/**
 * The advisor's mutually exclusive role (MiniMax parity): `tool` lets the main
 * model consult the advisor on demand; `proactive` runs the runtime review on a
 * cadence and never shows the main model an advisor tool.
 */
export type AcpAdvisorMode = 'tool' | 'proactive'
export const ADVISOR_MODES: readonly AcpAdvisorMode[] = ['tool', 'proactive']
export const DEFAULT_ADVISOR_MODE: AcpAdvisorMode = 'tool'

/**
 * Primary ACP advisor selection: an agent id plus one of its model VALUES
 * (the config-option value picked from `agent/catalog` variants, Q11). Either
 * half may be absent while the user is still choosing; an incomplete selection
 * is not configured and runs no review.
 */
export interface AcpAdvisorAcpConfig {
  agentId?: string
  model?: string
}

/** One complete ACP advisor fallback pair (both required, Q11). */
export interface AcpAdvisorAcpRef {
  agentId: string
  model: string
}

/** How readily the advisor is allowed to intervene (D11). */
export type AcpAdvisorInterventionMode = 'strict' | 'active'
export const ADVISOR_INTERVENTION_MODES: readonly AcpAdvisorInterventionMode[] = ['strict', 'active']

/** Native review cadence bounds: completed MODEL steps, not tool calls (D9). */
export const ADVISOR_MIN_STEPS = 3
export const ADVISOR_MAX_STEPS = 50
export const DEFAULT_ADVISOR_STEPS = 15

/** NTR review cadence bounds: completed filtered TOOL calls, not model steps (D9). */
export const ADVISOR_MIN_TOOL_CALLS = 3
export const ADVISOR_MAX_TOOL_CALLS = 50
// Matches the 15-step default at the observed ~1.3 completed tool calls per model step.
export const DEFAULT_ADVISOR_TOOL_CALLS = 20

/** Per-review hard timeout (D12). */
export const ADVISOR_DEFAULT_TIMEOUT_MS = 300_000
export const ADVISOR_MIN_TIMEOUT_MS = 5_000
export const ADVISOR_MAX_TIMEOUT_MS = 3_600_000

/** Per-turn intervention cap (D12). */
export const ADVISOR_DEFAULT_MAX_INTERVENTIONS = 5
export const ADVISOR_MIN_MAX_INTERVENTIONS = 1
export const ADVISOR_MAX_MAX_INTERVENTIONS = 20

/** Ordered fallback list bound: every entry costs another model resolve/attempt. */
export const ADVISOR_MAX_FALLBACKS = 8
/** Longest accepted reasoning-effort value. */
export const ADVISOR_EFFORT_MAX = 64

export const ADVISOR_DEFAULT_SHOW_CONTROL = true
export const ADVISOR_DEFAULT_NATIVE_ENABLED = false
export const ADVISOR_DEFAULT_DELIVERY_REVIEW = true

/** One discoverable host agent preset (conversation mode) for advisor visibility. */
export interface AcpAdvisorPresetOption {
  id: string
  name?: string
  description?: string
  isDefault?: boolean
  /** Activation diagnostic when the preset failed to compose. */
  broken?: string
}

/** `ui/advisor-presets` answer. */
export type AcpAdvisorPresetsResult = {
  presets: AcpAdvisorPresetOption[]
  /**
   * Whether the host preset roster was readable. `false` means unknown (do not
   * treat saved preset IDs as removed).
   */
  readable: boolean
}

/**
 * The advisor settings in force (persisted in `agents.json`'s `advisor` key).
 * The default is visible but off; conversations can enable their own advisor.
 */
export interface AcpAdvisorSettings {
  enabled: boolean
  /** Which role runs: on-demand tool or runtime-enforced proactive review. */
  mode: AcpAdvisorMode
  /** Which channel answers reviews: native model or ACP agent (shared by native and NTR sessions). */
  channel: AcpAdvisorChannel
  /** Primary native advisor model; absent = not configured, no review runs. */
  model?: AcpAdvisorModelRef
  /** Ordered native fallback models tried after the primary (D18). */
  fallbacks: AcpAdvisorModelRef[]
  /** Primary ACP advisor agent + model value (Q11); incomplete = not configured. */
  acp?: AcpAdvisorAcpConfig
  /** Ordered ACP fallback (agent, model) pairs tried after the primary (Q11). */
  acpFallbacks: AcpAdvisorAcpRef[]
  /** Reasoning effort requested for the advisor; absent = model default (D16). */
  reasoningEffort?: string
  /** Whether advisor controls are visible in root conversations. */
  showNativeControl: boolean
  /** Advisor state for a native root session with no explicit record (D14/D24). */
  nativeDefaultEnabled: boolean
  /**
   * Agent preset IDs where the advisor is visible and allowed to run.
   * Absent = all modes (default); explicit `[]` = no modes.
   */
  visiblePresets?: string[]
  /** Review every N completed model steps (D9). */
  reviewEverySteps: number
  /** Review every N completed tool calls in NTR conversations (D9). */
  reviewEveryToolCalls: number
  /** Strict (default) or active intervention threshold (D11). */
  interventionMode: AcpAdvisorInterventionMode
  /** Run the delivery-time review in `agent/turn-stopping` (D15). */
  deliveryReview: boolean
  /** Send conversation images with native reviews when the model accepts them (absent = on). */
  includeImages?: boolean
  /** Per-review hard timeout in ms (D12). */
  timeoutMs: number
  /** Maximum interventions in one turn (D12). */
  maxInterventions: number
}

export const DEFAULT_ADVISOR_SETTINGS: AcpAdvisorSettings = {
  enabled: true,
  mode: DEFAULT_ADVISOR_MODE,
  channel: 'native',
  fallbacks: [],
  acpFallbacks: [],
  showNativeControl: ADVISOR_DEFAULT_SHOW_CONTROL,
  nativeDefaultEnabled: ADVISOR_DEFAULT_NATIVE_ENABLED,
  reviewEverySteps: DEFAULT_ADVISOR_STEPS,
  reviewEveryToolCalls: DEFAULT_ADVISOR_TOOL_CALLS,
  interventionMode: 'strict',
  deliveryReview: ADVISOR_DEFAULT_DELIVERY_REVIEW,
  includeImages: true,
  timeoutMs: ADVISOR_DEFAULT_TIMEOUT_MS,
  maxInterventions: ADVISOR_DEFAULT_MAX_INTERVENTIONS,
}

/** One write to the advisor settings; omitted keys keep their value. */
export interface AcpAdvisorPatch {
  enabled?: boolean
  mode?: AcpAdvisorMode
  channel?: AcpAdvisorChannel
  /** `null` clears the selected primary model. */
  model?: AcpAdvisorModelRef | null
  /** Whole-list replacement. */
  fallbacks?: AcpAdvisorModelRef[]
  /** `null` clears the ACP advisor selection; an object replaces it. */
  acp?: AcpAdvisorAcpConfig | null
  /** Whole-list replacement of complete (agent, model) fallback pairs. */
  acpFallbacks?: AcpAdvisorAcpRef[]
  /** `null` clears the requested effort (follow the model default). */
  reasoningEffort?: string | null
  showNativeControl?: boolean
  nativeDefaultEnabled?: boolean
  /** `null` resets to all modes; an array replaces the allow-list (`[]` = none). */
  visiblePresets?: string[] | null
  reviewEverySteps?: number
  reviewEveryToolCalls?: number
  interventionMode?: AcpAdvisorInterventionMode
  deliveryReview?: boolean
  includeImages?: boolean
  timeoutMs?: number
  maxInterventions?: number
}

/** `ui/advisor-set` payload. */
export type AcpAdvisorSetPayload = AcpAdvisorPatch

/** One native model the advisor settings page can select. */
export interface AcpAdvisorModelOption {
  provider: string
  /** Provider display name from `llm.listProviders()`; grouping falls back to `provider`. */
  providerName?: string
  model: string
  name: string
}

/** `ui/advisor-models` answer. */
export type AcpAdvisorModelsResult = {
  models: AcpAdvisorModelOption[]
  /**
   * Whether every provider was read successfully. `false` means the list is
   * partial (or empty) because the host LLM service / a provider failed, so a
   * missing saved model is not evidence that it was removed.
   */
  complete: boolean
}

/** Exact model metadata the settings page needs for the effort selector. */
export interface AcpAdvisorModelInfo {
  efforts: string[]
  defaultEffort?: string
  contextWindow?: number
  inputModalities?: string[]
}

/** `ui/advisor-model-info` payload / answer. */
export interface AcpAdvisorModelInfoPayload {
  provider: string
  model: string
}
export type AcpAdvisorModelInfoResult = { info?: AcpAdvisorModelInfo }

/** `ui/advisor` answer; `advisor` is absent on an older host half. */
export type AcpAdvisorResult = { advisor?: AcpAdvisorSettings }

/** Every terminal outcome of one advisor review (D12). */
export type AcpAdvisorOutcome =
  | 'advice'
  | 'no_concerns'
  | 'timed_out'
  | 'cancelled'
  | 'model_unavailable'
  | 'provider_error'
  | 'protocol_error'

export type AcpAdvisorReviewPhase = 'mid' | 'final' | 'consult'
export type AcpAdvisorTrigger = 'step-cadence' | 'tool-cadence' | 'compaction' | 'tool-request'
export type AcpAdvisorDeliveryStatus = 'produced' | 'pending_confirmation' | 'injected' | 'returned' | 'failed' | 'dropped'

/** Bounded session-local activity; no full transcript, system prompt or diff body. */
export interface AcpAdvisorActivity extends AcpAdvisorCallLog {
  id: string
  reviewId: string
  sessionId: string
  at: number
  phase: AcpAdvisorReviewPhase
  trigger: AcpAdvisorTrigger
  sessionKind: 'native' | 'ntr'
  delivery: AcpAdvisorDeliveryStatus
  advice?: string
  effort?: string
  cadenceCompleted?: number
  cadenceTarget?: number
  turn?: number
  step?: number
  toolCalls?: number
  input?: { included: number; omitted: number; diffIncluded: boolean; imagesIncluded: number; imagesOmitted: number }
}

export type AcpAdvisorDeliveryTiming = 'mid-turn' | 'final-turn' | 'tool-result'

/** Structured advisor facts carried by one runtime-log line (D17). */
export interface AcpAdvisorCallLog {
  outcome: AcpAdvisorOutcome
  durationMs: number
  /** DSH TokenUsage semantics: inputTokens is the uncached input; cache counts are separate. */
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  model?: string
  provider?: string
  /** Why the review ran: cadence, tool cadence or post-compaction. */
  trigger?: AcpAdvisorTrigger
  /** Mid-work vs pre-delivery review phase. */
  phase?: AcpAdvisorReviewPhase
  /** Intended delivery timing for produced advice (audit timeline field). */
  delivery?: AcpAdvisorDeliveryTiming | AcpAdvisorDeliveryStatus
  /** Actual delivery receipt: produced / injected / failed / dropped (pending_confirmation). */
  deliveryStatus?: AcpAdvisorDeliveryStatus
  /** Advice text when a structured advice verdict was produced. */
  advice?: string
  /** Why advice was not injected (failed / dropped) or why a review errored. */
  failureReason?: string
  sessionId?: string
  reviewId?: string
  /** Optional human-readable detail (downgrade, skip reason, chain exhausted). */
  detail?: string
}

/** Effective advisor state for one conversation, as the composer control reads it. */
export interface AcpAdvisorSessionState {
  /** Root conversation the advisor could review. */
  eligible: boolean
  /** Active global role, so the composer card can describe what the switch controls (older host: absent). */
  mode?: AcpAdvisorMode
  /** Whether advisor controls should render for this root conversation. */
  visible: boolean
  /** Effective per-session switch (explicit record ?? `nativeDefaultEnabled`). */
  enabled: boolean
  /** An explicit session switch exists, independently of its model selection. */
  recorded?: boolean
  /** Explicit switch in force; absent means follow the global default. */
  sessionEnabled?: boolean
  sessionRoute?: AcpAdvisorSessionRoute
  route?: AcpAdvisorSessionRoute
  /** Explicit reasoning-effort override in force; absent means follow the global setting. */
  sessionEffort?: string
  /** Reasoning effort in force for this conversation (override ?? global); absent = model default. */
  reasoningEffort?: string
  /** Currently active review, if any. */
  review?: { reviewId: string; startedAt: number; phase: AcpAdvisorReviewPhase; trigger: AcpAdvisorTrigger; turn?: number; step?: number; toolCalls?: number }
  /** Most recent first; bounded in memory and local to this browser session. */
  activity?: AcpAdvisorActivity[]
  cadenceCompleted?: number
  cadenceTarget?: number
  /** Identity used by activity actions; unavailable on older host answers. */
  sessionId?: string
  /** Active channel is fully configured (native model, or ACP agent + model). */
  configured: boolean
  /** Whether the global default permits a visible conversation advisor. */
  masterEnabled?: boolean
  /** Resolved host agent preset ID for this conversation (`null` = unknown on current host; absent = older host). */
  preset?: string | null
  /** Present on NTR conversations, whose review cadence counts tool calls. */
  ntr?: true
  /**
   * On-demand ("tool" mode) advisor is unavailable for this conversation
   * because its agent cannot receive the advisor's MCP tool server (Doubao).
   * Automatic review still works; the UI locks the session switch in tool mode.
   */
  onDemandLocked?: true
}

/** `session/advisor` and `session/advisor-set` answer. */
export type AcpAdvisorSessionResult = { advisor?: AcpAdvisorSessionState }

/** `session/advisor-set` payload. */
export type AcpAdvisorTestResult =
  | { ok: true; outcome: 'no_concerns' | 'advice'; durationMs: number; provider?: string; model?: string; inputTokens?: number; outputTokens?: number }
  | { ok: false; outcome: 'model_unavailable' | 'provider_error' | 'protocol_error' | 'timed_out'; durationMs: number; detail: string; provider?: string; model?: string }

export interface AcpAdvisorSessionSetPayload extends AcpAdvisorSessionPatch {
  dshSessionId: string
}

/** Stable map key for one model ref. */
export function advisorModelKey(ref: AcpAdvisorModelRef): string {
  return `${ref.provider}\u0000${ref.model}`
}

/** Stable key for one ACP (agent, model) pair, partial selections allowed. */
export function advisorAcpKey(ref: AcpAdvisorAcpConfig): string {
  return `${ref.agentId ?? ''}\u0000${ref.model ?? ''}`
}

/**
 * Whether a saved native model ref is absent from a LOADED host catalog.
 * `undefined` means the catalog was never read (no evidence of staleness), so
 * the ref stays plain rather than being flagged by a failed read.
 */
export function advisorModelStale(
  ref: Pick<AcpAdvisorModelRef, 'provider' | 'model'>,
  models: readonly AcpAdvisorModelOption[] | undefined,
  complete?: boolean,
): boolean {
  if (models === undefined || complete === false) return false
  return !models.some(option => option.provider === ref.provider && option.model === ref.model)
}

/** Whether the ACTIVE channel has everything it needs to run a review. */
export function advisorChannelConfigured(
  settings: Pick<AcpAdvisorSettings, 'channel' | 'model' | 'acp'>,
): boolean {
  if (settings.channel === 'acp') {
    const acp = settings.acp
    return typeof acp?.agentId === 'string' && acp.agentId !== ''
      && typeof acp?.model === 'string' && acp.model !== ''
  }
  return settings.model !== undefined
}

export function advisorAvailable(settings: Pick<AcpAdvisorSettings, 'enabled' | 'showNativeControl'>): boolean {
  return settings.enabled && settings.showNativeControl
}

export function advisorDefaultState(settings: AcpAdvisorSettings): AcpAdvisorDefaultState {
  return !advisorAvailable(settings) ? 'hidden' : settings.nativeDefaultEnabled ? 'on' : 'off'
}

export function advisorDefaultPatch(state: AcpAdvisorDefaultState): AcpAdvisorPatch {
  return { enabled: state !== 'hidden', showNativeControl: state !== 'hidden', nativeDefaultEnabled: state === 'on' }
}

export function advisorSessionSettings(
  settings: AcpAdvisorSettings,
  route?: AcpAdvisorSessionRoute,
  sessionEffort?: string,
): AcpAdvisorSettings {
  if (route === undefined && sessionEffort === undefined) return settings
  return {
    ...settings,
    ...(route === undefined
      ? {}
      : { channel: route.channel, model: route.model, acp: route.acp, fallbacks: [], acpFallbacks: [] }),
    ...(sessionEffort === undefined ? {} : { reasoningEffort: sessionEffort }),
  }
}

export function advisorToolAvailable(
  settings: Pick<AcpAdvisorSettings, 'enabled' | 'showNativeControl' | 'mode'>,
): boolean {
  return advisorAvailable(settings) && settings.mode === 'tool'
}

export function advisorToolActive(
  settings: Pick<AcpAdvisorSettings, 'enabled' | 'showNativeControl' | 'mode' | 'channel' | 'model' | 'acp'>,
): boolean {
  return advisorToolAvailable(settings) && advisorChannelConfigured(settings)
}

/**
 * Whether the advisor is allowed for a conversation running `preset`.
 * `visiblePresets === undefined` means all modes are allowed (default).
 * When narrowed, an unknown preset fails closed (`false`).
 */
export function advisorPresetAllowed(
  preset: string | undefined,
  visiblePresets: readonly string[] | undefined,
): boolean {
  if (visiblePresets === undefined) return true
  if (preset === undefined || preset === '') return false
  return visiblePresets.includes(preset)
}

/**
 * Whether advisor controls should be visible for a conversation given its
 * host state and live settings. When `live.visiblePresets` is narrowed and the
 * host included `state.preset`, visibility updates optimistically on the client;
 * older hosts without `state.preset` fall back to `state.visible`.
 */
export function advisorSessionVisible(
  state: Pick<AcpAdvisorSessionState, 'eligible' | 'visible' | 'masterEnabled' | 'preset'>,
  live?: Pick<AcpAdvisorSettings, 'enabled' | 'showNativeControl' | 'visiblePresets'>,
): boolean {
  if (!state.eligible) return false
  if (live === undefined) return (state.masterEnabled ?? true) && state.visible
  if (!advisorAvailable(live)) return false
  if (live.visiblePresets === undefined) return true
  if (state.preset !== undefined) return advisorPresetAllowed(state.preset ?? undefined, live.visiblePresets)
  return state.visible
}

/** Whether the global master switch is on (live settings win; absent host field = on). */
export function advisorMasterEnabled(
  state: Pick<AcpAdvisorSessionState, 'masterEnabled'>,
  live?: Pick<AcpAdvisorSettings, 'enabled' | 'showNativeControl'>,
): boolean {
  return live !== undefined ? advisorAvailable(live) : (state.masterEnabled ?? true)
}

/** Whether this conversation's own switch is on (explicit record ?? the default). */
export function advisorSessionEnabled(
  state: Pick<AcpAdvisorSessionState, 'enabled' | 'recorded' | 'sessionEnabled' | 'onDemandLocked'>,
  live?: Pick<AcpAdvisorSettings, 'nativeDefaultEnabled'>,
): boolean {
  // Doubao in on-demand mode: on-demand review would inject the advisor MCP
  // tool into Doubao, which fails its session startup — the switch is locked
  // off regardless of the stored/default per-session answer.
  if (state.onDemandLocked === true) return false
  return state.recorded === true
    ? (state.sessionEnabled ?? state.enabled)
    : (live?.nativeDefaultEnabled ?? state.enabled)
}

/**
 * The host-side advisor RPC face (settings + runtime): assembled by the host
 * entry from SettingsService + AcpAdvisorService and read by `dispatchRpc`.
 */
export interface AcpAdvisorRpcFace {
  settings(): AcpAdvisorSettings
  setSettings(patch: AcpAdvisorPatch): Promise<void>
  models(): Promise<AcpAdvisorModelsResult>
  presets?(): Promise<AcpAdvisorPresetsResult>
  modelInfo(provider: string, model: string): Promise<AcpAdvisorModelInfo | undefined>
  test(): Promise<AcpAdvisorTestResult>
  sessionState(dshSessionId: string): Promise<AcpAdvisorSessionState | undefined>
  prepareSession?(dshSessionId: string): Promise<void>
  sessionToolActive?(dshSessionId: string): boolean
  setSession(dshSessionId: string, enabled: boolean | null | undefined, route?: AcpAdvisorSessionRoute | null, reasoningEffort?: string | null): Promise<AcpAdvisorSessionState | undefined>
  stopReview(dshSessionId: string): Promise<void>
  settleAdvice(dshSessionId: string, reviewId: string, accept: boolean): Promise<AcpAdvisorSessionState | undefined>
  /** Drop long-lived ACP advisor sessions of an edited or deleted agent. */
  invalidateAgent?(agentId: string): void
}
