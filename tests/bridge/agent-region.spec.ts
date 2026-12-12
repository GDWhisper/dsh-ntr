/**
 * `agent/set-region` — the login panel's release preference, end to end
 * against a real manager (but no child: the RPC never spawns).
 *
 * What must hold, and why each one is here rather than in the pure
 * classification spec:
 * - it PERSISTS (a host restart reads it back) and it CLEARS on a blank value,
 *   because "follow" is stored as the absence of the key, not as `''`;
 * - it announces `agent/exposure` with the field, because an open settings card
 *   patches its definition copy from that frame — without it the selector would
 *   keep showing the old release and the next full save would write it back;
 * - a failed strict write ROLLS BACK the live definition and stays silent;
 * - it never goes through `agent/save` (which stops the agent and kills every
 *   live session) — the whole hot-apply is the mutated definition;
 * - an agent whose program nobody measured answers `versioned: false` and no
 *   method carries a `region`: the panel must not offer a grouping it cannot
 *   make honestly.
 *
 * The measured codebuddy facts behind the table itself live in
 * `tests/bridge/auth-facts.spec.ts`.
 *
 * TIMEOUTS: every case here asserts STATE (what was written, what the roster
 * reports, which frames went out), never wall-clock behaviour — so each one
 * carries the same 30 s bound the bridge bucket reserves for cases that boot a
 * real manager, exactly as `vitest.config.ts` prescribes ("cases keep the 5 s
 * default … this bound is about the OS reaping children, never about what a
 * case asserts"). The 5 s default reddened two of these in one full-suite run
 * (408 s vs 456 s total on a busy box) while both pass alone in ~300 ms.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { BridgeManager } from '../../src/bridge.ts'
import { dispatchRpc, EventHub } from '../../src/impl.ts'
import type { AcpAgentDef, AcpAgentDef as Def, AcpEvent } from '../../src/protocol.ts'
import { def as mockDef } from './harness.ts'

const roots: string[] = []
afterAll(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function boot(label: string, storage?: string) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-region-'))
  roots.push(root)
  const hub = new EventHub()
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  const agentDef: AcpAgentDef = { ...mockDef, id: label }
  const statePath = storage ?? join(root, 'agents.json')
  const manager = new BridgeManager([agentDef], hub, 500, statePath, join(root, 'catalog.json'))
  return { manager, events, root, statePath, agentDef }
}

/** The stored preference as the roster reports it (what the panel renders). */
async function storedRegion(manager: BridgeManager, agentId: string): Promise<string | undefined> {
  return (await manager.detectAgents()).find(info => info.id === agentId)?.currentConfig?.region
}

describe('agent/set-region (lightweight, strictly persisted)', () => {
  it('persists the release, announces it, and clears it on a blank value', async () => {
    const h = boot('region-persist')
    try {
      const before = h.events.length
      await dispatchRpc(h.manager, 'agent/set-region', { agentId: 'region-persist', region: 'cn' })
      expect(await storedRegion(h.manager, 'region-persist')).toBe('cn')
      const exposure = h.events.slice(before).find(event => event.type === 'agent/exposure' && event.agentId === 'region-persist')
      expect(exposure?.type === 'agent/exposure' ? exposure.region : undefined).toBe('cn')
      // No process was touched: the RPC is a definition edit, never a save.
      expect((h.events.slice(before)).some(event => event.type === 'agent/status' && event.state === 'starting')).toBe(false)

      // A fresh manager on the same file (a host restart) reads it back.
      const again = new BridgeManager([h.agentDef], new EventHub(), 500, h.statePath, join(h.root, 'catalog.json'))
      try {
        expect(await storedRegion(again, 'region-persist')).toBe('cn')
        // The blank value is the explicit "follow" answer: the key goes away.
        await dispatchRpc(again, 'agent/set-region', { agentId: 'region-persist', region: '' })
        expect(await storedRegion(again, 'region-persist')).toBeUndefined()
        const persisted = JSON.parse(readFileSync(h.statePath, 'utf8')) as { agents?: Array<{ region?: string }> }
        expect(persisted.agents?.[0]?.region).toBeUndefined()
      } finally {
        await again.shutdownAll()
      }
    } finally {
      await h.manager.shutdownAll()
    }
  }, 30_000)

  it('refuses an unknown release instead of silently behaving like "follow"', async () => {
    const h = boot('region-bad')
    try {
      await expect(dispatchRpc(h.manager, 'agent/set-region', { agentId: 'region-bad', region: 'us' }))
        .resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
      expect(await storedRegion(h.manager, 'region-bad')).toBeUndefined()
      // Nothing reached the disk either.
      expect(existsSync(h.statePath)).toBe(false)
    } finally {
      await h.manager.shutdownAll()
    }
  }, 30_000)

  it('rolls the definition back and broadcasts nothing when the strict write fails', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-region-'))
    roots.push(root)
    // The parent directory does not exist, so the strict write throws.
    const statePath = join(root, 'missing-dir', 'agents.json')
    const h = boot('region-rollback', statePath)
    try {
      await dispatchRpc(h.manager, 'agent/set-region', { agentId: 'region-rollback', region: 'intl' })
        .then(result => expect(result).toMatchObject({ ok: false, error: { code: 'persist_failed' } }))
      expect(existsSync(statePath)).toBe(false)
      // The shared definition every reader sees was restored…
      const def: Def | undefined = (h.manager as unknown as { defsMap: Map<string, Def> }).defsMap.get('region-rollback')
      expect(def?.region).toBeUndefined()
      // …and no frame claims the value that never landed.
      expect(h.events.filter(event => event.type === 'agent/exposure')).toEqual([])
    } finally {
      await h.manager.shutdownAll()
    }
  }, 30_000)

  it('answers `versioned: false` and no per-method region for a program nobody measured', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-region-'))
    roots.push(root)
    const hub = new EventHub()
    const agentDef: AcpAgentDef = { ...mockDef, id: 'region-unknown', env: { MOCK_AUTH: '1' } }
    const manager = new BridgeManager([agentDef], hub, 500, join(root, 'agents.json'), join(root, 'catalog.json'))
    try {
      const result = await dispatchRpc(manager, 'agent/auth-methods', { agentId: 'region-unknown' })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      const value = result.value as { methods: Array<Record<string, unknown>>; versioned?: boolean }
      expect(value.methods).toHaveLength(3)
      expect(value.versioned).toBe(false)
      for (const method of value.methods) expect(method).not.toHaveProperty('region')
    } finally {
      await manager.shutdownAll()
    }
  }, 30_000)
})
