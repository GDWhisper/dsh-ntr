/**
 * Shared personal-assistant inbox and aggregated session list.
 *
 * Reused across the full `main` panel and future `shell.overlay` drawer.
 * - Inline ACP permission/elicitation decisions reuse `PermissionAskCard`,
 *   `PermissionQuestionCard`, and `ElicitationAskCard` directly.
 * - Assistant's own hidden session asks travel via `snapshot.assistantPermissions`
 *   so they never leak into regular chat docks or the settings mirror.
 * - Native session approvals remain strictly read-only with a jump button.
 */
import { useState } from 'react'
import { ensureAcpStyle } from './acp-ui.tsx'
import { ElicitationAskCard } from './elicitation-dock.tsx'
import { useDeadlineClock } from './pending-dock.tsx'
import { PermissionAskCard } from './permission-dock.tsx'
import { PermissionQuestionCard } from './permission-question-card.tsx'
import { pendingPermissionFrom, type PendingPermission } from './store/permission.ts'
import type { AcpStore, UiState } from './store.ts'
import type {
  AssistantSessionItem,
  AssistantSessionStatus,
  AssistantSnapshot,
  AssistantTaskStatus,
} from '../protocol/assistant.ts'

export interface AssistantInboxProps {
  acp: AcpStore
  ui: UiState
  snapshot: AssistantSnapshot | undefined
  onOpenSession: (sessionId: string) => void
  compact?: boolean
}

function statusLabel(acp: AcpStore, status: AssistantSessionStatus): string {
  switch (status) {
    case 'attention': return acp.label('待处理', 'Needs attention')
    case 'running': return acp.label('运行中', 'Running')
    case 'waiting': return acp.label('等待中', 'Waiting')
    case 'failed': return acp.label('失败', 'Failed')
    case 'finished': return acp.label('已完成', 'Finished')
    case 'aborted': return acp.label('已中止', 'Aborted')
    case 'idle': return acp.label('空闲', 'Idle')
  }
}

function dotTone(status: AssistantSessionStatus): string {
  if (status === 'attention') return 'is-attention'
  if (status === 'failed') return 'is-failed'
  if (status === 'finished') return 'is-finished'
  if (status === 'running' || status === 'waiting') return 'is-running'
  return ''
}

function kindLabel(acp: AcpStore, item: AssistantSessionItem): string {
  if (item.kind === 'delegated-child') return acp.label('子任务', 'Subtask')
  if (item.source === 'native') return acp.label('原生', 'Native')
  return 'ACP'
}

function formatTime(acp: AcpStore, timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000))
  if (diffSec < 60) return acp.label('刚刚', 'Just now')
  if (diffSec < 3600) {
    const mins = Math.floor(diffSec / 60)
    return acp.label(`${String(mins)} 分钟前`, `${String(mins)}m ago`)
  }
  if (diffSec < 86_400) {
    const hrs = Math.floor(diffSec / 3600)
    return acp.label(`${String(hrs)} 小时前`, `${String(hrs)}h ago`)
  }
  return new Date(timestamp).toLocaleDateString()
}

function taskStatusLabel(acp: AcpStore, status: AssistantTaskStatus): string {
  switch (status) {
    case 'running': return acp.label('运行中', 'Running')
    case 'finished': return acp.label('已完成', 'Finished')
    case 'failed': return acp.label('失败', 'Failed')
    case 'aborted': return acp.label('已中止', 'Aborted')
  }
}

