/**
 * Activity sidebar pieces beyond the summary block: the assistant's live state
 * strip, the context occupancy/compaction meter, and the bounded activity
 * timeline with kind filters, search, and day grouping.
 */
import { useEffect, useState } from 'react'
import type { AcpStore, UiState } from './store.ts'
import type { AssistantChatMessage, AssistantSnapshot } from '../protocol/assistant.ts'
import type { AssistantActivityEvent } from '../protocol/assistant-activity.ts'
import {
  assistantDayKey,
  assistantDayLabel,
  assistantTaskStatusLabel,
  formatAssistantClock,
  formatAssistantTime,
  formatAssistantTokenCount,
} from './assistant-format.ts'

const ASSISTANT_CLOCK_TICK_MS = 30_000

/** Ticking clock for relative times and running-task durations (30s cadence). */
export function useAssistantClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, ASSISTANT_CLOCK_TICK_MS)
    return () => { clearInterval(timer) }
  }, [active])
  return now
}

/** Live "what the assistant is doing right now" strip at the top of the drawer. */
export function AssistantNowStrip({
  acp,
  ui,
  snapshot,
}: {
  acp: AcpStore
  ui: UiState
  snapshot: AssistantSnapshot | undefined
}) {
  const now = useAssistantClock(true)
  const messages = snapshot?.messages ?? []
  let streaming: AssistantChatMessage | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg !== undefined && msg.status === 'streaming') {
      streaming = msg
      break
    }
  }
  const busy = ui.assistantBusy === true || streaming !== undefined
  let stateLabel: string
  if (streaming !== undefined) {
    if (streaming.activity === 'tool') {
      const toolLabel = streaming.activityLabel
      stateLabel = toolLabel !== undefined && toolLabel !== ''
        ? acp.label(`正在调用工具：${toolLabel}`, `Running tool: ${toolLabel}`)
        : acp.label('正在调用工具…', 'Running a tool…')
    } else if (streaming.activity === 'waking') {
      stateLabel = acp.label('正在唤醒助理…', 'Waking the assistant…')
    } else {
      stateLabel = acp.label('正在思考…', 'Thinking…')
    }
  } else if (busy) {
    stateLabel = acp.label('助理正在处理…', 'Assistant is working…')
  } else {
    const lastTurnAt = snapshot?.contextStatus?.lastTurnAt
    const lastTime = lastTurnAt === undefined ? '' : formatAssistantTime(acp, lastTurnAt, now)
    stateLabel = lastTime === ''
      ? acp.label('空闲', 'Idle')
      : acp.label(`空闲 · 上次活动 ${lastTime}`, `Idle · last active ${lastTime}`)
  }
  const pendingNotices = snapshot?.pendingNoticeCount ?? 0
  return (
    <div
      className={`ntr-asst-now${busy ? ' is-busy' : ''}`}
      role="group"
      aria-label={acp.label('助理当前状态', 'Assistant status')}
    >
      <span className={`ntr-asst-dot ${busy ? 'is-running' : ''}`} aria-hidden="true" />
      <span className="ntr-asst-now-text">{stateLabel}</span>
      {pendingNotices > 0 && (
        <span className="ntr-asst-pill is-attention">
          {acp.label(`${String(pendingNotices)} 条通知待送达`, `${String(pendingNotices)} notices queued`)}
        </span>
      )}
    </div>
  )
}

/** Compact context-occupancy meter plus compaction / cold-wake flags. */
export function AssistantContextStrip({
  acp,
  snapshot,
}: {
  acp: AcpStore
  snapshot: AssistantSnapshot | undefined
}) {
  const status = snapshot?.contextStatus
  if (status === undefined) return null
  const threshold = status.compactionThresholdTokens
  const hasMeter = Number.isFinite(threshold) && threshold > 0 && Number.isFinite(status.estimatedTokens)
  const showFlags = status.compacting || status.coldWakePending
  if (!hasMeter && !showFlags) return null
  const ratio = hasMeter ? Math.min(1, Math.max(0, status.estimatedTokens / threshold)) : 0
  const percent = Math.round(ratio * 100)
  return (
    <div className="ntr-asst-ctx" role="group" aria-label={acp.label('上下文状态', 'Context status')}>
      {hasMeter && (
        <div className="ntr-asst-ctx-row">
          <span className="ntr-asst-ctx-label">{acp.label('上下文', 'Context')}</span>
          <span
            className="ntr-asst-ctx-bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-label={acp.label('上下文占用', 'Context usage')}
          >
            <span
              className={`ntr-asst-ctx-fill${ratio >= 0.8 ? ' is-high' : ''}`}
              style={{ width: `${String(percent)}%` }}
            />
          </span>
          <span className="ntr-asst-ctx-value">
            {`${formatAssistantTokenCount(status.estimatedTokens)} / ${formatAssistantTokenCount(threshold)} tokens`}
          </span>
        </div>
      )}
      {status.compacting && (
        <span className="ntr-asst-pill is-running">{acp.label('正在压缩…', 'Compacting…')}</span>
      )}
      {status.coldWakePending && (
        <span className="ntr-asst-pill is-attention">{acp.label('冷唤醒待处理', 'Cold wake pending')}</span>
      )}
    </div>
  )
}

