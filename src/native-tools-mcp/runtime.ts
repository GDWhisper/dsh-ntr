/**
 * The `native-tools-mcp` runtime: one loopback Streamable-HTTP MCP server whose
 * routes are the granted DSH presets, plus the in-memory credentials that bind
 * a route to one DSH conversation.
 *
 * WHY A SEPARATE SERVER: the row must work with or without dsh-ntr's own
 * chat-interop bridge (`dsh-acp-subagents`), and it must be able to start and
 * stop with its own Loader row. It therefore owns its listener. The MCP HTTP
 * framing itself is the package's generic transport
 * (`src/bridge/interop-mcp-http.ts` — no ACP logic in it), not a copy.
 *
 * AUTHENTICATION MODEL: a grant mints ONE 32-byte token per conversation and
 * binds it to that DSH session id plus the granted preset ids; only its
 * SHA-256 lives in memory (raw tokens are never stored, logged or echoed). On
 * EVERY request the route re-checks that the identified conversation still has
 * a live, non-disposed host `Agent` and is not a delegated subagent — a token
 * that outlives its conversation stops working immediately, and a released
 * session's next resume gets a fresh token.
 */
import { createHash, randomBytes } from 'node:crypto'

import { InteropMcpHttpServer, type InteropMcpHttpHandler, type InteropMcpToolResult } from '../bridge/interop-mcp-http.ts'
import { NATIVE_TOOLS_PRESET_IDS, isNativeToolsPresetId, nativeToolsMcpServerName, type NativeToolsPresetId } from '../protocol.ts'
import { callPresetMcpTool, listPresetMcpTools, toolError } from './exposure.ts'
import type { NativeToolsMcpGrant, NativeToolsMcpGrantRequest, NativeToolsMcpService } from './contract.ts'

interface NativeToolsBinding {
  readonly tokenHash: string
  readonly dshSessionId: string
  readonly presetIds: readonly NativeToolsPresetId[]
}

/** Structural view of the live host `Agent` this row authorizes on every request. */
interface CallerAgentLike {
  readonly id: string
  readonly disposed?: boolean
  readonly session?: {
    readonly header?: {
      readonly origin?: unknown
    }
  }
}

export interface NativeToolsMcpRuntimeDeps {
  /** Resolve one host service WITHOUT declaring an injection (absent = no tools). */
  getCtxService(name: string): unknown
  /** Version advertised in every route's `serverInfo`. */
  serverVersion?: string
}

function sha256Hex(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex')
}

export class NativeToolsMcpRuntime {
  private readonly server = new InteropMcpHttpServer()
  private readonly byHash = new Map<string, NativeToolsBinding>()
  private readonly hashBySession = new Map<string, string>()
  private readonly service: NativeToolsMcpService
  private starting?: Promise<string | undefined>
  private disposed = false

  constructor(private readonly deps: NativeToolsMcpRuntimeDeps) {
    for (const presetId of NATIVE_TOOLS_PRESET_IDS) {
      this.server.registerRoute(`/mcp/${presetId}`, this.handlerFor(presetId))
    }
    const runtime = this
    this.service = {
      grant: request => runtime.grant(request),
      revoke: dshSessionId => { runtime.revoke(dshSessionId) },
      revokeAll: () => { runtime.revokeAll() },
      get activeCount() { return runtime.activeCount },
    }
  }

  /** The Cordis service object (one stable facade per runtime). */
  getService(): NativeToolsMcpService {
    return this.service
  }

  get activeCount(): number {
    return this.byHash.size
  }

