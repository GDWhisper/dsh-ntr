/**
 * The NATIVE async shell and its registration seam
 * (docs/plan/acp-delegate-native-subagent.md §2 / §5): immediate activation
 * receipts, pre-activation validation, explicit capacity/auth refusals, the
 * shell selection at registration (including hot re-judgement and the
 * old-host synchronous fallback), and the degraded `off` intercept in both
 * shapes. The fake `ctx.subagents` follows the host contract: fresh controller
 * signal per activation, absolute cwd, receipt result distinct from the
 * provider run result, capacity refusal without queueing.
 */
import { describe, expect, it } from 'vitest'
import { AcpSubagentProvider, acpDelegateActivationExecute, type DelegateSubagentsLike } from '../src/bridge/delegate-provider.ts'
import { AcpDelegateRegistration, type DelegateRegistrationCtx } from '../src/bridge/delegate-registration.ts'
import { AcpDelegateService, acpDelegateToolDefinition, CONTINUABLE_GUIDANCE_PREFIX, DELEGATE_NOT_POLLABLE_NOTE, GUIDANCE_PREFIX, NATIVE_CONTINUABLE_BASE_DESCRIPTION, NATIVE_EXTERNAL_BASE_DESCRIPTION } from '../src/bridge/delegate-service.ts'
import { delegateLabel } from '../src/impl.ts'
import type { AcpDelegateAsyncOutput, DelegateGuidance } from '../src/protocol.ts'
import { configOptionsOf, fakeMask, fakeSubagentsService, fakeToolsCtx, happyPrompt, makeHost, modesOf, tick } from './delegate-harness.ts'

const execWithAgent = { agent: { session: { header: { cwd: 'M:/Coding/main-project' } } }, signal: new AbortController().signal }

