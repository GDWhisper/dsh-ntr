/**
 * The plugin's own Session panel activity for its detached-worker records (DSH 0.3.0+).
 *
 * WHY IT EXISTS. DSH 0.3.0 removed the header's `subagent-catalog` entry and
 * lists subagents through the Session panel's `sessionPanelActivities` service
 * instead. The host's own `subagents` activity draws an `external` row — every
 * detached ACP worker this plugin reports — as a static `inactive` item: no
 * lifecycle, no timing, no click. The plugin owns the real six-state lifecycle
 * (`SubagentRecord`), so it reports that as an activity of its own.
 *
 * A SECOND SECTION, NOT A TAKEOVER. `register` throws on a duplicate id and an
 * activity only ever lists its own items, so the host's `subagents` section
 * keeps its grey rows and this one sits right below it with the live ones. The
 * host's rows stay exactly as the host drew them.
 *
 * DUAL-TRACK. Registration goes through `ctx.inject`, so a host without the
 * service (0.2.2) never runs the body: the header claim in
 * `subagent-activity.tsx` stays the only entry there. Nothing reads a version.
 *
 * READ-ONLY. A row opens the same read-only detail overlay the header list
 * opens (`openSubagentDetail`); no item carries `onStop`.
 *
 * NOTHING HERE MAY THROW INTO THE HOST. The host calls `observe` and
 * `getSnapshot` from inside its own Session panel effect, where a throw takes
 * the panel down for every held session — so an unreadable record is skipped
 * and a failed rebuild keeps the last good list.
 *
 * THE HOST CONTRACT IS COPIED STRUCTURALLY — `SessionPanelActivity` /
 * `SessionPanelActivityItem` in `packages/client/ui-session-panel/src/client/activities.ts`
 * at `dsh-v0.3.0-rc.1` — like every other optional host face the browser half
 * reads: no host runtime value, no dependency on a package this bundle does
 * not ship. Only the fields this activity fills are declared.
 */

import { isActiveSubagent, subagentRowsFor, subagentStatusLabel, subagentTitle } from './acp-view.tsx'
import type { Translate } from './acp-view.tsx'
import { openSubagentDetail } from './acp-ui.tsx'
import { displayDelegateLabel } from './subagent-panel.tsx'
import type { AcpStore } from './store.ts'
import type { SubagentRecord, SubagentStatus } from '../protocol.ts'

// ---- The host contract (structural copy) ----

/** Where the host's panel puts one item in its life. */
export type SessionPanelItemStatus =
  | 'running' | 'attention' | 'waiting' | 'done' | 'failed' | 'canceled' | 'inactive'

/** Hover-card template data of one item; omitted fields fall back to the row's own. */
export interface SessionPanelItemDetails {
  readonly title?: string | null
  readonly statusText?: string
  readonly description?: readonly string[]
  readonly usage?: { readonly tokens?: number; readonly durationMs?: number }
}

/** One item of an activity. */
export interface SessionPanelItem {
  readonly id: string
  readonly status: SessionPanelItemStatus
  readonly text: string
  /**
   * `number`: epoch ms the item entered its `status` — a live clock for
   * `running`, a relative time for settled rows, and the newest-first order.
   */
  readonly time?: number | string | null
  readonly action?: { readonly kind: 'expand' } | { readonly kind: 'goto'; readonly onClick: () => void }
  readonly details?: SessionPanelItemDetails
}

/** The observable snapshot one Session's items are read through. */
export interface SessionPanelItemSnapshot {
  getSnapshot(): readonly SessionPanelItem[]
  subscribe(listener: () => void): () => void
}

/** One activity a plugin reports for Sessions. */
export interface SessionPanelActivity {
  readonly id: string
  readonly title: () => string
  readonly order?: number
  readonly observe: (sessionId: string) => SessionPanelItemSnapshot
}

/** The `sessionPanelActivities` service. */
export interface SessionPanelActivities {
  register(activity: SessionPanelActivity): () => void
}

// ---- The plugin's activity ----

/** This activity's id: its section in the panel, and the key of its keyed slots. */
export const SUBAGENT_ACTIVITY_ID = 'ntr-acp-workers'

/**
 * Panel order: right after the host's own `subagents` (200), before sidechat
 * (220) and shared tasks (250), so the live rows sit under the grey ones they
 * describe.
 */
export const SUBAGENT_ACTIVITY_ORDER = 210

/**
 * The six plugin states in the host's vocabulary.
 *
 * `pending` is `waiting` (dispatched, no evidence of work yet). `unknown` is
 * `inactive`: the host has no "unknown" status, and an unknown row must never
 * read as a finished one — the hover card still says so in the plugin's own
 * words through `details.statusText`.
 */
