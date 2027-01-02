/**
 * Native-model advisor channel (stage 1): one `ctx.get('llm').stream` review
 * pass over the ordered candidate chain.
 *
 * Physical read-only (no tools are ever passed), with the model/effort lock
 * (D18) and buffered per-model skip lines (R5). The trigger service owns the
 * timeout race, overlay frames and outcome logs; this module owns one channel's
 * attempt loop.
 */

import type { AcpAdvisorCallLog, AcpAdvisorSettings } from '../protocol.ts'
import {
  ADVISOR_DEFAULT_CONTEXT_WINDOW,
  ADVISOR_REQUEST_MAX_BYTES,
  advisorConsultNote,
  advisorReviewNote,
  advisorSystemPrompt,
  advisorToolSystemPrompt,
  buildAdvisorTranscript,
  estimateAdvisorTokens,
  parseAdvisorVerdict,
  resolveAdvisorEffort,
  type AdvisorBlockLike,
  type AdvisorMessageLike,
  type AdvisorRunKind,
  type AdvisorTranscriptResult,
} from '../impl.ts'
import type {
  AdvisorLlmLike,
  AdvisorLlmModelInfoLike,
  AdvisorSessionLike,
  AdvisorState,
  AttemptOutcome,
  ReviewProgress,
  SkipEntry,
} from './advisor-types.ts'

export interface AdvisorNativeExecuteArgs {
  llm: AdvisorLlmLike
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
  /** Pre-built messages (NTR: host-derived history + live ACP tail); absent = session.deriveMessages(). */
  messages?: readonly AdvisorMessageLike[]
  /** Explicit user-initiated connectivity check: skip workspace snapshots. */
  probe?: boolean
}

interface AdvisorBuiltRequest {
  system: string
  transcript: AdvisorTranscriptResult
  content: unknown[]
}

interface AdvisorStreamAttempt {
  ok: boolean
  text: string
  error?: string
  code?: string
  status?: number
  aborted?: boolean
  usage: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number }
}

/** Only a payload this large can plausibly trip a gateway's size limit (half the request cap). */
const RETRY_MIN_PAYLOAD_BYTES = Math.floor(ADVISOR_REQUEST_MAX_BYTES / 2)
/** Stable host failure codes that sending less can never fix (substring match: providers add suffixes). */
const NON_RETRYABLE_CODE = /AUTH|QUOTA|RATE_LIMIT|CREDENTIAL|SIGN_IN|TOKEN_INVALID|ABORTED|NO_ADAPTER|UNKNOWN_MODEL|MODEL_UNSUPPORTED|INVALID_MODEL|HTTP_(?:401|402|403|429)(?![0-9])/i
const NON_RETRYABLE_STATUS: readonly number[] = [401, 402, 403, 429]
/** Quota, rate-limit and auth wording across providers (EN + CN); such failures never retry. */
const NON_RETRYABLE_MESSAGE = new RegExp([
  '(?:http|status|error|code)[^a-z0-9]{0,4}(?:401|402|403|429)',
  'unauthori[sz]ed',
  'unauthenticated',
  'authenticat',
  'authoriz',
  '\\bauth\\b',
  'credential',
  'api[\\s_-]?key',
  'sign[\\s_-]?in',
  'throttl',
  'payment',
  'billing',
  'credit',
  'quota',
  'rate[\\s_-]?limit',
  'too many requests',
  'insufficient[\\s_-]+(?:quota|balance|credits?|funds?)',
  'usage[\\s_-]+limit',
  'balance[\\s_-]+(?:exhausted|depleted|insufficient|too low)',
  'out of (?:budget|credits?|quota)',
  'forbidden',
  '额度|余额|积分|限流|频率|频繁|配额|欠费',
].join('|'), 'i')
/** Provider failure text can be a whole HTML page; keep logs and SSE frames bounded. */
const FAILURE_DETAIL_MAX = 500