  /**
   * Grant (or rotate) one conversation's credentials for `presetIds`.
   *
   * Returns `[]` — never throws — when the host cannot serve this preset
   * (unknown id, no tool registry, listener refused to start): the caller then
   * simply injects no native-tool MCP server, exactly as a profile without this
   * row would. Starting the listener happens HERE, on the first grant, never in
   * `apply(ctx)`.
   */
  async grant(request: NativeToolsMcpGrantRequest): Promise<readonly NativeToolsMcpGrant[]> {
    const presetIds = [...new Set(request.presetIds.filter(isNativeToolsPresetId))]
    if (presetIds.length === 0) return []
    const baseUrl = await this.ensureBaseUrl()
    if (baseUrl === undefined || this.disposed) return []
    this.revoke(request.dshSessionId)
    const token = randomBytes(32).toString('hex')
    const tokenHash = sha256Hex(token)
    this.byHash.set(tokenHash, { tokenHash, dshSessionId: request.dshSessionId, presetIds })
    this.hashBySession.set(request.dshSessionId, tokenHash)
    return presetIds.map(presetId => ({
      serverName: nativeToolsMcpServerName(presetId),
      url: `${baseUrl}/mcp/${presetId}`,
      token,
    }))
  }

  /** Drop one conversation's credential (session closed / released / torn down). */
  revoke(dshSessionId: string): void {
    const tokenHash = this.hashBySession.get(dshSessionId)
    if (tokenHash === undefined) return
    this.hashBySession.delete(dshSessionId)
    this.byHash.delete(tokenHash)
  }

  revokeAll(): void {
    this.byHash.clear()
    this.hashBySession.clear()
  }

  /** Stop the listener and invalidate every credential. Later calls fail closed. */
  async dispose(): Promise<void> {
    this.disposed = true
    this.revokeAll()
    await this.server.stop().catch(() => { /* teardown never throws */ })
  }

  private async ensureBaseUrl(): Promise<string | undefined> {
    if (this.disposed) return undefined
    const port = this.server.port
    if (port !== undefined) return `http://127.0.0.1:${String(port)}`
    this.starting ??= this.server.ensureStarted()
      .then(() => (this.server.port === undefined ? undefined : `http://127.0.0.1:${String(this.server.port)}`))
      .catch(() => undefined)
      .finally(() => { this.starting = undefined })
    return this.starting
  }

  private bindingFor(rawToken: string | undefined, presetId: NativeToolsPresetId): NativeToolsBinding | undefined {
    if (typeof rawToken !== 'string' || rawToken === '') return undefined
    const binding = this.byHash.get(sha256Hex(rawToken))
    return binding !== undefined && binding.presetIds.includes(presetId) ? binding : undefined
  }

  /**
   * The live host Agent a binding belongs to, or `undefined` when the caller
   * must be refused. Reads the session header's `origin` (the host's own
   * subagent marker) — delegated children never inherit preset tools.
   */
  private callerOf(binding: NativeToolsBinding): CallerAgentLike | undefined {
    const agents = this.deps.getCtxService('agents') as { get?(id: string): unknown } | undefined
    const caller = (typeof agents?.get === 'function' ? agents.get(binding.dshSessionId) : undefined) as CallerAgentLike | undefined
    if (caller === undefined || caller.disposed === true) return undefined
    if (caller.session?.header?.origin === 'subagent') return undefined
    return caller
  }

  private handlerFor(presetId: NativeToolsPresetId): InteropMcpHttpHandler {
    return {
      serverInfo: { name: nativeToolsMcpServerName(presetId), version: this.deps.serverVersion ?? '0.0.0' },
      authenticateToken: token => this.bindingFor(token, presetId) !== undefined,
      listTools: token => {
        const binding = this.bindingFor(token, presetId)
        if (binding === undefined || this.callerOf(binding) === undefined) return []
        return listPresetMcpTools(this.deps.getCtxService, presetId)
      },
      callTool: async (token, params, signal): Promise<InteropMcpToolResult> => {
        const binding = this.bindingFor(token, presetId)
        const caller = binding === undefined ? undefined : this.callerOf(binding)
        if (caller === undefined) return toolError('native-tools-mcp: caller chat session is unavailable')
        return callPresetMcpTool(this.deps.getCtxService, caller, presetId, params, signal)
      },
    }
  }
}

export function createNativeToolsMcpRuntime(deps: NativeToolsMcpRuntimeDeps): NativeToolsMcpRuntime {
  return new NativeToolsMcpRuntime(deps)
}

/** The service name this row provides (`ctx.provide('nativeToolsMcp', …)`). */
export const NATIVE_TOOLS_MCP_SERVICE = 'nativeToolsMcp'
