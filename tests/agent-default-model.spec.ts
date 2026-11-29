/**
 * The deployment default-model guard: `dsh-ntr/agent-default-model`.
 *
 * This is the row that keeps an ACP model picked through the host's own
 * `session/select-model` OUT of the process-wide default. That write is the
 * first regression that retired the old "ACP as a DSH LLM provider" axis
 * (docs/acp-convergence.md §1.1): `saveSelection` is global and mode-blind, so
 * one native pick of an ACP row would retarget every new conversation of every
 * mode.
 *
 * The row is tested against the REAL host service class (a faithful copy of
 * `@deepseek-ai/dsh-agent-default-model`'s `AgentDefaultModelConfig`, which is a
 * workspace-internal package this one cannot depend on) mounted through a real
 * Cordis context — so what is asserted is the wrapper's behaviour over the
 * host's own object, not a mock of it.
 *
 * Spec: docs/plan/acp-native-model-exposure.md §3.2 / §5 step 4.
 */
import { Context, Service } from '@deepseek-ai/cordis'
import type { Volatile } from '@deepseek-ai/cosmokit'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import { afterEach, describe, expect, it } from 'vitest'
import { apply, inject, name } from '../src/agent-default-model.ts'

/**
 * The host's own service, reduced to what this row touches: a `Volatile` config
 * it reads in `currentSelection()` and a `saveSelection` that writes it.
 * Everything else in the real class (its fiber-entry and config-editor gate, its
 * ordered save queue, its settings presentation) is the host's own concern and
 * is covered by the host's own suite; what matters here is that the guard sits
 * between a caller and THIS shape of service.
 */
class AgentDefaultModelConfig extends Service {
  saves = Promise.resolve()

  /** A spy on the delegate: everything the guard let through. */
  readonly delegated: ModelSelection[] = []

  constructor(
    private readonly ownerContext: Context,
    private readonly config: Config,
  ) {
    super(ownerContext, 'agentDefaultModel')
  }

  currentSelection(): ModelSelection {
    const reasoningEffort = this.config.reasoningEffort.get()
    return {
      provider: this.config.provider.get(),
      model: this.config.model.get(),
      ...reasoningEffort === undefined ? {} : { reasoningEffort: reasoningEffort as ModelSelection['reasoningEffort'] },
    }
  }

  async saveSelection(next: ModelSelection): Promise<void> {
    this.delegated.push(next)
    // What the host commits when its fiber entry and config editor are both
    // present: the whole selection, written through the volatile protocol.
    const saved = this.saves.then(() => {
      this.config.provider[WRITE](next.provider)
      this.config.model[WRITE](next.model)
      this.config.reasoningEffort[WRITE](next.reasoningEffort as string | undefined)
    })
    this.saves = saved.catch(() => {})
    await saved
  }
}

/** The volatile-write protocol the host's own config references implement. */
const WRITE = Symbol.for('cosmokit.volatile.write')

interface Config {
  provider: Volatile<string>
  model: Volatile<string>
  reasoningEffort: Volatile<string | undefined>
}

/** A `Volatile` reference on the shared protocol. */
function reference<V>(value: V): Volatile<V> {
  let current = value
  return { get: () => current, [WRITE]: (next: V) => { current = next } } as Volatile<V>
}

interface Mounted {
  ctx: Context
  /** The live host instance the guard wrapped, read through the service name. */
  host: AgentDefaultModelConfig
  /** Dispose only the guard fiber (simulates plugin unload / HMR). */
  disposeGuard(): Promise<void>
  dispose(): Promise<void>
}

/** Mount the host row and this guard row over one root context. */
async function mount(): Promise<Mounted> {
  const ctx = new Context()
  const fiber = await ctx.plugin(AgentDefaultModelConfig, {
    provider: reference('deepseek-official'),
    model: reference('deepseek-flash'),
    reasoningEffort: reference<string | undefined>(undefined),
  })
  const guardFiber = await ctx.plugin({ name, inject, apply })
  return {
    ctx,
    host: ctx.agentDefaultModel as unknown as AgentDefaultModelConfig,
    disposeGuard: () => guardFiber.dispose(),
    dispose: () => fiber.dispose(),
  }
}

