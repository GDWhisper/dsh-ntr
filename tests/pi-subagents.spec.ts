/**
 * Pi (`pi-acp` + `pi-subagents`) observational subagent adapter tests:
 * wire parsers, async/sync/resume/wait lifecycle, restart reactivation,
 * read-only `status.json` polling, bounded `run-0/session.jsonl` detail reads,
 * `subagent-notify` parent JSONL late-output wakeups, and `agy` guard check.
 */
import { appendFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAgySubagentAdapter } from '../src/bridge/agy-subagents.ts'
import { PiLateOutputService } from '../src/bridge/pi-late-output.ts'
import { readPiChildDetail } from '../src/bridge/pi-subagent-detail.ts'
import {
  findPiAsyncRunDir,
  findPiChildSessionFile,
  findPiParentSessionFile,
  parsePiSubagentAsyncLaunch,
  parsePiSubagentResume,
  parsePiSubagentWait,
  parsePiToolName,
  readPiRunSnapshot,
  stripPiChildPrefix,
} from '../src/bridge/pi-subagents-files.ts'
import { createPiSubagentAdapter } from '../src/bridge/pi-subagents.ts'
import { SubagentService } from '../src/bridge/subagent-service.ts'
import { clearAmbientState, hasPendingBackgroundWork } from '../src/bridge/turn-facts.ts'
import type { LiveSession } from '../src/bridge/live-session.ts'
import type { BridgeTuning } from '../src/bridge/types.ts'
import { EventHub, Transcript } from '../src/impl.ts'
import { isPiCommand, type AcpAgentDef, type AcpEvent, type SubagentRecord } from '../src/protocol.ts'

const RUN_1 = '53020dfe-6604-4008-90f6-4875e3ab3f93'
const RUN_2 = '52a98340-1608-43c7-ba8a-a97ba63aca47'
const RUN_3 = '9bbbf0d9-a03b-4c84-aecd-1a31a024c137'
const PARENT_ACP_ID = '01a2c4b2-96f4-746c-8d44-407bb2fa3381'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn()
})

function makeTempDir(prefix = 'dsh-ntr-pi-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => { rmSync(dir, { recursive: true, force: true }) })
  return dir
}

function piDef(env?: Record<string, string>): AcpAgentDef {
  return {
    id: 'pi',
    command: 'pi-acp',
    args: [],
    cwd: 'M:/repo',
    allowedCwdRoots: ['M:/repo'],
    ...(env === undefined ? {} : { env }),
  }
}

function makeLiveSession(patch: Partial<LiveSession> = {}): LiveSession {
  return {
    sessionId: 'ses-pi-bridge-1',
    acpSessionId: PARENT_ACP_ID,
    agentId: 'pi',
    cwd: 'M:/repo',
    lifecycle: 'live',
    running: false,
    activeToolCalls: new Set<string>(),
    transcript: new Transcript(500),
    dshSessionId: 'chat-pi-1',
    ...patch,
  } as unknown as LiveSession
}

function defaultTuning(patch: Partial<BridgeTuning> = {}): Required<BridgeTuning> {
  return {
    startupTimeoutMs: 60_000,
    permissionTimeoutMs: 300_000,
    elicitationTimeoutMs: 0,
    idleTimeoutMs: 1_800_000,
    permissionTimeoutMode: 'wait',
    cancelFallbackMs: 15_000,
    staleCancelRetryDelayMs: 600,
    staleCancelMaxRetries: 2,
    turnStallMs: 600_000,
    turnStallToolMs: 1_800_000,
    turnStallTickMs: 30_000,
    ambientQuietMs: 10_000,
    ambientMaxMs: 120_000,
    ambientStaleMs: 300_000,
    backgroundTaskMaxMs: 600_000,
    backgroundTaskToolMs: 2_400_000,
    backgroundOpenToolCeilingMs: 7_200_000,
    backgroundTaskCeilingMs: 0,
    backgroundParkedGraceMs: 30_000,
    backgroundHoldWorkerPhase: false,
    agyLateOutput: true,
    agyLateOutputPollMs: 20,
    agyLateOutputQuietMs: 50,
    agyLateOutputMaxMs: 300,
    agyLateOutputCeilingMs: 0,
    ...patch,
  }
}

