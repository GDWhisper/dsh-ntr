/**
 * Advisor settings validation, persistence parsing and reasoning-effort fallback.
 *
 * Pure logic (no Node / SDK imports) shared by the settings service, the RPC
 * dispatcher and the advisor service. Browser-only copies of the numeric bounds
 * live in `src/protocol/advisor.ts`; both sides read the same constants.
 */

import { AcpError } from './errors.ts'
import type {
  AcpAdvisorAcpConfig,
  AcpAdvisorAcpRef,
  AcpAdvisorChannel,
  AcpAdvisorInterventionMode,
  AcpAdvisorMode,
  AcpAdvisorModelRef,
  AcpAdvisorPatch,
  AcpAdvisorSessionRoute,
  AcpAdvisorSettings,
} from '../protocol.ts'
import {
  ADVISOR_CHANNELS,
  ADVISOR_EFFORT_MAX,
  ADVISOR_INTERVENTION_MODES,
  ADVISOR_MAX_FALLBACKS,
  ADVISOR_MAX_MAX_INTERVENTIONS,
  ADVISOR_MAX_STEPS,
  ADVISOR_MAX_TIMEOUT_MS,
  ADVISOR_MAX_TOOL_CALLS,
  ADVISOR_MIN_MAX_INTERVENTIONS,
  ADVISOR_MIN_STEPS,
  ADVISOR_MIN_TIMEOUT_MS,
  ADVISOR_MIN_TOOL_CALLS,
  ADVISOR_MODES,
} from '../protocol.ts'

const MODEL_PART_MAX = 200
const VISIBLE_PRESETS_MAX = 100
const PRESET_ID_MAX = 200

/**
 * Validate `advisor.visiblePresets`: `null` resets to all modes, an array
 * replaces the allow-list (`[]` hides the advisor in every mode). Duplicates
 * are dropped preserving first-seen order.
 */
export function validateAdvisorVisiblePresets(
  raw: unknown,
  code: 'bad_config' | 'bad_payload' = 'bad_payload',
): string[] | null {
  if (raw === null) return null
  if (!Array.isArray(raw)) {
    throw new AcpError(code, 'acp: advisor.visiblePresets must be an array of preset ids, or null')
  }
  if (raw.length > VISIBLE_PRESETS_MAX) {
    throw new AcpError(code, `acp: advisor.visiblePresets may hold at most ${String(VISIBLE_PRESETS_MAX)} entries`)
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const [index, entry] of raw.entries()) {
    if (typeof entry !== 'string' || entry.trim() === '' || entry.length > PRESET_ID_MAX) {
      throw new AcpError(code, `acp: advisor.visiblePresets[${String(index)}] must be a non-empty string`)
    }
    const id = entry.trim()
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/**
 * Validate one reasoning-effort value: `null` clears (follow the model/global
 * default), a string is trimmed and capped; an empty string clears as well.
 */
export function validateAdvisorEffort(
  raw: unknown,
  field = 'advisor.reasoningEffort',
  code: 'bad_config' | 'bad_payload' = 'bad_payload',
): string | null {
  if (raw === null) return null
  if (typeof raw !== 'string' || raw.length > ADVISOR_EFFORT_MAX) {
    throw new AcpError(code, `acp: ${field} must be a string up to ${String(ADVISOR_EFFORT_MAX)} characters, or null`)
  }
  const trimmed = raw.trim()
  return trimmed === '' ? null : trimmed
}

/** Validate one provider/model reference; returns a trimmed copy. */
export function validateAdvisorModelRef(
  raw: unknown,
  field: string,
  code: 'bad_config' | 'bad_payload' = 'bad_payload',
): AcpAdvisorModelRef {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AcpError(code, `acp: ${field} must be an object with provider and model`)
  }
  const value = raw as { provider?: unknown; model?: unknown }
  if (typeof value.provider !== 'string' || value.provider.trim() === '' || value.provider.length > MODEL_PART_MAX) {
    throw new AcpError(code, `acp: ${field}.provider must be a non-empty string`)
  }
  if (typeof value.model !== 'string' || value.model.trim() === '' || value.model.length > MODEL_PART_MAX) {
    throw new AcpError(code, `acp: ${field}.model must be a non-empty string`)
  }
  return { provider: value.provider.trim(), model: value.model.trim() }
}

function validateAdvisorFallbacks(raw: unknown, code: 'bad_config' | 'bad_payload'): AcpAdvisorModelRef[] {
  if (!Array.isArray(raw)) throw new AcpError(code, 'acp: advisor.fallbacks must be an array')
  if (raw.length > ADVISOR_MAX_FALLBACKS) {
    throw new AcpError(code, `acp: advisor.fallbacks may hold at most ${String(ADVISOR_MAX_FALLBACKS)} entries`)
  }
  const seen = new Set<string>()
  const list: AcpAdvisorModelRef[] = []
  for (const [index, entry] of raw.entries()) {
    const ref = validateAdvisorModelRef(entry, `advisor.fallbacks[${String(index)}]`, code)
    const key = `${ref.provider}\u0000${ref.model}`
    if (seen.has(key)) continue
    seen.add(key)
    list.push(ref)
  }
  return list
}

function advisorPart(raw: unknown, field: string, code: 'bad_config' | 'bad_payload'): string {
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > MODEL_PART_MAX) {
    throw new AcpError(code, `acp: ${field} must be a non-empty string`)
  }
  return raw.trim()
}

