import { describe, expect, it } from 'vitest'
import {
  advisorAdviceExcerpt,
  advisorDeliveryLabel,
  advisorDurationText,
  advisorFailureLabel,
  advisorInterventionCount,
  advisorOutcomeLabel,
  advisorPanelSummary,
  advisorPositionText,
  advisorTriggerLabel,
} from '../src/client/advisor-panel.tsx'
import { ADVISOR_PANEL_STYLE } from '../src/client/advisor-panel-style.ts'
import type {
  AcpAdvisorActivity,
  AcpAdvisorSessionState,
  AcpAdvisorSettings,
  AcpAdvisorTrigger,
} from '../src/protocol.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'

const label = (zh: string): string => zh

const BASE_SETTINGS: AcpAdvisorSettings = {
  ...DEFAULT_ADVISOR_SETTINGS,
  enabled: true,
  model: { provider: 'p', model: 'm' },
  showNativeControl: true,
  nativeDefaultEnabled: true,
}
const OFF_DEFAULT: AcpAdvisorSettings = { ...BASE_SETTINGS, nativeDefaultEnabled: false }

function session(overrides: Partial<AcpAdvisorSessionState> = {}): AcpAdvisorSessionState {
  return { eligible: true, visible: true, enabled: true, configured: true, ...overrides }
}

function activity(overrides: Partial<AcpAdvisorActivity> = {}): AcpAdvisorActivity {
  return {
    id: 'a1',
    reviewId: 'r1',
    sessionId: 'chat-1',
    at: Date.UTC(2026, 0, 1, 12, 0, 0),
    phase: 'final',
    trigger: 'step-cadence',
    sessionKind: 'native',
    delivery: 'returned',
    outcome: 'no_concerns',
    durationMs: 42,
    ...overrides,
  }
}

