/**
 * The ACP conversation's SELF-DRAWN subagent trigger and read-only list.
 *
 * WHY IT EXISTS: the host's `subagent-catalog` header trigger derives every
 * row's activity from its own status map and hard-codes "not external -> maybe
 * completed", so an external worker (`acp:<toolCallId>`) can never read as
 * success / failure / cancelled — only a grey dot either way. The plugin owns
 * the real lifecycle (`SubagentRecord`, six states) but the host will not draw
 * it. So in ACP conversations this module replaces the host's trigger with its
 * own: the same header cell (`conversation.session.header.actions`, list id
 * `subagent-catalog`, claimed by `createSubagentCatalogClaim` in
 * `subagent-activity.tsx`), a trigger that separates "how many were ever
 * dispatched" from "how many run right now", and a list whose badge, elapsed
 * clock and counters come from the plugin records.
 *
 * THE LIST SKELETON IS STILL THE HOST'S. `projectionsBySession[sessionId]
 * .values.subagentCatalog` is the durable catalog (host session log), so the
 * rows that predate this plugin's records — and the ones whose records were
 * capped away — still appear. The join is newest-dispatch-first, one row per
 * `childId`: a catalog row with no record reads `unknown` (never succeeded),
 * and a record whose catalog row has not been appended yet still appears
 * (marked "catalog pending") because the plugin already knows the dispatch.
 *
 * FAIL-OPEN IS THE ONLY ALLOWED FAILURE MODE. Two DIFFERENT component types
 * carry the two branches ({@link OwnSubagentCatalog} vs the host component),
 * never a conditional hook inside one component: the slot's error boundary
 * would abdicate a whole entry whose hook count flips between renders. On any
 * host shape this bundle cannot serve (no `useSessions` hook, a projection
 * value that is not an array, a row this panel cannot serve, a native child
 * that needs host navigation) the host component is rendered with its original
 * props and the reason goes to the claim's diagnostic line.
 *
 * READ-ONLY. Rows open a read-only detail overlay (`SubagentDetailDialog` in
 * `subagent-detail.tsx`, a global `shell.overlay` entry); neither the list nor
 * the detail offers cancel / retry / spawn / stop or any other fake control.
 */

import { createElement, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentType } from 'react'
import { createPortal } from 'react-dom'
// Type-only: pulls the conversation SlotMap merge into this program.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { ensureAcpStyle, openSubagentDetail, useUi } from './acp-ui.tsx'
import {
  formatSubagentDuration, isActiveSubagent, subagentElapsedMs, subagentFreshness, subagentLastActivityLabel,
  subagentRowsFor, subagentRunningCount, subagentStatusLabel, subagentStatusTone, subagentTitle, subagentTriggerLabel,
  SUBAGENT_TICK_MS,
} from './acp-view.tsx'
import type { Translate } from './acp-view.tsx'
import { AGENT_ID_PATTERN } from './agent-id.ts'
import type { AcpStore } from './store.ts'
import type { SubagentRecord, SubagentStatus } from '../protocol.ts'

/** Viewport margin the host's own catalog menu keeps (used for the same geometry). */
const MENU_VIEWPORT_MARGIN = 16
/** Widest the dropdown grows; the same cap the host's catalog popover uses. */
const MENU_MAX_WIDTH = 336

