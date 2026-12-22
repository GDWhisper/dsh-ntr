/**
 * ACP-agent advisor channel (stages 2 and 4, R13 / Q11): runs one review
 * attempt in a temporary ACP session on a configured agent, using the reviewed
 * session's workspace (`startSession(..., { extraRoots, alignSpawnCwd: true })`).
 *
 * Shared by native and NTR reviewed sessions: the trigger service supplies the
 * reviewed messages (NTR adds its uncommitted ACP transcript tail), while this
 * runner owns the candidate chain, hidden temp session and workspace snapshots.
 *
 * Only `agent_message_chunk` text is collected (thought chunks dropped),
 * `session/update` usage never reaches the reviewed session (the temp session
 * id is tracked as hidden and its SSE frames are suppressed), permission asks
 * are auto-answered through the session policy, and the session is always
 * closed afterwards (`closeSession`, which prunes the bridge). Read-only is a
 * prompt-only constraint; the before/after `git status --porcelain` snapshots
 * only make a workspace mutation visible in the log (R13).
 */

import type {
  AcpAdvisorCallLog,
  AcpAdvisorSettings,
  AcpDelegatePolicy,
  AcpEvent,
  AcpStartSessionOpts,
} from '../protocol.ts'
import {
  ADVISOR_ACP_CONTINUATION_NOTE,
  advisorAcpSystemPrompt,
  advisorConsultNote,
  advisorReviewNote,
  advisorToolSystemPrompt,
  advanceAdvisorDeltaCursor,
  advisorAnchorOf,
  buildAdvisorTranscript,
  extractCodebuddyUsage,
  isAbsolutePath,
  isChildSessionUpdate,
  parseAdvisorVerdict,
  parseCatalogOptions,
  prepareAdvisorDelta,
  initialAdvisorDeltaCursor,
  resolveAdvisorEffort,
  summarizeAdvisorWorkspaceStatusChange,
  type AdvisorMessageLike,
  type AdvisorRunKind,
  type AdvisorDeltaCursor,
  type DelegateLiveOptions,
} from '../impl.ts'
import { AdvisorAcpSessions, advisorSessionRestoreOf, type AdvisorAcpBinding, type AdvisorAcpSessionRestore } from './advisor-acp-session.ts'
import type { AcpAdvisorBindingStore } from './advisor-acp-store.ts'
import { advisorBindingFingerprint, advisorCandidateChain, advisorCandidateConfigured, advisorReviewedSessionId, type AcpCandidate } from './advisor-acp-selection.ts'
import { autoPolicyFor } from './delegate-service.ts'
import { isSingleSessionProtocolAgent } from './identity.ts'
import { ensureDefaultWorkspace } from './state-paths.ts'
import { chunkTextOf } from './turn-facts.ts'
import type {
  AdvisorSessionLike,
  AdvisorState,
  AttemptOutcome,
  ReviewProgress,
  SkipEntry,
} from './advisor-types.ts'

/** What the ACP advisor channel needs from the bridge (wired in `src/index.ts`). */
export interface AdvisorAcpPort {
  /** Cached per-model reasoning levels for one ACP agent (pure memory, never spawns). */
  modelReasoning?(agentId: string, modelValue?: string): { efforts: ReadonlyArray<{ id: string }> } | null | undefined
  /** Configured agent definition probe (absent id = not configured). */
  defOf?(agentId: string): { command?: string } | undefined
  startSession(agentId: string, cwd: string | undefined, opts?: AcpStartSessionOpts): Promise<{ sessionId: string; cwd: string }>
  setPermissionPolicy(sessionId: string, policy: AcpDelegatePolicy): void
  sessionOptions(sessionId: string): DelegateLiveOptions | undefined
  /** The agent-side ACP id behind a host-minted session id (persisted for later `session/load`). */
  acpSessionId?(sessionId: string): string | undefined
  setConfigOption(sessionId: string, configId: string, value: string): Promise<void>
  prompt(sessionId: string, text: string): Promise<{ turnId: string }>
  cancel(sessionId: string): Promise<void>
  closeSession(sessionId: string): Promise<void>
  transcript(sessionId: string, afterSeq?: number): { entries: Array<{ seq: number; update: unknown }> }
  /** Bring a parked hidden advisor session live (session/load) before its next prompt. */
  ensureLive?(sessionId: string, restore?: AdvisorAcpSessionRestore): Promise<void>
  /** Highest transcript seq right now; the attempt collects only seq > this baseline. */
  transcriptHead?(sessionId: string): number
  subscribe(sink: (event: AcpEvent) => void): () => void
  /** `git status --porcelain` snapshot; undefined for non-git / failure. */
  readWorkspaceStatus?(cwd: string | undefined, signal?: AbortSignal): Promise<string | undefined>
  /**
   * Optional shared per-agent serial queue (delegate's queue): non-A1 agents
   * must not run overlapping ACP sessions on one shared process.
   */
  serialize?<T>(agentId: string, command: string | undefined, signal: AbortSignal, task: () => Promise<T>): Promise<T>
}

