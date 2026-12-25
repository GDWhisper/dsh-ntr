/**
 * Optional host service (`ctx.provide('ntrLlm', ...)`) for sibling plugins
 * (such as `dsh-tela`) that need one-shot text/image completions over an
 * already-configured ACP agent without weakening `AcpLlmAdapter`'s guard
 * against anonymous host-internal calls.
 *
 * Each call opens a temporary `hidden: true` session in an empty scratch
 * directory, applies `{ mode: 'auto', windowMs: 0, preferOnce: true,
 * allowReadOnlyOnly: true }` so only strictly read-only tool calls are
 * auto-approved (everything else is refused immediately with no popup),
 * forwards text and image blocks verbatim (letting the ACP agent/model report
 * unsupported images on its own), streams `agent_message_chunk` deltas, and
 * cancels/closes the session on completion, abort, or early consumer exit.
 */

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ContentBlock } from '@agentclientprotocol/sdk'
import type { AcpDelegatePolicy, AcpEvent, AcpStartSessionOpts, LlmModelReasoningInfo } from '../protocol.ts'
import { isChildSessionUpdate, planDelegateEffort, planDelegateModeAndModel } from '../impl.ts'
import type { DelegateLiveOptions } from '../impl.ts'
import { AsyncQueue } from './async-queue.ts'
import { describeError } from './errors.ts'
import { ensureDefaultWorkspace } from './state-paths.ts'
import { chunkTextOf } from './turn-facts.ts'

/** Default rolling silence timeout per ephemeral completion (10 minutes). */
export const NTR_LLM_DEFAULT_TIMEOUT_MS = 600_000

/** Input content block accepted by `ntrLlm.stream`. */
export type NtrLlmContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

/** Model entry exposed by `ntrLlm.listAgents()`. */
export interface NtrLlmModelInfo {
  id: string
  name: string
  description?: string
  /** Per-model reasoning/thinking levels when observed for this exact model. */
  reasoning?: LlmModelReasoningInfo
}

/** Agent entry exposed by `ntrLlm.listAgents()`. */
export interface NtrLlmAgentInfo {
  id: string
  title: string
  models: NtrLlmModelInfo[]
  /** Agent-level reasoning/thinking levels from the cached catalog, if known. */
  reasoning?: LlmModelReasoningInfo
}

/** Request payload for `ntrLlm.stream()`. */
export interface NtrLlmStreamRequest {
  agentId: string
  model?: string
  /** Optional ACP thought/reasoning level applied after `model` via live session options. */
  reasoningEffort?: string
  system?: string
  content: readonly NtrLlmContentPart[]
  signal?: AbortSignal
  timeoutMs?: number
}

/** Output chunk shape aligned with DSH `llm.stream()`. */
export type NtrLlmStreamChunk =
  | { type: 'text-delta'; text: string }
  | {
    type: 'finish'
    reason:
      | { kind: 'stop' }
      | { kind: 'error'; failure: { message: string } }
      | { kind: 'aborted'; failure?: { message: string } }
  }

/** Public Cordis service contract provided as `ntrLlm`. */
export interface NtrLlmServiceApi {
  listAgents(): NtrLlmAgentInfo[]
  stream(request: NtrLlmStreamRequest): AsyncIterable<NtrLlmStreamChunk>
}

/** Minimal manager/hub collaborators required by {@link NtrLlmService}. */
export interface NtrLlmHost {
  hub: { subscribe(sink: (event: AcpEvent) => void): () => void }
  agentViews(): readonly { id: string; title: string }[]
  agentCatalog(agentId: string): {
    title: string
    variants: readonly { id: string; name: string; description?: string }[]
    currentModel?: { value: string; name: string; description?: string }
    reasoning?: LlmModelReasoningInfo
    reasoningByModel?: Readonly<Record<string, LlmModelReasoningInfo>>
  }
  defOf?(agentId: string): { command?: string } | undefined
  startSession(agentId: string, cwd?: string, opts?: AcpStartSessionOpts): Promise<{ sessionId: string; cwd: string }>
  setPermissionPolicy(sessionId: string, policy: AcpDelegatePolicy): void
  sessionOptions(sessionId: string): DelegateLiveOptions | undefined
  setConfigOption(sessionId: string, configId: string, value: string): Promise<void>
  prompt(sessionId: string, prompt: ContentBlock[]): Promise<{ turnId: string }>
  cancel(sessionId: string): Promise<void>
  closeSession(sessionId: string): Promise<void>
  transcript(sessionId: string, afterSeq?: number): { entries: Array<{ seq: number; update: unknown }> }
  /** Optional per-agent serialization queue (shared non-A1 agents). */
  serialize?<T>(agentId: string, command: string | undefined, signal: AbortSignal, task: () => Promise<T>): Promise<T>
  /** Override scratch directory in tests. */
  scratchDir?: () => string
}

