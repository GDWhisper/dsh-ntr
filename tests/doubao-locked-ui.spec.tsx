// @vitest-environment jsdom
/**
 * Doubao CLI lock UI: switches whose capability requires an MCP server are
 * disabled (not merely greyed) on Doubao rows and explained inline; the
 * agent-details MCP textarea is disabled; the assistant dedicated-agent
 * picker marks Doubao unselectable; the login panel offers the in-panel QR
 * sign-in (`DoubaoLoginPanel`) instead of an empty-method hint.
 */
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentSkillsMcpRow, SkillsMcpPreference } from '../src/client/skills-mcp-preference.tsx'
import { SharedMcpPreference } from '../src/client/shared-mcp-preference.tsx'
import { AssistantSettingsTab } from '../src/client/assistant-settings-tab.tsx'
import { LoginMethods } from '../src/client/login-panel.tsx'
import { DOUBAO_CAPABILITY_COPY } from '../src/protocol.ts'
import type { AcpStore, UiState } from '../src/client/store.ts'
import type { AcpSharedMcpSettings } from '../src/protocol.ts'
import { buildPayload, initialForm, payloadEquals } from '../src/client/panel/form.ts'
import { mountPanel, byRole, click, detail } from './panel/harness.ts'
import { makeFakeStore } from './assistant-ui-harness.ts'
import { createPanelFixture } from './panel-fixture.ts'

afterEach(cleanup)

function fakeStore() {
  const setSkillsMcpEnabled = vi.fn(async () => {})
  const setAgentSkillsMcp = vi.fn(async () => {})
  const setSharedMcp = vi.fn(async () => {})
  const setAgentSharedMcp = vi.fn(async () => {})
  const acp = {
    setSkillsMcpEnabled,
    setAgentSkillsMcp,
    setSharedMcp,
    setAgentSharedMcp,
    label: (zh: string) => zh,
  } as unknown as AcpStore
  return { acp, setSkillsMcpEnabled, setAgentSkillsMcp, setSharedMcp, setAgentSharedMcp }
}

describe('Doubao MCP switches are locked off in the skills page', () => {
  it('Doubao row: disabled checkbox, forced off, inline explanation, no write on click', () => {
    const { acp, setAgentSkillsMcp } = fakeStore()
    render(createElement(AgentSkillsMcpRow, {
      acp, agentId: 'doubao', name: 'Doubao CLI', enabled: true, masterOn: true, command: 'doubao',
    }))
    const box = screen.getByRole('checkbox', { name: '对 Doubao CLI 开放' }) as HTMLInputElement
    expect(box.checked).toBe(false)
    expect(box.disabled).toBe(true)
    expect(screen.getByText(DOUBAO_CAPABILITY_COPY.lockedShort.zh)).toBeTruthy()
    act(() => { fireEvent.click(box) })
    expect(setAgentSkillsMcp).not.toHaveBeenCalled()
  })

  it('a non-Doubao row stays enabled and clickable', () => {
    const { acp, setAgentSkillsMcp } = fakeStore()
    render(createElement(AgentSkillsMcpRow, {
      acp, agentId: 'pi', name: 'pi', enabled: true, masterOn: true, command: 'pi-acp',
    }))
    const box = screen.getByRole('checkbox', { name: '对 pi 开放' }) as HTMLInputElement
    expect(box.checked).toBe(true)
    expect(box.disabled).toBe(false)
    act(() => { fireEvent.click(box) })
    expect(setAgentSkillsMcp).toHaveBeenCalledWith('pi', false)
  })

  it('the skills list passes the command through for each agent', () => {
    const { acp } = fakeStore()
    const ui = { skillsMcpEnabled: true } as UiState
    render(createElement(SkillsMcpPreference, {
      acp,
      ui,
      agents: [
        { id: 'doubao', name: 'Doubao CLI', enabled: false, command: 'doubao' },
        { id: 'pi', name: 'pi', enabled: true, command: 'pi-acp' },
      ],
    }))
    const doubao = screen.getByRole('checkbox', { name: '对 Doubao CLI 开放' }) as HTMLInputElement
    const pi = screen.getByRole('checkbox', { name: '对 pi 开放' }) as HTMLInputElement
    expect(doubao.disabled).toBe(true)
    expect(doubao.checked).toBe(false)
    expect(pi.disabled).toBe(false)
  })
})

