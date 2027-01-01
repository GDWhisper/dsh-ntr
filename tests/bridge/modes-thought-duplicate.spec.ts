import { describe, expect, it } from 'vitest'
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { buildNewLiveSession } from '../../src/bridge/bridge-session-ops.ts'
import { ModelCatalogService, type CatalogHost } from '../../src/bridge/catalog-service.ts'
import { applyDerivedSessionUpdate } from '../../src/bridge/shape.ts'
import type { LiveSession } from '../../src/bridge/turn-stream.ts'
import { EventHub, Transcript } from '../../src/impl.ts'
import type { AcpAgentDef, AcpEvent } from '../../src/protocol.ts'

/**
 * pi-acp publishes pi's thinking levels through BOTH its `session/new`
 * `modes` payload and a `thought_level` config option. Read literally, those
 * modes land in the composer's permission seat (the agent's own mode switch)
 * as a second thinking-level list whose picks go to an unimplemented
 * `session/set_mode`. The host drops a `modes` payload that only restates the
 * session's own `thought_level` option; these cases pin that decision at the
 * two places a session learns its modes.
 */

const PI_CONFIG_OPTIONS = [
  {
    configId: 'thought_level',
    name: 'Thinking',
    type: 'select',
    category: 'thought_level',
    currentValue: 'high',
    options: [
      { value: 'off', name: 'Thinking: off' },
      { value: 'high', name: 'Thinking: high' },
    ],
  },
]

const PI_MODES = {
  currentModeId: 'high',
  availableModes: [
    { id: 'off', name: 'Thinking: off' },
    { id: 'high', name: 'Thinking: high' },
  ],
}

const REAL_MODES = {
  currentModeId: 'default',
  availableModes: [
    { id: 'default', name: 'Always Ask' },
    { id: 'plan', name: 'Plan' },
  ],
}

function freshSession(modes?: LiveSession['modes'], configOptions?: unknown[]): LiveSession {
  return {
    sessionId: 'acp-1',
    agentId: 'pi',
    acpSessionId: 'native-1',
    cwd: '/w',
    running: false,
    turnSeq: 0,
    lifecycle: 'live',
    lastAgentActivityAt: 0,
    activeToolCalls: new Set(),
    transcript: new Transcript(100),
    ...(modes === undefined ? {} : { modes }),
    ...(configOptions === undefined ? {} : { configOptions }),
  }
}

function update(value: Record<string, unknown>): SessionUpdate {
  return value as unknown as SessionUpdate
}

describe('session modes that restate thought_level are dropped', () => {
  it('drops pi-style thinking levels reported as session modes on session/new', () => {
    const session = buildNewLiveSession({
      agentId: 'pi',
      acpSessionId: 'native-1',
      cwd: '/w',
      transcriptMax: 100,
      modes: PI_MODES,
      configOptions: PI_CONFIG_OPTIONS,
    })
    expect(session.modes).toBeUndefined()
    expect(session.configOptions).toEqual(PI_CONFIG_OPTIONS)
  })

  it('keeps a real permission-mode list beside a thought_level option', () => {
    const session = buildNewLiveSession({
      agentId: 'omp',
      acpSessionId: 'native-1',
      cwd: '/w',
      transcriptMax: 100,
      modes: REAL_MODES,
      configOptions: PI_CONFIG_OPTIONS,
    })
    expect(session.modes?.availableModes.map(mode => mode.id)).toEqual(['default', 'plan'])
  })

  it('keeps modes whose current id disagrees with the thought option', () => {
    const session = buildNewLiveSession({
      agentId: 'pi',
      acpSessionId: 'native-1',
      cwd: '/w',
      transcriptMax: 100,
      modes: { ...PI_MODES, currentModeId: 'off' },
      configOptions: PI_CONFIG_OPTIONS,
    })
    expect(session.modes?.currentModeId).toBe('off')
  })

  it('does not let current_mode_update conjure a modes object', () => {
    const session = freshSession(undefined, PI_CONFIG_OPTIONS)
    applyDerivedSessionUpdate(session, 'pi', update({ sessionUpdate: 'current_mode_update', currentModeId: 'high' }))
    expect(session.modes).toBeUndefined()
  })

  it('drops mirrored modes when a later config_option_update reveals them', () => {
    const session = freshSession(PI_MODES, undefined)
    applyDerivedSessionUpdate(session, 'pi', update({ sessionUpdate: 'config_option_update', configOptions: PI_CONFIG_OPTIONS }))
    expect(session.modes).toBeUndefined()
    expect(session.configOptions).toEqual(PI_CONFIG_OPTIONS)
  })

  it('derives modes from a mode config option only for ACP v2, leaving v1 modes authoritative', () => {
    const modeOptions = [
      {
        configId: 'mode', name: 'Permission mode', category: 'mode', type: 'select', currentValue: 'default',
        options: [{ value: 'default', name: 'Default' }, { value: 'yolo', name: 'Yolo' }],
      },
    ]
    const v1 = freshSession(REAL_MODES, undefined)
    applyDerivedSessionUpdate(v1, 'omp', update({ sessionUpdate: 'config_option_update', configOptions: modeOptions }))
    expect(v1.modes?.availableModes.map(mode => mode.id)).toEqual(['default', 'plan'])
    expect(v1.configOptions).toEqual(modeOptions)

    const v2 = freshSession(undefined, undefined)
    applyDerivedSessionUpdate(v2, 'qoder-acp', update({ sessionUpdate: 'config_option_update', configOptions: modeOptions }))
    expect(v2.modes?.currentModeId).toBe('default')
    expect(v2.modes?.availableModes.map(mode => mode.id)).toEqual(['default', 'yolo'])
  })
})

