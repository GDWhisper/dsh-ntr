/**
 * Out-of-band single-shot text runners for assistant memory extraction.
 *
 * - Native runner: calls `ctx.get('llm').stream()` with zero tools and optional
 *   reasoning effort.
 * - ACP runner: opens a temporary `{ hidden: true }` session WITHOUT
 *   `assistantScope`, applies `READ_ONLY_SESSION_POLICY` immediately, filters
 *   strictly to `agent_message_chunk` -> `chunkTextOf(content)`, guards against
 *   early settlement/abort before `prompt()` resolves, and keeps the session
 *   hidden if `closeSession()` fails.
 */
import type { AcpDelegatePolicy, AcpEvent, AcpStartSessionOpts } from '../protocol.ts'
import type { AssistantMemoryModelRef } from '../protocol/assistant-memory.ts'
import { isChildSessionUpdate, parseCatalogOptions, type DelegateLiveOptions } from '../impl.ts'
import type { AssistantLlmLike } from './assistant-native.ts'
import { chunkTextOf } from './turn-facts.ts'

export const EXTRACTION_READ_ONLY_POLICY: AcpDelegatePolicy = Object.freeze({
  mode: 'auto',
  windowMs: 0,
  preferOnce: true,
  allowReadOnlyOnly: true,
})

const EXTRACTION_TIMEOUT_MS = 60_000

export interface ExtractionAcpPort {
  startSession(agentId: string, cwd: string, opts?: AcpStartSessionOpts): Promise<{ sessionId: string; cwd: string }>
  setPermissionPolicy?(sessionId: string, policy: AcpDelegatePolicy): void
  sessionOptions(sessionId: string): DelegateLiveOptions | undefined
  setConfigOption(sessionId: string, configId: string, value: string): Promise<void>
  prompt(sessionId: string, prompt: string): Promise<{ turnId: string }>
  cancel(sessionId: string): Promise<void>
  closeSession(sessionId: string): Promise<void>
  subscribe(sink: (event: AcpEvent) => void): () => void
}

export async function runNativeExtractionText(
  getLlm: () => AssistantLlmLike | undefined,
  input: {
    model: AssistantMemoryModelRef
    effort?: string
    system: string
    prompt: string
    signal: AbortSignal
  },
): Promise<string> {
  const llm = getLlm()
  if (llm === undefined || typeof llm.stream !== 'function') {
    throw new Error('Host LLM runtime is not available for memory extraction')
  }
  let text = ''
  const stream = llm.stream({
    provider: input.model.provider,
    model: input.model.model,
    system: input.system,
    messages: [{ role: 'user', content: [{ type: 'text', text: input.prompt }] }],
    ...(input.effort === undefined ? {} : { reasoningEffort: input.effort }),
    signal: input.signal,
    purpose: 'assistant',
  })
  for await (const chunk of stream) {
    if (input.signal.aborted) throw new Error('Memory extraction cancelled')
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
      text += chunk.text
    } else if (chunk.type === 'block-end' && chunk.block?.type === 'text' && typeof chunk.block.text === 'string' && text === '') {
      text = chunk.block.text
    } else if (chunk.type === 'finish' && chunk.reason?.kind === 'error') {
      throw new Error(chunk.reason.failure?.message ?? 'Memory extraction model error')
    }
  }
  return text
}

/** Extract visible assistant text from one ACP `session/update` payload (ignoring thoughts/tools/meta). */
export function extractAgentMessageChunkText(update: unknown): string | undefined {
  if (update === null || typeof update !== 'object') return undefined
  const row = update as { sessionUpdate?: unknown; content?: unknown }
  if (row.sessionUpdate !== 'agent_message_chunk') return undefined
  const text = chunkTextOf(row.content)
  return text === '' ? undefined : text
}

