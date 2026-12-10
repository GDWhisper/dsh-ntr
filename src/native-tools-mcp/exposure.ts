/**
 * Preset-tool exposure: list and execute one DSH preset's allowlisted native
 * tools against the live host tool registry.
 *
 * The scope rule is the whole security model of this half: the host's
 * `agentPresets.acquireScope(presetId)` yields a lease whose `key` limits
 * `ctx.tools.definitions` / `ctx.tools.executable` to that preset's tools, and
 * the lease is disposed deterministically per request. Nothing here is cached
 * across requests, and no scope is ever acquired at plugin `apply` time — a
 * boot must not build every preset's tool graph, and an unavailable preset
 * registry must read as "no tools", not as a boot failure.
 */
import { randomUUID } from 'node:crypto'

import type { NativeToolsPresetId } from '../protocol.ts'
import type { InteropMcpToolResult } from '../bridge/interop-mcp-http.ts'
import { NATIVE_TOOL_PRESETS } from './contract.ts'

interface PresetLease {
  readonly key: unknown
  dispose?: () => Promise<void> | void
  [Symbol.asyncDispose]?: () => Promise<void> | void
}

interface DshToolDef {
  readonly name: string
  readonly description?: string
  readonly parameters?: unknown
  readonly inputSchema?: unknown
}

interface DshExecutableTool {
  readonly validate?: (args: unknown) => readonly string[]
  readonly output?: { readonly render?: (args: unknown, value: unknown) => readonly { readonly text?: unknown }[] }
  readonly execute: (
    args: Record<string, unknown>,
    context: {
      readonly agent: unknown
      readonly token: string
      readonly callId: string
      readonly rootCallId: string
      readonly name: string
      readonly arguments: Record<string, unknown>
      readonly signal?: AbortSignal
      deferContext(): void
      concludeTurn(): void
    },
  ) => Promise<unknown>
}

/** Structural view of the host `ctx.tools` service (never imported: host-owned). */
interface DshToolsService {
  definitions(scopeKey?: unknown): readonly DshToolDef[]
  executable(name: string, scopeKey?: unknown): DshExecutableTool | undefined
}

function readHostServices(getService: (name: string) => unknown): {
  agentPresets?: { acquireScope(id: string): Promise<PresetLease> }
  tools?: DshToolsService
} {
  const p = getService('agentPresets') as { acquireScope?: unknown } | undefined
  const t = getService('tools') as { definitions?: unknown; executable?: unknown } | undefined
  return {
    agentPresets: typeof p?.acquireScope === 'function' ? (p as { acquireScope(id: string): Promise<PresetLease> }) : undefined,
    tools: typeof t?.definitions === 'function' && typeof t?.executable === 'function' ? (t as DshToolsService) : undefined,
  }
}

/** One `isError` text result — the only error shape either half of this row returns. */
export function toolError(text: string): InteropMcpToolResult {
  return { isError: true, content: [{ type: 'text', text }] }
}

/** Acquire a temporary scope lease for `presetId`, run `fn`, and deterministically dispose it. */
export async function withPresetToolsScope<T>(
  getService: (name: string) => unknown,
  presetId: NativeToolsPresetId,
  fn: (tools: DshToolsService, scopeKey: unknown) => Promise<T> | T,
): Promise<{ readonly available: true; readonly value: T } | { readonly available: false; readonly error?: unknown }> {
  const { agentPresets, tools } = readHostServices(getService)
  if (agentPresets === undefined || tools === undefined) return { available: false }
  let lease: PresetLease
  try { lease = await agentPresets.acquireScope(presetId) } catch (error) { return { available: false, error } }
  try {
    return { available: true, value: await fn(tools, lease.key) }
  } finally {
    const dispose = lease[Symbol.asyncDispose] ?? lease.dispose
    if (typeof dispose === 'function') await dispose.call(lease)
  }
}

/** Filter DSH tool definitions down to `presetId`'s allowlist in declaration order. */
export function resolvePresetTools(
  tools: Pick<DshToolsService, 'definitions'>,
  scopeKey: unknown,
  presetId: NativeToolsPresetId,
): DshToolDef[] {
  const byName = new Map<string, DshToolDef>()
  for (const def of tools.definitions(scopeKey)) {
    if (typeof def?.name === 'string' && !byName.has(def.name)) byName.set(def.name, def)
  }
  return NATIVE_TOOL_PRESETS[presetId].map(name => byName.get(name)).filter((d): d is DshToolDef => d !== undefined)
}

