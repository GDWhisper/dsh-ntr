import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpLlmAdapter, BridgeManager } from '../../src/bridge.ts'
import { createDrainLedger, retireDrain } from '../../src/bridge/drain-record.ts'
import type { LiveSession } from '../../src/bridge/live-session.ts'
import { SubagentService } from '../../src/bridge/subagent-service.ts'
import { clearAmbientState, hasPendingBackgroundWork } from '../../src/bridge/turn-facts.ts'
import { EventHub, Transcript } from '../../src/impl.ts'
import type { AcpAgentDef, AcpEvent, GenerateMessage, StreamChunk } from '../../src/protocol.ts'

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

function makeGenericMockAgent(dir: string): AcpAgentDef {
  const acpSdkUrl = new URL('../../node_modules/@agentclientprotocol/sdk/dist/acp.js', import.meta.url).href
  const scriptPath = join(dir, 'generic-idle-agent.mjs')
  const code = `
import { Writable, Readable } from 'node:stream'
import { agent, methods, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(acpSdkUrl)}

let seq = 0
const app = agent({ name: 'generic-idle-mock' })
  .onRequest(methods.agent.initialize, () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: { loadSession: true },
    agentInfo: { name: 'generic-acp', title: 'Generic ACP', version: '1.0.0' },
    authMethods: [],
  }))
  .onRequest(methods.agent.session.new, () => ({ sessionId: 'gen-sess-' + String(++seq) }))
  .onRequest(methods.agent.session.load, () => ({}))
  .onRequest(methods.agent.session.prompt, async ctx => {
    const text = (ctx.params.prompt ?? []).map(p => p.text ?? '').join('')
    const send = update => ctx.client.notify(methods.client.session.update, { sessionId: ctx.params.sessionId, update })

    if (text.includes('MULTI_WAKE')) {
      await send({ sessionUpdate: 'agent_message_chunk', messageId: 'turn_1', content: { type: 'text', text: 'Started work.' } })
      setTimeout(async () => {
        await send({ sessionUpdate: 'agent_message_chunk', messageId: 'w1_a', content: { type: 'text', text: 'Wake one paragraph 1.' } })
        await send({
          sessionUpdate: 'tool_call',
          toolCallId: 'w1_tool',
          title: 'bash',
          kind: 'execute',
          status: 'in_progress',
        })
        await send({ sessionUpdate: 'agent_message_chunk', messageId: 'w1_b', content: { type: 'text', text: 'Wake one paragraph 2.' } })
        setTimeout(() => {
          void send({ sessionUpdate: 'tool_call_update', toolCallId: 'w1_tool', status: 'completed' })
        }, 120)
      }, 40)

      setTimeout(() => {
        void send({ sessionUpdate: 'agent_message_chunk', messageId: 'w2', content: { type: 'text', text: 'Wake two arrived later.' } })
      }, 380)

      return { stopReason: 'end_turn' }
    }

    if (text.includes('KEEPALIVE')) {
      await send({ sessionUpdate: 'agent_message_chunk', messageId: 't_ka', content: { type: 'text', text: 'Ack.' } })
      setTimeout(() => {
        void send({
          sessionUpdate: 'tool_call',
          toolCallId: 'ka_tool',
          title: 'long_bg',
          kind: 'execute',
          status: 'in_progress',
        })
        void send({ sessionUpdate: 'agent_message_chunk', messageId: 'ka_msg', content: { type: 'text', text: 'Working after turn...' } })
        setTimeout(() => {
          void send({ sessionUpdate: 'tool_call_update', toolCallId: 'ka_tool', status: 'completed' })
        }, 420)
      }, 30)
      return { stopReason: 'end_turn' }
    }

    await send({ sessionUpdate: 'agent_message_chunk', messageId: 'plain', content: { type: 'text', text: 'ECHO:' + text } })
    return { stopReason: 'end_turn' }
  })

const stream = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin))
app.connect(stream)
`
  writeFileSync(scriptPath, code, 'utf8')
  return {
    id: 'generic-acp',
    title: 'Generic ACP',
    command: process.execPath,
    args: [scriptPath],
    env: {},
    cwd: dir,
    allowedCwdRoots: [dir],
  }
}

