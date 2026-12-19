/**
 * Pure patch and record helpers used by `AcpStore.foldEvent` (and
 * `loadTranscript`). No store references, no host callbacks, no side effects:
 * every guard and ordering invariant stays in `AcpStore`.
 */

import type { AcpEvent, AcpReleaseCause } from '../../protocol.ts'
import type { SaveBanner } from './save-gate.ts'
import type { UiState } from './state.ts'

/** Replace matching items with `next`, or append `next` when none match. */
export function upsertById<T>(items: readonly T[], match: (item: T) => boolean, next: T): T[] {
  return items.some(match) ? items.map(item => (match(item) ? next : item)) : [...items, next]
}

/** Replace matching items with `next`, keeping `items` identity when none match. */
export function replaceById<T>(items: readonly T[], match: (item: T) => boolean, next: T): T[] {
  return items.some(match) ? items.map(item => (match(item) ? next : item)) : (items as T[])
}

/** Build the persistent page-top banner for a hot-reload delay notice. */
export function hmrDelayBanner(
  eventText: string,
  label: (zh: string, en: string) => string,
  at: number,
): SaveBanner {
  const retryFailure = eventText.includes('retry failed') || eventText.includes('did not start')
  return {
    key: 'hmr-delay',
    source: 'hmr-delay',
    level: 'error',
    title: label('热重载被延迟', 'Hot reload delayed'),
    body: retryFailure
      ? label('热重载重试失败，配置会在本轮对话结束后重新加载。', 'The hot-reload retry failed. The configuration will reload when this turn ends.')
      : label('对话仍在进行，配置热重载已延迟；回合结束后会自动重新加载。', 'A turn is still running, so the configuration reload is delayed. It will reload when the turn ends.'),
    at,
    actions: ['dismiss'],
  }
}

/**
 * Runtime-log entry spec for a `session/released` cause. `idle`, `manual` and
 * `archived` return `undefined` so expected transitions stay silent.
 */
export function sessionReleasedLog(
  cause: AcpReleaseCause,
  label: (zh: string, en: string) => string,
): { level: 'info' | 'error'; text: string } | undefined {
  if (cause === 'workspace') {
    return {
      level: 'info',
      text: label(
        'agent 为切换工作区重启，会话已挂起；再次发送消息将自动恢复。',
        'agent restarted for its workspace; the session is paused and will resume on your next message.',
      ),
    }
  }
  if (cause === 'resume-failed') {
    return {
      level: 'error',
      text: label(
        '会话恢复失败；再次发送消息将重试恢复。',
        'session resume failed; your next message will retry it.',
      ),
    }
  }
  if (cause === 'stalled') {
    return {
      level: 'error',
      text: label(
        'agent 未响应卡死的回合，会话已挂起；再次发送消息将自动恢复。',
        'agent did not acknowledge the stalled turn; the session is paused and will resume on your next message.',
      ),
    }
  }
  if (cause === 'died') {
    return {
      level: 'error',
      text: label(
        'agent 进程已退出，会话已挂起；再次发送消息将自动恢复。',
        'agent process died; the session is paused and will resume on your next message.',
      ),
    }
  }
  return undefined
}

/**
 * Fold one `turn/metrics` frame into `burstStats`, returning `undefined` when
 * a late live frame would regress an already-finalized turn with the same id.
 */
export function nextBurstStats(
  burstStats: UiState['burstStats'],
  event: Extract<AcpEvent, { type: 'turn/metrics' }>,
): UiState['burstStats'] | undefined {
  const prior = burstStats[event.sessionId]
  if (event.final === false && prior !== undefined && prior.final === true && prior.turnId === event.turnId) {
    return undefined
  }
  return {
    ...burstStats,
    [event.sessionId]: {
      outputTokens: event.outputTokens,
      burstMs: event.burstMs,
      turnId: event.turnId,
      final: event.final,
    },
  }
}
