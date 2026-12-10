// @vitest-environment jsdom
// The one-click install strip on an agent card. Two things it must never do:
// run before the user has seen the exact command, and hide the reason a run
// failed (an older host, a refused RPC, or a `spawn` error has no output at
// all, so the log tail cannot be the only place a reason can appear).
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentRow } from '../../src/client/panel/agent-row.tsx'
import type { DetectedAgentInfo } from '../../src/protocol.ts'
import { createPanelFixture, type PanelFixtureOptions } from '../panel-fixture.ts'

afterEach(cleanup)

const INSTALL_LINE = 'npm install -g @google/gemini-cli'

const PRESET: DetectedAgentInfo = {
  id: 'gemini',
  name: 'Gemini CLI',
  description: 'Gemini CLI — run as `gemini --acp` over stdio',
  detected: false,
  defaultCommand: 'gemini',
  defaultArgs: ['--acp'],
  install: { kind: 'npm', command: INSTALL_LINE },
}

async function mount(options: PanelFixtureOptions = {}) {
  const fixture = createPanelFixture(options)
  await fixture.ready
  render(createElement(AgentRow, {
    detected: PRESET,
    acp: fixture.store,
    isDefault: false,
    synthesized: false,
    active: true,
  }))
  return fixture
}

const installButton = () => screen.getByRole('button', { name: /安装 Gemini CLI/ })
const click = async (element: HTMLElement) => { await act(async () => { fireEvent.click(element) }) }

describe('one-click install', () => {
  it('keeps the trigger OUTSIDE the row header, where the add-agent panel still shows it', async () => {
    await mount()
    const button = installButton()
    // `.dwa-add-panel .dwa-agent-row { display: none }`: a button inside the
    // header would be invisible exactly where an uninstalled preset is picked.
    expect(button.closest('.dwa-agent-row')).toBeNull()
    expect(button.closest('.dwa-install-strip')).not.toBeNull()
  })

  it('shows the exact command and runs nothing until confirmed', async () => {
    const fixture = await mount()
    await click(installButton())
    expect(screen.getByText(INSTALL_LINE)).toBeTruthy()
    await click(screen.getByRole('button', { name: /取消/ }))
    expect(screen.queryByText(INSTALL_LINE)).toBeNull()
    expect(fixture.calls.some(call => call.endpoint === 'agent/install')).toBe(false)
  })

  it('runs the confirmed line and reports the outcome', async () => {
    const fixture = await mount()
    await click(installButton())
    await click(screen.getByRole('button', { name: /运行安装/ }))
    // This row's `detected` prop never changes (it is rendered in isolation),
    // so the success branch that matters here is "ran, still not found".
    await waitFor(() => expect(screen.getByText(/安装命令执行完了|installer finished/)).toBeTruthy())
    expect(screen.getByText('fake install finished')).toBeTruthy()
    const call = fixture.calls.find(entry => entry.endpoint === 'agent/install')
    // The browser echoes the line it displayed; the host refuses a different one.
    expect(call?.payload).toMatchObject({ agentId: 'gemini', command: INSTALL_LINE })
  })

  it('renders the host’s reason even when the run produced no output', async () => {
    await mount({ agentInstall: { ok: false, log: [], error: 'acp: no verified install command for "gemini"' } })
    await click(installButton())
    await click(screen.getByRole('button', { name: /运行安装/ }))
    await waitFor(() => expect(screen.getByText(/no verified install command/)).toBeTruthy())
  })
})
