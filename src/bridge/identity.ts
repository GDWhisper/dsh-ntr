import { readFileSync } from 'node:fs'
import type { AcpAgentDef, NativeToolsPresetId } from '../protocol.ts'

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
 * A1: agents whose ACP host keeps exactly ONE `currentSession` per stdio
 * connection. CodeBuddy is the only one today — `session/new` / `session/load`
 * replace its connection-wide session and stop the previous one, so every DSH
 * conversation needs its own child process. Every other agent multiplexes any
 * number of sessions over one process and stays on the agent-wide bridge.
 */
export const PER_SESSION_AGENT_IDS: ReadonlySet<string> = new Set(['codebuddy'])

/** True when this agent's ACP binary supports only one session per stdio process (A1). */
export function isSingleSessionProtocolAgent(agentId: string): boolean {
  return PER_SESSION_AGENT_IDS.has(agentId)
}

/** Backwards-compatible alias for {@link isSingleSessionProtocolAgent}. */
export function isPerSessionAgent(agentId: string): boolean {
  return isSingleSessionProtocolAgent(agentId)
}

/** Which process one `AgentBridge` serves. */
export type BridgeScope =
  /** Shared agent-wide slot (non-isolated default). */
  | { kind: 'agent' }
  /** One DSH root chat conversation (with optional creator-preset MCP tools). */
  | { kind: 'chat'; dshSessionId: string; nativeTools?: readonly NativeToolsPresetId[] }
  /** One delegated `acp-local` subagent child conversation (always isolated). */
  | { kind: 'child'; dshSessionId: string }
  /** A `/acp` RPC session (its own token) or the anonymous turn bucket. */
  | { kind: 'ephemeral'; token: string }
  /** The throwaway child a model / config probe opens. */
  | { kind: 'probe' }

/**
 * Whether `agent + scope` must run in its own isolated child process instead of
 * folding onto the shared `agentId` slot.
 */
export function shouldIsolateScope(
  def: Pick<AcpAgentDef, 'id' | 'allowChatDelegate'>,
  scope: BridgeScope,
): boolean {
  if (isSingleSessionProtocolAgent(def.id)) return true
  if (scope.kind === 'child') return true
  if (def.allowChatDelegate === true && (scope.kind === 'chat' || scope.kind === 'probe')) return true
  if (scope.kind === 'chat' && (scope.nativeTools?.length ?? 0) > 0) return true
  return false
}

/**
 * The `bridges` key for one agent + scope. Non-isolated scopes fold onto the
 * bare agent id; isolated scopes get a distinct key per scope (the NUL
 * separator cannot collide with an agent id or a DSH session id).
 *
 * Note: passing a bare string id instead of a definition only recognizes
 * {@link isSingleSessionProtocolAgent}, `{ kind: 'child' }`, and `chat` scopes
 * carrying `nativeTools`; callers for agents with `allowChatDelegate` pass `def`.
 */
export function bridgeKey(
  defOrAgentId: string | Pick<AcpAgentDef, 'id' | 'allowChatDelegate'>,
  scope: BridgeScope,
): string {
  const agentId = typeof defOrAgentId === 'string' ? defOrAgentId : defOrAgentId.id
  const isolated = typeof defOrAgentId === 'string'
    ? isSingleSessionProtocolAgent(agentId) || scope.kind === 'child' || (scope.kind === 'chat' && (scope.nativeTools?.length ?? 0) > 0)
    : shouldIsolateScope(defOrAgentId, scope)
  if (!isolated) return agentId
  switch (scope.kind) {
    case 'agent': return `${agentId}\u0000agent`
    case 'chat': return `${agentId}\u0000chat:${scope.dshSessionId}`
    case 'child': return `${agentId}\u0000child:${scope.dshSessionId}`
    case 'ephemeral': return `${agentId}\u0000ephemeral:${scope.token}`
    case 'probe': return `${agentId}\u0000probe`
  }
}

/**
 * Drop the fixed `--port` CodeBuddy's ACP mode tries to bind: every per-session
 * child would race for `127.0.0.1:6156` (`EADDRINUSE`), and stdio needs no
 * listener at all. Both `--port <value>` and `--port=<value>` are removed; a
 * non-per-session agent keeps its arguments byte-for-byte (new array, same
 * entries — the caller's array is never mutated).
 */
export function perSessionLaunchArgs(args: readonly string[], agentId: string): string[] {
  if (!isSingleSessionProtocolAgent(agentId)) return [...args]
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
export function perSessionLaunchEnv(env: Record<string, string>, agentId: string): Record<string, string> {
  if (!isSingleSessionProtocolAgent(agentId)) return env
  const kept: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    const upper = key.toUpperCase()
    if (upper === 'SERVER__PORT' || upper === 'SERVER__HOST') continue
    kept[key] = value
  }
  return kept
}
