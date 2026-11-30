/**
 * Conditional global registration for `dsh_ntr__acp_tool_call`.
 *
 * `presets/acp/acp-guard.mjs` registers this reserved virtual tool inside the
 * `acp` (NTR) preset scope. When an opted-in (`nativeVisible`) ACP model is
 * selected in a non-NTR native-executor preset (such as `standard`), `acp-guard`
 * is not mounted in that session's scope, so `NativeToolExecutor` would record
 * `Error: unknown tool "dsh_ntr__acp_tool_call"` on every ACP tool card.
 *
 * On hosts supporting step-time `when` admission (`typeof tools.resolve ===
 * 'function'`, DSH 0.2.2+), registering the same definition globally with a
 * `when` predicate admits the virtual tool only on steps whose `modelSelection`
 * routes to `'acp'` (or whose preset is `'acp'`), keeping normal native model
 * request headers completely untouched.
 *
 * Legacy hosts without `tools.resolve` are skipped so an unconditional global
 * registration never leaks into non-ACP sessions.
 */
import { ACP_TOOL_CALL_NAME, sessionAgentPreset, sessionAgentPresetFromLog } from '../impl.ts'
import { routeBindingRegistry, type AcpRouteBindingRegistry } from './registries.ts'
import { ACP_PRESET_ID } from './state-paths.ts'

/** Must match `TOOL_OUTPUT_WAIT_MS` and the definition strings in `presets/acp/acp-guard.mjs`. */
const TOOL_OUTPUT_WAIT_MS = 30 * 60 * 1000
const ACP_VIRTUAL_TOOL_DESCRIPTION = 'dsh-ntr: display card of a tool the ACP agent already executed in its own process.'
const ACP_VIRTUAL_TOOL_PARAMETERS = { type: 'object', properties: {} } as const
const ACP_VIRTUAL_TOOL_FALLBACK_TEXT = 'This tool call ran inside the ACP agent process; its output lives in the ACP transcript view.'

/** Minimal Cordis context face needed by {@link AcpVirtualToolRegistration}. */
export interface VirtualToolRegistrationCtx {
  get?(name: string): unknown
  inject?(names: string[], callback: (injected: VirtualToolRegistrationCtx) => void): unknown
}

/** Step-time admission context passed by DSH `ToolsService.resolve`. */
export interface VirtualToolWhenContext {
  readonly agent?: unknown
  readonly modelSelection?: unknown
  readonly signal?: AbortSignal
}

interface VirtualToolsServiceLike {
  get(name: string, scope?: unknown): unknown
  register(
    definition: unknown,
    options?: { when?: (context: VirtualToolWhenContext) => boolean | Promise<boolean> },
  ): unknown
  resolve?: unknown
}

interface SessionPresetLogLike {
  readonly header?: { readonly agentPreset?: unknown }
  readonly events?: readonly unknown[]
  readonly seq?: number
  eventAt?(seq: number): unknown
  snapshotEvents?(): readonly unknown[]
}

function effectiveSessionPreset(session: SessionPresetLogLike | undefined): string | undefined {
  if (session === null || typeof session !== 'object') return undefined
  if (Array.isArray(session.events)) {
    return sessionAgentPreset(session)
  }
  if (typeof session.seq === 'number' && Number.isInteger(session.seq) && typeof session.eventAt === 'function') {
    for (let index = session.seq - 1; index >= 0; index -= 1) {
      const event = session.eventAt(index) as { type?: unknown; data?: { agentPreset?: unknown } } | undefined
      if (event?.type !== 'agent-preset/selected') continue
      const selected = event.data?.agentPreset
      return typeof selected === 'string' ? selected : undefined
    }
    const headerPreset = session.header?.agentPreset
    return typeof headerPreset === 'string' ? headerPreset : undefined
  }
  if (typeof session.snapshotEvents === 'function') {
    return sessionAgentPresetFromLog(session.header?.agentPreset, session.snapshotEvents())
  }
  const headerPreset = session.header?.agentPreset
  return typeof headerPreset === 'string' ? headerPreset : undefined
}

/**
 * Admit `dsh_ntr__acp_tool_call` only when the step routes to the `'acp'`
 * provider or runs inside the `'acp'` (NTR) preset. Non-ACP steps in standard
 * or minimal presets never see this tool in `toolSet` or `request/header`.
 */
export function admitsAcpVirtualTool(context: VirtualToolWhenContext): boolean {
  if (context === null || typeof context !== 'object') return false
  const selection = context.modelSelection as { provider?: unknown } | undefined
  if (selection !== null && typeof selection === 'object' && selection.provider === 'acp') {
    return true
  }
  const agent = context.agent as { session?: SessionPresetLogLike } | undefined
  return effectiveSessionPreset(agent?.session) === ACP_PRESET_ID
}

function toolOutputFor(registry: AcpRouteBindingRegistry, callId: string): string | undefined {
  if (callId === '') return undefined
  const text = registry.toolResults.get(callId)
  return typeof text === 'string' && text !== '' ? text : undefined
}

async function waitForToolOutputOrAbort(
  registry: AcpRouteBindingRegistry,
  callId: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (signal?.aborted) return undefined
  if (typeof registry.waitForToolOutput !== 'function') return undefined
  const waitPromise = registry.waitForToolOutput(callId, timeoutMs)
  if (signal === undefined) return waitPromise
  return await new Promise<string | undefined>(resolve => {
    let settled = false
    const finish = (value: string | undefined): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolve(value)
    }
    const onAbort = (): void => { finish(undefined) }
    signal.addEventListener('abort', onAbort, { once: true })
    waitPromise.then(
      text => { finish(text) },
      () => { finish(undefined) },
    )
  })
}