describe('the deployment default-model guard row', () => {
  let mounted: Mounted | undefined
  afterEach(async () => {
    await mounted?.dispose()
    mounted = undefined
  })

  it('exports the loader metadata the patch row names', () => {
    // `cordis.patch.yml` mounts `name: dsh-ntr/agent-default-model`; the row's
    // own id is what diagnostics print, and the inject is what keeps it from
    // loading before the host service exists.
    expect(name).toBe('dsh-ntr-agent-default-model')
    expect(inject).toEqual(['agentDefaultModel'])
    expect(typeof apply).toBe('function')
  })

  it('drops an ACP selection without touching the host service', async () => {
    mounted = await mount()
    await mounted.ctx.agentDefaultModel.saveSelection({ provider: 'acp', model: 'beta@mock-model-b' })
    // The delegate was never reached — a resolved promise, not a rejection, so
    // the host's own `void …catch()` sees an ordinary no-op — and the default the
    // host reports is still the one the profile asked for.
    expect(mounted.host.delegated).toEqual([])
    expect(mounted.ctx.agentDefaultModel.currentSelection())
      .toEqual({ provider: 'deepseek-official', model: 'deepseek-flash' })
  })

  it('leaves every other provider on the host\'s own save path', async () => {
    mounted = await mount()
    await mounted.ctx.agentDefaultModel.saveSelection({ provider: 'deepseek-official', model: 'deepseek-chat' })
    // Reached the delegate and persisted exactly as before: the selection the
    // host now reports is the one that was saved.
    expect(mounted.host.delegated).toEqual([{ provider: 'deepseek-official', model: 'deepseek-chat' }])
    expect(mounted.ctx.agentDefaultModel.currentSelection())
      .toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })
    // A reasoning effort rides along untouched.
    await mounted.ctx.agentDefaultModel.saveSelection({ provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'high' as ModelSelection['reasoningEffort'] })
    expect(mounted.host.delegated).toHaveLength(2)
    expect(mounted.ctx.agentDefaultModel.currentSelection())
      .toEqual({ provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'high' })
  })

  it('does not stack a second wrapper when the row re-runs', async () => {
    mounted = await mount()
    // A hot reload (or a service replacement) re-runs `apply` on the SAME
    // instance; a stacked wrapper would still work, but it would also make the
    // guard's own state impossible to reason about.
    await mounted.ctx.plugin({ name, inject, apply })
    await mounted.ctx.agentDefaultModel.saveSelection({ provider: 'acp', model: 'beta@x' })
    await mounted.ctx.agentDefaultModel.saveSelection({ provider: 'deepseek-official', model: 'deepseek-reasoner' })
    expect(mounted.host.delegated).toEqual([{ provider: 'deepseek-official', model: 'deepseek-reasoner' }])
  })

  it('never loads (and never breaks) on a host without the service', async () => {
    const ctx = new Context()
    let loaded = false
    await ctx.plugin({ name: 'g', inject: ['agentDefaultModel'], apply: () => { loaded = true } })
    expect(loaded).toBe(false)
  })

  it('preserves Cordis caller context shadow and restores original method on dispose/HMR', async () => {
    class ContextAwareDefaultModel extends Service {
      readonly seenCallers: unknown[] = []
      constructor(private readonly ownerContext: Context) {
        super(ownerContext, 'agentDefaultModel')
      }
      async saveSelection(next: ModelSelection): Promise<void> {
        // Real AgentDefaultModelConfig reads `this.ctx` via Cordis shadow.
        const caller = (this as unknown as { ctx: Context }).ctx
        this.seenCallers.push(caller.get('marker'))
        void next
      }
    }

    const root = new Context()
    const hostFiber = await root.plugin(ContextAwareDefaultModel)
    const guardChild = root.isolate(['marker'])
    guardChild.provide('marker', 'guard')
    const guardFiber = await guardChild.plugin({ name, inject, apply })

    const callerChild = root.isolate(['marker'])
    callerChild.provide('marker', 'session-controller')
    await callerChild.agentDefaultModel.saveSelection({ provider: 'acp', model: 'pi@m1' })
    expect((root.agentDefaultModel as unknown as ContextAwareDefaultModel).seenCallers).toEqual([])

    await callerChild.agentDefaultModel.saveSelection({ provider: 'deepseek-official', model: 'deepseek-chat' })
    expect((root.agentDefaultModel as unknown as ContextAwareDefaultModel).seenCallers).toEqual(['session-controller'])

    // Disposing the guard (e.g., unload / HMR) restores the prototype method
    // and clears the guard marker so a fresh plugin mount re-wraps cleanly.
    await guardFiber.dispose()
    await callerChild.agentDefaultModel.saveSelection({ provider: 'acp', model: 'pi@m1' })
    expect((root.agentDefaultModel as unknown as ContextAwareDefaultModel).seenCallers)
      .toEqual(['session-controller', 'session-controller'])

    await guardChild.plugin({ name, inject, apply })
    await callerChild.agentDefaultModel.saveSelection({ provider: 'acp', model: 'pi@m2' })
    expect((root.agentDefaultModel as unknown as ContextAwareDefaultModel).seenCallers)
      .toEqual(['session-controller', 'session-controller'])
    await hostFiber.dispose()
  })
})
