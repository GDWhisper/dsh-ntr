/**
 * OpenCode subagent adapter tests: wire recognition (`subagent` / `task`,
 * `<ses_...>:<callId>` child frames), read-only `opencode.db` polling and
 * detail reads, shared activeWork silence windows, and teardown terminalization.
 */
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { openCodeDbPath, readOpenCodeChildDetail, readOpenCodeChildSnapshot } from '../src/bridge/opencode-db.ts'
import { createOpenCodeSubagentAdapter, parseOpenCodeShellId } from '../src/bridge/opencode-subagents.ts'
import { SubagentService } from '../src/bridge/subagent-service.ts'
import { clearAmbientState, hasPendingBackgroundWork } from '../src/bridge/turn-stream.ts'
import type { LiveSession } from '../src/bridge/live-session.ts'
import type { BridgeTuning } from '../src/bridge/types.ts'
import { EventHub, Transcript } from '../src/impl.ts'
import { isOpenCodeCommand, type AcpAgentDef, type AcpEvent } from '../src/protocol.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

function makeTempDb(): { xdg: string; dbPath: string; db: DatabaseSync } {
  const xdg = mkdtempSync(join(tmpdir(), 'dsh-ntr-opencode-db-'))
  cleanups.push(() => { rmSync(xdg, { recursive: true, force: true }) })
  const dir = join(xdg, 'opencode')
  mkdirSync(dir, { recursive: true })
  const dbPath = join(dir, 'opencode.db')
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
      time_created INTEGER NOT NULL,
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
  cleanups.push(() => { try { db.close() } catch {} })
  return { xdg, dbPath, db }
}

function makeLiveSession(patch: Partial<LiveSession> = {}): LiveSession {
  return {
    sessionId: 'ses-bridge-1',
    acpSessionId: 'ses_parent_1',
    agentId: 'opencode',
    cwd: 'M:/repo',
    lifecycle: 'live',
    running: false,
    activeToolCalls: new Set<string>(),
    transcript: new Transcript(500),
    dshSessionId: 'chat-1',
    ...patch,
  } as unknown as LiveSession
}

function openCodeDef(env?: Record<string, string>): AcpAgentDef {
  return {
    id: 'opencode',
    command: 'opencode',
    args: ['acp'],
    cwd: 'M:/repo',
    allowedCwdRoots: ['M:/repo'],
    ...(env === undefined ? {} : { env }),
  }
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

async function until(pred: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!pred()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await sleep(15)
  }
}

describe('isOpenCodeCommand & openCodeDbPath', () => {
  it('matches opencode acp across path / Windows shim spellings and respects XDG_DATA_HOME', () => {
    expect(isOpenCodeCommand({ command: 'opencode', args: ['acp'] })).toBe(true)
    expect(isOpenCodeCommand({ command: 'D:\\nvm4w\\nodejs\\opencode.cmd', args: ['acp'] })).toBe(true)
    expect(isOpenCodeCommand({ command: 'opencode', args: ['serve'] })).toBe(false)
    expect(isOpenCodeCommand({ command: 'agy', args: ['acp'] })).toBe(false)
    expect(openCodeDbPath({ env: { XDG_DATA_HOME: 'M:\\xdg' } })).toBe(join('M:\\xdg', 'opencode', 'opencode.db'))
  })
})

