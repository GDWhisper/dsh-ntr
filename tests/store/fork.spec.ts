import { describe, expect, it } from 'vitest'
import { forkStateOf, isForkStateReady } from '../../src/client/store/fork.ts'
import type { ChatForkState } from '../../src/client/store/fork.ts'
import type { ChatSessionView } from '../../src/protocol.ts'

describe('forkStateOf (tiered branch button state machine)', () => {
  const readyRow: ChatSessionView = { agentId: 'pi', sessionId: 's1', fork: { supported: true } }
  const ctx = (overrides: Partial<{ isTail: boolean; hostBranchUnavailable: boolean; hasAtSeq: boolean }> = {}) => ({
    isTail: true,
    hostBranchUnavailable: false,
    hasAtSeq: false,
    ...overrides,
  })

  it('maps tail and history states by capability, released state and cut seq', () => {
    // Native tail: live row advertising session/fork.
    expect(forkStateOf(readyRow, true, ctx())).toBe('ready')
    // Native fork unavailable (or legacy row with no fork field): portable tail.
    expect(forkStateOf({ agentId: 'pi', sessionId: 's1' }, true, ctx())).toBe('readyUnsupported')
    expect(forkStateOf({ agentId: 'pi', sessionId: 's1', fork: { supported: false, reason: 'unsupported' } }, true, ctx())).toBe('readyUnsupported')
    // A parked session of an agent that does not support native fork stays `readyUnsupported`
    // rather than implying that resuming it would unlock native fork.
    expect(forkStateOf({ agentId: 'cb', sessionId: 's1', released: true, fork: { supported: false, reason: 'unsupported' } }, true, ctx())).toBe('readyUnsupported')
    expect(forkStateOf({ agentId: 'pi', sessionId: 's1', fork: { supported: false } }, true, ctx())).toBe('readyUnsupported')
    // Released rows (and missing rows) on the tail: portable released handoff.
    expect(forkStateOf({ agentId: 'pi', sessionId: 's1', released: true, fork: { supported: true } }, true, ctx())).toBe('readyReleased')
    expect(forkStateOf({ agentId: 'pi', sessionId: 's1', fork: { supported: false, reason: 'released' } }, true, ctx())).toBe('readyReleased')
    expect(forkStateOf(undefined, true, ctx())).toBe('readyReleased')

    // Non-tail turns require a resolved cut seq (hasAtSeq) to enable history handoff.
    expect(forkStateOf(readyRow, true, ctx({ isTail: false, hasAtSeq: true }))).toBe('readyHistory')
    expect(forkStateOf(readyRow, true, ctx({ isTail: false, hasAtSeq: false }))).toBe('notTail')
    expect(forkStateOf({ agentId: 'pi', sessionId: 's1', fork: { supported: false } }, true, ctx({ isTail: false, hasAtSeq: true }))).toBe('readyHistory')
  })

  it('keeps precedence: hostUnavailable > busy > hostBranchUnavailable > tail/history', () => {
    expect(forkStateOf(readyRow, false, ctx({ hasAtSeq: true }))).toBe('hostUnavailable')
    expect(forkStateOf(readyRow, true, ctx(), true)).toBe('busy')
    expect(forkStateOf(readyRow, true, ctx({ hostBranchUnavailable: true }), true)).toBe('busy')
    expect(forkStateOf({ agentId: 'pi', sessionId: 's1', fork: { supported: false, reason: 'busy' } }, true, ctx())).toBe('busy')
    // Host refuses this turn tail even when an atSeq and fork capability exist.
    expect(forkStateOf(readyRow, true, ctx({ hostBranchUnavailable: true, hasAtSeq: true }))).toBe('notTail')
    expect(forkStateOf(readyRow, true, ctx({ isTail: false, hostBranchUnavailable: true, hasAtSeq: true }))).toBe('notTail')
  })

  it('accepts legacy boolean tail argument (no host veto, no atSeq)', () => {
    expect(forkStateOf(readyRow, true, true)).toBe('ready')
    expect(forkStateOf(readyRow, true, false)).toBe('notTail')
    expect(forkStateOf(undefined, true, true)).toBe('readyReleased')
  })

  it('classifies isForkStateReady for every state', () => {
    const ready: ChatForkState[] = ['ready', 'readyHistory', 'readyUnsupported', 'readyReleased']
    const closed: ChatForkState[] = ['busy', 'notTail', 'hostUnavailable']
    for (const state of ready) expect(isForkStateReady(state)).toBe(true)
    for (const state of closed) expect(isForkStateReady(state)).toBe(false)
  })
})
