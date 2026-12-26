/**
 * Pure presentation and triage helpers for the 「会话管理」 panel.
 *
 * Kept free of React so formatting, path comparison, and status bucketing stay
 * easy to read and directly unit-testable.
 */
import type { NativeSessionItemView } from '../../protocol.ts'

export type NativeSessionFilter = 'all' | 'deletable' | 'archived' | 'blocked'

/** Normalize path separators (and trailing slash, except root) for display comparison. */
export function normalizeDisplayPath(raw: string): string {
  const slashed = raw.replace(/\\/g, '/')
  if (/^\/+$/.test(slashed)) return '/'
  if (slashed.length > 1 && slashed.endsWith('/')) {
    // Keep Windows drive root like `C:/` intact.
    if (/^[a-zA-Z]:\/$/.test(slashed)) return slashed
    return slashed.replace(/\/+$/, '')
  }
  return slashed
}

/** Whether two cwd strings refer to the same directory ignoring slash style. */
export function sameSessionCwd(a: string, b: string): boolean {
  if (a === '' || b === '') return false
  const na = normalizeDisplayPath(a)
  const nb = normalizeDisplayPath(b)
  return na === nb || na.toLowerCase() === nb.toLowerCase()
}

/** Compact session id for row metadata (short ids stay intact; UUIDs shorten to 8 chars). */
export function shortSessionId(sessionId: string): string {
  return sessionId.length <= 12 ? sessionId : `${sessionId.slice(0, 8)}…`
}

/** Classify one row into the toolbar's triage buckets (respecting agent-level `canDelete`). */
export function sessionFilterBucket(
  item: NativeSessionItemView,
  canDelete: boolean = true,
): Exclude<NativeSessionFilter, 'all'> {
  if (!canDelete) return 'blocked'
  if (item.deletable) return 'deletable'
  if (item.deleteBlockReason === 'owner_archived') return 'archived'
  return 'blocked'
}

export interface NativeSessionFilterCounts {
  all: number
  deletable: number
  archived: number
  blocked: number
}

export function countSessionBuckets(
  items: readonly NativeSessionItemView[],
  canDelete: boolean = true,
): NativeSessionFilterCounts {
  let deletable = 0
  let archived = 0
  let blocked = 0
  for (const item of items) {
    const bucket = sessionFilterBucket(item, canDelete)
    if (bucket === 'deletable') deletable += 1
    else if (bucket === 'archived') archived += 1
    else blocked += 1
  }
  return { all: items.length, deletable, archived, blocked }
}

/** Filter listed rows by triage bucket and case-insensitive title/id substring. */
export function filterNativeSessions(
  items: readonly NativeSessionItemView[],
  filter: NativeSessionFilter,
  query: string,
  canDelete: boolean = true,
): NativeSessionItemView[] {
  const needle = query.trim().toLowerCase()
  return items.filter(item => {
    if (filter !== 'all' && sessionFilterBucket(item, canDelete) !== filter) return false
    if (needle === '') return true
    return (item.title ?? '').toLowerCase().includes(needle)
      || item.sessionId.toLowerCase().includes(needle)
  })
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * Format an ISO timestamp as a human-friendly local time string.
 * Unparseable strings are returned verbatim so nothing is silently hidden.
 */
export function formatSessionUpdatedAt(
  raw: string,
  label: (zh: string, en: string) => string,
  nowMs: number = Date.now(),
): string {
  const date = new Date(raw)
  const timeMs = date.getTime()
  if (Number.isNaN(timeMs)) return raw
  const diffMs = nowMs - timeMs
  const hhmm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  if (diffMs >= 0 && diffMs < 60_000) return label('刚刚', 'Just now')
  if (diffMs >= 0 && diffMs < 3_600_000) {
    const mins = Math.max(1, Math.floor(diffMs / 60_000))
    return label(`${mins} 分钟前`, `${mins}m ago`)
  }
  const now = new Date(nowMs)
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const dayDiff = Math.round((startOfToday - startOfTarget) / 86_400_000)
  if (dayDiff === 0) return label(`今天 ${hhmm}`, `Today ${hhmm}`)
  if (dayDiff === 1) return label(`昨天 ${hhmm}`, `Yesterday ${hhmm}`)
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hhmm}`
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hhmm}`
}
