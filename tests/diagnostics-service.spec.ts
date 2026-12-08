/**
 * `DiagnosticsService`: retention on disk, scope filtering and the "never
 * throws on the failure path" rule.
 *
 * The report CONTENT is covered by `tests/impl/diagnostics.spec.ts`; this file
 * is about the directory the host owns — how many files survive, and that a
 * broken directory never turns a failed turn into a crashed one.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DiagnosticsService, sessionFactsOf, type DiagnosticsAgentFacts, type DiagnosticsHost, type DiagnosticsSessionFacts } from '../src/bridge/diagnostics-service.ts'

function agentFacts(overrides: Partial<DiagnosticsAgentFacts> = {}): DiagnosticsAgentFacts {
  return {
    id: 'opencode',
    state: 'ready',
    command: 'opencode',
    args: ['acp'],
    liveSessions: [],
    turnStallMs: 600_000,
    turnStallToolMs: 1_800_000,
    ...overrides,
  }
}

function sessionFacts(overrides: Partial<DiagnosticsSessionFacts> = {}): DiagnosticsSessionFacts {
  return {
    sessionId: 's1',
    agentId: 'opencode',
    acpSessionId: 'acp-1',
    cwd: '/work',
    lifecycle: 'live',
    running: true,
    settling: false,
    activeToolCalls: [],
    ...overrides,
  }
}

function makeHost(dir: string | undefined, overrides: Partial<DiagnosticsHost> = {}): DiagnosticsHost & { notes: string[] } {
  const notes: string[] = []
  return {
    notes,
    agentFacts: () => [agentFacts()],
    sessionFacts: () => [sessionFacts()],
    transcriptOf: () => [],
    stderrTailOf: () => [],
    version: () => '0.6.0',
    tuning: () => ({ turnStallMs: 600_000, turnStallToolMs: 1_800_000, idleTimeoutMs: 1_800_000 }),
    diagnosticsDir: () => dir,
    note: message => { notes.push(message) },
    ...overrides,
  }
}

describe('DiagnosticsService.snapshot', () => {
  it('narrows to one agent when asked, leaving the others out entirely', () => {
    const host = makeHost(undefined, {
      agentFacts: () => [agentFacts({ id: 'opencode' }), agentFacts({ id: 'agy' })],
      sessionFacts: () => [sessionFacts({ sessionId: 'a', agentId: 'opencode' }), sessionFacts({ sessionId: 'b', agentId: 'agy' })],
    })
    const snapshot = new DiagnosticsService(host).snapshot({ agentIds: ['opencode'] })
    expect(snapshot.agents.map(agent => agent.id)).toEqual(['opencode'])
    expect(snapshot.sessions.map(session => session.sessionId)).toEqual(['a'])
  })

  it('carries the silence a stall report is read for', () => {
    const host = makeHost(undefined, { sessionFacts: () => [sessionFacts({ lastAgentActivityAt: Date.now() - 30_000 })] })
    const session = new DiagnosticsService(host).snapshot().sessions[0]!
    expect(session.msSinceAgentActivity).toBeGreaterThanOrEqual(29_000)
  })

  it('takes stderr from the process serving the failing session', () => {
    // One agent, two processes (isolated scopes). The report is about `b`, so it
    // must not carry `a`'s stderr — that is another conversation's evidence.
    const seen: Array<[string, string | undefined]> = []
    const host = makeHost(undefined, {
      sessionFacts: () => [
        sessionFacts({ sessionId: 'a', agentId: 'opencode' }),
        sessionFacts({ sessionId: 'b', agentId: 'opencode', running: true }),
      ],
      stderrTailOf: (agentId, sessionId) => {
        seen.push([agentId, sessionId])
        return [`STDERR-FROM-${sessionId ?? 'none'}`]
      },
    })
    const snapshot = new DiagnosticsService(host).snapshot({ agentIds: ['opencode'], sessionIds: ['b'] })
    expect(snapshot.agents[0]!.stderrTail).toEqual(['STDERR-FROM-b'])
    expect(seen.every(([, sessionId]) => sessionId === 'b')).toBe(true)
  })

  it('never lets the session cap push the failing session out', () => {
    // DIAGNOSTICS_MAX_SESSIONS is 12; the failing session is the 13th by
    // iteration order, and every session is running (so the "busiest first"
    // sort cannot help). It must still be in the report — a report about s12
    // that omits s12 is worse than useless.
    const many = Array.from({ length: 13 }, (_unused, index) =>
      sessionFacts({ sessionId: `s${String(index)}`, agentId: 'opencode', running: true }))
    const host = makeHost(undefined, { sessionFacts: () => many })
    const snapshot = new DiagnosticsService(host).snapshot({ agentIds: ['opencode'], sessionIds: ['s12'] })
    expect(snapshot.sessions.map(session => session.sessionId)).toContain('s12')
  })

  it('narrows an automatic failure report to the failing agent only', () => {
    // Other agents' command lines and cwds have no business in a file the user
    // pastes in public.
    const temporary = mkdtempSync(join(tmpdir(), 'dsh-ntr-diag-scope-'))
    try {
      const host = makeHost(temporary, {
        agentFacts: () => [agentFacts({ id: 'opencode' }), agentFacts({ id: 'agy', command: 'agy-agent' })],
        sessionFacts: () => [sessionFacts({ sessionId: 'a', agentId: 'opencode' }), sessionFacts({ sessionId: 'b', agentId: 'agy' })],
      })
      const service = new DiagnosticsService(host)
      const name = service.recordFailure({ kind: 'inactivity_timeout', agentId: 'opencode', sessionIds: ['a'], message: 'stalled' })
      expect(name).toBeDefined()
      const text = service.read(temporary, name!)!
      expect(text).toContain('opencode')
      expect(text).not.toContain('agy-agent')
      expect(text).not.toContain('### session b')
    } finally {
      rmSync(temporary, { recursive: true, force: true })
    }
  })

  it('records a collection failure as a note and keeps going', () => {
    const host = makeHost(undefined, {
      transcriptOf: () => { throw new Error('transcript exploded') },
    })
    const snapshot = new DiagnosticsService(host).snapshot()
    expect(snapshot.notes.join(' ')).toContain('transcript exploded')
    // The rest of the report is still there: one unreadable transcript must not
    // cost the user the whole diagnostic.
    expect(snapshot.sessions).toHaveLength(1)
    expect(snapshot.sessions[0]!.recentFrames).toEqual([])
  })

  // A busy session is what a report is usually about.
  it('orders running sessions first', () => {
    const host = makeHost(undefined, {
      sessionFacts: () => [
        sessionFacts({ sessionId: 'idle', running: false }),
        sessionFacts({ sessionId: 'busy', running: true }),
      ],
    })
    expect(new DiagnosticsService(host).snapshot().sessions[0]!.sessionId).toBe('busy')
  })
})

describe('retained reports', () => {
  let dir: string

  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-diag-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it('writes a report for a stall and can read it back', () => {
    const service = new DiagnosticsService(makeHost(dir))
    const name = service.recordFailure({ kind: 'inactivity_timeout', agentId: 'opencode', sessionIds: ['s1'], message: 'stalled', code: 'INACTIVITY_TIMEOUT' })
    expect(name).toBeDefined()
    expect(existsSync(join(dir, name!))).toBe(true)

    const text = service.read(dir, name!)
    expect(text).toContain('inactivity_timeout')
    expect(text).toContain('stalled')
  })

  it('lists newest first with the kind and agent recovered from the name', () => {
    const service = new DiagnosticsService(makeHost(dir))
    service.recordFailure({ kind: 'inactivity_timeout', agentId: 'opencode', message: 'first' })
    const second = service.recordFailure({ kind: 'inactivity_timeout', agentId: 'agy', message: 'second' })

    const { reports } = service.list(dir)
    expect(reports).toHaveLength(2)
    expect(reports[0]!.name).toBe(second)
    expect(reports[0]!.agentId).toBe('agy')
    expect(reports[1]!.kind).toBe('inactivity_timeout')
  })

  it('caps the directory instead of growing without limit', () => {
    const service = new DiagnosticsService(makeHost(dir))
    for (let index = 0; index < 26; index += 1) {
      service.recordFailure({ kind: 'inactivity_timeout', agentId: 'opencode', message: `failure-${String(index)}` })
    }
    // The cap is the budget; the retained count cannot exceed it.
    expect(readdirSync(dir).length).toBeLessThanOrEqual(20)
    // The NEWEST survive: the old ones are the ones nobody will ask about.
    expect(service.list(dir).reports[0]!.name).toBe(
      readdirSync(dir).sort().at(-1),
    )
  })

  it('never overwrites a report when two failures share a millisecond', () => {
    // Freeze the clock so BOTH reports really do get the same timestamp: with
    // real time the two writes can straddle a millisecond, and the test would
    // silently stop covering the disambiguation suffix it was written for.
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-08T03:50:11.123Z'))
    try {
      const service = new DiagnosticsService(makeHost(dir))
      const first = service.recordFailure({ kind: 'inactivity_timeout', agentId: 'opencode', sessionIds: ['s1'], message: 'first' })
      const second = service.recordFailure({ kind: 'inactivity_timeout', agentId: 'opencode', sessionIds: ['s2'], message: 'second' })
      expect(first).toBeDefined()
      expect(second).toBeDefined()
      expect(second).not.toBe(first)
      // Both files exist with their own content: losing one would lose the
      // evidence of whichever session the user was actually asking about.
      expect(readdirSync(dir).filter(name => name.endsWith('.txt'))).toHaveLength(2)
      expect(service.read(dir, first!)).toBeDefined()
      expect(service.read(dir, second!)).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the agent id readable after a suffix is added', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-08T03:50:11.123Z'))
    try {
      const service = new DiagnosticsService(makeHost(dir))
      service.recordFailure({ kind: 'inactivity_timeout', agentId: 'stall-diag', sessionIds: ['s1'], message: 'a' })
      service.recordFailure({ kind: 'inactivity_timeout', agentId: 'stall-diag', sessionIds: ['s2'], message: 'b' })
      // A hyphen inside the agent id must not be mistaken for the suffix.
      for (const report of service.list(dir).reports) expect(report.agentId).toBe('stall-diag')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps an agent id that itself ends in a digit group intact', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-08T03:50:11.500Z'))
    try {
      const service = new DiagnosticsService(makeHost(dir))
      service.recordFailure({ kind: 'inactivity_timeout', agentId: 'codebuddy-2', sessionIds: ['s1'], message: 'a' })
      expect(service.list(dir).reports[0]!.agentId).toBe('codebuddy-2')
      // A real collision on that same id must still be distinguishable.
      service.recordFailure({ kind: 'inactivity_timeout', agentId: 'codebuddy-2', sessionIds: ['s2'], message: 'b' })
      const ids = service.list(dir).reports.map(report => report.agentId)
      expect(ids).toEqual(['codebuddy-2', 'codebuddy-2'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens a report whose name contains a double dot', () => {
    // `AGENT_ID_PATTERN` allows an id like `a..b`, so refusing any name with
    // `..` in it would list that agent's report and then refuse to open it.
    const service = new DiagnosticsService(makeHost(dir))
    const name = service.recordFailure({ kind: 'inactivity_timeout', agentId: 'a..b', sessionIds: ['s1'], message: 'dotdot' })
    expect(name).toBeDefined()
    expect(service.read(dir, name!)).toContain('dotdot')
  })

  it('answers an unreadable directory with an empty list instead of throwing', () => {
    // A FILE where the directory should be: `readdirSync` would throw ENotDir.
    const service = new DiagnosticsService(makeHost(join(dir, 'not-a-dir')))
    writeFileSync(join(dir, 'not-a-dir'), 'occupied', 'utf-8')
    expect(() => service.list(join(dir, 'not-a-dir'))).not.toThrow()
    expect(service.list(join(dir, 'not-a-dir')).reports).toEqual([])
  })

  it('refuses a path-traversal file name', () => {
    const service = new DiagnosticsService(makeHost(dir))
    expect(service.read(dir, '../agents.json')).toBeUndefined()
    expect(service.read(dir, 'nested/report.txt')).toBeUndefined()
  })

  it('never throws when the directory cannot be written, and says so', () => {
    // A FILE where the directory should be: mkdir fails on every platform.
    const filePath = join(dir, 'blocked')
    writeFileSync(filePath, 'x')
    const host = makeHost(filePath)
    expect(() => new DiagnosticsService(host).recordFailure({ kind: 'inactivity_timeout', agentId: 'a', message: 'm' })).not.toThrow()
    expect(host.notes.join(' ')).toContain('could not write')
  })

  it('answers nothing when retention is disabled', () => {
    const service = new DiagnosticsService(makeHost(undefined))
    expect(service.recordFailure({ kind: 'inactivity_timeout', agentId: 'a', message: 'm' })).toBeUndefined()
    expect(service.list('/nonexistent').reports).toEqual([])
  })
})

describe('sessionFactsOf', () => {
  it('translates the record\'s `parked` into the protocol\'s `released`', () => {
    const facts = sessionFactsOf({
      sessionId: 's1',
      agentId: 'a',
      acpSessionId: 'acp',
      cwd: '/work',
      running: false,
      lastAgentActivityAt: 0,
      activeToolCalls: new Set<string>(),
      turnSeq: 3,
      lifecycle: 'parked',
      transcript: { since: () => [] },
    })
    expect(facts.lifecycle).toBe('released')
  })

  it('reports the open tool calls a long-tool stall is explained by', () => {
    const facts = sessionFactsOf({
      sessionId: 's1',
      agentId: 'a',
      acpSessionId: 'acp',
      cwd: '/work',
      running: true,
      lastAgentActivityAt: 0,
      activeToolCalls: new Set(['call-1', 'call-2']),
      turnSeq: 1,
      transcript: { since: () => [] },
    })
    expect(facts.activeToolCalls).toEqual(['call-1', 'call-2'])
  })
})
