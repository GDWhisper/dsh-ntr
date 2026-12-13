import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AcpVirtualToolRegistration,
  acpVirtualToolDefinition,
  admitsAcpVirtualTool,
  recordAcpToolOutput,
  releaseAllToolOutputWaiters,
  routeBindingRegistry,
  type VirtualToolSource,
} from '../../src/bridge.ts'
import { ACP_TOOL_CALL_NAME } from '../../src/impl.ts'
import { isRegistryToolsPlane } from '../../src/bridge/tools-plane.ts'
import { apply } from '../../src/index.ts'

interface RegisteredEntry {
  definition: { name: string }
  when?: (ctx: { agent?: unknown; modelSelection?: unknown; signal?: AbortSignal }) => boolean | Promise<boolean>
}

/**
 * Two-layer ToolsService double modeling DSH `0.2.2+` (`global` + per-scope
 * shadowing, `resolve()` step-time `when` admission, and `executable()`).
 */
function scopedToolsServiceOf() {
  const globalLayer = new Map<string, RegisteredEntry>()
  const scopedLayers = new Map<object, Map<string, RegisteredEntry>>()

  const viewOf = (scope?: object) => {
    const merged = new Map<string, RegisteredEntry>(globalLayer)
    if (scope !== undefined) {
      const own = scopedLayers.get(scope)
      if (own !== undefined) {
        for (const [name, entry] of own) merged.set(name, entry)
      }
    }
    return merged
  }

  const registerIn = (
    layer: Map<string, RegisteredEntry>,
    definition: { name: string },
    options?: { when?: RegisteredEntry['when'] },
  ) => {
    if (layer.has(definition.name)) {
      throw new Error(`tool "${definition.name}" is already registered in this layer`)
    }
    const entry: RegisteredEntry = { definition, when: options?.when }
    layer.set(definition.name, entry)
    return () => {
      if (layer.get(definition.name) === entry) layer.delete(definition.name)
    }
  }

  const makeView = (scope?: object) => ({
    get: vi.fn((name: string, target?: object) => viewOf(target ?? scope).get(name)?.definition),
    register: vi.fn((def: { name: string }, options?: { when?: RegisteredEntry['when'] }) => (
      registerIn(scope === undefined ? globalLayer : (scopedLayers.get(scope) ?? (() => {
        const m = new Map<string, RegisteredEntry>()
        scopedLayers.set(scope, m)
        return m
      })()), def, options)
    )),
    resolve: vi.fn(async (context: { agent?: object; modelSelection?: unknown; signal?: AbortSignal }) => {
      const merged = viewOf(context.agent)
      const admitted = new Map<string, { name: string }>()
      for (const [name, entry] of merged) {
        const enabled = entry.when === undefined || await entry.when(context)
        if (enabled) admitted.set(name, entry.definition)
      }
      return {
        view: (target?: object) => (target === context.agent ? admitted : new Map()),
        dispose: () => {},
      }
    }),
    executable: vi.fn((name: string, target?: object, toolSet?: { view: (s?: object) => Map<string, unknown> }) => {
      if (toolSet !== undefined) return toolSet.view(target).get(name)
      const entry = viewOf(target).get(name)
      return entry?.when === undefined ? entry?.definition : undefined
    }),
  })

  return {
    globalLayer,
    scopedLayers,
    root: makeView(undefined),
    scoped: (scope: object) => makeView(scope),
  }
}

