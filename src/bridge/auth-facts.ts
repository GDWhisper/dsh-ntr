/**
 * Login facts: how the host turns an agent's advertised auth methods and its
 * prompt failures into what the panel may show and run.
 *
 * The ACP contract (SDK `AuthMethodTerminal`): a `terminal` method means the
 * CLIENT runs the configured agent program plus the method's `args`/`env` as a
 * separate interactive process; `args` is documented as "additional arguments
 * to append to the configured agent invocation" — the def args included
 * (measured: `opencode acp --login` is the login invocation, `opencode
 * --login` is an unrecognized flag). A zero exit status signals success. The
 * client MUST NOT pass a terminal method to `authenticate`.
 *
 * Two invariants this module enforces:
 * - CREDENTIALS NEVER PASS THROUGH HERE. API-key-class agent methods (gemini's
 *   `authenticate` reads the key from `_meta['api-key']`) get NO button: the
 *   panel shows the env-var NAME the agent itself named and the user puts the
 *   key where the agent reads it. Nothing in this plugin ever stores a key.
 * - NOTHING RUNS SILENTLY. The display command is composed here, shown
 *   verbatim, and `agent/authenticate` refuses a different line than the one
 *   the user confirmed (the install pipeline's rule, reused).
 *
 * ONE AGENT, TWO SERVICE RELEASES — why a method can be classified by region.
 * `codebuddy --acp` (measured 2.190.0) advertises the SAME four methods on
 * every build, because they are hard-coded: `iOA` ("Login with iOA"),
 * `external` ("Login with Google/Github" — the international site,
 * `www.codebuddy.ai`), `internal` ("Login with WeChat" — the mainland one,
 * `www.codebuddy.cn` / `copilot.tencent.com`) and `selfhosted` ("Login with
 * Enterprise Domain"). The ACP protocol carries no version field at all, and
 * the release is chosen at RUNTIME by the agent's own env / domain (a host log
 * shows `env=internal`, `x-domain: www.codebuddy.cn`,
 * `endpoint=https://copilot.tencent.com`), so a plain flat list offers the
 * wrong release's button to every user of the other one.
 *
 * The cost of clicking the wrong one is not a failed login: the agent's
 * `authenticate` is LOGOUT-FIRST (`runWithLogoutOrigin(… 'acp_reauthenticate'
 * …) => authManager.logout()` in its dist), so the wrong button signs the user
 * OUT of the release that actually worked. That is why the host classifies the
 * methods and the panel folds the other release away rather than merely
 * labelling it.
 *
 * WHY THE TABLE IS KEYED ON THE CONFIGURED PROGRAM NAME (`configuredProgramKey`,
 * the shared pure primitive in `src/protocol/agent-def.ts` — the same key the
 * login probe, the logout recipes, the region probe and the browser's login
 * wording table use) and not on the agent id: ids are user-editable and
 * renaming a preset must not silently change what the login panel offers,
 * while an unrelated binary that happens to be called `codebuddy` is exactly
 * the case a program-name match is meant to catch (both `codebuddy` and the
 * `cbc` alias point at ONE table — the same two-name rule
 * `isCodeBuddyCommand` follows).
 *
 * WHY `selfhosted` IS DELIBERATELY NOT CLASSIFIED: an enterprise domain is a
 * deployment of EITHER release (companies run both), so the host has no
 * evidence to put it in one bucket. It therefore stays visible in every
 * version — "always shown" is the honest answer, not "belongs to the default
 * one".
 */

import { quoteCommandToken } from '../impl.ts'
import { configuredProgramKey, type AcpAuthRegion, type AgentAuthMethodView } from '../protocol.ts'

/** The raw `initialize.authMethods` entry shape (SDK types, kept structural). */
export interface RawAuthMethod {
  id?: unknown
  name?: unknown
  description?: unknown
  type?: unknown
  args?: unknown
  env?: unknown
  _meta?: unknown
}

/**
 * Environment-variable names in prose, backticked or not: `OPENAI_API_KEY`,
 * `XAI_API_KEY`. An underscore is REQUIRED — a bare all-caps word (`TODO`,
 * `NOTE`, `HTTPS`) must not demote an interactive method to the no-button
 * api-key row (and mint a nonsense variable name): false positives there are
 * the costly direction, because calling `authenticate` on a key method is
 * harmless (only the method id crosses) while hiding a real login button
 * strands the user.
 */