const READ_ONLY_SESSION_POLICY: AcpDelegatePolicy = Object.freeze({
  mode: 'auto',
  windowMs: 0,
  preferOnce: true,
  allowReadOnlyOnly: true,
})

/**
 * Dedicated project directory for ephemeral `ntrLlm` calls under the plugin's
 * own workspaces root (`~/.dsh/dsh-ntr/workspaces/ntr-llm`, respecting
 * `DSH_NTR_STATE_DIR`), so agents that group history by `cwd` keep them cleanly
 * separated from both `%TEMP%` and regular NTR sessions.
 */
export function defaultNtrLlmWorkspace(): string {
  const dir = join(ensureDefaultWorkspace(), 'ntr-llm')
  mkdirSync(dir, { recursive: true })
  return dir
}

function cloneReasoning(info: LlmModelReasoningInfo | undefined): LlmModelReasoningInfo | undefined {
  if (info === undefined) return undefined
  return {
    efforts: info.efforts.map(item => ({
      id: item.id,
      name: item.name,
      ...(item.description === undefined ? {} : { description: item.description }),
    })),
    ...(info.defaultEffort === undefined ? {} : { defaultEffort: info.defaultEffort }),
  }
}

function stripVariantPrefix(agentId: string, variantId: string): string {
  const prefix = `${agentId}@`
  return variantId.startsWith(prefix) ? variantId.slice(prefix.length) : variantId
}

function messageTextOfUpdate(update: unknown): string {
  if (typeof update !== 'object' || update === null) return ''
  if (isChildSessionUpdate(update)) return ''
  const row = update as { sessionUpdate?: unknown; content?: unknown }
  if (row.sessionUpdate !== 'agent_message_chunk') return ''
  return chunkTextOf(row.content)
}

function buildPromptBlocks(system: string | undefined, content: readonly NtrLlmContentPart[]): ContentBlock[] {
  const blocks: ContentBlock[] = []
  const sys = typeof system === 'string' ? system.trim() : ''
  if (sys !== '') {
    blocks.push({ type: 'text', text: sys })
  }
  for (const part of content) {
    if (part.type === 'text') {
      if (part.text !== '') blocks.push({ type: 'text', text: part.text })
    } else if (part.type === 'image') {
      blocks.push({ type: 'image', data: part.data, mimeType: part.mimeType })
    }
  }
  return blocks
}

function errorFinish(message: string): NtrLlmStreamChunk {
  return { type: 'finish', reason: { kind: 'error', failure: { message } } }
}

function abortedFinish(message = 'ntrLlm: request aborted'): NtrLlmStreamChunk {
  return { type: 'finish', reason: { kind: 'aborted', failure: { message } } }
}

export class NtrLlmService implements NtrLlmServiceApi {
  private readonly hiddenSessions = new Set<string>()

  constructor(private readonly host: NtrLlmHost) {}

  /** True while an ephemeral `ntrLlm` session is active (suppresses SSE frames). */
  hidesSession(sessionId: string): boolean {
    return this.hiddenSessions.has(sessionId)
  }

  listAgents(): NtrLlmAgentInfo[] {
    const out: NtrLlmAgentInfo[] = []
    for (const view of this.host.agentViews()) {
      let catalog: ReturnType<NtrLlmHost['agentCatalog']>
      try {
        catalog = this.host.agentCatalog(view.id)
      } catch {
        continue
      }
      const seen = new Set<string>()
      const reasoningByModel = catalog.reasoningByModel
      const models: NtrLlmModelInfo[] = []
      for (const variant of catalog.variants) {
        const rawId = stripVariantPrefix(view.id, variant.id).trim()
        if (!rawId || seen.has(rawId)) continue
        seen.add(rawId)
        const modelReasoning = reasoningByModel !== undefined && Object.prototype.hasOwnProperty.call(reasoningByModel, rawId)
          ? cloneReasoning(reasoningByModel[rawId])
          : undefined
        models.push({
          id: rawId,
          name: variant.name || rawId,
          ...(variant.description === undefined ? {} : { description: variant.description }),
          ...(modelReasoning === undefined ? {} : { reasoning: modelReasoning }),
        })
      }
      if (models.length === 0 && catalog.currentModel !== undefined) {
        const currentId = catalog.currentModel.value.trim()
        if (currentId !== '') {
          const modelReasoning = reasoningByModel !== undefined && Object.prototype.hasOwnProperty.call(reasoningByModel, currentId)
            ? cloneReasoning(reasoningByModel[currentId])
            : undefined
          models.push({
            id: currentId,
            name: catalog.currentModel.name || currentId,
            ...(catalog.currentModel.description === undefined ? {} : { description: catalog.currentModel.description }),
            ...(modelReasoning === undefined ? {} : { reasoning: modelReasoning }),
          })
        }
      }
      const agentReasoning = cloneReasoning(catalog.reasoning)
      out.push({
        id: view.id,
        title: catalog.title || view.title || view.id,
        models,
        ...(agentReasoning === undefined ? {} : { reasoning: agentReasoning }),
      })
    }
    return out
  }

