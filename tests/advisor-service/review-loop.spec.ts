/**
 * Advisor proactive review loop specs: mid-work cadence, delivery review,
 * user input / timeout / cancellation, fallback chain, and audit regressions.
 */
import { describe, expect, it } from 'vitest'
import type { AdvisorLlmChunk, AdvisorLlmLike } from '../../src/bridge.ts'
import { advice, inboxInserted, makeAgent, makeHarness, makeLlm, makeSession, notices, preStep, reviewingFrames, turnStopping } from './harness.ts'

describe('AcpAdvisorService — mid-work review cadence', () => {
  it('reviews after N completed steps and injects advice through enter messages', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: advice('Fix the failing test first.'), usage: { inputTokens: 120, outputTokens: 30, cacheReadTokens: 90, cacheWriteTokens: 6 } } } })
    const session = makeSession()
    const harness = makeHarness({ llm, settings: { deliveryReview: false }, sessions: new Map<string, unknown>([['s1', session]]) })
    const agent = makeAgent(session)
    for (let step = 1; step <= 3; step += 1) {
      const decision = await preStep(harness, agent, 1, step)
      expect(decision.messages).toEqual([])
    }
    expect(script.streamCalls).toHaveLength(0)
    const decision = await preStep(harness, agent, 1, 4)
    expect(script.streamCalls).toHaveLength(1)
    const call = script.streamCalls[0]
    expect(call.provider).toBe('p1')
    expect(call.model).toBe('m1')
    expect(call.purpose).toBe('advisor')
    expect(call.tools).toBeUndefined()
    expect(call.sessionId).toBeUndefined()
    expect(String(call.system)).toContain('Reply with exactly the JSON object {"verdict":"no_concerns"}')
    const relay = decision.messages[0]
    expect(relay.role).toBe('user')
    expect(relay.source).toEqual({ kind: 'dsh-ntr', form: 'relay' })
    expect((relay.content as Array<{ text: string }>)[0].text).toContain('<advisor-review>')
    expect((relay.content as Array<{ text: string }>)[0].text).toContain('Fix the failing test first.')
    const frames = reviewingFrames(harness.events)
    expect(frames).toHaveLength(2)
    expect(frames[0].active).toBe(true)
    expect(typeof frames[0].startedAt).toBe('number')
    expect(frames[1]).toEqual({ type: 'advisor/reviewing', active: false })
    const log = notices(harness.events).find(entry => entry.advisor !== undefined)
    expect(log?.quiet).toBe(true)
    expect(log?.advisor).toMatchObject({
      outcome: 'advice',
      inputTokens: 120,
      outputTokens: 30,
      cacheReadTokens: 90,
      cacheWriteTokens: 6,
      provider: 'p1',
      model: 'm1',
    })
    const state = await harness.service.sessionState('s1')
    expect(state?.activity?.[0]).toMatchObject({
      outcome: 'advice',
      inputTokens: 120,
      outputTokens: 30,
      cacheReadTokens: 90,
      cacheWriteTokens: 6,
    })
    expect(harness.service).toBeDefined()
  })

  it('treats NO_CONCERNS (even markdown-wrapped) as silent: decision untouched, quiet log only', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': [{ kind: 'text', text: '**NO_CONCERNS**', usage: { inputTokens: 60, outputTokens: 7, cacheReadTokens: 50, cacheWriteTokens: 0 } }, { kind: 'text', text: 'NO_CONCERNS' }] } })
    const session = makeSession()
    const harness = makeHarness({ llm, settings: { deliveryReview: false }, sessions: new Map<string, unknown>([['s1', session]]) })
    const agent = makeAgent(session)
    for (let step = 1; step <= 4; step += 1) {
      const decision = await preStep(harness, agent, 1, step)
      expect(decision.messages).toEqual([])
    }
    expect(script.streamCalls).toHaveLength(1)
    expect(agent.session.messages).toEqual([])
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs).toHaveLength(1)
    expect(logs[0].quiet).toBe(true)
    expect(logs[0].advisor).toMatchObject({
      outcome: 'no_concerns',
      inputTokens: 60,
      outputTokens: 7,
      cacheReadTokens: 50,
      cacheWriteTokens: 0,
    })
    const state = await harness.service.sessionState('s1')
    expect(state?.activity?.[0]).toMatchObject({
      outcome: 'no_concerns',
      inputTokens: 60,
      outputTokens: 7,
      cacheReadTokens: 50,
      cacheWriteTokens: 0,
    })
  })

  it('restarts the count after every review', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: 'NO_CONCERNS' } } })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(1)
    for (let step = 5; step <= 6; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(1)
    await preStep(harness, agent, 1, 7)
    expect(script.streamCalls).toHaveLength(2)
  })

  it('stops reviewing after the per-turn intervention cap is reached', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: advice('Please re-check the constraint.') } } })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3, maxInterventions: 1 } })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(1)
    for (let step = 5; step <= 10; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(1)
  })
})