describe('admitsAcpVirtualTool', () => {
  it('admits steps routed to provider "acp" in standard and other non-NTR presets', () => {
    expect(admitsAcpVirtualTool({
      agent: { session: { header: { agentPreset: 'standard' } } },
      modelSelection: { provider: 'acp', model: 'codebuddy@hy4flash-free' },
    })).toBe(true)

    expect(admitsAcpVirtualTool({
      modelSelection: { provider: 'acp', model: 'pi' },
    })).toBe(true)
  })

  it('admits steps whose session preset is "acp" (NTR mode)', () => {
    expect(admitsAcpVirtualTool({
      agent: { session: { header: { agentPreset: 'acp' } } },
      modelSelection: { provider: 'deepseek-official', model: 'deepseek-v4' },
    })).toBe(true)
  })

  it('folds agent-preset/selected over frozen header.agentPreset across events, seq/eventAt, and snapshotEvents', () => {
    // Switched from acp -> standard on a blank session: header stays 'acp',
    // latest selection event wins so standard native turns do not leak it.
    expect(admitsAcpVirtualTool({
      agent: {
        session: {
          header: { agentPreset: 'acp' },
          events: [{ type: 'agent-preset/selected', data: { agentPreset: 'standard' } }],
        },
      },
      modelSelection: { provider: 'deepseek-official', model: 'deepseek-v4' },
    })).toBe(false)

    // DSH 0.2.2+ Session shape: seq + eventAt (without deprecated events array).
    const log = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'agent-preset/selected', data: { agentPreset: 'standard' } },
    ]
    expect(admitsAcpVirtualTool({
      agent: {
        session: {
          header: { agentPreset: 'acp' },
          seq: log.length,
          eventAt: (i: number) => log[i],
        },
      },
      modelSelection: { provider: 'deepseek-official', model: 'deepseek-v4' },
    })).toBe(false)

    // Switched from standard -> acp via snapshotEvents(): admits NTR step.
    expect(admitsAcpVirtualTool({
      agent: {
        session: {
          header: { agentPreset: 'standard' },
          snapshotEvents: () => [{ type: 'agent-preset/selected', data: { agentPreset: 'acp' } }],
        },
      },
      modelSelection: { provider: 'deepseek-official', model: 'deepseek-v4' },
    })).toBe(true)
  })

  it('excludes non-ACP models in non-NTR presets', () => {
    expect(admitsAcpVirtualTool({
      agent: { session: { header: { agentPreset: 'standard' } } },
      modelSelection: { provider: 'deepseek-official', model: 'deepseek-v4' },
    })).toBe(false)

    expect(admitsAcpVirtualTool({
      agent: { session: { header: { agentPreset: 'minimal' } } },
      modelSelection: { provider: 'openai', model: 'gpt-5' },
    })).toBe(false)
  })

  it('degrades safely on missing or malformed context values', () => {
    expect(admitsAcpVirtualTool({})).toBe(false)
    expect(admitsAcpVirtualTool(null as never)).toBe(false)
    expect(admitsAcpVirtualTool({ agent: null, modelSelection: 'acp' })).toBe(false)
  })
})