describe('Doubao unified-MCP row is locked off on the MCP page', () => {
  it('renders a disabled switch and the inline explanation without writing', () => {
    const { acp, setAgentSharedMcp } = fakeStore()
    const ui = {
      sharedMcp: {
        servers: [],
        hostSyncEnabled: false,
        hostAvailable: false,
      } satisfies AcpSharedMcpSettings,
    } as unknown as UiState
    render(createElement(SharedMcpPreference, {
      acp, ui,
      agents: [
        { id: 'doubao', name: 'Doubao CLI', enabled: false, command: 'doubao' },
        { id: 'pi', name: 'pi', enabled: true, command: 'pi-acp' },
      ],
    }))
    const doubao = screen.getByRole('checkbox', { name: '对 Doubao CLI 启用统一 MCP' }) as HTMLInputElement
    expect(doubao.disabled).toBe(true)
    expect(doubao.checked).toBe(false)
    expect(screen.getByText(DOUBAO_CAPABILITY_COPY.lockedShort.zh)).toBeTruthy()
    act(() => { fireEvent.click(doubao) })
    expect(setAgentSharedMcp).not.toHaveBeenCalled()
    const pi = screen.getByRole('checkbox', { name: '对 pi 启用统一 MCP' }) as HTMLInputElement
    expect(pi.disabled).toBe(false)
  })
})

describe('Doubao agent-details form locks the private MCP textarea', () => {
  it('disables the JSON textarea and shows the inline explanation', async () => {
    // Host-level model: buildPayload never emits mcp fields for a Doubao command.
    const detected = {
      id: 'doubao', name: 'Doubao CLI', detected: true, defaultCommand: 'doubao', defaultArgs: ['acp', 'serve'],
    }
    const form = initialForm(detected, undefined)
    const payload = buildPayload(form, detected, true)
    expect('mcpServers' in payload).toBe(false)
    expect(payload.skillsMcpEnabled).toBe(false)
    expect(payload.sharedMcpEnabled).toBe(false)
    expect(payload.allowChatDelegate).toBeUndefined()
    // And a saved host def with empty MCP fields compares clean (no phantom dirty).
    expect(payloadEquals(payload, {
      id: 'doubao', title: 'Doubao CLI', command: 'doubao', args: ['acp', 'serve'], env: {},
      allowedCwdRoots: [], skillsMcpEnabled: false, sharedMcpEnabled: false,
    })).toBe(true)

    const fixture = await mountPanel({
      agents: [
        { id: 'doubao', title: 'Doubao CLI', command: 'doubao', args: ['acp', 'serve'], cwd: '/work', allowedCwdRoots: ['/work'] },
      ],
    })
    await click(byRole('button', '管理 Doubao CLI'))
    await detail('高级', 'Doubao CLI')
    const area = screen.getByRole('textbox', { name: 'MCP 服务器（JSON）' }) as HTMLTextAreaElement
    expect(area.disabled).toBe(true)
    expect(screen.getByText(DOUBAO_CAPABILITY_COPY.privateMcp.zh)).toBeTruthy()
    expect(fixture.calls.some(call => call.endpoint === 'agent/save')).toBe(false)
  })
})

describe('Assistant dedicated agent dropdown marks Doubao unselectable', () => {
  it('disables the Doubao option and explains a persisted Doubao pick', async () => {
    const { acp, ui } = makeFakeStore({
      agents: [
        { id: 'a1', title: 'Agent One', command: 'a1', args: [], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
        { id: 'doubao', title: 'Doubao CLI', command: 'doubao', args: ['acp', 'serve'], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
      ],
    }, { settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false, channel: 'acp' } })
    render(createElement(AssistantSettingsTab, { acp, ui }))
    const select = screen.getByLabelText('专用智能体') as HTMLSelectElement
    const options = [...select.options]
    const doubao = options.find(o => o.value === 'doubao') as HTMLOptionElement
    expect(doubao.disabled).toBe(true)
    expect(doubao.textContent).toContain('豆包不支持助理工具')
    const a1 = options.find(o => o.value === 'a1') as HTMLOptionElement
    expect(a1.disabled).toBe(false)
  })

  it('shows the refusal copy when a persisted Doubao pick is selected', async () => {
    const { acp, ui } = makeFakeStore(
      {
        agents: [
          { id: 'doubao', title: 'Doubao CLI', command: 'doubao', args: ['acp', 'serve'], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
        ],
      },
      { settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false, channel: 'acp', overrideAgentId: 'doubao' } },
    )
    render(createElement(AssistantSettingsTab, { acp, ui }))
    expect(screen.getByText(DOUBAO_CAPABILITY_COPY.assistantOverride.zh)).toBeTruthy()
  })
})

describe('Login panel offers in-panel QR sign-in for Doubao', () => {
  it('shows the 扫码登录 block when ACP advertises no auth methods', async () => {
    const fixture = createPanelFixture({
      agents: [{ id: 'doubao', title: 'Doubao CLI', command: 'doubao', args: ['acp', 'serve'], cwd: '/work', allowedCwdRoots: ['/work'] }],
      authMethods: [],
    })
    await fixture.ready
    render(createElement(LoginMethods, { acp: fixture.store, agentId: 'doubao', variant: 'strip' }))
    // Trigger the read the way the settings tab does.
    fixture.store.loadAuthMethods('doubao')
    expect(await screen.findByRole('button', { name: '扫码登录' })).toBeTruthy()
    expect(screen.queryByText('该 agent 未提供登录方式；如需登录请查阅其官方文档。')).toBeNull()
    expect(screen.getByRole('region', { name: '豆包扫码登录' })).toBeTruthy()
  })
})