const ENV_VAR_PATTERN = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g

/** Extract candidate env-var names from a description, first-seen order. */
export function envVarsInText(text: string | undefined): string[] {
  if (text === undefined || text === '') return []
  const found: string[] = []
  for (const match of text.matchAll(ENV_VAR_PATTERN)) {
    const name = match[0]
    if (!found.includes(name)) found.push(name)
  }
  return found
}

/**
 * The env var an API-key-class method expects, extracted from the agent's own
 * words — never invented:
 * 1. a backticked `NAME` in the description (`OPENAI_API_KEY`);
 * 2. an `_meta['api-key'].envVar` hint (gemini's keyed-method convention);
 * 3. any all-caps candidate in the description.
 */
export function apiKeyEnvVarOf(method: RawAuthMethod): string | undefined {
  const description = typeof method.description === 'string' ? method.description : undefined
  // Backticked counts as the agent naming the variable — but still require
  // the underscore shape, so a stray `` `TODO` `` in prose mints nothing.
  const backticked = description?.match(/`([A-Z][A-Z0-9]*_[A-Z0-9_]+)`/)?.[1]
  if (backticked !== undefined) return backticked
  const meta = method._meta
  if (typeof meta === 'object' && meta !== null) {
    const apiKey = (meta as Record<string, unknown>)['api-key']
    if (typeof apiKey === 'object' && apiKey !== null) {
      const hinted = (apiKey as Record<string, unknown>).envVar
      if (typeof hinted === 'string' && hinted !== '') return hinted
    }
  }
  return envVarsInText(description)[0]
}

/**
 * Whether an agent-kind method resolves to an API key the user supplies
 * (gemini ×3, grok `xai.api_key`, qwen's OpenAI method). Evidence, in order:
 * an `_meta['api-key']` provider hint, an env var named in the description,
 * or the method id / name saying "api key". A terminal method is NEVER
 * api-key-class here: qwen's non-standard `_meta.type='terminal'` marker
 * without a standard `type:'terminal'` stays an agent method, and its
 * description names the env var, which lands it in this class by evidence.
 */
export function isApiKeyClass(method: RawAuthMethod): boolean {
  const meta = method._meta
  if (typeof meta === 'object' && meta !== null && 'api-key' in (meta as Record<string, unknown>)) return true
  if (apiKeyEnvVarOf(method) !== undefined) return true
  const text = `${typeof method.id === 'string' ? method.id : ''} ${typeof method.name === 'string' ? method.name : ''}`.toLowerCase()
  return text.includes('api-key') || text.includes('api_key') || text.includes('api key')
}

/**
 * CodeBuddy's two releases, by the method ids its `initialize` hard-codes.
 * Keys are lowercased because the agent's own ids are mixed case (`iOA`);
 * matching is exact otherwise (no prefix / substring guessing — `external`
 * must never match `externally-hosted`).
 *
 * `selfhosted` is absent ON PURPOSE (see the module header): an enterprise
 * domain serves both releases, so it stays visible in every one.
 */
const CODEBUDDY_METHOD_REGIONS: Record<string, AcpAuthRegion> = {
  external: 'intl',
  internal: 'cn',
  ioa: 'cn',
}

/**
 * Which program (by {@link configuredProgramKey}) publishes methods whose
 * release the host can tell apart. Both CodeBuddy names share ONE table — the
 * short `cbc` alias is the same binary, exactly as `isCodeBuddyCommand` treats
 * it. A program missing here is "unmeasured", never "belongs to the default".
 */
const AUTH_METHOD_REGIONS_BY_PROGRAM: Record<string, Record<string, AcpAuthRegion>> = {
  codebuddy: CODEBUDDY_METHOD_REGIONS,
  cbc: CODEBUDDY_METHOD_REGIONS,
}

/**
 * The region table for this agent's program, or `undefined` when nobody
 * measured it. OWN-PROPERTY lookups on both halves: the program key comes from
 * the user's configured command and the method id from the agent's
 * `initialize`, so a plain `table[key]` would answer `__proto__` /
 * `constructor` with something inherited — neither "classified" nor
 * "unclassified". A miss must always mean "no evidence".
 */
