/**
 * Advisor session plugin record: newest record wins; unreadable logs / a
 * session that cannot take appends degrade to "no record".
 */
import { describe, expect, it } from 'vitest'
import { appendAdvisorSessionRecord, appendAdvisorSessionSwitch, readAdvisorSessionRecord, readAdvisorSessionSwitch } from '../src/bridge/advisor-record.ts'
import { isolateStateDir } from './state-dir.ts'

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

  it('falls back to the plugin state file when the host log cannot take a record', async () => {
    const restore = isolateStateDir()
    try {
      const session = { id: 'session-1', header: { isSeeded: false }, snapshotEvents: () => [] }
      // Not a host Session class instance: appendPluginRecord rejects it, the
      // file fallback persists the switch instead.
      expect(await appendAdvisorSessionSwitch(session, false)).toBe(true)
      expect(await readAdvisorSessionSwitch(session)).toBe(false)
      expect(await appendAdvisorSessionSwitch(session, true)).toBe(true)
      expect(await readAdvisorSessionSwitch(session)).toBe(true)
      // A fork inherits the parent's switch when it has no record of its own.
      const child = { id: 'session-2', header: { parentSession: 'session-1' }, snapshotEvents: () => [] }
      expect(await readAdvisorSessionSwitch(child)).toBe(true)
      // Resetting the fork to "follow the default" must not inherit the parent again.
      expect(await appendAdvisorSessionSwitch(child, null)).toBe(true)
      expect(await readAdvisorSessionSwitch(child)).toBeUndefined()
      expect(await readAdvisorSessionSwitch(session)).toBe(true)
      // A log record wins over the fallback file, and a session log with only
      // an explicit tombstone reads as "follow the default", not the parent value.
      const logged = {
        id: 'session-1',
        header: {},
        snapshotEvents: () => [recordEvent(false, 0)],
      }
      expect(await readAdvisorSessionSwitch(logged)).toBe(false)
      const cleared = { id: 'session-2', header: { parentSession: 'session-1' }, snapshotEvents: () => [{ type: 'plugin:dsh-ntr/advisor', seq: 2, time: 2, ignorable: true, data: { enabled: null } }] }
      expect(await readAdvisorSessionRecord(cleared)).toBeUndefined()
      expect(await readAdvisorSessionSwitch(cleared)).toBeUndefined()
      // A session without an id cannot use the file fallback.
      expect(await readAdvisorSessionSwitch({ snapshotEvents: () => [] })).toBeUndefined()
    } finally {
      restore()
    }
  })
})
