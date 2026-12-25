import { join } from 'node:path'
import { existsSync, readFileSync, statSync } from 'node:fs'
import type { ContentBlock } from '@agentclientprotocol/sdk'
import {
  EventHub,
  composeLocalReprompt,
  extractSessionTitlePlaceholder,
  isAbsolutePath,
  localRepromptHandoff,
  resolvePromptContentBlocks,
  splitAdapterModelId,
} from '../impl.ts'
import type { ForwardContentBlock } from '../impl.ts'
import type {
  GenerateOptions,
  StreamChunk,
} from '../protocol.ts'
import type { BridgeTuning } from './types.ts'
import type { AgentBridge } from './agent-bridge.ts'
import {
  BACKGROUND_REPORT_LOST_TEXT,
  type BackgroundWake,
} from './registries.ts'
import {
  type LiveSession,
  type TurnStreamController,
  activeDrain,
} from './turn-stream.ts'
import {
  RETIRED_AMBIENT_RECENT_MIN_MS,
  codebuddyMetaOf,
  expireAmbientDrain,
  hasRecentRetiredAmbient,
} from './turn-facts.ts'
import {
  agentRefusalDetail,
  clearSessionRefusals,
} from './shape.ts'
import {
  applyRefusalFailure,
  plainErrorOf,
  resolveAgyTurnFailureFromRejection,
  resolveAgyTurnFailureFromResponse,
  type sampleAgyDbBaseline,
  settleClassifiedRefusal,
} from './agy-failure.ts'
import { looksLikeAgyAuthExpiredReply } from './agy-session-db.ts'
import { lifecycleOf } from './session-lifecycle.ts'

export type ChatPromptResult = Awaited<ReturnType<AgentBridge['runPrompt']>>

export interface ChatPromptSettleContext {
  agentId: string
  session: LiveSession
  turnGen: number
  agyBaseline: ReturnType<typeof sampleAgyDbBaseline>
  controller: TurnStreamController
  hub: EventHub
  tuning: Pick<Required<BridgeTuning>, 'backgroundHoldWorkerPhase' | 'ambientStaleMs' | 'ambientQuietMs'>
  clearLastAuth(agentId: string): void
  noteAuthenticated(agentId: string): void
}

export function errorFinishChunk(code: string, message: string): StreamChunk {
  return {
    type: 'finish',
    reason: { kind: 'error', failure: { message, code } },
  }
}

