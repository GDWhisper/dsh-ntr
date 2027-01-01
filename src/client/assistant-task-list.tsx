/**
 * Assistant task list for the activity drawer: running-first ordering, elapsed
 * and relative times, original ask excerpt, model/role metadata, unread result
 * highlight, completion-notice state, and inline follow-up / stop / nudge
 * actions.
 */
import { useState } from 'react'
import type { AcpStore } from './store.ts'
import type { AssistantSessionItem, AssistantSnapshot, AssistantTaskView } from '../protocol/assistant.ts'
import { assistantTaskNoticeState, sortAssistantTasks } from '../protocol/assistant-activity.ts'
import {
  assistantChannelLabel,
  assistantDotTone,
  assistantTaskStatusLabel,
  formatAssistantDuration,
  formatAssistantTime,
  isUnreadAssistantResult,
  unreadAssistantTaskItems,
} from './assistant-format.ts'
import { useAssistantClock } from './assistant-activity.tsx'

function taskModelLabel(task: AssistantTaskView): string | undefined {
  if (task.model === undefined || task.model === '') return undefined
  return task.provider !== undefined && task.provider !== '' ? `${task.provider}/${task.model}` : task.model
}

function AssistantTaskCard({
  acp,
  task,
  item,
  messages,
  now,
  onOpenSession,
}: {
  acp: AcpStore
  task: AssistantTaskView
  item: AssistantSessionItem | undefined
  messages: AssistantSnapshot['messages']
  now: number
  onOpenSession: (sessionId: string) => void
}) {
  const [followUpOpen, setFollowUpOpen] = useState(false)
  const [followUpText, setFollowUpText] = useState('')
  const [busy, setBusy] = useState<'stop' | 'followup' | 'nudge' | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)

  const unreadItem = item !== undefined && isUnreadAssistantResult(item) && task.status === item.status
    ? item
    : undefined
  const noticeState = assistantTaskNoticeState(task, messages)
  const running = task.status === 'running'
  const elapsed = running ? formatAssistantDuration(acp, Math.max(0, now - task.createdAt)) : ''
  const timeLabel = formatAssistantTime(acp, task.finishedAt ?? task.updatedAt, now)
  const modelLabel = taskModelLabel(task)
  const channelLabel = assistantChannelLabel(acp, task.channel)
  const askText = task.task.trim()

  const handleStop = async (): Promise<void> => {
    if (busy !== undefined) return
    setBusy('stop')
    setError(undefined)
    try {
      const res = await acp.assistant.stopTask(task.sessionId)
      if (!res.ok) setError(res.message)
    } finally {
      setBusy(undefined)
    }
  }

  const handleFollowUp = async (): Promise<void> => {
    if (busy !== undefined) return
    const message = followUpText.trim()
    if (message === '') return
    setBusy('followup')
    setError(undefined)
    try {
      const res = await acp.assistant.followUpTask(task.sessionId, message)
      if (!res.ok) {
        setError(res.message)
        return
      }
      setFollowUpText('')
      setFollowUpOpen(false)
    } finally {
      setBusy(undefined)
    }
  }

  const handleNudge = async (): Promise<void> => {
    if (busy !== undefined) return
    setBusy('nudge')
    setError(undefined)
    try {
      const text = acp.label(
        `跟进一下任务「${task.title}」：看看它的最新结果，需要的话继续推进。`,
        `Follow up on task "${task.title}": check the latest result and continue if needed.`,
      )
      const res = await acp.assistant.sendPrompt(text)
      if (!res.ok) setError(res.message)
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <article className={`ntr-asst-card${unreadItem !== undefined ? ' is-unread' : ''}`}>
      <div className="ntr-asst-row-top">
        <span className={`ntr-asst-dot ${assistantDotTone(task.status)}`} aria-hidden="true" />
        {unreadItem !== undefined && (
          <span className="ntr-asst-unread-dot" role="img" aria-label={acp.label('有新结果', 'New result')} />
        )}
        <button
          type="button"
          className="ntr-asst-row-link"
          title={task.title}
          onClick={() => onOpenSession(task.sessionId)}
        >
          {task.title}
        </button>
        {unreadItem !== undefined && (
          <button
            type="button"
            className="ntr-asst-receipt-link"
            onClick={() => { void acp.assistant.dismiss(unreadItem.sessionId, unreadItem.updatedAt) }}
          >
            {acp.label('已读', 'Read')}
          </button>
        )}
        <button type="button" className="ntr-asst-receipt-link" onClick={() => onOpenSession(task.sessionId)}>
          {acp.label('打开', 'Open')}
        </button>
      </div>
      <div className="ntr-asst-row-meta">
        <span className="ntr-asst-pill">{task.workspaceTitle}</span>
        <span>{assistantTaskStatusLabel(acp, task.status)}</span>
        {task.roleId !== undefined && task.roleId !== '' && (
          <span className="ntr-asst-pill">{task.roleId}</span>
        )}
        {channelLabel !== undefined && <span className="ntr-asst-pill">{channelLabel}</span>}
        <span>{task.agentId}</span>
        {modelLabel !== undefined && <span>{modelLabel}</span>}
        {running && elapsed !== '' && (
          <span>{acp.label(`已运行 ${elapsed}`, `Running ${elapsed}`)}</span>
        )}
        {!running && timeLabel !== '' && <span>{timeLabel}</span>}
        {noticeState === 'notified' && (
          <span className="ntr-asst-pill">{acp.label('已通知助理', 'Notified assistant')}</span>
        )}
        {noticeState === 'replied' && (
          <span className="ntr-asst-pill is-finished">{acp.label('助理已回复', 'Assistant replied')}</span>
        )}
      </div>
      {askText !== '' && (
        <div className="ntr-asst-task-ask" title={task.task}>{askText}</div>
      )}
      {task.summary !== undefined && task.summary !== '' && (
        <div className="ntr-asst-detail">{task.summary}</div>
      )}
      <div className="ntr-asst-task-actions">
        {running && (
          <button
            type="button"
            className="ntr-asst-btn is-quiet"
            disabled={busy !== undefined}
            onClick={() => { void handleStop() }}
          >
            {busy === 'stop' ? acp.label('停止中…', 'Stopping…') : acp.label('停止', 'Stop')}
          </button>
        )}
        <button
          type="button"
          className="ntr-asst-btn is-quiet"
          aria-expanded={followUpOpen}
          onClick={() => setFollowUpOpen(prev => !prev)}
        >
          {acp.label('留言', 'Message')}
        </button>
        <button
          type="button"
          className="ntr-asst-btn is-quiet"
          disabled={busy !== undefined || running}
          onClick={() => { void handleNudge() }}
        >
          {busy === 'nudge' ? acp.label('通知中…', 'Notifying…') : acp.label('让助理跟进', 'Ask assistant to follow up')}
        </button>
      </div>
      {followUpOpen && (
        <div className="ntr-asst-followup">
          <textarea
            className="ntr-asst-followup-input"
            value={followUpText}
            rows={2}
            aria-label={acp.label(`给任务「${task.title}」留言`, `Message task "${task.title}"`)}
            placeholder={acp.label('给这个任务追加一句要求或补充…', 'Add a requirement or follow-up for this task…')}
            onChange={event => setFollowUpText(event.target.value)}
          />
          <div className="ntr-asst-followup-actions">
            <button
              type="button"
              className="ntr-asst-btn"
              disabled={busy !== undefined || followUpText.trim() === ''}
              onClick={() => { void handleFollowUp() }}
            >
              {busy === 'followup' ? acp.label('发送中…', 'Sending…') : acp.label('发送留言', 'Send message')}
            </button>
            <button
              type="button"
              className="ntr-asst-btn is-quiet"
              onClick={() => setFollowUpOpen(false)}
            >
              {acp.label('取消', 'Cancel')}
            </button>
          </div>
        </div>
      )}
      {error !== undefined && (
        <div className="ntr-asst-detail is-error" role="alert">{error}</div>
      )}
    </article>
  )
}

