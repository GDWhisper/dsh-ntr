/**
 * The extracted expiry path (`src/bridge/expired-ask.ts`).
 *
 * A question and an approval share the wire method but not the answer: an
 * approval is answered by option KIND (`allow_always` first), an Antigravity
 * question by the agent's ORDER (`first`) or not at all (`cancel`, the default),
 * and a CodeBuddy question by its OWN labels — delivered over a private
 * extension method, never through the approval options at all.
 *
 * Driving the module directly keeps this about the decision and the frames — the
 * spawn-level pipeline is covered by the approval suites.
 */

import { describe, expect, it } from 'vitest'
import { AgentBridge } from '../../src/bridge.ts'
import {
  expireAsk, expiredChatLine, permissionChatLine, settleExpiredAsk,
  type ExpiredAskHost, type ExpiredAskInput,
} from '../../src/bridge/expired-ask.ts'
import { questionAskKindOf } from '../../src/bridge/question-ask.ts'
import { EventHub, permissionReplayFrames } from '../../src/impl.ts'
import type { LiveSession } from '../../src/bridge/turn-stream.ts'
import type {
  AcpAgentDef, AcpEvent, AcpDelegatePolicy, PermissionAnswers, PermissionQuestionView,
} from '../../src/protocol.ts'
import type { RequestPermissionResponse } from '@agentclientprotocol/sdk'

const OPTIONS = [
  { optionId: 'allow1', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'always1', name: 'Always Allow', kind: 'allow_always' },
]

/**
 * A session whose host-minted id and ACP id DIFFER, as they always do in
 * production (`LiveSession.sessionId` is a host UUID; `acpSessionId` is what the
 * agent returned from `session/new`). Keeping them distinct is what makes a
 * wrong-id send visible instead of coincidentally working.
 */
function fakeSession(): LiveSession {
  return { sessionId: 'sess-1', acpSessionId: 'acp-sess-1', lastAgentActivityAt: 0 } as unknown as LiveSession
}

type Deliver = (input: { sessionId: string; toolCallId: string; answers: PermissionAnswers }) => Promise<boolean>

/**
 * A host whose private-extension sender records what it was asked to deliver.
 *
 * `sendAnswer` is the sender the REAL bridge supplies (a connection request
 * function), so the fake one has to answer the same call shape — including the
 * method name, because that name is the undocumented dependency under test.
 */
function capture(deliver?: Deliver): { hub: EventHub; events: AcpEvent[]; host: ExpiredAskHost; sent: SentAnswer[] } {
  const hub = new EventHub()
  const events: AcpEvent[] = []
  const sent: SentAnswer[] = []
  hub.subscribe(event => { events.push(event) })
  const sendAnswer = deliver === undefined
    ? undefined
    : async (_method: string, params: Record<string, unknown>) => {
      const payload = params as unknown as { sessionId: string; toolCallId: string; answers: PermissionAnswers }
      sent.push({ sessionId: payload.sessionId, toolCallId: payload.toolCallId, answers: payload.answers })
      return { resolved: await deliver(payload) }
    }
  return {
    hub,
    events,
    sent,
    host: { agentId: 'cb', hub, ...(sendAnswer === undefined ? {} : { sendAnswer }) },
  }
}

type SentAnswer = { sessionId: string; toolCallId: string; answers: PermissionAnswers }

/** An approval-shaped input; each case overrides only what it is about. */
function input(host: ExpiredAskHost, over: Partial<ExpiredAskInput> = {}): ExpiredAskInput {
  return {
    host,
    session: fakeSession(),
    mode: 'wait',
    toolCall: { toolCallId: 'call_0' },
    options: OPTIONS,
    timeoutMs: 300_000,
    askKind: 'approval',
    questionTimeoutMode: 'cancel',
    ...over,
  }
}

function expiredFrame(events: AcpEvent[]): Extract<AcpEvent, { type: 'permission/expired' }> | undefined {
  return events.find((event): event is Extract<AcpEvent, { type: 'permission/expired' }> => event.type === 'permission/expired')
}

