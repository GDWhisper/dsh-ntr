/**
 * NTR advisor trigger specs (stage 3): tool-call cadence, advice steering,
 * user-priority cancellation, late advice after a normal turn end (Q10),
 * per-turn budget and unconfigured-channel gating — driven through host events
 * and a fake LLM runtime (no subprocess).
 */
import { describe, expect, it } from 'vitest'
import { buildAdvisorRelayText } from '../src/impl.ts'
import type { AcpAdvisorSessionConfig } from '../src/protocol.ts'
import {
  advice,
  advisorLogs,
  confirmLatestPending,
  flush,
  makeHarness,
  makeSession,
  reviewingFrames,
  until,
} from './advisor-ntr-harness.ts'
import type { FakeAgent, FakeSession } from './advisor-ntr-harness.ts'

describe('AcpAdvisorService — NTR tool-call trigger and advice steering', () => {
  it('reviews after N filtered tool completions, sends the transcript tail, and steers the relay mid-turn', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    const state = await harness.service.sessionState(session.id)
    expect(state).toMatchObject({ eligible: true, visible: true, enabled: true, configured: true, ntr: true })

    harness.emitTool(session.id)
    harness.emitTool(session.id)
    await flush()
    expect(harness.llm.calls).toHaveLength(0)

    harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    expect(reviewingFrames(harness.events).some(frame => frame.active)).toBe(true)
    const call = harness.llm.calls[0].request as {
      system?: string
      messages: Array<{ content: Array<{ text?: string }> }>
    }
    expect(call.system).toContain('You are an advisor')
    const transcript = String(call.messages[0].content[0].text ?? '')
    expect(transcript).toContain('Keep the range 3-50.')
    expect(transcript).toContain('TAIL-EVIDENCE')

    harness.llm.calls[0].respond(advice('Restore the requested range.'))
    await until(() => agent.steered.length === 1)
    const relay = agent.steered[0] as { role: string; source: Record<string, unknown>; content: Array<{ text: string }> }
    expect(relay.role).toBe('user')
    expect(relay.source).toEqual({ kind: 'dsh-ntr', form: 'relay' })
    expect(relay.content[0].text).toBe(buildAdvisorRelayText('Restore the requested range.', 'mid'))
    expect(reviewingFrames(harness.events).at(-1)).toMatchObject({ active: false })
    const logs = advisorLogs(harness.events)
    expect(logs).toHaveLength(1)
    expect(logs[0].quiet).toBe(true)
    expect(logs[0].advisor?.outcome).toBe('advice')
  })

  it('keeps cumulative tool positions across successive cadence reviews', async () => {
    const harness = makeHarness({ settings: { reviewEveryToolCalls: 10 } })
    const session = makeSession()
    harness.add(session)
    harness.turnStart(session, 1)
    for (let review = 1; review <= 2; review += 1) {
      for (let tool = 0; tool < 10; tool += 1) harness.emitTool(session.id)
      await until(() => harness.llm.calls.length === review)
      expect((await harness.service.sessionState(session.id))?.review).toMatchObject({ turn: 1, toolCalls: review * 10 })
      harness.llm.calls[review - 1].respond(JSON.stringify({ verdict: 'no_concerns' }))
      await until(() => reviewingFrames(harness.events).filter(frame => !frame.active).length === review)
      await flush()
      expect((await harness.service.sessionState(session.id))?.activity?.[0]).toMatchObject({ turn: 1, toolCalls: review * 10, outcome: 'no_concerns' })
    }
    harness.dispose()
  })

  it('passes through NO_CONCERNS without steering or visible residue and resets the counter', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.llm.calls[0].respond('NO_CONCERNS')
    await flush()
    expect(agent.steered).toEqual([])
    const logs = advisorLogs(harness.events)
    expect(logs).toHaveLength(1)
    expect(logs[0].quiet).toBe(true)
    expect(logs[0].advisor?.outcome).toBe('no_concerns')

    // Reset after the review: two more tools are not due, the third is.
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    await flush()
    expect(harness.llm.calls).toHaveLength(1)
    harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 2)
  })

  it('times out a hung NTR review perceptibly, never steers, and resets the counter', async () => {
    const harness = makeHarness({ settings: { timeoutMs: 30 } })
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => advisorLogs(harness.events).length === 1)
    const logs = advisorLogs(harness.events)
    expect(logs[0].quiet).toBeUndefined()
    expect(logs[0].advisor?.outcome).toBe('timed_out')
    expect(agent.steered).toEqual([])
    expect(reviewingFrames(harness.events).at(-1)).toMatchObject({ active: false })
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    await flush()
    expect(harness.llm.calls).toHaveLength(1)
    harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 2)
  })

  it('coalesces a parallel batch crossing N into one review and ignores completions while it is in flight', async () => {
    const harness = makeHarness()
    const session = makeSession()
    harness.add(session)
    harness.turnStart(session, 1)
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    expect(harness.llm.calls).toHaveLength(1)
    harness.llm.calls[0].respond('NO_CONCERNS')
    await flush()
    // The counter reset when the review ended: the two in-flight completions do not trigger another.
    expect(harness.llm.calls).toHaveLength(1)
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    await flush()
    expect(harness.llm.calls).toHaveLength(1)
  })

  it('aborts an in-flight review on real user input, resets the cadence and never injects', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.userInput(agent)
    await flush()
    expect(agent.steered).toEqual([])
    expect(advisorLogs(harness.events)).toEqual([])
    // Count reset: two tools are not due, the third starts a fresh review.
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    await flush()
    expect(harness.llm.calls).toHaveLength(1)
    harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 2)
  })

  it('ignores its own relay insertion as user input', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.llm.calls[0].respond(advice('Fix it.'))
    await until(() => agent.steered.length === 1)
    // The host emits inbox/inserted for the steered relay; it must not abort/reset.
    harness.hostEvent('agent/inbox/inserted', { agent, message: { source: { kind: 'dsh-ntr', form: 'relay' } } })
    await flush()
    expect(advisorLogs(harness.events).filter(log => log.advisor?.outcome === 'advice')).toHaveLength(1)
  })

  it('cancels silently when the user stops the turn mid-review', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.turnEnd(session, 1, { kind: 'aborted', reason: { kind: 'user' } })
    await flush()
    expect(agent.steered).toEqual([])
    expect(advisorLogs(harness.events)).toEqual([])
  })

  it('holds late advice for confirmation and delivers a final-framed continuation after the normal turn end (Q10)', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.turnEnd(session, 1, { kind: 'completed' })
    agent.status = 'idle'
    await flush()
    harness.llm.calls[0].respond(advice('Still missing a boundary check.'))
    await until(() => advisorLogs(harness.events).some(log => log.advisor?.deliveryStatus === 'pending_confirmation'))
    // Late advice must not touch the main conversation before the user confirms.
    expect(agent.steered).toEqual([])
    await confirmLatestPending(harness, session)
    await until(() => agent.steered.length === 1)
    const relay = agent.steered[0] as { source: Record<string, unknown>; content: Array<{ text: string }> }
    expect(relay.source).toEqual({ kind: 'dsh-ntr', form: 'relay' })
    expect(relay.content[0].text).toBe(buildAdvisorRelayText('Still missing a boundary check.', 'final'))
  })

  it('drops late advice when the turn ended with an error or a new turn started', async () => {
    const errorHarness = makeHarness()
    const errorSession = makeSession()
    const errorAgent = errorHarness.add(errorSession)
    errorHarness.turnStart(errorSession, 1)
    for (let i = 0; i < 3; i += 1) errorHarness.emitTool(errorSession.id)
    await until(() => errorHarness.llm.calls.length === 1)
    errorHarness.turnEnd(errorSession, 1, { kind: 'error', error: { message: 'boom', code: 'X' } })
    errorAgent.status = 'idle'
    await flush()
    expect(errorAgent.steered).toEqual([])
    expect(advisorLogs(errorHarness.events)).toEqual([])

    const newTurnHarness = makeHarness()
    const newSession = makeSession()
    const newAgent = newTurnHarness.add(newSession)
    newTurnHarness.turnStart(newSession, 1)
    for (let i = 0; i < 3; i += 1) newTurnHarness.emitTool(newSession.id)
    await until(() => newTurnHarness.llm.calls.length === 1)
    newTurnHarness.turnEnd(newSession, 1, { kind: 'completed' })
    newTurnHarness.turnStart(newSession, 2)
    await flush()
    newTurnHarness.llm.calls[0].respond(advice('Too late now.'))
    await flush()
    expect(newAgent.steered).toEqual([])
    expect(advisorLogs(newTurnHarness.events).some(log => log.advisor?.outcome === 'advice')).toBe(false)
  })

  it('parks deferred settlement notices across a normal end while reviewing, restores them when late advice needs confirmation (Q4-b/Q10)', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const nextTurn: Array<{ id?: unknown; source?: { kind?: unknown } }> = [
      { id: 'settle-1', source: { kind: 'subagent-settled' } },
    ]
    const nextStep: unknown[] = []
    agent.inbox = {
      nextTurn,
      nextStep,
      remove(id: string) {
        const index = nextTurn.findIndex(message => message.id === id)
        if (index < 0) return false
        nextTurn.splice(index, 1)
        return true
      },
      append(target: 'next-turn' | 'next-step', message: unknown) {
        if (target === 'next-turn') nextTurn.push(message as { id?: unknown })
        else nextStep.push(message)
      },
    }
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    // A normal turn end while the review is in flight: the deferred notice is
    // parked so the host does not start its turn ahead of the late advice.
    harness.turnEnd(session, 1, { kind: 'completed' })
    agent.status = 'idle'
    expect(nextTurn).toEqual([])
    harness.llm.calls[0].respond(advice('Fix after delivery.'))
    await until(() => advisorLogs(harness.events).some(log => log.advisor?.deliveryStatus === 'pending_confirmation'))
    await flush()
    expect(agent.steered).toEqual([])
    expect(agent.sent).toContainEqual({
      message: { id: 'settle-1', source: { kind: 'subagent-settled' } },
      target: 'next-turn',
      wakeup: true,
    })
    expect(nextTurn.some(message => message.id === 'settle-1')).toBe(true)
    await confirmLatestPending(harness, session)
    await until(() => agent.steered.length === 1)
  })

  it('parks settlement notices that arrive after a normal turn end while the late review is still in flight', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const nextTurn: Array<{ id?: unknown; source?: { kind?: unknown } }> = []
    const nextStep: unknown[] = []
    agent.inbox = {
      nextTurn,
      nextStep,
      remove(id: string) {
        const index = nextTurn.findIndex(message => message.id === id)
        if (index < 0) return false
        nextTurn.splice(index, 1)
        return true
      },
      append(target: 'next-turn' | 'next-step', message: unknown) {
        if (target === 'next-turn') nextTurn.push(message as { id?: unknown })
        else nextStep.push(message)
      },
    }
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    // Normal end with nothing queued yet; the review stays in flight.
    harness.turnEnd(session, 1, { kind: 'completed' })
    agent.status = 'idle'
    // A settlement notice arrives AFTER turn/end and wakes the host for a
    // settlement-only turn; that turn must park the notice, not preempt advice.
    const settlement = { id: 'settle-late', source: { kind: 'subagent-settled' } }
    nextTurn.push(settlement)
    harness.turnStart(session, 2)
    nextTurn.length = 0 // host claims the batch into pre-step
    const decision = await harness.preStep(agent, 2, 1, [
      settlement,
      { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'ctx' }] },
    ])
    expect(decision).toEqual({ kind: 'enter', messages: [] })
    harness.turnEnd(session, 2, { kind: 'completed' })
    await flush()
    expect(agent.steered).toEqual([])
    harness.llm.calls[0].respond(advice('Late advice needs confirmation.'))
    await until(() => advisorLogs(harness.events).some(log => log.advisor?.deliveryStatus === 'pending_confirmation'))
    await flush()
    // Parked settlements are restored immediately while late advice waits for confirmation.
    expect(agent.sent).toContainEqual({ message: settlement, target: 'next-turn', wakeup: true })
    expect(agent.steered).toEqual([])
    await confirmLatestPending(harness, session)
    await until(() => agent.steered.length === 1)
    expect((agent.steered[0] as { content: Array<{ text: string }> }).content[0].text)
      .toBe(buildAdvisorRelayText('Late advice needs confirmation.', 'final'))
  })

  it('drops deferred advice when the user speaks during the synthetic settlement turn', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const nextTurn: Array<{ id?: unknown; source?: { kind?: unknown } }> = []
    agent.inbox = {
      nextTurn,
      nextStep: [],
      remove(id: string) {
        const index = nextTurn.findIndex(message => message.id === id)
        if (index < 0) return false
        nextTurn.splice(index, 1)
        return true
      },
      append(target: 'next-turn' | 'next-step', message: unknown) {
        if (target === 'next-turn') nextTurn.push(message as { id?: unknown })
      },
    }
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.turnEnd(session, 1, { kind: 'completed' })
    agent.status = 'idle'
    const settlement = { id: 'settle-defer', source: { kind: 'subagent-settled' } }
    nextTurn.push(settlement)
    harness.turnStart(session, 2)
    nextTurn.length = 0
    await harness.preStep(agent, 2, 1, [settlement])
    // The review resolves while the synthetic settlement turn is still active:
    // late advice waits for confirmation and is not injected automatically.
    harness.llm.calls[0].respond(advice('Deferred stale advice.'))
    await flush()
    expect(agent.steered).toEqual([])
    // The user speaks: the pending advice must be dropped (Q10 user priority).
    harness.userInput(agent)
    agent.status = 'idle'
    harness.turnEnd(session, 2, { kind: 'completed' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(agent.steered).toEqual([])
    expect(advisorLogs(harness.events).some(log => log.advisor?.outcome === 'advice' && log.advisor.deliveryStatus === 'dropped')).toBe(true)
    expect(agent.sent).toContainEqual({ message: settlement, target: 'next-turn', wakeup: true })
  })

  it('restores parked settlement notices when the review passes with no advice', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const nextTurn: Array<{ id?: unknown; source?: { kind?: unknown } }> = [
      { id: 'settle-2', source: { kind: 'subagent-settled' } },
    ]
    agent.inbox = {
      nextTurn,
      nextStep: [],
      remove(id: string) {
        const index = nextTurn.findIndex(message => message.id === id)
        if (index < 0) return false
        nextTurn.splice(index, 1)
        return true
      },
      append(target: 'next-turn' | 'next-step', message: unknown) {
        if (target === 'next-turn') nextTurn.push(message as { id?: unknown })
      },
    }
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.turnEnd(session, 1, { kind: 'completed' })
    expect(nextTurn).toEqual([])
    harness.llm.calls[0].respond('NO_CONCERNS')
    await until(() => nextTurn.length === 1)
    expect(nextTurn[0]).toMatchObject({ id: 'settle-2' })
    expect(agent.sent).toContainEqual({
      message: { id: 'settle-2', source: { kind: 'subagent-settled' } },
      target: 'next-turn',
      wakeup: true,
    })
  })

  it('keeps a late advice pending when the turn ends while there are no notices to park', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.turnEnd(session, 1, { kind: 'completed' })
    agent.status = 'idle'
    harness.llm.calls[0].respond(advice('Advice after end.'))
    await until(() => advisorLogs(harness.events).some(log => log.advisor?.deliveryStatus === 'pending_confirmation'))
    expect(agent.steered).toEqual([])
    expect(agent.sent).toEqual([])
    await confirmLatestPending(harness, session)
    await until(() => agent.steered.length === 1)
    expect(agent.sent).toEqual([])
  })

  it('caps interventions per user turn and resets the cap on real user input', async () => {
    const harness = makeHarness({ settings: { maxInterventions: 1 } })
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.llm.calls[0].respond(advice('First fix.'))
    await until(() => agent.steered.length === 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await flush()
    expect(harness.llm.calls).toHaveLength(1)

    harness.userInput(agent)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 2)
  })

  it('skips NTR reviews when the active channel is unconfigured and ignores non-root sessions', async () => {
    const acpHarness = makeHarness({
      settings: { channel: 'acp' },
    })
    const acpSession = makeSession()
    acpHarness.add(acpSession)
    acpHarness.turnStart(acpSession, 1)
    for (let i = 0; i < 3; i += 1) acpHarness.emitTool(acpSession.id)
    await flush()
    expect(acpHarness.llm.calls).toHaveLength(0)

    const subHarness = makeHarness()
    const sub = makeSession('sub-1')
    sub.header = { origin: 'subagent' }
    subHarness.add(sub)
    subHarness.emitTool(sub.id)
    subHarness.emitTool(sub.id)
    subHarness.emitTool(sub.id)
    await flush()
    expect(subHarness.llm.calls).toHaveLength(0)
  })
})