/**
 * Build the `dsh_ntr__acp_tool_call` tool definition.
 *
 * `name`, `description`, and `parameters` intentionally match
 * `virtualToolDefinition` in `presets/acp/acp-guard.mjs` byte-for-byte so
 * `acp-guard`'s schema-fingerprint check adopts it rather than failing closed.
 */
export function acpVirtualToolDefinition() {
  return {
    name: ACP_TOOL_CALL_NAME,
    description: ACP_VIRTUAL_TOOL_DESCRIPTION,
    parameters: {
      type: ACP_VIRTUAL_TOOL_PARAMETERS.type,
      properties: { ...ACP_VIRTUAL_TOOL_PARAMETERS.properties },
    },
    output: {
      schema: { type: 'object', properties: {} },
      render: (_arguments: unknown, value: { text?: unknown } | undefined) => [
        { type: 'text', text: String(value?.text ?? '') },
      ],
    },
    execute: async (_arguments: unknown, exec?: { callId?: unknown; signal?: AbortSignal }) => {
      const callId = typeof exec?.callId === 'string' ? exec.callId : ''
      const registry = routeBindingRegistry()
      const immediate = toolOutputFor(registry, callId)
      if (immediate !== undefined) return { text: immediate }
      const text = await waitForToolOutputOrAbort(registry, callId, TOOL_OUTPUT_WAIT_MS, exec?.signal)
      if (typeof text === 'string' && text !== '') return { text }
      return { text: toolOutputFor(registry, callId) ?? ACP_VIRTUAL_TOOL_FALLBACK_TEXT }
    },
  }
}

function stableData(value: unknown, seen: unknown[]): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (seen.includes(value)) throw new TypeError('cyclic definition data')
  seen.push(value)
  const record = value as Record<string, unknown>
  const out = Array.isArray(value)
    ? `[${value.map(item => stableData(item, seen)).join(',')}]`
    : `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableData(record[key], seen)}`).join(',')}}`
  seen.pop()
  return out
}

function matchesVirtualToolSchema(candidate: unknown): boolean {
  try {
    if (candidate === null || typeof candidate !== 'object') return false
    const record = candidate as { name?: unknown; description?: unknown; parameters?: unknown }
    return record.name === ACP_TOOL_CALL_NAME
      && record.description === ACP_VIRTUAL_TOOL_DESCRIPTION
      && stableData(record.parameters, []) === stableData(ACP_VIRTUAL_TOOL_PARAMETERS, [])
  } catch {
    return false
  }
}

export class AcpVirtualToolRegistration {
  private disposer?: () => void
  private registered = false
  private disposed = false
  private injectArmed = false
  private warnedCollision = false

  constructor(private readonly deps: {
    ctx: VirtualToolRegistrationCtx
    notify?: (text: string) => void
  }) {}

  /** Whether this registration currently holds an active global tool entry. */
  get isRegistered(): boolean { return this.registered }

  /** Register `dsh_ntr__acp_tool_call` globally when `tools.resolve` is available. */
  sync(): void {
    if (this.disposed || this.registered) return
    const tools = this.probeTools()
    if (tools === undefined) {
      this.armInject()
      return
    }
    // Older hosts without `tools.resolve` do not evaluate step-time `when`
    // predicates; skipping global registration avoids polluting native sessions.
    if (typeof tools.resolve !== 'function') return
    try {
      const existing = tools.get(ACP_TOOL_CALL_NAME)
      if (existing !== undefined) {
        if (!matchesVirtualToolSchema(existing) && !this.warnedCollision) {
          this.warnedCollision = true
          this.notify(`acp: reserved tool "${ACP_TOOL_CALL_NAME}" is occupied by another tool; skipping global registration`)
        }
        return
      }
      const outcome = tools.register(acpVirtualToolDefinition(), { when: admitsAcpVirtualTool })
      this.registered = true
      this.disposer = typeof outcome === 'function' ? outcome as () => void : undefined
    } catch (error) {
      this.notify(`acp: virtual tool registration failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Unregister the global virtual tool on plugin teardown / HMR. */
  dispose(): void {
    this.disposed = true
    this.registered = false
    const dispose = this.disposer
    this.disposer = undefined
    try { dispose?.() } catch { /* idempotent teardown */ }
  }

  private probeTools(): VirtualToolsServiceLike | undefined {
    let raw: unknown
    try { raw = typeof this.deps.ctx.get === 'function' ? this.deps.ctx.get('tools') : undefined } catch { return undefined }
    if (raw === null || typeof raw !== 'object') return undefined
    const tools = raw as Partial<VirtualToolsServiceLike>
    if (typeof tools.get !== 'function' || typeof tools.register !== 'function') return undefined
    return tools as VirtualToolsServiceLike
  }

  private armInject(): void {
    if (this.injectArmed) return
    const inject = this.deps.ctx.inject
    if (typeof inject !== 'function') return
    this.injectArmed = true
    try {
      inject.call(this.deps.ctx, ['tools'], () => { this.sync() })
    } catch {
      this.injectArmed = false
    }
  }

  private notify(text: string): void {
    try { this.deps.notify?.(text) } catch { /* broken sink must not break sync */ }
  }
}