const ITEM_STATUS: Record<SubagentStatus, SessionPanelItemStatus> = {
  pending: 'waiting',
  running: 'running',
  completed: 'done',
  failed: 'failed',
  cancelled: 'canceled',
  unknown: 'inactive',
}

/** The host item status of one plugin lifecycle state. */
export function subagentActivityStatus(status: SubagentStatus): SessionPanelItemStatus {
  return ITEM_STATUS[status] ?? 'inactive'
}

const isStamp = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/**
 * Whether one stored record has the fields this activity reads.
 *
 * The store folds `subagents/record` frames and `session/chat-list` rows in
 * verbatim, so a record from another bridge version (or a malformed frame)
 * reaches here unvalidated. One unreadable record is skipped, never thrown on:
 * the host reads this list from inside its own panel effect.
 */
function isReadableRecord(value: unknown): value is SubagentRecord {
  if (value === null || typeof value !== 'object') return false
  const record = value as Partial<SubagentRecord>
  return typeof record.childId === 'string' && record.childId !== ''
    && typeof record.dshSessionId === 'string'
    && typeof record.label === 'string'
    && (record.type === undefined || typeof record.type === 'string')
    && isStamp(record.startedAt) && isStamp(record.lastActivityAt)
    && (record.endedAt === undefined || isStamp(record.endedAt))
    && typeof record.counts === 'object' && record.counts !== null
    && typeof record.counts.toolCalls === 'number'
}

/**
 * The row's `time`: what the host draws at its end, and what it orders by.
 *
 * In flight, the dispatch stamp — deliberately NOT the host's documented
 * "when the item entered its current `status`": the record keeps no stamp for
 * the pending → running move, and a clock that started at the move would
 * disagree with the header list's elapsed (`subagentElapsedMs`, dispatch to
 * now). A `waiting` row gets no trailing time from the host at all, so a
 * long-pending dispatch reads as waiting, not as a running clock.
 *
 * Settled, the terminal stamp, so the row reads "5m ago". An `unknown` row has
 * no terminal stamp; its last activity still orders it, and the host draws no
 * time for it.
 */
function itemTime(record: SubagentRecord): number {
  if (isActiveSubagent(record.status)) return record.startedAt
  return record.endedAt ?? record.lastActivityAt
}

/**
 * Total run time for the hover card, for the states that really ended.
 *
 * The host compares `details` by value between snapshots, so this must not
 * move while nothing changed: the end is the terminal stamp, never `now`. An
 * `unknown` row gets none — its end was never observed, and a number there
 * would claim a duration nobody measured.
 */
function itemUsage(record: SubagentRecord): { readonly durationMs: number } | undefined {
  if (record.status !== 'completed' && record.status !== 'failed' && record.status !== 'cancelled') return undefined
  const durationMs = (record.endedAt ?? record.lastActivityAt) - record.startedAt
  return durationMs > 0 ? { durationMs } : undefined
}

/** The hover card: the plugin's own state wording plus the one stable counter. */
function itemDetails(record: SubagentRecord, t: Translate): SessionPanelItemDetails {
  const usage = itemUsage(record)
  return {
    statusText: subagentStatusLabel(record.status, t),
    description: [t(`${record.counts.toolCalls} 次工具调用`, `${record.counts.toolCalls} tool calls`)],
    ...(usage === undefined ? {} : { usage }),
  }
}

/**
 * One row's click handler. The host compares `action.onClick` by IDENTITY
 * between snapshots (`sameAction`), so a row whose handler is a new function
 * every time repaints the whole section on every store change — hence one
 * handler per child id, handed out by the opener.
 */
export type SubagentActivityOpener = (childId: string) => () => void

/**
 * This conversation's items, one per `childId`. The order handed over is
 * newest dispatch first; the host re-sorts for display (active tier first, then
 * newest `time`), so nothing user-visible depends on it.
 */
export function subagentActivityItems(
  records: Iterable<SubagentRecord>,
  dshSessionId: string,
  t: Translate,
  opener: SubagentActivityOpener,
): SessionPanelItem[] {
  const readable: SubagentRecord[] = []
  for (const record of records) if (isReadableRecord(record)) readable.push(record)
  return subagentRowsFor(readable, dshSessionId).map(record => ({
    id: record.childId,
    status: subagentActivityStatus(record.status),
    text: subagentTitle({ type: record.type, label: displayDelegateLabel(record.label), childId: record.childId }),
    time: itemTime(record),
    action: { kind: 'goto' as const, onClick: opener(record.childId) },
    details: itemDetails(record, t),
  }))
}

/** The store face the activity reads: snapshots, change notifications, and the label resolver. */
export type SubagentActivityStore = Pick<AcpStore, 'getSnapshot' | 'subscribe' | 'label'>

