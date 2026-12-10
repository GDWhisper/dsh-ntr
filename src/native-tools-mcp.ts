/**
 * `dsh-ntr/native-tools-mcp` — exposes a DSH agent preset's allowlisted native
 * tools over a loopback MCP server, for processes that cannot reach the host
 * tool registry (the first consumer is an ACP agent child reached by dsh-ntr's
 * `NTR 创造模式` preset).
 *
 * WHY THIS IS A ROW OF ITS OWN (and not code inside the ACP bridge): the
 * capability is generic — "take preset X's tools, serve them as MCP, bound to
 * one DSH conversation" — while the ACP bridge's job is "drive an external
 * agent". Keeping them apart gives the exposure layer its own lifecycle,
 * configuration surface (a Loader row the Plugins panel can switch off) and a
 * one-way dependency: dsh-ntr asks `ctx.get('nativeToolsMcp')` for grants, this
 * row never learns what ACP is. With the row absent or disabled, dsh-ntr loads
 * unchanged and injects nothing.
 *
 * The presets it can serve are the entries of `NATIVE_TOOL_PRESETS`
 * (`src/native-tools-mcp/contract.ts`); which preset a particular DSH
 * conversation receives is the consumer's policy (dsh-ntr maps its
 * `acp-cordis` preset to `cordis` in `src/protocol/ui.ts`).
 */
export {
  NATIVE_TOOL_PRESETS,
  type NativeToolsMcpGrant,
  type NativeToolsMcpGrantRequest,
  type NativeToolsMcpService,
} from './native-tools-mcp/contract.ts'
export {
  NativeToolsMcpRuntime,
  NATIVE_TOOLS_MCP_SERVICE,
  createNativeToolsMcpRuntime,
  type NativeToolsMcpRuntimeDeps,
} from './native-tools-mcp/runtime.ts'
export { callPresetMcpTool, listPresetMcpTools, resolvePresetTools, withPresetToolsScope } from './native-tools-mcp/exposure.ts'
export { apply, name } from './native-tools-mcp/plugin.ts'
