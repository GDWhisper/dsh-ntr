import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { AcpLlmAdapter, BridgeManager, localChildRegistry, rememberLocalChild } from '../../src/bridge.ts'
import { dispatchRpc, EventHub } from '../../src/impl.ts'
import type { AcpAgentDef, AcpEvent } from '../../src/protocol.ts'
import { def, normPath } from './harness.ts'

/**
 * A delegated `acp-local` child works in the directory its delegation named,
 * and that directory is NOT the workspace the host projects for the child
 * session: `sandboxPolicy.resolve` answers with the PARENT's workspace root, and
 * the plugin's runtime child index — which carried the right answer for the live
 * turn — is empty after a host restart.
 *
 * Agents key their project scope on the directory their PROCESS was started in
 * (codebuddy: `Workspace Path: <process cwd>` before it reads a single request,
 * transcripts under `~/.codebuddy/projects/<this dir>`), and they ignore
 * `session/load`'s cwd. Resuming such a child in the parent's workspace therefore
 * finds no transcript and silently opens an EMPTY agent-side session — the child
 * answers "no earlier task" while the UI still shows the same conversation.
 *
 * The durable answer is `LiveSession.workspaceOverride`, written when the
 * delegation created the session and persisted with the chat record, so the
 * resume starts the process where the delegation put it.
 */
