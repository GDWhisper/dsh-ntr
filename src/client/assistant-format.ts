/**
 * Shared formatting helpers for the assistant drawer, task cards, and activity
 * timeline. Pure functions over `acp.label`; no React state.
 */
import type { AcpStore } from './store.ts'
import type {
  AssistantChannel,
  AssistantSessionItem,
  AssistantSessionStatus,
  AssistantTaskStatus,
  AssistantTaskView,
} from '../protocol/assistant.ts'

export function formatAssistantTime(acp: AcpStore, timestamp: number, now: number = Date.now()): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return ''
  const diffSec = Math.max(0, Math.floor((now - timestamp) / 1000))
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

export function formatAssistantDuration(acp: AcpStore, ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ''
  const sec = Math.floor(ms / 1000)
  if (sec < 60) return acp.label(`${String(Math.max(1, sec))} 秒`, `${String(Math.max(1, sec))}s`)
  const mins = Math.floor(sec / 60)
  if (mins < 60) return acp.label(`${String(mins)} 分钟`, `${String(mins)}m`)
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) {
    const remMins = mins % 60
    return remMins === 0
      ? acp.label(`${String(hrs)} 小时`, `${String(hrs)}h`)
      : acp.label(`${String(hrs)} 小时 ${String(remMins)} 分钟`, `${String(hrs)}h ${String(remMins)}m`)
  }
  const days = Math.floor(hrs / 24)
  return acp.label(`${String(days)} 天`, `${String(days)}d`)
}

export function formatAssistantClock(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return ''
  const date = new Date(timestamp)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

export function assistantDayKey(timestamp: number): string {
  const date = new Date(timestamp)
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1)}-${String(date.getDate())}`
}

export function assistantDayLabel(acp: AcpStore, timestamp: number, now: number = Date.now()): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return ''
  const startOfDay = (value: number): number => {
    const date = new Date(value)
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  }
  const diffDays = Math.round((startOfDay(now) - startOfDay(timestamp)) / 86_400_000)
  if (diffDays === 0) return acp.label('今天', 'Today')
  if (diffDays === 1) return acp.label('昨天', 'Yesterday')
  const date = new Date(timestamp)
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function formatAssistantTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens < 0) return '0'
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(tokens >= 10_000 ? 0 : 1)}k`
  return String(Math.round(tokens))
}

export function assistantStatusLabel(acp: AcpStore, status: AssistantSessionStatus): string {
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

export function assistantTaskStatusLabel(acp: AcpStore, status: AssistantTaskStatus): string {
  switch (status) {
    case 'running': return acp.label('运行中', 'Running')
    case 'finished': return acp.label('已完成', 'Finished')
    case 'failed': return acp.label('失败', 'Failed')
    case 'aborted': return acp.label('已中止', 'Aborted')
  }
}

export function assistantDotTone(status: AssistantSessionStatus | AssistantTaskStatus): string {
  if (status === 'attention') return 'is-attention'
  if (status === 'failed') return 'is-failed'
  if (status === 'finished') return 'is-finished'
  if (status === 'running' || status === 'waiting') return 'is-running'
  return ''
}

export function assistantKindLabel(acp: AcpStore, item: AssistantSessionItem): string {
  if (item.kind === 'delegated-child') return acp.label('子任务', 'Subtask')
  if (item.source === 'native') return acp.label('原生', 'Native')
  return 'ACP'
}

export function assistantChannelLabel(acp: AcpStore, channel: AssistantChannel | undefined): string | undefined {
  if (channel === 'acp') return 'ACP'
  if (channel === 'native') return acp.label('原生', 'Native')
  return undefined
}

/** Unread terminal result rows eligible for read receipts / bulk dismissal. */
export function isUnreadAssistantResult(item: AssistantSessionItem | undefined): item is AssistantSessionItem {
  return item !== undefined
    && !item.archived
    && item.unread
    && (item.status === 'finished' || item.status === 'failed' || item.status === 'aborted')
}

/** Deduplicated unread task items matching a tracked task's current status. */
export function unreadAssistantTaskItems(
  tasks: readonly AssistantTaskView[],
  items: readonly AssistantSessionItem[],
): AssistantSessionItem[] {
  const itemBySessionId = new Map(items.map(item => [item.sessionId, item]))
  const seen = new Set<string>()
  return tasks.flatMap(task => {
    if (seen.has(task.sessionId)) return []
    const item = itemBySessionId.get(task.sessionId)
    if (!isUnreadAssistantResult(item) || task.status !== item.status) return []
    seen.add(task.sessionId)
    return [item]
  })
}
