/**
 * Advisor session plugin record: newest record wins; unreadable logs / a
 * session that cannot take appends degrade to "no record".
 */
import { describe, expect, it } from 'vitest'
import { appendAdvisorSessionRecord, readAdvisorSessionRecord } from '../src/bridge/advisor-record.ts'

function recordEvent(enabled: boolean, seq = 0): Record<string, unknown> {
  return { type: 'plugin:dsh-ntr/advisor', seq, time: 1, ignorable: true, data: { enabled } }
}

describe('advisor session plugin record', () => {
  it('reads the newest advisor record from the session log', async () => {
    const session = { snapshotEvents: () => [recordEvent(true, 0), recordEvent(false, 1)] }
    expect(await readAdvisorSessionRecord(session)).toBe(false)
    expect(await readAdvisorSessionRecord({ snapshotEvents: () => [recordEvent(true)] })).toBe(true)
    expect(await readAdvisorSessionRecord({ snapshotEvents: () => [{ type: 'other', ignorable: true, seq: 0, time: 1, data: {} }] })).toBeUndefined()
    expect(await readAdvisorSessionRecord({})).toBeUndefined()
    expect(await readAdvisorSessionRecord(undefined)).toBeUndefined()
  })

  it('reads async readEvents logs and ignores malformed data', async () => {
    const session = { readEvents: async () => [recordEvent(true), { type: 'plugin:dsh-ntr/advisor', seq: 1, time: 2, ignorable: true, data: { enabled: 'yes' } }] }
    expect(await readAdvisorSessionRecord(session)).toBe(true)
    expect(await readAdvisorSessionRecord({ readEvents: async () => { throw new Error('io') } })).toBeUndefined()
  })

  it('reports a failed append without throwing', async () => {
    expect(await appendAdvisorSessionRecord(undefined, true)).toBe(false)
    expect(await appendAdvisorSessionRecord({}, true)).toBe(false)
  })
})