// ---- Hand-copied from src/impl/delegate-label.ts (displayDelegateLabel) ----
// The browser half must not pull host-plane modules into the bundle, so the
// carrier-strip is duplicated here (an equivalence test pins it to the host);
// the agent-id charset rides the SHARED ./agent-id.ts copy (tests/agent-id.spec.ts).
// A label's `⟦m=…&e=…&o=…⟧` carrier carries explicit model/effort/mode picks; the
// title strips it. Display fails open: a malformed/absent carrier passes through.
const DELEGATE_CARRIER_OPEN = '⟦'
const DELEGATE_CARRIER_CLOSE = '⟧'
/** Strict carrier parse: only a fully legal prefix yields an agent id. */
function parseDelegateCarrierPrefix(prefix: string): { agentId: string } | undefined {
  const open = prefix.indexOf(DELEGATE_CARRIER_OPEN)
  if (open <= 0 || prefix.indexOf(DELEGATE_CARRIER_OPEN, open + 1) !== -1) return undefined
  if (prefix[open - 1] !== ' ') return undefined
  if (!prefix.endsWith(DELEGATE_CARRIER_CLOSE) || prefix.indexOf(DELEGATE_CARRIER_CLOSE) !== prefix.length - 1) return undefined
  const agentId = prefix.slice(0, open - 1)
  if (!AGENT_ID_PATTERN.test(agentId)) return undefined
  const payload = prefix.slice(open + 1, prefix.length - 1)
  if (payload === '') return undefined
  let lastKey = -1
  for (const segment of payload.split('&')) {
    if (segment.length < 3 || segment[1] !== '=') return undefined
    const key = segment[0] === 'm' ? 0 : segment[0] === 'e' ? 1 : segment[0] === 'o' ? 2 : -1
    if (key === -1 || key <= lastKey) return undefined
    lastKey = key
    const encoded = segment.slice(2)
    let decoded: string
    try { decoded = decodeURIComponent(encoded) } catch { return undefined }
    if (encodeURIComponent(decoded) !== encoded) return undefined
  }
  return { agentId }
}
/** The label as the panel shows it: a strictly legal carrier is stripped. */
export function displayDelegateLabel(label: string): string {
  const separator = label.indexOf(': ')
  if (separator <= 0) return label
  const prefix = label.slice(0, separator)
  if (!prefix.includes(DELEGATE_CARRIER_OPEN)) return label
  const parsed = parseDelegateCarrierPrefix(prefix)
  if (parsed === undefined) return label
  return `${parsed.agentId}: ${label.slice(separator + 2)}`
}

/** The host's `useSessions` selector hook, narrowed to what this panel calls. */
type SessionsHook = (selector: (state: unknown) => unknown) => unknown

/** Props the occupant hands {@link OwnSubagentCatalog}: the standard kit + injected face + our additions. */
export interface OwnSubagentCatalogProps extends Record<string, unknown> {
  /** The host's own trigger, rendered verbatim whenever this panel cannot serve. */
  host: ComponentType<Record<string, unknown>>
  /** The injected store (every conversation entry gets it through the claim's inject face). */
  acp: AcpStore
  /** The catalog projection selector hook the host component receives. */
  useSessions?: unknown
  /** The host's running-session status selector hook. */
  useSessionStatus?: unknown
  /** Host navigation callback for native child sessions (`continuable` / `one-shot` / `unknown`). */
  openChild?: unknown
  /** Optional host sidebar navigation callback for native child sessions. */
  openChildAside?: unknown
  /** Optional host catalog preparation / projection refresh callbacks. */
  prepareCatalog?: unknown
  refreshProjection?: unknown
  /** Diagnostics channel (the claim's `onDiag`); one line per fail-open reason change. */
  onDiag?: (line: string) => void
}

/** Valid catalog modes emitted by `@deepseek-ai/dsh-subagent`. */
export type SubagentCatalogMode = 'external' | 'continuable' | 'one-shot' | 'unknown'
export type NativeSubagentMode = 'continuable' | 'one-shot' | 'unknown'

const KNOWN_CATALOG_MODES: ReadonlySet<string> = new Set<SubagentCatalogMode>([
  'external',
  'continuable',
  'one-shot',
  'unknown',
])

/** One catalog row as the host's projection delivers it (the fields this panel reads). */
export interface SubagentProjectionRow {
  /** Catalog id (`acp:<toolCallId>` for external, child `SessionId` for native). */
  id: string
  /** Host catalog mode; omitted defaults to `'external'` in unit helpers. */
  mode?: SubagentCatalogMode
  /** Dispatch time carried through the host's view (`childCreatedAt` in the log). */
  createdAt?: number
  /** The host's own label for the row. */
  label?: string
  /** Unique sibling name (e.g. `agent-1`), present on v3 catalog rows. */
  name?: string
}

/** Minimal slice of host `SessionSummary` used for native child status and timing. */
export interface HostSubagentTiming {
  settledMs: number
  active?: { since: number; through: number }
  lastTurnCompleted?: boolean
}

