import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, describe, expect, it } from 'vitest'
import { BridgeManager } from '../../src/bridge.ts'
import { resolveAgyTurnFailureFromRejection, sampleAgyDbBaseline } from '../../src/bridge/agy-failure.ts'
import { EventHub, dispatchRpc } from '../../src/impl.ts'
import type { AcpAgentDef, AcpEvent, ChatSessionView, StreamChunk } from '../../src/protocol.ts'

const workDir = mkdtempSync(join(tmpdir(), 'dsh-ntr-agyfail-'))
const storeRoot = join(workDir, 'store')
const convDir = join(storeRoot, 'conversations')
mkdirSync(convDir, { recursive: true })

const mockPath = join(workDir, 'agy-failure-mock.mjs')
const sdkUrl = new URL('../../node_modules/@agentclientprotocol/sdk/dist/acp.js', import.meta.url).href

writeFileSync(mockPath, `
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { AgentSideConnection, PROTOCOL_VERSION, ndJsonStream } from ${JSON.stringify(sdkUrl)}

const convDir = ${JSON.stringify(convDir)}
let seq = 0

function appendErrorStep(acpSessionId, text) {
  const db = new DatabaseSync(join(convDir, acpSessionId + '.db'))
  try {
    db.exec('CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, error_details BLOB, step_payload BLOB)')
    const maxRow = db.prepare('SELECT max(idx) AS m FROM steps').get()
    const nextIdx = typeof maxRow?.m === 'number' ? maxRow.m + 1 : 0
    db.prepare('INSERT INTO steps (idx, step_type, status, error_details, step_payload) VALUES (?, 17, 0, NULL, ?)').run(nextIdx, Buffer.from(text))
  } finally {
    db.close()
  }
}

const conn = new AgentSideConnection(agentConn => ({
  async initialize() {
    return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: { loadSession: true } }
  },
  async newSession() {
    seq += 1
    return { sessionId: 'acp-fail-' + String(seq), configOptions: [] }
  },
  async prompt(params) {
    const text = (params.prompt ?? []).map(p => (p && typeof p.text === 'string' ? p.text : '')).join('')
    if (text === 'trigger-quota') {
      appendErrorStep(params.sessionId, 'RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 1h15m.')
      return { stopReason: 'end_turn' }
    }
    if (text === 'trigger-validation') {
      appendErrorStep(params.sessionId, JSON.stringify({
        error: {
          code: 403,
          status: 'PERMISSION_DENIED',
          details: [{
            '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
            reason: 'VALIDATION_REQUIRED',
            metadata: { validation_url: 'https://accounts.google.com/verify/123' },
          }],
        },
      }))
      return { stopReason: 'end_turn' }
    }
    if (text === 'trigger-model-key') {
      appendErrorStep(params.sessionId, 'failed to construct executor: unknown model key MODEL_PLACEHOLDER_M556: model not found')
      return { stopReason: 'end_turn' }
    }
    if (text === 'trigger-auth-expired') {
      appendErrorStep(
        params.sessionId,
        'Authentication expired. Please log back in. oauth2: "unauthorized_client" "Unauthorized"',
      )
      await agentConn.sessionUpdate({
        sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '⚠ Authentication ' } },
      })
      await agentConn.sessionUpdate({
        sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'expired. Please log back in.' } },
      })
      return { stopReason: 'end_turn' }
    }
    if (text === 'trigger-auth-expired-cancelled') {
      appendErrorStep(
        params.sessionId,
        'Authentication expired. Please log back in. oauth2: "unauthorized_client" "Unauthorized"',
      )
      await agentConn.sessionUpdate({
        sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '⚠ Authentication expired. Please log back in.' } },
      })
      return { stopReason: 'cancelled' }
    }
    if (text === 'quote-auth-expired') {
      await agentConn.sessionUpdate({
        sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Authentication expired. Please log back in.' } },
      })
      return { stopReason: 'end_turn' }
    }
    await agentConn.sessionUpdate({
      sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recovered answer' } },
    })
    return { stopReason: 'end_turn' }
  },
  async cancel() {},
}), ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))
void conn
`, 'utf8')

const agyDef: AcpAgentDef = {
  id: 'agy-mock',
  title: 'AGY Mock',
  command: process.execPath,
  args: [mockPath],
  cwd: workDir,
  allowedCwdRoots: [workDir],
}

