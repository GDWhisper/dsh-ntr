/**
 * Pure incremental prompt planning for the ACP advisor channel.
 */
import { describe, expect, it } from 'vitest'
import {
  ADVISOR_DELTA_DIFF_CLEARED,
  advanceAdvisorDeltaCursor,
  advisorAnchorOf,
  buildAdvisorTranscript,
  initialAdvisorDeltaCursor,
  prepareAdvisorDelta,
} from '../../src/impl.ts'
import type { AdvisorMessageLike } from '../../src/impl.ts'

const user = (id: string, text: string): AdvisorMessageLike => ({
  id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }],
})
const assistant = (id: string | undefined, text: string): AdvisorMessageLike => ({
  ...(id === undefined ? {} : { id }),
  role: 'assistant',
  content: [{ type: 'text', text }],
})

function use(messages: AdvisorMessageLike[], diffText?: string, replyText = 'ok') {
  const cursor = initialAdvisorDeltaCursor({ messages, diffText, prompt: 'full-snapshot-prompt', replyText })
  expect(cursor).toBeDefined()
  return cursor!
}

describe('advisor delta cursor', () => {
  it('anchors on the last id-bearing message and records the tail after it', () => {
    const messages = [user('u1', 'task'), assistant('a1', 'one'), assistant(undefined, 'tail')]
    const anchor = advisorAnchorOf(messages)
    expect(anchor?.anchorId).toBe('a1')
    expect(anchor?.tailKeys).toHaveLength(1)
    expect(advisorAnchorOf([assistant(undefined, 'no ids')])).toBeUndefined()
    expect(initialAdvisorDeltaCursor({ messages: [assistant(undefined, 'no ids')], diffText: undefined, prompt: 'p' })).toBeUndefined()
  })

  it('tracks reply tokens on advance', () => {
    const cursor = use([user('u1', 'task')])
    const advanced = advanceAdvisorDeltaCursor(cursor, 'a reply')
    expect(advanced.spentTokens).toBeGreaterThan(cursor.spentTokens)
    expect(advanced.anchorId).toBe(cursor.anchorId)
  })
})