  async *stream(request: NtrLlmStreamRequest): AsyncIterable<NtrLlmStreamChunk> {
    const queue = new AsyncQueue<NtrLlmStreamChunk>()
    const internalAbort = new AbortController()
    const onExternalAbort = (): void => { internalAbort.abort(request.signal?.reason) }
    if (request.signal?.aborted) {
      yield abortedFinish()
      return
    }
    request.signal?.addEventListener('abort', onExternalAbort, { once: true })

    const runPromise = this.runStream(request, queue, internalAbort.signal)
      .catch((error: unknown) => {
        queue.push(errorFinish(describeError(error)))
      })
      .finally(() => {
        request.signal?.removeEventListener('abort', onExternalAbort)
        queue.close()
      })

    try {
      yield* queue
    } finally {
      if (!internalAbort.signal.aborted) internalAbort.abort()
      request.signal?.removeEventListener('abort', onExternalAbort)
      await runPromise.catch(() => {})
    }
  }

  private async runStream(
    request: NtrLlmStreamRequest,
    queue: AsyncQueue<NtrLlmStreamChunk>,
    signal: AbortSignal,
  ): Promise<void> {
    const agentId = String(request.agentId || '').trim()
    if (agentId === '') {
      queue.push(errorFinish('ntrLlm: agentId is required'))
      return
    }
    const known = this.host.defOf?.(agentId) ?? this.host.agentViews().find(view => view.id === agentId)
    if (known === undefined) {
      queue.push(errorFinish(`ntrLlm: agent "${agentId}" is not configured`))
      return
    }
    const blocks = buildPromptBlocks(request.system, Array.isArray(request.content) ? request.content : [])
    if (blocks.length === 0) {
      queue.push(errorFinish('ntrLlm: prompt content is empty'))
      return
    }

    const execute = async (): Promise<void> => {
      await this.executeSession(request, agentId, blocks, queue, signal)
    }
    if (typeof this.host.serialize === 'function') {
      const command = this.host.defOf?.(agentId)?.command
      try {
        await this.host.serialize(agentId, command, signal, execute)
      } catch (error) {
        if (signal.aborted) queue.push(abortedFinish())
        else queue.push(errorFinish(describeError(error)))
      }
    } else {
      await execute()
    }
  }

