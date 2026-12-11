// @vitest-environment jsdom
// The settings-row login entry: the closed button sits in the header actions
// next to 管理 (no strip row of its own), the OPEN methods branch hangs below
// the header outside the collapsible body (a first-run gesture, not an edit),
// present only for configured agents, probing nothing until 登录 is clicked,
// showing the terminal command verbatim, and giving the api-key-class method
// no button at all — the key never passes through this plugin.
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentRow } from '../../src/client/panel/agent-row.tsx'
import type { DetectedAgentInfo } from '../../src/protocol.ts'
import { createPanelFixture } from '../panel-fixture.ts'

afterEach(cleanup)

const CONFIGURED: DetectedAgentInfo = {
  id: 'gemini',
  name: 'Gemini CLI',
  description: 'Gemini CLI',
  detected: true,
  executablePath: '/usr/bin/gemini',
  defaultCommand: 'gemini',
  defaultArgs: ['--acp'],
  currentConfig: {
    id: 'gemini', title: 'Gemini CLI', command: 'gemini', args: ['--acp'],
    cwd: '/workspace', allowedCwdRoots: ['/workspace'], env: {},
  },
}

async function mount(detected: DetectedAgentInfo = CONFIGURED) {
  const fixture = createPanelFixture({
    agents: [{
      id: 'gemini', title: 'Gemini CLI', command: 'gemini', args: ['--acp'],
      cwd: '/workspace', allowedCwdRoots: ['/workspace'], env: {},
    }],
  })
  await fixture.ready
  render(createElement(AgentRow, {
    detected,
    acp: fixture.store,
    isDefault: false,
    synthesized: false,
    active: true,
  }))
  return fixture
}

const click = async (element: HTMLElement) => { await act(async () => { fireEvent.click(element) }) }
const loginButton = () => screen.getByRole('button', { name: /登录 Gemini CLI/ })

