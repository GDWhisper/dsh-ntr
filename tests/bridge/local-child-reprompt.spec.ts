import { describe, expect, it } from 'vitest'
import type { LiveSession } from '../../src/bridge/live-session.ts'
import type { TurnStreamController } from '../../src/bridge/turn-stream.ts'
import { LocalChildRepromptService } from '../../src/bridge/local-child-reprompt.ts'

function session(provisional: boolean): LiveSession {
  return {
    lifecycle: 'live',
    turnSeq: 7,
    provisionalLock: provisional,
    turnSlot: { promise: Promise.resolve(), resolve: () => {}, turnSeq: 7, promptHeld: true },
  } as unknown as LiveSession
}

function controller(owner: LiveSession, over: Partial<{ stale: boolean; hasSettled: boolean; sawVisibleBlock: boolean }> = {}): TurnStreamController {
  return {
    session: owner,
    stale: false,
    hasSettled: false,
    sawVisibleBlock: true,
    handoffText: 'partial',
    ...over,
  } as unknown as TurnStreamController
}

describe('LocalChildRepromptService', () => {
  it('allows a busy replacement once the provisional first turn has a visible block', () => {
    const service = new LocalChildRepromptService()
    const live = session(true)
    expect(service.canReplace(live, controller(live))).toBe(true)
  })

  it('refuses the replacement while an empty provisional first turn would roll its lock back', () => {
    const service = new LocalChildRepromptService()
    const live = session(true)
    expect(service.canReplace(live, controller(live, { sawVisibleBlock: false }))).toBe(false)
  })

  it('still replaces a non-provisional turn that has not streamed a block yet', () => {
    const service = new LocalChildRepromptService()
    const live = session(false)
    expect(service.canReplace(live, controller(live, { sawVisibleBlock: false }))).toBe(true)
  })

  it('holds one replacement per turn generation and clears it for the next turn', () => {
    const service = new LocalChildRepromptService()
    const live = session(false)
    const owner = controller(live)
    expect(service.prepare(live, owner, 'm1')).toMatchObject({ turnSeq: 7, messageId: 'm1', partialText: 'partial' })
    expect(service.canReplace(live, owner)).toBe(false)
    expect(service.consume(live, 'm1')).toMatchObject({ messageId: 'm1' })
    expect(service.canReplace(live, owner)).toBe(true)
    live.turnSeq = 8
    expect(service.matching(live)).toBeUndefined()
  })
})