export function AssistantDispatchForm({
  acp,
  ui,
  snapshot,
  onDispatched,
}: {
  acp: AcpStore
  ui: UiState
  snapshot: AssistantSnapshot | undefined
  onDispatched?: () => void
}) {
  const workspaces = snapshot?.workspaces ?? []
  const defaultWs = snapshot?.settings.defaultDispatchWorkspaceId ?? workspaces[0]?.id ?? ''
  const [workspaceId, setWorkspaceId] = useState(defaultWs)
  const [agentId, setAgentId] = useState('')
  const [task, setTask] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const effectiveWorkspaceId =
    workspaceId !== '' && workspaces.some(ws => ws.id === workspaceId)
      ? workspaceId
      : defaultWs
  const effectiveAgentId =
    agentId !== '' && ui.agents.some(agent => agent.id === agentId)
      ? agentId
      : ''

  const handleSubmit = async (): Promise<void> => {
    const trimmed = task.trim()
    if (trimmed === '' || busy) return
    setBusy(true)
    setError(undefined)
    const res = await acp.assistant.dispatchTask({
      task: trimmed,
      ...(effectiveWorkspaceId === '' ? {} : { workspaceId: effectiveWorkspaceId }),
      ...(effectiveAgentId === '' ? {} : { agentId: effectiveAgentId }),
    })
    setBusy(false)
    if (res.ok) {
      setTask('')
      onDispatched?.()
    } else {
      setError(res.message)
    }
  }

  return (
    <div className="ntr-asst-dispatch-form" aria-label={acp.label('派发项目任务', 'Dispatch project task')}>
      <div className="ntr-asst-dispatch-row">
        <select
          className="ntr-asst-select"
          aria-label={acp.label('目标工作区', 'Target workspace')}
          disabled={busy || workspaces.length === 0}
          value={effectiveWorkspaceId}
          onChange={event => {
            setWorkspaceId(event.target.value)
            setError(undefined)
          }}
        >
          {workspaces.length === 0 ? (
            <option value="">{acp.label('暂无已注册工作区', 'No workspaces')}</option>
          ) : (
            workspaces.map(ws => (
              <option key={ws.id} value={ws.id}>{ws.title || ws.path}</option>
            ))
          )}
        </select>
        <select
          className="ntr-asst-select"
          aria-label={acp.label('执行智能体', 'Agent')}
          disabled={busy}
          value={effectiveAgentId}
          onChange={event => {
            setAgentId(event.target.value)
            setError(undefined)
          }}
        >
          <option value="">{acp.label('默认智能体', 'Default agent')}</option>
          {ui.agents.map(agent => (
            <option key={agent.id} value={agent.id}>{agent.title || agent.id}</option>
          ))}
        </select>
      </div>
      <textarea
        className="ntr-asst-input"
        aria-label={acp.label('任务内容', 'Task description')}
        style={{ minHeight: 54 }}
        disabled={busy}
        value={task}
        placeholder={acp.label('描述要派发给该项目的任务（会在对应工作区新建真实对话）', 'Describe the task (creates a visible conversation in the target workspace)')}
        onChange={event => {
          setTask(event.target.value)
          setError(undefined)
        }}
      />
      {error !== undefined && (
        <div className="ntr-asst-detail" style={{ color: 'var(--dsw-alias-state-error-primary, #c93b37)' }} role="alert">
          {error}
        </div>
      )}
      <div className="ntr-asst-composer-bar">
        <span className="ntr-asst-detail">
          {acp.label('任务会出现在对应项目的左侧会话列表', 'Runs as a top-level conversation in the workspace sidebar')}
        </span>
        <button
          type="button"
          className="ntr-asst-btn is-primary"
          disabled={busy || task.trim() === '' || effectiveWorkspaceId === ''}
          onClick={() => { void handleSubmit() }}
        >
          {busy ? acp.label('派发中…', 'Dispatching…') : acp.label('派发任务', 'Dispatch')}
        </button>
      </div>
    </div>
  )
}

