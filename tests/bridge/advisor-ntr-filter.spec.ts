/**
 * Turn-stream-side NTR advisor seams: the filtered tool-completion observer
 * (child/ambient/replay/duplicate/non-final excluded) and the tail cursor
 * staying on a finished segment until the host actually commits it.
 */
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { BridgeManager, ntrAdvisorMessages, setNtrAdvisorToolObserver } from '../../src/bridge.ts'
import { EventHub, Transcript } from '../../src/impl.ts'
import { TurnStreamController } from '../../src/bridge/turn-stream.ts'
import type { LiveSession } from '../../src/bridge/live-session.ts'
import { createDrainLedger, startDrain } from '../../src/bridge/drain-record.ts'
import { def } from './harness.ts'

function rig() {
  const hub = new EventHub()
  const manager = new BridgeManager(
    [{ ...def, id: 'replay' }],
    hub,
    500,
    `${tmpdir()}/acp-advisor-ntr-${Date.now()}-${Math.random().toString(36).slice(2)}.json`,
    undefined,
    false,
  )
  const session: LiveSession = {
    sessionId: 'advisor-ntr-host',
    agentId: 'replay',
    acpSessionId: 'advisor-ntr-acp',
    cwd: tmpdir(),
    dshSessionId: 'dsh-advisor-ntr',
    running: true,
    turnSeq: 1,
    lifecycle: 'live',
    lastAgentActivityAt: Date.now(),
    activeToolCalls: new Set<string>(),
    knownToolCalls: new Set<string>(),
    transcript: new Transcript(1_000),
    drains: startDrain(createDrainLedger(), 'amb-1', 1, 1, true),
  }
  const controller = new TurnStreamController(manager, hub, session, 'advisor-ntr-turn', () => {}, () => {})
  session.turnController = controller
  const notifications: string[] = []
  const disposeObserver = setNtrAdvisorToolObserver(manager, id => { notifications.push(id) })
  const feed = (update: Record<string, unknown>): number => {
    const seq = session.transcript.append(update)
    hub.broadcast({ type: 'session/update', sessionId: session.sessionId, seq, update: update as SessionUpdate })
    return seq
  }
  const teardown = async () => {
    disposeObserver()
    controller.dispose()
    await manager.shutdownAll()
  }
  return { manager, session, controller, feed, notifications, teardown }
}

describe('NTR advisor tool-completion filtering', () => {
  it('notifies once per parent final call id and ignores child, ambient, replay, phantom and duplicate frames', async () => {
    const r = rig()
    try {
      r.controller.startSegment()
      // Non-final announce does not count.
      r.feed({ sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'first', status: 'pending', rawInput: { command: 'a' } })
      // Final completion counts once.
      r.feed({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'A' } }] })
      // Duplicate final frame for the same callId does not count again.
      r.feed({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed' })
      // Worker/child tool frames are filtered before the card logic.
      r.feed({
        sessionUpdate: 'tool_call', toolCallId: 'child-call', title: 'child', status: 'completed',
        _meta: { 'codebuddy.ai/parentToolCallId': 'parent-1' },
      })
      // Ambient/background drain tool frames are filtered.
      r.feed({
        sessionUpdate: 'tool_call', toolCallId: 'drain-call', title: 'drain', status: 'completed',
        _meta: { 'codebuddy.ai/requestId': 'amb-1' },
      })
      // A known replayed call (Antigravity previous turn) is filtered.
      r.session.knownToolCalls?.add('old-call')
      r.feed({ sessionUpdate: 'tool_call', toolCallId: 'old-call', title: 'old', status: 'completed' })
      // A bare status-only completion for an unannounced call is a phantom.
      r.feed({ sessionUpdate: 'tool_call_update', toolCallId: 'ghost', status: 'completed' })
      // A single-frame call that announces and completes counts.
      r.feed({ sessionUpdate: 'tool_call', toolCallId: 'call-2', title: 'second', status: 'completed', rawInput: { command: 'b' } })
      // An active announced call completed by a status-only update counts.
      r.feed({ sessionUpdate: 'tool_call', toolCallId: 'call-3', title: 'third', status: 'pending', rawInput: { command: 'c' } })
      r.feed({ sessionUpdate: 'tool_call_update', toolCallId: 'call-3', status: 'completed' })
      expect(r.notifications).toEqual([
        'dsh-advisor-ntr',
        'dsh-advisor-ntr',
        'dsh-advisor-ntr',
      ])
    } finally {
      await r.teardown()
    }
  })
})

describe('NTR advisor transcript tail cursor', () => {
  it('keeps a finished segment in the tail until the next host step starts and commits it', async () => {
    const r = rig()
    try {
      r.manager.rememberTurnStream('dsh-advisor-ntr', r.controller)
      r.controller.startSegment()
      r.feed({ sessionUpdate: 'tool_call', toolCallId: 'card-1', title: 'Run command', status: 'in_progress', rawInput: { command: 'echo hi' } })
      r.feed({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'cut text' } })
      // The card-bearing segment finished, but the host has not committed its
      // assistant message yet: the advisor tail must still carry the card.
      expect(JSON.stringify(ntrAdvisorMessages(r.manager, 'dsh-advisor-ntr', []))).toContain('Run command')
      // The next driver step starts AFTER the host committed that message: the
      // cursor advances and the previous segment leaves the tail.
      r.controller.startSegment()
      const after = JSON.stringify(ntrAdvisorMessages(r.manager, 'dsh-advisor-ntr', []))
      expect(after).not.toContain('Run command')
      expect(after).toContain('cut text')
    } finally {
      await r.teardown()
    }
  })
})
