import { readFileSync } from 'node:fs'
import { configuredProgramKey, type AcpAgentDef } from '../protocol.ts'
import { isDoubaoProgramCommand } from '../protocol/doubao-capability.ts'

/**
 * Version of this installed package, read from the shipped `package.json` —
 * two levels above both `src/bridge/` at test time and `lib/bridge/` at runtime. The settings
 * badge and the ACP handshake's `clientInfo` both report it; a copied literal
 * would go stale on every release.
 */
export const PLUGIN_VERSION: string = (() => {
  try {
    const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf-8')) as { version?: unknown }
    return typeof manifest.version === 'string' ? manifest.version : ''
  } catch {
    return ''
  }
})()

/**
 * A1: the PROGRAMS whose ACP host keeps exactly ONE `currentSession` per stdio
 * connection. CodeBuddy is the only one today — `session/new` / `session/load`
 * replace its connection-wide session and stop the previous one, so every DSH
 * conversation needs its own child process. Every other agent multiplexes any
 * number of sessions over one process and stays on the agent-wide bridge.
 * `cbc` is the shipped alias of the same binary, exactly as `isCodeBuddyCommand`
 * and the login tables treat it.
 *
 * WHY THE PROGRAM and not the agent id: what limits a process is the BINARY, so
 * every definition of it isolates alike. A renamed id, or a second instance of
 * the same CLI (CodeBuddy's mainland/international account runs out of a second
 * `CODEBUDDY_CONFIG_DIR`), must not fall back to one shared process — the agent
 * would then replace its own connection-wide session under the other
 * conversation. Ids are user-editable and say nothing about the binary; the
 * configured command does.
 */
export const SINGLE_SESSION_PROGRAMS: ReadonlySet<string> = new Set(['codebuddy', 'cbc'])

/**
 * What a single-session decision can be made from: a definition (its `command`
 * and its `id` are both consulted), a bare PROGRAM name, or an id-only ref.
 */
export interface SingleSessionAgentRef {
  id?: string
  command?: string
}

/** True when one configured PROGRAM supports only one session per stdio process (A1). */
export function isSingleSessionProgram(command: string): boolean {
  return SINGLE_SESSION_PROGRAMS.has(configuredProgramKey(command))
}

/**
 * True when this agent runs one session per stdio process (A1).
 *
 * EITHER label naming a known program is decisive. The `command` is what the
 * user actually runs (the load-bearing one: it is what makes a RENAMED or
 * SECOND definition of the same binary isolate); the `id` is the shipped
 * preset's own name for that binary, which is what an id-only caller, an old
 * config and the test mock carry. The fold is deliberately inclusive —
 * over-isolating a name collision costs one extra process and inherits the A1
 * launch cleanup (a `codebuddy`-named def also loses `--port` / `SERVER__PORT`
 * / `SERVER__HOST` and cannot fork), while under-isolating costs two
 * conversations sharing one connection-wide session, which is the failure this
 * module exists to prevent. A bare string is read as a PROGRAM name.
 */
export function isSingleSessionProtocolAgent(ref: SingleSessionAgentRef | string): boolean {
  if (typeof ref === 'string') return isSingleSessionProgram(ref)
  const command = ref.command
  if (command !== undefined && command.trim() !== '' && isSingleSessionProgram(command)) return true
  return ref.id !== undefined && isSingleSessionProgram(ref.id)
}

/** Backwards-compatible alias for {@link isSingleSessionProtocolAgent}. */
export function isPerSessionAgent(ref: SingleSessionAgentRef | string): boolean {
  return isSingleSessionProtocolAgent(ref)
}

/** Which process one `AgentBridge` serves. */
export type BridgeScope =
  /** Shared agent-wide slot (non-isolated default). */
  | { kind: 'agent' }
  /** One DSH root chat conversation. */
  | { kind: 'chat'; dshSessionId: string }
  /** One delegated `acp-local` subagent child conversation (always isolated). */
  | { kind: 'child'; dshSessionId: string }
  /** A `/acp` RPC session (its own token) or the anonymous turn bucket. */
  | { kind: 'ephemeral'; token: string }
  /** The throwaway child a model / config probe opens. */
  | { kind: 'probe' }
  /** The hosted personal assistant's dedicated isolated process (for assistant-only MCP). */
  | { kind: 'assistant' }