function regionTableOf(def: { command: string } | undefined): Record<string, AcpAuthRegion> | undefined {
  if (def === undefined) return undefined
  const program = configuredProgramKey(def.command)
  return Object.hasOwn(AUTH_METHOD_REGIONS_BY_PROGRAM, program) ? AUTH_METHOD_REGIONS_BY_PROGRAM[program] : undefined
}

/**
 * Which release one advertised method signs into, or `undefined` when nobody
 * measured it (`selfhosted`, every agent without a table, an unknown id).
 *
 * Pure and total: the caller passes whatever def it has (or `undefined`) and
 * gets an answer instead of an exception, because this drives presentation
 * only — a method must never disappear because its classification failed.
 */
export function authMethodRegionOf(
  def: { command: string } | undefined,
  methodId: string,
): AcpAuthRegion | undefined {
  const table = regionTableOf(def)
  const id = methodId.toLowerCase()
  return table !== undefined && Object.hasOwn(table, id) ? table[id] : undefined
}

/**
 * Which release a CodeBuddy PRODUCT ENVIRONMENT value names — the same two
 * releases as {@link AUTH_METHOD_REGIONS_BY_PROGRAM}, read from the CLI's own
 * `CODEBUDDY_INTERNET_ENVIRONMENT` (`internal` / `ioa` are the mainland
 * deployment, `external` the international one; `CodeBuddy-Environment-Cache`
 * stores the same token). `selfhosted` / `cloudhosted` are enterprise
 * deployments that can serve either release, so they stay unclassified.
 *
 * Case-insensitive because the vendor enum spells `iOA` with capitals while
 * the cache may carry either spelling; surrounding whitespace is ignored.
 * Pure and total, like {@link authMethodRegionOf}: an unknown value is
 * "no evidence", never a guess.
 */
export function regionOfServiceRelease(value: string | undefined): AcpAuthRegion | undefined {
  if (value === undefined) return undefined
  switch (value.trim().toLowerCase()) {
    case 'internal':
    case 'ioa':
      return 'cn'
    case 'external':
      return 'intl'
    default:
      return undefined
  }
}

/**
 * Whether this agent's methods carry release classifications at all — i.e. the
 * host knows its program (`AUTH_METHOD_REGIONS_BY_PROGRAM`). This is what the
 * panel's `versioned` flag means: an agent whose releases nobody measured must
 * get NO version selector, because offering one would group methods by a guess.
 */
export function authMethodRegionsVersioned(def: { command: string } | undefined): boolean {
  return regionTableOf(def) !== undefined
}

/** String list coercion for untyped wire fields (non-strings dropped). */
function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
}

/** Record coercion for untyped wire fields. */
function stringRecord(value: unknown): Record<string, string> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === 'string') out[key] = entry
  }
  return out
}

/**
 * Normalize one advertised auth method for the panel. The standard
 * `type: 'terminal'` discriminator is the ONLY terminal classification: the
 * SDK treats a missing `type` as `agent`, so qwen's `_meta.type` marker is
 * not a terminal method and must never be composed into a command line.
 * Malformed entries (no id) are dropped by the caller.
 *
 * `def` is optional and only feeds the release classification
 * (`authMethodRegionOf`): callers that have no definition, or a bridge built
 * before the table existed, still get the full view with no `region`.
 */
export function authMethodViewOf(method: RawAuthMethod, def?: { command: string }): AgentAuthMethodView | undefined {
  if (typeof method.id !== 'string' || method.id === '') return undefined
  const name = typeof method.name === 'string' && method.name !== '' ? method.name : method.id
  const description = typeof method.description === 'string' && method.description !== '' ? method.description : undefined
  // Presentation only: an unclassified method keeps its flat row (`region`
  // absent), which is also what an older host half's view looks like.
  const region = authMethodRegionOf(def, method.id)
  if (method.type === 'terminal') {
    const env = stringRecord(method.env)
    return {
      id: method.id,
      name,
      ...(description !== undefined ? { description } : {}),
      kind: 'terminal',
      ...(region !== undefined ? { region } : {}),
      args: stringList(method.args),
      ...(env !== undefined ? { envKeys: Object.keys(env) } : {}),
      // Host-memory only: the spawn env for the login process. `envKeys`
      // is the wire-safe half (names only); the values never serialize to
      // the browser — `authMethods` answers are built field-by-field.
      ...(env !== undefined ? { envValues: env } : {}),
    }
  }
  const apiKeyClass = isApiKeyClass(method)
  const envVar = apiKeyClass ? apiKeyEnvVarOf(method) : undefined
  return {
    id: method.id,
    name,
    ...(description !== undefined ? { description } : {}),
    kind: 'agent',
    ...(region !== undefined ? { region } : {}),
    ...(apiKeyClass ? { apiKeyClass: true } : {}),
    ...(envVar !== undefined ? { envVar } : {}),
  }
}

