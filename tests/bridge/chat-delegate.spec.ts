import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { BridgeManager } from '../../src/bridge.ts'
import { dispatchRpc, EventHub } from '../../src/impl.ts'
import type { AcpAgentDef, AcpEvent, DetectedAgentInfo } from '../../src/protocol.ts'

const roots: string[] = []
afterAll(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-chat-delegate-'))
  roots.push(root)
  return root
}

function boot(root: string, statePath = join(root, 'agents.json'), defs: AcpAgentDef[] = []) {
  const hub = new EventHub()
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  const manager = new BridgeManager(defs, hub, 500, statePath, join(root, 'catalog.json'), false)
  return { manager, events, statePath, close: () => manager.shutdownAll() }
}

function def(extra: Partial<AcpAgentDef> = {}): AcpAgentDef {
  return { id: 'pi', title: 'pi', command: 'pi-acp', args: [], env: {}, allowedCwdRoots: [], ...extra }
}

async function storedChatDelegate(manager: BridgeManager): Promise<boolean | undefined> {
  const result = await dispatchRpc(manager, 'agents/detect', {})
  const agents = (result as { ok: true; value: { agents: DetectedAgentInfo[] } }).value.agents
  return agents.find(info => info.id === 'pi')?.currentConfig?.allowChatDelegate
}

function readState(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>
}

describe('the allowChatDelegate setting and agent/set-chat-delegate RPC', () => {
  it('defaults to off and writes nothing until toggled', async () => {
    const h = boot(makeRoot())
    try {
      expect(await storedChatDelegate(h.manager)).toBeUndefined()
      expect(existsSync(h.statePath)).toBe(false)
    } finally {
      await h.close()
    }
  })

  it('persists opt-in, broadcasts agent/exposure, clears on false, and revokes live interop tokens', async () => {
    const h = boot(makeRoot(), undefined, [def()])
    try {
      await expect(dispatchRpc(h.manager, 'agent/set-chat-delegate', { agentId: 'pi', allowChatDelegate: true }))
        .resolves.toEqual({ ok: true, value: { done: true } })
      const stored = readState(h.statePath) as { agents: Array<Record<string, unknown>> }
      expect(stored.agents[0]).toMatchObject({ id: 'pi', allowChatDelegate: true })
      expect(await storedChatDelegate(h.manager)).toBe(true)
      expect(h.events.filter(event => event.type === 'agent/exposure').at(-1))
        .toMatchObject({ agentId: 'pi', allowChatDelegate: true })

      // Issue an active token while enabled, then flip off -> immediately revoked.
      const issued = h.manager.interopTokens.issue('dsh-root-chat-1', 'pi')
      expect(h.manager.interopTokens.resolve(issued.token)).toBeDefined()

      await expect(dispatchRpc(h.manager, 'agent/set-chat-delegate', { agentId: 'pi', allowChatDelegate: false }))
        .resolves.toEqual({ ok: true, value: { done: true } })
      expect(h.manager.interopTokens.resolve(issued.token)).toBeUndefined()
      const cleared = readState(h.statePath) as { agents: Array<Record<string, unknown>> }
      expect('allowChatDelegate' in (cleared.agents[0] ?? {})).toBe(false)
      expect(await storedChatDelegate(h.manager)).toBeUndefined()
      expect(h.events.filter(event => event.type === 'agent/exposure').at(-1))
        .not.toMatchObject({ allowChatDelegate: true })
    } finally {
      await h.close()
    }
  })

  it('survives a restart through validateAgentDef', async () => {
    const root = makeRoot()
    const first = boot(root, undefined, [def()])
    await dispatchRpc(first.manager, 'agent/set-chat-delegate', { agentId: 'pi', allowChatDelegate: true })
    await first.close()

    const second = boot(root, undefined, [])
    try {
      expect(await storedChatDelegate(second.manager)).toBe(true)
    } finally {
      await second.close()
    }
  })

  it('rejects bad payloads and unknown agents, and rolls back on persist_failed', async () => {
    const root = makeRoot()
    const badDir = join(root, 'missing-dir', 'agents.json')
    const hFail = boot(root, badDir, [def({ allowChatDelegate: true })])
    try {
      await expect(dispatchRpc(hFail.manager, 'agent/set-chat-delegate', { agentId: 'pi', allowChatDelegate: false }))
        .resolves.toMatchObject({ ok: false, error: { code: 'persist_failed' } })
      expect(await storedChatDelegate(hFail.manager)).toBe(true)
      expect(hFail.events.filter(event => event.type === 'agent/exposure')).toEqual([])
      await expect(dispatchRpc(hFail.manager, 'agent/set-chat-delegate', { agentId: 'nobody', allowChatDelegate: true }))
        .resolves.toMatchObject({ ok: false, error: { code: 'unknown_agent' } })
      await expect(dispatchRpc(hFail.manager, 'agent/set-chat-delegate', { agentId: 'pi', allowChatDelegate: 'true' }))
        .resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    } finally {
      await hFail.close()
    }
  })

  it('preserves live allowChatDelegate: true when an omitted agent/save payload lands', async () => {
    const h = boot(makeRoot(), undefined, [def()])
    try {
      await dispatchRpc(h.manager, 'agent/set-chat-delegate', { agentId: 'pi', allowChatDelegate: true })
      await expect(h.manager.saveAgent(def())).resolves.toEqual({ done: true })
      expect(await storedChatDelegate(h.manager)).toBe(true)
    } finally {
      await h.close()
    }
  })
})
