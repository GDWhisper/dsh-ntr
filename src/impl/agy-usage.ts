/**
 * Pure Antigravity account-usage helpers.
 *
 * `agy usage --json` is the official read-only route. It starts no agent turn
 * and reports zero token usage; the host still treats a non-zero turn/token
 * result as invalid so a misconfigured wrapper can never be mistaken for a
 * quota read.
 *
 * Part of the host-half pure logic: no Node imports, no SDK runtime values.
 */

import type { AcpAgentDef, AgentUsageBucket, AgentUsageGroup } from '../protocol.ts'

const BUCKET_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/

/** Global agy flags that can change which login/store `usage` reads. */
const USAGE_FLAGS_WITH_VALUE = new Set([
  '--gemini-dir',
  '--gemini_dir',
  '--app-data-dir',
  '--app_data_dir',
  '--project',
  '--settings',
])

/**
 * Build the argv for the official usage subcommand.
 *
 * The configured ACP argv is NOT forwarded wholesale: `acp`, permission flags,
 * `--login`, prompts and print flags either select another mode or can start a
 * conversation/login. Only the global flags that identify the agy store or
 * project survive, followed by the read-only subcommand itself.
 */
export function agyUsageArgs(def: Pick<AcpAgentDef, 'args'>): string[] {
  const source = def.args ?? []
  const kept: string[] = []
  for (let index = 0; index < source.length; index += 1) {
    const arg = source[index] ?? ''
    const eq = arg.indexOf('=')
    const flag = eq === -1 ? arg : arg.slice(0, eq)
    if (!USAGE_FLAGS_WITH_VALUE.has(flag)) continue
    if (eq !== -1) {
      kept.push(arg)
      continue
    }
    const value = source[index + 1]
    if (value === undefined || value === '' || value.startsWith('-')) continue
    kept.push(flag, value)
    index += 1
  }
  return [...kept, 'usage', '--json']
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function resetTime(value: unknown): string | undefined {
  const raw = text(value)
  if (raw === undefined || !Number.isFinite(Date.parse(raw))) return undefined
  return raw
}

function bucketOf(raw: unknown): AgentUsageBucket | undefined {
  const row = record(raw)
  if (row === undefined) return undefined
  const id = text(row.id)
  if (id === undefined || !BUCKET_ID.test(id)) return undefined
  const disabled = row.disabled === true
  const fraction = finite(row.remaining_fraction) && row.remaining_fraction >= 0 && row.remaining_fraction <= 1
    ? row.remaining_fraction
    : undefined
  const amount = finite(row.remaining_amount) && row.remaining_amount >= 0
    ? row.remaining_amount
    : undefined
  if (!disabled && fraction === undefined && amount === undefined) return undefined
  const reset = resetTime(row.reset_time)
  return {
    id,
    name: text(row.name) ?? id,
    window: text(row.window) ?? '',
    ...(fraction === undefined ? {} : { remainingFraction: fraction }),
    ...(amount === undefined ? {} : { remainingAmount: amount }),
    ...(reset === undefined ? {} : { resetTime: reset }),
    ...(disabled ? { disabled: true } : {}),
  }
}

/**
 * Parse the documented `command.data.groups[].buckets[]` shape. Identity fields
 * (email, account ids, tokens, cookies) are never read or returned.
 */
export function parseAgyUsageOutput(stdout: string): AgentUsageGroup[] | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return undefined
  }
  const root = record(parsed)
  if (root === undefined) return undefined
  if (root.num_turns !== undefined && root.num_turns !== 0) return undefined
  const usage = record(root.usage)
  if (usage !== undefined) {
    for (const key of ['input_tokens', 'output_tokens', 'thinking_tokens', 'cache_read_tokens', 'total_tokens']) {
      const value = usage[key]
      if (value !== undefined && value !== 0) return undefined
    }
  }
  const command = record(root.command)
  const data = record(command?.data)
  const rawGroups = data?.groups
  if (!Array.isArray(rawGroups)) return undefined
  const groups: AgentUsageGroup[] = []
  for (const rawGroup of rawGroups) {
    const group = record(rawGroup)
    if (group === undefined || !Array.isArray(group.buckets)) continue
    const buckets = group.buckets.map(bucketOf).filter((bucket): bucket is AgentUsageBucket => bucket !== undefined)
    if (buckets.length === 0) continue
    const name = text(group.name)
    if (name === undefined) continue
    const description = text(group.description)
    groups.push({ name, ...(description === undefined ? {} : { description }), buckets })
  }
  return groups.length > 0 ? groups : undefined
}