/**
 * Normalize a whole `initialize.authMethods` list (malformed entries dropped).
 * `def` is optional so every existing caller keeps working; passing it is what
 * stamps each view with its release (`authMethodRegionOf`).
 */
export function authMethodViewsOf(methods: readonly unknown[] | undefined, def?: { command: string }): AgentAuthMethodView[] {
  if (methods === undefined) return []
  const views: AgentAuthMethodView[] = []
  for (const entry of methods) {
    if (typeof entry !== 'object' || entry === null) continue
    const view = authMethodViewOf(entry as RawAuthMethod, def)
    if (view !== undefined) views.push(view)
  }
  return views
}

export interface LoginCommandParts {
  /** Program token exactly as configured (the def's command). */
  program: string
  /** Configured invocation args (def args) + the method's args, in order. */
  args: string[]
  /** Environment for the login process: host env + def env + method env. */
  env: Record<string, string>
}

/**
 * Compose the terminal-login invocation: the configured agent program, its
 * configured args, then the method's args (the contract's "append to the
 * configured invocation"), with the method env layered last (it "overrides
 * same-named variables in the base launch configuration").
 */
export function loginCommandParts(
  def: { command: string; args?: string[]; env?: Record<string, string> },
  method: AgentAuthMethodView,
  baseEnv: Record<string, string | undefined>,
): LoginCommandParts {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined) env[key] = value
  }
  Object.assign(env, def.env ?? {}, methodEnvOf(method))
  return {
    program: def.command,
    args: [...(def.args ?? []), ...(method.args ?? [])],
    env,
  }
}

/** The method env values ride along in the spawn env, never in the display string. */
function methodEnvOf(method: AgentAuthMethodView): Record<string, string> {
  return method.envValues ?? {}
}

/**
 * The exact line the panel shows (and the one `agent/authenticate` refuses to
 * run anything but): program + configured args + method args, each quoted for
 * display. Method env values are NEVER in the string — only their variable
 * names ride beside it (`envKeys`).
 */
export function displayLoginCommand(parts: LoginCommandParts): string {
  return [parts.program, ...parts.args].map(token => quoteCommandToken(token)).join(' ')
}

/** The ACP auth-required error code (`RequestError.authRequired()` = -32000). */
export const AUTH_REQUIRED_CODE = -32000

/** Whether a rejected prompt carries the ACP auth-required code. */
export function isAuthRequiredError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  return (error as { code?: unknown }).code === AUTH_REQUIRED_CODE
}

/**
 * The auth detail on a `stopReason: 'refusal'` response: CodeBuddy's refusal
 * `_meta` shape with an auth category, mirroring `agentRefusalDetail`'s quota
 * branch. Returns the agent's own message when classified auth.
 */
export function authRefusalDetailOf(meta: unknown): string | undefined {
  if (typeof meta !== 'object' || meta === null) return undefined
  const raw = (meta as Record<string, unknown>)['codebuddy.ai/errorMessage']
  if (typeof raw !== 'string' || raw === '') return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const row = parsed as Record<string, unknown>
  const data = typeof row.data === 'object' && row.data !== null ? row.data as Record<string, unknown> : {}
  const category = typeof data.category === 'string' ? data.category.toLowerCase() : ''
  const kind = typeof data.errorKind === 'string' ? data.errorKind.toLowerCase() : ''
  const statusCode = data.statusCode
  const isAuth = category.includes('auth') || kind.includes('auth') || statusCode === 401
  if (!isAuth) return undefined
  return typeof row.message === 'string' && row.message !== '' ? row.message : raw
}

/** The one wording both prompt paths use for an unauthenticated turn. */
export function authRefusedTurnError(agentId: string, detail: string): string {
  return `[dsh-ntr] agent "${agentId}" is not authenticated: ${detail}`
}
