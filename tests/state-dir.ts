/**
 * Test isolation for the plugin's own state directory.
 *
 * WHY THIS EXISTS: `pluginStateDir()` resolves from `DSH_NTR_STATE_DIR` or
 * `~/.dsh/dsh-ntr` — NOT from the `agents.json` path a test hands to
 * `BridgeManager`. Anything that can produce a failure report (the turn
 * watchdog above all) therefore writes into the developer's real profile unless
 * the environment is redirected. A diagnostics suite quietly evicting a
 * developer's own retained reports is a nasty way to lose an investigation.
 *
 * Lives outside `tests/bridge/harness.ts` because the unit bucket needs it too,
 * and that harness imports `src/bridge.ts` (process-spawning code the unit
 * project does not want).
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Point the plugin's state dir at a throwaway directory.
 *
 * Call at module or `describe` scope (the redirect must be in place before the
 * manager is constructed); the returned cleanup belongs in `afterAll`. Calling
 * it again from an `afterEach` restores the previous value, so nested use is
 * safe.
 */
export function isolateStateDir(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-state-'))
  const previous = process.env.DSH_NTR_STATE_DIR
  process.env.DSH_NTR_STATE_DIR = dir
  return () => {
    if (previous === undefined) delete process.env.DSH_NTR_STATE_DIR
    else process.env.DSH_NTR_STATE_DIR = previous
    rmSync(dir, { recursive: true, force: true })
  }
}
