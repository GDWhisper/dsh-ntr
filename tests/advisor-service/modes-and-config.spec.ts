/**
 * Advisor mode, eligibility, switch, and independent conversation config specs.
 */
import { describe, expect, it } from 'vitest'
import { AcpAdvisorService } from '../../src/bridge.ts'
import type { AdvisorLlmLike } from '../../src/bridge.ts'
import { EventHub, advisorToolFailureText } from '../../src/impl.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../../src/protocol.ts'
import type { AcpAdvisorSessionConfig, AcpAdvisorSessionPatch } from '../../src/protocol.ts'
import { isolateStateDir } from '../state-dir.ts'
import { advice, makeAgent, makeHarness, makeLlm, makeSession, notices, preStep, sessionEvent, turnStopping } from './harness.ts'

describe('AcpAdvisorService — on-demand tool mode', () => {
  it('returns the tool-style advice as plain text and logs a returned consultation', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: 'Requirements: ...\nRisks: ...', usage: { inputTokens: 40, outputTokens: 8, cacheReadTokens: 32, cacheWriteTokens: 4 } } } })
    const session = makeSession()
    const sessions = new Map<string, unknown>([['s1', session]])
    const harness = makeHarness({ llm, sessions, settings: { mode: 'tool', deliveryReview: false } })
    const text = await harness.service.consult(session)
    expect(text).toBe('Requirements: ...\nRisks: ...')
    expect(script.streamCalls).toHaveLength(1)
    const call = script.streamCalls[0]
    expect(String(call.system)).toContain('Write your advice in this order:')
    expect(String(call.system)).not.toContain('{"verdict"')
    expect(call.tools).toBeUndefined()
    expect(session.messages).toEqual([])
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs).toHaveLength(1)
    expect(logs[0].quiet).toBe(true)
    expect(logs[0].advisor).toMatchObject({
      outcome: 'advice',
      trigger: 'tool-request',
      phase: 'consult',
      deliveryStatus: 'returned',
      advice: 'Requirements: ...\nRisks: ...',
      inputTokens: 40,
      outputTokens: 8,
      cacheReadTokens: 32,
      cacheWriteTokens: 4,
      provider: 'p1',
      model: 'm1',
    })
    expect(logs[0].text).toContain('(40→8 tokens, cache read 32, cache write 4)')
    const state = await harness.service.sessionState('s1')
    expect(state?.mode).toBe('tool')
    expect(state?.activity?.[0]).toMatchObject({
      trigger: 'tool-request',
      phase: 'consult',
      delivery: 'returned',
      outcome: 'advice',
      inputTokens: 40,
      outputTokens: 8,
      cacheReadTokens: 32,
      cacheWriteTokens: 4,
    })
  })

  it('does not run cadence reviews in tool mode and refuses consultations in proactive mode', async () => {
    const scripted = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: 'Requirement check.' } } })
    const toolHarness = makeHarness({ llm: scripted.llm, settings: { mode: 'tool', deliveryReview: true } })
    const toolAgent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(toolHarness, toolAgent, 1, step)
    await turnStopping(toolHarness, toolAgent, 1)
    expect(scripted.script.streamCalls).toHaveLength(0)
    expect(toolAgent.steered).toEqual([])

    const proactive = makeHarness({ llm: scripted.llm, settings: { mode: 'proactive' } })
    const text = await proactive.service.consult(makeSession())
    expect(text).toBe(advisorToolFailureText('disabled'))
    expect(scripted.script.streamCalls).toHaveLength(0)
  })

  it('aborts an in-flight consultation when the mode changes', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'hang' } } })
    const harness = makeHarness({ llm, settings: { mode: 'tool' } })
    const pending = harness.service.consult(makeSession())
    while (script.streamCalls.length === 0) await new Promise(resolve => setTimeout(resolve, 0))
    harness.settings.mode = 'proactive'
    harness.service.onSettingsChanged()
    expect(await pending).toBe(advisorToolFailureText('cancelled'))
  })

  it('restarts proactive cadence from zero after a mode round-trip', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: 'NO_CONCERNS' } } })
    const harness = makeHarness({ llm, settings: { mode: 'proactive', deliveryReview: false } })
    const agent = makeAgent(makeSession())
    for (let step = 1; step <= 3; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls).toHaveLength(0)
    harness.settings.mode = 'tool'
    harness.service.onSettingsChanged()
    for (let step = 4; step <= 5; step += 1) await preStep(harness, agent, 2, step)
    expect(script.streamCalls).toHaveLength(0)
    harness.settings.mode = 'proactive'
    harness.service.onSettingsChanged()
    for (let step = 1; step <= 3; step += 1) await preStep(harness, agent, 3, step)
    expect(script.streamCalls).toHaveLength(0)
    await preStep(harness, agent, 3, 4)
    expect(script.streamCalls).toHaveLength(1)
  })

  it('maps an empty answer to the neutral protocol-error text with a perceptible log', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'empty' } } })
    const harness = makeHarness({ llm, settings: { mode: 'tool' } })
    const text = await harness.service.consult(makeSession())
    expect(text).toBe(advisorToolFailureText('protocol_error'))
    expect(script.streamCalls).toHaveLength(1)
    const logs = notices(harness.events).filter(entry => entry.advisor !== undefined)
    expect(logs.at(-1)?.advisor?.outcome).toBe('protocol_error')
    expect(logs.at(-1)?.quiet).toBeUndefined()
  })

  it('refuses a session whose own switch is off and a non-tool-mode call', async () => {
    const { llm, script } = makeLlm({ behaviors: {} })
    const harness = makeHarness({ llm, settings: { mode: 'tool', nativeDefaultEnabled: false } })
    expect(await harness.service.consult(makeSession())).toBe(advisorToolFailureText('disabled'))
    expect(script.streamCalls).toHaveLength(0)
  })

  it('reports tool eligibility for native root sessions only', async () => {
    const { llm } = makeLlm({ behaviors: {} })
    const harness = makeHarness({ llm, settings: { mode: 'tool' } })
    expect(await harness.service.toolEligible(makeSession(), 'native')).toBe(true)
    expect(await harness.service.toolEligible(makeSession(), 'ntr')).toBe(false)
    expect(await harness.service.toolEligible(makeSession({ origin: 'subagent' }), 'native')).toBe(false)
    harness.settings.mode = 'proactive'
    expect(await harness.service.toolEligible(makeSession(), 'native')).toBe(false)
  })

  it('invalidates the cached session kind when a blank session switches its preset', async () => {
    const { llm } = makeLlm({ behaviors: {} })
    const presetEvents: unknown[] = []
    const session = makeSession({ presetEvents })
    const harness = makeHarness({ llm, settings: { mode: 'tool' } })
    expect(await harness.service.toolEligible(session, 'native')).toBe(true)
    const selected = { type: 'agent-preset/selected', data: { agentPreset: 'acp' } }
    presetEvents.push(selected)
    sessionEvent(harness, session, selected)
    expect(await harness.service.toolEligible(session, 'native')).toBe(false)
    expect(await harness.service.toolEligible(session, 'ntr')).toBe(true)
  })
})