describe('delegated child resume workspace', () => {
  const parentWorkspace = mkdtempSync(join(tmpdir(), 'dsh-ntr-child-parent-'))
  // INSIDE the parent workspace on purpose: the caller's workspace is what
  // authorized this cwd at delegation, and it is the shape a "structural"
  // heuristic (cwd outside the workspace) would still get wrong.
  const childWorkspace = mkdtempSync(join(parentWorkspace, 'child-'))
  const narrow = mkdtempSync(join(tmpdir(), 'dsh-ntr-child-narrow-'))

  function makeRig(storage?: string) {
    const hub = new EventHub()
    const events: AcpEvent[] = []
    hub.subscribe(event => { events.push(event) })
    const defs: AcpAgentDef[] = [{ ...def, id: 'childmock', cwd: narrow, allowedCwdRoots: [narrow] }]
    const manager = new BridgeManager(defs, hub, 500, storage)
    // The host projection a child session gets: the PARENT's workspace root.
    manager.setSessionWorkspaceResolver(() => ({ workspaceRoot: parentWorkspace }))
    const adapter = new AcpLlmAdapter(manager)

    function waitFor<T extends AcpEvent['type']>(type: T, predicate: (event: Extract<AcpEvent, { type: T }>) => boolean, timeoutMs = 20_000): Promise<Extract<AcpEvent, { type: T }>> {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), timeoutMs)
        const unsub = hub.subscribe(event => {
          if (event.type === type && predicate(event as Extract<AcpEvent, { type: T }>)) {
            clearTimeout(timer)
            unsub()
            resolve(event as Extract<AcpEvent, { type: T }>)
          }
        })
        const existing = events.find(event => event.type === type && predicate(event as Extract<AcpEvent, { type: T }>))
        if (existing !== undefined) {
          clearTimeout(timer)
          unsub()
          resolve(existing as Extract<AcpEvent, { type: T }>)
        }
      })
    }

    /** Drain one adapter turn; returns the agent's echo and its host session id. */
    async function turn(dshSessionId: string, text: string): Promise<{ echoed: string; hostSessionId: string }> {
      const since = events.length
      for await (const chunk of adapter.stream({
        provider: 'acp',
        model: 'childmock',
        sessionId: dshSessionId,
        messages: [{ role: 'user', content: [{ type: 'text', text }] }],
      })) {
        void chunk
      }
      const started = events.slice(since).find(event => event.type === 'turn/start' && event.text === text)
      if (started === undefined) throw new Error('the turn never started')
      await waitFor('turn/end', event => event.turnId === started.turnId)
      const transcript = await dispatchRpc(manager, 'transcript/get', { sessionId: started.sessionId })
      if (!transcript.ok) throw new Error('transcript failed')
      const echoed = (transcript.value as { entries: Array<{ update: Record<string, unknown> }> }).entries
        .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
        .map(entry => String((entry.update.content as { text?: string }).text ?? ''))
        .join('')
      return { echoed, hostSessionId: started.sessionId }
    }

    return { hub, events, manager, adapter, waitFor, turn }
  }

  /** Register the child the way `SubagentRouteBinder` does at `agent/created`. */
  function registerChild(childId: string): void {
    rememberLocalChild({
      childId,
      targetAgentId: 'childmock',
      generation: 1,
      workspaceRoot: childWorkspace,
      residency: 'live',
      autoAnswered: 0,
      refused: 0,
    })
  }

  const rig = makeRig()
  afterAll(async () => {
    await rig.manager.shutdownAll()
    localChildRegistry().delete('dsh-child-crash')
    localChildRegistry().delete('dsh-child-restart')
  })

  it('resumes a crashed child in the child workspace, not the parent workspace', async () => {
    registerChild('dsh-child-crash')
    try {
      const first = await rig.turn('dsh-child-crash', 'PWD please')
      expect(normPath(first.echoed)).toContain(`PWD:${normPath(realpathSync(childWorkspace))}`)

      // A restart loses the runtime child index; from here only the record knows.
      localChildRegistry().delete('dsh-child-crash')
      const crashed = await rig.turn('dsh-child-crash', 'DIE now')
      expect(crashed.hostSessionId).toBe(first.hostSessionId)
      await rig.waitFor('session/released', event => event.sessionId === crashed.hostSessionId)

      const resumed = await rig.turn('dsh-child-crash', 'PWD again')
      expect(resumed.hostSessionId).toBe(first.hostSessionId)
      // The regression guard: the process must come back in the child's own
      // directory — `session/load` cannot fix this, the agent ignores its cwd and
      // looks its transcript up by the directory the PROCESS started in.
      expect(normPath(resumed.echoed)).toContain(`PWD:${normPath(realpathSync(childWorkspace))}`)
      expect(resumed.echoed).toContain('REPLAYED: earlier conversation')
    } finally {
      localChildRegistry().delete('dsh-child-crash')
    }
  }, 60_000)

  it('keeps the child workspace across a host restart', async () => {
    const storage = join(mkdtempSync(join(tmpdir(), 'dsh-ntr-child-state-')), 'agents.json')
    const before = makeRig(storage)
    registerChild('dsh-child-restart')
    try {
      const first = await before.turn('dsh-child-restart', 'PWD please')
      expect(normPath(first.echoed)).toContain(`PWD:${normPath(realpathSync(childWorkspace))}`)
      // Park + persist, then drop the process: the next rig is a cold host.
      await before.manager.shutdownAll()
      localChildRegistry().delete('dsh-child-restart')

      const after = makeRig(storage)
      try {
        const resumed = await after.turn('dsh-child-restart', 'PWD again')
        expect(normPath(resumed.echoed)).toContain(`PWD:${normPath(realpathSync(childWorkspace))}`)
        expect(resumed.echoed).toContain('REPLAYED: earlier conversation')
      } finally {
        await after.manager.shutdownAll()
      }
    } finally {
      localChildRegistry().delete('dsh-child-restart')
    }
  }, 90_000)

  it('repairs a child record written before the marker existed', async () => {
    const storage = join(mkdtempSync(join(tmpdir(), 'dsh-ntr-child-legacy-')), 'agents.json')
    const before = makeRig(storage)
    registerChild('dsh-child-legacy')
    try {
      await before.turn('dsh-child-legacy', 'PWD please')
      await before.manager.shutdownAll()
      // A record written by a build that predates `delegatedChild`.
      const rows = JSON.parse(readFileSync(storage, 'utf-8')) as { chatSessions?: Array<Record<string, unknown>> }
      for (const row of rows.chatSessions ?? []) delete row.delegatedChild
      writeFileSync(storage, JSON.stringify(rows))

      // The runtime index is still warm here, so the resume must repair the
      // record BEFORE `session/load` — repairing it afterwards loses exactly the
      // first follow-up, which is the bug this whole change is about.
      const warm = makeRig(storage)
      try {
        const resumed = await warm.turn('dsh-child-legacy', 'PWD again')
        expect(normPath(resumed.echoed)).toContain(`PWD:${normPath(realpathSync(childWorkspace))}`)
        await warm.manager.shutdownAll()
      } finally {
        await warm.manager.shutdownAll()
      }

      // ...and the repair is durable: a cold host keeps the directory without
      // any runtime index to consult.
      localChildRegistry().delete('dsh-child-legacy')
      const cold = makeRig(storage)
      try {
        const third = await cold.turn('dsh-child-legacy', 'PWD once more')
        expect(normPath(third.echoed)).toContain(`PWD:${normPath(realpathSync(childWorkspace))}`)
      } finally {
        await cold.manager.shutdownAll()
      }
    } finally {
      localChildRegistry().delete('dsh-child-legacy')
    }
  }, 120_000)

  it('repairs the record through the banner resume too', async () => {
    // The "恢复进程" banner takes a different route (`resumeChatSession`); a
    // legacy record resumed from there must leave the marker BEHIND, or the
    // user's explicit gesture would fix only this process and the next cold
    // start would lose the directory again.
    const storage = join(mkdtempSync(join(tmpdir(), 'dsh-ntr-child-banner-')), 'agents.json')
    const before = makeRig(storage)
    registerChild('dsh-child-banner')
    try {
      await before.turn('dsh-child-banner', 'PWD please')
      await before.manager.shutdownAll()
      const rows = JSON.parse(readFileSync(storage, 'utf-8')) as { chatSessions?: Array<Record<string, unknown>> }
      for (const row of rows.chatSessions ?? []) delete row.delegatedChild
      writeFileSync(storage, JSON.stringify(rows))

      const warm = makeRig(storage)
      try {
        await warm.manager.resumeChatSession('dsh-child-banner')
      } finally {
        await warm.manager.shutdownAll()
      }
      const repaired = JSON.parse(readFileSync(storage, 'utf-8')) as { chatSessions?: Array<Record<string, unknown>> }
      expect(repaired.chatSessions?.find(row => row.dshSessionId === 'dsh-child-banner')?.delegatedChild).toBe(true)
    } finally {
      localChildRegistry().delete('dsh-child-banner')
    }
  }, 120_000)
})
