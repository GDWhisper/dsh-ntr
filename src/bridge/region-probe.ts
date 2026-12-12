/**
 * Which CodeBuddy service release this machine is ACTUALLY on, for the login
 * panel's 「跟随」 (follow) choice.
 *
 * Why a probe is needed at all: ACP carries no release field and
 * `codebuddy --acp` advertises the same hard-coded four auth methods on every
 * build, so the handshake cannot tell the mainland release from the
 * international one. The CLI does know, but only locally:
 *
 * 1. `settings.json`'s `env.CODEBUDDY_INTERNET_ENVIRONMENT` — the CLI's own
 *    `ProductEnvService` reads settings before the process environment
 *    (it also accepts the historical misspelling
 *    `CODEBUDDY_INTERNET_ENVIROMENT` and the product-env alias
 *    `CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT`).
 * 2. The agent process environment. The plugin spawns the agent with
 *    `childEnv(process.env, def.env)`, so the definition's own value wins
 *    over the host's for the SAME key; different keys keep the CLI's own
 *    order. Windows environment keys are case-insensitive, so this module
 *    folds them the same way the child process does.
 * 3. The CLI's `CodeBuddy-Environment-Cache` entry under
 *    `<config home>/local_storage/entry_<md5(key)>.info`. The CLI writes it
 *    whenever it switches environment (`writeProductCache`), including the
 *    switch driven by the signed-in account's domain — the only durable
 *    evidence for a release selected by login rather than by env. A missing
 *    cache is "no evidence", never "the default release".
 *
 * Only `internal` / `ioa` (mainland) and `external` (international) name a
 * release. `selfhosted` and `cloudhosted` are enterprise deployments that may
 * serve either one, so they stay unclassified — the same rule the method
 * table follows. Every read is fail-open: an unreadable file, a malformed
 * cache or an unknown value simply yields no grouping.
 *
 * The probe is deliberately filesystem-only and runs inside
 * `agent/auth-methods` — the gesture that already reads the methods and may
 * spawn the agent. It never starts another process.
 */

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { regionOfServiceRelease } from './auth-facts.ts'
import { configuredProgramKey } from './login-probe.ts'
import type { AcpAuthRegion } from '../protocol.ts'

/** The CLI's configuration-home override (`PathUtils.getHomeDir`). */
const CONFIG_HOME_KEY = 'CODEBUDDY_CONFIG_DIR'

/**
 * Environment variables the CLI consults, in its own precedence order: the
 * documented name, the historical misspelling it still reads, then the
 * product-env alias. All three are looked up in settings first, then in the
 * process environment.
 */
const PRODUCT_ENV_KEYS = [
  'CODEBUDDY_INTERNET_ENVIRONMENT',
  'CODEBUDDY_INTERNET_ENVIROMENT',
  'CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT',
] as const

/**
 * The CLI's own environment cache: `local_storage/{entry_<md5(key)>.info}`,
 * written by `writeProductCache` only while a product environment is active.
 * The key is a constant in the vendor bundle (`PRODUCT_ENV_CACHE_KEY`).
 */
const ENVIRONMENT_CACHE_KEY = 'CodeBuddy-Environment-Cache'

/** The programs whose release this probe understands (same two-name rule as the method table). */
const CODEBUDDY_PROGRAMS: ReadonlySet<string> = new Set(['codebuddy', 'cbc'])

/** The slice of an agent definition the release probe needs (structural). */
export interface RegionProbeDef {
  command: string
  env?: Record<string, string>
}

export interface RegionProbeOptions {
  /** Process environment to read; defaults to `process.env` (tests inject one). */
  env?: NodeJS.ProcessEnv
  /** Config home override; defaults to the CLI's own resolution (tests inject one). */
  home?: string
  /** Platform whose env-key semantics to follow; defaults to this process (tests inject one). */
  platform?: NodeJS.Platform
}

/**
 * One environment value with the child process's key semantics: exact on
 * POSIX, case-insensitive on Windows (where Node's `process.env` is).
 */
function envValue(
  values: Record<string, string | undefined> | undefined,
  key: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (values === undefined) return undefined
  if (platform !== 'win32') return values[key]
  const lower = key.toLowerCase()
  for (const [name, value] of Object.entries(values)) {
    if (name.toLowerCase() === lower) return value
  }
  return undefined
}

