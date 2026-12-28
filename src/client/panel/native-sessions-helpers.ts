/**
 * Pure presentation, triage, sorting, age-filtering, and selection helpers
 * for the 「会话管理」 panel.
 *
 * Kept free of React so formatting, path comparison, bucketing, sorting, and
 * bulk selection math stay easy to read and directly unit-testable.
 */
import type { NativeSessionItemView } from '../../protocol.ts'

export type NativeSessionFilter = 'all' | 'deletable' | 'orphan' | 'archived' | 'blocked'
export type NativeSessionSort = 'newest' | 'oldest' | 'title' | 'largest'
export type NativeSessionAgeFilter = 'all' | '7d' | '30d'

const DAY_MS = 86_400_000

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

export { formatNoticeSessionName, formatStorageBytes, shortSessionId } from '../store/session-admin.ts'

/** Whether a row is blocked solely by archived DSH conversations (eligible for explicit unlink-and-delete). */
export function isArchivedDelete(item: NativeSessionItemView, canDelete: boolean): boolean {
  return canDelete && !item.deletable && item.deleteBlockReason === 'owner_archived'
}

/** Whether a row is a confirmed orphan leftover (DSH conversation gone, directly deletable). */
export function isOrphanSession(item: NativeSessionItemView, canDelete: boolean): boolean {
  return canDelete && item.deletable && item.owner?.hostSession === 'absent'
}

/** Whether a row can be checked for batch deletion (deletable or archived unlink-and-delete). */
export function isRowSelectable(item: NativeSessionItemView, canDelete: boolean): boolean {
  if (!canDelete) return false
  return item.deletable || item.deleteBlockReason === 'owner_archived'
}

/** Classify one row into its primary triage bucket (respecting agent-level `canDelete`). */
export function sessionFilterBucket(
  item: NativeSessionItemView,
  canDelete: boolean = true,
): 'deletable' | 'archived' | 'blocked' {
  if (!canDelete) return 'blocked'
  if (item.deletable) return 'deletable'
  if (item.deleteBlockReason === 'owner_archived') return 'archived'
  return 'blocked'
}

export interface NativeSessionFilterCounts {
  all: number
  deletable: number
  orphan: number
  archived: number
  blocked: number
}

export function countSessionBuckets(
  items: readonly NativeSessionItemView[],
  canDelete: boolean = true,
): NativeSessionFilterCounts {
  let deletable = 0
  let orphan = 0
  let archived = 0
  let blocked = 0
  for (const item of items) {
    const bucket = sessionFilterBucket(item, canDelete)
    if (bucket === 'deletable') {
      deletable += 1
      if (item.owner?.hostSession === 'absent') orphan += 1
    } else if (bucket === 'archived') {
      archived += 1
    } else {
      blocked += 1
    }
  }
  return { all: items.length, deletable, orphan, archived, blocked }
}

function updatedAtMs(item: NativeSessionItemView): number | undefined {
  if (item.updatedAt === undefined) return undefined
  const ms = new Date(item.updatedAt).getTime()
  return Number.isNaN(ms) ? undefined : ms
}

/** Check whether one row matches the age filter (`7d` = older than 7 days, `30d` = older than 30 days). */
export function matchesAgeFilter(
  item: NativeSessionItemView,
  ageFilter: NativeSessionAgeFilter,
  nowMs: number = Date.now(),
): boolean {
  if (ageFilter === 'all') return true
  const ms = updatedAtMs(item)
  if (ms === undefined) return false
  const cutoff = ageFilter === '7d' ? 7 * DAY_MS : 30 * DAY_MS
  return nowMs - ms >= cutoff
}

/** Filter listed rows by triage bucket, age threshold, and case-insensitive title/id/cwd/preview/linked-title search. */
export function filterNativeSessions(
  items: readonly NativeSessionItemView[],
  filter: NativeSessionFilter,
  query: string,
  canDelete: boolean = true,
  ageFilter: NativeSessionAgeFilter = 'all',
  nowMs: number = Date.now(),
): NativeSessionItemView[] {
  const needle = query.trim().toLowerCase()
  return items.filter(item => {
    if (filter === 'orphan') {
      if (!isOrphanSession(item, canDelete)) return false
    } else if (filter !== 'all' && sessionFilterBucket(item, canDelete) !== filter) {
      return false
    }
    if (!matchesAgeFilter(item, ageFilter, nowMs)) return false
    if (needle === '') return true
    if ((item.title ?? '').toLowerCase().includes(needle)) return true
    if (item.sessionId.toLowerCase().includes(needle)) return true
    if (normalizeDisplayPath(item.cwd).toLowerCase().includes(needle)) return true
    if ((item.preview ?? '').toLowerCase().includes(needle)) return true
    if (item.owner?.linkedDshSessions?.some(link =>
      link.dshSessionId.toLowerCase().includes(needle) || (link.title ?? '').toLowerCase().includes(needle)
    ) === true) return true
    return false
  })
}