/** The text-only retry halves the resolved window so an optimistic text estimate also gets headroom. */
function retryContextWindow(contextWindow: number | undefined): number {
  const window = typeof contextWindow === 'number' && Number.isFinite(contextWindow) && contextWindow > 0
    ? Math.floor(contextWindow)
    : ADVISOR_DEFAULT_CONTEXT_WINDOW
  return Math.max(1, Math.floor(window / 2))
}

function retryableImageFailure(attempt: AdvisorStreamAttempt): boolean {
  if (attempt.aborted === true) return false
  if (attempt.code !== undefined && NON_RETRYABLE_CODE.test(attempt.code)) return false
  if (attempt.status !== undefined && NON_RETRYABLE_STATUS.includes(attempt.status)) return false
  return !NON_RETRYABLE_MESSAGE.test(attempt.error ?? '')
}

function truncateDetail(text: string): string {
  if (text.length <= FAILURE_DETAIL_MAX) return text
  const chars = Array.from(text)
  return chars.length <= FAILURE_DETAIL_MAX
    ? text
    : `${chars.slice(0, FAILURE_DETAIL_MAX - 1).join('')}…`
}

/** Failure text for logs: `[code|HTTP status] message`, truncated to a bounded length. */
function failureDetail(attempt: AdvisorStreamAttempt): string {
  const message = attempt.error ?? 'provider error'
  const label = attempt.status !== undefined ? `HTTP ${String(attempt.status)}` : attempt.code
  return truncateDetail(label === undefined ? message : `[${label}] ${message}`)
}

