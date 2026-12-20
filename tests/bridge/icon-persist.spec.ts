import { tmpdir } from 'node:os'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { BridgeManager } from '../../src/bridge.ts'
import { EventHub, dispatchRpc } from '../../src/impl.ts'
import type { AcpAgentDef, AcpEvent } from '../../src/protocol.ts'

const DATA_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const managers: BridgeManager[] = []
afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdownAll()
})

function manager(storage: string, hub: EventHub): BridgeManager {
  const created = new BridgeManager([], hub, 100, storage)
  // The save path probes the catalog right after writing; this test only cares
  // about the icon round-trip, so no agent process needs to spawn.
  ;(created as unknown as { probeAgentModels: (id: string) => Promise<void> }).probeAgentModels = async () => {}
  managers.push(created)
  return created
}

const def: AcpAgentDef = {
  id: 'icon-agent',
  title: 'Icon Agent',
  command: process.execPath,
  args: [],
  cwd: tmpdir(),
  allowedCwdRoots: [tmpdir()],
}

describe('agent icon persistence and wire snapshots', () => {
  it('persists, broadcasts and reloads the icon, and agents/list carries it', async () => {
    const storage = `${tmpdir()}/acp-icon-persist-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
    const hub = new EventHub()
    const events: AcpEvent[] = []
    hub.subscribe(event => { events.push(event) })
    const first = manager(storage, hub)

    await expect(first.saveAgent({ ...def, icon: DATA_ICON }, 'direct')).resolves.toEqual({ done: true })
    expect(first.agentViews().find(agent => agent.id === def.id)?.icon).toBe(DATA_ICON)

    // The post-save agent/status frame carries the new AgentView so an open
    // tag/trigger updates without a full page refresh.
    const statuses = events.filter((event): event is Extract<AcpEvent, { type: 'agent/status' }> => (
      event.type === 'agent/status' && event.agentId === def.id
    ))
    expect(statuses.some(event => event.agent?.icon === DATA_ICON)).toBe(true)

    const onDisk = JSON.parse(readFileSync(storage, 'utf-8')) as { agents?: Array<{ id: string; icon?: string }> }
    expect(onDisk.agents?.find(agent => agent.id === def.id)?.icon).toBe(DATA_ICON)

    // Restart: the file is re-read through validateAgentDef and the icon survives.
    const second = manager(storage, new EventHub())
    expect(second.agentViews().find(agent => agent.id === def.id)?.icon).toBe(DATA_ICON)
    const listed = await dispatchRpc(second, 'agents/list', {})
    expect(listed.ok).toBe(true)
    if (listed.ok) {
      const agents = (listed.value as { agents: Array<{ id: string; icon?: string }> }).agents
      expect(agents.find(agent => agent.id === def.id)?.icon).toBe(DATA_ICON)
    }
  }, 30_000)

  it('clears the icon when a full save omits it (omit = clear, not inherit)', async () => {
    const storage = `${tmpdir()}/acp-icon-clear-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
    const isolated = manager(storage, new EventHub())
    await expect(isolated.saveAgent({ ...def, icon: DATA_ICON }, 'direct')).resolves.toEqual({ done: true })
    expect(isolated.agentViews().find(agent => agent.id === def.id)?.icon).toBe(DATA_ICON)
    await expect(isolated.saveAgent({ ...def }, 'direct')).resolves.toEqual({ done: true })
    expect(isolated.agentViews().find(agent => agent.id === def.id)?.icon).toBeUndefined()
    const onDisk = JSON.parse(readFileSync(storage, 'utf-8')) as { agents?: Array<{ id: string; icon?: string }> }
    expect(onDisk.agents?.find(agent => agent.id === def.id)?.icon).toBeUndefined()
  }, 30_000)
})
