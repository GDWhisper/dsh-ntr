/**
 * Regression tests for the ACP preset's step gate (`agent/pre-step`).
 *
 * Issue #10: a tool-bearing turn ended as `turn/end {kind:"blocked"}` with no
 * answer. `dsh-agent-loop` records a rejection from the `agent/pre-step`
 * waterfall as `blocked`, before `step/start` — and the continuation step of a
 * card-bearing message carries NO tool result in its batch (the loop stages only
 * a tool's own `additionalContexts`; the adapter reads `deriveMessages()`), so
 * the batch is whatever the harness injected. A deny list of source kinds missed
 * one — `runtime-context` first, then the newer host's `dsh-mnemon` — and the
 * residue tripped the no-user-input refusal. The gate now keeps only `user`,
 * `tool` and source-less messages, so an injection it has never heard of cannot
 * end a turn.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { BACKGROUND_REPORT_FORM, BACKGROUND_REPORT_SOURCE, localChildRegistry, rememberLocalChild } from '../src/bridge.ts'
import { ADVISOR_SOURCE_FORM, ADVISOR_SOURCE_KIND } from '../src/impl.ts'

function guardCtx(services: Record<string, unknown> = {}) {
  const listeners = new Map<string, { listener: (payload: any, next: any) => any }>()
  return {
    listeners,
    on: vi.fn((name: string, listener: (payload: any, next: any) => any) => {
      listeners.set(name, { listener })
      return () => {}
    }),
    get: vi.fn((service: string) => services[service]),
  }
}

/** Mount the guard and hand back its listener table. */
async function mountGuardAll() {
  const ctx = guardCtx()
  await import('../presets/acp/acp-guard.mjs').then(({ apply }) => apply(ctx as never, undefined))
  return ctx.listeners
}

async function mountGuard() {
  const ctx = guardCtx()
  await import('../presets/acp/acp-guard.mjs').then(({ apply }) => apply(ctx as never, undefined))
  const preStep = ctx.listeners.get('agent/pre-step')
  if (preStep === undefined) throw new Error('guard registered no agent/pre-step listener')
  return preStep.listener
}

/** The host's default `next()`: `messages: context === undefined ? claimed : [...claimed, context]`. */
function nextWith(claimed: unknown[], context?: unknown) {
  return async () => ({ kind: 'enter' as const, messages: context === undefined ? claimed : [...claimed, context] })
}

const runtimeContext = {
  role: 'user',
  source: { kind: 'runtime-context', form: 'snapshot' },
  content: [{ type: 'text', text: 'Current runtime context.' }],
}

/** The memory recalls a newer host folds into every step (issue #10's residue). */
const mnemonInstructions = {
  role: 'user',
  source: { kind: 'dsh-mnemon', form: 'instructions' },
  content: [{ type: 'text', text: 'Remembered instructions.' }],
}
const mnemonRecall = {
  role: 'user',
  source: { kind: 'dsh-mnemon', form: 'recall' },
  content: [{ type: 'text', text: 'Recalled notes.' }],
}