describe('settings-row login strip', () => {
  it('sits in the header actions next to 管理 (no strip row of its own), outside the body, probing nothing until clicked', async () => {
    const fixture = await mount()
    const button = loginButton()
    expect(button.closest('.dwa-agent-body')).toBeNull()
    expect(button.closest('.dwa-login-strip')).toBeNull()
    expect(button.closest('.dwa-row-actions')).toBeTruthy()
    // The header entry is the row's own grid cell content, NOT inside the
    // name column: a regression that stuffed the open branch into the
    // header squeezed the agent name to one character per line.
    expect(button.closest('.dwa-agent-summary')).toBeNull()
    expect(screen.getByRole('button', { name: /管理 Gemini CLI/ })).toBeTruthy()
    expect(fixture.calls.some(call => call.endpoint === 'agent/auth-methods')).toBe(false)
    await click(button)
    await waitFor(() => expect(screen.getByText(/--login/)).toBeTruthy())
    // The open branch hangs below the header in its own strip row, and the
    // header entry is gone while it shows (one open state, two renderings:
    // never both — never neither).
    expect(screen.getByText(/--login/).closest('.dwa-login-strip')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /登录 Gemini CLI/ })).toBeNull()
    expect(fixture.calls.some(call => call.endpoint === 'agent/auth-methods')).toBe(true)
  })

  it('shows the exact terminal command and runs it only from the window button', async () => {
    const fixture = await mount()
    await click(loginButton())
    await waitFor(() => expect(screen.getByText('gemini --acp --login')).toBeTruthy())
    await click(screen.getByRole('button', { name: /在终端中运行登录/ }))
    await waitFor(() => {
      const call = fixture.calls.find(entry => entry.endpoint === 'agent/authenticate')
      expect(call?.payload).toMatchObject({ agentId: 'gemini', methodId: 'terminal-login', command: 'gemini --acp --login' })
    })
  })

  it('gives the api-key-class method an env-var row and no login button', async () => {
    await mount()
    await click(loginButton())
    await waitFor(() => expect(screen.getByText(/FAKE_API_KEY/)).toBeTruthy())
    expect(screen.queryByRole('button', { name: /使用API key|Log in with API key/ })).toBeNull()
    expect(screen.getByRole('button', { name: /复制变量名/ })).toBeTruthy()
  })

  it('shows no state line before any login evidence (and no flow narration)', async () => {
    await mount()
    // No login has completed and no prompt has answered: the strip states
    // nothing — above all not the old "会先给你看登录方式" narration.
    expect(screen.queryByText(/会先给你看登录方式/)).toBeNull()
    expect(screen.queryByText(/已登录/)).toBeNull()
    expect(screen.queryByText(/未登录/)).toBeNull()
  })

  it('a failed login flips the strip to 未登录', async () => {
    const fixture = createPanelFixture({
      agents: [{
        id: 'gemini', title: 'Gemini CLI', command: 'gemini', args: ['--acp'],
        cwd: '/workspace', allowedCwdRoots: ['/workspace'], env: {},
      }],
      agentAuthenticate: { ok: false, methodId: 'oauth', error: 'acp: login refused' },
    })
    await fixture.ready
    render(createElement(AgentRow, {
      detected: CONFIGURED, acp: fixture.store, isDefault: false, synthesized: false, active: true,
    }))
    await click(loginButton())
    await waitFor(() => expect(screen.getByText(/--login/)).toBeTruthy())
    await click(screen.getByRole('button', { name: /使用OAuth登录|Log in with OAuth/ }))
    await waitFor(() => expect(screen.getByText(/login refused/)).toBeTruthy())
    await click(screen.getByRole('button', { name: /收起/ }))
    await waitFor(() => expect(screen.getByText('未登录')).toBeTruthy())
  })

  it('is absent for an unconfigured preset (nothing to probe)', async () => {
    const unconfigured: DetectedAgentInfo = { ...CONFIGURED, currentConfig: undefined, detected: false }
    await mount(unconfigured)
    expect(screen.queryByRole('button', { name: /登录 Gemini CLI/ })).toBeNull()
  })

  it('a login landing while the row is open neither dirties the form nor is wiped by the next save', async () => {
    // B3 regression: the strip's own login writes `lastAuthAt` host-side and
    // the resync pulls it into `currentConfig`. Without the server→form sync,
    // `payloadEquals` compared the stale form copy against the fresh host
    // value — phantom-dirty — and the next full save sent a payload with no
    // date, wiping the login the user just completed. Mounted through the
    // real section so `detected` flows from the store snapshot like prod.
    const { AcpSettingsSection } = await import('../../src/client/panel.tsx')
    const fixture = createPanelFixture({
      agents: [{
        id: 'gemini', title: 'Gemini CLI', command: 'gemini', args: ['--acp'],
        cwd: '/workspace', allowedCwdRoots: ['/workspace'], env: {},
      }],
    })
    await fixture.ready
    render(createElement(AcpSettingsSection, { acp: fixture.store }))
    await click(loginButton())
    await waitFor(() => expect(screen.getByText(/--login/)).toBeTruthy())
    await click(screen.getByRole('button', { name: /在终端中运行登录/ }))
    await waitFor(() => {
      const info = fixture.store.getSnapshot().detectedAgents.find(entry => entry.id === 'gemini')
      expect(info?.currentConfig?.lastAuthAt).toBeTypeOf('number')
    })
    // Collapse the panel: the entry returns to the header, where the state
    // reads alongside the button — the login just completed, so it shows
    // the date beside 已登录 in the header hint.
    await click(screen.getByRole('button', { name: /收起/ }))
    await waitFor(() => expect(screen.getByText(/上次登录/)).toBeTruthy())
    // Still clean: no save warning, no dirty save button enabled by the login.
    expect(screen.queryByText(/与当前会话相关的保存会中断/)).toBeNull()
    // An unrelated edit (title) + save must carry the date through.
    await click(screen.getByRole('button', { name: /收起 Gemini CLI|管理 Gemini CLI/ }))
    await click(screen.getByRole('button', { name: /连接/ }))
    const titleBox = screen.getByRole('textbox', { name: '显示名' }) as HTMLInputElement
    await act(async () => { fireEvent.change(titleBox, { target: { value: 'Gemini Renamed' } }) })
    const saveButton = await screen.findByRole('button', { name: /保存/ })
    await click(saveButton)
    await waitFor(() => {
      const save = fixture.calls.find(entry => entry.endpoint === 'agent/save')
      expect(save).toBeTruthy()
      const payload = save!.payload as { lastAuthAt?: number; lastAuthMethodId?: string }
      expect(payload.lastAuthAt).toBeTypeOf('number')
      expect(payload.lastAuthMethodId).toBe('terminal-login')
    })
  })
})
