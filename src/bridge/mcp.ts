import { fileURLToPath } from 'node:url'

import type { InitializeResponse, McpServer, McpServerHttp, McpServerSse, McpServerStdio } from '@agentclientprotocol/sdk'
import type { AcpAgentDef, AcpMcpServerDef } from '../protocol.ts'
import { isDoubaoCommand, isDoubaoProgramCommand } from '../protocol/doubao-capability.ts'
import type { BridgeScope } from './identity.ts'
import type { InteropMcpBridgeSeam } from './interop-mcp-tokens.ts'
import { pluginStateDir } from './state-paths.ts'

/**
 * The ACP name of the built-in read-only skills server. It namespaces the
 * agent's tools (`mcp__dsh-skills__skills_list`), so the name is also the
 * collision key the merger checks before appending anything.
 */
export const DSH_SKILLS_MCP_NAME = 'dsh-skills'

/** Reserved name of the built-in ACP subagents MCP server. */
export const DSH_ACP_SUBAGENTS_MCP_NAME = 'dsh-acp-subagents'

/** Reserved name of the built-in personal-assistant MCP server (assistant scope only). */
export const DSH_ASSISTANT_MCP_NAME = 'dsh-assistant'

/**
 * Live per-session credentials + endpoint for injecting an isolated loopback
 * MCP server (`dsh-acp-subagents` on root chats, or `dsh-assistant` on the
 * assistant's dedicated `{ kind: 'assistant' }` process).
 */
export interface InteropMcpLiveTarget {
  readonly url: string
  readonly token: string
  readonly httpSupported: boolean
  readonly serverName?: string
}

/** Optional seam supplying the loopback MCP endpoint and scoped token for `{ kind: 'assistant' }`. */
export interface AssistantMcpSeam {
  ensureUrl(): Promise<string | undefined>
  issueToken(agentId: string): { readonly token: string; readonly tokenHash: string } | undefined
  revokeAgent?(agentId: string): void
}

let activeAssistantMcpSeam: AssistantMcpSeam | undefined

export function setAssistantMcpSeam(seam: AssistantMcpSeam | undefined): void {
  activeAssistantMcpSeam = seam
}

export function clearAssistantMcpSeam(seam: AssistantMcpSeam): void {
  if (activeAssistantMcpSeam === seam) activeAssistantMcpSeam = undefined
}

export function revokeAssistantMcpAgent(agentId: string): void {
  activeAssistantMcpSeam?.revokeAgent?.(agentId)
}

export function mergeSessionMcpContext(
  live: boolean | SessionMcpLiveContext | undefined,
  interop: InteropMcpLiveTarget | undefined,
): boolean | SessionMcpLiveContext | undefined {
  if (interop === undefined) return live
  if (typeof live === 'boolean') return { skills: live, interop }
  return { ...(live ?? { skills: false }), interop }
}

/**
 * Issue a scoped caller token ONLY when `scope` is an isolated root `{ kind: 'chat' }`
 * and either chat delegation is enabled or the on-demand advisor tool needs its
 * loopback server injected.
 */
export async function prepareRootInteropMcp(
  def: Pick<AcpAgentDef, 'id' | 'allowChatDelegate'> & Partial<Pick<AcpAgentDef, 'command'>>,
  scope: BridgeScope,
  initResult: InitializeResponse | undefined,
  seam: InteropMcpBridgeSeam | undefined,
  dshSessionId: string | undefined,
  delegatedChild: boolean | undefined,
): Promise<{ target?: InteropMcpLiveTarget; issuedTokenHash?: string }> {
  // Doubao fails `session/new` on ANY non-empty `mcpServers`, so never mint a
  // loopback interop target for it (neither chat-delegate/advisor nor assistant).
  if (def.command !== undefined && isDoubaoProgramCommand(def.command)) return {}
  if (scope.kind === 'assistant') {
    const seamRef = activeAssistantMcpSeam
    if (seamRef === undefined) return {}
    const url = await seamRef.ensureUrl()
    if (url === undefined || activeAssistantMcpSeam !== seamRef) return {}
    const issued = seamRef.issueToken(def.id)
    if (issued === undefined) return {}
    // Assistant tokens live outside `InteropTokenStore`; `assistantMcp` revokes
    // prior tokens on re-issue and clears them on stop/park/close/reset/dispose.
    return {
      target: {
        url,
        token: issued.token,
        httpSupported: initResult?.agentCapabilities?.mcpCapabilities?.http === true,
        serverName: DSH_ASSISTANT_MCP_NAME,
      },
    }
  }
  if (seam === undefined || scope.kind !== 'chat' || delegatedChild === true) return {}
  if (def.allowChatDelegate !== true && seam.advisorToolActive?.() !== true) return {}
  if (typeof dshSessionId !== 'string' || dshSessionId === '') return {}
  const url = await seam.ensureUrl()
  if (url === undefined) return {}
  const { token, tokenHash } = seam.issueToken(dshSessionId, def.id)
  return {
    target: { url, token, httpSupported: initResult?.agentCapabilities?.mcpCapabilities?.http === true },
    issuedTokenHash: tokenHash,
  }
}

