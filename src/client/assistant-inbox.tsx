/**
 * Shared read-only activity drawer content, relayed approval cards, task
 * receipt cards, and scope persistence for the personal assistant UI.
 *
 * - Default drawer scope is `'activity'` (bounded event timeline). Users can
 *   switch to `'tasks'` (only project tasks dispatched by the assistant
 *   itself) or `'all'` (all aggregated ACP and native host sessions).
 * - Inline ACP permission/elicitation decisions reuse `PermissionAskCard`,
 *   `PermissionQuestionCard`, and `ElicitationAskCard` directly.
 * - Native session approvals remain strictly read-only with a jump button.
 */
import { useState } from 'react'
import { ensureAcpStyle } from './acp-ui.tsx'
import { AssistantSendApprovalCard } from './assistant-send-approval-card.tsx'
import { ElicitationAskCard } from './elicitation-dock.tsx'
import { useDeadlineClock } from './pending-dock.tsx'
import { PermissionAskCard } from './permission-dock.tsx'
import { PermissionQuestionCard } from './permission-question-card.tsx'
import { pendingPermissionFrom, type PendingPermission } from './store/permission.ts'
import type { AcpStore, UiState } from './store.ts'
import {
  AssistantActivityFeed,
  AssistantContextStrip,
  AssistantMemoryStrip,
  AssistantNowStrip,
} from './assistant-activity.tsx'
import { AssistantSessionList } from './assistant-session-list.tsx'
import { AssistantTaskList } from './assistant-task-list.tsx'
import {
  assistantDotTone,
  assistantTaskStatusLabel,
  formatAssistantTime,
} from './assistant-format.ts'
import type {
  AssistantDismissCursor,
  AssistantSessionItem,
  AssistantSnapshot,
  AssistantTaskView,
} from '../protocol/assistant.ts'

export type AssistantDrawerScope = 'activity' | 'tasks' | 'all'

const SCOPE_STORAGE_KEY = 'dsh-ntr:assistant-drawer-scope'
const scopeListeners = new Set<() => void>()
let memoryScope: AssistantDrawerScope = 'activity'
let scopeStorageFailed = false

export function loadAssistantDrawerScope(): AssistantDrawerScope {
  if (scopeStorageFailed) return memoryScope
  try {
    if (typeof window !== 'undefined') {
      const stored = window.localStorage.getItem(SCOPE_STORAGE_KEY)
      if (stored === 'tasks' || stored === 'all' || stored === 'activity') return stored
      return 'activity'
    }
  } catch { /* ignore unavailable localStorage */ }
  return memoryScope
}

export function saveAssistantDrawerScope(scope: AssistantDrawerScope): void {
  memoryScope = scope
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SCOPE_STORAGE_KEY, scope)
      scopeStorageFailed = false
    } else {
      scopeStorageFailed = true
    }
  } catch {
    scopeStorageFailed = true
  }
  for (const listener of [...scopeListeners]) listener()
}

export function subscribeAssistantDrawerScope(listener: () => void): () => void {
  scopeListeners.add(listener)
  return () => { scopeListeners.delete(listener) }
}

export interface AssistantActivitySummary {
  attentionCount: number
  runningTaskCount: number
  totalTaskCount: number
  unreadCount: number
}

export interface AssistantRelayAskScope {
  assistantPermissions: PendingPermission[]
  assistantElicitations: NonNullable<AssistantSnapshot['assistantElicitations']>
  assistantSendApprovals: NonNullable<AssistantSnapshot['assistantSendApprovals']>
  sessionPermissions: UiState['permissions']
  sessionElicitations: UiState['elicitations']
  nativeAttention: AssistantSessionItem[]
  total: number
}

/**
 * Pending questions the assistant may relay: its own hidden session's asks
 * and asks from assistant-tracked task sessions (matched by the request ids
 * the host snapshot confirmed). Ordinary project/native chats keep their own
 * docks and never raise an assistant notification.
 */
