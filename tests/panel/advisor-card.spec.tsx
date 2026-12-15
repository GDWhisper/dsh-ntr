// @vitest-environment jsdom
/**
 * Advisor settings card: the tab appears only when the host answers ui/advisor,
 * controls write through ui/advisor-set with optimistic authority, and the log
 * section renders the structured advisor fields.
 */
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { mountPanel, category, click, payloads } from './harness.ts'
import { createPanelFixture } from '../panel-fixture.ts'
import { closeAcpSettingsDialog, openAcpSettingsDialog } from '../../src/client/acp-ui.tsx'
import { AcpSettingsDialog } from '../../src/client/settings-dialog.tsx'
import { DEFAULT_ADVISOR_SETTINGS } from '../../src/protocol.ts'
import type { AcpAdvisorSettings } from '../../src/protocol.ts'

afterEach(() => {
  cleanup()
  closeAcpSettingsDialog()
})

const advisor: AcpAdvisorSettings = {
  ...DEFAULT_ADVISOR_SETTINGS,
  enabled: false,
  fallbacks: [],
}

describe('advisor settings card', () => {
  it('hides the tab on a host without ui/advisor', async () => {
    await mountPanel()
    const nav = screen.getByRole('navigation', { name: 'NTR 设置分类' })
    expect(within(nav).queryByRole('button', { name: '顾问' })).toBeNull()
  })

  it('renders controls and writes settings patches', async () => {
    const fixture = await mountPanel({ advisor })
    await category('顾问')
    const section = screen.getByRole('region', { name: '顾问' })
    expect(within(section).getByText('启用顾问')).toBeTruthy()

    // Master switch: segmented On/Off.
    const enableGroup = within(section).getByRole('group', { name: '启用顾问' })
    await click(within(enableGroup).getByRole('button', { name: '开启' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ enabled: true })
    expect(fixture.store.getSnapshot().advisor?.enabled).toBe(true)

    // Primary model select (models fetched on mount).
    const modelSelect = within(section).getByRole('combobox', { name: '顾问模型' }) as HTMLSelectElement
    expect(within(modelSelect).getByRole('option', { name: 'DeepSeek V4 (deepseek/deepseek-v4)' })).toBeTruthy()
    await act(async () => { fireEvent.change(modelSelect, { target: { value: JSON.stringify(['deepseek', 'deepseek-v4']) } }) })
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ model: { provider: 'deepseek', model: 'deepseek-v4' } })
    expect(fixture.store.getSnapshot().advisor?.model).toEqual({ provider: 'deepseek', model: 'deepseek-v4' })

    // Effort select appears from resolved model metadata.
    await act(async () => { await fixture.store.advisor.ensureModelInfo('deepseek', 'deepseek-v4') })
    const effortSelect = within(section).getByRole('combobox', { name: '推理强度' }) as HTMLSelectElement
    expect(within(effortSelect).getByRole('option', { name: 'high' })).toBeTruthy()
    await act(async () => { fireEvent.change(effortSelect, { target: { value: 'high' } }) })
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ reasoningEffort: 'high' })

    // Fallback: add the other catalog model, then remove it.
    const addSelect = within(section).getByRole('combobox', { name: '添加兜底模型' }) as HTMLSelectElement
    await act(async () => { fireEvent.change(addSelect, { target: { value: JSON.stringify(['deepseek', 'deepseek-v4-flash']) } }) })
    await click(within(section).getByRole('button', { name: '添加' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ fallbacks: [{ provider: 'deepseek', model: 'deepseek-v4-flash' }] })
    await click(within(section).getByRole('button', { name: '移除' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ fallbacks: [] })

    // Number input commits on blur, rejecting an out-of-range draft.
    const steps = within(section).getByRole('spinbutton', { name: '审阅间隔（模型步）' }) as HTMLInputElement
    await act(async () => { fireEvent.change(steps, { target: { value: '20' } }); fireEvent.blur(steps) })
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ reviewEverySteps: 20 })
    const before = payloads(fixture, 'ui/advisor-set').length
    const stepsAgain = within(section).getByRole('spinbutton', { name: '审阅间隔（模型步）' }) as HTMLInputElement
    await act(async () => { fireEvent.change(stepsAgain, { target: { value: '500' } }); fireEvent.blur(stepsAgain) })
    expect(payloads(fixture, 'ui/advisor-set')).toHaveLength(before)
    const toolCalls = within(section).getByRole('spinbutton', { name: '审阅间隔（工具调用）' }) as HTMLInputElement
    await act(async () => { fireEvent.change(toolCalls, { target: { value: '8' } }); fireEvent.blur(toolCalls) })
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ reviewEveryToolCalls: 8 })

    // Timeout in seconds and per-turn cap.
    const timeout = within(section).getByRole('spinbutton', { name: '单次审阅超时（秒）' }) as HTMLInputElement
    await act(async () => { fireEvent.change(timeout, { target: { value: '120' } }); fireEvent.blur(timeout) })
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ timeoutMs: 120_000 })
    const cap = within(section).getByRole('spinbutton', { name: '单回合介入上限' }) as HTMLInputElement
    await act(async () => { fireEvent.change(cap, { target: { value: '3' } }); fireEvent.blur(cap) })
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ maxInterventions: 3 })

    // Intervention mode and delivery review toggles.
    const modeGroup = within(section).getByRole('group', { name: '介入方式' })
    await click(within(modeGroup).getByRole('button', { name: '积极' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ interventionMode: 'active' })
    const deliveryGroup = within(section).getByRole('group', { name: '交付前审阅' })
    await click(within(deliveryGroup).getByRole('button', { name: '关闭' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ deliveryReview: false })
  })

  it('renders structured advisor fields in the log section', async () => {
    const fixture = await mountPanel({ advisor })
    await fixture.applyEvent({
      type: 'agent/notice', agentId: 'advisor', level: 'info', text: 'advisor: no_concerns [p/m] (12ms)',
      quiet: true, advisor: { outcome: 'no_concerns', durationMs: 12, inputTokens: 100, outputTokens: 20, provider: 'p', model: 'm' },
    })
    await category('日志')
    const row = screen.getByText('advisor: no_concerns [p/m] (12ms)').closest('li')
    expect(row).not.toBeNull()
    expect(row?.textContent).toContain('no_concerns')
    expect(row?.textContent).toContain('12ms')
    expect(row?.textContent).toContain('p/m')
    expect(row?.textContent).toContain('100→20 tok')
    expect(row?.className).toContain('is-quiet')
    expect(fixture.store.getSnapshot().logUnread).toBe(0)
  })

  it('opens the in-conversation dialog directly on the advisor tab when deep-linked', async () => {
    const fixture = createPanelFixture({ advisor })
    await fixture.ready
    openAcpSettingsDialog('advisor')
    render(createElement(AcpSettingsDialog, { acp: fixture.store }))
    const nav = screen.getByRole('navigation', { name: 'NTR 设置分类' })
    expect(within(nav).getByRole('button', { name: '顾问', pressed: true })).toBeTruthy()
    expect(within(nav).getByRole('button', { name: '智能体', pressed: false })).toBeTruthy()
    expect(screen.getByRole('region', { name: '顾问' })).toBeTruthy()
  })
})
