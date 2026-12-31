/**
 * Doubao CLI's measured ACP capability profile, shared by host and browser.
 *
 * WHY A PROGRAM-LEVEL PROFILE (never an agent-id flag or an `AcpAgentDef` field):
 * what breaks `session/new` is Doubao's own `doubao acp serve` binary — its MCP
 * helper fails `MCP_INITIALIZE` with `HELPER_UNAVAILABLE` whenever the session
 * request carries a non-empty `mcpServers` array. A hand-edited `agents.json`, an
 * older config row or a custom-named agent running `doubao acp serve` must all
 * get the SAME guardrail, and the settings UI must show the SAME explanation.
 *
 * Measured on Doubao CLI 2.39.1 over ACP v1 (`doubao acp serve`):
 *  - `initialize`: `loadSession: true`, `sessionCapabilities.list`,
 *    `promptCapabilities: {}` (no image input advertised), `authMethods: []`;
 *  - `session/new` / `session/load`: `modes` = `default` / `plan` /
 *    `bypass_permissions`, `configOptions` = `model` + `effort` (`low`/`medium`/
 *    `high`/`xhigh`/`max`);
 *  - `session/set_config_option` and `session/set_mode`: supported;
 *  - `session/close`: `Method not found` (optional in ACP; local teardown still
 *    runs immediately — closes are never reported as a failure because of it);
 *  - `mcpServers` MUST be `[]`: any entry (private, shared, host-synced,
 *    `dsh-skills`, `dsh-acp-subagents` chat delegation, `dsh-assistant` or the
 *    on-demand advisor MCP bridge) makes `session/new` fail with
 *    `Internal error: MCP server startup failed` (`mcp_server_start_failed`).
 *
 * Pure helpers only — safe for both the host and the browser bundle.
 */

import { configuredProgramKey, type AcpAgentDef } from './agent-def.ts'

/** Program key of `doubao` / `doubao.exe` / `doubao.cmd`. */
export const DOUBAO_PROGRAM_KEY = 'doubao'

/** What `session/prompt` input modalities Doubao advertises via `initialize`. */
export type DoubaoPromptInput = 'text-only'

export interface DoubaoCapabilities {
  /** Only `[]` may be sent as `mcpServers` in `session/new` / `load` / `fork`. */
  readonly mcpSupported: false
  /** Built-in `dsh-skills` MCP server is unavailable. */
  readonly skillsMcpSupported: false
  /** Plugin-shared and host-synced MCP servers are unavailable. */
  readonly sharedMcpSupported: false
  /** Per-agent private `mcpServers` list cannot be handed over. */
  readonly privateMcpSupported: false
  /** `dsh-acp-subagents` (in-chat delegation + on-demand advisor MCP tool) is unavailable. */
  readonly chatDelegateSupported: false
  /** Root-session injection of `dsh-assistant` MCP tools (personal assistant's tools) is unavailable. */
  readonly assistantMcpSupported: false
  /**
   * Doubao advertises `promptCapabilities: {}` (no native `image` blocks on
   * `session/prompt`). NTR still accepts image prompts for Doubao by bridging
   * them into local files read by Doubao's `Read` media tool
   * (`src/bridge/doubao-image-input.ts`).
   */
  readonly imagePromptSupported: false
  /** `session/load` is advertised by Doubao — resume after release still works. */
  readonly resumeSupported: true
  /** Model and thought-level selectors (`model` / `effort` configOptions) are native. */
  readonly modelAndEffortSupported: true
  /** Mode selector (`default` / `plan` / `bypass_permissions`) is native. */
  readonly modeSwitchSupported: true
  /** ACP `authMethods` is `[]`; sign-in is the login panel's own QR flow (`DoubaoLoginService`). */
  readonly acpAuthMethodsEmpty: true
}

export const DOUBAO_CAPABILITIES: DoubaoCapabilities = {
  mcpSupported: false,
  skillsMcpSupported: false,
  sharedMcpSupported: false,
  privateMcpSupported: false,
  chatDelegateSupported: false,
  assistantMcpSupported: false,
  imagePromptSupported: false,
  resumeSupported: true,
  modelAndEffortSupported: true,
  modeSwitchSupported: true,
  acpAuthMethodsEmpty: true,
}