export interface HostSessionSummary {
  title?: string
  running?: boolean
  origin?: string
  projectionValues?: { subagentTiming?: HostSubagentTiming }
}

export interface HostSessionStatus {
  running?: boolean
}

/** A projection read: the rows, or the reason this bundle must render the host component. */
export type SubagentProjectionRead =
  | { ok: true; rows: SubagentProjectionRow[] }
  | { ok: false; reason: string }

/**
 * Validate the host's `subagentCatalog` view value.
 *
 * Accepts both external rows (`mode: 'external'`) and native child-session rows
 * (`mode: 'continuable' | 'one-shot' | 'unknown'`) so a mixed NTR conversation
 * using both `dsh-acp-subagents` and internal subagents can show every child
 * in one unified list. Unrecognized shapes still fail open to the host component.
 */
export function readSubagentCatalogProjection(value: unknown): SubagentProjectionRead {
  if (!Array.isArray(value)) return { ok: false, reason: 'the host catalog projection is not an array' }
  const rows: SubagentProjectionRow[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    if (raw === null || typeof raw !== 'object') {
      return { ok: false, reason: 'a catalog row is not an object' }
    }
    const row = raw as Record<string, unknown>
    if (typeof row.id !== 'string' || row.id === '') {
      return { ok: false, reason: 'a catalog row has no child id' }
    }
    if (typeof row.mode !== 'string' || !KNOWN_CATALOG_MODES.has(row.mode)) {
      return { ok: false, reason: 'a catalog row has an unrecognized mode' }
    }
    if (row.createdAt !== undefined && typeof row.createdAt !== 'number') {
      return { ok: false, reason: 'a catalog row has an unexpected dispatch time' }
    }
    if (row.label !== undefined && typeof row.label !== 'string') {
      return { ok: false, reason: 'a catalog row has an unexpected label' }
    }
    if (row.name !== undefined && typeof row.name !== 'string') {
      return { ok: false, reason: 'a catalog row has an unexpected name' }
    }
    // The catalog is append-only and unique per id; a duplicate is a host bug,
    // and drawing the same worker twice is worse than keeping the first.
    if (seen.has(row.id)) continue
    seen.add(row.id)
    rows.push({
      id: row.id,
      mode: row.mode as SubagentCatalogMode,
      ...(row.createdAt === undefined ? {} : { createdAt: row.createdAt }),
      ...(row.label === undefined ? {} : { label: row.label }),
      ...(row.name === undefined ? {} : { name: row.name }),
    })
  }
  return { ok: true, rows }
}

/** One row of the self-drawn list: either an external ACP worker or a native child session. */
export interface SubagentPanelRow {
  childId: string
  /** `'external'` opens the read-only detail dialog; `'native'` navigates via `openChild`. */
  rowKind: 'external' | 'native'
  /** Present when `rowKind === 'native'`: passed through to `openChild` / `openChildAside`. */
  nativeMode?: NativeSubagentMode
  /** `type · label`, falling back to the label, then the child id. */
  title: string
  status: SubagentStatus
  /** Custom badge label/tone for idle native rows (undefined uses `subagentStatusLabel/Tone`). */
  nativeIdleLabel?: 'idle' | 'incomplete'
  startedAt: number
  /** Terminal stamp, when the plugin recorded one. */
  endedAt?: number
  /** Native child timing projection from the host, when available. */
  nativeTiming?: HostSubagentTiming
  /** Last worker activity; absent for catalog-only / native rows. */
  lastActivityAt?: number
  /** Tool-call counter for external workers (omitted for native child sessions). */
  toolCalls?: number
  /** The plugin knows this dispatch but the host catalog has not appended it yet. */
  pendingCatalog: boolean
}

function nativeRowTitle(entry: SubagentProjectionRow, summary: HostSessionSummary | undefined): string {
  const rawLabel = entry.label !== undefined && entry.label.trim() !== ''
    ? displayDelegateLabel(entry.label)
    : (summary?.title !== undefined && summary.title.trim() !== '' ? summary.title : '')
  const name = entry.name !== undefined && entry.name.trim() !== '' ? entry.name : undefined
  if (name !== undefined && rawLabel !== '') {
    return rawLabel.startsWith(`${name}:`) || rawLabel.startsWith(`${name} `) ? rawLabel : `${name} · ${rawLabel}`
  }
  return rawLabel !== '' ? rawLabel : (name ?? entry.id)
}