/** Memory-document update status (global + most recently updated projects). */
export function AssistantMemoryStrip({
  acp,
  snapshot,
}: {
  acp: AcpStore
  snapshot: AssistantSnapshot | undefined
}) {
  const status = snapshot?.memoryStatus
  const now = useAssistantClock(true)
  if (status === undefined || !status.enabled) return null
  const parts: string[] = []
  if (status.globalUpdatedAt !== undefined) {
    const time = formatAssistantTime(acp, status.globalUpdatedAt, now)
    parts.push(acp.label(`全局 ${time}`, `Global ${time}`))
  }
  const projects = (status.projects ?? []).filter(project => project.updatedAt !== undefined)
  for (const project of projects.slice(0, 3)) {
    const name = project.workspaceTitle ?? project.workspaceId
    const time = formatAssistantTime(acp, project.updatedAt ?? 0, now)
    parts.push(acp.label(`项目 ${name} ${time}`, `Project ${name} ${time}`))
  }
  if (projects.length > 3) {
    parts.push(acp.label(`另有 ${String(projects.length - 3)} 个项目`, `${String(projects.length - 3)} more projects`))
  }
  if (parts.length === 0) return null
  return (
    <div className="ntr-asst-memory" role="group" aria-label={acp.label('记忆状态', 'Memory status')}>
      <span className="ntr-asst-memory-label">{acp.label('记忆', 'Memory')}</span>
      {parts.map(part => (
        <span key={part} className="ntr-asst-pill">{part}</span>
      ))}
    </div>
  )
}

export type AssistantActivityFilter = 'all' | 'tasks' | 'summary' | 'memory'

function matchesActivityFilter(event: AssistantActivityEvent, filter: AssistantActivityFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'tasks') return event.kind.startsWith('task-')
  if (filter === 'summary') return event.kind === 'summary-updated'
  return event.kind === 'memory-updated'
}

function matchesActivityQuery(event: AssistantActivityEvent, query: string): boolean {
  if (query === '') return true
  const haystack = [event.title, event.detail, event.workspaceTitle, event.agentId]
    .filter((part): part is string => part !== undefined && part !== '')
    .join('\n')
    .toLowerCase()
  return haystack.includes(query)
}

function eventKindLabel(acp: AcpStore, event: AssistantActivityEvent): string {
  switch (event.kind) {
    case 'task-dispatched': return acp.label('派出任务', 'Task dispatched')
    case 'task-followup': return acp.label('追加指令', 'Follow-up sent')
    case 'task-attention': return acp.label('等待确认', 'Needs confirmation')
    case 'task-settled':
      return event.status === undefined
        ? acp.label('任务结束', 'Task settled')
        : assistantTaskStatusLabel(acp, event.status)
    case 'task-notice': return acp.label('已通知助理', 'Notified assistant')
    case 'summary-updated': return acp.label('自动摘要已更新', 'Auto summary updated')
    case 'memory-updated': return acp.label('记忆已更新', 'Memory updated')
  }
}

function eventDetailText(acp: AcpStore, event: AssistantActivityEvent): string {
  if (event.kind === 'summary-updated') {
    return event.turns === undefined
      ? ''
      : acp.label(`已摘要 ${String(event.turns)} 轮`, `${String(event.turns)} turns summarized`)
  }
  if (event.kind === 'memory-updated') {
    if (event.scope === 'project') {
      return event.title === undefined
        ? acp.label('项目记忆', 'Project memory')
        : acp.label(`项目记忆 · ${event.title}`, `Project memory · ${event.title}`)
    }
    return acp.label('全局记忆', 'Global memory')
  }
  return event.detail ?? ''
}

function eventDotTone(event: AssistantActivityEvent): string {
  if (event.kind === 'task-attention') return 'is-attention'
  if (event.kind === 'task-settled') {
    if (event.status === 'failed') return 'is-failed'
    if (event.status === 'finished') return 'is-finished'
    if (event.status === 'aborted') return 'is-attention'
    return ''
  }
  if (event.kind === 'task-dispatched' || event.kind === 'task-followup') return 'is-running'
  return ''
}

interface ActivityDayGroup {
  key: string
  at: number
  events: AssistantActivityEvent[]
}