/** The config home the spawned CLI reads: the definition's env wins, then the host's. */
export function codebuddyHomeOf(
  def: RegionProbeDef,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const own = envValue(def.env, CONFIG_HOME_KEY, platform)
  // An explicitly empty value is also an override: the CLI falls back to
  // `~/.codebuddy`, never to a different host-level config dir.
  const configured = own !== undefined ? own : envValue(env, CONFIG_HOME_KEY, platform)
  return configured !== undefined && configured.trim() !== '' ? configured : join(homedir(), '.codebuddy')
}

/** The cache file the CLI writes for the last active product environment. */
export function environmentCachePath(home: string): string {
  const digest = createHash('md5').update(ENVIRONMENT_CACHE_KEY).digest('hex')
  return join(home, 'local_storage', `entry_${digest}.info`)
}

/** First readable value of the product-environment variables, in the CLI's order. */
function productEnvIn(values: Record<string, unknown> | undefined): string | undefined {
  if (values === undefined) return undefined
  for (const key of PRODUCT_ENV_KEYS) {
    const value = values[key]
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return undefined
}

/**
 * The process environment as the child sees it: `def.env` wins for the SAME
 * key, while different keys keep the host's value (the CLI checks
 * `CODEBUDDY_INTERNET_ENVIRONMENT` before its misspelled alias, so a
 * definition-level alias must not outrank a host-level canonical key).
 * Windows folds keys case-insensitively, exactly as the child's
 * `process.env` does.
 */
function mergedProcessEnv(
  def: RegionProbeDef,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Record<string, string> {
  const out: Record<string, string> = {}
  const keyOf = (key: string): string => platform === 'win32' ? key.toLowerCase() : key
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) out[keyOf(key)] = value
  }
  for (const [key, value] of Object.entries(def.env ?? {})) out[keyOf(key)] = value
  return out
}

/** The product-environment value in the merged process env, in the CLI's key order. */
function productEnvInProcess(
  def: RegionProbeDef,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | undefined {
  const merged = mergedProcessEnv(def, env, platform)
  for (const key of PRODUCT_ENV_KEYS) {
    const value = merged[platform === 'win32' ? key.toLowerCase() : key]
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return undefined
}

/** JSON read that treats any failure as absence (these are hints, not config). */
async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown
  } catch {
    return undefined
  }
}

/** The cache file is a JSON string; tolerate a bare token if the shape drifts. */
async function readEnvironmentCache(file: string): Promise<string | undefined> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    return undefined
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    // A well-formed but non-string value is not a token: do not pass its
    // textual form (`null`, `{}`) on as if it named a release.
    return typeof parsed === 'string' && parsed.trim() !== '' ? parsed : undefined
  } catch {
    const trimmed = raw.trim()
    return trimmed === '' ? undefined : trimmed
  }
}

/**
 * The release this agent is actually serving, or `undefined` when the host
 * has no evidence. Only measured CodeBuddy programs are probed; every other
 * agent (and every read failure) answers `undefined`.
 */
export async function detectCodebuddyRegion(
  def: RegionProbeDef,
  options: RegionProbeOptions = {},
): Promise<AcpAuthRegion | undefined> {
  if (!CODEBUDDY_PROGRAMS.has(configuredProgramKey(def.command))) return undefined
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const home = options.home ?? codebuddyHomeOf(def, env, platform)

  // 1. settings.json `env` — the CLI's highest-precedence source. A present
  // value is FINAL even when it names an enterprise/unknown environment:
  // falling through would let a stale cache claim a public release the CLI
  // is not using.
  const settings = await readJson(join(home, 'settings.json'))
  if (typeof settings === 'object' && settings !== null) {
    const envBlock = (settings as Record<string, unknown>).env
    if (typeof envBlock === 'object' && envBlock !== null) {
      const value = productEnvIn(envBlock as Record<string, unknown>)
      if (value !== undefined) return regionOfServiceRelease(value)
    }
  }

  // 2. The process environment the child is actually launched with. Same rule:
  // a present value settles the question, including "enterprise, no grouping".
  const processValue = productEnvInProcess(def, env, platform)
  if (processValue !== undefined) return regionOfServiceRelease(processValue)

  // 3. The CLI's last switched environment (covers a login-selected release).
  return regionOfServiceRelease(await readEnvironmentCache(environmentCachePath(home)))
}
