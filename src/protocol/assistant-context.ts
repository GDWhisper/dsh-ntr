/**
 * Pure protocol contract, defaults, validators, and token-budget helpers for
 * assistant context compaction, tool-output folding, shadow summaries, and
 * cold-wake cost control.
 *
 * Pure module: no Node APIs, no browser globals, no ACP SDK runtime values.
 */

export const ASSISTANT_CONTEXT_DEFAULT_WINDOW = 64_000
export const ASSISTANT_CONTEXT_OUTPUT_RESERVE_TOKENS = 4_096
export const ASSISTANT_CONTEXT_SAFETY_MIN_TOKENS = 4_096
export const ASSISTANT_CONTEXT_SAFETY_RATIO = 0.10
export const ASSISTANT_CONTEXT_DEFAULT_TRIGGER_RATIO = 0.80
export const ASSISTANT_CONTEXT_MIN_TRIGGER_RATIO = 0.30
export const ASSISTANT_CONTEXT_MAX_TRIGGER_RATIO = 0.95
export const ASSISTANT_CONTEXT_DEFAULT_SOFT_CAP_TOKENS = 128_000
export const ASSISTANT_CONTEXT_SOFT_CAP_PRESETS: ReadonlyArray<{ label: string; tokens: number }> = [
  { label: '64k', tokens: 64_000 },
  { label: '128k', tokens: 128_000 },
  { label: '160k', tokens: 160_000 },
  { label: '200k', tokens: 200_000 },
  { label: '256k', tokens: 256_000 },
  { label: '300k', tokens: 300_000 },
  { label: '400k', tokens: 400_000 },
  { label: '512k', tokens: 512_000 },
  { label: '600k', tokens: 600_000 },
  { label: '1m', tokens: 1_000_000 },
]
export const ASSISTANT_CONTEXT_MAX_SOFT_CAP_TOKENS = 2_000_000
export const ASSISTANT_CONTEXT_MIN_POSITIVE_SOFT_CAP_TOKENS = 4_000
export const ASSISTANT_CONTEXT_DEFAULT_SHADOW_MIN_TOKENS = 32_000
export const ASSISTANT_CONTEXT_DEFAULT_SHADOW_IDLE_MS = 180_000
export const ASSISTANT_CONTEXT_DEFAULT_CACHE_WINDOW_MS = 600_000
export const ASSISTANT_CONTEXT_FOLD_TOOL_AFTER_TURNS = 4
export const ASSISTANT_CONTEXT_FOLD_TOOL_MAX_CHARS = 800
export const ASSISTANT_CONTEXT_KEEP_RATIO = 0.30
export const ASSISTANT_CONTEXT_MIN_KEEP_TURNS = 2
export const ASSISTANT_CONTEXT_MAX_KEEP_TURNS = 6
export const ASSISTANT_CONTEXT_IMAGE_TOKEN_ESTIMATE = 1_024

export type AssistantColdWakePolicy = 'ask' | 'auto_summary' | 'direct'
export type AssistantColdWakeAction = 'shadow' | 'compact' | 'direct'

/** Durable cost & context preferences nested under `AssistantSettings.context`. */
export interface AssistantContextSettings {
  /** Fraction of available model budget triggering automatic compaction (default 0.80). */
  triggerRatio?: number
  /** Per-session token soft cap (default 128_000; 0 disables soft cap and follows model window). */
  softCapTokens?: number
  /** Pre-generate a shadow summary while prompt cache is still warm (default true). */
  shadowSummaryEnabled?: boolean
  /** Minimum estimated tokens before generating a shadow summary or warning on cold wake (default 32_000). */
  shadowSummaryMinTokens?: number
  /** Idle delay after turn end before generating a shadow summary (default 180_000 ms). */
  shadowSummaryIdleMs?: number
  /** Idle gap after which prompt cache is considered cold (default 600_000 ms). */
  cacheWindowMs?: number
  /** Behavior when resuming a long session after the cache window elapsed (default `'ask'`). */
  coldWakePolicy?: AssistantColdWakePolicy
}

