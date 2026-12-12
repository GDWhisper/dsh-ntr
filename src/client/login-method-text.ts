/**
 * The login panel's OWN words for the methods an agent advertised, per program.
 *
 * The conflict this resolves: `initialize.authMethods` is free-form VENDOR
 * prose, and it is English — `agy` answers "Log in with Google", `qodercli`
 * answers "Login with qodercli". The panel around it is localized (this plugin
 * ships Chinese and English). Passing the vendor sentence through left a
 * Chinese row whose button had to be built by wrapping it in a Chinese
 * sentence ("使用 Log in with Google登录"): neither language, and unreadable in
 * both. There is no translation at runtime here — the browser half has no
 * translator, and inventing one would mean shipping guesses about someone
 * else's product names.
 *
 * So: a measured program's methods get OUR wording, in both locales; every
 * other agent keeps exactly what it advertised as DATA — its name, its
 * description, and its name again as the button (a vendor name like "Log in
 * with WeChat" is already an action). Our chrome never splices the agent's
 * sentence into one of ours.
 *
 * The key is `configuredProgramKey(command)` + the method id, the same rule
 * the host's login tables follow (`src/bridge/auth-facts.ts` ·
 * `AUTH_METHOD_REGIONS_BY_PROGRAM`): the agent id is user-editable, so a
 * renamed preset must not change the wording, and the ids are
 * vendor-specific tokens (`oauth-personal`, `qodercli-login-terminal`) —
 * `internal` on CodeBuddy is not `internal` anywhere else.
 *
 * Adding a program: probe it once (`initialize` answers without logging in),
 * add one entry per id it advertises. A missing id is not a bug — it falls
 * back to the agent's own words, which is the honest default. Every id in this
 * file, and the ones measured but deliberately not covered (`gemini`, `qwen`,
 * `omp`, `grok`), are listed with the vendor's own `name` in
 * `docs/plan/login-redesign.md` §7.3.
 */

import type { AgentAuthMethodView } from '../protocol.ts'
import type { AcpStore } from './store.ts'

/** One method row's user-facing words. */
export interface LoginMethodText {
  name: string
  description?: string
  /**
   * The row's button. For an agent with no wording entry this is the agent's
   * own name — never a sentence of ours with an English method inside it.
   */
  action: string
}

/** One phrase in both locales; the store picks with `acp.label`. */
interface Phrase {
  zh: string
  en: string
}

/** One method's wording. `description` / `action` are absent when our row does not need them. */
interface MethodWording {
  name: Phrase
  description?: Phrase
  action?: Phrase
}

/**
 * CodeBuddy's four methods, in the panel's own words. The ids are protocol
 * tokens (`internal` / `external` / `iOA` / `selfhosted`) and the agent's own
 * names are English sentences ("Login with WeChat"); neither belongs raw in
 * this panel. `versioned` grouping (which release an id signs into) is the
 * host's separate classification — see `auth-facts.ts`.
 */
const CODEBUDDY_METHODS: Record<string, MethodWording> = {
  internal: {
    name: { zh: '国内版（微信）', en: 'Mainland (WeChat)' },
    description: { zh: '使用微信账号登录', en: 'Use your WeChat account' },
    action: { zh: '使用微信登录', en: 'Sign in with WeChat' },
  },
  external: {
    name: { zh: '国际版（Google / GitHub）', en: 'International (Google / GitHub)' },
    description: { zh: '使用 Google 或 GitHub 账号登录', en: 'Use a Google or GitHub account' },
    action: { zh: '使用 Google / GitHub 登录', en: 'Sign in with Google or GitHub' },
  },
  ioa: {
    name: { zh: 'iOA 企业版', en: 'iOA enterprise' },
    description: { zh: '使用 iOA 企业账号登录', en: 'Use an iOA enterprise account' },
    action: { zh: '使用 iOA 登录', en: 'Sign in with iOA' },
  },
  selfhosted: {
    name: { zh: '自建部署', en: 'Self-hosted' },
    description: { zh: '连接企业自建服务', en: 'Connect to a self-hosted service' },
    action: { zh: '登录自建部署', en: 'Sign in to your self-hosted deployment' },
  },
}

/**
 * Antigravity (`agy acp`). `oauth-personal` / `oauth-business` / `agent-platform`
 * are interactive agent methods (the agent runs the flow itself);
 * `gemini-api-key` is api-key-class, so it gets no button at all — only the
 * env-var note; `terminal-login` is the one terminal method (`--login`).
 */