function notices(events: AcpEvent[]): Array<Extract<AcpEvent, { type: 'agent/notice' }>> {
  return events.filter((event): event is Extract<AcpEvent, { type: 'agent/notice' }> => event.type === 'agent/notice')
}

describe('expired Antigravity question asks', () => {
  it('sends the FIRST option in `first` mode and names it', async () => {
    const { events, host } = capture()
    const outcome = await expireAsk(input(host, {
      askKind: 'question',
      questionTimeoutMode: 'first',
      toolCall: { toolCallId: 'interaction_1', title: 'Which approach?' },
    }))

    // `pickAutoOption` would have chosen `always1` (allow_always); a question
    // takes the agent's own order instead.
    expect(outcome).toEqual({ outcome: 'selected', optionId: 'allow1' })
    expect(expiredFrame(events)).toMatchObject({
      askKind: 'question',
      optionName: 'Allow once',
      outcome: { outcome: 'selected', optionId: 'allow1' },
    })
    expect(notices(events)).toHaveLength(1)
    expect(notices(events)[0]?.text).toContain('question for "Which approach?"')
    expect(notices(events)[0]?.text).toContain('answered "Allow once"')
  })

  it('cancels in the default mode and never answers for the user', async () => {
    const { events, host } = capture()
    const outcome = await expireAsk(input(host, {
      askKind: 'question',
      toolCall: { toolCallId: 'interaction_2', title: 'Which approach?' },
    }))

    expect(outcome).toEqual({ outcome: 'cancelled' })
    expect(expiredFrame(events)).toMatchObject({ askKind: 'question', outcome: { outcome: 'cancelled' } })
    expect(expiredFrame(events)).not.toHaveProperty('optionName')
    expect(notices(events)).toHaveLength(1)
    expect(notices(events)[0]?.text).toContain('cancelled, not answered for you')
  })

  it('degrades to cancel when a question has no usable option', async () => {
    const { events, host } = capture()
    const outcome = await expireAsk(input(host, {
      askKind: 'question',
      questionTimeoutMode: 'first',
      toolCall: { toolCallId: 'interaction_3' },
      options: [{ optionId: '', name: 'Broken', kind: 'allow_once' }],
      timeoutMs: 1_000,
    }))
    expect(outcome).toEqual({ outcome: 'cancelled' })
    expect(expiredFrame(events)).toMatchObject({ askKind: 'question', outcome: { outcome: 'cancelled' } })
  })

  it('settles a delegated question at once without inventing an answer', async () => {
    const { events, host } = capture()
    const response = await settleExpiredAsk(input(host, {
      askKind: 'question',
      toolCall: { toolCallId: 'interaction_4' },
      timeoutMs: 0,
    }))
    expect(response).toEqual({ outcome: { outcome: 'cancelled' } })
    // "was not waited for" is the arrival path's own wording, not "timed out".
    expect(notices(events)[0]?.text).toContain('was not waited for')
  })
})

