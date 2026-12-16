import { describe, expect, it, vi } from 'vitest'
import { AcpDelegateForceMask, DELEGATE_FORCE_DENY_CANDIDATES } from '../../src/bridge/delegate-force-mask.ts'

/**
 * Force-rung per-agent masking (§5.4 / §7.3): intersection deny through each
 * agent's own scoped tools face, lifecycle follow, full teardown on clear.
 */

const NATIVE_DELEGATION = ['subagent', 'subagent_fork', 'workflow']
const CONTROL_PLANE = ['list_agents', 'send_message', 'wait_agent']

function fakeAgent(id: string, visible: string[], restrictThrows = false) {
  const state = { visible: [...visible], denyCalls: [] as string[][], disposerCalls: 0 }
  const agent = {
    id,
    ctx: {
      tools: {
        get: (name: string) => (state.visible.includes(name) ? { name } : undefined),
        restrict: (filter: { deny: string[] }) => {
          if (restrictThrows) throw new Error('unknown tool name in deny list')
          for (const name of filter.deny) if (!state.visible.includes(name)) throw new Error(`unknown tool ${name}`)
          state.denyCalls.push([...filter.deny])
          // The mask hides the denied names; the disposer restores them.
          state.visible = state.visible.filter(name => !filter.deny.includes(name))
          return () => {
            state.disposerCalls += 1
            state.visible.push(...filter.deny)
          }
        },
      },
    },
  }
  return { agent, state }
}

function fakeCtx(roster: Array<{ id: string }>, opts: { agents?: boolean; restrict?: boolean } = {}) {
  const listeners: Record<string, Array<(payload: { agent?: unknown }) => void>> = {}
  const ctx = {
    get: (name: string) => {
      if (name === 'agents' && opts.agents !== false) return { list: () => roster, get: (id: string) => roster.find(a => a.id === id) }
      if (name === 'tools' && opts.restrict !== false) return { restrict: () => () => {} }
      return undefined
    },
    on: (event: string, listener: (payload: { agent?: unknown }) => void) => {
      (listeners[event] ??= []).push(listener)
      return () => {
        const array = listeners[event]
        const index = array.indexOf(listener)
        if (index >= 0) array.splice(index, 1)
      }
    },
  }
  return {
    ctx,
    emit: (event: string, agent: unknown) => { for (const listener of [...(listeners[event] ?? [])]) listener({ agent }) },
    listenerCount: (event: string) => (listeners[event] ?? []).length,
  }
}

/**
 * Cordis hands `agent.ctx.tools` out as a traceable proxy: every method reads
 * the use-site ctx through `this`, so it only works when CALLED ON the proxy.
 * A detached call (`const f = tools.restrict; f(...)`) reaches the host with
 * `this === undefined` and throws "Cannot read properties of undefined
 * (reading 'ctx')" — the plain fake objects below cannot catch that, so the
 * receiver-sensitive cases wrap their tools face in this proxy.
 */
function receiverBound<T extends object>(tools: T): T {
  let proxy: T
  proxy = new Proxy(tools, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver)
      if (typeof value !== 'function') return value
      return new Proxy(value, {
        apply(fn, thisArg, args) {
          if (thisArg !== proxy) throw new TypeError("Cannot read properties of undefined (reading 'ctx')")
          return Reflect.apply(fn, proxy, args)
        },
      })
    },
  })
  return proxy
}