describe('generic idle ACP wire wake fallback (BridgeManager E2E)', () => {
  it('collects idle messages across messageId boundaries, waits for open tool calls, wakes twice, and replays cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-idle-wire-'))
    cleanups.push(() => { rmSync(dir, { recursive: true, force: true }) })
    const agent = makeGenericMockAgent(dir)
    const hub = new EventHub()
    const events: AcpEvent[] = []
    hub.subscribe(e => { events.push(e) })

    const manager = new BridgeManager(
      [agent],
      hub,
      500,
      undefined,
      undefined,
      false,
      { startupTimeoutMs: 5_000, idleTimeoutMs: 30_000, ambientQuietMs: 60 },
    )
    const dshSessionId = 'dsh-idle-wire-1'
    const wakes: GenerateMessage[] = []
    manager.setDshAgentResolver(id => id === dshSessionId
      ? { session: { id: dshSessionId }, followup: msg => { wakes.push(msg as GenerateMessage) } }
      : undefined)
    cleanups.push(async () => { await manager.shutdownAll() })

    const adapter = new AcpLlmAdapter(manager)
    const chunks: StreamChunk[] = []
    for await (const chunk of adapter.stream({
      provider: 'acp',
      model: 'generic-acp',
      sessionId: dshSessionId,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'MULTI_WAKE' }] }],
    })) {
      chunks.push(chunk)
    }
    const turnText = chunks
      .filter((c): c is Extract<StreamChunk, { type: 'text-delta' }> => c.type === 'text-delta')
      .map(c => c.text)
      .join('')
    expect(turnText).toBe('Started work.')

    await until(() => wakes.length >= 2, 10_000)
    expect(wakes[0]?.source?.report).toBe('Wake one paragraph 1.\n\nWake one paragraph 2.')
    expect(wakes[1]?.source?.report).toBe('Wake two arrived later.')

    // Host replay of the wake message produces the report verbatim without opening a new ACP turn.
    const replayChunks: StreamChunk[] = []
    for await (const chunk of adapter.stream({
      provider: 'acp',
      model: 'generic-acp',
      sessionId: dshSessionId,
      messages: [{ role: 'user', content: wakes[0]!.content, source: wakes[0]!.source }],
    })) {
      replayChunks.push(chunk)
    }
    const replayText = replayChunks
      .filter((c): c is Extract<StreamChunk, { type: 'text-delta' }> => c.type === 'text-delta')
      .map(c => c.text)
      .join('')
    expect(replayText).toBe('Wake one paragraph 1.\n\nWake one paragraph 2.')
    expect(events.filter(e => e.type === 'turn/start')).toHaveLength(1)
  }, 20_000)

  it('pins idle release while generic idle background output and open tool calls are active, then releases afterwards', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-idle-keepalive-'))
    cleanups.push(() => { rmSync(dir, { recursive: true, force: true }) })
    const agent = makeGenericMockAgent(dir)
    const hub = new EventHub()
    const events: AcpEvent[] = []
    hub.subscribe(e => { events.push(e) })

    // idleTimeoutMs (250ms) is shorter than the idle tool execution (420ms), so the process would
    // be released mid-work unless the active generic backgroundReport pins hasPendingBackgroundWork.
    const manager = new BridgeManager(
      [agent],
      hub,
      500,
      undefined,
      undefined,
      false,
      { startupTimeoutMs: 5_000, idleTimeoutMs: 250, ambientQuietMs: 50 },
    )
    const dshSessionId = 'dsh-idle-keepalive-1'
    const wakes: GenerateMessage[] = []
    manager.setDshAgentResolver(id => id === dshSessionId
      ? { session: { id: dshSessionId }, followup: msg => { wakes.push(msg as GenerateMessage) } }
      : undefined)
    cleanups.push(async () => { await manager.shutdownAll() })

    const adapter = new AcpLlmAdapter(manager)
    for await (const _chunk of adapter.stream({
      provider: 'acp',
      model: 'generic-acp',
      sessionId: dshSessionId,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'KEEPALIVE' }] }],
    })) {
      // consume
    }

    await until(() => wakes.length === 1, 10_000)
    expect(wakes[0]?.source?.report).toBe('Working after turn...')

    // Only AFTER the generic wake delivers does idle release fire.
    await until(() => events.some(e => e.type === 'session/released' && e.cause === 'idle'), 10_000)
  }, 20_000)
})