export type AssistantContextSettingsPatch = {
  triggerRatio?: number | null
  softCapTokens?: number | null
  shadowSummaryEnabled?: boolean | null
  shadowSummaryMinTokens?: number | null
  shadowSummaryIdleMs?: number | null
  cacheWindowMs?: number | null
  coldWakePolicy?: AssistantColdWakePolicy | null
}

export interface ResolvedAssistantContextSettings {
  triggerRatio: number
  softCapTokens: number
  shadowSummaryEnabled: boolean
  shadowSummaryMinTokens: number
  shadowSummaryIdleMs: number
  cacheWindowMs: number
  coldWakePolicy: AssistantColdWakePolicy
}

export const DEFAULT_ASSISTANT_CONTEXT_SETTINGS: ResolvedAssistantContextSettings = {
  triggerRatio: ASSISTANT_CONTEXT_DEFAULT_TRIGGER_RATIO,
  softCapTokens: ASSISTANT_CONTEXT_DEFAULT_SOFT_CAP_TOKENS,
  shadowSummaryEnabled: true,
  shadowSummaryMinTokens: ASSISTANT_CONTEXT_DEFAULT_SHADOW_MIN_TOKENS,
  shadowSummaryIdleMs: ASSISTANT_CONTEXT_DEFAULT_SHADOW_IDLE_MS,
  cacheWindowMs: ASSISTANT_CONTEXT_DEFAULT_CACHE_WINDOW_MS,
  coldWakePolicy: 'ask',
}

/** Public context-usage & cold-wake summary exposed on `AssistantSnapshot.contextStatus`. */
export interface AssistantContextStatusView {
  channel: 'native' | 'acp'
  estimatedTokens: number
  contextWindow: number
  availableBudgetTokens: number
  /** Active threshold: `min(availableBudget * triggerRatio, softCapTokens)` when soft cap > 0. */
  compactionThresholdTokens: number
  hasRollingSummary: boolean
  rollingSummaryTurns?: number
  /** Rolling-summary text produced by automatic compaction (bounded for snapshot transport). */
  rollingSummaryText?: string
  /** Epoch ms when the rolling summary was last updated. */
  rollingSummaryUpdatedAt?: number
  hasShadowSummary: boolean
  shadowSummaryTokens?: number
  /** Prepared warm-cache shadow-summary text awaiting promotion (bounded for snapshot transport). */
  shadowSummaryText?: string
  compacting: boolean
  lastTurnAt?: number
  /** True when estimated tokens >= threshold and idle gap >= cacheWindowMs. */
  coldWakePending: boolean
  coldWakeIdleMs?: number
  coldWakePolicy: AssistantColdWakePolicy
}

/** Max chars of auto-summary text carried on snapshot context status. */
export const ASSISTANT_SUMMARY_VIEW_MAX_CHARS = 4_000