function nativeDurationMs(row: SubagentPanelRow, now: number): number | undefined {
  const timing = row.nativeTiming
  if (timing !== undefined) {
    if (timing.active === undefined) return timing.settledMs
    const end = row.status === 'running' ? now : timing.active.through
    return timing.settledMs + Math.max(0, end - timing.active.since)
  }
  if (row.status === 'running' && row.startedAt > 0) return Math.max(0, now - row.startedAt)
  return undefined
}

/**
 * Join the host's catalog rows with this conversation's plugin records (and
 * host summaries/statuses for native child rows). Output is newest dispatch
 * first, one row per `childId`:
 * - external host row + record -> plugin record supplies status / timings / counters;
 * - external host row, no record -> `unknown` (historical);
 * - native host row (`continuable` / `one-shot` / `unknown`) -> host running
 *   status + `subagentTiming`, navigated via `openChild`;
 * - plugin record, no host row -> shown and marked as pending the catalog append.
 */
export function subagentPanelRows(
  projection: readonly SubagentProjectionRow[],
  records: readonly SubagentRecord[],
  host?: {
    summaries?: Readonly<Record<string, HostSessionSummary | undefined>>
    statuses?: ReadonlyMap<string, HostSessionStatus>
  },
): SubagentPanelRow[] {
  const byChild = new Map<string, SubagentRecord>()
  for (const record of records) {
    const prior = byChild.get(record.childId)
    if (prior === undefined || subagentFreshness(record) > subagentFreshness(prior)) {
      byChild.set(record.childId, record)
    }
  }
  const rows: SubagentPanelRow[] = []
  const seen = new Set<string>()
  for (const entry of projection) {
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    const mode = entry.mode ?? 'external'
    if (mode !== 'external') {
      const summary = host?.summaries?.[entry.id]
      const running = (host?.statuses?.get(entry.id)?.running ?? summary?.running) === true
      const timing = summary?.projectionValues?.subagentTiming
      const completed = !running && timing?.lastTurnCompleted === true
      const incomplete = !running && timing?.lastTurnCompleted === false
      const status: SubagentStatus = running ? 'running' : completed ? 'completed' : 'unknown'
      rows.push({
        childId: entry.id,
        rowKind: 'native',
        nativeMode: mode,
        title: nativeRowTitle(entry, summary),
        status,
        ...(!running && !completed ? { nativeIdleLabel: incomplete ? 'incomplete' : 'idle' } : {}),
        startedAt: entry.createdAt ?? 0,
        ...(timing === undefined ? {} : { nativeTiming: timing }),
        pendingCatalog: false,
      })
      continue
    }
    const record = byChild.get(entry.id)
    // The projection label wins when it says something; an empty one falls
    // back to the record's own fallback label. Either way the routing carrier
    // is stripped for display (the picks are not part of the worker's name).
    const label = displayDelegateLabel(entry.label !== undefined && entry.label.trim() !== ''
      ? entry.label
      : record?.label ?? '')
    rows.push({
      childId: entry.id,
      rowKind: 'external',
      title: subagentTitle({ type: record?.type, label, childId: entry.id }),
      status: record?.status ?? 'unknown',
      // The host's dispatch time is the authority (plan §3.1); the record is
      // the fallback for a row whose projection value dropped it.
      startedAt: entry.createdAt ?? record?.startedAt ?? 0,
      ...(record?.endedAt === undefined ? {} : { endedAt: record.endedAt }),
      ...(record === undefined ? {} : { lastActivityAt: record.lastActivityAt }),
      toolCalls: record?.counts.toolCalls ?? 0,
      pendingCatalog: false,
    })
  }
  for (const record of byChild.values()) {
    if (seen.has(record.childId)) continue
    rows.push({
      childId: record.childId,
      rowKind: 'external',
      title: subagentTitle({ type: record.type, label: displayDelegateLabel(record.label), childId: record.childId }),
      status: record.status,
      startedAt: record.startedAt,
      ...(record.endedAt === undefined ? {} : { endedAt: record.endedAt }),
      lastActivityAt: record.lastActivityAt,
      toolCalls: record.counts.toolCalls,
      pendingCatalog: true,
    })
  }
  return rows.sort((a, b) => b.startedAt - a.startedAt)
}

