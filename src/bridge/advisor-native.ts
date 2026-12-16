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
  advisorConsultNote,
  advisorReviewNote,
  advisorSystemPrompt,
  advisorToolSystemPrompt,
  buildAdvisorTranscript,
  parseAdvisorVerdict,
  resolveAdvisorEffort,
  type AdvisorMessageLike,
  type AdvisorRunKind,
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
          if (moreCandidates) {
            progress.skips.push({ candidate, outcome: 'model_unavailable', reason: `model could not be resolved: ${this.describeError(error)}` })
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
      const seesImages = Array.isArray(info?.inputModalities) && info.inputModalities.includes('image')
      const isConsult = kind === 'consult'
      // 3. Build the request.
      const system = isConsult
        ? advisorToolSystemPrompt(seesImages)
        : advisorSystemPrompt(settings.interventionMode, seesImages)
      const transcript = buildAdvisorTranscript({
        messages,
        systemPrompt: system,
        note: isConsult ? advisorConsultNote() : advisorReviewNote(kind),
        seesImages,
        contextWindow: info?.context?.contextWindow,
        diffText,
      })
      const content: unknown[] = [{ type: 'text', text: transcript.text }, ...transcript.images]
      const input = { included: transcript.included, omitted: transcript.omitted, diffIncluded: transcript.diffIncluded, imagesIncluded: transcript.imagesIncluded, imagesOmitted: transcript.imagesOmitted }
      // 4. Stream.
      let finishKind = 'stop'
      let failureMessage: string | undefined
      let usageInput: number | undefined
      let usageOutput: number | undefined
      let usageCacheRead: number | undefined
      let usageCacheWrite: number | undefined
      const deltas = new Map<number, string>()
      const blocks = new Map<number, string>()
      let threw: string | undefined
      try {
        const stream = llm.stream({
          provider: candidate.provider,
          model: candidate.model,
          system,
          messages: [{ role: 'user', content }],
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
            if (typeof chunk.usage.inputTokens === 'number') usageInput = chunk.usage.inputTokens
            if (typeof chunk.usage.outputTokens === 'number') usageOutput = chunk.usage.outputTokens
            if (typeof chunk.usage.cacheReadTokens === 'number') usageCacheRead = chunk.usage.cacheReadTokens
            if (typeof chunk.usage.cacheWriteTokens === 'number') usageCacheWrite = chunk.usage.cacheWriteTokens
          } else if (chunk.type === 'finish') {
            finishKind = typeof chunk.reason?.kind === 'string' ? chunk.reason.kind : 'error'
            failureMessage = chunk.reason?.failure?.message
          }
        }
      } catch (error) {
        threw = this.describeError(error)
      }
      if (isStopped()) return { kind: 'stopped' }
      if (threw !== undefined || finishKind === 'error' || finishKind === 'aborted') {
        lastFailure = 'provider_error'
        if (moreCandidates) {
          progress.skips.push({ candidate, outcome: 'provider_error', reason: threw ?? failureMessage ?? `finish: ${finishKind}` })
          continue
        }
        break
      }
      const text = this.assembleText(blocks, deltas)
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