describe('AdvisorPanel helpers', () => {
  it('formats real positions and never invents one', () => {
    expect(advisorPositionText(label, { step: 3 })).toBe('第 3 步')
    expect(advisorPositionText(label, { toolCalls: 5 })).toBe('第 5 次工具调用')
    expect(advisorPositionText(label, { step: 3, toolCalls: 5 })).toBe('第 3 步 / 第 5 次工具调用')
    expect(advisorPositionText(label, { phase: 'consult' })).toBe('按需')
    expect(advisorPositionText(label, { trigger: 'tool-request' })).toBe('按需')
    expect(advisorPositionText(label, {})).toBe('位置未知')
    expect(advisorPositionText(label, { step: 2, toolCalls: 9 })).toBe('第 2 步 / 第 9 次工具调用')
  })

  it('derives summary status precedence, counts and pending totals', () => {
    const trigger: AcpAdvisorTrigger = 'tool-cadence'
    const pending = activity({ id: 'p', reviewId: 'rp', delivery: 'pending_confirmation', outcome: 'advice', advice: 'A', toolCalls: 4 })
    const state = session({
      sessionId: 'chat-1',
      activity: [pending],
      review: { reviewId: 'ra', startedAt: 1, phase: 'mid', trigger, turn: 1, step: 6 },
    })
    const summary = advisorPanelSummary(label, state, BASE_SETTINGS)
    expect(summary).toEqual({
      status: 'reviewing',
      statusText: '正在审阅',
      noticeText: '正在审阅',
      position: '第 6 步',
      reviewCount: 1,
      interventionCount: 0,
      pendingCount: 1,
      detailText: '正在审阅 · 审阅 1 次 · 介入 0 次 · 待确认 1',
      triggerText: '顾问 · 正在审阅 · 审阅 1 次 · 介入 0 次 · 待确认 1',
    })
    expect(advisorPanelSummary(label, state, { ...BASE_SETTINGS, enabled: false })).toBeUndefined()
    const disabled = advisorPanelSummary(
      label,
      session({ enabled: false, recorded: true, sessionEnabled: false, activity: [] }),
      OFF_DEFAULT,
    )
    expect(disabled?.status).toBe('disabled')
    expect(disabled?.noticeText).toBe('已关闭')
    expect(disabled?.triggerText).toBe('顾问 · 已关闭 · 审阅 0 次 · 介入 0 次')
    expect(advisorPanelSummary(label, session({ enabled: false }), OFF_DEFAULT)).toBeUndefined()
    expect(advisorPanelSummary(label, session({ enabled: false, activity: [] }), OFF_DEFAULT)).toBeUndefined()
    expect(advisorPanelSummary(label, session({ enabled: false, masterEnabled: true }), undefined)).toBeUndefined()
    expect(advisorPanelSummary(label, session({ activity: [] }), BASE_SETTINGS)?.status).toBe('unreviewed')
    const historyOff = advisorPanelSummary(label, session({ enabled: false, activity: [activity()] }), OFF_DEFAULT)
    expect(historyOff?.status).toBe('disabled')
    expect(historyOff?.reviewCount).toBe(1)
    const cancelled = advisorPanelSummary(
      label,
      session({ activity: [activity({ outcome: 'cancelled' })] }),
      BASE_SETTINGS,
    )
    expect(cancelled?.status).toBe('cancelled')
    expect(cancelled?.statusText).toBe('已取消')
    expect(cancelled?.noticeText).toBeUndefined()
    const advice = advisorPanelSummary(
      label,
      session({
        activity: [
          activity({ outcome: 'advice', delivery: 'injected' }),
          activity({ outcome: 'advice', delivery: 'pending_confirmation', advice: 'A' }),
          activity({ outcome: 'advice', delivery: 'dropped' }),
        ],
      }),
      BASE_SETTINGS,
    )
    expect(advice?.interventionCount).toBe(1)
    expect(advice?.noticeText).toBeUndefined()
  })

  it('counts only delivered advice as interventions, formats duration and trims excerpts', () => {
    expect(advisorInterventionCount([
      activity({ outcome: 'advice', delivery: 'injected' }),
      activity({ outcome: 'advice', delivery: 'returned' }),
      activity({ outcome: 'advice', delivery: 'pending_confirmation' }),
      activity({ outcome: 'advice', delivery: 'failed' }),
      activity({ outcome: 'advice', delivery: 'dropped' }),
      activity({ outcome: 'no_concerns', delivery: 'returned' }),
    ])).toBe(2)
    expect(advisorDurationText(label, 42)).toBe('42 毫秒')
    expect(advisorDurationText(label, 1234)).toBe('1.2 秒')
    expect(advisorDurationText(label, 86738)).toBe('1 分 27 秒')
    expect(advisorDurationText(label, 59999)).toBe('1 分')
    expect(advisorDurationText(label, 60000)).toBe('1 分')
    expect(advisorDurationText(label, 119500)).toBe('2 分')
    expect(advisorDurationText(label, 300000)).toBe('5 分')
    expect(advisorAdviceExcerpt('1. **Look** `here`\n next')).toBe('1. Look here next')
    expect(advisorAdviceExcerpt(undefined)).toBe('')
  })

  it('keeps the narrow-screen detail fallback in the panel stylesheet', () => {
    expect(ADVISOR_PANEL_STYLE).toContain('@media (max-width: 640px)')
    expect(ADVISOR_PANEL_STYLE).toContain('.ntr-advisor-panel-menu.has-detail .ntr-advisor-list-pane')
  })

  it('uses plain outcome labels and translates fixed delivery failures', () => {
    expect(advisorOutcomeLabel(label, 'protocol_error')).toBe('回复不可用')
    expect(advisorTriggerLabel(label, 'compaction')).toBe('上下文压缩后')
    expect(advisorTriggerLabel(label, 'tool-cadence')).toBe('按工具调用次数')
    expect(advisorDeliveryLabel(label, 'returned')).toBe('已返回给主模型')
    expect(advisorFailureLabel(label, 'intervention cap reached')).toBe('已达到本回合介入上限')
    expect(advisorFailureLabel(label, 'advisor mode changed')).toBe('顾问模式已切换')
    expect(advisorFailureLabel(label, 'new turn started')).toBe('已开始新回合')
    expect(advisorFailureLabel(label, 'turn ended before delivery')).toBe('回合在建议送达前结束')
    expect(advisorFailureLabel((_zh, en) => en, 'turn aborted')).toBe('Turn aborted')
    expect(advisorFailureLabel(label, 'provider down')).toBe('provider down')
  })
})
