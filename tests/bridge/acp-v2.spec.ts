import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { AcpLlmAdapter, BridgeManager } from '../../src/bridge.ts'
import { EventHub, dispatchRpc } from '../../src/impl.ts'
import { isAcpV2Agent, markAcpV2Agent, resetAcpProtocolHints } from '../../src/bridge/acp-v2-identity.ts'
import type { AcpEvent, StreamChunk, SubagentRecord } from '../../src/protocol.ts'
import { hostLoopTurn, until } from './harness.ts'

const MOCK_V2 = fileURLToPath(new URL('../mock-agent-v2.mjs', import.meta.url))
const workDir = mkdtempSync(join(tmpdir(), 'dsh-ntr-acp-v2-'))
const storage = join(workDir, 'state.json')
const hub = new EventHub()
const events: AcpEvent[] = []
hub.subscribe(event => { events.push(event) })
const def = {
  id: 'qoder-acp',
  title: 'Qoder (ACP v2)',
  command: process.execPath,
  args: [MOCK_V2],
  env: {},
  cwd: workDir,
  allowedCwdRoots: [workDir],
}
const autoDef = {
  ...def,
  id: 'auto-v2',
  title: 'Auto ACP v2',
}
const autoInitDef = {
  ...def,
  id: 'auto-v2-only',
  title: 'Auto ACP v2 (init reject)',
  args: [MOCK_V2, '--v2-only'],
}
const autoProbeDef = {
  ...def,
  id: 'auto-v2-probe',
  title: 'Auto ACP v2 (probe)',
}
const manager = new BridgeManager([def, autoDef, autoInitDef, autoProbeDef], hub, 500, storage)
const adapter = new AcpLlmAdapter(manager)

afterAll(async () => {
  await manager.shutdownAll()
  resetAcpProtocolHints()
  rmSync(workDir, { recursive: true, force: true })
})

function textOf(chunks: readonly StreamChunk[]): string {
  return chunks
    .filter((chunk): chunk is Extract<StreamChunk, { type: 'text-delta' }> => chunk.type === 'text-delta')
    .map(chunk => chunk.text)
    .join('')
}

function runTurn(dshSessionId: string, text: string) {
  return hostLoopTurn(adapter, {
    provider: 'acp',
    model: 'qoder-acp',
    sessionId: dshSessionId,
    messages: [{ role: 'user', content: [{ type: 'text', text }] }],
  }, 8)
}

function recordsFor(dshSessionId: string, childId = 'acp:launch-1', since = 0): SubagentRecord[] {
  return events
    .slice(since)
    .filter((event): event is Extract<AcpEvent, { type: 'subagents/record' }> =>
      event.type === 'subagents/record' && event.dshSessionId === dshSessionId && event.record.childId === childId)
    .map(event => event.record)
}

async function rpc<T>(endpoint: string, payload: unknown): Promise<T> {
  const answer = await dispatchRpc(manager, endpoint, payload)
  if (!answer.ok) throw new Error(JSON.stringify(answer.error))
  return answer.value as T
}

