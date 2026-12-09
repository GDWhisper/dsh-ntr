/**
 * Failure diagnostics: the report rules that must not regress.
 *
 * Three invariants matter more than the formatting:
 * 1. an agent's env VALUES never reach the report (only the key names do);
 * 2. every list is bounded, so a report always stays pasteable;
 * 3. retention keeps the newest reports and never grows without limit.
 */
import { describe, expect, it } from 'vitest'
import {
  buildAgentDiagnostics,
  buildSessionDiagnostics,
  diagnosticsFileName,
  diagnosticsText,
  pruneReports,
  redactCommandLine,
  redactSecrets,
  summarizeFrame,
  triggerForFailure,
} from '../../src/bridge/diagnostics.ts'
import type { AcpDiagnosticsSnapshot, DiagnosticsReportFile } from '../../src/protocol.ts'

function snapshotOf(overrides: Partial<AcpDiagnosticsSnapshot> = {}): AcpDiagnosticsSnapshot {
  return {
    at: 1_700_000_000_000,
    version: '0.6.0',
    platform: { platform: 'win32', arch: 'x64', node: '24.0.0' },
    tuning: { turnStallMs: 600_000, turnStallToolMs: 1_800_000, idleTimeoutMs: 1_800_000 },
    agents: [],
    sessions: [],
    notes: [],
    text: '',
    ...overrides,
  }
}

describe('agent env redaction', () => {
  it('carries env KEY NAMES only, sorted, and never a value', () => {
    const agent = buildAgentDiagnostics(
      {
        id: 'opencode',
        state: 'ready',
        command: 'opencode',
        args: ['acp'],
        liveSessions: [],
        turnStallMs: 600_000,
        turnStallToolMs: 1_800_000,
      },
      [],
      { ZED_TOKEN: 'sk-super-secret', ANTHROPIC_API_KEY: 'another-secret' },
    )
    expect(agent.envKeys).toEqual(['ANTHROPIC_API_KEY', 'ZED_TOKEN'])

    const text = diagnosticsText(snapshotOf({ agents: [agent] }))
    expect(text).toContain('ANTHROPIC_API_KEY')
    // The values are the thing this feature must never leak.
    expect(text).not.toContain('sk-super-secret')
    expect(text).not.toContain('another-secret')
  })

  it('reports no env keys when the agent defines none', () => {
    const agent = buildAgentDiagnostics(
      { id: 'a', state: 'stopped', command: 'a', args: [], liveSessions: [], turnStallMs: 0, turnStallToolMs: 0 },
      [],
      undefined,
    )
    expect(agent.envKeys).toEqual([])
  })
})

