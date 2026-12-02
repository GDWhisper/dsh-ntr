import { describe, expect, it } from 'vitest'
import { interopMessageAllowed } from '../../src/impl/interop-contract.ts'

const agent = { id: 'child' }
const children = new Map([
  ['child', { agent, parentSessionId: 'parent', residency: 'live' as const }],
  ['settled', { parentSessionId: 'parent', residency: 'disposed' as const }],
])

describe('interopMessageAllowed', () => {
  it('admits agent-message only for the exact live child Agent', () => {
    const source = { kind: 'agent-message', senderSessionId: 'parent' }
    expect(interopMessageAllowed('child', source, agent, children)).toBe(true)
    expect(interopMessageAllowed('child', source, { id: 'other' }, children)).toBe(false)
  })

  it('admits settlement only to the verified parent session', () => {
    const source = { kind: 'subagent-settled', senderSessionId: 'settled' }
    expect(interopMessageAllowed('parent', source, { id: 'parent' }, children)).toBe(true)
    expect(interopMessageAllowed('other', source, { id: 'other' }, children)).toBe(false)
  })

  it('rejects unknown kinds and missing sender identity', () => {
    expect(interopMessageAllowed('child', { kind: 'agent-message' }, agent, children)).toBe(false)
    expect(interopMessageAllowed('child', { kind: 'plugin', senderSessionId: 'parent' }, agent, children)).toBe(false)
  })
})
