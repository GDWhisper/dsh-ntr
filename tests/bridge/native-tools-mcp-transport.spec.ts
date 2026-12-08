import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { AcpLlmAdapter, BridgeManager, localChildRegistry } from '../../src/bridge.ts'
import { createNativeToolsMcpRuntime, type NativeToolsMcpService } from '../../src/native-tools-mcp.ts'
import { ACP_CREATOR_PRESET_ID, ACP_PRESET_ID, nativeToolsMcpServerName, type AcpAgentDef } from '../../src/protocol.ts'
import { handleLine } from '../../mcp/interop-bridge.mjs'
import { EventHub } from '../../src/impl.ts'
import { def, hostLoopTurn } from './harness.ts'

const INTEROP_BRIDGE_SCRIPT = fileURLToPath(new URL('../../mcp/interop-bridge.mjs', import.meta.url))

async function turn(adapter: AcpLlmAdapter, model: string, sessionId: string): Promise<void> {
  await hostLoopTurn(adapter, { model, sessionId, messages: [{ role: 'user', content: [{ type: 'text', text: 'MCPS please' }] }] })
}

async function echoedMcps(manager: BridgeManager, sessionId: string): Promise<Array<Record<string, unknown>>> {
  const view = await manager.transcript(sessionId)
  const text = view.entries.filter(e => e.update.sessionUpdate === 'agent_message_chunk').map(e => String((e.update.content as { text?: string }).text ?? '')).join('')
  const begin = text.indexOf('MCPS_BEGIN'), end = text.indexOf('MCPS_END')
  if (begin < 0 || end <= begin) throw new Error(`missing MCPS marker in transcript: ${text}`)
  return JSON.parse(text.slice(begin + 'MCPS_BEGIN'.length, end)) as Array<Record<string, unknown>>
}

/** One runtime whose host services answer for `dsh-chat-1` only (the creator conversation). */
function creatorRuntime(caller: () => unknown = () => ({ id: 'dsh-chat-1', session: { id: 'dsh-chat-1', header: { origin: 'user' } } })) {
  const scopeKey = Symbol('cordis')
  return createNativeToolsMcpRuntime({
    serverVersion: '0.6.0',
    getCtxService: name => name === 'agents'
      ? { get: (id: string) => (id === 'dsh-chat-1' ? caller() : undefined) }
      : name === 'agentPresets'
        ? { acquireScope: async () => ({ key: scopeKey, dispose: () => {} }) }
        : name === 'tools'
          ? {
            definitions: () => [{ name: 'cordis_inspect_list', description: 'List', parameters: { type: 'object', properties: {} } }, { name: 'bash' }],
            executable: (toolName: string) => toolName === 'cordis_inspect_list'
              ? { output: { render: (_a: unknown, v: unknown) => [{ type: 'text', text: `CORDIS_OK:${JSON.stringify(v)}` }] }, execute: async () => ({ providers: ['service'] }) }
              : undefined,
          }
          : undefined,
  })
}

async function grantCordis(runtime: ReturnType<typeof creatorRuntime>): Promise<{ url: string; token: string }> {
  const [grant] = await runtime.grant({ dshSessionId: 'dsh-chat-1', presetIds: ['cordis'] })
  expect(grant).toMatchObject({ serverName: 'dsh-preset-cordis' })
  return { url: grant!.url, token: grant!.token }
}