/** Where the dropdown sits, fixed to the viewport so the header cannot clip it. */
export interface SubagentMenuPlacement {
  left: number
  top: number
  width: number
}

/**
 * Place the dropdown under its trigger without crossing a viewport edge.
 * Pure so the geometry is testable; the component feeds it the trigger rect.
 */
export function placeSubagentMenu(
  trigger: { left: number; top?: number; bottom: number },
  viewport: { width: number; height: number },
  menuHeight = 0,
): SubagentMenuPlacement {
  const width = Math.max(0, Math.min(MENU_MAX_WIDTH, viewport.width - MENU_VIEWPORT_MARGIN * 2))
  const left = Math.min(
    Math.max(MENU_VIEWPORT_MARGIN, trigger.left),
    Math.max(MENU_VIEWPORT_MARGIN, viewport.width - width - MENU_VIEWPORT_MARGIN),
  )
  let top = trigger.bottom + 5
  if (menuHeight > 0 && top + menuHeight > viewport.height - MENU_VIEWPORT_MARGIN) {
    const above = (trigger.top ?? trigger.bottom) - menuHeight - 5
    const belowSpace = viewport.height - MENU_VIEWPORT_MARGIN - top
    const aboveSpace = (trigger.top ?? trigger.bottom) - 5 - MENU_VIEWPORT_MARGIN
    top = aboveSpace > belowSpace
      ? Math.max(MENU_VIEWPORT_MARGIN, above)
      : Math.max(MENU_VIEWPORT_MARGIN, viewport.height - menuHeight - MENU_VIEWPORT_MARGIN)
  }
  return { left, top, width }
}

/** Render the host's own trigger with the original props (strip this module's additions). */
function renderHost(props: OwnSubagentCatalogProps) {
  const rest: Record<string, unknown> = { ...props }
  delete rest.host
  delete rest.onDiag
  delete rest.reason
  return createElement(props.host, rest)
}

/**
 * The fail-open branch for a host that hands the entry no `useSessions` hook.
 *
 * Its own component TYPE so the dispatcher above stays hook-free: whether the
 * prop is a function can flip between renders, and only a type change may
 * change the hooks React sees.
 */
function HostFallback(props: OwnSubagentCatalogProps & { reason: string }) {
  const { reason, onDiag } = props
  useEffect(() => {
    onDiag?.(`subagent catalog: ${reason}`)
  }, [onDiag, reason])
  return renderHost(props)
}

/**
 * One read-only row: six-state badge, name, elapsed time, last activity, tool
 * calls. The row is a BUTTON so the detail overlay is reachable by mouse and
 * by keyboard (Enter / Space) alike; opening the detail is the row's ONLY
 * gesture (no cancel / retry / spawn — the panel is read-only, AGENTS/ui.md §5).
 */
type SessionStatusHook = (selector: (value: unknown) => unknown) => unknown
type NativeNavigateFn = (address: { parentSessionId: string; childSessionId: string; mode: NativeSubagentMode }) => void