describe('expired structured (CodeBuddy) question asks', () => {
  const QUESTIONS: PermissionQuestionView[] = [{
    question: 'Which bug should I fix first?',
    header: 'Priority',
    options: [{ label: 'Crash on save' }, { label: 'Slow list' }],
  }]

  it('delivers its OWN label over the extension and reports `answered`', async () => {
    const { events, host, sent } = capture(async () => true)

    const outcome = await expireAsk(input(host, {
      askKind: 'question',
      questionTimeoutMode: 'first',
      questions: QUESTIONS,
      reason: QUESTIONS[0]!.question,
      toolCall: { toolCallId: 'call_abc', rawInput: { questions: [] } },
      timeoutMs: 5_000,
    }))

    // The label, NOT `allow1` / `always1`: a question's answer is never one of
    // the approval options.
    expect(outcome).toEqual({
      outcome: 'answered',
      answers: { q_0: 'Crash on save', 'Which bug should I fix first?': 'Crash on save' },
    })
    // The ACP session id, not the host-minted one — the agent has never seen
    // the latter (`fakeSession` deliberately gives them different values).
    expect(sent).toEqual([{
      sessionId: 'acp-sess-1',
      toolCallId: 'call_abc',
      answers: { q_0: 'Crash on save', 'Which bug should I fix first?': 'Crash on save' },
    }])
    expect(expiredFrame(events)).toMatchObject({
      askKind: 'question',
      optionName: 'Crash on save',
      outcome: { outcome: 'answered' },
    })
    // The question names itself: `permissionToolName` would say "DeferExecuteTool".
    expect(notices(events)[0]?.text).toContain('question for "Which bug should I fix first?"')
    expect(notices(events)[0]?.text).toContain('answered "Crash on save"')
  })

  it('never answers a multi-question form on the user behalf', async () => {
    const { events, host } = capture(async () => { throw new Error('must not be called') })
    const outcome = await expireAsk(input(host, {
      askKind: 'question',
      questionTimeoutMode: 'first',
      questions: [QUESTIONS[0]!, { ...QUESTIONS[0]!, question: 'And then?' }],
      toolCall: { toolCallId: 'call_multi' },
    }))
    // Answering the first of three would leave the agent waiting for the rest.
    expect(outcome).toEqual({ outcome: 'cancelled' })
    expect(notices(events)[0]?.text).toContain('cancelled, not answered for you')
  })

  it('degraded to cancel when the extension refuses the delivery', async () => {
    const { events, host } = capture(async () => false)
    const outcome = await expireAsk(input(host, {
      askKind: 'question',
      questionTimeoutMode: 'first',
      questions: QUESTIONS,
      toolCall: { toolCallId: 'call_fail' },
    }))
    // The agent never received it, so nothing may claim it was answered.
    expect(outcome).toEqual({ outcome: 'cancelled' })
    expect(expiredFrame(events)).toMatchObject({ outcome: { outcome: 'cancelled' } })
    expect(notices(events)[0]?.text).toContain('cancelled, not answered for you')
  })

  it('never calls the extension under `cancel`, even with a readable form', async () => {
    let called = false
    const { host } = capture(async () => { called = true; return true })
    const outcome = await expireAsk(input(host, {
      askKind: 'question',
      questions: QUESTIONS,
      toolCall: { toolCallId: 'call_cancel' },
    }))
    expect(outcome).toEqual({ outcome: 'cancelled' })
    expect(called).toBe(false)
  })

  it('keeps the reason on the expired frame so the chat line can name the ask', async () => {
    const { events, host } = capture()
    await expireAsk(input(host, {
      askKind: 'question',
      questions: QUESTIONS,
      reason: QUESTIONS[0]!.question,
      toolCall: { toolCallId: 'call_reason' },
    }))
    expect(expiredFrame(events)?.reason).toBe('Which bug should I fix first?')
  })

  it('stays silent when the user answers during the delivery window', async () => {
    // The expiry awaits a network round-trip; the user can click in it. Their
    // answer wins, and NOTHING may be announced — a `permission/expired` here
    // would invent a timeout that decided nothing and overwrite their choice.
    let pending = true
    const { events, host } = capture(async () => {
      pending = false
      return true
    })
    const outcome = await expireAsk(input(
      { ...host, isPending: () => pending },
      {
        askKind: 'question',
        questionTimeoutMode: 'first',
        questions: QUESTIONS,
        reason: QUESTIONS[0]!.question,
        toolCall: { toolCallId: 'call_race' },
      },
    ))
    expect(outcome).toBeUndefined()
    expect(expiredFrame(events)).toBeUndefined()
    expect(notices(events)).toHaveLength(0)
  })

  it('never sends a second answer while a click is already delivering', async () => {
    // The shared mutex: a click owns `inflight`, so the expiry must send NOTHING
    // and announce NOTHING. Two answers on the wire for one ask would leave the
    // agent holding whichever arrived first.
    let delivered = 0
    const { events, host } = capture(async () => { delivered += 1; return true })
    const outcome = await expireAsk(input(
      { ...host, requestId: 'req-1', inflight: new Set(['req-1']) },
      {
        askKind: 'question',
        questionTimeoutMode: 'first',
        questions: QUESTIONS,
        toolCall: { toolCallId: 'call_busy' },
      },
    ))
    expect(delivered).toBe(0)
    expect(outcome).toBeUndefined()
    expect(expiredFrame(events)).toBeUndefined()
    expect(notices(events)).toHaveLength(0)
  })

  it('lets two concurrent delegated questions answer independently', async () => {
    // The arrival path has NO ledger entry, so it must not take a mutex key:
    // sharing one (e.g. the empty string) would make two delegated questions
    // arriving at once lock each other out, and one would never be answered.
    const seen: string[] = []
    const { host } = capture(async () => { seen.push('sent'); return true })
    const both = await Promise.all([
      expireAsk(input(host, {
        askKind: 'question',
        questionTimeoutMode: 'first',
        questions: QUESTIONS,
        toolCall: { toolCallId: 'call_d1' },
        timeoutMs: 0,
      })),
      expireAsk(input(host, {
        askKind: 'question',
        questionTimeoutMode: 'first',
        questions: QUESTIONS,
        toolCall: { toolCallId: 'call_d2' },
        timeoutMs: 0,
      })),
    ])
    expect(seen).toHaveLength(2)
    expect(both.every(outcome => outcome?.outcome === 'answered')).toBe(true)
  })

  it('stays silent on the CANCEL rung while a click is delivering', async () => {
    // Not just the `first` rung: a `cancel`-rung expiry fires while the click's
    // answer is on the wire. Settling then would tell the conversation "timed
    // out, cancelled" for an ask the agent is about to answer on the human's
    // behalf, and the card would vanish as their choice took effect.
    const { events, host } = capture(async () => true)
    const inflight = new Set(['req-c'])
    const outcome = await expireAsk(input(
      { ...host, requestId: 'req-c', inflight },
      {
        askKind: 'question',
        questionTimeoutMode: 'cancel',
        questions: QUESTIONS,
        toolCall: { toolCallId: 'call_c' },
        timeoutMs: 0,
      },
    ))
    expect(outcome).toBeUndefined()
    expect(expiredFrame(events)).toBeUndefined()
    expect(notices(events)).toHaveLength(0)
  })
})