/**
 * Validate the primary ACP advisor selection. Either half may be absent while
 * the user is choosing; a present half must be a non-empty string, and an
 * object naming neither half is rejected (the UI clears with `null`).
 */
export function validateAdvisorAcpConfig(
  raw: unknown,
  field: string,
  code: 'bad_config' | 'bad_payload' = 'bad_payload',
): AcpAdvisorAcpConfig {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AcpError(code, `acp: ${field} must be an object with agentId and/or model`)
  }
  const value = raw as { agentId?: unknown; model?: unknown }
  const out: AcpAdvisorAcpConfig = {}
  if (value.agentId !== undefined) out.agentId = advisorPart(value.agentId, `${field}.agentId`, code)
  if (value.model !== undefined) out.model = advisorPart(value.model, `${field}.model`, code)
  if (out.agentId === undefined && out.model === undefined) {
    throw new AcpError(code, `acp: ${field} must name an agentId or a model`)
  }
  return out
}

/** Validate one complete ACP fallback entry (both halves are required, Q11). */
export function validateAdvisorAcpRef(
  raw: unknown,
  field: string,
  code: 'bad_config' | 'bad_payload' = 'bad_payload',
): AcpAdvisorAcpRef {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AcpError(code, `acp: ${field} must be an object with agentId and model`)
  }
  const value = raw as { agentId?: unknown; model?: unknown }
  return {
    agentId: advisorPart(value.agentId, `${field}.agentId`, code),
    model: advisorPart(value.model, `${field}.model`, code),
  }
}

function validateAdvisorAcpFallbacks(raw: unknown, code: 'bad_config' | 'bad_payload'): AcpAdvisorAcpRef[] {
  if (!Array.isArray(raw)) throw new AcpError(code, 'acp: advisor.acpFallbacks must be an array')
  if (raw.length > ADVISOR_MAX_FALLBACKS) {
    throw new AcpError(code, `acp: advisor.acpFallbacks may hold at most ${String(ADVISOR_MAX_FALLBACKS)} entries`)
  }
  const seen = new Set<string>()
  const list: AcpAdvisorAcpRef[] = []
  for (const [index, entry] of raw.entries()) {
    const ref = validateAdvisorAcpRef(entry, `advisor.acpFallbacks[${String(index)}]`, code)
    const key = `${ref.agentId}\u0000${ref.model}`
    if (seen.has(key)) continue
    seen.add(key)
    list.push(ref)
  }
  return list
}

