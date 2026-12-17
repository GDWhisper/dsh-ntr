/**
 * Advisor session config record: per-axis newest-wins log records, legacy
 * fallback migration, fork inheritance with tombstones, route payloads.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  appendAdvisorSessionConfig,
  appendAdvisorSessionRecord,
  readAdvisorSessionConfig,
  readAdvisorSessionRecord,
} from '../src/bridge/advisor-record.ts'
import { pluginStateDir } from '../src/bridge/state-paths.ts'
import { isolateStateDir } from './state-dir.ts'

function recordEvent(data: unknown, seq = 0): Record<string, unknown> {
  return { type: 'plugin:dsh-ntr/advisor', seq, time: 1, ignorable: true, data }
}

describe('advisor session plugin record', () => {
  it('folds per-axis newest records from the session log', async () => {
    const session = {
      snapshotEvents: () => [
        recordEvent({ enabled: true }, 0),
        recordEvent({ route: { channel: 'native', model: { provider: 'p', model: 'm' } } }, 1),
        recordEvent({ enabled: false }, 2),
        recordEvent({ route: { channel: 'acp', acp: { agentId: 'a1' } } }, 3),
      ],
    }
    expect(await readAdvisorSessionRecord(session)).toEqual({
      enabled: false,
      route: { channel: 'acp', acp: { agentId: 'a1' } },
    })
    expect(await readAdvisorSessionConfig(session)).toEqual({
      enabled: false,
      route: { channel: 'acp', acp: { agentId: 'a1' } },
    })
    expect(await readAdvisorSessionRecord({ snapshotEvents: () => [recordEvent({ enabled: true })] })).toEqual({ enabled: true })
    expect(await readAdvisorSessionRecord({ snapshotEvents: () => [{ type: 'other', ignorable: true, seq: 0, time: 1, data: {} }] })).toBeUndefined()
    expect(await readAdvisorSessionRecord({})).toBeUndefined()
    expect(await readAdvisorSessionRecord(undefined)).toBeUndefined()
  })

  it('folds the session reasoning-effort axis and hides a cleared override', async () => {
    const session = {
      snapshotEvents: () => [
        recordEvent({ reasoningEffort: 'high' }, 0),
        recordEvent({ enabled: true }, 1),
        recordEvent({ route: { channel: 'native' } }, 2),
      ],
    }
    expect(await readAdvisorSessionRecord(session)).toEqual({
      enabled: true,
      route: { channel: 'native' },
      reasoningEffort: 'high',
    })
    const cleared = {
      snapshotEvents: () => [recordEvent({ reasoningEffort: 'high' }, 0), recordEvent({ reasoningEffort: null }, 1)],
    }
    expect(await readAdvisorSessionRecord(cleared)).toBeUndefined()
  })

  it('persists a session reasoning-effort override in the fallback file per axis', async () => {
    const restore = isolateStateDir()
    try {
      const session = { id: 'effort-file', header: {}, snapshotEvents: () => [] }
      expect(await appendAdvisorSessionConfig(session, { reasoningEffort: 'high' })).toBe(true)
      expect(await readAdvisorSessionConfig(session)).toEqual({ reasoningEffort: 'high' })
      expect(await appendAdvisorSessionConfig(session, { enabled: false })).toBe(true)
      expect(await readAdvisorSessionConfig(session)).toEqual({ enabled: false, reasoningEffort: 'high' })
      expect(await appendAdvisorSessionConfig(session, { reasoningEffort: null })).toBe(true)
      expect(await readAdvisorSessionConfig(session)).toEqual({ enabled: false })
    } finally {
      restore()
    }
  })

  it('reads async readEvents logs and ignores malformed data', async () => {
    const session = {
      readEvents: async () => [
        recordEvent({ enabled: true }),
        recordEvent({ enabled: 'yes' }, 1),
        recordEvent({ route: { channel: 'bogus' } }, 2),
        recordEvent({ route: null }, 3),
      ],
    }
    expect(await readAdvisorSessionRecord(session)).toEqual({ enabled: true })
    expect(await readAdvisorSessionConfig(session)).toEqual({ enabled: true })
    expect(await readAdvisorSessionRecord({ readEvents: async () => { throw new Error('io') } })).toBeUndefined()
  })

  it('keeps an explicit null axis as a tombstone without leaking it into config', async () => {
    const session = {
      id: 's1',
      snapshotEvents: () => [recordEvent({ enabled: true, route: { channel: 'acp' } }, 0), recordEvent({ enabled: null }, 1)],
    }
    expect(await readAdvisorSessionRecord(session)).toEqual({ route: { channel: 'acp' } })
    expect(await readAdvisorSessionConfig(session)).toEqual({ route: { channel: 'acp' } })
  })

  it('reports a failed append without throwing and rejects empty/invalid patches', async () => {
    expect(await appendAdvisorSessionRecord(undefined, { enabled: true })).toBe(false)
    expect(await appendAdvisorSessionRecord({}, { enabled: true })).toBe(false)
    expect(await appendAdvisorSessionRecord({}, {})).toBe(false)
    expect(await appendAdvisorSessionRecord({}, { route: { channel: 'bogus' } as never })).toBe(false)
    expect(await appendAdvisorSessionConfig(undefined, { enabled: true })).toBe(false)
  })

  it('falls back to the plugin state file with migration, per-axis tombstones, and fork inheritance', async () => {
    const restore = isolateStateDir()
    try {
      const dir = pluginStateDir()
      mkdirSync(dir, { recursive: true })
      const path = join(dir, 'advisor-sessions.json')
      // Legacy v1 shape: plain boolean/null entries.
      writeFileSync(path, JSON.stringify({ sessions: { legacy: false, tomb: null } }), 'utf-8')
      const legacy = { id: 'legacy', header: {}, snapshotEvents: () => [] }
      expect(await readAdvisorSessionConfig(legacy)).toEqual({ enabled: false })
      expect(await readAdvisorSessionConfig({ id: 'tomb', header: {}, snapshotEvents: () => [] })).toEqual({})

      const session = { id: 'session-1', header: { isSeeded: false }, snapshotEvents: () => [] }
      // Not a host Session class instance: appendPluginRecord rejects it, the
      // file fallback persists the config instead.
      expect(await appendAdvisorSessionConfig(session, { enabled: false })).toBe(true)
      expect(await readAdvisorSessionConfig(session)).toEqual({ enabled: false })
      // Route-only write preserves the switch axis.
      expect(await appendAdvisorSessionConfig(session, {
        route: { channel: 'native', model: { provider: 'p', model: 'm' } },
      })).toBe(true)
      expect(await readAdvisorSessionConfig(session)).toEqual({
        enabled: false,
        route: { channel: 'native', model: { provider: 'p', model: 'm' } },
      })
      expect(JSON.parse(readFileSync(path, 'utf-8')).version).toBe(2)

      // A fork inherits each axis independently when it has no record of its own.
      const child = { id: 'session-2', header: { parentSession: 'session-1' }, snapshotEvents: () => [] }
      expect(await readAdvisorSessionConfig(child)).toEqual({
        enabled: false,
        route: { channel: 'native', model: { provider: 'p', model: 'm' } },
      })
      // Clearing one axis on the fork writes a tombstone; the other still inherits.
      expect(await appendAdvisorSessionConfig(child, { enabled: null })).toBe(true)
      expect(await readAdvisorSessionConfig(child)).toEqual({
        route: { channel: 'native', model: { provider: 'p', model: 'm' } },
      })
      expect(await readAdvisorSessionConfig(session)).toEqual({
        enabled: false,
        route: { channel: 'native', model: { provider: 'p', model: 'm' } },
      })
      // Changing the parent later must not re-inherit the tombstoned axis.
      expect(await appendAdvisorSessionConfig(session, { enabled: true })).toBe(true)
      expect(await readAdvisorSessionConfig(child).then(c => c.enabled)).toBeUndefined()

      // A log record wins over the fallback file; a log tombstone clears a fork axis.
      const logged = {
        id: 'session-1',
        header: {},
        snapshotEvents: () => [recordEvent({ enabled: false }, 0)],
      }
      expect(await readAdvisorSessionConfig(logged)).toEqual({
        enabled: false,
        route: { channel: 'native', model: { provider: 'p', model: 'm' } },
      })
      const cleared = {
        id: 'session-2',
        header: { parentSession: 'session-1' },
        snapshotEvents: () => [recordEvent({ enabled: null }, 2)],
      }
      expect(await readAdvisorSessionConfig(cleared)).toEqual({
        route: { channel: 'native', model: { provider: 'p', model: 'm' } },
      })
      // A session without an id cannot use the file fallback.
      expect(await appendAdvisorSessionConfig({ snapshotEvents: () => [] }, { enabled: true })).toBe(false)
      expect(existsSync(path)).toBe(true)
    } finally {
      restore()
    }
  })
})
