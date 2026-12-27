/**
 * Pure protocol types and validators for assistant follow-up messages
 * (`assistant_send_to_session`) and first-time external-session send approvals.
 */
import { ASSISTANT_TASK_MAX_CHARS } from './assistant.ts'

export const ASSISTANT_APPROVED_SESSIONS_MAX = 512
export const ASSISTANT_SEND_PREVIEW_MAX_CHARS = 1_000
export const ASSISTANT_SEND_APPROVAL_TIMEOUT_MS = 5 * 60 * 1_000

export type AssistantSendMode = 'queue' | 'steer'
export type AssistantSendApprovalDecision = 'allow_once' | 'allow_always' | 'reject'

export interface AssistantSendRequest {
  sessionId: string
  message: string
  mode?: AssistantSendMode
}

export interface AssistantSendApprovalView {
  approvalId: string
  sessionId: string
  sessionTitle: string
  workspaceTitle?: string
  source: 'acp' | 'native'
  mode: AssistantSendMode
  messagePreview: string
  truncated?: boolean
  createdAt: number
  deadlineAt: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function buildSendMessagePreview(
  message: string,
  max: number = ASSISTANT_SEND_PREVIEW_MAX_CHARS,
): { preview: string; truncated: boolean } {
  const chars = Array.from(message)
  if (chars.length <= max) return { preview: message, truncated: false }
  return { preview: `${chars.slice(0, Math.max(0, max - 1)).join('')}…`, truncated: true }
}

/** Pure validator for untrusted `assistant_send_to_session` tool arguments. */
export function validateAssistantSendRequest(
  raw: unknown,
): { ok: true; request: AssistantSendRequest } | { ok: false; message: string } {
  if (!isRecord(raw)) return { ok: false, message: 'send payload must be an object' }
  if (typeof raw.sessionId !== 'string' || raw.sessionId.trim() === '') {
    return { ok: false, message: 'sessionId must be a non-empty string' }
  }
  const sessionId = raw.sessionId.trim()
  if (sessionId.length > 512) {
    return { ok: false, message: 'sessionId is too long' }
  }
  if (typeof raw.message !== 'string' || raw.message.trim() === '') {
    return { ok: false, message: 'message must be a non-empty string' }
  }
  if (raw.message.length > ASSISTANT_TASK_MAX_CHARS) {
    return { ok: false, message: `message exceeds ${String(ASSISTANT_TASK_MAX_CHARS)} characters` }
  }
  let mode: AssistantSendMode | undefined
  if (raw.mode !== undefined) {
    if (raw.mode !== 'queue' && raw.mode !== 'steer') {
      return { ok: false, message: 'mode must be "queue" or "steer"' }
    }
    mode = raw.mode
  }
  return {
    ok: true,
    request: {
      sessionId,
      message: raw.message.trim(),
      ...(mode === undefined ? {} : { mode }),
    },
  }
}

/** Pure validator for untrusted `assistant/send-approval-decide` RPC payloads. */
export function validateAssistantSendApprovalDecision(
  raw: unknown,
): { ok: true; approvalId: string; decision: AssistantSendApprovalDecision } | { ok: false; message: string } {
  if (!isRecord(raw)) return { ok: false, message: 'approval decision payload must be an object' }
  if (typeof raw.approvalId !== 'string' || raw.approvalId.trim() === '') {
    return { ok: false, message: 'approvalId must be a non-empty string' }
  }
  const approvalId = raw.approvalId.trim()
  if (approvalId.length > 256) {
    return { ok: false, message: 'approvalId is too long' }
  }
  if (raw.decision !== 'allow_once' && raw.decision !== 'allow_always' && raw.decision !== 'reject') {
    return { ok: false, message: 'decision must be "allow_once", "allow_always", or "reject"' }
  }
  return { ok: true, approvalId, decision: raw.decision }
}
