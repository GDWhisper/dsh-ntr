/**
 * The CodeBuddy 2.179.0 detached-worker ("DISPATCH") scenario family for
 * `tests/mock-agent.mjs`. Extracted verbatim from the prompt handler so the
 * entry file stays under the repository's effective-line cap.
 *
 * Dependencies are passed explicitly (`{ send, text, sleep }`) so this module
 * owns no connection state or mutable counters.
 */

export async function runDispatchScenario({ send, text, sleep }) {
  // The detached-worker shape CodeBuddy 2.179.0 produces with multitask
  // on, with the measured wire details:
  //  - the dispatch call names its tool (`codebuddy.ai/toolName: "Agent"`)
  //    and the parent turn's ids on its FIRST send;
  //  - the SAME call is re-sent with `codebuddy.ai/isBackground: true` /
  //    `isSubagent` / `subagentType` once the worker runs detached — the
  //    structural signal, no English text needed;
  //  - the ack update names the tool again; the dispatch COMPLETION carries
  //    no `_meta` at all (the real wire sends it bare);
  //  - the worker's updates name their parent call (`parentToolCallId`) and
  //    a request id of their own (`req-worker`);
  //  - the drain's TaskOutput names `TaskOutput`, the final parent text
  //    carries only `requestId`, and both use the RESPONSE's conversation
  //    request id (`req-dispatch`) unless the drain announced another.
  const dispatchId = 'agent_dispatch'
  const secondId = 'agent_dispatch_two'
  const drainId = 'req-dispatch'
  const altId = 'req-alt'
  const workerId = 'req-worker'
  const secondWorkerId = 'req-worker-two'
  const slow = text.includes('DISPATCHSLOW')
  const silent = text.includes('DISPATCHSILENT')
  const two = text.includes('DISPATCHTWO')
  // The drain's answer arrives in TWO waves with a gap WIDER than the
  // quiet window, so a test can interject a user turn between them (the
  // interjected turn then folds the tail and consumes the drain).
  const split = text.includes('DISPATCHSPLIT')
  // The drain SWITCHES runs mid-collection: run A speaks, then a second
  // `unsolicitedTurn` announcement hands the ambient to run B, which
  // speaks too. Two independent reports, never one mixed report.
  const switchRuns = text.includes('DISPATCHSWITCH')
  // The drain opens a tool call MID-ANSWER that outlives the quiet window
  // (its completion frame arrives BARE, no `_meta`): the wake must wait for
  // the close instead of firing half a report.
  const toolDrain = text.includes('DISPATCHTOOL')
  // The tool's ONLY frame is a `tool_call_update` with an UNKNOWN status:
  // "unknown = unclosed" must hold the quiet wake back to the ceiling cut.
  const weirdTool = text.includes('DISPATCHWEIRDTOOL')
  const fast = text.includes('DISPATCHFAST')
  const parked = text.includes('DISPATCHPARKED')
  const noDrain = text.includes('DISPATCHNODRAIN')
  const ackNoDrain = text.includes('DISPATCHACKNODRAIN')
  const lateDrain = text.includes('DISPATCHLATEDRAIN')
  const altFirst = text.includes('DISPATCHALTFIRST')
  const completedMeta = text.includes('DISPATCHCOMPLETEMETA')
  // A SYNCHRONOUS subagent: the child's own turn streams with
  // `parentToolCallId` (CodeBuddy labels child updates this way for sync AND
  // detached workers), but the dispatch is never re-sent with
  // `isBackground`. The tool completes and the parent answers in the SAME
  // turn; no drain follows, so the turn must close at the response.
  const sync = text.includes('DISPATCHSYNC')
  // The worker's own completion reports `failed` WITH the agent's reason
  // in `content` (still no `_meta`: matched by callId alone).
  const failed = text.includes('DISPATCHFAILED')
  // The first `tool_call` frame carries no status at all: the lifecycle
  // record starts `pending` until a worker update arrives.
  const noStatus = text.includes('DISPATCHNOSTATUS')
  // A long but healthy worker: it keeps emitting updates well past the
  // client's worker-phase SILENCE window. Those updates must push that
  // window out instead of letting a fixed total runtime cut the turn.
  const keepAlive = text.includes('DISPATCHKEEPALIVE')
  // A worker blocked inside ONE long tool call: it opens the call and then
  // emits nothing for longer than the client's SHORT worker silence
  // window. The open call alone must move the wait to the long tier.
  const longTool = text.includes('DISPATCHLONGTOOL')
  // An open tool call that outlives any test-scale ceiling: the worker is
  // presumed wedged and the idle clock may release it before it finishes.
  const ultraLongTool = text.includes('DISPATCHULTRALONGTOOL')
  // The real first send omits `rawInput` (repl display) AND the title, so
  // its only label source is `_meta.toolName`. The identity arrives later,
  // on the result frame's `_meta` — the shape this variant pins.
  const identityOnly = text.includes('DISPATCHMETA')
  // The run the PARENT's own steps carry. Normally the response's
  // conversation request id; an early announcement can name another.
  let parentRun = drainId
  const notify = (update, meta) => send(meta === undefined ? update : { ...update, _meta: meta })
  const dispatchCall = callId => ({
    sessionUpdate: 'tool_call',
    toolCallId: callId,
    title: 'Agent',
    kind: 'other',
    ...(noStatus ? {} : { status: 'in_progress' }),
    ...(identityOnly ? {} : {
      rawInput: {
        description: 'audit the repo',
        subagent_type: 'general-purpose',
        name: 'explorer',
        prompt: 'read the tree',
      },
    }),
  })
  const firstMeta = {
    'codebuddy.ai/toolName': 'Agent',
    'codebuddy.ai/requestId': drainId,
    'codebuddy.ai/conversationRequestId': drainId,
  }
  // No `toolName` here: the re-send is about the WORKER, not the call.
  const resendMeta = {
    'codebuddy.ai/isBackground': true,
    'codebuddy.ai/isSubagent': true,
    'codebuddy.ai/subagentType': 'general-purpose',
    'codebuddy.ai/requestId': drainId,
  }
  const ackMeta = {
    'codebuddy.ai/toolName': 'Agent',
    'codebuddy.ai/requestId': drainId,
    'codebuddy.ai/conversationRequestId': drainId,
  }
  const sendFirst = callId => notify(dispatchCall(callId), firstMeta)
  const sendResend = callId => notify(dispatchCall(callId), resendMeta)
  // The result frame's identity meta: the first place the role and task
  // line can be read when the first send omitted `rawInput`.
  const sendIdentity = callId => notify({
    sessionUpdate: 'tool_call_update',
    toolCallId: callId,
    status: 'in_progress',
  }, {
    ...resendMeta,
    'codebuddy.ai/description': 'audit the repo',
  })
  const sendAck = callId => notify({
    sessionUpdate: 'tool_call_update',
    toolCallId: callId,
    status: 'in_progress',
    content: [{
      type: 'content',
      content: {
        type: 'text',
        text: 'Started general-purpose agent: explorer\nagent_id: agent-1\nThe worker is running detached (no team). Wait for <task-notification>, then call TaskOutput once for the full report.',
      },
    }],
  }, ackMeta)
  const sendWorker = (update, id = workerId, parent = dispatchId) => notify(update, {
    'codebuddy.ai/requestId': id,
    'codebuddy.ai/parentToolCallId': parent,
  })
  // The parent's own steps: requestId only (TaskOutput names its tool; the
  // final prose names nothing).
  const sendDrain = (update, toolName) => notify(update, {
    'codebuddy.ai/requestId': parentRun,
    ...(toolName === undefined ? {} : { 'codebuddy.ai/toolName': toolName }),
  })
  // The real completion frame: NO `_meta` at all.
  const sendCompleted = (callId, status = 'completed', content) => notify({
    sessionUpdate: 'tool_call_update',
    toolCallId: callId,
    status,
    ...(content === undefined ? {} : { content }),
  })
  const announce = id => notify({ sessionUpdate: 'session_info_update' }, {
    'codebuddy.ai/unsolicitedTurn': { requestId: id, reason: 'background_drain' },
    'codebuddy.ai/requestId': id,
  })
  // The coordinator's own message ("已派…"): this turn's parent prose, so
  // it carries the parent run's request id and nothing else.
  const sendParentText = text => notify(
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    { 'codebuddy.ai/requestId': parentRun },
  )
  // Worker's own turn: prose, a tool, its report. None of it is the
  // session's answer; it belongs in the ACP transcript view.
  const workerTurn = async (id, parent, toolCallId) => {
    await sendWorker({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'WORKER-THOUGHT ' } }, id, parent)
    await sendWorker({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'WORKER-INTERNAL-TEXT ' } }, id, parent)
    await sendWorker({ sessionUpdate: 'tool_call', toolCallId, title: 'Bash', kind: 'execute', status: 'in_progress', rawInput: { command: 'rg TODO src' } }, id, parent)
    await sleep(ultraLongTool ? 10_000 : longTool ? 2_500 : slow ? 400 : 60)
    await sendWorker({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'src/a.ts:3 TODO' } }] }, id, parent)
    await sendWorker({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'WORKER-REPORT-TEXT ' } }, id, parent)
    if (keepAlive) {
      // Live evidence far beyond the client's 1.5s worker-phase window.
      for (let tick = 0; tick < 7; tick += 1) {
        await sleep(300)
        await sendWorker({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: `WORKER-KEEPALIVE-${String(tick)} ` } }, id, parent)
      }
    }
    if (slow) await sleep(400)
  }
  const drainTurn = async (finalText = 'DISPATCH-FINAL-ANSWER', announceRun = true) => {
    if (announceRun && !altFirst) await announce(parentRun)
    await sendDrain({ sessionUpdate: 'tool_call', toolCallId: 'drain_task_output', title: 'TaskOutput', kind: 'read', status: 'in_progress' }, 'TaskOutput')
    await sleep(slow ? 300 : 40)
    await sendDrain({ sessionUpdate: 'tool_call_update', toolCallId: 'drain_task_output', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'WORKER REPORT BODY' } }] })
    // The parent's own answer — the text the main chat must receive.
    await sendDrain({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: finalText } })
  }

  await sendFirst(dispatchId)
  if (sync) {
    // The child's own turn streams (`parentToolCallId`, no `isBackground`),
    // the tool returns its result, and the parent consumes it and answers —
    // all before the prompt response. Nothing runs off-turn, so the response
    // must settle the turn normally instead of holding for a drain that will
    // never come.
    await workerTurn(workerId, dispatchId, 'worker_bash')
    await sendCompleted(dispatchId)
    await sendParentText('DISPATCH-SYNC-ANSWER ')
    return { stopReason: 'end_turn', _meta: { 'codebuddy.ai/conversationRequestId': drainId, 'codebuddy.ai/requestId': drainId } }
  }
  if (completedMeta) {
    // One frame that is simultaneously the detached re-send and the
    // completion, on a dispatch nobody has reported yet. The row must not
    // light: its work is already over.
    await notify({ sessionUpdate: 'tool_call_update', toolCallId: dispatchId, status: 'completed' }, resendMeta)
    await sleep(20)
    return { stopReason: 'end_turn', _meta: { 'codebuddy.ai/conversationRequestId': drainId, 'codebuddy.ai/requestId': drainId } }
  }
  if (identityOnly) {
    // The worker is already alive before the parent's result frame, so the
    // detached evidence arrives WITHOUT a usable label: the client must
    // not report a bare "Agent" row, only wait for the identity below.
    await sendWorker({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'WORKER-THOUGHT ' } })
    await sendIdentity(dispatchId)
  } else {
    await sendResend(dispatchId)
  }
  if (two) {
    await sendFirst(secondId)
    await sendResend(secondId)
  }
  const response = {
    stopReason: 'end_turn',
    _meta: { 'codebuddy.ai/conversationRequestId': drainId, 'codebuddy.ai/requestId': drainId },
  }
  if (noDrain) {
    // The worker never reports back and the coordinator says nothing: only
    // the client's worker-phase ceiling can end this turn.
    await sleep(30)
    return response
  }
  // The coordinator's acknowledgement, then the prompt response: on the
  // wire the parent turn is OVER while the worker runs on.
  await sleep(20)
  await sendAck(dispatchId)
  if (two) await sendAck(secondId)
  await sleep(20)
  await sendParentText('DISPATCH-ACK ')
  if (ackNoDrain) {
    // Acked, then silence: the dispatch never reports.
    await sleep(120)
    return response
  }
  if (fast) {
    // The worker is so fast it reports, streams and completes BEFORE the
    // response; the drain still follows the parent's answer.
    await workerTurn(workerId, dispatchId, 'worker_bash')
    await sendCompleted(dispatchId)
    setTimeout(() => { void drainTurn() }, 30)
    return response
  }
  if (altFirst) {
    // The drain announces itself BEFORE the response, under its own id.
    await announce(altId)
    parentRun = altId
  }
  if (parked) {
    // The response lands BETWEEN driver steps: the ack was the cutting
    // event and the host has not opened the next step yet. The worker
    // starts while the host is away; the parked hold must adopt its step.
    setTimeout(() => {
      void (async () => {
        await workerTurn(workerId, dispatchId, 'worker_bash')
        await sendCompleted(dispatchId)
        await drainTurn()
      })()
    }, 30)
    return response
  }
  await sleep(slow ? 120 : 60)
  setTimeout(() => {
    void (async () => {
      if (two) {
        // The drain announced itself while BOTH dispatches were running:
        // the first report must not arm its quiet clock, so the turn must
        // still be holding after it.
        await announce(parentRun)
        await workerTurn(workerId, dispatchId, 'worker_bash')
        await sendCompleted(dispatchId)
        await sendDrain({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DISPATCH-TWO-A-DONE ' } })
        await sleep(120)
        await workerTurn(secondWorkerId, secondId, 'worker_bash_two')
        await sendCompleted(secondId)
        await sendDrain({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DISPATCH-TWO-B-DONE ' } })
        await drainTurn('DISPATCH-TWO-FINAL ', false)
        return
      }
      if (silent) await sleep(600)
      if (lateDrain) {
        // The dispatch completes WITHOUT meta and the drain is not
        // announced for a while: the completion alone must start the drain
        // phase (its quiet window then closes the turn).
        await workerTurn(workerId, dispatchId, 'worker_bash')
        await sendCompleted(dispatchId)
        await sleep(400)
        await drainTurn('DISPATCH-LATE-ANSWER')
        return
      }
      await workerTurn(workerId, dispatchId, 'worker_bash')
      await sendCompleted(
        dispatchId,
        failed ? 'failed' : 'completed',
        failed ? [{ type: 'content', content: { type: 'text', text: 'WORKER-FAILED-REASON' } }] : undefined,
      )
      if (split) {
        // The drain announces itself and answers in two waves (the gap is
        // wider than the client's quiet window): a user turn landing in the
        // gap folds the tail into its own bubble and consumes the drain.
        await announce(parentRun)
        await sendDrain({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DISPATCH-INT-HEAD ' } })
        await sleep(600)
        await sendDrain({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DISPATCH-INT-TAIL' } })
        return
      }
      if (switchRuns) {
        // Run A announces and speaks; the announcement of run B hands the
        // ambient record over mid-collection; B speaks; A then emits one
        // late line that must stay transcript-only (A's answer is out).
        parentRun = 'req-run-a'
        await announce(parentRun)
        await sendDrain({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DISPATCH-RUN-A-TEXT ' } })
        await sleep(80)
        parentRun = 'req-run-b'
        await announce(parentRun)
        await sleep(40)
        await sendDrain({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DISPATCH-RUN-B-TEXT ' } })
        setTimeout(() => {
          void notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DISPATCH-RUN-A-LATE ' } }, { 'codebuddy.ai/requestId': 'req-run-a' })
        }, 700)
        return
      }
      if (weirdTool) {
        // Head text, then a tool call whose ONLY frame carries an UNKNOWN
        // status (`running`) — no opening `tool_call`, no close frame at
        // all. "Unknown = unclosed" must hold the quiet wake back: only the
        // `ambientMaxMs` cut delivers, with its truncation marker.
        await announce(parentRun)
        await sendDrain({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DISPATCH-TOOL-HEAD ' } })
        await sendDrain({ sessionUpdate: 'tool_call_update', toolCallId: 'drain_unknown_tool', status: 'running' }, 'TaskOutput')
        return
      }
      if (toolDrain) {
        // Head text, then a tool call that runs LONGER than the quiet
        // window, then a BARE completion (the real wire's shape: no
        // `_meta` at all) and the tail text. One wake, both halves.
        await announce(parentRun)
        await sendDrain({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DISPATCH-TOOL-HEAD ' } })
        await sendDrain({
          sessionUpdate: 'tool_call',
          toolCallId: 'drain_long_tool',
          title: 'TaskOutput',
          kind: 'read',
          status: 'in_progress',
        }, 'TaskOutput')
        await sleep(700)
        await sendCompleted('drain_long_tool', 'completed', [{ type: 'content', content: { type: 'text', text: 'LONG TOOL OUTPUT' } }])
        await sendDrain({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DISPATCH-TOOL-TAIL' } })
        return
      }
      await drainTurn(altFirst ? 'DISPATCH-ALT-ANSWER' : 'DISPATCH-FINAL-ANSWER')
      if (text.includes('DISPATCHTWICE')) {
        // CodeBuddy reuses the conversation-level request id for EVERY
        // drain. After the first report's quiet delivery consumes that id,
        // the second drain re-announces the SAME id — it must wake again.
        await sleep(900)
        await announce(parentRun)
        await drainTurn('DISPATCH-SECOND-ANSWER', false)
      }
      if (text.includes('DISPATCHLATE')) {
        // The SAME drained run speaks once more, long after its quiet
        // window closed: the answer was already delivered, so this late
        // line must stay transcript-only (no second wake, no second
        // bubble). A drained run may legitimately revive (`reviveAmbientId`)
        // — the consumed-id table is what stops a duplicate answer.
        setTimeout(() => {
          void sendDrain({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DISPATCH-LATE-LINE ' } })
        }, 700)
      }
    })()
  }, 30)
  return response
}