describe('credential redaction outside env', () => {
  // The secret literals are assembled at runtime on purpose: a source file that
  // contained a key-shaped string would be redacted by the very rule under test
  // if this file were ever included in a report.
  const fakeKey = ['sk', 'live', '51H8xQ2eZvKYlo2C'].join('-')

  it('masks a secret passed as a separate argument', () => {
    const out = redactSecrets(`my-agent acp --api-key ${fakeKey}`)
    expect(out).not.toContain(fakeKey)
    // The flag survives: a maintainer still needs to know WHICH option was set.
    expect(out).toContain('--api-key')
    expect(out).toContain('***')
  })

  it('masks a `--token=value` pair without eating the flag', () => {
    const out = redactSecrets(`agent --token=${fakeKey}`)
    expect(out).not.toContain(fakeKey)
    expect(out).toContain('--token=***')
  })

  it('masks a bare key-shaped token anywhere', () => {
    const out = redactSecrets(`fatal: upstream rejected ${fakeKey} (401)`)
    expect(out).not.toContain(fakeKey)
    expect(out).toContain('fatal: upstream rejected')
  })

  it('masks an Authorization header value, scheme included', () => {
    const out = redactSecrets('request failed: Authorization: Bearer abcdefghijklmnop123456')
    expect(out).not.toContain('abcdefghijklmnop123456')
    // The scheme goes too: `Bearer ***` still told a reader which auth style
    // was in play, which is a small hint but not one the report needs.
    expect(out).toContain('Authorization:')
    expect(out).toContain('***')
  })

  it('masks a bare Bearer token with no header name', () => {
    const out = redactSecrets('sending Bearer abcdefghijklmnop123456 to upstream')
    expect(out).not.toContain('abcdefghijklmnop123456')
    expect(out).toContain('sending')
  })

  it('masks a .env style assignment and a dotted key name', () => {
    expect(redactSecrets('API_KEY=51H8xQ2eZvKYlo2C')).toBe('API_KEY=***')
    expect(redactSecrets('OPENAI_API_KEY=51H8xQ2eZvKYlo2C')).toBe('OPENAI_API_KEY=***')
    expect(redactSecrets('X-Api-Key: 51H8xQ2eZvKYlo2C')).toBe('X-Api-Key: ***')
  })

  it('masks a GLUED key name with no separator at all', () => {
    // `.env` files and config objects spell these without any separator, and an
    // earlier stricter rule let every one of them through.
    for (const name of ['PGPASSWORD', 'MYTOKEN', 'dbpassword', 'clientsecret', 'MYSECRET']) {
      expect(redactSecrets(`${name}=51H8xQ2eZvKYlo2C`)).toBe(`${name}=***`)
    }
  })

  it('masks a DOTTED key name inside a config object', () => {
    expect(redactSecrets(JSON.stringify({ 'db.password': '51H8xQ2eZvKYlo2C' }))).toBe('{"db.password":"***"}')
  })

  it('leaves a git commit hash and a digest alone', () => {
    // A pure-hex run of any length is a hash, not a secret. Masking these would
    // hide the very commit/checksum a maintainer is trying to read.
    const commit = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0'
    const digest = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'
    expect(redactSecrets(`commit ${commit}`)).toContain(commit)
    expect(redactSecrets(`digest ${digest}`)).toContain(digest)
  })

  it('masks a long opaque blob that is not hex', () => {
    const blob = 'dGhpcy1pcy1hLXJlYWxseS1sb25nLWJhc2U2NC1ibG9iLVNlY3JldA=='
    expect(redactSecrets(`blob ${blob}`)).not.toContain('bG9iLVNlY3JldA')
  })

  it('masks a JSON / config object whose key is quoted', () => {
    // The closing quote sits between the name and the colon, so a rule that only
    // knows `NAME=value` walks straight past a JSON body — and a JSON error
    // response is one of the likeliest places an SDK echoes a key.
    const key = ['sk', 'live', '51H8xQ2eZvKYlo2C'].join('-')
    expect(redactSecrets(JSON.stringify({ api_key: key }))).toBe('{"api_key":"***"}')
    expect(redactSecrets(JSON.stringify({ password: 'correct-horse-battery' }))).toBe('{"password":"***"}')
    expect(redactSecrets("{'client_secret': 'abcdef123456'}")).toBe("{'client_secret': '***'}")
  })

  it('does not treat ordinary prose as a credential', () => {
    // Over-redaction is its own failure: it makes the report unreadable and
    // hides the evidence the user is trying to send.
    expect(redactSecrets('Basic authentication failed')).toBe('Basic authentication failed')
    expect(redactSecrets('bearer of bad news')).toBe('bearer of bad news')
    expect(redactSecrets('secretary: Jane Doe')).toBe('secretary: Jane Doe')
    // A token COUNT is not a token.
    expect(redactSecrets('input_tokens: 12345')).toBe('input_tokens: 12345')
  })

  it('leaves a long POSIX path intact', () => {
    // cwd is often the single most useful line in the report.
    const posix = '/home/runner/work/dshntr/dshntr/packages/core/plugin/src/index'
    expect(redactSecrets(posix)).toBe(posix)
  })

  it('masks a long passphrase but keeps a versioned command name', () => {
    // Both are long, lowercase and hyphenated. The passphrase goes; the name
    // stays, because a masked launch command makes the report much less useful.
    const passphrase = 'correct-horse-battery-staple-through-forest'
    expect(redactSecrets(passphrase)).toBe('***')
    const versioned = 'node-modules-typescript-bin-v2'
    expect(redactSecrets(versioned)).toBe(versioned)
  })

  it('keeps a launch command intact even when it looks passphrase-shaped', () => {
    // The report's most useful line. A missing binary is spelled exactly like a
    // passphrase, so the command line is redacted WITHOUT the long-blob net.
    const command = 'dsh-ntr-definitely-not-a-real-binary-xyz'
    expect(redactCommandLine(command)).toBe(command)
    // A secret on the command line still goes: it arrives as a FLAG VALUE.
    expect(redactCommandLine('agent --api-key 51H8xQ2eZvKYlo2C')).toBe('agent --api-key ***')
    // The general rule still masks it, because outside a command line that shape
    // is far more likely to be a passphrase than a program name.
    expect(redactSecrets(command)).toBe('***')
  })

  it('leaves a launch command alone', () => {
    // This one bit back: a loose key-name pattern masked `node` in
    // `command : *** C:\…\mock-agent.mjs`, which is precisely the line a reader
    // needs to reproduce the failure.
    expect(redactSecrets('node M:\\Coding\\dsh-ntr\\tests\\mock-agent.mjs'))
      .toBe('node M:\\Coding\\dsh-ntr\\tests\\mock-agent.mjs')
    expect(redactSecrets('C:\\tools\\opencode.exe --acp')).toBe('C:\\tools\\opencode.exe --acp')
  })

  it('leaves ordinary text and paths alone', () => {
    // A redactor that mangles a normal path makes the report useless, which is
    // its own kind of failure.
    const out = redactSecrets('D:\\tools\\agent.exe --cwd C:\\work\\project started in 120ms; listening on port 51234')
    expect(out).toContain('D:\\tools\\agent.exe')
    expect(out).toContain('C:\\work\\project')
    expect(out).toContain('listening on port 51234')
  })

  it('is applied to the whole rendered report, not just env', () => {
    const text = diagnosticsText(snapshotOf({
      trigger: { kind: 'inactivity_timeout', agentId: 'a', message: `failed with ${fakeKey}`, code: 'INACTIVITY_TIMEOUT' },
      agents: [buildAgentDiagnostics(
        { id: 'a', state: 'error', command: 'a', args: ['--token', fakeKey], liveSessions: [], turnStallMs: 0, turnStallToolMs: 0 },
        [`boom: ${fakeKey}`],
        { API_KEY: fakeKey },
      )],
    }))
    expect(text).not.toContain(fakeKey)
  })
})