function groupActivityByDay(events: readonly AssistantActivityEvent[]): ActivityDayGroup[] {
  const groups: ActivityDayGroup[] = []
  for (const event of events) {
    const key = assistantDayKey(event.at)
    const last = groups[groups.length - 1]
    if (last !== undefined && last.key === key) last.events.push(event)
    else groups.push({ key, at: event.at, events: [event] })
  }
  return groups
}

/** Bounded activity timeline with kind filters, search, and day grouping. */
export function AssistantActivityFeed({
  acp,
  snapshot,
  onOpenSession,
}: {
  acp: AcpStore
  snapshot: AssistantSnapshot | undefined
  onOpenSession: (sessionId: string) => void
}) {
  const [filter, setFilter] = useState<AssistantActivityFilter>('all')
  const [query, setQuery] = useState('')
  const events = snapshot?.activityEvents ?? []
  const now = useAssistantClock(events.length > 0)
  const normalizedQuery = query.trim().toLowerCase()
  const filtered = events
    .filter(event => matchesActivityFilter(event, filter) && matchesActivityQuery(event, normalizedQuery))
    .sort((a, b) => b.at - a.at)
  const groups = groupActivityByDay(filtered)
  const filterOptions: Array<{ value: AssistantActivityFilter; label: string }> = [
    { value: 'all', label: acp.label('全部', 'All') },
    { value: 'tasks', label: acp.label('任务', 'Tasks') },
    { value: 'summary', label: acp.label('摘要', 'Summary') },
    { value: 'memory', label: acp.label('记忆', 'Memory') },
  ]
  return (
    <section className="ntr-asst-section" aria-label={acp.label('动态时间线', 'Activity timeline')}>
      <div className="ntr-asst-section-head">
        <h3 className="ntr-asst-section-title">{acp.label('最近动态', 'Recent activity')}</h3>
        <span className="ntr-asst-detail">{acp.label('只读', 'Read-only')}</span>
      </div>
      <div className="ntr-asst-act-controls">
        <div className="ntr-asst-act-filters" role="group" aria-label={acp.label('动态类型', 'Activity type')}>
          {filterOptions.map(option => (
            <button
              key={option.value}
              type="button"
              className={`ntr-asst-act-filter${filter === option.value ? ' is-on' : ''}`}
              aria-pressed={filter === option.value}
              onClick={() => setFilter(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <input
          type="search"
          className="ntr-asst-act-search"
          value={query}
          placeholder={acp.label('搜索动态…', 'Search activity…')}
          aria-label={acp.label('搜索动态', 'Search activity')}
          onChange={event => setQuery(event.target.value)}
        />
      </div>
      {snapshot === undefined ? (
        <div className="ntr-asst-empty" role="status">
          {acp.label('正在加载动态…', 'Loading activity…')}
        </div>
      ) : events.length === 0 ? (
        <div className="ntr-asst-empty">
          {acp.label(
            '还没有动态。派发任务、自动摘要或记忆更新后会出现在这里',
            'No activity yet — dispatched tasks, summaries, and memory updates will appear here',
          )}
        </div>
      ) : filtered.length === 0 ? (
        <div className="ntr-asst-empty">{acp.label('没有匹配的动态', 'No matching activity')}</div>
      ) : (
        <div className="ntr-asst-act-groups">
          {groups.map(group => (
            <div key={group.key} className="ntr-asst-act-group">
              <div className="ntr-asst-act-day">{assistantDayLabel(acp, group.at, now)}</div>
              <div className="ntr-asst-list">
                {group.events.map(event => {
                  const detail = eventDetailText(acp, event)
                  const sessionId = event.sessionId
                  return (
                    <article key={event.id} className="ntr-asst-card ntr-asst-act-row">
                      <div className="ntr-asst-row-top">
                        <span className={`ntr-asst-dot ${eventDotTone(event)}`} aria-hidden="true" />
                        <span className="ntr-asst-act-time">{formatAssistantClock(event.at)}</span>
                        <span className="ntr-asst-act-kind">{eventKindLabel(acp, event)}</span>
                        {event.title !== undefined && (
                          <span className="ntr-asst-act-title" title={event.title}>{event.title}</span>
                        )}
                        {sessionId !== undefined && (
                          <button
                            type="button"
                            className="ntr-asst-receipt-link"
                            onClick={() => onOpenSession(sessionId)}
                          >
                            {acp.label('打开', 'Open')}
                          </button>
                        )}
                      </div>
                      {(event.workspaceTitle !== undefined || event.agentId !== undefined) && (
                        <div className="ntr-asst-row-meta">
                          {event.workspaceTitle !== undefined && (
                            <span className="ntr-asst-pill">{event.workspaceTitle}</span>
                          )}
                          {event.agentId !== undefined && <span>{event.agentId}</span>}
                        </div>
                      )}
                      {detail !== '' && <div className="ntr-asst-detail">{detail}</div>}
                    </article>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