/** Validate a write patch; omitted keys stay absent, unknown keys are dropped. */
export function validateAdvisorPatch(raw: unknown, code: 'bad_config' | 'bad_payload' = 'bad_payload'): AcpAdvisorPatch {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AcpError(code, 'acp: advisor patch must be an object')
  }
  const body = raw as Record<string, unknown>
  const patch: AcpAdvisorPatch = {}
  for (const key of ['enabled', 'showNativeControl', 'nativeDefaultEnabled', 'deliveryReview', 'includeImages'] as const) {
    const value = body[key]
    if (value === undefined) continue
    if (typeof value !== 'boolean') throw new AcpError(code, `acp: advisor.${key} must be a boolean`)
    patch[key] = value
  }
  if (body.model !== undefined) {
    patch.model = body.model === null ? null : validateAdvisorModelRef(body.model, 'advisor.model', code)
  }
  if (body.fallbacks !== undefined) {
    patch.fallbacks = validateAdvisorFallbacks(body.fallbacks, code)
  }
  if (body.mode !== undefined) {
    if (typeof body.mode !== 'string' || !(ADVISOR_MODES as readonly string[]).includes(body.mode)) {
      throw new AcpError(code, 'acp: advisor.mode must be tool or proactive')
    }
    patch.mode = body.mode as AcpAdvisorMode
  }
  if (body.channel !== undefined) {
    if (typeof body.channel !== 'string' || !(ADVISOR_CHANNELS as readonly string[]).includes(body.channel)) {
      throw new AcpError(code, 'acp: advisor.channel must be native or acp')
    }
    patch.channel = body.channel as AcpAdvisorChannel
  }
  if (body.acp !== undefined) {
    patch.acp = body.acp === null ? null : validateAdvisorAcpConfig(body.acp, 'advisor.acp', code)
  }
  if (body.acpFallbacks !== undefined) {
    patch.acpFallbacks = validateAdvisorAcpFallbacks(body.acpFallbacks, code)
  }
  if (body.reasoningEffort !== undefined) {
    patch.reasoningEffort = validateAdvisorEffort(body.reasoningEffort, 'advisor.reasoningEffort', code)
  }
  if (body.visiblePresets !== undefined) {
    patch.visiblePresets = validateAdvisorVisiblePresets(body.visiblePresets, code)
  }
  if (body.reviewEverySteps !== undefined) {
    const value = body.reviewEverySteps
    if (typeof value !== 'number' || !Number.isInteger(value) || value < ADVISOR_MIN_STEPS || value > ADVISOR_MAX_STEPS) {
      throw new AcpError(code, `acp: advisor.reviewEverySteps must be an integer in [${String(ADVISOR_MIN_STEPS)}, ${String(ADVISOR_MAX_STEPS)}]`)
    }
    patch.reviewEverySteps = value
  }
  if (body.reviewEveryToolCalls !== undefined) {
    const value = body.reviewEveryToolCalls
    if (typeof value !== 'number' || !Number.isInteger(value) || value < ADVISOR_MIN_TOOL_CALLS || value > ADVISOR_MAX_TOOL_CALLS) {
      throw new AcpError(code, `acp: advisor.reviewEveryToolCalls must be an integer in [${String(ADVISOR_MIN_TOOL_CALLS)}, ${String(ADVISOR_MAX_TOOL_CALLS)}]`)
    }
    patch.reviewEveryToolCalls = value
  }
  if (body.interventionMode !== undefined) {
    if (typeof body.interventionMode !== 'string'
      || !(ADVISOR_INTERVENTION_MODES as readonly string[]).includes(body.interventionMode)) {
      throw new AcpError(code, 'acp: advisor.interventionMode must be strict or active')
    }
    patch.interventionMode = body.interventionMode as AcpAdvisorInterventionMode
  }
  if (body.timeoutMs !== undefined) {
    const value = body.timeoutMs
    if (typeof value !== 'number' || !Number.isInteger(value)
      || value < ADVISOR_MIN_TIMEOUT_MS || value > ADVISOR_MAX_TIMEOUT_MS) {
      throw new AcpError(code, `acp: advisor.timeoutMs must be an integer in [${String(ADVISOR_MIN_TIMEOUT_MS)}, ${String(ADVISOR_MAX_TIMEOUT_MS)}]`)
    }
    patch.timeoutMs = value
  }
  if (body.maxInterventions !== undefined) {
    const value = body.maxInterventions
    if (typeof value !== 'number' || !Number.isInteger(value)
      || value < ADVISOR_MIN_MAX_INTERVENTIONS || value > ADVISOR_MAX_MAX_INTERVENTIONS) {
      throw new AcpError(code, `acp: advisor.maxInterventions must be an integer in [${String(ADVISOR_MIN_MAX_INTERVENTIONS)}, ${String(ADVISOR_MAX_MAX_INTERVENTIONS)}]`)
    }
    patch.maxInterventions = value
  }
  return patch
}

