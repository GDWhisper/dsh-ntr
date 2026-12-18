/**
 * Native on-demand advisor tool: definition shape, per-agent masking and
 * fail-closed registration. Operates on structural fakes (no real host loop).
 */
import { describe, expect, it, vi } from 'vitest'
import { AcpAdvisorToolRegistration, advisorToolDefinition } from '../src/bridge.ts'
import type { AdvisorSessionLike } from '../src/bridge.ts'
import { advisorToolFailureText } from '../src/impl.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'
import type { AcpAdvisorSettings } from '../src/protocol.ts'

interface FakeAgent {
  id: string
  session: AdvisorSessionLike
  restrict: Array<{ deny: string[] }>
  masked: number
  unmasked: number
  mask?: () => void
}

function makeAgent(id: string, restrictAvailable = true): FakeAgent {
  const row: FakeAgent = {
    id,
    session: { id, header: {} },
    restrict: [],
    masked: 0,
    unmasked: 0,
  }
  const tools = restrictAvailable
    ? {
      restrict: (filter: { deny: string[] }) => {
        row.restrict.push(filter)
        row.masked += 1
        const dispose = (): void => {
          if (row.mask !== dispose) return
          row.mask = undefined
          row.unmasked += 1
        }
        row.mask = dispose
        return dispose
      },
    }
    : {}
  Object.assign(row, { ctx: { tools } })
  return row
}

function makeContext(agents: FakeAgent[], toolsRegistration: { definitions: unknown[]; disposed: number }) {
  const listeners = new Map<string, (payload: unknown) => unknown>()
  const services = new Map<string, unknown>()
  const tools = {
    register: (definition: unknown) => {
      toolsRegistration.definitions.push(definition)
      return () => { toolsRegistration.disposed += 1 }
    },
    restrict: vi.fn(),
  }
  services.set('tools', tools)
  services.set('agents', { list: () => agents })
  return {
    get: (name: string) => services.get(name),
    on: (event: string, listener: (payload: unknown) => unknown) => {
      listeners.set(event, listener)
      return () => { listeners.delete(event) }
    },
    emit: (event: string, payload: unknown): unknown => listeners.get(event)?.(payload),
  }
}

async function flush(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 10))
}

describe('advisorToolDefinition', () => {
  it('is a zero-parameter tool with guidance and text output', async () => {
    const consult = vi.fn(async () => 'Advice text.')
    const definition = advisorToolDefinition({ consult })
    expect(definition.name).toBe('advisor')
    expect(definition.parameters).toEqual({ type: 'object', properties: {} })
    expect(definition.guidance.order).toBe('DEPLOYMENT_PERSONA_PREFIX')
    expect(definition.guidance.text).toContain('Call advisor BEFORE substantive work')
    expect(definition.description).toContain('takes NO parameters')
    expect(definition.description).toContain('entire conversation is forwarded automatically')
    const session = { id: 's1', header: {} } as AdvisorSessionLike
    await expect(definition.execute({}, { agent: { session } })).resolves.toEqual({ text: 'Advice text.' })
    expect(consult).toHaveBeenCalledWith(session, undefined)
    expect(definition.output.render({}, { text: 'Advice text.' })).toEqual([{ type: 'text', text: 'Advice text.' }])
  })

  it('folds a thrown consultation into the neutral failure text', async () => {
    const definition = advisorToolDefinition({ consult: async () => { throw new Error('boom') } })
    await expect(definition.execute({}, {})).resolves.toEqual({ text: advisorToolFailureText('provider_error') })
  })
})

