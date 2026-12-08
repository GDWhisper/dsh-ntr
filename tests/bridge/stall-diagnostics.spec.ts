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
import { afterAll, describe, expect, it } from 'vitest'
import { AcpLlmAdapter, BridgeManager } from '../../src/bridge.ts'
import { dispatchRpc, EventHub } from '../../src/impl.ts'
import { def } from './harness.ts'

describe('a force-finalized turn leaves a report on disk', () => {
  const STALL_MS = 350
  const TICK_MS = 25
  const stateDir = mkdtempSync(join(tmpdir(), 'dsh-ntr-stall-diag-'))
  // The plugin resolves its state dir ONCE per call, so redirecting it here is
  // what keeps a failing test from writing into the real ~/.dsh/dsh-ntr.
  const previousStateDir = process.env.DSH_NTR_STATE_DIR
  process.env.DSH_NTR_STATE_DIR = stateDir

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