/** True when `command` launches Doubao CLI (`configuredProgramKey` === `'doubao'`). */
export function isDoubaoProgramCommand(command: string | undefined): boolean {
  if (typeof command !== 'string' || command.trim() === '') return false
  return configuredProgramKey(command) === DOUBAO_PROGRAM_KEY
}

/**
 * The one predicate every Doubao guardrail keys on: the configured program name,
 * never `def.id` (users can rename the preset id, or name a custom agent
 * `doubao` while running another binary).
 */
export function isDoubaoCommand(def: Pick<AcpAgentDef, 'command'> | { command?: string }): boolean {
  return isDoubaoProgramCommand(def.command)
}

/**
 * Normalize `mcpServers` and the MCP / delegation opt-in flags for a definition
 * whose `command` is `doubao`. Non-Doubao definitions pass through by reference
 * unchanged; a Doubao definition is returned with `mcpServers` and `allowChatDelegate`
 * removed and `skillsMcpEnabled: false` / `sharedMcpEnabled: false` set, so a
 * saved config can never look like MCP is on when the wire must send `[]`.
 */
export function sanitizeDoubaoAgentDef<T extends AcpAgentDef>(def: T): T {
  if (!isDoubaoCommand(def)) return def
  const next: AcpAgentDef = {
    ...def,
    skillsMcpEnabled: false,
    sharedMcpEnabled: false,
  }
  delete next.mcpServers
  delete next.allowChatDelegate
  return next as T
}

/**
 * Reason codes for RPC refusals on Doubao settings the user cannot turn on.
 * Stable strings: browser store errors and tests match on them.
 */
export const DOUBAO_CAPABILITY_ERROR_CODE = 'unsupported' as const

/**
 * Whether a root conversation served by Doubao must refuse on-demand
 * ("tool" mode) advisor reviews. On-demand review injects the advisor MCP tool
 * (`dsh-acp-subagents`) into the REVIEWED conversation's agent; Doubao fails
 * `session/new` on any non-empty `mcpServers`. Automatic review
 * (`proactive`) asks the advisor from the host and never touches Doubao's MCP.
 */
export function doubaoToolAdvisorBlocked(
  mode: string | undefined,
  command: string | undefined,
): boolean {
  return mode === 'tool' && isDoubaoProgramCommand(command)
}

/**
 * Human-readable explanation for why a capability cannot be enabled on Doubao.
 * Returned in zh + en pairs so callers (RPC error text, UI hint, toast) all use
 * the exact same cause instead of writing their own slightly different claim.
 */
export interface DoubaoCapabilityText {
  readonly zh: string
  readonly en: string
}

