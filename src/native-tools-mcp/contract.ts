/**
 * Shared contract of the `dsh-ntr/native-tools-mcp` plugin row.
 *
 * The row owns exactly one capability: take a DSH agent preset's own tool
 * catalog (`ctx.agentPresets.acquireScope` + `ctx.tools`) and serve an
 * allowlisted slice of it over a loopback MCP server, so a process that cannot
 * reach the host tool registry — an ACP agent child is the first consumer —
 * can call those tools under a per-conversation bearer token.
 *
 * What this contract deliberately does NOT know: ACP, chat sessions, or which
 * preset a caller's conversation runs. `grant()` is the caller's assertion
 * that this DSH conversation may see these presets; the caller (dsh-ntr, for
 * `NTR 创造模式`) owns that policy, this row owns the server, the credentials
 * and the tool exposure.
 */
import type { NativeToolsPresetId } from '../protocol.ts'

/**
 * The DSH preset id → allowlisted native tool names, in declaration order.
 *
 * Adding a preset is one entry here plus its id in `NATIVE_TOOLS_PRESET_IDS`
 * (`src/protocol/ui.ts`): nothing in the server or the authorization path is
 * preset-specific. `cordis` is DSH's Creation/Creator Mode preset — the
 * inspect/plugin tools below are exactly the ones that mode advertises.
 */
export const NATIVE_TOOL_PRESETS: Record<NativeToolsPresetId, readonly string[]> = {
  cordis: ['cordis_inspect_list', 'cordis_inspect_query', 'plugin_manager', 'plugin_market'],
}

/** One conversation asking for one preset's tools until it is revoked or rotated. */
export interface NativeToolsMcpGrantRequest {
  readonly dshSessionId: string
  readonly presetIds: readonly NativeToolsPresetId[]
}

/**
 * One granted MCP endpoint. The same credential serves every granted preset —
 * each preset gets its own route (`/mcp/<presetId>`) and its own server name,
 * because an MCP client keys its tool namespace on the name.
 */
export interface NativeToolsMcpGrant {
  readonly serverName: string
  readonly url: string
  readonly token: string
}

/**
 * The `nativeToolsMcp` Cordis service this row provides.
 *
 * `grant` is idempotent per conversation: a second call immediately revokes the
 * previous token (a resume must never leave two live credentials bound to one
 * conversation). `revoke` is the caller's lifecycle hook (session closed /
 * released / torn down); `revokeAll` exists for shutdown paths and tests.
 */
export interface NativeToolsMcpService {
  grant(request: NativeToolsMcpGrantRequest): Promise<readonly NativeToolsMcpGrant[]>
  revoke(dshSessionId: string): void
  revokeAll(): void
  /** Live credential count — diagnostics and tests only, never a policy input. */
  readonly activeCount: number
}