export function collectAssistantRelayAsks(
  ui: UiState,
  snapshot: AssistantSnapshot | undefined,
): AssistantRelayAskScope {
  const assistantPermissions = (snapshot?.assistantPermissions ?? []).map(pendingPermissionFrom)
  const assistantElicitations = snapshot?.assistantElicitations ?? []
  const assistantSendApprovals = snapshot?.assistantSendApprovals ?? []
  const tracked = (snapshot?.items ?? []).filter(item => item.assistantTracked === true && !item.archived)
  const trackedRequestIds = new Set<string>()
  for (const item of tracked) {
    for (const requestId of item.pendingRequestIds ?? []) trackedRequestIds.add(requestId)
  }
  // Match only host-confirmed request ids. A tracked item's sessionId must not
  // pull in a manual follow-up ask while the SSE frame beats the next snapshot
  // (the old snapshot still says assistantTracked and the ask would flash).
  const sessionPermissions = ui.permissions.filter(ask => trackedRequestIds.has(ask.requestId))
  const sessionElicitations = ui.elicitations.filter(ask => trackedRequestIds.has(ask.requestId))
  const nativeAttention = tracked.filter(item => item.source === 'native' && item.status === 'attention')
  return {
    assistantPermissions,
    assistantElicitations,
    assistantSendApprovals,
    sessionPermissions,
    sessionElicitations,
    nativeAttention,
    total:
      assistantPermissions.length
      + assistantElicitations.length
      + assistantSendApprovals.length
      + sessionPermissions.length
      + sessionElicitations.length
      + nativeAttention.length,
  }
}

/** Unread terminal results from assistant-dispatched tasks, ready for bulk dismissal. */
export function unreadAssistantTaskDismissals(snapshot: AssistantSnapshot | undefined): AssistantDismissCursor[] {
  if (snapshot === undefined) return []
  const seen = new Set<string>()
  const entries: AssistantDismissCursor[] = []
  for (const item of snapshot.items) {
    if (item.archived || item.assistantTracked !== true || !item.unread) continue
    if (item.status !== 'finished' && item.status !== 'failed' && item.status !== 'aborted') continue
    if (seen.has(item.sessionId)) continue
    seen.add(item.sessionId)
    entries.push({ sessionId: item.sessionId, cursorAt: item.updatedAt })
  }
  return entries
}

export function summarizeAssistantActivity(
  ui: UiState,
  snapshot: AssistantSnapshot | undefined,
): AssistantActivitySummary {
  const attentionCount = collectAssistantRelayAsks(ui, snapshot).total
  const tasks = snapshot?.tasks ?? []
  const runningTaskCount = tasks.filter(task => task.status === 'running').length
  const unreadCount = snapshot?.badge.count ?? 0
  return {
    attentionCount,
    runningTaskCount,
    totalTaskCount: tasks.length,
    unreadCount,
  }
}

/**
 * Compact read-only receipt cards rendered inside the conversation stream to
 * give the user calm visibility into tasks dispatched by the assistant.
 */
