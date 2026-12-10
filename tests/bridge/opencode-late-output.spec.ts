import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpLlmAdapter, BridgeManager } from '../../src/bridge.ts'
import { EventHub } from '../../src/impl.ts'
import type { AcpAgentDef, GenerateMessage, StreamChunk } from '../../src/protocol.ts'

async function until(condition: () => boolean, timeoutMs = 10_000): Promise<void> {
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

function prepareOpenCodeDb(): { dir: string; dbPath: string } {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-oc-e2e-'))
  const ocDir = join(dir, 'xdg', 'opencode')
  mkdirSync(ocDir, { recursive: true })
  const dbPath = join(ocDir, 'opencode.db')
  const db = new DatabaseSync(dbPath, { timeout: 2_000 })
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
  db.close()
  cleanups.push(() => { rmSync(dir, { recursive: true, force: true }) })
  return { dir, dbPath }
}

function writeOpenCodeMock(dir: string, options: {
  sessionId: string
  dbPath?: string
  emitIdleWireOnPrompt: boolean
}): AcpAgentDef {
  const acpSdkUrl = new URL('../../node_modules/@agentclientprotocol/sdk/dist/acp.js', import.meta.url).href
  const scriptPath = join(dir, 'mock-opencode.mjs')
  const dbConfig = options.dbPath === undefined ? 'null' : JSON.stringify(options.dbPath)
  const code = `
import { Writable, Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import { agent, methods, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(acpSdkUrl)}

const DB_PATH = ${dbConfig}
const SID = ${JSON.stringify(options.sessionId)}
const EMIT_IDLE_WIRE = ${JSON.stringify(options.emitIdleWireOnPrompt)}

const app = agent({ name: 'mock-opencode' })
  .onRequest(methods.agent.initialize, () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: { loadSession: true },
    agentInfo: { name: 'opencode', title: 'OpenCode', version: '2.4.5' },
    authMethods: [],
  }))
  .onRequest(methods.agent.session.new, () => ({ sessionId: SID }))
  .onRequest(methods.agent.session.prompt, async ctx => {
    const text = (ctx.params.prompt ?? []).map(p => p.text ?? '').join('')
    const send = update => ctx.client.notify(methods.client.session.update, { sessionId: ctx.params.sessionId, update })
    if (text.includes('WAKE_DB')) {
      const now = Date.now()
      const db = new DatabaseSync(DB_PATH, { timeout: 2_000 })
      db.prepare('INSERT OR REPLACE INTO session_v2 (id, parent_id, title, agent, time_created, time_updated, time_idle, idle_outcome, time_busy) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)')
        .run(SID, 'Main', 'build', now, now, now, 'succeeded', now)
      db.prepare('INSERT OR REPLACE INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run('m1', SID, 'user', 1, now, now, '{}')
      db.prepare('INSERT OR REPLACE INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run('m2', SID, 'assistant', 2, now + 1, now + 1, '{}')
      db.prepare('INSERT OR REPLACE INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run('m2', SID, 0, 'text', null, now + 1, now + 1, JSON.stringify({ text: 'Turn 1 started background job.' }))
      db.prepare('INSERT OR REPLACE INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run('m3', SID, 'idle', 3, now + 2, now + 2, JSON.stringify({ outcome: 'succeeded' }))
      db.close()

      await send({ sessionUpdate: 'agent_message_chunk', messageId: 'm2', content: { type: 'text', text: 'Turn 1 started background job.' } })

      setTimeout(() => {
        const w1 = Date.now()
        const d = new DatabaseSync(DB_PATH, { timeout: 2_000 })
        d.prepare('INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run('m4', SID, 'assistant', 4, w1, w1, '{}')
        d.prepare('INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run('m4', SID, 0, 'text', null, w1, w1, JSON.stringify({ text: 'DB Wake #1: shell tests green' }))
        d.prepare('INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run('m5', SID, 'idle', 5, w1 + 1, w1 + 1, JSON.stringify({ outcome: 'succeeded' }))
        d.prepare('UPDATE session_v2 SET time_updated = ?, time_idle = ? WHERE id = ?').run(w1 + 1, w1 + 1, SID)
        d.close()
      }, 80)

      setTimeout(() => {
        const w2 = Date.now()
        const d = new DatabaseSync(DB_PATH, { timeout: 2_000 })
        d.prepare('INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run('m6', SID, 'assistant', 6, w2, w2, '{}')
        d.prepare('INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run('m6', SID, 0, 'text', null, w2, w2, JSON.stringify({ text: 'DB Wake #2: subagent committed 6680f6e' }))
        d.prepare('INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run('m7', SID, 'idle', 7, w2 + 1, w2 + 1, JSON.stringify({ outcome: 'succeeded' }))
        d.prepare('UPDATE session_v2 SET time_updated = ?, time_idle = ? WHERE id = ?').run(w2 + 1, w2 + 1, SID)
        d.close()
      }, 220)
      return { stopReason: 'end_turn' }
    }

    if (EMIT_IDLE_WIRE && text.includes('WIRE_FALLBACK')) {
      await send({ sessionUpdate: 'agent_message_chunk', messageId: 'w_turn', content: { type: 'text', text: 'Turn 1 delegated.' } })
      setTimeout(() => {
        void send({ sessionUpdate: 'agent_message_chunk', messageId: 'w_idle', content: { type: 'text', text: 'Fallback wire wake answer' } })
      }, 60)
      return { stopReason: 'end_turn' }
    }

    // Normal turn after late wakes: reply cleanly (OpenCode does NOT replay old wakes).
    await send({ sessionUpdate: 'agent_message_chunk', messageId: 'm_next', content: { type: 'text', text: 'DB Wake #1: shell tests green' } })
    return { stopReason: 'end_turn' }
  })

const stream = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin))
app.connect(stream)
`
  writeFileSync(scriptPath, code, 'utf8')
  const binDir = join(dir, 'bin')
  mkdirSync(binDir, { recursive: true })
  const cmdPath = process.platform === 'win32'
    ? join(binDir, 'opencode.cmd')
    : join(binDir, 'opencode')
  if (process.platform === 'win32') {
    writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, 'utf8')
  } else {
    writeFileSync(cmdPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, 'utf8')
    chmodSync(cmdPath, 0o755)
  }
  return {
    id: 'opencode',
    title: 'OpenCode',
    command: cmdPath,
    args: ['acp'],
    env: { XDG_DATA_HOME: join(dir, 'xdg') },
    cwd: dir,
    allowedCwdRoots: [dir],
  }
}

