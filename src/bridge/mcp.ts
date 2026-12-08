import { fileURLToPath } from 'node:url'

import type { InitializeResponse, McpServer, McpServerHttp, McpServerSse, McpServerStdio } from '@agentclientprotocol/sdk'
import type { AcpAgentDef, AcpMcpServerDef, NativeToolsPresetId } from '../protocol.ts'
import type { NativeToolsMcpService } from '../native-tools-mcp/contract.ts'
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

/**
 * Live per-session credentials + endpoint for injecting `dsh-acp-subagents`.
 * Only attached to isolated root NTR chat processes (`{ kind: 'chat' }`) when
 * `def.allowChatDelegate === true`.
 */
export interface InteropMcpLiveTarget {
  readonly url: string
  readonly token: string
  readonly httpSupported: boolean
}

/**
 * The slice of the `nativeToolsMcp` cordis service this bridge consumes. The
 * service (a separate Loader row) owns the MCP listener, the credentials and
 * the preset tool exposure; the bridge only asks for a conversation's grants
 * and reports the deletion of the conversation back.
 */
export type NativeToolsMcpSeam = Pick<NativeToolsMcpService, 'grant' | 'revoke'>

/** Everything one root chat session's `session/new` / `session/load` may inject beyond static servers. */
export interface PreparedRootSessionMcp {
  /** `dsh-acp-subagents`' own loopback endpoint + bearer token. */
  readonly interop?: InteropMcpLiveTarget
  /** Normalized entries for the preset-native-tool servers (`dsh-preset-*`). */
  readonly nativeServers?: readonly AcpMcpServerDef[]
}

/**
 * Prepare the REQUEST-TIME MCP context for one root chat session.
 *
 * Only isolated root `{ kind: 'chat' }` sessions (never a delegated child) may
 * receive anything per-session. Two independent grants live here:
 *   - `dsh-acp-subagents` when `def.allowChatDelegate === true`, minted by the
 *     interop token store;
 *   - `dsh-preset-*` when the scope carries `nativeTools` (the conversation
 *     runs a preset whose native tools are exposed, e.g. `NTR 创造模式`),
 *     minted by the `nativeToolsMcp` service.
 * Either may be absent; neither throws — a host without the service injects no
 * native tools, and the conversation runs as plain NTR.
 */
export async function prepareRootSessionMcp(
  def: Pick<AcpAgentDef, 'id' | 'allowChatDelegate'>,
  scope: BridgeScope,
  initResult: InitializeResponse | undefined,
  seam: InteropMcpBridgeSeam | undefined,
  nativeTools: NativeToolsMcpSeam | undefined,
  dshSessionId: string | undefined,
  delegatedChild: boolean | undefined,
): Promise<PreparedRootSessionMcp> {
  if (scope.kind !== 'chat' || delegatedChild === true) return {}
  if (typeof dshSessionId !== 'string' || dshSessionId === '') return {}
  const httpSupported = initResult?.agentCapabilities?.mcpCapabilities?.http === true
  const nativeServers = await prepareNativeServers(nativeTools, dshSessionId, scope.nativeTools ?? [], httpSupported)
  const result: { interop?: InteropMcpLiveTarget; nativeServers?: readonly AcpMcpServerDef[] } = {}
  if (nativeServers.length > 0) result.nativeServers = nativeServers
  if (seam !== undefined && def.allowChatDelegate === true) {
    const url = await seam.ensureUrl()
    if (url !== undefined) {
      result.interop = { url, token: seam.issueToken(dshSessionId, def.id).token, httpSupported }
    }
  }
  return result
}

/**
 * Ask the `nativeToolsMcp` service for one conversation's preset-tool
 * endpoints. A missing service, an empty preset list or a failed grant all
 * collapse to "no servers" — the request proceeds without them.
 */
async function prepareNativeServers(
  nativeTools: NativeToolsMcpSeam | undefined,
  dshSessionId: string,
  presetIds: readonly NativeToolsPresetId[],
  httpSupported: boolean,
): Promise<AcpMcpServerDef[]> {
  if (nativeTools === undefined || presetIds.length === 0) return []
  let grants: Awaited<ReturnType<NativeToolsMcpSeam['grant']>>
  try {
    grants = await nativeTools.grant({ dshSessionId, presetIds })
  } catch {
    return []
  }
  return grants.map(grant => dshInteropMcpServer({ url: grant.url, token: grant.token, httpSupported }, grant.serverName))
}

export function mergeSessionMcpContext(
  live: boolean | SessionMcpLiveContext | undefined,
  prepared: PreparedRootSessionMcp | undefined,
): boolean | SessionMcpLiveContext | undefined {
  const interop = prepared?.interop
  const nativeServers = prepared?.nativeServers
  if (interop === undefined && (nativeServers === undefined || nativeServers.length === 0)) return live
  const base: SessionMcpLiveContext = typeof live === 'boolean' ? { skills: live } : (live ?? { skills: false })
  return {
    ...base,
    ...(interop === undefined ? {} : { interop }),
    ...(nativeServers === undefined || nativeServers.length === 0 ? {} : { nativeServers }),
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
  /** Preset-native-tool servers (`dsh-preset-*`), granted per root chat session. */
  nativeServers?: readonly AcpMcpServerDef[]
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
export function dshInteropMcpServer(
  target: InteropMcpLiveTarget,
  name = DSH_ACP_SUBAGENTS_MCP_NAME,
): AcpMcpServerDef {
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
 *   6. preset-native-tool servers `dsh-preset-*` (ONLY when the root chat's
 *      preset exposes them and the `native-tools-mcp` row granted them)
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
  nativeServers?: readonly AcpMcpServerDef[],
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
  if (interop !== undefined && !seen.has(DSH_ACP_SUBAGENTS_MCP_NAME)) {
    seen.add(DSH_ACP_SUBAGENTS_MCP_NAME)
    result.push(dshInteropMcpServer(interop))
  }
  // Preset-native-tool servers (`dsh-preset-*`) come from the separate
  // `native-tools-mcp` row; they are appended last and still lose a name
  // collision to a user-configured server (first-seen wins).
  append(nativeServers)
  return result
}

/**
 * Resolve one agent's effective MCP list from its definition and the live
 * request-time seam. Honors both per-agent opt-outs (`skillsMcpEnabled !== false`
 * and `sharedMcpEnabled !== false`) without mutating `def`.
 */
export function resolveSessionMcp(
  def: Pick<AcpAgentDef, 'mcpServers' | 'skillsMcpEnabled' | 'sharedMcpEnabled'>,
  live: boolean | SessionMcpLiveContext | undefined,
): AcpMcpServerDef[] {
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
    ctx.nativeServers,
  )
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