describe('bounded lists', () => {
  it('keeps only the trailing stderr lines', () => {
    const lines = Array.from({ length: 100 }, (_, index) => `line-${String(index)}`)
    const agent = buildAgentDiagnostics(
      { id: 'a', state: 'error', command: 'a', args: [], liveSessions: [], turnStallMs: 600_000, turnStallToolMs: 1_800_000 },
      lines,
      undefined,
    )
    expect(agent.stderrTail).toHaveLength(40)
    // Newest last: the tail carries the END of the log, not its beginning.
    expect(agent.stderrTail.at(-1)).toBe('line-99')
    expect(agent.stderrTail[0]).toBe('line-60')
  })

  it('caps one stderr line so a stack trace cannot flood the report', () => {
    const agent = buildAgentDiagnostics(
      { id: 'a', state: 'error', command: 'a', args: [], liveSessions: [], turnStallMs: 600_000, turnStallToolMs: 1_800_000 },
      ['x'.repeat(5_000)],
      undefined,
    )
    expect(agent.stderrTail[0]!.length).toBeLessThan(500)
    expect(agent.stderrTail[0]!.endsWith('…')).toBe(true)
  })

  it('summarizes only the trailing transcript frames', () => {
    const frames = Array.from({ length: 50 }, (_, index) => ({
      seq: index + 1,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `chunk-${String(index)}` } },
    }))
    const session = buildSessionDiagnostics(
      {
        sessionId: 's1',
        agentId: 'opencode',
        acpSessionId: 'acp-1',
        cwd: '/work',
        lifecycle: 'live',
        running: true,
        settling: false,
        activeToolCalls: [],
      },
      frames,
    )
    expect(session.recentFrames).toHaveLength(12)
    expect(session.transcriptFrames).toBe(50)
    expect(session.recentFrames.at(-1)?.seq).toBe(50)
  })
})