describe('AcpAdvisorService — compaction, eligibility and switches', () => {
  it('marks a pending review on compaction/end (out-of-turn included) and skips errored ends', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: 'NO_CONCERNS' } } })
    const harness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 10 } })
    const session = makeSession()
    const agent = makeAgent(session)
    sessionEvent(harness, session, { type: 'compaction/end', data: { error: { message: 'failed' } } })
    const noReview = await preStep(harness, agent, 1, 1)
    expect(noReview.messages).toEqual([])
    expect(script.streamCalls).toHaveLength(0)
    sessionEvent(harness, session, { type: 'compaction/end', data: { turn: null } })
    await preStep(harness, agent, 2, 1)
    expect(script.streamCalls).toHaveLength(1)
  })

  it('does not review subagent sessions, deep delegates or ACP-preset sessions', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: advice('advice') } } })
    const harness = makeHarness({ llm, settings: { deliveryReview: true, reviewEverySteps: 1 } })
    for (const session of [
      makeSession({ origin: 'subagent' }),
      makeSession({ delegationDepth: 1 }),
      makeSession({ presetEvents: [{ type: 'agent-preset/selected', data: { agentPreset: 'acp' } }] }),
    ]) {
      const agent = makeAgent(session)
      await preStep(harness, agent, 1, 2)
      await turnStopping(harness, agent, 1)
    }
    expect(script.streamCalls).toHaveLength(0)
  })

  it('respects the session record, the native default and the global switch/model', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: advice('advice') } } })
    const offHarness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3, nativeDefaultEnabled: true }, record: false })
    const offAgent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(offHarness, offAgent, 1, step)
    expect(script.streamCalls).toHaveLength(0)

    const onHarness = makeHarness({ llm, settings: { deliveryReview: false, reviewEverySteps: 3, nativeDefaultEnabled: true } })
    const onAgent = makeAgent(makeSession())
    for (let step = 1; step <= 4; step += 1) await preStep(onHarness, onAgent, 1, step)
    expect(script.streamCalls).toHaveLength(1)
    onHarness.settings.enabled = false
    for (let step = 5; step <= 8; step += 1) await preStep(onHarness, onAgent, 1, step)
    expect(script.streamCalls).toHaveLength(1)
  })

  it('answers session state and writes the switch through the record hook', async () => {
    const session = makeSession()
    const sessions = new Map<string, unknown>([['s1', session]])
    const harness = makeHarness({ llm: makeLlm({ behaviors: {} }).llm, sessions })
    const state = await harness.service.sessionState('s1')
    expect(state).toMatchObject({
      eligible: true, mode: 'proactive', visible: true, enabled: true, configured: true, masterEnabled: true,
      route: { channel: 'native', model: { provider: 'p1', model: 'm1' } },
    })
    const next = await harness.service.setSession('s1', false)
    expect(harness.records).toEqual([{ enabled: false }])
    expect(next?.enabled).toBe(false)
    expect(next?.recorded).toBe(true)
    await expect(harness.service.setSession('missing', true)).rejects.toMatchObject({ code: 'session_missing' })
    const subagent = makeSession({ origin: 'subagent' })
    sessions.set('s2', subagent)
    await expect(harness.service.setSession('s2', true)).rejects.toMatchObject({ code: 'advisor_unavailable' })
  })

  it('falls back to the plugin state file when the host session log rejects a plugin record', async () => {
    const restore = isolateStateDir()
    try {
      const session = { ...makeSession(), id: 'session-fallback' }
      const sessions = new Map<string, unknown>([['session-fallback', session]])
      const hub = new EventHub()
      const service = new AcpAdvisorService({
        hub,
        settings: () => ({ ...DEFAULT_ADVISOR_SETTINGS, enabled: true, nativeDefaultEnabled: true, model: { provider: 'p1', model: 'm1' } }),
        getLlm: () => undefined,
        onEvent: () => () => {},
        sessions: () => ({ get: (id: unknown) => sessions.get(String(id)) }),
      })
      expect(await service.sessionState('session-fallback')).toMatchObject({ enabled: true, masterEnabled: true })
      const next = await service.setSession('session-fallback', false)
      expect(next).toMatchObject({ enabled: false, recorded: true })
      expect(await service.sessionState('session-fallback')).toMatchObject({ enabled: false, recorded: true })
    } finally {
      restore()
    }
  })

  it('lists native models and resolves effort metadata', async () => {
    const { llm } = makeLlm({
      info: { 'p1/m1': { efforts: ['low', 'high'], contextWindow: 128_000, inputModalities: ['text'] } },
      behaviors: {},
    })
    const harness = makeHarness({ llm })
    expect(await harness.service.models()).toEqual({
      models: [
        { provider: 'p1', providerName: 'Provider One', model: 'm1', name: 'Model One' },
        { provider: 'p1', providerName: 'Provider One', model: 'm2', name: 'Model Two' },
      ],
      complete: true,
    })
    expect(await harness.service.modelInfo('p1', 'm1')).toEqual({
      efforts: ['low', 'high'],
      contextWindow: 128_000,
      inputModalities: ['text'],
    })
  })

  it('marks the catalog incomplete when the LLM service or any provider cannot be read', async () => {
    expect(await makeHarness({}).service.models()).toEqual({ models: [], complete: false })
    const { llm } = makeLlm({
      behaviors: {},
      providers: [{ id: 'p1' }, { id: 'p2' }],
    })
    llm.listModels = async provider => {
      if (provider === 'p2') throw new Error('provider p2 unavailable')
      return [{ id: 'm1', name: 'Model One' }]
    }
    expect(await makeHarness({ llm }).service.models()).toEqual({
      models: [{ provider: 'p1', model: 'm1', name: 'Model One' }],
      complete: false,
    })
    const { llm: listThrow } = makeLlm({ behaviors: {} })
    listThrow.listProviders = () => { throw new Error('provider registry unavailable') }
    expect(await makeHarness({ llm: listThrow }).service.models()).toEqual({ models: [], complete: false })
  })
})

