/**
 * The CodeBuddy `AskUserQuestion` round-trip for `tests/mock-agent.mjs`.
 *
 * Split out of the mock for the file-size ratchet, and because this scenario is
 * a self-contained protocol story: an ORDINARY permission request whose
 * approval options grant nothing, the real choices in `rawInput.questions`, and
 * the answer arriving over the private `_codebuddy.ai/resolveInterruption`
 * extension rather than in the permission response.
 *
 * Measured on CodeBuddy 2.189.0 (docs/plan/archive/codebuddy-question-asks.md): a host
 * that only replies to the permission request makes the agent report "the user
 * chose not to answer", so the mock PARKS the turn until the extension lands and
 * echoes the answer that actually ARRIVED. `cbanswer=timeout` is therefore the
 * symptom of the original bug, not a flaky test.
 */

import { appendFileSync } from 'node:fs'
import { methods } from '@agentclientprotocol/sdk'

/** The tool call id the mock reports and the extension must name back. */
export const MOCK_CB_CALL_ID = 'call_00_mock_cbask'

/** Prompt marker that triggers the scenario. */
export const CBASK_MARKER = 'CBASK'

/** Waiter per tool call id; settled by {@link registerResolveHandler}. */
const waiters = new Map()

/** Resolve when the answer for `toolCallId` arrives, or to `timeout`. */
export function waitForAnswer(toolCallId, timeoutMs) {
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      waiters.delete(toolCallId)
      resolve('timeout')
    }, timeoutMs)
    timer.unref?.()
    waiters.set(toolCallId, label => {
      clearTimeout(timer)
      waiters.delete(toolCallId)
      resolve(label)
    })
  })
}

/**
 * The question tool call, byte for byte as CodeBuddy 2.189.0 sends it under a
 * declared capability (shape B — the tool name names the real tool).
 */
export const QUESTION_TOOL_CALL = {
  toolCallId: MOCK_CB_CALL_ID,
  title: 'AskUserQuestion',
  _meta: { 'codebuddy.ai/toolName': 'AskUserQuestion' },
  rawInput: {
    questions: [{
      question: 'Which bug should I fix first?',
      header: 'Priority',
      options: [{ label: 'Crash on save' }, { label: 'Slow list', description: 'List loads in 4s' }],
    }],
  },
}

/** The approval options CodeBuddy offers beside its questions — none is an answer. */
export const APPROVAL_OPTIONS = [
  { optionId: 'allow_always', name: 'Always Allow', kind: 'allow_always' },
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
]

/** The first chosen label of an `answers` payload, for the echo. */
export function firstLabelOf(answers) {
  const first = answers !== null && typeof answers === 'object' ? Object.values(answers)[0] : undefined
  return Array.isArray(first) ? first.join(',') : String(first ?? '')
}

/**
 * The echo suffix naming what ARRIVED on the extension (`cbanswer=timeout` when
 * nothing did — the exact symptom of a host that only replies to the permission
 * request). Empty for a turn that never asked.
 */
export function cbTag(cbAnswer) {
  return cbAnswer === undefined ? '' : ` cbanswer=${cbAnswer}`
}

/**
 * Run one question round-trip and report what happened on both channels.
 *
 * Returns the PERMISSION answer (which must be `cancelled`: replying `allow`
 * makes the agent say "the user chose not to answer") and the label that arrived
 * on the extension (`timeout` when nothing did).
 */
export async function askQuestion(client, sessionId) {
  // Register the waiter BEFORE asking: the plugin delivers over the extension
  // and only THEN replies to the permission request, so the answer can land
  // while the ask is still in flight.
  const answerPending = waitForAnswer(MOCK_CB_CALL_ID, 5000)
  const response = await client.request(methods.client.session.requestPermission, {
    sessionId,
    toolCall: QUESTION_TOOL_CALL,
    options: APPROVAL_OPTIONS,
  })
  const permissionAnswer = response.outcome.outcome === 'selected' ? response.outcome.optionId : 'cancelled'
  return { permissionAnswer, cbAnswer: await answerPending }
}

/**
 * Register the private extension on the mock's agent app.
 *
 * `MOCK_CB_NO_EXTENSION=1` makes it throw — the shape an older build that never
 * implemented the method produces (`-32601`), which the plugin must report as a
 * FAILED delivery instead of settling the ask.
 */
export function registerResolveHandler(app, sessions) {
  // Three-argument form: the SDK rejects an unknown method unless a params
  // parser is supplied, and this extension is not in its schema table.
  return app.onRequest('_codebuddy.ai/resolveInterruption', params => params, async ctx => {
    if (process.env.MOCK_CB_NO_EXTENSION === '1') {
      throw new Error('Method not found: _codebuddy.ai/resolveInterruption')
    }
    const { toolCallId, answers, sessionId } = ctx.params ?? {}
    // The agent only knows the ids it handed out in `session/new` / `load`. The
    // host also keeps its own UUID, and sending THAT would look fine in a test
    // while reaching nothing on a real agent.
    if (!sessions.has(sessionId)) throw new Error(`unknown ACP session ${String(sessionId)}`)
    const label = firstLabelOf(answers)
    if (process.env.MOCK_CB_ANSWER_LOG !== undefined) {
      appendFileSync(process.env.MOCK_CB_ANSWER_LOG, `${String(toolCallId)} ${label}\n`)
    }
    // A slow ack widens the host's in-flight window, so a test can prove what
    // happens when the user acts WHILE the answer is still on the wire.
    const delay = Number(process.env.MOCK_CB_DELAY_MS ?? '0')
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
    waiters.get(toolCallId)?.(label)
    return { resolved: true, queued: false }
  })
}