function catalogServiceFor(agentId: string, hub: EventHub): ModelCatalogService {
  const def: AcpAgentDef = { id: agentId, title: agentId, command: 'x' }
  const host: CatalogHost = {
    defOf: id => (id === agentId ? def : undefined),
    isAgentDeleted: () => false,
    bridgeForProbe: () => ({ probeConfigOptions: async () => undefined }),
    releaseProbe: () => {},
    liveForkCapability: () => undefined,
    patchDef: () => {},
    persistAgents: () => {},
    hub,
  }
  return new ModelCatalogService(host)
}

describe('session modes feed the agent catalog', () => {
  it('adds a modes-only permission list when configOptions carries no mode slot', () => {
    const hub = new EventHub()
    const events: AcpEvent[] = []
    hub.subscribe(event => { events.push(event) })
    const service = catalogServiceFor('doubao', hub)
    service.absorbCatalog('doubao', PI_CONFIG_OPTIONS, undefined, REAL_MODES)
    expect(service.catalogFor('doubao')?.mode).toEqual({
      configId: 'mode',
      name: 'Mode',
      currentValue: 'default',
      choices: [
        { value: 'default', name: 'Always Ask' },
        { value: 'plan', name: 'Plan' },
      ],
    })
    expect(service.agentCatalog('doubao').mode).toEqual({
      currentValue: 'default',
      choices: [
        { id: 'default', name: 'Always Ask' },
        { id: 'plan', name: 'Plan' },
      ],
    })
    expect(events.filter(event => event.type === 'catalog/updated')).toHaveLength(1)
  })

  it('folds a modes-only answer without wiping the other last-known slots', () => {
    const service = catalogServiceFor('doubao', new EventHub())
    service.absorbCatalog('doubao', PI_CONFIG_OPTIONS, undefined, REAL_MODES)
    // Empty configOptions is a non-answer, but the modes answer still updates
    // the mode slot and keeps the last-known thought list.
    service.absorbCatalog('doubao', [], undefined, { ...REAL_MODES, currentModeId: 'plan' })
    expect(service.catalogFor('doubao')?.thought?.choices.map(choice => choice.value)).toEqual(['off', 'high'])
    expect(service.catalogFor('doubao')?.mode?.currentValue).toBe('plan')
  })

  it('never promotes thought-mirroring modes into the mode slot', () => {
    const service = catalogServiceFor('pi', new EventHub())
    service.absorbCatalog('pi', PI_CONFIG_OPTIONS, undefined, PI_MODES)
    expect(service.catalogFor('pi')?.mode).toBeUndefined()
    // Even when a later answer carries empty/unusable configOptions (a
    // restored session), the cached thought slot still identifies the modes.
    service.absorbCatalog('pi', [], undefined, PI_MODES)
    expect(service.catalogFor('pi')?.mode).toBeUndefined()
  })

  it('keeps modes whose current id disagrees with a cached thought option', () => {
    const service = catalogServiceFor('pi', new EventHub())
    service.absorbCatalog('pi', PI_CONFIG_OPTIONS)
    service.absorbCatalog('pi', PI_CONFIG_OPTIONS, undefined, { ...PI_MODES, currentModeId: 'off' })
    expect(service.catalogFor('pi')?.mode?.choices.map(choice => choice.value)).toEqual(['off', 'high'])
  })

  it('keeps a cached mode slot when a load/fork answer omits modes', () => {
    const service = catalogServiceFor('doubao', new EventHub())
    service.absorbCatalog('doubao', PI_CONFIG_OPTIONS, undefined, REAL_MODES)
    service.absorbCatalog('doubao', PI_CONFIG_OPTIONS, undefined, undefined, true)
    expect(service.catalogFor('doubao')?.mode?.choices.map(choice => choice.value)).toEqual(['default', 'plan'])
    expect(service.catalogFor('doubao')?.mode?.currentValue).toBe('default')
  })

  it('keeps the catalog current mode when a load/fork answer names a session pick', () => {
    const service = catalogServiceFor('doubao', new EventHub())
    service.absorbCatalog('doubao', PI_CONFIG_OPTIONS, undefined, REAL_MODES)
    service.absorbCatalog('doubao', PI_CONFIG_OPTIONS, undefined, { ...REAL_MODES, currentModeId: 'plan' }, true)
    expect(service.catalogFor('doubao')?.mode?.currentValue).toBe('default')
    expect(service.catalogFor('doubao')?.mode?.choices.map(choice => choice.value)).toEqual(['default', 'plan'])
    // A fresh session/new answer is the agent's own default and may move it.
    service.absorbCatalog('doubao', PI_CONFIG_OPTIONS, undefined, { ...REAL_MODES, currentModeId: 'plan' })
    expect(service.catalogFor('doubao')?.mode?.currentValue).toBe('plan')
  })
})