describe('acp-guard pre-step source filtering', () => {
  it('enters an empty batch for a runtime-context-only continuation step', async () => {
    const preStep = await mountGuard()
    const decision = await preStep({ messages: [], turn: 4, step: 2 }, nextWith([], runtimeContext))
    expect(decision).toEqual({ kind: 'enter', messages: [] })
  })

  it('keeps only verified local-child follow-up and parent settlement messages', async () => {
    const preStep = await mountGuard()
    const childAgent = { session: { id: 'child' } }
    const parentAgent = { session: { id: 'parent' } }
    rememberLocalChild({ childId: 'child', targetAgentId: 'mock', generation: 1, agent: childAgent, parentSessionId: 'parent', residency: 'live', autoAnswered: 0, refused: 0 })
    try {
      const followUp = { role: 'user', source: { kind: 'agent-message', senderSessionId: 'parent' }, content: [{ type: 'text', text: 'follow up' }] }
      expect(await preStep({ agent: childAgent }, nextWith([followUp, runtimeContext]))).toEqual({ kind: 'enter', messages: [followUp] })
      const settlement = { role: 'user', source: { kind: 'subagent-settled', senderSessionId: 'child' }, content: [{ type: 'text', text: 'done' }] }
      expect(await preStep({ agent: parentAgent }, nextWith([settlement, runtimeContext]))).toEqual({ kind: 'enter', messages: [settlement] })
      expect(await preStep({ agent: { session: { id: 'other' } } }, nextWith([followUp]))).toEqual({ kind: 'enter', messages: [] })
    } finally {
      localChildRegistry().delete('child')
    }
  })

  it('still enters an empty continuation batch', async () => {
    const preStep = await mountGuard()
    const decision = await preStep({ messages: [], turn: 4, step: 2 }, nextWith([]))
    expect(decision).toEqual({ kind: 'enter', messages: [] })
  })

  it('enters the continuation step of a card-bearing message on a host with memory recalls', async () => {
    // Issue #10 exactly: nothing was claimed for this step, two `dsh-mnemon`
    // rows rode the waterfall, and the loop appended its own runtime-context
    // projection. Refusing it ended the whole turn as `blocked`.
    const preStep = await mountGuard()
    const batch = [mnemonInstructions, mnemonRecall, runtimeContext]
    const decision = await preStep({ messages: [], turn: 1, step: 2 }, nextWith(batch))
    expect(decision).toEqual({ kind: 'enter', messages: [] })
  })

  it('drops an injection kind it has never heard of', async () => {
    const preStep = await mountGuard()
    const future = { role: 'user', source: { kind: 'some-future-host-section' }, content: [{ type: 'text', text: '?' }] }
    const decision = await preStep({ messages: [], turn: 2, step: 1 }, nextWith([future]))
    expect(decision).toEqual({ kind: 'enter', messages: [] })
  })

  it('keeps the plugin background-report wake message', async () => {
    // The bridge injects this message to open a driver step for an IDLE
    // background drain; the adapter answers it locally. The gate must let it
    // through (it is neither the person nor a tool result, but it IS this
    // plugin's own turn seed).
    const preStep = await mountGuard()
    const wake = {
      role: 'user',
      source: { kind: BACKGROUND_REPORT_SOURCE, form: 'notice', report: 'DISPATCH-FINAL-ANSWER' },
      content: [{ type: 'text', text: 'Background task completed.' }],
    }
    const decision = await preStep({ messages: [], turn: 3, step: 1 }, nextWith([wake]))
    expect(decision).toEqual({ kind: 'enter', messages: [wake] })
  })

  it('drops a notice that only borrows the wake kind', async () => {
    // The wake predicate requires the notice form: our own kind alone (another
    // producer reusing it, or a future message without a form) stays context.
    const preStep = await mountGuard()
    const notice = {
      role: 'user',
      source: { kind: BACKGROUND_REPORT_SOURCE },
      content: [{ type: 'text', text: 'notice' }],
    }
    const decision = await preStep({ messages: [], turn: 2, step: 1 }, nextWith([notice]))
    expect(decision).toEqual({ kind: 'enter', messages: [] })
  })

  it('keeps a wake whose report was lost (form matches, report missing)', async () => {
    // The host pipeline can strip `source.report`. The gate must still let the
    // wake through so `streamPrompt` can close the step LOCALLY (one line +
    // one notice) instead of falling through to the forward picker — a
    // duplicated prompt that might re-dispatch the work. The predicate is
    // shape-only: kind + form.
    const preStep = await mountGuard()
    const wake = {
      role: 'user',
      source: { kind: BACKGROUND_REPORT_SOURCE, form: BACKGROUND_REPORT_FORM },
      content: [{ type: 'text', text: 'Background task completed.' }],
    }
    const decision = await preStep({ messages: [], turn: 3, step: 1 }, nextWith([wake]))
    expect(decision).toEqual({ kind: 'enter', messages: [wake] })
  })

  it('keeps the advisor relay message and drops a relay-shaped non-user row', async () => {
    const preStep = await mountGuard()
    const relay = {
      role: 'user',
      source: { kind: ADVISOR_SOURCE_KIND, form: ADVISOR_SOURCE_FORM },
      content: [{ type: 'text', text: '<advisor-review>advice</advisor-review>' }],
    }
    const assistantRelay = {
      role: 'assistant',
      source: { kind: ADVISOR_SOURCE_KIND, form: ADVISOR_SOURCE_FORM },
      content: [{ type: 'text', text: 'not the plugin relay' }],
    }
    const decision = await preStep({ messages: [], turn: 3, step: 1 }, nextWith([relay, assistantRelay]))
    expect(decision).toEqual({ kind: 'enter', messages: [relay] })
  })

  it('drops a notice whose form is not the wake form', async () => {
    // The kind alone must never be enough: a checkpoint carrying a
    // report-looking payload in a different form stays context.
    const preStep = await mountGuard()
    const notice = {
      role: 'user',
      source: { kind: BACKGROUND_REPORT_SOURCE, form: 'checkpoint', report: 'X' },
      content: [{ type: 'text', text: 'notice' }],
    }
    const decision = await preStep({ messages: [], turn: 2, step: 1 }, nextWith([notice]))
    expect(decision).toEqual({ kind: 'enter', messages: [] })
  })

  it('drops a wake-shaped message that is not a user message', async () => {
    // R3: the bridge's own predicate (`isBackgroundWakeMessage`) requires
    // `role === 'user'`; the guard must agree. A wake-shaped row under another
    // role — or with no role at all — is context, not this plugin's turn seed,
    // and stays stripped.
    const preStep = await mountGuard()
    const assistantWake = {
      role: 'assistant',
      source: { kind: BACKGROUND_REPORT_SOURCE, form: BACKGROUND_REPORT_FORM, report: 'X' },
      content: [{ type: 'text', text: 'Background task completed.' }],
    }
    const rolelessWake = {
      source: { kind: BACKGROUND_REPORT_SOURCE, form: BACKGROUND_REPORT_FORM, report: 'X' },
      content: [{ type: 'text', text: 'Background task completed.' }],
    }
    const decision = await preStep({ messages: [], turn: 2, step: 1 }, nextWith([assistantWake, rolelessWake]))
    expect(decision).toEqual({ kind: 'enter', messages: [] })
  })

  it('keeps a staged tool result and drops the injections around it', async () => {
    const preStep = await mountGuard()
    const staged = { role: 'tool', toolCallId: 'call-1', source: { kind: 'tool', callId: 'call-1' }, content: [{ type: 'text', text: 'grep output' }] }
    const decision = await preStep({ messages: [], turn: 4, step: 2 }, nextWith([staged, mnemonRecall, runtimeContext]))
    expect(decision).toEqual({ kind: 'enter', messages: [staged] })
  })

  it('keeps a tool result whose call id the bridge never recorded', async () => {
    // The gate is not the authority on whether a continuation is ours: the
    // adapter decides from the transcript (`isAcpToolContinuation`) and closes
    // with one pointer line when no turn of ours is live. Refusing here instead
    // would end the turn.
    const preStep = await mountGuard()
    const unknown = { role: 'tool', toolCallId: 'not-ours', source: { kind: 'tool', callId: 'not-ours' }, content: [{ type: 'text', text: '?' }] }
    const decision = await preStep({ messages: [], turn: 4, step: 2 }, nextWith([unknown]))
    expect(decision).toEqual({ kind: 'enter', messages: [unknown] })
  })

  it('keeps a hand-built message that carries no source', async () => {
    const preStep = await mountGuard()
    const bare = { role: 'user', content: [{ type: 'text', text: '你好' }] }
    const decision = await preStep({ messages: [bare], turn: 1, step: 1 }, nextWith([bare]))
    expect(decision).toEqual({ kind: 'enter', messages: [bare] })
  })

  it('enters with only the person when the harness sources accompany it', async () => {
    const preStep = await mountGuard()
    const user = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] }
    const agentInstructions = { role: 'user', source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: 'AGENTS.md digest' }] }
    const skillCatalog = { role: 'user', source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: '<available_skills>' }] }
    const pluginNotice = { role: 'user', source: { kind: 'plugin' }, content: [{ type: 'text', text: 'notice' }] }
    const batch = [user, agentInstructions, skillCatalog, pluginNotice, mnemonInstructions, mnemonRecall, runtimeContext]
    const decision = await preStep({ messages: batch, turn: 1, step: 1 }, nextWith(batch))
    expect(decision).toEqual({ kind: 'enter', messages: [user] })
  })

  it('strips the host model-switch notice so it never reaches the agent', async () => {
    const preStep = await mountGuard()
    const user = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] }
    const notice = {
      role: 'user',
      source: { kind: 'model-selection', form: 'notice' },
      content: [{ type: 'text', text: '[model changed: acp/beta → acp/beta@fast]' }],
    }
    const decision = await preStep({ messages: [user, notice], turn: 2, step: 1 }, nextWith([user, notice]))
    expect(decision).toEqual({ kind: 'enter', messages: [user] })
  })

  it('rejects a runtime-context-only batch when strippedSources is empty', async () => {
    // The debug hatch replaces the allow list, and with it comes the refusal
    // for a batch left holding nothing an ACP turn could be about.
    const ctx = guardCtx()
    await import('../presets/acp/acp-guard.mjs').then(({ apply }) => apply(ctx as never, { strippedSources: [] } as never))
    const preStep = ctx.listeners.get('agent/pre-step')
    if (preStep === undefined) throw new Error('guard registered no agent/pre-step listener')
    const decision = await preStep.listener({ messages: [runtimeContext], turn: 4, step: 2 }, nextWith([runtimeContext]))
    expect(decision).toEqual({ kind: 'reject' })
  })

  it('rejects a foreign batch under an explicit deny list that keeps it', async () => {
    const ctx = guardCtx()
    await import('../presets/acp/acp-guard.mjs').then(({ apply }) => apply(ctx as never, { strippedSources: ['skill-catalog'] } as never))
    const preStep = ctx.listeners.get('agent/pre-step')
    if (preStep === undefined) throw new Error('guard registered no agent/pre-step listener')
    // `goal` is a real non-stripped source: dsh-goal-round-driver builds user
    // messages with `source.kind: "goal"` for goal follow-up rounds.
    const foreign = { role: 'user', source: { kind: 'goal' }, content: [{ type: 'text', text: 'goal round prompt' }] }
    const decision = await preStep.listener({ messages: [foreign], turn: 4, step: 2 }, nextWith([foreign]))
    expect(decision).toEqual({ kind: 'reject' })
  })

  it('passes a downstream rejection through untouched', async () => {
    const preStep = await mountGuard()
    const decision = await preStep({ messages: [], turn: 1, step: 1 }, async () => ({ kind: 'reject' as const }))
    expect(decision).toEqual({ kind: 'reject' })
  })
})

