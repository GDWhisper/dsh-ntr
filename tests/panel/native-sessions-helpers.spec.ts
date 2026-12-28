import { describe, expect, it } from 'vitest'
import {
  countSessionBuckets,
  filterNativeSessions,
  formatNoticeSessionName,
  formatSessionUpdatedAt,
  normalizeDisplayPath,
  sameSessionCwd,
  shortSessionId,
} from '../../src/client/panel/native-sessions-helpers.ts'
import type { NativeSessionItemView } from '../../src/protocol.ts'

const row = (id: string, over: Partial<NativeSessionItemView> = {}): NativeSessionItemView => ({
  sessionId: id,
  cwd: '/work',
  title: `Title ${id}`,
  deletable: true,
  ...over,
})

const zh = (z: string, _e: string): string => z

describe('native-sessions-helpers', () => {
  it('normalizes path separators and compares cwds ignoring slash style', () => {
    expect(normalizeDisplayPath('M:\\Coding\\dsh-ntr\\')).toBe('M:/Coding/dsh-ntr')
    expect(normalizeDisplayPath('C:\\')).toBe('C:/')
    expect(normalizeDisplayPath('///')).toBe('/')
    expect(sameSessionCwd('M:/Coding/dsh-ntr', 'M:\\Coding\\dsh-ntr')).toBe(true)
    expect(sameSessionCwd('M:/Coding/dsh-ntr', 'm:\\coding\\dsh-ntr\\')).toBe(true)
    expect(sameSessionCwd('M:/Coding/dsh-ntr', 'M:/Coding/other')).toBe(false)
    expect(sameSessionCwd('', '/work')).toBe(false)
  })

  it('shortens long UUIDs while keeping short ids intact', () => {
    expect(shortSessionId('s-live')).toBe('s-live')
    expect(shortSessionId('79661af3-41f2-464f-99a7-e0b02c8c53ab')).toBe('79661af3…')
  })

  it('formats session notice names with code-point truncation and id fallback', () => {
    expect(formatNoticeSessionName('  Fix login  ', 's-1')).toBe('Fix login')
    expect(formatNoticeSessionName('', '79661af3-41f2-464f-99a7-e0b02c8c53ab')).toBe('79661af3…')
    expect(formatNoticeSessionName(undefined, 's-short')).toBe('s-short')
    const emojiTitle = '🚀'.repeat(40)
    expect(formatNoticeSessionName(emojiTitle, 's-1')).toBe(`${'🚀'.repeat(36)}…`)
  })

  it('counts and filters rows by triage bucket and query', () => {
    const items = [
      row('s-free', { title: 'Free one', deletable: true }),
      row('s-arch', { title: 'Archived one', deletable: false, deleteBlockReason: 'owner_archived' }),
      row('s-live', { title: 'Live one', deletable: false, deleteBlockReason: 'session_in_use' }),
      row('s-present', { title: 'Present one', deletable: false, deleteBlockReason: 'owner_present' }),
    ]
    expect(countSessionBuckets(items)).toEqual({ all: 4, deletable: 1, orphan: 0, archived: 1, blocked: 2 })
    expect(filterNativeSessions(items, 'deletable', '').map(i => i.sessionId)).toEqual(['s-free'])
    expect(filterNativeSessions(items, 'archived', '').map(i => i.sessionId)).toEqual(['s-arch'])
    expect(filterNativeSessions(items, 'blocked', '').map(i => i.sessionId)).toEqual(['s-live', 's-present'])
    expect(filterNativeSessions(items, 'all', 's-arch').map(i => i.sessionId)).toEqual(['s-arch'])
    expect(filterNativeSessions(items, 'all', 'PRESENT').map(i => i.sessionId)).toEqual(['s-present'])
    expect(countSessionBuckets(items, false)).toEqual({ all: 4, deletable: 0, orphan: 0, archived: 0, blocked: 4 })
    expect(filterNativeSessions(items, 'deletable', '', false)).toEqual([])
    expect(filterNativeSessions(items, 'blocked', '', false)).toHaveLength(4)
  })

  it('formats timestamps relatively and preserves raw unparseable strings', () => {
    const now = new Date(2026, 11, 26, 15, 20, 0).getTime()
    expect(formatSessionUpdatedAt(new Date(now - 20_000).toISOString(), zh, now)).toBe('刚刚')
    expect(formatSessionUpdatedAt(new Date(now - 5 * 60_000).toISOString(), zh, now)).toBe('5 分钟前')
    expect(formatSessionUpdatedAt(new Date(2026, 11, 26, 9, 5, 0).toISOString(), zh, now)).toBe('今天 09:05')
    expect(formatSessionUpdatedAt(new Date(2026, 11, 25, 22, 10, 0).toISOString(), zh, now)).toBe('昨天 22:10')
    expect(formatSessionUpdatedAt(new Date(2026, 4, 3, 12, 30, 0).toISOString(), zh, now)).toBe('05-03 12:30')
    expect(formatSessionUpdatedAt(new Date(2025, 0, 2, 8, 0, 0).toISOString(), zh, now)).toBe('2025-01-02 08:00')
    expect(formatSessionUpdatedAt('not-a-date', zh, now)).toBe('not-a-date')
  })
})