describe('AcpVirtualToolRegistration', () => {
  afterEach(() => {
    const registry = routeBindingRegistry()
    registry.toolResults.clear()
    registry.toolOutputFinal.clear()
    releaseAllToolOutputWaiters()
  })

  it('registers globally with step-time `when` on hosts exposing `tools.resolve`, and disposes cleanly', () => {
    const disposeTool = vi.fn()
    const entries = new Map<string, unknown>()
    const tools = {
      get: vi.fn((name: string) => entries.get(name)),
      register: vi.fn((def: { name: string }, _opts?: unknown) => {
        entries.set(def.name, def)
        return () => {
          disposeTool()
          entries.delete(def.name)
        }
      }),
      resolve: vi.fn(),
    }
    const reg = new AcpVirtualToolRegistration({
      ctx: { get: (k: string) => (k === 'tools' ? tools : undefined) },
    })

    reg.sync()
    expect(reg.isRegistered).toBe(true)
    expect(tools.register).toHaveBeenCalledTimes(1)
    expect(tools.register).toHaveBeenCalledWith(
      expect.objectContaining({ name: ACP_TOOL_CALL_NAME }),
      expect.objectContaining({ when: admitsAcpVirtualTool }),
    )

    // Idempotent second sync does not double-register.
    reg.sync()
    expect(tools.register).toHaveBeenCalledTimes(1)

    reg.dispose()
    expect(reg.isRegistered).toBe(false)
    expect(disposeTool).toHaveBeenCalledTimes(1)
    expect(entries.has(ACP_TOOL_CALL_NAME)).toBe(false)
  })

  it('skips global registration on legacy hosts without `tools.resolve`', () => {
    const tools = {
      get: vi.fn(() => undefined),
      register: vi.fn(),
    }
    const notify = vi.fn()
    const reg = new AcpVirtualToolRegistration({
      ctx: { get: (k: string) => (k === 'tools' ? tools : undefined) },
      notify,
    })

    reg.sync()
    expect(reg.isRegistered).toBe(false)
    expect(tools.register).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })

  it('retries via ctx.inject when tools arrives late, and ignores late delivery after dispose', () => {
    let tools: unknown
    const callbacks: Array<() => void> = []
    const disposeTool = vi.fn()
    const ctx = {
      get: (k: string) => (k === 'tools' ? tools : undefined),
      inject: vi.fn((_deps: string[], cb: () => void) => { callbacks.push(cb) }),
    }
    const reg = new AcpVirtualToolRegistration({ ctx })
    reg.sync()
    expect(reg.isRegistered).toBe(false)
    expect(ctx.inject).toHaveBeenCalledTimes(1)

    // Subsequent sync before arrival does not arm a duplicate inject.
    reg.sync()
    expect(ctx.inject).toHaveBeenCalledTimes(1)

    // Late arrival while alive registers once.
    tools = {
      get: vi.fn(() => undefined),
      register: vi.fn(() => disposeTool),
      resolve: vi.fn(),
    }
    callbacks[0]()
    expect(reg.isRegistered).toBe(true)

    // A second registration disposed before late delivery must stay unregistered.
    const lateCallbacks: Array<() => void> = []
    let lateTools: unknown
    const lateReg = new AcpVirtualToolRegistration({
      ctx: {
        get: (k: string) => (k === 'tools' ? lateTools : undefined),
        inject: (_deps: string[], cb: () => void) => { lateCallbacks.push(cb) },
      },
    })
    lateReg.sync()
    lateReg.dispose()
    lateTools = {
      get: vi.fn(() => undefined),
      register: vi.fn(),
      resolve: vi.fn(),
    }
    lateCallbacks[0]()
    expect(lateReg.isRegistered).toBe(false)
    expect((lateTools as { register: ReturnType<typeof vi.fn> }).register).not.toHaveBeenCalled()
  })

  it('skips registration and warns once when a foreign tool already occupies the reserved name', () => {
    const foreign = {
      name: ACP_TOOL_CALL_NAME,
      description: 'foreign real host tool',
      parameters: { type: 'object', properties: { cmd: { type: 'string' } } },
    }
    const tools = {
      get: vi.fn((name: string) => (name === ACP_TOOL_CALL_NAME ? foreign : undefined)),
      register: vi.fn(),
      resolve: vi.fn(),
    }
    const notify = vi.fn()
    const reg = new AcpVirtualToolRegistration({
      ctx: { get: (k: string) => (k === 'tools' ? tools : undefined) },
      notify,
    })

    reg.sync()
    reg.sync()
    expect(reg.isRegistered).toBe(false)
    expect(tools.register).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('catches throwing tools.register and notifies once', () => {
    const tools = {
      get: vi.fn(() => undefined),
      register: vi.fn(() => { throw new Error('boom') }),
      resolve: vi.fn(),
    }
    const notify = vi.fn()
    const reg = new AcpVirtualToolRegistration({
      ctx: { get: (k: string) => (k === 'tools' ? tools : undefined) },
      notify,
    })

    expect(() => reg.sync()).not.toThrow()
    expect(reg.isRegistered).toBe(false)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0][0]).toContain('boom')
  })

  it('reuses a permanent (no-disposer) matching schema silently after dispose and re-sync', () => {
    const entries = new Map<string, unknown>()
    const tools = {
      get: vi.fn((name: string) => entries.get(name)),
      register: vi.fn((def: { name: string }) => {
        entries.set(def.name, def)
        return undefined
      }),
      resolve: vi.fn(),
    }
    const notify = vi.fn()
    const first = new AcpVirtualToolRegistration({
      ctx: { get: (k: string) => (k === 'tools' ? tools : undefined) },
      notify,
    })
    first.sync()
    expect(first.isRegistered).toBe(true)
    first.dispose()
    expect(entries.has(ACP_TOOL_CALL_NAME)).toBe(true)

    const second = new AcpVirtualToolRegistration({
      ctx: { get: (k: string) => (k === 'tools' ? tools : undefined) },
      notify,
    })
    second.sync()
    expect(tools.register).toHaveBeenCalledTimes(1)
    expect(notify).not.toHaveBeenCalled()
  })

  it('coexists with acp-guard.mjs in two-layer ToolsService: dsh-ntr first, HMR reload, and guard first', async () => {
    const svc = scopedToolsServiceOf()
    const ntrPresetScope = {}
    const ntrAgent = Object.assign({}, ntrPresetScope, {
      session: { header: { agentPreset: 'acp' } },
    })
    // Ensure prototype chain / exact scoped key lookup: use ntrPresetScope as the
    // scope for both guard registration and guard execution lookup.
    const presetTools = svc.scoped(ntrPresetScope)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const guard = await import('../../presets/acp/acp-guard.mjs')

    try {
      // 1. Order A: dsh-ntr mounts first, then acp-guard mounts on preset scope.
      const reg1 = new AcpVirtualToolRegistration({
        ctx: { get: (k: string) => (k === 'tools' ? svc.root : undefined) },
      })
      reg1.sync()
      expect(svc.globalLayer.has(ACP_TOOL_CALL_NAME)).toBe(true)

      const listeners1 = new Map<string, (payload: unknown, next: () => Promise<unknown>) => Promise<unknown>>()
      guard.apply({
        on: (name: string, fn: (payload: unknown, next: () => Promise<unknown>) => Promise<unknown>) => {
          listeners1.set(name, fn)
          return () => {}
        },
        get: (name: string) => (name === 'tools' ? presetTools : undefined),
      } as never, undefined)
      // Global entry already visible to 1-arg tools.get(name), so guard skips preset register.
      expect(svc.scopedLayers.get(ntrPresetScope)?.has(ACP_TOOL_CALL_NAME) ?? false).toBe(false)

      // Standard mode step resolution: ACP model admitted, native model excluded.
      const standardAgent = { session: { header: { agentPreset: 'standard' } } }
      const acpToolSet = await svc.root.resolve({
        agent: standardAgent,
        modelSelection: { provider: 'acp', model: 'codebuddy@hy4flash-free' },
      })
      expect(svc.root.executable(ACP_TOOL_CALL_NAME, standardAgent, acpToolSet)).toBeDefined()
      const nativeToolSet = await svc.root.resolve({
        agent: standardAgent,
        modelSelection: { provider: 'deepseek-official', model: 'deepseek-v4' },
      })
      expect(svc.root.executable(ACP_TOOL_CALL_NAME, standardAgent, nativeToolSet)).toBeUndefined()
      // Outside a step (no toolSet), conditional global registration is not executable.
      expect(svc.root.executable(ACP_TOOL_CALL_NAME, standardAgent)).toBeUndefined()

      // Guard adopts the global definition by schema fingerprint.
      const next1 = vi.fn(async () => ({ text: 'ok-1' }))
      await expect(listeners1.get('tools/execute')!({ name: ACP_TOOL_CALL_NAME, agent: ntrPresetScope, callId: 'c1' }, next1))
        .resolves.toEqual({ text: 'ok-1' })
      expect(next1).toHaveBeenCalledTimes(1)

      // 2. HMR reload of dsh-ntr while acp-guard remains mounted: new global def is still adopted.
      reg1.dispose()
      expect(svc.globalLayer.has(ACP_TOOL_CALL_NAME)).toBe(false)
      const reg2 = new AcpVirtualToolRegistration({
        ctx: { get: (k: string) => (k === 'tools' ? svc.root : undefined) },
      })
      reg2.sync()
      expect(svc.globalLayer.has(ACP_TOOL_CALL_NAME)).toBe(true)
      const next2 = vi.fn(async () => ({ text: 'ok-hmr' }))
      await expect(listeners1.get('tools/execute')!({ name: ACP_TOOL_CALL_NAME, agent: ntrPresetScope, callId: 'c2' }, next2))
        .resolves.toEqual({ text: 'ok-hmr' })
      expect(next2).toHaveBeenCalledTimes(1)
      reg2.dispose()

      // 3. Order B (reverse): acp-guard mounts on preset scope BEFORE dsh-ntr mounts globally.
      const svcReverse = scopedToolsServiceOf()
      const presetToolsRev = svcReverse.scoped(ntrPresetScope)
      const listenersRev = new Map<string, (payload: unknown, next: () => Promise<unknown>) => Promise<unknown>>()
      guard.apply({
        on: (name: string, fn: (payload: unknown, next: () => Promise<unknown>) => Promise<unknown>) => {
          listenersRev.set(name, fn)
          return () => {}
        },
        get: (name: string) => (name === 'tools' ? presetToolsRev : undefined),
      } as never, undefined)
      expect(svcReverse.scopedLayers.get(ntrPresetScope)?.has(ACP_TOOL_CALL_NAME)).toBe(true)

      const notifyRev = vi.fn()
      const regRev = new AcpVirtualToolRegistration({
        ctx: { get: (k: string) => (k === 'tools' ? svcReverse.root : undefined) },
        notify: notifyRev,
      })
      regRev.sync()
      expect(regRev.isRegistered).toBe(true)
      expect(notifyRev).not.toHaveBeenCalled()
      expect(svcReverse.globalLayer.has(ACP_TOOL_CALL_NAME)).toBe(true)

      // Standard agent gets global conditional def only on ACP selection.
      const stdAcpSet = await svcReverse.root.resolve({
        agent: standardAgent,
        modelSelection: { provider: 'acp', model: 'codebuddy@hy4flash-free' },
      })
      expect(svcReverse.root.executable(ACP_TOOL_CALL_NAME, standardAgent, stdAcpSet)).toBeDefined()
      // NTR preset scope resolves its own preset-scoped def cleanly.
      const ntrSet = await svcReverse.root.resolve({
        agent: ntrPresetScope,
        modelSelection: { provider: 'acp', model: 'codebuddy' },
      })
      expect(svcReverse.root.executable(ACP_TOOL_CALL_NAME, ntrPresetScope, ntrSet)).toBeDefined()
      expect(ntrAgent.session.header.agentPreset).toBe('acp')
      regRev.dispose()
    } finally {
      warn.mockRestore()
    }
  })

  it('wires virtual tool registration and teardown through plugin apply()', () => {
    const disposeTool = vi.fn()
    const entries = new Map<string, unknown>()
    const tools = {
      get: vi.fn((name: string) => entries.get(name)),
      register: vi.fn((def: { name: string }) => {
        entries.set(def.name, def)
        return () => {
          disposeTool()
          entries.delete(def.name)
        }
      }),
      resolve: vi.fn(),
    }
    const teardowns: Array<() => unknown> = []
    const ctx = {
      webServer: {},
      connection: {
        rpc: { handle: vi.fn(() => () => Promise.resolve()) },
        fetch: { register: vi.fn(() => () => Promise.resolve()) },
      },
      get: vi.fn((key: string) => (key === 'tools' ? tools : undefined)),
      effect: vi.fn((fn: unknown) => {
        if (typeof fn === 'function') {
          const td = (fn as () => unknown)()
          if (typeof td === 'function') teardowns.push(td as () => unknown)
        }
        return fn
      }),
      on: vi.fn(() => () => {}),
    }

    apply(ctx as never, { agents: [{ id: 'a', command: 'x' }] })
    expect(tools.register).toHaveBeenCalledWith(
      expect.objectContaining({ name: ACP_TOOL_CALL_NAME }),
      expect.objectContaining({ when: admitsAcpVirtualTool }),
    )
    expect(entries.has(ACP_TOOL_CALL_NAME)).toBe(true)

    for (const td of teardowns) td()
    expect(disposeTool).toHaveBeenCalledTimes(1)
    expect(entries.has(ACP_TOOL_CALL_NAME)).toBe(false)
  })
})

