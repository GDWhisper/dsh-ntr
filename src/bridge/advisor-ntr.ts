/**
 * NTR-side advisor seams: filtered tool-completion notifications and the live
 * transcript tail appended to the host's derived messages (stage 3, D9 / D23).
 *
 * The turn-stream controller knows which updates belong to the reviewed turn
 * (worker/child and background frames are filtered before the card opens);
 * this module carries those facts out to `AcpAdvisorService` and rebuilds the
 * uncommitted tail of the ACP transcript (prose, reasoning, complete tool cards
 * with results) on demand for the advisor snapshot.
 *
 * Everything is keyed by the manager / LiveSession objects (WeakMaps), so tests
 * and multiple managers never share observer or cursor state.
 */

import type { AdvisorMessageLike } from '../impl.ts'
import {
  acpToolCallArgsOf,
  isChildSessionUpdate,
  updateContentToText,
} from '../impl.ts'
import type { LiveSession } from './live-session.ts'
import type { BridgeManager } from './manager.ts'
import { chunkTextOf, isAmbientOwned } from './turn-facts.ts'

const toolObservers = new WeakMap<object, (dshSessionId: string) => void>()
const committedTailSeq = new WeakMap<object, number>()

/** Register the per-manager filtered tool-completion observer; returns a disposer. */
export function setNtrAdvisorToolObserver(
  manager: BridgeManager,
  observer: (dshSessionId: string) => void,
): () => void {
  toolObservers.set(manager, observer)
  return () => {
    if (toolObservers.get(manager) === observer) toolObservers.delete(manager)
  }
}

/** Report one qualifying (parent, unique, final) tool completion to the advisor service. */
export function notifyNtrAdvisorToolCompleted(manager: BridgeManager, session: LiveSession): void {
  const dshSessionId = session.dshSessionId
  if (dshSessionId === undefined || dshSessionId === '') return
  const observer = toolObservers.get(manager)
  if (observer === undefined) return
  try {
    observer(dshSessionId)
  } catch {
    // An observer failure must never break the turn stream.
  }
}

/** Start a new ACP prompt's advisor tail at the transcript head. */
export function resetNtrAdvisorTail(session: LiveSession, seq: number): void {
  committedTailSeq.set(session, seq)
}

/** Advance the committed cursor when a host step's segment closes. */
export function commitNtrAdvisorTail(session: LiveSession, seq: number): void {
  committedTailSeq.set(session, seq)
}

interface ToolCallState {
  callId: string
  title?: string
  rawName?: string
  kind?: string
  argsRaw?: string
  output: string
  status?: string
}

type TailItem =
  | { kind: 'prose'; role: 'text' | 'reasoning'; text: string }
  | { kind: 'tool'; callId: string }

function toolNameOf(state: ToolCallState): string {
  return state.rawName ?? (state.title !== undefined && state.title !== '' ? state.title : undefined)
    ?? (state.kind !== undefined && state.kind !== '' ? state.kind : 'tool')
}

function recordToolUpdate(
  update: Record<string, unknown>,
  tools: Map<string, ToolCallState>,
  items: TailItem[],
): void {
  const callId = typeof update.toolCallId === 'string' ? update.toolCallId.trim() : ''
  if (callId === '') return
  let state = tools.get(callId)
  if (state === undefined) {
    state = { callId, output: '' }
    tools.set(callId, state)
    items.push({ kind: 'tool', callId })
  }
  if (typeof update.title === 'string' && update.title !== '') state.title = update.title
  if (typeof update.name === 'string' && update.name !== '') state.rawName = update.name
  if (typeof update.kind === 'string' && update.kind !== '') state.kind = update.kind
  const args = acpToolCallArgsOf(update)
  if (args !== '') state.argsRaw = args
  if (typeof update.status === 'string' && update.status !== '') state.status = update.status
  const output = typeof update.content === 'string' ? update.content : updateContentToText(update.content)
  if (output !== '') state.output = output
}

function tailMessages(session: LiveSession, fromSeq: number): AdvisorMessageLike[] {
  const tools = new Map<string, ToolCallState>()
  const items: TailItem[] = []
  const replayCalls = session.knownToolCalls
  for (const entry of session.transcript.since(fromSeq)) {
    if (entry.update === null || typeof entry.update !== 'object') continue
    const update = entry.update as Record<string, unknown>
    if (isChildSessionUpdate(update) || isAmbientOwned(session, update)) continue
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const text = chunkTextOf(update.content)
      if (text === '') continue
      items.push({ kind: 'prose', role: kind === 'agent_message_chunk' ? 'text' : 'reasoning', text })
      continue
    }
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const callId = typeof update.toolCallId === 'string' ? update.toolCallId.trim() : ''
      if (callId !== '' && replayCalls?.has(callId) === true) continue
      recordToolUpdate(update, tools, items)
    }
  }
  const messages: AdvisorMessageLike[] = []
  let blocks: Array<{ type: string; text: string }> = []
  const flush = (): void => {
    if (blocks.length === 0) return
    messages.push({ role: 'assistant', content: blocks })
    blocks = []
  }
  for (const item of items) {
    if (item.kind === 'prose') {
      const type = item.role === 'reasoning' ? 'reasoning' : 'text'
      const last = blocks[blocks.length - 1]
      if (last !== undefined && last.type === type) last.text += item.text
      else blocks.push({ type, text: item.text })
      continue
    }
    flush()
    const state = tools.get(item.callId)
    if (state === undefined) continue
    messages.push({
      role: 'assistant',
      content: [{
        type: 'tool-call',
        id: state.callId,
        name: toolNameOf(state),
        arguments: state.argsRaw ?? '',
      }],
    })
    if (state.output !== '') {
      messages.push({
        role: 'tool',
        toolCallId: state.callId,
        isError: state.status === 'failed',
        content: [{ type: 'text', text: state.output }],
      })
    }
  }
  flush()
  return messages
}

/** Append the current ACP prompt's uncommitted updates to the host-derived messages. */
export function ntrAdvisorMessages(
  manager: BridgeManager,
  dshSessionId: string,
  base: readonly AdvisorMessageLike[],
): readonly AdvisorMessageLike[] {
  const controller = manager.turnStreamFor(dshSessionId)
  const session = controller?.session
  if (session === undefined || session.dshSessionId !== dshSessionId) return [...base]
  const fromSeq = committedTailSeq.get(session)
  if (fromSeq === undefined) return [...base]
  const tail = tailMessages(session, fromSeq)
  return tail.length === 0 ? [...base] : [...base, ...tail]
}
