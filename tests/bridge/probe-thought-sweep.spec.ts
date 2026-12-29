import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { methods, type ClientConnection } from '@agentclientprotocol/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  runProbeConfigOptions,
  type ProbeConfigOptionsHost,
  type ProbeThoughtSweepResult,
} from '../../src/bridge/bridge-session-ops.ts'
import { ModelCatalogService, type CatalogHost } from '../../src/bridge/catalog-service.ts'
import { EventHub } from '../../src/impl.ts'
import type { AcpAgentDef } from '../../src/protocol.ts'

function optionsFor(model: string, thoughtChoices?: Array<{ value: string; name: string }>, choices = ['m-a', 'm-b', 'm-c']): unknown[] {
  return [
    {
      configId: 'model',
      category: 'model',
      type: 'select',
      currentValue: model,
      options: choices.map(value => ({ value, name: value.toUpperCase() })),
    },
    ...(thoughtChoices === undefined ? [] : [{
      configId: 'effort',
      category: 'thought_level',
      type: 'select',
      currentValue: thoughtChoices[0]?.value ?? null,
      options: thoughtChoices,
    }]),
  ]
}

function fakeHost(
  initialOptions: unknown[],
  onSet: (value: string) => Promise<unknown>,
  alive = () => true,
): { host: ProbeConfigOptionsHost; setCalls: string[]; closed: () => number } {
  const setCalls: string[] = []
  let closed = 0
  const conn = {
    closed: new Promise<void>(() => {}),
    agent: {
      request: async (method: string, params: { value?: string }) => {
        if (method === methods.agent.session.new) return { sessionId: 's1', configOptions: structuredClone(initialOptions) }
        if (method === methods.agent.session.setConfigOption) {
          const value = String(params.value ?? '')
          setCalls.push(value)
          return onSet(value)
        }
        if (method === methods.agent.session.close) closed += 1
        return {}
      },
    },
  } as unknown as ClientConnection
  return {
    setCalls,
    closed: () => closed,
    host: {
      def: { id: 'mock', command: 'mock', args: [], cwd: tmpdir(), allowedCwdRoots: [tmpdir()] } as AcpAgentDef,
      conn: () => (alive() ? conn : undefined),
      ensureReady: async () => {},
      withStartupTimeout: request => request,
      mcpServersForSession: () => [],
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('thought-level sweep inside runProbeConfigOptions', () => {
  it('skips the initial model, handles no-thought models, skips errors and wrong echoes, and keeps initialOptions as return value', async () => {
    const initial = optionsFor('m-a', [{ value: 'low', name: 'Low' }], ['m-a', 'm-b', 'm-c', 'm-d'])
    let sweep: ProbeThoughtSweepResult | undefined
    const { host, setCalls, closed } = fakeHost(initial, async value => {
      if (value === 'm-b') return { configOptions: optionsFor('m-b', undefined, ['m-a', 'm-b', 'm-c', 'm-d']) }
      if (value === 'm-c') throw new Error('model disabled')
      // Echoes wrong model id: must be skipped so m-d is not poisoned.
      return { configOptions: optionsFor('m-a', [{ value: 'max', name: 'Max' }], ['m-a', 'm-b', 'm-c', 'm-d']) }
    })

    const returned = await runProbeConfigOptions(host, undefined, {
      selectSweepModels: () => ['m-a', 'm-b', 'm-c', 'm-d', 'm-b'],
      onThoughtSweep: result => { sweep = result },
    })

    expect(setCalls).toEqual(['m-b', 'm-c', 'm-d'])
    expect(closed()).toBe(1)
    expect(returned).toEqual(initial)
    expect(sweep).toEqual({
      observations: [
        { model: 'm-b', configOptions: optionsFor('m-b', undefined, ['m-a', 'm-b', 'm-c', 'm-d']) },
      ],
      total: 4,
      probed: 2,
      skipped: 2,
      truncated: false,
    })
  })

  it('truncates early after two consecutive timeouts without killing the probe close', async () => {
    vi.useFakeTimers()
    const initial = optionsFor('m-a', [{ value: 'low', name: 'Low' }], ['m-a', 'm-b', 'm-c', 'm-d'])
    let sweep: ProbeThoughtSweepResult | undefined
    const { host, setCalls, closed } = fakeHost(initial, async () => new Promise(() => {}))

    const run = runProbeConfigOptions(host, undefined, {
      selectSweepModels: () => ['m-a', 'm-b', 'm-c', 'm-d'],
      perModelTimeoutMs: 50,
      totalBudgetMs: 1_000,
      onThoughtSweep: result => { sweep = result },
    })
    await vi.advanceTimersByTimeAsync(150)
    await run

    expect(setCalls).toEqual(['m-b', 'm-c'])
    expect(closed()).toBe(1)
    expect(sweep).toEqual({
      observations: [],
      total: 4,
      probed: 1,
      skipped: 3,
      truncated: true,
    })
  })

  it('stops when the total budget expires', async () => {
    const initial = optionsFor('m-a', [{ value: 'low', name: 'Low' }], ['m-a', 'm-b', 'm-c'])
    let sweep: ProbeThoughtSweepResult | undefined
    const { host, setCalls } = fakeHost(initial, async value => ({
      configOptions: optionsFor(value, [{ value: 'high', name: 'High' }]),
    }))

    await runProbeConfigOptions(host, undefined, {
      selectSweepModels: () => ['m-a', 'm-b', 'm-c'],
      totalBudgetMs: 0,
      onThoughtSweep: result => { sweep = result },
    })

    expect(setCalls).toEqual([])
    expect(sweep).toEqual({
      observations: [],
      total: 3,
      probed: 1,
      skipped: 2,
      truncated: true,
    })
  })

  it('skips sweeping when the model selector is ambiguous', async () => {
    const ambiguous = [
      { configId: 'model_a', category: 'model', type: 'select', currentValue: 'x', options: [{ value: 'x', name: 'X' }] },
      { configId: 'model_b', category: 'model', type: 'select', currentValue: 'y', options: [{ value: 'y', name: 'Y' }] },
    ]
    let sweep: ProbeThoughtSweepResult | undefined = undefined
    const { host, setCalls } = fakeHost(ambiguous, async () => ({ configOptions: ambiguous }))

    await runProbeConfigOptions(host, undefined, {
      selectSweepModels: () => ['x', 'y'],
      onThoughtSweep: result => { sweep = result },
    })

    expect(setCalls).toEqual([])
    expect(sweep).toBeUndefined()
  })

  it('marks truncated when the connection dies during the final target request', async () => {
    let alive = true
    const initial = optionsFor('m-a', [{ value: 'low', name: 'Low' }], ['m-a', 'm-b'])
    let sweep: ProbeThoughtSweepResult | undefined
    const { host, setCalls } = fakeHost(
      initial,
      async () => {
        alive = false
        throw new Error('connection closed')
      },
      () => alive,
    )

    await runProbeConfigOptions(host, undefined, {
      selectSweepModels: () => ['m-a', 'm-b'],
      onThoughtSweep: result => { sweep = result },
    })

    expect(setCalls).toEqual(['m-b'])
    expect(sweep).toEqual({
      observations: [],
      total: 2,
      probed: 1,
      skipped: 1,
      truncated: true,
    })
  })

  it('resets consecutive timeout tracking after a successful or non-timeout response', async () => {
    vi.useFakeTimers()
    const initial = optionsFor('m-a', [{ value: 'low', name: 'Low' }], ['m-a', 'm-b', 'm-c', 'm-d'])
    let sweep: ProbeThoughtSweepResult | undefined
    const { host, setCalls } = fakeHost(initial, async value => {
      if (value === 'm-b' || value === 'm-d') {
        return new Promise((_resolve, reject) => {
          setTimeout(() => { reject(new Error('late rejection')) }, 200)
        })
      }
      return { configOptions: optionsFor('m-c', [{ value: 'high', name: 'High' }], ['m-a', 'm-b', 'm-c', 'm-d']) }
    })

    const run = runProbeConfigOptions(host, undefined, {
      selectSweepModels: () => ['m-a', 'm-b', 'm-c', 'm-d'],
      perModelTimeoutMs: 50,
      totalBudgetMs: 1_000,
      onThoughtSweep: result => { sweep = result },
    })
    await vi.advanceTimersByTimeAsync(250)
    await run

    expect(setCalls).toEqual(['m-b', 'm-c', 'm-d'])
    expect(sweep).toEqual({
      observations: [
        { model: 'm-c', configOptions: optionsFor('m-c', [{ value: 'high', name: 'High' }], ['m-a', 'm-b', 'm-c', 'm-d']) },
      ],
      total: 4,
      probed: 2,
      skipped: 2,
      truncated: false,
    })
  })

  it('sweeps every target when the initial model currentValue is missing', async () => {
    const initial = [
      {
        configId: 'model',
        category: 'model',
        type: 'select',
        currentValue: null,
        options: [{ value: 'm-a', name: 'M-A' }, { value: 'm-b', name: 'M-B' }],
      },
    ]
    let sweep: ProbeThoughtSweepResult | undefined
    const { host, setCalls } = fakeHost(initial, async value => ({
      configOptions: optionsFor(value, [{ value: 'high', name: 'High' }], ['m-a', 'm-b']),
    }))

    await runProbeConfigOptions(host, undefined, {
      selectSweepModels: () => ['m-a', 'm-b'],
      onThoughtSweep: result => { sweep = result },
    })

    expect(setCalls).toEqual(['m-a', 'm-b'])
    expect(sweep?.probed).toBe(2)
    expect(sweep?.skipped).toBe(0)
  })
})

describe('ModelCatalogService sweep absorption', () => {
  it('writes swept thoughtByModel entries once, preserves skipped entries, refreshes probed ones, and omits thoughtProbe on disk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-sweep-absorb-'))
    const file = join(dir, 'model-catalog.json')
    try {
      const hub = new EventHub()
      const broadcasts: string[] = []
      hub.subscribe(event => {
        if (event.type === 'catalog/updated') broadcasts.push(event.agentId)
      })
      const agent: AcpAgentDef = { id: 'mock', title: 'Mock', command: process.execPath, args: [] }
      let phase = 1
      const catalogHost: CatalogHost = {
        defOf: id => (id === agent.id ? agent : undefined),
        isAgentDeleted: () => false,
        bridgeForProbe: () => ({
          probeConfigOptions: async (_model, options) => {
            const initial = optionsFor('m-a', [{ value: 'low', name: 'Low' }], ['m-a', 'm-b', 'm-c'])
            if (phase === 1) {
              options?.onThoughtSweep?.({
                observations: [
                  { model: 'm-b', configOptions: optionsFor('m-b', [{ value: 'high', name: 'High' }], ['m-a', 'm-b', 'm-c']) },
                  { model: 'm-c', configOptions: optionsFor('m-c', undefined, ['m-a', 'm-b', 'm-c']) },
                ],
                total: 3,
                probed: 3,
                skipped: 0,
                truncated: false,
              })
            } else {
              options?.onThoughtSweep?.({
                observations: [
                  { model: 'm-b', configOptions: optionsFor('m-b', [{ value: 'low', name: 'Low' }, { value: 'max', name: 'Max' }], ['m-a', 'm-b', 'm-c']) },
                ],
                total: 3,
                probed: 2,
                skipped: 1,
                truncated: false,
              })
            }
            return initial
          },
        }),
        releaseProbe: () => {},
        liveForkCapability: () => undefined,
        patchDef: () => {},
        persistAgents: () => {},
        hub,
      }
      const service = new ModelCatalogService(catalogHost, file)

      const first = await service.probeAgentModels('mock')
      expect(first.thoughtProbe).toEqual({ total: 3, probed: 3, skipped: 0 })
      expect(broadcasts).toEqual(['mock'])
      expect(service.modelReasoning('mock', 'm-a')?.efforts.map(e => e.id)).toEqual(['low'])
      expect(service.modelReasoning('mock', 'm-b')?.efforts.map(e => e.id)).toEqual(['high'])
      expect(service.modelReasoning('mock', 'm-c')).toBeNull()
      // Agent-level thought stays anchored to initial model m-a.
      expect(service.catalogFor('mock')?.thought?.choices.map(c => c.value)).toEqual(['low'])

      const written = JSON.parse(readFileSync(file, 'utf-8')) as { agents: { mock: Record<string, unknown> } }
      expect(Object.hasOwn(written.agents.mock, 'thoughtProbe')).toBe(false)

      // Second probe refreshes m-b while skipping m-c: m-c keeps its cached null.
      phase = 2
      broadcasts.length = 0
      const second = await service.probeAgentModels('mock')
      expect(second.thoughtProbe).toEqual({ total: 3, probed: 2, skipped: 1 })
      expect(broadcasts).toEqual(['mock'])
      expect(service.modelReasoning('mock', 'm-b')?.efforts.map(e => e.id)).toEqual(['low', 'max'])
      expect(service.modelReasoning('mock', 'm-c')).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('transitions a cached thought slot to null when a model drops thought_level, and sweeps newly auto-discovered models', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-sweep-auto-'))
    const file = join(dir, 'model-catalog.json')
    try {
      const agent: AcpAgentDef = {
        id: 'mock',
        title: 'Mock',
        command: process.execPath,
        args: [],
        exposedModels: ['m-a'],
      }
      let selected: readonly string[] = []
      let phase = 1
      const catalogHost: CatalogHost = {
        defOf: id => (id === agent.id ? agent : undefined),
        isAgentDeleted: () => false,
        bridgeForProbe: () => ({
          probeConfigOptions: async (_model, options) => {
            if (phase === 1) {
              const initial = optionsFor('m-a', [{ value: 'low', name: 'Low' }], ['m-a', 'm-b'])
              selected = options?.selectSweepModels?.(initial) ?? []
              return initial
            }
            const refreshed = optionsFor('m-a', undefined, ['m-a', 'm-b', 'm-new'])
            selected = options?.selectSweepModels?.(refreshed) ?? []
            options?.onThoughtSweep?.({
              observations: [{ model: 'm-new', configOptions: optionsFor('m-new', [{ value: 'max', name: 'Max' }], ['m-a', 'm-b', 'm-new']) }],
              total: 2,
              probed: 2,
              skipped: 0,
              truncated: false,
            })
            return refreshed
          },
        }),
        releaseProbe: () => {},
        liveForkCapability: () => undefined,
        patchDef: (_id, patch) => { agent.exposedModels = patch.exposedModels },
        persistAgents: () => {},
        hub: new EventHub(),
      }
      const service = new ModelCatalogService(catalogHost, file)

      await service.probeAgentModels('mock')
      expect(selected).toEqual(['m-a'])
      expect(service.modelReasoning('mock', 'm-a')?.efforts.map(e => e.id)).toEqual(['low'])

      phase = 2
      await service.probeAgentModels('mock')
      // m-new is auto-discovered and swept on the same probe; m-a transitions from low -> null.
      expect(selected).toEqual(['m-a', 'm-new'])
      expect(service.modelReasoning('mock', 'm-a')).toBeNull()
      expect(service.modelReasoning('mock', 'm-new')?.efforts.map(e => e.id)).toEqual(['max'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('omits thoughtProbe when exposedModels is explicitly empty', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-sweep-empty-'))
    const file = join(dir, 'model-catalog.json')
    try {
      const agent: AcpAgentDef = {
        id: 'mock',
        title: 'Mock',
        command: process.execPath,
        args: [],
        exposedModels: [],
      }
      let selected: readonly string[] | undefined
      const catalogHost: CatalogHost = {
        defOf: id => (id === agent.id ? agent : undefined),
        isAgentDeleted: () => false,
        bridgeForProbe: () => ({
          probeConfigOptions: async (_model, options) => {
            const initial = optionsFor('m-a', [{ value: 'low', name: 'Low' }], ['m-a', 'm-b'])
            selected = options?.selectSweepModels?.(initial)
            return initial
          },
        }),
        releaseProbe: () => {},
        liveForkCapability: () => undefined,
        patchDef: () => {},
        persistAgents: () => {},
        hub: new EventHub(),
      }
      const service = new ModelCatalogService(catalogHost, file)
      const result = await service.probeAgentModels('mock')
      expect(selected).toEqual([])
      expect(result.thoughtProbe).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not resurrect a deleted agent when a sweep completes late', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-sweep-del-'))
    const file = join(dir, 'model-catalog.json')
    try {
      let deleted = false
      const catalogHost: CatalogHost = {
        defOf: id => (id === 'mock' && !deleted ? { id: 'mock', command: process.execPath, args: [] } : undefined),
        isAgentDeleted: () => deleted,
        bridgeForProbe: () => ({
          probeConfigOptions: async (_model, options) => {
            deleted = true
            options?.onThoughtSweep?.({
              observations: [{ model: 'm-b', configOptions: optionsFor('m-b', [{ value: 'high', name: 'High' }]) }],
              total: 2,
              probed: 2,
              skipped: 0,
              truncated: false,
            })
            return optionsFor('m-a', [{ value: 'low', name: 'Low' }])
          },
        }),
        releaseProbe: () => {},
        liveForkCapability: () => undefined,
        patchDef: () => {},
        persistAgents: () => {},
        hub: new EventHub(),
      }
      const service = new ModelCatalogService(catalogHost, file)
      await service.probeAgentModels('mock')
      expect(service.catalogFor('mock')).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
