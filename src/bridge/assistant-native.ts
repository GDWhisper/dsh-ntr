/**
 * Native DSH model channel for the personal assistant.
 *
 * Uses `ctx.get('llm').stream()` directly with the 5 shared assistant tools
 * (`ASSISTANT_TOOL_SCHEMAS`), avoiding any hidden host `Session` / `Agent` or
 * global `tools.restrict` masks. Reuses host `ctx.get('attachments')` for
 * image normalization and `src/impl/file-attachments.ts` for UTF-8 file text.
 */
import {
  ASSISTANT_NATIVE_MAX_TOOL_STEPS,
  type AssistantAttachmentInput,
  type AssistantAttachmentView,
  type AssistantModelRef,
  type AssistantSettings,
} from '../protocol/assistant.ts'
import { resolveAdvisorEffort } from '../impl.ts'
import { MAX_EMBEDDED_TEXT_BYTES, guessFileMimeType, isKnownBinaryFile } from '../impl/file-attachments.ts'
import {
  foldOldToolOutputs,
  type NativeContentBlock,
  type NativeImageBlock,
  type NativeTextBlock,
  type StoredNativeLlmMessage,
} from './assistant-native-store.ts'
import { ASSISTANT_INSTRUCTIONS, ASSISTANT_TOOL_SCHEMAS, type AssistantToolExecResult } from './assistant-tools.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    assistant: true
  }
}

export interface AssistantLlmChunk {
  type?: string
  index?: number
  blockType?: string
  text?: string
  id?: string
  name?: string
  argumentsDelta?: string
  block?: { type?: string; text?: string; id?: string; name?: string; arguments?: string } | null
  reason?: { kind?: string; failure?: { message?: string; code?: string } }
  usage?: {
    inputTokens?: number
    input_tokens?: number
    cacheReadTokens?: number
    cacheWriteTokens?: number
  }
  replayState?: unknown
}

export interface AssistantLlmModelInfoLike {
  context?: { contextWindow?: number }
  reasoning?: { efforts?: ReadonlyArray<{ id?: string } | string>; defaultEffort?: string }
  inputModalities?: readonly string[]
}

export interface AssistantLlmToolSchema {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface AssistantLlmLike {
  stream(options: {
    provider: string
    model: string
    system?: string
    messages: Array<Record<string, unknown>>
    tools?: AssistantLlmToolSchema[]
    reasoningEffort?: string
    signal?: AbortSignal
    purpose?: string
  }): AsyncIterable<AssistantLlmChunk>
  resolveModelInfo?(provider: string, model: string, signal?: AbortSignal): Promise<AssistantLlmModelInfoLike>
}

export interface AssistantAttachmentsStoreLike {
  saveImage?(input: { data: Uint8Array; mediaType: string; name?: string }): Promise<Record<string, unknown>>
}

export interface AssistantNativeRunnerDeps {
  getLlm: () => AssistantLlmLike | undefined
  getAttachments?: () => AssistantAttachmentsStoreLike | undefined
  /** Optional dynamic tool schema builder (falls back to `NATIVE_TOOL_SCHEMAS`). */
  getTools?: () => AssistantLlmToolSchema[]
  executeTool: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<AssistantToolExecResult>
}

export interface AssistantNativeRunArgs {
  settings: AssistantSettings
  history: readonly StoredNativeLlmMessage[]
  /** Optional compacted summary of earlier turns (prepended cleanly ahead of history). */
  rollingSummary?: string
  text: string
  /** Optional cache-friendly memory envelope prepended to the model-facing user message only. */
  memoryPrefix?: string
  attachments?: readonly AssistantAttachmentInput[]
  signal: AbortSignal
  onTextDelta?: (delta: string) => void
  onReasoningDelta?: (delta: string) => void
  onToolEvent?: (event: {
    id: string
    name: string
    status: 'running' | 'completed' | 'failed' | 'cancelled'
    inputSummary?: string
    outputSummary?: string
    error?: string
  }) => void
}

export type AssistantNativeRunErrorCode =
  | 'unconfigured'
  | 'model_unavailable'
  | 'image_unsupported'
  | 'provider_error'
  | 'cancelled'

export type AssistantNativeRunResult =
  | {
      ok: true
      provider: string
      model: string
      effort?: string
      text: string
      messagesToAppend: StoredNativeLlmMessage[]
      attachmentViews: AssistantAttachmentView[]
      displayText: string
      contextWindow?: number
      inputTokens?: number
    }
  | {
      ok: false
      error: AssistantNativeRunErrorCode
      failureCode?: string
      message: string
      partialText?: string
    }

export const ASSISTANT_SYSTEM_PROMPT = ASSISTANT_INSTRUCTIONS

export const NATIVE_TOOL_SCHEMAS: AssistantLlmToolSchema[] = ASSISTANT_TOOL_SCHEMAS.map(tool => ({
  name: tool.name,
  description: tool.description,
  parameters: tool.inputSchema,
}))

const SUPPORTED_IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function cleanMimeType(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const base = raw.split(';', 1)[0].trim().toLowerCase()
  return base === '' ? undefined : base
}

function inferImageMediaType(att: AssistantAttachmentInput): string {
  const declared = cleanMimeType(att.mimeType)
  if (declared !== undefined && SUPPORTED_IMAGE_MEDIA_TYPES.has(declared)) return declared
  const lower = att.name.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  return 'image/png'
}

function decodeEmbeddedText(bytes: Buffer, name: string, mimeType: string | undefined): string | undefined {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_EMBEDDED_TEXT_BYTES) return undefined
  if (isKnownBinaryFile(name, mimeType)) return undefined
  if (bytes.includes(0)) return undefined
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}