export interface SubagentSessionActivityOptions {
  /** Opens the read-only detail overlay; the plugin's own seam by default. */
  openDetail?: (dshSessionId: string, childId: string) => void
  /** Diagnostic sink for the one failure the items cannot report themselves. */
  onDiag?: (line: string) => void
}

const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * The activity the plugin registers: one Session's worker records as live
 * items. `observe` reads the store's own snapshot, so a `subagents/record`
 * frame, a chat-list answer, or a locale switch repaints through the store's
 * ordinary notification.
 *
 * `showOnIsland` stays at the host's default (on): the host's own part counts
 * these workers as 0, so while any runs ours is the only part on the header
 * toggle that says so; idle, every part hides itself.
 */
export function createSubagentSessionActivity(
  acp: SubagentActivityStore,
  options: SubagentSessionActivityOptions = {},
): SessionPanelActivity {
  const openDetail = options.openDetail ?? openSubagentDetail
  const onDiag = options.onDiag
  return {
    id: SUBAGENT_ACTIVITY_ID,
    order: SUBAGENT_ACTIVITY_ORDER,
    title: () => acp.label('ACP 子智能体', 'ACP subagents'),
    observe: (sessionId) => {
      const dshSessionId = String(sessionId)
      const openers = new Map<string, () => void>()
      const opener: SubagentActivityOpener = (childId) => {
        const known = openers.get(childId)
        if (known !== undefined) return known
        const next = (): void => { openDetail(dshSessionId, childId) }
        openers.set(childId, next)
        return next
      }
      // Keyed on the record map's identity and the resolved language, not on
      // the whole store state: the store publishes a new state for every
      // transcript chunk, log line and notice, and none of those change a row.
      let cachedRecords: unknown
      let cachedLocale: string | undefined
      let cached: readonly SessionPanelItem[] = []
      return {
        getSnapshot: () => {
          try {
            const records = acp.getSnapshot().subagents
            const locale = acp.label('zh', 'en')
            if (records === cachedRecords && locale === cachedLocale) return cached
            cached = subagentActivityItems(Object.values(records), dshSessionId, acp.label, opener)
            cachedRecords = records
            cachedLocale = locale
            // A row the record cap dropped must not keep its handler alive.
            const live = new Set(cached.map(item => item.id))
            for (const childId of [...openers.keys()]) if (!live.has(childId)) openers.delete(childId)
          } catch (error) {
            // Nothing above is expected to throw once the records are
            // filtered; the host's panel pays for an exception here, so the
            // last good list stands and the reason goes to the diagnostic line.
            onDiag?.(`session panel activity: items failed (${describe(error)})`)
          }
          return cached
        },
        subscribe: listener => acp.subscribe(listener),
      }
    },
  }
}

/** The scope `ctx.inject` hands the body: the service plus Cordis' own `effect`. */
interface ActivityScope {
  sessionPanelActivities?: SessionPanelActivities
  effect?: (execute: () => (() => void) | void, label?: string) => unknown
}

/**
 * Register the activity on a host that has the service, and do nothing at all
 * on one that does not.
 *
 * `ctx.inject` is the host's own late-arrival seam (its `ui-subagent`
 * registers the same way): the body runs once the service exists, and is
 * unloaded and re-run when the service is replaced. A host without `inject`,
 * or a scope without the service, leaves one diagnostic line and no
 * registration.
 */
export function installSubagentSessionActivity(
  ctx: unknown,
  acp: SubagentActivityStore,
  onDiag?: (line: string) => void,
): void {
  const inject = (ctx as { inject?: unknown } | null)?.inject
  if (typeof inject !== 'function') {
    onDiag?.('session panel activity: ctx.inject is unavailable')
    return
  }
  const run = inject as (deps: readonly string[], callback: (scope: ActivityScope) => void) => unknown
  run.call(ctx, ['sessionPanelActivities'], (scope) => {
    const service = scope?.sessionPanelActivities
    if (typeof service?.register !== 'function' || typeof scope.effect !== 'function') {
      onDiag?.('session panel activity: the host service has no register')
      return
    }
    const activity = createSubagentSessionActivity(acp, { onDiag })
    scope.effect(() => {
      try {
        return service.register(activity)
      } catch (error) {
        // The only throw this activity can cause is the duplicate id (two
        // bundles of this plugin, a registration the host did not dispose),
        // which the host raises BEFORE it mutates anything. Any other failure
        // is the host's own and cannot be repaired from here — re-throwing
        // would not unregister it, so the fiber stays up and says why.
        onDiag?.(`session panel activity: register failed (${describe(error)})`)
        return () => {}
      }
    }, 'dsh-ntr: session panel activity')
  })
}
