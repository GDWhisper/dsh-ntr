import { describe, expect, it } from 'vitest'
import { BridgeManager } from '../../src/bridge.ts'
import { EventHub } from '../../src/impl.ts'
import type { AcpEvent } from '../../src/protocol.ts'
import { def, until } from './harness.ts'

/**
 * The sidebar session menu's release gesture, host half: park the process
 * behind ONE conversation now, with the idle timer's eligibility rule and the
 * process-wide semantics `releaseAll` already has (siblings included), then
 * leave every parked session resumable through `session/load`.
 */
function managerFor(ids: readonly string[], overrides: Partial<typeof def> = {}): BridgeManager {
  const hub = new EventHub()
  return new BridgeManager(ids.map(id => ({ ...def, id, ...overrides })), hub, 500)
}

describe('session-scoped on-demand release', () => {
  it('parks the conversation, reports the parked session ids, and resumes on the next gesture', async () => {
    const manager = managerFor(['rel-chat'])
    try {
      const session = await manager.getOrCreateDshSession('dsh-rel', 'rel-chat')
      expect(manager.agentViews()[0]).toMatchObject({ state: 'ready' })
      expect(manager.releaseChatSession('dsh-rel')).toEqual({
        status: 'released',
        sessions: [session.sessionId],
      })
      expect(manager.agentViews()[0]?.state).toBe('stopped')
      expect(manager.chatSessions('dsh-rel')).toMatchObject([{ sessionId: session.sessionId, released: true }])
      // Nothing is left to release: a second gesture is a no-op, not an error.
      expect(manager.releaseChatSession('dsh-rel')).toEqual({ status: 'none' })
      // A conversation no ACP session ever served answers the same way.
      expect(manager.releaseChatSession('dsh-never')).toEqual({ status: 'none' })
      // The park is the same one the idle timer performs, so the existing
      // explicit resume brings the process back with the context intact.
      await manager.resumeChatSession('dsh-rel')
      expect(manager.chatSessions('dsh-rel')[0]?.released).toBeFalsy()
      expect(manager.agentViews()[0]?.liveSessions).toEqual([session.sessionId])
    } finally {
      await manager.shutdownAll()
    }
  }, 30_000)

  it('refuses an agent that cannot reload the parked session', async () => {
    const manager = managerFor(['rel-no-load'], { env: { MOCK_NO_LOAD: '1' } })
    try {
      await manager.getOrCreateDshSession('dsh-no-load', 'rel-no-load')
      expect(manager.releaseChatSession('dsh-no-load')).toEqual({ status: 'no-resume' })
      // Nothing was torn down: the conversation it could not reload is still served.
      expect(manager.agentViews()[0]?.state).toBe('ready')
    } finally {
      await manager.shutdownAll()
    }
  }, 30_000)

  it('parks the sibling conversations a shared process also serves', async () => {
    const manager = managerFor(['rel-shared'])
    try {
      const first = await manager.getOrCreateDshSession('dsh-a', 'rel-shared')
      const second = await manager.getOrCreateDshSession('dsh-b', 'rel-shared')
      const result = manager.releaseChatSession('dsh-a')
      expect(result.status).toBe('released')
      // The park is process-wide, so the answer names every session it moved —
      // the browser marks exactly those rows released without waiting for frames.
      expect(new Set(result.sessions)).toEqual(new Set([first.sessionId, second.sessionId]))
      expect(manager.chatSessions('dsh-b')).toMatchObject([{ sessionId: second.sessionId, released: true }])
    } finally {
      await manager.shutdownAll()
    }
  }, 30_000)

  it('refuses while a turn is in flight and releases once it settles', async () => {
    const hub = new EventHub()
    const events: AcpEvent[] = []
    hub.subscribe(event => { events.push(event) })
    const manager = new BridgeManager([{ ...def, id: 'rel-busy' }], hub, 500)
    try {
      const session = await manager.getOrCreateDshSession('dsh-busy', 'rel-busy')
      const asked = new Promise<Extract<AcpEvent, { type: 'permission/request' }>>((resolve) => {
        const off = hub.subscribe((event) => {
          if (event.type !== 'permission/request') return
          off()
          resolve(event)
        })
      })
      const turn = manager.prompt(session.sessionId, 'PERM release while working')
      const ask = await asked
      // Work owns the process: the gesture must not interrupt it.
      expect(manager.releaseChatSession('dsh-busy')).toEqual({ status: 'busy' })
      expect(manager.agentViews()[0]?.state).toBe('ready')
      await manager.respondPermission(ask.requestId, 'allow1')
      await turn
      // `BridgeRpcService.prompt` resolves with the agent's response; the
      // `turn/end` frame lands a macrotask later (constraint 23).
      await until(() => events.some(event => event.type === 'turn/end' && event.sessionId === session.sessionId))
      // The turn is settled now, so the same gesture goes through.
      expect(manager.releaseChatSession('dsh-busy').status).toBe('released')
      const released = events.filter(event => event.type === 'session/released' && event.sessionId === session.sessionId).at(-1)
      expect(released).toMatchObject({ cause: 'manual' })
      // The user's own gesture is not a fault: no runtime-log notice.
      expect(events.some(event => event.type === 'agent/notice')).toBe(false)
    } finally {
      await manager.shutdownAll()
    }
  }, 30_000)
})
