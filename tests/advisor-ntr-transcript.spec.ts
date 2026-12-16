/**
 * Bridge-side NTR advisor helpers: the filtered tool-completion observer and
 * the uncommitted ACP transcript tail appended to host-derived messages.
 */
import { describe, expect, it } from 'vitest'
import {
  commitNtrAdvisorTail,
  notifyNtrAdvisorToolCompleted,
  ntrAdvisorMessages,
  resetNtrAdvisorTail,
  setNtrAdvisorToolObserver,
} from '../src/bridge.ts'
import type { BridgeManager } from '../src/bridge/manager.ts'
import type { LiveSession } from '../src/bridge/live-session.ts'
import { Transcript } from '../src/impl.ts'

function fakeSession(dshSessionId = 'dsh-1'): LiveSession {
  return {
    sessionId: 'host-s1',
    dshSessionId,
    transcript: new Transcript(200),
    activeToolCalls: new Set(),
    knownToolCalls: new Set(),
  } as unknown as LiveSession
}

function fakeManager(session?: LiveSession): BridgeManager {
  return {
    turnStreamFor: (dshSessionId: string) => (session !== undefined && session.dshSessionId === dshSessionId ? { session } : undefined),
  } as unknown as BridgeManager
}

describe('NTR advisor tool-completion observer', () => {
  it('delivers completions for sessions carrying a dshSessionId and unregisters cleanly', () => {
    const manager = fakeManager()
    const seen: string[] = []
    const dispose = setNtrAdvisorToolObserver(manager, id => { seen.push(id) })
    notifyNtrAdvisorToolCompleted(manager, fakeSession('dsh-1'))
    notifyNtrAdvisorToolCompleted(manager, fakeSession(''))
    // No dshSessionId = not a chat conversation.
    const anonymous = fakeSession()
    anonymous.dshSessionId = undefined
    notifyNtrAdvisorToolCompleted(manager, anonymous)
    expect(seen).toEqual(['dsh-1'])
    dispose()
    notifyNtrAdvisorToolCompleted(manager, fakeSession('dsh-1'))
    expect(seen).toEqual(['dsh-1'])
  })

  it('contains an observer throw so the turn stream never breaks', () => {
    const manager = fakeManager()
    const dispose = setNtrAdvisorToolObserver(manager, () => { throw new Error('observer boom') })
    expect(() => notifyNtrAdvisorToolCompleted(manager, fakeSession('dsh-1'))).not.toThrow()
    dispose()
  })
})

describe('ntrAdvisorMessages', () => {
  it('appends uncommitted prose, reasoning and complete tool cards with results to the host messages', () => {
    const session = fakeSession()
    const manager = fakeManager(session)
    session.transcript.append({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } })
    resetNtrAdvisorTail(session, session.transcript.head)
    session.transcript.append({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'check the tests' } })
    session.transcript.append({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Running the suite.' } })
    session.transcript.append({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      title: 'Run tests',
      kind: 'execute',
      status: 'pending',
      rawInput: { command: 'vitest' },
    })
    session.transcript.append({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'PASS 12' } }],
    })
    // A worker/child update is never part of the main transcript tail.
    session.transcript.append({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'child-call',
      status: 'completed',
      _meta: { 'codebuddy.ai/parentToolCallId': 'parent-1' },
      content: [{ type: 'content', content: { type: 'text', text: 'hidden' } }],
    })
    // A replayed known call from an earlier turn is skipped.
    session.knownToolCalls?.add('old-call')
    session.transcript.append({ sessionUpdate: 'tool_call', toolCallId: 'old-call', title: 'Old', status: 'pending' })

    const base = [{ role: 'user' as const, source: { kind: 'user' }, content: [{ type: 'text' as const, text: 'Task' }] }]
    const messages = ntrAdvisorMessages(manager, 'dsh-1', base)
    expect(messages[0]).toBe(base[0])
    expect(messages).toHaveLength(4)
    expect(messages[1]).toEqual({
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'check the tests' },
        { type: 'text', text: 'Running the suite.' },
      ],
    })
    expect(messages[2]).toEqual({
      role: 'assistant',
      content: [{ type: 'tool-call', id: 'call-1', name: 'Run tests', arguments: '{"command":"vitest"}' }],
    })
    expect(messages[3]).toEqual({
      role: 'tool',
      toolCallId: 'call-1',
      isError: false,
      content: [{ type: 'text', text: 'PASS 12' }],
    })
    expect(JSON.stringify(messages)).not.toContain('child-call')
    expect(JSON.stringify(messages)).not.toContain('old-call')

    // Once committed, the tail is not repeated.
    commitNtrAdvisorTail(session, session.transcript.head)
    expect(ntrAdvisorMessages(manager, 'dsh-1', base)).toEqual(base)
  })

  it('merges adjacent streamed prose chunks so the uncommitted tail keeps the committed text', () => {
    const session = fakeSession()
    const manager = fakeManager(session)
    resetNtrAdvisorTail(session, session.transcript.head)
    session.transcript.append({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'think ' } })
    session.transcript.append({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'more' } })
    session.transcript.append({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Run ' } })
    session.transcript.append({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'tests.' } })
    expect(ntrAdvisorMessages(manager, 'dsh-1', [])).toEqual([{
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'think more' },
        { type: 'text', text: 'Run tests.' },
      ],
    }])
  })

  it('marks a failed tool result as an error and returns the base when no live turn exists', () => {
    const session = fakeSession()
    const manager = fakeManager(session)
    resetNtrAdvisorTail(session, session.transcript.head)
    session.transcript.append({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-fail',
      title: 'Bash',
      status: 'in_progress',
    })
    session.transcript.append({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-fail',
      status: 'failed',
      content: 'command failed',
    })
    const base = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Task' }] }]
    const messages = ntrAdvisorMessages(manager, 'dsh-1', base)
    expect(messages[0]).toBe(base[0])
    expect(messages[messages.length - 1]).toMatchObject({
      role: 'tool',
      toolCallId: 'call-fail',
      isError: true,
      content: [{ type: 'text', text: 'command failed' }],
    })
    expect(ntrAdvisorMessages(fakeManager(), 'dsh-1', base)).toEqual(base)
    expect(ntrAdvisorMessages(manager, 'other', base)).toEqual(base)
  })

  it('resets the committed cursor for a new prompt at the transcript head', () => {
    const session = fakeSession()
    const manager = fakeManager(session)
    resetNtrAdvisorTail(session, session.transcript.head)
    session.transcript.append({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'first' } })
    expect(ntrAdvisorMessages(manager, 'dsh-1', [])).toHaveLength(1)
    // A new controller starts after the old prompt: everything before head is old history.
    resetNtrAdvisorTail(session, session.transcript.head)
    expect(ntrAdvisorMessages(manager, 'dsh-1', [])).toEqual([])
    session.transcript.append({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'second' } })
    expect(ntrAdvisorMessages(manager, 'dsh-1', [])).toEqual([
      { role: 'assistant', content: [{ type: 'text', text: 'second' }] },
    ])
  })
})
