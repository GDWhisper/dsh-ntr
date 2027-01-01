/**
 * All-sessions list for the activity drawer: aggregated ACP and native host
 * sessions with relative times, read receipts, archived toggle, and delegated
 * child sessions nested under their parent session.
 */
import { useState } from 'react'
import type { AcpStore } from './store.ts'
import type { AssistantSessionItem, AssistantSnapshot } from '../protocol/assistant.ts'
import {
  assistantDotTone,
  assistantKindLabel,
  assistantStatusLabel,
  formatAssistantTime,
  isUnreadAssistantResult,
} from './assistant-format.ts'
import { useAssistantClock } from './assistant-activity.tsx'

function SessionCard({
  acp,
  item,
  now,
  depth,
  onOpenSession,
}: {
  acp: AcpStore
  item: AssistantSessionItem
  now: number
  depth: number
  onOpenSession: (sessionId: string) => void
}) {
  const time = formatAssistantTime(acp, item.updatedAt, now)
  const openable = item.openable !== false
  const displayTitle = item.source === 'native' && item.title === item.sessionId
    ? acp.label('未命名会话', 'Untitled chat')
    : item.title
  return (
    <article
      className={`ntr-asst-card${item.status === 'attention' ? ' is-attention' : ''}${depth > 0 ? ' is-child' : ''}`}
      style={depth > 1 ? { marginLeft: (depth - 1) * 12 } : undefined}
    >
      <div className="ntr-asst-row-top">
        <span className={`ntr-asst-dot ${assistantDotTone(item.status)}`} aria-hidden="true" />
        {openable ? (
          <button
            type="button"
            className="ntr-asst-row-link"
            title={item.title}
            onClick={() => onOpenSession(item.sessionId)}
          >
            {displayTitle}
          </button>
        ) : (
          <span className="ntr-asst-row-link" style={{ cursor: 'default' }} title={item.title}>
            {displayTitle}
          </span>
        )}
        {item.unread && isUnreadAssistantResult(item) && (
          <button
            type="button"
            className="ntr-asst-receipt-link"
            onClick={() => { void acp.assistant.dismiss(item.sessionId, item.updatedAt) }}
          >
            {acp.label('已读', 'Read')}
          </button>
        )}
        {openable && (
          <button
            type="button"
            className="ntr-asst-receipt-link"
            onClick={() => onOpenSession(item.sessionId)}
          >
            {acp.label('打开', 'Open')}
          </button>
        )}
      </div>
      <div className="ntr-asst-row-meta">
        <span className="ntr-asst-pill">{assistantKindLabel(acp, item)}</span>
        <span>{assistantStatusLabel(acp, item.status)}</span>
        {item.workspaceTitle !== undefined && <span>{item.workspaceTitle}</span>}
        {time !== '' && <span>{time}</span>}
      </div>
      {item.statusDetail !== undefined && (
        <div className="ntr-asst-detail">{item.statusDetail}</div>
      )}
    </article>
  )
}

/** All host sessions with archived toggle and delegated-child grouping. */
export function AssistantSessionList({
  acp,
  snapshot,
  onOpenSession,
}: {
  acp: AcpStore
  snapshot: AssistantSnapshot | undefined
  onOpenSession: (sessionId: string) => void
}) {
  const [showArchived, setShowArchived] = useState(false)
  const items = snapshot?.items ?? []
  const visibleItems = showArchived ? items : items.filter(item => !item.archived)
  const archivedCount = items.filter(item => item.archived).length
  const unreadResults = items.filter(isUnreadAssistantResult)
  const now = useAssistantClock(visibleItems.length > 0)

  const visibleById = new Map(visibleItems.map(item => [item.sessionId, item]))
  const lineageOf = (item: AssistantSessionItem): { rootId: string; depth: number } => {
    let current = item
    let depth = 0
    const seen = new Set<string>([item.sessionId])
    for (;;) {
      const parentId = current.parentSessionId
      if (parentId === undefined || parentId === current.sessionId) break
      const parent = visibleById.get(parentId)
      if (parent === undefined) break
      // A parent cycle cannot be nested anywhere; keep its members top-level.
      if (seen.has(parent.sessionId)) return { rootId: item.sessionId, depth: 0 }
      seen.add(parent.sessionId)
      current = parent
      depth += 1
    }
    return { rootId: current.sessionId, depth }
  }
  const childrenByRoot = new Map<string, Array<{ item: AssistantSessionItem; depth: number }>>()
  const topLevel: AssistantSessionItem[] = []
  for (const item of visibleItems) {
    const { rootId, depth } = lineageOf(item)
    if (rootId === item.sessionId) {
      topLevel.push(item)
      continue
    }
    const list = childrenByRoot.get(rootId) ?? []
    list.push({ item, depth })
    childrenByRoot.set(rootId, list)
  }

  const handleClearResults = (): void => {
    void acp.assistant.clearResults(
      unreadResults.map(item => ({ sessionId: item.sessionId, cursorAt: item.updatedAt })),
    )
  }

  return (
    <section className="ntr-asst-section" aria-label={acp.label('全部会话', 'All sessions')}>
      <div className="ntr-asst-section-head">
        <h3 className="ntr-asst-section-title">{acp.label('全部会话', 'All sessions')}</h3>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          {unreadResults.length > 0 && (
            <button type="button" className="ntr-asst-btn is-quiet" onClick={handleClearResults}>
              {acp.label('全部已读', 'Mark all read')}
            </button>
          )}
          {archivedCount > 0 && (
            <button type="button" className="ntr-asst-btn is-quiet" onClick={() => setShowArchived(prev => !prev)}>
              {showArchived
                ? acp.label('隐藏已归档', 'Hide archived')
                : acp.label(`已归档 (${String(archivedCount)})`, `Archived (${String(archivedCount)})`)}
            </button>
          )}
        </div>
      </div>

      {snapshot === undefined ? (
        <div className="ntr-asst-empty" role="status">
          {acp.label('正在加载会话摘要…', 'Loading session summary…')}
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="ntr-asst-empty">
          {acp.label('暂无活跃或历史会话', 'No active or recent sessions')}
        </div>
      ) : (
        <div className="ntr-asst-list">
          {topLevel.map(item => {
            const children = childrenByRoot.get(item.sessionId) ?? []
            return (
              <div key={`${item.source}-${item.sessionId}`} className="ntr-asst-session-group">
                <SessionCard acp={acp} item={item} now={now} depth={0} onOpenSession={onOpenSession} />
                {children.length > 0 && (
                  <div
                    className="ntr-asst-child-list"
                    role="group"
                    aria-label={acp.label('委派子会话', 'Delegated child sessions')}
                  >
                    {children.map(child => (
                      <SessionCard
                        key={`${child.item.source}-${child.item.sessionId}`}
                        acp={acp}
                        item={child.item}
                        now={now}
                        depth={child.depth}
                        onOpenSession={onOpenSession}
                      />
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