export interface AdvisorAcpExecuteArgs {
  acp: AdvisorAcpPort
  session: AdvisorSessionLike
  state: AdvisorState
  kind: AdvisorRunKind
  settings: AcpAdvisorSettings
  controller: AbortController
  signal?: AbortSignal
  startedAt: number
  progress: ReviewProgress
  now: () => number
  emitLog: (log: AcpAdvisorCallLog, quiet: boolean) => void
  readWorkspaceDiff?: (cwd: string | undefined, signal?: AbortSignal) => Promise<string | undefined>
  /** Mark a temp session hidden from the browser SSE stream, then release it. */
  onSessionHidden?: (sessionId: string) => void
  onSessionVisible?: (sessionId: string) => void
  /** Called when the before/after workspace snapshots differ (R13). */
  onWorkspaceChanged?: (summary: string, candidate: { agentId: string; model: string }) => void
  /** Pre-built messages (NTR: host-derived history + live ACP tail); absent = session.deriveMessages(). */
  messages?: readonly AdvisorMessageLike[]
  /** Which reviewed session kind this is (part of the binding fingerprint). */
  sessionKind?: 'native' | 'ntr' | 'none'
  /** Explicit user-initiated connectivity check: no shared-workspace probing. */
  probe?: boolean
}

type AcpAttemptUsage = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

type AcpAttemptResult =
  | {
    kind: 'text'
    text: string
    effort?: string
    downgraded: boolean
    usage?: AcpAttemptUsage
    sessionId: string
    acpSessionId?: string
    cwd?: string
  }
  | { kind: 'model_unavailable'; reason: string }
  | { kind: 'provider_error'; reason: string }
  | { kind: 'stopped' }

interface AcpAttemptInput {
  port: AdvisorAcpPort
  candidate: AcpCandidate
  command?: string
  cwd: string | undefined
  prompt: string
  fromLock: boolean
  lockedEffort?: string | null
  requestedEffort?: string
  signal: AbortSignal
  isStopped: () => boolean
  onSessionHidden?: (sessionId: string) => void
  onSessionVisible?: (sessionId: string) => void
  onWorkspaceChanged?: (summary: string) => void
  /** Explicit connectivity probe: no shared-workspace status or diff reads. */
  probe?: boolean
  /** Existing hidden session binding to continue instead of creating a new one. */
  binding?: AdvisorAcpBinding
  /** Keep the hidden session on a clean ended answer (the caller then binds/drops it). */
  keepOnSuccess?: boolean
}

function isUnknownSessionError(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'unknown_session') return true
  return error instanceof Error && error.message.includes('unknown_session')
}

export class AcpAdvisorAcpRunner {
  private readonly queues = new Map<string, Promise<void>>()
  private readonly bindings: AdvisorAcpSessions

  constructor(store?: AcpAdvisorBindingStore) {
    this.bindings = new AdvisorAcpSessions(store)
  }

  /** Drop the reusable session bound to one reviewed host session (event-driven invalidation). */
  invalidate(session: AdvisorSessionLike): void {
    this.bindings.invalidate(session as object, advisorReviewedSessionId(session))
  }

  invalidateBySessionId(sessionId: string): void {
    this.bindings.dropBySessionId(sessionId)
  }

  /** Drop every binding naming one agent-side ACP session id of one agent (native delete fallback). */
  invalidateByAcpSessionId(agentId: string, acpSessionId: string): void {
    this.bindings.dropByAcpSessionId(agentId, acpSessionId)
  }

  invalidateByReviewedId(dshSessionId: string): void {
    this.bindings.dropByReviewedId(dshSessionId)
  }

  invalidateAgent(agentId: string): void {
    this.bindings.dropByAgentId(agentId)
  }

  invalidateAll(): void { this.bindings.invalidateAll() }

  /** Host teardown: forget in-process bindings without closing or erasing durable checkpoints. */
  detach(): void {
    const detached = this.bindings.detachAll()
    if (detached.length === 0) return
    const timer = setTimeout(() => { this.bindings.reapDetached(detached) }, 0)
    ;(timer as { unref?: () => void }).unref?.()
  }