describe('AcpAdvisorService — delivery review (turn-stopping)', () => {
  it('steers advice and does not re-review a plain final reply after the steer (R1)', async () => {
    const { llm, script } = makeLlm({
      behaviors: {
        'p1/m1': [
          { kind: 'text', text: advice('The reply misses the requested range.') },
          { kind: 'text', text: 'NO_CONCERNS' },
        ],
      },
    })
    const harness = makeHarness({ llm, settings: { deliveryReview: true, reviewEverySteps: 10 } })
    const agent = makeAgent(makeSession())
    await preStep(harness, agent, 1, 1)
    await turnStopping(harness, agent, 1)
    expect(script.streamCalls).toHaveLength(1)
    expect(agent.steered).toHaveLength(1)
    const steered = agent.steered[0] as { source?: unknown; content?: Array<{ text: string }> }
    expect(steered.source).toEqual({ kind: 'dsh-ntr', form: 'relay' })
    expect(steered.content?.[0].text).toContain('final reply again')
    // Step 2 is the model's plain reply to the steer: no new review at the stop boundary.
    await preStep(harness, agent, 1, 2)
    agent.session.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'Updated reply.' }], source: { kind: 'model' } })
    await turnStopping(harness, agent, 1)
    expect(script.streamCalls).toHaveLength(1)
    expect(agent.steered).toHaveLength(1)
  })

  it('reviews again once a tool-call step follows the steer', async () => {
    const { llm, script } = makeLlm({
      behaviors: {
        'p1/m1': [
          { kind: 'text', text: advice('Check the edge case.') },
          { kind: 'text', text: 'NO_CONCERNS' },
        ],
      },
    })
    const harness = makeHarness({ llm, settings: { deliveryReview: true, reviewEverySteps: 10 } })
    const agent = makeAgent(makeSession())
    await preStep(harness, agent, 1, 1)
    await turnStopping(harness, agent, 1)
    expect(script.streamCalls).toHaveLength(1)
    const relay = agent.steered[0]
    await preStep(harness, agent, 1, 2, undefined, [relay])
    agent.session.messages.push({ role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'bash', arguments: '{}' }], source: { kind: 'model' } })
    await turnStopping(harness, agent, 1)
    expect(script.streamCalls).toHaveLength(2)
    expect(agent.steered).toHaveLength(1)
  })

  it('skips the delivery review when deliveryReview is off', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: advice('advice') } } })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 10 } })
    const agent = makeAgent(makeSession())
    await preStep(harness, agent, 1, 1)
    await turnStopping(harness, agent, 1)
    expect(script.streamCalls).toHaveLength(0)
  })
})

