/**
 * `nativeVisible` as a SETTING: what it defaults to, what a write puts on disk,
 * what a restart reads back, and what a bad payload is refused.
 *
 * The switch is the ONLY thing standing between "ACP models are invisible to
 * DSH's native selector" (the historical isolation, docs/acp-convergence.md
 * §1.1 / §2.2) and "every conversation can see and pick them", so it has to be
 * explicit, per-agent and strictly persisted.
 *
 * Driven through `dispatchRpc` (the real `/acp` surface) on a real
 * `BridgeManager`, exactly like the sibling `dsh-skills` switch — the same
 * lightweight, in-place, no-restart write path.
 *
 * Spec: docs/plan/acp-native-model-exposure.md §3.3 / §5 step 1.
 */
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

interface Booted {
  manager: BridgeManager
  /** Everything the host broadcast since boot, in order. */
  events: AcpEvent[]
  /** Where `agents.json` would be written. */
  statePath: string
  close(): Promise<void>
}

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-native-visible-'))
  roots.push(root)
  return root
}

/** Boot a manager over `root`; a `statePath` inside a missing directory makes every write fail. */
function boot(root: string, statePath = join(root, 'agents.json'), defs: AcpAgentDef[] = []): Booted {
  const hub = new EventHub()
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  const manager = new BridgeManager(defs, hub, 500, statePath, join(root, 'catalog.json'), false)
  return { manager, events, statePath, close: () => manager.shutdownAll() }
}

/** A definition with no process behind it: the switch needs only the def. */
function def(extra: Partial<AcpAgentDef> = {}): AcpAgentDef {
  return { id: 'pi', title: 'pi', command: 'pi-acp', args: [], env: {}, allowedCwdRoots: [], ...extra }
}

/**
 * The stored switch as the settings card reads it (`agents/detect` hands back the
 * shared def): the RAW field, because absent and `false` are the same state and
 * only an explicit `true` is ever written.
 */
async function storedNativeVisible(manager: BridgeManager): Promise<boolean | undefined> {
  const result = await dispatchRpc(manager, 'agents/detect', {})
  const agents = (result as { ok: true; value: { agents: DetectedAgentInfo[] } }).value.agents
  const config = agents.find(info => info.id === 'pi')?.currentConfig
  return config?.nativeVisible
}

/** The persisted file as plain JSON (only valid once something has written it). */
function readState(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>
}

