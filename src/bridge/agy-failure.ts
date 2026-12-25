/**
 * Structured failure & quota resolution for Antigravity turns, shared by the
 * chat plane (`BridgeManager.streamPrompt`) and the `/acp` RPC plane
 * (`BridgeRpcService.sendPrompt`).
 *
 * Keeps `manager.ts` and `bridge-rpc-service.ts` free of duplicated DB fallback
 * logic and within their baseline line budgets.
 */
import type { EventHub } from '../impl.ts'
import type { AcpAgentDef, AgentRefusalDetail } from '../protocol.ts'
import { readAgyDbErrorAfter, readAgyDbLastStepIndex, resolveAgyDbPath, withAgyModelCatalogHint, type AgyDbStepFailure } from './agy-session-db.ts'
import { agyStoreRoot, isAntigravityAgent } from './agy-transcript.ts'
import { authRefusalDetailOf, authRefusedTurnError, isAuthRequiredError } from './auth-facts.ts'
import { describeError } from './errors.ts'
import { agentRefusalDetail, noteSessionRefusal, rateLimitedTurnError } from './shape.ts'
import type { LiveSession } from './turn-stream.ts'

export interface AgyStoreContext {
  isAntigravity: boolean
  storeRoot?: string
}

export interface AgyTurnBaseline {
  storeRoot: string
  acpSessionId: string
  stepIndex: number
}

export type ResolvedPromptFailure =
  | { kind: 'quota'; refusal: AgentRefusalDetail; turnError: string }
  | { kind: 'auth'; message: string; turnError: string }
  | { kind: 'error'; message: string; code?: string }

/** The plain-error arm of a resolved failure (what a caller settles with). */
export function plainErrorOf(failure: ResolvedPromptFailure): { message: string; code?: string } {
  return failure.kind === 'error' ? failure : { message: failure.turnError }
}

export interface ClassifiedRefusal {
  turnError: string
  code: string
  errorKind: 'quota' | 'auth'
}

/**
 * Settle a classified refusal on the chat plane — the one settle shape both
 * prompt paths share (`turnError` wording, `rate_limited` / `auth_required`
 * code, `errorKind` for the dock banner). Duck-typed so this module never
 * imports the turn controller; the `/acp` plane frames the same facts as a
 * `turn/end` instead.
 */
export function settleClassifiedRefusal(
  settle: (outcome: { kind: 'error'; message: string; code: string; errorKind: 'quota' | 'auth' }) => void,
  classified: ClassifiedRefusal,
): void {
  settle({ kind: 'error', message: classified.turnError, code: classified.code, errorKind: classified.errorKind })
}

/**
 * Apply the classified quota/auth refusal to the live session: record it,
 * publish the meta frame, and (for auth) clear the agent's last-login record
 * it just contradicted. Returns `true` when the failure was one of those two
 * kinds and the caller must settle the turn with `turnError` itself — the two
 * prompt paths settle differently (chat `controller.settle` vs `/acp`
 * `turn/end` frame), so the classification side-effect lives here and the
 * settle wording stays with each caller.
 */
export function applyRefusalFailure(
  failure: ResolvedPromptFailure | undefined,
  session: LiveSession,
  hub: EventHub,
  clearLastAuth: (agentId: string) => void,
): { turnError: string; code: string; errorKind: 'quota' | 'auth' } | undefined {
  if (failure?.kind === 'quota') {
    noteSessionRefusal(hub, session, 'quota', failure.refusal.message)
    return { turnError: failure.turnError, code: 'rate_limited', errorKind: 'quota' }
  }
  if (failure?.kind === 'auth') {
    noteSessionRefusal(hub, session, 'auth', failure.message)
    clearLastAuth(session.agentId)
    return { turnError: failure.turnError, code: 'auth_required', errorKind: 'auth' }
  }
  return undefined
}

/** Compute Antigravity store identity + root using optional test probe override. */
export function resolveAgyStoreContext(
  def: AcpAgentDef | undefined,
  probe?: { isAgent(def: AcpAgentDef): boolean; storeRoot(): string | undefined },
): AgyStoreContext {
  if (def === undefined) return { isAntigravity: false }
  if (probe !== undefined) {
    return probe.isAgent(def)
      ? { isAntigravity: true, storeRoot: probe.storeRoot() }
      : { isAntigravity: false }
  }
  return isAntigravityAgent(def)
    ? { isAntigravity: true, storeRoot: agyStoreRoot(def) ?? undefined }
    : { isAntigravity: false }
}

/**
 * Sample the current `steps.idx` baseline before `runPrompt` starts.
 * When `.db` has not been created yet (first turn of a new session), returns
 * `-1` so any newly created error step at `idx >= 0` is detected after settle.
 */