describe('acp_delegate native activation shell', () => {
  it('returns the name IMMEDIATELY — the receipt result is never awaited', async () => {
    const f = makeHost()
    const { service, specs } = fakeSubagentsService({ hangResult: true })
    const execute = acpDelegateActivationExecute({ service: new AcpDelegateService(f.host), subagents: service, continuableAvailable: () => false })
    const value = await execute({ task: 'do it', agent: 'alpha' }, execWithAgent)
    // An external-only host also reports WHY the child has no session, so the
    // loaded value carries that note alongside the name.
    expect(value).toMatchObject({ kind: 'activation', name: 'agent-1', agent: 'alpha' })
    expect(value).not.toHaveProperty('continuable')
    expect((value as { note?: string }).note).toContain('cannot persist session-backed children')
    expect(specs).toHaveLength(1)
    const spec = specs[0]
    expect(spec.provider).toBe('acp')
    expect(spec.label).toBe('alpha: do it')
    expect(spec.prompt).toEqual([{ type: 'text', text: 'do it' }])
    expect(spec.delivery).toBe('parent')
    expect(spec.parent).toBe(execWithAgent.agent)
    expect(spec.signal).toBe(execWithAgent.signal)
    expect(spec.cwd).toBe('M:/Coding/main-project')
    // No capability fields ever ride along (the host would refuse them).
    expect(spec).not.toHaveProperty('agentOptions')
    expect(spec).not.toHaveProperty('outputSchema')
    expect(spec).not.toHaveProperty('maxDepth')
    expect(spec).not.toHaveProperty('agentPreset')
    // The delegation core never ran: activation is the provider's job.
    expect(f.calls.startSession).toHaveLength(0)
  })

  it('cwd: explicit wins, omitted inherits the session workspace, absent header omits cwd', async () => {
    const f = makeHost()
    const { service, specs } = fakeSubagentsService({ hangResult: true })
    const execute = acpDelegateActivationExecute({ service: new AcpDelegateService(f.host), subagents: service, continuableAvailable: () => false })
    await execute({ task: 'x', agent: 'alpha', cwd: 'M:/Coding/main-project/sub' }, execWithAgent)
    expect(specs[0].cwd).toBe('M:/Coding/main-project/sub')
    // A live agent without a usable header cwd: the spec omits cwd and the
    // host resolves the parent's own working directory at materialization.
    await execute({ task: 'x', agent: 'alpha' }, { agent: { session: { header: {} } } })
    expect(specs[1].cwd).toBeUndefined()
  })

  it('the label carries only the task first line', async () => {
    const f = makeHost()
    const { service, specs } = fakeSubagentsService({ hangResult: true })
    const execute = acpDelegateActivationExecute({ service: new AcpDelegateService(f.host), subagents: service, continuableAvailable: () => false })
    await execute({ task: 'first line\nsecond line', agent: 'beta' }, execWithAgent)
    expect(specs[0].label).toBe('beta: first line')
    expect(specs[0].prompt).toEqual([{ type: 'text', text: 'first line\nsecond line' }])
  })

  it('pre-validation refuses BEFORE any activation: bad task, unknown agent, no default', async () => {
    const f = makeHost()
    const { service, specs } = fakeSubagentsService()
    const execute = acpDelegateActivationExecute({ service: new AcpDelegateService(f.host), subagents: service, continuableAvailable: () => false })
    expect(await execute({ task: '' }, {})).toMatchObject({ kind: 'error', error: 'acp_delegate: task must be a non-empty string' })
    expect(await execute({ task: 'x', agent: 'nope' }, {})).toMatchObject({ kind: 'error', error: 'acp_delegate: unknown agent "nope" (configured: alpha, beta, codebuddy)' })
    f.setDefault(undefined)
    expect(await execute({ task: 'x' }, {})).toMatchObject({ kind: 'error' })
    expect(specs).toHaveLength(0)
    // A resolved refusal names the agent it resolved.
    f.setDefault('alpha')
    const { service: failing, specs: failedSpecs } = fakeSubagentsService({ failWith: new Error('boom') })
    const execute2 = acpDelegateActivationExecute({ service: new AcpDelegateService(f.host), subagents: failing })
    expect(await execute2({ task: 'x', agent: 'alpha' }, execWithAgent)).toEqual({ kind: 'error', error: 'boom', agent: 'alpha' })
    expect(failedSpecs).toHaveLength(1)
  })

  it('a missing exec.agent is an explicit error, never a thrown execute', async () => {
    const f = makeHost()
    const { service, specs } = fakeSubagentsService()
    const execute = acpDelegateActivationExecute({ service: new AcpDelegateService(f.host), subagents: service, continuableAvailable: () => false })
    const value = await execute({ task: 'x', agent: 'alpha' }, {})
    expect(value.kind).toBe('error')
    expect((value as { error: string }).error).toContain('requires the calling agent')
    expect(specs).toHaveLength(0)
  })

  it('capacity / authorization / provider refusals surface their typed codes to the model', async () => {
    const f = makeHost()
    const cases = [
      { code: 'ACTIVATION_LIMIT_REACHED', message: 'subagent capacity reached' },
      { code: 'UNAUTHORIZED', message: 'subagent creation requires the exact live parent agent' },
      { code: 'NO_PROVIDER', message: 'no subagent provider registered for "acp"' },
    ]
    for (const refusal of cases) {
      const { service } = fakeSubagentsService({ failWith: Object.assign(new Error(refusal.message), { code: refusal.code }) })
      const execute = acpDelegateActivationExecute({ service: new AcpDelegateService(f.host), subagents: service, continuableAvailable: () => false })
      const value = await execute({ task: 'x', agent: 'alpha' }, execWithAgent) as { kind: string; error: string; agent?: string }
      expect(value.kind).toBe('error')
      expect(value.error).toContain(refusal.code)
      expect(value.error).toContain(refusal.message)
      expect(value.agent).toBe('alpha')
    }
  })

  it('full fake chain: activation → provider run → settlement; dispose interrupts to aborted', async () => {
    const f = makeHost()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    f.onPrompt(async (sessionId) => {
      await gate
      f.emit({ type: 'session/update', sessionId, seq: 1, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'native answer' } } })
      f.emit({ type: 'turn/end', sessionId, turnId: 't', stopReason: 'end_turn' })
      return { turnId: 't' }
    })
    const { service, receipts } = fakeSubagentsService()
    service.registerProvider(new AcpSubagentProvider({ service: new AcpDelegateService(f.host) }))
    const execute = acpDelegateActivationExecute({ service: new AcpDelegateService(f.host), subagents: service, continuableAvailable: () => false })
    const value = await execute({ task: 'do it', agent: 'alpha' }, execWithAgent)
    expect(value).toMatchObject({ kind: 'activation', name: 'agent-1' })
    await tick()
    expect(f.calls.prompt).toHaveLength(1) // the child is really running
    release()
    const result = await receipts[0].result
    expect(result).toEqual({ output: [{ type: 'text', text: 'native answer' }], stopReason: 'completed' })

    // A second delegation, interrupted through the receipt dispose.
    f.onPrompt(() => new Promise(() => {}))
    const second = await execute({ task: 'long task', agent: 'alpha' }, execWithAgent)
    expect(second).toMatchObject({ kind: 'activation', name: 'agent-2' })
    await tick()
    await receipts[1].dispose()
    expect((await receipts[1].result).stopReason).toBe('aborted')
  })

  it('capacity refusal when the shared pool is full (no queueing)', async () => {
    const f = makeHost()
    const { service } = fakeSubagentsService({ hangResult: true, capacity: 2 })
    service.registerProvider(new AcpSubagentProvider({ service: new AcpDelegateService(f.host) }))
    const execute = acpDelegateActivationExecute({ service: new AcpDelegateService(f.host), subagents: service, continuableAvailable: () => false })
    expect(await execute({ task: 'one', agent: 'alpha' }, execWithAgent)).toMatchObject({ kind: 'activation' })
    expect(await execute({ task: 'two', agent: 'alpha' }, execWithAgent)).toMatchObject({ kind: 'activation' })
    const third = await execute({ task: 'three', agent: 'alpha' }, execWithAgent) as { kind: string; error: string }
    expect(third.kind).toBe('error')
    expect(third.error).toContain('ACTIVATION_LIMIT_REACHED')
  })
})

