import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, rmSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  AcpLlmAdapter,
  BridgeManager,
  DSH_ACP_SUBAGENTS_MCP_NAME,
  InteropMcpAccessGate,
  InteropMcpHttpServer,
  InteropTokenStore,
  createInteropBridgeSeam,
  localChildRegistry,
  rememberLocalChild,
} from '../../src/bridge.ts'
import { prepareRootSessionMcp } from '../../src/bridge/mcp.ts'
import { handleLine } from '../../mcp/interop-bridge.mjs'
import { EventHub } from '../../src/impl.ts'
import { type AcpAgentDef } from '../../src/protocol.ts'
import { def, hostLoopTurn } from './harness.ts'

const BRIDGE_SCRIPT = fileURLToPath(new URL('../../mcp/interop-bridge.mjs', import.meta.url))

async function echoedMcps(manager: BridgeManager, sessionId: string): Promise<Array<Record<string, unknown>>> {
  const view = await manager.transcript(sessionId)
  const text = view.entries
    .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
    .map(entry => String((entry.update.content as { text?: string }).text ?? ''))
    .join('')
  const begin = text.indexOf('MCPS_BEGIN')
  const end = text.indexOf('MCPS_END')
  if (begin < 0 || end <= begin) throw new Error(`missing MCPS marker in transcript: ${text}`)
  return JSON.parse(text.slice(begin + 'MCPS_BEGIN'.length, end)) as Array<Record<string, unknown>>
}