function effortIdsOf(info: AssistantLlmModelInfoLike | undefined): string[] {
  const efforts = info?.reasoning?.efforts
  if (!Array.isArray(efforts)) return []
  const out: string[] = []
  for (const effort of efforts) {
    if (typeof effort === 'string' && effort !== '') out.push(effort)
    else if (effort !== null && typeof effort === 'object' && typeof effort.id === 'string' && effort.id !== '') {
      out.push(effort.id)
    }
  }
  return out
}

function candidateChain(settings: AssistantSettings): AssistantModelRef[] {
  const out: AssistantModelRef[] = []
  const seen = new Set<string>()
  const push = (ref: AssistantModelRef | undefined): void => {
    if (ref === undefined || ref.provider === '' || ref.model === '' || ref.provider === 'acp') return
    const key = `${ref.provider}\u0000${ref.model}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ provider: ref.provider, model: ref.model })
  }
  push(settings.nativeModel)
  for (const fb of settings.nativeFallbacks ?? []) push(fb)
  return out
}

/**
 * Convert stored native history into request messages for one exact candidate.
 * Strips `replayState` when switching provider/model so providers never reject
 * foreign opaque replay metadata.
 */
/**
 * Convert stored native history into request messages for one exact candidate.
 * - Merges `rollingSummary` into the leading `user` message content array so
 *   strict role-alternating providers never see two consecutive `user` messages.
 * - Preserves byte-stable history prefixes across warm turns (tool folding is
 *   opt-in for cold compaction rather than shifting a moving boundary per turn).
 * - Strips `replayState` when switching provider/model.
 */
export function toNativeRequestMessages(
  messages: readonly StoredNativeLlmMessage[],
  candidate: AssistantModelRef,
  rollingSummary?: string,
  opts?: { foldOldTools?: boolean },
): Array<Record<string, unknown>> {
  const source = opts?.foldOldTools === true ? foldOldToolOutputs(messages) : messages
  const summaryBlock =
    rollingSummary !== undefined && rollingSummary.trim() !== ''
      ? `<conversation-summary>\n${rollingSummary.trim()}\n</conversation-summary>`
      : undefined
  let mergedSummary = false
  const out: Array<Record<string, unknown>> = []
  for (const msg of source) {
    if (msg.role === 'user') {
      if (summaryBlock !== undefined && !mergedSummary) {
        mergedSummary = true
        out.push({
          role: 'user',
          content: [{ type: 'text', text: summaryBlock }, ...msg.content],
        })
      } else {
        out.push({ role: 'user', content: msg.content })
      }
      continue
    }
    if (msg.role === 'tool') {
      out.push({
        role: 'tool',
        toolCallId: msg.toolCallId,
        source: { kind: 'tool', callId: msg.toolCallId },
        ...(msg.isError === true ? { isError: true } : {}),
        content: msg.content,
      })
      continue
    }
    const sameRoute = msg.provider === candidate.provider && msg.model === candidate.model
    out.push({
      role: 'assistant',
      source: {
        kind: 'model',
        provider: msg.provider,
        model: msg.model,
        ...(sameRoute && msg.replayState !== undefined ? { replayState: msg.replayState } : {}),
      },
      content: msg.content,
    })
  }
  if (summaryBlock !== undefined && !mergedSummary) {
    out.unshift({ role: 'user', content: [{ type: 'text', text: summaryBlock }] })
  }
  return out
}

interface PartialBlock {
  blockType?: string
  text: string
  id?: string
  name?: string
  arguments: string
  closed?: NativeContentBlock
  droppedClosed?: boolean
}

function alignReplayState(
  replayState: unknown,
  emittedCount: number,
  retainedCount: number,
  droppedAnyBlock: boolean,
): unknown {
  if (replayState === undefined) return undefined
  if (typeof replayState === 'object' && replayState !== null && 'blocks' in replayState) {
    const blocks = (replayState as { blocks?: unknown }).blocks
    if (Array.isArray(blocks) && (droppedAnyBlock || blocks.length !== emittedCount || retainedCount !== blocks.length)) {
      return undefined
    }
  }
  return replayState
}

interface StreamTurnOutcome {
  blocks: NativeContentBlock[]
  visibleText: string
  finishKind: string
  failureCode?: string
  failureMessage?: string
  inputTokens?: number
  replayState?: unknown
}

async function consumeStream(
  stream: AsyncIterable<AssistantLlmChunk>,
  signal: AbortSignal,
  onTextDelta?: (delta: string) => void,
  onReasoningDelta?: (delta: string) => void,
): Promise<StreamTurnOutcome> {
  const partials = new Map<number, PartialBlock>()
  const order: number[] = []
  let finishKind = 'stop'
  let failureCode: string | undefined
  let failureMessage: string | undefined
  let inputTokens: number | undefined
  let replayState: unknown

  const ensure = (index: number): PartialBlock => {
    let entry = partials.get(index)
    if (entry === undefined) {
      entry = { text: '', arguments: '' }
      partials.set(index, entry)
      order.push(index)
    }
    return entry
  }

  for await (const chunk of stream) {
    if (signal.aborted) {
      finishKind = 'aborted'
      break
    }
    if (chunk === null || typeof chunk !== 'object') continue
    if (chunk.type === 'block-start' && typeof chunk.index === 'number') {
      const entry = ensure(chunk.index)
      if (typeof chunk.blockType === 'string') entry.blockType = chunk.blockType
    } else if (chunk.type === 'text-delta' && typeof chunk.index === 'number' && typeof chunk.text === 'string') {
      const entry = ensure(chunk.index)
      if (entry.closed === undefined) {
        entry.blockType = 'text'
        entry.text += chunk.text
        onTextDelta?.(chunk.text)
      }
    } else if (chunk.type === 'reasoning-delta' && typeof chunk.index === 'number') {
      const entry = ensure(chunk.index)
      if (entry.closed === undefined && (entry.blockType === undefined || entry.blockType === 'reasoning')) {
        entry.blockType = 'reasoning'
        if (typeof chunk.text === 'string' && chunk.text !== '') {
          onReasoningDelta?.(chunk.text)
        }
      }
    } else if (chunk.type === 'tool-call-delta' && typeof chunk.index === 'number') {
      const entry = ensure(chunk.index)
      if (entry.closed === undefined) {
        entry.blockType = 'tool-call'
        if (typeof chunk.id === 'string' && chunk.id !== '') entry.id = chunk.id
        if (typeof chunk.name === 'string' && chunk.name !== '') entry.name = chunk.name
        if (typeof chunk.argumentsDelta === 'string') entry.arguments += chunk.argumentsDelta
      }
    } else if (chunk.type === 'block-end' && typeof chunk.index === 'number' && chunk.block !== null && typeof chunk.block === 'object') {
      const entry = ensure(chunk.index)
      if (chunk.block.type === 'text' && typeof chunk.block.text === 'string') {
        const alreadySent = entry.text
        if (alreadySent === '' && chunk.block.text !== '') onTextDelta?.(chunk.block.text)
        else if (chunk.block.text.length > alreadySent.length && chunk.block.text.startsWith(alreadySent)) {
          onTextDelta?.(chunk.block.text.slice(alreadySent.length))
        }
        entry.closed = { type: 'text', text: chunk.block.text }
      } else if (
        chunk.block.type === 'tool-call'
        && typeof chunk.block.id === 'string'
        && typeof chunk.block.name === 'string'
        && typeof chunk.block.arguments === 'string'
      ) {
        entry.closed = {
          type: 'tool-call',
          id: chunk.block.id,
          name: chunk.block.name,
          arguments: chunk.block.arguments,
        }
      } else {
        entry.droppedClosed = true
      }
    } else if (chunk.type === 'usage' && chunk.usage !== undefined && typeof chunk.usage === 'object') {
      const u = chunk.usage
      const uncached = typeof u.inputTokens === 'number'
        ? u.inputTokens
        : typeof u.input_tokens === 'number'
          ? u.input_tokens
          : 0
      const cacheRead = typeof u.cacheReadTokens === 'number' && Number.isFinite(u.cacheReadTokens) ? u.cacheReadTokens : 0
      const cacheWrite = typeof u.cacheWriteTokens === 'number' && Number.isFinite(u.cacheWriteTokens) ? u.cacheWriteTokens : 0
      const totalIn = uncached + cacheRead + cacheWrite
      if (Number.isFinite(totalIn) && totalIn > 0) inputTokens = Math.round(totalIn)
    } else if (chunk.type === 'finish') {
      finishKind = typeof chunk.reason?.kind === 'string' ? chunk.reason.kind : 'error'
      failureCode = typeof chunk.reason?.failure?.code === 'string' ? chunk.reason.failure.code : undefined
      failureMessage = chunk.reason?.failure?.message
      const usageIn = typeof chunk.usage?.inputTokens === 'number'
        ? chunk.usage.inputTokens + (chunk.usage.cacheReadTokens ?? 0) + (chunk.usage.cacheWriteTokens ?? 0)
        : typeof chunk.usage?.input_tokens === 'number'
          ? chunk.usage.input_tokens
          : undefined
      if (usageIn !== undefined && Number.isFinite(usageIn) && usageIn > 0) inputTokens = Math.round(usageIn)
      if (chunk.replayState !== undefined) replayState = chunk.replayState
    }
  }

  const blocks: NativeContentBlock[] = []
  let visibleText = ''
  let emittedCount = 0
  let droppedAnyBlock = false
  for (const index of order) {
    const entry = partials.get(index)
    if (entry === undefined) continue
    if (entry.closed !== undefined) {
      emittedCount++
      if (finishKind === 'max-tokens' && entry.closed.type === 'tool-call') {
        droppedAnyBlock = true
        continue
      }
      blocks.push(entry.closed)
      if (entry.closed.type === 'text') visibleText += entry.closed.text
      continue
    }
    if (entry.droppedClosed === true) {
      emittedCount++
      droppedAnyBlock = true
      continue
    }
    if (entry.blockType === 'text' && entry.text !== '') {
      emittedCount++
      blocks.push({ type: 'text', text: entry.text })
      visibleText += entry.text
    } else if (
      entry.blockType === 'tool-call'
      && entry.id !== undefined
      && entry.name !== undefined
    ) {
      emittedCount++
      if (finishKind === 'max-tokens') {
        droppedAnyBlock = true
        continue
      }
      blocks.push({ type: 'tool-call', id: entry.id, name: entry.name, arguments: entry.arguments || '{}' })
    } else if (entry.blockType !== undefined) {
      emittedCount++
      droppedAnyBlock = true
    }
  }

  const alignedReplayState = alignReplayState(replayState, emittedCount, blocks.length, droppedAnyBlock)
  return {
    blocks,
    visibleText,
    finishKind,
    ...(failureCode === undefined ? {} : { failureCode }),
    ...(failureMessage === undefined ? {} : { failureMessage }),
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(alignedReplayState === undefined ? {} : { replayState: alignedReplayState }),
  }
}

function parseToolArgs(raw: string): { ok: true; args: Record<string, unknown> } | { ok: false; message: string } {
  const trimmed = raw.trim()
  if (trimmed === '') return { ok: true, args: {} }
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, message: 'Tool arguments must be a JSON object' }
    }
    return { ok: true, args: parsed as Record<string, unknown> }
  } catch (err) {
    return { ok: false, message: `Invalid JSON arguments: ${errorMessage(err)}` }
  }
}

export class AssistantNativeRunner {
  private lastTools: AssistantLlmToolSchema[] | undefined

  constructor(private readonly deps: AssistantNativeRunnerDeps) {}

  /** Return the exact tool list used for the most recent turn (or live tools before any turn runs). */
  currentTools(): AssistantLlmToolSchema[] {
    return this.lastTools ?? this.deps.getTools?.() ?? NATIVE_TOOL_SCHEMAS
  }

  async run(args: AssistantNativeRunArgs): Promise<AssistantNativeRunResult> {
    const { settings, history, text, attachments = [], signal, onTextDelta, onReasoningDelta, onToolEvent } = args
    if (signal.aborted) return { ok: false, error: 'cancelled', message: 'Assistant prompt was cancelled' }
    const activeTools = this.deps.getTools?.() ?? NATIVE_TOOL_SCHEMAS
    this.lastTools = activeTools

    const llm = this.deps.getLlm()
    if (llm === undefined || typeof llm.stream !== 'function') {
      return { ok: false, error: 'provider_error', message: 'Host LLM runtime is not available' }
    }
    const chain = candidateChain(settings)
    if (chain.length === 0) {
      return { ok: false, error: 'unconfigured', message: 'No DSH native model is configured for the assistant' }
    }

    const hasImages = attachments.some(att => att.kind === 'image')
    let builtUser:
      | { ok: true; message: { role: 'user'; content: Array<NativeTextBlock | NativeImageBlock> }; views: AssistantAttachmentView[]; displayText: string }
      | undefined
    let lastError: AssistantNativeRunErrorCode = 'model_unavailable'
    let lastFailureCode: string | undefined
    let lastMessage = 'No configured native model succeeded'
    let accumulatedPartial = ''
    let emittedReasoning = false

    for (let index = 0; index < chain.length; index++) {
      if (signal.aborted) {
        return { ok: false, error: 'cancelled', message: 'Assistant prompt was cancelled', partialText: accumulatedPartial }
      }
      const candidate = chain[index]
      const moreCandidates = index < chain.length - 1

      let info: AssistantLlmModelInfoLike | undefined
      if (typeof llm.resolveModelInfo === 'function') {
        try {
          info = await llm.resolveModelInfo(candidate.provider, candidate.model, signal)
        } catch (err) {
          if (signal.aborted) return { ok: false, error: 'cancelled', message: 'Assistant prompt was cancelled' }
          lastError = 'model_unavailable'
          lastMessage = `Model "${candidate.provider}/${candidate.model}" unavailable: ${errorMessage(err)}`
          if (moreCandidates) continue
          return { ok: false, error: lastError, message: lastMessage }
        }
      }
      if (signal.aborted) return { ok: false, error: 'cancelled', message: 'Assistant prompt was cancelled' }

      if (hasImages && Array.isArray(info?.inputModalities) && !info.inputModalities.includes('image')) {
        lastError = 'image_unsupported'
        lastMessage = `Model "${candidate.provider}/${candidate.model}" does not support image input`
        if (moreCandidates) continue
        return { ok: false, error: lastError, message: lastMessage }
      }

      if (builtUser === undefined) {
        const modelText = args.memoryPrefix !== undefined && args.memoryPrefix !== ''
          ? (text === '' ? args.memoryPrefix : `${args.memoryPrefix}\n\n${text}`)
          : text
        const built = await this.buildUserMessage(modelText, attachments)
        if (!built.ok) {
          return { ok: false, error: built.error, message: built.message }
        }
        builtUser = built
      }

      const effort = resolveAdvisorEffort(settings.nativeEffort, effortIdsOf(info)).effort
      const contextWindow = typeof info?.context?.contextWindow === 'number' && info.context.contextWindow > 0
        ? Math.floor(info.context.contextWindow)
        : undefined
      const messagesToAppend: StoredNativeLlmMessage[] = [builtUser.message]
      let finalText = ''
      let lastInputTokens: number | undefined
      let candidateFailed = false

      for (let step = 0; step < ASSISTANT_NATIVE_MAX_TOOL_STEPS; step++) {
        if (signal.aborted) {
          return {
            ok: false,
            error: 'cancelled',
            message: 'Assistant prompt was cancelled',
            ...(accumulatedPartial === '' ? {} : { partialText: accumulatedPartial }),
          }
        }
        const requestMessages = toNativeRequestMessages([...history, ...messagesToAppend], candidate, args.rollingSummary)
        let outcome: StreamTurnOutcome
        const stepPrefix = accumulatedPartial === '' ? '' : '\n\n'
        let emittedStepSep = false
        try {
          const stream = llm.stream({
            provider: candidate.provider,
            model: candidate.model,
            system: ASSISTANT_SYSTEM_PROMPT,
            messages: requestMessages,
            tools: activeTools,
            ...(effort === undefined ? {} : { reasoningEffort: effort }),
            signal,
            purpose: 'assistant',
          })
          outcome = await consumeStream(stream, signal, delta => {
            if (delta === '') return
            if (!emittedStepSep && stepPrefix !== '') {
              emittedStepSep = true
              accumulatedPartial += stepPrefix
              onTextDelta?.(stepPrefix)
            }
            accumulatedPartial += delta
            onTextDelta?.(delta)
          }, delta => {
            emittedReasoning = true
            onReasoningDelta?.(delta)
          })
        } catch (err) {
          if (signal.aborted) {
            return {
              ok: false,
              error: 'cancelled',
              message: 'Assistant prompt was cancelled',
              ...(accumulatedPartial === '' ? {} : { partialText: accumulatedPartial }),
            }
          }
          lastError = 'provider_error'
          lastFailureCode = undefined
          lastMessage = errorMessage(err)
          candidateFailed = true
          break
        }

        if (signal.aborted || outcome.finishKind === 'aborted') {
          return {
            ok: false,
            error: 'cancelled',
            message: 'Assistant prompt was cancelled',
            ...(accumulatedPartial === '' ? {} : { partialText: accumulatedPartial }),
          }
        }
        if (outcome.finishKind === 'error') {
          lastError = 'provider_error'
          lastFailureCode = outcome.failureCode
          lastMessage = outcome.failureMessage ?? `Model call finished with "${outcome.finishKind}"`
          candidateFailed = true
          break
        }

        if (outcome.inputTokens !== undefined) lastInputTokens = outcome.inputTokens
        if (outcome.visibleText !== '') {
          finalText = finalText === '' ? outcome.visibleText : `${finalText}\n\n${outcome.visibleText}`
        }

        const toolCalls = outcome.blocks.filter(
          (block): block is Extract<NativeContentBlock, { type: 'tool-call' }> => block.type === 'tool-call',
        )
        const shouldExecuteTools = toolCalls.length > 0 && outcome.finishKind === 'tool-calls'

        if (!shouldExecuteTools) {
          // Never persist unexecuted tool-call blocks on stop/max-tokens/etc.
          const safeBlocks = toolCalls.length === 0
            ? outcome.blocks
            : outcome.blocks.filter(block => block.type !== 'tool-call')
          const safeReplay = alignReplayState(
            outcome.replayState,
            outcome.blocks.length,
            safeBlocks.length,
            safeBlocks.length !== outcome.blocks.length,
          )
          if (safeBlocks.length > 0) {
            messagesToAppend.push({
              role: 'assistant',
              content: safeBlocks,
              provider: candidate.provider,
              model: candidate.model,
              ...(safeReplay === undefined ? {} : { replayState: safeReplay }),
            })
          }
          return {
            ok: true,
            provider: candidate.provider,
            model: candidate.model,
            ...(effort === undefined ? {} : { effort }),
            text: finalText.trim(),
            messagesToAppend,
            attachmentViews: builtUser.views,
            displayText: builtUser.displayText,
            ...(contextWindow === undefined ? {} : { contextWindow }),
            ...(lastInputTokens === undefined ? {} : { inputTokens: lastInputTokens }),
          }
        }

        if (outcome.blocks.length > 0) {
          messagesToAppend.push({
            role: 'assistant',
            content: outcome.blocks,
            provider: candidate.provider,
            model: candidate.model,
            ...(outcome.replayState === undefined ? {} : { replayState: outcome.replayState }),
          })
        }

        for (const call of toolCalls) {
          if (signal.aborted) {
            return {
              ok: false,
              error: 'cancelled',
              message: 'Assistant prompt was cancelled',
              ...(accumulatedPartial === '' ? {} : { partialText: accumulatedPartial }),
            }
          }
          const parsed = parseToolArgs(call.arguments)
          onToolEvent?.({
            id: call.id,
            name: call.name,
            status: 'running',
            ...(call.arguments.trim() === '' ? {} : { inputSummary: call.arguments }),
          })
          let execResult: AssistantToolExecResult
          if (!parsed.ok) {
            execResult = { text: JSON.stringify({ error: parsed.message }), isError: true }
          } else {
            try {
              execResult = await this.deps.executeTool(call.name, parsed.args, signal)
            } catch (err) {
              execResult = { text: JSON.stringify({ error: errorMessage(err) }), isError: true }
            }
          }
          onToolEvent?.({
            id: call.id,
            name: call.name,
            status: signal.aborted ? 'cancelled' : execResult.isError ? 'failed' : 'completed',
            ...(execResult.isError ? { error: execResult.text } : { outputSummary: execResult.text }),
          })
          messagesToAppend.push({
            role: 'tool',
            toolCallId: call.id,
            ...(execResult.isError ? { isError: true } : {}),
            content: [{ type: 'text', text: execResult.text }],
          })
        }
      }

      if (candidateFailed) {
        // Never silently retry on a fallback after we already streamed text, reasoning, or ran tools.
        if (moreCandidates && accumulatedPartial === '' && !emittedReasoning && messagesToAppend.length === 1) continue
        return {
          ok: false,
          error: lastError,
          ...(lastFailureCode === undefined ? {} : { failureCode: lastFailureCode }),
          message: lastMessage,
          ...(accumulatedPartial === '' ? {} : { partialText: accumulatedPartial }),
        }
      }

      const limitNote = `\n\n[Stopped after ${String(ASSISTANT_NATIVE_MAX_TOOL_STEPS)} tool steps]`
      onTextDelta?.(limitNote)
      return {
        ok: true,
        provider: candidate.provider,
        model: candidate.model,
        ...(effort === undefined ? {} : { effort }),
        text: `${finalText.trim()}${limitNote}`.trim(),
        messagesToAppend,
        attachmentViews: builtUser.views,
        displayText: builtUser.displayText,
        ...(contextWindow === undefined ? {} : { contextWindow }),
        ...(lastInputTokens === undefined ? {} : { inputTokens: lastInputTokens }),
      }
    }

    return { ok: false, error: lastError, message: lastMessage }
  }

  private async buildUserMessage(
    text: string,
    attachments: readonly AssistantAttachmentInput[],
  ): Promise<
    | { ok: true; message: { role: 'user'; content: Array<NativeTextBlock | NativeImageBlock> }; views: AssistantAttachmentView[]; displayText: string }
    | { ok: false; error: AssistantNativeRunErrorCode; message: string }
  > {
    const content: Array<NativeTextBlock | NativeImageBlock> = []
    const views: AssistantAttachmentView[] = []
    const textParts: string[] = []
    if (text !== '') textParts.push(text)

    for (const att of attachments) {
      const bytes = att.data === '' ? Buffer.alloc(0) : Buffer.from(att.data, 'base64')
      if (att.kind === 'image') {
        const mediaType = inferImageMediaType(att)
        const store = this.deps.getAttachments?.()
        if (store === undefined || typeof store.saveImage !== 'function') {
          return {
            ok: false,
            error: 'image_unsupported',
            message: 'Host attachment storage is unavailable for native image input',
          }
        }
        try {
          const ref = await store.saveImage({ data: new Uint8Array(bytes), mediaType, name: att.name })
          content.push({ type: 'image', attachment: ref })
          views.push({ kind: 'image', name: att.name, mimeType: mediaType, bytes: bytes.byteLength })
        } catch (err) {
          return {
            ok: false,
            error: 'provider_error',
            message: `Failed to store image "${att.name}": ${errorMessage(err)}`,
          }
        }
        continue
      }

      const mimeType = cleanMimeType(att.mimeType) ?? guessFileMimeType(att.name)
      const embedded = decodeEmbeddedText(bytes, att.name, mimeType)
      if (embedded !== undefined) {
        textParts.push(`\n--- Attached file: ${att.name} (${String(bytes.byteLength)} bytes) ---\n${embedded}\n--- End of ${att.name} ---`)
      } else {
        textParts.push(`\n[Attached file "${att.name}" (${String(bytes.byteLength)} bytes) could not be inlined on the native model channel; only small UTF-8 text files are embedded.]`)
      }
      views.push({
        kind: 'file',
        name: att.name,
        ...(mimeType === undefined ? {} : { mimeType }),
        bytes: bytes.byteLength,
      })
    }

    const joined = textParts.join('\n').trim()
    if (joined !== '') {
      content.unshift({ type: 'text', text: joined })
    }
    if (content.length === 0) {
      content.push({ type: 'text', text: '(empty)' })
    }
    return {
      ok: true,
      message: { role: 'user', content },
      views,
      displayText: text,
    }
  }
}