describe('expired approval asks (regression)', () => {
  it('keeps the kind-priority answer and the approval frame shape', async () => {
    const { events, host } = capture()
    const outcome = await expireAsk(input(host, {
      mode: 'auto',
      toolCall: { toolCallId: 'call_1', title: 'mock dangerous operation' },
      timeoutMs: 2_000,
    }))

    expect(outcome).toEqual({ outcome: 'selected', optionId: 'always1' })
    expect(expiredFrame(events)).toMatchObject({ optionName: 'Always Allow' })
    // No question fields on an approval frame: the old shape, byte for byte.
    expect(expiredFrame(events)).not.toHaveProperty('askKind')
    expect(notices(events)[0]?.text).toContain('permission request for "mock dangerous operation"')
    expect(notices(events)[0]?.text).toContain('answered "Always Allow"')
  })

  it('refuses in `abort` with the original wording', async () => {
    const { events, host } = capture()
    const outcome = await expireAsk(input(host, {
      mode: 'abort',
      toolCall: { toolCallId: 'call_2' },
      timeoutMs: 2_000,
    }))
    expect(outcome).toEqual({ outcome: 'cancelled' })
    expect(notices(events)[0]?.text).toContain('timed out after 2s; refused')
  })
})

describe('questionAskKindOf gate and chat prose lines', () => {
  const agyDef: AcpAgentDef = { id: 'agy', command: 'agy', args: ['acp'] }
  const cbDef: AcpAgentDef = { id: 'cb', command: 'codebuddy', args: ['--acp'] }
  const otherDef: AcpAgentDef = { id: 'oc', command: 'opencode', args: ['acp'] }

  it('recognizes `interaction_` only on Antigravity bridges', () => {
    expect(questionAskKindOf(agyDef, { toolCallId: 'interaction_1234abcd' })).toBe('question')
    expect(questionAskKindOf(agyDef, { toolCallId: 'call_1' })).toBe('approval')
    expect(questionAskKindOf(otherDef, { toolCallId: 'interaction_1234abcd' })).toBe('approval')
    // CodeBuddy is gated on its own payload, never on the id prefix.
    expect(questionAskKindOf(cbDef, { toolCallId: 'interaction_1234abcd' })).toBe('approval')
  })

  it('recognizes CodeBuddy`s own question payload in both wrapper shapes', () => {
    const bare = {
      toolCallId: 'call_1',
      _meta: { 'codebuddy.ai/toolName': 'AskUserQuestion' },
      rawInput: { questions: [{ question: 'Which?', options: [{ label: 'A' }] }] },
    }
    const wrapped = {
      toolCallId: 'call_2',
      _meta: { 'codebuddy.ai/toolName': 'DeferExecuteTool' },
      rawInput: { toolName: 'AskUserQuestion', params: { questions: [{ question: 'Which?', options: [{ label: 'A' }] }] } },
    }
    expect(questionAskKindOf(cbDef, bare)).toBe('question')
    expect(questionAskKindOf(cbDef, wrapped)).toBe('question')
    // A plain approval on the same agent stays an approval.
    expect(questionAskKindOf(cbDef, { toolCallId: 'call_3', rawInput: { command: 'rm -rf /' } })).toBe('approval')
    // …and a non-CodeBuddy bridge never reads the payload, however it looks.
    expect(questionAskKindOf(otherDef, bare)).toBe('approval')
    expect(questionAskKindOf(agyDef, bare)).toBe('approval')
  })

  it('formats question request and expiry lines apart from approvals', () => {
    const req = permissionChatLine({
      type: 'permission/request',
      requestId: 'r1',
      sessionId: 's1',
      dshSessionId: 'chat-1',
      toolCall: { toolCallId: 'interaction_1', title: 'Which approach?' },
      toolName: 'Which approach?',
      reason: 'Choose deployment mode',
      options: OPTIONS,
      timeoutMode: 'wait',
      deadlineAt: Date.now() + 10_000,
      askKind: 'question',
      questionTimeoutMode: 'first',
      autoOptionName: 'Allow once',
    })
    expect(req).toContain('❓ [Question: Choose deployment mode]')
    expect(req).toContain('"Allow once" is sent automatically')

    const exp = expiredChatLine({
      toolCall: { toolCallId: 'interaction_1', title: 'Which approach?' },
      timeoutMs: 10_000,
      outcome: { outcome: 'cancelled' },
      askKind: 'question',
    })
    expect(exp).toContain('❓ [Question: Which approach?]')
    expect(exp).toContain('cancelled, not answered for you')

    const approvalExp = expiredChatLine({
      toolCall: { toolCallId: 'call_1', title: 'Edit file' },
      timeoutMs: 10_000,
      outcome: { outcome: 'cancelled' },
    })
    expect(approvalExp).toContain('🔐 [Permission Required: Edit file]')
    expect(approvalExp).toContain('; refused')
  })

  it('reads a structured `answered` expiry as an answer, not a refusal', () => {
    // `answered` carries no optionId, so a two-arm reader would call this
    // "refused" and tell the user their question was cancelled.
    const line = expiredChatLine({
      toolCall: { toolCallId: 'call_1' },
      reason: 'Which bug should I fix first?',
      timeoutMs: 10_000,
      outcome: { outcome: 'answered', answers: { q_0: 'Crash on save' } },
      optionName: 'Crash on save',
      askKind: 'question',
    })
    expect(line).toContain('❓ [Question: Which bug should I fix first?]')
    expect(line).toContain('answered "Crash on save"')
    expect(line).not.toContain('cancelled')
  })
})

