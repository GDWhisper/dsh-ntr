/**
 * The VERIFIED logout commands: the one line that logs an agent out from its
 * own CLI, run in a visible terminal window (the same window mechanism the
 * login surface uses — `login-terminal.ts`).
 *
 * Why a table and not a guess: a logout that silently does nothing, or logs
 * the user out of the wrong account, is worse than no button at all. An entry
 * exists here only after the command was MEASURED end to end — it exists, it
 * actually removes the credential, and the agent's own status probe
 * (`login-probe.ts`) reports the change afterwards. Agents without such a
 * measurement simply have no entry, so the panel offers them no logout
 * (the ACP `logout` capability is the other, protocol-native path).
 *
 * Measured so far (2026-12-11, isolated `HOME` copy of a real credential
 * store — the live one was never touched):
 * - opencode 2.5.1: `opencode auth logout` — bare it opens an account picker
 *   (it refuses without an interactive terminal, which is exactly why it runs
 *   in a window), and after the user picks one the stored row is gone from
 *   `opencode auth list`. The def's own args (`acp`) are NOT appended: the
 *   logout subcommand is a CLI command, not part of the ACP invocation.
 * - qodercli 1.1.97: has `login` but NO logout command → no entry. Its CN
 *   sibling `qoderclicn` is the same program family and likewise has none, so
 *   neither gets a button, not even a verification path.
 *
 * After the command exits 0 the caller verifies with the status probe: a
 * second stored credential the user did not pick still reads as logged in,
 * and that outcome must not clear the plugin's own record.
 */

import { quoteCommandToken } from '../impl.ts'
import { configuredProgramKey } from './login-probe.ts'

/** The slice of an agent definition a logout command needs (structural). */
export interface LogoutRecipeDef {
  command: string
  args?: string[]
  env?: Record<string, string>
}

export interface LogoutCommandParts {
  /** Program token exactly as configured (the def's command). */
  program: string
  /** The recipe's argv — the def's own args are deliberately NOT included. */
  args: string[]
  /** Environment for the logout process: host env + def env. */
  env: Record<string, string>
}

/**
 * Configured-program key (`configuredProgramKey`) → argv appended to that
 * program. Never keyed on the agent id: a renamed preset still logs out, and
 * an unrelated binary never inherits a recipe.
 */
const LOGOUT_RECIPES: Record<string, readonly string[]> = {
  opencode: ['auth', 'logout'],
}

/** The verified logout argv for one definition, or `undefined` (no entry). */
export function logoutRecipeOf(def: LogoutRecipeDef): readonly string[] | undefined {
  return LOGOUT_RECIPES[configuredProgramKey(def.command)]
}

/**
 * Compose the logout invocation: the configured program plus the recipe's
 * argv, with the def's own env layered over the host env (the same assembly
 * the agent itself gets — a proxy configured on the def must apply here too).
 */
export function logoutCommandParts(
  def: LogoutRecipeDef,
  baseEnv: Record<string, string | undefined>,
): LogoutCommandParts {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined) env[key] = value
  }
  Object.assign(env, def.env ?? {})
  return { program: def.command, args: [...(logoutRecipeOf(def) ?? [])], env }
}

/**
 * The exact line the panel shows and the host refuses to run anything but
 * (same quoting rule as the login command, so both surfaces read alike).
 */
export function displayLogoutCommand(parts: LogoutCommandParts): string {
  return [parts.program, ...parts.args].map(token => quoteCommandToken(token)).join(' ')
}