describe('AcpAdvisorService — independent conversation configuration', () => {
  it('runs a selected session model with the global default off and no global model', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p2/chosen': { kind: 'text', text: 'Session advice' } } })
    const session = makeSession()
    session.id = 'custom'
    const harness = makeHarness({ llm, settings: { mode: 'tool', model: undefined, nativeDefaultEnabled: false }, sessions: new Map([['custom', session]]) })
    await harness.service.setSession('custom', true, { channel: 'native', model: { provider: 'p2', model: 'chosen' } })
    expect(await harness.service.consult(session)).toBe('Session advice')
    expect(script.streamCalls.map(call => call.model)).toEqual(['chosen'])
    expect(harness.settings.model).toBeUndefined()
    expect((await harness.service.sessionState('custom'))?.activity?.[0]).toMatchObject({ outcome: 'advice', phase: 'consult', delivery: 'returned' })
    harness.dispose()
  })

  it('keeps a conversation reasoning-effort override independent from the global level', async () => {
    const session = makeSession()
    session.id = 'effort'
    const { llm, script } = makeLlm({
      info: { 'p1/m1': { efforts: ['low', 'medium', 'high'] } },
      behaviors: { 'p1/m1': [{ kind: 'text', text: 'NO_CONCERNS' }, { kind: 'text', text: 'NO_CONCERNS' }] },
    })
    const harness = makeHarness({
      llm,
      settings: { deliveryReview: false, reviewEverySteps: 3, reasoningEffort: 'low' },
      sessions: new Map([['effort', session]]),
    })
    const agent = makeAgent(session)
    await harness.service.setSession('effort', true, undefined, 'high')
    expect(harness.records).toEqual([{ enabled: true, reasoningEffort: 'high' }])
    expect(harness.settings.reasoningEffort).toBe('low')
    for (let step = 1; step <= 4; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls[0]?.reasoningEffort).toBe('high')
    expect(await harness.service.sessionState('effort')).toMatchObject({ sessionEffort: 'high', reasoningEffort: 'high' })
    // Clearing the override falls back to the global level and drops the old effort lock.
    await harness.service.setSession('effort', undefined, undefined, null)
    expect(await harness.service.sessionState('effort')).toMatchObject({ reasoningEffort: 'low' })
    expect((await harness.service.sessionState('effort'))?.sessionEffort).toBeUndefined()
    for (let step = 5; step <= 7; step += 1) await preStep(harness, agent, 1, step)
    expect(script.streamCalls[1]?.reasoningEffort).toBe('low')
    harness.dispose()
  })

  it('blocks explicit session enablement when the global advisor is hidden', async () => {
    const { llm, script } = makeLlm({ behaviors: {} })
    const session = makeSession()
    session.id = 'hidden'
    const harness = makeHarness({ llm, settings: { mode: 'tool', enabled: false }, sessions: new Map([['hidden', session]]) })
    await harness.service.setSession('hidden', true, { channel: 'native', model: { provider: 'p2', model: 'chosen' } })
    expect(await harness.service.toolEligible(session)).toBe(false)
    expect(await harness.service.consult(session)).toBe(advisorToolFailureText('disabled'))
    expect((await harness.service.sessionState('hidden'))?.visible).toBe(false)
    expect(script.streamCalls).toEqual([])
    harness.dispose()
  })

  it('serializes concurrent switch and route writes before merging the session cache', async () => {
    const session = makeSession()
    session.id = 'concurrent'
    const harness = makeHarness({ record: {}, sessions: new Map([['concurrent', session]]) })
    const append = harness.host.record!.append
    const started: AcpAdvisorSessionPatch[] = []
    let release: (() => void) | undefined
    harness.host.record!.append = async (target, patch) => {
      started.push(patch)
      if (started.length === 1) await new Promise<void>(resolve => { release = resolve })
      return append(target, patch)
    }
    const switchWrite = harness.service.setSession('concurrent', false)
    await expect.poll(() => started.length).toBe(1)
    const route = { channel: 'native' as const, model: { provider: 'p2', model: 'chosen' } }
    const routeWrite = harness.service.setSession('concurrent', undefined, route)
    await Promise.resolve()
    expect(started).toEqual([{ enabled: false }])
    release!()
    await Promise.all([switchWrite, routeWrite])
    expect(await harness.service.sessionState('concurrent')).toMatchObject({ enabled: false, sessionEnabled: false, recorded: true, sessionRoute: route })
    expect(harness.records).toEqual([{ enabled: false }, { route }])
    harness.dispose()
  })

  it('continues queued configuration writes after a persistence failure', async () => {
    const session = makeSession()
    session.id = 'failed-write'
    const harness = makeHarness({ record: { enabled: true }, sessions: new Map([['failed-write', session]]) })
    const append = harness.host.record!.append
    let attempts = 0
    harness.host.record!.append = async (target, patch) => ++attempts === 1 ? false : append(target, patch)
    const route = { channel: 'native' as const, model: { provider: 'p2', model: 'chosen' } }
    const results = await Promise.allSettled([
      harness.service.setSession('failed-write', false),
      harness.service.setSession('failed-write', undefined, route),
    ])
    expect(results.map(result => result.status)).toEqual(['rejected', 'fulfilled'])
    expect(await harness.service.sessionState('failed-write')).toMatchObject({ enabled: true, sessionEnabled: true, sessionRoute: route })
    harness.dispose()
  })

  it('keeps two session routes independent when global defaults are unconfigured', async () => {
    const one = makeSession()
    one.id = 'one'
    const two = makeSession()
    two.id = 'two'
    const sessions = new Map([['one', one], ['two', two]])
    const records = new Map<unknown, AcpAdvisorSessionConfig>([
      [one, { enabled: true, route: { channel: 'native', model: { provider: 'p', model: 'one' } } }],
      [two, { enabled: true, route: { channel: 'native', model: { provider: 'p', model: 'two' } } }],
    ])
    const { llm, script } = makeLlm({ behaviors: { 'p/one': { kind: 'text', text: 'One advice' }, 'p/two': { kind: 'text', text: 'Two advice' } } })
    const service = new AcpAdvisorService({
      hub: new EventHub(), settings: () => ({ ...DEFAULT_ADVISOR_SETTINGS, mode: 'tool' }),
      getLlm: () => llm, onEvent: () => undefined, sessions: () => ({ get: id => sessions.get(String(id)) }),
      record: { read: async session => records.get(session), append: async () => true },
    })
    expect(await Promise.all([service.consult(one), service.consult(two)])).toEqual(['One advice', 'Two advice'])
    expect(script.streamCalls.map(call => call.model).sort()).toEqual(['one', 'two'])
    expect((await service.sessionState('one'))?.activity?.[0].model).toBe('one')
    expect((await service.sessionState('two'))?.activity?.[0].model).toBe('two')
    service.dispose()
  })

  it('freezes a review step before later model steps are observed', async () => {
    let finish: (() => void) | undefined
    const llm: AdvisorLlmLike = {
      resolveModelInfo: async () => ({}),
      stream: () => (async function* () {
        await new Promise<void>(resolve => { finish = resolve })
        yield { type: 'text-delta', index: 0, text: JSON.stringify({ verdict: 'no_concerns' }) }
      })(),
    }
    const session = makeSession()
    session.id = 'position'
    const harness = makeHarness({ llm, sessions: new Map([['position', session]]) })
    const agent = makeAgent(session)
    const reviewing = preStep(harness, agent, 2, 4)
    await expect.poll(() => finish !== undefined).toBe(true)
    expect((await harness.service.sessionState('position'))?.review).toMatchObject({ turn: 2, step: 3 })
    await preStep(harness, agent, 2, 5)
    finish!()
    await reviewing
    expect((await harness.service.sessionState('position'))?.activity?.[0]).toMatchObject({ turn: 2, step: 3, outcome: 'no_concerns' })
    harness.dispose()
  })

  it('retains only the latest twenty completed consultations', async () => {
    const { llm } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: 'Advice' } } })
    const session = makeSession()
    session.id = 'history'
    const harness = makeHarness({ llm, settings: { mode: 'tool' }, sessions: new Map([['history', session]]) })
    await harness.service.consult(session)
    const firstReviewId = (await harness.service.sessionState('history'))?.activity?.[0].reviewId
    for (let call = 1; call < 25; call += 1) await harness.service.consult(session)
    const activity = (await harness.service.sessionState('history'))?.activity
    expect(activity).toHaveLength(20)
    expect(activity?.some(entry => entry.reviewId === firstReviewId)).toBe(false)
    harness.dispose()
  })

  it('records a cancelled consultation once and clears its active review without unread noise', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'hang' } } })
    const session = makeSession()
    session.id = 'cancelled'
    const harness = makeHarness({ llm, settings: { mode: 'tool' }, sessions: new Map([['cancelled', session]]) })
    await preStep(harness, makeAgent(session), 2, 5)
    const controller = new AbortController()
    const consulting = harness.service.consult(session, controller.signal)
    await expect.poll(() => script.streamCalls.length).toBe(1)
    expect((await harness.service.sessionState('cancelled'))?.review).toMatchObject({ phase: 'consult', turn: 2, step: 4 })
    controller.abort()
    expect(await consulting).toBe(advisorToolFailureText('cancelled'))
    const state = await harness.service.sessionState('cancelled')
    expect(state?.review).toBeUndefined()
    expect(state?.activity).toHaveLength(1)
    expect(state?.activity?.[0]).toMatchObject({ outcome: 'cancelled', phase: 'consult', turn: 2, step: 4 })
    expect(notices(harness.events).filter(event => event.advisor?.outcome === 'cancelled')).toMatchObject([{ quiet: true }])
    expect(harness.events.filter(event => event.type === 'advisor/session-updated')).not.toHaveLength(0)
    harness.dispose()
  })

  it('gates visibility, tool eligibility and proactive reviews by visiblePresets (with defaultPreset fallback)', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'text', text: advice('check') } } })
    const blank = makeSession()
    blank.id = 'blank'
    const chat = makeSession({ presetEvents: [{ type: 'agent-preset/selected', data: { agentPreset: 'chat' } }] })
    chat.id = 'chat'
    const ntr = makeSession({ presetEvents: [{ type: 'agent-preset/selected', data: { agentPreset: 'acp' } }] })
    ntr.id = 'ntr'
    const harness = makeHarness({
      llm,
      defaultPreset: () => 'standard',
      settings: { mode: 'tool', visiblePresets: ['standard', 'acp'] },
      sessions: new Map([['blank', blank], ['chat', chat], ['ntr', ntr]]),
    })
    expect(await harness.service.toolEligible(blank, 'native')).toBe(true)
    expect(await harness.service.toolEligible(chat, 'native')).toBe(false)
    expect(harness.service.sessionToolAvailable('ntr')).toBe(true)
    expect(harness.service.sessionToolActive('ntr')).toBe(true)
    expect(await harness.service.sessionState('blank')).toMatchObject({ eligible: true, preset: 'standard', visible: true, enabled: true })
    expect(await harness.service.sessionState('chat')).toMatchObject({ eligible: true, preset: 'chat', visible: false, enabled: false })
    expect(await harness.service.consult(chat)).toBe(advisorToolFailureText('disabled'))

    harness.settings.visiblePresets = ['chat']
    harness.service.onSettingsChanged()
    expect(harness.service.sessionToolAvailable('ntr')).toBe(false)
    expect(harness.service.sessionToolActive('ntr')).toBe(false)
    expect(await harness.service.toolEligible(chat, 'native')).toBe(true)
    expect(await harness.service.sessionState('blank')).toMatchObject({ visible: false, enabled: false })

    // Switching a blank session's preset broadcasts session-updated immediately.
    const beforeUpdates = harness.events.filter(event => event.type === 'advisor/session-updated').length
    const selected = { type: 'agent-preset/selected', data: { agentPreset: 'chat' } }
    blank.snapshotEvents = () => [selected]
    sessionEvent(harness, blank, selected)
    expect(harness.events.filter(event => event.type === 'advisor/session-updated').length).toBeGreaterThan(beforeUpdates)

    // Proactive review skips disallowed presets without calling the model.
    harness.settings.mode = 'proactive'
    harness.settings.visiblePresets = ['standard']
    harness.service.onSettingsChanged()
    const chatAgent = makeAgent(chat)
    for (let step = 1; step <= 4; step += 1) await preStep(harness, chatAgent, 1, step)
    expect(script.streamCalls).toHaveLength(0)
    harness.dispose()
  })

  it('aborts an in-flight consultation when its preset is removed from visiblePresets', async () => {
    const { llm, script } = makeLlm({ behaviors: { 'p1/m1': { kind: 'hang' } } })
    const session = makeSession({ presetEvents: [{ type: 'agent-preset/selected', data: { agentPreset: 'chat' } }] })
    session.id = 'hang-chat'
    const harness = makeHarness({
      llm,
      settings: { mode: 'tool', visiblePresets: ['chat'] },
      sessions: new Map([['hang-chat', session]]),
    })
    const pending = harness.service.consult(session)
    await expect.poll(() => script.streamCalls.length).toBe(1)
    harness.settings.visiblePresets = ['standard']
    harness.service.onSettingsChanged()
    expect(await pending).toBe(advisorToolFailureText('cancelled'))
    harness.dispose()
  })
})