describe('acp-guard route selection', () => {
  afterEach(async () => {
    const { routeBindingRegistry } = await import('../src/bridge.ts')
    const registry = routeBindingRegistry()
    registry.conversations.clear()
    registry.defaultModel = undefined
    registry.noteNativeModelConflict = undefined
  })

  it('records the conversation binding as the host model selection on inbox insert', async () => {
    const listeners = await mountGuardAll()
    const inserted = listeners.get('agent/inbox/inserted')
    if (inserted === undefined) throw new Error('guard registered no agent/inbox/inserted listener')
    const { routeBindingRegistry } = await import('../src/bridge.ts')
    routeBindingRegistry().conversations.set('dsh-sel-1', 'beta@mock-model-b')
    const select = vi.fn()
    inserted.listener({ agent: { session: { id: 'dsh-sel-1' }, model: { select } } })
    expect(select).toHaveBeenCalledWith({ provider: 'acp', model: 'beta@mock-model-b' })
  })

  it('records the selection when the step claims its input, before the route is captured', async () => {
    const listeners = await mountGuardAll()
    const claimed = listeners.get('agent/inbox/claimed')
    if (claimed === undefined) throw new Error('guard registered no agent/inbox/claimed listener')
    const { routeBindingRegistry } = await import('../src/bridge.ts')
    routeBindingRegistry().conversations.set('dsh-sel-2', 'gamma')
    const select = vi.fn()
    claimed.listener({ agent: { session: { id: 'dsh-sel-2' }, model: { select } } })
    expect(select).toHaveBeenCalledWith({ provider: 'acp', model: 'gamma' })
  })

  it('falls back to the plugin default agent for a conversation nobody bound', async () => {
    const listeners = await mountGuardAll()
    const inserted = listeners.get('agent/inbox/inserted')
    if (inserted === undefined) throw new Error('guard registered no agent/inbox/inserted listener')
    const { routeBindingRegistry } = await import('../src/bridge.ts')
    routeBindingRegistry().defaultModel = 'fallback-agent'
    const select = vi.fn()
    inserted.listener({ agent: { session: { id: 'dsh-sel-3' }, model: { select } } })
    expect(select).toHaveBeenCalledWith({ provider: 'acp', model: 'fallback-agent' })
  })

  it('does nothing on hosts without agent.model (0.2.1 and older)', async () => {
    const listeners = await mountGuardAll()
    const inserted = listeners.get('agent/inbox/inserted')
    if (inserted === undefined) throw new Error('guard registered no agent/inbox/inserted listener')
    const { routeBindingRegistry } = await import('../src/bridge.ts')
    routeBindingRegistry().conversations.set('dsh-sel-4', 'beta')
    expect(() => inserted.listener({ agent: { session: { id: 'dsh-sel-4' } } })).not.toThrow()
  })

  it('never rewrites the fixed route (0.2.2+), and aligns the effort to the captured selection', async () => {
    const listeners = await mountGuardAll()
    const request = listeners.get('agent/request')
    if (request === undefined) throw new Error('guard registered no agent/request listener')
    // The plugin's selection carries no effort, so a foreign effort (e.g. from
    // a host thinking-effort plugin registered inside this row) must be gone —
    // the host compares the proposal against the captured selection.
    const acpAgent = {
      session: { id: 'dsh-sel-5' },
      model: { select: vi.fn(), current: () => ({ provider: 'acp', model: 'beta' }) },
    }
    const stripped = await request.listener(
      { agent: acpAgent },
      async () => ({ provider: 'acp', model: 'beta', maxTokens: 1024, reasoningEffort: 'high' }),
    )
    expect(stripped).toEqual({ provider: 'acp', model: 'beta', maxTokens: 1024 })

    // An UNBOUND session keeps the deployment selection's own effort: nothing
    // is stripped, because current() reports that effort.
    const deploymentAgent = {
      session: { id: 'dsh-sel-unbound' },
      model: { select: vi.fn(), current: () => ({ provider: 'deepseek', model: 'deepseek-v4', reasoningEffort: 'max' }) },
    }
    const restored = await request.listener(
      { agent: deploymentAgent },
      async () => ({ provider: 'deepseek', model: 'deepseek-v4' }),
    )
    expect(restored).toEqual({ provider: 'deepseek', model: 'deepseek-v4', reasoningEffort: 'max' })
  })

  it('still rewrites agent/request on a legacy host (0.2.1)', async () => {
    const listeners = await mountGuardAll()
    const request = listeners.get('agent/request')
    if (request === undefined) throw new Error('guard registered no agent/request listener')
    const { routeBindingRegistry } = await import('../src/bridge.ts')
    routeBindingRegistry().conversations.set('dsh-sel-6', 'beta@mock-model-b')
    const resolved = await request.listener(
      { agent: { session: { id: 'dsh-sel-6' } } },
      async () => ({ provider: 'deepseek', model: 'deepseek-v4', reasoningEffort: 'high' }),
    )
    expect(resolved).toEqual({ provider: 'acp', model: 'beta@mock-model-b' })
  })
})

