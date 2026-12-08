/**
 * The stall watchdog's evidence trail, end to end: a real agent subprocess
 * stalls, and the host must leave a report on disk that a user can hand over
 * AFTER the fact.
 *
 * WHY THIS TEST EXISTS SEPARATELY FROM `silent-turn.spec.ts`: that suite pins
 * the turn's OUTCOME (the error code, the notice, the recovery). This one pins
 * the thing that was missing in the field — a reporter with nothing to send —
 * so it asserts on the FILE, and on the facts inside it that make the report
 * worth sending (silence duration, launch command, collected notes).
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AcpLlmAdapter, BridgeManager } from '../../src/bridge.ts'
import { dispatchRpc, EventHub } from '../../src/impl.ts'
import { def, until } from './harness.ts'

describe('a force-finalized turn leaves a report on disk', () => {
  const STALL_MS = 350
  const TICK_MS = 25
  const stateDir = mkdtempSync(join(tmpdir(), 'dsh-ntr-stall-diag-'))
  // Redirect the plugin's OWN state dir. It is resolved from the environment, not
  // from the `agents.json` path handed to the manager, and it is read per write,
  // so setting it in `beforeAll` is enough and keeps this suite's redirect from
  // being clobbered by a sibling `describe` that runs later at module load.
  let previousStateDir: string | undefined
  beforeAll(() => {
    previousStateDir = process.env.DSH_NTR_STATE_DIR
    process.env.DSH_NTR_STATE_DIR = stateDir
  })

  const hub = new EventHub()
  const manager = new BridgeManager([{ ...def, id: 'stall-diag' }], hub, 500, undefined, undefined, false, {
    turnStallMs: STALL_MS,
    turnStallTickMs: TICK_MS,
    turnStallToolMs: 60_000,
    cancelFallbackMs: 300,
    turnSettleMs: 200,
  })
  const adapter = new AcpLlmAdapter(manager)

  afterAll(async () => {
    await manager.shutdownAll()
    if (previousStateDir === undefined) delete process.env.DSH_NTR_STATE_DIR
    else process.env.DSH_NTR_STATE_DIR = previousStateDir
    rmSync(stateDir, { recursive: true, force: true })
  })

  async function drain(text: string, dshSessionId: string): Promise<void> {
    // The stream ENDS when the watchdog force-finalizes the turn — that closing
    // is the whole point of the test, so there is nothing to wait for here.
    for await (const chunk of adapter.stream({
      provider: 'acp',
      model: 'stall-diag',
      sessionId: dshSessionId,
      messages: [{ role: 'user', content: [{ type: 'text', text }] }],
    } as never)) {
      void chunk
    }
  }

  it('writes one report naming the stall, the agent and its launch command', async () => {
    await drain('HANG please', 'dsh-stall-diag-1')

    const dir = join(stateDir, 'diagnostics')
    expect(existsSync(dir)).toBe(true)
    const files = readdirSync(dir).filter(name => name.endsWith('.txt'))
    expect(files).toHaveLength(1)
    expect(files[0]).toContain('inactivity_timeout')
    expect(files[0]).toContain('stall-diag')

    const text = readFileSync(join(dir, files[0]!), 'utf-8')
    // The failure block: what the user saw, plus the code the UI shows.
    expect(text).toContain('inactivity_timeout')
    expect(text).toContain('INACTIVITY_TIMEOUT')
    expect(text).toContain('sent no activity')
    // The evidence that makes it actionable: the launch command to reproduce
    // with, and the silence the watchdog measured.
    expect(text).toContain('## Agents')
    expect(text).toContain('command      :')
    expect(text).toContain('## Sessions')
    expect(text).toMatch(/last activity: .* — \d+\.\d+s ago/)
    // The report must never carry an env VALUE. This agent defines no env at
    // all, so the guarantee here is the absence of any env section; the
    // key-name-only rule itself is pinned in `tests/impl/diagnostics.spec.ts`
    // (a fixture with credentials proves the values never render).
    expect(text).not.toContain('env keys')
  }, 20_000)

  it('caps the retained reports instead of growing forever', async () => {
    // Self-contained: this case creates its own failures, so a `-t` run does not
    // depend on the case above having run first.
    for (let index = 0; index < 4; index += 1) await drain('HANG please', `dsh-stall-diag-cap-${String(index)}`)
    const dir = join(stateDir, 'diagnostics')
    const files = readdirSync(dir).filter(name => name.endsWith('.txt'))
    // The assertion that matters is that the DIRECTORY stays bounded; the exact
    // eviction arithmetic is pinned by `tests/diagnostics-service.spec.ts` (26
    // writes against a cap of 20) rather than by 26 subprocess turns here.
    expect(files.length).toBeLessThanOrEqual(20)

    const listed = manager.diagnosticsFacade.list()
    expect(listed.reports.length).toBe(files.length)
    // Newest first, and every row knows which agent produced it.
    expect(listed.reports[0]!.agentId).toBe('stall-diag')
  }, 40_000)

  it('reads a retained report back through the RPC surface', async () => {
    // Produce this test's own report rather than relying on a previous case: a
    // `-t` run of just this test must not fail on an empty directory.
    await drain('HANG please', 'dsh-stall-diag-read')
    const listed = manager.diagnosticsFacade.list()
    const first = listed.reports[0]!
    expect(first).toBeDefined()
    const result = await dispatchRpc(manager as never, 'diagnostics/read', { name: first.name })
    expect(result.ok).toBe(true)
    if (result.ok) expect((result.value as { text: string }).text).toContain('dsh-ntr diagnostics')

    // A name that escapes the directory is refused, never read.
    const escaped = await dispatchRpc(manager as never, 'diagnostics/read', { name: '../agents.json' })
    expect(escaped.ok).toBe(false)
  }, 20_000)

  it('answers a snapshot over RPC with the structured half and its text', async () => {
    const result = await dispatchRpc(manager as never, 'diagnostics/snapshot', { agentId: 'stall-diag' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const snapshot = result.value as { agents: Array<{ id: string }>; tuning: { turnStallMs: number }; text: string; platform: { platform: string } }
    expect(snapshot.agents.map(agent => agent.id)).toEqual(['stall-diag'])
    expect(snapshot.tuning.turnStallMs).toBe(STALL_MS)
    expect(snapshot.platform.platform).toBe(process.platform)
    expect(snapshot.text).toContain('dsh-ntr diagnostics')
  }, 20_000)
})

describe('the other two defects leave a report too', () => {
  // Same isolation as above, but its OWN directory and its own lifecycle: two
  // `describe` blocks that both assign `DSH_NTR_STATE_DIR` at module load would
  // leave only the last one in force when the first one's tests actually run.
  const stateDir = mkdtempSync(join(tmpdir(), 'dsh-ntr-crash-diag-'))
  let previousStateDir: string | undefined
  beforeAll(() => {
    previousStateDir = process.env.DSH_NTR_STATE_DIR
    process.env.DSH_NTR_STATE_DIR = stateDir
  })

  /** Reports on disk, oldest first (the name leads with an ISO stamp). */
  function reports(): string[] {
    const dir = join(stateDir, 'diagnostics')
    if (!existsSync(dir)) return []
    return readdirSync(dir).filter(name => name.endsWith('.txt')).sort()
  }

  function textOf(name: string): string {
    return readFileSync(join(stateDir, 'diagnostics', name), 'utf-8')
  }

  afterAll(() => {
    if (previousStateDir === undefined) delete process.env.DSH_NTR_STATE_DIR
    else process.env.DSH_NTR_STATE_DIR = previousStateDir
    rmSync(stateDir, { recursive: true, force: true })
  })

  it('writes a crash report when a running agent process dies', async () => {
    // A real child that answers with one card and then `process.exit(1)`: the
    // plugin sees the process die and must record what the agent was doing at
    // that moment. The mock triggers this on the prompt text `DIE`.
    const hub = new EventHub()
    const manager = new BridgeManager(
      [{ ...def, id: 'crash-diag' }],
      hub, 500, undefined, undefined, false, { turnStallMs: 0, cancelFallbackMs: 300, turnSettleMs: 200 },
    )
    const adapter = new AcpLlmAdapter(manager)
    try {
      const before = new Set(reports())
      for await (const chunk of adapter.stream({
        provider: 'acp',
        model: 'crash-diag',
        sessionId: 'dsh-crash-1',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'DIE now' }] }],
      } as never)) {
        void chunk
      }
      // The exit is asynchronous: wait for the report rather than racing it.
      await until(() => reports().some(name => name.includes('agent_crashed') && !before.has(name)), 10_000)
      // Allow a second (wrongly) written report to land before counting.
      await new Promise(resolve => setTimeout(resolve, 300))
      const fresh = reports().filter(name => !before.has(name))
      const crashes = fresh.filter(name => name.includes('agent_crashed'))
      expect(crashes).toHaveLength(1)
      const text = textOf(crashes[0]!)
      expect(text).toContain('AGENT_CRASHED')
      expect(text).toContain('## Agents')
      // The launch command is what makes the report reproducible.
      expect(text).toContain('command      :')
      // The conversation the dead process served is named, and the tools it had
      // in flight are what separates "killed mid-work" from "died between turns".
      expect(text).toContain('### session')
      expect(text).toContain('active tools')
      // A crash is not a failed start: they must not be conflated.
      expect(fresh.filter(name => name.includes('start_failed'))).toEqual([])
    } finally {
      await manager.shutdownAll()
    }
  }, 30_000)

  it('writes a start-failure report when the launch command cannot run', async () => {
    const hub = new EventHub()
    const manager = new BridgeManager(
      // `args: []` matters: the shared `def` carries `[MOCK]`, and appending a
      // bogus command in front of a real script would actually run and succeed.
      [{ ...def, id: 'nosuchbin-diag', command: 'dsh-ntr-definitely-not-a-real-binary-xyz', args: [] }],
      hub, 500, undefined, undefined, false, { turnStallMs: 0 },
    )
    try {
      // Reports from EARLIER cases in this file share the redirect, so only the
      // ones this test produces may be counted.
      const before = new Set(reports())
      // Drive the failed start through the `/acp` face, which is where the
      // existing suites assert `agent_unreachable` — the chat adapter swallows
      // the failure into its stream instead of throwing.
      const started = await dispatchRpc(manager as never, 'session/start', { agentId: 'nosuchbin-diag' })
      expect(started.ok).toBe(false)
      await until(() => reports().some(name => name.includes('start_failed') && !before.has(name)), 10_000)
      // Allow any (wrongly) scheduled crash report to land before counting.
      await new Promise(resolve => setTimeout(resolve, 500))
      const fresh = reports().filter(name => !before.has(name))

      // EXACTLY ONE, and of the right kind. A start that dies before serving a
      // turn used to also route through the crash path, which labelled "program
      // not installed" as a crash and cost a retention slot per retry.
      expect(fresh.filter(name => name.includes('agent_crashed'))).toEqual([])
      const startReports = fresh.filter(name => name.includes('start_failed'))
      expect(startReports).toHaveLength(1)

      const text = textOf(startReports[0]!)
      expect(text).toContain('START_FAILED')
      // The launch command IS the answer here: it names the missing program.
      expect(text).toContain('dsh-ntr-definitely-not-a-real-binary-xyz')
      // And the message must carry the REAL reason, not the generic teardown
      // line that only says the connection closed.
      expect(text).toMatch(/ENOENT|not found|spawn/i)
    } finally {
      await manager.shutdownAll()
    }
  }, 30_000)

  it('writes nothing when the process is stopped on purpose', async () => {
    // THE guard that keeps this feature from becoming noise: stopping an agent,
    // releasing it while idle, and shutting the host down all tear a process
    // down, and NONE of them is a defect. Only the `died` path records, so a
    // deliberate stop must leave the directory untouched.
    const before = reports().length
    const hub = new EventHub()
    const manager = new BridgeManager([{ ...def, id: 'stoppable-diag' }], hub, 500, undefined, undefined, false, {
      turnStallMs: 0,
      cancelFallbackMs: 300,
      turnSettleMs: 200,
    })
    const adapter = new AcpLlmAdapter(manager)
    try {
      for await (const chunk of adapter.stream({
        provider: 'acp',
        model: 'stoppable-diag',
        sessionId: 'dsh-stop-1',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'HELLO' }] }],
      } as never)) {
        void chunk
      }
      await (manager as unknown as { stopAgent(id: string): Promise<void> }).stopAgent('stoppable-diag')
      // Give any (wrongly) scheduled write a chance to land before asserting.
      await new Promise(resolve => setTimeout(resolve, 500))
      expect(reports().length).toBe(before)
    } finally {
      await manager.shutdownAll()
    }
  }, 30_000)
})