describe('acp_delegate force mask', () => {
  it('masks all three native delegation tools on a standard agent, keeps the control plane', () => {
    const standard = fakeAgent('std', [...NATIVE_DELEGATION, ...CONTROL_PLANE])
    const ntr = fakeAgent('ntr', ['dsh_ntr__acp_tool_call'])
    const { ctx } = fakeCtx([standard.agent, ntr.agent])
    const mask = new AcpDelegateForceMask({ ctx })
    expect(mask.available).toBe(true)
    expect(DELEGATE_FORCE_DENY_CANDIDATES).toEqual(NATIVE_DELEGATION)
    mask.apply()
    expect(standard.state.denyCalls).toEqual([NATIVE_DELEGATION])
    for (const name of NATIVE_DELEGATION) expect(standard.agent.ctx.tools.get(name)).toBeUndefined()
    for (const name of CONTROL_PLANE) expect(standard.agent.ctx.tools.get(name)).toBeDefined()
    // NTR: empty intersection → skipped silently, no restrict, no throw.
    expect(ntr.state.denyCalls).toEqual([])
    // Idempotent: a second apply never restricts an already-masked agent.
    mask.apply()
    expect(standard.state.denyCalls).toHaveLength(1)
  })

  it('applies the same intersection rule to agents created later', () => {
    const { ctx, emit } = fakeCtx([])
    const mask = new AcpDelegateForceMask({ ctx })
    mask.apply()
    const late = fakeAgent('late', [...NATIVE_DELEGATION])
    emit('agent/created', late.agent)
    expect(late.state.denyCalls).toEqual([NATIVE_DELEGATION])
    const lateNtr = fakeAgent('late-ntr', [])
    emit('agent/created', lateNtr.agent)
    expect(lateNtr.state.denyCalls).toEqual([])
  })

  it('agent/disposed clears the table entry; clear() only calls the surviving disposers', () => {
    const a = fakeAgent('a', [...NATIVE_DELEGATION])
    const b = fakeAgent('b', [...NATIVE_DELEGATION])
    const { ctx, emit } = fakeCtx([a.agent, b.agent])
    const mask = new AcpDelegateForceMask({ ctx })
    mask.apply()
    emit('agent/disposed', a.agent) // the scoped restrict unwound with the agent ctx
    mask.clear()
    expect(a.state.disposerCalls).toBe(0)
    expect(b.state.disposerCalls).toBe(1)
  })

  it('clear() lifts every mask, unsubscribes, and stays idempotent; re-apply masks again', () => {
    const a = fakeAgent('a', [...NATIVE_DELEGATION])
    const b = fakeAgent('b', [...NATIVE_DELEGATION])
    const harness = fakeCtx([a.agent, b.agent])
    const mask = new AcpDelegateForceMask({ ctx: harness.ctx })
    mask.apply()
    expect(harness.listenerCount('agent/created')).toBe(1)
    mask.clear()
    mask.clear()
    expect(a.state.disposerCalls).toBe(1)
    expect(b.state.disposerCalls).toBe(1)
    expect(harness.listenerCount('agent/created')).toBe(0)
    const late = fakeAgent('late', [...NATIVE_DELEGATION])
    harness.emit('agent/created', late.agent)
    expect(late.state.denyCalls).toEqual([]) // no listener left after clear
    mask.apply()
    expect(a.state.denyCalls).toHaveLength(2)
    expect(b.state.denyCalls).toHaveLength(2)
  })

  it('a throwing restrict notifies once and continues with the remaining agents', () => {
    const broken = fakeAgent('broken', [...NATIVE_DELEGATION], true)
    const healthy = fakeAgent('healthy', [...NATIVE_DELEGATION])
    const { ctx } = fakeCtx([broken.agent, healthy.agent])
    const notify = vi.fn()
    const mask = new AcpDelegateForceMask({ ctx, notify })
    expect(() => mask.apply()).not.toThrow()
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0][0]).toContain('broken')
    expect(healthy.state.denyCalls).toEqual([NATIVE_DELEGATION])
  })

  it('masks through a receiver-sensitive scoped tools proxy (Cordis traceable proxy)', () => {
    const standard = fakeAgent('std', [...NATIVE_DELEGATION, ...CONTROL_PLANE])
    standard.agent.ctx.tools = receiverBound(standard.agent.ctx.tools)
    const { ctx } = fakeCtx([standard.agent])
    const notify = vi.fn()
    const mask = new AcpDelegateForceMask({ ctx, notify })
    expect(() => mask.apply()).not.toThrow()
    // Neither the legacy intersection probe (`get`) nor `restrict` may be
    // detached from the proxy: both read the agent ctx through `this`.
    expect(notify).not.toHaveBeenCalled()
    expect(standard.state.denyCalls).toEqual([NATIVE_DELEGATION])
    mask.clear()
    expect(standard.state.disposerCalls).toBe(1)
  })

  it('available=false (no agents service or no restrict) makes apply a silent no-op', () => {
    const standard = fakeAgent('std', [...NATIVE_DELEGATION])
    for (const opts of [{ agents: false }, { restrict: false }]) {
      const { ctx } = fakeCtx([standard.agent], opts)
      const mask = new AcpDelegateForceMask({ ctx })
      expect(mask.available).toBe(false)
      expect(() => mask.apply()).not.toThrow()
      expect(standard.state.denyCalls).toEqual([])
      expect(() => mask.clear()).not.toThrow()
    }
  })
})
/**
 * DSH 0.3.0 registry plane: `tools.get()` reads through the selected root
 * registry and throws until the agent's is selected, so the mask denies the
 * whole candidate list — `restrict({ deny })` there accepts names nothing
 * offers yet — instead of intersecting with a probe that cannot answer.
 */