export const DOUBAO_CAPABILITY_COPY = {
  mcpSummary: {
    zh: '豆包 CLI 限制：向豆包下发任何 MCP 服务器（私有、共享、宿主同步、DSH 技能或委派/顾问注入）都会导致豆包会话启动失败（MCP server startup failed）。NTR 已为豆包强制使用空 MCP 列表；MCP 相关开关不可开启，不影响模型、思考强度、权限模式切换和会话恢复。',
    en: 'Doubao CLI limitation: handing Doubao any MCP server (private, shared, host-synced, DSH Skills, or delegation/advisor injection) makes its session startup fail ("MCP server startup failed"). NTR always sends an empty MCP list to Doubao; MCP switches are locked off. Model, reasoning effort, permission mode and session resume are unaffected.',
  },
  skillsMcp: {
    zh: '豆包当前不支持接收 MCP 服务器（传非空 MCP 列表会导致豆包启动报错），因此「DSH 技能发现」对豆包不可用，已强制关闭。其他智能体不受影响。',
    en: 'Doubao currently cannot receive MCP servers (a non-empty MCP list makes Doubao fail to start sessions), so DSH Skill Discovery is unavailable and forced off for Doubao. Other agents are unaffected.',
  },
  sharedMcp: {
    zh: '豆包当前不支持接收 MCP 服务器，因此共享与宿主同步的 MCP 对豆包不可用，已强制关闭。豆包自身的配置文件不受影响。',
    en: 'Doubao currently cannot receive MCP servers, so shared and host-synced MCP are unavailable and forced off for Doubao. Servers configured in Doubao’s own files are unaffected.',
  },
  privateMcp: {
    zh: '豆包当前不支持在会话中接收外部 MCP 服务器（非空 mcpServers 会导致 session/new 失败）。此处不可编辑，NTR 下发给豆包的 MCP 列表始终为空。',
    en: 'Doubao currently cannot receive external MCP servers in its sessions (a non-empty mcpServers list makes session/new fail). This field is disabled; NTR always sends an empty MCP list to Doubao.',
  },
  chatDelegate: {
    zh: '对话内 ACP 委派通过注入 dsh-acp-subagents MCP 服务实现。豆包收到非空 MCP 列表会导致会话启动失败，因此豆包不支持开启对话内委派。',
    en: 'In-chat ACP delegation works by injecting the dsh-acp-subagents MCP server. A non-empty MCP list makes Doubao fail to start sessions, so in-chat delegation cannot be enabled for Doubao.',
  },
  advisorToolMode: {
    zh: '提示：当前主对话若在「按需询问」模式下使用豆包，豆包不会收到顾问 MCP 工具（顾问「自动审查」模式仍可用）。NTR 不会为豆包注入任何 MCP，避免会话启动失败。',
    en: 'Note: when a chat runs on Doubao in "On demand" advisor mode, Doubao receives no advisor MCP tool ("Automatic review" advisor mode still works). NTR never injects MCP servers into Doubao, preventing session startup failures.',
  },
  assistantOverride: {
    zh: '豆包收不到 NTR 助理注入的 dsh-assistant MCP 工具（传非空 MCP 列表会让豆包会话启动失败），不能选作 NTR 助理的专用智能体。可把豆包用于普通 NTR 对话。',
    en: 'Doubao cannot receive the dsh-assistant MCP tools injected for the NTR Assistant (a non-empty MCP list fails Doubao session startup), so it cannot be selected as the NTR Assistant’s dedicated agent. Doubao still works for regular NTR chats.',
  },
  loginCli: {
    zh: '当前宿主未启用面板内扫码登录（需要重启宿主加载新版本）。也可先在系统终端（如 Windows Terminal）运行 `doubao login`，用手机豆包 App 扫码完成登录。',
    en: 'In-panel QR sign-in is not enabled on this host yet (restart the host to load the new version). You can also run `doubao login` in a system terminal (e.g. Windows Terminal) and scan with the Doubao mobile app.',
  },
  advisorOnDemand: {
    zh: '豆包对话不支持「按需询问」顾问：按需询问需向豆包注入顾问 MCP 工具，而豆包收到非空 MCP 列表会导致会话启动失败，因此该对话的顾问开关已锁定关闭。「自动审查」顾问模式仍可用。',
    en: 'The "On demand" advisor is unavailable on Doubao conversations: on-demand review must inject an advisor MCP tool into Doubao, and any non-empty MCP list fails Doubao session startup. The session switch is locked off. "Automatic review" mode still works.',
  },
  advisorHint: {
    zh: '豆包限制：「按需询问」需要向主对话 agent 注入 MCP 工具，豆包收到非空 MCP 列表会启动失败；因此豆包对话的顾问开关在按需模式下锁定关闭，切换为「自动审查」后可用。',
    en: 'Doubao limitation: "On demand" injects an MCP tool into the main chat agent, which fails Doubao session startup. Advisor switches on Doubao chats are locked off in on-demand mode; switch to "Automatic review" to use the advisor.',
  },
  lockedShort: {
    zh: '豆包不支持 MCP，已锁定关闭',
    en: 'Doubao cannot use MCP — locked off',
  },
  sessionClose: {
    zh: '豆包不支持 ACP 的 `session/close` 请求（NTR 在本地直接关闭会话记录，不影响正常使用）；空闲释放后的下次对话通过 `session/load` 恢复原上下文。',
    en: 'Doubao does not implement ACP `session/close` (NTR closes session records locally, which does not affect normal use). After an idle release, the next message resumes context through `session/load`.',
  },
} as const satisfies Record<string, DoubaoCapabilityText>