describe('native-tools-mcp transport (/mcp/cordis over HTTP and the stdio forwarding bridge)', () => {
  it('serves the granted preset route over loopback HTTP and through mcp/interop-bridge.mjs', async () => {
    const runtime = creatorRuntime()
    const { url: cordisUrl, token } = await grantCordis(runtime)
    try {
      expect((await fetch(cordisUrl, { method: 'POST', body: '{}' })).status).toBe(401)
      expect((await fetch(cordisUrl, { method: 'POST', headers: { Authorization: 'Bearer wrong' }, body: '{}' })).status).toBe(401)
      expect((await fetch(new URL('/mcp/other', cordisUrl).href, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: '{}' })).status).toBe(404)

      const notif = await fetch(cordisUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      })
      expect(notif.status).toBe(202)
      expect(await notif.text()).toBe('')

      const warns: string[] = [], secret = 'never-leak-native-token'
      const parseErr = await handleLine('not-json', { url: cordisUrl, token: secret }, undefined, m => warns.push(m))
      const authErr = await handleLine(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }), { url: cordisUrl, token: secret }, undefined, m => warns.push(m))
      expect(parseErr).toMatchObject({ id: null, error: { code: -32700 } })
      expect(authErr).toMatchObject({ id: 2, error: { code: -32603 } })
      expect(JSON.stringify({ parseErr, authErr, warns })).not.toContain(secret)

      const child = spawn(process.execPath, [INTEROP_BRIDGE_SCRIPT], {
        env: { ...process.env, DSH_NTR_INTEROP_URL: cordisUrl, DSH_NTR_INTEROP_TOKEN: token, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      })
      const lines: string[] = []
      let stderr = '', buf = ''
      child.stdout.on('data', chunk => {
        buf += chunk.toString('utf8')
        for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (line !== '') lines.push(line)
        }
      })
      child.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })
      for (const req of [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'cordis_inspect_list', arguments: {} } },
      ]) child.stdin.write(`${JSON.stringify(req)}\n`)

      await new Promise<void>((resolve, reject) => {
        const deadline = setTimeout(() => reject(new Error(`timeout: ${lines.join(' | ')} | err=${stderr}`)), 8000)
        const timer = setInterval(() => { if (lines.length >= 3) { clearInterval(timer); clearTimeout(deadline); resolve() } }, 20)
      })
      child.stdin.end()
      await new Promise<void>(resolve => child.once('close', () => resolve()))

      expect(lines).toHaveLength(3)
      expect(JSON.parse(lines[0]!)).toMatchObject({ id: 1, result: { serverInfo: { name: 'dsh-preset-cordis' } } })
      expect(JSON.parse(lines[1]!)).toMatchObject({ id: 2, result: { tools: [{ name: 'cordis_inspect_list' }] } })
      expect(JSON.parse(lines[2]!)).toMatchObject({ id: 3, result: { content: [{ type: 'text', text: 'CORDIS_OK:{"providers":["service"]}' }] } })
      expect(stderr).toBe('')

      // Revoking the conversation's credential closes the route immediately.
      runtime.revoke('dsh-chat-1')
      expect((await fetch(cordisUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
      })).status).toBe(401)
    } finally {
      await runtime.dispose()
    }
  })
})

