// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, fireEvent, isInaccessible, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acpSettingsDialogFromHost, acpSettingsDialogIsOpen, acpSettingsDialogPage, closeAcpSettingsDialog, openAcpSettingsDialog } from '../../src/client/acp-ui.tsx'
import { AcpSettingsSection } from '../../src/client/panel.tsx'
import { AcpSettingsDialog } from '../../src/client/settings-dialog.tsx'
import { createPanelFixture } from '../panel-fixture.ts'
import { byRole, category, click, detail, expectHiddenButMounted, findByRole, mountPanel, payloads, permission, queryByRole, textbox } from './harness.ts'

afterEach(() => {
  closeAcpSettingsDialog()
  cleanup()
})

describe('AcpSettingsSection navigation', () => {
  it('starts with collapsed agents, no creation form, and no model cache read or probe', async () => {
    const fixture = await mountPanel()
    const nav = byRole('navigation', 'NTR 设置分类')
    expect(within(nav).getAllByRole('button').map(button => button.textContent)).toEqual(['智能体', '技能', '审批时限', '进程管理', '会话管理', '对话外观', '日志'])
    expect(byRole('button', '智能体', nav, { where: element => element.getAttribute('aria-pressed') === 'true' })).toBeDefined()
    expect(byRole('region', '已接入的智能体')).toBeDefined()
    expect(byRole('button', '管理 CodeBuddy', document.body, { where: element => element.getAttribute('aria-expanded') === 'false' })).toBeDefined()
    expect(byRole('button', '管理 pi', document.body, { where: element => element.getAttribute('aria-expanded') === 'false' })).toBeDefined()
    expect(queryByRole('navigation', 'CodeBuddy 配置')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    // Query the hidden add page explicitly: hidden inputs would still count.
    expect(within(screen.getByLabelText('添加智能体')).queryByRole('textbox', { hidden: true })).toBeNull()
    expect(queryByRole('heading', '审批时限')).toBeNull()
    expect(queryByRole('heading', '对话外观')).toBeNull()
    expect(payloads(fixture, 'agent/cached-models')).toEqual([])
    expect(payloads(fixture, 'agent/probe-models')).toEqual([])
  })

  it('shows the host version as a badge next to the page title', async () => {
    await mountPanel({ pluginVersion: '9.9.9' })
    expect(screen.getByText('v9.9.9').className).toContain('dwa-version')
  })

  it('hides the version badge on a host half without the endpoint', async () => {
    await mountPanel({ pluginVersion: null })
    expect(document.querySelector('.dwa-version')).toBeNull()
  })

  it('shows only the running version when the plugin is up to date', async () => {
    const fixture = await mountPanel()
    expect(screen.getByText('v0.2.1').className).toContain('dwa-version')
    expect(screen.queryByText(/可更新/)).toBeNull()
    expect(payloads(fixture, 'plugin/update-check')).toEqual([{}])
  })

  it('opens the update card from the version badge when up to date', async () => {
    await mountPanel()
    await click(await findByRole('button', 'v0.2.1'))
    expect(screen.getByText('已是最新版本。')).toBeDefined()
    expect(byRole('button', '重新检查')).toBeDefined()
  })

  it('opens the update card from the version badge after a failed check', async () => {
    await mountPanel({
      pluginUpdate: { status: 'failed', current: '0.2.1', latest: '9.9.9', message: 'registry timeout' },
    })
    await click(await findByRole('button', 'v0.2.1'))
    expect(screen.getByText('更新失败。')).toBeDefined()
    expect(screen.getByText('registry timeout')).toBeDefined()
  })

  it('offers an available update, opens the card, and installs the exact version', async () => {
    const fixture = await mountPanel({
      pluginUpdate: {
        status: 'available', current: '0.2.1', installed: '0.2.1', latest: '9.9.9',
        publishedAt: '2026-10-28T00:00:00.000Z',
      },
    })
    const badge = await findByRole('button', '可更新 v9.9.9')
    expect(badge.className).toContain('dwa-update-badge')
    await click(badge)
    expect(screen.getByText('最新 v9.9.9')).toBeDefined()
    expect(screen.getByText('当前 v0.2.1')).toBeDefined()
    expect(screen.getByText(/更新会卸载并重装插件/)).toBeDefined()

    await click(byRole('button', '更新'))
    await waitFor(() => expect(payloads(fixture, 'plugin/update-apply')).toEqual([{ version: '9.9.9' }]))
    await waitFor(() => expect(screen.getByText(/重启 DSH 后生效/)).toBeDefined())
    expect(screen.getByText('待重启 v9.9.9')).toBeDefined()
  })

  it('lets the applying badge open the card mid-install', async () => {
    await mountPanel({
      pluginUpdate: { status: 'applying', current: '0.2.1', installed: '0.2.1', latest: '9.9.9' },
    })
    await click(await findByRole('button', '更新中…'))
    expect(screen.getByText('当前 v0.2.1')).toBeDefined()
    expect(byRole('button', '正在更新…')).toBeDefined()
  })

  it('hides the update entry on a host without the update endpoints', async () => {
    const fixture = await mountPanel({ pluginUpdate: null })
    await waitFor(() => expect(payloads(fixture, 'plugin/update-check')).toEqual([{}]))
    expect(screen.getByText('v0.2.1')).toBeDefined()
    expect(document.querySelector('.dwa-update-badge')).toBeNull()
    expect(fixture.store.getSnapshot().notice).toBeUndefined()
    expect(screen.queryByText(/unknown endpoint/)).toBeNull()
  })

  it('marks a source install and explains it cannot be updated here', async () => {
    await mountPanel({ pluginUpdate: { status: 'source-install', current: '0.2.1', installed: '0.2.1' } })
    const version = await screen.findByTitle('源码或本地安装，无法通过 registry 更新。')
    expect(screen.queryByText(/可更新/)).toBeNull()
    expect(document.querySelector('.dwa-update-badge')).toBeNull()
    await click(version)
    expect(screen.getByText('源码或本地安装，无法通过 registry 更新。', { selector: '.dwa-update-copy' })).toBeDefined()
  })

  it('does not name a disk version when the install response was interrupted', async () => {
    await mountPanel({
      pluginUpdate: { status: 'available', current: '0.2.1', installed: '0.2.1', latest: '9.9.9' },
      pluginUpdateApplyError: 'socket hang up',
    })
    await click(await findByRole('button', '可更新 v9.9.9'))
    await click(byRole('button', '更新'))
    await waitFor(() => expect(screen.getByText('更新可能已完成，请刷新页面确认当前版本。')).toBeDefined())
    expect(screen.queryByText(/磁盘已是/)).toBeNull()
    // The disk version is unknown: no restart badge may invent one.
    expect(screen.queryByText(/待重启/)).toBeNull()
    expect(document.querySelector('.dwa-update-badge')).toBeNull()
  })

  it('keeps the version badge as the only update entry without a known disk version', async () => {
    await mountPanel({ pluginUpdate: { status: 'restart-required', current: '0.2.1', latest: '9.9.9' } })
    await waitFor(() => expect(document.querySelector('.dwa-update-badge')).toBeNull())
    await click(await findByRole('button', 'v0.2.1'))
    expect(screen.getByText('更新可能已完成，请刷新页面确认当前版本。')).toBeDefined()
    expect(screen.queryByText(/磁盘已是/)).toBeNull()
  })

  it('moves agent notices into the runtime log and clears the unread dot', async () => {
    const fixture = await mountPanel()
    await act(async () => {
      await fixture.applyEvent({ type: 'agent/notice', agentId: 'pi', level: 'info', text: 'one' })
      await fixture.applyEvent({ type: 'agent/notice', agentId: 'pi', level: 'error', text: 'two' })
    })
    const nav = byRole('navigation', 'NTR 设置分类')
    const logsButton = byRole('button', '日志', nav)
    // The dot is decoration only: the tab's name stays exactly 日志.
    expect(logsButton.textContent).toBe('日志')
    expect(logsButton.querySelector('.dwa-log-dot')?.getAttribute('aria-hidden')).toBe('true')

    await click(logsButton)
    const region = byRole('region', '运行日志')
    expect(byRole('button', '日志', nav).querySelector('.dwa-log-dot')).toBeNull()
    expect(within(region).queryByText('暂无运行日志。')).toBeNull()
    const rows = within(region).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('two')
    expect(rows[1].textContent).toContain('one')
    expect(rows[0].querySelector('.dwa-log-level.is-error')?.textContent).toBe('错误')
    expect(rows[1].querySelector('.dwa-log-level.is-info')?.textContent).toBe('信息')

    await click(byRole('button', '清空', region))
    expect(within(region).getByText('暂无运行日志。')).toBeDefined()
  })

  it('shows only the chosen category and keeps the other pages mounted', async () => {
    const fixture = await mountPanel()
    const agents = byRole('region', '已接入的智能体')
    await category('审批时限')
    const approvals = byRole('heading', '审批时限')
    expectHiddenButMounted(agents)
    expect(queryByRole('button', '管理 CodeBuddy')).toBeNull()
    expect(queryByRole('heading', '对话外观')).toBeNull()

    await category('对话外观')
    const appearance = byRole('region', '对话外观')
    expectHiddenButMounted(approvals)
    expect(byRole('button', '呼吸')).toBeDefined()
    await category('智能体')
    expectHiddenButMounted(appearance)
    expect(byRole('region', '已接入的智能体')).toBe(agents)
    expect(payloads(fixture, 'agent/cached-models')).toEqual([])
    expect(payloads(fixture, 'agent/probe-models')).toEqual([])
  })

  it('offers the idle-release window on the Processes tab and writes the picked rung', async () => {
    const fixture = await mountPanel()
    await category('进程管理')
    expect(byRole('heading', '空闲释放')).toBeDefined()
    // The readout names the window in force (30 minutes by default). The tick
    // labels repeat it, so the readout is read from the value block.
    expect(screen.getByText('30 分钟', { selector: '.dwa-deadline-value' })).toBeDefined()
    // Every other rung is labeled; 30 minutes is the middle of the 13 rungs.
    expect(screen.getAllByText('30 分钟', { selector: '.dwa-deadline-ticks span' }).map(el => el.style.left)).toContain('50%')

    const slider = byRole('slider', '释放窗口') as HTMLInputElement
    // The ladder is 1 minute, then 5-minute steps: index 3 is 15 minutes.
    fireEvent.change(slider, { target: { value: '3' } })
    await waitFor(() => { expect(payloads(fixture, 'ui/idle-release-set')).toHaveLength(1) })
    expect(payloads(fixture, 'ui/idle-release-set')[0]).toEqual({ idleTimeoutMs: 900_000 })
  })

  it('offers no reset when nothing outranks the deployment baseline', async () => {
    await mountPanel({
      idleRelease: { idleTimeoutMs: 1_800_000, defaultIdleTimeoutMs: 1_800_000 },
    })
    await category('进程管理')
    expect(queryByRole('button', '恢复默认值')).toBeNull()
    expect(queryByRole('button', '恢复配置文件的值')).toBeNull()
  })

  it('names the config file window when the user outranks it', async () => {
    // The user picked 15 minutes over the file's 30: the reset appears, and
    // it says it returns to the FILE's value, because that is what it does.
    await mountPanel({
      idleRelease: {
        idleTimeoutMs: 900_000,
        defaultIdleTimeoutMs: 1_800_000,
        configuredIdleTimeoutMs: 1_800_000,
      },
    })
    await category('进程管理')
    expect(byRole('button', '恢复配置文件的值')).toBeDefined()
    // The fact being overridden is visible, in warning ink.
    expect(screen.getByText(/配置文件（cordis.patch.yml）设为 30 分钟/)).toBeDefined()
  })

  it('hides the Processes tab on a host without the idle-release RPC', async () => {
    const fixture = await mountPanel({ idleRelease: null })
    expect(queryByRole('button', '进程管理')).toBeNull()
  })

  it('lets a per-agent override pin one agent while the global window governs the rest', async () => {
    const fixture = await mountPanel({
      agents: [{
        id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'],
        cwd: '/workspace/ntr-demo', allowedCwdRoots: ['/workspace/ntr-demo'], idleTimeoutMs: 900_000,
      }],
    })
    await click(byRole('button', '管理 CodeBuddy'))
    await detail('高级')
    // The agent's OWN override is shown, not the host's resolved window.
    expect((textbox('空闲释放覆盖（毫秒）') as HTMLInputElement).value).toBe('900000')
  })

  it('names the agents the slider cannot reach and lets one follow it without a save', async () => {
    const fixture = await mountPanel({
      agents: [{
        id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'],
        cwd: '/workspace/ntr-demo', allowedCwdRoots: ['/workspace/ntr-demo'], idleTimeoutMs: 1_800_000,
      }],
    })
    // The agent form is already open on the override: the clear must reach it.
    await click(byRole('button', '管理 CodeBuddy'))
    await detail('高级')
    expect(textbox('空闲释放覆盖（毫秒）').value).toBe('1800000')

    await category('进程管理')
    // Equal to the slider's 30 minutes and still listed: it does not FOLLOW
    // the slider, so the next move would leave it behind.
    expect(screen.getByText(/1 个智能体使用自己的释放窗口，不跟随此处设置。/)).toBeDefined()
    expect(byRole('heading', '自带释放窗口的智能体')).toBeDefined()
    expect(screen.getAllByText('30 分钟', { selector: '.dwa-skills-agents .dwa-deadline-value' })).toHaveLength(1)
    await click(byRole('button', '让 CodeBuddy 跟随此处设置'))
    expect(payloads(fixture, 'agent/clear-idle-timeout')).toEqual([{ agentId: 'codebuddy' }])
    // A lightweight write, never the save that closes the agent's live sessions.
    expect(payloads(fixture, 'agent/save')).toEqual([])
    await waitFor(() => { expect(queryByRole('heading', '自带释放窗口的智能体')).toBeNull() })
    expect(screen.queryByText(/使用自己的释放窗口/)).toBeNull()

    // The open form follows the host, so a later full save cannot freeze the
    // cleared window back into the definition.
    await category('智能体')
    expect(textbox('空闲释放覆盖（毫秒）').value).toBe('')
  })

  it('prints an own window that is not whole minutes in seconds, and "never" for 0', async () => {
    await mountPanel({
      agents: [
        { id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'], cwd: '/workspace/ntr-demo', allowedCwdRoots: ['/workspace/ntr-demo'], idleTimeoutMs: 90_000 },
        { id: 'pi', title: 'pi', command: 'pi-acp', args: [], cwd: '/workspace/ntr-demo', allowedCwdRoots: ['/workspace/ntr-demo'], idleTimeoutMs: 0 },
      ],
    })
    await category('进程管理')
    expect(screen.getByText(/2 个智能体使用自己的释放窗口/)).toBeDefined()
    // Roster order (pi is listed before CodeBuddy).
    expect(screen.getAllByText(/./, { selector: '.dwa-skills-agents .dwa-deadline-value' }).map(el => el.textContent))
      .toEqual(['永不释放', '90 秒'])
  })

  it('says nothing about per-agent windows when every agent follows the slider', async () => {
    await mountPanel()
    await category('进程管理')
    expect(screen.queryByText(/使用自己的释放窗口/)).toBeNull()
    expect(queryByRole('heading', '自带释放窗口的智能体')).toBeNull()
  })

  it('reads the cache only for an expanded, active model page; navigation never probes', async () => {
    // An empty cache keeps duplicate reads observable.
    const fixture = await mountPanel({ catalogs: { codebuddy: null } })
    await click(byRole('button', '管理 CodeBuddy'))
    expect(within(byRole('navigation', 'CodeBuddy 配置')).getAllByRole('button').map(button => button.textContent))
      .toEqual(['模型', '连接', '登录', '高级'])
    expect(payloads(fixture, 'agent/cached-models')).toEqual([{ agentId: 'codebuddy' }])
    await detail('连接')
    await click(byRole('button', '收起 CodeBuddy'))
    await click(byRole('button', '管理 CodeBuddy'))
    await detail('高级')
    await category('对话外观')
    await category('智能体')
    expect(payloads(fixture, 'agent/cached-models')).toEqual([{ agentId: 'codebuddy' }])
    await detail('模型')
    expect(payloads(fixture, 'agent/cached-models')).toEqual([{ agentId: 'codebuddy' }, { agentId: 'codebuddy' }])
    expect(payloads(fixture, 'agent/probe-models')).toEqual([])
    // The login tab is a gesture of its own: it reads the login methods once
    // and leaves the model cache alone.
    await detail('登录')
    expect(payloads(fixture, 'agent/auth-methods')).toEqual([{ agentId: 'codebuddy' }])
    expect(payloads(fixture, 'agent/cached-models')).toEqual([{ agentId: 'codebuddy' }, { agentId: 'codebuddy' }])
    expect(payloads(fixture, 'agent/probe-models')).toEqual([])
  })

  it('distinguishes an unanswered roster from an empty configured roster', async () => {
    let release!: () => void
    const initialResyncGate = new Promise<void>(resolve => { release = resolve })
    const fixture = createPanelFixture({ agents: [], initialResyncGate })
    render(createElement(AcpSettingsSection, { acp: fixture.store }))
    expect(screen.getByRole('status').textContent).toBe('正在读取智能体…')
    expect(queryByRole('heading', '接入第一个智能体')).toBeNull()
    expect(queryByRole('button', '添加智能体')).toBeNull()
    expect(queryByRole('button', '审批时限')).toBeNull()

    await act(async () => { release(); await fixture.ready })
    expect(screen.queryByText('正在读取智能体…')).toBeNull()
    expect(byRole('heading', '接入第一个智能体')).toBeDefined()
    expect(byRole('button', '添加智能体')).toBeDefined()
    expect(byRole('button', '审批时限')).toBeDefined()
    expect(queryByRole('button', /^管理 /)).toBeNull()
    expect(payloads(fixture, 'agent/cached-models')).toEqual([])
    expect(payloads(fixture, 'agent/probe-models')).toEqual([])
  })

  it('omits the approval category on a host without its RPC, without losing permission answers', async () => {
    await mountPanel({ approvalDeadlines: null, permissions: [permission()] })
    const nav = byRole('navigation', 'NTR 设置分类')
    expect(within(nav).getAllByRole('button').map(button => button.textContent)).toEqual(['智能体', '技能', '进程管理', '会话管理', '对话外观', '日志'])
    expect(queryByRole('slider', '等待时长', document.body, { includeHidden: true })).toBeNull()
    await category('对话外观')
    expect(byRole('button', 'Always Allow')).toBeDefined()
  })

  it('keeps normal preset provenance on the Logs tab', async () => {
    await mountPanel()
    const source = 'dsh-ntr/presets/acp/acp.patch.yml'
    expect(screen.queryByText(source)).toBeNull()
    expect(screen.queryByText('NTR 模式需要检查，当前可能无法开始对话。')).toBeNull()
    await category('日志')
    expect(byRole('heading', '连接诊断')).toBeDefined()
    expect(isInaccessible(screen.getByText(source))).toBe(false)
    await category('对话外观')
    expect(queryByRole('heading', '连接诊断')).toBeNull()
    // It may be unmounted or hidden; either way it must not leak into a normal page.
    const provenance = screen.queryByText(source)
    expect(provenance === null || isInaccessible(provenance)).toBe(true)
  })

  it('shows an unusable preset warning globally and sends View diagnostics to Logs', async () => {
    await mountPanel({ preset: { id: 'acp', source: 'broken/acp.patch.yml', installed: false, problem: 'preset composition failed' } })
    for (const name of ['智能体', '审批时限', '对话外观']) {
      await category(name)
      expect(screen.getByRole('status').textContent).toContain('NTR 模式需要检查')
      expect(byRole('button', '查看诊断', screen.getByRole('status'))).toBeDefined()
      expect(screen.queryByText('broken/acp.patch.yml')).toBeNull()
    }
    await click(byRole('button', '查看诊断', screen.getByRole('status')))
    expect(byRole('heading', '连接诊断')).toBeDefined()
    expect(screen.getByText('宿主报告：preset composition failed')).toBeDefined()
  })

  it('expands into a portaled wide dialog preserving the active tab, shows a return button there, and hides it when opened standalone', async () => {
    const fixture = createPanelFixture()
    render(createElement('div', null,
      createElement(AcpSettingsSection, { acp: fixture.store }),
      createElement(AcpSettingsDialog, { acp: fixture.store }),
    ))
    await act(async () => { await fixture.ready })

    // Present on Agents alongside Add agent.
    expect(byRole('button', '添加智能体')).toBeDefined()
    expect(byRole('button', '在宽窗口中打开')).toBeDefined()
    expect(queryByRole('button', '返回设置面板')).toBeNull()

    // Hidden during the Add agent wizard and while its hidden draft stays mounted.
    await click(byRole('button', '添加智能体'))
    expect(queryByRole('button', '在宽窗口中打开')).toBeNull()
    await click(byRole('button', '返回智能体列表'))
    expect(queryByRole('button', '在宽窗口中打开')).toBeNull()

    // Remount fresh (without an active wizard draft) and expand from 会话管理.
    cleanup()
    render(createElement('div', null,
      createElement(AcpSettingsSection, { acp: fixture.store }),
      createElement(AcpSettingsDialog, { acp: fixture.store }),
    ))
    await act(async () => { await fixture.ready })
    await category('会话管理')
    await click(byRole('button', '在宽窗口中打开'))
    expect(acpSettingsDialogIsOpen()).toBe(true)
    expect(acpSettingsDialogPage()).toBe('sessions')
    expect(acpSettingsDialogFromHost()).toBe(true)

    // Expanded dialog portals to document.body while the host panel stays mounted beneath.
    const dialog = byRole('dialog', 'NTR 设置')
    expect(dialog.parentElement?.parentElement).toBe(document.body)
    expect(byRole('region', '会话管理', dialog)).toBeDefined()
    expect(queryByRole('button', '在宽窗口中打开', dialog)).toBeNull()

    // IME composing Escape does not close the dialog; normal Escape does and resets fromHost.
    fireEvent.keyDown(document, { key: 'Escape', isComposing: true })
    expect(acpSettingsDialogIsOpen()).toBe(true)
    await click(byRole('button', '返回设置面板', dialog))
    expect(acpSettingsDialogIsOpen()).toBe(false)
    expect(acpSettingsDialogFromHost()).toBe(false)
    expect(queryByRole('dialog', 'NTR 设置')).toBeNull()

    // Opening directly from conversation clears fromHost even if previously expanded.
    await click(byRole('button', '在宽窗口中打开'))
    expect(acpSettingsDialogFromHost()).toBe(true)
    await act(async () => { openAcpSettingsDialog('logs') })
    expect(acpSettingsDialogFromHost()).toBe(false)
    const standaloneDialog = byRole('dialog', 'NTR 设置')
    expect(byRole('heading', '连接诊断', standaloneDialog)).toBeDefined()
    expect(queryByRole('button', '在宽窗口中打开', standaloneDialog)).toBeNull()
    expect(queryByRole('button', '返回设置面板', standaloneDialog)).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(acpSettingsDialogIsOpen()).toBe(false)
  })

  it('hides expand and return buttons when standalone without onCollapse', async () => {
    const fixture = createPanelFixture()
    render(createElement(AcpSettingsSection, { acp: fixture.store, standalone: true }))
    await act(async () => { await fixture.ready })
    expect(queryByRole('button', '在宽窗口中打开')).toBeNull()
    expect(queryByRole('button', '返回设置面板')).toBeNull()
  })
})