describe('AcpAdvisorService — NTR hardening mutations', () => {
  const settlement = (id = 'settle-1'): { id: string; source: { kind: string } } => ({ id, source: { kind: 'subagent-settled' } })

  function wireInbox(agent: FakeAgent) {
    const nextTurn: Array<{ id?: unknown; source?: { kind?: unknown } }> = []
    const nextStep: unknown[] = []
    agent.inbox = {
      nextTurn,
      nextStep,
      remove(id: string) {
        const index = nextTurn.findIndex(message => message.id === id)
        if (index < 0) return false
        nextTurn.splice(index, 1)
        return true
      },
      append(target: 'next-turn' | 'next-step', message: unknown) {
        if (target === 'next-turn') nextTurn.push(message as { id?: unknown })
        else nextStep.push(message)
      },
    }
    return { nextTurn, nextStep }
  }

  async function createPendingAdvice(
    harness: ReturnType<typeof makeHarness>,
    session: FakeSession,
    agent: FakeAgent,
    text = 'Late advice.',
  ): Promise<string> {
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.turnEnd(session, 1, { kind: 'completed' })
    agent.status = 'idle'
    await flush()
    harness.llm.calls[0].respond(advice(text))
    await until(() => advisorLogs(harness.events).some(log => log.advisor?.deliveryStatus === 'pending_confirmation'))
    const log = [...advisorLogs(harness.events)].reverse().find(entry => entry.advisor?.deliveryStatus === 'pending_confirmation')
    return String(log?.advisor?.reviewId ?? '')
  }

  it('falls back to inbox.append when agent.send throws while restoring parked settlements', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const inbox = wireInbox(agent)
    const notice = settlement()
    inbox.nextTurn.push(notice)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.turnEnd(session, 1, { kind: 'completed' })
    expect(inbox.nextTurn).toEqual([])
    agent.send = () => { throw new Error('send failed') }
    harness.llm.calls[0].respond('NO_CONCERNS')
    await flush()
    expect(inbox.nextTurn).toContainEqual(notice)
  })

  it('retains parked settlements when send and inbox.append both fail, then retries on a later review', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const inbox = wireInbox(agent)
    const notice = settlement()
    inbox.nextTurn.push(notice)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.turnEnd(session, 1, { kind: 'completed' })
    let fail = true
    const sent: Array<{ message: unknown; target: string; wakeup: boolean }> = []
    const append = agent.inbox!.append.bind(agent.inbox)
    agent.send = (message, target, wakeup) => {
      if (fail) throw new Error('send failed')
      sent.push({ message, target, wakeup })
    }
    agent.inbox!.append = (target, message) => {
      if (fail) throw new Error('append failed')
      append(target, message)
    }
    harness.llm.calls[0].respond('NO_CONCERNS')
    await flush()
    expect(sent).toEqual([])
    expect(inbox.nextTurn).toEqual([])

    fail = false
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 2)
    harness.llm.calls[1].respond('NO_CONCERNS')
    await flush()
    expect(sent).toContainEqual({ message: notice, target: 'next-turn', wakeup: true })
  })

  it('clears pending confirmation when a settlement turn ends abnormally', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const reviewId = await createPendingAdvice(harness, session, agent)
    const inbox = wireInbox(agent)
    inbox.nextTurn.push(settlement())
    harness.turnStart(session, 2)
    harness.turnEnd(session, 2, { kind: 'error', error: { message: 'boom', code: 'X' } })
    await flush()
    await harness.service.settleAdvice(session.id, reviewId, true)
    await flush()
    expect(agent.steered).toEqual([])
    expect(advisorLogs(harness.events).some(log => log.advisor?.outcome === 'advice' && log.advisor.deliveryStatus === 'dropped')).toBe(true)
  })

  it('aborts an in-flight review when a settlement turn ends abnormally', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const inbox = wireInbox(agent)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    const signal = (harness.llm.calls[0].request as { signal?: AbortSignal }).signal
    harness.turnEnd(session, 1, { kind: 'completed' })
    agent.status = 'idle'
    inbox.nextTurn.push(settlement())
    harness.turnStart(session, 2)
    harness.turnEnd(session, 2, { kind: 'aborted', reason: { kind: 'user' } })
    await flush()
    expect(signal?.aborted).toBe(true)
    expect((await harness.service.sessionState(session.id))?.review).toBeUndefined()
  })

  it('treats advice resolved during a live settlement turn as new advice instead of the old turn', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const oldReviewId = await createPendingAdvice(harness, session, agent, 'Late old advice.')
    expect(oldReviewId).not.toBe('')
    const inbox = wireInbox(agent)
    inbox.nextTurn.push(settlement())
    agent.status = 'running'
    harness.turnStart(session, 2)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 2)
    agent.status = 'idle'
    harness.turnEnd(session, 2, { kind: 'completed' })
    await flush()
    harness.llm.calls[1].respond(advice('New settlement advice.'))
    await until(() => advisorLogs(harness.events).some(log =>
      log.advisor?.deliveryStatus === 'pending_confirmation' && log.advisor.advice === 'New settlement advice.'))
    expect(agent.steered).toEqual([])
  })

  it('does not treat a context-only settlement batch as real user input', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const inbox = wireInbox(agent)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    const signal = (harness.llm.calls[0].request as { signal?: AbortSignal }).signal
    harness.turnEnd(session, 1, { kind: 'completed' })
    agent.status = 'idle'
    inbox.nextTurn.push(settlement())
    harness.turnStart(session, 2)
    await harness.preStep(agent, 2, 1, [
      { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'ctx' }] },
      { role: 'user', source: { kind: 'dsh-ntr', form: 'relay' }, content: [{ type: 'text', text: 'relay' }] },
    ])
    expect(signal?.aborted).toBe(false)
  })

  it('drops advice if the session disappears from the live store before delivery', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    harness.removeSession(session.id)
    harness.llm.calls[0].respond(advice('Should not arrive.'))
    await flush()
    expect(agent.steered).toEqual([])
    expect(advisorLogs(harness.events).some(log =>
      log.advisor?.outcome === 'advice' && log.advisor.deliveryStatus === 'dropped' && String(log.advisor.failureReason).includes('closed')))
      .toBe(true)
  })

  it('revokes pending confirmation when the host disposes the DSH session', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const reviewId = await createPendingAdvice(harness, session, agent)
    harness.hostEvent('session/disposed', session)
    await harness.service.settleAdvice(session.id, reviewId, true)
    await flush()
    expect(agent.steered).toEqual([])
    expect(advisorLogs(harness.events).some(log =>
      log.advisor?.outcome === 'advice' && log.advisor.deliveryStatus === 'dropped' && String(log.advisor.failureReason).includes('closed')))
      .toBe(true)
  })

  it('aborts an in-flight review and clears the overlay when the host disposes the DSH session', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    const signal = (harness.llm.calls[0].request as { signal?: AbortSignal }).signal
    harness.hostEvent('session/disposed', session)
    await flush()
    expect(signal?.aborted).toBe(true)
    expect(reviewingFrames(harness.events).at(-1)).toMatchObject({ active: false, dshSessionId: session.id })
    harness.llm.calls[0].respond(advice('Should not arrive.'))
    await flush()
    expect(agent.steered).toEqual([])
  })

  it('aborts an in-flight review when the host disposes the agent whose session is reviewed', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    const signal = (harness.llm.calls[0].request as { signal?: AbortSignal }).signal
    harness.hostEvent('agent/disposed', { agent })
    await flush()
    expect(signal?.aborted).toBe(true)
    expect(reviewingFrames(harness.events).at(-1)).toMatchObject({ active: false, dshSessionId: session.id })
  })

  it('revokes pending confirmation when the plugin hub closes a DSH-bound session', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const reviewId = await createPendingAdvice(harness, session, agent)
    harness.hub.broadcast({ type: 'session/closed', sessionId: 'acp-1', dshSessionId: session.id, reason: 'closed' })
    await harness.service.settleAdvice(session.id, reviewId, true)
    await flush()
    expect(agent.steered).toEqual([])
    expect(advisorLogs(harness.events).some(log =>
      log.advisor?.outcome === 'advice' && log.advisor.deliveryStatus === 'dropped' && String(log.advisor.failureReason).includes('closed')))
      .toBe(true)
  })

  it('aborts an in-flight review when the plugin hub closes a DSH-bound session', async () => {
    const harness = makeHarness()
    const session = makeSession()
    harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    const signal = (harness.llm.calls[0].request as { signal?: AbortSignal }).signal
    harness.hub.broadcast({ type: 'session/closed', sessionId: 'acp-1', dshSessionId: session.id, reason: 'closed' })
    await flush()
    expect(signal?.aborted).toBe(true)
  })

  it('does not treat the ACP session id in hub session/closed as a DSH session id', async () => {
    const harness = makeHarness()
    const session = makeSession()
    harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    const signal = (harness.llm.calls[0].request as { signal?: AbortSignal }).signal
    harness.hub.broadcast({ type: 'session/closed', sessionId: session.id, reason: 'closed' })
    await flush()
    expect(signal?.aborted).toBe(false)
    harness.llm.calls[0].respond('NO_CONCERNS')
    await flush()
  })

  it('cancels default-off session work when onSettingsChanged runs', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    const signal = (harness.llm.calls[0].request as { signal?: AbortSignal }).signal
    harness.settings.nativeDefaultEnabled = false
    harness.service.onSettingsChanged()
    await flush()
    expect(signal?.aborted).toBe(true)
  })

  it('cancels default-off pending advice when onSettingsChanged runs', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const reviewId = await createPendingAdvice(harness, session, agent)
    harness.settings.nativeDefaultEnabled = false
    harness.service.onSettingsChanged()
    const state = await harness.service.sessionState(session.id)
    expect(state?.activity?.some(item => item.delivery === 'pending_confirmation')).toBe(false)
    expect(state?.activity?.some(item => item.delivery === 'dropped')).toBe(true)
    await harness.service.settleAdvice(session.id, reviewId, true)
    await flush()
    expect(agent.steered).toEqual([])
  })

  it('cancels work when the active channel becomes unconfigured', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    harness.turnStart(session, 1)
    for (let i = 0; i < 3; i += 1) harness.emitTool(session.id)
    await until(() => harness.llm.calls.length === 1)
    const signal = (harness.llm.calls[0].request as { signal?: AbortSignal }).signal
    delete harness.settings.model
    harness.service.onSettingsChanged()
    await flush()
    expect(signal?.aborted).toBe(true)
  })

  it('re-checks switches after the awaited record read before counting a tool completion', async () => {
    let resolveRead!: (value: AcpAdvisorSessionConfig | undefined) => void
    const gate = new Promise<AcpAdvisorSessionConfig | undefined>(resolve => { resolveRead = resolve })
    const harness = makeHarness({ recordRead: () => gate })
    const session = makeSession()
    harness.add(session)
    harness.turnStart(session, 1)
    harness.emitTool(session.id)
    await flush()
    harness.settings.enabled = false
    resolveRead(undefined)
    await flush()
    expect((await harness.service.sessionState(session.id))?.cadenceCompleted).toBe(0)
    harness.settings.enabled = true
    harness.emitTool(session.id)
    harness.emitTool(session.id)
    await flush()
    expect(harness.llm.calls).toHaveLength(0)
  })

  it('duplicate settle with accept=false clears pending and a later accept never steers', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const reviewId = await createPendingAdvice(harness, session, agent)
    await harness.service.settleAdvice(session.id, reviewId, false)
    await harness.service.settleAdvice(session.id, reviewId, false)
    await harness.service.settleAdvice(session.id, reviewId, true)
    await flush()
    expect(agent.steered).toEqual([])
    expect(advisorLogs(harness.events).some(log =>
      log.advisor?.outcome === 'advice' && log.advisor.deliveryStatus === 'dropped' && log.advisor.failureReason === 'rejected by user'))
      .toBe(true)
    expect(advisorLogs(harness.events).some(log =>
      log.advisor?.outcome === 'advice' && log.advisor.deliveryStatus === 'injected')).toBe(false)
  })

  it('duplicate settle calls with accept=true steer only once', async () => {
    const harness = makeHarness()
    const session = makeSession()
    const agent = harness.add(session)
    const reviewId = await createPendingAdvice(harness, session, agent)
    await Promise.all([
      harness.service.settleAdvice(session.id, reviewId, true),
      harness.service.settleAdvice(session.id, reviewId, true),
    ])
    await harness.service.settleAdvice(session.id, reviewId, true)
    await flush()
    expect(agent.steered).toHaveLength(1)
    expect(advisorLogs(harness.events).filter(log =>
      log.advisor?.outcome === 'advice' && log.advisor.deliveryStatus === 'injected')).toHaveLength(1)
  })
})

describe('NTR advisor on-demand consultation (tool mode)', () => {
  it('feeds the uncommitted ACP transcript tail into the consultation prompt', async () => {
    const harness = makeHarness({
      settings: { mode: 'tool' },
      tail: [{ role: 'assistant', content: [{ type: 'text', text: 'LIVE-TAIL-EVIDENCE' }] }],
    })
    const session = makeSession('ntr-tool')
    const agent = harness.add(session)
    const pending = harness.service.consult(session)
    await until(() => harness.llm.calls.length === 1)
    const request = harness.llm.calls[0].request
    expect(String(request.system)).toContain('Write your advice in this order:')
    const serialized = JSON.stringify(request.messages)
    expect(serialized).toContain('LIVE-TAIL-EVIDENCE')
    expect(serialized).toContain('Keep the range 3-50.')
    harness.llm.calls[0].respond('Requirements: keep the range.\nRisks: none.\nEarlier advice: none.')
    await expect(pending).resolves.toBe('Requirements: keep the range.\nRisks: none.\nEarlier advice: none.')
    expect(agent.steered).toEqual([])
    expect(harness.llm.calls).toHaveLength(1)
  })
})
