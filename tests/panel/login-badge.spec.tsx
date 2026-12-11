// @vitest-environment jsdom
// The row's login badge as a LOGOUT control: only when the host advertises a
// verified path (`AgentView.logout`) does 已登录 become a button, and even then
// the action is behind a confirm popover — at rest the cell reads 已登录, on
// hover/focus it reads 退出登录 in the SAME cell, so engaging it can never
// widen the info line. Without a verified path it stays a plain badge: no
// control that could only fail.
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentRow } from '../../src/client/panel/agent-row.tsx'
import type { DetectedAgentInfo } from '../../src/protocol.ts'
import { createPanelFixture, type PanelFixtureOptions } from '../panel-fixture.ts'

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

const AGENTS = [{
  id: 'gemini', title: 'Gemini CLI', command: 'gemini', args: ['--acp'],
  cwd: '/workspace', allowedCwdRoots: ['/workspace'], env: {},
}]

const TERMINAL = { kind: 'terminal' as const, command: 'opencode auth logout' }

/**
 * Mount one row whose badge is already authenticated (the state a completed
 * login or an answered prompt leaves behind), with the host advertising
 * whatever `agentLogoutView` says.
 */
async function mountAuthenticated(options: PanelFixtureOptions = {}) {
  const fixture = createPanelFixture({ agents: AGENTS, ...options })
  await fixture.ready
  await fixture.applyEvent({
    type: 'agent/exposure',
    agentId: 'gemini',
    autoDiscoverModels: true,
    skillsMcpEnabled: true,
    lastAuthAt: Date.UTC(2026, 11, 1),
    lastAuthMethodId: 'oauth',
    authState: 'authenticated',
  })
  // Both halves come from the snapshot, like prod: the row's `detected` copy
  // is where the last-login date reaches the badge's tooltip.
  const snapshot = fixture.store.getSnapshot()
  const detected = snapshot.detectedAgents.find(entry => entry.id === 'gemini') ?? CONFIGURED
  const activeAgent = snapshot.agents.find(agent => agent.id === 'gemini')
  render(createElement(AgentRow, {
    detected,
    acp: fixture.store,
    activeAgent,
    isDefault: false,
    synthesized: false,
    active: true,
  }))
  return fixture
}

const click = async (element: HTMLElement) => { await act(async () => { fireEvent.click(element) }) }
const badge = () => document.querySelector('.dwa-login-badge') as HTMLButtonElement | null
const popover = () => document.querySelector('.dwa-logout-menu') as HTMLElement | null
/**
 * The confirm button INSIDE the popover. It cannot be looked up by name: once
 * the badge is focused its own accessible name becomes 退出登录 too (the hover
 * label takes the cell), so a name query would match both.
 */
const confirmButton = () => popover()?.querySelector('button.dwa-btn-danger') as HTMLButtonElement

describe('the login badge without a verified logout path', () => {
  it('stays a plain badge: no control that could only fail', async () => {
    const fixture = await mountAuthenticated()
    const plain = screen.getByText('已登录')
    expect(plain.tagName).toBe('SPAN')
    expect(plain.className).toContain('dwa-badge-success')
    expect(badge()).toBeNull()
    expect(screen.queryByText('退出登录')).toBeNull()
    // Nothing was asked of the host either.
    expect(fixture.calls.some(call => call.endpoint === 'agent/auth-logout')).toBe(false)
  })

  it('offers no control on 未登录 even when a path is advertised', async () => {
    const fixture = createPanelFixture({ agents: AGENTS, agentLogoutView: { gemini: TERMINAL } })
    await fixture.ready
    await fixture.applyEvent({
      type: 'agent/exposure', agentId: 'gemini', autoDiscoverModels: true, skillsMcpEnabled: true, authState: 'unauthenticated',
    })
    render(createElement(AgentRow, {
      detected: CONFIGURED, acp: fixture.store, isDefault: false, synthesized: false, active: true,
      activeAgent: fixture.store.getSnapshot().agents.find(agent => agent.id === 'gemini'),
    }))
    expect(screen.getByText('未登录').className).toContain('dwa-badge-warn')
    expect(badge()).toBeNull()
  })
})