function makeRunDir(root: string, runId: string, status: Record<string, unknown>, proc?: Record<string, unknown>): string {
  const dir = join(root, 'pi-subagents-user-test', 'async-subagent-runs', runId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'status.json'), JSON.stringify(status), 'utf8')
  if (proc !== undefined) writeFileSync(join(dir, 'process-terminal.json'), JSON.stringify(proc), 'utf8')
  return dir
}

describe('pi matcher & pure wire parsers', () => {
  it('matches pi-acp command variants and rejects bare pi / other agents', () => {
    expect(isPiCommand({ command: 'pi-acp', args: [] })).toBe(true)
    expect(isPiCommand({ command: 'D:\\nvm4w\\nodejs\\pi-acp.cmd', args: [] })).toBe(true)
    expect(isPiCommand({ command: '/usr/local/bin/pi-acp', args: ['--verbose'] })).toBe(true)
    expect(isPiCommand({ command: 'pi', args: [] })).toBe(false)
    expect(isPiCommand({ command: 'opencode', args: ['acp'] })).toBe(false)
    expect(isPiCommand({ command: 'agy', args: ['acp'] })).toBe(false)
  })

  it('parses tool names, async launch, resume, wait, and child prefix', () => {
    expect(parsePiToolName({ title: 'subagent' })).toBe('subagent')
    expect(parsePiToolName({ title: 'subagent_resume' })).toBe('subagent_resume')
    expect(parsePiToolName({ title: 'subagent_wait' })).toBe('subagent_wait')
    expect(parsePiToolName({ title: 'bash' })).toBeUndefined()

    expect(parsePiSubagentAsyncLaunch(
      `Run fan-out: 1/64 used, 63 remaining\nAsync: reviewer [${RUN_1}]\nDetached. Completion wakes you`,
    )).toEqual({ agent: 'reviewer', runId: RUN_1 })

    const resumeText = [
      `Revived async subagent from ${RUN_1}.`,
      `Revived run: ${RUN_2}`,
      'Agent: reviewer',
      `Session: C:\\pi\\${RUN_1}\\run-0\\session.jsonl`,
      `Async dir: C:\\temp\\async-subagent-runs\\${RUN_2}`,
    ].join('\n')
    expect(parsePiSubagentResume(resumeText)).toEqual({
      mode: 'async',
      fromRunId: RUN_1,
      runId: RUN_2,
      agent: 'reviewer',
      sessionFile: `C:\\pi\\${RUN_1}\\run-0\\session.jsonl`,
      asyncDir: `C:\\temp\\async-subagent-runs\\${RUN_2}`,
    })

    expect(parsePiSubagentWait(
      `Waited 9m49s for run "${RUN_1}"; done. Outcome: 1 complete.`,
    )).toEqual({ runId: RUN_1, outcome: '1 complete.', terminal: 'completed' })
    expect(parsePiSubagentWait(
      `Waited 25.0s for run "${RUN_2}"; done. Outcome: 1 failed.`,
    )).toEqual({ runId: RUN_2, outcome: '1 failed.', terminal: 'failed' })
    expect(parsePiSubagentWait(
      `Waited 10.0s for run "${RUN_3}"; done. Outcome: 1 complete, 0 failed.`,
    )).toEqual({ runId: RUN_3, outcome: '1 complete, 0 failed.', terminal: 'completed' })

    expect(stripPiChildPrefix(`pi:${RUN_1}`)).toBe(RUN_1)
    expect(stripPiChildPrefix('pi:../evil')).toBeUndefined()
    expect(stripPiChildPrefix('ses_abc')).toBeUndefined()
  })

  it('parses ISO-8601 timestamps in status.json and ignores observed exit without exitCode', () => {
    const base = makeTempDir()
    const runDir = makeRunDir(base, RUN_1, {
      runId: RUN_1,
      state: 'running',
      startedAt: '2026-12-30T08:00:00.000Z',
      lastActivityAt: '2026-12-30T08:01:00.000Z',
    }, { state: 'observed', instances: [] })
    const snap = readPiRunSnapshot(runDir)
    expect(snap?.startedAt).toBe(Date.parse('2026-12-30T08:00:00.000Z'))
    expect(snap?.lastActivityAt).toBe(Date.parse('2026-12-30T08:01:00.000Z'))
    expect(snap?.terminal).toBeUndefined()
    expect(snap?.processObserved).toBe(true)
  })
})

