/**
 * Bridge-side handler for ACP `elicitation/create` requests.
 *
 * Kept out of `agent-bridge.ts` so the bridge file stays within the file-size
 * ratchet while giving elicitation asks the exact same lifecycle guarantees as
 * permission asks: live SSE broadcast, reconnect replay via `ElicitationLedger`,
 * bounded deadline expiry (`elicitationTimeoutMs`, settling as `cancel` + one
 * `agent/notice`), stall-watchdog exemption, `AbortSignal` cleanup, and
 * session-close settlement.
 */

import type { CreateElicitationRequest, CreateElicitationResponse } from '@agentclientprotocol/sdk'
import {
  elicitationRequestFrame,
  parseElicitationForm,
  type ElicitationLedger,
  type EventHub,
} from '../impl.ts'
import type { ElicitationOutcome } from '../protocol.ts'
import { lifecycleOf } from './session-lifecycle.ts'
import type { LiveSession } from './turn-stream.ts'

export interface ElicitationBridgeHost {
  readonly agentId: string
  readonly elicitationTimeoutMs: number
  readonly hub: EventHub
  readonly elicitations: ElicitationLedger
  /** Allow hidden sessions owned by the hosted personal assistant to surface form asks in its own UI. */
  readonly allowHiddenElicitations?: boolean
  sessionByAcpId(acpSessionId: string): LiveSession | undefined
  touch(): void
}

function noticeLabel(title: string | undefined, message: string): string {
  const raw = title ?? (message !== '' ? message : 'form')
  return raw.length > 80 ? `${raw.slice(0, 79)}…` : raw
}

/**
 * An ask this client cannot show never gets a card, so the ONLY trace it can
 * leave is a log line (constraint 38: notices live in the settings log, not the
 * transcript) — and without it the whole round trip is silent: the agent's
 * question is answered `cancel`, the model is told the user dismissed it, and
 * nobody was ever asked. Constraint 29's "no silent drops" applies to every
 * ACP payload, questions included.
 *
 * The reason is said in the notice text itself, because each one needs a
 * different fix: an unreadable schema is an agent/protocol mismatch, while a
 * missing session means the ask outlived the process it arrived on (a released
 * or re-keyed ACP session) — the same class of loss the permission path
 * reports through `agent/notice`.
 */
function droppedAskNotice(host: ElicitationBridgeHost, text: string): void {
  host.hub.broadcast({ type: 'agent/notice', agentId: host.agentId, level: 'error', text })
}

export async function handleBridgeElicitationRequest(
  host: ElicitationBridgeHost,
  params: CreateElicitationRequest,
  signal?: AbortSignal,
): Promise<CreateElicitationResponse> {
  const form = parseElicitationForm(params)
  if (form === undefined) {
    // URL mode is not advertised by this client; a malformed form cannot be
    // rendered. Either way the agent waits on an answer nobody will give.
    const mode = typeof params?.mode === 'string' ? params.mode : 'unknown'
    droppedAskNotice(host, `acp: ${host.agentId} asked "${noticeLabel(undefined, params?.message ?? '')}" but this client cannot render a "${mode}" elicitation; answered cancel`)
    return { action: 'cancel' }
  }
  const session = host.sessionByAcpId(form.acpSessionId)
  if (session === undefined || lifecycleOf(session) === 'closed') {
    // The ask arrived for an ACP session this bridge no longer serves — a
    // released session, or one that was re-keyed onto another process. There is
    // no conversation to attach the card to, and no ledger entry to answer it
    // later, so say so instead of dropping it.
    droppedAskNotice(host, `acp: ${host.agentId} asked "${noticeLabel(form.title, form.message)}" on ACP session "${form.acpSessionId}" which is no longer live; answered cancel`)
    return { action: 'cancel' }
  }
  if (session.hidden === true && host.allowHiddenElicitations !== true) {
    // A temporary advisor session has no browser surface (D17/R13): answer
    // immediately instead of holding the review open on an unanswerable card.
    host.hub.broadcast({
      type: 'agent/notice',
      agentId: host.agentId,
      level: 'info',
      text: `acp: ${host.agentId} asked "${noticeLabel(form.title, form.message)}" in a hidden temporary session; answered cancel`,
      quiet: true,
    })
    return { action: 'cancel' }
  }

  // An elicitation ask is the agent speaking, not silence.
  session.lastAgentActivityAt = Date.now()
  const timeoutMs = host.elicitationTimeoutMs
  const deadlineAt = timeoutMs > 0 ? Date.now() + timeoutMs : undefined
  const view = {
    ...(session.dshSessionId === undefined ? {} : { dshSessionId: session.dshSessionId }),
    ...(form.toolCallId === undefined ? {} : { toolCallId: form.toolCallId }),
    message: form.message,
    ...(form.title === undefined ? {} : { title: form.title }),
    ...(form.description === undefined ? {} : { description: form.description }),
    fields: form.fields,
    ...(form.omittedFields === undefined ? {} : { omittedFields: form.omittedFields }),
    ...(form.omittedOptions === undefined ? {} : { omittedOptions: form.omittedOptions }),
    ...(deadlineAt === undefined ? {} : { deadlineAt }),
  }

  return new Promise<CreateElicitationResponse>(resolve => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let detachSignal: (() => void) | undefined
    const requestId = host.elicitations.create(session.sessionId, (outcome: ElicitationOutcome) => {
      clearTimeout(timer)
      detachSignal?.()
      host.touch()
      session.lastAgentActivityAt = Date.now()
      host.hub.broadcast({
        type: 'elicitation/resolved',
        requestId,
        sessionId: session.sessionId,
        action: outcome.action,
      })
      resolve(outcome.action === 'accept'
        ? { action: 'accept', content: outcome.content }
        : { action: outcome.action })
    }, view)

    host.hub.broadcast(elicitationRequestFrame({ requestId, sessionId: session.sessionId, ...view }))

    if (deadlineAt !== undefined) {
      const label = noticeLabel(form.title, form.message)
      timer = setTimeout(() => {
        if (!host.elicitations.has(requestId)) return
        host.hub.broadcast({
          type: 'agent/notice',
          agentId: host.agentId,
          level: 'info',
          text: `acp: elicitation request "${label}" timed out after ${String(Math.round(timeoutMs / 1000))}s; cancelled`,
        })
        host.elicitations.respond(requestId, { action: 'cancel' })
      }, Math.max(0, deadlineAt - Date.now()))
      timer.unref?.()
    }

    if (signal !== undefined) {
      const onAbort = (): void => {
        if (!host.elicitations.has(requestId)) return
        host.elicitations.respond(requestId, { action: 'cancel' })
      }
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      detachSignal = () => { signal.removeEventListener('abort', onAbort) }
    }
  })
}