  private async executeSession(
    request: NtrLlmStreamRequest,
    agentId: string,
    blocks: ContentBlock[],
    queue: AsyncQueue<NtrLlmStreamChunk>,
    signal: AbortSignal,
  ): Promise<void> {
    const timeoutMs = typeof request.timeoutMs === 'number' && Number.isFinite(request.timeoutMs) && request.timeoutMs > 0
      ? Math.floor(request.timeoutMs)
      : NTR_LLM_DEFAULT_TIMEOUT_MS
    let sessionId: string | undefined
    let promptSent = false
    let turnEnded = false
    let emittedText = false
    let settled = false
    let unsubscribe: (() => void) | undefined
    let silenceTimer: ReturnType<typeof setTimeout> | undefined
    let resolveDone!: () => void
    const done = new Promise<void>(resolve => { resolveDone = resolve })

    const settle = (chunk: NtrLlmStreamChunk): void => {
      if (settled) return
      settled = true
      if (silenceTimer !== undefined) {
        clearTimeout(silenceTimer)
        silenceTimer = undefined
      }
      queue.push(chunk)
      resolveDone()
    }

    const touchSilence = (): void => {
      if (settled) return
      if (silenceTimer !== undefined) clearTimeout(silenceTimer)
      silenceTimer = setTimeout(() => {
        settle(errorFinish(`ntrLlm: timed out after ${Math.round(timeoutMs / 1000)}s of silence`))
      }, timeoutMs)
      silenceTimer.unref?.()
    }

    const onAbort = (): void => { settle(abortedFinish()) }

    const emitChunk = (chunk: string): void => {
      if (chunk === '' || settled) return
      emittedText = true
      queue.push({ type: 'text-delta', text: chunk })
    }

    try {
      if (signal.aborted) {
        settle(abortedFinish())
        return
      }
      const cwd = (this.host.scratchDir ?? defaultNtrLlmWorkspace)()
      const started = await this.host.startSession(agentId, cwd, {
        extraRoots: [cwd],
        alignSpawnCwd: true,
        hidden: true,
      })
      sessionId = started.sessionId
      this.hiddenSessions.add(sessionId)
      this.host.setPermissionPolicy(sessionId, READ_ONLY_SESSION_POLICY)
      if (signal.aborted) {
        settle(abortedFinish())
        return
      }

      const requestedModel = typeof request.model === 'string' && request.model.trim() !== ''
        ? request.model.trim()
        : undefined
      if (requestedModel !== undefined) {
        const live = this.host.sessionOptions(sessionId) ?? {}
        const plan = planDelegateModeAndModel({
          agentId,
          explicit: { model: requestedModel },
          configured: {},
          live,
        })
        if (plan.fatal !== undefined) {
          settle(errorFinish(plan.fatal))
          return
        }
        for (const write of plan.writes) {
          if (write.kind === 'config') {
            await this.host.setConfigOption(sessionId, write.configId, write.value)
          }
          if (signal.aborted) {
            settle(abortedFinish())
            return
          }
        }
      }

      const requestedEffort = typeof request.reasoningEffort === 'string' && request.reasoningEffort.trim() !== ''
        ? request.reasoningEffort.trim()
        : undefined
      if (requestedEffort !== undefined) {
        const liveAfterModel = this.host.sessionOptions(sessionId) ?? {}
        const effortPlan = planDelegateEffort({
          agentId,
          explicit: { effort: requestedEffort },
          configured: {},
          live: liveAfterModel,
        })
        if (effortPlan.write?.kind === 'config') {
          await this.host.setConfigOption(sessionId, effortPlan.write.configId, effortPlan.write.value)
          if (signal.aborted) {
            settle(abortedFinish())
            return
          }
        }
      }

      const activeSessionId = sessionId
      unsubscribe = this.host.hub.subscribe(event => {
        switch (event.type) {
          case 'session/update':
            if (event.sessionId !== activeSessionId || settled) return
            touchSilence()
            emitChunk(messageTextOfUpdate(event.update))
            return
          case 'permission/expired':
            if (event.sessionId !== activeSessionId || settled) return
            touchSilence()
            return
          case 'turn/end': {
            if (event.sessionId !== activeSessionId || settled) return
            turnEnded = true
            if (!emittedText) {
              try {
                const dump = this.host.transcript(activeSessionId, 0)
                for (const entry of dump.entries) emitChunk(messageTextOfUpdate(entry.update))
              } catch { /* best-effort transcript fallback */ }
            }
            if (event.error !== undefined && event.error !== '') {
              settle(errorFinish(event.error))
            } else if (event.stopReason === 'cancelled') {
              settle(abortedFinish('ntrLlm: turn cancelled'))
            } else if (event.stopReason === 'refusal') {
              settle(errorFinish(`ntrLlm: agent "${agentId}" refused the request`))
            } else {
              settle({ type: 'finish', reason: { kind: 'stop' } })
            }
            return
          }
          case 'session/closed':
            if (event.sessionId !== activeSessionId || settled) return
            turnEnded = true
            settle(errorFinish('ntrLlm: ACP session closed before turn ended'))
            return
          default:
            return
        }
      })

      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) {
        settle(abortedFinish())
        return
      }
      touchSilence()
      promptSent = true
      void this.host.prompt(activeSessionId, blocks).then(
        () => {},
        (error: unknown) => { settle(errorFinish(describeError(error))) },
      )
      await done
    } catch (error) {
      settle(errorFinish(describeError(error)))
    } finally {
      if (silenceTimer !== undefined) {
        clearTimeout(silenceTimer)
        silenceTimer = undefined
      }
      signal.removeEventListener('abort', onAbort)
      unsubscribe?.()
      if (sessionId !== undefined) {
        if (promptSent && !turnEnded) {
          try { await this.host.cancel(sessionId) } catch { /* bounded teardown */ }
        }
        try { await this.host.closeSession(sessionId) } catch { /* bounded teardown */ }
        this.hiddenSessions.delete(sessionId)
      }
    }
  }
}