describe('pi file discovery & child detail reader', () => {
  it('discovers parent/child session files and async run snapshots', () => {
    const base = makeTempDir()
    const agentDir = join(base, 'agent')
    const proj = join(agentDir, 'sessions', '--M--repo--')
    const parentStem = `2026-12-30T02-06-08-116Z_${PARENT_ACP_ID}`
    const parentFile = join(proj, `${parentStem}.jsonl`)
    const childFile = join(proj, parentStem, RUN_1, 'run-0', 'session.jsonl')
    mkdirSync(join(proj, parentStem, RUN_1, 'run-0'), { recursive: true })
    writeFileSync(parentFile, '{}\n', 'utf8')
    writeFileSync(childFile, [
      JSON.stringify({ type: 'model_change', provider: 'magpie', modelId: 'kimi', timestamp: '2026-12-30T08:15:26Z' }),
      JSON.stringify({ type: 'message', timestamp: '2026-12-30T08:15:27Z', message: { role: 'user', content: [{ type: 'text', text: 'Review diff' }] } }),
      '{bad json line',
      JSON.stringify({ type: 'message', timestamp: '2026-12-30T08:15:30Z', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Checking...' }, { type: 'toolCall', name: 'read', arguments: { path: 'a.ts' } }] } }),
      JSON.stringify({ type: 'message', timestamp: '2026-12-30T08:15:31Z', message: { role: 'toolResult', toolName: 'read', isError: false, content: [{ type: 'text', text: 'file body' }] } }),
      JSON.stringify({ type: 'message', timestamp: '2026-12-30T08:15:35Z', message: { role: 'assistant', content: [{ type: 'text', text: 'OK to merge' }] } }),
    ].join('\n') + '\n', 'utf8')

    expect(findPiParentSessionFile(agentDir, PARENT_ACP_ID)).toBe(parentFile)
    expect(findPiChildSessionFile(agentDir, PARENT_ACP_ID, RUN_1)).toBe(childFile)

    const detail = readPiChildDetail(childFile)
    expect(detail.refreshable).toBe(true)
    expect(detail.entries.every(e => e.source === 'pi-transcript')).toBe(true)
    expect(detail.entries.some(e => (e.update as Record<string, unknown>).kind === 'user')).toBe(true)
    expect(detail.entries.some(e => (e.update as Record<string, unknown>).kind === 'reasoning')).toBe(true)
    expect(detail.entries.some(e => (e.update as Record<string, unknown>).kind === 'tool' && (e.update as Record<string, unknown>).output === 'file body')).toBe(true)
    expect(detail.entries.some(e => (e.update as Record<string, unknown>).text === 'OK to merge')).toBe(true)
    expect(detail.entries.some(e => (e.update as Record<string, unknown>).notice === 'bad_lines')).toBe(true)

    // Actively-appended file with an incomplete trailing line must not report bad_lines.
    const liveFile = join(base, 'live.jsonl')
    writeFileSync(
      liveFile,
      `${JSON.stringify({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'line1' }] } })}\n{"type":"mess`,
      'utf8',
    )
    const liveDetail = readPiChildDetail(liveFile)
    expect(liveDetail.entries.some(e => (e.update as Record<string, unknown>).notice === 'bad_lines')).toBe(false)
    expect(liveDetail.entries.some(e => (e.update as Record<string, unknown>).text === 'line1')).toBe(true)

    const missing = readPiChildDetail(join(base, 'missing.jsonl'))
    expect(missing.refreshable).toBe(true)
    expect((missing.entries[0]?.update as Record<string, unknown>).notice).toBe('unreadable')

    const runDir = makeRunDir(base, RUN_1, {
      runId: RUN_1,
      state: 'failed',
      error: '429 weekly_credit_limit',
      startedAt: 1000,
      endedAt: 5000,
      turnCount: 3,
      toolCount: 7,
      steps: [{ agent: 'reviewer', label: 'audit diff', sessionFile: childFile }],
    }, { state: 'observed', instances: [{ exitCode: 0 }] })
    expect(findPiAsyncRunDir(RUN_1, { tempRoots: [base] })).toBe(runDir)
    expect(readPiRunSnapshot(runDir)).toMatchObject({
      runId: RUN_1,
      terminal: 'failed',
      error: '429 weekly_credit_limit',
      turnCount: 3,
      toolCount: 7,
      agent: 'reviewer',
      sessionFile: childFile,
      processObserved: true,
    })
  })
})

describe('PiSubagentAdapter lifecycle & polling', () => {
  it('tracks async launch, polls status.json to completion, keeps agy detail guard clean', async () => {
    const base = makeTempDir()
    const agentDir = join(base, 'agent')
    const runDir = makeRunDir(base, RUN_1, {
      runId: RUN_1,
      state: 'running',
      startedAt: Date.now(),
      lastActivityAt: Date.now(),
      turnCount: 1,
      toolCount: 2,
      steps: [{ agent: 'reviewer', sessionFile: join(base, 'child.jsonl') }],
    })
    writeFileSync(join(base, 'child.jsonl'), JSON.stringify({
      type: 'message',
      message: { role: 'assistant', content: [{ type: 'text', text: 'working' }] },
    }) + '\n', 'utf8')

    const events: AcpEvent[] = []
    const hub = new EventHub()
    hub.subscribe(ev => { events.push(ev) })
    const session = makeLiveSession()
    const svc = new SubagentService(
      {
        hub,
        sessions: () => [session],
        persistAgents: () => {},
        ambientTuning: () => ({ quietMs: 50, maxMs: 500 }),
      },
      undefined,
      undefined,
      {
        agentDir: () => agentDir,
        tuning: () => defaultTuning({ agyLateOutputPollMs: 15 }),
        silenceWindows: () => ({ silenceMs: 5_000, openToolCeilingMs: 10_000 }),
      },
    )
    const agyAdapter = createAgySubagentAdapter({
      ctx: {
        noteRecords: () => {},
        reportCatalog: () => false,
        broadcastNotice: () => {},
      },
    })

    // 1. tool_call opens pending row
    svc.trackFactDispatch(session, piDef(), {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_async_1',
      title: 'subagent',
      status: 'pending',
      rawInput: { agent: 'reviewer', label: 'review delta' },
    } as unknown as SessionUpdate)

    // 2. tool_call_update with Async: [...] keeps running (does NOT complete on wire ack)
    svc.trackFactDispatch(session, piDef(), {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_async_1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: `Async: reviewer [${RUN_1}]\nDetached.` } }],
    } as unknown as SessionUpdate)

    // Seed explicit asyncDir via resume? Instead verify via subagent_resume into runDir:
    svc.trackFactDispatch(session, piDef(), {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_resume_1',
      title: 'subagent_resume',
      status: 'completed',
      content: [{
        type: 'content',
        content: {
          type: 'text',
          text: `Revived async subagent from ${RUN_1}.\nRevived run: ${RUN_1}\nAgent: reviewer\nSession: ${join(base, 'child.jsonl')}\nAsync dir: ${runDir}`,
        },
      }],
    } as unknown as SessionUpdate)

    expect(hasPendingBackgroundWork(session, 5_000, 10_000, Date.now())).toBe(true)

    const piRecord: SubagentRecord = {
      childId: 'acp:call_async_1',
      dshSessionId: 'chat-pi-1',
      toolCallId: 'call_async_1',
      label: 'reviewer · review delta',
      childConversationId: `pi:${RUN_1}`,
      status: 'running',
      startedAt: 1,
      lastActivityAt: 2,
      counts: { updates: 0, toolCalls: 0, textChars: 0 },
    }
    expect(agyAdapter.detail([session], piRecord, 'call_async_1')).toBeUndefined()

    const detail = svc.subagentsDetail('chat-pi-1', 'acp:call_async_1')
    expect(detail.refreshable).toBe(true)
    expect(detail.entries[0]?.source).toBe('pi-transcript')

    // 3. Flip status.json to complete and wait for poller to terminalize
    writeFileSync(join(runDir, 'status.json'), JSON.stringify({
      runId: RUN_1,
      state: 'complete',
      startedAt: Date.now() - 1_000,
      endedAt: Date.now(),
      turnCount: 4,
      toolCount: 9,
      steps: [{ agent: 'reviewer', sessionFile: join(base, 'child.jsonl') }],
    }), 'utf8')

    await vi.waitFor(() => {
      const latest = events
        .filter((e): e is Extract<AcpEvent, { type: 'subagents/record' }> => e.type === 'subagents/record')
        .at(-1)
      expect(latest?.record.status).toBe('completed')
      expect(latest?.record.counts.toolCalls).toBe(9)
    }, { timeout: 1_000 })

    clearAmbientState(session)
  })

  it('tracks sync subagent, ignores failed resume validation, reactivates persisted record, and handles subagent_wait', () => {
    const records: SubagentRecord[] = []
    const persisted: SubagentRecord[] = [{
      childId: 'acp:call_old',
      dshSessionId: 'chat-pi-1',
      toolCallId: 'call_old',
      label: 'reviewer · old review',
      type: 'reviewer',
      childConversationId: `pi:${RUN_3}`,
      status: 'completed',
      startedAt: 100,
      lastActivityAt: 200,
      endedAt: 200,
      counts: { updates: 5, toolCalls: 12, textChars: 0 },
    }]
    const notices: Array<{ level: string; text: string }> = []
    const session = makeLiveSession()
    const adapter = createPiSubagentAdapter({
      ctx: {
        noteRecords: rows => { records.push(...rows) },
        reportCatalog: () => true,
        broadcastNotice: (_s, level, text) => { notices.push({ level, text }) },
        recordForChild: (dshId, childId) => persisted.find(r => r.dshSessionId === dshId && r.childConversationId === childId),
      },
    })

    // Sync subagent completes directly on wire ack
    adapter.recognize(session, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_sync_1',
      title: 'subagent',
      status: 'pending',
      rawInput: { agent: 'reviewer', label: 'quick check' },
    } as unknown as SessionUpdate, {} as never)
    adapter.recognize(session, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_sync_1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: '## Review\nLooks good.' } }],
    } as unknown as SessionUpdate, {} as never)
    expect(records.at(-1)?.status).toBe('completed')

    // Validation error on subagent_resume does not touch persisted row
    adapter.recognize(session, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_bad_resume',
      title: 'subagent_resume',
      status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: 'Validation failed: async: unknown field' } }],
    } as unknown as SessionUpdate, {} as never)
    expect(records.some(r => r.toolCallId === 'call_old')).toBe(false)

    // Valid subagent_resume rebuilds persisted row and reactivates it
    const resumeUpdate = {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_resume_ok',
      title: 'subagent_resume',
      status: 'completed',
      content: [{
        type: 'content',
        content: {
          type: 'text',
          text: `Revived foreground subagent from ${RUN_3}.\nRevived run: ${RUN_2}\nAgent: reviewer`,
        },
      }],
    } as unknown as SessionUpdate
    adapter.recognize(session, resumeUpdate, {} as never)
    expect(records.at(-1)).toMatchObject({ toolCallId: 'call_old', status: 'running' })
    expect(records.at(-1)?.reactivatedAt).toBeTypeOf('number')

    // Stale subagent_wait naming the old RUN_3 must NOT close the resumed RUN_2.
    adapter.recognize(session, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_wait_stale',
      title: 'subagent_wait',
      status: 'completed',
      content: [{
        type: 'content',
        content: { type: 'text', text: `Waited 1.0s for run "${RUN_3}"; done. Outcome: 1 failed.` },
      }],
    } as unknown as SessionUpdate, {} as never)
    expect(records.at(-1)).toMatchObject({ toolCallId: 'call_old', status: 'running' })

    // subagent_wait failure terminalizes the active resumed run
    adapter.recognize(session, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_wait_1',
      title: 'subagent_wait',
      status: 'completed',
      content: [{
        type: 'content',
        content: { type: 'text', text: `Waited 35.3s for run "${RUN_2}"; done. Outcome: 1 failed.` },
      }],
    } as unknown as SessionUpdate, {} as never)
    expect(records.at(-1)).toMatchObject({ toolCallId: 'call_old', status: 'failed' })
    expect(notices.some(n => n.level === 'error' && n.text.includes('failed'))).toBe(true)

    // Replaying the same subagent_resume callId must NOT re-open the terminal row
    adapter.recognize(session, resumeUpdate, {} as never)
    expect(records.at(-1)?.status).toBe('failed')
  })

  it('ignores tool frames during session/load history replay', () => {
    const records: SubagentRecord[] = []
    const session = makeLiveSession({ loadingHistory: true })
    const adapter = createPiSubagentAdapter({
      ctx: {
        noteRecords: rows => { records.push(...rows) },
        reportCatalog: () => true,
        broadcastNotice: () => {},
      },
    })
    adapter.recognize(session, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_replay_1',
      title: 'subagent',
      status: 'pending',
    } as unknown as SessionUpdate, {} as never)
    expect(records).toHaveLength(0)
  })
})

