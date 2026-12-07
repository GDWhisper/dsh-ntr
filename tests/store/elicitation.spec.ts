/**
 * Browser store elicitation helpers and `AcpStore` session lifecycle cleanup:
 * SSE event folding (including idempotent request updates), per-session
 * filtering, enum option validation, and cleanup on `session/closed` /
 * `session/released`.
 */

import { describe, expect, it } from 'vitest'
import {
  buildElicitationContent,
  companionTitleEchoes,
  elicitationCompanionOf,
  elicitationsForSession,
  groupElicitationFields,
  initialElicitationDraft,
  isCompanionEchoCopy,
  isElicitationCompanion,
  reduceElicitationEvent,
  type PendingElicitation,
} from '../../src/client/store.ts'
import type { ElicitationFieldView } from '../../src/protocol.ts'
import { makeStore } from './harness.ts'

const en = (_zh: string, text: string) => text

describe('client store elicitation helpers', () => {
  it('folds elicitation/request idempotently, preserves deadlineAt, and settles resolved/synced frames', () => {
    const fields: ElicitationFieldView[] = [
      { name: 'choice', kind: 'single-select', title: 'Choice', required: true, options: [{ value: 'a', label: 'A' }] },
    ]
    let list: PendingElicitation[] = []
    list = reduceElicitationEvent(list, {
      type: 'elicitation/request',
      requestId: 'r1',
      sessionId: 's1',
      dshSessionId: 'chat-1',
      message: 'Pick one',
      fields,
      omittedFields: 2,
      omittedOptions: 3,
      deadlineAt: 1_700_000_000_000,
    })!
    // Duplicate requestId replaces the entry idempotently without growing the list.
    list = reduceElicitationEvent(list, {
      type: 'elicitation/request',
      requestId: 'r1',
      sessionId: 's1',
      dshSessionId: 'chat-1',
      message: 'Pick one updated',
      fields,
      omittedFields: 2,
      omittedOptions: 3,
      deadlineAt: 1_700_000_005_000,
    })!
    list = reduceElicitationEvent(list, {
      type: 'elicitation/request',
      requestId: 'r2',
      sessionId: 's2',
      message: 'RPC only',
      fields: [],
    })!
    expect(list).toHaveLength(2)
    expect(elicitationsForSession(list, 'chat-1')).toMatchObject([
      { requestId: 'r1', message: 'Pick one updated', omittedFields: 2, omittedOptions: 3, deadlineAt: 1_700_000_005_000 },
    ])
    expect(elicitationsForSession(list, 'chat-2')).toEqual([])

    list = reduceElicitationEvent(list, { type: 'elicitation/resolved', requestId: 'r1', sessionId: 's1', action: 'accept' })!
    expect(list.map(e => e.requestId)).toEqual(['r2'])

    list = reduceElicitationEvent(list, { type: 'elicitation/synced', requestIds: [] })!
    expect(list).toEqual([])
  })

  it('seeds defaults and validates form drafts including option membership', () => {
    const fields: ElicitationFieldView[] = [
      { name: 'mode', kind: 'single-select', title: 'Mode', required: true, defaultValue: 'fast', options: [{ value: 'fast', label: 'Fast' }] },
      { name: 'tags', kind: 'multi-select', title: 'Tags', required: true, minItems: 1, maxItems: 2, defaultValue: ['a'], options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
      { name: 'retries', kind: 'integer', title: 'Retries', required: true, minimum: 1, maximum: 5, defaultValue: 2 },
      { name: 'agree', kind: 'boolean', title: 'Agree', required: false, defaultValue: true },
      { name: 'note', kind: 'string', title: 'Note', required: false, minLength: 3 },
    ]

    const draft = initialElicitationDraft(fields)
    expect(draft).toEqual({ mode: 'fast', tags: ['a'], retries: '2', agree: true, note: '' })

    expect(buildElicitationContent(fields, draft, en)).toEqual({
      ok: true,
      content: { mode: 'fast', tags: ['a'], retries: 2, agree: true },
    })

    const badInt = buildElicitationContent(fields, { ...draft, retries: '2.5' }, en)
    expect(badInt.ok).toBe(false)

    const missingReq = buildElicitationContent(fields, { ...draft, mode: '' }, en)
    expect(missingReq.ok).toBe(false)

    const badSingleOption = buildElicitationContent(fields, { ...draft, mode: 'unknown' }, en)
    expect(badSingleOption.ok).toBe(false)

    const badMultiOption = buildElicitationContent(fields, { ...draft, tags: ['a', 'c'] }, en)
    expect(badMultiOption.ok).toBe(false)

    const shortNote = buildElicitationContent(fields, { ...draft, note: 'hi' }, en)
    expect(shortNote.ok).toBe(false)
  })

  it('clears pending elicitations only for the session closed or released on AcpStore', async () => {
    const { store, apply } = makeStore()
    await apply({
      type: 'elicitation/request',
      requestId: 'r1',
      sessionId: 's1',
      dshSessionId: 'chat-1',
      message: 'First',
      fields: [],
    })
    await apply({
      type: 'elicitation/request',
      requestId: 'r2',
      sessionId: 's2',
      dshSessionId: 'chat-2',
      message: 'Second',
      fields: [],
    })
    expect(store.getSnapshot().elicitations.map(e => e.requestId)).toEqual(['r1', 'r2'])

    await apply({ type: 'session/closed', sessionId: 's1', reason: 'closed' })
    expect(store.getSnapshot().elicitations.map(e => e.requestId)).toEqual(['r2'])

    await apply({
      type: 'session/released',
      sessionId: 's2',
      session: {
        sessionId: 's2',
        acpSessionId: 'acp-2',
        agentId: 'mock',
        cwd: '/work',
        running: false,
        lifecycle: 'released',
      },
      reason: 'idle',
      cause: 'idle',
    })
    expect(store.getSnapshot().elicitations).toEqual([])
  })

  it('groups a choice field with its trailing optional free-form companion onto one page, whatever its key', () => {
    const q1: ElicitationFieldView = {
      name: 'q1', kind: 'single-select', title: 'Pick one', required: false,
      options: [{ value: '1', label: 'A' }],
    }
    const q1Other: ElicitationFieldView = { name: 'q1_other', kind: 'string', title: 'Other', required: false }
    const q2: ElicitationFieldView = {
      name: 'q2', kind: 'multi-select', title: 'Pick many', required: false,
      options: [{ value: '1', label: 'X' }],
    }
    const q2Other: ElicitationFieldView = { name: 'q2_other', kind: 'string', title: 'Other', required: false }
    const requiredOther: ElicitationFieldView = { name: 'q2_other', kind: 'string', title: 'Other', required: true }
    const unrelated: ElicitationFieldView = { name: 'note', kind: 'string', title: 'Note', required: false }
    // OpenCode's own companion key and title (`<question> (other)`).
    const ocOther: ElicitationFieldView = {
      name: 'q1_custom', kind: 'string', title: 'Pick one (other)', required: false,
      description: 'Type your own answer',
    }
    // A choice field with no options renders as a text input and owns nothing.
    const optionless: ElicitationFieldView = { name: 'q3', kind: 'single-select', title: 'Free text', required: false, options: [] }
    // A bare optional text question is its OWN question: shape alone is not
    // enough evidence to fold it into the page above (it would be answered
    // without ever being shown as a step).
    const bare: ElicitationFieldView = { name: 'notes', kind: 'string', title: 'Anything else?', required: false }
    // A key suffix belonging to a DIFFERENT question must not hitch a ride.
    const foreignKey: ElicitationFieldView = { name: 'headers_custom', kind: 'string', title: 'Custom HTTP headers', required: false }

    expect(groupElicitationFields([q1, q1Other])).toEqual([[q1, q1Other]])
    expect(groupElicitationFields([q1, q1Other, q2, q2Other])).toEqual([[q1, q1Other], [q2, q2Other]])
    expect(groupElicitationFields([q1, unrelated])).toEqual([[q1], [unrelated]])
    expect(groupElicitationFields([q1, bare])).toEqual([[q1], [bare]])
    expect(groupElicitationFields([q1, foreignKey])).toEqual([[q1], [foreignKey]])
    expect(groupElicitationFields([q2, requiredOther])).toEqual([[q2], [requiredOther]])
    expect(groupElicitationFields([q1, ocOther])).toEqual([[q1, ocOther]])
    expect(groupElicitationFields([optionless, q1Other])).toEqual([[optionless], [q1Other]])
  })

  it('names the companion relation from shape plus a mark that points back at that question', () => {
    const select: ElicitationFieldView = {
      name: 'q1', kind: 'single-select', title: 'Pick one', required: false,
      options: [{ value: '1', label: 'A' }],
    }
    // Each mark on its own must be enough (agents disagree about which they send).
    const keyOnly: ElicitationFieldView = { name: 'q1_custom', kind: 'string', title: 'Custom answer', required: false }
    const otherKeyOnly: ElicitationFieldView = { name: 'q1_other', kind: 'string', title: '', required: false }
    const titleOnly: ElicitationFieldView = { name: 'extra', kind: 'string', title: 'Other', required: false }
    const titleEchoOnly: ElicitationFieldView = { name: 'extra', kind: 'string', title: 'Pick one (other)', required: false }
    const descOnly: ElicitationFieldView = {
      name: 'extra', kind: 'string', title: 'Extra', required: false, description: 'Type your own answer',
    }
    // …and a mark that points somewhere else is NOT evidence: these keep their
    // own page instead of being folded into the question above them.
    const foreignKey: ElicitationFieldView = { name: 'headers_custom', kind: 'string', title: 'Custom HTTP headers', required: false }
    const foreignTitle: ElicitationFieldView = { name: 'extra', kind: 'string', title: 'Fallback endpoint (other)', required: false }
    const instructionDesc: ElicitationFieldView = {
      name: 'extra', kind: 'string', title: 'Extra', required: false, description: 'Type your own answer in JSON',
    }
    const emptyTitleEcho: ElicitationFieldView = { name: 'extra', kind: 'string', title: ' (other)', required: false }
    const required: ElicitationFieldView = { name: 'q1_other', kind: 'string', title: 'Other', required: true }
    const bare: ElicitationFieldView = { name: 'q1_note', kind: 'string', title: 'Anything else?', required: false }
    const choice: ElicitationFieldView = {
      name: 'q2', kind: 'single-select', title: 'Another', required: false,
      options: [{ value: '2', label: 'B' }],
    }

    expect(isElicitationCompanion(select, keyOnly)).toBe(true)
    expect(isElicitationCompanion(select, otherKeyOnly)).toBe(true)
    expect(isElicitationCompanion(select, titleOnly)).toBe(true)
    expect(isElicitationCompanion(select, titleEchoOnly)).toBe(true)
    expect(isElicitationCompanion(select, descOnly)).toBe(true)

    expect(isElicitationCompanion(select, foreignKey)).toBe(false)
    expect(isElicitationCompanion(select, foreignTitle)).toBe(false)
    expect(isElicitationCompanion(select, instructionDesc)).toBe(false)
    expect(isElicitationCompanion(select, emptyTitleEcho)).toBe(false)
    expect(isElicitationCompanion(select, required)).toBe(false)
    expect(isElicitationCompanion(select, bare)).toBe(false)

    // `choice` carries no mark pointing at q2 either.
    expect(isElicitationCompanion(choice, titleEchoOnly)).toBe(false)
    expect(isElicitationCompanion(companionFixture(select), choice)).toBe(false)
    expect(elicitationCompanionOf([select, keyOnly], 1)).toBe(select)
    expect(elicitationCompanionOf([select, keyOnly], 0)).toBeUndefined()
    expect(elicitationCompanionOf([required], 0)).toBeUndefined()
  })

  it('suppresses only copy that says nothing but "custom answer", keeping real instructions', () => {
    expect(isCompanionEchoCopy('Other')).toBe(true)
    expect(isCompanionEchoCopy('其他补充')).toBe(true)
    expect(isCompanionEchoCopy('Type your own answer')).toBe(true)
    expect(isCompanionEchoCopy('Add your own answer')).toBe(true)
    expect(isCompanionEchoCopy('Optional free-form answer to: Which option?')).toBe(true)
    // Instructions and labels survive.
    expect(isCompanionEchoCopy('Type your own answer in JSON')).toBe(false)
    expect(isCompanionEchoCopy('Add your own answer, one per line')).toBe(false)
    expect(isCompanionEchoCopy('Fallback endpoint (other)')).toBe(false)
    expect(isCompanionEchoCopy('Comma-separated hostnames.')).toBe(false)
    expect(isCompanionEchoCopy('Extra Target')).toBe(false)
  })

  it('replaces a "<question> (other)" title only when the prefix IS that question', () => {
    const select: ElicitationFieldView = {
      name: 'q1', kind: 'single-select', title: '计数语义', required: false,
      options: [{ value: '1', label: 'A' }],
    }
    expect(companionTitleEchoes(select, { name: 'x', kind: 'string', title: '计数语义 (other)', required: false })).toBe(true)
    expect(companionTitleEchoes(select, { name: 'x', kind: 'string', title: 'Fallback endpoint (other)', required: false })).toBe(false)
    expect(companionTitleEchoes(select, { name: 'x', kind: 'string', title: 'Other', required: false })).toBe(false)
  })
})

function companionFixture(select: ElicitationFieldView): ElicitationFieldView {
  return { name: `${select.name}_custom`, kind: 'string', title: 'Other', required: false }
}
