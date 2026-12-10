import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import type { LiveSession } from '../src/bridge/live-session.ts'
import {
  openCodeDbPath,
  readOpenCodeParentBaseline,
  readOpenCodeParentUpdates,
} from '../src/bridge/opencode-db.ts'
import { OpenCodeLateOutputService } from '../src/bridge/opencode-late-output.ts'
import { createDrainLedger } from '../src/bridge/drain-record.ts'
import { DEFAULT_BRIDGE_TUNING } from '../src/bridge/tuning.ts'
import { clearAmbientState, hasPendingBackgroundWork } from '../src/bridge/turn-stream.ts'
import type { BridgeTuning } from '../src/bridge/types.ts'
import { Transcript } from '../src/impl.ts'
import type { AcpAgentDef } from '../src/protocol.ts'

async function until(condition: () => boolean, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition never became true')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    try { await cleanup() } catch {}
  }
})

function makeParentDb(): { dir: string; xdg: string; dbPath: string; db: DatabaseSync } {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-oc-parent-'))
  const xdg = join(dir, 'xdg')
  const ocDir = join(xdg, 'opencode')
  mkdirSync(ocDir, { recursive: true })
  const dbPath = join(ocDir, 'opencode.db')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY,
      parent_id TEXT,
      title TEXT,
      agent TEXT,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL,
      time_idle INTEGER,
      idle_outcome TEXT,
      time_busy INTEGER
    );
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL,
      data TEXT NOT NULL
    );
    CREATE TABLE session_part (
      message_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      type TEXT NOT NULL,
      call_id TEXT,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL,
      data TEXT NOT NULL
    );
  `)
  cleanups.push(() => {
    try { db.close() } catch {}
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, xdg, dbPath, db }
}

function makeLiveSession(overrides: Partial<LiveSession> = {}): LiveSession {
  return {
    sessionId: 'local-oc-1',
    agentId: 'opencode',
    acpSessionId: 'ses_oc_parent_1',
    dshSessionId: 'chat-oc-1',
    cwd: tmpdir(),
    running: false,
    lifecycle: 'live',
    closed: false,
    released: false,
    transcript: new Transcript(),
    configOptions: [],
    turnSeq: 0,
    createdAt: Date.now(),
    drains: createDrainLedger(),
    backgroundDispatches: new Map(),
    subagentFacts: new Map(),
    ...overrides,
  } as LiveSession
}

function openCodeAgentDef(xdgDir?: string): AcpAgentDef {
  return {
    id: 'opencode',
    title: 'OpenCode',
    command: process.platform === 'win32' ? 'opencode.cmd' : 'opencode',
    args: ['acp'],
    env: xdgDir === undefined ? {} : { XDG_DATA_HOME: xdgDir },
    cwd: tmpdir(),
    allowedCwdRoots: [tmpdir()],
  }
}

describe('opencode parent DB reader', () => {
  it('fails open on missing files, missing sessions, and legacy tables without type/seq columns', () => {
    expect(readOpenCodeParentBaseline(join(tmpdir(), 'nonexistent-oc-db.sqlite'), 'ses_1')).toBeUndefined()
    expect(readOpenCodeParentUpdates(join(tmpdir(), 'nonexistent-oc-db.sqlite'), 'ses_1', 0)).toBeUndefined()

    const { dbPath, db } = makeParentDb()
    expect(readOpenCodeParentBaseline(dbPath, 'ses_missing')).toBeUndefined()
    expect(readOpenCodeParentUpdates(dbPath, 'ses_missing', 0)).toBeUndefined()

    // Legacy test DB missing `type`/`seq` on `session_message` fails open gracefully.
    const legacyDir = mkdtempSync(join(tmpdir(), 'dsh-ntr-oc-legacy-'))
    const legacyDbPath = join(legacyDir, 'opencode.db')
    const legacyDb = new DatabaseSync(legacyDbPath)
    legacyDb.exec(`
      CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, agent TEXT, time_created INTEGER, time_updated INTEGER, time_idle INTEGER, idle_outcome TEXT, time_busy INTEGER);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
      CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    `)
    legacyDb.prepare('INSERT INTO session_v2 (id, time_created, time_updated) VALUES (?, 1, 1)').run('ses_1')
    cleanups.push(() => {
      try { legacyDb.close() } catch {}
      rmSync(legacyDir, { recursive: true, force: true })
    })
    expect(readOpenCodeParentBaseline(legacyDbPath, 'ses_1')).toBeUndefined()
    expect(readOpenCodeParentUpdates(legacyDbPath, 'ses_1', 0)).toBeUndefined()
    expect(db).toBeDefined()
  })

  it('reads baseline, shell completions, ordered multi-cycles, errors, aborted markers, and busy flags', () => {
    const { dbPath, db } = makeParentDb()
    const t0 = 1_700_000_000_000
    db.prepare(
      'INSERT INTO session_v2 (id, parent_id, title, agent, time_created, time_updated, time_idle, idle_outcome, time_busy) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)',
    ).run('ses_p1', 'Parent', 'build', t0, t0 + 100, t0 + 100, 'succeeded', t0 + 50)

    const insMsg = db.prepare(
      'INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    const insPart = db.prepare(
      'INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )

    // Turn 1 messages (seq 1..3), plus completed shell markers from metadata & synthetic text.
    insMsg.run('m1', 'ses_p1', 'user', 1, t0, t0, JSON.stringify({ role: 'user' }))
    insMsg.run('m2', 'ses_p1', 'synthetic', 2, t0 + 10, t0 + 10, JSON.stringify({ metadata: { source: 'shell', shellID: 'sh_meta_0' } }))
    insPart.run('m2', 'ses_p1', 0, 'text', null, t0 + 10, t0 + 10, JSON.stringify({
      text: '<background-result kind="shell">Command completed (shell ID: sh_tag_0)</background-result>',
    }))
    insMsg.run('m3', 'ses_p1', 'idle', 3, t0 + 100, t0 + 100, JSON.stringify({ outcome: 'succeeded' }))

    const baseline = readOpenCodeParentBaseline(dbPath, 'ses_p1')!
    expect(baseline.baselineSeq).toBe(3)
    expect(baseline.partCount).toBe(1)
    expect(baseline.completedShellIds).toContain('sh_meta_0')
    expect(baseline.completedShellIds).toContain('sh_tag_0')

    // Wakeup cycle #1 (seq 4..6): shell result + assistant reply + idle(succeeded)
    insMsg.run('m4', 'ses_p1', 'synthetic', 4, t0 + 200, t0 + 200, JSON.stringify({ metadata: { source: 'shell', shellID: 'sh_meta_1' } }))
    insMsg.run('m5', 'ses_p1', 'assistant', 5, t0 + 210, t0 + 220, JSON.stringify({ role: 'assistant' }))
    insPart.run('m5', 'ses_p1', 0, 'text', null, t0 + 220, t0 + 220, JSON.stringify({ text: 'Tests passed cleanly.' }))
    insMsg.run('m6', 'ses_p1', 'idle', 6, t0 + 230, t0 + 230, JSON.stringify({ outcome: 'succeeded' }))

    // Wakeup cycle #2 (seq 7..10): aborted non-error + tool + assistant error + idle(failed)
    insMsg.run('m7', 'ses_p1', 'aborted', 7, t0 + 300, t0 + 300, JSON.stringify({ reason: 'interrupted' }))
    insMsg.run('m8', 'ses_p1', 'assistant', 8, t0 + 310, t0 + 320, JSON.stringify({
      error: { name: 'APIError', data: { message: 'Provider overloaded' } },
    }))
    insPart.run('m8', 'ses_p1', 0, 'tool', 'call_t1', t0 + 315, t0 + 316, JSON.stringify({ tool: 'bash', state: { status: 'completed' } }))
    insMsg.run('m9', 'ses_p1', 'idle', 9, t0 + 330, t0 + 330, JSON.stringify({ outcome: 'failed' }))

    db.prepare('UPDATE session_v2 SET time_updated = ?, time_busy = ?, time_idle = ? WHERE id = ?')
      .run(t0 + 400, t0 + 400, t0 + 330, 'ses_p1')

    const u1 = readOpenCodeParentUpdates(dbPath, 'ses_p1', baseline.baselineSeq)!
    expect(u1.isBusy).toBe(true)
    expect(u1.completedShellIds).toContain('sh_meta_1')
    expect(u1.hasMoreAfterCycle).toBe(true)
    expect(u1.completedCycle?.endSeq).toBe(6)
    expect(u1.completedCycle?.text).toBe('Tests passed cleanly.')
    expect(u1.completedCycle?.outcome).toBe('succeeded')

    const u2 = readOpenCodeParentUpdates(dbPath, 'ses_p1', u1.completedCycle!.endSeq)!
    expect(u2.hasMoreAfterCycle).toBe(false)
    expect(u2.completedCycle?.endSeq).toBe(9)
    expect(u2.completedCycle?.text).toBe('')
    expect(u2.completedCycle?.toolCount).toBe(1)
    expect(u2.completedCycle?.outcome).toBe('failed')
    expect(u2.completedCycle?.error).toContain('Provider overloaded')
  })

  it('ignores assistant abort errors on type=aborted rows and exposes fallbackCandidate when no idle row yet', () => {
    const { dbPath, db } = makeParentDb()
    const t0 = 1_700_000_000_000
    db.prepare(
      'INSERT INTO session_v2 (id, parent_id, title, agent, time_created, time_updated, time_idle, idle_outcome, time_busy) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)',
    ).run('ses_p2', 'Parent', 'build', t0, t0 + 100, t0 + 100, 'succeeded', t0 + 50)
    db.prepare(
      'INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('m1', 'ses_p2', 'idle', 1, t0, t0, JSON.stringify({ outcome: 'succeeded' }))

    const baseline = readOpenCodeParentBaseline(dbPath, 'ses_p2')!

    // Insert assistant output without closing idle marker yet.
    db.prepare(
      'INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('m2', 'ses_p2', 'aborted', 2, t0 + 20, t0 + 20, JSON.stringify({ error: { message: 'aborted by user' } }))
    db.prepare(
      'INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('m3', 'ses_p2', 'assistant', 3, t0 + 30, t0 + 30, JSON.stringify({ role: 'assistant' }))
    db.prepare(
      'INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run('m3', 'ses_p2', 0, 'text', null, t0 + 30, t0 + 30, JSON.stringify({ text: 'Fallback answer' }))

    const updates = readOpenCodeParentUpdates(dbPath, 'ses_p2', baseline.baselineSeq)!
    expect(updates.completedCycle).toBeUndefined()
    expect(updates.fallbackCandidate?.text).toBe('Fallback answer')
    expect(updates.fallbackCandidate?.error).toBeUndefined()
  })

  it('anchors baseline to the earliest idle row after lastUserSeq so fast wakeups before arm() are never skipped', () => {
    const { dbPath, db } = makeParentDb()
    const t0 = 1_700_000_000_000
    db.prepare(
      'INSERT INTO session_v2 (id, parent_id, title, agent, time_created, time_updated, time_idle, idle_outcome, time_busy) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)',
    ).run('ses_fast_race', 'Parent', 'build', t0, t0 + 100, t0 + 100, 'succeeded', t0 + 90)
    const insMsg = db.prepare(
      'INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    const insPart = db.prepare(
      'INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    insMsg.run('m1', 'ses_fast_race', 'user', 1, t0, t0, '{}')
    insMsg.run('m2', 'ses_fast_race', 'assistant', 2, t0 + 10, t0 + 10, '{}')
    insPart.run('m2', 'ses_fast_race', 0, 'text', null, t0 + 10, t0 + 10, JSON.stringify({ text: 'Turn 1 answer' }))
    insMsg.run('m3', 'ses_fast_race', 'idle', 3, t0 + 20, t0 + 20, JSON.stringify({ outcome: 'succeeded' }))
    // Fast wakeup completes BEFORE armLateOutputWatch runs readOpenCodeParentBaseline.
    insMsg.run('m4', 'ses_fast_race', 'assistant', 4, t0 + 40, t0 + 40, '{}')
    insPart.run('m4', 'ses_fast_race', 0, 'text', null, t0 + 40, t0 + 40, JSON.stringify({ text: 'Fast post-turn wake' }))
    insMsg.run('m5', 'ses_fast_race', 'idle', 5, t0 + 50, t0 + 50, JSON.stringify({ outcome: 'succeeded' }))

    const baseline = readOpenCodeParentBaseline(dbPath, 'ses_fast_race')!
    expect(baseline.baselineSeq).toBe(3)
    const next = readOpenCodeParentUpdates(dbPath, 'ses_fast_race', baseline.baselineSeq)!
    expect(next.completedCycle?.text).toBe('Fast post-turn wake')
  })
})

describe('OpenCodeLateOutputService', () => {
  function setupService(overrides: Partial<BridgeTuning> = {}) {
    const { xdg, dbPath, db } = makeParentDb()
    const t0 = Date.now()
    db.prepare(
      'INSERT INTO session_v2 (id, parent_id, title, agent, time_created, time_updated, time_idle, idle_outcome, time_busy) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)',
    ).run('ses_oc_parent_1', 'Root', 'build', t0, t0, t0, 'succeeded', t0)
    db.prepare(
      'INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('m_init', 'ses_oc_parent_1', 'idle', 1, t0, t0, JSON.stringify({ outcome: 'succeeded' }))

    const def = openCodeAgentDef(xdg)
    const deliveries: Array<{ text: string; failure: boolean }> = []
    let busy = false
    const tuning: Required<BridgeTuning> = {
      ...DEFAULT_BRIDGE_TUNING,
      agyLateOutput: true,
      agyLateOutputPollMs: 20,
      agyLateOutputQuietMs: 45,
      agyLateOutputMaxMs: 5_000,
      agyLateOutputCeilingMs: 0,
      ...overrides,
    }
    const service = new OpenCodeLateOutputService({
      dbPath: agentDef => openCodeDbPath(agentDef),
      tuning: () => tuning,
      host: {
        defOf: id => (id === def.id ? def : undefined),
        isBusy: () => busy,
        deliver: (_session, text, failure = false) => {
          deliveries.push({ text, failure })
          return true
        },
      },
    })
    const session = makeLiveSession({ agentId: def.id, acpSessionId: 'ses_oc_parent_1' })
    cleanups.push(() => { service.disarm(session) })
    return {
      db,
      dbPath,
      def,
      session,
      service,
      deliveries,
      setBusy: (value: boolean) => { busy = value },
    }
  }

  it('delivers multiple sequential post-turn wakeups without disarming and pins backgroundBusyAt', async () => {
    const h = setupService()
    h.session.backgroundShells = new Map([['sh_1', Date.now()], ['sh_2', Date.now()]])
    h.service.arm(h.session, Date.now())
    expect(h.service.armedCount).toBe(1)
    expect(h.service.isWatching(h.session)).toBe(true)

    const insMsg = h.db.prepare(
      'INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    const insPart = h.db.prepare(
      'INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    const now = Date.now()

    // While agent wakeup turn is running (`time_busy > time_idle`), backgroundBusyAt pins idle release.
    h.db.prepare('UPDATE session_v2 SET time_updated = ?, time_busy = ?, time_idle = ? WHERE id = ?')
      .run(now + 10, now + 10, now, 'ses_oc_parent_1')
    await until(() => h.session.backgroundBusyAt !== undefined)
    expect(hasPendingBackgroundWork(h.session, 1_000, 1_000, 2_000)).toBe(true)

    // Wakeup #1: background shell sh_1 completes and produces assistant prose + idle row.
    insMsg.run('m2', 'ses_oc_parent_1', 'synthetic', 2, now + 20, now + 20, JSON.stringify({ metadata: { source: 'shell', shellID: 'sh_1' } }))
    insMsg.run('m3', 'ses_oc_parent_1', 'assistant', 3, now + 25, now + 25, JSON.stringify({ role: 'assistant' }))
    insPart.run('m3', 'ses_oc_parent_1', 0, 'text', null, now + 25, now + 25, JSON.stringify({ text: 'Shell npm test failed cleanly.' }))
    insMsg.run('m4', 'ses_oc_parent_1', 'idle', 4, now + 30, now + 30, JSON.stringify({ outcome: 'succeeded' }))
    h.db.prepare('UPDATE session_v2 SET time_updated = ?, time_idle = ?, idle_outcome = ? WHERE id = ?')
      .run(now + 30, now + 30, 'succeeded', 'ses_oc_parent_1')

    await until(() => h.deliveries.length === 1)
    expect(h.deliveries[0]).toEqual({ text: 'Shell npm test failed cleanly.', failure: false })
    expect(h.session.backgroundShells?.has('sh_1')).toBe(false)
    expect(h.session.backgroundShells?.has('sh_2')).toBe(true)
    expect(h.service.armedCount).toBe(1)

    // Wakeup #2: child subagent wakes parent, runs a tool call, and commits. Watch must STILL be armed.
    insMsg.run('m5', 'ses_oc_parent_1', 'synthetic', 5, now + 60, now + 60, JSON.stringify({
      text: '<background-result kind="shell">Done (shell ID: sh_2)</background-result>',
    }))
    insMsg.run('m6', 'ses_oc_parent_1', 'assistant', 6, now + 65, now + 70, JSON.stringify({ role: 'assistant' }))
    insPart.run('m6', 'ses_oc_parent_1', 0, 'tool', 'call_git', now + 66, now + 68, JSON.stringify({ tool: 'bash', state: { status: 'completed' } }))
    insPart.run('m6', 'ses_oc_parent_1', 1, 'text', null, now + 70, now + 70, JSON.stringify({ text: 'Subagent fixed test and committed 6680f6e.' }))
    insMsg.run('m7', 'ses_oc_parent_1', 'idle', 7, now + 75, now + 75, JSON.stringify({ outcome: 'succeeded' }))
    h.db.prepare('UPDATE session_v2 SET time_updated = ?, time_idle = ? WHERE id = ?')
      .run(now + 75, now + 75, 'ses_oc_parent_1')

    await until(() => h.deliveries.length === 2)
    expect(h.deliveries[1]).toEqual({ text: 'Subagent fixed test and committed 6680f6e.', failure: false })
    expect(h.session.backgroundShells?.size).toBe(0)
    expect(h.session.backgroundBusyAt).toBeUndefined()
    expect(h.service.armedCount).toBe(1)
  })

  it('delivers failed wakeup error, skips /acp user cycles, dedupes own turn echo, summarizes tool-only wake, and uses quiet fallback', async () => {
    const h = setupService({ agyLateOutputQuietMs: 40 })
    h.session.lastTurnAnswerText = 'Already   shown   in   turn'
    h.service.arm(h.session, Date.now())

    const insMsg = h.db.prepare(
      'INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    const insPart = h.db.prepare(
      'INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    const now = Date.now()

    // 1. Cycle matching session.lastTurnAnswerText (not yet deliveredAny) is suppressed cleanly.
    insMsg.run('m2', 'ses_oc_parent_1', 'assistant', 2, now + 5, now + 5, JSON.stringify({ role: 'assistant' }))
    insPart.run('m2', 'ses_oc_parent_1', 0, 'text', null, now + 5, now + 5, JSON.stringify({ text: 'Already shown in turn' }))
    insMsg.run('m3', 'ses_oc_parent_1', 'idle', 3, now + 6, now + 6, JSON.stringify({ outcome: 'succeeded' }))

    // 2. Cycle with type='user' (/acp prompt) is skipped even though it produced assistant text.
    insMsg.run('m4', 'ses_oc_parent_1', 'user', 4, now + 10, now + 10, JSON.stringify({ role: 'user' }))
    insMsg.run('m5', 'ses_oc_parent_1', 'assistant', 5, now + 11, now + 11, JSON.stringify({ role: 'assistant' }))
    insPart.run('m5', 'ses_oc_parent_1', 0, 'text', null, now + 11, now + 11, JSON.stringify({ text: 'Response to /acp user prompt' }))
    insMsg.run('m6', 'ses_oc_parent_1', 'idle', 6, now + 12, now + 12, JSON.stringify({ outcome: 'succeeded' }))

    // 3. Tool-only succeeded wakeup produces a non-empty summary.
    insMsg.run('m7', 'ses_oc_parent_1', 'assistant', 7, now + 20, now + 20, JSON.stringify({ role: 'assistant' }))
    insPart.run('m7', 'ses_oc_parent_1', 0, 'tool', 'c_1', now + 20, now + 20, JSON.stringify({ tool: 'bash', state: { status: 'completed' } }))
    insPart.run('m7', 'ses_oc_parent_1', 1, 'tool', 'c_2', now + 21, now + 21, JSON.stringify({ tool: 'read', state: { status: 'completed' } }))
    insMsg.run('m8', 'ses_oc_parent_1', 'idle', 8, now + 22, now + 22, JSON.stringify({ outcome: 'succeeded' }))

    // 4. Failed wakeup with no text surfaces failure = true.
    insMsg.run('m9', 'ses_oc_parent_1', 'assistant', 9, now + 30, now + 30, JSON.stringify({ error: { message: 'Model rate limit' } }))
    insMsg.run('m10', 'ses_oc_parent_1', 'idle', 10, now + 31, now + 31, JSON.stringify({ outcome: 'failed' }))

    await until(() => h.deliveries.length === 2)
    expect(h.deliveries[0]).toEqual({
      text: 'Background task completed (executed 2 tool call(s); details in the ACP transcript view).',
      failure: false,
    })
    expect(h.deliveries[1]).toEqual({ text: 'Model rate limit', failure: true })

    // 5. Output without an `idle` row settles after `agyLateOutputQuietMs` once `finish: 'stop'` / `time_idle` land.
    insMsg.run('m11', 'ses_oc_parent_1', 'assistant', 11, now + 40, now + 40, JSON.stringify({ role: 'assistant', finish: 'stop' }))
    insPart.run('m11', 'ses_oc_parent_1', 0, 'text', null, now + 40, now + 40, JSON.stringify({ text: 'Quiet fallback output' }))
    h.db.prepare('UPDATE session_v2 SET time_updated = ?, time_idle = ?, idle_outcome = ? WHERE id = ?')
      .run(now + 40, now + 40, 'succeeded', 'ses_oc_parent_1')
    await until(() => h.deliveries.length === 3)
    expect(h.deliveries[2]).toEqual({ text: 'Quiet fallback output', failure: false })

    // 6. Disarms immediately once the session becomes busy.
    h.setBusy(true)
    await until(() => h.service.armedCount === 0)
  })

  it('does not starve quietTimer when pollMs < quietMs, and suppresses duplicate bare idle(failed) trailer after fallback delivery', async () => {
    const h = setupService({ agyLateOutputPollMs: 15, agyLateOutputQuietMs: 65, agyLateOutputMaxMs: 5_000 })
    h.service.arm(h.session, Date.now())
    const insMsg = h.db.prepare(
      'INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    const now = Date.now()
    insMsg.run('m_err', 'ses_oc_parent_1', 'assistant', 2, now + 5, now + 5, JSON.stringify({ error: { message: 'Upstream 503' } }))
    h.db.prepare('UPDATE session_v2 SET time_updated = ?, time_idle = ?, idle_outcome = ? WHERE id = ?')
      .run(now + 5, now + 5, 'failed', 'ses_oc_parent_1')

    // Multiple unchanged polls (15ms) happen inside the 65ms quiet window; delivery still fires promptly (~65ms, nowhere near 5_000ms).
    await until(() => h.deliveries.length === 1, 500)
    expect(h.deliveries[0]).toEqual({ text: 'Upstream 503', failure: true })

    // If OpenCode inserts a trailing bare `type='idle'` row afterwards with no new content, no duplicate failure is emitted.
    insMsg.run('m_err_idle', 'ses_oc_parent_1', 'idle', 3, now + 100, now + 100, JSON.stringify({ outcome: 'failed' }))
    await new Promise(resolve => setTimeout(resolve, 90))
    expect(h.deliveries).toHaveLength(1)
  })

  it('settles on agyLateOutputMaxMs and agyLateOutputCeilingMs, clears busy state on stopLateWatch/clearAmbientState, and drains >10 backlogged cycles', async () => {
    // 1. agyLateOutputCeilingMs settles even while fallbackCandidate keeps quietMs longer than ceiling, and disarms cleanly.
    const hCeil = setupService({ agyLateOutputPollMs: 25, agyLateOutputQuietMs: 5_000, agyLateOutputCeilingMs: 120, agyLateOutputMaxMs: 5_000 })
    const insCeilMsg = hCeil.db.prepare(
      'INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    const insCeilPart = hCeil.db.prepare(
      'INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    hCeil.service.arm(hCeil.session, Date.now())
    const t0 = Date.now()
    insCeilMsg.run('mc1', 'ses_oc_parent_1', 'assistant', 2, t0, t0, JSON.stringify({ finish: 'stop' }))
    insCeilPart.run('mc1', 'ses_oc_parent_1', 0, 'text', null, t0, t0, JSON.stringify({ text: 'Delivered at ceiling' }))
    await until(() => hCeil.service.armedCount === 0, 2_000)
    expect(hCeil.deliveries).toEqual([{ text: 'Delivered at ceiling', failure: false }])

    // 2. agyLateOutputMaxMs disarms idle watch when no activity arrives.
    const hMax = setupService({ agyLateOutputPollMs: 20, agyLateOutputQuietMs: 30, agyLateOutputMaxMs: 100, agyLateOutputCeilingMs: 0 })
    hMax.service.arm(hMax.session, Date.now())
    expect(hMax.service.armedCount).toBe(1)
    await until(() => hMax.service.armedCount === 0, 2_000)

    // 3. Multi-tick draining across > MAX_CYCLES_PER_TICK (12 cycles) plus clearAmbientState teardown.
    const hMany = setupService({ agyLateOutputPollMs: 15, agyLateOutputQuietMs: 40, agyLateOutputMaxMs: 5_000 })
    hMany.service.arm(hMany.session, Date.now())
    const insMsg = hMany.db.prepare(
      'INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    const insPart = hMany.db.prepare(
      'INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    const t1 = Date.now()
    hMany.db.prepare('UPDATE session_v2 SET time_updated = ?, time_busy = ?, time_idle = ? WHERE id = ?')
      .run(t1 + 1, t1 + 1, t1, 'ses_oc_parent_1')
    for (let i = 1; i <= 12; i += 1) {
      const seqA = i * 2
      const seqI = seqA + 1
      insMsg.run(`bm_a_${i}`, 'ses_oc_parent_1', 'assistant', seqA, t1 + seqA, t1 + seqA, '{}')
      insPart.run(`bm_a_${i}`, 'ses_oc_parent_1', 0, 'text', null, t1 + seqA, t1 + seqA, JSON.stringify({ text: `Cycle ${i}` }))
      insMsg.run(`bm_i_${i}`, 'ses_oc_parent_1', 'idle', seqI, t1 + seqI, t1 + seqI, JSON.stringify({ outcome: 'succeeded' }))
    }
    await until(() => hMany.deliveries.length === 12, 3_000)
    expect(hMany.deliveries[11]?.text).toBe('Cycle 12')
    expect(hMany.session.backgroundBusyAt).toBeDefined()

    clearAmbientState(hMany.session)
    expect(hMany.service.armedCount).toBe(0)
    expect(hMany.session.backgroundBusyAt).toBeUndefined()
  })
})