describe('AcpAdvisorService — user input, timeout and cancellation', () => {
  it('aborts an in-flight review on real user input and resets the cursor', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': [{ kind: 'hang' }, { kind: 'text', text: advice('advice') }] } })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 3; step += 1) await preStep(harness, agent, 1, step)
    const pending = preStep(harness, agent, 1, 4)
    await new Promise(resolve => setTimeout(resolve, 5))
    inboxInserted(harness, agent, { kind: 'user' })
    const decision = await pending
    expect(decision.messages).toEqual([])
    expect(notices(harness.events).filter(entry => entry.advisor !== undefined)).toHaveLength(0)
    // Reset cursor: 3 more completed steps after the user input are needed.
    // The reset is consumed at the next pre-step (step 5 → completed 4).
    await preStep(harness, agent, 1, 5)
    expect(script.streamCalls).toHaveLength(1)
    await preStep(harness, agent, 1, 6)
    await preStep(harness, agent, 1, 7)
    expect(script.streamCalls).toHaveLength(1)
    await preStep(harness, agent, 1, 8)
    expect(script.streamCalls).toHaveLength(2)
  })

  it('ignores its own relay message in the inbox (no reset, no abort)', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': [{ kind: 'text', text: advice('advice') }, { kind: 'text', text: advice('advice2') }] } })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    inboxInserted(harness, agent, { kind: 'dsh-ntr', form: 'relay' })
    expect(script.streamCalls).toHaveLength(1)
    // Cursor was not reset: 3 more completed steps still trigger the next review.
    for (let step = 5; step <= 7; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(2)
  })

  it('times out fail-open with a perceptible log and never falls through to the next model', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'hang' }, 'p1/m2': { kind: 'text', text: advice('advice') } } })
    const harness = makeHarness({
      llm,
      settings: { deliveryReview: false, reviewEverySteps: 3, timeoutMs: 30, fallbacks: [{ provider: 'p1', model: 'm2' }] },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 3; step += 1) await preStep(harness, agent, 1, step)
    const decision = await preStep(harness, agent, 1, 4)
    expect(decision.messages).toEqual([])
    expect(script.streamCalls.map(call => call.model)).toEqual(['m1'])
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs).toHaveLength(1)
    expect(logs[0].advisor?.outcome).toBe('timed_out')
    expect(logs[0].quiet).toBeUndefined()
  })

  it('treats a turn abort as cancelled with no log', async () => {
    const { llm } = makeLlm({ behaviors: { 'p1/m1': { kind: 'hang' } } })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 3; step += 1) await preStep(harness, agent, 1, step)
    const controller = new AbortController()
    const pending = preStep(harness, agent, 1, 4, controller.signal)
    await new Promise(resolve => setTimeout(resolve, 5))
    controller.abort()
    const decision = await pending
    expect(decision.messages).toEqual([])
    expect(notices(harness.events).filter(entry => entry.advisor !== undefined)).toHaveLength(0)
  })
})

