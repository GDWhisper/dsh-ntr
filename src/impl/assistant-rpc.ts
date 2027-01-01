/**
 * Pure RPC dispatcher for the hosted personal assistant's `/acp` endpoints.
 *
 * Returns `undefined` for any method outside the `assistant/*` namespace so
 * `src/impl/dispatch.ts` can delegate in a single early-return line without
 * growing near the file-size cap. Pure module: no Node APIs, no browser
 * globals, no ACP SDK runtime values.
 */
import type { RpcResult } from '../protocol.ts'
import {
  validateAssistantSendApprovalDecision,
  validateAssistantSendRequest,
  type AssistantSendApprovalDecision,
  type AssistantSendRequest,
} from '../protocol/assistant-send.ts'
import type {
  AssistantMemoryDocument,
  AssistantMemoryListResult,
  AssistantMemoryScope,
  AssistantMemoryWriteRequest,
  AssistantMemoryWriteResult,
} from '../protocol/assistant-memory.ts'
import type { AssistantColdWakeAction } from '../protocol/assistant-context.ts'
import {
  validateAssistantAttachments,
  validateAssistantDispatchRequest,
  validateAssistantSettingsPatch,
  type AssistantAttachmentInput,
  type AssistantDispatchRequest,
  type AssistantDismissCursor,
  type AssistantPersistError,
  type AssistantSettings,
  type AssistantSettingsPatch,
  type AssistantSnapshot,
  type AssistantTaskView,
} from '../protocol/assistant.ts'

export const ASSISTANT_PROMPT_MAX_CHARS = 20_000
export const ASSISTANT_DISMISS_BATCH_MAX = 512

export interface AssistantRpcPromptOk {
  sessionId: string
  turnId: string
}

export type AssistantRpcServiceResult<T> =
  | ({ ok: true } & T)
  | { ok: false; error: string; message: string }

/** Narrow host surface wired in `src/index.ts` for `assistant/*` RPC calls. */
export interface AssistantRpcSurface {
  snapshot(): Promise<AssistantSnapshot>
  updateSettings(patch: AssistantSettingsPatch): { ok: true; settings: AssistantSettings } | AssistantPersistError | { ok: false; error: 'unsupported'; message: string }
  prompt(
    text: string,
    attachments?: readonly AssistantAttachmentInput[],
    coldWakeAction?: AssistantColdWakeAction,
  ): Promise<AssistantRpcServiceResult<AssistantRpcPromptOk>>
  cancel(): Promise<AssistantRpcServiceResult<Record<never, never>>>
  reset(): Promise<AssistantRpcServiceResult<Record<never, never>>>
  compact?(): Promise<AssistantRpcServiceResult<{ compacted: boolean; estimatedTokens: number; coveredTurns: number }>>
  applyShadowSummary?(): AssistantRpcServiceResult<{ applied: boolean; estimatedTokens: number }>
  dismiss(sessionId: string, cursorAt: number): { ok: true } | AssistantPersistError
  dismissMany(entries: readonly AssistantDismissCursor[]): { ok: true } | AssistantPersistError
  dispatch?(request: AssistantDispatchRequest): Promise<AssistantRpcServiceResult<{ task: AssistantTaskView }>>
  followUpTask?(request: AssistantSendRequest): Promise<AssistantRpcServiceResult<{ task: AssistantTaskView }>>
  stopTask?(sessionId: string): Promise<AssistantRpcServiceResult<Record<never, never>>>
  decideSendApproval?(
    approvalId: string,
    decision: AssistantSendApprovalDecision,
  ): { ok: true } | { ok: false; error: string; message: string }
  memoryList?(): AssistantMemoryListResult
  memoryRead?(scope: AssistantMemoryScope, workspaceId?: string): { ok: true; document: AssistantMemoryDocument } | { ok: false; error: string; message: string }
  memorySave?(req: AssistantMemoryWriteRequest): Promise<AssistantMemoryWriteResult>
  memoryDelete?(scope: AssistantMemoryScope, workspaceId?: string, expectedHash?: string): Promise<AssistantMemoryWriteResult>
  memoryRestore?(scope: AssistantMemoryScope, workspaceId?: string, expectedHash?: string): Promise<AssistantMemoryWriteResult>
  /** Optional listener invoked after state-mutating calls so SSE broadcasts refresh. */
  onChanged?(): void
}