export async function runAcpExtractionText(
  port: ExtractionAcpPort,
  cwd: string,
  hiddenIds: Set<string>,
  input: {
    agentId: string
    model?: string
    effort?: string
    prompt: string
    signal: AbortSignal
    timeoutMs?: number
    onWarning?: (message: string) => void
  },
): Promise<string> {
  if (input.signal.aborted) throw new Error('Memory extraction cancelled')
  // Intentionally omit `assistantScope: true` so the extraction session never receives dsh-assistant MCP tools.
  const started = await port.startSession(input.agentId, cwd, { hidden: true })
  const sessionId = started.sessionId
  hiddenIds.add(sessionId)
  port.setPermissionPolicy?.(sessionId, EXTRACTION_READ_ONLY_POLICY)

  let unsub: (() => void) | undefined
  let onAbort: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let closeSucceeded = false
  try {
    if (input.model !== undefined || input.effort !== undefined) {
      const live = port.sessionOptions(sessionId)
      const parsed = parseCatalogOptions(live?.configOptions)
      if (input.model !== undefined && parsed.model !== undefined) {
        const hasModel = parsed.model.choices.length === 0 || parsed.model.choices.some(m => m.value === input.model)
        if (hasModel && parsed.model.currentValue !== input.model) {
          await port.setConfigOption(sessionId, parsed.model.configId, input.model)
        }
      }
      if (input.effort !== undefined && parsed.thought !== undefined) {
        const hasEffort = parsed.thought.choices.length === 0 || parsed.thought.choices.some(e => e.value === input.effort)
        if (hasEffort && parsed.thought.currentValue !== input.effort) {
          await port.setConfigOption(sessionId, parsed.thought.configId, input.effort)
        }
      }
    }
    if (input.signal.aborted) throw new Error('Memory extraction cancelled')

    let collected = ''
    let settled = false
    let settleResolve!: () => void
    let settleReject!: (err: Error) => void
    const done = new Promise<void>((resolve, reject) => {
      settleResolve = resolve
      settleReject = reject
    })
    // Prevent unhandledRejection if `turn/end` or `session/closed` arrives while `prompt()` is still pending.
    done.catch(() => {})

    const finishErr = (err: Error): void => {
      if (settled) return
      settled = true
      settleReject(err)
    }

    unsub = port.subscribe(event => {
      if (settled) return
      if (event.type === 'session/update' && event.sessionId === sessionId) {
        if (isChildSessionUpdate(event.update)) return
        const chunk = extractAgentMessageChunkText(event.update)
        if (chunk !== undefined) collected += chunk
        return
      }
      if (event.type === 'turn/end' && event.sessionId === sessionId) {
        if (event.error !== undefined && event.error !== '') finishErr(new Error(event.error))
        else if (event.stopReason === 'cancelled') finishErr(new Error('Memory extraction cancelled'))
        else {
          settled = true
          settleResolve()
        }
        return
      }
      if ((event.type === 'session/released' || event.type === 'session/closed') && event.sessionId === sessionId) {
        finishErr(new Error('Memory extraction session ended prematurely'))
      }
    })

    onAbort = () => {
      void port.cancel(sessionId).catch(() => {})
      finishErr(new Error('Memory extraction cancelled'))
    }
    input.signal.addEventListener('abort', onAbort, { once: true })

    timer = setTimeout(() => {
      void port.cancel(sessionId).catch(() => {})
      finishErr(new Error('Memory extraction timed out'))
    }, input.timeoutMs ?? EXTRACTION_TIMEOUT_MS)

    await port.prompt(sessionId, input.prompt)
    await done
    return collected
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (onAbort !== undefined) input.signal.removeEventListener('abort', onAbort)
    unsub?.()
    try {
      await port.closeSession(sessionId)
      closeSucceeded = true
    } catch (err) {
      input.onWarning?.(`dsh-ntr assistant-memory-extractor: failed to close temp session ${sessionId}: ${err instanceof Error ? err.message : String(err)}`)
    }
    // Keep the session id suppressed if close failed so an orphan cannot leak into regular UI/inbox.
    if (closeSucceeded) hiddenIds.delete(sessionId)
  }
}