/** Normalize and bound summary text for snapshot transport; truncation keeps a visible marker. */
export function capAssistantSummaryView(text: string | undefined): string | undefined {
  if (text === undefined) return undefined
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  if (trimmed.length <= ASSISTANT_SUMMARY_VIEW_MAX_CHARS) return trimmed
  let cut = trimmed.slice(0, ASSISTANT_SUMMARY_VIEW_MAX_CHARS - 1)
  // Never leave a dangling high surrogate when the cut lands inside a pair.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1)
  return `${cut}…`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function clampSoftCap(value: number): number {
  const rounded = Math.round(clamp(value, 0, ASSISTANT_CONTEXT_MAX_SOFT_CAP_TOKENS))
  if (rounded === 0) return 0
  return Math.max(ASSISTANT_CONTEXT_MIN_POSITIVE_SOFT_CAP_TOKENS, rounded)
}

/** Resolve optional persisted context settings with explicit defaults. */
export function resolveAssistantContextSettings(
  raw: AssistantContextSettings | undefined,
): ResolvedAssistantContextSettings {
  const coldWakePolicy: AssistantColdWakePolicy =
    raw?.coldWakePolicy === 'auto_summary' || raw?.coldWakePolicy === 'direct'
      ? raw.coldWakePolicy
      : 'ask'
  return {
    triggerRatio:
      typeof raw?.triggerRatio === 'number' && Number.isFinite(raw.triggerRatio)
        ? clamp(raw.triggerRatio, ASSISTANT_CONTEXT_MIN_TRIGGER_RATIO, ASSISTANT_CONTEXT_MAX_TRIGGER_RATIO)
        : ASSISTANT_CONTEXT_DEFAULT_TRIGGER_RATIO,
    softCapTokens:
      typeof raw?.softCapTokens === 'number' && Number.isFinite(raw.softCapTokens) && raw.softCapTokens >= 0
        ? clampSoftCap(raw.softCapTokens)
        : ASSISTANT_CONTEXT_DEFAULT_SOFT_CAP_TOKENS,
    shadowSummaryEnabled: typeof raw?.shadowSummaryEnabled === 'boolean' ? raw.shadowSummaryEnabled : true,
    shadowSummaryMinTokens:
      typeof raw?.shadowSummaryMinTokens === 'number' && Number.isFinite(raw.shadowSummaryMinTokens) && raw.shadowSummaryMinTokens >= 4_000
        ? Math.round(clamp(raw.shadowSummaryMinTokens, 4_000, ASSISTANT_CONTEXT_MAX_SOFT_CAP_TOKENS))
        : ASSISTANT_CONTEXT_DEFAULT_SHADOW_MIN_TOKENS,
    shadowSummaryIdleMs:
      typeof raw?.shadowSummaryIdleMs === 'number' && Number.isFinite(raw.shadowSummaryIdleMs)
        ? Math.round(clamp(raw.shadowSummaryIdleMs, 60_000, 3_600_000))
        : ASSISTANT_CONTEXT_DEFAULT_SHADOW_IDLE_MS,
    cacheWindowMs:
      typeof raw?.cacheWindowMs === 'number' && Number.isFinite(raw.cacheWindowMs)
        ? Math.round(clamp(raw.cacheWindowMs, 60_000, 86_400_000))
        : ASSISTANT_CONTEXT_DEFAULT_CACHE_WINDOW_MS,
    coldWakePolicy,
  }
}

export function normalizeAssistantContextSettings(raw: unknown): AssistantContextSettings | undefined {
  if (!isRecord(raw)) return undefined
  const out: AssistantContextSettings = {}
  if (typeof raw.triggerRatio === 'number' && Number.isFinite(raw.triggerRatio)) {
    out.triggerRatio = clamp(raw.triggerRatio, ASSISTANT_CONTEXT_MIN_TRIGGER_RATIO, ASSISTANT_CONTEXT_MAX_TRIGGER_RATIO)
  }
  if (typeof raw.softCapTokens === 'number' && Number.isFinite(raw.softCapTokens) && raw.softCapTokens >= 0) {
    out.softCapTokens = clampSoftCap(raw.softCapTokens)
  }
  if (typeof raw.shadowSummaryEnabled === 'boolean') {
    out.shadowSummaryEnabled = raw.shadowSummaryEnabled
  }
  if (typeof raw.shadowSummaryMinTokens === 'number' && Number.isFinite(raw.shadowSummaryMinTokens)) {
    out.shadowSummaryMinTokens = Math.round(clamp(raw.shadowSummaryMinTokens, 4_000, ASSISTANT_CONTEXT_MAX_SOFT_CAP_TOKENS))
  }
  if (typeof raw.shadowSummaryIdleMs === 'number' && Number.isFinite(raw.shadowSummaryIdleMs)) {
    out.shadowSummaryIdleMs = Math.round(clamp(raw.shadowSummaryIdleMs, 60_000, 3_600_000))
  }
  if (typeof raw.cacheWindowMs === 'number' && Number.isFinite(raw.cacheWindowMs)) {
    out.cacheWindowMs = Math.round(clamp(raw.cacheWindowMs, 60_000, 86_400_000))
  }
  if (raw.coldWakePolicy === 'ask' || raw.coldWakePolicy === 'auto_summary' || raw.coldWakePolicy === 'direct') {
    out.coldWakePolicy = raw.coldWakePolicy
  }
  return Object.keys(out).length === 0 ? undefined : out
}

export function applyAssistantContextSettingsPatch(
  current: AssistantContextSettings | undefined,
  patch: AssistantContextSettingsPatch,
): AssistantContextSettings | undefined {
  const next: AssistantContextSettings = { ...(current ?? {}) }
  const setNum = (
    key: 'triggerRatio' | 'softCapTokens' | 'shadowSummaryMinTokens' | 'shadowSummaryIdleMs' | 'cacheWindowMs',
    min: number,
    max: number,
    round: boolean,
  ): void => {
    const val = patch[key]
    if (val === undefined) return
    if (val === null) delete next[key]
    else if (typeof val === 'number' && Number.isFinite(val)) {
      const clamped = clamp(val, min, max)
      next[key] = round ? Math.round(clamped) : clamped
    }
  }
  setNum('triggerRatio', ASSISTANT_CONTEXT_MIN_TRIGGER_RATIO, ASSISTANT_CONTEXT_MAX_TRIGGER_RATIO, false)
  if (patch.softCapTokens !== undefined) {
    if (patch.softCapTokens === null) delete next.softCapTokens
    else if (typeof patch.softCapTokens === 'number' && Number.isFinite(patch.softCapTokens)) {
      next.softCapTokens = clampSoftCap(patch.softCapTokens)
    }
  }
  setNum('shadowSummaryMinTokens', 4_000, ASSISTANT_CONTEXT_MAX_SOFT_CAP_TOKENS, true)
  setNum('shadowSummaryIdleMs', 60_000, 3_600_000, true)
  setNum('cacheWindowMs', 60_000, 86_400_000, true)
  if (patch.shadowSummaryEnabled === null) delete next.shadowSummaryEnabled
  else if (typeof patch.shadowSummaryEnabled === 'boolean') next.shadowSummaryEnabled = patch.shadowSummaryEnabled
  if (patch.coldWakePolicy === null || patch.coldWakePolicy === 'ask') delete next.coldWakePolicy
  else if (patch.coldWakePolicy === 'auto_summary' || patch.coldWakePolicy === 'direct') {
    next.coldWakePolicy = patch.coldWakePolicy
  }
  return Object.keys(next).length === 0 ? undefined : next
}

export function validateAssistantContextSettingsPatch(
  raw: unknown,
): { ok: true; patch: AssistantContextSettingsPatch | null } | { ok: false; message: string } {
  if (raw === null) return { ok: true, patch: null }
  if (!isRecord(raw)) return { ok: false, message: 'context must be an object or null' }
  const patch: AssistantContextSettingsPatch = {}
  const checkNum = (
    key: 'triggerRatio' | 'softCapTokens' | 'shadowSummaryMinTokens' | 'shadowSummaryIdleMs' | 'cacheWindowMs',
    min: number,
    max: number,
  ): string | undefined => {
    const val = raw[key]
    if (val === undefined) return undefined
    if (val === null) {
      patch[key] = null
      return undefined
    }
    if (typeof val !== 'number' || !Number.isFinite(val)) return `context.${key} must be a finite number or null`
    if (val < min || val > max) return `context.${key} must be between ${String(min)} and ${String(max)}`
    patch[key] = val
    return undefined
  }
  if (raw.shadowSummaryEnabled !== undefined) {
    if (raw.shadowSummaryEnabled !== null && typeof raw.shadowSummaryEnabled !== 'boolean') {
      return { ok: false, message: 'context.shadowSummaryEnabled must be a boolean or null' }
    }
    patch.shadowSummaryEnabled = raw.shadowSummaryEnabled
  }
  if (raw.coldWakePolicy !== undefined) {
    if (
      raw.coldWakePolicy !== null
      && raw.coldWakePolicy !== 'ask'
      && raw.coldWakePolicy !== 'auto_summary'
      && raw.coldWakePolicy !== 'direct'
    ) {
      return { ok: false, message: 'context.coldWakePolicy must be "ask", "auto_summary", "direct", or null' }
    }
    patch.coldWakePolicy = raw.coldWakePolicy
  }
  if (raw.softCapTokens !== undefined && raw.softCapTokens !== null) {
    if (typeof raw.softCapTokens !== 'number' || !Number.isFinite(raw.softCapTokens)) {
      return { ok: false, message: 'context.softCapTokens must be a finite number or null' }
    }
    if (raw.softCapTokens !== 0 && (raw.softCapTokens < ASSISTANT_CONTEXT_MIN_POSITIVE_SOFT_CAP_TOKENS || raw.softCapTokens > ASSISTANT_CONTEXT_MAX_SOFT_CAP_TOKENS)) {
      return {
        ok: false,
        message: `context.softCapTokens must be 0 or between ${String(ASSISTANT_CONTEXT_MIN_POSITIVE_SOFT_CAP_TOKENS)} and ${String(ASSISTANT_CONTEXT_MAX_SOFT_CAP_TOKENS)}`,
      }
    }
    patch.softCapTokens = raw.softCapTokens
  } else if (raw.softCapTokens === null) {
    patch.softCapTokens = null
  }
  const err =
    checkNum('triggerRatio', ASSISTANT_CONTEXT_MIN_TRIGGER_RATIO, ASSISTANT_CONTEXT_MAX_TRIGGER_RATIO)
    ?? checkNum('shadowSummaryMinTokens', 4_000, ASSISTANT_CONTEXT_MAX_SOFT_CAP_TOKENS)
    ?? checkNum('shadowSummaryIdleMs', 60_000, 3_600_000)
    ?? checkNum('cacheWindowMs', 60_000, 86_400_000)
  if (err !== undefined) return { ok: false, message: err }
  return { ok: true, patch }
}

/** Conservative token estimate matching `advisor-transcript.ts` (CJK=1, ASCII=0.25). */
export function estimateAssistantTokens(text: string): number {
  let ascii = 0
  let other = 0
  for (const ch of text) {
    if ((ch.codePointAt(0) ?? 0) <= 0x7f) ascii += 1
    else other += 1
  }
  return Math.ceil(ascii / 4 + other)
}

/** Compute available conversation budget and active dual-watermark compaction threshold. */
export function computeAssistantContextBudget(input: {
  contextWindow?: number
  systemPromptTokens?: number
  settings?: AssistantContextSettings
}): {
  contextWindow: number
  availableBudgetTokens: number
  compactionThresholdTokens: number
  keepBudgetTokens: number
} {
  const settings = resolveAssistantContextSettings(input.settings)
  const window =
    typeof input.contextWindow === 'number' && Number.isFinite(input.contextWindow) && input.contextWindow > 0
      ? Math.floor(input.contextWindow)
      : ASSISTANT_CONTEXT_DEFAULT_WINDOW
  const safety = Math.max(ASSISTANT_CONTEXT_SAFETY_MIN_TOKENS, Math.floor(window * ASSISTANT_CONTEXT_SAFETY_RATIO))
  const reserved = (input.systemPromptTokens ?? 1_500) + ASSISTANT_CONTEXT_OUTPUT_RESERVE_TOKENS + safety
  const availableBudgetTokens = Math.max(4_000, window - reserved)
  const windowThreshold = Math.floor(availableBudgetTokens * settings.triggerRatio)
  const compactionThresholdTokens =
    settings.softCapTokens > 0 ? Math.min(windowThreshold, settings.softCapTokens) : windowThreshold
  const keepBudgetTokens = Math.max(1_500, Math.floor(compactionThresholdTokens * ASSISTANT_CONTEXT_KEEP_RATIO))
  return {
    contextWindow: window,
    availableBudgetTokens,
    compactionThresholdTokens,
    keepBudgetTokens,
  }
}