describe('the login badge as a logout control', () => {
  it('keeps both labels in one cell and hides the action behind a confirm step', async () => {
    const fixture = await mountAuthenticated({ agentLogoutView: { gemini: { kind: 'acp' } } })
    const control = badge()
    expect(control).toBeTruthy()
    // Rest label and hover label live in the same button: engaging it cannot
    // shift the info line.
    expect(control?.querySelector('.dwa-login-badge-rest')?.textContent).toBe('已登录')
    expect(control?.querySelector('.dwa-login-badge-hover')?.textContent).toBe('退出登录')
    expect(control?.getAttribute('aria-haspopup')).toBe('dialog')
    expect(control?.getAttribute('aria-expanded')).toBe('false')
    // Only the rest label is visible, so the accessible name must still say
    // what the control does.
    expect(control?.getAttribute('aria-label')).toBe('已登录，点击退出登录')
    // No popover before the click: a stray click must never log anything out.
    expect(popover()).toBeNull()

    await click(control as HTMLButtonElement)
    expect(popover()).toBeTruthy()
    expect(control?.getAttribute('aria-expanded')).toBe('true')
    // The ACP path has no command to show — only the sentence.
    expect(screen.getByText('将通知这个 agent 退出当前登录。')).toBeTruthy()
    expect(document.querySelector('.dwa-logout-command')).toBeNull()
    // Cancel closes it and asks the host for nothing.
    await click(screen.getByRole('button', { name: '取消' }))
    expect(popover()).toBeNull()
    expect(fixture.calls.some(call => call.endpoint === 'agent/auth-logout')).toBe(false)
  })

  it('shows the exact terminal line and sends it verbatim on confirm', async () => {
    const fixture = await mountAuthenticated({ agentLogoutView: { gemini: TERMINAL } })
    await click(badge() as HTMLButtonElement)
    expect(screen.getByText('opencode auth logout', { selector: 'code.dwa-logout-command' })).toBeTruthy()
    await click(confirmButton())
    await waitFor(() => {
      const call = fixture.calls.find(entry => entry.endpoint === 'agent/auth-logout')
      expect(call?.payload).toEqual({ agentId: 'gemini', command: 'opencode auth logout' })
    })
    // A real logout flips the observed state: the popover goes with the badge
    // it hung from, and the row now reads 未登录.
    await waitFor(() => expect(popover()).toBeNull())
    expect(screen.getByText('未登录')).toBeTruthy()
    expect(badge()).toBeNull()
  })

  it('sends no command on the ACP path', async () => {
    const fixture = await mountAuthenticated({ agentLogoutView: { gemini: { kind: 'acp' } } })
    await click(badge() as HTMLButtonElement)
    await click(confirmButton())
    await waitFor(() => {
      const call = fixture.calls.find(entry => entry.endpoint === 'agent/auth-logout')
      expect(call?.payload).toEqual({ agentId: 'gemini' })
    })
  })

  it('says it is working while the host runs, and cannot be double-fired', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    await mountAuthenticated({ agentLogoutView: { gemini: TERMINAL }, agentLogoutGate: gate })
    await click(badge() as HTMLButtonElement)
    await click(confirmButton())
    await waitFor(() => expect(screen.getByRole('button', { name: /正在退出…/ })).toBeTruthy())
    expect((screen.getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { release() })
    await waitFor(() => expect(popover()).toBeNull())
  })

  it('cannot be closed while the logout is in flight (the failure sentence has nowhere else to go)', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    await mountAuthenticated({
      agentLogoutView: { gemini: TERMINAL },
      agentLogoutGate: gate,
      agentLogout: { ok: false, kind: 'terminal', command: 'opencode auth logout', reason: 'exit-code' },
    })
    await click(badge() as HTMLButtonElement)
    await click(confirmButton())
    await waitFor(() => expect(screen.getByRole('button', { name: /正在退出…/ })).toBeTruthy())
    // Neither the badge nor an outside click may dismiss it mid-run.
    await click(badge() as HTMLButtonElement)
    fireEvent.mouseDown(document.body)
    expect(popover()).toBeTruthy()
    await act(async () => { release() })
    // The failure lands INSIDE the still-open popover.
    await waitFor(() => expect(screen.getByText(/退出命令返回了失败/)).toBeTruthy())
    expect(popover()).toBeTruthy()
  })

  it('closes on an outside click and on Escape, like every other panel menu', async () => {
    await mountAuthenticated({ agentLogoutView: { gemini: { kind: 'acp' } } })
    await click(badge() as HTMLButtonElement)
    expect(popover()).toBeTruthy()
    fireEvent.mouseDown(document.body)
    expect(popover()).toBeNull()
    await click(badge() as HTMLButtonElement)
    expect(popover()).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(popover()).toBeNull()
  })

  it('keeps a failed logout inside the popover, with the host\'s cause in the panel\'s words', async () => {
    const fixture = await mountAuthenticated({
      agentLogoutView: { gemini: TERMINAL },
      agentLogout: { ok: false, kind: 'terminal', command: 'opencode auth logout', reason: 'still-authenticated' },
    })
    await click(badge() as HTMLButtonElement)
    await click(confirmButton())
    await waitFor(() => expect(screen.getByText(/退出命令已执行，但 agent 仍报告有已保存的登录/)).toBeTruthy())
    // The popover stays open on the badge that is still 已登录: nothing moved.
    expect(popover()).toBeTruthy()
    expect(screen.getByText('已登录')).toBeTruthy()
    expect(fixture.calls.filter(call => call.endpoint === 'agent/auth-logout')).toHaveLength(1)
  })

  it('writes its own sentence for each classified failure', async () => {
    const cases: Array<{ answer: PanelFixtureOptions['agentLogout']; text: RegExp }> = [
      { answer: { ok: false, kind: 'terminal', command: 'opencode auth logout', reason: 'exit-code' }, text: /退出命令返回了失败/ },
      { answer: { ok: false, kind: 'terminal', command: 'opencode auth logout', reason: 'timeout' }, text: /等待退出窗口超时/ },
      { answer: { ok: false, kind: 'terminal', command: 'opencode auth logout', reason: 'window-closed' }, text: /退出窗口已关闭/ },
      { answer: { ok: false, kind: 'terminal', command: 'opencode auth logout', reason: 'window-unsupported' }, text: /没能打开终端窗口/ },
      { answer: { ok: false, kind: 'acp', error: 'agent said no', reason: 'agent-refused' }, text: /agent 拒绝了这次退出登录：agent said no/ },
      { answer: { ok: false, kind: 'terminal', command: 'opencode auth logout', reason: 'verify-unavailable' }, text: /这次没能向 agent 核实登录状态/ },
    ]
    for (const { answer, text } of cases) {
      cleanup()
      await mountAuthenticated({ agentLogoutView: { gemini: TERMINAL }, agentLogout: answer })
      await click(badge() as HTMLButtonElement)
      await click(confirmButton())
      await waitFor(() => expect(screen.getByText(text)).toBeTruthy())
      expect(popover()).toBeTruthy()
    }
  })

  it('names a refusal in its own words, and leaves an unrecognised one to the host', async () => {
    await mountAuthenticated({
      agentLogoutView: { gemini: TERMINAL },
      agentLogoutError: { code: 'command_changed', message: 'acp: the logout command changed since it was shown; review it again' },
    })
    await click(badge() as HTMLButtonElement)
    await click(confirmButton())
    await waitFor(() => expect(screen.getByText(/退出命令已变化，请重新确认命令后再试/)).toBeTruthy())

    cleanup()
    await mountAuthenticated({
      agentLogoutView: { gemini: TERMINAL },
      agentLogoutError: { code: 'bad_payload', message: 'acp: command exceeds 4096 chars' },
    })
    await click(badge() as HTMLButtonElement)
    await click(confirmButton())
    // The dispatch layer answers `bad_payload` for a malformed payload too, so
    // that code must NOT be translated into "the command changed".
    await waitFor(() => expect(screen.getByText('acp: command exceeds 4096 chars')).toBeTruthy())
  })

  it('never writes a logout failure into the login entry\'s own error row', async () => {
    // The login panel's `authErrors` row belongs to the login entry the user
    // did not touch; the popover that started the logout carries its own.
    const fixture = await mountAuthenticated({
      agentLogoutView: { gemini: TERMINAL },
      agentLogout: { ok: false, kind: 'terminal', command: 'opencode auth logout', reason: 'exit-code' },
    })
    await click(badge() as HTMLButtonElement)
    await click(confirmButton())
    await waitFor(() => expect(screen.getByText(/退出命令返回了失败/)).toBeTruthy())
    expect(fixture.store.getSnapshot().authErrors).toEqual({})
  })

  it('keeps the last-login tooltip on the control', async () => {
    await mountAuthenticated({ agentLogoutView: { gemini: { kind: 'acp' } } })
    expect(badge()?.getAttribute('title')).toMatch(/上次登录/)
  })
})

describe('the row without an AgentView (an older host half)', () => {
  it('renders the plain badge: absence of a view is not a logout path', async () => {
    const fixture = createPanelFixture({ agents: AGENTS })
    await fixture.ready
    await fixture.applyEvent({
      type: 'agent/exposure', agentId: 'gemini', autoDiscoverModels: true, skillsMcpEnabled: true, authState: 'authenticated',
    })
    render(createElement(AgentRow, {
      detected: CONFIGURED, acp: fixture.store, isDefault: false, synthesized: false, active: true,
    }))
    const plain = screen.getByText('已登录')
    expect(plain.tagName).toBe('SPAN')
    expect(badge()).toBeNull()
  })
})