describe('ACP v2 agent (qoder-acp preset)', () => {
  it('streams the main answer with v2 config/mode translation and isolates native subagent traffic', async () => {
    const dshSessionId = 'dsh-v2-main'
    const since = events.length
    const { chunks } = await runTurn(dshSessionId, 'SUBAGENT please')
    const mainText = textOf(chunks)
    expect(mainText).toContain('V2:SUBAGENT please mode=default model=alpha')
    expect(mainText).not.toContain('CHILD-SECRET-TEXT')
    expect(mainText).not.toContain('CHILD-FINAL')
    expect(mainText).not.toContain('state_update')
    expect(mainText).not.toContain('subagent_update')
    expect(mainText).not.toContain('session_message')

    const frames = recordsFor(dshSessionId, 'acp:launch-1', since)
    expect(frames.map(frame => frame.status)).toEqual(['running', 'completed'])
    expect(frames[0]?.label).toBe('general-purpose · Audit the repo')
    expect(frames[0]?.type).toBe('general-purpose')
    const terminal = frames.at(-1)!
    expect(terminal.endedAt).toBeDefined()
    expect(terminal.error).toBeUndefined()
    expect(terminal.counts.updates).toBeGreaterThan(1)
    expect(terminal.counts.toolCalls).toBeGreaterThanOrEqual(1)
    expect(terminal.counts.textChars).toBeGreaterThan(0)
    expect(manager.subagentsFor(dshSessionId).map(row => row.status)).toEqual(['completed'])

    const detail = manager.subagentsDetail(dshSessionId, 'acp:launch-1')
    expect(detail.refreshable).toBe(true)
    const updates = detail.entries.map(entry => entry.update as Record<string, unknown>)
    expect(updates.some(update => update.toolCallId === 'launch-1'
      && update.sessionUpdate === 'tool_call_update'
      && (update.rawInput as Record<string, unknown> | undefined)?.subagent_type === 'general-purpose')).toBe(true)
    expect(updates.some(update => update.sessionUpdate === 'agent_message_chunk'
      && JSON.stringify(update.content).includes('CHILD-SECRET-TEXT'))).toBe(true)
    // The final reply arrives only via the mirrored session_message even after
    // the child streamed progress text; it must still reach the child detail.
    expect(updates.some(update => update.sessionUpdate === 'agent_message_chunk'
      && JSON.stringify(update.content).includes('CHILD-FINAL'))).toBe(true)
    expect(updates.some(update => update.toolCallId === 'child-tool-1' && update.status === 'completed')).toBe(true)

    await manager.setChatSessionMode(dshSessionId, 'yolo')
    const next = await runTurn(dshSessionId, 'HELLO')
    expect(textOf(next.chunks)).toContain('V2:HELLO mode=yolo model=alpha')
  }, 30_000)

  it('broadcasts v2 notices on the notice channel instead of dumping them into the answer', async () => {
    const dshSessionId = 'dsh-v2-notice'
    const since = events.length
    const { chunks } = await runTurn(dshSessionId, 'NOTICE please')
    const mainText = textOf(chunks)
    expect(mainText).toContain('V2:NOTICE please')
    expect(mainText).not.toContain('Qoder is retrying')
    const notices = events.slice(since).filter((event): event is Extract<AcpEvent, { type: 'agent/notice' }> =>
      event.type === 'agent/notice')
    expect(notices.some(notice => notice.text.includes('Qoder is retrying'))).toBe(true)
  }, 30_000)

  it('projects a text-only child reply from the mirrored session_message into the child detail', async () => {
    const dshSessionId = 'dsh-v2-textonly'
    const since = events.length
    const { chunks } = await runTurn(dshSessionId, 'SUBAGENT_TEXTONLY please')
    const mainText = textOf(chunks)
    expect(mainText).toContain('V2:SUBAGENT_TEXTONLY please')
    expect(mainText).not.toContain('CHILD-ONLY-REPLY')
    const frames = recordsFor(dshSessionId, 'acp:launch-2', since)
    expect(frames.map(frame => frame.status)).toEqual(['running', 'completed'])
    expect(frames.at(-1)?.counts.textChars).toBeGreaterThan(0)
    const detail = manager.subagentsDetail(dshSessionId, 'acp:launch-2')
    const updates = detail.entries.map(entry => entry.update as Record<string, unknown>)
    expect(updates.some(update => update.sessionUpdate === 'agent_message_chunk'
      && JSON.stringify(update.content).includes('CHILD-ONLY-REPLY'))).toBe(true)
  }, 30_000)

  it('translates v2 plan updates into the session plan view', async () => {
    const dshSessionId = 'dsh-v2-plan'
    const since = events.length
    const { chunks } = await runTurn(dshSessionId, 'PLAN please')
    expect(textOf(chunks)).toContain('V2:PLAN please')
    const planEvents = events.slice(since).filter((event): event is Extract<AcpEvent, { type: 'session/update' }> =>
      event.type === 'session/update' && (event.update as Record<string, unknown>).sessionUpdate === 'plan')
    expect(planEvents.length).toBeGreaterThan(0)
    const entries = (planEvents.at(-1)!.update as Record<string, unknown>).entries as Array<Record<string, unknown>>
    expect(entries[0]?.content).toBe('first step')
  }, 30_000)

  it('maps v2 auth and rate-limit turn errors onto the existing refusal envelopes', async () => {
    async function runFailure(text: string): Promise<{ sid: string; since: number; turnId: string }> {
      const started = await rpc<{ sessionId: string }>('session/start', { agentId: 'qoder-acp' })
      const sid = started.sessionId
      const since = events.length
      const prompt = await rpc<{ turnId: string }>('session/prompt', { sessionId: sid, text })
      await until(() => events.slice(since).some(event => event.type === 'turn/end' && event.turnId === prompt.turnId))
      return { sid, since, turnId: prompt.turnId }
    }

    const auth = await runFailure('AUTHFAIL please')
    const authEnd = events.slice(auth.since).find(event => event.type === 'turn/end' && event.turnId === auth.turnId)
    expect(authEnd).toMatchObject({ type: 'turn/end', errorKind: 'auth' })
    if (authEnd?.type === 'turn/end') expect(authEnd.error).toContain('is not authenticated')
    const authMeta = events.slice(auth.since).findLast(event => event.type === 'session/meta' && event.sessionId === auth.sid)
    if (authMeta?.type === 'session/meta') expect(authMeta.session.authRefusal?.message).toContain('authentication')

    const quota = await runFailure('QUOTA please')
    const quotaEnd = events.slice(quota.since).find(event => event.type === 'turn/end' && event.turnId === quota.turnId)
    expect(quotaEnd).toMatchObject({ type: 'turn/end', errorKind: 'quota' })
    const quotaMeta = events.slice(quota.since).findLast(event => event.type === 'session/meta' && event.sessionId === quota.sid)
    if (quotaMeta?.type === 'session/meta') expect(quotaMeta.session.quotaRefusal?.message).toContain('rate limiting')
  }, 30_000)

  it('round-trips v2 permission requests through the existing permission dock protocol', async () => {
    const started = await rpc<{ sessionId: string }>('session/start', { agentId: 'qoder-acp' })
    const sid = started.sessionId
    const since = events.length
    const prompt = await rpc<{ turnId: string }>('session/prompt', { sessionId: sid, text: 'ASK please' })
    await until(() => events.slice(since).some(event => event.type === 'permission/request'))
    const ask = events.slice(since).find((event): event is Extract<AcpEvent, { type: 'permission/request' }> => event.type === 'permission/request')!
    expect((ask.toolCall as Record<string, unknown>).toolCallId).toBe('perm-1')
    expect((ask.toolCall as Record<string, unknown>).title).toBe('Allow running command: echo hi')
    expect((ask.toolCall as Record<string, unknown>).rawInput).toEqual({ command: 'echo hi', cwd: expect.any(String) })
    // The reader must keep delivering frames while the card is open: a notice
    // and an assistant chunk sent before the answer both arrive, and the ask
    // stays pending until we respond.
    await until(() => events.slice(since).some(event => event.type === 'agent/notice' && event.text.includes('ASK-PENDING-NOTICE')))
    await until(() => events.slice(since).some(event => event.type === 'session/update'
      && JSON.stringify((event as Extract<AcpEvent, { type: 'session/update' }>).update).includes('ASK-WAITING')))
    expect(manager.pendingPermissionViews()).toHaveLength(1)
    await rpc('permission/respond', { requestId: ask.requestId, optionId: 'allow-once' })
    await until(() => events.slice(since).some(event => event.type === 'turn/end' && event.turnId === prompt.turnId))
    const answer = events.slice(since)
      .filter((event): event is Extract<AcpEvent, { type: 'session/update' }> => event.type === 'session/update')
      .map(event => event.update as Record<string, unknown>)
      .filter(update => update.sessionUpdate === 'agent_message_chunk')
      .map(update => (update.content as Record<string, unknown> | undefined)?.text)
      .join('')
    expect(answer).toContain('PERM:selected')
  }, 30_000)

  it('forwards session/cancel and settles the v2 turn as cancelled', async () => {
    const started = await rpc<{ sessionId: string }>('session/start', { agentId: 'qoder-acp' })
    const sid = started.sessionId
    const since = events.length
    const prompt = await rpc<{ turnId: string }>('session/prompt', { sessionId: sid, text: 'SLOW please' })
    await until(() => events.slice(since).some(event => event.type === 'session/update'
      && JSON.stringify((event as Extract<AcpEvent, { type: 'session/update' }>).update).includes('WORKING')))
    await rpc('session/cancel', { sessionId: sid })
    await until(() => events.slice(since).some(event => event.type === 'turn/end' && event.turnId === prompt.turnId))
    const end = events.slice(since).find((event): event is Extract<AcpEvent, { type: 'turn/end' }> =>
      event.type === 'turn/end' && event.turnId === prompt.turnId)
    expect(end?.stopReason).toBe('cancelled')
  }, 30_000)

  it('resumes through v2 session/resume and accepts replay frames arriving before the response', async () => {
    const dshSessionId = 'dsh-v2-resume'
    const first = await runTurn(dshSessionId, 'first prompt')
    expect(textOf(first.chunks)).toContain('V2:first prompt')
    const since = events.length
    expect(manager.releaseChatSession(dshSessionId)).toMatchObject({ status: 'released' })
    await until(() => events.slice(since).some(event => event.type === 'session/released'))
    const second = await runTurn(dshSessionId, 'second prompt')
    expect(textOf(second.chunks)).toContain('V2:second prompt')
    expect(textOf(second.chunks)).not.toContain('REPLAYED-USER-PROMPT')
    // Replayed user turns stay in the ACP transcript view (not the live chat).
    const transcripts = JSON.stringify(manager.chatTranscripts(dshSessionId))
    expect(transcripts).toContain('REPLAYED-USER-PROMPT')
    const updates = events.slice(since)
      .filter((event): event is Extract<AcpEvent, { type: 'session/update' }> => event.type === 'session/update')
      .map(event => event.update as Record<string, unknown>)
    expect(updates.some(update => update.sessionUpdate === 'agent_message_chunk'
      && JSON.stringify(update.content).includes('REPLAYED:'))).toBe(true)
    // The replayed frame is in the resumed transcript, not the new answer only.
    expect(manager.chatSessions(dshSessionId).some(row => row.released !== true)).toBe(true)
  }, 30_000)

  it('treats an agent $/cancel_request as withdrawal of the open permission ask and continues the turn', async () => {
    const dshSessionId = 'dsh-v2-ask-cancel'
    const since = events.length
    const { chunks } = await runTurn(dshSessionId, 'ASK_CANCEL please')
    const mainText = textOf(chunks)
    expect(mainText).toContain('PERMCANCEL:cancelled')
    const asks = events.slice(since).filter((event): event is Extract<AcpEvent, { type: 'permission/request' }> => event.type === 'permission/request')
    expect(asks).toHaveLength(1)
    expect((asks[0]?.toolCall as Record<string, unknown>).toolCallId).toBe('perm-cancel')
    const resolved = events.slice(since).filter((event): event is Extract<AcpEvent, { type: 'permission/resolved' }> => event.type === 'permission/resolved')
    expect(resolved).toHaveLength(1)
    expect(resolved[0]?.outcome).toEqual({ outcome: 'cancelled' })
    expect(manager.pendingPermissionViews()).toHaveLength(0)
  }, 30_000)

  it('round-trips a v2 form elicitation through the existing elicitation ledger', async () => {
    const dshSessionId = 'dsh-v2-form'
    const since = events.length
    const turn = runTurn(dshSessionId, 'FORM please')
    await until(() => events.slice(since).some(event => event.type === 'elicitation/request'))
    const ask = events.slice(since).find((event): event is Extract<AcpEvent, { type: 'elicitation/request' }> => event.type === 'elicitation/request')!
    expect(ask.fields[0]?.kind).toBe('single-select')
    await rpc('elicitation/respond', { requestId: ask.requestId, action: 'accept', content: { color: 'blue' } })
    const { chunks } = await turn
    expect(textOf(chunks)).toContain('FORM:accept:blue')
  }, 30_000)

  it('keeps a background subagent running past the launch ack and completes it on child idle', async () => {
    const dshSessionId = 'dsh-v2-background'
    const since = events.length
    const { chunks } = await runTurn(dshSessionId, 'SUBAGENT_BACKGROUND please')
    expect(textOf(chunks)).toContain('V2:SUBAGENT_BACKGROUND please')
    await until(() => recordsFor(dshSessionId, 'acp:launch-bg', since).some(frame => frame.status === 'completed'), 10_000)
    const frames = recordsFor(dshSessionId, 'acp:launch-bg', since)
    expect(frames.map(frame => frame.status)).toEqual(['running', 'completed'])
    const row = manager.subagentsFor(dshSessionId).find(entry => entry.childId === 'acp:launch-bg')
    expect(row?.counts.toolCalls).toBeGreaterThanOrEqual(1)
    expect(row?.counts.textChars).toBeGreaterThanOrEqual('BG-FINAL'.length)
    const detail = manager.subagentsDetail(dshSessionId, 'acp:launch-bg')
    expect(JSON.stringify(detail.entries)).toContain('BG-FINAL')
  }, 30_000)

  it('counts a mirrored child reply that arrives after the child idle terminal frame', async () => {
    const dshSessionId = 'dsh-v2-late-reply'
    const { chunks } = await runTurn(dshSessionId, 'SUBAGENT_LATE_REPLY please')
    expect(textOf(chunks)).toContain('V2:SUBAGENT_LATE_REPLY please')
    const row = manager.subagentsFor(dshSessionId).find(entry => entry.childId === 'acp:launch-late')
    expect(row?.status).toBe('completed')
    expect(row?.counts.textChars).toBe('LATE-CHILD-REPLY'.length)
    const detail = manager.subagentsDetail(dshSessionId, 'acp:launch-late')
    expect(JSON.stringify(detail.entries)).toContain('LATE-CHILD-REPLY')
  }, 30_000)


  it('maps terminal updates to the tool call learned from its terminal content reference', async () => {
    const dshSessionId = 'dsh-v2-terminal'
    const since = events.length
    const { chunks } = await runTurn(dshSessionId, 'TERMINAL please')
    expect(textOf(chunks)).toContain('V2:TERMINAL please')
    const updates = events.slice(since)
      .filter((event): event is Extract<AcpEvent, { type: 'session/update' }> => event.type === 'session/update')
      .map(event => event.update as Record<string, unknown>)
    expect(updates.some(update => update.sessionUpdate === 'tool_call_update'
      && update.toolCallId === 'bash-call'
      && update.rawOutput === 'hi from terminal\n')).toBe(true)
    expect(updates.some(update => update.toolCallId === 'term-9')).toBe(false)
  }, 30_000)

  it('auto-negotiates ACP v2 for an untagged custom agent when v1 sessions are rejected', async () => {
    const dshSessionId = 'dsh-auto-v2'
    const first = await hostLoopTurn(adapter, {
      provider: 'acp', model: 'auto-v2', sessionId: dshSessionId,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'AUTO please' }] }],
    }, 8)
    expect(textOf(first.chunks)).toContain('V2:AUTO please')
    expect(isAcpV2Agent({ id: 'auto-v2' })).toBe(true)
    // The negotiated protocol hint makes the next session start on v2 directly.
    const second = await hostLoopTurn(adapter, {
      provider: 'acp', model: 'auto-v2', sessionId: 'dsh-auto-v2-second',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'SECOND please' }] }],
    }, 8)
    expect(textOf(second.chunks)).toContain('V2:SECOND please')
  }, 30_000)

  it('auto-negotiates ACP v2 when the v1 initialize is rejected as an unsupported protocol version', async () => {
    const { chunks } = await hostLoopTurn(adapter, {
      provider: 'acp', model: 'auto-v2-only', sessionId: 'dsh-auto-v2-init',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'INITV2 please' }] }],
    }, 8)
    expect(textOf(chunks)).toContain('V2:INITV2 please')
    expect(isAcpV2Agent({ id: 'auto-v2-only' })).toBe(true)
  }, 30_000)


  it('re-negotiates ACP v2 when resuming after the runtime hint was lost', async () => {
    const dshSessionId = 'dsh-auto-v2-resume'
    const first = await hostLoopTurn(adapter, {
      provider: 'acp', model: 'auto-v2', sessionId: dshSessionId,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'FIRST please' }] }],
    }, 8)
    expect(textOf(first.chunks)).toContain('V2:FIRST please')
    resetAcpProtocolHints()
    const since = events.length
    manager.releaseChatSession(dshSessionId)
    await until(() => events.slice(since).some(event => event.type === 'session/released'))
    const second = await hostLoopTurn(adapter, {
      provider: 'acp', model: 'auto-v2', sessionId: dshSessionId,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'RESUMED please' }] }],
    }, 8)
    expect(textOf(second.chunks)).toContain('V2:RESUMED please')
    expect(isAcpV2Agent({ id: 'auto-v2' })).toBe(true)
    // The v1 load attempt retried internally on v2: no false resume-failed park/release log.
    expect(events.slice(since).some(event => event.type === 'session/released' && event.cause === 'resume-failed')).toBe(false)
  }, 30_000)


  it('auto-negotiates ACP v2 during a model catalog probe for an untagged agent', async () => {
    resetAcpProtocolHints()
    const result = await manager.probeAgentModels('auto-v2-probe')
    expect(result.agentId).toBe('auto-v2-probe')
    expect(isAcpV2Agent({ id: 'auto-v2-probe' })).toBe(true)
  }, 30_000)

  it('caches negotiated v2 hints by agent id and invalidates them when the launch command changes', () => {
    resetAcpProtocolHints()
    const custom = { id: 'hint-check', command: 'adapter-one', args: ['--acp'] }
    expect(isAcpV2Agent(custom)).toBe(false)
    expect(isAcpV2Agent({ id: 'hint-check' })).toBe(false)
    markAcpV2Agent(custom)
    expect(isAcpV2Agent(custom)).toBe(true)
    expect(isAcpV2Agent({ id: 'hint-check' })).toBe(true)
    expect(isAcpV2Agent({ ...custom, command: 'adapter-two' })).toBe(false)
    resetAcpProtocolHints()
  })
})