  async execute(args: AdvisorAcpExecuteArgs): Promise<AttemptOutcome> {
    const { acp, session, state, kind, settings, controller, signal, startedAt, progress, now, emitLog } = args
    const isStopped = (): boolean => this.stopped(controller.signal, signal)
    if (isStopped()) return { kind: 'stopped' }
    if (settings.acp?.agentId === undefined || settings.acp.model === undefined) {
      return { kind: 'full_failure', outcome: 'model_unavailable', skips: [], detail: 'ACP advisor is not configured' }
    }
    const messages = args.messages ?? this.deriveMessages(session)
    const rawCwd = args.probe === true ? ensureDefaultWorkspace() : session.header?.cwd
    const cwd = typeof rawCwd === 'string' && rawCwd !== '' && isAbsolutePath(rawCwd) ? rawCwd : undefined
    let diffText: string | undefined
    if (args.readWorkspaceDiff !== undefined && args.probe !== true) {
      try {
        diffText = await args.readWorkspaceDiff(cwd, controller.signal)
      } catch { diffText = undefined }
    }
    if (isStopped()) return { kind: 'stopped' }
    const isConsult = kind === 'consult'
    const note = isConsult ? advisorConsultNote() : advisorReviewNote(kind)
    const system = `${isConsult
      ? advisorToolSystemPrompt(false, 'workspace-read')
      : advisorAcpSystemPrompt(settings.interventionMode)}\n\n${ADVISOR_ACP_CONTINUATION_NOTE}`
    const transcript = buildAdvisorTranscript({
      messages,
      systemPrompt: system,
      note,
      seesImages: false,
      diffText,
    })
    const prompt = `${system}\n\n${transcript.text}`
    const input = { included: transcript.included, omitted: transcript.omitted, diffIncluded: transcript.diffIncluded, imagesIncluded: transcript.imagesIncluded, imagesOmitted: transcript.imagesOmitted }
    const includedMessages = transcript.includedMessageIndices
      .map(index => messages[index])
      .filter((message): message is AdvisorMessageLike => message !== undefined)
    const canKeepFreshBinding = args.probe !== true && advisorAnchorOf(includedMessages) !== undefined
    const owner = session as object
    const reviewedSessionId = advisorReviewedSessionId(session)
    let binding = args.probe === true ? undefined : this.bindings.restore(owner, reviewedSessionId, acp, { messages, diffText }, args.onSessionVisible)
    if (binding !== undefined) {
      if (binding.restoredFromDisk === true && !advisorCandidateConfigured(settings, binding.agentId, binding.model)) {
        this.bindings.drop(binding)
        binding = undefined
      } else {
        try { args.onSessionHidden?.(binding.sessionId) } catch { /* best effort */ }
      }
    }
    const preferred = binding?.restoredFromDisk === true ? { agentId: binding.agentId, model: binding.model } : undefined
    const chain = advisorCandidateChain(settings, state, preferred)
    if (chain.length === 0) {
      return { kind: 'full_failure', outcome: 'model_unavailable', skips: [], detail: 'no ACP advisor configured' }
    }
    let lastFailure: 'model_unavailable' | 'provider_error' = 'model_unavailable'
    let lastModel: { provider: string; model: string } | undefined
    for (let index = 0; index < chain.length; index += 1) {
      if (isStopped()) return { kind: 'stopped' }
      const candidate = chain[index]
      const candidateLog = { provider: candidate.agentId, model: candidate.model }
      lastModel = candidateLog
      progress.lastModel = candidateLog
      const moreCandidates = index < chain.length - 1
      const stateLocked = state.acpLock !== undefined
        && state.acpLock.agentId === candidate.agentId
        && state.acpLock.model === candidate.model
      // A restored binding's candidate is only a preference for this attempt.
      // The real lock is installed after a clean success, so a failed resume
      // or a changed fingerprint cannot strand the session on an old candidate.
      let restoredLock = state.acpLock === undefined
        && binding?.restoredFromDisk === true
        && binding.agentId === candidate.agentId
        && binding.model === candidate.model
      const definition = acp.defOf?.(candidate.agentId) ?? null
      const effortKey = restoredLock
        ? (binding?.effort ?? null)
        : stateLocked ? (state.acpLock?.effort ?? null) : (settings.reasoningEffort ?? null)
      const fingerprint = advisorBindingFingerprint({ candidate, effortKey, settings, kind, cwd, sessionKind: args.sessionKind, definition })
      if (binding !== undefined && binding.fingerprint !== fingerprint) {
        this.bindings.drop(binding)
        binding = undefined
        restoredLock = false
      }
      if (binding !== undefined && typeof acp.ensureLive === 'function') {
        try {
          await acp.ensureLive(binding.sessionId, advisorSessionRestoreOf(binding))
        } catch {
          // A parked session that cannot be resumed is not a failed candidate:
          // discard it and fall through to a fresh full-snapshot session below.
          this.bindings.drop(binding)
          binding = undefined
        }
        if (isStopped()) return { kind: 'stopped' }
      }
      if (binding !== undefined && !this.bindings.forget(binding)) {
        // The old checkpoint could not be invalidated. Never send a delta on
        // top of it: close the old session and rebuild from a full snapshot.
        this.bindings.drop(binding)
        binding = undefined
      }
      let attemptPrompt = prompt
      let attemptInput = input
      let deltaCursor: AdvisorDeltaCursor | undefined
      if (binding !== undefined) {
        const plan = prepareAdvisorDelta({ messages, systemPrompt: system, note, diffText, seesImages: false, cursor: binding.cursor })
        if (plan.kind === 'reset') {
          this.bindings.drop(binding)
          binding = undefined
        } else {
          attemptPrompt = plan.prompt
          attemptInput = plan.stats
          deltaCursor = plan.cursor
        }
      }
      const fromLock = stateLocked || (restoredLock && binding !== undefined)
      const lockedEffort = stateLocked ? state.acpLock?.effort : restoredLock && binding !== undefined ? binding.effort : undefined
      let attempt: AcpAttemptResult
      try {
        attempt = await this.runAttempt({
          port: acp,
          candidate,
          cwd,
          prompt: attemptPrompt,
          fromLock,
          lockedEffort,
          requestedEffort: settings.reasoningEffort,
          signal: controller.signal,
          isStopped,
          ...(args.onSessionHidden === undefined ? {} : { onSessionHidden: args.onSessionHidden }),
          ...(args.onSessionVisible === undefined ? {} : { onSessionVisible: args.onSessionVisible }),
          onWorkspaceChanged: summary => {
            try { args.onWorkspaceChanged?.(summary, candidate) } catch { /* logging must not break review */ }
          },
          ...(args.probe === true ? { probe: true } : {}),
          ...(binding === undefined ? {} : { binding }),
          keepOnSuccess: binding !== undefined || canKeepFreshBinding,
        })
      } catch (error) {
        attempt = isStopped() ? { kind: 'stopped' } : { kind: 'provider_error', reason: this.describeError(error) }
      }
      if (attempt.kind === 'stopped') {
        if (binding !== undefined) this.bindings.drop(binding)
        return { kind: 'stopped' }
      }
      if (attempt.kind === 'model_unavailable') {
        if (binding !== undefined) this.bindings.drop(binding)
        lastFailure = 'model_unavailable'
        if (moreCandidates) {
          progress.skips.push({ candidate: candidateLog, outcome: 'model_unavailable', reason: attempt.reason })
          continue
        }
        break
      }
      if (attempt.kind === 'provider_error') {
        if (binding !== undefined) this.bindings.drop(binding)
        lastFailure = 'provider_error'
        if (moreCandidates) {
          progress.skips.push({ candidate: candidateLog, outcome: 'provider_error', reason: attempt.reason })
          continue
        }
        break
      }
      if (isStopped()) {
        if (binding !== undefined) this.bindings.drop(binding)
        else await this.closeStoppedSuccess(acp, attempt.sessionId, args.onSessionVisible)
        return { kind: 'stopped' }
      }
      if (binding !== undefined && (binding.retired || this.bindings.get(owner, reviewedSessionId) !== binding)) {
        return { kind: 'stopped' }
      }
      let activeBinding = binding
      const acpSessionId = attempt.acpSessionId ?? acp.acpSessionId?.(attempt.sessionId)
      const sessionCwd = attempt.cwd ?? binding?.cwd
      if (activeBinding === undefined && args.probe !== true) {
        const cursor = initialAdvisorDeltaCursor({ messages, diffText, prompt: attemptPrompt, replyText: attempt.text, includedMessageIndices: transcript.includedMessageIndices })
        if (cursor !== undefined) {
          activeBinding = {
            owner,
            ...(reviewedSessionId === undefined ? {} : { reviewedSessionId }),
            sessionId: attempt.sessionId,
            ...(acpSessionId === undefined ? {} : { acpSessionId }),
            ...(sessionCwd === undefined ? {} : { cwd: sessionCwd }),
            agentId: candidate.agentId,
            model: candidate.model,
            effort: attempt.effort ?? null,
            fingerprint: advisorBindingFingerprint({ candidate, effortKey: attempt.effort ?? null, settings, kind, cwd, sessionKind: args.sessionKind, definition }),
            cursor,
            port: acp,
            ...(args.onSessionVisible === undefined ? {} : { onSessionVisible: args.onSessionVisible }),
            busy: false,
            retired: false,
          }
        }
      }
      const verdict = isConsult ? undefined : parseAdvisorVerdict(attempt.text)
      if (verdict !== undefined && (verdict.kind === 'empty' || verdict.kind === 'malformed')) {
        // Strict verdict protocol: protocol errors fail open, are logged,
        // never injected and never auto-retried on another candidate.
        if (activeBinding !== undefined) this.bindings.drop(activeBinding)
        return {
          kind: 'full_failure',
          outcome: 'protocol_error',
          ...(lastModel === undefined ? {} : { lastModel }),
          skips: progress.skips,
          detail: verdict.kind === 'empty' ? 'protocol error: empty answer' : `protocol error: ${verdict.reason}`,
        }
      }
      if (isConsult && attempt.text.trim() === '') {
        if (activeBinding !== undefined) this.bindings.drop(activeBinding)
        return {
          kind: 'full_failure',
          outcome: 'protocol_error',
          ...(lastModel === undefined ? {} : { lastModel }),
          skips: progress.skips,
          detail: 'protocol error: empty answer',
        }
      }
      // Success: skipped fallbacks become perceptible, then the outcome log
      // (advice delivery is logged only after the service actually delivers it).
      this.flushSkips(progress.skips, startedAt, emitLog, now)
      if (!fromLock && attempt.downgraded) {
        emitLog({
          outcome: verdict?.kind === 'no_concerns' ? 'no_concerns' : 'advice',
          durationMs: Math.max(0, now() - startedAt),
          provider: candidate.agentId,
          model: candidate.model,
          detail: `reasoning effort fallback: ${settings.reasoningEffort ?? ''} → ${attempt.effort ?? 'model default'}`,
        }, false)
      }
      state.acpLock = {
        agentId: candidate.agentId,
        model: candidate.model,
        effort: attempt.effort === undefined ? null : attempt.effort,
      }
      if (activeBinding !== undefined) {
        if (deltaCursor !== undefined) activeBinding.cursor = advanceAdvisorDeltaCursor(deltaCursor, attempt.text)
        activeBinding.fingerprint = advisorBindingFingerprint({ candidate, effortKey: attempt.effort ?? null, settings, kind, cwd, sessionKind: args.sessionKind, definition })
        if (acpSessionId !== undefined) activeBinding.acpSessionId = acpSessionId
        if (sessionCwd !== undefined) activeBinding.cwd = sessionCwd
        activeBinding.effort = attempt.effort ?? null
        activeBinding.busy = false
        delete activeBinding.restoredFromDisk
        this.bindings.put(owner, activeBinding)
      }
      const durationMs = Math.max(0, now() - startedAt)
      if (verdict?.kind === 'no_concerns') {
        emitLog({
          outcome: 'no_concerns',
          durationMs,
          ...(attempt.usage?.inputTokens === undefined ? {} : { inputTokens: attempt.usage.inputTokens }),
          ...(attempt.usage?.outputTokens === undefined ? {} : { outputTokens: attempt.usage.outputTokens }),
          ...(attempt.usage?.cacheReadTokens === undefined ? {} : { cacheReadTokens: attempt.usage.cacheReadTokens }),
          ...(attempt.usage?.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: attempt.usage.cacheWriteTokens }),
          provider: candidate.agentId,
          model: candidate.model,
        }, true)
        return {
          kind: 'success',
          meta: {
            provider: candidate.agentId,
            model: candidate.model,
            durationMs,
            ...(attempt.usage?.inputTokens === undefined ? {} : { inputTokens: attempt.usage.inputTokens }),
            ...(attempt.usage?.outputTokens === undefined ? {} : { outputTokens: attempt.usage.outputTokens }),
            ...(attempt.usage?.cacheReadTokens === undefined ? {} : { cacheReadTokens: attempt.usage.cacheReadTokens }),
            ...(attempt.usage?.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: attempt.usage.cacheWriteTokens }),
            ...(attempt.effort === undefined ? {} : { effort: attempt.effort }),
            input: attemptInput,
          },
        }
      }
      return {
        kind: 'success',
        advice: verdict === undefined ? attempt.text.trim() : verdict.text,
        meta: {
          provider: candidate.agentId,
          model: candidate.model,
          durationMs,
          ...(attempt.usage?.inputTokens === undefined ? {} : { inputTokens: attempt.usage.inputTokens }),
          ...(attempt.usage?.outputTokens === undefined ? {} : { outputTokens: attempt.usage.outputTokens }),
          ...(attempt.usage?.cacheReadTokens === undefined ? {} : { cacheReadTokens: attempt.usage.cacheReadTokens }),
          ...(attempt.usage?.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: attempt.usage.cacheWriteTokens }),
          ...(attempt.effort === undefined ? {} : { effort: attempt.effort }),
          input: attemptInput,
        },
      }
    }
    if (isStopped()) return { kind: 'stopped' }
    return {
      kind: 'full_failure',
      outcome: lastFailure,
      ...(lastModel === undefined ? {} : { lastModel }),
      skips: progress.skips,
    }
  }

  private async runAttempt(input: AcpAttemptInput): Promise<AcpAttemptResult> {
    const candidate = input.candidate
    const def = input.port.defOf?.(candidate.agentId)
    if (input.port.defOf !== undefined && def === undefined) {
      return { kind: 'model_unavailable', reason: `agent "${candidate.agentId}" is not configured` }
    }
    const task = (): Promise<AcpAttemptResult> => this.attempt({ ...input, ...(def?.command === undefined ? {} : { command: def.command }) })
    try {
      return await this.serialize(input.port, candidate.agentId, def?.command, input.signal, task)
    } catch (error) {
      if (input.isStopped()) return { kind: 'stopped' }
      return { kind: 'provider_error', reason: this.describeError(error) }
    }
  }

  private async attempt(input: AcpAttemptInput): Promise<AcpAttemptResult> {
    const { port, candidate, cwd, prompt, binding } = input
    if (input.isStopped()) {
      if (binding !== undefined) this.bindings.drop(binding)
      return { kind: 'stopped' }
    }
    const beforeStatus = input.probe === true ? undefined : await this.readStatus(port, cwd, input.signal)
    if (input.isStopped()) {
      if (binding !== undefined) this.bindings.drop(binding)
      return { kind: 'stopped' }
    }
    let sessionId: string | undefined = binding?.sessionId
    let acpSessionId: string | undefined = binding?.acpSessionId
    let sessionCwd: string | undefined = binding?.cwd
    let hadSession = binding !== undefined
    let hidden = binding !== undefined
    let closed = false
    let closedClean = false
    let promptSent = false
    let keep = false
    let startSeq = 0
    let text = ''
    let effort: string | undefined
    let downgraded = false
    const usage = new Map<string, AcpAttemptUsage>()
    let outcome = 'pending' as 'pending' | 'ended' | 'aborted' | 'failure'
    let failureDetail: string | undefined
    let stopReason: string | undefined
    let turnError: string | undefined
    let resolveEnd!: () => void
    const endSignal = new Promise<void>(resolve => { resolveEnd = resolve })
    const settle = (cause: 'ended' | 'aborted' | 'failure', detail?: string): void => {
      if (outcome !== 'pending') return
      outcome = cause
      if (detail !== undefined) failureDetail = detail
      resolveEnd()
    }
    const reveal = (): void => {
      if (!hidden || sessionId === undefined) return
      hidden = false
      try { input.onSessionVisible?.(sessionId) } catch { /* ignore */ }
    }
    const closeVisible = async (): Promise<boolean> => {
      if (closed) return closedClean
      if (sessionId === undefined) return false
      closed = true
      if (outcome !== 'ended' && promptSent) {
        try { await port.cancel(sessionId) } catch { /* the close below still runs */ }
      }
      try {
        await port.closeSession(sessionId)
        closedClean = true
      } catch (error) {
        // A session the manager already dropped is cleanly gone; any other
        // close failure leaves the record behind, so keep it hidden.
        closedClean = isUnknownSessionError(error)
      }
      return closedClean
    }
    const checkWorkspace = async (): Promise<void> => {
      if (!hadSession || beforeStatus === undefined || cwd === undefined) return
      const afterStatus = await this.readStatus(port, cwd, input.signal)
      if (afterStatus === undefined) return
      const summary = summarizeAdvisorWorkspaceStatusChange(beforeStatus, afterStatus)
      if (summary !== undefined) {
        try { input.onWorkspaceChanged?.(summary) } catch { /* logging must not break review */ }
      }
    }
    const finishVisibility = async (): Promise<void> => {
      const clean = await closeVisible().catch(() => false)
      if (clean) reveal()
      await checkWorkspace()
    }
    try {
      if (binding === undefined) {
        try {
          const started = await port.startSession(candidate.agentId, cwd, {
            extraRoots: cwd === undefined ? [] : [cwd],
            alignSpawnCwd: true,
            hidden: true,
          })
          sessionId = started.sessionId
          sessionCwd = started.cwd
          acpSessionId = port.acpSessionId?.(sessionId) ?? acpSessionId
          hadSession = true
          hidden = true
          try { input.onSessionHidden?.(sessionId) } catch { /* ignore */ }
        } catch (error) {
          return { kind: 'provider_error', reason: this.describeError(error) }
        }
      } else {
        try {
          // The pre-delta check already revived the session; only re-resume if
          // an idle release parked it again while the workspace status read ran.
          if (typeof port.ensureLive === 'function' && port.sessionOptions(binding.sessionId) === undefined) {
            await port.ensureLive(binding.sessionId, advisorSessionRestoreOf(binding))
          }
        } catch (error) {
          return { kind: 'provider_error', reason: this.describeError(error) }
        }
        acpSessionId = binding.acpSessionId ?? port.acpSessionId?.(binding.sessionId) ?? acpSessionId
        sessionCwd = binding.cwd ?? sessionCwd
        try { input.onSessionHidden?.(binding.sessionId) } catch { /* idempotent hidden set */ }
      }
      if (input.isStopped()) return { kind: 'stopped' }
      if (sessionId === undefined) {
        return { kind: 'provider_error', reason: 'acp advisor: hidden session did not start' }
      }
      try {
        port.setPermissionPolicy(sessionId, autoPolicyFor(candidate.agentId, input.command))
      } catch (error) {
        return { kind: 'provider_error', reason: this.describeError(error) }
      }
      let live = port.sessionOptions(sessionId)
      const modelSelector = parseCatalogOptions(live?.configOptions).model
      if (modelSelector === undefined) {
        return { kind: 'model_unavailable', reason: `agent "${candidate.agentId}" does not publish model selection` }
      }
      if (modelSelector.choices.length > 0 && !modelSelector.choices.some(choice => choice.value === candidate.model)) {
        return { kind: 'model_unavailable', reason: `agent "${candidate.agentId}" does not offer model "${candidate.model}"` }
      }
      try {
        await port.setConfigOption(sessionId, modelSelector.configId, candidate.model)
      } catch (error) {
        return { kind: 'provider_error', reason: this.describeError(error) }
      }
      if (input.isStopped()) return { kind: 'stopped' }
      live = port.sessionOptions(sessionId) ?? live
      const thoughtSelector = parseCatalogOptions(live?.configOptions).thought
      if (input.fromLock) {
        const locked = input.lockedEffort
        if (locked === null || locked === undefined) {
          effort = undefined
        } else if (thoughtSelector !== undefined
          && (thoughtSelector.choices.length === 0 || thoughtSelector.choices.some(choice => choice.value === locked))) {
          effort = locked
          try {
            await port.setConfigOption(sessionId, thoughtSelector.configId, locked)
          } catch (error) {
            return { kind: 'provider_error', reason: this.describeError(error) }
          }
        } else {
          // The locked level is no longer offered: fall back to the model default
          // (and the success path clears the lock's effort).
          effort = undefined
        }
      } else {
        const resolved = resolveAdvisorEffort(input.requestedEffort, thoughtSelector?.choices.map(choice => choice.value) ?? [])
        effort = resolved.effort
        downgraded = resolved.downgraded
        if (effort !== undefined) {
          if (thoughtSelector === undefined
            || (thoughtSelector.choices.length > 0 && !thoughtSelector.choices.some(choice => choice.value === effort))) {
            effort = undefined
            downgraded = true
          } else {
            try {
              await port.setConfigOption(sessionId, thoughtSelector.configId, effort)
            } catch (error) {
              return { kind: 'provider_error', reason: this.describeError(error) }
            }
          }
        }
      }
      if (input.isStopped()) return { kind: 'stopped' }
      startSeq = this.transcriptHead(port, sessionId)
      const seenSeq = new Set<number>()
      let anonymousUsage = 0
      const collect = (seq: number, update: unknown): void => {
        if (seq <= startSeq) return
        if (seenSeq.has(seq)) return
        seenSeq.add(seq)
        if (update === null || typeof update !== 'object') return
        const row = update as Record<string, unknown>
        if (row.sessionUpdate === 'agent_message_chunk') {
          if (isChildSessionUpdate(update)) return
          const chunk = chunkTextOf(row.content)
          if (chunk !== '') text += chunk
          return
        }
        if (row.sessionUpdate === 'usage_update') {
          if (isChildSessionUpdate(update)) return
          const extracted = extractCodebuddyUsage(row)
          if (extracted === undefined) return
          const key = extracted.messageId ?? `#${String(++anonymousUsage)}`
          usage.set(key, {
            inputTokens: extracted.usage.inputTokens,
            outputTokens: extracted.usage.outputTokens,
            ...(extracted.usage.cacheReadTokens === undefined ? {} : { cacheReadTokens: extracted.usage.cacheReadTokens }),
            ...(extracted.usage.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: extracted.usage.cacheWriteTokens }),
          })
        }
      }
      const unsubscribe = port.subscribe(event => {
        if (sessionId === undefined) return
        if (event.type === 'session/update') {
          if (event.sessionId === sessionId) collect(event.seq, event.update)
          return
        }
        if (event.type === 'turn/end') {
          if (event.sessionId !== sessionId || outcome !== 'pending') return
          stopReason = event.stopReason
          turnError = event.error
          settle('ended')
          return
        }
        if (event.type === 'session/closed' && event.sessionId === sessionId) {
          settle('failure', 'session closed')
        }
      })
      const onAbort = (): void => {
        settle('aborted')
        // Drop now, synchronously: the review layer clears inflight before
        // this attempt's promise settles, so the next review must not find
        // this (possibly consumed) session still bound.
        if (binding !== undefined) this.bindings.drop(binding)
      }
      input.signal.addEventListener('abort', onAbort, { once: true })
      try {
        if (input.signal.aborted) onAbort()
        if (outcome === 'pending') {
          if (binding !== undefined) binding.busy = true
          promptSent = true
          void port.prompt(sessionId, prompt).then(
            () => {},
            (error: unknown) => { settle('failure', this.describeError(error)) },
          )
        }
        await endSignal
      } finally {
        unsubscribe()
        input.signal.removeEventListener('abort', onAbort)
      }
      if (outcome === 'ended' && text === '') {
        try {
          const dump = port.transcript(sessionId, startSeq)
          for (const entry of dump.entries) collect(entry.seq, entry.update)
        } catch { /* fail-open: the verdict parser reports the empty answer */ }
      }
      if (input.isStopped()) return { kind: 'stopped' }
      if (outcome === 'aborted') return { kind: 'stopped' }
      if (outcome === 'ended') {
        if (turnError !== undefined || stopReason === 'cancelled') {
          return { kind: 'provider_error', reason: turnError ?? 'ACP turn cancelled' }
        }
        const tokens = this.usageTotals(usage)
        keep = input.keepOnSuccess === true
        return {
          kind: 'text',
          text,
          ...(effort === undefined ? {} : { effort }),
          downgraded,
          ...(tokens === undefined ? {} : { usage: tokens }),
          sessionId,
          ...(acpSessionId === undefined ? {} : { acpSessionId }),
          ...(sessionCwd === undefined ? {} : { cwd: sessionCwd }),
        }
      }
      return { kind: 'provider_error', reason: failureDetail ?? 'ACP prompt failed' }
    } finally {
      if (binding !== undefined) binding.busy = false
      if (keep) {
        await checkWorkspace().catch(() => undefined)
      } else if (binding !== undefined) {
        this.bindings.drop(binding)
        await checkWorkspace().catch(() => undefined)
      } else {
        await finishVisibility().catch(() => undefined)
      }
    }
  }

  private async readStatus(port: AdvisorAcpPort, cwd: string | undefined, signal?: AbortSignal): Promise<string | undefined> {
    if (cwd === undefined || typeof port.readWorkspaceStatus !== 'function') return undefined
    try {
      return await port.readWorkspaceStatus(cwd, signal)
    } catch {
      return undefined
    }
  }

  /** A first success kept its hidden session, but the turn was stopped before it could be bound. */
  private async closeStoppedSuccess(
    port: AdvisorAcpPort,
    sessionId: string,
    onVisible?: (sessionId: string) => void,
  ): Promise<void> {
    let gone = false
    try {
      await port.closeSession(sessionId)
      gone = true
    } catch (error) {
      gone = isUnknownSessionError(error)
    }
    if (!gone) return
    try { onVisible?.(sessionId) } catch { /* visibility callback is best effort */ }
  }

  /** The seq watermark before this attempt starts (a reused transcript keeps old entries). */
  private transcriptHead(port: AdvisorAcpPort, sessionId: string): number {
    try {
      if (typeof port.transcriptHead === 'function') return port.transcriptHead(sessionId)
      let head = 0
      for (const entry of port.transcript(sessionId, 0).entries) head = Math.max(head, entry.seq)
      return head
    } catch {
      return 0
    }
  }

  private async serialize<T>(
    port: AdvisorAcpPort,
    agentId: string,
    command: string | undefined,
    signal: AbortSignal,
    task: () => Promise<T>,
  ): Promise<T> {
    if (typeof port.serialize === 'function') return port.serialize(agentId, command, signal, task)
    if (isSingleSessionProtocolAgent({ id: agentId, command })) return task()
    const previous = this.queues.get(agentId) ?? Promise.resolve()
    const execution = (async () => {
      await this.waitQueued(previous, signal)
      return await task()
    })()
    const tail = execution.then(() => {}, () => {})
    this.queues.set(agentId, tail)
    void tail.then(() => { if (this.queues.get(agentId) === tail) this.queues.delete(agentId) })
    return await execution
  }

  private async waitQueued(previous: Promise<void>, signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw new Error('acp advisor: aborted while queued')
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => { reject(new Error('acp advisor: aborted while queued')) }
      signal.addEventListener('abort', onAbort, { once: true })
      const done = (): void => { signal.removeEventListener('abort', onAbort); resolve() }
      previous.then(done, done)
    })
  }

  private usageTotals(
    usage: Map<string, AcpAttemptUsage>,
  ): AcpAttemptUsage | undefined {
    if (usage.size === 0) return undefined
    let inputTokens = 0
    let outputTokens = 0
    let cacheReadTokens: number | undefined
    let cacheWriteTokens: number | undefined
    for (const entry of usage.values()) {
      inputTokens += entry.inputTokens
      outputTokens += entry.outputTokens
      if (entry.cacheReadTokens !== undefined) cacheReadTokens = (cacheReadTokens ?? 0) + entry.cacheReadTokens
      if (entry.cacheWriteTokens !== undefined) cacheWriteTokens = (cacheWriteTokens ?? 0) + entry.cacheWriteTokens
    }
    return {
      inputTokens,
      outputTokens,
      ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
      ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
    }
  }

  private flushSkips(
    skips: SkipEntry[],
    startedAt: number,
    emitLog: (log: AcpAdvisorCallLog, quiet: boolean) => void,
    now: () => number,
  ): void {
    for (const skip of skips) {
      emitLog({
        outcome: skip.outcome,
        durationMs: Math.max(0, now() - startedAt),
        provider: skip.candidate.provider,
        model: skip.candidate.model,
        detail: `skipped: ${skip.reason}`,
      }, false)
    }
    skips.length = 0
  }

  private stopped(reviewSignal: AbortSignal, turnSignal: AbortSignal | undefined): boolean {
    return reviewSignal.aborted || turnSignal?.aborted === true
  }

  private deriveMessages(session: AdvisorSessionLike): readonly AdvisorMessageLike[] {
    try {
      if (typeof session.deriveMessages !== 'function') return []
      const messages = session.deriveMessages()
      return Array.isArray(messages) ? messages : []
    } catch {
      return []
    }
  }

  private describeError(error: unknown): string {
    if (error instanceof Error) return error.message
    return typeof error === 'string' ? error : 'unknown error'
  }
}
