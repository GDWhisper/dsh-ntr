/**
 * Pi forwards subagent-notify / triggerTurn output over ACP as unsolicited
 * session/update frames. The manager must suppress the generic idle wire
 * fallback for Pi so those frames never wake the chat by themselves.
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpLlmAdapter, BridgeManager } from '../../src/bridge.ts'
import { EventHub } from '../../src/impl.ts'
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
  for (const cleanup of cleanups.splice(0).reverse()) {
    try { await cleanup() } catch {}
  }
})

function makePiMockAgent(dir: string): AcpAgentDef {
  const acpSdkUrl = new URL('../../node_modules/@agentclientprotocol/sdk/dist/acp.js', import.meta.url).href
  const scriptPath = join(dir, 'mock-pi.mjs')
  const code = [
    "import { Writable, Readable } from 'node:stream'",
    `import { agent, methods, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(acpSdkUrl)}`,
    "const app = agent({ name: 'mock-pi-acp' })",
    "  .onRequest(methods.agent.initialize, () => ({",
    "    protocolVersion: PROTOCOL_VERSION,",
    "    agentCapabilities: { loadSession: true },",
    "    agentInfo: { name: 'pi-acp', title: 'Pi ACP', version: '1.0.0' },",
    "    authMethods: [],",
    "  }))",
    "  .onRequest(methods.agent.session.new, () => ({ sessionId: 'pi-sess-1' }))",
    "  .onRequest(methods.agent.session.load, () => ({}))",
    "  .onRequest(methods.agent.session.prompt, async ctx => {",
    "    const send = update => ctx.client.notify(methods.client.session.update, { sessionId: ctx.params.sessionId, update })",
    "    await send({ sessionUpdate: 'agent_message_chunk', messageId: 'turn_1', content: { type: 'text', text: 'Started work.' } })",
    "    setTimeout(() => {",
    "      void send({ sessionUpdate: 'agent_message_chunk', messageId: 'bg_notify', content: { type: 'text', text: 'Background task failed: reviewer' } })",
    "      void send({ sessionUpdate: 'agent_thought_chunk', messageId: 'bg_notify', content: { type: 'text', text: 'Internal follow-up turn' } })",
    "    }, 50)",
    "    return { stopReason: 'end_turn' }",
    "  })",
    "const stream = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin))",
    "app.connect(stream)",
    "",
  ].join('\n')
  writeFileSync(scriptPath, code, 'utf8')
  const command = process.platform === 'win32' ? join(dir, 'pi-acp.cmd') : join(dir, 'pi-acp')
  if (process.platform === 'win32') {
    writeFileSync(command, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, 'utf8')
  } else {
    writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, 'utf8')
    chmodSync(command, 0o755)
  }
  return {
    id: 'pi',
    title: 'Pi',
    command,
    args: [],
    env: {},
    cwd: dir,
    allowedCwdRoots: [dir],
  }
}

describe('Pi idle wire output (BridgeManager E2E)', () => {
  it('does not wake the chat from unsolicited post-turn updates', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-pi-idle-wire-'))
    cleanups.push(() => { rmSync(dir, { recursive: true, force: true }) })
    const agent = makePiMockAgent(dir)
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
    const dshSessionId = 'dsh-pi-idle-wake-1'
    const wakes: GenerateMessage[] = []
    manager.setDshAgentResolver(id => id === dshSessionId
      ? { session: { id: dshSessionId }, followup: msg => { wakes.push(msg as GenerateMessage) } }
      : undefined)
    cleanups.push(async () => { await manager.shutdownAll() })

    const adapter = new AcpLlmAdapter(manager)
    const chunks: StreamChunk[] = []
    for await (const chunk of adapter.stream({
      provider: 'acp',
      model: 'pi',
      sessionId: dshSessionId,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'GO' }] }],
    })) {
      chunks.push(chunk)
    }
    const turnText = chunks
      .filter((c): c is Extract<StreamChunk, { type: 'text-delta' }> => c.type === 'text-delta')
      .map(c => c.text)
      .join('')
    expect(turnText).toBe('Started work.')

    await until(() => events.some(e => e.type === 'session/update'
      && e.update.sessionUpdate === 'agent_message_chunk'
      && e.update.content?.type === 'text'
      && e.update.content.text === 'Background task failed: reviewer'), 5_000)
    await new Promise(resolve => setTimeout(resolve, 250))
    expect(wakes).toHaveLength(0)
  }, 20_000)
})
