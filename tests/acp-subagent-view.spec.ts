/**
 * NTR view subagent section and header subagent panel pure helpers.
 */

import { describe, expect, it } from 'vitest'
import { formatSubagentDuration, subagentElapsedMs, subagentLastActivityLabel, subagentRowsFor, subagentRunningCount, subagentSectionCopy, subagentStatusLabel, subagentStatusTone, subagentTitle, subagentTriggerLabel } from '../src/client/acp-view.tsx'
import { placeSubagentMenu, readSubagentCatalogProjection, subagentPanelRows } from '../src/client/subagent-panel.tsx'
import type { SubagentRecord, SubagentStatus } from '../src/protocol.ts'

/**
 * The NTR view's read-only subagent section (Task 2 of the subagent panel).
 *
 * The section's whole value is honesty: the six lifecycle states must read
 * distinctly, an elapsed time must freeze once a row is terminal, and an empty
 * list must not claim "no subagents" for a conversation no ACP session has
 * ever served. All of that is pure logic, tested here because this bundle has
 * no DOM test.
 */
describe('the NTR view subagent section', () => {
  /** Read the English side, so the assertions name what a user would read. */
  const en = (_zh: string, text: string): string => text
  /** Read the Chinese side for wording-distinctness checks. */
  const zh = (text: string): string => text
  const record = (patch: Partial<SubagentRecord> = {}): SubagentRecord => ({
    childId: 'acp:a',
    dshSessionId: 'chat-1',
    toolCallId: 'a',
    label: 'worker',
    status: 'completed',
    startedAt: 0,
    lastActivityAt: 0,
    counts: { updates: 0, toolCalls: 0, textChars: 0 },
    ...patch,
  })

  it('gives all six lifecycle states distinct wording and a badge tone', () => {
    const statuses: SubagentStatus[] = ['pending', 'running', 'completed', 'failed', 'cancelled', 'unknown']
    const labels = statuses.map(status => subagentStatusLabel(status, en))
    // Six states, six strings — `pending` must not read like `unknown`.
    expect(new Set(labels).size).toBe(6)
    expect(labels).toEqual(['pending', 'running', 'completed', 'failed', 'cancelled', 'state unknown'])
    expect(statuses.map(status => subagentStatusTone(status)))
      .toEqual(['idle', 'busy', 'done', 'fail', 'warn', 'idle'])
    // The Chinese side is six distinct strings too, not a stale shorter set.
    expect(new Set(statuses.map(status => subagentStatusLabel(status, zh))).size).toBe(6)
  })

  it('formats seconds, minutes and hours compactly', () => {
    expect(formatSubagentDuration(0)).toBe('0s')
    expect(formatSubagentDuration(5_000)).toBe('5s')
    expect(formatSubagentDuration(59_900)).toBe('59s')
    expect(formatSubagentDuration(60_000)).toBe('1m 00s')
    expect(formatSubagentDuration(65_000)).toBe('1m 05s')
    expect(formatSubagentDuration(3_600_000)).toBe('1h 00m')
    expect(formatSubagentDuration(2 * 3_600_000 + 3 * 60_000)).toBe('2h 03m')
    // Clock skew must not print a negative duration.
    expect(formatSubagentDuration(-1)).toBe('0s')
  })

  it('counts a running row against now and freezes a terminal row at endedAt', () => {
    // A running row advances with the clock: dispatch at t=1s, now t=66s.
    expect(subagentElapsedMs({ startedAt: 1_000, status: 'running' }, 66_000)).toBe(65_000)
    // A stale end stamp on an active row is ignored — the row is still moving.
    expect(subagentElapsedMs({ startedAt: 1_000, endedAt: 2_000, status: 'running' }, 66_000)).toBe(65_000)
    // A terminal row froze at its end stamp; a later render must not grow it.
    expect(subagentElapsedMs({ startedAt: 1_000, endedAt: 4_000, status: 'completed' }, 99_000)).toBe(3_000)
  })

  it('sorts newest dispatch first and de-duplicates by child id', () => {
    const rows = subagentRowsFor([
      record({ childId: 'acp:old', startedAt: 1_000, lastActivityAt: 2_000 }),
      record({ childId: 'acp:new', startedAt: 9_000, lastActivityAt: 9_500 }),
      record({ childId: 'acp:mid', startedAt: 5_000, lastActivityAt: 6_000 }),
      // The duplicate carrying the terminal state (and fresher activity) wins
      // over the older copy of the same worker.
      record({ childId: 'acp:old', startedAt: 1_000, lastActivityAt: 7_000, status: 'failed' }),
      // Another conversation's records never leak in.
      record({ childId: 'acp:elsewhere', dshSessionId: 'chat-2', startedAt: 99_000 }),
    ], 'chat-1')
    expect(rows.map(row => row.childId)).toEqual(['acp:new', 'acp:mid', 'acp:old'])
    expect(rows[2]?.status).toBe('failed')
  })

  it('counts only running rows for the header, never a pending row', () => {
    // The row badge of a pending row says "pending" (等待开始); counting it as
    // "running" in the header would make the two lines disagree. Its elapsed
    // clock still ticks — that is the strip's separate `ticking` gate.
    expect(subagentRunningCount([
      record({ status: 'pending' }),
      record({ status: 'running' }),
      record({ status: 'completed' }),
      record({ status: 'unknown' }),
    ])).toBe(1)
    expect(subagentRunningCount([])).toBe(0)
  })

  it('names a row by type · label, falling back to label then child id', () => {
    expect(subagentTitle({ type: 'explore', label: '扫描目录', childId: 'acp:x' })).toBe('explore · 扫描目录')
    expect(subagentTitle({ label: '扫描目录', childId: 'acp:x' })).toBe('扫描目录')
    expect(subagentTitle({ label: '', childId: 'acp:x' })).toBe('acp:x')
    expect(subagentTitle({ type: '', label: 'x', childId: 'acp:x' })).toBe('x')
  })

  it('does not claim "no subagents" before any ACP session has served the chat', () => {
    // Never served: the agent's subagent history is unknown, not empty.
    const unseen = subagentSectionCopy({ total: 0, known: 0, served: false }, en)
    expect(unseen).toBeDefined()
    expect(unseen?.title).toBe('No ACP session record — subagent history unknown')
    expect(unseen?.body).toMatch(/cannot be told yet/)
    // Served but no records: the honest "nothing reported" line — it claims
    // only the observation (no reports), never that the agent has no
    // subagents, and reads differently from the never-served branch.
    const served = subagentSectionCopy({ total: 0, known: 0, served: true }, en)
    expect(served?.title).toBe('This agent has not reported subagents')
    expect(served?.title).not.toBe(unseen?.title)
    // And in Chinese the two branches stay distinct as well.
    expect(subagentSectionCopy({ total: 0, known: 0, served: false }, zh).title)
      .not.toBe(subagentSectionCopy({ total: 0, known: 0, served: true }, zh).title)
    expect(subagentSectionCopy({ total: 0, known: 0, served: true }, zh).title).toBe('该 agent 未上报子智能体')
  })

  it('labels an all-unknown history as state unknown and stays quiet otherwise', () => {
    const history = subagentSectionCopy({ total: 3, known: 0, served: true }, en)
    expect(history?.title).toBe('Historical records · state unknown')
    expect(history?.body).toMatch(/predate state tracking/)
    // One known row is enough: the rows speak for themselves, no banner.
    expect(subagentSectionCopy({ total: 3, known: 1, served: true }, en)).toBeUndefined()
  })
})

