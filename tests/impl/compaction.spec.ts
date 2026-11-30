import { describe, expect, it } from 'vitest'
import {
  CompactionEnvelopeFilter,
  compactCompletionLine,
  compactionContentText,
  compactionDisplayText,
  formatCompactionNotification,
  isCompactCommand,
  stripCompactionEnvelope,
} from '../../src/impl.ts'
import { foldUpdate, type Block } from '../../src/client/store/blocks.ts'

describe('compaction pure helpers', () => {
  it('recognizes /compact commands cleanly without catching ordinary prose', () => {
    expect(isCompactCommand('/compact')).toBe(true)
    expect(isCompactCommand('  /compact keep recent turns\nmore')).toBe(true)
    expect(isCompactCommand('/COMPACT')).toBe(true)
    expect(isCompactCommand('please explain /compact')).toBe(false)
    expect(isCompactCommand('/compaction-help')).toBe(false)
    expect(isCompactCommand('')).toBe(false)
  })

  it('extracts readable text from compaction payloads', () => {
    expect(compactionContentText('hello')).toBe('hello')
    expect(compactionContentText([{ type: 'text', text: 'line 1' }, { type: 'text', text: 'line 2' }])).toBe('line 1\nline 2')
    expect(compactionContentText({ type: 'content', content: { type: 'text', text: 'nested' } })).toBe('nested')
  })

  it('formats compaction_update lifecycle and dedupes repeated status ticks', () => {
    const statuses = new Map<string, string>()
    expect(formatCompactionNotification({ sessionUpdate: 'compaction_update', compactionId: 'c1', status: 'in_progress' }, statuses))
      .toContain('in progress')
    expect(formatCompactionNotification({ sessionUpdate: 'compaction_update', compactionId: 'c1', status: 'in_progress' }, statuses))
      .toBeUndefined()
    expect(formatCompactionNotification({ sessionUpdate: 'compaction_summary_chunk', compactionId: 'c1', content: { type: 'text', text: 'part A' } }, statuses))
      .toBe('part A')
    expect(formatCompactionNotification({
      sessionUpdate: 'compaction_update',
      compactionId: 'c1',
      status: 'completed',
      summary: [{ type: 'text', text: 'Retained summary' }],
    }, statuses)).toBe('[dsh-ntr] context compaction completed.\n\nRetained summary')

    expect(formatCompactionNotification({
      sessionUpdate: 'compaction_update',
      compactionId: 'c2',
      status: 'failed',
      error: 'context window empty',
    }, statuses)).toBe('[dsh-ntr] context compaction failed: context window empty')
  })

  it('builds non-alarmist completion line for silent /compact turns', () => {
    expect(compactCompletionLine('agy', 'end_turn')).toContain('completed context compaction')
    expect(compactCompletionLine('agy', 'max_tokens')).toContain('(max_tokens)')
  })
})