describe('PiLateOutputService (subagent-notify tail)', () => {
  it('delivers only new subagent-notify messages, skips pending duplicates and dedupes by id', async () => {
    const base = makeTempDir()
    const agentDir = join(base, 'agent')
    const proj = join(agentDir, 'sessions', '--M--repo--')
    mkdirSync(proj, { recursive: true })
    const parentFile = join(proj, `2026-12-30T02-06-08-116Z_${PARENT_ACP_ID}.jsonl`)
    writeFileSync(parentFile, JSON.stringify({
      type: 'custom_message',
      customType: 'subagent-notify',
      id: 'old-1',
      content: 'Background task completed: old',
    }) + '\n', 'utf8')

    const delivered: Array<{ text: string; failure: boolean }> = []
    const session = makeLiveSession()
    const service = new PiLateOutputService({
      agentDir: () => agentDir,
      tuning: () => defaultTuning({ agyLateOutputPollMs: 15, agyLateOutputMaxMs: 2_000 }),
      host: {
        defOf: () => piDef({ PI_CODING_AGENT_DIR: agentDir }),
        isBusy: () => false,
        deliver: (_s, text, failure) => {
          delivered.push({ text, failure: failure === true })
          return true
        },
      },
    })

    service.arm(session, Date.now())
    expect(service.isWatching(session)).toBe(true)

    appendFileSync(parentFile, [
      JSON.stringify({ type: 'custom', customType: 'subagent-notify-pending', id: 'p-1', data: { message: { content: 'dup' } } }),
      JSON.stringify({ type: 'custom_message', customType: 'subagent-notify', id: 'new-1', content: 'Background task completed: **reviewer**\nOK' }),
      JSON.stringify({ type: 'custom_message', customType: 'subagent-notify', id: 'new-1', content: 'Background task completed: **reviewer**\nOK' }),
      JSON.stringify({ type: 'custom_message', customType: 'subagent-notify', id: 'new-2', content: 'Background task failed: **reviewer**\nError: boom' }),
    ].join('\n') + '\n', 'utf8')

    await vi.waitFor(() => {
      expect(delivered).toHaveLength(2)
    }, { timeout: 1_000 })
    expect(delivered[0]).toEqual({ text: 'Background task completed: **reviewer**\nOK', failure: false })
    expect(delivered[1]).toEqual({ text: 'Background task failed: **reviewer**\nError: boom', failure: true })

    service.disarm(session)
    expect(service.isWatching(session)).toBe(false)
  })

  it('skips an oversized (>2 MiB) single JSONL line and still delivers later notifies', async () => {
    const base = makeTempDir()
    const agentDir = join(base, 'agent')
    const proj = join(agentDir, 'sessions', '--M--repo--')
    mkdirSync(proj, { recursive: true })
    const parentFile = join(proj, `2026-12-30T02-06-08-116Z_${PARENT_ACP_ID}.jsonl`)
    writeFileSync(parentFile, '', 'utf8')

    const delivered: string[] = []
    const session = makeLiveSession()
    const service = new PiLateOutputService({
      agentDir: () => agentDir,
      tuning: () => defaultTuning({ agyLateOutputPollMs: 15, agyLateOutputMaxMs: 2_000 }),
      host: {
        defOf: () => piDef({ PI_CODING_AGENT_DIR: agentDir }),
        isBusy: () => false,
        deliver: (_s, text) => {
          delivered.push(text)
          return true
        },
      },
    })

    service.arm(session, Date.now())
    const huge = JSON.stringify({ type: 'message', blob: 'x'.repeat(2 * 1024 * 1024 + 512) })
    const notify = JSON.stringify({
      type: 'custom_message',
      customType: 'subagent-notify',
      id: 'after-huge',
      content: [{ type: 'text', text: 'Background task completed: after huge line' }],
    })
    appendFileSync(parentFile, `${huge}\n${notify}\n`, 'utf8')

    await vi.waitFor(() => {
      expect(delivered).toEqual(['Background task completed: after huge line'])
    }, { timeout: 1_500 })
    service.disarm(session)
  })

  it('expires watch when a stuck non-terminal dispatch falls outside silenceWindows', async () => {
    const base = makeTempDir()
    const agentDir = join(base, 'agent')
    const proj = join(agentDir, 'sessions', '--M--repo--')
    mkdirSync(proj, { recursive: true })
    const parentFile = join(proj, `2026-12-30T02-06-08-116Z_${PARENT_ACP_ID}.jsonl`)
    writeFileSync(parentFile, '', 'utf8')

    const session = makeLiveSession({
      subagentFacts: new Map([['pi', new Map([['call_stuck', {
        toolCallId: 'call_stuck',
        status: 'running',
        completed: false,
        detached: true,
        sawWorkerUpdate: false,
        catalogReported: false,
        catalogLabel: 'reviewer',
        catalogLabelIdentified: true,
        startedAt: 1,
        lastActivityAt: 1,
        counts: { updates: 0, toolCalls: 0, textChars: 0 },
      }]])]]),
    })
    const service = new PiLateOutputService({
      agentDir: () => agentDir,
      tuning: () => defaultTuning({ agyLateOutputPollMs: 15, agyLateOutputMaxMs: 60 }),
      silenceWindows: () => ({ silenceMs: 100, openToolCeilingMs: 200 }),
      host: {
        defOf: () => piDef({ PI_CODING_AGENT_DIR: agentDir }),
        isBusy: () => false,
        deliver: () => true,
      },
    })

    service.arm(session, Date.now())
    expect(service.isWatching(session)).toBe(true)
    await vi.waitFor(() => {
      expect(service.isWatching(session)).toBe(false)
    }, { timeout: 1_000 })
  })
})