export function sampleAgyDbBaseline(
  ctx: AgyStoreContext,
  acpSessionId: string,
): AgyTurnBaseline | undefined {
  if (!ctx.isAntigravity || ctx.storeRoot === undefined || ctx.storeRoot === '') return undefined
  if (resolveAgyDbPath(ctx.storeRoot, acpSessionId) === undefined) {
    return { storeRoot: ctx.storeRoot, acpSessionId, stepIndex: -1 }
  }
  const idx = readAgyDbLastStepIndex(ctx.storeRoot, acpSessionId)
  // Existing DB could not be read (e.g. busy lock or corrupt file): skip
  // post-turn probing instead of falling back to -1 and matching old errors.
  if (idx === undefined) return undefined
  return { storeRoot: ctx.storeRoot, acpSessionId, stepIndex: idx }
}

function failureFromDbStep(
  agentId: string,
  step: AgyDbStepFailure,
  hub: EventHub,
): ResolvedPromptFailure {
  if (step.kind === 'quota') {
    const refusal: AgentRefusalDetail = { kind: 'quota', message: step.message }
    return {
      kind: 'quota',
      refusal,
      turnError: rateLimitedTurnError(agentId, refusal),
    }
  }
  if (step.kind === 'validation') {
    hub.broadcast({ type: 'agent/notice', agentId, level: 'error', text: step.message })
    return { kind: 'error', message: step.message, code: 'VALIDATION_REQUIRED' }
  }
  if (step.kind === 'auth_expired') {
    hub.broadcast({ type: 'agent/notice', agentId, level: 'error', text: step.message })
    return { kind: 'error', message: step.message, code: 'AUTH_EXPIRED' }
  }
  return {
    kind: 'error',
    message: step.message,
    ...(step.statusName === undefined ? {} : { code: step.statusName }),
  }
}

/**
 * Inspect wire refusal `_meta` first, falling back to new `step_type = 17`
 * entries in Antigravity's read-only session DB when a turn gave no prose (or
 * returned `stopReason: 'refusal'`). Non-error turns that delivered assistant
 * prose perform zero extra DB reads (`shouldInspectDb === false`).
 */
export function resolveAgyTurnFailureFromResponse(
  agentId: string,
  baseline: AgyTurnBaseline | undefined,
  result: { stopReason?: string; meta?: unknown },
  shouldInspectDb: boolean,
  hub: EventHub,
): ResolvedPromptFailure | undefined {
  const wireRefusal = result.stopReason === 'refusal' ? agentRefusalDetail(result.meta) : undefined
  if (wireRefusal?.kind === 'quota') {
    return {
      kind: 'quota',
      refusal: wireRefusal,
      turnError: rateLimitedTurnError(agentId, wireRefusal),
    }
  }
  // The auth twin of the quota branch: a refusal whose detail classifies as
  // authentication (category/kind mentions auth, or a 401) gets the login
  // card, not the zero-output line. Runs for every agent, not just agy —
  // this resolver is the one place both prompt paths already consult.
  const authDetail = result.stopReason === 'refusal' ? authRefusalDetailOf(result.meta) : undefined
  if (authDetail !== undefined) {
    return { kind: 'auth', message: authDetail, turnError: authRefusedTurnError(agentId, authDetail) }
  }
  if (!shouldInspectDb && result.stopReason !== 'refusal') return undefined
  if (baseline === undefined) return undefined
  const dbFailure = readAgyDbErrorAfter(baseline.storeRoot, baseline.acpSessionId, baseline.stepIndex)
  if (dbFailure === undefined) return undefined
  return failureFromDbStep(agentId, dbFailure, hub)
}

/**
 * Upgrade a rejected prompt error (`runPrompt().catch`) with Antigravity's
 * structured `step_type = 17` failure if one landed after the baseline.
 */
export function resolveAgyTurnFailureFromRejection(
  agentId: string,
  baseline: AgyTurnBaseline | undefined,
  error: unknown,
  hub: EventHub,
): ResolvedPromptFailure {
  // The ACP auth-required code is the one unambiguous rejection: classify it
  // before the DB fallback so a `-32000` can never be read as a generic error
  // (the agy DB may carry its own step text for the same turn; the wire code
  // is the stronger evidence).
  if (isAuthRequiredError(error)) {
    const detail = describeError(error)
    return { kind: 'auth', message: detail, turnError: authRefusedTurnError(agentId, detail) }
  }
  if (baseline !== undefined) {
    const dbFailure = readAgyDbErrorAfter(baseline.storeRoot, baseline.acpSessionId, baseline.stepIndex)
    if (dbFailure !== undefined) return failureFromDbStep(agentId, dbFailure, hub)
  }
  return { kind: 'error', message: withAgyModelCatalogHint(describeError(error)) }
}