describe('AcpAdvisorService — fallback chain, lock and effort fallback', () => {
  it('falls back on a fast failure, logs the skip, locks the success, and never retries upward', async () => {
    const { llm, script } = makeLlm({
      behaviors: {
        'p1/m1': { kind: 'error', message: 'rate limited' },
        'p1/m2': [{ kind: 'text', text: 'NO_CONCERNS' }, { kind: 'text', text: 'NO_CONCERNS' }],
      },
    })
    const harness = makeHarness({
      llm,
      settings: { deliveryReview: false, reviewEverySteps: 3, fallbacks: [{ provider: 'p1', model: 'm2' }] },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls.map(call => `${String(call.provider)}/${String(call.model)}`)).toEqual(['p1/m1', 'p1/m2'])
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs.some(entry => entry.quiet !== true && entry.advisor?.detail?.includes('skipped'))).toBe(true)
    expect(logs.find(entry => entry.quiet === true)?.advisor?.model).toBe('m2')
    // Next due review starts at the locked model and does not go back to m1.
    for (let step = 5; step <= 7; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls.map(call => `${String(call.provider)}/${String(call.model)}`)).toEqual(['p1/m1', 'p1/m2', 'p1/m2'])
  })

  it('reports a full-chain failure with one quiet log and the overlay notice', async () => {
    const { llm, script } = makeLlm({
      behaviors: {
        'p1/m1': { kind: 'error', message: 'auth failed' },
        'p1/m2': { kind: 'error', message: 'connection refused' },
      },
    })
    const harness = makeHarness({
      llm,
      settings: { deliveryReview: false, reviewEverySteps: 3, fallbacks: [{ provider: 'p1', model: 'm2' }] },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(2)
    const advisorLogs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    // D18/R5: full-chain failure is ONE quiet log (no per-model skip lines, no unread dot).
    expect(advisorLogs).toHaveLength(1)
    expect(advisorLogs[0].quiet).toBe(true)
    expect(advisorLogs[0].advisor?.outcome).toBe('provider_error')
    expect(advisorLogs[0].advisor?.detail).toContain('all advisor candidate models failed')
    expect(advisorLogs[0].advisor?.detail).toContain('connection refused')
    expect(harness.events.some(event => event.type === 'advisor/notice' && event.kind === 'chain_failed')).toBe(true)
  })

  it('downgrades an unsupported effort, logs it perceptibly, and locks the downgraded level', async () => {
    const { llm, script } = makeLlm({
      info: { 'p1/m1': { efforts: ['low', 'medium', 'high'] } },
      behaviors: { 'p1/m1': [{ kind: 'text', text: 'NO_CONCERNS' }, { kind: 'text', text: 'NO_CONCERNS' }] },
    })
    const harness = makeHarness({
      llm,
      settings: { deliveryReview: false, reviewEverySteps: 3, reasoningEffort: 'max' },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls[0]?.reasoningEffort).toBe('high')
    const downgradeLogs = () => notices(harness.events).filter(entry => entry.advisor?.detail?.includes('reasoning effort fallback') === true)
    expect(downgradeLogs()).toHaveLength(1)
    expect(downgradeLogs()[0].quiet).toBeUndefined()
    for (let step = 5; step <= 7; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls[1]?.reasoningEffort).toBe('high')
    expect(downgradeLogs()).toHaveLength(1)
  })

  it('passes images only when the model explicitly declares image input (R9)', async () => {
    const image = { type: 'image', attachment: { name: 'shot.png' } }
    const textOnly = makeLlm({ info: { 'p1/m1': {} }, behaviors: { 'p1/m1': [{ kind: 'text', text: 'NO_CONCERNS' }] } })
    const harnessA = makeHarness({ llm: textOnly.llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agentA = makeAgent(makeSession())
    agentA.session.messages.push({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'see' }, image] })
    for (let step = 1; step <= 4; step += 1) await preStep(harnessA, agentA, 1, step)
    const callA = textOnly.script.streamCalls[0] as { messages: Array<{ content: unknown[] }> }
    expect(callA.messages[0].content).toHaveLength(1)
    expect(String((callA.messages[0].content[0] as { text: string }).text)).toContain('[image omitted]')

    const vision = makeLlm({ info: { 'p1/m1': { inputModalities: ['text', 'image'] } }, behaviors: { 'p1/m1': [{ kind: 'text', text: 'NO_CONCERNS' }] } })
    const harnessB = makeHarness({ llm: vision.llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agentB = makeAgent(makeSession())
    agentB.session.messages.push({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'see' }, image] })
    for (let step = 1; step <= 4; step += 1) await preStep(harnessB, agentB, 1, step)
    const callB = vision.script.streamCalls[0] as { messages: Array<{ content: unknown[] }> }
    expect(callB.messages[0].content).toHaveLength(2)
    expect(String((callB.messages[0].content[0] as { text: string }).text)).toContain('[image #1]')
  })

  it('retries the same candidate text-only once when an image request fails', async () => {
    const image = { type: 'image', attachment: { name: 'shot.png', bytes: 600_000 } }
    const { llm, script } = makeLlm({
      info: { 'p1/m1': { inputModalities: ['text', 'image'], contextWindow: 1_000_000 } },
      behaviors: { 'p1/m1': [{ kind: 'error', message: '内容过长' }, { kind: 'text', text: 'NO_CONCERNS' }] },
    })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agent = makeAgent(makeSession())
    agent.session.messages.push(
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'see' }, image] },
      { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(300_000) }] },
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'next' }] },
    )
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(2)
    expect(script.streamCalls.map(call => `${String(call.provider)}/${String(call.model)}`)).toEqual(['p1/m1', 'p1/m1'])
    const first = script.streamCalls[0] as { messages: Array<{ content: unknown[] }> }
    const second = script.streamCalls[1] as { messages: Array<{ content: unknown[] }> }
    expect(first.messages[0].content).toHaveLength(2)
    expect(second.messages[0].content).toHaveLength(1)
    expect(String((second.messages[0].content[0] as { text: string }).text)).toContain('[image omitted]')
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs).toHaveLength(1)
    expect(logs[0].quiet).toBe(true)
    expect(logs[0].advisor?.detail).toContain('retried without images after provider error:')
    expect(logs[0].advisor?.detail).toContain('内容过长')
  })

  it('does not retry a large image request when the failure is a quota or rate-limit error', async () => {
    const image = { type: 'image', attachment: { name: 'shot.png', bytes: 600_000 } }
    const { llm, script } = makeLlm({
      info: { 'p1/m1': { inputModalities: ['text', 'image'], contextWindow: 1_000_000 } },
      behaviors: { 'p1/m1': [{ kind: 'error', message: '额度已用尽，请购买加量包' }] },
    })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agent = makeAgent(makeSession())
    agent.session.messages.push(
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'see' }, image] },
      { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(300_000) }] },
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'next' }] },
    )
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(1)
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs).toHaveLength(1)
    expect(logs[0].advisor?.detail).toContain('额度已用尽')
    expect(logs[0].advisor?.detail).not.toContain('text-only retry')
  })

  it('does not retry an image request whose payload is small enough that size cannot be the cause', async () => {
    const image = { type: 'image', attachment: { name: 'shot.png', bytes: 3_000 } }
    const { llm, script } = makeLlm({
      info: { 'p1/m1': { inputModalities: ['text', 'image'], contextWindow: 1_000_000 } },
      behaviors: { 'p1/m1': [{ kind: 'error', message: 'upstream overloaded' }] },
    })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agent = makeAgent(makeSession())
    agent.session.messages.push({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'see' }, image] })
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(1)
    const call = script.streamCalls[0] as { messages: Array<{ content: unknown[] }> }
    expect(call.messages[0].content).toHaveLength(2)
  })

  it('never retries image requests for quota, rate-limit or auth failures', async () => {
    const image = { type: 'image', attachment: { name: 'shot.png', bytes: 600_000 } }
    const cases: Array<{ message: string; code: string; status?: number }> = [
      { message: 'request rejected', code: 'AUTH' },
      { message: 'request rejected', code: 'HTTP_401' },
      { message: 'request rejected', code: 'RATE_LIMIT' },
      { message: 'request rejected', code: 'HTTP_429', status: 429 },
      { message: 'request rejected', code: 'PROVIDER', status: 401 },
      { message: 'request rejected', code: 'RATE_LIMIT_EXCEEDED' },
      { message: 'request rejected', code: 'HTTP_401_UNAUTHORIZED' },
      { message: 'request rejected', code: 'INSUFFICIENT_QUOTA' },
      { message: '请求过于频繁，请稍后再试', code: 'PROVIDER' },
      { message: 'rate limited', code: 'PROVIDER' },
      { message: 'rate_limit_exceeded', code: 'PROVIDER' },
      { message: 'Unauthorized', code: 'PROVIDER' },
      { message: 'insufficient_quota', code: 'PROVIDER' },
      { message: 'usage limit exceeded', code: 'PROVIDER' },
      { message: 'quota exhausted', code: 'PROVIDER' },
      { message: 'invalid api key', code: 'PROVIDER' },
    ]
    for (const failure of cases) {
      const { llm, script } = makeLlm({
        info: { 'p1/m1': { inputModalities: ['text', 'image'], contextWindow: 1_000_000 } },
        behaviors: { 'p1/m1': [{ kind: 'error', message: failure.message, code: failure.code, ...(failure.status === undefined ? {} : { status: failure.status }) }] },
      })
      const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
      const agent = makeAgent(makeSession())
      agent.session.messages.push(
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'see' }, image] },
        { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(300_000) }] },
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'next' }] },
      )
      for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
      expect(script.streamCalls, JSON.stringify(failure)).toHaveLength(1)
    }
  })

  it('retries a large image request when the host reports IMAGE_OFFLOAD_REQUIRED', async () => {
    const image = { type: 'image', attachment: { name: 'shot.png', bytes: 600_000 } }
    const { llm, script } = makeLlm({
      info: { 'p1/m1': { inputModalities: ['text', 'image'], contextWindow: 1_000_000 } },
      behaviors: { 'p1/m1': [{ kind: 'error', message: 'image budget exceeded', code: 'IMAGE_OFFLOAD_REQUIRED' }, { kind: 'text', text: 'NO_CONCERNS' }] },
    })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agent = makeAgent(makeSession())
    agent.session.messages.push(
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'see' }, image] },
      { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(300_000) }] },
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'next' }] },
    )
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(2)
  })

  it('reads structured failure facts off a thrown host error before deciding to retry', async () => {
    const image = { type: 'image', attachment: { name: 'shot.png', bytes: 600_000 } }
    const messages = [
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'see' }, image] },
      { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(300_000) }] },
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'next' }] },
    ]
    const auth = makeLlm({
      info: { 'p1/m1': { inputModalities: ['text', 'image'], contextWindow: 1_000_000 } },
      behaviors: { 'p1/m1': [{ kind: 'throw', message: 'request rejected', code: 'AUTH' }] },
    })
    const authHarness = makeHarness({ llm: auth.llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const authAgent = makeAgent(makeSession())
    authAgent.session.messages.push(...messages)
    for (let step = 1; step <= 4; step += 1) await preStep(authHarness, authAgent, 1, step)
    expect(auth.script.streamCalls).toHaveLength(1)
    const authLogs = notices(authHarness.events).filter(entry => entry.advisor !== undefined)
    expect(authLogs[0].advisor?.detail).toContain('[AUTH] request rejected')

    const overflow = makeLlm({
      info: { 'p1/m1': { inputModalities: ['text', 'image'], contextWindow: 1_000_000 } },
      behaviors: { 'p1/m1': [{ kind: 'throw', message: 'context window exceeded', code: 'CONTEXT_WINDOW_EXCEEDED', status: 400 }, { kind: 'text', text: 'NO_CONCERNS' }] },
    })
    const overflowHarness = makeHarness({ llm: overflow.llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const overflowAgent = makeAgent(makeSession())
    overflowAgent.session.messages.push(...messages)
    for (let step = 1; step <= 4; step += 1) await preStep(overflowHarness, overflowAgent, 1, step)
    expect(overflow.script.streamCalls).toHaveLength(2)
  })

  it('does not retry when the image request stream was aborted', async () => {
    const image = { type: 'image', attachment: { name: 'shot.png', bytes: 600_000 } }
    const { llm, script } = makeLlm({
      info: { 'p1/m1': { inputModalities: ['text', 'image'], contextWindow: 1_000_000 } },
      behaviors: { 'p1/m1': [{ kind: 'aborted' }] },
    })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agent = makeAgent(makeSession())
    agent.session.messages.push(
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'see' }, image] },
      { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(300_000) }] },
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'next' }] },
    )
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(1)
  })

  it('prices images through the host route pricing when available', async () => {
    const image = { type: 'image', attachment: { name: 'tiny.png', bytes: 3 } }
    const vision = makeLlm({
      info: { 'p1/m1': { inputModalities: ['text', 'image'], contextWindow: 1_000_000 } },
      behaviors: { 'p1/m1': [{ kind: 'text', text: 'NO_CONCERNS' }] },
      imageRequestPricing: () => ({ priceImages: images => images.map(() => ({ visualTokens: 900_000 })) }),
    })
    const harness = makeHarness({ llm: vision.llm, settings: { deliveryReview: false, reviewEverySteps: 3 } })
    const agent = makeAgent(makeSession())
    agent.session.messages.push({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'see' }, image] })
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    const call = vision.script.streamCalls[0] as { messages: Array<{ content: unknown[] }> }
    expect(call.messages[0].content).toHaveLength(1)
    expect(String((call.messages[0].content[0] as { text: string }).text)).toContain('[image omitted]')
  })

  it('omits images when includeImages is off even for a vision model', async () => {
    const image = { type: 'image', attachment: { name: 'shot.png', bytes: 300_000 } }
    const vision = makeLlm({
      info: { 'p1/m1': { inputModalities: ['text', 'image'] } },
      behaviors: { 'p1/m1': [{ kind: 'text', text: 'NO_CONCERNS' }] },
    })
    const harness = makeHarness({ llm: vision.llm, settings: { deliveryReview: false, reviewEverySteps: 3, includeImages: false } })
    const agent = makeAgent(makeSession())
    agent.session.messages.push({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'see' }, image] })
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    const call = vision.script.streamCalls[0] as { messages: Array<{ content: unknown[] }>; system: string }
    expect(call.messages[0].content).toHaveLength(1)
    expect(String(call.system)).toContain('Images do not reach you')
  })
})

