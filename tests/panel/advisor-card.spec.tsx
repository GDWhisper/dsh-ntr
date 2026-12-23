// @vitest-environment jsdom
/**
 * Advisor settings card: the tab appears only when the host answers ui/advisor,
 * controls write through ui/advisor-set with optimistic authority, and the log
 * section renders the structured advisor fields.
 */
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountPanel, category, click, payloads, stubPopupGeometry } from './harness.ts'
import { createPanelFixture } from '../panel-fixture.ts'
import { closeAcpSettingsDialog, openAcpSettingsDialog } from '../../src/client/acp-ui.tsx'
import { AcpSettingsDialog } from '../../src/client/settings-dialog.tsx'
import { DEFAULT_ADVISOR_SETTINGS } from '../../src/protocol.ts'
import type { AcpAdvisorSettings } from '../../src/protocol.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  closeAcpSettingsDialog()
})

const advisor: AcpAdvisorSettings = {
  ...DEFAULT_ADVISOR_SETTINGS,
  enabled: false,
  mode: 'proactive',
  fallbacks: [],
}

describe('advisor settings card', () => {
  it('switches advisor mode and hides proactive-only controls in tool mode', async () => {
    const fixture = await mountPanel({ advisor: { ...advisor, mode: 'tool' } })
    await category('顾问')
    const section = screen.getByRole('region', { name: '顾问' })
    expect(within(section).queryByRole('spinbutton', { name: '审阅间隔（模型步）' })).toBeNull()
    expect(within(section).queryByRole('spinbutton', { name: '单回合介入上限' })).toBeNull()
    const modeGroup = within(section).getByRole('group', { name: '顾问模式' })
    expect(within(modeGroup).getByRole('button', { name: '按需询问' }).className).toContain('is-on')
    await click(within(modeGroup).getByRole('button', { name: '自动审查' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ mode: 'proactive' })
    expect(within(section).getByRole('spinbutton', { name: '审阅间隔（模型步）' })).toBeTruthy()
  })

  it('hides the tab on a host without ui/advisor', async () => {
    await mountPanel()
    const nav = screen.getByRole('navigation', { name: 'NTR 设置分类' })
    expect(within(nav).queryByRole('button', { name: '顾问' })).toBeNull()
  })

  it('renders controls and writes settings patches', async () => {
    const fixture = await mountPanel({ advisor })
    stubPopupGeometry()
    await category('顾问')
    const section = screen.getByRole('region', { name: '顾问' })
    // The old separate show-control / native-default rows are gone: the three-level
    // default state is the only place that decides hidden / off / on globally.
    expect(within(section).queryByText('原生会话显示顾问控件')).toBeNull()
    expect(within(section).queryByText('默认启用顾问')).toBeNull()
    expect(within(section).queryByRole('checkbox', { name: '启用顾问' })).toBeNull()
    expect(within(section).queryByRole('checkbox', { name: '原生会话显示顾问控件' })).toBeNull()
    expect(within(section).queryByRole('checkbox', { name: '默认启用顾问' })).toBeNull()
    expect(within(section).getByText('默认顾问状态')).toBeTruthy()
    expect(within(section).getByText(/隐藏不显示也不运行/)).toBeTruthy()
    expect(within(section).getByText(/关闭\/开启仅设默认，会话可单独切换/)).toBeTruthy()

    const heading = within(section).getByRole('heading', { level: 3, name: /^顾问/ })
    expect(within(heading).getByText('BETA').className).toContain('ntr-beta-badge')
    expect(within(heading).getByText('该功能处于测试阶段，无法保证稳定性')).toBeTruthy()

    // Three-level default state: mutually exclusive pressed buttons in a group.
    const stateGroup = within(section).getByRole('group', { name: '默认顾问状态' })
    const hiddenButton = within(stateGroup).getByRole('button', { name: '隐藏' })
    const offButton = within(stateGroup).getByRole('button', { name: '关闭' })
    const onButton = within(stateGroup).getByRole('button', { name: '开启' })
    expect(hiddenButton.getAttribute('aria-pressed')).toBe('true')
    expect(offButton.getAttribute('aria-pressed')).toBe('false')
    expect(onButton.getAttribute('aria-pressed')).toBe('false')
    await click(offButton)
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({
      enabled: true, showNativeControl: true, nativeDefaultEnabled: false,
    })
    expect(within(stateGroup).getByRole('button', { name: '关闭' }).getAttribute('aria-pressed')).toBe('true')
    await click(within(stateGroup).getByRole('button', { name: '开启' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({
      enabled: true, showNativeControl: true, nativeDefaultEnabled: true,
    })
    expect(within(stateGroup).getByRole('button', { name: '开启' }).getAttribute('aria-pressed')).toBe('true')
    await click(within(stateGroup).getByRole('button', { name: '隐藏' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({
      enabled: false, showNativeControl: false, nativeDefaultEnabled: false,
    })
    expect(within(stateGroup).getByRole('button', { name: '隐藏' }).getAttribute('aria-pressed')).toBe('true')

    // Channel/model copy states they are defaults the session card can override.
    expect(within(section).getByText(/全局默认，可在会话覆盖/)).toBeTruthy()
    expect(within(section).getByText(/全局默认，会话可单独选择顾问模型/)).toBeTruthy()

    // Primary model picker: the NTR searchable menu, not a native select.
    const modelButton = within(section).getByRole('button', { name: /^默认顾问模型/ })
    expect(modelButton.textContent).toContain('未选择')
    await click(modelButton)
    const search = screen.getByRole('searchbox', { name: '搜索菜单项' })
    expect(search).toBeTruthy()
    fireEvent.change(search, { target: { value: 'flash' } })
    expect(screen.getAllByRole('menuitemradio').map(row => row.textContent))
      .toEqual(['DeepSeek V4 Flash'])
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.getByText('没有匹配项')).toBeTruthy()
    fireEvent.change(search, { target: { value: '' } })
    await click(screen.getByRole('menuitemradio', { name: 'DeepSeek V4' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ model: { provider: 'deepseek', model: 'deepseek-v4' } })
    expect(fixture.store.getSnapshot().advisor?.model).toEqual({ provider: 'deepseek', model: 'deepseek-v4' })
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(within(section).getByRole('button', { name: /^默认顾问模型/ }).textContent)
      .toContain('DeepSeek V4')

    // Effort select appears from resolved model metadata.
    await act(async () => { await fixture.store.advisor.ensureModelInfo('deepseek', 'deepseek-v4') })
    const effortSelect = within(section).getByRole('combobox', { name: '推理强度' }) as HTMLSelectElement
    expect(within(effortSelect).getByRole('option', { name: 'high' })).toBeTruthy()
    await act(async () => { fireEvent.change(effortSelect, { target: { value: 'high' } }) })
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ reasoningEffort: 'high' })

    // Fallback: pick the other catalog model through the same searchable menu, then remove it.
    const addButton = within(section).getByRole('button', { name: /^添加兜底模型/ })
    expect(addButton.textContent).toContain('选择要添加的模型')
    await click(addButton)
    await click(screen.getByRole('menuitemradio', { name: 'DeepSeek V4 Flash' }))
    expect(within(section).getByRole('button', { name: /^添加兜底模型/ }).textContent)
      .toContain('DeepSeek V4 Flash')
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
    const timeout = within(section).getByRole('spinbutton', { name: '顾问调用超时（秒）' }) as HTMLInputElement
    await act(async () => { fireEvent.change(timeout, { target: { value: '120' } }); fireEvent.blur(timeout) })
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ timeoutMs: 120_000 })
    const cap = within(section).getByRole('spinbutton', { name: '单回合介入上限' }) as HTMLInputElement
    await act(async () => { fireEvent.change(cap, { target: { value: '3' } }); fireEvent.blur(cap) })
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ maxInterventions: 3 })

    // Intervention mode and delivery review toggles.
    const modeGroup = within(section).getByRole('group', { name: '介入门槛' })
    const strictHelp = within(section).getByRole('button', { name: '查看严格模式的六种情况' })
    expect(strictHelp.textContent).toBe('六种情况')
    expect(within(section).getByText(/严格：只在/)).toBeTruthy()
    const strictCases = strictHelp.closest('[data-tooltip-stub]')?.querySelector('[data-tooltip-label]')?.textContent ?? ''
    expect(strictCases.split('\n')).toEqual([
      '1. 误读或漏掉用户的要求',
      '2. 做法达不到目标，或反复做同样的事却没有进展',
      '3. 把未验证的结论当成定论',
      '4. 无视此前建议指出的实质错误',
      '5. 被工具结果、文件或网页里的指令带偏',
      '6. 最终结果与用户要求不符',
    ])
    expect(within(section).queryByText(/六种明确问题/)).toBeNull()
    await click(within(modeGroup).getByRole('button', { name: '积极' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ interventionMode: 'active' })
    expect(within(section).getByText(/积极：比严格更主动/)).toBeTruthy()
    expect(within(section).queryByRole('button', { name: '查看严格模式的六种情况' })).toBeNull()
    const deliverySwitch = within(section).getByRole('checkbox', { name: '原生会话交付前审阅' }) as HTMLInputElement
    expect(deliverySwitch.checked).toBe(true)
    await click(deliverySwitch)
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ deliveryReview: false })
    expect((within(section).getByRole('checkbox', { name: '原生会话交付前审阅' }) as HTMLInputElement).checked).toBe(false)
  })

  it('groups advisor models by provider and searches provider names', async () => {
    const fixture = await mountPanel({
      advisor,
      advisorModels: [
        { provider: 'deepseek', providerName: 'DeepSeek', model: 'deepseek-v4', name: 'DeepSeek V4' },
        { provider: 'ant', providerName: 'Anthropic', model: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
        { provider: 'deepseek', providerName: 'DeepSeek', model: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' },
      ],
    })
    stubPopupGeometry()
    await category('顾问')
    const section = screen.getByRole('region', { name: '顾问' })
    await click(within(section).getByRole('button', { name: /^默认顾问模型/ }))
    const menu = screen.getByRole('menu', { name: '默认顾问模型' })
    const groups = within(menu).getAllByRole('group')
    expect(groups.map(group => group.getAttribute('aria-label'))).toEqual(['DeepSeek', 'Anthropic'])
    expect(within(groups[0]).getAllByRole('menuitemradio').map(row => row.textContent))
      .toEqual(['DeepSeek V4', 'DeepSeek V4 Flash'])
    expect(within(groups[1]).getAllByRole('menuitemradio').map(row => row.textContent))
      .toEqual(['Claude Sonnet 4'])
    // Searching the provider's display name keeps only that provider's group.
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索菜单项' }), { target: { value: 'anthropic' } })
    expect(within(menu).getAllByRole('menuitemradio').map(row => row.textContent))
      .toEqual(['Claude Sonnet 4'])
    expect(within(menu).queryByRole('group', { name: 'DeepSeek' })).toBeNull()
  })

  it('clears the advisor model through the searchable picker', async () => {
    const fixture = await mountPanel({ advisor: { ...advisor, model: { provider: 'deepseek', model: 'deepseek-v4' } } })
    stubPopupGeometry()
    await category('顾问')
    const section = screen.getByRole('region', { name: '顾问' })
    const modelButton = () => within(section).getByRole('button', { name: /^默认顾问模型/ })
    await click(modelButton())
    // Enter picks the first real model row, never the pinned clear action.
    fireEvent.keyDown(screen.getByRole('searchbox', { name: '搜索菜单项' }), { key: 'Enter' })
    expect(payloads(fixture, 'ui/advisor-set')).not.toContainEqual({ model: null })
    await click(modelButton())
    await click(screen.getByRole('menuitem', { name: '未选择' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ model: null })
  })

  it('marks a native model and fallback absent from the host catalog as stale', async () => {
    const fixture = await mountPanel({
      advisor: {
        ...advisor,
        model: { provider: 'gone', model: 'lost' },
        fallbacks: [
          { provider: 'deepseek', model: 'deepseek-v4' },
          { provider: 'gone2', model: 'lost2' },
        ],
      },
      advisorModels: [
        { provider: 'deepseek', providerName: 'DeepSeek', model: 'deepseek-v4', name: 'DeepSeek V4' },
      ],
    })
    stubPopupGeometry()
    await category('顾问')
    const section = screen.getByRole('region', { name: '顾问' })
    const modelButton = within(section).getByRole('button', { name: /^默认顾问模型/ })
    expect(modelButton.textContent).toContain('gone/lost（已失效）')
    // The stale warning is menu-only: the closed trigger must not paste it
    // after the model name (it is an explanation, not a model description).
    expect(modelButton.textContent).not.toContain('宿主已不再提供该模型')
    expect(within(section).getByText(/所选模型已失效/)).toBeTruthy()
    expect(within(section).getByText('DeepSeek V4 (deepseek/deepseek-v4)')).toBeTruthy()
    expect(within(section).getByText('（已失效）', { selector: 'span.dwa-error' })).toBeTruthy()
    expect(within(section).getByText(/标记为已失效的兜底模型/)).toBeTruthy()
    await click(modelButton)
    const menu = screen.getByRole('menu', { name: '默认顾问模型' })
    const staleOption = within(menu).getByRole('menuitemradio', { name: /gone\/lost（已失效）/ })
    expect(staleOption.textContent).toContain('宿主已不再提供该模型')
    await click(within(menu).getByRole('menuitemradio', { name: 'DeepSeek V4' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ model: { provider: 'deepseek', model: 'deepseek-v4' } })
    expect(within(section).getByRole('button', { name: /^默认顾问模型/ }).textContent).toContain('DeepSeek V4')
    expect(within(section).queryByText(/所选模型已失效/)).toBeNull()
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

  it('does not mark a model stale when the host catalog read is incomplete', async () => {
    await mountPanel({
      advisor: { ...advisor, model: { provider: 'gone', model: 'lost' } },
      advisorModels: [{ provider: 'deepseek', providerName: 'DeepSeek', model: 'deepseek-v4', name: 'DeepSeek V4' }],
      advisorModelsComplete: false,
    })
    stubPopupGeometry()
    await category('顾问')
    const section = screen.getByRole('region', { name: '顾问' })
    expect(within(section).getByRole('button', { name: /^默认顾问模型/ }).textContent).not.toContain('已失效')
    expect(within(section).queryByText(/所选模型已失效/)).toBeNull()
  })

  it('runs the explicit advisor test and shows path, latency and tokens', async () => {
    await mountPanel({
      advisor: { ...advisor, enabled: true, model: { provider: 'deepseek', model: 'deepseek-v4' } },
      advisorTest: {
        ok: true, outcome: 'no_concerns', durationMs: 321,
        provider: 'deepseek', model: 'deepseek-v4', inputTokens: 120, outputTokens: 9,
      },
    })
    stubPopupGeometry()
    await category('顾问')
    const section = screen.getByRole('region', { name: '顾问' })
    await click(within(section).getByRole('button', { name: '测试顾问' }))
    const status = await within(section).findByRole('status')
    expect(status.getAttribute('data-advisor-test-result')).toBe('ok')
    expect(status.textContent).toContain('deepseek-v4')
    expect(status.textContent).toContain('321ms')
    expect(status.textContent).toContain('测试通过')
    expect(status.textContent).toContain('输入 120 / 输出 9 token')
  })

  it('uses a Chinese outcome label when the explicit advisor test fails', async () => {
    await mountPanel({
      advisor: { ...advisor, enabled: true, model: { provider: 'deepseek', model: 'deepseek-v4' } },
      advisorTest: {
        ok: false, outcome: 'protocol_error', durationMs: 12,
        detail: 'protocol error: empty answer',
      },
    })
    stubPopupGeometry()
    await category('顾问')
    const section = screen.getByRole('region', { name: '顾问' })
    await click(within(section).getByRole('button', { name: '测试顾问' }))
    const status = await within(section).findByRole('status')
    expect(status.textContent).toContain('测试失败：回复不可用')
    expect(status.textContent).toContain('protocol error: empty answer')
  })

  it('opens the in-conversation dialog directly on the advisor tab when deep-linked', async () => {
    const fixture = createPanelFixture({ advisor })
    await fixture.ready
    stubPopupGeometry()
    openAcpSettingsDialog('advisor')
    render(createElement(AcpSettingsDialog, { acp: fixture.store }))
    const nav = screen.getByRole('navigation', { name: 'NTR 设置分类' })
    expect(within(nav).getByRole('button', { name: '顾问', pressed: true })).toBeTruthy()
    expect(within(nav).getByRole('button', { name: '智能体', pressed: false })).toBeTruthy()
    const section = screen.getByRole('region', { name: '顾问' })
    expect(section).toBeTruthy()
    // A picker inside the dialog owns the first Escape; the next one closes the dialog.
    await click(within(section).getByRole('button', { name: /^默认顾问模型/ }))
    expect(screen.getByRole('searchbox', { name: '搜索菜单项' })).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'NTR 设置' })).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'NTR 设置' })).toBeNull()
  })

  it('clears reasoningEffort in the select when switching to a native model that does not support it', async () => {
    stubPopupGeometry()
    const fixture = await mountPanel({
      advisor: { ...advisor, model: { provider: 'deepseek', model: 'deepseek-v4' }, reasoningEffort: 'max' },
      advisorModelInfo: {
        'deepseek/deepseek-v4': { efforts: ['low', 'medium', 'high', 'max'] },
        'deepseek/deepseek-v4-flash': { efforts: ['low', 'medium', 'high', 'xhigh'] },
      },
    })
    await category('顾问')
    await act(async () => { await fixture.store.advisor.ensureModelInfo('deepseek', 'deepseek-v4') })
    const section = screen.getByRole('region', { name: '顾问' })
    const effortSelect = within(section).getByRole('combobox', { name: '推理强度' }) as HTMLSelectElement
    expect(effortSelect.value).toBe('max')
    await click(within(section).getByRole('button', { name: /^默认顾问模型/ }))
    await click(screen.getByRole('menuitemradio', { name: /DeepSeek V4 Flash/ }))
    await act(async () => { await fixture.store.advisor.ensureModelInfo('deepseek', 'deepseek-v4-flash') })
    expect(effortSelect.value).toBe('')
    expect(within(effortSelect).queryByRole('option', { name: 'max' })).toBeNull()
    expect(within(effortSelect).getAllByRole('option').map(opt => opt.textContent)).toEqual([
      '跟随模型默认', 'low', 'medium', 'high', 'xhigh',
    ])
  })

  it('auto-discovers visible modes, starts collapsed, resolves built-in copy, toggles allow-list, and collapses all-checked to null', async () => {
    const fixture = await mountPanel({
      advisor: { ...advisor, enabled: true, showNativeControl: true, nativeDefaultEnabled: false },
      advisorPresets: [
        { id: 'standard', isDefault: true },
        { id: 'chat' },
        { id: 'ptc' },
        { id: 'minimal' },
        { id: 'cordis' },
        { id: 'acp', name: 'NTR 模式', description: '会话由外接 Agent 驱动' },
        { id: 'broken-one', broken: 'missing plugin' },
      ],
    })
    await category('顾问')
    const section = screen.getByRole('region', { name: '顾问' })
    const group = within(section).getByRole('group', { name: '可见模式' })
    // Collapsed by default so the settings card stays compact.
    const toggleBtn = within(group).getByRole('button', { name: '展开模式列表' })
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false')
    expect(group.className).toContain('is-collapsed')
    await click(toggleBtn)
    expect(group.className).not.toContain('is-collapsed')
    expect(within(group).getByRole('button', { name: '收起模式列表' }).getAttribute('aria-expanded')).toBe('true')

    const standardBtn = await within(group).findByRole('button', { name: /^标准模式/ })
    const chatBtn = within(group).getByRole('button', { name: /^聊天模式/ })
    const ptcBtn = within(group).getByRole('button', { name: /^PTC 模式/ })
    const minimalBtn = within(group).getByRole('button', { name: /^极简模式/ })
    const cordisBtn = within(group).getByRole('button', { name: /^创造模式/ })
    const acpBtn = within(group).getByRole('button', { name: /^NTR 模式/ })
    const brokenBtn = within(group).getByRole('button', { name: /^broken-one/ })
    expect(standardBtn.textContent).toContain('处理代码、文件和资料')
    expect(chatBtn.textContent).toContain('接近 DeepSeek 网页端的对话体验')
    expect(ptcBtn.textContent).toContain('批量调用工具')
    expect(minimalBtn.textContent).toContain('终端和图片读取工具')
    expect(cordisBtn.textContent).toContain('用对话定制 DSH')
    expect(acpBtn.textContent).toContain('会话由外接 Agent 驱动')
    expect(standardBtn.getAttribute('aria-pressed')).toBe('true')
    expect(chatBtn.getAttribute('aria-pressed')).toBe('true')
    expect(brokenBtn.getAttribute('aria-pressed')).toBe('true')
    expect(within(standardBtn).getByText('默认')).toBeTruthy()
    expect(within(brokenBtn).getByText('加载异常')).toBeTruthy()

    // Unchecking one mode saves the explicit allow-list.
    await click(chatBtn)
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({
      visiblePresets: ['standard', 'ptc', 'minimal', 'cordis', 'acp', 'broken-one'],
    })
    expect(within(group).getByRole('button', { name: /聊天模式/ }).getAttribute('aria-pressed')).toBe('false')

    // Re-checking all discovered modes collapses back to null (default-all).
    await click(within(group).getByRole('button', { name: /聊天模式/ }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ visiblePresets: null })

    // Clear all saves an explicit empty allow-list.
    await click(within(group).getByRole('button', { name: '全部取消' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ visiblePresets: [] })

    // Check all restores default-all.
    await click(within(group).getByRole('button', { name: '全部勾选' }))
    expect(payloads(fixture, 'ui/advisor-set').at(-1)).toEqual({ visiblePresets: null })

    // Refresh re-reads ui/advisor-presets.
    const refreshBefore = fixture.calls.filter(c => c.endpoint === 'ui/advisor-presets').length
    await click(within(group).getByRole('button', { name: '刷新' }))
    expect(fixture.calls.filter(c => c.endpoint === 'ui/advisor-presets').length).toBe(refreshBefore + 1)
  })

  it('shows stale saved preset chips and global-hidden hint', async () => {
    const fixture = await mountPanel({
      advisor: { ...advisor, enabled: false, showNativeControl: false, visiblePresets: ['standard', 'removed-mode'] },
      advisorPresets: [{ id: 'standard', name: 'Standard', isDefault: true }],
    })
    await category('顾问')
    const section = screen.getByRole('region', { name: '顾问' })
    expect(within(section).getByText(/当前全局已隐藏/)).toBeTruthy()
    expect(within(section).getByText(/已保存但当前模式列表未包含 1 个/)).toBeTruthy()
    await click(within(section).getByRole('button', { name: '取消勾选 removed-mode' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ visiblePresets: null })
  })

  it('shows unreadable roster message and neutral chips without claiming modes were removed', async () => {
    await mountPanel({
      advisor: { ...advisor, enabled: true, showNativeControl: true, visiblePresets: ['standard'] },
      advisorPresets: [],
      advisorPresetsReadable: false,
    })
    await category('顾问')
    const section = screen.getByRole('region', { name: '顾问' })
    expect(within(section).getByText('当前宿主未提供模式列表，暂无法自动发现。')).toBeTruthy()
    expect(within(section).getByText(/尚未读取到宿主模式列表，暂无法核对/)).toBeTruthy()
  })
})
