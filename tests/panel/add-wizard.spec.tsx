// @vitest-environment jsdom
// The add-agent wizard: 选择智能体 → 安装并连接 → 登录并完成. Two things it must
// never do: run an install before the user has seen the exact command (or offer
// one the host never verified), and probe login methods outside the user's
// entry into step 3.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { click, mountPanel, payloads } from './harness.ts'

afterEach(cleanup)

const GEMINI_INSTALL = 'npm install -g @google/gemini-cli'
/** Gemini as a preset the host has a verified install command for. */
const GEMINI = { detectedOverrides: { gemini: { install: { kind: 'npm' as const, command: GEMINI_INSTALL } } } }
/** Codex as a preset whose program is already on this machine. */
const CODEX_INSTALLED = { detectedOverrides: { codex: { detected: true } } }
/** A host whose save gate reports one running session on the agent being added. */
const BUSY_GATE = {
  canSave: false, gateAvailable: true, activeTurns: 1, pending: [], timeoutMs: 600_000,
  activeSessions: [{ sessionId: 'acp-1', agentId: 'codex', dshSessionId: 'chat-1' }],
}

const openAdd = async (): Promise<void> => { await click(screen.getByRole('button', { name: '添加智能体' })) }

/** Pick one card in step 1 and move to step 2. */
const pick = async (name: RegExp): Promise<void> => {
  await click(within(screen.getByRole('region', { name: '添加智能体' })).getByRole('button', { name }))
  await click(screen.getByRole('button', { name: '下一步' }))
}