describe('prepareAdvisorDelta', () => {
  it('sends only the messages after the anchor', () => {
    const initial = [user('u1', 'ORIGINAL-TASK'), assistant('a1', 'OLD-WORK')]
    const cursor = use(initial, 'diff-a')
    const next = [...initial, assistant('a2', 'NEW-WORK')]
    const plan = prepareAdvisorDelta({ messages: next, systemPrompt: 'SYS', note: 'THIS-REVIEW', diffText: 'diff-a', seesImages: false, cursor })
    expect(plan.kind).toBe('delta')
    if (plan.kind !== 'delta') return
    expect(plan.prompt).toContain('NEW-WORK')
    expect(plan.prompt).not.toContain('ORIGINAL-TASK')
    expect(plan.prompt).not.toContain('OLD-WORK')
    expect(plan.prompt).toContain('THIS-REVIEW')
    expect(plan.prompt).toContain('follow-up')
    expect(plan.cursor.anchorId).toBe('a2')
  })

  it('resets when the anchor disappeared or its content changed', () => {
    const cursor = use([user('u1', 'task'), assistant('a1', 'work')])
    const missing = prepareAdvisorDelta({ messages: [user('u1', 'task')], systemPrompt: 'S', note: 'N', diffText: undefined, seesImages: false, cursor })
    expect(missing).toEqual({ kind: 'reset', reason: 'anchor-missing' })
    const changed = prepareAdvisorDelta({ messages: [user('u1', 'task'), assistant('a1', 'rewritten')], systemPrompt: 'S', note: 'N', diffText: undefined, seesImages: false, cursor })
    expect(changed).toEqual({ kind: 'reset', reason: 'anchor-changed' })
  })

  it('does not repeat an uncommitted tail that became an unchanged committed message', () => {
    const initial = [user('u1', 'task'), assistant(undefined, 'TAIL-BODY')]
    const cursor = use(initial)
    const committed: AdvisorMessageLike = { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'TAIL-BODY' }] }
    const plan = prepareAdvisorDelta({ messages: [user('u1', 'task'), committed], systemPrompt: 'S', note: 'N', diffText: undefined, seesImages: false, cursor })
    expect(plan.kind).toBe('delta')
    if (plan.kind !== 'delta') return
    expect(plan.skippedCommitted).toBe(1)
    expect(plan.prompt).not.toContain('TAIL-BODY')
    expect(plan.prompt).toContain('already shown')
    expect(plan.cursor.anchorId).toBe('a1')
  })

  it('omits an unchanged tail and resends a changed tail', () => {
    const initial = [user('u1', 'task'), assistant(undefined, 'tail v1')]
    const cursor = use(initial)
    const same = prepareAdvisorDelta({ messages: [...initial], systemPrompt: 'S', note: 'N', diffText: undefined, seesImages: false, cursor })
    expect(same.kind).toBe('delta')
    if (same.kind !== 'delta') return
    expect(same.prompt).not.toContain('tail v1')
    const changed = prepareAdvisorDelta({ messages: [user('u1', 'task'), assistant(undefined, 'tail v2')], systemPrompt: 'S', note: 'N', diffText: undefined, seesImages: false, cursor })
    expect(changed.kind).toBe('delta')
    if (changed.kind !== 'delta') return
    expect(changed.prompt).toContain('tail v2')
  })

  it('sends an explicit cleared-diff marker when a prior diff becomes empty', () => {
    const initial = [user('u1', 'task'), assistant('a1', 'work')]
    const cursor = use(initial, 'diff --git a/x b/x')
    const plan = prepareAdvisorDelta({ messages: initial, systemPrompt: 'S', note: 'N', diffText: undefined, seesImages: false, cursor })
    expect(plan.kind).toBe('delta')
    if (plan.kind !== 'delta') return
    expect(plan.stats.diffIncluded).toBe(true)
    expect(plan.prompt).toContain(ADVISOR_DELTA_DIFF_CLEARED)
    expect(plan.cursor.diffText).toBeUndefined()
  })

  it('resets when the accumulated context budget is exhausted', () => {
    const cursor = use([user('u1', 'task')])
    cursor.spentTokens = 100_000
    const plan = prepareAdvisorDelta({ messages: [user('u1', 'task'), assistant('a1', 'more')], systemPrompt: 'S', note: 'N', diffText: undefined, seesImages: false, cursor })
    expect(plan).toEqual({ kind: 'reset', reason: 'budget' })
  })

  it('does not swallow duplicate signatures: one prior tail excuses only one new message', () => {
    const initial = [user('u1', 'task'), assistant(undefined, 'SAME-BODY')]
    const cursor = use(initial)
    const next = [
      user('u1', 'task'),
      assistant('a1', 'SAME-BODY'),
      assistant('a2', 'SAME-BODY'),
      assistant(undefined, 'SAME-BODY'),
    ]
    const plan = prepareAdvisorDelta({ messages: next, systemPrompt: 'S', note: 'N', diffText: undefined, seesImages: false, cursor })
    expect(plan.kind).toBe('delta')
    if (plan.kind !== 'delta') return
    expect(plan.skippedCommitted).toBe(1)
    expect(plan.prompt.split('SAME-BODY').length - 1).toBe(2)
  })

  it('does not anchor on a full-snapshot message the builder omitted', () => {
    const big = 'x'.repeat(40_000)
    const messages = [
      user('u1', 'task'),
      assistant('a1', big),
      assistant('a2', 'also-old'),
      assistant(undefined, 'latest-tail'),
    ]
    const built = buildAdvisorTranscript({ messages, systemPrompt: '', note: 'note', seesImages: false, contextWindow: 1000 })
    expect(built.omitted).toBe(2)
    expect(built.includedMessageIndices).toEqual([0, 3])
    const cursor = initialAdvisorDeltaCursor({ messages, diffText: undefined, prompt: built.text, includedMessageIndices: built.includedMessageIndices })
    expect(cursor?.anchorId).toBe('u1')
  })

  it('keeps tool names from earlier messages when a tool result arrives in a later delta', () => {
    const initial: AdvisorMessageLike[] = [
      user('u1', 'task'),
      { id: 'a1', role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'read_file', arguments: '{}' }] },
    ]
    const cursor = use(initial)
    const next: AdvisorMessageLike[] = [
      ...initial,
      { id: 't1', role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'FILE-BODY' }] },
    ]
    const plan = prepareAdvisorDelta({ messages: next, systemPrompt: 'S', note: 'N', diffText: undefined, seesImages: false, cursor })
    expect(plan.kind).toBe('delta')
    if (plan.kind !== 'delta') return
    expect(plan.prompt).toContain('<tool_result name="read_file" error="false">')
    expect(plan.prompt).toContain('FILE-BODY')
  })
})