/** Validate one per-session route selection; returns a trimmed copy without empty halves. */
export function validateAdvisorSessionRoute(
  raw: unknown,
  field = 'advisor.route',
  code: 'bad_config' | 'bad_payload' = 'bad_payload',
): AcpAdvisorSessionRoute {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AcpError(code, `acp: ${field} must be an object with channel`)
  }
  const body = raw as Record<string, unknown>
  if (typeof body.channel !== 'string' || !(ADVISOR_CHANNELS as readonly string[]).includes(body.channel)) {
    throw new AcpError(code, `acp: ${field}.channel must be native or acp`)
  }
  const route: AcpAdvisorSessionRoute = { channel: body.channel as AcpAdvisorChannel }
  if (body.model !== undefined && body.model !== null) {
    route.model = validateAdvisorModelRef(body.model, `${field}.model`, code)
  }
  if (body.acp !== undefined && body.acp !== null) {
    if (typeof body.acp !== 'object' || Array.isArray(body.acp)) {
      throw new AcpError(code, `acp: ${field}.acp must be an object with agentId and/or model`)
    }
    const acpBody = body.acp as { agentId?: unknown; model?: unknown }
    const acp: NonNullable<AcpAdvisorSessionRoute['acp']> = {}
    if (acpBody.agentId !== undefined) acp.agentId = advisorPart(acpBody.agentId, `${field}.acp.agentId`, code)
    if (acpBody.model !== undefined) acp.model = advisorPart(acpBody.model, `${field}.acp.model`, code)
    if (acp.agentId !== undefined || acp.model !== undefined) route.acp = acp
  }
  return route
}

/** Tolerant route parser for persisted records: drops only the invalid field. */
export function parseAdvisorSessionRoute(raw: unknown): AcpAdvisorSessionRoute | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const body = raw as Record<string, unknown>
  if (typeof body.channel !== 'string' || !(ADVISOR_CHANNELS as readonly string[]).includes(body.channel)) return undefined
  const route: AcpAdvisorSessionRoute = { channel: body.channel as AcpAdvisorChannel }
  try {
    route.model = validateAdvisorModelRef(body.model, 'advisor.route.model', 'bad_config')
  } catch { /* drop */ }
  if (body.acp !== null && typeof body.acp === 'object' && !Array.isArray(body.acp)) {
    const acpBody = body.acp as { agentId?: unknown; model?: unknown }
    const acp: NonNullable<AcpAdvisorSessionRoute['acp']> = {}
    if (typeof acpBody.agentId === 'string' && acpBody.agentId.trim() !== '' && acpBody.agentId.length <= MODEL_PART_MAX) {
      acp.agentId = acpBody.agentId.trim()
    }
    if (typeof acpBody.model === 'string' && acpBody.model.trim() !== '' && acpBody.model.length <= MODEL_PART_MAX) {
      acp.model = acpBody.model.trim()
    }
    if (acp.agentId !== undefined || acp.model !== undefined) route.acp = acp
  }
  return route
}

/**
 * Parse the persisted `advisor` block field by field: a hand-edited or older
 * value must never poison the defaults. Returns only the valid keys; absent
 * when nothing usable was stored.
 */
