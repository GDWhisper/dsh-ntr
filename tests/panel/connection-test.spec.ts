// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PanelFixture } from '../panel-fixture.ts'
import { buildAgentTestOutcome } from '../../src/client/panel.tsx'
import { click, detail, mountPanel, payloads } from './harness.ts'

afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
})

/**
 * The connection test's result block.
 *
 * Beginners should see one clear headline and plain-language next steps first,
 * with quick jump buttons and raw technical evidence tucked behind an
 * expandable details drawer.
 */
describe('the connection test result', () => {
  async function openConnection(agentTest: PanelFixture['agentTest']): Promise<PanelFixture> {
    const fixture = await mountPanel({ agentTest })
    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    await detail('连接')
    return fixture
  }

  it('leads with plain-language guidance, tucks raw evidence into collapsed details, and links to Advanced', async () => {
    const fixture = await openConnection({
      ok: false,
      failure: 'not-found',
      command: 'codebuddy',
      error: 'acp: agent "codebuddy" failed to start: ACP connection closed',
      durationMs: 28,
      stderr: ['spawn error: spawn codebuddy ENOENT'],
    })
    await click(screen.getByRole('button', { name: '测试连接' }))
    await waitFor(() => expect(screen.getByText('未找到程序「codebuddy」')).toBeTruthy())
    expect(screen.getByText(/电脑里还没有安装它/)).toBeTruthy()
    // Preset default is unchanged, so "Restore default command" must stay hidden.
    expect(screen.queryByRole('button', { name: '恢复默认命令' })).toBeNull()
    expect(payloads(fixture, 'agent/test')).toHaveLength(1)

    // Raw error and stderr live inside a collapsed <details> drawer that opens on click.
    const summary = screen.getByText('查看技术详情')
    const detailsEl = summary.closest('details')
    expect(detailsEl).not.toBeNull()
    expect(detailsEl?.open).toBe(false)
    expect(screen.getByText(/ACP connection closed/)).toBeTruthy()
    expect(screen.getByText('测试进程输出')).toBeTruthy()
    expect(screen.getByText(/spawn error: spawn codebuddy ENOENT/)).toBeTruthy()
    await click(summary)
    expect(detailsEl?.open).toBe(true)

    // Quick jump switches to Advanced, hides the button there, and returns cleanly.
    await click(screen.getByRole('button', { name: '去「高级」填写 npm 包名' }))
    expect(screen.getByRole('button', { name: '高级' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('button', { name: '去「高级」填写 npm 包名' })).toBeNull()
    await detail('连接')
    expect(screen.getByRole('button', { name: '去「高级」填写 npm 包名' })).toBeTruthy()
  })

  it('offers one-click default command restoration for presets, and hides it for permission errors or custom agents', async () => {
    await openConnection({
      ok: false,
      failure: 'start-failed',
      command: 'codebuddy',
      executablePath: '/usr/local/bin/codebuddy',
      exit: { code: 2, signal: null },
      error: 'acp: agent "codebuddy" failed to start: ACP connection closed',
      durationMs: 30,
      stderr: ['missing --acp'],
    })
    const input = screen.getByDisplayValue('codebuddy --acp') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'codebuddy' } })
    await click(screen.getByRole('button', { name: '测试连接' }))
    await waitFor(() => expect(screen.getByText('「codebuddy」启动后立即退出')).toBeTruthy())
    expect(screen.getByText('/usr/local/bin/codebuddy')).toBeTruthy()

    await click(screen.getByRole('button', { name: '恢复默认命令' }))
    expect(input.value).toBe('codebuddy --acp')
    expect(screen.queryByRole('button', { name: '恢复默认命令' })).toBeNull()

    cleanup()
    // EACCES does not suggest restoring command even when command differs from preset default.
    await openConnection({
      ok: false,
      failure: 'start-failed',
      command: 'codebuddy',
      spawnError: { code: 'EACCES', message: 'spawn EACCES' },
      durationMs: 12,
      stderr: [],
    })
    fireEvent.change(screen.getByDisplayValue('codebuddy --acp'), { target: { value: 'codebuddy' } })
    await click(screen.getByRole('button', { name: '测试连接' }))
    await waitFor(() => expect(screen.getByText('没有权限运行「codebuddy」')).toBeTruthy())
    expect(screen.queryByRole('button', { name: '恢复默认命令' })).toBeNull()

    cleanup()
    // Custom (non-preset) saved agents do NOT offer "Restore default command".
    await mountPanel({
      agents: [{
        id: 'my-custom',
        title: 'My Custom',
        command: 'my-cli',
        args: ['--acp'],
        cwd: '/tmp/work',
        allowedCwdRoots: ['/tmp/work'],
      }],
      agentTest: {
        ok: false,
        failure: 'start-failed',
        command: 'my-cli',
        exit: { code: 1, signal: null },
        durationMs: 10,
        stderr: [],
      },
    })
    await click(screen.getByRole('button', { name: '管理 My Custom' }))
    await detail('连接', 'My Custom')
    fireEvent.change(screen.getByDisplayValue('my-cli --acp'), { target: { value: 'my-cli --other' } })
    await click(screen.getByRole('button', { name: '测试连接' }))
    await waitFor(() => expect(screen.getByText('「my-cli」启动后立即退出')).toBeTruthy())
    expect(screen.queryByRole('button', { name: '恢复默认命令' })).toBeNull()
  })

  it('shows raw error inline when host gives no known failure kind or RPC throws, without duplicating it in details', async () => {
    await openConnection({
      ok: false,
      executablePath: '/usr/local/bin/codebuddy',
      error: 'custom host error from newer daemon',
      durationMs: 12,
      stderr: ['daemon stderr line'],
    })
    await click(screen.getByRole('button', { name: '测试连接' }))
    await waitFor(() => expect(screen.getByText('连接测试未通过')).toBeTruthy())
    expect(screen.getByText('custom host error from newer daemon')).toBeTruthy()
    expect(screen.getByText('查看技术详情')).toBeTruthy()
    expect(screen.queryByText('原始报错')).toBeNull()
    expect(screen.getByText('测试进程输出')).toBeTruthy()

    cleanup()
    const fixture = await openConnection({ ok: true, durationMs: 1, stderr: [] })
    vi.spyOn(fixture.store, 'testAgent').mockRejectedValueOnce(new Error('connection lost'))
    await click(screen.getByRole('button', { name: '测试连接' }))
    await waitFor(() => expect(screen.getByText('连接测试未通过')).toBeTruthy())
    expect(screen.getByText('connection lost')).toBeTruthy()
    expect(screen.queryByText('查看技术详情')).toBeNull()
  })

  it('switches from Models tab when using row-level Test on an error agent and respects form validation', async () => {
    const fixture = await mountPanel({
      agentTest: {
        ok: false,
        failure: 'timeout',
        command: 'codebuddy',
        durationMs: 50,
        stderr: ['test stderr line'],
      },
    })
    await act(async () => {
      await fixture.applyEvent({
        type: 'agent/status',
        agentId: 'codebuddy',
        state: 'error',
        agent: {
          id: 'codebuddy',
          title: 'CodeBuddy',
          command: 'codebuddy',
          args: ['--acp'],
          cwd: '/tmp/work',
          allowedCwdRoots: ['/tmp/work'],
          state: 'error',
          liveSessions: [],
          idleTimeoutMs: 1_800_000,
          errorText: 'spawn failed',
          stderrTail: ['live process stderr'],
        },
      })
    })
    const rowTest = screen.getByRole('button', { name: '测试' })
    expect(screen.getAllByRole('button', { name: '模型' }).some(btn => btn.getAttribute('aria-pressed') === 'true')).toBe(true)
    await click(rowTest)
    await waitFor(() => expect(screen.getByText('连接「codebuddy」超时')).toBeTruthy())
    expect(screen.getByRole('button', { name: '连接' }).getAttribute('aria-pressed')).toBe('true')
    // Live process stderr sits above tabs while test stderr stays labeled separately.
    expect(screen.getAllByText('live process stderr').length).toBeGreaterThan(0)
    expect(screen.getByText('测试进程输出')).toBeTruthy()
    expect(screen.getByText('test stderr line')).toBeTruthy()

    // Clearing the command disables both detail and row-level Test buttons.
    fireEvent.change(screen.getByDisplayValue('codebuddy --acp'), { target: { value: '' } })
    expect((screen.getByRole('button', { name: '测试' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '测试连接' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('renders success cards with collapsed warnings only when stderr is non-empty', async () => {
    await openConnection({
      ok: true,
      agentInfo: { name: 'CodeBuddy', version: '2.0.0' },
      durationMs: 45,
      stderr: ['deprecation warning'],
    })
    await click(screen.getByRole('button', { name: '测试连接' }))
    await waitFor(() => expect(screen.getByText('连接成功 · CodeBuddy v2.0.0 · 45ms')).toBeTruthy())
    const summary = screen.getByText('查看进程输出（1 行）')
    expect(summary.closest('details')?.open).toBe(false)
    expect(screen.getByText('测试进程输出')).toBeTruthy()

    cleanup()
    await openConnection({ ok: true, durationMs: 12, stderr: [] })
    await click(screen.getByRole('button', { name: '测试连接' }))
    await waitFor(() => expect(screen.getByText('连接成功 · 12ms')).toBeTruthy())
    expect(screen.queryByText(/查看进程输出/)).toBeNull()
  })

  it('builds structured outcomes across all failure kinds in both Chinese and English', () => {
    const zh = (text: string): string => text
    const en = (_zh: string, text: string): string => text

    expect(buildAgentTestOutcome({ ok: true, durationMs: 10, stderr: [] }, en)).toEqual({
      ok: true,
      text: 'Connected · 10ms',
      detail: [],
    })
    expect(buildAgentTestOutcome({
      ok: false, failure: 'not-found', command: '', durationMs: 5, stderr: [],
    }, zh)).toMatchObject({
      text: '未找到程序这个命令',
      action: 'open-advanced',
      actionLabel: '去「高级」填写 npm 包名',
      rawError: '未知错误',
    })
    expect(buildAgentTestOutcome({
      ok: false, failure: 'not-found', command: 'qwen', installTried: true, durationMs: 5, stderr: [],
    }, en)).toMatchObject({
      text: 'Still cannot find "qwen" after auto-install',
      action: 'open-advanced',
      actionLabel: 'Check package name in Advanced',
    })
    expect(buildAgentTestOutcome({
      ok: false, failure: 'install-failed', command: 'qwen', installTried: true, durationMs: 5, stderr: [],
    }, zh)).toMatchObject({
      text: '自动安装「qwen」失败',
      action: 'open-advanced',
      actionLabel: '去「高级」修改包名',
      canUseDefault: false,
    })
    expect(buildAgentTestOutcome({
      ok: false, failure: 'handshake-failed', command: 'qwen', durationMs: 5, stderr: [],
    }, en)).toMatchObject({
      text: 'Connection to "qwen" closed unexpectedly',
      canUseDefault: true,
    })
    expect(buildAgentTestOutcome({
      ok: false, failure: 'start-failed', command: 'qwen', durationMs: 5, stderr: [],
    }, zh)).toMatchObject({
      text: '「qwen」未能启动',
      canUseDefault: true,
    })
  })
})