/**
 * A NATIVE model selection that named ANOTHER agent's `acp` model on a bound
 * conversation. The host's own `session/select-model` writes a session's model
 * route directly and knows nothing about the per-conversation agent lock, so a
 * client reading DSH's global model catalog can do this (issue #38). The route
 * is corrected either way — the bound agent's selection is written below — but
 * the pick has to be REPORTED so the plugin can refuse it with the same
 * `agent_locked` identity `bindChatAgent` uses.
 */
describe('acp-guard native cross-agent selection', () => {
  afterEach(async () => {
    const { routeBindingRegistry } = await import('../src/bridge.ts')
    const registry = routeBindingRegistry()
    registry.conversations.clear()
    registry.defaultModel = undefined
    registry.noteNativeModelConflict = undefined
  })

  /** Mount the guard and hand back its `agent/inbox/inserted` listener. */
  async function insertedListener() {
    const listeners = await mountGuardAll()
    const inserted = listeners.get('agent/inbox/inserted')
    if (inserted === undefined) throw new Error('guard registered no agent/inbox/inserted listener')
    return inserted.listener
  }

  it('reports a pick of another agent\'s model and keeps the bound route', async () => {
    const listener = await insertedListener()
    const { routeBindingRegistry } = await import('../src/bridge.ts')
    routeBindingRegistry().conversations.set('dsh-lock-1', 'alpha@mock-model-a')
    const note = vi.fn()
    routeBindingRegistry().noteNativeModelConflict = note
    const select = vi.fn()
    // What the host's `session/select-model` left on the session: a route naming
    // a DIFFERENT agent than the one this conversation is bound to.
    const current = vi.fn(() => ({ provider: 'acp', model: 'beta@mock-model-b' }))
    listener({ agent: { session: { id: 'dsh-lock-1' }, model: { select, current } } })

    // Reported with the session and the rejected model, so the plugin can apply
    // the lock check (it owns the lock; this row only sees the route).
    expect(note).toHaveBeenCalledWith('dsh-lock-1', 'beta@mock-model-b')
    // And the route is still the bound agent's: the TURN must not move.
    expect(select).toHaveBeenCalledWith({ provider: 'acp', model: 'alpha@mock-model-a' })
  })

  it('accepts a re-selection of the SAME agent\'s model', async () => {
    const listener = await insertedListener()
    const { routeBindingRegistry } = await import('../src/bridge.ts')
    routeBindingRegistry().conversations.set('dsh-lock-2', 'alpha@mock-model-a')
    const note = vi.fn()
    routeBindingRegistry().noteNativeModelConflict = note
    const select = vi.fn()
    listener({
      agent: {
        session: { id: 'dsh-lock-2' },
        model: { select, current: () => ({ provider: 'acp', model: 'alpha@mock-model-b' }) },
      },
    })
    expect(note).not.toHaveBeenCalled()
    expect(select).toHaveBeenCalledWith({ provider: 'acp', model: 'alpha@mock-model-a' })
  })

  it('says nothing about a non-ACP selection, an unbound conversation or a bare agent id', async () => {
    const listener = await insertedListener()
    const { routeBindingRegistry } = await import('../src/bridge.ts')
    const registry = routeBindingRegistry()
    registry.conversations.set('dsh-lock-3', 'alpha')
    const note = vi.fn()
    registry.noteNativeModelConflict = note

    // A native provider's model: not ours, and the plugin has no opinion.
    listener({
      agent: {
        session: { id: 'dsh-lock-3' },
        model: { select: vi.fn(), current: () => ({ provider: 'deepseek-official', model: 'deepseek-v4' }) },
      },
    })
    // The bare agent id of the bound agent (the "let the agent choose" route).
    listener({
      agent: { session: { id: 'dsh-lock-3' }, model: { select: vi.fn(), current: () => ({ provider: 'acp', model: 'alpha' }) } },
    })
    // No selection recorded at all.
    listener({ agent: { session: { id: 'dsh-lock-3' }, model: { select: vi.fn(), current: () => undefined } } })
    // A host whose `model.current` is missing entirely.
    listener({ agent: { session: { id: 'dsh-lock-3' }, model: { select: vi.fn() } } })
    expect(note).not.toHaveBeenCalled()
  })

  it('reports a pick of another agent\'s model on agent/inbox/claimed too', async () => {
    const listeners = await mountGuardAll()
    const claimed = listeners.get('agent/inbox/claimed')
    if (claimed === undefined) throw new Error('guard registered no agent/inbox/claimed listener')
    const { routeBindingRegistry } = await import('../src/bridge.ts')
    routeBindingRegistry().conversations.set('dsh-lock-claimed', 'alpha@mock-model-a')
    const note = vi.fn()
    routeBindingRegistry().noteNativeModelConflict = note
    const select = vi.fn()
    claimed.listener({
      agent: {
        session: { id: 'dsh-lock-claimed' },
        model: { select, current: () => ({ provider: 'acp', model: 'beta@mock-model-b' }) },
      },
    })
    expect(note).toHaveBeenCalledWith('dsh-lock-claimed', 'beta@mock-model-b')
    expect(select).toHaveBeenCalledWith({ provider: 'acp', model: 'alpha@mock-model-a' })
  })

  it('never breaks the step when the reporting seam is absent or hostile', async () => {
    const listener = await insertedListener()
    const { routeBindingRegistry } = await import('../src/bridge.ts')
    const registry = routeBindingRegistry()
    registry.conversations.set('dsh-lock-4', 'alpha')
    // No seam installed at all (an older plugin half): the route rollback is the
    // only handling, exactly as before.
    registry.noteNativeModelConflict = undefined
    expect(() => listener({
      agent: { session: { id: 'dsh-lock-4' }, model: { select: vi.fn(), current: () => ({ provider: 'acp', model: 'beta@x' }) } },
    })).not.toThrow()

    // A seam that throws must not eat the route write either.
    registry.noteNativeModelConflict = () => { throw new Error('boom') }
    const select = vi.fn()
    expect(() => listener({
      agent: { session: { id: 'dsh-lock-4' }, model: { select, current: () => ({ provider: 'acp', model: 'beta@x' }) } },
    })).not.toThrow()
    expect(select).toHaveBeenCalledWith({ provider: 'acp', model: 'alpha' })
  })
})