/**
 * Live per-request MCP context read by `AgentBridge.mcpServersForSession`.
 * Passing a plain `boolean` remains supported for pure bridge unit tests that
 * only toggle `dsh-skills`.
 */
export interface SessionMcpLiveContext {
  skills: boolean
  shared?: readonly AcpMcpServerDef[]
  host?: readonly AcpMcpServerDef[]
  interop?: InteropMcpLiveTarget
}

/**
 * The built-in `dsh-skills` server, in the plugin's normalized shape.
 *
 * `mcp/skills-server.mjs` lives at the PACKAGE ROOT, two levels above this
 * module in both layouts — `src/bridge/mcp.ts` under vitest and
 * `lib/bridge/mcp.js` after `tsc` sit at the same depth (the same trick
 * `PLUGIN_VERSION` uses for `package.json`). It is a plain `.mjs` with no build
 * step and no dependency, so an installed package can always launch it.
 *
 * `command` is `process.execPath`, not `node`: the agent spawns this server and
 * PATH may hold no Node binary the agent can find.
 *
 * `DSH_NTR_STATE_DIR` is written UNCONDITIONALLY, not only under test
 * redirection: the agent spawns this child, so it inherits the AGENT's
 * environment, and only an explicit value guarantees that the server and the
 * plugin derive the same skills root (`dirname(stateDir)/skills`, see
 * docs/plan/dsh-skills-mcp.md §4).
 */
export function dshSkillsMcpServer(): AcpMcpServerDef {
  const serverPath = fileURLToPath(new URL('../../mcp/skills-server.mjs', import.meta.url))
  return {
    name: DSH_SKILLS_MCP_NAME,
    transport: 'stdio',
    command: process.execPath,
    args: [serverPath],
    env: { DSH_NTR_STATE_DIR: pluginStateDir() },
  }
}

/**
 * The built-in `dsh-acp-subagents` server entry in normalized MCP shape:
 * uses direct loopback Streamable HTTP when the agent advertises
 * `mcpCapabilities.http === true`, falling back to `mcp/interop-bridge.mjs`
 * stdio forwarding otherwise.
 */
export function dshInteropMcpServer(target: InteropMcpLiveTarget): AcpMcpServerDef {
  const name = target.serverName ?? DSH_ACP_SUBAGENTS_MCP_NAME
  if (target.httpSupported) {
    return {
      name,
      transport: 'http',
      url: target.url,
      headers: { Authorization: `Bearer ${target.token}` },
    }
  }
  const bridgePath = fileURLToPath(new URL('../../mcp/interop-bridge.mjs', import.meta.url))
  return {
    name,
    transport: 'stdio',
    command: process.execPath,
    args: [bridgePath],
    env: {
      DSH_NTR_INTEROP_URL: target.url,
      DSH_NTR_INTEROP_TOKEN: target.token,
      ELECTRON_RUN_AS_NODE: '1',
    },
  }
}

/**
 * The ONE runtime merger for the four session-creating requests (`session/new`,
 * the probe's `session/new`, `session/load`, `session/fork`).
 *
 * The agent keeps MCP servers per PROCESS, so a probe or fork handing over a
 * different list replaces the tools of every live session on that connection —
 * which is why all four entry points must go through this function and read
 * every live switch at request time.
 *
 * Precedence (first-seen `name` wins, no duplicates):
 *   1. agent-private `defs` (`AcpAgentDef.mcpServers`)
 *   2. plugin-wide `shared` (`sharedMcpServers`)
 *   3. host-synced `hostSynced` (manager table + `dsh-mcp-client` loader rows — `readHostMcpSources`)
 *   4. built-in `dsh-skills` (when `skillsMcpEnabled`)
 *   5. built-in `dsh-acp-subagents` (ONLY when an isolated root chat provides `interop`)
 *
 * The result is a NEW array every time; input arrays, server objects and the
 * `AcpAgentDef` are never mutated, and merged entries exist only in the request
 * being assembled — they never reach `agents.json`'s per-agent definitions.
 */