export class AcpAdvisorNativeRunner {
  async execute(args: AdvisorNativeExecuteArgs): Promise<AttemptOutcome> {
    const { llm, session, state, kind, settings, controller, signal, startedAt, progress, now, emitLog } = args
    const isStopped = (): boolean => this.stopped(controller.signal, signal)
    if (isStopped()) return { kind: 'stopped' }
    const messages = args.messages ?? this.deriveMessages(session)
    let diffText: string | undefined
    if (args.readWorkspaceDiff !== undefined && args.probe !== true) {
      try {
        const cwd = typeof session.header?.cwd === 'string' ? session.header.cwd : undefined
        diffText = await args.readWorkspaceDiff(cwd, controller.signal)
      } catch { diffText = undefined }
    }
    if (isStopped()) return { kind: 'stopped' }
    const chain = this.candidateChain(settings, state)
    if (chain.length === 0) {
      return { kind: 'full_failure', outcome: 'model_unavailable', skips: [], detail: 'no advisor model configured' }
    }
    let lastFailure: 'model_unavailable' | 'provider_error' = 'model_unavailable'
    let lastModel: { provider: string; model: string } | undefined
    let lastDetail: string | undefined
    for (let index = 0; index < chain.length; index += 1) {
      if (isStopped()) return { kind: 'stopped' }
      const candidate = chain[index]
      lastModel = { provider: candidate.provider, model: candidate.model }
      progress.lastModel = lastModel
      const moreCandidates = index < chain.length - 1
      const fromLock = state.lock !== undefined
        && state.lock.provider === candidate.provider
        && state.lock.model === candidate.model
      // 1. Resolve model metadata (window, efforts, image modality).
      let info: AdvisorLlmModelInfoLike | undefined
      if (typeof llm.resolveModelInfo === 'function') {
        try {
          info = await llm.resolveModelInfo(candidate.provider, candidate.model, controller.signal)
        } catch (error) {
          if (isStopped()) return { kind: 'stopped' }
          lastFailure = 'model_unavailable'
          lastDetail = truncateDetail(`model could not be resolved: ${this.describeError(error)}`)
          if (moreCandidates) {
            progress.skips.push({ candidate, outcome: 'model_unavailable', reason: lastDetail })
            continue
          }
          break
        }
      }
      if (isStopped()) return { kind: 'stopped' }
      // 2. Effort fallback (locked once chosen for a model).
      let effort: string | undefined
      let downgraded = false
      if (fromLock && state.lock !== undefined) {
        effort = state.lock.effort === null ? undefined : state.lock.effort
      } else {
        const resolved = resolveAdvisorEffort(settings.reasoningEffort, this.effortIds(info))
        effort = resolved.effort
        downgraded = resolved.downgraded
      }
      const seesImages = settings.includeImages !== false
        && Array.isArray(info?.inputModalities)
        && info.inputModalities.includes('image')
      const isConsult = kind === 'consult'
      const contextWindow = info?.context?.contextWindow
      const imageVisualTokens = seesImages ? this.imageVisualTokens(llm, candidate, messages) : undefined
      // 3. Build the request (system prompt, budgeted transcript, image blocks).
      const buildRequest = (withImages: boolean, window: number | undefined): AdvisorBuiltRequest => {
        const system = isConsult
          ? advisorToolSystemPrompt(withImages)
          : advisorSystemPrompt(settings.interventionMode, withImages)
        const transcript = buildAdvisorTranscript({
          messages,
          systemPrompt: system,
          note: isConsult ? advisorConsultNote() : advisorReviewNote(kind),
          seesImages: withImages,
          ...(window === undefined ? {} : { contextWindow: window }),
          ...(diffText === undefined ? {} : { diffText }),
          ...(imageVisualTokens === undefined ? {} : { imageVisualTokens }),
        })
        return { system, transcript, content: [{ type: 'text', text: transcript.text }, ...transcript.images] }
      }
      // 4. Stream. A large request that carried images and failed gets ONE
      // text-only retry on the same candidate with a halved context window:
      // gateways that count base64 as text tokens or cap the body size reject
      // the image request without a machine-readable reason, so the retry is
      // gated on payload size and excludes quota / rate-limit / auth failures.
      let request = buildRequest(seesImages, contextWindow)
      let attemptResult = await this.streamAttempt(llm, candidate, request, effort, controller, isStopped)
      if (isStopped()) return { kind: 'stopped' }
      let retriedWithoutImages: string | undefined
      if (!attemptResult.ok
        && retryableImageFailure(attemptResult)
        && request.transcript.images.length > 0
        && request.transcript.payloadBytes >= RETRY_MIN_PAYLOAD_BYTES) {
        retriedWithoutImages = failureDetail(attemptResult)
        request = buildRequest(false, retryContextWindow(contextWindow))
        attemptResult = await this.streamAttempt(llm, candidate, request, effort, controller, isStopped)
        if (isStopped()) return { kind: 'stopped' }
      }
      const transcript = request.transcript
      const input = { included: transcript.included, omitted: transcript.omitted, diffIncluded: transcript.diffIncluded, imagesIncluded: transcript.imagesIncluded, imagesOmitted: transcript.imagesOmitted }
      const usageInput = attemptResult.usage.input
      const usageOutput = attemptResult.usage.output
      const usageCacheRead = attemptResult.usage.cacheRead
      const usageCacheWrite = attemptResult.usage.cacheWrite
      if (!attemptResult.ok) {
        lastFailure = 'provider_error'
        const failure = failureDetail(attemptResult)
        lastDetail = truncateDetail(retriedWithoutImages === undefined
          ? failure
          : `${failure} (text-only retry failed; with images: ${retriedWithoutImages})`)
        if (moreCandidates) {
          progress.skips.push({ candidate, outcome: 'provider_error', reason: lastDetail })
          continue
        }
        break
      }
      const retryDetail = retriedWithoutImages === undefined
        ? undefined
        : truncateDetail(`retried without images after provider error: ${retriedWithoutImages}`)
      const text = attemptResult.text
      const verdict = isConsult ? undefined : parseAdvisorVerdict(text)
      if (verdict !== undefined && (verdict.kind === 'empty' || verdict.kind === 'malformed')) {
        // Strict verdict protocol: protocol errors fail open, are logged,
        // never injected and never auto-retried on another candidate.
        return {
          kind: 'full_failure',
          outcome: 'protocol_error',
          ...(lastModel === undefined ? {} : { lastModel }),
          skips: progress.skips,
          detail: verdict.kind === 'empty' ? 'protocol error: empty answer' : `protocol error: ${verdict.reason}`,
        }
      }
      if (isConsult && text.trim() === '') {
        return {
          kind: 'full_failure',
          outcome: 'protocol_error',
          ...(lastModel === undefined ? {} : { lastModel }),
          skips: progress.skips,
          detail: 'protocol error: empty answer',
        }
      }
      if (isStopped()) return { kind: 'stopped' }
      // Success: skipped fallbacks become perceptible, then the outcome log
      // (advice delivery is logged only after the service actually delivers it).
      this.flushSkips(progress.skips, startedAt, emitLog, now)
      if (!fromLock && downgraded) {
        emitLog({
          outcome: verdict?.kind === 'no_concerns' ? 'no_concerns' : 'advice',
          durationMs: Math.max(0, now() - startedAt),
          provider: candidate.provider,
          model: candidate.model,
          detail: `reasoning effort fallback: ${settings.reasoningEffort ?? ''} → ${effort ?? 'model default'}`,
        }, false)
      }
      state.lock = { provider: candidate.provider, model: candidate.model, effort: effort === undefined ? null : effort }
      const durationMs = Math.max(0, now() - startedAt)
      if (verdict?.kind === 'no_concerns') {
        emitLog({
          outcome: 'no_concerns',
          durationMs,
          ...(usageInput === undefined ? {} : { inputTokens: usageInput }),
          ...(usageOutput === undefined ? {} : { outputTokens: usageOutput }),
          ...(usageCacheRead === undefined ? {} : { cacheReadTokens: usageCacheRead }),
          ...(usageCacheWrite === undefined ? {} : { cacheWriteTokens: usageCacheWrite }),
          provider: candidate.provider,
          model: candidate.model,
          ...(retryDetail === undefined ? {} : { detail: retryDetail }),
        }, true)
        return {
          kind: 'success',
          meta: {
            provider: candidate.provider,
            model: candidate.model,
            durationMs,
            ...(usageInput === undefined ? {} : { inputTokens: usageInput }),
            ...(usageOutput === undefined ? {} : { outputTokens: usageOutput }),
            ...(usageCacheRead === undefined ? {} : { cacheReadTokens: usageCacheRead }),
            ...(usageCacheWrite === undefined ? {} : { cacheWriteTokens: usageCacheWrite }),
            ...(effort === undefined ? {} : { effort }),
            input,
            ...(retryDetail === undefined ? {} : { detail: retryDetail }),
          },
        }
      }
      return {
        kind: 'success',
        advice: verdict === undefined ? text.trim() : verdict.text,
        meta: {
          provider: candidate.provider,
          model: candidate.model,
          durationMs,
          ...(usageInput === undefined ? {} : { inputTokens: usageInput }),
          ...(usageOutput === undefined ? {} : { outputTokens: usageOutput }),
          ...(usageCacheRead === undefined ? {} : { cacheReadTokens: usageCacheRead }),
          ...(usageCacheWrite === undefined ? {} : { cacheWriteTokens: usageCacheWrite }),
          ...(effort === undefined ? {} : { effort }),
          input,
          ...(retryDetail === undefined ? {} : { detail: retryDetail }),
        },
      }
    }
    if (isStopped()) return { kind: 'stopped' }
    return {
      kind: 'full_failure',
      outcome: lastFailure,
      ...(lastModel === undefined ? {} : { lastModel }),
      ...(lastDetail === undefined ? {} : { detail: lastDetail }),
      skips: progress.skips,
    }
  }