describe('compaction envelope stripping', () => {
  const BODY = 'Engineering compact: 100 items → 13553 estimated tokens'
  const ENVELOPE = `<conversation_history_summary><summary>${BODY}</summary></conversation_history_summary>`

  it('strips nested wrappers and keeps the body', () => {
    const nested = `<conversation_history_summary><summary>${ENVELOPE}</summary></conversation_history_summary>`
    expect(stripCompactionEnvelope(nested)).toBe(BODY)
  })

  it('projects envelope messages only; ordinary prose passes through', () => {
    expect(compactionDisplayText(ENVELOPE)).toBe(BODY)
    expect(compactionDisplayText('a <summary> tag in prose')).toBe('a <summary> tag in prose')
  })

  it('filters a stream whose chunk boundaries split the tags', () => {
    const filter = new CompactionEnvelopeFilter()
    const chunks = [
      '<conversation_history_',
      'summary><summary>Engineering compact: 100 items → 13553 estimated tokens</summ',
      'ary></conversation_history_summary>',
    ]
    const out = chunks.map(chunk => filter.feed(chunk)).join('') + filter.flush()
    expect(out).toBe(BODY)
  })

  it('passes ordinary answers through untouched', () => {
    const filter = new CompactionEnvelopeFilter()
    expect(filter.feed('hello ')).toBe('hello ')
    expect(filter.feed('world <summary>')).toBe('world <summary>')
    expect(filter.flush()).toBe('')
  })

  it('releases a held partial opener once the stream diverges', () => {
    const filter = new CompactionEnvelopeFilter()
    expect(filter.feed('<conversation_history_')).toBe('')
    expect(filter.feed('other>')).toBe('<conversation_history_other>')
  })

  it('tolerates leading whitespace before the envelope', () => {
    const filter = new CompactionEnvelopeFilter()
    expect(filter.feed(`\n${ENVELOPE}`)).toBe(`\n${BODY}`)
    expect(compactionDisplayText(`  ${ENVELOPE}`)).toBe(`  ${BODY}`)
    const ws = new CompactionEnvelopeFilter()
    expect(ws.feed('  ')).toBe('  ')
    expect(ws.feed('hello')).toBe('hello')
    const held = new CompactionEnvelopeFilter()
    expect(held.feed('  <conversation_history_')).toBe('  ')
    expect(held.feed('other>')).toBe('<conversation_history_other>')
  })

  it('drops an incomplete tag tail at flush instead of emitting it', () => {
    const truncated = new CompactionEnvelopeFilter()
    expect(truncated.feed(`<conversation_history_summary><summary>${BODY}</summ`)).toBe(BODY)
    expect(truncated.flush()).toBe('')
    const openerOnly = new CompactionEnvelopeFilter()
    expect(openerOnly.feed('<conversation_history_')).toBe('')
    expect(openerOnly.flush()).toBe('')
  })

  it('strips an empty-body envelope to nothing', () => {
    const filter = new CompactionEnvelopeFilter()
    expect(filter.feed('<conversation_history_summary><summary></summary></conversation_history_summary>')).toBe('')
    expect(filter.flush()).toBe('')
  })

  it('notification formatting strips the envelope from summaries', () => {
    const statuses = new Map<string, string>()
    expect(formatCompactionNotification({
      sessionUpdate: 'compaction_update',
      compactionId: 'e1',
      status: 'completed',
      summary: [{ type: 'text', text: ENVELOPE }],
    }, statuses)).toBe(`[dsh-ntr] context compaction completed.\n\n${BODY}`)
    expect(formatCompactionNotification({
      sessionUpdate: 'compaction_summary_chunk',
      compactionId: 'e2',
      content: { type: 'text', text: ENVELOPE },
    }, statuses)).toBe(BODY)
  })
})

describe('foldUpdate compaction blocks', () => {
  it('merges compaction_update and compaction_summary_chunk into one event block per compactionId', () => {
    const blocks: Block[] = []
    expect(foldUpdate(blocks, { sessionUpdate: 'compaction_update', compactionId: 'cmp-1', status: 'in_progress' })).toBe(true)
    expect(foldUpdate(blocks, { sessionUpdate: 'compaction_summary_chunk', compactionId: 'cmp-1', content: { type: 'text', text: 'chunk 1 ' } })).toBe(true)
    expect(foldUpdate(blocks, { sessionUpdate: 'compaction_summary_chunk', compactionId: 'cmp-1', content: { type: 'text', text: 'chunk 2' } })).toBe(true)
    expect(foldUpdate(blocks, { sessionUpdate: 'compaction_update', compactionId: 'cmp-1', status: 'completed' })).toBe(true)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({
      kind: 'event',
      event: 'compaction_update',
      compactionId: 'cmp-1',
      status: 'completed',
    })
    expect((blocks[0] as { text: string }).text).toContain('chunk 1 chunk 2')
  })

  it('strips CodeBuddy envelope tags from compaction event blocks', () => {
    const blocks: Block[] = []
    expect(foldUpdate(blocks, {
      sessionUpdate: 'compaction_update',
      compactionId: 'cmp-e',
      status: 'completed',
      summary: [{ type: 'text', text: '<conversation_history_summary><summary>Kept body</summary></conversation_history_summary>' }],
    })).toBe(true)
    expect((blocks[0] as { text: string }).text).toBe('compaction (completed)\nKept body')
  })
})