describe('OpenCode subagent adapter', () => {
  it('tracks background subagent launch, <ses_id>:<callId> child frames, DB completion, and detail reads', async () => {
    const { xdg, dbPath, db } = makeTempDb()
    const def = openCodeDef({ XDG_DATA_HOME: xdg })
    const session = makeLiveSession()
    const hub = new EventHub()
    const events: AcpEvent[] = []
    const catalogCalls: Array<{ childId: string; label: string }> = []
    hub.subscribe(event => { events.push(event) })

    const service = new SubagentService({
      hub,
      sessions: () => [session],
      persistAgents: () => {},
      ambientTuning: () => ({ quietMs: 1_000, maxMs: 5_000 }),
    })
    service.setCatalogReporter((_dshId, childId, label) => {
      catalogCalls.push({ childId, label })
    })
    service.registerAdapter(ctx => createOpenCodeSubagentAdapter({
      poll: {
        dbPath: () => dbPath,
        tuning: () => ({ agyLateOutputPollMs: 25 }) as unknown as Required<BridgeTuning>,
        silenceWindows: () => ({ silenceMs: 5_000, openToolCeilingMs: 10_000 }),
      },
      ctx,
    }))

    // 1. Initial tool_call arrives with rawInput: {} and kind: 'think', name: 'subagent'.
    service.trackFactDispatch(session, def, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_sub_1',
      title: 'subagent',
      kind: 'think',
      name: 'subagent',
      rawInput: {},
    } as unknown as SessionUpdate)
    expect(service.subagentsFor('chat-1')).toHaveLength(1)
    expect(service.subagentsFor('chat-1')[0]?.status).toBe('pending')

    // 2. tool_call_update delivers full input + completion with background sessionID.
    service.trackFactDispatch(session, def, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_sub_1',
      status: 'completed',
      rawInput: { agent: 'general', description: 'Review rename diff', prompt: 'Check diff' },
      content: [{
        type: 'text',
        text: 'The subagent is working in the background (sessionID: ses_child_100). DO NOT poll.',
      }],
    } as unknown as SessionUpdate)

    const runningRow = service.subagentsFor('chat-1')[0]!
    expect(runningRow.status).toBe('running')
    expect(runningRow.childConversationId).toBe('ses_child_100')
    expect(runningRow.label).toBe('general · Review rename diff')
    expect(catalogCalls).toEqual([{ childId: 'acp:call_sub_1', label: 'general · Review rename diff' }])
    expect(hasPendingBackgroundWork(session, 5_000, 5_000, 10_000)).toBe(true)

    // 3. Child wire frames prefixed with `<ses_id>:<innerCallId>` update counters, never spawn a new row.
    service.trackFactDispatch(session, def, {
      sessionUpdate: 'tool_call',
      toolCallId: 'ses_child_100:call_inner_1',
      title: 'shell',
      kind: 'execute',
      status: 'in_progress',
    } as unknown as SessionUpdate)
    service.trackFactDispatch(session, def, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'ses_child_100:call_inner_1',
      status: 'completed',
    } as unknown as SessionUpdate)
    expect(service.subagentsFor('chat-1')).toHaveLength(1)
    expect(service.subagentsFor('chat-1')[0]?.counts.toolCalls).toBe(1)

    // 4. Child continues in opencode.db after parent turn ends, then finishes.
    const t0 = Date.now()
    db.prepare(
      'INSERT INTO session_v2 (id, parent_id, title, agent, time_created, time_updated, time_idle, idle_outcome, time_busy) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)',
    ).run('ses_child_100', 'ses_parent_1', 'Review rename diff', 'general', t0, t0 + 100, t0)
    db.prepare(
      'INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      'msg_1',
      'ses_child_100',
      0,
      'reasoning',
      null,
      t0 + 10,
      t0 + 20,
      JSON.stringify({ type: 'reasoning', text: 'Inspecting diff' }),
    )
    db.prepare(
      'INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      'msg_1',
      'ses_child_100',
      1,
      'tool',
      'call_db_tool_1',
      t0 + 30,
      t0 + 40,
      JSON.stringify({ type: 'tool', name: 'shell', state: { status: 'completed', input: { command: 'git status' }, content: [{ type: 'text', text: 'clean' }] } }),
    )
    db.prepare(
      'INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      'msg_1',
      'ses_child_100',
      2,
      'text',
      null,
      t0 + 50,
      t0 + 60,
      JSON.stringify({ type: 'text', text: 'PASS' }),
    )

    // Still running before idle_outcome is written.
    const midSnap = readOpenCodeChildSnapshot(dbPath, 'ses_child_100')
    expect(midSnap?.terminal).toBeUndefined()
    expect(midSnap?.counts.toolCalls).toBe(1)

    // Mark child succeeded in opencode.db.
    db.prepare('UPDATE session_v2 SET time_updated = ?, time_idle = ?, idle_outcome = ? WHERE id = ?')
      .run(t0 + 200, t0 + 200, 'succeeded', 'ses_child_100')

    await until(() => service.subagentsFor('chat-1')[0]?.status === 'completed')
    const doneRow = service.subagentsFor('chat-1')[0]!
    expect(doneRow.endedAt).toBe(t0 + 200)
    expect(hasPendingBackgroundWork(session, 5_000, 5_000, 10_000)).toBe(false)

    // Detail read returns structured opencode-db steps with refreshable: true.
    const detail = service.subagentsDetail('chat-1', 'acp:call_sub_1')
    expect(detail.refreshable).toBe(true)
    expect(detail.entries).toHaveLength(3)
    expect(detail.entries[0]?.source).toBe('opencode-db')
    expect((detail.entries[1]?.update as Record<string, unknown>).title).toBe('shell')
    expect((detail.entries[2]?.update as Record<string, unknown>).text).toBe('PASS')

    service.disarmFactPolls(session)
  })

  it('marks failed in opencode.db with error message and broadcasts one error notice', async () => {
    const { xdg, dbPath, db } = makeTempDb()
    const def = openCodeDef({ XDG_DATA_HOME: xdg })
    const session = makeLiveSession()
    const hub = new EventHub()
    const events: AcpEvent[] = []
    hub.subscribe(event => { events.push(event) })

    const service = new SubagentService({
      hub,
      sessions: () => [session],
      persistAgents: () => {},
      ambientTuning: () => ({ quietMs: 1_000, maxMs: 5_000 }),
    })
    service.registerAdapter(ctx => createOpenCodeSubagentAdapter({
      poll: {
        dbPath: () => dbPath,
        tuning: () => ({ agyLateOutputPollMs: 25 }) as unknown as Required<BridgeTuning>,
        silenceWindows: () => ({ silenceMs: 5_000, openToolCeilingMs: 10_000 }),
      },
      ctx,
    }))

    service.trackFactDispatch(session, def, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_sub_fail',
      title: 'subagent',
      kind: 'think',
      name: 'subagent',
      rawInput: { agent: 'general', description: 'Failing task' },
    } as unknown as SessionUpdate)
    service.trackFactDispatch(session, def, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_sub_fail',
      status: 'completed',
      content: [{ type: 'text', text: 'The subagent is working in the background (sessionID: ses_child_fail).' }],
    } as unknown as SessionUpdate)

    const t0 = Date.now()
    db.prepare(
      'INSERT INTO session_v2 (id, parent_id, title, agent, time_created, time_updated, time_idle, idle_outcome, time_busy) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run('ses_child_fail', 'ses_parent_1', 'Failing task', 'general', t0, t0 + 50, t0 + 50, 'failed', t0)
    db.prepare('INSERT INTO session_message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)')
      .run('msg_err', 'ses_child_fail', t0 + 50, JSON.stringify({ outcome: 'failed', error: { message: 'API key expired' } }))

    await until(() => service.subagentsFor('chat-1')[0]?.status === 'failed')
    const failedRow = service.subagentsFor('chat-1')[0]!
    expect(failedRow.error).toBe('API key expired')
    expect(events.some(e => e.type === 'agent/notice' && e.level === 'error' && e.text.includes('API key expired'))).toBe(true)
    service.disarmFactPolls(session)
  })

  it('recovers missing sessionID from parent_id in opencode.db and terminalizes synchronous task directly', async () => {
    const { xdg, dbPath, db } = makeTempDb()
    const def = openCodeDef({ XDG_DATA_HOME: xdg })
    const session = makeLiveSession()
    const hub = new EventHub()
    const service = new SubagentService({
      hub,
      sessions: () => [session],
      persistAgents: () => {},
      ambientTuning: () => ({ quietMs: 1_000, maxMs: 5_000 }),
    })
    service.registerAdapter(ctx => createOpenCodeSubagentAdapter({
      poll: {
        dbPath: () => dbPath,
        tuning: () => ({ agyLateOutputPollMs: 25 }) as unknown as Required<BridgeTuning>,
        silenceWindows: () => ({ silenceMs: 5_000, openToolCeilingMs: 10_000 }),
      },
      ctx,
    }))

    // Synchronous `task` without background marker completes directly on wire.
    service.trackFactDispatch(session, def, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_sync_task',
      title: 'Explore repo',
      kind: 'think',
      name: 'task',
      rawInput: { subagent_type: 'explore', description: 'Explore repo', prompt: 'Look around' },
    } as unknown as SessionUpdate)
    service.trackFactDispatch(session, def, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_sync_task',
      status: 'completed',
      content: [{ type: 'text', text: 'Done exploring.' }],
    } as unknown as SessionUpdate)
    expect(service.subagentsFor('chat-1').find(r => r.toolCallId === 'call_sync_task')?.status).toBe('completed')

    // Background `subagent` whose wire result omitted sessionID recovers via parent_id.
    const now = Date.now()
    db.prepare(
      'INSERT INTO session_v2 (id, parent_id, title, agent, time_created, time_updated, time_idle, idle_outcome, time_busy) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)',
    ).run('ses_recovered', 'ses_parent_1', 'Recovered child', 'general', now, now, now)

    service.trackFactDispatch(session, def, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_wireless',
      title: 'subagent',
      kind: 'think',
      name: 'subagent',
      rawInput: {},
    } as unknown as SessionUpdate)
    service.trackFactDispatch(session, def, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_wireless',
      status: 'completed',
      content: [{ type: 'text', text: 'The subagent is working in the background.' }],
    } as unknown as SessionUpdate)

    await until(() => service.subagentsFor('chat-1').find(r => r.toolCallId === 'call_wireless')?.childConversationId === 'ses_recovered')
    const recovered = service.subagentsFor('chat-1').find(r => r.toolCallId === 'call_wireless')!
    expect(recovered.status).toBe('running')
    expect(recovered.label).toBe('general · Recovered child')

    // Teardown terminalizes unfinished dispatches to unknown and disarms poll.
    service.terminalizeSessionDispatches(session, 'unknown')
    expect(service.subagentsFor('chat-1').find(r => r.toolCallId === 'call_wireless')?.status).toBe('unknown')
    service.disarmFactPolls(session)
  })

  it('returns an explicit unreadable notice when opencode.db or child session is missing', () => {
    const missing = readOpenCodeChildDetail('Z:/nonexistent/opencode.db', 'ses_missing')
    expect(missing.refreshable).toBe(true)
    expect(missing.entries).toHaveLength(1)
    expect(missing.entries[0]?.source).toBe('opencode-db')
    expect(missing.entries[0]?.update).toEqual({ notice: 'unreadable' })
  })

  it('keeps CodeBuddy parentToolCallId detail intact when agy + opencode adapters are registered, and reads data.tool / state.output', () => {
    const { dbPath, db } = makeTempDb()
    const t0 = Date.now()
    db.prepare(
      'INSERT INTO session_v2 (id, parent_id, title, agent, time_created, time_updated, time_idle, idle_outcome, time_busy) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run('ses_alt_shape', 'ses_parent_1', 'Alt', 'general', t0, t0, t0, 'succeeded', t0)
    db.prepare(
      'INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      'm1',
      'ses_alt_shape',
      0,
      'tool',
      'c1',
      t0,
      t0,
      JSON.stringify({ tool: 'grep', state: { status: 'completed', input: { pattern: 'foo' }, output: 'bar.ts:1' } }),
    )
    const altDetail = readOpenCodeChildDetail(dbPath, 'ses_alt_shape')
    expect(altDetail.entries).toHaveLength(1)
    expect((altDetail.entries[0]?.update as Record<string, unknown>).title).toBe('grep')
    expect((altDetail.entries[0]?.update as Record<string, unknown>).output).toBe('bar.ts:1')

    const session = makeLiveSession({ agentId: 'codebuddy' })
    session.transcript.append({
      sessionUpdate: 'tool_call',
      toolCallId: 'cb_dispatch',
      title: 'Agent',
      rawInput: { subagent_type: 'explore' },
      _meta: { 'codebuddy.ai/toolName': 'Agent', 'codebuddy.ai/isBackground': true },
    } as unknown as SessionUpdate)
    session.transcript.append({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'worker prose' },
      _meta: { 'codebuddy.ai/parentToolCallId': 'cb_dispatch' },
    } as unknown as SessionUpdate)

    const hub = new EventHub()
    const service = new SubagentService({
      hub,
      sessions: () => [session],
      persistAgents: () => {},
      ambientTuning: () => ({ quietMs: 1_000, maxMs: 5_000 }),
    })
    service.registerAdapter(ctx => createOpenCodeSubagentAdapter({ ctx }))
    service.trackSessionBackgroundDispatch(session, session.transcript.since(0)[0]!.update)

    const detail = service.subagentsDetail('chat-1', 'acp:cb_dispatch')
    expect(detail.entries).toHaveLength(2)
    expect((detail.entries[1]?.update as Record<string, unknown>)._meta).toEqual({
      'codebuddy.ai/parentToolCallId': 'cb_dispatch',
    })
  })

  it('tracks OpenCode background shell IDs, pins hasPendingBackgroundWork, and clears them on ambient teardown', () => {
    expect(parseOpenCodeShellId({
      content: [{ type: 'text', text: 'Command moved to the background (shell ID: sh_abc123)' }],
    })).toBe('sh_abc123')
    expect(parseOpenCodeShellId({
      _meta: { shellID: 'sh_meta_456' },
    })).toBe('sh_meta_456')
    expect(parseOpenCodeShellId({
      rawOutput: { metadata: { shellId: 'sh_raw_789' } },
    })).toBe('sh_raw_789')
    expect(parseOpenCodeShellId({
      content: [{ type: 'text', text: 'unrelated prose quoting shell ID: sh_prose_only' }],
    })).toBeUndefined()
    expect(parseOpenCodeShellId({ title: 'ordinary bash', status: 'completed' })).toBeUndefined()

    const def: AcpAgentDef = {
      id: 'opencode',
      title: 'OpenCode',
      command: 'opencode',
      args: ['acp'],
      env: {},
      cwd: tmpdir(),
      allowedCwdRoots: [tmpdir()],
    }
    const session = makeLiveSession()
    const hub = new EventHub()
    const service = new SubagentService({
      hub,
      sessions: () => [session],
      persistAgents: () => {},
      ambientTuning: () => ({ quietMs: 1_000, maxMs: 5_000 }),
    })
    service.registerAdapter(ctx => createOpenCodeSubagentAdapter({ ctx }))

    service.trackFactDispatch(session, def, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_shell_bg',
      title: 'bash',
      status: 'completed',
      content: [{ type: 'text', text: 'Command moved to the background (shell ID: sh_live_1)' }],
    } as unknown as SessionUpdate)

    expect(service.subagentsFor('chat-1')).toHaveLength(0)
    expect(session.backgroundShells?.has('sh_live_1')).toBe(true)
    expect(hasPendingBackgroundWork(session, 5_000, 5_000, 10_000)).toBe(true)

    clearAmbientState(session)
    expect(session.backgroundShells?.size ?? 0).toBe(0)
    expect(hasPendingBackgroundWork(session, 5_000, 5_000, 10_000)).toBe(false)

    // Child `<ses_...>:` shell tool call updates child counts and must NOT populate parent backgroundShells.
    service.trackFactDispatch(session, def, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_sub_parent',
      title: 'subagent',
      kind: 'think',
      name: 'subagent',
      rawInput: { agent: 'general', description: 'Run child shell' },
    } as unknown as SessionUpdate)
    service.trackFactDispatch(session, def, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_sub_parent',
      title: 'subagent',
      status: 'completed',
      rawInput: { agent: 'general', description: 'Run child shell' },
      content: [{ type: 'text', text: 'working in the background (sessionID: ses_child_sh)' }],
    } as unknown as SessionUpdate)
    service.trackFactDispatch(session, def, {
      sessionUpdate: 'tool_call',
      toolCallId: 'ses_child_sh:call_child_bash',
      title: 'bash',
      status: 'completed',
      _meta: { shellID: 'sh_child_only' },
      content: [{ type: 'text', text: 'Command moved to the background (shell ID: sh_child_only)' }],
    } as unknown as SessionUpdate)
    expect(session.backgroundShells?.has('sh_child_only') ?? false).toBe(false)
    expect(service.subagentsFor('chat-1')[0]?.counts.toolCalls).toBe(1)
  })
})