describe('AgentBridge.handlePermissionRequest for questions', () => {
  const agyDef: AcpAgentDef = { id: 'agy', command: 'agy', args: ['acp'] }

  function bridgeWithSession(tuning: {
    permissionTimeoutMode?: 'abort' | 'auto' | 'wait'
    permissionTimeoutMs?: number
    elicitationTimeoutMs?: number
    questionTimeoutMode?: 'cancel' | 'first'
    permissionPolicy?: AcpDelegatePolicy
  }, def: AcpAgentDef = agyDef) {
    const { hub, events } = capture()
    const bridge = new AgentBridge(def, hub, 500, () => {}, undefined, undefined, tuning)
    const session = {
      sessionId: 'sess-q',
      agentId: def.id,
      acpSessionId: 'acp-q',
      cwd: 'M:/Coding/dsh-ntr',
      running: true,
      lifecycle: 'live',
      dshSessionId: tuning.permissionPolicy === undefined ? 'chat-q' : undefined,
      lastAgentActivityAt: 0,
      permissionPolicy: tuning.permissionPolicy,
    } as unknown as LiveSession
    ;(bridge as unknown as { acpIndex: Map<string, LiveSession> }).acpIndex.set('acp-q', session)
    const ask = (toolCall: unknown) =>
      (bridge as unknown as {
        handlePermissionRequest: (id: string, tc: unknown, opts: typeof OPTIONS) => Promise<RequestPermissionResponse>
      }).handlePermissionRequest('acp-q', toolCall, OPTIONS)
    return { bridge, hub, events, ask }
  }

  it('never skips card creation under approval `auto` + 0 and matches replay frames byte-for-byte', async () => {
    const { bridge, events, ask } = bridgeWithSession({
      permissionTimeoutMode: 'auto',
      permissionTimeoutMs: 0,
      elicitationTimeoutMs: 60_000,
      questionTimeoutMode: 'first',
    })
    const pending = ask({ toolCallId: 'interaction_deadbeef', title: 'Pick one' })
    const live = events.find((e): e is Extract<AcpEvent, { type: 'permission/request' }> => e.type === 'permission/request')
    expect(live).toBeDefined()
    expect(live).toMatchObject({
      askKind: 'question',
      questionTimeoutMode: 'first',
      autoOptionName: 'Allow once',
    })
    expect(live?.deadlineAt).toBeTypeOf('number')

    const replayed = permissionReplayFrames(bridge.permissions.pendingViews())
    expect(replayed).toHaveLength(2)
    expect(replayed[0]).toEqual(live)
    expect(replayed[1]).toMatchObject({ type: 'permission/synced', requestIds: [live!.requestId] })

    expect(bridge.permissions.respond(live!.requestId, { outcome: 'selected', optionId: 'always1' })).toBe(true)
    await expect(pending).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'always1' } })
  })

  it('fires the `first` expiry timer on a real ask and ignores zero-window expiry', async () => {
    const fast = bridgeWithSession({
      permissionTimeoutMode: 'wait',
      elicitationTimeoutMs: 25,
      questionTimeoutMode: 'first',
    })
    await expect(fast.ask({ toolCallId: 'interaction_timer1', title: 'Pick one' })).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'allow1' },
    })
    expect(fast.events.find(e => e.type === 'permission/expired')).toMatchObject({
      askKind: 'question',
      optionName: 'Allow once',
      outcome: { outcome: 'selected', optionId: 'allow1' },
    })

    const unlimited = bridgeWithSession({
      permissionTimeoutMode: 'auto',
      permissionTimeoutMs: 10,
      elicitationTimeoutMs: 0,
      questionTimeoutMode: 'first',
    })
    const pending = unlimited.ask({ toolCallId: 'interaction_nolimit', title: 'Wait forever' })
    await new Promise(resolve => setTimeout(resolve, 40))
    const live = unlimited.events.find((e): e is Extract<AcpEvent, { type: 'permission/request' }> => e.type === 'permission/request')
    expect(live?.deadlineAt).toBeUndefined()
    expect(live).not.toHaveProperty('questionTimeoutMode')
    expect(live).not.toHaveProperty('autoOptionName')
    expect(unlimited.events.some(e => e.type === 'permission/expired')).toBe(false)
    unlimited.bridge.permissions.respond(live!.requestId, { outcome: 'cancelled' })
    await expect(pending).resolves.toEqual({ outcome: { outcome: 'cancelled' } })
  })

  it('settles delegated sessions immediately under both `cancel` and `first`', async () => {
    const cancelDelegated = bridgeWithSession({
      elicitationTimeoutMs: 0,
      questionTimeoutMode: 'cancel',
      permissionPolicy: { mode: 'auto', windowMs: 0, preferOnce: true },
    })
    await expect(cancelDelegated.ask({ toolCallId: 'interaction_del_c', title: 'Delegated' })).resolves.toEqual({
      outcome: { outcome: 'cancelled' },
    })
    expect(cancelDelegated.events.some(e => e.type === 'permission/request')).toBe(false)

    const firstDelegated = bridgeWithSession({
      elicitationTimeoutMs: 0,
      questionTimeoutMode: 'first',
      permissionPolicy: { mode: 'auto', windowMs: 0, preferOnce: true },
    })
    await expect(firstDelegated.ask({ toolCallId: 'interaction_del_f', title: 'Delegated' })).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'allow1' },
    })
    expect(firstDelegated.events.some(e => e.type === 'permission/request')).toBe(false)
    expect(firstDelegated.events.find(e => e.type === 'permission/expired')).toMatchObject({
      askKind: 'question',
      optionName: 'Allow once',
      outcome: { outcome: 'selected', optionId: 'allow1' },
    })
  })
})