export function sessionMcpServers(
  defs: AcpMcpServerDef[] | undefined,
  skillsMcpEnabled: boolean,
  builtin: AcpMcpServerDef = dshSkillsMcpServer(),
  shared?: readonly AcpMcpServerDef[],
  hostSynced?: readonly AcpMcpServerDef[],
  interop?: InteropMcpLiveTarget,
): AcpMcpServerDef[] {
  const result: AcpMcpServerDef[] = []
  const seen = new Set<string>()
  const append = (items: readonly AcpMcpServerDef[] | undefined): void => {
    if (items === undefined) return
    for (const def of items) {
      if (seen.has(def.name)) continue
      seen.add(def.name)
      result.push(def)
    }
  }
  append(defs)
  append(shared)
  append(hostSynced)
  if (skillsMcpEnabled && !seen.has(builtin.name)) {
    seen.add(builtin.name)
    result.push(builtin)
  }
  if (interop !== undefined) {
    const interopServer = dshInteropMcpServer(interop)
    if (!seen.has(interopServer.name)) {
      seen.add(interopServer.name)
      result.push(interopServer)
    }
  }
  return result
}

/**
 * Resolve one agent's effective MCP list from its definition and the live
 * request-time seam. Honors both per-agent opt-outs (`skillsMcpEnabled !== false`
 * and `sharedMcpEnabled !== false`) without mutating `def`.
 */
export function resolveSessionMcp(
  def: Pick<AcpAgentDef, 'mcpServers' | 'skillsMcpEnabled' | 'sharedMcpEnabled'> & Partial<Pick<AcpAgentDef, 'command'>>,
  live: boolean | SessionMcpLiveContext | undefined,
): AcpMcpServerDef[] {
  // Hard guardrail (AGENTS.md rule 32's four-entry-point list applies to every
  // other agent; Doubao is the measured exception): Doubao CLI's MCP helper
  // rejects ANY non-empty `mcpServers` array (`mcp_server_start_failed`), so its
  // list is ALWAYS `[]` — private, shared, host-synced, `dsh-skills` and
  // `dsh-acp-subagents`/`dsh-assistant` interop alike.
  if (isDoubaoCommand(def)) return []
  const ctx: SessionMcpLiveContext = typeof live === 'boolean' ? { skills: live } : (live ?? { skills: false })
  const skillsOn = ctx.skills && def.skillsMcpEnabled !== false
  const sharedOn = def.sharedMcpEnabled !== false
  return sessionMcpServers(
    def.mcpServers,
    skillsOn,
    dshSkillsMcpServer(),
    sharedOn ? ctx.shared : undefined,
    sharedOn ? ctx.host : undefined,
    ctx.interop,
  )
}

/**
 * Assistant-scope MCP resolver: isolates `{ kind: 'assistant' }` from regular
 * agent-private, `sharedMcpServers`, host-synced, and `dsh-skills` servers so
 * the assistant stays focused on `dsh-assistant`. Still honors Doubao's empty
 * list guardrail.
 */
export function resolveAssistantSessionMcp(
  def: Partial<Pick<AcpAgentDef, 'command'>>,
  interop: InteropMcpLiveTarget | undefined,
): AcpMcpServerDef[] {
  if (isDoubaoCommand(def)) return []
  return interop === undefined ? [] : [dshInteropMcpServer(interop)]
}

/**
 * The plugin's normalized MCP server shape → the ACP wire shape.
 *
 * THE WIRE SHAPE IS ASYMMETRIC, and getting it wrong is SILENT:
 *
 *  - the stdio variant carries NO `type` field — an entry that carries
 *    `type:'stdio'` is accepted by the agent and then never connected
 *    (measured against codebuddy: the server never appeared, the agent just
 *    reported the tool as missing);
 *  - http/sse DO carry `type`;
 *  - `env` / `headers` are `[{name,value}]` arrays on the wire, while the
 *    plugin stores them as records (like `AcpAgentDef.env`).
 *
 * So the conversion lives here, once, and each branch is annotated with the
 * SDK's OWN variant type — a wrong conversion does not compile. (The bare
 * `McpServer` union is too loose to catch it: its excess-property check
 * accepts any member's keys, so a stdio entry carrying `type:'stdio'` would
 * type-check against the http variant and only fail at runtime, inside the
 * agent, as a server that never connects.)
 */
export function toAcpMcpServers(defs: AcpMcpServerDef[] | undefined): McpServer[] {
  if (defs === undefined) return []
  return defs.map(def => {
    if (def.transport === 'stdio') {
      // NO `type` here — see the note above.
      const server: McpServerStdio = {
        name: def.name,
        command: def.command,
        args: def.args ?? [],
        env: Object.entries(def.env ?? {}).map(([name, value]) => ({ name, value })),
      }
      return server
    }
    if (def.transport === 'http') {
      const server: McpServerHttp & { type: 'http' } = {
        type: 'http',
        name: def.name,
        url: def.url,
        headers: Object.entries(def.headers ?? {}).map(([name, value]) => ({ name, value })),
      }
      return server
    }
    const server: McpServerSse & { type: 'sse' } = {
      type: 'sse',
      name: def.name,
      url: def.url,
      headers: Object.entries(def.headers ?? {}).map(([name, value]) => ({ name, value })),
    }
    return server
  })
}