describe('acpVirtualToolDefinition execution', () => {
  afterEach(() => {
    const registry = routeBindingRegistry()
    registry.toolResults.clear()
    registry.toolOutputFinal.clear()
    releaseAllToolOutputWaiters()
    vi.restoreAllMocks()
  })

  it('returns already-recorded tool output immediately and renders text blocks', async () => {
    const def = acpVirtualToolDefinition()
    recordAcpToolOutput('call-ready', 'branch ok\n', true)
    const value = await def.execute({}, { callId: 'call-ready' })
    expect(value).toEqual({ text: 'branch ok\n' })
    expect(def.output.render({}, value)).toEqual([{ type: 'text', text: 'branch ok\n' }])
  })

  it('waits for late tool output and resolves when recordAcpToolOutput lands', async () => {
    const def = acpVirtualToolDefinition()
    const pending = def.execute({}, { callId: 'call-late' })
    recordAcpToolOutput('call-late', 'late output', true)
    await expect(pending).resolves.toEqual({ text: 'late output' })
  })

  it('unblocks immediately with transcript fallback when exec.signal aborts', async () => {
    const def = acpVirtualToolDefinition()
    const ac = new AbortController()
    const pending = def.execute({}, { callId: 'call-abort', signal: ac.signal })
    ac.abort()
    await expect(pending).resolves.toEqual({
      text: 'This tool call ran inside the ACP agent process; its output lives in the ACP transcript view.',
    })
  })

  it('does not allocate a waiter when exec.signal is already aborted', async () => {
    const registry = routeBindingRegistry()
    const waitSpy = vi.fn()
    const origWait = registry.waitForToolOutput
    registry.waitForToolOutput = (...args) => {
      waitSpy(...args)
      return origWait!(...args)
    }
    try {
      const def = acpVirtualToolDefinition()
      const ac = new AbortController()
      ac.abort()
      await expect(def.execute({}, { callId: 'call-pre-aborted', signal: ac.signal })).resolves.toEqual({
        text: 'This tool call ran inside the ACP agent process; its output lives in the ACP transcript view.',
      })
      expect(waitSpy).not.toHaveBeenCalled()
    } finally {
      registry.waitForToolOutput = origWait
    }
  })
})

