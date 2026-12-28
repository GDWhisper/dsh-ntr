// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpSettingsSection } from '../../src/client/panel.tsx'
import type { AgentSessionCapsResult, AgentSessionDeleteResult, AgentSessionListResult, NativeSessionItemView } from '../../src/protocol.ts'
import { createPanelFixture } from '../panel-fixture.ts'
import { byRole, category, click, findByRole, mountPanel, payloads, queryByRole, stubPopupGeometry, textbox } from './harness.ts'

afterEach(cleanup)

const caps = (over: Partial<AgentSessionCapsResult> = {}): AgentSessionCapsResult => ({
  agentId: 'pi',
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
  agentId: 'pi',
  cwd: '/work',
  sessions,
  canList: true,
  canDelete: true,
  ...over,
})

async function openSessionsTab(): Promise<void> {
  await category('会话管理')
}

/** The cwd toolbar row: one of the two homes the list action button takes. */
function toolbarOf(): HTMLElement {
  return document.querySelector('.dwa-native-sessions-toolbar')!
}

describe('NativeSessionsPage', () => {
  it('stays lazy until entered, refreshes caps on re-entry, and never lists on its own', async () => {
    const fixture = await mountPanel({ sessionCaps: caps() })
    expect(payloads(fixture, 'agent/session-caps')).toEqual([])
    expect(payloads(fixture, 'agent/session-list')).toEqual([])

    await openSessionsTab()
    await waitFor(() => expect(payloads(fixture, 'agent/session-caps')).toEqual([{ agentId: 'pi' }]))
    expect(payloads(fixture, 'agent/session-list')).toEqual([])
    expect(byRole('button', '会话管理').getAttribute('aria-pressed')).toBe('true')
    expect(byRole('region', 'pi 原生会话')).toBeDefined()
    // Re-entering the tab refreshes caps (memory-only), never lists on its own.
    await category('智能体')
    await openSessionsTab()
    await waitFor(() => expect(payloads(fixture, 'agent/session-caps')).toHaveLength(2))
    expect(payloads(fixture, 'agent/session-list')).toEqual([])
  })

  it('switches agents from the top-level selector and resets local cwd drafts', async () => {
    const fixture = await mountPanel({
      sessionCaps: caps(),
      sessionList: payload => page(
        [row(`${payload.agentId}-1`, { cwd: payload.cwd ?? '/work' })],
        { agentId: payload.agentId, cwd: payload.cwd ?? '/work' },
      ),
    })
    await openSessionsTab()
    const select = byRole('combobox', '选择智能体') as HTMLSelectElement
    expect(Array.from(select.options).map(option => option.value)).toEqual(['pi', 'codebuddy'])
    expect(select.value).toBe('pi')

    await waitFor(() => expect(payloads(fixture, 'agent/session-caps')).toEqual([{ agentId: 'pi' }]))
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Title pi-1')).toBeDefined())
    fireEvent.change(textbox('工作目录'), { target: { value: '/draft-only' } })
    expect(screen.queryByText('Title pi-1')).toBeNull()

    fireEvent.change(select, { target: { value: 'codebuddy' } })
    await waitFor(() => expect(payloads(fixture, 'agent/session-caps').at(-1)).toEqual({ agentId: 'codebuddy' }))
    expect(byRole('region', 'CodeBuddy 原生会话')).toBeDefined()
    expect(textbox('工作目录').value).toBe('/work')
  })

  it('preserves selected agent, cwd draft and listed rows across top-level tab switches', async () => {
    const fixture = await mountPanel({
      sessionCaps: caps(),
      sessionList: payload => page([row(`${payload.agentId}-keep`, { cwd: payload.cwd ?? '/work' })], { agentId: payload.agentId, cwd: payload.cwd ?? '/work' }),
    })
    await openSessionsTab()
    const select = byRole('combobox', '选择智能体') as HTMLSelectElement
    fireEvent.change(select, { target: { value: 'codebuddy' } })
    await waitFor(() => expect(payloads(fixture, 'agent/session-caps').at(-1)).toEqual({ agentId: 'codebuddy' }))
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Title codebuddy-keep')).toBeDefined())

    // Switching away and back keeps the mounted page, its selection, and listed rows.
    await category('智能体')
    await openSessionsTab()
    expect((byRole('combobox', '选择智能体') as HTMLSelectElement).value).toBe('codebuddy')
    expect(screen.getByText('Title codebuddy-keep')).toBeDefined()

    // A hidden delete confirmation bar is NOT dismissed by Escape pressed on another tab.
    const rowEl = screen.getByText('Title codebuddy-keep').closest('li')!
    await click(byRole('button', '删除', rowEl))
    expect(byRole('button', '确认删除', rowEl)).toBeDefined()
    await category('智能体')
    fireEvent.keyDown(document, { key: 'Escape' })
    await openSessionsTab()
    expect(byRole('button', '确认删除', screen.getByText('Title codebuddy-keep').closest('li')!)).toBeDefined()

    // Switching agents closes the open confirmation bar via key remount.
    fireEvent.change(byRole('combobox', '选择智能体'), { target: { value: 'pi' } })
    await waitFor(() => expect(byRole('region', 'pi 原生会话')).toBeDefined())
    expect(queryByRole('button', '确认删除')).toBeNull()
  })

  it('shows an empty state with Add agent when no agents are configured and opens the wizard', async () => {
    await mountPanel({ agents: [] })
    await openSessionsTab()
    expect(await screen.findByText('暂无已接入的智能体')).toBeDefined()
    expect(queryByRole('combobox', '选择智能体')).toBeNull()
    await click(byRole('button', '添加智能体'))
    expect(byRole('region', '添加智能体')).toBeDefined()
  })

  it('falls back to the first remaining agent when the selected agent is deleted', async () => {
    const fixture = await mountPanel({ sessionCaps: caps() })
    await openSessionsTab()
    const select = byRole('combobox', '选择智能体') as HTMLSelectElement
    fireEvent.change(select, { target: { value: 'codebuddy' } })
    await waitFor(() => expect(byRole('region', 'CodeBuddy 原生会话')).toBeDefined())
    await act(async () => { await fixture.store.deleteAgent('codebuddy') })
    await waitFor(() => expect((byRole('combobox', '选择智能体') as HTMLSelectElement).value).toBe('pi'))
    expect(byRole('region', 'pi 原生会话')).toBeDefined()
  })

  it('does not render a Native sessions sub-tab inside an agent card or creation wizard', async () => {
    await mountPanel()
    await click(byRole('button', '管理 CodeBuddy'))
    expect(queryByRole('button', '会话管理', byRole('navigation', 'CodeBuddy 配置'))).toBeNull()
    await click(byRole('button', '添加智能体'))
    await click(byRole('button', /自定义/))
    await click(byRole('button', '下一步'))
    expect(queryByRole('button', '会话管理', byRole('region', '添加智能体'))).toBeNull()
  }, 30_000)

  it('shows the old-host degradation line when the host has no endpoint', async () => {
    await mountPanel({ sessionCaps: null })
    await openSessionsTab()
    expect(await screen.findByText('当前宿主版本不支持原生会话管理。')).toBeDefined()
    expect(queryByRole('textbox', '工作目录')).toBeNull()
    expect(queryByRole('button', /列出|刷新/)).toBeNull()
  })

  it('shows the unsupported line when the agent does not advertise session/list', async () => {
    const fixture = await mountPanel({ sessionCaps: caps({ known: true, canList: false, canDelete: false }) })
    await openSessionsTab()
    expect(await screen.findByText('该 Agent 未声明 session/list 能力。')).toBeDefined()
    expect(queryByRole('textbox', '工作目录')).toBeNull()
    expect(queryByRole('button', /列出|刷新/)).toBeNull()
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
    expect(byRole('region', 'pi 原生会话')).toBeDefined()
    const button = await findByRole('button', '读取并列出')
    expect(payloads(fixture, 'agent/session-list')).toEqual([])
    expect(textbox('工作目录').value).toBe('/work')
    stubPopupGeometry()
    await click(byRole('button', '候选工作目录'))
    expect(screen.getByRole('menuitemradio', { name: '/work' })).toBeDefined()
    expect(screen.getByRole('menuitemradio', { name: '/alt' })).toBeDefined()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menuitemradio', { name: '/alt' })).toBeNull())
    await click(byRole('button', '候选工作目录'))
    await click(screen.getByRole('menuitemradio', { name: '/alt' }))
    expect(textbox('工作目录').value).toBe('/alt')
    expect(screen.queryByRole('menuitemradio', { name: '/alt' })).toBeNull()
    fireEvent.change(textbox('工作目录'), { target: { value: '/work' } })

    await click(button)
    await waitFor(() => expect(payloads(fixture, 'agent/session-list')).toEqual([{ agentId: 'pi', cwd: '/work' }]))
    expect(screen.getByText('Live one')).toBeDefined()
    expect(screen.getByText('s-live')).toBeDefined()
    // Raw ISO timestamp is preserved in the title tooltip while local formatted time is shown.
    expect(screen.getByTitle('2026-01-02T00:00:00Z')).toBeDefined()
    // Matching cwd is omitted from row metadata to avoid repeating the toolbar filter.
    expect(within(screen.getByText('Live one').closest('li')!).queryByText('/work')).toBeNull()
    expect(screen.getByText('正在使用')).toBeDefined()
    expect(screen.getByText('可清理残留')).toBeDefined()
    expect(screen.getByText('已被已释放对话引用')).toBeDefined()

    // A non-deletable row's button is disabled AND the reason is shown inline for touch/keyboard users.
    const liveRow = screen.getByText('Live one').closest('li')!
    const liveDelete = byRole('button', '删除', liveRow) as HTMLButtonElement
    expect(liveDelete.disabled).toBe(true)
    expect(liveDelete.title).toContain('仍被 NTR 对话使用')
    expect(within(liveRow).getByText('仍被 NTR 对话使用')).toBeDefined()
    const presentRow = screen.getByText('Present one').closest('li')!
    const presentDelete = byRole('button', '删除', presentRow) as HTMLButtonElement
    expect(presentDelete.disabled).toBe(true)
    expect(presentDelete.title).toContain('对应 DSH 对话仍存在')
    expect(within(presentRow).getByText(/对应 DSH 对话仍存在/)).toBeDefined()
  })

  it('lets Escape close the directory menu before the confirmation bar and restores focus to its trigger', async () => {
    await mountPanel({
      sessionCaps: caps(),
      sessionList: () => page([row('s-a', { title: 'Row A' })]),
    })
    await openSessionsTab()
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Row A')).toBeDefined())
    const rowA = screen.getByText('Row A').closest('li')!
    const trigger = byRole('button', '候选工作目录')
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    await click(byRole('button', '删除', rowA))
    expect(byRole('button', '确认删除', rowA)).toBeDefined()
    stubPopupGeometry()
    await click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('menuitemradio', { name: '/alt' })).toBeDefined()

    // First Escape belongs to the open menu only: the delete confirmation stays.
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menuitemradio', { name: '/alt' })).toBeNull())
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
    expect(byRole('button', '确认删除', rowA)).toBeDefined()

    // Second Escape closes the confirmation bar as usual.
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(queryByRole('button', '确认删除', rowA)).toBeNull())
  })

  it('filters listed rows by status chips and search query, and shows only differing row cwds', async () => {
    await mountPanel({
      sessionCaps: caps(),
      sessionList: () => page([
        row('s-free', { title: 'Clean me', cwd: '/work', deletable: true }),
        row('s-arch', {
          title: 'Old archive',
          cwd: '/other',
          deletable: false,
          deleteBlockReason: 'owner_archived',
          owner: { kind: 'chat', state: 'parked', hostSession: 'archived' },
        }),
        row('s-live', {
          title: 'Running chat',
          cwd: '\\work',
          deletable: false,
          deleteBlockReason: 'session_in_use',
          owner: { kind: 'chat', state: 'live' },
        }),
      ]),
    })
    await openSessionsTab()
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Clean me')).toBeDefined())
    // Differing cwd is shown; slash-equivalent cwd is hidden.
    expect(within(screen.getByText('Old archive').closest('li')!).getByText('/other')).toBeDefined()
    expect(within(screen.getByText('Running chat').closest('li')!).queryByText('\\work')).toBeNull()

    await click(byRole('button', '可清理 1'))
    expect(screen.getByText('Clean me')).toBeDefined()
    expect(screen.queryByText('Old archive')).toBeNull()
    expect(screen.queryByText('Running chat')).toBeNull()
    expect(screen.getByText('显示 1 / 3 条')).toBeDefined()

    await click(byRole('button', '全部 3'))
    fireEvent.change(byRole('searchbox', '筛选会话'), { target: { value: 'missing-xyz' } })
    expect(screen.getByText('没有匹配的会话。')).toBeDefined()
    await click(byRole('button', '清除筛选'))
    expect(screen.getByText('Running chat')).toBeDefined()
  })

  it('classifies deletable rows as blocked when canDelete is false and references the current button label after cwd change', async () => {
    await mountPanel({
      sessionCaps: caps({ canDelete: false }),
      sessionList: () => page([row('s-a', { deletable: true })], { canDelete: false }),
    })
    await openSessionsTab()
    fireEvent.change(textbox('工作目录'), { target: { value: '/draft' } })
    expect(screen.getByText(/点击「列出会话」/)).toBeDefined()
    await click(byRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Title s-a')).toBeDefined())
    expect(queryByRole('button', /可清理/)).toBeNull()
    expect(byRole('button', '占用中 1')).toBeDefined()
  })

  it('greyed-out deletes with a hover reason when the list says canDelete is false', async () => {
    const fixture = await mountPanel({
      sessionCaps: caps({ canDelete: false }),
      sessionList: () => page([row('s-a')], { canDelete: false }),
    })
    await openSessionsTab()
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Title s-a')).toBeDefined())
    const button = byRole('button', '删除') as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.title).toContain('该 Agent 未声明 session/delete 能力')
    fireEvent.click(button)
    expect(payloads(fixture, 'agent/session-delete')).toEqual([])
  })

  it('hosts the list action inside the card that names it, and only in the toolbar once a page is on screen', async () => {
    await mountPanel({
      sessionCaps: caps(),
      sessionList: () => page([row('s-a')]),
    })
    await openSessionsTab()
    const button = await findByRole('button', '列出会话')
    const prompt = screen.getByText(/点击「列出会话」读取会话/).closest('.dwa-ns-empty')!
    // The live region is the changing prompt line, not the card: a screen reader
    // must not re-read the button and the disclaimer on every state flip.
    expect(prompt.getAttribute('role')).toBeNull()
    expect(prompt.querySelector('[role="status"]')?.textContent).toContain('点击「列出会话」读取会话')
    expect(prompt.contains(button)).toBe(true)
    expect(toolbarOf().contains(button)).toBe(false)

    await click(button)
    await waitFor(() => expect(screen.getByText('Title s-a')).toBeDefined())
    expect(toolbarOf().contains(byRole('button', '刷新'))).toBe(true)

    // A scope edit invalidates the shown page, so the button moves into that card too.
    fireEvent.change(textbox('工作目录'), { target: { value: '/alt' } })
    const scopeCard = screen.getByText(/工作目录已更改/).closest('.dwa-ns-empty')!
    const refresh = byRole('button', '刷新')
    expect(scopeCard.contains(refresh)).toBe(true)
    expect(toolbarOf().contains(refresh)).toBe(false)
  })

  it('keeps the retry in the toolbar with no prompt card when the first list fails', async () => {
    await mountPanel({
      sessionCaps: caps(),
      sessionList: () => ({ error: { code: 'session_list_failed', message: 'list exploded' } }),
    })
    await openSessionsTab()
    await click(await findByRole('button', '列出会话'))
    expect((await screen.findByRole('alert')).textContent).toContain('list exploded')
    expect(screen.queryByText(/点击「列出会话」/)).toBeNull()
    const retry = byRole('button', '列出会话')
    expect(toolbarOf().contains(retry)).toBe(true)
    expect(retry.classList.contains('dwa-btn-primary')).toBe(true)
  })

  it('hosts the in-flight first list in that same card without duplicating the loading copy', async () => {
    let resolveList!: (value: AgentSessionListResult) => void
    const gate = new Promise<AgentSessionListResult>(resolve => { resolveList = resolve })
    await mountPanel({ sessionCaps: caps(), sessionList: () => gate })
    await openSessionsTab()
    const button = await findByRole('button', '列出会话')
    await click(button)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(button.disabled).toBe(true)
    // One card, one loading line: the prompt rewrote itself instead of adding a second status.
    expect(button.closest('.dwa-ns-empty')).toBe(screen.getByText('正在读取会话…').closest('.dwa-ns-empty'))
    expect(screen.queryByText(/点击「列出会话」/)).toBeNull()
    expect(screen.queryByText('为避免自动启动智能体进程，这里仅在你点击后读取当前目录的会话记录。')).toBeNull()
    await act(async () => { resolveList(page([row('s-a')])) })
    await waitFor(() => expect(screen.getByText('Title s-a')).toBeDefined())
    expect(toolbarOf().contains(byRole('button', '刷新'))).toBe(true)
  })

  it('moves the button into the card when the all-directories toggle invalidates the page', async () => {
    await mountPanel({
      sessionCaps: caps({ supportsAllDirectories: true }),
      sessionList: () => page([row('s-a')]),
    })
    await openSessionsTab()
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Title s-a')).toBeDefined())
    await click(byRole('button', '全部目录'))
    const scopeCard = screen.getByText(/已切换为全部目录/).closest('.dwa-ns-empty')!
    expect(scopeCard.contains(byRole('button', '刷新'))).toBe(true)
    expect(toolbarOf().contains(byRole('button', '刷新'))).toBe(false)
  })

  it('clears the shown page when cwd changes and lists the new cwd on the next click', async () => {
    const fixture = await mountPanel({
      sessionCaps: caps(),
      sessionList: payload => page([row(payload.cwd === '/alt' ? 's-alt' : 's-work', { cwd: payload.cwd ?? '/work' })], { cwd: payload.cwd ?? '/work' }),
    })
    await openSessionsTab()
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Title s-work')).toBeDefined())
    fireEvent.change(textbox('工作目录'), { target: { value: '/alt' } })
    expect(screen.queryByText('Title s-work')).toBeNull()
    await click(byRole('button', '刷新'))
    await waitFor(() => expect(payloads(fixture, 'agent/session-list').at(-1)).toEqual({ agentId: 'pi', cwd: '/alt' }))
    expect(await screen.findByText('Title s-alt')).toBeDefined()
  })

  it('pages with the stored cursor and appends rows', async () => {
    let resolvePage2!: (value: AgentSessionListResult) => void
    const page2Gate = new Promise<AgentSessionListResult>(resolve => { resolvePage2 = resolve })
    const fixture = await mountPanel({
      sessionCaps: caps(),
      sessionList: payload => payload.cursor === '2'
        ? page2Gate
        : page([row('s-a')], { cwd: payload.cwd ?? '/work', nextCursor: '2' }),
    })
    await openSessionsTab()
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Title s-a')).toBeDefined())
    expect(screen.getByText('已加载 1 条会话（还有更多）')).toBeDefined()
    await click(byRole('button', '加载更多'))
    const loadingBtn = byRole('button', '正在加载…') as HTMLButtonElement
    expect(loadingBtn.disabled).toBe(true)
    expect(loadingBtn.getAttribute('aria-busy')).toBe('true')
    await act(async () => { resolvePage2(page([row('s-b')], { cwd: '/work' })) })
    await waitFor(() => expect(payloads(fixture, 'agent/session-list').at(-1)).toEqual({ agentId: 'pi', cwd: '/work', cursor: '2' }))
    expect(await screen.findByText('Title s-b')).toBeDefined()
    expect(screen.getByText('Title s-a')).toBeDefined()
    expect(screen.getByText('已加载 1 条新会话，已全部显示')).toBeDefined()
    expect(queryByRole('button', '加载更多')).toBeNull()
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
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Row A')).toBeDefined())
    const rowA = screen.getByText('Row A').closest('li')!

    await click(byRole('button', '删除', rowA))
    expect(within(rowA).getByText(/不会删除 DSH 对话/)).toBeDefined()
    expect(within(rowA).getByText(/同时清理已失效的本地残留记录/)).toBeDefined()
    await click(byRole('button', '取消', rowA))
    expect(queryByRole('button', '确认删除', rowA)).toBeNull()
    expect(payloads(fixture, 'agent/session-delete')).toEqual([])

    await click(byRole('button', '删除', rowA))
    expect(byRole('button', '确认删除', rowA)).toBeDefined()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(queryByRole('button', '确认删除', rowA)).toBeNull())

    await click(byRole('button', '删除', rowA))
    await click(byRole('button', '确认删除', rowA))
    await waitFor(() => expect(payloads(fixture, 'agent/session-delete')).toEqual([{ agentId: 'pi', sessionId: 's-a' }]))
    await waitFor(() => expect(screen.queryByText('Row A')).toBeNull())
    expect(screen.getByText('Row B')).toBeDefined()
    expect(screen.getByText(/残留/)).toBeDefined()
  })

  it('offers unlink & delete for archived-referenced rows and sends allowArchived: true', async () => {
    const fixture = await mountPanel({
      sessionCaps: caps(),
      sessionList: () => page([
        row('s-arch', {
          title: 'Archived one',
          deletable: false,
          deleteBlockReason: 'owner_archived',
          owner: { kind: 'chat', state: 'parked', hostSession: 'archived' },
        }),
      ]),
      sessionDelete: () => ({ deleted: true, cleanedOrphan: false, unlinkedArchived: true }),
    })
    await openSessionsTab()
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Archived one')).toBeDefined())
    const archRow = screen.getByText('Archived one').closest('li')!
    expect(within(archRow).getByText('已被已归档对话引用')).toBeDefined()

    const unlinkBtn = byRole('button', '解绑并删除', archRow) as HTMLButtonElement
    expect(unlinkBtn.disabled).toBe(false)
    await click(unlinkBtn)
    expect(within(archRow).getByText(/取消归档后再发消息会开启新的 Agent 会话/)).toBeDefined()
    expect(queryByRole('button', '同时删除 DSH 已归档对话', archRow)).toBeNull()
    await click(byRole('button', '确认解绑并删除', archRow))
    await waitFor(() => expect(payloads(fixture, 'agent/session-delete')).toEqual([
      { agentId: 'pi', sessionId: 's-arch', allowArchived: true },
    ]))
    await waitFor(() => expect(screen.queryByText('Archived one')).toBeNull())
    expect(screen.getByText(/解除与已归档对话的绑定/)).toBeDefined()
  })

  it('offers also deleting the archived DSH conversations when the host supports it', async () => {
    const fixture = await mountPanel({
      sessionCaps: caps({ canDeleteArchivedDsh: true }),
      sessionList: () => page([
        row('s-arch', {
          title: 'Archived one',
          deletable: false,
          deleteBlockReason: 'owner_archived',
          owner: { kind: 'chat', state: 'parked', hostSession: 'archived' },
        }),
      ]),
      sessionDelete: () => ({ deleted: true, cleanedOrphan: false, unlinkedArchived: true, deletedArchivedDsh: ['dsh-1'] }),
    })
    await openSessionsTab()
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Archived one')).toBeDefined())
    const archRow = screen.getByText('Archived one').closest('li')!
    await click(byRole('button', '解绑并删除', archRow))
    expect(byRole('button', '确认解绑并删除', archRow)).toBeDefined()
    expect(within(archRow).getByText(/永久删除其聊天记录/)).toBeDefined()
    await click(byRole('button', '同时删除 DSH 已归档对话', archRow))
    await waitFor(() => expect(payloads(fixture, 'agent/session-delete')).toEqual([
      { agentId: 'pi', sessionId: 's-arch', allowArchived: true, deleteArchivedDsh: true },
    ]))
    await waitFor(() => expect(screen.queryByText('Archived one')).toBeNull())
    expect(screen.getByText(/已删除 1 个已归档 DSH 对话/)).toBeDefined()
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
    const button = await findByRole('button', '列出会话')
    await click(button)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByText('正在读取会话…')).toBeDefined()
    await act(async () => { resolveList(page([])) })
    expect(await screen.findByText('该工作目录下没有原生会话。')).toBeDefined()

    mode = 'error'
    await click(byRole('button', '刷新'))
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
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Row A')).toBeDefined())
    const rowA = screen.getByText('Row A').closest('li')!
    await click(byRole('button', '删除', rowA))
    await click(byRole('button', '确认删除', rowA))
    const confirm = byRole('button', '确认删除', rowA)
    expect(confirm.getAttribute('aria-busy')).toBe('true')
    expect((byRole('button', '取消', rowA) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(byRole('button', '确认删除', rowA)).toBeDefined()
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
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Row A')).toBeDefined())
    const rowA = screen.getByText('Row A').closest('li')!
    await click(byRole('button', '删除', rowA))
    await click(byRole('button', '确认删除', rowA))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('still in use'))
    const alert = screen.getByRole('alert')
    expect(alert.className).toContain('is-danger')
    expect(alert.parentElement?.className).toBe('dwa-ns-feedback-stack')
    expect(queryByRole('button', '关闭提示')).toBeNull()
    expect(screen.getByText('Row A')).toBeDefined()
    expect(byRole('button', '确认删除', rowA)).toBeDefined()
  })

  it('clears the previous delete error when the list is refreshed', async () => {
    let fail = true
    const fixture = await mountPanel({
      sessionCaps: caps(),
      sessionList: () => page([row('s-a', { title: 'Row A' })]),
      sessionDelete: () => fail ? { error: { code: 'session_in_use', message: 'still in use' } } : { deleted: true, cleanedOrphan: false },
    })
    await openSessionsTab()
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Row A')).toBeDefined())
    await click(byRole('button', '删除', screen.getByText('Row A').closest('li')!))
    await click(byRole('button', '确认删除', screen.getByText('Row A').closest('li')!))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('still in use'))
    fail = false
    await click(byRole('button', '刷新'))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(payloads(fixture, 'agent/session-list').length).toBeGreaterThan(1)
  })

  it('lists codebuddy disk fallback directly (列出会话 even when known is false) and explains disk delete in confirm bar', async () => {
    const fixture = await mountPanel({
      sessionCaps: caps({ known: false, canList: true, canDelete: true, listSource: 'disk', deleteSource: 'disk' }),
      sessionList: () => page([row('s-disk', { owner: { kind: 'chat', state: 'parked', hostSession: 'absent' } })], {
        listSource: 'disk',
        deleteSource: 'disk',
      }),
    })
    await openSessionsTab()
    expect(screen.queryByText('该 Agent 未声明 session/list 能力。')).toBeNull()
    const listBtn = await findByRole('button', '列出会话')
    await click(listBtn)
    await waitFor(() => expect(screen.getByText('Title s-disk')).toBeDefined())
    const rowEl = screen.getByText('Title s-disk').closest('li')!
    const deleteBtn = byRole('button', '删除', rowEl) as HTMLButtonElement
    expect(deleteBtn.disabled).toBe(false)
    await click(deleteBtn)
    expect(within(rowEl).getByText(/直接从磁盘删除该会话的本地文件/)).toBeDefined()
    expect(within(rowEl).getByText(/同时清理已失效的本地残留记录/)).toBeDefined()
    await click(byRole('button', '确认删除', rowEl))
    await waitFor(() => expect(payloads(fixture, 'agent/session-delete')).toEqual([{ agentId: 'pi', sessionId: 's-disk' }]))
    expect(await screen.findByText('已从磁盘删除会话「Title s-disk」')).toBeDefined()
  })

  it('shows a dismissible success notice for plain deletes and refreshes', async () => {
    await mountPanel({
      sessionCaps: caps(),
      sessionList: () => page([row('s-a', { title: 'Row A' }), row('s-b', { title: 'Row B' })]),
      sessionDelete: () => ({ deleted: true, cleanedOrphan: false }),
    })
    await openSessionsTab()
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Row A')).toBeDefined())
    expect(screen.getByText('已加载 2 条会话')).toBeDefined()

    const rowA = screen.getByText('Row A').closest('li')!
    await click(byRole('button', '删除', rowA))
    await click(byRole('button', '确认删除', rowA))
    expect(await screen.findByText('已从 Agent 会话列表移除「Row A」')).toBeDefined()
    await click(byRole('button', '关闭提示'))
    expect(screen.queryByText('已从 Agent 会话列表移除「Row A」')).toBeNull()
    expect(document.activeElement).toBe(byRole('button', '刷新'))
    expect(screen.getByText('Row B')).toBeDefined()

    await click(byRole('button', '刷新'))
    expect(await screen.findByText('已刷新，共 2 条会话')).toBeDefined()
  })

  it('renders cleanup errors beside the notice and dismisses only the notice', async () => {
    await mountPanel({
      sessionCaps: caps(),
      sessionList: () => page([row('s-a', { title: 'Row A' })]),
      sessionDelete: () => ({ deleted: true, cleanedOrphan: false, archivedDshCleanupError: 'archive cleanup failed' }),
    })
    await openSessionsTab()
    await click(await findByRole('button', '列出会话'))
    const rowA = await screen.findByText('Row A')
    await click(byRole('button', '删除', rowA.closest('li')!))
    await click(byRole('button', '确认删除', rowA.closest('li')!))
    expect(await screen.findByText('已从 Agent 会话列表移除「Row A」')).toBeDefined()
    expect(screen.getByRole('alert').textContent).toContain('archive cleanup failed')
    expect(screen.getByRole('alert').parentElement?.className).toBe('dwa-ns-feedback-stack')
    await click(byRole('button', '关闭提示'))
    expect(screen.queryByText('已从 Agent 会话列表移除「Row A」')).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('archive cleanup failed')
  })

  it('hides the sticky feedback stack when the cwd draft changes', async () => {
    await mountPanel({
      sessionCaps: caps(),
      sessionList: () => page([row('s-a', { title: 'Row A' })]),
    })
    await openSessionsTab()
    await click(await findByRole('button', '列出会话'))
    expect(await screen.findByText('已加载 1 条会话')).toBeDefined()
    expect(document.querySelector('.dwa-ns-feedback-stack')).not.toBeNull()
    fireEvent.change(textbox('工作目录'), { target: { value: '/alt' } })
    expect(document.querySelector('.dwa-ns-feedback-stack')).toBeNull()
  })

  it('explains agy official CLI delete in confirm bar when deleteSource is cli', async () => {
    await mountPanel({
      sessionCaps: caps({ canDelete: true, listSource: 'acp', deleteSource: 'cli' }),
      sessionList: () => page([row('s-agy')], { canDelete: true, deleteSource: 'cli', listSource: 'acp' }),
    })
    await openSessionsTab()
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Title s-agy')).toBeDefined())
    const rowEl = screen.getByText('Title s-agy').closest('li')!
    await click(byRole('button', '删除', rowEl))
    expect(within(rowEl).getByText(/通过 agy 官方命令删除本地会话及其子代理会话/)).toBeDefined()
    expect(within(rowEl).queryByText(/范围由 Agent 决定/)).toBeNull()
  })

  it('lands directly on Native sessions when opened via initialPage and on rerender', async () => {
    const fixture = createPanelFixture({ sessionCaps: caps() })
    await fixture.ready
    const { rerender } = render(createElement(AcpSettingsSection, { acp: fixture.store, initialPage: 'agents' }))
    expect(payloads(fixture, 'agent/session-caps')).toEqual([])

    rerender(createElement(AcpSettingsSection, { acp: fixture.store, initialPage: 'sessions' }))
    await waitFor(() => expect(payloads(fixture, 'agent/session-caps')).toEqual([{ agentId: 'pi' }]))
    expect(byRole('button', '会话管理').getAttribute('aria-pressed')).toBe('true')
    expect(byRole('region', 'pi 原生会话')).toBeDefined()
  })
})
