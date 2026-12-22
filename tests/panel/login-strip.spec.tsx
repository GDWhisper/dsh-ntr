// @vitest-environment jsdom
// The settings-row login panel: a「登录」tab of its own inside 管理 (the
// observed state stays the badge in the row's info line), present only for
// configured agents, probing nothing until that tab is entered and re-probing
// on every entry, spinning at the right end of the tab row (a native
// indeterminate <progress>) so the method list never moves, keeping a login
// that waits on its terminal window across a tab switch or a collapsed row,
// showing the terminal command verbatim in a code block, and giving the
// api-key-class method no button at all — the key never passes through this
// plugin.
import { createElement, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentRow } from '../../src/client/panel/agent-row.tsx'
import { LoginPanel } from '../../src/client/login-panel.tsx'
import type { AgentAuthenticateResult, AgentView, DetectedAgentInfo } from '../../src/protocol.ts'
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

async function mount(detected: DetectedAgentInfo = CONFIGURED, options: PanelFixtureOptions = {}) {
  const fixture = createPanelFixture({ agents: AGENTS, ...options })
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
/**
 * Open the row (管理) and enter its「登录」tab — the gesture that probes.
 * `title` names the row; the tab itself is the same button for every agent.
 */
const openLogin = async (title = 'Gemini CLI') => {
  await click(screen.getByRole('button', { name: new RegExp(`管理 ${title}`) }))
  await click(screen.getByRole('button', { name: '登录' }))
}

describe('the login panel carries the settings stylesheet with it', () => {
  it('injects the sheet itself, and its design variables cover the dock surfaces', async () => {
    // MUST stay the first render in this file: `ensureStyle()` injects once
    // per module instance, so rendering the panel ALONE is what proves the
    // panel asked for the sheet — the conversation card is mounted outside
    // `.dwa-root`, where the settings page's stylesheet never reaches.
    const fixture = createPanelFixture({ agents: AGENTS })
    await fixture.ready
    render(createElement(LoginPanel, { acp: fixture.store, agentId: 'gemini', variant: 'card', open: false, onOpenChange: () => {} }))
    const style = [...document.head.querySelectorAll('style')]
      .map(node => node.textContent ?? '')
      .find(text => text.includes('.dwa-login-strip-strip')) ?? ''
    expect(style).toContain('.dwa-root, .dwa-login-strip, .ntr-auth-banner {')
    // The panel is its own surface: it must not inherit the banner's error ink.
    expect(style).toContain('.dwa-login-strip { color: var(--dsw-alias-label-primary')
    // STYLE is a template literal, so a stray backtick or a `${` splits it
    // into two halves that are each still valid TypeScript — the loss is
    // silent. Balanced braces are the cheapest proof the whole sheet is here.
    expect((style.match(/\{/g) ?? []).length).toBe((style.match(/\}/g) ?? []).length)
  })
})

describe('settings-row login panel', () => {
  it('is a tab inside 管理: no header entry, and nothing is probed until the tab is entered', async () => {
    const fixture = await mount()
    // The header carries 管理 and ⋯ only — the login surface is not a row
    // action, and the row spends no line on a resting entry.
    expect(screen.queryByRole('button', { name: /登录 Gemini CLI/ })).toBeNull()
    expect(screen.getByRole('button', { name: /管理 Gemini CLI/ })).toBeTruthy()
    expect(screen.getByTitle('更多操作')).toBeTruthy()
    expect(screen.getByTitle('更多操作').closest('.dwa-row-actions')).toBeTruthy()
    // No login has completed and no prompt has answered, so the info line
    // carries neither a badge nor the separator that only exists for it.
    expect(document.querySelector('.dwa-agent-meta .dwa-badge')).toBeNull()
    expect(fixture.calls.some(call => call.endpoint === 'agent/auth-methods')).toBe(false)

    // Opening the row is not the gesture either: the tab only exists once the
    // row is open, and nothing is read before it is entered.
    await click(screen.getByRole('button', { name: /管理 Gemini CLI/ }))
    expect(fixture.calls.some(call => call.endpoint === 'agent/auth-methods')).toBe(false)
    const tab = screen.getByRole('button', { name: '登录' })
    expect(tab.closest('.dwa-agent-body')).toBeTruthy()
    expect(tab.getAttribute('aria-pressed')).toBe('false')
    // 模型 · 连接 · 登录 · 原生会话 · 高级: the catch-all stays last.
    expect([...document.querySelectorAll('.dwa-detail-tabs > button')].map(node => node.textContent))
      .toEqual(['模型', '连接', '登录', '原生会话', '高级'])

    await click(tab)
    await waitFor(() => expect(screen.getByText(/--login/)).toBeTruthy())
    // The methods live in the tab's own section, inside the collapsible body.
    const panel = screen.getByText(/--login/).closest('.dwa-login-strip')
    expect(panel?.className).toContain('dwa-login-strip-strip')
    expect(panel?.closest('.dwa-agent-body')).toBeTruthy()
    expect(tab.getAttribute('aria-pressed')).toBe('true')
    // The command is a code block; the credential note is the panel's footnote.
    expect(screen.getByText('gemini --acp --login', { selector: '.dwa-login-command-text' })).toBeTruthy()
    expect(screen.getByText('登录凭据只保存在 agent 自己的配置中。')).toBeTruthy()
    // The tab is its own open/close: the panel has no 收起 of its own, and the
    // row header still names the agent this login belongs to.
    expect(screen.queryByRole('button', { name: '收起' })).toBeNull()
    expect(screen.getByRole('button', { name: /收起 Gemini CLI/ })).toBeTruthy()
    expect(fixture.calls.some(call => call.endpoint === 'agent/auth-methods')).toBe(true)
  })

  it('re-runs the readout on every entry, so a login finished outside the panel is seen', async () => {
    const fixture = await mount()
    await openLogin()
    await waitFor(() => expect(screen.getByText(/--login/)).toBeTruthy())
    const probes = () => fixture.calls.filter(call => call.endpoint === 'agent/auth-methods').length
    expect(probes()).toBe(1)

    // Leaving and re-entering the tab is a new gesture: the host re-reads
    // (methods plus the agent's own status probe) instead of the browser
    // answering from its own copy.
    await click(screen.getByRole('button', { name: '连接' }))
    await click(screen.getByRole('button', { name: '登录' }))
    await waitFor(() => expect(probes()).toBe(2))

    // So is coming back to a row that was collapsed while the tab was showing.
    await click(screen.getByRole('button', { name: /收起 Gemini CLI/ }))
    await click(screen.getByRole('button', { name: /管理 Gemini CLI/ }))
    await waitFor(() => expect(probes()).toBe(3))
  })

  it('reads the login methods from the tab row, so the method list never moves', async () => {
    let release!: () => void
    let gate = new Promise<void>(resolve => { release = resolve })
    await mount(CONFIGURED, { agentAuthMethodsGate: () => gate })
    await click(screen.getByRole('button', { name: /管理 Gemini CLI/ }))
    await click(screen.getByRole('button', { name: '登录' }))

    // First entry: nothing is listed yet, and the spinner sits at the right
    // end of the tab row — never in the tab's content. It is a native
    // indeterminate <progress> (no value), so assistive tech reads the busy
    // state from the element itself.
    const status = await screen.findByRole('progressbar', { name: '正在读取登录方式…' })
    expect(status.closest('.dwa-detail-tabs')).toBeTruthy()
    expect(status.closest('.dwa-login-strip')).toBeNull()
    expect(status.hasAttribute('value')).toBe(false)
    expect(screen.queryByText(/--login/)).toBeNull()
    await act(async () => { release() })
    await waitFor(() => expect(screen.getByText('gemini --acp --login')).toBeTruthy())
    expect(screen.queryByRole('progressbar')).toBeNull()

    // Re-entry with the list already there (the reported jitter): the list
    // stays exactly where it was, and the spinner is in the tab row again.
    gate = new Promise<void>(resolve => { release = resolve })
    await click(screen.getByRole('button', { name: '连接' }))
    await click(screen.getByRole('button', { name: '登录' }))
    const again = await screen.findByRole('progressbar', { name: '正在读取登录方式…' })
    expect(again.closest('.dwa-detail-tabs')).toBeTruthy()
    expect(screen.getByText('gemini --acp --login')).toBeTruthy()
    expect(document.querySelector('.dwa-login-strip')?.textContent).not.toContain('正在读取登录方式')

    await act(async () => { release() })
    await waitFor(() => expect(screen.queryByRole('progressbar')).toBeNull())
    expect(screen.getByText('gemini --acp --login')).toBeTruthy()
  })

  it('remembers an entry that lands while a read is in flight, and re-reads once it settles', async () => {
    let releaseFirst!: () => void
    let releaseSecond!: () => void
    let gate = new Promise<void>(resolve => { releaseFirst = resolve })
    const fixture = await mount(CONFIGURED, { agentAuthMethodsGate: () => gate })
    await click(screen.getByRole('button', { name: /管理 Gemini CLI/ }))
    await click(screen.getByRole('button', { name: '登录' }))
    const probes = () => fixture.calls.filter(call => call.endpoint === 'agent/auth-methods').length
    expect(probes()).toBe(1)

    // Leaving and re-entering while the first read is still out: never two
    // reads at once, and the second entry is not forgotten.
    await click(screen.getByRole('button', { name: '连接' }))
    await click(screen.getByRole('button', { name: '登录' }))
    expect(probes()).toBe(1)

    // The queued read only starts once the first one has settled.
    gate = new Promise<void>(resolve => { releaseSecond = resolve })
    await act(async () => { releaseFirst() })
    await waitFor(() => expect(probes()).toBe(2))
    await act(async () => { releaseSecond() })
    await waitFor(() => expect(screen.queryByRole('progressbar')).toBeNull())
    expect(probes()).toBe(2)
  })

  it('keeps a login waiting on its terminal window across a tab switch and a collapsed row', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const fixture = await mount(CONFIGURED, { agentAuthenticateGate: gate })
    await openLogin()
    await waitFor(() => expect(screen.getByText('gemini --acp --login')).toBeTruthy())
    await click(screen.getByRole('button', { name: /在终端中运行登录/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: /正在等待终端窗口…/ })).toBeTruthy())

    // The tab is display-toggled, not unmounted: leaving it (or collapsing the
    // row) must not throw away the wait the host is still holding open.
    await click(screen.getByRole('button', { name: '连接' }))
    await click(screen.getByRole('button', { name: /收起 Gemini CLI/ }))
    await click(screen.getByRole('button', { name: /管理 Gemini CLI/ }))
    await click(screen.getByRole('button', { name: '登录' }))
    expect(screen.getByRole('button', { name: /正在等待终端窗口…/ })).toBeTruthy()

    await act(async () => { release() })
    await waitFor(() => expect(screen.getByRole('button', { name: /在终端中运行登录/ })).toBeTruthy())
    expect(fixture.calls.some(call => call.endpoint === 'agent/authenticate')).toBe(true)
  })

  it('never probes without a gesture: an error row that opens itself on the login tab stays silent', async () => {
    const fixture = createPanelFixture({ agents: AGENTS })
    await fixture.ready
    const running = fixture.store.getSnapshot().agents.find(agent => agent.id === 'gemini')
    const element = (activeAgent?: AgentView) => createElement(AgentRow, {
      detected: CONFIGURED, acp: fixture.store, activeAgent, isDefault: false, synthesized: false, active: true,
    })
    const { rerender } = render(element(running))
    await openLogin()
    await waitFor(() => expect(screen.getByText(/--login/)).toBeTruthy())
    const probes = () => fixture.calls.filter(call => call.endpoint === 'agent/auth-methods').length
    expect(probes()).toBe(1)

    // Collapse the row, then the agent enters the error state: the row opens
    // itself, which is not the user entering the login surface.
    await click(screen.getByRole('button', { name: /收起 Gemini CLI/ }))
    rerender(element(running === undefined ? undefined : { ...running, state: 'error' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /收起 Gemini CLI/ })).toBeTruthy())
    expect(probes()).toBe(1)
  })

  it('lands a row-level test started on the login tab on 连接, where its result shows', async () => {
    const fixture = createPanelFixture({
      agents: AGENTS,
      agentTest: { ok: false, failure: 'timeout', command: 'gemini', durationMs: 5, stderr: [] },
    })
    await fixture.ready
    const errored: AgentView = {
      id: 'gemini', title: 'Gemini CLI', command: 'gemini', args: ['--acp'],
      cwd: '/workspace', allowedCwdRoots: ['/workspace'], state: 'error', liveSessions: [],
    }
    render(createElement(AgentRow, {
      detected: CONFIGURED, activeAgent: errored, acp: fixture.store,
      isDefault: false, synthesized: false, active: true,
    }))
    // The error row is open by itself; entering the login tab probes as usual.
    await click(screen.getByRole('button', { name: '登录' }))
    await waitFor(() => expect(screen.getByText(/--login/)).toBeTruthy())
    await click(screen.getByRole('button', { name: '测试' }))
    await waitFor(() => expect(screen.getByText('连接「gemini」超时')).toBeTruthy())
    expect(screen.getByRole('button', { name: '连接' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('shows the exact terminal command and runs it only from the window button', async () => {
    const fixture = await mount()
    await openLogin()
    await waitFor(() => expect(screen.getByText('gemini --acp --login')).toBeTruthy())
    await click(screen.getByRole('button', { name: /在终端中运行登录/ }))
    await waitFor(() => {
      const call = fixture.calls.find(entry => entry.endpoint === 'agent/authenticate')
      expect(call?.payload).toMatchObject({ agentId: 'gemini', methodId: 'terminal-login', command: 'gemini --acp --login' })
    })
  })

  it('offers no window button on a host that cannot open one, and keeps it on an older half that never answered', async () => {
    await mount(CONFIGURED, { authTerminalWindow: false })
    await openLogin()
    await waitFor(() => expect(screen.getByText('gemini --acp --login')).toBeTruthy())
    // A button that could only fail is worse than the instruction it replaces.
    expect(screen.queryByRole('button', { name: /在终端中运行登录/ })).toBeNull()
    expect(screen.getByText(/这台机器不能自动打开终端窗口/)).toBeTruthy()

    cleanup()
    // An older host half answers no `terminalWindow` at all: absence must not
    // read as "cannot open one", or its users lose a working button.
    await mount(CONFIGURED, { authTerminalWindow: null })
    await openLogin()
    await waitFor(() => expect(screen.getByText('gemini --acp --login')).toBeTruthy())
    expect(screen.getByRole('button', { name: /在终端中运行登录/ })).toBeTruthy()
  })

  it('says the window is open while the login runs, and stops saying it afterwards', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    await mount(CONFIGURED, { agentAuthenticateGate: gate })
    await openLogin()
    await waitFor(() => expect(screen.getByText('gemini --acp --login')).toBeTruthy())
    await click(screen.getByRole('button', { name: /在终端中运行登录/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: /正在等待终端窗口…/ })).toBeTruthy())
    expect(screen.getByText(/已打开终端窗口，请在该窗口里完成登录/)).toBeTruthy()
    // One login at a time: the other method's button is out of reach while
    // this one waits on a window. The label is the agent's own name, never a
    // sentence of ours with an English method spliced into it.
    expect((screen.getByRole('button', { name: 'OAuth' }) as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { release() })
    await waitFor(() => expect(screen.getByRole('button', { name: /在终端中运行登录/ })).toBeTruthy())
  })

  it('writes its own sentence for each classified failure, and leaves an unclassified one to the host', async () => {
    const cases: Array<{ answer: AgentAuthenticateResult; button: RegExp; text: RegExp }> = [
      { answer: { ok: false, methodId: 'terminal-login', error: 'acp: the login command exited with code 7', reason: 'exit-code' }, button: /在终端中运行登录/, text: /登录没有完成：登录命令返回了失败/ },
      { answer: { ok: false, methodId: 'terminal-login', reason: 'timeout' }, button: /在终端中运行登录/, text: /等待登录窗口超时/ },
      { answer: { ok: false, methodId: 'terminal-login', reason: 'window-closed' }, button: /在终端中运行登录/, text: /登录窗口已关闭，登录没有完成/ },
      { answer: { ok: false, methodId: 'terminal-login', reason: 'window-unsupported' }, button: /在终端中运行登录/, text: /没能打开终端窗口/ },
      { answer: { ok: false, methodId: 'oauth', error: 'agent said no' }, button: /^OAuth$/, text: /agent said no/ },
    ]
    for (const { answer, button, text } of cases) {
      cleanup()
      await mount(CONFIGURED, { agentAuthenticate: answer })
      await openLogin()
      await waitFor(() => expect(screen.getByText(/--login/)).toBeTruthy())
      await click(screen.getByRole('button', { name: button }))
      await waitFor(() => expect(screen.getByText(text)).toBeTruthy())
    }
  })

  it('names a refusal in its own words, and leaves an unrecognised one to the host', async () => {
    await mount(CONFIGURED, {
      agentAuthenticateError: { code: 'command_changed', message: 'acp: the login command changed since it was shown; review it again' },
    })
    await openLogin()
    await waitFor(() => expect(screen.getByText(/--login/)).toBeTruthy())
    await click(screen.getByRole('button', { name: /在终端中运行登录/ }))
    await waitFor(() => expect(screen.getByText(/登录命令已变化，请重新打开登录面板/)).toBeTruthy())

    cleanup()
    // The dispatch layer answers `bad_payload` for a malformed payload too, so
    // that code must NOT be translated into "the command changed".
    await mount(CONFIGURED, { agentAuthenticateError: { code: 'bad_payload', message: 'acp: command exceeds 4096 chars' } })
    await openLogin()
    await waitFor(() => expect(screen.getByText(/--login/)).toBeTruthy())
    await click(screen.getByRole('button', { name: /在终端中运行登录/ }))
    await waitFor(() => expect(screen.getByText('acp: command exceeds 4096 chars')).toBeTruthy())
  })

  it('gives the api-key-class method an env-var row and no login button', async () => {
    await mount()
    await openLogin()
    await waitFor(() => expect(screen.getByText(/FAKE_API_KEY/)).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'API key' })).toBeNull()
    expect(screen.getByRole('button', { name: /复制变量名/ })).toBeTruthy()
    // The variable NAME is inline code; the key itself never appears.
    expect(screen.getByText('FAKE_API_KEY', { selector: 'code.dwa-login-env' })).toBeTruthy()
  })

  it('says so when the clipboard refuses, and claims 已复制 only after a real write', async () => {
    await mount()
    await openLogin()
    await waitFor(() => expect(screen.getByText('gemini --acp --login')).toBeTruthy())
    const copyButton = screen.getByRole('button', { name: '复制命令' })
    // jsdom has neither `navigator.clipboard` nor `document.execCommand`, so
    // the fallback path runs and reports the refusal — the old panel claimed
    // 已复制 here and the user pasted nothing.
    await click(copyButton)
    await waitFor(() => expect(screen.getByText(/复制失败：浏览器拒绝了剪贴板访问/)).toBeTruthy())
    expect(copyButton.textContent).toBe('复制')

    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    try {
      await click(copyButton)
      await waitFor(() => expect(copyButton.textContent).toBe('已复制'))
      expect(writeText).toHaveBeenCalledWith('gemini --acp --login')
      expect(screen.queryByText(/复制失败/)).toBeNull()
      // The label resets, so a second copy reads as a fresh one.
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 1600)) })
      expect(copyButton.textContent).toBe('复制')
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard')
    }
  })

  it('shows no state line before any login evidence (and no flow narration)', async () => {
    await mount()
    await openLogin()
    await waitFor(() => expect(screen.getByText(/--login/)).toBeTruthy())
    // No login has completed and no prompt has answered: the panel states
    // nothing — above all not the old "会先给你看登录方式" narration.
    expect(screen.queryByText(/会先给你看登录方式/)).toBeNull()
    expect(screen.queryByText(/已登录/)).toBeNull()
    expect(screen.queryByText(/未登录/)).toBeNull()
  })

  it('an agent-kind refusal puts 未登录 in the info line, in the panel\'s own words', async () => {
    await mount(CONFIGURED, {
      agentAuthenticate: { ok: false, methodId: 'oauth', error: 'acp: login refused', reason: 'agent-refused' },
    })
    await openLogin()
    await waitFor(() => expect(screen.getByText(/--login/)).toBeTruthy())
    await click(screen.getByRole('button', { name: 'OAuth' }))
    // The host classified the cause; the panel writes the sentence and keeps
    // the agent's own words after it.
    await waitFor(() => expect(screen.getByText(/agent 拒绝了这次登录：acp: login refused/)).toBeTruthy())
    const badge = await screen.findByText('未登录')
    expect(badge.closest('.dwa-agent-meta')).toBeTruthy()
    expect(badge.className).toContain('dwa-badge-warn')
  })

  it('a failed attempt that the probe still calls signed in keeps the 已登录 badge', async () => {
    // The reported bug: an already-signed-in agent's badge flipped to 未登录
    // when the user closed the login window. The host re-checks with the
    // agent's own status probe (tests/bridge/auth-terminal-login.spec.ts);
    // this pins the row: the attempt's sentence and the surviving credential
    // are both true at once.
    await mount(CONFIGURED, {
      agentAuthenticate: { ok: false, methodId: 'terminal-login', error: 'acp: closed', reason: 'window-closed' },
      agentAuthenticateAuthState: 'authenticated',
    })
    await openLogin()
    await waitFor(() => expect(screen.getByText(/--login/)).toBeTruthy())
    await click(screen.getByRole('button', { name: /在终端中运行登录/ }))
    await waitFor(() => expect(screen.getByText(/登录窗口已关闭，登录没有完成/)).toBeTruthy())
    const badge = await screen.findByText('已登录')
    expect(badge.closest('.dwa-agent-meta')).toBeTruthy()
    expect(badge.className).toContain('dwa-badge-success')
    expect(screen.queryByText('未登录')).toBeNull()
  })

  it('is absent for an unconfigured preset (nothing to probe)', async () => {
    const unconfigured: DetectedAgentInfo = { ...CONFIGURED, currentConfig: undefined, detected: false }
    const fixture = await mount(unconfigured)
    // The creation card opens itself, so the tab bar is on screen: it simply
    // has no 登录 tab.
    expect(screen.queryByRole('button', { name: '登录' })).toBeNull()
    expect(fixture.calls.some(call => call.endpoint === 'agent/auth-methods')).toBe(false)
  })

  it('a login landing while the row is open neither dirties the form nor is wiped by the next save', async () => {
    // B3 regression: the strip's own login writes `lastAuthAt` host-side and
    // the resync pulls it into `currentConfig`. Without the server→form sync,
    // `payloadEquals` compared the stale form copy against the fresh host
    // value — phantom-dirty — and the next full save sent a payload with no
    // date, wiping the login the user just completed. Mounted through the
    // real section so `detected` flows from the store snapshot like prod.
    const { AcpSettingsSection } = await import('../../src/client/panel.tsx')
    const fixture = createPanelFixture({ agents: AGENTS })
    await fixture.ready
    render(createElement(AcpSettingsSection, { acp: fixture.store }))
    await openLogin()
    await waitFor(() => expect(screen.getByText(/--login/)).toBeTruthy())
    await click(screen.getByRole('button', { name: /在终端中运行登录/ }))
    await waitFor(() => {
      const info = fixture.store.getSnapshot().detectedAgents.find(entry => entry.id === 'gemini')
      expect(info?.currentConfig?.lastAuthAt).toBeTypeOf('number')
    })
    // The state reads as the badge in the row's info line, tooltip carrying
    // the date; the tab stays where the user left it.
    const badge = await screen.findByText('已登录')
    expect(badge.closest('.dwa-agent-meta')).toBeTruthy()
    expect(badge.getAttribute('title')).toMatch(/上次登录/)
    // Still clean: no save warning, no dirty save button enabled by the login.
    expect(screen.queryByText(/与当前会话相关的保存会中断/)).toBeNull()
    // An unrelated edit (title) + save must carry the date through.
    await click(screen.getByRole('button', { name: '连接' }))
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

// The measured codebuddy surface: FOUR hard-coded methods, two of which sign
// into different service releases, and none of them says which release the
// machine is on. Clicking the other one logs the user out first, so the panel
// groups instead of merely labelling.
//
// The row keeps its Gemini CLI display name on purpose: the wording table keys
// on the CONFIGURED PROGRAM (what `get-command` would run), not on the name or
// the agent id — renaming an entry must not change which words it gets.
const VERSIONED_METHODS: import('../../src/protocol.ts').AgentAuthMethodView[] = [
  { id: 'external', name: 'Login with Google/Github', kind: 'agent', region: 'intl' },
  { id: 'internal', name: 'Login with WeChat', kind: 'agent', region: 'cn' },
  { id: 'iOA', name: 'Login with iOA', kind: 'agent', region: 'cn' },
  // Deliberately unclassified: an enterprise domain serves both releases.
  { id: 'selfhosted', name: 'Login with Enterprise Domain', kind: 'agent' },
]

async function mountVersioned(region: 'cn' | 'intl' | undefined, detectedRegion?: 'cn' | 'intl') {
  const program = { command: 'codebuddy', args: ['--acp'] }
  const agentDef = { ...AGENTS[0], ...program, ...(region === undefined ? {} : { region }) }
  const fixture = createPanelFixture({
    agents: [agentDef],
    authMethods: VERSIONED_METHODS,
    agentAuthMethodsVersioned: true,
    ...(detectedRegion === undefined ? {} : { agentAuthMethodsDetectedRegion: detectedRegion }),
  })
  await fixture.ready
  const detected: DetectedAgentInfo = {
    ...CONFIGURED,
    currentConfig: { ...CONFIGURED.currentConfig!, ...program, ...(region === undefined ? {} : { region }) },
  }
  render(createElement(AgentRow, { detected, acp: fixture.store, isDefault: false, synthesized: false, active: true }))
  return fixture
}

describe('the login panel groups methods by the agent\'s service release', () => {
  it('folds the other release away behind its own titled block, still runnable', async () => {
    const fixture = await mountVersioned('cn')
    await openLogin()
    await waitFor(() => expect(screen.getByText('国内版（微信）')).toBeTruthy())

    // The selector sits above the list and shows the stored release.
    const select = screen.getByLabelText('版本') as HTMLSelectElement
    expect(select.value).toBe('cn')

    // The chosen release's method and the UNCLASSIFIED one stay flat…
    expect(screen.getByRole('button', { name: '使用微信登录' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '使用 iOA 登录' })).toBeTruthy()
    expect(screen.getByText('使用微信账号登录')).toBeTruthy()
    // The agent's own English sentence is protocol data, not the UI label.
    expect(screen.queryByText('Login with WeChat')).toBeNull()
    expect(screen.getByText('自建部署')).toBeTruthy()
    // …while the international one is folded, not gone.
    expect(screen.queryByText('国际版（Google / GitHub）')).toBeNull()
    const fold = screen.getByRole('button', { name: '其他版本（国际版）' })
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByText(/这些是另一个版本的登录方式/)).toBeTruthy()

    await click(fold)
    expect(fold.getAttribute('aria-expanded')).toBe('true')
    await click(screen.getByRole('button', { name: '使用 Google / GitHub 登录' }))
    await waitFor(() => {
      const call = fixture.calls.find(entry => entry.endpoint === 'agent/authenticate')
      expect(call?.payload).toMatchObject({ agentId: 'gemini', methodId: 'external' })
    })
  })

  it('changing the selector persists the release through the lightweight RPC', async () => {
    const fixture = await mountVersioned('cn')
    await openLogin()
    await waitFor(() => expect(screen.getByLabelText('版本')).toBeTruthy())
    await act(async () => { fireEvent.change(screen.getByLabelText('版本'), { target: { value: 'intl' } }) })
    await waitFor(() => {
      const call = fixture.calls.find(entry => entry.endpoint === 'agent/set-region')
      expect(call?.payload).toEqual({ agentId: 'gemini', region: 'intl' })
    })
    // The grouping follows the new answer: the international method is flat now
    // and the mainland one is folded.
    await waitFor(() => expect(screen.getByRole('button', { name: '使用 Google / GitHub 登录' })).toBeTruthy())
    expect(screen.getByRole('button', { name: '其他版本（国内版）' })).toBeTruthy()
    expect(screen.queryByText('国内版（微信）')).toBeNull()
  })

  it('follows the release the host detected from the agent\'s own config', async () => {
    // The reported shape: the selector is left on 「跟随」 and the machine is
    // actually on the mainland release. The host reads that from CodeBuddy's
    // env / environment cache, so the follow option says which release is in
    // force and the international method folds away without a stored value.
    const fixture = await mountVersioned(undefined, 'cn')
    await openLogin()
    await waitFor(() => expect(screen.getByText('国内版（微信）')).toBeTruthy())

    const select = screen.getByLabelText('版本') as HTMLSelectElement
    expect(select.value).toBe('')
    expect(select.selectedOptions[0]?.textContent).toBe('跟随（国内版）')
    // The detected release groups exactly like a stored preference…
    expect(screen.getByRole('button', { name: '使用微信登录' })).toBeTruthy()
    expect(screen.queryByText('国际版（Google / GitHub）')).toBeNull()
    expect(screen.getByRole('button', { name: '其他版本（国际版）' })).toBeTruthy()
    // …and the fold stays runnable, without writing a preference.
    await click(screen.getByRole('button', { name: '其他版本（国际版）' }))
    await click(screen.getByRole('button', { name: '使用 Google / GitHub 登录' }))
    await waitFor(() => {
      const call = fixture.calls.find(entry => entry.endpoint === 'agent/authenticate')
      expect(call?.payload).toMatchObject({ agentId: 'gemini', methodId: 'external' })
    })
    expect(fixture.calls.some(entry => entry.endpoint === 'agent/set-region')).toBe(false)
  })

  it('keeps every method flat on 「跟随」 when the host has no detection', async () => {
    await mountVersioned(undefined)
    await openLogin()
    await waitFor(() => expect(screen.getByText('国内版（微信）')).toBeTruthy())
    expect((screen.getByLabelText('版本') as HTMLSelectElement).value).toBe('')
    expect((screen.getByLabelText('版本') as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('跟随')
    // No evidence must never be read as one release: every method stays flat.
    expect(screen.getByText('国际版（Google / GitHub）')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /其他版本/ })).toBeNull()
  })

  it('a stored preference wins over the detected release', async () => {
    await mountVersioned('intl', 'cn')
    await openLogin()
    await waitFor(() => expect(screen.getByText('国际版（Google / GitHub）')).toBeTruthy())
    expect((screen.getByLabelText('版本') as HTMLSelectElement).value).toBe('intl')
    // The user's explicit choice is what the panel shows; the detected
    // mainland release folds away.
    expect(screen.getByRole('button', { name: '其他版本（国内版）' })).toBeTruthy()
    expect(screen.queryByText('国内版（微信）')).toBeNull()
  })

  it('switching back to 「跟随」 uses the detection already in hand', async () => {
    // The host sent detectedRegion alongside the explicit value, so the same
    // tab can regress from "preference" to "follow" without waiting for the
    // next tab entry / another probe.
    await mountVersioned('intl', 'cn')
    await openLogin()
    await waitFor(() => expect(screen.getByText('国际版（Google / GitHub）')).toBeTruthy())
    await act(async () => { fireEvent.change(screen.getByLabelText('版本'), { target: { value: '' } }) })
    await waitFor(() => expect(screen.getByText('国内版（微信）')).toBeTruthy())
    expect((screen.getByLabelText('版本') as HTMLSelectElement).value).toBe('')
    expect((screen.getByLabelText('版本') as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('跟随（国内版）')
    expect(screen.getByRole('button', { name: '其他版本（国际版）' })).toBeTruthy()
    expect(screen.queryByText('国际版（Google / GitHub）')).toBeNull()
  })

  it('the conversation card groups by the detected release but shows no selector', async () => {
    const fixture = createPanelFixture({
      // Same deliberate split as `mountVersioned`: the row is a Gemini CLI
      // entry, the configured PROGRAM is the measured codebuddy one.
      agents: [{ ...AGENTS[0], command: 'codebuddy', args: ['--acp'] }],
      authMethods: VERSIONED_METHODS,
      agentAuthMethodsVersioned: true,
      agentAuthMethodsDetectedRegion: 'cn',
    })
    await fixture.ready
    function Card() {
      const [open, setOpen] = useState(false)
      return createElement(LoginPanel, {
        acp: fixture.store,
        agentId: 'gemini',
        agentName: 'Gemini CLI',
        variant: 'card',
        open,
        onOpenChange: setOpen,
      })
    }
    render(createElement(Card))
    await click(screen.getByRole('button', { name: '登录 Gemini CLI' }))
    await waitFor(() => expect(screen.getByText('国内版（微信）')).toBeTruthy())
    // A card after an auth refusal answers "log me in", not "configure this
    // agent": it groups, but keeps the version control in Settings only.
    expect(screen.queryByLabelText('版本')).toBeNull()
    expect(screen.getByRole('button', { name: '其他版本（国际版）' })).toBeTruthy()
    expect(screen.queryByText('国际版（Google / GitHub）')).toBeNull()
  })

  it('keeps an agent without a wording table\'s own words, and never splices them into ours', async () => {
    const fixture = createPanelFixture({
      agents: [AGENTS[0]],
      authMethods: VERSIONED_METHODS,
    })
    await fixture.ready
    const detected: DetectedAgentInfo = { ...CONFIGURED, currentConfig: { ...CONFIGURED.currentConfig! } }
    render(createElement(AgentRow, { detected, acp: fixture.store, isDefault: false, synthesized: false, active: true }))
    await openLogin()
    // An unmeasured program keeps exactly what it advertised — the name, the
    // description, and the name again as the button. The old panel glued it
    // into a Chinese sentence ("使用Login with WeChat登录"), which is neither
    // language; our chrome must stay monolingual instead.
    expect(screen.getByRole('button', { name: 'Login with WeChat' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /使用Login with WeChat登录/ })).toBeNull()
    expect(screen.queryByText('国内版（微信）')).toBeNull()
  })
})

// The reported defect, verbatim: inside a Chinese panel, `agy`'s rows read
// "Log in with Google · Log in with your Google account" and the buttons were
// built by wrapping those English sentences in a Chinese template
// ("使用 Log in with Google登录"). A program with a wording entry
// (`src/client/login-method-text.ts`) gets the panel's own words instead.
const AGY_AGENTS = [{
  id: 'agy', title: 'Antigravity CLI', command: 'agy', args: ['acp', '--dangerously-skip-permissions'],
  cwd: '/workspace', allowedCwdRoots: ['/workspace'], env: {},
}]
const AGY_METHODS: import('../../src/protocol.ts').AgentAuthMethodView[] = [
  { id: 'oauth-personal', name: 'Log in with Google', description: 'Log in with your Google account', kind: 'agent' },
  { id: 'gemini-api-key', name: 'Gemini API key', description: 'Use an API key with Gemini Developer API', kind: 'agent', apiKeyClass: true },
  {
    id: 'terminal-login',
    name: 'Log in from the terminal',
    description: 'Log in with your Google account by pasting a code in a terminal; works over SSH',
    kind: 'terminal',
    args: ['--login'],
  },
]

describe('a measured program\'s methods read in the panel\'s own words', () => {
  it('names, describes and labels every method itself, terminal command included', async () => {
    const fixture = createPanelFixture({ agents: AGY_AGENTS, authMethods: AGY_METHODS })
    await fixture.ready
    const detected: DetectedAgentInfo = {
      id: 'agy',
      name: 'Antigravity CLI',
      description: 'Antigravity CLI',
      detected: true,
      executablePath: '/usr/bin/agy',
      defaultCommand: 'agy',
      defaultArgs: ['acp'],
      currentConfig: { ...AGY_AGENTS[0] },
    }
    render(createElement(AgentRow, { detected, acp: fixture.store, isDefault: false, synthesized: false, active: true }))
    await openLogin('Antigravity CLI')
    await waitFor(() => expect(screen.getByText('Google 账号')).toBeTruthy())
    expect(screen.getByText('使用你的 Google 账号登录')).toBeTruthy()
    expect(screen.getByRole('button', { name: '使用 Google 登录' })).toBeTruthy()
    // The api-key row explains itself and still gets no button at all.
    expect(screen.getByText('Gemini API 密钥')).toBeTruthy()
    expect(screen.getByText(/使用 API 密钥/)).toBeTruthy()
    // The terminal row runs the CONFIGURED invocation plus its own args.
    expect(screen.getByText('agy acp --dangerously-skip-permissions --login', { selector: '.dwa-login-command-text' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '在终端中运行登录' })).toBeTruthy()
    // None of the vendor's English sentences survive into the row.
    expect(screen.queryByText(/Log in with Google/)).toBeNull()
    expect(screen.queryByText(/Log in from the terminal/)).toBeNull()
  })
})