describe('frame summaries', () => {
  it('reduces a prose frame to kind + capped preview', () => {
    const frame = summarizeFrame({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello world' } }, 7)
    expect(frame).toMatchObject({ seq: 7, kind: 'agent_message_chunk', preview: 'hello world' })
  })

  it('keeps the tool call id and status a stall report is read for', () => {
    const frame = summarizeFrame({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'in_progress' }, 9)
    expect(frame).toMatchObject({ kind: 'tool_call_update', toolCallId: 'call-1', toolStatus: 'in_progress' })
  })

  it('names a shapeless payload instead of throwing', () => {
    expect(summarizeFrame('just-a-string', 1).kind).toBe('(non-object)')
    expect(summarizeFrame({}, 2).kind).toBe('(none)')
  })

  it('caps a long preview', () => {
    const frame = summarizeFrame({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'y'.repeat(2_000) } }, 3)
    expect(frame.preview!.length).toBeLessThan(300)
  })
})

describe('which failures get a report', () => {
  it('accepts a force-finalized stall', () => {
    expect(triggerForFailure({ agentId: 'opencode', sessionIds: ['s1'], message: 'stalled', code: 'INACTIVITY_TIMEOUT' }))
      .toEqual({ kind: 'inactivity_timeout', agentId: 'opencode', sessionIds: ['s1'], message: 'stalled', code: 'INACTIVITY_TIMEOUT' })
  })

  it('accepts a crashed process, naming every conversation it took down', () => {
    // A shared process serves all of its agent's chats, so one crash has several
    // victims; a report naming only one would hide the rest.
    const trigger = triggerForFailure({
      agentId: 'opencode',
      sessionIds: ['s1', 's2', 's3'],
      message: 'agent process exited (code=137, signal=null)',
      code: 'AGENT_CRASHED',
    })
    expect(trigger).toMatchObject({ kind: 'agent_crashed', agentId: 'opencode', sessionIds: ['s1', 's2', 's3'] })
    expect(diagnosticsText(snapshotOf({ trigger: trigger! }))).toContain('agent_crashed')
  })

  it('accepts a failed start, which may name no conversation at all', () => {
    // A start can fail before any session exists. An empty list must read as
    // "no conversation was involved", not as "every conversation".
    const trigger = triggerForFailure({ agentId: 'opencode', message: 'spawn opencode ENOENT', code: 'START_FAILED' })
    expect(trigger).toEqual({ kind: 'start_failed', agentId: 'opencode', message: 'spawn opencode ENOENT', code: 'START_FAILED' })
    expect(trigger?.sessionIds).toBeUndefined()
    // An empty array from a caller is normalised to the same absence.
    expect(triggerForFailure({ agentId: 'a', sessionIds: [], message: 'x', code: 'START_FAILED' })?.sessionIds).toBeUndefined()
  })

  it('renders one session line per affected conversation', () => {
    const text = diagnosticsText(snapshotOf({
      trigger: { kind: 'agent_crashed', agentId: 'a', sessionIds: ['s1', 's2'], message: 'died' },
    }))
    expect(text).toContain('session : s1')
    expect(text).toContain('session : s2')
  })

  it('refuses a normal outcome: a cancel, a refusal or an unclassified error is not a defect to archive', () => {
    expect(triggerForFailure({ agentId: 'a', message: 'cancelled', code: 'ABORTED' })).toBeUndefined()
    expect(triggerForFailure({ agentId: 'a', message: 'rate limited', code: 'rate_limited' })).toBeUndefined()
    expect(triggerForFailure({ agentId: 'a', message: 'boom' })).toBeUndefined()
    // An account problem and a configuration the agent chose are not defects.
    expect(triggerForFailure({ agentId: 'a', message: 'quota', code: 'BILLING_ERROR' })).toBeUndefined()
    expect(triggerForFailure({ agentId: 'a', message: 'auth', code: 'AUTH_ERROR' })).toBeUndefined()
    expect(triggerForFailure({ agentId: 'a', message: 'no model', code: 'model_unavailable' })).toBeUndefined()
  })

  it('is not fooled by an inherited property name', () => {
    // The table is a plain object; `constructor` / `__proto__` would otherwise
    // return an inherited value and write a report with a non-string kind.
    for (const code of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(triggerForFailure({ agentId: 'a', message: 'x', code })).toBeUndefined()
    }
  })
})

describe('report file names', () => {
  it('sorts chronologically and survives an agent id with path separators', () => {
    const early = diagnosticsFileName(1_700_000_000_000, { kind: 'inactivity_timeout', agentId: 'a/b', message: '' })
    const late = diagnosticsFileName(1_700_000_001_000, { kind: 'inactivity_timeout', agentId: 'a/b', message: '' })
    expect(early < late).toBe(true)
    expect(early).not.toContain('/')
    expect(early.startsWith('2023-11-14T')).toBe(true)
    expect(early.endsWith('.txt')).toBe(true)
  })
})

describe('retention', () => {
  it('prunes everything past the newest N', () => {
    const files: DiagnosticsReportFile[] = Array.from({ length: 30 }, (_, index) => ({
      name: `2026-01-${String(index + 1).padStart(2, '0')}T00-00-00-000Z-inactivity_timeout-a.txt`,
      at: index,
      bytes: 10,
      kind: 'inactivity_timeout',
    }))
    const dropped = pruneReports(files, 20)
    expect(dropped).toHaveLength(10)
    // The OLDEST go: the report a maintainer wants is the one that just happened.
    expect(dropped[0]).toBe(files[0]!.name)
    expect(dropped).not.toContain(files.at(-1)!.name)
  })

  it('drops nothing when under the cap', () => {
    expect(pruneReports([{ name: 'a.txt', at: 1, bytes: 1, kind: 'manual' }], 20)).toEqual([])
  })

  it('prunes a same-millisecond burst by its collision number, not as text', () => {
    // The name comparator is shared with `diagnostics/list`, so retention and
    // display agree on which report is newer. A text sort would call `-1.txt`
    // OLDER than the unsuffixed first write (`-` < `.`) and `-10` older than
    // `-2`, deleting the newest evidence of a scan tick that finalized a dozen
    // sessions at once.
    const base = '2026-01-01T00-00-00-000Z-inactivity_timeout-a'
    const files: DiagnosticsReportFile[] = [0, 1, 2, 10].map(suffix => ({
      name: `${base}${suffix === 0 ? '' : `-${String(suffix)}`}.txt`,
      at: 0,
      bytes: 10,
      kind: 'inactivity_timeout',
    }))
    // Keep the two newest: `-10` and `-2`, never the unsuffixed first write.
    expect(pruneReports(files, 2).sort()).toEqual([files[0]!.name, files[1]!.name].sort())
  })

  it('prunes a hand-made .txt before any real report', () => {
    // A letter is greater than the `2026` every real report starts with, so a
    // plain sort would keep `notes.txt` and delete the report just written.
    const files: DiagnosticsReportFile[] = [
      { name: 'notes.txt', at: 0, bytes: 1, kind: 'manual' },
      { name: '2026-01-01T00-00-00-000Z-inactivity_timeout-a.txt', at: 0, bytes: 1, kind: 'inactivity_timeout' },
    ]
    expect(pruneReports(files, 1)).toEqual(['notes.txt'])
  })

  it('accepts an ISO-named file whose kind this plugin never writes as foreign', () => {
    // The kind alternation is closed on purpose: a file that copies the stamp
    // but names no known kind is not a report this writer produced, so it must
    // not take the real-report branch (whose tail would be read as an agent id).
    const files: DiagnosticsReportFile[] = [
      { name: '2026-01-01T00-00-00-000Z-notes-agent.txt', at: 0, bytes: 1, kind: 'manual' },
      { name: '2026-01-01T00-00-00-000Z-inactivity_timeout-a.txt', at: 0, bytes: 1, kind: 'inactivity_timeout' },
    ]
    expect(pruneReports(files, 1)).toEqual(['2026-01-01T00-00-00-000Z-notes-agent.txt'])
  })

  it('does not read an agent id that ends in digits as a collision suffix', () => {
    // `codebuddy-2` writes unsuffixed first, then `-1`. Without the directory
    // set the first file would be keyed as collision 2 and the second as 1, so
    // the older report would be kept and the newer one deleted.
    const stamp = '2026-01-01T00-00-00-000Z'
    const files: DiagnosticsReportFile[] = [0, 1].map(collision => ({
      name: `${stamp}-inactivity_timeout-codebuddy-2${collision === 0 ? '' : `-${String(collision)}`}.txt`,
      at: 0,
      bytes: 1,
      kind: 'inactivity_timeout',
    }))
    expect(pruneReports(files, 1)).toEqual([files[0]!.name])
  })
})

describe('rendered report', () => {
  it('leads with the failure and carries the silence facts a stall needs', () => {
    const text = diagnosticsText(snapshotOf({
      trigger: { kind: 'inactivity_timeout', agentId: 'opencode', message: 'sent no activity for 600s', code: 'INACTIVITY_TIMEOUT' },
      sessions: [buildSessionDiagnostics(
        {
          sessionId: 's1',
          agentId: 'opencode',
          acpSessionId: 'acp-1',
          cwd: '/work',
          lifecycle: 'live',
          running: true,
          settling: true,
          lastAgentActivityAt: 1_700_000_000_000 - 600_000,
          msSinceAgentActivity: 600_000,
          activeToolCalls: [],
        },
        [],
      )],
    }))
    // The failure block comes before the environment details.
    expect(text.indexOf('## Failure')).toBeLessThan(text.indexOf('## Sessions'))
    expect(text).toContain('INACTIVITY_TIMEOUT')
    expect(text).toContain('600.0s ago')
    expect(text).toContain('active tools : none')
  })

  it('omits sections with nothing to say rather than printing empty headings', () => {
    const text = diagnosticsText(snapshotOf())
    expect(text).not.toContain('## Agents')
    expect(text).not.toContain('## Sessions')
    expect(text).not.toContain('## Failure')
  })

  it('renders pending asks per session and redacts secrets in ask labels', () => {
    const secret = ['sk', 'live', '51H8xQ2eZvKYlo2C'].join('-')
    const text = diagnosticsText(snapshotOf({
      sessions: [buildSessionDiagnostics(
        {
          sessionId: 's1',
          agentId: 'opencode',
          acpSessionId: 'acp-1',
          cwd: '/work',
          lifecycle: 'live',
          running: true,
          settling: true,
          activeToolCalls: ['call-q1'],
          pendingAsks: [{
            kind: 'elicitation',
            requestId: 'req-1',
            toolCallId: 'call-q1',
            label: `Confirm token=${secret}`,
            fieldCount: 2,
          }],
        },
        [],
      )],
    }))
    expect(text).toContain('pending asks : 1 waiting')
    expect(text).toContain('req-1 elicitation tool=call-q1 fields=2')
    expect(text).not.toContain(secret)
    expect(text).toContain('***')
  })
})