describe('Stage 2: loopback HTTP MCP, stdio bridge fallback, tokens, and access gate', () => {
  it('manages hashed token lifecycle, single-attempt revocation, and access gate checks', async () => {
    const tokens = new InteropTokenStore()
    const first = tokens.issue('dsh-root-1', 'opencode')
    expect(first.binding.generation).toBe(1)
    expect(first.binding.tokenHash).toBe(createHash('sha256').update(first.token).digest('hex'))
    expect(JSON.stringify(first.binding)).not.toContain(first.token)
    expect(tokens.resolve(first.token)?.callerDshSessionId).toBe('dsh-root-1')

    // Rotating invalidates the previous token while keeping monotonic generation.
    const second = tokens.issue('dsh-root-1', 'opencode')
    expect(second.binding.generation).toBe(2)
    expect(tokens.resolve(first.token)).toBeUndefined()
    expect(tokens.resolve(second.token)?.generation).toBe(2)

    // Revoking the old tokenHash never drops the newer token.
    tokens.revokeTokenHash(first.binding.tokenHash)
    expect(tokens.resolve(second.token)?.generation).toBe(2)

    let allowFlag = true
    let rootFlag = true
    let agentObj: { id: string; disposed?: boolean; session: { id: string; header: { origin: string; agentPreset: string } } } | undefined = {
      id: 'dsh-root-1',
      session: { id: 'dsh-root-1', header: { origin: 'user', agentPreset: 'acp' } },
    }
    const gate = new InteropMcpAccessGate({
      tokens,
      defOf: agentId => (agentId === 'opencode' ? { id: 'opencode', allowChatDelegate: allowFlag } : undefined),
      getAgent: id => (id === 'dsh-root-1' ? agentObj : undefined),
      isRootAgent: () => rootFlag,
      resolveName: async (_caller, name) => (name === 'worker-1' ? 'child-1' : (() => { throw new Error('not found') })()),
      listDescendants: async () => [{ id: 'child-1', label: 'opencode' }],
    })

    expect(gate.authenticateToken(second.token)).toBe(true)
    expect(gate.authorizeCall(second.token, true)).toMatchObject({ ok: true })
    expect(await gate.resolveOwnedChild(agentObj, 'worker-1', new AbortController().signal)).toEqual({ ok: true, targetId: 'child-1' })

    // Non-descendant resolved id is blocked by ownership verification.
    const foreignGate = new InteropMcpAccessGate({
      tokens,
      defOf: () => ({ id: 'opencode', allowChatDelegate: true }),
      getAgent: () => agentObj,
      resolveName: async () => 'foreign-child',
      listDescendants: async () => [{ id: 'child-1' }],
    })
    expect(await foreignGate.resolveOwnedChild(agentObj, 'foreign', new AbortController().signal)).toMatchObject({ ok: false })

    // Subagent origin, wrong preset, missing/disposed caller, listDescendants throw, & non-root rejection.
    agentObj = { id: 'dsh-root-1', session: { id: 'dsh-root-1', header: { origin: 'subagent', agentPreset: 'acp' } } }
    expect(gate.authorizeCall(second.token, true)).toMatchObject({ ok: false, code: 'not_root' })

    agentObj = { id: 'dsh-root-1', session: { id: 'dsh-root-1', header: { origin: 'user', agentPreset: 'standard' } } }
    expect(gate.authorizeCall(second.token, true)).toMatchObject({ ok: false, code: 'not_root' })

    agentObj = { id: 'dsh-root-1', disposed: true, session: { id: 'dsh-root-1', header: { origin: 'user', agentPreset: 'acp' } } }
    expect(gate.authorizeCall(second.token, true)).toMatchObject({ ok: false, code: 'caller_unavailable' })

    agentObj = undefined
    expect(gate.authorizeCall(second.token, true)).toMatchObject({ ok: false, code: 'caller_unavailable' })

    agentObj = { id: 'dsh-root-1', session: { id: 'dsh-root-1', header: { origin: 'user', agentPreset: 'acp' } } }
    rootFlag = false
    expect(gate.authorizeCall(second.token, true)).toMatchObject({ ok: false, code: 'not_root' })
    rootFlag = true

    const throwingListGate = new InteropMcpAccessGate({
      tokens,
      defOf: () => ({ id: 'opencode', allowChatDelegate: true }),
      getAgent: () => agentObj,
      resolveName: async () => 'child-1',
      listDescendants: async () => { throw new Error('catalog read failed') },
    })
    expect(await throwingListGate.resolveOwnedChild(agentObj, 'worker-1', new AbortController().signal)).toEqual({
      ok: false,
      reason: 'catalog read failed',
    })

    // Scope isolation guard on prepareRootSessionMcp: only `{ kind: 'chat' }` non-child gets credentials.
    const seam = createInteropBridgeSeam(tokens, () => async () => 'http://127.0.0.1:9999/mcp')
    const baseTokens = tokens.activeCount
    expect(await prepareRootSessionMcp({ id: 'opencode', allowChatDelegate: true }, { kind: 'probe' }, undefined, seam, undefined, 'dsh-x', false)).toEqual({})
    expect(await prepareRootSessionMcp({ id: 'opencode', allowChatDelegate: true }, { kind: 'child', dshSessionId: 'dsh-x' }, undefined, seam, undefined, 'dsh-x', false)).toEqual({})
    expect(await prepareRootSessionMcp({ id: 'opencode', allowChatDelegate: true }, { kind: 'ephemeral', token: 'e1' }, undefined, seam, undefined, 'dsh-x', false)).toEqual({})
    expect(await prepareRootSessionMcp({ id: 'opencode', allowChatDelegate: true }, { kind: 'agent' }, undefined, seam, undefined, 'dsh-x', false)).toEqual({})
    expect(await prepareRootSessionMcp({ id: 'opencode', allowChatDelegate: true }, { kind: 'chat', dshSessionId: 'dsh-x' }, undefined, seam, undefined, 'dsh-x', true)).toEqual({})
    expect(tokens.activeCount).toBe(baseTokens)
    // A chat scope without `allowChatDelegate` gets no subagent token…
    expect(await prepareRootSessionMcp({ id: 'opencode' }, { kind: 'chat', dshSessionId: 'dsh-x' }, undefined, seam, undefined, 'dsh-x', false)).toEqual({})
    expect(tokens.activeCount).toBe(baseTokens)
    // …while an isolated creator chat gets exactly one, with HTTP transport when the agent advertises it.
    const granted = await prepareRootSessionMcp(
      { id: 'opencode', allowChatDelegate: true }, { kind: 'chat', dshSessionId: 'dsh-x' }, undefined, seam, undefined, 'dsh-x', false,
    )
    expect(granted.interop).toMatchObject({ url: 'http://127.0.0.1:9999/mcp', httpSupported: false })
    expect(tokens.activeCount).toBe(baseTokens + 1)
    tokens.revokeSession('dsh-x')

    // Config disabled rejection & agent revocation.
    allowFlag = false
    expect(gate.authenticateToken(second.token)).toBe(false)
    expect(gate.authorizeCall(second.token, true)).toMatchObject({ ok: false, code: 'delegate_disabled' })

    allowFlag = true
    tokens.revokeAgent('opencode')
    expect(tokens.resolve(second.token)).toBeUndefined()
  })

  it('serves Streamable HTTP MCP endpoints and bridges stdio JSON-RPC cleanly without 202 parse errors', async () => {
    const tokens = new InteropTokenStore()
    const { token } = tokens.issue('dsh-http-1', 'opencode')
    const server = new InteropMcpHttpServer({
      serverInfo: { name: DSH_ACP_SUBAGENTS_MCP_NAME, version: '0.5.8' },
      authenticateToken: raw => tokens.resolve(raw) !== undefined,
      listTools: () => [{ name: 'ping_tool', description: 'test tool', inputSchema: { type: 'object', properties: {} } }],
      callTool: async (_raw, params) => ({ content: [{ type: 'text', text: `called:${params.name}` }] }),
    })

    const [startedA, startedB] = await Promise.all([server.ensureStarted(), server.ensureStarted()])
    expect(startedA.port).toBe(startedB.port)
    const { url } = startedA
    try {
      // Unauthenticated and bad tokens return 401; wrong path returns 404.
      expect((await fetch(url, { method: 'POST', body: '{}' })).status).toBe(401)
      expect((await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer wrong' }, body: '{}' })).status).toBe(401)
      expect((await fetch(url.replace('/mcp', '/other'), { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: '{}' })).status).toBe(404)

      // Oversized payload returns 413 cleanly; malformed JSON, unknown method, invalid params, and version fallback return JSON-RPC frames.
      const tooBig = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: 'x'.repeat(4 * 1024 * 1024 + 32),
      })
      expect(tooBig.status).toBe(413)

      const parseErr = await (await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: '{bad json',
      })).json() as { error: { code: number } }
      expect(parseErr.error.code).toBe(-32700)

      const methodErr = await (await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'unknown/method' }),
      })).json() as { error: { code: number } }
      expect(methodErr.error.code).toBe(-32601)

      const paramsErr = await (await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: '' } }),
      })).json() as { error: { code: number } }
      expect(paramsErr.error.code).toBe(-32602)

      const fallbackInit = await (await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'initialize', params: { protocolVersion: '1999-01-01' } }),
      })).json() as { result: { protocolVersion: string } }
      expect(fallbackInit.result.protocolVersion).toBe('2025-06-18')

      // Bridge helper returns JSON-RPC errors on malformed input, 401, and network failure without leaking the bearer token.
      const warns: string[] = []
      const bridgeSecret = 'secret-never-leak-token'
      const parseBridgeErr = await handleLine('not-json', { url, token: bridgeSecret }, undefined, msg => warns.push(msg))
      expect(parseBridgeErr).toMatchObject({ id: null, error: { code: -32700 } })
      const authBridgeErr = await handleLine(JSON.stringify({ jsonrpc: '2.0', id: 20, method: 'ping' }), { url, token: bridgeSecret }, undefined, msg => warns.push(msg))
      expect(authBridgeErr).toMatchObject({ id: 20, error: { code: -32603 } })
      const netBridgeErr = await handleLine(JSON.stringify({ jsonrpc: '2.0', id: 21, method: 'ping' }), { url: 'http://127.0.0.1:1/mcp', token: bridgeSecret }, undefined, msg => warns.push(msg))
      expect(netBridgeErr).toMatchObject({ id: 21, error: { code: -32603 } })
      expect(JSON.stringify({ parseBridgeErr, authBridgeErr, netBridgeErr, warns })).not.toContain(bridgeSecret)

      // GET and DELETE return 405 Method Not Allowed with Allow: POST when authenticated.
      const getRes = await fetch(url, { method: 'GET', headers: { Authorization: `Bearer ${token}` } })
      expect(getRes.status).toBe(405)
      expect(getRes.headers.get('allow')).toBe('POST')

      const delRes = await fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })
      expect(delRes.status).toBe(405)
      expect(delRes.headers.get('allow')).toBe('POST')

      // Notification returns 202 with empty body.
      const notifRes = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      })
      expect(notifRes.status).toBe(202)
      expect(await notifRes.text()).toBe('')

      // Drive real stdio child script `mcp/interop-bridge.mjs` against the HTTP server.
      const child = spawn(process.execPath, [BRIDGE_SCRIPT], {
        env: {
          ...process.env,
          DSH_NTR_INTEROP_URL: url,
          DSH_NTR_INTEROP_TOKEN: token,
          ELECTRON_RUN_AS_NODE: '1',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })

      const lines: string[] = []
      let stderrText = ''
      let stdoutBuf = ''
      child.stdout.on('data', chunk => {
        stdoutBuf += chunk.toString('utf8')
        let nl: number
        while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
          const line = stdoutBuf.slice(0, nl).trim()
          stdoutBuf = stdoutBuf.slice(nl + 1)
          if (line !== '') lines.push(line)
        }
      })
      child.stderr.on('data', chunk => { stderrText += chunk.toString('utf8') })

      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })}\n`)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ping_tool', arguments: {} } })}\n`)

      await new Promise<void>((resolve, reject) => {
        const deadline = setTimeout(() => reject(new Error(`timeout waiting for bridge output: ${lines.join(' | ')} | err: ${stderrText}`)), 8000)
        const timer = setInterval(() => {
          if (lines.length >= 2) {
            clearInterval(timer)
            clearTimeout(deadline)
            resolve()
          }
        }, 25)
      })
      child.stdin.end()
      await new Promise<void>(resolve => child.once('close', () => resolve()))

      // Only the two requests wrote lines to stdout; `notifications/initialized` (202) wrote zero stdout lines.
      expect(lines).toHaveLength(2)
      const initReply = JSON.parse(lines[0]!) as { id: number; result: { protocolVersion: string } }
      expect(initReply).toMatchObject({ id: 1, result: { protocolVersion: '2025-06-18' } })
      const callReply = JSON.parse(lines[1]!) as { id: number; result: { content: Array<{ text: string }> } }
      expect(callReply).toMatchObject({ id: 2, result: { content: [{ type: 'text', text: 'called:ping_tool' }] } })
      expect(stderrText).toBe('')
    } finally {
      await server.stop()
    }
  })

  it('negotiates http vs stdio bridge per agent capability, isolates scopes, and rotates/revokes tokens on resume and release', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-stage2-'))
    const childId = 'dsh-stage2-child'
    localChildRegistry().delete(childId)

    const defs: AcpAgentDef[] = [
      { ...def, id: 'http-root', title: 'HTTP Root', allowChatDelegate: true, env: { MOCK_MCP_HTTP: '1' } },
      { ...def, id: 'stdio-root', title: 'Stdio Root', allowChatDelegate: true },
      { ...def, id: 'plain-agent', title: 'Plain Agent' },
    ]
    const hub = new EventHub()
    const manager = new BridgeManager(defs, hub, 500, join(dir, 'agents.json'), join(dir, 'catalog.json'), false)
    const server = new InteropMcpHttpServer({
      serverInfo: { name: DSH_ACP_SUBAGENTS_MCP_NAME, version: '0.5.8' },
      authenticateToken: raw => manager.interopTokens.resolve(raw) !== undefined,
      listTools: () => [],
      callTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    })
    manager.setInteropMcpUrl(async () => (await server.ensureStarted()).url)

    try {
      const adapter = new AcpLlmAdapter(manager)

      // 1. HTTP-capable root chat receives direct HTTP MCP entry with Bearer token.
      await hostLoopTurn(adapter, {
        model: 'http-root',
        sessionId: 'dsh-root-http',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'MCPS please' }] }],
      })
      const httpSession = manager.bridges.get('http-root\u0000chat:dsh-root-http')!.sessionList[0]!
      const httpMcps = await echoedMcps(manager, httpSession.sessionId)
      const httpInterop = httpMcps.find(m => m.name === DSH_ACP_SUBAGENTS_MCP_NAME) as {
        name: string; type?: string; url?: string; headers?: Array<{ name: string; value: string }>
      } | undefined
      expect(httpInterop).toBeDefined()
      expect(httpInterop?.type).toBe('http')
      expect(httpInterop?.url).toBe(server.url)
      const token1 = httpInterop?.headers?.find(h => h.name === 'Authorization')?.value.replace(/^Bearer\s+/, '')
      expect(token1).toBeTruthy()
      expect(manager.interopTokens.resolve(token1)?.callerDshSessionId).toBe('dsh-root-http')
      expect(manager.interopTokens.resolve(token1)?.generation).toBe(1)

      // 2. Non-HTTP root chat falls back to stdio interop-bridge.mjs (without `type` field on wire).
      await hostLoopTurn(adapter, {
        model: 'stdio-root',
        sessionId: 'dsh-root-stdio',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'MCPS please' }] }],
      })
      const stdioSession = manager.bridges.get('stdio-root\u0000chat:dsh-root-stdio')!.sessionList[0]!
      const stdioMcps = await echoedMcps(manager, stdioSession.sessionId)
      const stdioInterop = stdioMcps.find(m => m.name === DSH_ACP_SUBAGENTS_MCP_NAME) as {
        name: string; type?: string; command?: string; args?: string[]; env?: Array<{ name: string; value: string }>
      } | undefined
      expect(stdioInterop).toBeDefined()
      expect(stdioInterop?.type).toBeUndefined()
      expect(stdioInterop?.command).toBe(process.execPath)
      expect(stdioInterop?.args?.[0]).toContain('interop-bridge.mjs')
      expect(stdioInterop?.env).toEqual(expect.arrayContaining([
        { name: 'DSH_NTR_INTEROP_URL', value: server.url },
        { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
      ]))

      // 3. Delegated `child` NEVER receives `dsh-acp-subagents` (depth = 1), even on an `allowChatDelegate: true` agent.
      rememberLocalChild({
        childId,
        targetAgentId: 'http-root',
        generation: 1,
        workspaceRoot: tmpdir(),
        residency: 'live',
        hasPrompted: false,
        prompting: false,
      })
      await hostLoopTurn(adapter, {
        model: 'http-root',
        sessionId: childId,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'MCPS please' }] }],
      })
      const childSession = manager.bridges.get(`http-root\u0000child:${childId}`)!.sessionList[0]!
      const childMcps = await echoedMcps(manager, childSession.sessionId)
      expect(childMcps.some(m => m.name === DSH_ACP_SUBAGENTS_MCP_NAME)).toBe(false)

      // 4. `/acp` RPC session & probe NEVER receive `dsh-acp-subagents`.
      const rpc = await manager.startSession('http-root', tmpdir())
      await manager.prompt(rpc.sessionId, 'MCPS please')
      await new Promise(resolve => setTimeout(resolve, 100))
      const rpcMcps = await echoedMcps(manager, rpc.sessionId)
      expect(rpcMcps.some(m => m.name === DSH_ACP_SUBAGENTS_MCP_NAME)).toBe(false)
      const tokensBeforeProbe = manager.interopTokens.activeCount
      await manager.probeAgentModels('http-root')
      expect(manager.interopTokens.activeCount).toBe(tokensBeforeProbe)

      // 5. Idle release revokes token1 (401 on HTTP); cold resume rotates to token2 (generation 2).
      manager.releaseIdleProcesses('http-root')
      expect(manager.interopTokens.resolve(token1)).toBeUndefined()
      expect((await fetch(server.url!, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token1}` },
        body: '{}',
      })).status).toBe(401)

      await manager.resumeChatSession('dsh-root-http')
      await hostLoopTurn(adapter, {
        model: 'http-root',
        sessionId: 'dsh-root-http',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'MCPS please' }] }],
      })
      const resumedMcps = await echoedMcps(manager, httpSession.sessionId)
      const token2 = (resumedMcps.find(m => m.name === DSH_ACP_SUBAGENTS_MCP_NAME) as {
        headers?: Array<{ name: string; value: string }>
      })?.headers?.find(h => h.name === 'Authorization')?.value.replace(/^Bearer\s+/, '')
      expect(token2).toBeTruthy()
      expect(token2).not.toBe(token1)
      expect(manager.interopTokens.resolve(token2)?.generation).toBe(2)

      // 6. Hot-toggled legacy shared-process session (`scope.kind === 'agent'`) NEVER leaks interop token on resume.
      await hostLoopTurn(adapter, {
        model: 'plain-agent',
        sessionId: 'dsh-legacy-shared',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      })
      manager.defOf('plain-agent')!.allowChatDelegate = true
      manager.releaseIdleProcesses('plain-agent')
      await manager.resumeChatSession('dsh-legacy-shared')
      await hostLoopTurn(adapter, {
        model: 'plain-agent',
        sessionId: 'dsh-legacy-shared',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'MCPS please' }] }],
      })
      const legacySession = manager.bridges.get('plain-agent')!.sessionList[0]!
      const legacyMcps = await echoedMcps(manager, legacySession.sessionId)
      expect(legacyMcps.some(m => m.name === DSH_ACP_SUBAGENTS_MCP_NAME)).toBe(false)

      // 7. `closeSession`, `stopAgent`, and `shutdownAll` revoke active tokens.
      expect(manager.interopTokens.resolve(token2)).toBeDefined()
      await manager.closeSession(httpSession.sessionId)
      expect(manager.interopTokens.resolve(token2)).toBeUndefined()

      const stdioToken = stdioInterop?.env?.find(e => e.name === 'DSH_NTR_INTEROP_TOKEN')?.value
      expect(manager.interopTokens.resolve(stdioToken)).toBeDefined()
      await manager.stopAgent('stdio-root')
      expect(manager.interopTokens.resolve(stdioToken)).toBeUndefined()

      await hostLoopTurn(adapter, {
        model: 'http-root',
        sessionId: 'dsh-root-http-shutdown',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'MCPS please' }] }],
      })
      expect(manager.interopTokens.activeCount).toBeGreaterThan(0)
      await manager.shutdownAll()
      expect(manager.interopTokens.activeCount).toBe(0)
    } finally {
      localChildRegistry().delete(childId)
      await manager.shutdownAll()
      await server.stop()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})
