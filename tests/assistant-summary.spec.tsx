// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AssistantPanel } from '../src/client/assistant-panel.tsx'
import type { AssistantContextStatusView } from '../src/protocol/assistant-context.ts'
import { makeFakeStore } from './assistant-ui-harness.ts'

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
})

const SUMMARY_STATUS: AssistantContextStatusView = {
  channel: 'native',
  estimatedTokens: 12_000,
  contextWindow: 64_000,
  availableBudgetTokens: 56_000,
  compactionThresholdTokens: 44_800,
  hasRollingSummary: true,
  rollingSummaryTurns: 6,
  rollingSummaryText: '用户在做 ACP 插件；已派发任务 A 并等待结果。',
  rollingSummaryUpdatedAt: Date.now() - 120_000,
  hasShadowSummary: true,
  shadowSummaryTokens: 120,
  shadowSummaryText: '影子摘要：下一步核对 B 任务。',
  compacting: false,
  coldWakePending: false,
  coldWakePolicy: 'ask',
}

describe('Assistant activity drawer auto-summary', () => {
  it('shows the auto-compaction summary at the top of the activity drawer', () => {
    const { acp } = makeFakeStore({}, { contextStatus: SUMMARY_STATUS })
    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: '动态' }))
    const drawer = screen.getByRole('dialog', { name: '动态' })
    const summary = screen.getByRole('region', { name: '摘要' })
    expect(drawer.contains(summary)).toBe(true)

    expect(screen.getByText('自动摘要')).toBeTruthy()
    expect(screen.getByText('已摘要 6 轮')).toBeTruthy()
    expect(screen.getByText('用户在做 ACP 插件；已派发任务 A 并等待结果。')).toBeTruthy()
    const rollingBody = screen.getByRole('group', { name: '自动摘要正文' })
    expect(rollingBody.getAttribute('tabindex')).toBe('0')
    expect(rollingBody.textContent).toBe('用户在做 ACP 插件；已派发任务 A 并等待结果。')
    expect(screen.getByText('影子摘要')).toBeTruthy()
    expect(screen.getByText('备用，尚未启用')).toBeTruthy()
    expect(screen.getByText('影子摘要：下一步核对 B 任务。')).toBeTruthy()

    // Summary block sits above the scope switcher and the task list.
    const scopeBar = screen.getByRole('group', { name: '显示范围' })
    expect(summary.compareDocumentPosition(scopeBar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('hides the summary section when no auto summary exists', () => {
    const { acp } = makeFakeStore({}, {
      contextStatus: {
        ...SUMMARY_STATUS,
        hasRollingSummary: false,
        rollingSummaryTurns: undefined,
        rollingSummaryText: undefined,
        rollingSummaryUpdatedAt: undefined,
        hasShadowSummary: false,
        shadowSummaryTokens: undefined,
        shadowSummaryText: undefined,
      },
    })
    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: '动态' }))
    expect(screen.getByRole('dialog', { name: '动态' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: '摘要' })).toBeNull()
  })
})
