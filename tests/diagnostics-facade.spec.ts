/**
 * `DiagnosticsFacade`: the layer that turns the manager's live tables into the
 * facts a report is built from.
 *
 * WHY THIS SUITE EXISTS: the service below it is covered, but the WIRING is
 * where the interesting mistakes live — an isolated agent runs one PROCESS per
 * scope (`child` / `probe`, and `chat` under `allowChatDelegate`), so an answer
 * keyed by agent id alone can silently describe a different conversation's
 * process. That failure mode is invisible in the rendered text unless a test
 * pins which process a given session's evidence came from.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DiagnosticsFacade, type DiagnosticsBridge, type DiagnosticsWiringHost } from '../src/bridge/diagnostics-facade.ts'
import type { LiveSessionLike } from '../src/bridge/diagnostics-service.ts'
import type { AcpAgentDef } from '../src/protocol.ts'
import { isolateStateDir } from './state-dir.ts'

/** A session record with only the fields the facade reads. */
function session(overrides: Partial<LiveSessionLike> & { sessionId: string; agentId: string }): LiveSessionLike {
  return {
    acpSessionId: `acp-${overrides.sessionId}`,
    cwd: 'C:/work',
    running: false,
    title: undefined,
    transcript: { since: () => [] },
    modes: undefined,
    lastAgentActivityAt: 0,
    activeToolCalls: new Set(),
    turnSeq: 0,
    turnSlot: undefined,
    ...overrides,
  } as unknown as LiveSessionLike
}

/** A bridge view with only what the facade projects. */
function bridge(state: string, stderr: string[], errorText?: string): DiagnosticsBridge {
  return {
    stderrTail: stderr,
    ...(errorText === undefined ? {} : { errorText }),
    view: () => ({ state, liveSessions: [], agentCapabilities: {}, agentInfo: undefined }),
  } as unknown as DiagnosticsBridge
}

function def(id: string, overrides: Partial<AcpAgentDef> = {}): AcpAgentDef {
  return { id, command: id, args: [], ...overrides } as AcpAgentDef
}

function host(options: {
  defs: AcpAgentDef[]
  sessions: LiveSessionLike[]
  bridges: Record<string, DiagnosticsBridge>
  tuning?: { turnStallMs: number; turnStallToolMs: number; idleTimeoutMs: number }
  dir?: string | undefined
}): DiagnosticsWiringHost {
  const lookup = (agentId: string, sessionId: string): DiagnosticsBridge | undefined =>
    options.bridges[`${agentId}/${sessionId}`] ?? options.bridges[agentId]
  return {
    defs: () => options.defs,
    sessions: () => options.sessions,
    tuning: () => options.tuning ?? { turnStallMs: 600_000, turnStallToolMs: 1_800_000, idleTimeoutMs: 30 * 60_000 },
    bridgeOwning: owner => lookup(owner.agentId, owner.sessionId),
    version: () => '0.6.0',
    ...(options.dir === undefined ? {} : { diagnosticsDir: () => options.dir }),
  }
}