/** Sort a filtered slice without mutating the input array. */
export function sortNativeSessions(
  items: readonly NativeSessionItemView[],
  sort: NativeSessionSort,
): NativeSessionItemView[] {
  if (items.length <= 1) return [...items]
  return [...items].sort((a, b) => {
    if (sort === 'title') {
      const ta = (a.title ?? a.sessionId).toLowerCase()
      const tb = (b.title ?? b.sessionId).toLowerCase()
      return ta.localeCompare(tb) || a.sessionId.localeCompare(b.sessionId)
    }
    if (sort === 'largest') {
      const sa = a.sizeBytes ?? -1
      const sb = b.sizeBytes ?? -1
      if (sb !== sa) return sb - sa
    }
    const ma = updatedAtMs(a)
    const mb = updatedAtMs(b)
    if (ma === undefined && mb === undefined) return a.sessionId.localeCompare(b.sessionId)
    if (ma === undefined) return 1
    if (mb === undefined) return -1
    const diff = sort === 'oldest' ? ma - mb : mb - ma
    return diff !== 0 ? diff : a.sessionId.localeCompare(b.sessionId)
  })
}

/** Sum known `sizeBytes` across rows (returns `undefined` when no row reports size). */
export function totalKnownSizeBytes(items: readonly NativeSessionItemView[]): number | undefined {
  let total = 0
  let any = false
  for (const item of items) {
    if (item.sizeBytes !== undefined && item.sizeBytes >= 0) {
      total += item.sizeBytes
      any = true
    }
  }
  return any ? total : undefined
}

/** Summarize a selected id set against the loaded items (splits deletable vs archived + estimated size). */
export interface SelectionBreakdown {
  ids: string[]
  total: number
  deletableCount: number
  archivedCount: number
  knownSizeBytes: number
}

export function summarizeSelection(
  items: readonly NativeSessionItemView[],
  selectedIds: ReadonlySet<string>,
  canDelete: boolean,
): SelectionBreakdown {
  const ids: string[] = []
  let deletableCount = 0
  let archivedCount = 0
  let knownSizeBytes = 0
  for (const item of items) {
    if (!selectedIds.has(item.sessionId) || !isRowSelectable(item, canDelete)) continue
    ids.push(item.sessionId)
    if (isArchivedDelete(item, canDelete)) archivedCount += 1
    else deletableCount += 1
    if (item.sizeBytes !== undefined && item.sizeBytes > 0) knownSizeBytes += item.sizeBytes
  }
  return { ids, total: ids.length, deletableCount, archivedCount, knownSizeBytes }
}

/** Compute a Shift-click contiguous range of selectable ids inside the visible ordered list. */
export function selectableRangeIds(
  visibleItems: readonly NativeSessionItemView[],
  anchorId: string,
  targetId: string,
  canDelete: boolean,
): string[] {
  const from = visibleItems.findIndex(item => item.sessionId === anchorId)
  const to = visibleItems.findIndex(item => item.sessionId === targetId)
  if (from === -1 || to === -1) return [targetId]
  const start = Math.min(from, to)
  const end = Math.max(from, to)
  const out: string[] = []
  for (let index = start; index <= end; index += 1) {
    const item = visibleItems[index]!
    if (isRowSelectable(item, canDelete)) out.push(item.sessionId)
  }
  return out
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
  const dayDiff = Math.round((startOfToday - startOfTarget) / DAY_MS)
  if (dayDiff === 0) return label(`今天 ${hhmm}`, `Today ${hhmm}`)
  if (dayDiff === 1) return label(`昨天 ${hhmm}`, `Yesterday ${hhmm}`)
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hhmm}`
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hhmm}`
}