describe('NTR Creator Mode automatic preset injection', () => {
  it('injects dsh-preset-cordis only into acp-cordis root chats, leaves normal acp & fork intact, and persists across restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-creator-bridge-'))
    const agentsFile = join(dir, 'agents.json'), catalogFile = join(dir, 'catalog.json')
    const defs: AcpAgentDef[] = [
      { ...def, id: 'http-root', title: 'HTTP Root', env: { MOCK_MCP_HTTP: '1', MOCK_FORK: '1' } },
      { ...def, id: 'stdio-root', title: 'Stdio Root' },
    ]
    const presets: Record<string, string> = {
      'dsh-normal': ACP_PRESET_ID,
      'dsh-normal-fork': ACP_PRESET_ID,
      'dsh-creator-http': ACP_CREATOR_PRESET_ID,
      'dsh-creator-stdio': ACP_CREATOR_PRESET_ID,
      'dsh-child-1': ACP_PRESET_ID,
    }
    const manager = new BridgeManager(defs, new EventHub(), 500, agentsFile, catalogFile, false)
    const runtime = creatorRuntime()
    const nativeTools: NativeToolsMcpService = runtime.getService()
    manager.setNativeToolsMcp(nativeTools)
    manager.setSessionPresetResolver(id => presets[id])

    const serverName = nativeToolsMcpServerName('cordis')
    try {
      const adapter = new AcpLlmAdapter(manager)

      // 1. Normal `acp` root chat stays on shared `http-root`, gets NO dsh-preset-cordis, mints NO credential, and CAN fork.
      await turn(adapter, 'http-root', 'dsh-normal')
      const normalSession = manager.bridges.get('http-root')!.sessionList[0]!
      expect((await echoedMcps(manager, normalSession.sessionId)).some(m => m.name === serverName)).toBe(false)
      expect(runtime.activeCount).toBe(0)
      expect((manager as unknown as { catalog: { canForkNow(id: string): boolean } }).catalog.canForkNow('http-root')).toBe(true)
      const forked = await manager.adoptForkedSession('dsh-normal-fork', 'dsh-normal')
      expect(forked.sessionId).toBeTruthy()
      await manager.closeSession(forked.sessionId)
      await manager.closeSession(normalSession.sessionId)

      // 2. Creator `acp-cordis` HTTP root chat gets isolated key, HTTP dsh-preset-cordis, Bearer token, and rejects fork.
      await turn(adapter, 'http-root', 'dsh-creator-http')
      const httpSession = manager.bridges.get('http-root\u0000chat:dsh-creator-http')!.sessionList[0]!
      const httpEntry = (await echoedMcps(manager, httpSession.sessionId)).find(m => m.name === serverName) as {
        type?: string; url?: string; headers?: Array<{ name: string; value: string }>
      } | undefined
      expect(httpEntry?.type).toBe('http')
      expect(httpEntry?.url).toMatch(/\/mcp\/cordis$/)
      const token1 = httpEntry?.headers?.find(h => h.name === 'Authorization')?.value.replace(/^Bearer\s+/, '')
      expect(token1).toBeTruthy()
      expect(runtime.activeCount).toBe(1)
      await expect(manager.adoptForkedSession('dsh-creator-fork', 'dsh-creator-http')).rejects.toThrow(/fork|one process/i)

      // 3. Creator `acp-cordis` non-HTTP root chat gets stdio mcp/interop-bridge.mjs.
      await turn(adapter, 'stdio-root', 'dsh-creator-stdio')
      const stdioSession = manager.bridges.get('stdio-root\u0000chat:dsh-creator-stdio')!.sessionList[0]!
      const stdioEntry = (await echoedMcps(manager, stdioSession.sessionId)).find(m => m.name === serverName) as {
        type?: string; command?: string; args?: string[]; env?: Array<{ name: string; value: string }>
      } | undefined
      expect(stdioEntry?.type).toBeUndefined()
      expect(stdioEntry?.command).toBe(process.execPath)
      expect(stdioEntry?.args?.[0]).toContain('interop-bridge.mjs')
      expect(stdioEntry?.env).toEqual(expect.arrayContaining([
        { name: 'DSH_NTR_INTEROP_URL', value: httpEntry?.url },
        { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
      ]))

      // 4. `/acp` RPC session, probes, and delegated child sessions NEVER receive dsh-preset-cordis or mint credentials.
      const rpc = await manager.startSession('http-root', dir)
      await manager.prompt(rpc.sessionId, 'MCPS please')
      await new Promise(resolve => setTimeout(resolve, 100))
      expect((await echoedMcps(manager, rpc.sessionId)).some(m => m.name === serverName)).toBe(false)
      const countBefore = runtime.activeCount
      await manager.probeAgentModels('http-root')
      localChildRegistry().set('dsh-child-1', { childId: 'dsh-child-1', targetAgentId: 'http-root', generation: 1, residency: 'live', autoAnswered: 0, refused: 0 })
      await turn(adapter, 'http-root', 'dsh-child-1')
      const childSession = manager.bridges.get('http-root\u0000child:dsh-child-1')!.sessionList[0]!
      expect((await echoedMcps(manager, childSession.sessionId)).some(m => m.name === serverName)).toBe(false)
      expect(runtime.activeCount).toBe(countBefore)

      // 5. Persistence & cold restart preserve creator isolation and re-inject on resume with a rotated credential.
      const persisted = JSON.parse(readFileSync(agentsFile, 'utf8')) as { chatSessions?: Array<{ dshSessionId: string; nativeToolsPresets?: string[] }> }
      expect(persisted.chatSessions?.find(s => s.dshSessionId === 'dsh-creator-http')?.nativeToolsPresets).toEqual(['cordis'])
      await manager.shutdownAll()
      expect(runtime.activeCount).toBe(0)

      const mgr2 = new BridgeManager([], new EventHub(), 500, agentsFile, catalogFile, false)
      mgr2.setNativeToolsMcp(nativeTools)
      try {
        expect(mgr2.bridges.has('http-root\u0000chat:dsh-creator-http')).toBe(true)
        await mgr2.resumeChatSession('dsh-creator-http')
        await turn(new AcpLlmAdapter(mgr2), 'http-root', 'dsh-creator-http')
        const token2 = ((await echoedMcps(mgr2, httpSession.sessionId)).find(m => m.name === serverName) as { headers?: Array<{ name: string; value: string }> })
          ?.headers?.find(h => h.name === 'Authorization')?.value.replace(/^Bearer\s+/, '')
        expect(token2 && token2 !== token1).toBe(true)
        await mgr2.closeSession(httpSession.sessionId)
        expect(runtime.activeCount).toBe(0)
      } finally {
        await mgr2.shutdownAll()
      }
    } finally {
      localChildRegistry().delete('dsh-child-1')
      await manager.shutdownAll()
      await runtime.dispose()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})