function SubagentPanelRowView(
  { row, now, t, onOpenExternal, onOpenNative, onOpenNativeAside }: {
    row: SubagentPanelRow
    now: number
    t: Translate
    onOpenExternal: (childId: string) => void
    onOpenNative?: (childId: string, mode: NativeSubagentMode) => void
    onOpenNativeAside?: (childId: string, mode: NativeSubagentMode) => void
  },
) {
  const native = row.rowKind === 'native'
  const nativeMs = native ? nativeDurationMs(row, now) : undefined
  const duration = native
    ? (nativeMs === undefined ? undefined : formatSubagentDuration(nativeMs))
    : formatSubagentDuration(subagentElapsedMs(row, now))
  const activity = subagentLastActivityLabel(row.lastActivityAt, now, t)
  const tools = row.toolCalls !== undefined ? t(`${row.toolCalls} 次工具调用`, `${row.toolCalls} tool calls`) : undefined
  const pending = row.pendingCatalog ? t('目录待同步', 'catalog pending') : undefined
  const badgeTone = row.nativeIdleLabel !== undefined
    ? (row.nativeIdleLabel === 'incomplete' ? 'muted' : 'idle')
    : subagentStatusTone(row.status)
  const badgeText = row.nativeIdleLabel === 'incomplete'
    ? t('未完成', 'incomplete')
    : row.nativeIdleLabel === 'idle'
      ? t('未在运行', 'idle')
      : subagentStatusLabel(row.status, t)
  const modeTag = native
    ? (row.nativeMode === 'continuable'
      ? t('可续聊子会话', 'continuable')
      : row.nativeMode === 'one-shot'
        ? t('单次子会话', 'one-shot')
        : t('子会话', 'subagent session'))
    : undefined
  const openLabel = native
    ? t(`打开 ${row.title}`, `Open ${row.title}`)
    : t(`查看 ${row.title} 的详情`, `Open details for ${row.title}`)
  const handlePrimary = (): void => {
    if (native && row.nativeMode !== undefined) onOpenNative?.(row.childId, row.nativeMode)
    else onOpenExternal(row.childId)
  }
  return (
    <div className="ntr-acp-subagent-row" role="listitem" data-status={row.status} data-kind={row.rowKind} title={row.childId}>
      <div className="ntr-acp-subagent-row-wrap">
        <button
          type="button"
          className="ntr-acp-subagent-row-button"
          aria-label={openLabel}
          onClick={handlePrimary}
        >
          <span className="ntr-acp-subagent-row-main">
            <span className={`ntr-acp-badge is-${badgeTone}`}>
              {badgeText}
            </span>
            <span className="ntr-acp-subagent-name">{row.title}</span>
          </span>
          <span className="ntr-acp-subagent-row-meta">
            {duration !== undefined && <span>{duration}</span>}
            {!native && row.status === 'unknown' && <span>{duration !== undefined ? '· ' : ''}{t('历史记录，状态未知', 'historical record, state unknown')}</span>}
            {modeTag !== undefined && <span>{duration !== undefined ? '· ' : ''}{modeTag}</span>}
            {activity !== undefined && <span>· {activity}</span>}
            {tools !== undefined && <span>· {tools}</span>}
            {pending !== undefined && <span>· {pending}</span>}
          </span>
        </button>
        {native && row.nativeMode !== undefined && onOpenNativeAside !== undefined && (
          <button
            type="button"
            className="ntr-acp-subagent-row-aside"
            title={t('在右侧打开', 'Open in sidebar')}
            aria-label={t(`在右侧打开 ${row.title}`, `Open ${row.title} in sidebar`)}
            onClick={(event) => {
              event.stopPropagation()
              onOpenNativeAside(row.childId, row.nativeMode!)
            }}
          >
            ▸
          </button>
        )}
      </div>
    </div>
  )
}

interface OwnCatalogResolvedProps extends OwnSubagentCatalogProps {
  projections: unknown
  summaries: Readonly<Record<string, HostSessionSummary | undefined>> | undefined
  statuses: ReadonlyMap<string, HostSessionStatus> | undefined
  hasStatusHook: boolean
}