function registryAgent(id: string, visible: string[]) {
  const state = { visible: [...visible], denyCalls: [] as string[][], disposerCalls: 0 }
  const agent = {
    id,
    ctx: {
      tools: {
        get: () => { throw new Error('The selected tool registry is unavailable.') },
        restrict: (filter: { deny: string[] }) => {
          state.denyCalls.push([...filter.deny])
          state.visible = state.visible.filter(name => !filter.deny.includes(name))
          return () => {
            state.disposerCalls += 1
            state.visible.push(...filter.deny)
          }
        },
      },
    },
  }
  return { agent, state }
}

function registryCtx(roster: Array<{ id: string }>) {
  const listeners: Record<string, Array<(payload: { agent?: unknown }) => void>> = {}
  const ctx = {
    get: (name: string) => {
      if (name === 'agents') return { list: () => roster, get: (id: string) => roster.find(a => a.id === id) }
      // `include` without `resolve` is the registry plane's structural marker.
      if (name === 'tools') return { restrict: () => () => {}, include: () => () => {} }
      return undefined
    },
    on: (event: string, listener: (payload: { agent?: unknown }) => void) => {
      (listeners[event] ??= []).push(listener)
      return () => {
        const array = listeners[event]
        const index = array.indexOf(listener)
        if (index >= 0) array.splice(index, 1)
      }
    },
  }
  return {
    ctx,
    emit: (event: string, agent: unknown) => { for (const listener of [...(listeners[event] ?? [])]) listener({ agent }) },
  }
}

describe('acp_delegate force mask (DSH 0.3.0 registry plane)', () => {
  it('denies every candidate without probing, even before the agent root registry is selected', () => {
    const standard = registryAgent('std', [...NATIVE_DELEGATION, ...CONTROL_PLANE])
    // An NTR-shaped agent offers none of the names; on this plane the mask no
    // longer needs to see them to deny them.
    const ntr = registryAgent('ntr', ['dsh_ntr__acp_tool_call'])
    const { ctx } = registryCtx([standard.agent, ntr.agent])
    const mask = new AcpDelegateForceMask({ ctx })
    expect(mask.available).toBe(true)
    expect(() => mask.apply()).not.toThrow()
    expect(standard.state.denyCalls).toEqual([NATIVE_DELEGATION])
    expect(ntr.state.denyCalls).toEqual([NATIVE_DELEGATION])
    for (const name of NATIVE_DELEGATION) expect(standard.state.visible).not.toContain(name)
    for (const name of CONTROL_PLANE) expect(standard.state.visible).toContain(name)
    // Idempotent: a second apply never restricts an already-masked agent.
    mask.apply()
    expect(standard.state.denyCalls).toHaveLength(1)
    mask.clear()
    expect(standard.state.disposerCalls).toBe(1)
    expect(ntr.state.disposerCalls).toBe(1)
  })

  it('applies the same rule to agents created later', () => {
    const { ctx, emit } = registryCtx([])
    const mask = new AcpDelegateForceMask({ ctx })
    mask.apply()
    const late = registryAgent('late', [])
    emit('agent/created', late.agent)
    expect(late.state.denyCalls).toEqual([NATIVE_DELEGATION])
  })

  it('calls restrict with the receiver-sensitive scoped proxy as `this`', () => {
    const standard = registryAgent('std', [...NATIVE_DELEGATION, ...CONTROL_PLANE])
    standard.agent.ctx.tools = receiverBound(standard.agent.ctx.tools)
    const { ctx } = registryCtx([standard.agent])
    const notify = vi.fn()
    const mask = new AcpDelegateForceMask({ ctx, notify })
    expect(() => mask.apply()).not.toThrow()
    expect(notify).not.toHaveBeenCalled()
    expect(standard.state.denyCalls).toEqual([NATIVE_DELEGATION])
  })

  it('reads the plane from the agent face when the global face does not show it', () => {
    const agent = registryAgent('agent-face', [...NATIVE_DELEGATION])
    // Only the agent's OWN scoped face carries the registry-plane marker.
    ;(agent.agent.ctx.tools as { include?: unknown }).include = () => () => {}
    const listeners: Array<(payload: { agent?: unknown }) => void> = []
    const ctx = {
      get: (name: string) => {
        if (name === 'agents') return { list: () => [agent.agent], get: () => agent.agent }
        if (name === 'tools') return { restrict: () => () => {} }
        return undefined
      },
      on: (event: string, listener: (payload: { agent?: unknown }) => void) => {
        listeners.push(listener)
        return () => {}
      },
    }
    const mask = new AcpDelegateForceMask({ ctx })
    expect(mask.available).toBe(true)
    mask.apply()
    expect(agent.state.denyCalls).toEqual([NATIVE_DELEGATION])
  })
})