export function AssistantTaskReceipts({
  acp,
  tasks,
  onOpenSession,
  limit = 3,
  onViewAll,
}: {
  acp: AcpStore
  tasks: readonly AssistantTaskView[]
  onOpenSession: (sessionId: string) => void
  limit?: number
  onViewAll?: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  if (tasks.length === 0) return null
  const ordered = [...tasks].sort((a, b) => {
    if (a.status === 'running' && b.status !== 'running') return -1
    if (a.status !== 'running' && b.status === 'running') return 1
    return b.updatedAt - a.updatedAt
  })
  const overflowCount = Math.max(0, ordered.length - limit)
  const visible = expanded ? ordered : ordered.slice(0, limit)
  return (
    <div className="ntr-asst-receipts" aria-label={acp.label('后台任务回执', 'Background task receipts')}>
      {visible.map(task => {
        const subParts = [task.workspaceTitle, assistantTaskStatusLabel(acp, task.status)]
        if (task.summary !== undefined && task.summary !== '') subParts.push(task.summary)
        return (
          <div key={task.id} className="ntr-asst-receipt">
            <span className={`ntr-asst-dot ${assistantDotTone(task.status)}`} aria-hidden="true" />
            <div className="ntr-asst-receipt-main">
              <span className="ntr-asst-receipt-title" title={task.title}>{task.title}</span>
              <span className="ntr-asst-receipt-sub" title={subParts.join(' · ')}>
                {subParts.join(' · ')}
              </span>
            </div>
            <button
              type="button"
              className="ntr-asst-receipt-link"
              onClick={() => onOpenSession(task.sessionId)}
            >
              {acp.label('查看会话', 'View chat')}
            </button>
          </div>
        )
      })}
      {overflowCount > 0 && (
        <button
          type="button"
          className="ntr-asst-receipt-more"
          onClick={() => {
            if (onViewAll !== undefined) onViewAll()
            else setExpanded(prev => !prev)
          }}
        >
          {onViewAll !== undefined
            ? acp.label(`还有 ${String(overflowCount)} 项任务 · 查看全部`, `${String(overflowCount)} more tasks · View all`)
            : expanded
              ? acp.label('收起其余任务', 'Show fewer tasks')
              : acp.label(`展开其余 ${String(overflowCount)} 项任务`, `Show ${String(overflowCount)} more tasks`)}
        </button>
      )}
    </div>
  )
}

/**
 * Pending approvals and questions relayed in the assistant's voice.
 * ACP/assistant asks stay actionable inline; native asks remain read-only.
 */
export function AssistantRelayAsks({
  acp,
  ui,
  snapshot,
  onOpenSession,
}: {
  acp: AcpStore
  ui: UiState
  snapshot: AssistantSnapshot | undefined
  onOpenSession: (sessionId: string) => void
}) {
  ensureAcpStyle()
  const relay = collectAssistantRelayAsks(ui, snapshot)
  const assistantAsks: PendingPermission[] = relay.assistantPermissions
  const assistantElicitations = relay.assistantElicitations
  const assistantSendApprovals = relay.assistantSendApprovals
  const acpPermissions = relay.sessionPermissions
  const acpElicitations = relay.sessionElicitations
  const nativeAttention = relay.nativeAttention
  const items = snapshot?.items ?? []

  const hasDeadline =
    assistantAsks.some(ask => ask.deadlineAt !== undefined)
    || assistantElicitations.some(ask => ask.deadlineAt !== undefined)
    || assistantSendApprovals.length > 0
    || acpPermissions.some(ask => ask.deadlineAt !== undefined)
    || acpElicitations.some(ask => ask.deadlineAt !== undefined)
  const now = useDeadlineClock(hasDeadline)

  if (relay.total === 0) return null

  const titleByDshId = new Map<string, string>()
  for (const item of items) titleByDshId.set(item.sessionId, item.title)

  return (
    <div className="ntr-asst-relay-stack" aria-label={acp.label('待确认请求', 'Pending confirmations')}>
      {assistantAsks.map(ask => (
        <div key={ask.requestId} className="ntr-asst-inline-ask">
          <div className="ntr-asst-row-top">
            <span className="ntr-asst-relay-label">
              {acp.label('助理需要你确认一次', 'Assistant needs confirmation')}
            </span>
          </div>
          {ask.questions === undefined
            ? <PermissionAskCard acp={acp} permission={ask} now={now} />
            : <PermissionQuestionCard acp={acp} permission={ask} now={now} />}
        </div>
      ))}

      {assistantElicitations.map(ask => (
        <div key={ask.requestId} className="ntr-asst-inline-ask">
          <div className="ntr-asst-row-top">
            <span className="ntr-asst-relay-label">
              {acp.label('助理向你提问', 'Assistant asked a question')}
            </span>
          </div>
          <ElicitationAskCard acp={acp} elicitation={ask} now={now} />
        </div>
      ))}

      {assistantSendApprovals.map(approval => (
        <AssistantSendApprovalCard
          key={approval.approvalId}
          acp={acp}
          approval={approval}
          now={now}
          onOpenSession={onOpenSession}
        />
      ))}

      {acpPermissions.map(ask => {
        const targetId = ask.dshSessionId
        const sessionTitle = targetId === undefined ? ask.sessionId : (titleByDshId.get(targetId) ?? targetId)
        return (
          <div key={ask.requestId} className="ntr-asst-inline-ask">
            <div className="ntr-asst-row-top">
              <span className="ntr-asst-relay-label" title={sessionTitle}>
                {acp.label(`「${sessionTitle}」需要你确认一次`, `“${sessionTitle}” needs confirmation`)}
              </span>
              {targetId !== undefined && (
                <button type="button" className="ntr-asst-receipt-link" onClick={() => onOpenSession(targetId)}>
                  {acp.label('跳转原会话', 'Open chat')}
                </button>
              )}
            </div>
            {ask.questions === undefined
              ? <PermissionAskCard acp={acp} permission={ask} now={now} />
              : <PermissionQuestionCard acp={acp} permission={ask} now={now} />}
          </div>
        )
      })}

      {acpElicitations.map(ask => {
        const targetId = ask.dshSessionId
        const sessionTitle = targetId === undefined ? ask.sessionId : (titleByDshId.get(targetId) ?? targetId)
        return (
          <div key={ask.requestId} className="ntr-asst-inline-ask">
            <div className="ntr-asst-row-top">
              <span className="ntr-asst-relay-label" title={sessionTitle}>
                {acp.label(`「${sessionTitle}」向你提问`, `“${sessionTitle}” asked a question`)}
              </span>
              {targetId !== undefined && (
                <button type="button" className="ntr-asst-receipt-link" onClick={() => onOpenSession(targetId)}>
                  {acp.label('跳转原会话', 'Open chat')}
                </button>
              )}
            </div>
            <ElicitationAskCard acp={acp} elicitation={ask} now={now} />
          </div>
        )
      })}

      {nativeAttention.map(item => (
        <div key={`native-${item.sessionId}`} className="ntr-asst-card is-attention">
          <div className="ntr-asst-row-top">
            <span className="ntr-asst-dot is-attention" aria-hidden="true" />
            <button type="button" className="ntr-asst-row-link" onClick={() => onOpenSession(item.sessionId)}>
              {item.title}
            </button>
            <button type="button" className="ntr-asst-btn" onClick={() => onOpenSession(item.sessionId)}>
              {acp.label('跳转原会话', 'Open chat')}
            </button>
          </div>
          <div className="ntr-asst-row-meta">
            <span className="ntr-asst-pill is-attention">{acp.label('等待原生审批', 'Native approval pending')}</span>
            {item.statusDetail !== undefined && <span>{item.statusDetail}</span>}
          </div>
        </div>
      ))}
    </div>
  )
}

export interface AssistantInboxProps {
  acp: AcpStore
  ui: UiState
  snapshot: AssistantSnapshot | undefined
  onOpenSession: (sessionId: string) => void
  scope: AssistantDrawerScope
  onScopeChange: (scope: AssistantDrawerScope) => void
}

/**
 * Auto-compaction summary block pinned to the top of the activity drawer: shows
 * the assistant conversation's rolling summary (and any prepared shadow summary)
 * so the auto-generated digest is readable without digging into the chat footer.
 */
export function AssistantAutoSummary({
  acp,
  snapshot,
}: {
  acp: AcpStore
  snapshot: AssistantSnapshot | undefined
}) {
  const status = snapshot?.contextStatus
  const rollingText = status?.rollingSummaryText?.trim() ?? ''
  const shadowText = status?.shadowSummaryText?.trim() ?? ''
  if (rollingText === '' && shadowText === '') return null
  const rollingTime = formatAssistantTime(acp, status?.rollingSummaryUpdatedAt ?? 0)
  return (
    <section className="ntr-asst-section" aria-label={acp.label('摘要', 'Summary')}>
      <div className="ntr-asst-section-head">
        <h3 className="ntr-asst-section-title">{acp.label('摘要', 'Summary')}</h3>
      </div>
      {rollingText !== '' && (
        <article className="ntr-asst-card">
          <div className="ntr-asst-row-meta">
            <span className="ntr-asst-pill">{acp.label('自动摘要', 'Auto summary')}</span>
            {status?.rollingSummaryTurns !== undefined && (
              <span>
                {acp.label(
                  `已摘要 ${String(status.rollingSummaryTurns)} 轮`,
                  `${String(status.rollingSummaryTurns)} turns summarized`,
                )}
              </span>
            )}
            {rollingTime !== '' && <span>{rollingTime}</span>}
          </div>
          <div
            className="ntr-asst-summary-text"
            tabIndex={0}
            role="group"
            aria-label={acp.label('自动摘要正文', 'Auto summary text')}
          >
            {rollingText}
          </div>
        </article>
      )}
      {shadowText !== '' && (
        <article className="ntr-asst-card">
          <div className="ntr-asst-row-meta">
            <span className="ntr-asst-pill">{acp.label('影子摘要', 'Shadow summary')}</span>
            <span>{acp.label('备用，尚未启用', 'Backup, not applied yet')}</span>
          </div>
          <div
            className="ntr-asst-summary-text"
            tabIndex={0}
            role="group"
            aria-label={acp.label('影子摘要正文', 'Shadow summary text')}
          >
            {shadowText}
          </div>
        </article>
      )}
    </section>
  )
}

/**
 * Read-only background activity body shown inside the on-demand slide-over
 * drawer (or the optional secondary tab inside the floating orb popover).
 */
export function AssistantInbox({
  acp,
  ui,
  snapshot,
  onOpenSession,
  scope,
  onScopeChange,
}: AssistantInboxProps) {
  ensureAcpStyle()

  const tasks = snapshot?.tasks ?? []
  const items = snapshot?.items ?? []
  const events = snapshot?.activityEvents ?? []
  const visibleItemCount = items.filter(item => !item.archived).length
  const activity = summarizeAssistantActivity(ui, snapshot)

  return (
    <div className="ntr-asst-drawer-content">
      <AssistantAutoSummary acp={acp} snapshot={snapshot} />
      <AssistantContextStrip acp={acp} snapshot={snapshot} />
      <AssistantMemoryStrip acp={acp} snapshot={snapshot} />
      <AssistantNowStrip acp={acp} ui={ui} snapshot={snapshot} />
      <div className="ntr-asst-scope-bar">
        <div className="ntr-asst-scope-seg" role="group" aria-label={acp.label('显示范围', 'View scope')}>
          <button
            type="button"
            className={`ntr-asst-scope-btn${scope === 'activity' ? ' is-on' : ''}`}
            aria-pressed={scope === 'activity'}
            onClick={() => onScopeChange('activity')}
          >
            {acp.label('动态', 'Activity')}
            {events.length > 0 && <span className="ntr-asst-scope-count">{events.length}</span>}
          </button>
          <button
            type="button"
            className={`ntr-asst-scope-btn${scope === 'tasks' ? ' is-on' : ''}`}
            aria-pressed={scope === 'tasks'}
            onClick={() => onScopeChange('tasks')}
          >
            {acp.label('助理任务', 'Assistant tasks')}
            {tasks.length > 0 && <span className="ntr-asst-scope-count">{tasks.length}</span>}
          </button>
          <button
            type="button"
            className={`ntr-asst-scope-btn${scope === 'all' ? ' is-on' : ''}`}
            aria-pressed={scope === 'all'}
            onClick={() => onScopeChange('all')}
          >
            {acp.label('全部会话', 'All sessions')}
            {visibleItemCount > 0 && <span className="ntr-asst-scope-count">{visibleItemCount}</span>}
          </button>
        </div>
      </div>

      {activity.attentionCount > 0 && (
        <section className="ntr-asst-section" aria-label={acp.label('待处理审批与提问', 'Pending approvals and questions')}>
          <div className="ntr-asst-section-head">
            <h3 className="ntr-asst-section-title">
              {acp.label('待确认', 'Needs confirmation')}
              <span className="ntr-asst-pill is-attention">{activity.attentionCount}</span>
            </h3>
          </div>
          <AssistantRelayAsks acp={acp} ui={ui} snapshot={snapshot} onOpenSession={onOpenSession} />
        </section>
      )}

      {scope === 'activity' && (
        <AssistantActivityFeed acp={acp} snapshot={snapshot} onOpenSession={onOpenSession} />
      )}
      {scope === 'tasks' && (
        <AssistantTaskList acp={acp} snapshot={snapshot} onOpenSession={onOpenSession} />
      )}
      {scope === 'all' && (
        <AssistantSessionList acp={acp} snapshot={snapshot} onOpenSession={onOpenSession} />
      )}

      <p className="ntr-asst-drawer-note">
        {acp.label(
          '需要派新任务、改要求或停掉某个任务时，可以直接跟助理说，也可以在任务卡片上留言或停止；只有想亲眼看原对话时再点「打开」',
          'Talk to the assistant to dispatch or adjust work, or message/stop a task right on its card; click Open only when you want to inspect the underlying chat',
        )}
      </p>
    </div>
  )
}