export function textStopChunks(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

/**
 * Resolve the effective adapter model route for one `streamPrompt` call.
 * Explicit bindings outrank replayed headers; a locked conversation keeps
 * the agent holding its context, with its persisted model as the fallback.
 */
export function resolvePromptRoute(
  sessionId: string | undefined,
  requestedModel: string,
  lockedTo: string | undefined,
  routed: string | undefined,
  persistedModelId: () => string | undefined,
): { model: string; agentId: string; choice: string | undefined } {
  const model = sessionId === undefined
    ? requestedModel
    : lockedTo !== undefined
      ? (routed !== undefined && splitAdapterModelId(routed).agentId === lockedTo
        ? routed
        : persistedModelId() ?? lockedTo)
      : routed ?? requestedModel
  const { agentId, choice } = splitAdapterModelId(model)
  return { model, agentId, choice }
}

/**
 * Answer auxiliary harness calls locally without spending an ACP turn.
 * Parseable `session-title` requests return a local placeholder (issue #11);
 * compaction and unparseable titles stay refused so the host fallback runs.
 */
export function localPurposeChunks(
  purpose: NonNullable<GenerateOptions['purpose']>,
  messages: GenerateOptions['messages'],
  titlePrefix: () => string,
): StreamChunk[] {
  if (purpose === 'session-title') {
    const title = extractSessionTitlePlaceholder(
      messages ?? [],
      titlePrefix(),
    )
    if (title !== undefined) return textStopChunks(title)
  }
  return [errorFinishChunk(
    'unsupported_purpose',
    `acp: "${purpose}" is an auxiliary harness call, not a conversation turn — an ACP agent cannot serve it`,
  )]
}

/**
 * Answer an idle background-drain wake locally and arm the Antigravity echo
 * guard only when the yielded report actually matches the pending replay.
 */
export function consumeBackgroundWake(
  wake: BackgroundWake,
  agentId: string,
  late: LiveSession | undefined,
  hub: EventHub,
): StreamChunk[] {
  const text = wake.kind === 'report' ? wake.text : BACKGROUND_REPORT_LOST_TEXT
  // A replay of an Antigravity late report is about to reach the user: from
  // here the echo guard may swallow the SAME text the agent replays on the
  // next prompt. Only the step that actually yields the report records it —
  // a wake the FIFO skipped shows nothing, so its next replay must show the
  // old answer again (fail-open, never a double swallow).
  if (wake.kind === 'report' && late !== undefined) {
    const pending = late.pendingLateEcho
    if (pending !== undefined && pending.report === text) {
      // The guard key is the UNMARKED truncated prefix: the agent replays
      // the original answer, never our truncation marker. The record is
      // event-bound from here: the next turn's close retires it.
      late.lateEcho = { text: pending.guard, thought: pending.thought, at: Date.now() }
      late.pendingLateEcho = undefined
    }
  }
  if (wake.kind === 'lost') {
    hub.broadcast({
      type: 'agent/notice',
      agentId,
      level: 'info',
      text: 'acp: a background report wake arrived without its report; answering locally (the full output is in the ACP transcript view)',
    })
  }
  return textStopChunks(text)
}

/**
 * Build the attachment-resolver context for `selectForwardPrompt`, falling back
 * to reading absolute or workspace-relative paths from disk.
 */
export function buildAttachmentContext(
  resolver: unknown,
  workspaceRoot: string | undefined,
): { readFile(p: string): unknown; fileExists(p: string): boolean; fileSize(p: string): number | undefined } {
  const resolveCandidatePath = (p: string): string | undefined => {
    try {
      if (existsSync(p)) return p
      if (workspaceRoot !== undefined && !isAbsolutePath(p)) {
        const joined = join(workspaceRoot, p)
        if (existsSync(joined)) return joined
      }
    } catch {}
    return undefined
  }
  const defaultReadFile = (p: string): Buffer | undefined => {
    try {
      const target = resolveCandidatePath(p)
      if (target !== undefined) return readFileSync(target)
    } catch {}
    return undefined
  }
  const defaultFileExists = (p: string): boolean => resolveCandidatePath(p) !== undefined
  const defaultFileSize = (p: string): number | undefined => {
    try {
      const target = resolveCandidatePath(p)
      if (target !== undefined) return statSync(target).size
    } catch {}
    return undefined
  }
  const helpers = {
    readFile: (p: string) => {
      if (resolver && typeof (resolver as { readFile?: unknown }).readFile === 'function') {
        try {
          const res = (resolver as { readFile: (p: string) => unknown }).readFile(p)
          if (res !== undefined) return res
        } catch {}
      }
      return defaultReadFile(p)
    },
    fileExists: (p: string) => {
      if (resolver && typeof (resolver as { fileExists?: unknown }).fileExists === 'function') {
        try {
          if ((resolver as { fileExists: (p: string) => unknown }).fileExists(p) === true) return true
        } catch {}
      }
      return defaultFileExists(p)
    },
    fileSize: (p: string) => {
      if (resolver && typeof (resolver as { fileSize?: unknown }).fileSize === 'function') {
        try {
          const size = (resolver as { fileSize: (p: string) => unknown }).fileSize(p)
          if (typeof size === 'number' && Number.isFinite(size) && size >= 0) return size
        } catch {}
      }
      return defaultFileSize(p)
    },
  }
  return resolver !== undefined && typeof resolver === 'object' && resolver !== null
    ? Object.assign(Object.create(resolver), helpers)
    : helpers
}

export function buildPromptBlocks(
  replacementPartialText: string | undefined,
  content: readonly ForwardContentBlock[] | undefined,
  promptText: string,
  opts?: { embeddedContext?: boolean },
): ContentBlock[] {
  const handoff = localRepromptHandoff(replacementPartialText)
  if (content && content.length > 0) {
    const resolved = resolvePromptContentBlocks(content, opts?.embeddedContext === true) as ContentBlock[]
    return handoff === undefined ? resolved : [{ type: 'text' as const, text: handoff }, ...resolved]
  }
  return [{ type: 'text', text: composeLocalReprompt(replacementPartialText, promptText) }]
}

/**
 * Handle the resolved response of `AgentBridge.runPrompt` for a chat turn.
 * Preserves ordering invariants:
 * 1. `reclaimedTurnSeq` guard runs first.
 * 2. `holdDispatch` is decided before `adoptTurnRequestId`.
 * 3. `expireAmbientDrain` runs before `awaitAmbient`.
 */
export function settleChatPromptResponse(
  ctx: ChatPromptSettleContext,
  result: ChatPromptResult,
): void {
  const { agentId, session, turnGen, agyBaseline, controller, hub, tuning } = ctx
  if (session.reclaimedTurnSeq === turnGen) {
    session.reclaimedTurnSeq = undefined
    return
  }
  const responseMeta = codebuddyMetaOf({ _meta: result.meta })
  const refusal = result.stopReason === 'refusal' ? agentRefusalDetail(result.meta) : undefined
  const resolvedFailure = resolveAgyTurnFailureFromResponse(
    agentId,
    agyBaseline,
    result,
    result.stopReason !== 'cancelled' && (!controller.hasAgentProse || looksLikeAgyAuthExpiredReply(controller.handoffText)),
    hub,
  )
  const classified = applyRefusalFailure(resolvedFailure, session, hub, id => ctx.clearLastAuth(id))
  if (classified !== undefined) {
    settleClassifiedRefusal(outcome => controller.settle(outcome), classified)
    return
  }
  clearSessionRefusals(hub, session)
  // An answered prompt is the strongest login evidence there is
  // (it proves the credential the agent holds right now); the
  // note announces only on a CHANGE, so steady chatting is silent.
  // A CANCELLED turn is no evidence either way — the user stopped
  // it, possibly before the agent touched a credential — mirroring
  // the `shouldInspectDb` exclusion just above.
  if (resolvedFailure?.kind !== 'error' && result.stopReason !== 'cancelled') ctx.noteAuthenticated(session.agentId)
  if (resolvedFailure?.kind === 'error') {
    controller.settle({ kind: 'error', message: resolvedFailure.message, ...(resolvedFailure.code === undefined ? {} : { code: resolvedFailure.code }) })
    return
  }
  // A DETACHED-WORKER DRAIN: every dispatched worker already reported
  // and the drain that carries its report is imminent, so keep this
  // turn open for that last window (see `holdForBackgroundDispatch`).
  // A worker STILL RUNNING does NOT hold the turn: the user keeps
  // talking, and the worker's report lands in the transcript / NTR
  // view when it finishes (CodeBuddy's own "已派…" answer closes here).
  //
  // The decision comes BEFORE `adoptTurnRequestId`: adopting the id
  // would clear the updates the drain streamed while this turn's own id
  // was unknown, and those are exactly the ones the hold must fold.
  const holdDispatch = controller.detachedHoldWanted(tuning.backgroundHoldWorkerPhase === true)
    && lifecycleOf(session) === 'live'
    && result.stopReason !== 'cancelled'
  if (!holdDispatch && responseMeta?.conversationRequestId !== undefined) {
    // The response names the conversation turn it queued: an instant
    // answer that still carries one is a real (if silent) turn, and its
    // prose can be told apart from a background drain's.
    controller.adoptTurnRequestId(responseMeta.conversationRequestId)
  }
  // An announced drain that has shown NO sign of life for the staleness
  // window is over, even though nothing said so (CodeBuddy never sends
  // `session_end`). Keeping the record would make a later instant answer
  // with no conversation request id look steered, and hold a normal turn
  // open against a drain that is never coming back. RETIRE the id
  // first, so a late update or a response naming it is never adopted as
  // this session's own turn; then forget the record (the notice de-dupe
  // set with it) so this response settles normally.
  let active = activeDrain(session.drains)
  if (active !== undefined && Date.now() - active.lastActivityAt > tuning.ambientStaleMs) {
    expireAmbientDrain(session)
    active = undefined
  }
  if (holdDispatch) {
    // The response may name one run while an announcement named
    // another; the hold accepts both (see `BackgroundHold.acceptedIds`).
    controller.holdForBackgroundDispatch(
      result.stopReason,
      responseMeta?.conversationRequestId ?? responseMeta?.requestId,
    )
    return
  }
  // An instant answer with NO conversation request id, while the agent
  // announced a background drain this turn has not spoken into: the
  // prompt was folded into that drain (CodeBuddy's multitask). The
  // response is a formality — keep the turn open until the drain speaks.
  if (active !== undefined
    && lifecycleOf(session) === 'live'
    && result.stopReason !== 'cancelled'
    && responseMeta?.conversationRequestId === undefined
    && !controller.hasAgentProse) {
    controller.awaitAmbient(active.requestId, result.stopReason)
    return
  }
  // No ambient record to wait on, but a drain this session stopped
  // waiting on was retired moments ago: the run may have taken this
  // prompt WITHOUT re-announcing itself. The turn cannot be held open
  // (nothing names the drain), but a silent close must say the output
  // may be in the transcript instead of blaming the agent.
  if (active === undefined
    && result.stopReason !== 'cancelled'
    && responseMeta?.conversationRequestId === undefined
    && hasRecentRetiredAmbient(session, Math.max(tuning.ambientQuietMs * 2, RETIRED_AMBIENT_RECENT_MIN_MS))) {
    controller.noteRecentRetiredDrain()
  }
  controller.settle(result.stopReason === 'cancelled'
    ? { kind: 'cancelled', ...(result.usage !== undefined ? { usage: result.usage } : {}) }
    // A refusal carries the agent's own reason (`agentRefusalDetail`),
    // and the zero-output line quotes it: a quota was already settled
    // above as an error, so what reaches here is the agent declining
    // the work and saying why.
    : {
      kind: 'stop',
      stopReason: result.stopReason,
      ...(refusal !== undefined ? { refusal: refusal.message } : {}),
      ...(result.usage !== undefined ? { usage: result.usage } : {}),
    })
}

/** Handle a rejected `AgentBridge.runPrompt` call for a chat turn. */
export function settleChatPromptError(
  ctx: ChatPromptSettleContext,
  err: unknown,
): void {
  const { agentId, session, turnGen, agyBaseline, controller, hub } = ctx
  if (session.reclaimedTurnSeq === turnGen) {
    session.reclaimedTurnSeq = undefined
    return
  }
  const failure = resolveAgyTurnFailureFromRejection(agentId, agyBaseline, err, hub)
  const classified = applyRefusalFailure(failure, session, hub, id => ctx.clearLastAuth(id))
  if (classified !== undefined) {
    settleClassifiedRefusal(outcome => controller.settle(outcome), classified)
    return
  }
  const plain = plainErrorOf(failure)
  controller.settle({ kind: 'error', message: plain.message, ...(plain.code === undefined ? {} : { code: plain.code }) })
}
