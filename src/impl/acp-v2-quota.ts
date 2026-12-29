/**
 * Pure parser for ACP v2 account quota (`quota/status` / `quota/status_update`).
 *
 * Maps `{ pools }` (as emitted by `qoder-agent-acp`: `plan`, `add-on`, `org`,
 * `session`) onto the existing `AgentUsageGroup[]` shape so the locked composer
 * tag, animations, and usage popover card stay completely shared with `agy`.
 */

import type { AgentUsageBucket, AgentUsageGroup } from '../protocol.ts'

type Rec = Record<string, unknown>

function isRecord(value: unknown): value is Rec {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function sanitizeId(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'quota'
}

function meterResetTime(meter: Rec): string | undefined {
  const candidate = nonEmptyString(meter.resetAt) ?? nonEmptyString(meter.resetTime) ?? nonEmptyString(meter.resetsAt)
  if (candidate === undefined) return undefined
  return Number.isFinite(Date.parse(candidate)) ? candidate : undefined
}

function meterLabel(meter: Rec, used: number | undefined, limit: number | undefined, remaining: number | undefined, unit: string | undefined): string {
  const suffix = unit === undefined ? '' : ` ${unit}`
  if (used !== undefined && limit !== undefined) return `${used.toLocaleString()} / ${limit.toLocaleString()}${suffix}`
  if (remaining !== undefined) return `${remaining.toLocaleString()}${suffix}`
  if (unit !== undefined) return unit
  return nonEmptyString(meter.label) ?? nonEmptyString(meter.meterId) ?? 'quota'
}

function meterFraction(
  used: number | undefined,
  limit: number | undefined,
  remaining: number | undefined,
  usedPercent: number | undefined,
  poolState: string | undefined,
): number | undefined {
  if (remaining !== undefined && limit !== undefined && limit > 0) return clamp01(remaining / limit)
  if (used !== undefined && limit !== undefined && limit > 0) return clamp01((limit - used) / limit)
  if (usedPercent !== undefined) return clamp01(1 - usedPercent / 100)
  if (poolState === 'exhausted') return 0
  return undefined
}

function uniqueBucketId(base: string, seen: Set<string>): string {
  if (!seen.has(base)) {
    seen.add(base)
    return base
  }
  for (let n = 2; ; n += 1) {
    const suffix = `-${String(n)}`
    const candidate = `${base.slice(0, Math.max(1, 40 - suffix.length))}${suffix}`
    if (!seen.has(candidate)) {
      seen.add(candidate)
      return candidate
    }
  }
}

/**
 * Parse an ACP v2 `quota/status` result or `quota/status_update` notification
 * into `AgentUsageGroup[]`. Returns `undefined` when the payload does not
 * contain a `pools` array; malformed individual entries are skipped.
 */
export function parseAcpV2QuotaPools(raw: unknown): AgentUsageGroup[] | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.pools)) return undefined
  const groups: AgentUsageGroup[] = []
  for (let pIndex = 0; pIndex < raw.pools.length; pIndex += 1) {
    const pool = raw.pools[pIndex]
    if (!isRecord(pool)) continue
    const poolId = nonEmptyString(pool.poolId) ?? `pool-${String(pIndex)}`
    const name = nonEmptyString(pool.label) ?? poolId
    const poolState = nonEmptyString(pool.state)
    const disabled = poolState === 'unavailable'
    const rawMeters = Array.isArray(pool.meters) ? pool.meters : []
    const seenIds = new Set<string>()
    const buckets: AgentUsageBucket[] = []
    for (let mIndex = 0; mIndex < rawMeters.length; mIndex += 1) {
      const meter = rawMeters[mIndex]
      if (!isRecord(meter)) continue
      const meterId = nonEmptyString(meter.meterId) ?? `m-${String(mIndex)}`
      const used = finiteNonNegative(meter.used)
      const limit = finiteNonNegative(meter.limit)
      const remaining = finiteNonNegative(meter.remaining)
      const usedPercent = finiteNonNegative(meter.usedPercent)
      const unit = nonEmptyString(meter.unit)
      const remainingFraction = disabled ? undefined : meterFraction(used, limit, remaining, usedPercent, poolState)
      const resetTime = meterResetTime(meter)
      buckets.push({
        id: uniqueBucketId(sanitizeId(`${poolId}-${meterId}`), seenIds),
        name: meterLabel(meter, used, limit, remaining, unit),
        window: poolId,
        ...(remainingFraction === undefined ? {} : { remainingFraction }),
        ...(!disabled && remainingFraction === undefined && remaining !== undefined ? { remainingAmount: remaining } : {}),
        ...(!disabled && remainingFraction === undefined && remaining === undefined && used !== undefined ? { usedAmount: used } : {}),
        ...(resetTime === undefined ? {} : { resetTime }),
        ...(disabled ? { disabled: true } : {}),
      })
    }
    if (buckets.length === 0) continue
    const description = poolState === 'exhausted' ? 'Exhausted' : undefined
    groups.push({
      name,
      ...(description === undefined ? {} : { description }),
      buckets,
    })
  }
  return groups
}