describe('SubagentService generic idle update guards (unit)', () => {
  function makeSession(overrides: Partial<LiveSession> = {}): LiveSession {
    return {
      sessionId: 's1',
      agentId: 'generic-acp',
      acpSessionId: 'acp-1',
      dshSessionId: 'chat-1',
      cwd: tmpdir(),
      running: false,
      lifecycle: 'live',
      closed: false,
      released: false,
      transcript: new Transcript(),
      configOptions: [],
      turnSeq: 1,
      createdAt: Date.now(),
      drains: createDrainLedger(),
      backgroundDispatches: new Map(),
      subagentFacts: new Map(),
      ...overrides,
    } as LiveSession
  }

  function createService(
    sessions: LiveSession[],
    options: {
      isExternalLateOutputWatching?: (s: LiveSession) => boolean
      isGenericIdleWakeAllowed?: (s: LiveSession) => boolean
    } = {},
  ) {
    const hub = new EventHub()
    const wakes: Array<{ dshSessionId: string; text: string }> = []
    const service = new SubagentService({
      hub,
      sessions: () => sessions,
      persistAgents: () => {},
      ambientTuning: () => ({ quietMs: 40, maxMs: 2_000 }),
      isExternalLateOutputWatching: options.isExternalLateOutputWatching,
      isGenericIdleWakeAllowed: options.isGenericIdleWakeAllowed,
    })
    service.setDshAgentResolver(dshSessionId => ({
      session: { id: dshSessionId },
      followup: message => {
        const msg = message as GenerateMessage
        wakes.push({ dshSessionId, text: msg.source?.report ?? '' })
      },
    }))
    return { service, wakes }
  }

  it('ignores bookkeeping, user echo, child session updates, orphan tool_call_update, CodeBuddy _meta, loadingHistory, and external watchers', async () => {
    const watched = makeSession({ sessionId: 's-watched', dshSessionId: 'chat-watched' })
    const plain = makeSession({ sessionId: 's-plain', dshSessionId: 'chat-plain', lastTurnAnswerText: 'Previous answer' })
    retireDrain(plain.drains, 'req-old-consumed', true)
    const { service, wakes } = createService([watched, plain], {
      isExternalLateOutputWatching: s => s.sessionId === watched.sessionId,
    })

    // 1. Externally watched session ignores wire updates completely.
    service.trackBackgroundDrainText(watched, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Should come from DB, not wire' },
    } as unknown as SessionUpdate)
    expect(watched.backgroundReport).toBeUndefined()

    // 2. Bookkeeping & user echo updates are skipped.
    for (const sessionUpdate of ['config_option_update', 'usage_update', 'current_mode_update', 'available_commands_update', 'session_info_update', 'user_message_chunk']) {
      service.trackBackgroundDrainText(plain, {
        sessionUpdate,
        content: { type: 'text', text: 'ignored' },
      } as unknown as SessionUpdate)
    }

    // 3. Child session updates (`opencode/child-session`, `<ses_...>`, `parentToolCallId`) are skipped.
    service.trackBackgroundDrainText(plain, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'child text' },
      _meta: { 'opencode/child-session': { id: 'ses_c1' } },
    } as unknown as SessionUpdate)
    service.trackBackgroundDrainText(plain, {
      sessionUpdate: 'tool_call',
      toolCallId: 'ses_c1:call_1',
      title: 'bash',
      status: 'in_progress',
    } as unknown as SessionUpdate)
    service.trackBackgroundDrainText(plain, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'cb worker text' },
      _meta: { 'codebuddy.ai/parentToolCallId': 'dispatch_1' },
    } as unknown as SessionUpdate)

    // 4. Orphan `tool_call_update` is skipped and does not open a report.
    service.trackBackgroundDrainText(plain, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'never_opened',
      status: 'completed',
    } as unknown as SessionUpdate)

    // 5. CodeBuddy `_meta` frames (even if retired/unknown requestId) never fall back to generic collection.
    service.trackBackgroundDrainText(plain, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'consumed drain revival attempt' },
      _meta: { 'codebuddy.ai/requestId': 'req-old-consumed' },
    } as unknown as SessionUpdate)

    // 6. History replay while loadingHistory=true is skipped.
    plain.loadingHistory = true
    service.trackBackgroundDrainText(plain, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'history chunk' },
    } as unknown as SessionUpdate)
    plain.loadingHistory = false

    expect(plain.backgroundReport).toBeUndefined()

    // 7. Echo of previous turn (`lastTurnAnswerText`, whitespace folded) is ignored cleanly.
    service.trackBackgroundDrainText(plain, {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'echo_msg',
      content: { type: 'text', text: '  Previous   answer  ' },
    } as unknown as SessionUpdate)
    expect(hasPendingBackgroundWork(plain, 1_000, 1_000, 2_000)).toBe(true)

    await new Promise(resolve => setTimeout(resolve, 90))
    expect(wakes).toHaveLength(0)

    // 8. Real post-turn generic update after echo dedup delivers cleanly.
    service.trackBackgroundDrainText(plain, {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'real_1',
      content: { type: 'text', text: 'Genuine' },
    } as unknown as SessionUpdate)
    service.trackBackgroundDrainText(plain, {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'real_1',
      content: { type: 'text', text: ' wake' },
    } as unknown as SessionUpdate)
    service.trackBackgroundDrainText(plain, {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'real_2',
      content: { type: 'text', text: 'Second paragraph' },
    } as unknown as SessionUpdate)

    await until(() => wakes.length === 1)
    expect(wakes[0]).toEqual({ dshSessionId: 'chat-plain', text: 'Genuine wake\n\nSecond paragraph' })
    clearAmbientState(plain)
  })

  it('skips generic idle collection when the host disallows it while another session still wakes', async () => {
    const pi = makeSession({ sessionId: 's-pi-blocked', dshSessionId: 'chat-pi-blocked' })
    const generic = makeSession({ sessionId: 's-generic-allowed', dshSessionId: 'chat-generic-allowed' })
    const { service, wakes } = createService([pi, generic], {
      isGenericIdleWakeAllowed: s => s.sessionId !== pi.sessionId,
    })

    service.trackBackgroundDrainText(pi, {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'notify-1',
      content: { type: 'text', text: 'Background task failed: reviewer' },
    } as unknown as SessionUpdate)
    expect(pi.backgroundReport).toBeUndefined()

    service.trackBackgroundDrainText(generic, {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'generic-1',
      content: { type: 'text', text: 'Generic wake' },
    } as unknown as SessionUpdate)
    await until(() => wakes.length === 1)
    expect(wakes[0]).toEqual({ dshSessionId: 'chat-generic-allowed', text: 'Generic wake' })
    expect(pi.backgroundReport).toBeUndefined()
  })
})