function OwnCatalogView(props: OwnCatalogResolvedProps) {
  const { projections, summaries, statuses, hasStatusHook } = props
  const ui = useUi(props.acp)
  const t: Translate = (zh, en) => props.acp.label(zh, en)
  const sessionId = String(props.sessionId ?? '')

  const snapshot = (projections as Record<string, unknown> | undefined)?.[sessionId] as
    | { values?: { subagentCatalog?: unknown } }
    | undefined
  let read = sessionId === ''
    ? { ok: false as const, reason: 'the host handed the entry no session id' }
    : readSubagentCatalogProjection(snapshot?.values?.subagentCatalog)
  if (read.ok && read.rows.some(row => (row.mode ?? 'external') !== 'external')) {
    if (typeof props.openChild !== 'function') {
      read = { ok: false, reason: 'the catalog holds a native child without openChild navigation' }
    } else if (!hasStatusHook) {
      read = { ok: false, reason: 'the catalog holds a native child without useSessionStatus' }
    }
  }
  const records = subagentRowsFor(Object.values(ui.subagents), sessionId)
  const rows = read.ok ? subagentPanelRows(read.rows, records, { summaries, statuses }) : []
  const reason = read.ok ? undefined : read.reason
  // Whether this panel has anything of its own to draw: a fail-open branch and
  // an empty list both render the host component / nothing. The menu must not
  // stay open across that change — its capture-phase Escape listener would
  // outlive the visible menu and keep swallowing the page's Escape.
  const isChildSession = summaries?.[sessionId]?.origin === 'subagent'
  const served = !isChildSession && reason === undefined && rows.length > 0

  // Tick the clocks once a second while something needs a moving label: an
  // in-flight row's elapsed clock (a silent running worker sends no record
  // frame), or the open menu's relative "last activity" line. The open menu
  // matters even after the last worker finished: a menu opened long after the
  // mount must measure from the open, not from the mount, or every row shows
  // mount-time ages and a row newer than the last tick reads "0s" forever.
  // An all-terminal list with the menu shut schedules no timer at all.
  const ticking = rows.some(row => isActiveSubagent(row.status))
  const [now, setNow] = useState(() => Date.now())
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!ticking && !open) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, SUBAGENT_TICK_MS)
    return () => { clearInterval(timer) }
  }, [ticking, open])
  useEffect(() => {
    if (served) return
    setOpen(false)
  }, [served])

  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [placement, setPlacement] = useState<SubagentMenuPlacement | undefined>(undefined)
  // Fixed coordinates measured from the trigger. The menu is PORTALED to
  // `document.body` (the host's own dropdown does the same): since DSH
  // 0.2.2-rc.1 the header's title row establishes layout containment
  // (`container-type: inline-size`), which re-anchors a fixed descendant to
  // the row, and the title cluster's `mask-image` + `overflow: clip` then
  // erases it — the menu painted as a fully transparent rectangle.
  useLayoutEffect(() => {
    if (!open) return
    const place = (): void => {
      const trigger = triggerRef.current
      if (trigger === null) return
      const rect = trigger.getBoundingClientRect()
      const vv = window.visualViewport
      const viewport = {
        width: vv?.width ?? window.innerWidth,
        height: vv?.height ?? window.innerHeight,
      }
      const menu = menuRef.current
      if (menu !== null) {
        menu.style.width = `${String(placeSubagentMenu(rect, viewport).width)}px`
      }
      setPlacement(placeSubagentMenu(rect, viewport, menu?.getBoundingClientRect().height ?? 0))
    }
    place()
    window.addEventListener('resize', place)
    window.visualViewport?.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
    }
  }, [open, rows.length])
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node
        && (rootRef.current?.contains(event.target) === true || menuRef.current?.contains(event.target) === true)) return
      setOpen(false)
    }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [open])

  const onDiag = props.onDiag
  useEffect(() => {
    if (reason !== undefined) onDiag?.(`subagent catalog: ${reason}`)
  }, [reason, onDiag])

  if (isChildSession) return null
  if (reason !== undefined) return renderHost(props)
  if (rows.length === 0) return null
  const running = subagentRunningCount(rows)
  const triggerText = `${t('子智能体', 'subagents')} · ${subagentTriggerLabel(rows.length, running, t)}`
  // Opening the detail closes the dropdown first: its capture-phase Escape
  // listener would otherwise outlive the visible menu (under the overlay) and
  // swallow the first Escape meant for the dialog.
  const openDetail = (childId: string): void => {
    setOpen(false)
    openSubagentDetail(sessionId, childId)
  }
  const openChildFn = typeof props.openChild === 'function' ? props.openChild as NativeNavigateFn : undefined
  const openChildAsideFn = typeof props.openChildAside === 'function' ? props.openChildAside as NativeNavigateFn : undefined
  const openNative = openChildFn === undefined ? undefined : (childId: string, mode: NativeSubagentMode): void => {
    setOpen(false)
    openChildFn({ parentSessionId: sessionId, childSessionId: childId, mode })
  }
  const openNativeAside = openChildAsideFn === undefined ? undefined : (childId: string, mode: NativeSubagentMode): void => {
    setOpen(false)
    openChildAsideFn({ parentSessionId: sessionId, childSessionId: childId, mode })
  }
  const refreshNativeCatalog = (): void => {
    if (typeof props.prepareCatalog === 'function') {
      void Promise.resolve((props.prepareCatalog as (id: string) => unknown)(sessionId)).catch(() => {})
    } else if (typeof props.refreshProjection === 'function') {
      (props.refreshProjection as (id: string) => void)(sessionId)
    }
  }
  return (
    <div className="ntr-acp-subagent-panel" data-dsh-adapt="off" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`ntr-acp-subagent-trigger${running > 0 ? ' is-running' : ''}`}
        aria-expanded={open}
        title={triggerText}
        onClick={() => {
          const next = !open
          setOpen(next)
          if (next) refreshNativeCatalog()
        }}
      >
        <span className="ntr-acp-subagent-dot" aria-hidden />
        <span className="ntr-acp-subagent-count">{triggerText}</span>
        <span className="ntr-acp-subagent-chevron" aria-hidden>{open ? '▴' : '▾'}</span>
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          className="ntr-acp-subagent-menu"
          role="list"
          aria-label={t('子智能体列表', 'subagent list')}
          style={placement === undefined ? undefined : {
            left: placement.left,
            top: placement.top,
            width: placement.width,
          }}
        >
          {rows.map(row => (
            <SubagentPanelRowView
              key={row.childId}
              row={row}
              now={now}
              t={t}
              onOpenExternal={openDetail}
              onOpenNative={openNative}
              onOpenNativeAside={openNativeAside}
            />
          ))}
        </div>,
        document.body,
      )}
    </div>
  )
}