/**
 * DSH 0.3.0's tool plane, seen from the preset row. `tools.get()` reads through
 * the selected ROOT registry and throws `ToolRegistryUnavailableError` until one
 * is selected; `ToolStep.capture()` freezes a step's declarations before any
 * `tools/execute` listener could lazily register; and `register(definition,
 * { when })` silently ignores the plugin's NTR exclusion.
 */
describe('acp-guard DSH 0.3.0 tool plane', () => {
  /** A preset-scoped ctx double with real unsubscribers and a late-service seam. */
  function planeCtx() {
    const listeners = new Map<string, Set<(payload?: unknown) => unknown>>()
    const injected: Array<{ names: string[]; callback: (ctx: unknown) => void }> = []
    let tools: unknown
    const ctx = {
      listeners,
      injected,
      setTools: (next: unknown) => { tools = next },
      on: vi.fn((name: string, listener: (payload?: unknown) => unknown) => {
        const set = listeners.get(name) ?? new Set<(payload?: unknown) => unknown>()
        set.add(listener)
        listeners.set(name, set)
        return () => { set.delete(listener) }
      }),
      get: vi.fn((service: string) => (service === 'tools' ? tools : undefined)),
      inject: vi.fn((names: string[], callback: (ctx: unknown) => void) => { injected.push({ names, callback }) }),
      emit: (name: string) => { for (const listener of [...(listeners.get(name) ?? [])]) listener() },
      listenerCount: (name: string) => listeners.get(name)?.size ?? 0,
    }
    return ctx
  }

  function registryPlaneTools() {
    const registered: Array<{ name: string }> = []
    return {
      registered,
      get: vi.fn(() => { throw new Error('The selected tool registry is unavailable.') }),
      register: vi.fn((definition: { name: string }) => { registered.push(definition); return () => {} }),
      include: vi.fn(() => () => {}),
      restrict: vi.fn(() => () => {}),
    }
  }

  async function applyTo(ctx: unknown) {
    await import('../presets/acp/acp-guard.mjs').then(({ apply }) => apply(ctx as never, undefined))
  }

  it('keeps the mount reservation open while tools.get() throws, and lands it on tools/change', async () => {
    const ctx = planeCtx()
    let rootReady = false
    const registered: Array<{ name: string }> = []
    ctx.setTools({
      get: vi.fn(() => {
        if (!rootReady) throw new Error('The selected tool registry is unavailable.')
        return undefined
      }),
      register: vi.fn((definition: { name: string }) => { registered.push(definition); return () => {} }),
      include: vi.fn(() => () => {}),
      restrict: vi.fn(() => () => {}),
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await applyTo(ctx)
      // No root yet: nothing registered, and the retry seam is armed.
      expect(registered).toEqual([])
      expect(ctx.listenerCount('tools/change')).toBe(1)
      // A change while the root is still missing must not throw: a throwing
      // observer fails the host contribution that emitted it.
      expect(() => ctx.emit('tools/change')).not.toThrow()
      expect(registered).toEqual([])
      // The root is selected: the host emits tools/change and the retry lands.
      rootReady = true
      ctx.emit('tools/change')
      expect(registered.map(definition => definition.name)).toEqual(['dsh_ntr__acp_tool_call'])
      // Settled: the listener is gone and a later change registers nothing twice.
      expect(ctx.listenerCount('tools/change')).toBe(0)
      ctx.emit('tools/change')
      expect(registered).toHaveLength(1)
    } finally {
      warn.mockRestore()
    }
  })

  it('never shadows an entry the unscoped probe already sees', async () => {
    const ctx = planeCtx()
    const tools = registryPlaneTools()
    tools.get = vi.fn(() => ({ name: 'dsh_ntr__acp_tool_call', description: 'a real host tool', parameters: { type: 'object', properties: { cmd: { type: 'string' } } } }))
    ctx.setTools(tools)
    await applyTo(ctx)
    expect(tools.register).not.toHaveBeenCalled()
    expect(ctx.listenerCount('tools/change')).toBe(0)
  })

  it('denies the plugin delegation tools for this preset scope, and only on the registry plane', async () => {
    const { acpDelegateToolDefinition, acpReleaseToolDefinition, advisorToolDefinition } = await import('../src/bridge.ts')
    // The hand-copied names are the definitions' own names.
    expect(acpDelegateToolDefinition({
      guidance: 'on',
      execute: async () => ({ kind: 'error', error: 'unused' }),
      mode: 'legacy',
      localChildren: false,
      roster: [],
    }).name).toBe('acp_delegate')
    expect(acpReleaseToolDefinition({ agents: () => [], release: async () => ({ released: [], skipped: [] }) }).name).toBe('acp_release')
    expect(advisorToolDefinition({ consult: async () => '' }).name).toBe('advisor')

    const ctx = planeCtx()
    const tools = registryPlaneTools()
    ctx.setTools(tools)
    await applyTo(ctx)
    expect(tools.restrict).toHaveBeenCalledTimes(1)
    expect(tools.restrict).toHaveBeenCalledWith({ deny: ['acp_delegate', 'acp_release', 'advisor'] })

    // DSH 0.2.2: `when` still excludes NTR sessions, and a hard-coded deny
    // would throw `unknown tool` there.
    const legacy = planeCtx()
    const legacyRestrict = vi.fn()
    legacy.setTools({ get: vi.fn(() => undefined), register: vi.fn(() => () => {}), resolve: vi.fn(), restrict: legacyRestrict })
    await applyTo(legacy)
    expect(legacyRestrict).not.toHaveBeenCalled()
  })

  it('registers in the preset scope over the plugin\'s own global source on the registry plane', async () => {
    // What the plugin's `tools.include()` source answers in the unscoped view.
    const ownGlobal = {
      name: 'dsh_ntr__acp_tool_call',
      description: 'dsh-ntr: display card of a tool the ACP agent already executed in its own process.',
      parameters: { type: 'object', properties: {} },
    }
    const registry = planeCtx()
    const registryTools = registryPlaneTools()
    registryTools.get = vi.fn(() => ownGlobal)
    registry.setTools(registryTools)
    await applyTo(registry)
    // NTR must not depend on the plugin's global inclusion: this scope registers its own.
    expect(registryTools.register).toHaveBeenCalledTimes(1)
    expect(registryTools.register.mock.calls[0][0]).toMatchObject({ name: 'dsh_ntr__acp_tool_call' })

    // DSH 0.2.2 keeps the old rule: any visible entry wins, and the plugin's
    // global `{ when }` registration is what serves NTR there.
    const legacy = planeCtx()
    const legacyTools = { get: vi.fn(() => ownGlobal), register: vi.fn(() => () => {}), resolve: vi.fn(), restrict: vi.fn() }
    legacy.setTools(legacyTools)
    await applyTo(legacy)
    expect(legacyTools.register).not.toHaveBeenCalled()
  })

  it('lands both the reservation and the deny when the tools service arrives late', async () => {
    const ctx = planeCtx()
    const tools = registryPlaneTools()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await applyTo(ctx)
      // ONE seam for both mount-time duties.
      expect(ctx.injected.map(row => row.names)).toEqual([['tools']])
      ctx.setTools(tools)
      for (const row of ctx.injected) row.callback(ctx)
      // A repeated delivery must not stack a second identical restriction.
      for (const row of ctx.injected) row.callback(ctx)
      expect(tools.restrict).toHaveBeenCalledTimes(1)
      expect(tools.restrict).toHaveBeenCalledWith({ deny: ['acp_delegate', 'acp_release', 'advisor'] })
      // The reservation still waits for a root: `get()` throws on this double.
      expect(tools.register).not.toHaveBeenCalled()
      expect(ctx.listenerCount('tools/change')).toBe(1)
    } finally {
      warn.mockRestore()
    }
  })
})