async function runUserTurn(adapter: AcpLlmAdapter, dshSessionId: string, prompt: string): Promise<string> {
  const chunks: StreamChunk[] = []
  for await (const chunk of adapter.stream({
    provider: 'acp',
    model: 'opencode',
    sessionId: dshSessionId,
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
  })) {
    chunks.push(chunk)
  }
  return chunks
    .filter((c): c is Extract<StreamChunk, { type: 'text-delta' }> => c.type === 'text-delta')
    .map(c => c.text)
    .join('')
}

describe('OpenCode late-output + generic fallback (BridgeManager E2E)', () => {
  it('delivers multi-wakeup opencode.db outputs through BridgeManager without arming echo guard on the next prompt', async () => {
    const { dir, dbPath } = prepareOpenCodeDb()
    const agent = writeOpenCodeMock(dir, { sessionId: 'ses_oc_e2e_1', dbPath, emitIdleWireOnPrompt: false })
    const hub = new EventHub()
    const manager = new BridgeManager(
      [agent],
      hub,
      500,
      undefined,
      undefined,
      false,
      {
        startupTimeoutMs: 5_000,
        idleTimeoutMs: 30_000,
        agyLateOutputPollMs: 25,
        agyLateOutputQuietMs: 50,
        agyLateOutputMaxMs: 5_000,
      },
    )
    const dshSessionId = 'dsh-oc-e2e-1'
    const wakes: GenerateMessage[] = []
    manager.setDshAgentResolver(id => id === dshSessionId
      ? { session: { id: dshSessionId }, followup: msg => { wakes.push(msg as GenerateMessage) } }
      : undefined)
    cleanups.push(async () => { await manager.shutdownAll() })

    const adapter = new AcpLlmAdapter(manager)
    const t1 = await runUserTurn(adapter, dshSessionId, 'WAKE_DB please')
    expect(t1).toBe('Turn 1 started background job.')

    await until(() => wakes.length === 2, 10_000)
    expect(wakes[0]?.source?.report).toBe('DB Wake #1: shell tests green')
    expect(wakes[1]?.source?.report).toBe('DB Wake #2: subagent committed 6680f6e')

    // Echo guard must NOT be armed for OpenCode, so if the next turn legitimately mentions the same prose it passes through verbatim.
    const t2 = await runUserTurn(adapter, dshSessionId, 'NEXT_TURN')
    expect(t2).toBe('DB Wake #1: shell tests green')
  }, 20_000)

  it('falls back to generic idle ACP wire collection when opencode.db is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-oc-nodb-'))
    cleanups.push(() => { rmSync(dir, { recursive: true, force: true }) })
    const agent = writeOpenCodeMock(dir, { sessionId: 'ses_oc_fallback_1', emitIdleWireOnPrompt: true })
    const hub = new EventHub()
    const manager = new BridgeManager(
      [agent],
      hub,
      500,
      undefined,
      undefined,
      false,
      {
        startupTimeoutMs: 5_000,
        idleTimeoutMs: 30_000,
        ambientQuietMs: 60,
        agyLateOutputPollMs: 25,
        agyLateOutputQuietMs: 40,
        agyLateOutputMaxMs: 5_000,
      },
    )
    const dshSessionId = 'dsh-oc-fallback-1'
    const wakes: GenerateMessage[] = []
    manager.setDshAgentResolver(id => id === dshSessionId
      ? { session: { id: dshSessionId }, followup: msg => { wakes.push(msg as GenerateMessage) } }
      : undefined)
    cleanups.push(async () => { await manager.shutdownAll() })

    const adapter = new AcpLlmAdapter(manager)
    const t1 = await runUserTurn(adapter, dshSessionId, 'WIRE_FALLBACK please')
    expect(t1).toBe('Turn 1 delegated.')

    await until(() => wakes.length === 1, 10_000)
    expect(wakes[0]?.source?.report).toBe('Fallback wire wake answer')
  }, 20_000)
})