describe('the native-selector visibility switch', () => {
  it('is off by default and writes no state file until asked', async () => {
    const h = boot(makeRoot())
    try {
      expect(await storedNativeVisible(h.manager)).toBeUndefined()
      // Reading is not writing: a deployment that never touched the switch keeps
      // exactly the state file it had (here: none).
      expect(existsSync(h.statePath)).toBe(false)
    } finally {
      await h.close()
    }
  })

  it('persists the opt-in on the definition, answers the exposure frame, and never saves or restarts', async () => {
    const h = boot(makeRoot(), undefined, [def()])
    try {
      await expect(dispatchRpc(h.manager, 'agent/set-native-visible', { agentId: 'pi', nativeVisible: true }))
        .resolves.toEqual({ ok: true, value: { done: true } })
      const stored = readState(h.statePath) as { agents: Array<Record<string, unknown>> }
      expect(stored.agents[0]).toMatchObject({ id: 'pi', nativeVisible: true })
      expect(await storedNativeVisible(h.manager)).toBe(true)
      // The browser patches its open card from this frame; an older host half
      // omits the key, and a missing field must read as "not advertised".
      expect(h.events.filter(event => event.type === 'agent/exposure').at(-1))
        .toMatchObject({ agentId: 'pi', nativeVisible: true })
      // A lightweight write: no save frame, no process restart.
      expect(h.events.filter(event => event.type === 'agent/save')).toEqual([])

      // Back off: only the opt-in is ever stored, so `false` CLEARS the key
      // instead of leaving `nativeVisible: false` noise in every definition.
      await expect(dispatchRpc(h.manager, 'agent/set-native-visible', { agentId: 'pi', nativeVisible: false }))
        .resolves.toEqual({ ok: true, value: { done: true } })
      const cleared = readState(h.statePath) as { agents: Array<Record<string, unknown>> }
      expect('nativeVisible' in (cleared.agents[0] ?? {})).toBe(false)
      expect(await storedNativeVisible(h.manager)).toBeUndefined()
      expect(h.events.filter(event => event.type === 'agent/exposure').at(-1))
        .not.toMatchObject({ nativeVisible: true })
    } finally {
      await h.close()
    }
  })

  it('survives a restart through the validated state file', async () => {
    const root = makeRoot()
    const first = boot(root, undefined, [def()])
    await dispatchRpc(first.manager, 'agent/set-native-visible', { agentId: 'pi', nativeVisible: true })
    await first.close()

    // A restart re-reads the file through `validateAgentDef`; the opt-in must
    // survive the rebuild (otherwise the next boot silently hides the models
    // again, and a full save would then write the hidden state back).
    const second = boot(root, undefined, [])
    try {
      const stored = readState(second.statePath) as { agents: Array<Record<string, unknown>> }
      expect(stored.agents[0]).toMatchObject({ id: 'pi', nativeVisible: true })
      expect(await storedNativeVisible(second.manager)).toBe(true)
    } finally {
      await second.close()
    }
  })

  it('rejects a non-boolean or unknown-agent call without writing anything', async () => {
    const h = boot(makeRoot(), undefined, [def()])
    try {
      await dispatchRpc(h.manager, 'agent/set-native-visible', { agentId: 'pi', nativeVisible: true })
      const before = readFileSync(h.statePath, 'utf-8')
      for (const payload of [
        { agentId: 'pi' },
        { agentId: 'pi', nativeVisible: 'yes' },
        { agentId: 'pi', nativeVisible: 1 },
        { agentId: 'pi', nativeVisible: null },
        { nativeVisible: true },
      ]) {
        await expect(dispatchRpc(h.manager, 'agent/set-native-visible', payload))
          .resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
      }
      await expect(dispatchRpc(h.manager, 'agent/set-native-visible', { agentId: 'nobody', nativeVisible: true }))
        .resolves.toMatchObject({ ok: false, error: { code: 'unknown_agent' } })
      // No coercion, no write: the file is byte-identical and the value is still
      // the one written above.
      expect(readFileSync(h.statePath, 'utf-8')).toBe(before)
      expect(await storedNativeVisible(h.manager)).toBe(true)
    } finally {
      await h.close()
    }
  })

  it('rolls the definition back (and leaves the disk alone) when the strict write fails', async () => {
    const root = makeRoot()
    // The parent directory does not exist, so `writeFileSync` throws.
    const h = boot(root, join(root, 'missing-dir', 'agents.json'), [def({ nativeVisible: true })])
    try {
      await expect(dispatchRpc(h.manager, 'agent/set-native-visible', { agentId: 'pi', nativeVisible: false }))
        .resolves.toMatchObject({ ok: false, error: { code: 'persist_failed' } })
      expect(existsSync(h.statePath)).toBe(false)
      // The shared definition the adapter reads was restored, and no frame
      // claims the new value.
      expect(await storedNativeVisible(h.manager)).toBe(true)
      expect(h.events.filter(event => event.type === 'agent/exposure')).toEqual([])
    } finally {
      await h.close()
    }
  })

  it('preserves live nativeVisible: true when an omitted agent/save payload lands', async () => {
    const h = boot(makeRoot(), undefined, [def()])
    try {
      await dispatchRpc(h.manager, 'agent/set-native-visible', { agentId: 'pi', nativeVisible: true })
      // Simulates a deferred save queued before the toggle or an older bundle save.
      await expect(h.manager.saveAgent(def())).resolves.toEqual({ done: true })
      expect(await storedNativeVisible(h.manager)).toBe(true)
      const stored = readState(h.statePath) as { agents: Array<Record<string, unknown>> }
      expect(stored.agents[0]).toMatchObject({ id: 'pi', nativeVisible: true })
    } finally {
      await h.close()
    }
  })
})