export function AssistantInbox({ acp, ui, snapshot, onOpenSession, compact = false }: AssistantInboxProps) {
  ensureAcpStyle()
  const [showArchived, setShowArchived] = useState(false)
  const [dispatchOpen, setDispatchOpen] = useState(false)

  const assistantAsks: PendingPermission[] = (snapshot?.assistantPermissions ?? []).map(pendingPermissionFrom)
  const acpPermissions = ui.permissions
  const acpElicitations = ui.elicitations
  const items = snapshot?.items ?? []
  const nativeAttention = items.filter(item => item.source === 'native' && item.status === 'attention' && !item.archived)

  const hasDeadline =
    assistantAsks.some(ask => ask.deadlineAt !== undefined)
    || acpPermissions.some(ask => ask.deadlineAt !== undefined)
    || acpElicitations.some(ask => ask.deadlineAt !== undefined)
  const now = useDeadlineClock(hasDeadline)

  const visibleItems = showArchived ? items : items.filter(item => !item.archived)
  const archivedCount = items.filter(item => item.archived).length
  const tasks = snapshot?.tasks ?? []
  const unreadResults = items.filter(
    item => !item.archived && item.unread && (item.status === 'finished' || item.status === 'failed' || item.status === 'aborted'),
  )
  const attentionTotal = assistantAsks.length + acpPermissions.length + acpElicitations.length + nativeAttention.length

  const titleByDshId = new Map<string, string>()
  for (const item of items) titleByDshId.set(item.sessionId, item.title)

  const handleClearResults = (): void => {
    void acp.assistant.clearResults(unreadResults.map(item => ({ sessionId: item.sessionId, cursorAt: item.updatedAt })))
  }

  return (
    <>
      <section className="ntr-asst-section" aria-label={acp.label('待处理审批与提问', 'Pending approvals and questions')}>
        <div className="ntr-asst-section-head">
          <h3 className="ntr-asst-section-title">
            {acp.label('待处理审批', 'Pending approvals')}
            {attentionTotal > 0 && <span className="ntr-asst-pill is-attention">{attentionTotal}</span>}
          </h3>
        </div>

        {attentionTotal === 0 ? (
          <div className="ntr-asst-empty">
            {acp.label('当前没有待处理的审批或提问', 'No pending approvals or questions')}
          </div>
        ) : (
          <div className="ntr-asst-list">
            {assistantAsks.map(ask => (
              <div key={ask.requestId} className="ntr-asst-inline-ask">
                <div className="ntr-asst-row-meta">
                  <span className="ntr-asst-pill is-attention">{acp.label('助理会话', 'Assistant session')}</span>
                </div>
                {ask.questions === undefined
                  ? <PermissionAskCard acp={acp} permission={ask} now={now} />
                  : <PermissionQuestionCard acp={acp} permission={ask} now={now} />}
              </div>
            ))}

            {acpPermissions.map(ask => {
              const targetId = ask.dshSessionId
              const sessionTitle = targetId === undefined ? ask.sessionId : (titleByDshId.get(targetId) ?? targetId)
              return (
                <div key={ask.requestId} className="ntr-asst-inline-ask">
                  <div className="ntr-asst-row-top">
                    <span className="ntr-asst-pill">ACP</span>
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }}>
                      {sessionTitle}
                    </span>
                    {targetId !== undefined && (
                      <button type="button" className="ntr-asst-btn is-quiet" onClick={() => onOpenSession(targetId)}>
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
                    <span className="ntr-asst-pill">ACP</span>
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }}>
                      {sessionTitle}
                    </span>
                    {targetId !== undefined && (
                      <button type="button" className="ntr-asst-btn is-quiet" onClick={() => onOpenSession(targetId)}>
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
        )}
      </section>

      <section className="ntr-asst-section" aria-label={acp.label('派发任务', 'Dispatched tasks')}>
        <div className="ntr-asst-section-head">
          <h3 className="ntr-asst-section-title">
            {acp.label('派发任务', 'Project tasks')}
            {tasks.length > 0 && <span className="ntr-asst-pill">{tasks.length}</span>}
          </h3>
          <button type="button" className="ntr-asst-btn" onClick={() => setDispatchOpen(open => !open)}>
            {dispatchOpen ? acp.label('收起', 'Hide') : acp.label('派发新任务', 'New task')}
          </button>
        </div>

        {dispatchOpen && (
          <AssistantDispatchForm
            acp={acp}
            ui={ui}
            snapshot={snapshot}
            onDispatched={() => setDispatchOpen(false)}
          />
        )}

        {tasks.length > 0 && (
          <div className="ntr-asst-list">
            {tasks.slice(0, compact ? 4 : 12).map(task => (
              <article key={task.id} className="ntr-asst-card">
                <div className="ntr-asst-row-top">
                  <span className={`ntr-asst-dot ${dotTone(task.status)}`} aria-hidden="true" />
                  <button
                    type="button"
                    className="ntr-asst-row-link"
                    title={task.title}
                    onClick={() => onOpenSession(task.sessionId)}
                  >
                    {task.title}
                  </button>
                  <button type="button" className="ntr-asst-btn is-quiet" onClick={() => onOpenSession(task.sessionId)}>
                    {acp.label('打开', 'Open')}
                  </button>
                </div>
                <div className="ntr-asst-row-meta">
                  <span className="ntr-asst-pill">{task.workspaceTitle}</span>
                  <span>{taskStatusLabel(acp, task.status)}</span>
                  <span>{task.agentId}</span>
                </div>
                {task.summary !== undefined && (
                  <div className="ntr-asst-detail">{task.summary}</div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="ntr-asst-section" aria-label={acp.label('会话聚合', 'Aggregated sessions')}>
        <div className="ntr-asst-section-head">
          <h3 className="ntr-asst-section-title">
            {acp.label('会话聚合', 'Sessions')}
            <span className="ntr-asst-pill">{visibleItems.length}</span>
          </h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {unreadResults.length > 0 && (
              <button type="button" className="ntr-asst-btn is-quiet" onClick={handleClearResults}>
                {acp.label('全部标为已读', 'Mark all read')}
              </button>
            )}
            {archivedCount > 0 && !compact && (
              <button type="button" className="ntr-asst-btn is-quiet" onClick={() => setShowArchived(prev => !prev)}>
                {showArchived
                  ? acp.label('隐藏已归档', 'Hide archived')
                  : acp.label(`显示已归档 (${String(archivedCount)})`, `Show archived (${String(archivedCount)})`)}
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
            {visibleItems.map(item => {
              const isResult = item.status === 'finished' || item.status === 'failed' || item.status === 'aborted'
              const time = formatTime(acp, item.updatedAt)
              const openable = item.openable !== false
              const displayTitle = item.source === 'native' && item.title === item.sessionId
                ? acp.label('未命名会话', 'Untitled chat')
                : item.title
              return (
                <article key={`${item.source}-${item.sessionId}`} className={`ntr-asst-card${item.status === 'attention' ? ' is-attention' : ''}`}>
                  <div className="ntr-asst-row-top">
                    <span className={`ntr-asst-dot ${dotTone(item.status)}`} aria-hidden="true" />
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
                      <span
                        className="ntr-asst-row-link"
                        style={{ cursor: 'default' }}
                        title={item.title}
                      >
                        {displayTitle}
                      </span>
                    )}
                    {item.unread && isResult && (
                      <button
                        type="button"
                        className="ntr-asst-btn is-quiet"
                        onClick={() => { void acp.assistant.dismiss(item.sessionId, item.updatedAt) }}
                      >
                        {acp.label('已读', 'Mark read')}
                      </button>
                    )}
                    {openable && (
                      <button type="button" className="ntr-asst-btn is-quiet" onClick={() => onOpenSession(item.sessionId)}>
                        {acp.label('打开', 'Open')}
                      </button>
                    )}
                  </div>
                  <div className="ntr-asst-row-meta">
                    <span className="ntr-asst-pill">{kindLabel(acp, item)}</span>
                    <span>{statusLabel(acp, item.status)}</span>
                    {item.workspaceTitle !== undefined && <span>{item.workspaceTitle}</span>}
                    {time !== '' && <span>{time}</span>}
                  </div>
                  {item.statusDetail !== undefined && (
                    <div className="ntr-asst-detail">{item.statusDetail}</div>
                  )}
                </article>
              )
            })}
          </div>
        )}
      </section>
    </>
  )
}