const AGY_METHODS: Record<string, MethodWording> = {
  'oauth-personal': {
    name: { zh: 'Google 账号', en: 'Google account' },
    description: { zh: '使用你的 Google 账号登录', en: 'Sign in with your Google account' },
    action: { zh: '使用 Google 登录', en: 'Sign in with Google' },
  },
  'oauth-business': {
    name: { zh: 'Gemini 企业版账号', en: 'Gemini Enterprise account' },
    description: { zh: '使用你的 Gemini 企业版账号登录', en: 'Sign in with your Gemini Enterprise account' },
    action: { zh: '使用 Gemini 企业版登录', en: 'Sign in with Gemini Enterprise' },
  },
  'gemini-api-key': {
    name: { zh: 'Gemini API 密钥', en: 'Gemini API key' },
    description: { zh: '使用 Gemini 开发者 API 的 API 密钥', en: 'Use an API key with the Gemini Developer API' },
  },
  'agent-platform': {
    name: { zh: 'Gemini 企业版智能体平台（原 Vertex AI）', en: 'Gemini Enterprise Agent Platform (formerly Vertex AI)' },
    description: { zh: '使用应用默认凭据（ADC）登录', en: 'Sign in with Application Default Credentials' },
    action: { zh: '使用企业版平台登录', en: 'Sign in to Agent Platform' },
  },
  'terminal-login': {
    name: { zh: '在终端中登录', en: 'Log in from the terminal' },
    description: { zh: '在终端里粘贴代码完成 Google 账号登录，适用于 SSH 环境', en: 'Paste a code in a terminal to sign in with your Google account; works over SSH' },
  },
}

/**
 * The per-program tables. `cbc` is the shipped alias of CodeBuddy (the same
 * binary — `isCodeBuddyCommand` treats both names alike); `qoderclicn` is the
 * mainland CLI, a SEPARATE program whose own ids carry its own name.
 *
 * WHY THE TERMINAL ENTRIES HAVE NO `description`: the vendors' descriptions
 * here are "run <some command> in a terminal", and that command is NOT the line
 * this panel shows and runs (the composed one is the configured invocation plus
 * the method's args — e.g. `opencode acp --login`, not `opencode auth login`).
 * A sentence naming a second command directly above a code block showing the
 * real one invites the user to copy the wrong thing, so the row keeps only its
 * name: the panel's own command block, run button and hint already say what
 * happens. `agy`'s terminal method is the exception — the vendor text adds
 * something the panel does not show (a paste-a-code flow that also works over
 * SSH), so it is translated there.
 */
const METHOD_WORDS: Record<string, Record<string, MethodWording>> = {
  agy: AGY_METHODS,
  codebuddy: CODEBUDDY_METHODS,
  cbc: CODEBUDDY_METHODS,
  opencode: {
    'opencode-login': {
      name: { zh: '使用 opencode 登录', en: 'Log in with opencode' },
    },
  },
  qodercli: {
    'qodercli-login-terminal': {
      name: { zh: '使用 qodercli 登录', en: 'Log in with qodercli' },
    },
  },
  qoderclicn: {
    'qoderclicn-login-terminal': {
      name: { zh: '使用 qoderclicn 登录', en: 'Log in with qoderclicn' },
    },
  },
}

/**
 * Own-property lookup. BOTH keys here come from outside the plugin — the
 * program from the user's configured command, the method id from the agent's
 * `initialize` — and a plain `table[key]` would answer `__proto__` /
 * `constructor` with something inherited, which is neither "mapped" nor
 * "unmapped": one yields a crash, the other a blank label. A miss must always
 * mean the verbatim fallback.
 */
function ownEntry(table: Record<string, MethodWording>, key: string): MethodWording | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined
}

/**
 * One method row's words: ours when the program is measured, the agent's own
 * verbatim otherwise.
 *
 * `program` is the CONFIGURED program (`configuredProgramKey(def.command)`) —
 * never the agent id. A mapped row never falls back to the vendor's prose for
 * a field it did not translate: a Chinese label above an English sentence is
 * the exact mixing this table exists to remove, so an entry without a
 * `description` simply has no description (the agent's words are still on
 * screen for every agent nobody measured).
 */
export function loginMethodText(acp: AcpStore, method: AgentAuthMethodView, program: string): LoginMethodText {
  const table = Object.hasOwn(METHOD_WORDS, program) ? METHOD_WORDS[program] : undefined
  const wording = table === undefined ? undefined : ownEntry(table, method.id.toLowerCase())
  if (wording === undefined) {
    return {
      name: method.name,
      ...(method.description === undefined ? {} : { description: method.description }),
      action: method.name,
    }
  }
  const name = acp.label(wording.name.zh, wording.name.en)
  return {
    name,
    ...(wording.description === undefined ? {} : { description: acp.label(wording.description.zh, wording.description.en) }),
    // Terminal rows render the panel's own 「在终端中运行登录」 and api-key rows
    // render no button at all, so those entries leave `action` out; the mapped
    // name is what such a row would say instead.
    action: wording.action === undefined ? name : acp.label(wording.action.zh, wording.action.en),
  }
}
