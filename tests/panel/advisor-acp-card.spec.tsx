// @vitest-environment jsdom
/**
 * Advisor settings card — ACP channel (stage 2): channel switch, agent/model
 * pickers fed by cached `agent/catalog` variants (never a probe/spawn),
 * `(agent, model)` fallback pairs and the honest read-only copy.
 */
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountPanel, category, click, payloads, stubPopupGeometry } from './harness.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../../src/protocol.ts'
import type { AcpAdvisorSettings, AcpAgentDef } from '../../src/protocol.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const acpAdvisor: AcpAdvisorSettings = {
  ...DEFAULT_ADVISOR_SETTINGS,
  enabled: true,
  channel: 'acp',
  acpFallbacks: [],
}

describe('advisor settings card — ACP channel', () => {
  it('picks agent/model from the catalog, edits effort and fallbacks, and states the read-only limit', async () => {
    const fixture = await mountPanel({ advisor: acpAdvisor })
    stubPopupGeometry()
    await category('顾问')
    const section = screen.getByRole('region', { name: '顾问' })

    // The read-only copy must not claim enforcement, and the selection is a global default.
    expect(within(section).getByText(/依赖对端 agent 自律的只读约束/)).toBeTruthy()
    expect(within(section).getByText(/全局默认，会话可在顾问卡片单独覆盖；只有提供模型选择的 ACP agent/)).toBeTruthy()
    // Incomplete selection gives the gap hint.
    expect(within(section).getByText(/ACP 顾问尚未配全/)).toBeTruthy()

    // Agent picker.
    const agentSelect = within(section).getByRole('combobox', { name: 'ACP 顾问 agent' }) as HTMLSelectElement
    expect(within(agentSelect).getByRole('option', { name: 'CodeBuddy (codebuddy)' })).toBeTruthy()
    expect(within(agentSelect).getByRole('option', { name: 'pi' })).toBeTruthy()
    await act(async () => { fireEvent.change(agentSelect, { target: { value: 'codebuddy' } }) })
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ acp: { agentId: 'codebuddy' } })
    expect(fixture.store.getSnapshot().advisor?.acp).toEqual({ agentId: 'codebuddy' })

    // Model picker appears from the exposed catalog variants as a searchable menu.
    const modelButton = await screen.findByRole('button', { name: /^ACP 顾问模型/ })
    await click(modelButton)
    expect(screen.getByRole('searchbox', { name: '搜索菜单项' })).toBeTruthy()
    const modelRows = screen.getAllByRole('menuitemradio').map(row => row.textContent)
    expect(modelRows).toContain('DeepSeek V3')
    expect(modelRows).not.toContain('Claude Sonnet 4')
    await click(screen.getByRole('menuitemradio', { name: 'DeepSeek V3' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ acp: { agentId: 'codebuddy', model: 'deepseek-v3' } })
    expect(within(section).queryByText(/ACP 顾问尚未配全/)).toBeNull()

    // Effort comes from the catalog's thought levels when present.
    const effortSelect = within(section).getByRole('combobox', { name: '推理强度' }) as HTMLSelectElement
    expect(within(effortSelect).getByRole('option', { name: 'high' })).toBeTruthy()
    await act(async () => { fireEvent.change(effortSelect, { target: { value: 'high' } }) })
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ reasoningEffort: 'high' })

    // Ordered (agent, model) fallback list.
    await click(within(section).getByRole('button', { name: /^添加 ACP 兜底顾问/ }))
    expect(screen.getByRole('menuitemradio', { name: 'GPT-5' })).toBeTruthy()
    await click(screen.getByRole('menuitemradio', { name: 'GPT-5' }))
    await click(within(section).getByRole('button', { name: '添加' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ acpFallbacks: [{ agentId: 'pi', model: 'gpt-5' }] })
    expect(fixture.store.getSnapshot().advisor?.acpFallbacks).toEqual([{ agentId: 'pi', model: 'gpt-5' }])
    await click(within(section).getByRole('button', { name: '移除' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ acpFallbacks: [] })

    // Catalog reads are pure cache reads: nothing here probes or spawns an agent.
    expect(payloads(fixture, 'agent/probe-models')).toEqual([])
    expect(payloads(fixture, 'agent/catalog').length).toBeGreaterThan(0)

    // Switching the channel back restores the native fields.
    const channelGroup = within(section).getByRole('group', { name: '默认顾问通道' })
    await click(within(channelGroup).getByRole('button', { name: '原生模型' }))
    expect(payloads(fixture, 'ui/advisor-set')).toContainEqual({ channel: 'native' })
    expect(within(section).getByRole('button', { name: /^默认顾问模型/ })).toBeTruthy()
    expect(within(section).queryByRole('combobox', { name: 'ACP 顾问 agent' })).toBeNull()
  })

  it('reads only the cached catalog and never probes or spawns an agent', async () => {
    const fixed: AcpAgentDef = {
      id: 'fixed', title: 'Fixed', command: 'fixed', args: [],
      cwd: '/workspace/ntr-demo', allowedCwdRoots: ['/workspace/ntr-demo'],
    }
    const fixture = await mountPanel({
      advisor: { ...acpAdvisor, acp: { agentId: 'fixed' } },
      agents: [fixed],
      catalogs: { fixed: null },
    })
    await category('顾问')
    const section = screen.getByRole('region', { name: '顾问' })
    expect(await within(section).findByText(/宿主尚未缓存该 agent 的模型目录/)).toBeTruthy()
    expect(within(section).getByText(/本页只读取缓存，不会启动 agent/)).toBeTruthy()
    // No read/refresh probe gesture exists any more; the page only asked for the cached catalog.
    expect(within(section).queryByRole('button', { name: /读取目录|刷新目录/ })).toBeNull()
    expect(payloads(fixture, 'agent/probe-models')).toEqual([])
    expect(payloads(fixture, 'agent/catalog')).toContainEqual({ agentId: 'fixed' })
    // An uncached agent without a saved model offers no model picker.
    expect(within(section).queryByRole('button', { name: /^ACP 顾问模型/ })).toBeNull()
  })
})