  private async streamAttempt(
    llm: AdvisorLlmLike,
    candidate: { provider: string; model: string },
    request: AdvisorBuiltRequest,
    effort: string | undefined,
    controller: AbortController,
    isStopped: () => boolean,
  ): Promise<AdvisorStreamAttempt> {
    let finishKind = 'stop'
    let failureMessage: string | undefined
    let failureCode: string | undefined
    let failureStatus: number | undefined
    const usage: AdvisorStreamAttempt['usage'] = {}
    const deltas = new Map<number, string>()
    const blocks = new Map<number, string>()
    let threw: string | undefined
    try {
      const stream = llm.stream({
        provider: candidate.provider,
        model: candidate.model,
        system: request.system,
        messages: [{ role: 'user', content: request.content }],
        ...(effort === undefined ? {} : { reasoningEffort: effort }),
        signal: controller.signal,
        purpose: 'advisor',
      })
      for await (const chunk of stream) {
        if (isStopped()) break
        if (chunk === null || typeof chunk !== 'object') continue
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string' && typeof chunk.index === 'number') {
          deltas.set(chunk.index, (deltas.get(chunk.index) ?? '') + chunk.text)
        } else if (chunk.type === 'block-end' && typeof chunk.index === 'number'
          && chunk.block !== null && typeof chunk.block === 'object'
          && chunk.block.type === 'text' && typeof chunk.block.text === 'string') {
          blocks.set(chunk.index, chunk.block.text)
        } else if (chunk.type === 'usage' && chunk.usage !== undefined && chunk.usage !== null) {
          if (typeof chunk.usage.inputTokens === 'number') usage.input = chunk.usage.inputTokens
          if (typeof chunk.usage.outputTokens === 'number') usage.output = chunk.usage.outputTokens
          if (typeof chunk.usage.cacheReadTokens === 'number') usage.cacheRead = chunk.usage.cacheReadTokens
          if (typeof chunk.usage.cacheWriteTokens === 'number') usage.cacheWrite = chunk.usage.cacheWriteTokens
        } else if (chunk.type === 'finish') {
          finishKind = typeof chunk.reason?.kind === 'string' ? chunk.reason.kind : 'error'
          failureMessage = chunk.reason?.failure?.message
          failureCode = typeof chunk.reason?.failure?.code === 'string' ? chunk.reason.failure.code : undefined
          failureStatus = typeof chunk.reason?.failure?.status === 'number' ? chunk.reason.failure.status : undefined
        }
      }
    } catch (error) {
      threw = this.describeError(error)
      const facts = this.errorFacts(error)
      if (facts.code !== undefined) failureCode = facts.code
      if (facts.status !== undefined) failureStatus = facts.status
    }
    if (threw !== undefined || finishKind === 'error' || finishKind === 'aborted') {
      return {
        ok: false,
        text: '',
        error: threw ?? failureMessage ?? `finish: ${finishKind}`,
        ...(failureCode === undefined ? {} : { code: failureCode }),
        ...(failureStatus === undefined ? {} : { status: failureStatus }),
        ...(threw === undefined && finishKind === 'aborted' ? { aborted: true } : {}),
        usage,
      }
    }
    return { ok: true, text: this.assembleText(blocks, deltas), usage }
  }

  /** Read the structured failure facts off a thrown host error (LlmError carries `code` and `failure`). */
  private errorFacts(error: unknown): { code?: string; status?: number } {
    if (error === null || typeof error !== 'object') return {}
    const record = error as Record<string, unknown>
    const failure = record.failure !== null && typeof record.failure === 'object'
      ? record.failure as Record<string, unknown>
      : undefined
    const code = typeof record.code === 'string' && record.code !== ''
      ? record.code
      : typeof failure?.code === 'string' && failure.code !== '' ? failure.code : undefined
    const status = typeof record.status === 'number'
      ? record.status
      : typeof failure?.status === 'number' ? failure.status : undefined
    return {
      ...(code === undefined ? {} : { code }),
      ...(status === undefined ? {} : { status }),
    }
  }

  /**
   * Route-owned visual token price per image block, when the host exposes one.
   * The transcript builder takes the larger of this and the base64 byte
   * estimate, so a host without the seam simply falls back to the byte estimate.
   */
  private imageVisualTokens(
    llm: AdvisorLlmLike,
    candidate: { provider: string; model: string },
    messages: readonly AdvisorMessageLike[],
  ): ((block: AdvisorBlockLike) => number | undefined) | undefined {
    if (typeof llm.imageRequestPricing !== 'function') return undefined
    try {
      const pricing = llm.imageRequestPricing(candidate.provider, candidate.model)
      if (pricing === undefined || pricing === null || typeof pricing.priceImages !== 'function') return undefined
      const blocks: AdvisorBlockLike[] = []
      for (const message of messages) {
        const content = Array.isArray(message.content) ? message.content : []
        for (const block of content) {
          if (block !== null && typeof block === 'object' && block.type === 'image' && block.offloaded !== true) blocks.push(block)
        }
      }
      if (blocks.length === 0) return undefined
      const prices = pricing.priceImages(blocks)
      if (!Array.isArray(prices) || prices.length !== blocks.length) return undefined
      const byBlock = new Map<AdvisorBlockLike, number>()
      for (let index = 0; index < blocks.length; index += 1) {
        const price = prices[index]
        const visual = price?.visualTokens
        const textTokens = typeof price?.text === 'string' && price.text !== '' ? estimateAdvisorTokens(price.text) : 0
        const total = (typeof visual === 'number' && Number.isFinite(visual) && visual > 0 ? visual : 0) + textTokens
        if (total > 0) byBlock.set(blocks[index]!, total)
      }
      return block => byBlock.get(block)
    } catch {
      return undefined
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

  private assembleText(blocks: ReadonlyMap<number, string>, deltas: ReadonlyMap<number, string>): string {
    const indices = [...new Set([...blocks.keys(), ...deltas.keys()])].sort((a, b) => a - b)
    let text = ''
    for (const index of indices) text += blocks.get(index) ?? deltas.get(index) ?? ''
    return text
  }

  private describeError(error: unknown): string {
    if (error instanceof Error) return error.message
    return typeof error === 'string' ? error : 'unknown error'
  }

  private effortIds(info: AdvisorLlmModelInfoLike | undefined): string[] {
    const efforts = info?.reasoning?.efforts
    if (!Array.isArray(efforts)) return []
    const out: string[] = []
    for (const effort of efforts) {
      if (typeof effort === 'string' && effort !== '') out.push(effort)
      else if (effort !== null && typeof effort === 'object' && typeof effort.id === 'string' && effort.id !== '') out.push(effort.id)
    }
    return out
  }

  private candidateChain(
    settings: AcpAdvisorSettings,
    state: AdvisorState,
  ): Array<{ provider: string; model: string }> {
    const refs: Array<{ provider: string; model: string }> = []
    if (settings.model !== undefined && settings.model.provider !== 'acp') {
      refs.push({ provider: settings.model.provider, model: settings.model.model })
    }
    for (const ref of settings.fallbacks) {
      if (ref.provider !== 'acp') refs.push({ provider: ref.provider, model: ref.model })
    }
    if (state.lock !== undefined) {
      const lockKey = `${state.lock.provider}\u0000${state.lock.model}`
      const index = refs.findIndex(ref => `${ref.provider}\u0000${ref.model}` === lockKey)
      if (index >= 0) return refs.slice(index)
      const locked = { provider: state.lock.provider, model: state.lock.model }
      const seen = new Set([lockKey])
      const out = [locked]
      for (const ref of settings.fallbacks) {
        if (ref.provider === 'acp') continue
        const key = `${ref.provider}\u0000${ref.model}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push({ provider: ref.provider, model: ref.model })
      }
      return out
    }
    const seen = new Set<string>()
    return refs.filter(ref => {
      const key = `${ref.provider}\u0000${ref.model}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }
}