describe('add agent wizard', () => {
  it('states each preset status, filters by it, and recovers from an empty search', async () => {
    const fixture = await mountPanel({ detectedOverrides: { ...GEMINI.detectedOverrides, ...CODEX_INSTALLED.detectedOverrides } })
    await openAdd()
    const add = screen.getByRole('region', { name: '添加智能体' })
    expect(within(within(add).getByRole('button', { name: /Gemini CLI/ })).getByText('未安装')).toBeDefined()
    expect(within(within(add).getByRole('button', { name: /Codex/ })).getByText('已安装')).toBeDefined()
    expect(within(within(add).getByRole('button', { name: /Grok Build/ })).getByText('需手动安装')).toBeDefined()
    // The filter counts come from the same list the cards do.
    const installedFilter = within(add).getByRole('button', { name: /^已安装/ })
    expect(installedFilter.textContent).toBe('已安装1')
    await click(installedFilter)
    expect(within(add).queryByRole('button', { name: /Gemini CLI/ })).toBeNull()
    expect(within(add).getByRole('button', { name: /Codex/ })).toBeDefined()
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索智能体' }), { target: { value: 'zzz' } })
    expect(screen.getByText('没有匹配的智能体。')).toBeDefined()
    await click(screen.getByRole('button', { name: '清除筛选' }))
    expect(within(add).getByRole('button', { name: /Codex/ })).toBeDefined()
    expect(within(add).getByRole('button', { name: /Gemini CLI/ })).toBeDefined()
    // Looking around starts nothing.
    expect(payloads(fixture, 'agent/install')).toEqual([])
    expect(payloads(fixture, 'agent/save')).toEqual([])
    expect(payloads(fixture, 'agent/auth-methods')).toEqual([])
  })

  it('shows the exact command, runs nothing until the one button, then installs, detects and saves', async () => {
    const fixture = await mountPanel(GEMINI)
    await openAdd()
    await pick(/Gemini CLI/)
    expect(screen.getByText(GEMINI_INSTALL)).toBeDefined()
    expect(payloads(fixture, 'agent/install')).toEqual([])
    await click(screen.getByRole('button', { name: '安装并添加' }))
    await waitFor(() => expect(payloads(fixture, 'agent/save')).toHaveLength(1))
    // The browser echoes the line it displayed; the host refuses a different one.
    expect(payloads(fixture, 'agent/install')).toEqual([{ agentId: 'gemini', command: GEMINI_INSTALL }])
    expect(payloads(fixture, 'agent/save')[0]).toMatchObject({ id: 'gemini', command: 'gemini', args: ['--acp'], saveMode: 'direct' })
    const endpoints = fixture.calls.map(call => call.endpoint)
    const installAt = endpoints.indexOf('agent/install')
    const saveAt = endpoints.indexOf('agent/save')
    // The chain is install → re-detect → save; the resync a save triggers
    // re-detects again afterwards, so only the window between them is asserted.
    expect(endpoints.slice(installAt, saveAt)).toContain('agents/detect')
    expect(screen.getByRole('button', { name: '下一步：登录' })).toBeDefined()
    // Past the install step nothing will run any more: the card stops promising it.
    expect(screen.queryByText('将在你的电脑上运行这条命令：')).toBeNull()
    expect(payloads(fixture, 'agent/auth-methods')).toEqual([])
  })

  it('freezes the fields and the way back while the chain runs', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const fixture = await mountPanel({ ...GEMINI, agentInstallGate: () => gate })
    await openAdd()
    await pick(/Gemini CLI/)
    await click(screen.getByRole('button', { name: '安装并添加' }))
    await waitFor(() => expect(payloads(fixture, 'agent/install')).toHaveLength(1))
    expect((screen.getByRole('textbox', { name: '启动命令（程序 + 参数）' }) as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByRole('button', { name: '上一步' }).hasAttribute('disabled')).toBe(true)
    await act(async () => { release() })
    await waitFor(() => expect(payloads(fixture, 'agent/save')).toHaveLength(1))
    expect(payloads(fixture, 'agent/save')[0]).toMatchObject({ command: 'gemini', args: ['--acp'] })
  })

  it('keeps the host’s reason when the install fails and retries on demand', async () => {
    const fixture = await mountPanel({ ...GEMINI, agentInstall: { ok: false, log: ['npm error code EACCES'], error: 'acp: install exited code=1' } })
    await openAdd()
    await pick(/Gemini CLI/)
    await click(screen.getByRole('button', { name: '安装并添加' }))
    await waitFor(() => expect(screen.getByText('安装没有成功。')).toBeDefined())
    expect(screen.getByText('acp: install exited code=1')).toBeDefined()
    expect(payloads(fixture, 'agent/save')).toEqual([])
    await click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(payloads(fixture, 'agent/install')).toHaveLength(2))
    expect(payloads(fixture, 'agent/install')[1]).toEqual({ agentId: 'gemini', command: GEMINI_INSTALL })
  })

  it('stops when the installer ran but the program is still not found, and adds only on request', async () => {
    const fixture = await mountPanel({ ...GEMINI, agentInstallDetects: false })
    await openAdd()
    await pick(/Gemini CLI/)
    await click(screen.getByRole('button', { name: '安装并添加' }))
    await waitFor(() => expect(screen.getByText('安装完成了，但还没找到这个程序。')).toBeDefined())
    expect(payloads(fixture, 'agent/save')).toEqual([])
    await click(screen.getByRole('button', { name: '仍然添加' }))
    await waitFor(() => expect(payloads(fixture, 'agent/save')).toHaveLength(1))
    await click(screen.getByRole('button', { name: '下一步：登录' }))
    expect(screen.getByText('程序还不在 PATH 里，已经先添加；第一次启动会失败。')).toBeDefined()
    await click(screen.getByRole('button', { name: '稍后登录' }))
    expect(screen.getByText('安装命令已执行，但还没找到程序')).toBeDefined()
  })

  it('offers no install for a preset the host has no verified command for', async () => {
    const fixture = await mountPanel()
    await openAdd()
    await pick(/Grok Build/)
    expect(screen.getByText('还没有在这台电脑上找到它的程序，也没有经过核验的一键安装命令。')).toBeDefined()
    expect(screen.queryByRole('button', { name: '安装并添加' })).toBeNull()
    await click(screen.getByRole('button', { name: '添加' }))
    await waitFor(() => expect(payloads(fixture, 'agent/save')).toHaveLength(1))
    expect(payloads(fixture, 'agent/install')).toEqual([])
    // The done card must not call a program that was never found "ready".
    await click(screen.getByRole('button', { name: '下一步：登录' }))
    await click(screen.getByRole('button', { name: '稍后登录' }))
    expect(screen.getByText('程序未安装：需按它的官方文档自行安装')).toBeDefined()
    expect(screen.queryByText('程序已就绪')).toBeNull()
  })

  it('carries an edited launch command from the advanced settings into the save', async () => {
    const fixture = await mountPanel(GEMINI)
    await openAdd()
    await pick(/Gemini CLI/)
    const command = screen.getByRole('textbox', { name: '启动命令（程序 + 参数）' }) as HTMLInputElement
    expect(command.value).toBe('gemini --acp')
    fireEvent.change(command, { target: { value: 'gemini --acp --verbose' } })
    await click(screen.getByRole('button', { name: '安装并添加' }))
    await waitFor(() => expect(payloads(fixture, 'agent/save')).toHaveLength(1))
    expect(payloads(fixture, 'agent/save')[0]).toMatchObject({ command: 'gemini', args: ['--acp', '--verbose'] })
  })

  it('probes the login methods only on entering step 3, then finishes', async () => {
    const fixture = await mountPanel(CODEX_INSTALLED)
    await openAdd()
    await pick(/Codex/)
    // Already on this machine: no install, just the save.
    expect(screen.getByText('已在这台电脑上找到它。')).toBeDefined()
    await click(screen.getByRole('button', { name: '添加' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '下一步：登录' })).toBeDefined())
    expect(payloads(fixture, 'agent/install')).toEqual([])
    expect(payloads(fixture, 'agent/auth-methods')).toEqual([])
    await click(screen.getByRole('button', { name: '下一步：登录' }))
    await waitFor(() => expect(payloads(fixture, 'agent/auth-methods')).toEqual([{ agentId: 'codex' }]))
    expect(screen.getByRole('region', { name: 'Codex 登录' })).toBeDefined()
    await click(screen.getByRole('button', { name: '稍后登录' }))
    expect(screen.getByText('Codex 已添加')).toBeDefined()
    await click(screen.getByRole('button', { name: '设为默认智能体' }))
    await waitFor(() => expect(payloads(fixture, 'default/agent-set')).toEqual([{ agentId: 'codex' }]))
    await click(screen.getByRole('button', { name: '完成' }))
    expect(screen.getByRole('button', { name: '管理 Codex' })).toBeDefined()
  })

  it('moves to the done card once a login succeeds', async () => {
    await mountPanel(CODEX_INSTALLED)
    await openAdd()
    await pick(/Codex/)
    await click(screen.getByRole('button', { name: '添加' }))
    await click(await screen.findByRole('button', { name: '下一步：登录' }))
    await click(await screen.findByRole('button', { name: '在终端中运行登录' }))
    await waitFor(() => expect(screen.getByText('Codex 已添加')).toBeDefined())
    // The roster row (hidden while the add page is open) carries the same badge.
    expect(within(screen.getByRole('region', { name: '添加智能体' })).getByText('已登录')).toBeDefined()
  })

  it('refuses a custom id an existing agent already uses', async () => {
    const fixture = await mountPanel()
    await openAdd()
    await pick(/自定义/)
    fireEvent.change(screen.getByRole('textbox', { name: 'Agent ID' }), { target: { value: 'codebuddy' } })
    expect(screen.getByText('该 ID 已被现有 Agent 占用。')).toBeDefined()
    expect(screen.getByRole('button', { name: '保存并启用' }).hasAttribute('disabled')).toBe(true)
    expect(payloads(fixture, 'agent/save')).toEqual([])
  })

  it('names the affected sessions, holds the save on request, and takes it back', async () => {
    const fixture = await mountPanel({ ...CODEX_INSTALLED, saveGate: BUSY_GATE })
    await openAdd()
    await pick(/Codex/)
    await click(screen.getByRole('button', { name: '添加' }))
    await waitFor(() => expect(screen.getByRole('alertdialog', { name: '保存确认' })).toBeDefined())
    expect(screen.getByText('chat-1')).toBeDefined()
    await click(screen.getByRole('button', { name: '回合结束后保存' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '取消暂存' })).toBeDefined())
    // Held is not saved: there is nothing to log in to yet.
    expect(screen.queryByRole('button', { name: '下一步：登录' })).toBeNull()
    await click(screen.getByRole('button', { name: '取消暂存' }))
    await waitFor(() => expect(payloads(fixture, 'save/cancel')).toHaveLength(1))
    expect(payloads(fixture, 'save/cancel')[0]).toMatchObject({ label: 'agent-save:codex' })
    expect(screen.getByRole('button', { name: '添加' })).toBeDefined()
  })

  it('saves through the gate when the user chooses to interrupt', async () => {
    const fixture = await mountPanel({ ...CODEX_INSTALLED, saveGate: BUSY_GATE })
    await openAdd()
    await pick(/Codex/)
    await click(screen.getByRole('button', { name: '添加' }))
    await click(await screen.findByRole('button', { name: '立即保存（中断该 Agent）' }))
    await waitFor(() => expect(payloads(fixture, 'agent/save').at(-1)).toMatchObject({ id: 'codex', saveMode: 'force' }))
    expect(screen.getByRole('button', { name: '下一步：登录' })).toBeDefined()
  })
})