function toMcpToolSchema(def: DshToolDef): Record<string, unknown> {
  const raw = def.parameters ?? def.inputSchema
  const inputSchema = typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? { ...(raw as Record<string, unknown>), ...((raw as Record<string, unknown>).type === undefined ? { type: 'object' } : {}) }
    : { type: 'object', properties: {} }
  const description = typeof def.description === 'string' && def.description.trim() !== '' ? def.description : def.name
  return { name: def.name, description, inputSchema }
}

export async function listPresetMcpTools(
  getService: (name: string) => unknown,
  presetId: NativeToolsPresetId,
): Promise<Array<Record<string, unknown>>> {
  const outcome = await withPresetToolsScope(getService, presetId, (tools, scopeKey) =>
    resolvePresetTools(tools, scopeKey, presetId).map(toMcpToolSchema),
  )
  return outcome.available ? outcome.value : []
}

function renderToolContent(executable: DshExecutableTool, args: Record<string, unknown>, raw: unknown): Array<{ type: 'text'; text: string }> {
  try {
    const rendered = executable.output?.render?.(args, raw)
    if (Array.isArray(rendered)) {
      const blocks = rendered
        .filter((b): b is { text: string } => typeof b === 'object' && b !== null && typeof b.text === 'string')
        .map(b => ({ type: 'text' as const, text: b.text }))
      if (blocks.length > 0) return blocks
    }
  } catch { /* fall back to serialized output */ }
  const rec = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as { render?: unknown; payload?: unknown }) : undefined
  const text = typeof raw === 'string'
    ? raw
    : typeof rec?.render === 'string' && rec.render !== ''
      ? rec.render
      : rec?.payload !== undefined
        ? (typeof rec.payload === 'string' ? rec.payload : JSON.stringify(rec.payload, null, 2))
        : JSON.stringify(raw ?? null, null, 2)
  return [{ type: 'text', text }]
}

/**
 * Execute ONE allowlisted tool of `presetId` for `callerAgent`.
 *
 * The caller identity is the live host `Agent` the grant was bound to, so the
 * tool's own `ctx.agent` is that conversation, not this plugin's host context.
 * Validation failures and unavailable tools are returned as `isError` results
 * (the MCP client decides how loudly to surface them), never thrown.
 */
export async function callPresetMcpTool(
  getService: (name: string) => unknown,
  callerAgent: unknown,
  presetId: NativeToolsPresetId,
  params: { readonly name: string; readonly arguments: Record<string, unknown> },
  signal?: AbortSignal,
): Promise<InteropMcpToolResult> {
  if (!NATIVE_TOOL_PRESETS[presetId].includes(params.name)) {
    return toolError(`Tool "${params.name}" is not exposed by DSH preset "${presetId}".`)
  }
  try {
    const outcome = await withPresetToolsScope<InteropMcpToolResult>(getService, presetId, async (tools, scopeKey) => {
      const executable = tools.executable(params.name, scopeKey)
      if (executable === undefined) return toolError(`Tool "${params.name}" is unavailable in DSH preset "${presetId}".`)
      const validationErrors = executable.validate?.(params.arguments)
      if (Array.isArray(validationErrors) && validationErrors.length > 0) {
        return toolError(`Invalid arguments for "${params.name}": ${validationErrors.join('; ')}`)
      }
      const callId = randomUUID()
      const output = await executable.execute(params.arguments, {
        agent: callerAgent,
        token: randomUUID(),
        callId,
        rootCallId: callId,
        name: params.name,
        arguments: params.arguments,
        signal: signal ?? new AbortController().signal,
        deferContext() {},
        concludeTurn() {},
      })
      return { content: renderToolContent(executable, params.arguments, output) }
    })
    if (!outcome.available) {
      const detail = outcome.error instanceof Error ? outcome.error.message : outcome.error === undefined ? '' : String(outcome.error)
      return toolError(`DSH preset "${presetId}" tools are unavailable${detail ? `: ${detail}` : ''}.`)
    }
    return outcome.value
  } catch (error) {
    return toolError(error instanceof Error ? error.message : String(error))
  }
}
