// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentSessionCapsResult, AgentSessionDeleteResult, AgentSessionListResult, NativeSessionItemView } from '../../src/protocol.ts'
import { click, detail, mountPanel, payloads, textbox } from './harness.ts'

afterEach(cleanup)

const caps = (over: Partial<AgentSessionCapsResult> = {}): AgentSessionCapsResult => ({
  agentId: 'codebuddy',
  known: true,
  canList: true,
  canDelete: true,
  defaultCwd: '/work',
  cwds: ['/work', '/alt'],
  ...over,
})

const row = (sessionId: string, over: Partial<NativeSessionItemView> = {}): NativeSessionItemView => ({
  sessionId,
  cwd: '/work',
  title: `Title ${sessionId}`,
  deletable: true,
  ...over,
})

const page = (sessions: NativeSessionItemView[], over: Partial<AgentSessionListResult> = {}): AgentSessionListResult => ({
  agentId: 'codebuddy',
  cwd: '/work',
  sessions,
  canList: true,
  canDelete: true,
  ...over,
})

async function openSessionsTab(): Promise<void> {
  await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
  await detail('原生会话')
}

describe('NativeSessionsBlock', () => {
  it('shows the tab only for configured agents and reads only caps when opened', async () => {
    const fixture = await mountPanel({ sessionCaps: caps() })
    await openSessionsTab()
    await waitFor(() => expect(payloads(fixture, 'agent/session-caps')).toEqual([{ agentId: 'codebuddy' }]))
    expect(payloads(fixture, 'agent/session-list')).toEqual([])
    expect(screen.getByRole('button', { name: '原生会话' }).getAttribute('aria-pressed')).toBe('true')
    // Re-entering the tab refreshes caps (memory-only), never lists on its own.
    await detail('模型')
    await detail('原生会话')
    await waitFor(() => expect(payloads(fixture, 'agent/session-caps')).toHaveLength(2))
    expect(payloads(fixture, 'agent/session-list')).toEqual([])
  })

  it('does not show the tab for an unconfigured agent', async () => {
    await mountPanel()
    await click(screen.getByRole('button', { name: '添加智能体' }))
    await click(screen.getByRole('button', { name: /自定义/ }))
    await click(screen.getByRole('button', { name: '下一步' }))
    expect(screen.queryByRole('button', { name: '原生会话' })).toBeNull()
  }, 30_000)

  it('shows the old-host degradation line when the host has no endpoint', async () => {
    await mountPanel({ sessionCaps: null })
    await openSessionsTab()
    expect(await screen.findByText('当前宿主版本不支持原生会话管理。')).toBeDefined()
    expect(screen.queryByRole('textbox', { name: '工作目录' })).toBeNull()
    expect(screen.queryByRole('button', { name: /列出|刷新/ })).toBeNull()
  })

  it('shows the unsupported line when the agent does not advertise session/list', async () => {
    const fixture = await mountPanel({ sessionCaps: caps({ known: true, canList: false, canDelete: false }) })
    await openSessionsTab()
    expect(await screen.findByText('该 Agent 未声明 session/list 能力。')).toBeDefined()
    expect(screen.queryByRole('textbox', { name: '工作目录' })).toBeNull()
    expect(screen.queryByRole('button', { name: /列出|刷新/ })).toBeNull()
    expect(payloads(fixture, 'agent/session-list')).toEqual([])
  })

  it('offers 读取并列出 when caps are unknown, then lists on click with rows, badges and cwd candidates', async () => {
    const fixture = await mountPanel({
      sessionCaps: caps({ known: false, canList: false, canDelete: false }),
      sessionList: () => page([
        row('s-live', { title: 'Live one', updatedAt: '2026-01-02T00:00:00Z', deletable: false, deleteBlockReason: 'session_in_use', owner: { kind: 'chat', state: 'live' } }),
        row('s-orphan', { title: 'Orphan one', owner: { kind: 'chat', state: 'parked', hostSession: 'absent' } }),
        row('s-present', { title: 'Present one', deletable: false, deleteBlockReason: 'owner_present', owner: { kind: 'chat', state: 'parked', hostSession: 'present' } }),
      ]),
    })
    await openSessionsTab()
    expect(screen.getByRole('region', { name: 'CodeBuddy 原生会话' })).toBeDefined()
    const button = await screen.findByRole('button', { name: '读取并列出' })
    expect(payloads(fixture, 'agent/session-list')).toEqual([])
    expect(textbox('工作目录').value).toBe('/work')
    const select = screen.getByRole('combobox', { name: '候选工作目录' }) as HTMLSelectElement
    expect(Array.from(select.options).map(option => option.value)).toEqual(['', '/work', '/alt'])

    await click(button)
    await waitFor(() => expect(payloads(fixture, 'agent/session-list')).toEqual([{ agentId: 'codebuddy', cwd: '/work' }]))
    expect(screen.getByText('Live one')).toBeDefined()
    expect(screen.getByText('s-live')).toBeDefined()
    expect(screen.getByText('2026-01-02T00:00:00Z')).toBeDefined()
    expect(within(screen.getByText('Live one').closest('li')!).getByText('/work')).toBeDefined()
    expect(screen.getByText('正在使用')).toBeDefined()
    expect(screen.getByText('可清理残留')).toBeDefined()
    expect(screen.getByText('已被已释放对话引用')).toBeDefined()

    // A non-deletable row's button is disabled and names the reason.
    const liveRow = screen.getByText('Live one').closest('li')!
    const liveDelete = within(liveRow).getByRole('button', { name: '删除' }) as HTMLButtonElement
    expect(liveDelete.disabled).toBe(true)
    expect(liveDelete.title).toContain('仍被 NTR 对话使用')
    // The reason is also visible text and wired through aria-describedby.
    expect(within(liveRow).getByText('仍被 NTR 对话使用')).toBeDefined()
    expect(liveDelete.getAttribute('aria-describedby')).toBeTruthy()
    const presentRow = screen.getByText('Present one').closest('li')!
    const presentDelete = within(presentRow).getByRole('button', { name: '删除' }) as HTMLButtonElement
    expect(presentDelete.title).toContain('对应 DSH 对话仍存在')
  })

  it('hides delete buttons when the list says canDelete is false', async () => {
    const fixture = await mountPanel({
      sessionCaps: caps({ canDelete: false }),
      sessionList: () => page([row('s-a')], { canDelete: false }),
    })
    await openSessionsTab()
    await click(await screen.findByRole('button', { name: '列出会话' }))
    await waitFor(() => expect(screen.getByText('Title s-a')).toBeDefined())
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull()
    expect(payloads(fixture, 'agent/session-delete')).toEqual([])
  })

  it('clears the shown page when cwd changes and lists the new cwd on the next click', async () => {
    const fixture = await mountPanel({
      sessionCaps: caps(),
      sessionList: payload => page([row(payload.cwd === '/alt' ? 's-alt' : 's-work', { cwd: payload.cwd ?? '/work' })], { cwd: payload.cwd ?? '/work' }),
    })
    await openSessionsTab()
    await click(await screen.findByRole('button', { name: '列出会话' }))
    await waitFor(() => expect(screen.getByText('Title s-work')).toBeDefined())
    fireEvent.change(textbox('工作目录'), { target: { value: '/alt' } })
    expect(screen.queryByText('Title s-work')).toBeNull()
    await click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(payloads(fixture, 'agent/session-list').at(-1)).toEqual({ agentId: 'codebuddy', cwd: '/alt' }))
    expect(await screen.findByText('Title s-alt')).toBeDefined()
  })

  it('pages with the stored cursor and appends rows', async () => {
    const fixture = await mountPanel({
      sessionCaps: caps(),
      sessionList: payload => payload.cursor === '2'
        ? page([row('s-b')], { cwd: payload.cwd ?? '/work' })
        : page([row('s-a')], { cwd: payload.cwd ?? '/work', nextCursor: '2' }),
    })
    await openSessionsTab()
    await click(await screen.findByRole('button', { name: '列出会话' }))
    await waitFor(() => expect(screen.getByText('Title s-a')).toBeDefined())
    await click(screen.getByRole('button', { name: '加载更多' }))
    await waitFor(() => expect(payloads(fixture, 'agent/session-list').at(-1)).toEqual({ agentId: 'codebuddy', cwd: '/work', cursor: '2' }))
    expect(await screen.findByText('Title s-b')).toBeDefined()
    expect(screen.getByText('Title s-a')).toBeDefined()
    expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull()
  })

  it('runs the inline confirmation: cancel and Escape send no RPC, confirm deletes and removes the row', async () => {
    const fixture = await mountPanel({
      sessionCaps: caps(),
      sessionList: () => page([
        row('s-a', { title: 'Row A', owner: { kind: 'chat', state: 'parked', hostSession: 'absent' } }),
        row('s-b', { title: 'Row B' }),
      ]),
      sessionDelete: ({ sessionId }) => ({ deleted: true, cleanedOrphan: sessionId === 's-a' }),
    })
    await openSessionsTab()
    await click(await screen.findByRole('button', { name: '列出会话' }))
    await waitFor(() => expect(screen.getByText('Row A')).toBeDefined())
    const rowA = screen.getByText('Row A').closest('li')!

    await click(within(rowA).getByRole('button', { name: '删除' }))
    expect(within(rowA).getByText(/不会删除 DSH 对话/)).toBeDefined()
    expect(within(rowA).getByText(/同时清理已失效的本地残留记录/)).toBeDefined()
    await click(within(rowA).getByRole('button', { name: '取消' }))
    expect(within(rowA).queryByRole('button', { name: '确认删除' })).toBeNull()
    expect(payloads(fixture, 'agent/session-delete')).toEqual([])

    await click(within(rowA).getByRole('button', { name: '删除' }))
    expect(within(rowA).getByRole('button', { name: '确认删除' })).toBeDefined()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(within(rowA).queryByRole('button', { name: '确认删除' })).toBeNull())

    await click(within(rowA).getByRole('button', { name: '删除' }))
    await click(within(rowA).getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(payloads(fixture, 'agent/session-delete')).toEqual([{ agentId: 'codebuddy', sessionId: 's-a' }]))
    await waitFor(() => expect(screen.queryByText('Row A')).toBeNull())
    expect(screen.getByText('Row B')).toBeDefined()
    expect(screen.getByText(/残留/)).toBeDefined()
  })

  it('shows loading, empty and error states accessibly', async () => {
    let resolveList!: (value: AgentSessionListResult) => void
    const gate = new Promise<AgentSessionListResult>(resolve => { resolveList = resolve })
    let mode: 'gate' | 'empty' | 'error' = 'gate'
    await mountPanel({
      sessionCaps: caps(),
      sessionList: () => {
        if (mode === 'gate') return gate
        if (mode === 'empty') return page([])
        return { error: { code: 'session_list_failed', message: 'list exploded' } }
      },
    })
    await openSessionsTab()
    const button = await screen.findByRole('button', { name: '列出会话' })
    await click(button)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByText('正在读取会话…')).toBeDefined()
    await act(async () => { resolveList(page([])) })
    expect(await screen.findByText('该工作目录下没有原生会话。')).toBeDefined()

    mode = 'error'
    await click(screen.getByRole('button', { name: '刷新' }))
    expect(await screen.findByRole('alert')).toBeDefined()
    expect(screen.getByRole('alert').textContent).toContain('list exploded')
  })

  it('keeps the confirmation open while the delete is in flight (Escape/cancel blocked)', async () => {
    let resolveDelete!: (value: AgentSessionDeleteResult) => void
    const gate = new Promise<AgentSessionDeleteResult>(resolve => { resolveDelete = resolve })
    await mountPanel({
      sessionCaps: caps(),
      sessionList: () => page([row('s-a', { title: 'Row A' })]),
      sessionDelete: () => gate,
    })
    await openSessionsTab()
    await click(await screen.findByRole('button', { name: '列出会话' }))
    await waitFor(() => expect(screen.getByText('Row A')).toBeDefined())
    const rowA = screen.getByText('Row A').closest('li')!
    await click(within(rowA).getByRole('button', { name: '删除' }))
    await click(within(rowA).getByRole('button', { name: '确认删除' }))
    const confirm = within(rowA).getByRole('button', { name: '确认删除' })
    expect(confirm.getAttribute('aria-busy')).toBe('true')
    expect((within(rowA).getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(within(rowA).getByRole('button', { name: '确认删除' })).toBeDefined()
    await act(async () => { resolveDelete({ deleted: true, cleanedOrphan: false }) })
    await waitFor(() => expect(screen.queryByText('Row A')).toBeNull())
  })

  it('keeps the confirmation and the row when the delete is refused, with the error in an alert', async () => {
    await mountPanel({
      sessionCaps: caps(),
      sessionList: () => page([row('s-a', { title: 'Row A' })]),
      sessionDelete: () => ({ error: { code: 'session_in_use', message: 'still in use' } }),
    })
    await openSessionsTab()
    await click(await screen.findByRole('button', { name: '列出会话' }))
    await waitFor(() => expect(screen.getByText('Row A')).toBeDefined())
    const rowA = screen.getByText('Row A').closest('li')!
    await click(within(rowA).getByRole('button', { name: '删除' }))
    await click(within(rowA).getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('still in use'))
    expect(screen.getByText('Row A')).toBeDefined()
    expect(within(rowA).getByRole('button', { name: '确认删除' })).toBeDefined()
  })

  it('clears the previous delete error when the list is refreshed', async () => {
    let fail = true
    const fixture = await mountPanel({
      sessionCaps: caps(),
      sessionList: () => page([row('s-a', { title: 'Row A' })]),
      sessionDelete: () => fail ? { error: { code: 'session_in_use', message: 'still in use' } } : { deleted: true, cleanedOrphan: false },
    })
    await openSessionsTab()
    await click(await screen.findByRole('button', { name: '列出会话' }))
    await waitFor(() => expect(screen.getByText('Row A')).toBeDefined())
    await click(within(screen.getByText('Row A').closest('li')!).getByRole('button', { name: '删除' }))
    await click(within(screen.getByText('Row A').closest('li')!).getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('still in use'))
    fail = false
    await click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(payloads(fixture, 'agent/session-list').length).toBeGreaterThan(1)
  })

  it('switches back to the Connection page when 测试 is clicked from the native sessions tab on an error row', async () => {
    const fixture = await mountPanel({ sessionCaps: caps() })
    await fixture.applyEvent({ type: 'agent/status', agentId: 'codebuddy', state: 'error' })
    await act(async () => { await fixture.store.resync() })
    await detail('原生会话')
    expect(screen.getByRole('button', { name: '原生会话' }).getAttribute('aria-pressed')).toBe('true')
    await click(screen.getByRole('button', { name: '测试' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '连接' }).getAttribute('aria-pressed')).toBe('true'))
    expect(textbox('显示名')).toBeDefined()
  })
})