describe('AcpAdvisorService — review regressions from audit', () => {
  it('excludes the step answering a delivery steer from the mid-review cadence (R1)', async () => {
    const { llm, script } = makeLlm({
      behaviors: {
        'p1/m1': [
          { kind: 'text', text: advice('Please recheck.') },
          { kind: 'text', text: 'NO_CONCERNS' },
        ],
      },
    })
    const harness = makeHarness({ llm, settings: { deliveryReview: true, reviewEverySteps: 3 } })
    const agent = makeAgent(makeSession())
    await preStep(harness, agent, 1, 1)
    await turnStopping(harness, agent, 1)
    expect(script.streamCalls).toHaveLength(1)
    const relay = agent.steered[0]
    // Step 2 claims the steered relay message (host payload.messages carries it).
    await preStep(harness, agent, 1, 2, undefined, [relay])
    // Mid cadence counts completed steps minus the steered reply:
    // step 3 → 1, step 4 → 2, step 5 → 3 (NOT due yet), step 6 → 4 (wait: 4-1=3) → due.
    await preStep(harness, agent, 1, 3)
    await preStep(harness, agent, 1, 4)
    await preStep(harness, agent, 1, 5)
    expect(script.streamCalls).toHaveLength(1)
    await preStep(harness, agent, 1, 6)
    expect(script.streamCalls).toHaveLength(2)
  })

  it('bounds a review hard at timeoutMs even when the adapter ignores AbortSignal', async () => {
    const stubborn: AdvisorLlmLike = {
      stream() {
        // Never yields and never settles: ignores the signal entirely.
        return (async function* (): AsyncIterable<AdvisorLlmChunk> {
          await new Promise<void>(() => {})
        })()
      },
    }
    const harness = makeHarness({ llm: stubborn, settings: { deliveryReview: false, reviewEverySteps: 3, timeoutMs: 30 } })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 3; step += 1) await preStep(harness, agent, 1, step)
    const started = Date.now()
    const decision = await preStep(harness, agent, 1, 4)
    expect(Date.now() - started).toBeLessThan(2000)
    expect(decision.messages).toEqual([])
    expect(reviewingFrames(harness.events).at(-1)).toEqual({ type: 'advisor/reviewing', active: false })
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs).toHaveLength(1)
    expect(logs[0].advisor?.outcome).toBe('timed_out')
  })

  it('logs buffered skips as perceptible only when a later candidate succeeds', async () => {
    const { llm, script } = makeLlm({
      behaviors: {
        'p1/m1': { kind: 'error', message: 'rate limited' },
        'p1/m2': { kind: 'text', text: 'NO_CONCERNS' },
      },
    })
    const harness = makeHarness({
      llm,
      settings: { deliveryReview: false, reviewEverySteps: 3, fallbacks: [{ provider: 'p1', model: 'm2' }] },
    })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(2)
    const advisorLogs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(advisorLogs).toHaveLength(2)
    expect(advisorLogs[0].quiet).toBeUndefined()
    expect(advisorLogs[0].advisor?.detail).toContain('skipped')
    expect(advisorLogs[1].quiet).toBe(true)
    expect(advisorLogs[1].advisor?.model).toBe('m2')
  })

  it('returns undefined model info when resolveModelInfo throws or is absent', async () => {
    const throwing: AdvisorLlmLike = {
      stream() { return (async function* (): AsyncIterable<AdvisorLlmChunk> {})() },
      async resolveModelInfo() { throw new Error('no such model') },
    }
    const harness = makeHarness({ llm: throwing })
    expect(await harness.service.modelInfo('p1', 'missing')).toBeUndefined()
    const bare = makeHarness({ llm: { stream() { return (async function* (): AsyncIterable<AdvisorLlmChunk> {})() } } })
    expect(await bare.service.modelInfo('p1', 'm1')).toBeUndefined()
  })
})
