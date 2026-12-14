/**
 * Advisor mode contracts shared by the host half and the browser half.
 *
 * The advisor reviews a native conversation on a runtime-enforced cadence and
 * speaks only when it finds a problem. Everything here is pure types, constants
 * and tiny helpers so both bundles can import it.
 */

/** One native model route the advisor may call (LLM provider + model id). */
export interface AcpAdvisorModelRef {
  provider: string
  model: string
}

/** How readily the advisor is allowed to intervene (D11). */
export type AcpAdvisorInterventionMode = 'strict' | 'active'
export const ADVISOR_INTERVENTION_MODES: readonly AcpAdvisorInterventionMode[] = ['strict', 'active']

/** Native review cadence bounds: completed MODEL steps, not tool calls (D9). */
export const ADVISOR_MIN_STEPS = 3
export const ADVISOR_MAX_STEPS = 50
export const DEFAULT_ADVISOR_STEPS = 10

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

export const ADVISOR_DEFAULT_SHOW_CONTROL = true
export const ADVISOR_DEFAULT_NATIVE_ENABLED = true
export const ADVISOR_DEFAULT_DELIVERY_REVIEW = true

/**
 * The advisor settings in force (persisted in `agents.json`'s `advisor` key).
 * The global master switch is off by default (D16).
 */
export interface AcpAdvisorSettings {
  enabled: boolean
  /** Primary advisor model; absent = not configured, no review runs. */
  model?: AcpAdvisorModelRef
  /** Ordered fallback models tried after the primary (D18). */
  fallbacks: AcpAdvisorModelRef[]
  /** Reasoning effort requested for the advisor; absent = model default (D16). */
  reasoningEffort?: string
  /** Whether the native-session composer control is rendered at all (D14). */
  showNativeControl: boolean
  /** Advisor state for a native root session with no explicit record (D14/D24). */
  nativeDefaultEnabled: boolean
  /** Review every N completed model steps (D9). */
  reviewEverySteps: number
  /** Strict (default) or active intervention threshold (D11). */
  interventionMode: AcpAdvisorInterventionMode
  /** Run the delivery-time review in `agent/turn-stopping` (D15). */
  deliveryReview: boolean
  /** Per-review hard timeout in ms (D12). */
  timeoutMs: number
  /** Maximum interventions in one turn (D12). */
  maxInterventions: number
}

export const DEFAULT_ADVISOR_SETTINGS: AcpAdvisorSettings = {
  enabled: false,
  fallbacks: [],
  showNativeControl: ADVISOR_DEFAULT_SHOW_CONTROL,
  nativeDefaultEnabled: ADVISOR_DEFAULT_NATIVE_ENABLED,
  reviewEverySteps: DEFAULT_ADVISOR_STEPS,
  interventionMode: 'strict',
  deliveryReview: ADVISOR_DEFAULT_DELIVERY_REVIEW,
  timeoutMs: ADVISOR_DEFAULT_TIMEOUT_MS,
  maxInterventions: ADVISOR_DEFAULT_MAX_INTERVENTIONS,
}

/** One write to the advisor settings; omitted keys keep their value. */
export interface AcpAdvisorPatch {
  enabled?: boolean
  /** `null` clears the selected primary model. */
  model?: AcpAdvisorModelRef | null
  /** Whole-list replacement. */
  fallbacks?: AcpAdvisorModelRef[]
  /** `null` clears the requested effort (follow the model default). */
  reasoningEffort?: string | null
  showNativeControl?: boolean
  nativeDefaultEnabled?: boolean
  reviewEverySteps?: number
  interventionMode?: AcpAdvisorInterventionMode
  deliveryReview?: boolean
  timeoutMs?: number
  maxInterventions?: number
}

/** `ui/advisor-set` payload. */
export type AcpAdvisorSetPayload = AcpAdvisorPatch

/** One native model the advisor settings page can select. */
export interface AcpAdvisorModelOption {
  provider: string
  model: string
  name: string
}

/** `ui/advisor-models` answer. */
export type AcpAdvisorModelsResult = { models: AcpAdvisorModelOption[] }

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

/** Structured advisor facts carried by one runtime-log line (D17). */
export interface AcpAdvisorCallLog {
  outcome: AcpAdvisorOutcome
  durationMs: number
  inputTokens?: number
  outputTokens?: number
  model?: string
  provider?: string
  /** Optional human-readable detail (downgrade, skip reason, chain exhausted). */
  detail?: string
}

/** Effective advisor state for one conversation, as the composer control reads it. */
export interface AcpAdvisorSessionState {
  /** Root native session the advisor could review. */
  eligible: boolean
  /** Whether the composer control should render (`eligible && showNativeControl`). */
  visible: boolean
  /** Effective per-session switch (explicit record ?? `nativeDefaultEnabled`). */
  enabled: boolean
  /** An explicit session plugin record exists. */
  recorded?: boolean
  /** A primary advisor model is configured. */
  configured: boolean
}

/** `session/advisor` and `session/advisor-set` answer. */
export type AcpAdvisorSessionResult = { advisor?: AcpAdvisorSessionState }

/** `session/advisor-set` payload. */
export interface AcpAdvisorSessionSetPayload {
  dshSessionId: string
  enabled: boolean
}

/** Stable map key for one model ref. */
export function advisorModelKey(ref: AcpAdvisorModelRef): string {
  return `${ref.provider}\u0000${ref.model}`
}

/**
 * The host-side advisor RPC face (settings + runtime): assembled by the host
 * entry from SettingsService + AcpAdvisorService and read by `dispatchRpc`.
 */
export interface AcpAdvisorRpcFace {
  settings(): AcpAdvisorSettings
  setSettings(patch: AcpAdvisorPatch): Promise<void>
  models(): Promise<AcpAdvisorModelOption[]>
  modelInfo(provider: string, model: string): Promise<AcpAdvisorModelInfo | undefined>
  sessionState(dshSessionId: string): Promise<AcpAdvisorSessionState | undefined>
  setSession(dshSessionId: string, enabled: boolean): Promise<AcpAdvisorSessionState | undefined>
}
