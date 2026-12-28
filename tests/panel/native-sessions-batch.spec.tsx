// @vitest-environment jsdom
/**
 * Panel + store interaction tests for Session management batch workflows:
 * - multi-select checkboxes, Shift range selection, quick bucket selection, and batch delete with partial failure retry,
 * - stop-remaining during multi-chunk batch delete & fallback to single delete on older hosts,
 * - sort selector, age filter, Enter-to-list, all-directories toggle, and Load All pagination,
 * - linked DSH conversation jump button (`openSession`) and inline Archive DSH action,
 * - disk size & preview snippet rendering.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionCapsResult, AgentSessionDeleteBatchResult, AgentSessionListResult, NativeSessionItemView } from '../../src/protocol.ts'
import { byRole, category, click, findByRole, mountPanel, payloads, queryByRole, textbox } from './harness.ts'

afterEach(cleanup)

const caps = (over: Partial<AgentSessionCapsResult> = {}): AgentSessionCapsResult => ({
  agentId: 'pi',
  known: true,
  canList: true,
  canDelete: true,
  canArchiveDsh: true,
  canDeleteArchivedDsh: true,
  supportsAllDirectories: true,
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
  canArchiveDsh: true,
  canDeleteArchivedDsh: true,
  supportsAllDirectories: true,
  ...over,
})

describe('NativeSessionsPage batch & triage enhancements', () => {
  it('supports multi-select, Shift-range selection, quick bucket picks, and batch delete with partial failure retained', async () => {
    const fixture = await mountPanel({
      sessionCaps: caps(),
      sessionList: () => page([
        row('s-1', { title: 'One', updatedAt: '2026-06-03T00:00:00Z', sizeBytes: 2048 }),
        row('s-2', { title: 'Two', updatedAt: '2026-06-02T00:00:00Z', sizeBytes: 4096 }),
        row('s-arch', {
          title: 'Arch Three',
          updatedAt: '2026-06-01T00:00:00Z',
          sizeBytes: 1024,
          deletable: false,
          deleteBlockReason: 'owner_archived',
          owner: { kind: 'chat', state: 'parked', hostSession: 'archived' },
        }),
        row('s-live', {
          title: 'Busy Four',
          updatedAt: '2026-05-30T00:00:00Z',
          deletable: false,
          deleteBlockReason: 'session_in_use',
          owner: { kind: 'chat', state: 'live' },
        }),
      ]),
      sessionDeleteBatch: payload => ({
        deleted: payload.sessionIds.filter(id => id !== 's-2'),
        failed: payload.sessionIds.includes('s-2')
          ? [{ sessionId: 's-2', code: 'session_delete_failed', message: 'disk locked' }]
          : [],
        cleanedOrphans: 0,
        unlinkedArchived: payload.sessionIds.includes('s-arch') ? 1 : 0,
        deletedArchivedDshCount: payload.deleteArchivedDsh === true ? 1 : 0,
      }),
    })
    await category('会话管理')
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('One')).toBeDefined())

    // Busy row checkbox is disabled.
    const liveCheck = byRole('checkbox', '选择会话 Busy Four') as HTMLInputElement
    expect(liveCheck.disabled).toBe(true)

    // Shift-click from One to Arch Three selects One, Two, Arch Three.
    const checkOne = byRole('checkbox', '选择会话 One')
    const checkArch = byRole('checkbox', '选择会话 Arch Three')
    await click(checkOne)
    await act(async () => { fireEvent.click(checkArch, { shiftKey: true }) })
    expect(byRole('button', '批量删除 (3)')).toBeDefined()

    await click(byRole('button', '批量删除 (3)'))
    expect(byRole('button', '确认删除 3 条（仅解绑已归档）')).toBeDefined()
    await click(byRole('button', '确认删除并同时删除 DSH 已归档对话'))

    await waitFor(() => expect(payloads(fixture, 'agent/session-delete-batch')).toEqual([
      { agentId: 'pi', sessionIds: ['s-1', 's-2', 's-arch'], allowArchived: true, deleteArchivedDsh: true },
    ]))
    // s-1 and s-arch removed; s-2 stayed and remained checked for immediate retry.
    await waitFor(() => expect(screen.queryByText('One')).toBeNull())
    expect(screen.queryByText('Arch Three')).toBeNull()
    expect(screen.getByText('Two')).toBeDefined()
    expect((byRole('checkbox', '选择会话 Two') as HTMLInputElement).checked).toBe(true)
    expect(screen.getByRole('alert').textContent).toContain('disk locked')
    expect(screen.getByText(/已批量移除 2 条会话/)).toBeDefined()
  })

  it('falls back to sequential single delete when the host lacks agent/session-delete-batch', async () => {
    const fixture = await mountPanel({
      sessionCaps: caps(),
      sessionList: () => page([row('s-a', { title: 'Row A' }), row('s-b', { title: 'Row B' })]),
      sessionDeleteBatch: null,
      sessionDelete: () => ({ deleted: true, cleanedOrphan: false }),
    })
    await category('会话管理')
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Row A')).toBeDefined())
    await click(byRole('button', '选中可清理 (2)'))
    await click(byRole('button', '批量删除 (2)'))
    await click(byRole('button', '确认删除 2 条'))
    await waitFor(() => expect(payloads(fixture, 'agent/session-delete')).toEqual([
      { agentId: 'pi', sessionId: 's-a' },
      { agentId: 'pi', sessionId: 's-b' },
    ]))
    await waitFor(() => expect(screen.queryByText('Row A')).toBeNull())
    expect(screen.queryByText('Row B')).toBeNull()
  })

  it('supports stopping remaining chunks mid-batch delete', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `s-${String(i + 1).padStart(2, '0')}`)
    let resolveFirstChunk!: (value: AgentSessionDeleteBatchResult) => void
    const firstChunkGate = new Promise<AgentSessionDeleteBatchResult>(resolve => { resolveFirstChunk = resolve })
    const fixture = await mountPanel({
      sessionCaps: caps(),
      sessionList: () => page(ids.map(id => row(id, { title: `Row ${id}` }))),
      sessionDeleteBatch: () => firstChunkGate,
    })
    await category('会话管理')
    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Row s-01')).toBeDefined())
    await click(byRole('button', '选中可清理 (12)'))
    await click(byRole('button', '批量删除 (12)'))
    await click(byRole('button', '确认删除 12 条'))

    // Stop while the first chunk of 10 is in flight so the second chunk (2 items) is skipped.
    await click(await findByRole('button', '停止剩余'))
    await act(async () => {
      resolveFirstChunk({
        deleted: ids.slice(0, 10),
        failed: [],
        cleanedOrphans: 0,
        unlinkedArchived: 0,
        deletedArchivedDshCount: 0,
      })
    })
    await waitFor(() => expect(screen.getByText(/已停止剩余删除/)).toBeDefined())
    expect(payloads(fixture, 'agent/session-delete-batch')).toHaveLength(1)
    // Remaining 2 rows stay visible and stay selected.
    expect(screen.getByText('Row s-11')).toBeDefined()
    expect(screen.getByText('Row s-12')).toBeDefined()
    expect((byRole('checkbox', '选择会话 Row s-11') as HTMLInputElement).checked).toBe(true)
  })

  it('supports Enter-to-list, all-directories toggle, Load All, sorting, linked DSH jump, archive action, and preview/size', async () => {
    const opened: string[] = []
    const fixture = await mountPanel({
      sessionCaps: caps(),
      sessionList: payload => {
        if (payload.cursor === 'p2') {
          return page([
            row('s-p2', { title: 'AAA Second Page', cwd: '/proj-2', updatedAt: '2026-01-01T00:00:00Z', sizeBytes: 10_240, preview: 'First message preview' }),
          ], { cwd: payload.allDirectories ? '' : (payload.cwd ?? '/work'), allDirectories: payload.allDirectories })
        }
        return page([
          row('s-present', {
            title: 'ZZZ Present',
            cwd: '/proj-1',
            updatedAt: '2026-06-01T00:00:00Z',
            sizeBytes: 2048,
            deletable: false,
            deleteBlockReason: 'owner_present',
            owner: {
              kind: 'chat',
              state: 'parked',
              hostSession: 'present',
              linkedDshSessions: [{ dshSessionId: 'dsh-jump', title: 'Checkout Bug', state: 'present' }],
            },
          }),
        ], { cwd: payload.allDirectories ? '' : (payload.cwd ?? '/work'), allDirectories: payload.allDirectories, nextCursor: 'p2' })
      },
      sessionArchiveDsh: () => ({ archived: ['dsh-jump'], alreadyArchived: [] }),
    }, { openSession: id => { opened.push(id) } })

    await category('会话管理')
    await waitFor(() => expect(payloads(fixture, 'agent/session-caps')).toHaveLength(1))

    // Pressing Enter inside cwd input triggers list directly.
    fireEvent.keyDown(textbox('工作目录'), { key: 'Enter' })
    await waitFor(() => expect(screen.getByText('ZZZ Present')).toBeDefined())

    // Load All pages through cursor p2 automatically.
    await click(byRole('button', '加载全部'))
    await waitFor(() => expect(screen.getByText('AAA Second Page')).toBeDefined())
    expect(screen.getByText('First message preview')).toBeDefined()
    expect(screen.getByText('10 KB')).toBeDefined()

    // Sort by title moves AAA Second Page before ZZZ Present.
    fireEvent.change(byRole('combobox', '排序方式'), { target: { value: 'title' } })
    const titles = Array.from(document.querySelectorAll('.dwa-native-session-title')).map(el => el.textContent)
    expect(titles).toEqual(['AAA Second Page', 'ZZZ Present'])

    // Linked DSH jump button opens the conversation directly.
    const presentRow = screen.getByText('ZZZ Present').closest('li')!
    await click(byRole('button', '对话：Checkout Bug', presentRow))
    expect(opened).toEqual(['dsh-jump'])

    // Archiving linked DSH transitions the row to unlink & delete without a full reload.
    await click(byRole('button', '归档对话', presentRow))
    await waitFor(() => expect(payloads(fixture, 'agent/session-archive-dsh')).toEqual([
      { agentId: 'pi', sessionId: 's-present' },
    ]))
    await waitFor(() => expect(byRole('button', '解绑并删除', presentRow)).toBeDefined())

    // Toggle All directories and list.
    await click(byRole('button', '全部目录'))
    await click(byRole('button', '刷新'))
    await waitFor(() => expect(payloads(fixture, 'agent/session-list').at(-1)).toEqual({ agentId: 'pi', allDirectories: true }))
  })

  it('hides All directories on older hosts, guards archive transitions on unknown/empty answers, retains skipped chunks on request error, and stops loadAll on repeated cursor', async () => {
    let cursorCalls = 0
    const ids = Array.from({ length: 12 }, (_, i) => `k-${String(i + 1).padStart(2, '0')}`)
    const fixture = await mountPanel({
      sessionCaps: caps({ listSource: 'disk', supportsAllDirectories: undefined }),
      sessionList: payload => {
        if (payload.cursor === 'loop') cursorCalls += 1
        return page([
          ...ids.map(id => row(id, { title: `Item ${id}` })),
          row('s-mixed', {
            title: 'Mixed Unknown',
            deletable: false,
            deleteBlockReason: 'owner_present',
            owner: {
              kind: 'chat',
              state: 'parked',
              hostSession: 'present',
              linkedDshSessions: [
                { dshSessionId: 'dsh-p', title: 'Present Chat', state: 'present' },
                { dshSessionId: 'dsh-u', title: 'Unknown Chat', state: 'unknown' },
              ],
            },
          }),
        ], { listSource: 'disk', supportsAllDirectories: undefined, nextCursor: 'loop' })
      },
      sessionDeleteBatch: () => ({ error: { code: 'agent_unreachable', message: 'connection dropped' } }),
      sessionArchiveDsh: () => ({ archived: ['dsh-p'], alreadyArchived: [] }),
    })

    await category('会话管理')
    await waitFor(() => expect(payloads(fixture, 'agent/session-caps')).toHaveLength(1))
    // Older host without supportsAllDirectories never renders the All directories button.
    expect(queryByRole('button', '全部目录')).toBeNull()

    await click(await findByRole('button', '列出会话'))
    await waitFor(() => expect(screen.getByText('Mixed Unknown')).toBeDefined())

    // Load All breaks on repeated identical cursor after 1 repeat instead of looping 20 times.
    await click(byRole('button', '加载全部'))
    await waitFor(() => expect(queryByRole('button', '停止加载')).toBeNull())
    expect(cursorCalls).toBe(1)

    // Archiving present ref when an unknown ref remains must NOT flip the row to unlink & delete.
    const mixedRow = screen.getByText('Mixed Unknown').closest('li')!
    await click(byRole('button', '归档对话', mixedRow))
    await waitFor(() => expect(payloads(fixture, 'agent/session-archive-dsh')).toHaveLength(1))
    expect(queryByRole('button', '解绑并删除', mixedRow)).toBeNull()

    // Escape closes the batch confirm bar without triggering RPC.
    await click(byRole('button', '选中可清理 (12)'))
    await click(byRole('button', '批量删除 (12)'))
    expect(byRole('button', '确认删除 12 条')).toBeDefined()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(queryByRole('button', '确认删除 12 条')).toBeNull())

    // Request-level error on chunk 1 keeps both failed (10) and skipped (2) items checked and reports skipped count.
    await click(byRole('button', '批量删除 (12)'))
    await click(byRole('button', '确认删除 12 条'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('其余 2 条未执行'))
    expect((byRole('checkbox', '选择会话 Item k-11') as HTMLInputElement).checked).toBe(true)
    expect((byRole('checkbox', '选择会话 Item k-12') as HTMLInputElement).checked).toBe(true)
  })
})