export function parsePersistedAdvisor(raw: unknown): Partial<AcpAdvisorSettings> | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const body = raw as Record<string, unknown>
  const out: Partial<AcpAdvisorSettings> = {}
  try {
    const patch = validateAdvisorPatch(body, 'bad_config')
    Object.assign(out, patch)
    if (patch.model === null) delete out.model
    if (patch.reasoningEffort === null) delete out.reasoningEffort
    if (patch.acp === null) delete out.acp
    if (patch.visiblePresets === null) delete out.visiblePresets
    else if (patch.visiblePresets !== undefined) out.visiblePresets = [...patch.visiblePresets]
    if (patch.acpFallbacks !== undefined) out.acpFallbacks = patch.acpFallbacks.map(ref => ({ ...ref }))
  } catch {
    // Field-by-field tolerance below: one bad key must not drop its siblings.
    for (const key of ['enabled', 'showNativeControl', 'nativeDefaultEnabled', 'deliveryReview', 'includeImages'] as const) {
      if (typeof body[key] === 'boolean') out[key] = body[key] as boolean
    }
    try { out.model = validateAdvisorModelRef(body.model, 'advisor.model', 'bad_config') } catch { /* drop */ }
    try { out.fallbacks = validateAdvisorFallbacks(body.fallbacks, 'bad_config') } catch { /* drop */ }
    if (typeof body.mode === 'string' && (ADVISOR_MODES as readonly string[]).includes(body.mode)) {
      out.mode = body.mode as AcpAdvisorMode
    }
    if (typeof body.channel === 'string' && (ADVISOR_CHANNELS as readonly string[]).includes(body.channel)) {
      out.channel = body.channel as AcpAdvisorChannel
    }
    try { out.acp = validateAdvisorAcpConfig(body.acp, 'advisor.acp', 'bad_config') } catch { /* drop */ }
    try { out.acpFallbacks = validateAdvisorAcpFallbacks(body.acpFallbacks, 'bad_config') } catch { /* drop */ }
    if (typeof body.reasoningEffort === 'string' && body.reasoningEffort.trim() !== '' && body.reasoningEffort.length <= ADVISOR_EFFORT_MAX) {
      out.reasoningEffort = body.reasoningEffort.trim()
    }
    try {
      const presets = validateAdvisorVisiblePresets(body.visiblePresets, 'bad_config')
      if (presets !== null) out.visiblePresets = presets
    } catch { /* drop */ }
    for (const [key, min, max] of [
      ['reviewEverySteps', ADVISOR_MIN_STEPS, ADVISOR_MAX_STEPS],
      ['reviewEveryToolCalls', ADVISOR_MIN_TOOL_CALLS, ADVISOR_MAX_TOOL_CALLS],
      ['timeoutMs', ADVISOR_MIN_TIMEOUT_MS, ADVISOR_MAX_TIMEOUT_MS],
      ['maxInterventions', ADVISOR_MIN_MAX_INTERVENTIONS, ADVISOR_MAX_MAX_INTERVENTIONS],
    ] as const) {
      const value = body[key]
      if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max) out[key] = value
    }
    if (typeof body.interventionMode === 'string'
      && (ADVISOR_INTERVENTION_MODES as readonly string[]).includes(body.interventionMode)) {
      out.interventionMode = body.interventionMode as AcpAdvisorInterventionMode
    }
  }
  return Object.keys(out).length === 0 ? undefined : out
}

/** Fallback rank of the common adapter reasoning-effort vocabulary, low → high. */
const EFFORT_LADDER: readonly string[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

function effortRank(id: string): number | undefined {
  const index = EFFORT_LADDER.indexOf(id)
  return index < 0 ? undefined : index
}

/**
 * Apply D18's effort fallback against the target model's declared efforts
 * (ordered low → high):
 * exact hit → nearest lower → (no lower) nearest higher → (empty list) omit.
 * `downgraded` is true whenever the requested effort was not used verbatim.
 */
export function resolveAdvisorEffort(
  requested: string | undefined | null,
  efforts: readonly string[] | undefined,
): { effort?: string; downgraded: boolean } {
  const wanted = typeof requested === 'string' ? requested.trim() : ''
  if (wanted === '') return { downgraded: false }
  const list = Array.isArray(efforts) ? efforts.filter(id => typeof id === 'string' && id !== '') : []
  if (list.length === 0) return { downgraded: true }
  if (list.includes(wanted)) return { effort: wanted, downgraded: false }
  const wantedRank = effortRank(wanted)
  if (wantedRank === undefined) {
    // A custom level we cannot order: take the highest declared effort as the
    // closest lower rung rather than guessing an arbitrary one.
    return { effort: list[list.length - 1], downgraded: true }
  }
  let lower: { id: string; rank: number } | undefined
  let higher: { id: string; rank: number } | undefined
  for (const id of list) {
    const rank = effortRank(id)
    if (rank === undefined) continue
    if (rank < wantedRank && (lower === undefined || rank > lower.rank)) lower = { id, rank }
    if (rank > wantedRank && (higher === undefined || rank < higher.rank)) higher = { id, rank }
  }
  const chosen = lower?.id ?? higher?.id
  return chosen === undefined ? { downgraded: true } : { effort: chosen, downgraded: true }
}