describe('AgentBridge.handlePermissionRequest for CodeBuddy questions', () => {
  const cbDef: AcpAgentDef = { id: 'cb', command: 'codebuddy', args: ['--acp'] }
  const TOOL_CALL = {
    toolCallId: 'call_00_abc',
    _meta: { 'codebuddy.ai/toolName': 'AskUserQuestion' },
    rawInput: {
      questions: [{
        question: 'Which bug should I fix first?',
        header: 'Priority',
        options: [{ label: 'Crash on save' }, { label: 'Slow list', description: 'List loads in 4s' }],
      }],
    },
  }

  function bridge(tuning: {
    permissionTimeoutMode?: 'abort' | 'auto' | 'wait'
    permissionTimeoutMs?: number
    elicitationTimeoutMs?: number
    questionTimeoutMode?: 'cancel' | 'first'
  }) {
    const { hub, events } = capture()
    const instance = new AgentBridge(cbDef, hub, 500, () => {}, undefined, undefined, tuning)
    const session = {
      sessionId: 'sess-cb',
      agentId: 'cb',
      acpSessionId: 'acp-cb',
      cwd: 'M:/Coding/dsh-ntr',
      running: true,
      lifecycle: 'live',
      dshSessionId: 'chat-cb',
      lastAgentActivityAt: 0,
    } as unknown as LiveSession
    ;(instance as unknown as { acpIndex: Map<string, LiveSession> }).acpIndex.set('acp-cb', session)
    const ask = (toolCall: unknown) =>
      (instance as unknown as {
        handlePermissionRequest: (id: string, tc: unknown, opts: typeof OPTIONS) => Promise<RequestPermissionResponse>
      }).handlePermissionRequest('acp-cb', toolCall, OPTIONS)
    return { bridge: instance, events, ask }
  }

  it('broadcasts the choices as a question form and names the question, not the wrapper', async () => {
    const { bridge: instance, events, ask } = bridge({ permissionTimeoutMode: 'wait', elicitationTimeoutMs: 0 })
    const pending = ask(TOOL_CALL)
    const live = events.find((e): e is Extract<AcpEvent, { type: 'permission/request' }> => e.type === 'permission/request')
    expect(live).toMatchObject({
      askKind: 'question',
      // The card title is `reason ?? toolName`; `toolName` here is
      // "DeferExecuteTool" on the wire, which would tell the user nothing.
      reason: 'Which bug should I fix first?',
      toolName: 'AskUserQuestion',
    })
    expect(live?.questions).toEqual([{
      question: 'Which bug should I fix first?',
      header: 'Priority',
      options: [{ label: 'Crash on save' }, { label: 'Slow list', description: 'List loads in 4s' }],
    }])
    instance.permissions.respond(live!.requestId, { outcome: 'cancelled' })
    await expect(pending).resolves.toEqual({ outcome: { outcome: 'cancelled' } })
  })

  it('a worker-internal question is NOT auto-approved: it keeps the ledger card', async () => {
    const { bridge: instance, events, ask } = bridge({ permissionTimeoutMode: 'wait', elicitationTimeoutMs: 0 })
    const workerQuestion = {
      ...TOOL_CALL,
      _meta: {
        'codebuddy.ai/toolName': 'AskUserQuestion',
        'codebuddy.ai/parentToolCallId': 'call_parent',
      },
    }
    const pending = ask(workerQuestion)
    const live = events.find((e): e is Extract<AcpEvent, { type: 'permission/request' }> => e.type === 'permission/request')
    expect(live).toBeDefined()
    expect(live).toMatchObject({ askKind: 'question', reason: 'Which bug should I fix first?' })
    expect(events.filter(e => e.type === 'permission/expired')).toHaveLength(0)
    instance.permissions.respond(live!.requestId, { outcome: 'cancelled' })
    await expect(pending).resolves.toEqual({ outcome: { outcome: 'cancelled' } })
  })

  it('never promises `Always Allow` as the expired answer', async () => {
    const { bridge: instance, events, ask } = bridge({
      permissionTimeoutMode: 'wait',
      elicitationTimeoutMs: 60_000,
      questionTimeoutMode: 'first',
    })
    const pending = ask(TOOL_CALL)
    const live = events.find((e): e is Extract<AcpEvent, { type: 'permission/request' }> => e.type === 'permission/request')
    // The approval options carry `allow_always`; the answer does not.
    expect(live?.autoOptionName).toBe('Crash on save')
    instance.permissions.respond(live!.requestId, { outcome: 'cancelled' })
    await expect(pending).resolves.toEqual({ outcome: { outcome: 'cancelled' } })
  })

  it('binds the armed deadline to the ledger entry, so a click wins the race', async () => {
    // REGRESSION GUARD: `expiry.host` is built BEFORE `permissions.create`, so the
    // expensive-looking mistake is to arm the deadline with that host face. It
    // still has a `requestId`-less face, and then `isPending` / `inflight` are
    // silently absent — the expiry would announce a timeout over a click that
    // just answered, and could send a second conflicting answer to the agent.
    // Asserting on observable state is weak here, so this drives the REAL
    // collision: deadline fires while an answer is in flight.
    const { bridge: instance, events, ask } = bridge({
      permissionTimeoutMode: 'wait',
      elicitationTimeoutMs: 30,
      questionTimeoutMode: 'first',
    })
    const pending = ask(TOOL_CALL)
    const live = events.find((e): e is Extract<AcpEvent, { type: 'permission/request' }> => e.type === 'permission/request')
    // Claim the ask's in-flight mutex exactly as a click would, before the
    // deadline fires.
    ;(instance as unknown as { approvals: { answersInflight: Set<string> } }).approvals.answersInflight.add(live!.requestId)
    // Wait past the deadline: with the binding, the expiry must stay silent.
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(events.filter(e => e.type === 'permission/expired')).toHaveLength(0)
    ;(instance as unknown as { approvals: { answersInflight: Set<string> } }).approvals.answersInflight.delete(live!.requestId)
    instance.permissions.respond(live!.requestId, { outcome: 'cancelled' })
    await expect(pending).resolves.toEqual({ outcome: { outcome: 'cancelled' } })
  })
})