/**
 * The header panel's pure half (Task 3a of the subagent panel): the host
 * projection validator, the projection-records join, the trigger sentence and
 * the dropdown geometry. The panel draws only what these return, so the
 * honesty rules (unknown is never success, plugin-only rows still show, a
 * native row fails open) are decided — and tested — here.
 */
describe('the header subagent panel helpers', () => {
  const en = (_zh: string, text: string): string => text
  const zh = (text: string): string => text
  const record = (patch: Partial<SubagentRecord> = {}): SubagentRecord => ({
    childId: 'acp:a',
    dshSessionId: 'chat-1',
    toolCallId: 'a',
    label: 'worker',
    status: 'completed',
    startedAt: 0,
    lastActivityAt: 0,
    counts: { updates: 0, toolCalls: 0, textChars: 0 },
    ...patch,
  })

  it('serves external and native catalog rows and rejects malformed shapes', () => {
    const read = readSubagentCatalogProjection([
      { id: 'acp:a', mode: 'external', createdAt: 5, label: 'scanner' },
      { id: 'acp:b', mode: 'external' },
      { id: 'ses-child-1', mode: 'continuable', createdAt: 9, label: 'codebuddy: check', name: 'agent-1' },
      { id: 'ses-child-2', mode: 'one-shot', createdAt: 10 },
    ])
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect(read.rows).toEqual([
        { id: 'acp:a', mode: 'external', createdAt: 5, label: 'scanner' },
        { id: 'acp:b', mode: 'external' },
        { id: 'ses-child-1', mode: 'continuable', createdAt: 9, label: 'codebuddy: check', name: 'agent-1' },
        { id: 'ses-child-2', mode: 'one-shot', createdAt: 10 },
      ])
    }
    for (const value of [
      undefined,
      null,
      'nope',
      {},
      [null],
      [{ mode: 'external' }],
      [{ id: 'acp:a' }],
      [{ id: 'session-2', mode: 'bogus' }],
      [{ id: 'acp:a', mode: 'external', createdAt: '5' }],
      [{ id: 'acp:a', mode: 'external', label: 7 }],
      [{ id: 'acp:a', mode: 'external', name: 7 }],
    ]) {
      expect(readSubagentCatalogProjection(value).ok, JSON.stringify(value)).toBe(false)
    }
    // Append-only means a duplicate is a host bug; draw the worker once.
    const once = readSubagentCatalogProjection([
      { id: 'acp:a', mode: 'external', createdAt: 1 },
      { id: 'acp:a', mode: 'external', createdAt: 2 },
    ])
    expect(once.ok).toBe(true)
    if (once.ok) expect(once.rows).toHaveLength(1)
  })

  it('joins catalog rows with records newest-first, host dispatch time winning', () => {
    const rows = subagentPanelRows([
      { id: 'acp:old', createdAt: 1_000, label: 'scanner' },
      { id: 'acp:new', createdAt: 5_000, label: 'writer' },
    ], [
      record({
        childId: 'acp:old',
        type: 'explore',
        label: 'fallback-old',
        // The host's `createdAt` is authoritative for dispatch time.
        startedAt: 900,
        status: 'completed',
        endedAt: 4_000,
        lastActivityAt: 3_500,
        counts: { updates: 2, toolCalls: 4, textChars: 9 },
      }),
      // Plugin-only: dispatched, but the host catalog has not appended it yet.
      record({ childId: 'acp:pending', label: 'p', status: 'running', startedAt: 9_000, lastActivityAt: 9_500 }),
    ])
    expect(rows.map(row => row.childId)).toEqual(['acp:pending', 'acp:new', 'acp:old'])
    expect(rows[2]).toMatchObject({
      title: 'explore · scanner',
      status: 'completed',
      startedAt: 1_000,
      endedAt: 4_000,
      lastActivityAt: 3_500,
      toolCalls: 4,
      pendingCatalog: false,
    })
    // Catalog row without a record: state unknown, no activity fact, zero tools.
    expect(rows[1]).toMatchObject({ title: 'writer', status: 'unknown', pendingCatalog: false, toolCalls: 0 })
    expect(rows[1]?.lastActivityAt).toBeUndefined()
    expect(rows[0]).toMatchObject({ title: 'p', status: 'running', pendingCatalog: true })
  })

  it('de-duplicates both sides by child id, the fresher record winning', () => {
    const stale = record({ childId: 'acp:a', status: 'running', startedAt: 1_000, lastActivityAt: 2_000 })
    const fresh = record({ childId: 'acp:a', status: 'failed', startedAt: 1_000, lastActivityAt: 8_000 })
    const rows = subagentPanelRows([
      { id: 'acp:a', createdAt: 1_000 },
      { id: 'acp:a', createdAt: 1_000 },
    ], [stale, fresh])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.status).toBe('failed')
  })

  it('separates the cumulative count from the running count', () => {
    expect(subagentTriggerLabel(3, 0, en)).toBe('3 total')
    expect(subagentTriggerLabel(3, 2, en)).toBe('3 total · 2 running')
    expect(subagentTriggerLabel(3, 0, zh)).toBe('累计 3 个')
    expect(subagentTriggerLabel(3, 2, zh)).toBe('累计 3 个 · 2 运行中')
  })

  it('renders last activity relative to now, and nothing when unknown', () => {
    expect(subagentLastActivityLabel(undefined, 5_000, en)).toBeUndefined()
    expect(subagentLastActivityLabel(1_000, 4_000, en)).toBe('last activity 3s ago')
    // Clock skew must read as "just now", never a negative age.
    expect(subagentLastActivityLabel(9_000, 4_000, en)).toBe('last activity 0s ago')
    expect(subagentLastActivityLabel(1_000, 65_000, zh)).toBe('最后活动 1m 04s 前')
  })

  it('places the dropdown under the trigger inside the viewport', () => {
    expect(placeSubagentMenu({ left: 100, bottom: 40 }, { width: 1_200, height: 800 }))
      .toEqual({ left: 100, top: 45, width: 336 })
    // Flush left / right / narrow viewport all clamp inside the margin.
    expect(placeSubagentMenu({ left: 0, bottom: 0 }, { width: 1_200, height: 800 }).left).toBe(16)
    expect(placeSubagentMenu({ left: 1_100, bottom: 0 }, { width: 1_200, height: 800 }).left).toBe(848)
    expect(placeSubagentMenu({ left: 0, bottom: 0 }, { width: 300, height: 800 }))
      .toEqual({ left: 16, top: 5, width: 268 })
  })
})