/**
 * DSH 0.3.0 registry plane: there is no step-time `when`. The registration
 * includes a per-Agent source instead, and the source decides with the Agent's
 * CURRENT model selection — the one `preStep` captures immediately before
 * `ToolStep.capture()` freezes the step's declarations.
 */
describe('AcpVirtualToolRegistration (DSH 0.3.0 registry plane)', () => {
  function registryTools() {
    const sources: VirtualToolSource[] = []
    const dispose = vi.fn()
    const tools = {
      // The plugin must not probe on this plane: `get()` reads through the
      // selected root registry and throws until one is selected.
      get: vi.fn(() => { throw new Error('The selected tool registry is unavailable.') }),
      register: vi.fn(),
      include: vi.fn((source: VirtualToolSource) => {
        sources.push(source)
        return () => { dispose(); sources.splice(sources.indexOf(source), 1) }
      }),
    }
    return { tools, sources, dispose }
  }

  it('includes one source, never registers, and disposes the inclusion', () => {
    const { tools, sources, dispose } = registryTools()
    const reg = new AcpVirtualToolRegistration({
      ctx: { get: (k: string) => (k === 'tools' ? tools : undefined) },
    })

    reg.sync()
    expect(reg.isRegistered).toBe(true)
    expect(tools.include).toHaveBeenCalledTimes(1)
    expect(tools.register).not.toHaveBeenCalled()
    expect(tools.get).not.toHaveBeenCalled()

    // Idempotent second sync does not include twice.
    reg.sync()
    expect(tools.include).toHaveBeenCalledTimes(1)

    reg.dispose()
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(reg.isRegistered).toBe(false)
    expect(sources).toEqual([])
  })

  it('offers the definition by identity to ACP-routed and NTR agents only', () => {
    const { tools, sources } = registryTools()
    new AcpVirtualToolRegistration({ ctx: { get: (k: string) => (k === 'tools' ? tools : undefined) } }).sync()
    const source = sources[0]
    if (source === undefined) throw new Error('the registration included no source')

    // The unscoped view lists it (conflict checks and `restrict({ allow })`
    // name tools there), exactly like the host's own AgentToolRegistry.
    const unscoped = source.getAll()
    expect(unscoped).toHaveLength(1)
    expect((unscoped[0] as { name: string }).name).toBe(ACP_TOOL_CALL_NAME)

    const acpAgent = {
      session: { header: { agentPreset: 'standard' } },
      model: { current: () => ({ provider: 'acp', model: 'codebuddy@hy4flash-free' }) },
    }
    const nativeAgent = {
      session: { header: { agentPreset: 'standard' } },
      model: { current: () => ({ provider: 'deepseek-official', model: 'deepseek-v4' }) },
    }
    const ntrAgent = {
      session: { header: { agentPreset: 'acp' } },
      model: { current: () => ({ provider: 'deepseek-official', model: 'deepseek-v4' }) },
    }
    expect(source.getAll(acpAgent)).toEqual(unscoped)
    expect(source.get(ACP_TOOL_CALL_NAME, acpAgent)).toBe(unscoped[0])
    expect(source.getAll(nativeAgent)).toEqual([])
    expect(source.get(ACP_TOOL_CALL_NAME, nativeAgent)).toBeUndefined()
    expect(source.getAll(ntrAgent)).toEqual(unscoped)

    // `ToolStep.declares()` compares the captured entry by identity, so every
    // query must hand back the same object.
    expect(source.get(ACP_TOOL_CALL_NAME, acpAgent)).toBe(source.getAll(acpAgent)[0])
    // Another name is never offered, and a scope that is not an Agent offers nothing.
    expect(source.get('Bash', acpAgent)).toBeUndefined()
    expect(source.getAll({})).toEqual([])
  })

  it('follows a model switch on the next query and survives a throwing model.current()', () => {
    const { tools, sources } = registryTools()
    new AcpVirtualToolRegistration({ ctx: { get: (k: string) => (k === 'tools' ? tools : undefined) } }).sync()
    const source = sources[0]
    if (source === undefined) throw new Error('the registration included no source')

    let selection: { provider: string; model: string } = { provider: 'deepseek-official', model: 'deepseek-v4' }
    const agent = { session: { header: { agentPreset: 'standard' } }, model: { current: () => selection } }
    expect(source.getAll(agent)).toEqual([])
    selection = { provider: 'acp', model: 'beta' }
    expect(source.getAll(agent)).toHaveLength(1)

    const broken = {
      session: { header: { agentPreset: 'standard' } },
      model: { current: () => { throw new Error('projection unavailable') } },
    }
    expect(() => source.getAll(broken)).not.toThrow()
    expect(source.getAll(broken)).toEqual([])
    // A session log that throws must not escape into `ToolStep.capture` either.
    const brokenLog = {
      session: { header: { agentPreset: 'standard' }, seq: 1, eventAt: () => { throw new Error('log unavailable') } },
    }
    expect(() => source.getAll(brokenLog)).not.toThrow()
    expect(source.getAll(brokenLog)).toEqual([])
  })

  it('notifies once and stays unregistered when the scope already offers the name', () => {
    const tools = {
      get: vi.fn(),
      register: vi.fn(),
      include: vi.fn(() => { throw new Error('tool "dsh_ntr__acp_tool_call" has several definitions in the scope that decides it') }),
    }
    const notify = vi.fn()
    const reg = new AcpVirtualToolRegistration({
      ctx: { get: (k: string) => (k === 'tools' ? tools : undefined) },
      notify,
    })

    expect(() => reg.sync()).not.toThrow()
    reg.sync()
    expect(reg.isRegistered).toBe(false)
    expect(tools.register).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0][0]).toContain('several definitions')
  })

  it('retries via ctx.inject when the tools service arrives late on the registry plane', () => {
    let tools: unknown
    const callbacks: Array<() => void> = []
    const ctx = {
      get: (k: string) => (k === 'tools' ? tools : undefined),
      inject: vi.fn((_deps: string[], cb: () => void) => { callbacks.push(cb) }),
    }
    const reg = new AcpVirtualToolRegistration({ ctx })
    reg.sync()
    expect(reg.isRegistered).toBe(false)
    expect(callbacks).toHaveLength(1)

    const late = registryTools()
    tools = late.tools
    callbacks[0]()
    expect(reg.isRegistered).toBe(true)
    expect(late.tools.include).toHaveBeenCalledTimes(1)
  })
})

describe('isRegistryToolsPlane', () => {
  it('recognizes the 0.3.0 registry plane by include without resolve', () => {
    const base = { get: () => undefined, register: () => () => {} }
    expect(isRegistryToolsPlane({ ...base, include: () => () => {} })).toBe(true)
    // 0.2.2: `resolve` present, `include` absent — and both together is not a plane this plugin knows.
    expect(isRegistryToolsPlane({ ...base, resolve: () => {} })).toBe(false)
    expect(isRegistryToolsPlane({ ...base, include: () => () => {}, resolve: () => {} })).toBe(false)
    expect(isRegistryToolsPlane(base)).toBe(false)
    expect(isRegistryToolsPlane(undefined)).toBe(false)
    expect(isRegistryToolsPlane(null)).toBe(false)
    expect(isRegistryToolsPlane('tools')).toBe(false)
  })
})
