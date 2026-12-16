/**
 * Real ACP process + real BridgeManager: tool-mode advisor injects the built-in
 * loopback MCP server into an isolated root NTR chat even when
 * `allowChatDelegate` is off, and the live server serves the `advisor` tool.
 */
import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpLocalSubagentProvider, createInteropMcpRuntime } from '../../src/bridge.ts'
import { createContinuableHarness, type ContinuableHarness } from './continuable-harness.ts'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function registerHarnessCleanup(harness: ContinuableHarness): void {
  cleanups.push(async () => {
    await harness.dispose()
    try { rmSync(harness.workspace, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }) } catch { /* windows temp handle release */ }
  })
}

async function echoedMcps(harness: ContinuableHarness, sessionId: string): Promise<Array<Record<string, unknown>>> {
  const view = await harness.manager.transcript(sessionId)
  const text = view.entries
    .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
    .map(entry => String((entry.update.content as { text?: string }).text ?? ''))
    .join('')
  const begin = text.indexOf('MCPS_BEGIN')
  const end = text.indexOf('MCPS_END')
  if (begin < 0 || end <= begin) throw new Error(`missing MCPS marker in transcript: ${text}`)
  return JSON.parse(text.slice(begin + 'MCPS_BEGIN'.length, end)) as Array<Record<string, unknown>>
}

async function mcpRpc(
  url: string,
  token: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  expect(response.status).toBe(200)
  const body = await response.json() as { result?: Record<string, unknown>; error?: unknown }
  expect(body.error).toBeUndefined()
  return body.result ?? {}
}

describe('NTR tool-mode advisor MCP injection', () => {
  it('isolates the chat process, injects the advisor-capable server, and serves its tool', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    registerHarnessCleanup(harness)
    await harness.ctx.agentPresets.select(harness.root, 'acp')
    expect(harness.manager.defOf('mock')?.allowChatDelegate).toBeUndefined()
    await harness.manager.setAdvisorSettings({
      enabled: true,
      mode: 'tool',
      channel: 'native',
      model: { provider: 'advtest', model: 'advisor' },
    })
    const runtime = createInteropMcpRuntime({
      tokens: harness.manager.interopTokens,
      serverVersion: '0.7.1',
      continuableAvailable: () => false,
      defOf: agentId => harness.manager.defOf(agentId),
      agentViews: () => harness.manager.agentViews(),
      delegateSettings: () => harness.manager.delegateSettings(),
      resolveDelegate: () => { throw new Error('unused') },
      validateLocalCwd: () => {},
      childTurnBusy: () => false,
      canReplaceLocalChildTurn: () => false,
      isTurnActive: dshSessionId => harness.manager.turnStreamFor(dshSessionId) !== undefined,
      setInteropMcpUrl: ensurer => harness.manager.setInteropMcpUrl(ensurer),
      getCtxService: name => { try { return harness.ctx.get(name as never) } catch { return undefined } },
      onEvent: (event, listener) => harness.ctx.on(event as never, listener as never),
      probeSubagents: () => harness.ctx.subagents as never,
      delegateAvailable: () => false,
      advisorToolActive: () => true,
      advisorAvailable: async () => true,
      advisorConsult: async () => 'Requirements: keep the scope.\nRisks: none.',
    })
    cleanups.push(() => runtime.dispose())

    await harness.runTurn(harness.root, 'MCPS please')
    const bridgeKey = `mock\u0000chat:${harness.root.id}`
    expect(harness.manager.bridges.has(bridgeKey)).toBe(true)
    expect(harness.manager.bridges.has('mock')).toBe(false)
    const session = harness.manager.bridges.get(bridgeKey)!.sessionList[0]!
    const mcps = await echoedMcps(harness, session.sessionId)
    const interop = mcps.find(entry => entry.name === 'dsh-acp-subagents')
    expect(interop).toBeDefined()
    const url = String(
      (interop?.env as Array<{ name: string; value: string }> | undefined)?.find(e => e.name === 'DSH_NTR_INTEROP_URL')?.value ??
      interop?.url ?? '',
    )
    const token = String(
      (interop?.env as Array<{ name: string; value: string }> | undefined)?.find(e => e.name === 'DSH_NTR_INTEROP_TOKEN')?.value ??
      (interop?.headers as Array<{ name: string; value: string }> | undefined)?.find(h => h.name === 'Authorization')?.value.replace(/^Bearer\s+/, '') ??
      '',
    )
    expect(url).not.toBe('')
    expect(token).not.toBe('')

    const listed = await mcpRpc(url, token, 'tools/list') as { tools?: Array<{ name: string }> }
    expect(listed.tools?.map(tool => tool.name)).toEqual(['advisor'])
    const called = await mcpRpc(url, token, 'tools/call', { name: 'advisor', arguments: {} }) as {
      content?: Array<{ type: string; text: string }>
      isError?: boolean
    }
    expect(called.isError).toBeUndefined()
    expect(called.content?.[0]?.text).toContain('Requirements: keep the scope.')
  }, 60_000)
})