describe('DiagnosticsFacade', () => {
  let dir: string
  // `DiagnosticsFacade` falls back to `diagnosticsDir()` (the plugin's real
  // state dir) whenever the host does not redirect it, so the environment must
  // be redirected too — otherwise the "no report written" case would still read
  // whatever the developer has in ~/.dsh/dsh-ntr/diagnostics.
  afterAll(isolateStateDir())
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-facade-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it('takes stderr from the process that served the failing session', () => {
    // ONE agent, TWO processes (isolated scopes), two sessions. The report is
    // about `s2`; answering with `s1`'s stderr would attach another
    // conversation's crash output to this failure.
    const facade = new DiagnosticsFacade(host({
      defs: [def('opencode')],
      sessions: [session({ sessionId: 's1', agentId: 'opencode' }), session({ sessionId: 's2', agentId: 'opencode', running: true })],
      bridges: {
        'opencode/s1': bridge('ready', ['STDERR-FROM-S1']),
        'opencode/s2': bridge('error', ['STDERR-FROM-S2'], 'boom'),
      },
      dir,
    }))
    const snapshot = facade.snapshot({ sessionId: 's2' })
    expect(snapshot.agents[0]!.stderrTail).toEqual(['STDERR-FROM-S2'])
    // The failed process's state and error, not a healthy sibling's.
    expect(snapshot.agents[0]!.state).toBe('error')
    expect(snapshot.agents[0]!.lastError).toBe('boom')
  })

  it('prefers a failed process over a healthy one when aggregating an agent', () => {
    // Two processes for the same agent, listed healthy-first: "first bridge
    // wins" would report `ready` while an error sat right there.
    const facade = new DiagnosticsFacade(host({
      defs: [def('opencode')],
      sessions: [session({ sessionId: 's1', agentId: 'opencode' }), session({ sessionId: 's2', agentId: 'opencode' })],
      bridges: {
        'opencode/s1': bridge('ready', []),
        'opencode/s2': bridge('error', ['boom'], 'the real reason'),
      },
      dir,
    }))
    const agent = facade.snapshot({}).agents[0]!
    expect(agent.state).toBe('error')
    expect(agent.lastError).toBe('the real reason')
  })

  it('unions live sessions across every process of one agent', () => {
    const facade = new DiagnosticsFacade(host({
      defs: [def('opencode')],
      sessions: [session({ sessionId: 's1', agentId: 'opencode' }), session({ sessionId: 's2', agentId: 'opencode' })],
      bridges: {
        'opencode/s1': { ...bridge('ready', []), view: () => ({ state: 'ready', liveSessions: ['live-1'], agentCapabilities: {} }) } as unknown as DiagnosticsBridge,
        'opencode/s2': { ...bridge('ready', []), view: () => ({ state: 'ready', liveSessions: ['live-2'], agentCapabilities: {} }) } as unknown as DiagnosticsBridge,
      },
      dir,
    }))
    expect(facade.snapshot({}).agents[0]!.liveSessions.sort()).toEqual(['live-1', 'live-2'])
  })

  it('reports a stopped agent when no process is up', () => {
    const facade = new DiagnosticsFacade(host({ defs: [def('idle')], sessions: [], bridges: {}, dir }))
    const agent = facade.snapshot({}).agents[0]!
    expect(agent.state).toBe('stopped')
    expect(agent.stderrTail).toEqual([])
    expect(agent.lastError).toBeUndefined()
  })

  it('still produces a report when a session has no owning process', () => {
    // A released session whose process is gone: the report must describe the
    // session without inventing a stderr tail.
    const facade = new DiagnosticsFacade(host({
      defs: [def('opencode')],
      sessions: [session({ sessionId: 'gone', agentId: 'opencode' })],
      bridges: {},
      dir,
    }))
    const snapshot = facade.snapshot({ sessionId: 'gone' })
    expect(snapshot.sessions.map(item => item.sessionId)).toEqual(['gone'])
    expect(snapshot.agents[0]!.stderrTail).toEqual([])
  })

  it('writes a report naming the failing session and reading it back works', () => {
    const facade = new DiagnosticsFacade(host({
      defs: [def('opencode')],
      sessions: [session({ sessionId: 's1', agentId: 'opencode', running: true })],
      bridges: { 'opencode/s1': bridge('ready', ['noise']) },
      dir,
    }))
    const name = facade.recordFailure({ agentId: 'opencode', sessionIds: ['s1'], message: 'sent no activity for 600s', code: 'INACTIVITY_TIMEOUT' })
    expect(name).toBeDefined()
    const text = facade.read(name!)!
    expect(text).toContain('### session s1')
    expect(text).toContain('INACTIVITY_TIMEOUT')
    expect(facade.list().reports.map(report => report.name)).toEqual([name])
  })

  it('records a crash naming every conversation the dead process served', () => {
    // One process, several chats: the report must describe all of them, or a
    // reader cannot tell a single-conversation fault from a process-wide one.
    const facade = new DiagnosticsFacade(host({
      defs: [def('opencode')],
      sessions: [
        session({ sessionId: 's1', agentId: 'opencode', running: true }),
        session({ sessionId: 's2', agentId: 'opencode', running: true }),
        session({ sessionId: 's3', agentId: 'opencode' }),
      ],
      bridges: { 'opencode': bridge('stopped', ['died']) },
      dir,
    }))
    const name = facade.recordFailure({
      agentId: 'opencode',
      sessionIds: ['s1', 's2'],
      message: 'agent process exited (code=137, signal=null)',
      code: 'AGENT_CRASHED',
    })
    expect(name).toBeDefined()
    const text = facade.read(name!)!
    expect(text).toContain('agent_crashed')
    expect(text).toContain('### session s1')
    expect(text).toContain('### session s2')
    // The third chat was not served by that process, so it is not in the report.
    expect(text).not.toContain('### session s3')
  })

  it('records a start failure that names no conversation', () => {
    const facade = new DiagnosticsFacade(host({ defs: [def('broken')], sessions: [], bridges: {}, dir }))
    const name = facade.recordFailure({ agentId: 'broken', message: 'spawn broken ENOENT', code: 'START_FAILED' })
    expect(name).toBeDefined()
    const text = facade.read(name!)!
    expect(text).toContain('start_failed')
    expect(text).toContain('ENOENT')
    // No session block at all: nothing had been created yet.
    expect(text).not.toContain('## Sessions')
  })

  it('never writes a report for a failure that is not worth keeping', () => {
    // A user cancel or a quota refusal is not a defect; writing for them would
    // turn the directory into noise the user learns to ignore.
    const facade = new DiagnosticsFacade(host({ defs: [def('a')], sessions: [], bridges: {}, dir }))
    // Compare against the directory as it was: sibling cases in this file share
    // the redirect, so an absolute "empty" assertion would test their output.
    const before = facade.list().reports.length
    expect(facade.recordFailure({ agentId: 'a', message: 'cancelled', code: 'CANCELLED' })).toBeUndefined()
    expect(facade.list().reports.length).toBe(before)
  })

  it('includes session-scoped pending permissions and elicitations in snapshot()', () => {
    const facade = new DiagnosticsFacade(host({
      defs: [def('opencode')],
      sessions: [
        session({ sessionId: 's1', agentId: 'opencode', running: true }),
        session({ sessionId: 's2', agentId: 'opencode', running: true }),
      ],
      bridges: {
        'opencode/s1': {
          ...bridge('ready'),
          permissions: {
            pendingViews: () => [{
              requestId: 'p-s1',
              sessionId: 's1',
              toolCall: {},
              toolName: 'bash',
              reason: 'Run ls',
              askKind: 'question',
              deadlineAt: 1_700_000_060_000,
              options: [],
              timeoutMode: 'wait' as const,
            }, {
              requestId: 'p-other',
              sessionId: 's2',
              toolCall: {},
              toolName: 'edit',
              options: [],
              timeoutMode: 'wait' as const,
            }],
          },
          elicitations: {
            pendingViews: () => [{
              requestId: 'e-s1',
              sessionId: 's1',
              toolCallId: 'call-q1',
              title: '   ',
              message: 'Pick one',
              fields: [{ name: 'q1', title: 'Q1', kind: 'text', required: true }],
            }],
          },
        } as unknown as ReturnType<typeof bridge>,
      },
      dir,
    }))
    const snapshot = facade.snapshot({ sessionId: 's1' })
    expect(snapshot.sessions).toHaveLength(1)
    expect(snapshot.sessions[0]!.pendingAsks).toEqual([
      { kind: 'permission', requestId: 'p-s1', label: 'Run ls', askKind: 'question', deadlineAt: 1_700_000_060_000 },
      { kind: 'elicitation', requestId: 'e-s1', toolCallId: 'call-q1', label: 'Pick one', fieldCount: 1 },
    ])
    expect(snapshot.text).toContain('pending asks : 2 waiting')
    expect(snapshot.text).toContain('e-s1 elicitation tool=call-q1 fields=1: Pick one')
  })
})