/**
 * Whether `agent + scope` must run in its own isolated child process instead of
 * folding onto the shared `agentId` slot. `advisorTool` is the runtime flag
 * used while the on-demand advisor mode injects its loopback MCP server: an
 * MCP server list belongs to the whole agent process, so a chat that may see
 * the per-session advisor tool must not share that process with other chats.
 */
export function shouldIsolateScope(
  def: Pick<AcpAgentDef, 'id' | 'command' | 'allowChatDelegate'>,
  scope: BridgeScope,
  options?: { advisorTool?: boolean },
): boolean {
  if (isSingleSessionProtocolAgent(def)) return true
  if (scope.kind === 'child' || scope.kind === 'assistant') return true
  // Doubao never receives `dsh-acp-subagents` (chat delegation or advisor
  // interop), so those flags must not force it onto per-conversation processes
  // for sessions that would never get the tool anyway. Non-interop scopes on
  // Doubao (chat with allowChatDelegate cleared, `{ kind: 'agent' }` advisor
  // sessions) still fold onto the shared agent slot as usual.
  const interopFree = isDoubaoProgramCommand(def.command)
  if (def.allowChatDelegate === true && !interopFree && (scope.kind === 'chat' || scope.kind === 'probe')) return true
  if (options?.advisorTool === true && !interopFree && (scope.kind === 'chat' || scope.kind === 'probe')) return true
  return false
}

/**
 * The `bridges` key for one agent + scope. Non-isolated scopes fold onto the
 * bare agent id; isolated scopes get a distinct key per scope (the NUL
 * separator cannot collide with an agent id or a DSH session id).
 *
 * Takes the DEFINITION, never a bare id: the isolation decision reads its
 * `command`, so a key derived from an id alone would silently disagree with the
 * key creation used (`codebuddy-cn` under the `codebuddy` binary isolates; the
 * bare id does not name that program).
 */
export function bridgeKey(
  def: Pick<AcpAgentDef, 'id' | 'command' | 'allowChatDelegate'>,
  scope: BridgeScope,
  options?: { advisorTool?: boolean },
): string {
  const agentId = def.id
  // Keep key and `effectiveScope` (`shouldIsolateScope`) derived from ONE call.
  if (!shouldIsolateScope(def, scope, options)) return agentId
  switch (scope.kind) {
    case 'agent': return `${agentId}\u0000agent`
    case 'chat': return `${agentId}\u0000chat:${scope.dshSessionId}`
    case 'child': return `${agentId}\u0000child:${scope.dshSessionId}`
    case 'ephemeral': return `${agentId}\u0000ephemeral:${scope.token}`
    case 'probe': return `${agentId}\u0000probe`
    case 'assistant': return `${agentId}\u0000assistant`
  }
}

/**
 * Drop the fixed `--port` CodeBuddy's ACP mode tries to bind: every per-session
 * child would race for `127.0.0.1:6156` (`EADDRINUSE`), and stdio needs no
 * listener at all. Both `--port <value>` and `--port=<value>` are removed; a
 * non-per-session agent keeps its arguments byte-for-byte (new array, same
 * entries — the caller's array is never mutated).
 */
export function perSessionLaunchArgs(args: readonly string[], ref: SingleSessionAgentRef | string): string[] {
  if (!isSingleSessionProtocolAgent(ref)) return [...args]
  const kept: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--port') {
      index += 1 // ...and the value that follows it
      continue
    }
    if (arg.startsWith('--port=')) continue
    kept.push(arg)
  }
  return kept
}

/**
 * The same for the environment: a per-session child must not inherit an agent
 * config that pins `SERVER__PORT` / `SERVER__HOST` (the EADDRINUSE above). The
 * lookup is case-insensitive because Windows env names are, so a `server__port`
 * written in lowercase is removed too. Non-per-session agents get the input
 * object back untouched; a per-session agent gets a new object and never
 * mutates the caller's.
 */
export function perSessionLaunchEnv(env: Record<string, string>, ref: SingleSessionAgentRef | string): Record<string, string> {
  if (!isSingleSessionProtocolAgent(ref)) return env
  const kept: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    const upper = key.toUpperCase()
    if (upper === 'SERVER__PORT' || upper === 'SERVER__HOST') continue
    kept[key] = value
  }
  return kept
}