// ---- registration shell selection (§5) ----

function makeRegistration(ctx: DelegateRegistrationCtx, subagents?: () => DelegateSubagentsLike | undefined, continuableAvailable?: () => boolean) {
  const f = makeHost()
  const config = { guidance: 'off' as DelegateGuidance, timeoutMs: 600_000 }
  const mask = fakeMask()
  const notices: string[] = []
  const registration = new AcpDelegateRegistration({
    ctx,
    service: new AcpDelegateService(f.host),
    config: () => ({ ...config }),
    forceMask: mask,
    notify: text => { notices.push(text) },
    ...(subagents === undefined ? {} : { subagents }),
    ...(continuableAvailable === undefined ? {} : { continuableAvailable }),
  })
  return { registration, config, mask, notices, f }
}

describe('acp_delegate registration shell selection', () => {
  it('no seam (old host): the LEGACY synchronous shell registers, full text with footer', async () => {
    const tools = fakeToolsCtx()
    tools.install()
    const { registration, config, f } = makeRegistration(tools.ctx)
    config.guidance = 'on'
    registration.sync()
    const definition = tools.registered[0].definition
    expect(definition.description).toContain('returns its final answer')
    expect(definition.description).not.toContain('settlement notice')
    expect(definition.output?.schema.required).toEqual(['text'])
    happyPrompt(f, 'legacy answer')
    const value = await definition.execute({ task: 'x', agent: 'alpha' }, {})
    expect(value.text).toContain('legacy answer')
    expect(value.text).toContain('— acp_delegate · alpha · cwd=/agent-default · end_turn')
  })

  it('seam present: the NATIVE shell registers with async wording and the activation schema', async () => {
    const tools = fakeToolsCtx()
    tools.install()
    const { service } = fakeSubagentsService({ hangResult: true })
    const { registration, config, f } = makeRegistration(tools.ctx, () => service)
    // The entry wiring registers the provider before the tool syncs.
    service.registerProvider(new AcpSubagentProvider({ service: new AcpDelegateService(f.host) }))
    config.guidance = 'on'
    registration.sync()
    const definition = tools.registered[0].definition
    // No `continuableAvailable` probe in this fake → the host reads as capable,
    // which is the shape a modern host has: a real child Session, no mode
    // parameter, no not-pollable note.
    expect(definition.description).toBe(NATIVE_CONTINUABLE_BASE_DESCRIPTION)
    expect(definition.description).toContain("returns the subagent's name immediately")
    expect(definition.description).toContain('settlement notice')
    // The end-turn duty is now the host's own soft rule ("continue useful work,
    // end the turn only when waiting is all that is left"), not a plugin ban.
    expect(definition.description).toContain('when nothing is left but waiting, end this turn')
    // A capable host creates a real child Session, so the not-pollable note must
    // NOT be advertised: it describes only the external-leaf degradation.
    expect(definition.description).not.toContain(DELEGATE_NOT_POLLABLE_NOTE)
    expect(definition.description).not.toContain('continuable=')
    // Nothing else kept the old ban from creeping back; this does.
    expect(definition.description).not.toMatch(/(must|have to) end (this )?turn (immediately |right )?after dispatch/)
    expect(definition.description).not.toContain('outranks any native subagent/delegation tool')
    // The follow-up sentence states the IMPLEMENTED behaviour (cancel and
    // reopen with the partial output); the old "busy follow-ups are refused,
    // never queued" made callers skip a follow-up that actually works.
    expect(definition.description).toContain('interrupts the running turn and reopens it')
    expect(definition.description).toContain('turn_in_flight')
    expect(definition.description).not.toContain('never queued')
    expect(definition.output?.schema.required).toEqual(['kind'])
    // No mode parameter exists any more: the host capability decides the shape.
    const properties = (definition.parameters as { properties: Record<string, unknown> }).properties
    expect(properties).not.toHaveProperty('continuable')
    const value = await definition.execute({ task: 'x', agent: 'alpha' }, execWithAgent) as unknown as AcpDelegateAsyncOutput
    expect(value).toEqual({ kind: 'activation', name: 'agent-1', agent: 'alpha', continuable: true })
    // enhanced/force PREPEND the native MUST sentence; the end-turn rule stays in the base.
    for (const guidance of ['enhanced', 'force'] as const) {
      config.guidance = guidance
      registration.sync()
      expect(tools.registered[0].definition.description).toBe(CONTINUABLE_GUIDANCE_PREFIX + NATIVE_CONTINUABLE_BASE_DESCRIPTION)
    }
  })

  it('a host without persistence/query advertises the external-leaf shape instead', async () => {
    const tools = fakeToolsCtx()
    tools.install()
    const { service } = fakeSubagentsService({ hangResult: true })
    const { registration, config, f } = makeRegistration(tools.ctx, () => service, () => false)
    service.registerProvider(new AcpSubagentProvider({ service: new AcpDelegateService(f.host) }))
    config.guidance = 'on'
    registration.sync()
    const definition = tools.registered[0].definition
    // `guidance: 'on'` is not a steering rung, so the base text stands alone.
    expect(definition.description).toBe(NATIVE_EXTERNAL_BASE_DESCRIPTION)
    expect(definition.description).toContain('cannot persist subagent sessions')
    // Still no parameter, and no false promise of a pollable child.
    expect((definition.parameters as { properties: Record<string, unknown> }).properties).not.toHaveProperty('continuable')
    const value = await definition.execute({ task: 'x', agent: 'alpha' }, execWithAgent) as unknown as AcpDelegateAsyncOutput
    expect(value).not.toHaveProperty('continuable')
    expect((value as { note?: string }).note).toContain('cannot persist session-backed children')
  })

  it('the legacy shell keeps its own wording whatever the capability probe says', () => {
    // `legacy × localChildren` are BOTH unreachable through the registration
    // path (no `ctx.subagents` ⇒ the probe reads false), but the builder must
    // still not leak the native follow-up promise into the synchronous shell:
    // that shell never creates a child session, so every combination answers
    // with the same synchronous text.
    for (const localChildren of [true, false]) {
      for (const guidance of ['on', 'force'] as const) {
        const definition = acpDelegateToolDefinition({
          guidance,
          mode: 'legacy',
          localChildren,
          execute: async () => ({ text: '', agent: 'a' }),
        })
        const base = guidance === 'on' ? '' : GUIDANCE_PREFIX
        expect(definition.description.startsWith(base)).toBe(true)
        expect(definition.description).not.toContain('interrupts the running turn and reopens it')
        expect(definition.description).not.toContain('cannot persist subagent sessions')
      }
    }
  })

  it('an ABSENT capability probe reads as capable (fail-open), matching the registration getter', async () => {
    // Production always passes the probe; a third-party wiring that omits it
    // must not silently fall back to the inert external row — that is exactly
    // the shape this change removed. Fail-open keeps the decision honest for a
    // host that never told us it lacks persistence.
    const f = makeHost()
    const { service, specs } = fakeSubagentsService({ hangResult: true })
    const execute = acpDelegateActivationExecute({ service: new AcpDelegateService(f.host), subagents: service })
    const value = await execute({ task: 'no probe', agent: 'alpha' }, execWithAgent)
    expect(value).toMatchObject({ kind: 'activation', continuable: true })
    expect(specs[0].provider).toBe('acp-local')
    expect(specs[0]).toHaveProperty('agentPreset', 'acp')
  })

  it('the native render speaks the delegation receipt and the refusal', () => {
    const definition = acpDelegateToolDefinition({ guidance: 'on', mode: 'native', execute: async () => ({ kind: 'activation', name: 'agent-1', agent: 'alpha' }) })
    expect(definition.output.render({}, { kind: 'activation', name: 'agent-1', agent: 'alpha' }))
      .toEqual([{ type: 'text', text: `Delegated to ACP agent alpha: subagent agent-1 has started running in the background. You can keep working on disjoint work; when nothing is left but waiting, end this turn and the host delivers its answer to this session as a notice once it finishes. ${DELEGATE_NOT_POLLABLE_NOTE}, so do not sit and wait.` }])
    // The continuable receipt repeats the follow-up contract the caller learns
    // from the description — a busy one REPLACES the running turn.
    expect(definition.output.render({}, { kind: 'activation', name: 'agent-1', agent: 'alpha', continuable: true }))
      .toEqual([{ type: 'text', text: 'Delegated to ACP agent alpha: local subagent agent-1 has started and appears in list_agents; follow-ups reuse the same ACP session. One sent while it is busy interrupts the running turn and reopens it with whatever that turn had already produced (it replaces the turn, it does not queue); until the first turn has shown anything the follow-up is refused with turn_in_flight.' }])
    expect(definition.output.render({}, { kind: 'error', error: 'ACTIVATION_LIMIT_REACHED: full' }))
      .toEqual([{ type: 'text', text: 'acp_delegate failed: ACTIVATION_LIMIT_REACHED: full' }])
    expect(definition.output.render({}, undefined)).toEqual([{ type: 'text', text: '' }])
  })

  it('a late subagents seam re-judges the shell through the inject seam', () => {
    const tools = fakeToolsCtx()
    tools.install()
    let seam: DelegateSubagentsLike | undefined
    const { registration, config } = makeRegistration(tools.ctx, () => seam)
    config.guidance = 'on'
    registration.sync()
    expect(tools.registered[0].definition.description).toContain('returns its final answer') // legacy first
    expect(tools.namedInjectArmed('subagents')).toBe(true)
    seam = fakeSubagentsService({ hangResult: true }).service
    tools.fireNamedInject('subagents')
    expect(tools.disposerCalls()).toBe(1) // the legacy insertion was replaced
    expect(tools.registered).toHaveLength(1)
    expect(tools.registered[0].definition.description).toContain("returns the subagent's name immediately")
  })

  it('guidance hot-reload re-judges the seam; off unregisters in both shells', () => {
    const tools = fakeToolsCtx()
    tools.install()
    let seam: DelegateSubagentsLike | undefined = fakeSubagentsService({ hangResult: true }).service
    const { registration, config } = makeRegistration(tools.ctx, () => seam)
    config.guidance = 'on'
    registration.sync()
    expect(tools.registered[0].definition.description).toContain("returns the subagent's name immediately")
    // The seam disappears (host downgrade / service unload): a guidance change
    // re-registers the legacy shell.
    seam = undefined
    config.guidance = 'enhanced'
    registration.sync()
    expect(tools.disposerCalls()).toBe(1)
    expect(tools.registered[0].definition.description).toContain('returns its final answer')
    expect(tools.registered[0].definition.description).toContain('outranks any native subagent/delegation tool')
    config.guidance = 'off'
    registration.sync()
    expect(tools.registered).toHaveLength(0)
  })

  it('degraded native registration answers off in the async shape', async () => {
    const tools = fakeToolsCtx('none')
    tools.install()
    const { service } = fakeSubagentsService({ hangResult: true })
    const { registration, config, f } = makeRegistration(tools.ctx, () => service)
    config.guidance = 'on'
    registration.sync()
    const definition = tools.registered[0].definition
    config.guidance = 'off'
    registration.sync() // cannot remove; the wrapper must intercept
    expect(tools.registered).toHaveLength(1)
    const value = await definition.execute({ task: 'x' }, {}) as unknown as AcpDelegateAsyncOutput
    expect(value).toEqual({ kind: 'error', error: 'acp_delegate is disabled' })
    expect(f.calls.startSession).toHaveLength(0)
  })

  it('when still excludes NTR sessions on the native shell', () => {
    const tools = fakeToolsCtx()
    tools.install()
    const { service } = fakeSubagentsService({ hangResult: true })
    const { registration, config } = makeRegistration(tools.ctx, () => service)
    config.guidance = 'force'
    registration.sync()
    const when = tools.registered[0].options?.when
    expect(when!({ agent: { session: { header: { agentPreset: 'acp' } } } })).toBe(false)
    expect(when!({ agent: { session: { header: { agentPreset: 'standard' } } } })).toBe(true)
    expect(when!({})).toBe(true)
  })

  it('re-registers with the host-capability wording when the persistence seams appear', () => {
    const tools = fakeToolsCtx()
    tools.install()
    const { service } = fakeSubagentsService({ hangResult: true })
    let canContinuable = true
    const { registration, config } = makeRegistration(tools.ctx, () => service, () => canContinuable)
    config.guidance = 'on'
    registration.sync()
    expect(tools.registered[0].definition.description).toBe(NATIVE_CONTINUABLE_BASE_DESCRIPTION)
    expect(registration.continuableAvailable).toBe(true)
    // There is no mode parameter to advertise: the host capability decided it.
    const props = (tools.registered[0].definition as unknown as { parameters: { properties: Record<string, unknown> } }).parameters.properties
    expect(props).not.toHaveProperty('continuable')

    config.guidance = 'enhanced'
    registration.sync()
    expect(tools.registered[0].definition.description).toBe(CONTINUABLE_GUIDANCE_PREFIX + NATIVE_CONTINUABLE_BASE_DESCRIPTION)

    // Without persistence/query support the wording flips to the external shape
    // and the late inject arms.
    canContinuable = false
    registration.sync()
    expect(registration.continuableAvailable).toBe(false)
    expect(tools.registered[0].definition.description).toBe(GUIDANCE_PREFIX + NATIVE_EXTERNAL_BASE_DESCRIPTION)
    expect(tools.namedInjectArmed('sessionPersistence')).toBe(true)
    expect(tools.namedInjectArmed('sessionQuery')).toBe(true)

    // Firing the late inject once persistence/query load re-syncs to the local wording.
    canContinuable = true
    tools.fireNamedInject('sessionPersistence')
    expect(registration.continuableAvailable).toBe(true)
    expect(tools.registered[0].definition.description).toBe(CONTINUABLE_GUIDANCE_PREFIX + NATIVE_CONTINUABLE_BASE_DESCRIPTION)
  })

  it('routes by HOST CAPABILITY only: a caller-sent continuable=false is ignored and cannot produce the external leaf', async () => {
    const f = makeHost()
    const { service, specs } = fakeSubagentsService({ hangResult: true })
    const execute = acpDelegateActivationExecute({ service: new AcpDelegateService(f.host), subagents: service, continuableAvailable: () => true })

    // Omitted: the capable host gets a real child Session.
    const omitted = await execute({ task: 'do local', agent: 'alpha' }, execWithAgent)
    expect(omitted).toEqual({ kind: 'activation', name: 'agent-1', agent: 'alpha', continuable: true })
    expect(specs[0].provider).toBe('acp-local')

    // Explicit false from an older caller: still the local child — the retired
    // flag never reaches the provider choice, and the activation carries no note.
    const explicitFalse = await execute({ task: 'do local anyway', agent: 'alpha', continuable: false }, execWithAgent)
    expect(explicitFalse).toEqual({ kind: 'activation', name: 'agent-2', agent: 'alpha', continuable: true })
    expect(specs[1].provider).toBe('acp-local')

    // Explicit true behaves identically (the flag is simply gone).
    const explicitTrue = await execute({ task: 'do local too', agent: 'alpha', continuable: true }, execWithAgent)
    expect(explicitTrue).toEqual({ kind: 'activation', name: 'agent-3', agent: 'alpha', continuable: true })
    expect(specs[2].provider).toBe('acp-local')
  })

  it('falls back to the external leaf only on a host without persistence/query, and says so', async () => {
    const f = makeHost()
    const { service, specs } = fakeSubagentsService({ hangResult: true })
    const execute = acpDelegateActivationExecute({ service: new AcpDelegateService(f.host), subagents: service, continuableAvailable: () => false })
    const fallback = await execute({ task: 'fallback', agent: 'alpha' }, execWithAgent)
    expect(fallback).toMatchObject({ kind: 'activation', name: 'agent-1', agent: 'alpha' })
    expect(fallback).not.toHaveProperty('continuable')
    expect((fallback as { note?: string }).note).toContain('cannot persist session-backed children')
    expect(specs[0].provider).toBe('acp')

    // The retired flag cannot rescue the shape on such a host either: no child
    // Session can be created there, so `continuable:true` is equally ignored.
    const legacyTrue = await execute({ task: 'wants a child', agent: 'alpha', continuable: true }, execWithAgent)
    expect(legacyTrue).not.toHaveProperty('continuable')
    expect(specs[1].provider).toBe('acp')
  })
})