function OwnCatalogWithStatus(props: OwnSubagentCatalogProps) {
  const useSessions = props.useSessions as SessionsHook
  const useSessionStatus = props.useSessionStatus as SessionStatusHook
  const projections = useSessions(state => (state as { projectionsBySession?: unknown } | null | undefined)?.projectionsBySession)
  const summaries = useSessions(state => (state as { byId?: Record<string, HostSessionSummary | undefined> } | null | undefined)?.byId) as
    | Readonly<Record<string, HostSessionSummary | undefined>>
    | undefined
  const statuses = useSessionStatus(value => value) as ReadonlyMap<string, HostSessionStatus> | undefined
  return (
    <OwnCatalogView
      {...props}
      projections={projections}
      summaries={summaries}
      statuses={statuses}
      hasStatusHook
    />
  )
}

function OwnCatalogProjectionOnly(props: OwnSubagentCatalogProps) {
  const useSessions = props.useSessions as SessionsHook
  const projections = useSessions(state => (state as { projectionsBySession?: unknown } | null | undefined)?.projectionsBySession)
  const summaries = useSessions(state => (state as { byId?: Record<string, HostSessionSummary | undefined> } | null | undefined)?.byId) as
    | Readonly<Record<string, HostSessionSummary | undefined>>
    | undefined
  return (
    <OwnCatalogView
      {...props}
      projections={projections}
      summaries={summaries}
      statuses={undefined}
      hasStatusHook={false}
    />
  )
}

/**
 * Zero-hook dispatcher between the panel and the host component.
 *
 * The branches are DIFFERENT component types: `useSessions` and `useSessionStatus`
 * may vary across hosts / tests, so calling them conditionally inside one component
 * would flip its hook count and the slot's error boundary would retire the entry.
 */
export function OwnSubagentCatalog(props: OwnSubagentCatalogProps) {
  ensureAcpStyle()
  // Last line of defence only: the claim refuses to install without a real
  // host component, so this cannot be reached through the gate.
  if (typeof props.host !== 'function') return null
  if (typeof props.useSessions !== 'function') {
    return createElement(HostFallback, {
      ...props,
      reason: 'the host entry has no useSessions hook',
    })
  }
  if (typeof props.useSessionStatus === 'function') {
    return createElement(OwnCatalogWithStatus, props)
  }
  return createElement(OwnCatalogProjectionOnly, props)
}
