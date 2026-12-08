/**
 * The `dsh-ntr/native-tools-mcp` Loader row.
 *
 * One row, one service: it starts a loopback MCP listener on the first grant
 * (never at `apply` time), provides the `nativeToolsMcp` Cordis service, and
 * tears the listener down with its own fiber. A profile that disables this row
 * keeps dsh-ntr working unchanged — `NTR 创造模式` then behaves exactly like
 * `NTR 模式` (no injected native-tool MCP server), because dsh-ntr treats the
 * service as absent rather than required.
 *
 * The row declares NO `inject`: every host service it needs (`agentPresets`,
 * `tools`, `agents`) is probed structurally per request, so a host that lacks
 * one answers "no tools" instead of failing the boot.
 */
import type { Context } from '@deepseek-ai/cordis'

import { PLUGIN_VERSION } from '../bridge/identity.ts'
import { createNativeToolsMcpRuntime, NATIVE_TOOLS_MCP_SERVICE } from './runtime.ts'

export const name = 'dsh-ntr-native-tools-mcp'

export function apply(ctx: Context): void {
  const runtime = createNativeToolsMcpRuntime({
    getCtxService: key => { try { return typeof ctx.get === 'function' ? ctx.get(key as never) : undefined } catch { return undefined } },
    serverVersion: PLUGIN_VERSION || '0.0.0',
  })
  // A host half without `ctx.provide` (older Cordis or a structural test
  // double) keeps loading; dsh-ntr then simply never sees the service.
  if (typeof ctx.provide === 'function') ctx.provide(NATIVE_TOOLS_MCP_SERVICE, runtime.getService())
  ctx.effect(() => () => runtime.dispose(), 'dsh-ntr: native-tools MCP server')
}