// ---- four-axis customization: the label carrier end to end (T2) ----

describe('acp_delegate native choice carrier (execute → start → begin)', () => {
  it('execute encodes the explicit choices into the activation label; the prompt stays the task', async () => {
    const f = makeHost()
    const { service, specs } = fakeSubagentsService({ hangResult: true })
    const execute = acpDelegateActivationExecute({ service: new AcpDelegateService(f.host), subagents: service, continuableAvailable: () => false })
    const choices = { model: 'm2', effort: 'high', mode: 'strict' }
    const value = await execute({ task: 'do it', agent: 'alpha', ...choices }, execWithAgent)
    expect(value).toMatchObject({ kind: 'activation', agent: 'alpha' })
    expect(specs[0].label).toBe(delegateLabel('alpha', 'do it', choices))
    expect(specs[0].label).toBe('alpha ⟦m=m2&e=high&o=strict⟧: do it')
    expect(specs[0].prompt).toEqual([{ type: 'text', text: 'do it' }])
    // No choices: the label stays byte-identical to the original format.
    await execute({ task: 'plain', agent: 'alpha' }, execWithAgent)
    expect(specs[1].label).toBe('alpha: plain')
  })

  it('the full chain applies the carried choices as writes before the prompt', async () => {
    const f = makeHost()
    f.liveOptions.set('session-1', { configOptions: configOptionsOf(['m1', 'm2'], ['high', 'low']), modes: modesOf('default', 'strict') })
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    f.onPrompt(async (sessionId) => {
      await gate
      f.emit({ type: 'session/update', sessionId, seq: 1, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'chosen answer' } } })
      f.emit({ type: 'turn/end', sessionId, turnId: 't', stopReason: 'end_turn' })
      return { turnId: 't' }
    })
    const { service, receipts } = fakeSubagentsService()
    service.registerProvider(new AcpSubagentProvider({ service: new AcpDelegateService(f.host) }))
    const execute = acpDelegateActivationExecute({ service: new AcpDelegateService(f.host), subagents: service, continuableAvailable: () => false })
    const value = await execute({ task: 'do it', agent: 'alpha', model: 'm2', effort: 'low', mode: 'strict' }, execWithAgent)
    expect(value).toMatchObject({ kind: 'activation', name: 'agent-1' })
    await tick()
    // The provider decoded the carrier and the core applied every axis in order.
    expect(f.calls.setMode).toEqual([{ sessionId: 'session-1', modeId: 'strict' }])
    expect(f.calls.setConfig).toEqual([
      { sessionId: 'session-1', configId: 'model', value: 'm2' },
      { sessionId: 'session-1', configId: 'thought', value: 'low' },
    ])
    expect(f.order.lastIndexOf('setConfig')).toBeLessThan(f.order.indexOf('prompt'))
    expect(f.calls.prompt).toEqual([{ sessionId: 'session-1', text: 'do it' }])
    release()
    const result = await receipts[0].result
    expect(result).toEqual({ output: [{ type: 'text', text: 'chosen answer' }], stopReason: 'completed' })
    expect(f.notices).toEqual([]) // every pick was live: nothing degraded
  })

  it('a stale explicit choice in the carrier settles error through the host notification path', async () => {
    const f = makeHost()
    f.liveOptions.set('session-1', { configOptions: configOptionsOf(['m1']), modes: modesOf('default') })
    const { service, receipts } = fakeSubagentsService()
    service.registerProvider(new AcpSubagentProvider({ service: new AcpDelegateService(f.host) }))
    const execute = acpDelegateActivationExecute({ service: new AcpDelegateService(f.host), subagents: service, continuableAvailable: () => false })
    // Pre-validation passes (the shape is legal); the LIVE check at run time
    // is what refuses — the activation exists, its result carries the error.
    const value = await execute({ task: 'do it', agent: 'alpha', model: 'ghost' }, execWithAgent)
    expect(value).toMatchObject({ kind: 'activation' })
    const result = await receipts[0].result
    expect(result.stopReason).toBe('error')
    expect(result.diagnostic).toContain('does not offer model "ghost"')
    expect(f.calls.prompt).toHaveLength(0)
    expect(f.calls.close).toEqual(['session-1'])
  })
})