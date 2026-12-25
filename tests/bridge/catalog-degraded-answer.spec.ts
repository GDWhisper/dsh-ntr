import { describe, expect, it } from 'vitest'
import { ModelCatalogService, type CatalogHost } from '../../src/bridge/catalog-service.ts'
import { EventHub } from '../../src/impl.ts'
import type { AcpAgentDef, AcpEvent } from '../../src/protocol.ts'

/**
 * A usable `configOptions` answer can still be a DEGRADED one: when AGY's own
 * available-models fetch fails, its session answer carries `mode` alone and
 * loses the `model` / `thought_level` slots. Taking that as the complete catalog
 * wipes the learned model list. These tests pin the last-known retention and
 * that a COMPLETE answer can still drop a model the agent really retired.
 */

const agy: AcpAgentDef = { id: 'agy', title: 'Antigravity CLI', command: 'agy', args: ['acp'] }

function hostFor(hub: EventHub, agent: AcpAgentDef = agy): CatalogHost {
  return {
    defOf: id => (id === agent.id ? agent : undefined),
    isAgentDeleted: () => false,
    bridgeForProbe: () => ({ probeConfigOptions: async () => undefined }),
    releaseProbe: () => {},
    liveForkCapability: () => undefined,
    patchDef: () => {},
    persistAgents: () => {},
    hub,
  }
}

function modeOption(): Record<string, unknown> {
  return {
    configId: 'mode',
    name: 'Mode',
    category: 'mode',
    currentValue: 'default',
    options: [{ value: 'default', name: 'Default' }, { value: 'auto', name: 'Auto' }],
  }
}

function completeAnswer(): unknown[] {
  return [
    {
      configId: 'model',
      name: 'Model',
      category: 'model',
      currentValue: 'gemini-helium',
      options: [
        { value: 'gemini-helium', name: 'Gemini Helium' },
        { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
      ],
    },
    {
      configId: 'thought_level',
      name: 'Thinking Level',
      category: 'thought_level',
      currentValue: 'high',
      options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
    },
    modeOption(),
  ]
}

/** What AGY answers when its model catalog fetch fails: other options only. */
function degradedAnswer(): unknown[] {
  return [modeOption()]
}

describe('degraded configOptions answers', () => {
  it('keeps the last known model slots when a usable AGY answer drops them', () => {
    const hub = new EventHub()
    const announced: AcpEvent[] = []
    hub.subscribe(event => { announced.push(event) })
    const service = new ModelCatalogService(hostFor(hub))

    service.absorbCatalog('agy', completeAnswer())
    expect(service.catalogFor('agy')?.model?.choices.map(choice => choice.value))
      .toEqual(['gemini-helium', 'gemini-4-hydrogen'])
    expect(service.modelReasoning('agy', 'gemini-helium')?.efforts.map(effort => effort.id))
      .toEqual(['low', 'high'])
    const before = JSON.stringify(service.catalogFor('agy'))
    const updatesBefore = announced.filter(event => event.type === 'catalog/updated').length

    // The degraded answer has a mode option but no model slot at all.
    service.absorbCatalog('agy', degradedAnswer())

    // Last-known model slots survive, byte for byte (so no redundant frame).
    expect(JSON.stringify(service.catalogFor('agy'))).toBe(before)
    expect(service.catalogFor('agy')?.model?.currentValue).toBe('gemini-helium')
    // The kept model's thought levels were NOT rewritten as 'observed without a thought axis'.
    expect(service.modelReasoning('agy', 'gemini-helium')?.efforts.map(effort => effort.id))
      .toEqual(['low', 'high'])
    expect(announced.filter(event => event.type === 'catalog/updated')).toHaveLength(updatesBefore)
  })

  it('still accepts a complete answer, so a model the agent really dropped goes away', () => {
    const service = new ModelCatalogService(hostFor(new EventHub()))
    service.absorbCatalog('agy', completeAnswer())
    const shrunk: unknown[] = [
      {
        configId: 'model',
        name: 'Model',
        category: 'model',
        currentValue: 'gemini-helium',
        options: [{ value: 'gemini-helium', name: 'Gemini Helium' }],
      },
      modeOption(),
    ]
    service.absorbCatalog('agy', shrunk)
    expect(service.catalogFor('agy')?.model?.choices.map(choice => choice.value)).toEqual(['gemini-helium'])
  })

  it('leaves other agents on whole-answer replacement', () => {
    const mock: AcpAgentDef = { id: 'mock', title: 'Mock', command: process.execPath, args: [] }
    const service = new ModelCatalogService(hostFor(new EventHub(), mock))
    service.absorbCatalog('mock', completeAnswer())
    service.absorbCatalog('mock', degradedAnswer())
    expect(service.catalogFor('mock')?.model).toBeUndefined()
  })
})