/** Sorted assistant task section with bulk read receipts. */
export function AssistantTaskList({
  acp,
  snapshot,
  onOpenSession,
}: {
  acp: AcpStore
  snapshot: AssistantSnapshot | undefined
  onOpenSession: (sessionId: string) => void
}) {
  const tasks = snapshot?.tasks ?? []
  const items = snapshot?.items ?? []
  const ordered = sortAssistantTasks(tasks)
  const unreadTaskItems = unreadAssistantTaskItems(tasks, items)
  const now = useAssistantClock(tasks.some(task => task.status === 'running'))
  const itemBySessionId = new Map(items.map(item => [item.sessionId, item]))

  const handleClearTaskResults = (): void => {
    void acp.assistant.clearResults(
      unreadTaskItems.map(item => ({ sessionId: item.sessionId, cursorAt: item.updatedAt })),
    )
  }

  return (
    <section className="ntr-asst-section" aria-label={acp.label('助理跟进中的任务', 'Tasks dispatched by assistant')}>
      <div className="ntr-asst-section-head">
        <h3 className="ntr-asst-section-title">{acp.label('助理跟进中的任务', 'Assistant tasks')}</h3>
        {unreadTaskItems.length > 0 && (
          <button type="button" className="ntr-asst-btn is-quiet" onClick={handleClearTaskResults}>
            {acp.label('全部已读', 'Mark all read')}
          </button>
        )}
      </div>

      {snapshot === undefined ? (
        <div className="ntr-asst-empty" role="status">
          {acp.label('正在加载任务状态…', 'Loading task status…')}
        </div>
      ) : ordered.length === 0 ? (
        <div className="ntr-asst-empty">
          {acp.label(
            '当前没有助理派发的后台任务，有事直接跟助理说就行',
            'No background tasks yet — just ask the assistant when you need something done',
          )}
        </div>
      ) : (
        <div className="ntr-asst-list">
          {ordered.map(task => (
            <AssistantTaskCard
              key={task.id}
              acp={acp}
              task={task}
              item={itemBySessionId.get(task.sessionId)}
              messages={snapshot.messages}
              now={now}
              onOpenSession={onOpenSession}
            />
          ))}
        </div>
      )}
    </section>
  )
}
