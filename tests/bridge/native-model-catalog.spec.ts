/**
 * The `nativeVisible` opt-in: which agents' models DSH's OWN model catalog
 * advertises, and in what shape.
 *
 * The host's catalog is global and takes no session id, so the default has to
 * stay "advertise nothing" (docs/acp-convergence.md §1.1, §2.2) — an agent that
 * did not ask for it must contribute exactly as little as before. What is being
 * tested here is the NARROW channel the opt-in opens: the same
 * `exposedModels`-filtered variant list the plugin's own seats read, under the
 * same `agentId@choice` ids, so the native selector and the NTR menus can never
 * disagree about which of an agent's models exist.
 *
 * The channel is walked through `AcpLlmAdapter.listModels` — the host's own
 * entry point — rather than a service method, so what is asserted is exactly
 * what a native selector would see.
 *
 * Spec: docs/plan/acp-native-model-exposure.md §3.1 / §5 step 2.
 */
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { AcpLlmAdapter, BridgeManager } from '../../src/bridge.ts'
import { EventHub } from '../../src/impl.ts'
import type { AcpAgentDef } from '../../src/protocol.ts'

const MOCK = fileURLToPath(new URL('../mock-agent.mjs', import.meta.url))

const roots: string[] = []
afterAll(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempRoot(label: string): string {
  const dir = join(tmpdir(), `dsh-ntr-native-catalog-${label}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`)
  roots.push(dir)
  return dir
}

/** The mock agent's launch line. */
function mockDef(id: string, extra: Partial<AcpAgentDef> = {}): AcpAgentDef {
  return {
    id,
    title: id,
    command: process.execPath,
    args: [MOCK],
    env: {},
    cwd: tmpdir(),
    allowedCwdRoots: [tmpdir()],
    ...extra,
  }
}

/** One manager over two agents: `shown` carries the first patch, `hidden` the second. */
async function boot(shown: Partial<AcpAgentDef>, hidden: Partial<AcpAgentDef>) {
  const dir = tempRoot('boot')
  const manager = new BridgeManager(
    [mockDef('shown', shown), mockDef('hidden', hidden)],
    new EventHub(),
    500,
    join(dir, 'agents.json'),
    join(dir, 'catalog.json'),
    false,
  )
  // A catalog is only ever learned from a gesture; the probe is the one that
  // needs no conversation, and it is what fills the list under test.
  await manager.probeAgentModels('shown')
  await manager.probeAgentModels('hidden')
  return { manager, adapter: new AcpLlmAdapter(manager) }
}

/** The raw definition object the manager routes with (shared with live bridges). */
function defOf(manager: BridgeManager, agentId: string): AcpAgentDef {
  const defs = (manager as unknown as { defsMap: Map<string, AcpAgentDef> }).defsMap
  const def = defs.get(agentId)
  if (def === undefined) throw new Error(`no def ${agentId}`)
  return def
}

describe("DSH's own model catalog for the acp provider", () => {
  it('advertises nothing while no agent opted in', async () => {
    const { manager, adapter } = await boot({}, {})
    try {
      // The historical behaviour, unchanged: an unset flag is the quiet state,
      // and BOTH agents have a fully probed catalog they could advertise.
      expect(await adapter.listModels('acp')).toEqual([])
    } finally {
      await manager.shutdownAll()
    }
  })

  it("lists an opted-in agent's exposed variants as agentId@choice", async () => {
    const { manager, adapter } = await boot({ nativeVisible: true }, {})
    try {
      const listed = await adapter.listModels('acp')
      // Default-open `exposedModels`: every published choice is offered, which is
      // what makes a freshly opted-in agent useful without a second click.
      expect(listed).toEqual([
        { provider: 'acp', id: 'shown@mock-model-a', name: 'shown · Mock Model A' },
        {
          provider: 'acp',
          id: 'shown@mock-model-b',
          name: 'shown · Mock Model B',
          description: 'The stronger mock model',
        },
      ])
      // The agent that did NOT opt in contributes nothing, even though its
      // catalog is just as full — the flag is the only isolation there is.
      expect(listed.some(entry => entry.id.startsWith('hidden@'))).toBe(false)
      // The ids are the SAME ones the seats use, so a row picked natively and a
      // row picked in the composer are the same route.
      expect(manager.agentCatalog('shown').variants.map(variant => variant.id))
        .toEqual(['shown@mock-model-a', 'shown@mock-model-b'])
      // And the per-agent view carries the opt-in, which is how the adapter
      // decides to list this agent at all.
      expect(manager.agentCatalog('shown').nativeVisible).toBe(true)
      expect(manager.agentCatalog('hidden').nativeVisible).toBeUndefined()
    } finally {
      await manager.shutdownAll()
    }
  })

  it("applies the agent's own exposedModels filter", async () => {
    const { manager, adapter } = await boot(
      { nativeVisible: true, exposedModels: ['mock-model-b'] },
      {},
    )
    try {
      expect((await adapter.listModels('acp')).map(entry => entry.id)).toEqual(['shown@mock-model-b'])
      // An explicit EMPTY filter is a real state (base / current row only in the
      // seats), and in the native catalog it means "this agent lists nothing" —
      // it must not silently fall back to every published model.
      defOf(manager, 'shown').exposedModels = []
      expect(await adapter.listModels('acp')).toEqual([])
    } finally {
      await manager.shutdownAll()
    }
  })

  it('keeps the catalog advisory: an unlisted id still resolves', async () => {
    // The host's own contract for `listModels` ("catalog membership remains
    // advisory and does not control request routing"): advertising nothing never
    // removed the ability to call, so advertising something must not add a gate.
    const { manager } = await boot({}, {})
    try {
      const resolved = manager.resolveAdapterModel('acp', 'hidden@mock-model-b')
      expect(resolved).toMatchObject({ provider: 'acp', id: 'hidden@mock-model-b' })
    } finally {
      await manager.shutdownAll()
    }
  })

  it('reports a positive contextWindow on resolveModel and prepareCall so non-NTR compaction-basic allows model switches', async () => {
    const { manager, adapter } = await boot({ nativeVisible: true }, {})
    try {
      // Bare agent id, known variant, and stale variant must all pass LlmRuntime's
      // integer contextWindow validation and exceed compaction-basic's 65,536 headroom.
      for (const model of ['shown', 'shown@mock-model-a', 'shown@mock-model-b', 'shown@stale-model']) {
        const resolved = await adapter.resolveModel('acp', model)
        expect(Number.isInteger(resolved.context?.contextWindow)).toBe(true)
        expect(resolved.context?.contextWindow).toBeGreaterThan(65_536)
        const prepared = await adapter.prepareCall('acp', model)
        expect(prepared.model.context?.contextWindow).toBe(resolved.context?.contextWindow)
      }
    } finally {
      await manager.shutdownAll()
    }
  })
})