async function drainStream(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

describe('Antigravity DB-backed structured failure & QuotaBanner integration', () => {
  const hub = new EventHub()
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  const manager = new BridgeManager(
    [agyDef],
    hub,
    500,
    undefined,
    undefined,
    false,
    undefined,
    { isAgent: () => true, storeRoot: () => storeRoot },
  )

  afterAll(async () => {
    await manager.shutdownAll()
    rmSync(workDir, { recursive: true, force: true })
  })

  it('keeps first-turn session alive with QuotaBanner on DB 429 refusal and clears it on next reply', async () => {
    const mark = events.length
    const chunks = await drainStream(manager.streamPrompt({
      model: 'agy-mock',
      sessionId: 'dsh-quota-first',
      messages: [{ role: 'user', content: 'trigger-quota', source: { kind: 'user' } }],
    }))

    const finish = chunks.find(c => c.type === 'finish') as Extract<StreamChunk, { type: 'finish' }> | undefined
    expect(finish?.reason.kind).toBe('error')

    const slice = events.slice(mark)
    const turnEnd = slice.find(e => e.type === 'turn/end') as Extract<AcpEvent, { type: 'turn/end' }> | undefined
    expect(turnEnd?.errorKind).toBe('quota')
    expect(turnEnd?.error).toContain('Individual quota reached')
    expect(turnEnd?.error).toContain('Resets in 1h15m')

    // Design ruling A3: first-turn quota refusal MUST NOT rollback provisional lock!
    expect(slice.some(e => e.type === 'chat/agent-unlocked')).toBe(false)

    const metaWithQuota = [...slice].reverse().find(e => e.type === 'session/meta') as Extract<AcpEvent, { type: 'session/meta' }> | undefined
    expect(metaWithQuota?.session.quotaRefusal?.message).toContain('Individual quota reached')

    const chatRows = await dispatchRpc(manager, 'session/chat-list', { dshSessionId: 'dsh-quota-first' })
    expect(chatRows.ok).toBe(true)
    const rows = (chatRows.value as { sessions: ChatSessionView[] }).sessions
    expect(rows).toHaveLength(1)
    expect(rows[0]?.closed).not.toBe(true)
    expect(rows[0]?.released).not.toBe(true)

    // Subsequent successful turn answers cleanly and clears quotaRefusal.
    const mark2 = events.length
    const okChunks = await drainStream(manager.streamPrompt({
      model: 'agy-mock',
      sessionId: 'dsh-quota-first',
      messages: [{ role: 'user', content: 'hello again', source: { kind: 'user' } }],
    }))
    const text = okChunks.filter(c => c.type === 'text-delta').map(c => (c as { text: string }).text).join('')
    expect(text).toBe('Recovered answer')
    const metaCleared = [...events.slice(mark2)].reverse().find(e => e.type === 'session/meta') as Extract<AcpEvent, { type: 'session/meta' }> | undefined
    expect(metaCleared?.session.quotaRefusal).toBeUndefined()
  })

  it('surfaces VALIDATION_REQUIRED notice and URL on DB 403 step', async () => {
    const mark = events.length
    const chunks = await drainStream(manager.streamPrompt({
      model: 'agy-mock',
      sessionId: 'dsh-val-1',
      messages: [{ role: 'user', content: 'trigger-validation', source: { kind: 'user' } }],
    }))
    const finish = chunks.find(c => c.type === 'finish') as Extract<StreamChunk, { type: 'finish' }> | undefined
    expect(finish?.reason.kind).toBe('error')
    const notice = events.slice(mark).find(e => e.type === 'agent/notice') as Extract<AcpEvent, { type: 'agent/notice' }> | undefined
    expect(notice?.level).toBe('error')
    expect(notice?.text).toContain('https://accounts.google.com/verify/123')
  })

  it('adds the model-catalog recovery hint to a DB-backed unknown-model-key failure', async () => {
    const mark = events.length
    const chunks = await drainStream(manager.streamPrompt({
      model: 'agy-mock',
      sessionId: 'dsh-model-key-1',
      messages: [{ role: 'user', content: 'trigger-model-key', source: { kind: 'user' } }],
    }))
    const finish = chunks.find(c => c.type === 'finish') as Extract<StreamChunk, { type: 'finish' }> | undefined
    expect(finish?.reason.kind).toBe('error')
    if (finish?.reason.kind !== 'error') return
    expect(finish.reason.failure.message).toContain('unknown model key MODEL_PLACEHOLDER_M556: model not found')
    expect(finish.reason.failure.message).toContain('Detect available models')
    const end = events.slice(mark).find(e => e.type === 'turn/end') as Extract<AcpEvent, { type: 'turn/end' }> | undefined
    expect(end?.error).toContain('Detect available models')
  })

  it('surfaces quotaRefusal and errorKind=quota symmetrically on /acp RPC prompt path', async () => {
    const started = await dispatchRpc(manager, 'session/start', { agentId: 'agy-mock', cwd: workDir })
    expect(started.ok).toBe(true)
    const sessionId = (started.value as { sessionId: string }).sessionId

    const mark = events.length
    const sent = await dispatchRpc(manager, 'session/prompt', { sessionId, text: 'trigger-quota' })
    expect(sent.ok).toBe(true)

    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 5000
      const check = (): void => {
        if (events.slice(mark).some(e => e.type === 'turn/end' && e.sessionId === sessionId)) {
          resolve()
          return
        }
        if (Date.now() > deadline) {
          reject(new Error('timeout waiting for /acp turn/end'))
          return
        }
        setTimeout(check, 20)
      }
      check()
    })

    const slice = events.slice(mark)
    const turnEnd = slice.find(e => e.type === 'turn/end' && e.sessionId === sessionId) as Extract<AcpEvent, { type: 'turn/end' }> | undefined
    expect(turnEnd?.errorKind).toBe('quota')
    expect(turnEnd?.error).toContain('Individual quota reached')

    const meta = [...slice].reverse().find(e => e.type === 'session/meta' && e.sessionId === sessionId) as Extract<AcpEvent, { type: 'session/meta' }> | undefined
    expect(meta?.session.quotaRefusal?.message).toContain('Individual quota reached')
  })

  it('warns to try releasing the session on DB auth_expired inline reply without auto-releasing (chat & /acp)', async () => {
    const mark = events.length
    const chunks = await drainStream(manager.streamPrompt({
      model: 'agy-mock',
      sessionId: 'dsh-auth-exp-1',
      messages: [{ role: 'user', content: 'trigger-auth-expired', source: { kind: 'user' } }],
    }))

    const finish = chunks.find(c => c.type === 'finish') as Extract<StreamChunk, { type: 'finish' }> | undefined
    expect(finish?.reason.kind).toBe('error')
    if (finish?.reason.kind === 'error') {
      expect(finish.reason.failure.code).toBe('AUTH_EXPIRED')
      expect(finish.reason.failure.message).toContain('oauth2: unauthorized_client')
      expect(finish.reason.failure.message).toContain("releasing this session's ACP process")
    }

    const slice = events.slice(mark)
    const notice = slice.find(e => e.type === 'agent/notice') as Extract<AcpEvent, { type: 'agent/notice' }> | undefined
    expect(notice?.level).toBe('error')
    expect(notice?.text).toContain("releasing this session's ACP process")
    // Never auto-release, never rollback the first-turn lock, and never raise
    // the "not signed in" card that wipes lastAuth.
    expect(slice.some(e => e.type === 'session/released')).toBe(false)
    expect(slice.some(e => e.type === 'chat/agent-unlocked')).toBe(false)
    const lastMeta = [...slice].reverse().find(e => e.type === 'session/meta') as Extract<AcpEvent, { type: 'session/meta' }> | undefined
    expect(lastMeta?.session.authRefusal).toBeUndefined()

    // Cancelled turns ignore inline auth-expired prose and DB errors.
    const markCancel = events.length
    const cancelChunks = await drainStream(manager.streamPrompt({
      model: 'agy-mock',
      sessionId: 'dsh-auth-exp-1',
      messages: [{ role: 'user', content: 'trigger-auth-expired-cancelled', source: { kind: 'user' } }],
    }))
    const cancelFinish = cancelChunks.find(c => c.type === 'finish') as Extract<StreamChunk, { type: 'finish' }> | undefined
    expect(cancelFinish?.reason.kind).not.toBe('error')
    expect(events.slice(markCancel).some(e => e.type === 'agent/notice')).toBe(false)

    // Corrupt existing DB returns undefined baseline instead of -1.
    writeFileSync(join(convDir, 'corrupt-baseline-sess.db'), 'not a sqlite file')
    expect(sampleAgyDbBaseline({ isAntigravity: true, storeRoot }, 'corrupt-baseline-sess')).toBeUndefined()
    // Missing DB (brand-new session) still uses -1 so first-turn errors are caught.
    expect(sampleAgyDbBaseline({ isAntigravity: true, storeRoot }, 'missing-baseline-sess')?.stepIndex).toBe(-1)

    const chatRows = await dispatchRpc(manager, 'session/chat-list', { dshSessionId: 'dsh-auth-exp-1' })
    expect(chatRows.ok).toBe(true)
    const rows = (chatRows.value as { sessions: ChatSessionView[] }).sessions
    expect(rows).toHaveLength(1)
    expect(rows[0]?.closed).not.toBe(true)
    expect(rows[0]?.released).not.toBe(true)

    // Without a DB step_type=17 entry, quoting the exact text must NOT trigger an error.
    const quoteChunks = await drainStream(manager.streamPrompt({
      model: 'agy-mock',
      sessionId: 'dsh-auth-exp-1',
      messages: [{ role: 'user', content: 'quote-auth-expired', source: { kind: 'user' } }],
    }))
    const quoteFinish = quoteChunks.find(c => c.type === 'finish') as Extract<StreamChunk, { type: 'finish' }> | undefined
    expect(quoteFinish?.reason.kind).toBe('stop')

    // Symmetrical /acp RPC path: inline auth-expired reply + DB step_type=17.
    const started = await dispatchRpc(manager, 'session/start', { agentId: 'agy-mock', cwd: workDir })
    expect(started.ok).toBe(true)
    const rpcSessionId = (started.value as { sessionId: string }).sessionId
    const markRpc = events.length
    const sent = await dispatchRpc(manager, 'session/prompt', { sessionId: rpcSessionId, text: 'trigger-auth-expired' })
    expect(sent.ok).toBe(true)
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 5000
      const check = (): void => {
        if (events.slice(markRpc).some(e => e.type === 'turn/end' && e.sessionId === rpcSessionId)) {
          resolve()
          return
        }
        if (Date.now() > deadline) {
          reject(new Error('timeout waiting for /acp auth_expired turn/end'))
          return
        }
        setTimeout(check, 20)
      }
      check()
    })
    const rpcSlice = events.slice(markRpc)
    const rpcEnd = rpcSlice.find(e => e.type === 'turn/end' && e.sessionId === rpcSessionId) as Extract<AcpEvent, { type: 'turn/end' }> | undefined
    expect(rpcEnd?.error).toContain('oauth2: unauthorized_client')
    expect(rpcEnd?.error).toContain("releasing this session's ACP process")
    expect(rpcEnd?.errorKind).toBeUndefined()
    expect(rpcSlice.some(e => e.type === 'session/released' && e.sessionId === rpcSessionId)).toBe(false)
    const rpcNotice = rpcSlice.find(e => e.type === 'agent/notice') as Extract<AcpEvent, { type: 'agent/notice' }> | undefined
    expect(rpcNotice?.level).toBe('error')

    // /acp quoting the banner without a DB step_type=17 error must not fail.
    const markRpcQuote = events.length
    const sentQuote = await dispatchRpc(manager, 'session/prompt', { sessionId: rpcSessionId, text: 'quote-auth-expired' })
    expect(sentQuote.ok).toBe(true)
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 5000
      const check = (): void => {
        if (events.slice(markRpcQuote).some(e => e.type === 'turn/end' && e.sessionId === rpcSessionId)) {
          resolve()
          return
        }
        if (Date.now() > deadline) {
          reject(new Error('timeout waiting for /acp quote-auth-expired turn/end'))
          return
        }
        setTimeout(check, 20)
      }
      check()
    })
    const rpcQuoteEnd = events.slice(markRpcQuote).find(e => e.type === 'turn/end' && e.sessionId === rpcSessionId) as Extract<AcpEvent, { type: 'turn/end' }> | undefined
    expect(rpcQuoteEnd?.error).toBeUndefined()
    expect(rpcQuoteEnd?.stopReason).toBe('end_turn')
  })
})

describe('resolveAgyTurnFailureFromRejection model-catalog hint', () => {
  it('appends the recovery hint only to unknown-model-key rejections', () => {
    const hub = new EventHub()
    const failed = resolveAgyTurnFailureFromRejection(
      'agy-mock',
      undefined,
      new Error('failed to construct executor: unknown model key MODEL_PLACEHOLDER_M556: model not found'),
      hub,
    )
    if (failed.kind !== 'error') throw new Error('expected the settled error arm')
    expect(failed.message).toContain('unknown model key MODEL_PLACEHOLDER_M556: model not found')
    expect(failed.message).toContain('Detect available models')
    expect(failed.message).toContain("release this session's ACP process")

    const other = resolveAgyTurnFailureFromRejection('agy-mock', undefined, new Error('boom'), hub)
    if (other.kind !== 'error') throw new Error('expected the settled error arm')
    expect(other.message).toBe('boom')
  })
})
