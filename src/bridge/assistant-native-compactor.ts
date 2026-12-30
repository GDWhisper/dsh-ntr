/**
 * Summarization runner & warm-cache shadow-summary helper for the native
 * assistant channel.
 *
 * - Warm-cache shadow summaries (`preferWarmPrefix: true`) reuse the exact
 *   `(system, tools, messages)` byte prefix of the active conversation so
 *   providers can serve the read from Prompt Cache instead of full cold price.
 *   Any unexpected tool-call chunk emitted by the model is ignored without
 *   executing tools.
 * - Cold compaction uses the configured lightweight native model if set
 *   (falling back to the active native model) and preserves IDs/paths instead
 *   of replacing bulky tool results with empty placeholders.
 */
import type { AssistantModelRef, AssistantSettings } from '../protocol/assistant.ts'
import { estimateAssistantTokens } from '../protocol/assistant-context.ts'
import { resolveAssistantMemorySettings } from '../protocol/assistant-memory.ts'
import {
  ASSISTANT_SYSTEM_PROMPT,
  NATIVE_TOOL_SCHEMAS,
  toNativeRequestMessages,
  type AssistantLlmLike,
  type AssistantLlmToolSchema,
} from './assistant-native.ts'
import type { StoredNativeLlmMessage } from './assistant-native-store.ts'

export const COMPACTION_SYSTEM_PROMPT = [
  'You compress older turns of a personal coding assistant conversation into a concise, accurate rolling summary.',
  'Keep ONLY facts needed to continue seamlessly:',
  '- User goals and explicit constraints/preferences stated in these turns',
  '- Key decisions, workspace ids/paths, session ids, and completed actions',
  '- Unfinished follow-ups, open questions, or blockers',
  'Drop filler and repeated phrasing. Preserve exact IDs and paths verbatim. Reply in the user\'s language.',
].join('\n')

const SHADOW_SUMMARY_INSTRUCTION = [
  '<compaction-request>',
  'Do NOT call any tools. Compress the earlier conversation turns above into a concise, accurate rolling summary.',
  'Keep ONLY facts needed to continue seamlessly: user goals, constraints/preferences, key decisions, exact workspace ids/paths/session ids, completed actions, and unfinished follow-ups.',
  'Reply with plain summary text only in the user\'s language.',
  '</compaction-request>',
].join('\n')

function renderMessagesForSummary(messages: readonly StoredNativeLlmMessage[]): string {
  const lines: string[] = []
  for (const msg of messages) {
    if (msg.role === 'user') {
      const text = msg.content
        .map(b => (b.type === 'text' ? b.text : '[image]'))
        .join('\n')
        .trim()
      if (text !== '') lines.push(`User: ${text}`)
    } else if (msg.role === 'assistant') {
      const parts: string[] = []
      for (const block of msg.content) {
        if (block.type === 'text' && block.text.trim() !== '') parts.push(block.text.trim())
        else if (block.type === 'tool-call') parts.push(`[tool-call ${block.name}]`)
      }
      if (parts.length > 0) lines.push(`Assistant: ${parts.join(' ')}`)
    } else {
      const text = msg.content.map(b => b.text).join('').trim()
      const short = text.length > 2_400 ? `${text.slice(0, 2_399)}…` : text
      lines.push(`Tool${msg.isError === true ? ' (error)' : ''}: ${short}`)
    }
  }
  return lines.join('\n\n')
}

export function resolveCompactionModel(
  settings: AssistantSettings,
  preferWarmActive: boolean,
): { model: AssistantModelRef; effort?: string } | undefined {
  if (preferWarmActive) {
    if (settings.nativeModel === undefined) return undefined
    return {
      model: settings.nativeModel,
      ...(settings.nativeEffort === undefined ? {} : { effort: settings.nativeEffort }),
    }
  }
  const mem = resolveAssistantMemorySettings(settings.memory)
  if (mem.extractMode === 'native' && mem.extractNativeModel !== undefined) {
    return {
      model: mem.extractNativeModel,
      ...(mem.extractNativeEffort === undefined ? {} : { effort: mem.extractNativeEffort }),
    }
  }
  if (settings.nativeModel === undefined) return undefined
  return {
    model: settings.nativeModel,
    ...(settings.nativeEffort === undefined ? {} : { effort: settings.nativeEffort }),
  }
}

export async function summarizeNativeTurns(input: {
  getLlm: () => AssistantLlmLike | undefined
  model: AssistantModelRef
  effort?: string
  previousSummary?: string
  turns: readonly StoredNativeLlmMessage[]
  signal: AbortSignal
  /** Reuse the active conversation's exact `(system, tools, messages)` prefix for Prompt Cache hits. */
  preferWarmPrefix?: boolean
  /** Exact dynamic tools list matching the active conversation (defaults to `NATIVE_TOOL_SCHEMAS`). */
  tools?: AssistantLlmToolSchema[]
  /** Max chars of rendered turns fed to the cold summarizer. */
  maxInputChars?: number
}): Promise<string> {
  const llm = input.getLlm()
  if (llm === undefined || typeof llm.stream !== 'function') {
    throw new Error('Host LLM runtime is not available for context compaction')
  }

  let system: string
  let messages: Array<Record<string, unknown>>
  let tools: typeof NATIVE_TOOL_SCHEMAS | undefined

  if (input.preferWarmPrefix === true) {
    system = ASSISTANT_SYSTEM_PROMPT
    tools = input.tools ?? NATIVE_TOOL_SCHEMAS
    messages = [
      ...toNativeRequestMessages(input.turns, input.model, input.previousSummary),
      { role: 'user', content: [{ type: 'text', text: SHADOW_SUMMARY_INSTRUCTION }] },
    ]
  } else {
    const maxChars = input.maxInputChars ?? 60_000
    let body = renderMessagesForSummary(input.turns)
    if (body.length > maxChars) {
      body = `[earlier excerpt omitted]\n\n${body.slice(body.length - maxChars)}`
    }
    system = COMPACTION_SYSTEM_PROMPT
    messages = [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: [
              input.previousSummary !== undefined && input.previousSummary.trim() !== ''
                ? `## Previous Rolling Summary\n${input.previousSummary.trim()}`
                : '## Previous Rolling Summary\n(none)',
              '## Turns To Fold Into The Summary',
              body,
            ].join('\n\n'),
          },
        ],
      },
    ]
  }

  let text = ''
  const stream = llm.stream({
    provider: input.model.provider,
    model: input.model.model,
    system,
    messages,
    ...(tools === undefined ? {} : { tools }),
    ...(input.effort === undefined ? {} : { reasoningEffort: input.effort }),
    signal: input.signal,
    purpose: 'assistant',
  })
  for await (const chunk of stream) {
    if (input.signal.aborted) throw new Error('Context compaction cancelled')
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
      text += chunk.text
    } else if (chunk.type === 'block-end' && chunk.block?.type === 'text' && typeof chunk.block.text === 'string' && text === '') {
      text = chunk.block.text
    } else if (chunk.type === 'finish' && chunk.reason?.kind === 'error') {
      throw new Error(chunk.reason.failure?.message ?? 'Context compaction model error')
    }
  }
  const trimmed = text.trim()
  if (trimmed === '') throw new Error('Compaction model returned an empty summary')
  return trimmed
}

export function estimateSummaryTokens(text: string): number {
  return estimateAssistantTokens(text) + 24
}