describe('AcpAdvisorToolRegistration', () => {
  it('registers once, masks before eligibility, and lifts the mask only for eligible agents', async () => {
    const eligible = makeAgent('a1')
    const ineligible = makeAgent('a2')
    const agents = [eligible, ineligible]
    const registration = { definitions: [] as unknown[], disposed: 0 }
    const ctx = makeContext(agents, registration)
    const settings: AcpAdvisorSettings = {
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      mode: 'tool',
      model: { provider: 'p', model: 'm' },
    }
    const tool = new AcpAdvisorToolRegistration({
      ctx,
      settings: () => settings,
      eligible: async session => session.id === 'a1' || session.id === 'a3',
      consult: async () => 'ok',
    })
    tool.sync()
    await flush()
    expect(registration.definitions).toHaveLength(1)
    expect((registration.definitions[0] as { name: string }).name).toBe('advisor')
    expect(eligible.restrict).toEqual([{ deny: ['advisor'] }])
    expect(ineligible.restrict).toEqual([{ deny: ['advisor'] }])
    expect(eligible.mask).toBeUndefined()
    expect(eligible.unmasked).toBe(1)
    expect(ineligible.mask).toBeDefined()
    expect(ineligible.unmasked).toBe(0)

    settings.mode = 'proactive'
    tool.sync()
    await flush()
    expect(registration.disposed).toBe(1)
    expect(ineligible.unmasked).toBe(1)

    // A new agent is masked on creation while the tool is live; its mask lifts once eligible.
    settings.mode = 'tool'
    tool.sync()
    await flush()
    const created = makeAgent('a3')
    agents.push(created)
    const announced = ctx.emit('agent/created', { agent: created })
    expect(announced).toBeInstanceOf(Promise)
    expect(created.restrict).toHaveLength(1)
    await announced
    expect(created.unmasked).toBe(1)
    tool.dispose()
  })

  it('fails closed when an agent cannot be restricted, instead of leaking the tool', async () => {
    const bad = makeAgent('a1', false)
    const registration = { definitions: [] as unknown[], disposed: 0 }
    const notify = vi.fn()
    const tool = new AcpAdvisorToolRegistration({
      ctx: makeContext([bad], registration),
      settings: () => ({ ...DEFAULT_ADVISOR_SETTINGS, enabled: true, mode: 'tool', model: { provider: 'p', model: 'm' } }),
      eligible: async () => true,
      consult: async () => 'ok',
      notify,
    })
    tool.sync()
    await flush()
    expect(registration.definitions).toHaveLength(0)
    expect(notify).toHaveBeenCalled()
    tool.dispose()
  })

  it('does not resurrect registration or listeners when disposed mid-sync', async () => {
    const agent = makeAgent('a1')
    const registration = { definitions: [] as unknown[], disposed: 0 }
    const settings: AcpAdvisorSettings = {
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      mode: 'tool',
      model: { provider: 'p', model: 'm' },
    }
    let release: (value: boolean) => void = () => {}
    const gate = new Promise<boolean>(resolve => { release = resolve })
    let eligibilityCalls = 0
    const tool = new AcpAdvisorToolRegistration({
      ctx: makeContext([agent], registration),
      settings: () => settings,
      eligible: async () => {
        eligibilityCalls += 1
        return await gate
      },
      consult: async () => 'ok',
    })
    const running = tool.sync()
    while (eligibilityCalls === 0) await new Promise(resolve => setTimeout(resolve, 0))
    tool.sync()
    tool.dispose()
    release(true)
    await running
    await flush()
    expect(registration.definitions).toHaveLength(1)
    expect(registration.disposed).toBe(1)
    expect(eligibilityCalls).toBe(1)
  })

  it('does not register while the global switch is off or the mode is proactive', async () => {
    const agent = makeAgent('a1')
    const registration = { definitions: [] as unknown[], disposed: 0 }
    const settings: AcpAdvisorSettings = { ...DEFAULT_ADVISOR_SETTINGS, enabled: false, model: { provider: 'p', model: 'm' } }
    const tool = new AcpAdvisorToolRegistration({
      ctx: makeContext([agent], registration),
      settings: () => settings,
      eligible: async () => true,
      consult: async () => 'ok',
    })
    tool.sync()
    await flush()
    expect(registration.definitions).toHaveLength(0)
    expect(agent.restrict).toHaveLength(0)
    settings.enabled = true
    settings.mode = 'proactive'
    tool.sync()
    await flush()
    expect(registration.definitions).toHaveLength(0)
    tool.dispose()
  })
})