function fail(code: string, message: string): RpcResult<never> {
  return { ok: false, error: { code, message, details: {} } }
}

function ok<T>(value: T): RpcResult<T> {
  return { ok: true, value }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseDismissEntry(raw: unknown): AssistantDismissCursor | undefined {
  if (!isRecord(raw)) return undefined
  const { sessionId, cursorAt } = raw
  if (typeof sessionId !== 'string' || sessionId.trim() === '') return undefined
  if (typeof cursorAt !== 'number' || !Number.isFinite(cursorAt) || cursorAt < 0) return undefined
  return { sessionId: sessionId.trim(), cursorAt }
}

function notifyChanged(surface: AssistantRpcSurface): void {
  try {
    surface.onChanged?.()
  } catch { /* broadcast observer errors must not turn a committed RPC into failure */ }
}

/**
 * Dispatch one `assistant/*` RPC call.
 * Returns `undefined` if `method` does not belong to this namespace.
 */
export async function dispatchAssistantRpc(
  surface: AssistantRpcSurface | undefined,
  method: string,
  params: unknown,
): Promise<RpcResult<unknown> | undefined> {
  if (!method.startsWith('assistant/')) return undefined
  if (surface === undefined) {
    return fail('assistant_unavailable', 'Personal assistant service is not enabled on this host')
  }

  switch (method) {
    case 'assistant/snapshot': {
      try {
        return ok(await surface.snapshot())
      } catch (err) {
        return fail('provider_error', err instanceof Error ? err.message : String(err))
      }
    }

    case 'assistant/settings-set': {
      const parsed = validateAssistantSettingsPatch(params)
      if (!parsed.ok) return fail('invalid_params', parsed.message)
      const saved = surface.updateSettings(parsed.patch)
      if (!saved.ok) return fail(saved.error, saved.message)
      notifyChanged(surface)
      return ok({ settings: saved.settings })
    }

    case 'assistant/prompt': {
      if (!isRecord(params) || typeof params.text !== 'string') {
        return fail('invalid_params', 'text must be a string')
      }
      if (params.text.length > ASSISTANT_PROMPT_MAX_CHARS) {
        return fail('invalid_params', `Prompt text exceeds ${String(ASSISTANT_PROMPT_MAX_CHARS)} characters`)
      }
      const parsedAtt = validateAssistantAttachments(params.attachments)
      if (!parsedAtt.ok) return fail('invalid_params', parsedAtt.message)
      if (params.text.trim() === '' && parsedAtt.attachments.length === 0) {
        return fail('empty_prompt', 'Prompt text or attachment is required')
      }
      let coldWakeAction: AssistantColdWakeAction | undefined
      if (params.coldWakeAction !== undefined) {
        if (
          params.coldWakeAction !== 'shadow'
          && params.coldWakeAction !== 'compact'
          && params.coldWakeAction !== 'direct'
        ) {
          return fail('invalid_params', 'coldWakeAction must be "shadow", "compact", or "direct"')
        }
        coldWakeAction = params.coldWakeAction
      }
      const res = coldWakeAction !== undefined
        ? await surface.prompt(
            params.text,
            parsedAtt.attachments.length > 0 ? parsedAtt.attachments : undefined,
            coldWakeAction,
          )
        : parsedAtt.attachments.length > 0
          ? await surface.prompt(params.text, parsedAtt.attachments)
          : await surface.prompt(params.text)
      if (!res.ok) return fail(res.error, res.message)
      notifyChanged(surface)
      return ok({ sessionId: res.sessionId, turnId: res.turnId })
    }

    case 'assistant/compact': {
      if (surface.compact === undefined) {
        return fail('assistant_unavailable', 'Context compaction is not enabled on this host')
      }
      const res = await surface.compact()
      if (!res.ok) return fail(res.error, res.message)
      notifyChanged(surface)
      return ok({ compacted: res.compacted, estimatedTokens: res.estimatedTokens, coveredTurns: res.coveredTurns })
    }

    case 'assistant/apply-shadow-summary': {
      if (surface.applyShadowSummary === undefined) {
        return fail('assistant_unavailable', 'Shadow summaries are not enabled on this host')
      }
      const res = surface.applyShadowSummary()
      if (!res.ok) return fail(res.error, res.message)
      notifyChanged(surface)
      return ok({ applied: res.applied, estimatedTokens: res.estimatedTokens })
    }

    case 'assistant/cancel': {
      const res = await surface.cancel()
      if (!res.ok) return fail(res.error, res.message)
      notifyChanged(surface)
      return ok({})
    }

    case 'assistant/reset': {
      const res = await surface.reset()
      if (!res.ok) return fail(res.error, res.message)
      notifyChanged(surface)
      return ok({})
    }

    case 'assistant/mark-read':
    case 'assistant/dismiss': {
      const entry = parseDismissEntry(params)
      if (entry === undefined) return fail('invalid_params', 'sessionId and non-negative finite cursorAt are required')
      const res = surface.dismiss(entry.sessionId, entry.cursorAt)
      if (!res.ok) return fail(res.error, res.message)
      notifyChanged(surface)
      return ok({})
    }

    case 'assistant/clear-results': {
      if (!isRecord(params) || !Array.isArray(params.entries)) {
        return fail('invalid_params', 'entries must be an array')
      }
      if (params.entries.length > ASSISTANT_DISMISS_BATCH_MAX) {
        return fail('invalid_params', `entries exceeds ${String(ASSISTANT_DISMISS_BATCH_MAX)} items`)
      }
      const entries: AssistantDismissCursor[] = []
      for (const raw of params.entries) {
        const parsed = parseDismissEntry(raw)
        if (parsed === undefined) return fail('invalid_params', 'each entry requires sessionId and non-negative finite cursorAt')
        entries.push(parsed)
      }
      const res = surface.dismissMany(entries)
      if (!res.ok) return fail(res.error, res.message)
      notifyChanged(surface)
      return ok({})
    }

    case 'assistant/dispatch': {
      if (surface.dispatch === undefined) {
        return fail('dispatch_unavailable', 'Task dispatch is not enabled on this host')
      }
      const parsed = validateAssistantDispatchRequest(params)
      if (!parsed.ok) return fail('invalid_params', parsed.message)
      const res = await surface.dispatch(parsed.request)
      if (!res.ok) return fail(res.error, res.message)
      notifyChanged(surface)
      return ok({ task: res.task })
    }

    case 'assistant/follow-up': {
      if (surface.followUpTask === undefined) {
        return fail('assistant_unavailable', 'Task follow-up is not enabled on this host')
      }
      const parsed = validateAssistantSendRequest(params)
      if (!parsed.ok) return fail('invalid_params', parsed.message)
      const res = await surface.followUpTask(parsed.request)
      if (!res.ok) return fail(res.error, res.message)
      notifyChanged(surface)
      return ok({ task: res.task })
    }

    case 'assistant/stop-task': {
      if (surface.stopTask === undefined) {
        return fail('assistant_unavailable', 'Task cancellation is not enabled on this host')
      }
      if (!isRecord(params) || typeof params.sessionId !== 'string' || params.sessionId.trim() === '') {
        return fail('invalid_params', 'sessionId must be a non-empty string')
      }
      const res = await surface.stopTask(params.sessionId.trim())
      if (!res.ok) return fail(res.error, res.message)
      notifyChanged(surface)
      return ok({})
    }

    case 'assistant/send-approval-decide': {
      if (surface.decideSendApproval === undefined) {
        return fail('assistant_unavailable', 'Send approval handling is not enabled on this host')
      }
      const parsed = validateAssistantSendApprovalDecision(params)
      if (!parsed.ok) return fail('invalid_params', parsed.message)
      const res = surface.decideSendApproval(parsed.approvalId, parsed.decision)
      if (!res.ok) return fail(res.error, res.message)
      notifyChanged(surface)
      return ok({})
    }

    case 'assistant/memory-list': {
      if (surface.memoryList === undefined) {
        return fail('assistant_unavailable', 'Assistant memory is not enabled on this host')
      }
      return ok(surface.memoryList())
    }

    case 'assistant/memory-read': {
      if (surface.memoryRead === undefined) {
        return fail('assistant_unavailable', 'Assistant memory is not enabled on this host')
      }
      if (!isRecord(params) || (params.scope !== 'global' && params.scope !== 'project')) {
        return fail('invalid_params', 'scope must be "global" or "project"')
      }
      const workspaceId = typeof params.workspaceId === 'string' ? params.workspaceId : undefined
      const res = surface.memoryRead(params.scope, workspaceId)
      if (!res.ok) return fail(res.error, res.message)
      return ok(res.document)
    }

    case 'assistant/memory-save': {
      if (surface.memorySave === undefined) {
        return fail('assistant_unavailable', 'Assistant memory is not enabled on this host')
      }
      if (!isRecord(params) || (params.scope !== 'global' && params.scope !== 'project') || typeof params.content !== 'string') {
        return fail('invalid_params', 'scope ("global" | "project") and string content are required')
      }
      if (params.expectedHash !== undefined && typeof params.expectedHash !== 'string') {
        return fail('invalid_params', 'expectedHash must be a string')
      }
      const res = await surface.memorySave({
        scope: params.scope,
        content: params.content,
        ...(typeof params.workspaceId === 'string' ? { workspaceId: params.workspaceId } : {}),
        ...(typeof params.expectedHash === 'string' ? { expectedHash: params.expectedHash } : {}),
        allowSensitiveWarning: true,
      })
      if (!res.ok) {
        return {
          ok: false,
          error: {
            code: res.error,
            message: res.message,
            details: res.current === undefined ? {} : { current: res.current },
          },
        }
      }
      notifyChanged(surface)
      return ok({ document: res.document, ...(res.warning === undefined ? {} : { warning: res.warning }) })
    }

    case 'assistant/memory-delete': {
      if (surface.memoryDelete === undefined) {
        return fail('assistant_unavailable', 'Assistant memory is not enabled on this host')
      }
      if (!isRecord(params) || (params.scope !== 'global' && params.scope !== 'project')) {
        return fail('invalid_params', 'scope must be "global" or "project"')
      }
      if (params.expectedHash !== undefined && typeof params.expectedHash !== 'string') {
        return fail('invalid_params', 'expectedHash must be a string')
      }
      const res = await surface.memoryDelete(
        params.scope,
        typeof params.workspaceId === 'string' ? params.workspaceId : undefined,
        typeof params.expectedHash === 'string' ? params.expectedHash : undefined,
      )
      if (!res.ok) {
        return {
          ok: false,
          error: {
            code: res.error,
            message: res.message,
            details: res.current === undefined ? {} : { current: res.current },
          },
        }
      }
      notifyChanged(surface)
      return ok({ document: res.document })
    }

    case 'assistant/memory-restore': {
      if (surface.memoryRestore === undefined) {
        return fail('assistant_unavailable', 'Assistant memory is not enabled on this host')
      }
      if (!isRecord(params) || (params.scope !== 'global' && params.scope !== 'project')) {
        return fail('invalid_params', 'scope must be "global" or "project"')
      }
      if (params.expectedHash !== undefined && typeof params.expectedHash !== 'string') {
        return fail('invalid_params', 'expectedHash must be a string')
      }
      const res = await surface.memoryRestore(
        params.scope,
        typeof params.workspaceId === 'string' ? params.workspaceId : undefined,
        typeof params.expectedHash === 'string' ? params.expectedHash : undefined,
      )
      if (!res.ok) {
        return {
          ok: false,
          error: {
            code: res.error,
            message: res.message,
            details: res.current === undefined ? {} : { current: res.current },
          },
        }
      }
      notifyChanged(surface)
      return ok({ document: res.document })
    }

    default:
      return fail('unknown_method', `Unknown assistant RPC method: ${method}`)
  }
}
