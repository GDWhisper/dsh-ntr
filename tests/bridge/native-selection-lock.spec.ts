/**
 * The per-conversation lock against a NATIVE cross-agent `acp` selection.
 *
 * The host's own `session/select-model` RPC writes a session's model route
 * directly and knows nothing about this plugin's lock, so a client reading DSH's
 * global model catalog can name `otherAgent@choice` on a conversation that
 * already ran its first turn on another agent (issue #38). The preset guard
 * reports the pick; this is the half that owns the lock and refuses it.
 *
 * The refusal is a NOTICE, not a throw, and that is deliberate: the RPC has
 * already returned by the time the guard's wake seam runs, and the route itself
 * is corrected there anyway (the bound agent's selection is written back), so
 * the TURN never moves. What was missing is telling anybody — delivered the way
 * this plugin reports every refused pick: ONE `info`-level notice carrying the
 * same `agent_locked` identity `bindChatAgent` uses.
 *
 * The lock here is the REAL one, written by a real first turn against the mock
 * agent (`tests/mock-agent.mjs`) rather than poked in from outside: the boot
 * path is what locks a conversation in production, so a test that forged the
 * lock would be asserting against a state no user can reach.
 *
 * Spec: docs/plan/acp-native-model-exposure.md §4.1 / §5 step 3.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { BridgeManager, routeBindingRegistry } from '../../src/bridge.ts'
import { EventHub } from '../../src/impl.ts'
import type { AcpAgentDef, AcpEvent, StreamChunk } from '../../src/protocol.ts'
import { MOCK } from './harness.ts'

const roots: string[] = []
afterAll(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function agent(id: string, root: string): AcpAgentDef {
  return { id, title: id, command: process.execPath, args: [MOCK], env: {}, cwd: root, allowedCwdRoots: [root] }
}

/** Two agents, a hub that records every frame, and a real first turn on one of them. */
async function boot() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-lock-refuse-'))
  roots.push(root)
  const hub = new EventHub()
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  const manager = new BridgeManager([agent('alpha', root), agent('beta', root)], hub, 500, join(root, 'agents.json'))
  manager.bindChatAgent('dsh-1', 'alpha')
  await turn(manager, 'dsh-1', 'alpha')
  return { manager, events, notices: () => events.filter(event => event.type === 'agent/notice') }
}

/**
 * Drive one turn the way the host loop does: stream a step, and while it settled
 * with tool-call cards, stage their results and stream the continuation. The
 * first turn is what writes the lock, so awaiting this means the conversation is
 * locked by the time it resolves.
 */
async function turn(manager: BridgeManager, dshSessionId: string, agentId: string): Promise<void> {
  const request = {
    model: agentId,
    sessionId: dshSessionId,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  } as never
  let messages = request.messages
  for (let step = 0; step < 8; step += 1) {
    const chunks: StreamChunk[] = []
    for await (const chunk of manager.streamPrompt({ ...request, messages } as never)) chunks.push(chunk)
    const finish = chunks.find((c): c is Extract<StreamChunk, { type: 'finish' }> => c.type === 'finish')
    const callIds = [...new Set(chunks.filter(c => c.type === 'tool-call-delta').map(c => (c as { id: string }).id))]
    if (finish === undefined || finish.reason.kind !== 'stop' || callIds.length === 0) return
    messages = [...messages, ...callIds.map(id => ({
      role: 'tool' as const,
      source: { kind: 'tool' as const, callId: id },
      content: [{ type: 'text' as const, text: 'staged result' }],
    }))]
  }
}

describe('refusing a native cross-agent acp selection on a locked conversation', () => {
  afterEach(() => {
    // The route-binding registry is process-wide (the preset guard reads it), so
    // this suite's conversations must not leak into the next one.
    routeBindingRegistry().conversations.clear()
  })

  /**
   * Report a native pick exactly the way `acp-guard.mjs` does. Every refusal in
   * this suite goes through the seam rather than the service method directly:
   * the seam is what the guard actually calls, and it is the only path a
   * separate module instance has.
   */
  function refuse(dshSessionId: string, model: string): void {
    routeBindingRegistry().noteNativeModelConflict?.(dshSessionId, model)
  }

  it('announces the pick once, with the agent_locked identity, and writes nothing', async () => {
    const { manager, notices } = await boot()
    try {
      expect(manager.lockedAgentFor('dsh-1')).toBe('alpha')
      refuse('dsh-1', 'beta@opus')

      expect(notices()).toHaveLength(1)
      expect(notices()[0]).toMatchObject({ agentId: 'alpha', level: 'info' })
      expect((notices()[0] as { text: string }).text).toContain('agent_locked')
      // The pick is REFUSED, not adopted: the lock, the recorded pick and the
      // request-path binding all still name the agent that holds the context.
      expect(manager.lockedAgentFor('dsh-1')).toBe('alpha')
      expect(manager.chatChoice('dsh-1')).toMatchObject({ agentId: 'alpha', locked: true })
      expect(routeBindingRegistry().conversations.get('dsh-1')).toBe('alpha')

      // A re-report of the SAME pick is not a new action: one line, not a storm.
      // (The guard reports on two seams of one wake.)
      refuse('dsh-1', 'beta@opus')
      expect(notices()).toHaveLength(1)
    } finally {
      await manager.shutdownAll()
    }
  })

  it('accepts the locked agent\'s own model, its bare id, and a conversation with no lock yet', async () => {
    const { manager, notices } = await boot()
    try {
      refuse('dsh-1', 'alpha@opus')
      refuse('dsh-1', 'alpha')
      expect(notices()).toEqual([])

      // Before the first turn there is no lock, so the conversation may still be
      // pointed at another agent through its own picker — nothing to refuse.
      manager.bindChatAgent('dsh-2', 'beta')
      expect(manager.lockedAgentFor('dsh-2')).toBeUndefined()
      refuse('dsh-2', 'alpha@opus')
      expect(notices()).toEqual([])
      // An unknown conversation is not a locked one either.
      refuse('dsh-nobody', 'alpha@opus')
      expect(notices()).toEqual([])
    } finally {
      await manager.shutdownAll()
    }
  })

  it('hands the seam to the newest service, so a hot reload never orphans the guard', async () => {
    const { manager, notices } = await boot()
    try {
      refuse('dsh-1', 'beta@opus')
      expect(notices()).toHaveLength(1)

      // A hot reload builds a second manager over a second registry service. The
      // seam must follow the LIVE one: pointing at the disposed service would
      // answer from a lock map nobody writes any more.
      const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-lock-refuse-2-'))
      roots.push(root)
      const secondHub = new EventHub()
      const secondEvents: AcpEvent[] = []
      secondHub.subscribe(event => { secondEvents.push(event) })
      const second = new BridgeManager([agent('alpha', root), agent('beta', root)], secondHub, 500, join(root, 'agents.json'))
      try {
        second.bindChatAgent('dsh-2', 'alpha')
        await turn(second, 'dsh-2', 'alpha')
        refuse('dsh-2', 'beta@opus')
        // The refusal lands on the SECOND hub: the seam now answers from the
        // live service, and the first manager's lock is untouched (its own
        // conversation reports nothing new).
        expect(notices()).toHaveLength(1)
        const secondNotices = secondEvents.filter(event => event.type === 'agent/notice')
        expect(secondNotices).toHaveLength(1)
        expect(secondNotices[0]).toMatchObject({ agentId: 'alpha', level: 'info' })
        expect(second.lockedAgentFor('dsh-2')).toBe('alpha')
      } finally {
        await second.shutdownAll()
      }
    } finally {
      await manager.shutdownAll()
    }
  })
})
