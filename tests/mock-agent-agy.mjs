/**
 * Antigravity transcript shape for the scripted mock agent (the "AGY-LATE"
 * seam). Split out of mock-agent.mjs so that file stays inside the line
 * ratchet; the host keeps one call and this module owns the wire shape.
 *
 * MOCK_AGY_STORE=<dir>: the Antigravity transcript shape (see
 * docs/plan/archive/antigravity-late-output.md). An "AGY_LATE" prompt answers normally;
 * `agyLateAnswer` then schedules one second after the TURN RESPONSE a
 * `PLANNER_RESPONSE` append to
 * `<dir>/brain/<sessionId>/.system_generated/logs/transcript_full.jsonl`, with
 * NO `session/update` — exactly how agy reports work finished after `end_turn`.
 * "AGY_REPLAY" makes the next prompt replay that step's thinking AND text
 * before its own answer (agy flushes the backlog when a prompt arrives); the
 * `AGY_REPLAY_PARTIAL` variant sends only the first half of the text and ends
 * the turn; `AGY_REPLAY_THOUGHT_ONLY` ends it after the thinking alone;
 * `AGY_REPLAY_HOLD` holds the half prefix open for a cancel.
 * "AGY_ECHO" opens the turn with a `user_message_chunk` echo of the user's own
 * text (agy sends one on every prompt); the answer mirror must not repeat it.
 *
 * "AGY_DISPATCH" prompts script the `invoke_subagent` wire shape (task 1 of
 * docs/plan/archive/antigravity-subagent-panel.md): an ordinary tool call titled
 * "Run invoke_subagent" whose COMPLETED result only says the child was
 * CREATED — no CodeBuddy `_meta` anywhere, and no completion frame ever.
 * Variants: AGY_DISPATCHLATE (result lands after the turn response),
 * AGY_DISPATCHSLOW (result after 1.2s, so a test can cancel first),
 * AGY_DISPATCHNORESULT (no result at all), AGY_DISPATCHTWO (two dispatches),
 * AGY_DISPATCHBARE (rawInput without Role / TypeName),
 * AGY_DISPATCHWIRELESS (completed result with NO content — agy 1.5.5's real
 * wire shape; the conversationId must be recovered from the parent transcript),
 * AGY_DISPATCHWIRELESSSTALE (the same, with the creation step dated 6s BEFORE
 * the wire frame reaches the plugin — concurrent children),
 * AGY_DISPATCHWIRELESSTOOOLD (the same, dated 600s before — the poll must
 * still drop it as history and leave the row pending),
 * AGY_DISPATCHBATCH (four concurrent wireless dispatches whose creation
 * steps started 19/16/14/11s before the shared Completed At instant — the
 * session-1647b29e mis-pairing regression),
 * AGY_DISPATCHBACKLOG (the test delays creation while growing the parent file).
 * Under MOCK_AGY_STORE the in-turn variants also write the child's brain
 * transcript (task 2): the file appears with its first step at creation-result
 * time, then a scenario marker schedules the rest —
 * AGY_DISPATCHREPORT (tool step, then child DONE + parent SYSTEM_MESSAGE
 * report in the SAME write), AGY_DISPATCHCHILDDONE (child DONE only, no
 * parent report), AGY_DISPATCHERROR (two ERROR tool steps, then DONE +
 * report), AGY_DISPATCHMIDTURN (an INTERMEDIATE planner DONE at step 2,
 * GENERIC work at steps 3–5, the parent report only afterwards — the row
 * must stay running until the report), AGY_DISPATCHOPENTOOL (a RUNNING
 * tool step, then silence), AGY_DISPATCHNOFILE (no child file at all; only
 * the parent report lands), AGY_DISPATCHFAIL (child ERROR_MESSAGE steps, then
 * the parent's sender=system failure report — the measured death shape),
 * AGY_DISPATCHFAILWIRELESS (wireless result + creation step and failure report
 * in ONE write — the same-batch recovery regression),
 * AGY_DISPATCHSILENT / plain (the first step is
 * the whole story). AGY_DISPATCHTWO also scripts the SECOND child's own
 * transcript (an open tool step, then silence): the first child finishes
 * via its report while the sibling stays running.
 * AGY_REAUDIT (after an AGY_DISPATCHREPORT run) scripts agy's own native
 * `send_message` (rawInput Message + Recipient = the existing child id) plus
 * the child's new steps; the test appends the parent report itself, after it
 * has seen the reopened row count those steps: the finished row must go back
 * to running and then complete again. AGY_REAUDITREPLAY[=<callId>] re-sends
 * an older send_message opening frame's id instead of opening a new call.
 * MOCK_AGY_LOAD_REPLAY=1: `session/load` replays the dispatch + result frames
 * (agy's real replay shape is unmeasured; the plugin must skip the whole
 * load window fail-open).
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const AGY_STORE = process.env.MOCK_AGY_STORE
/** The completed tool call an agy turn announces and the next prompt replays. */
const AGY_CALL_ID = 'call_agy_1'
/** The dispatch call ids the AGY_DISPATCH scenarios open. */
const AGY_DISPATCH_ID = 'agy_dispatch_1'
const AGY_DISPATCH_ID_TWO = 'agy_dispatch_2'
const AGY_BATCH_IDS = ['agy_dispatch_batch_1', 'agy_dispatch_batch_2', 'agy_dispatch_batch_3', 'agy_dispatch_batch_4']
/** Session-1647b29e: Created At ages of the four serial creation steps. */
const AGY_BATCH_AGES = [19, 16, 14, 11]
const agyStepIndex = new Map()
/** send_message toolCallIds seen per session (AGY_REAUDIT / replay). */
const agySendIds = new Map()
const agyLateAnswers = new Map()
/** Thinking of the late step, replayed beside its content (measured agy shape). */
const agyLateThoughts = new Map()
/** Answer text waiting for its turn's response (`agyLateAnswer`). */
const agyPendingLate = new Map()

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** The dispatch `tool_call`: title + rawInput are the ONLY identity evidence. */
function agyDispatchCall(toolCallId, role) {
  return {
    sessionUpdate: 'tool_call',
    toolCallId,
    title: 'Run invoke_subagent',
    kind: 'other',
    status: 'pending',
    rawInput: role === undefined
      ? { Model: 'inherit', Prompt: 'migrate the license headers' }
      : { Model: 'inherit', Prompt: 'migrate the license headers', Role: role, TypeName: 'self' },
  }
}

/** The creation result: `completed` means CREATED, never "child finished". */
function agyDispatchResult(toolCallId, sessionId, suffix, wireless = false) {
  const childId = `agy-child-${sessionId}-${suffix}`
  const text = `Created the following subagent:\n${JSON.stringify({
    conversationId: childId,
    logAbsoluteUri: `file:///mock/brain/${childId}/.system_generated/logs/transcript.jsonl`,
    workspaceUris: [],
  })}`
  // agy 1.5.5's real completed frame carries NO usable content (measured:
  // session-a12ff72b). The creation payload lives only in the parent
  // transcript's GENERIC step; `wireless` reproduces that wire shape.
  return {
    sessionUpdate: 'tool_call_update',
    toolCallId,
    status: 'completed',
    ...(wireless ? {} : { content: [{ type: 'content', content: { type: 'text', text } }] }),
  }
}

/**
 * The parent-transcript GENERIC creation step agy writes beside the wire
 * result. The poll recovers the conversationId from here when the wire frame
 * carries no content. Uses the parent step counter so indices stay ordered.
 * `ageSeconds` backdates the step (its created_at and `Created At` line): agy
 * writes it BEFORE the wire frame reaches the plugin. `completedAgeSeconds`
 * (default: the same age) backdates the content's `Completed At` line, the
 * instant the poll's claim window keys on. `baseMs` pins both to one instant
 * so a batch can share it (the regression must not depend on write timing).
 */
function agyCreationStep(sessionId, childId, ageSeconds = 0, completedAgeSeconds = ageSeconds, baseMs = Date.now()) {
  if (AGY_STORE === undefined) return
  try {
    ensureAgyTranscript(sessionId)
    const index = (agyParentStep.get(sessionId) ?? 0) + 1
    agyParentStep.set(sessionId, index)
    const created = new Date(baseMs - ageSeconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
    const completed = new Date(baseMs - completedAgeSeconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
    const content = `Created At: ${created}\nCompleted At: ${completed}\nCreated the following subagent:\n${JSON.stringify({
      conversationId: childId,
      logAbsoluteUri: `file:///mock/brain/${childId}/.system_generated/logs/transcript.jsonl`,
      workspaceUris: [],
    })}`
    const dir = join(AGY_STORE, 'brain', sessionId, '.system_generated', 'logs')
    const dated = ageSeconds > 0
      ? { created_at: created }
      : {}
    appendFileSync(join(dir, 'transcript_full.jsonl'), agyStepLine(index, 'GENERIC', 'DONE', content, 'MODEL', dated))
  } catch {
    // Best effort: a transcript write never changes the agent's answer.
  }
}

const agyDispatchAck = {
  sessionUpdate: 'agent_message_chunk',
  messageId: 'm-agy-dispatch',
  content: { type: 'text', text: 'AGY-DISPATCH-ACK' },
}

/**
 * agy's transcript file exists before its first late answer: the plugin's
 * watch only arms on an EXISTING file (a missing file would baseline 0/0 and
 * replay the whole history later). Created on the turn response that will
 * write it, so a session that never asks for a late answer never grows a
 * store.
 */
function ensureAgyTranscript(sessionId) {
  if (AGY_STORE === undefined) return
  try {
    const dir = join(AGY_STORE, 'brain', sessionId, '.system_generated', 'logs')
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, 'transcript_full.jsonl'), '')
  } catch {
    // Best effort: a transcript write never changes the agent's answer.
  }
}

/** One transcript step line in agy's measured shape (UTC-second timestamps). */
function agyStepLine(stepIndex, type, status, content, source, extra = {}) {
  return `${JSON.stringify({
    step_index: stepIndex,
    source,
    type,
    status,
    created_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    content,
    ...extra,
  })}\n`
}

/** Parent-transcript step counter (the child counter is per child file). */
const agyParentStep = new Map()

/**
 * Task 2: the child's brain transcript step stream + the parent report frame.
 * The child file is created with its USER_INPUT step at creation-result time
 * (the plugin only builds a tail on an EXISTING file); the scenario marker
 * then schedules the remaining steps, anchored to the result. The parent
 * report is the measured authoritative completion signal:
 * `[Message] timestamp=<ISO> sender=<childId> priority=… content=<report>`.
 */
function agyChildScript(sessionId, text) {
  if (AGY_STORE === undefined) return
  const childId = `agy-child-${sessionId}-1`
  // The parent file must exist for the report tail (even with no child file).
  ensureAgyTranscript(sessionId)
  // agy writes the creation payload to the parent transcript beside the wire
  // result; the poll recovers the conversationId from here (agy 1.5.5's wire
  // frame carries no content). STALE backdates the step past the dispatch's
  // `startedAt` (the measured concurrent shape); TOOOLD backdates it far
  // enough that the poll must still drop it as history.
  const age = text.includes('AGY_DISPATCHWIRELESSTOOOLD')
    ? 600
    : text.includes('AGY_DISPATCHWIRELESSSTALE') ? 6 : 0
  agyCreationStep(sessionId, childId, age)
  const report = () => {
    try {
      const index = (agyParentStep.get(sessionId) ?? 0) + 1
      agyParentStep.set(sessionId, index)
      const content = `[Message] timestamp=${new Date().toISOString()} sender=${childId} priority=MESSAGE_PRIORITY_HIGH content=License migration complete.`
      const dir = join(AGY_STORE, 'brain', sessionId, '.system_generated', 'logs')
      appendFileSync(join(dir, 'transcript_full.jsonl'), agyStepLine(index, 'SYSTEM_MESSAGE', 'DONE', content, 'SYSTEM'))
    } catch {
      // Best effort.
    }
  }
  // The measured FAILURE report (session-a12ff72b): sender=system, body names
  // the child and says it encountered an error. The authoritative failure
  // signal the poll terminalizes `failed` on.
  const failureReport = () => {
    try {
      const index = (agyParentStep.get(sessionId) ?? 0) + 1
      agyParentStep.set(sessionId, index)
      const content = `[Message] timestamp=${new Date().toISOString()} sender=system priority=MESSAGE_PRIORITY_HIGH content=The subagent License Migrator (self) with id "${childId}" encountered an error and has either stopped or failed to start execution: agent executor error: request failed: EOF`
      const dir = join(AGY_STORE, 'brain', sessionId, '.system_generated', 'logs')
      appendFileSync(join(dir, 'transcript_full.jsonl'), agyStepLine(index, 'SYSTEM_MESSAGE', 'DONE', content, 'SYSTEM'))
    } catch {
      // Best effort.
    }
  }
  if (text.includes('AGY_DISPATCHNOFILE')) {
    // The child transcript never appears: no tail may be built on a missing
    // file, but the parent report is still the authoritative completion.
    setTimeout(report, 500)
    return
  }
  const childDir = join(AGY_STORE, 'brain', childId, '.system_generated', 'logs')
  const childFile = join(childDir, 'transcript.jsonl')
  try {
    mkdirSync(childDir, { recursive: true })
    appendFileSync(childFile, agyStepLine(1, 'USER_INPUT', 'DONE', 'migrate the license headers', 'SYSTEM'))
  } catch {
    return
  }
  const child = (stepIndex, type, status, content, extra) => {
    try {
      appendFileSync(childFile, agyStepLine(stepIndex, type, status, content, 'MODEL', extra))
    } catch {
      // Best effort: a transcript write never changes the agent's answer.
    }
  }
  const toolCalls = [{ name: 'run_command', args: { CommandLine: 'ls -la' } }]
  if (text.includes('AGY_DISPATCHREPORT') || text.includes('AGY_DISPATCHTWO') || text.includes('AGY_DISPATCHWIRELESS') || text.includes('AGY_DISPATCHBACKLOG')) {
    setTimeout(() => child(2, 'GENERIC', 'RUNNING', '', { tool_calls: toolCalls }), 300)
    // Both completion signals in the SAME write: the plugin must count one.
    setTimeout(() => {
      child(3, 'PLANNER_RESPONSE', 'DONE', 'License migration complete.', { thinking: 'wrapping up' })
      report()
    }, 600)
  } else if (text.includes('AGY_DISPATCHCHILDDONE')) {
    setTimeout(() => child(2, 'PLANNER_RESPONSE', 'DONE', 'License migration complete.'), 500)
  } else if (text.includes('AGY_DISPATCHMIDTURN')) {
    // An INTERMEDIATE planner DONE (step 2), then more tool work (steps 3–5):
    // the row must stay running until the parent report lands. The report is
    // deliberately later than the quiet window measured from the intermediate
    // DONE, so a "latest planner seen so far" fallback completes too early.
    setTimeout(() => child(2, 'PLANNER_RESPONSE', 'DONE', 'Intermediate reply, still working.'), 300)
    setTimeout(() => child(3, 'GENERIC', 'RUNNING', '', { tool_calls: toolCalls }), 600)
    setTimeout(() => child(4, 'GENERIC', 'DONE', 'tool result'), 900)
    setTimeout(() => child(5, 'GENERIC', 'DONE', 'more work'), 1200)
    setTimeout(report, 4000)
  } else if (text.includes('AGY_DISPATCHERROR')) {
    setTimeout(() => child(2, 'GENERIC', 'ERROR', '', { error: 'command failed', tool_calls: toolCalls }), 250)
    setTimeout(() => child(3, 'GENERIC', 'ERROR', 'retrying', { error: 'command failed again' }), 400)
    setTimeout(() => {
      child(4, 'PLANNER_RESPONSE', 'DONE', 'Recovered and finished.')
      report()
    }, 650)
  } else if (text.includes('AGY_DISPATCHOPENTOOL')) {
    setTimeout(() => child(2, 'GENERIC', 'RUNNING', '', { tool_calls: [{ name: 'run_command', args: { CommandLine: 'sleep 100' } }] }), 300)
  } else if (text.includes('AGY_DISPATCHFAILWIRELESS')) {
    // Wireless creation result + the creation step and failure report in the
    // SAME write (one poll batch): the poll must claim the recovered id BEFORE
    // matching the report, or the report is consumed blind and lost (P1-1).
    child(2, 'ERROR_MESSAGE', 'DONE', '', { error: 'API error: EOF', source: 'SYSTEM' })
    failureReport()
  } else if (text.includes('AGY_DISPATCHFAIL')) {
    // The child dies on a network EOF (measured): ERROR_MESSAGE steps, then the
    // parent's sender=system failure report. No DONE planner ever lands.
    setTimeout(() => child(2, 'ERROR_MESSAGE', 'DONE', '', { error: 'API error (attempt 1): EOF', source: 'SYSTEM' }), 300)
    setTimeout(() => {
      child(3, 'ERROR_MESSAGE', 'DONE', '', { error: 'API error (attempt 2): EOF', source: 'SYSTEM' })
      failureReport()
    }, 600)
  }
  // AGY_DISPATCHSILENT / plain: the first step is the whole story.
  // The second dispatch's OWN child transcript (AGY_DISPATCHTWO): an open
  // tool step, then silence — it stays running while the first child finishes.
  if (text.includes('AGY_DISPATCHTWO')) {
    const siblingId = `agy-child-${sessionId}-2`
    const siblingDir = join(AGY_STORE, 'brain', siblingId, '.system_generated', 'logs')
    const siblingFile = join(siblingDir, 'transcript.jsonl')
    try {
      mkdirSync(siblingDir, { recursive: true })
      appendFileSync(siblingFile, agyStepLine(1, 'USER_INPUT', 'DONE', 'audit the headers', 'SYSTEM'))
      agyCreationStep(sessionId, siblingId)
      setTimeout(() => {
        try {
          appendFileSync(siblingFile, agyStepLine(2, 'GENERIC', 'RUNNING', '', 'MODEL', { tool_calls: [{ name: 'run_command', args: { CommandLine: 'sleep 100' } }] }))
        } catch {
          // Best effort: a transcript write never changes the agent's answer.
        }
      }, 300)
    } catch {
      // Best effort.
    }
  }
}

/**
 * Run the Antigravity replay behaviour for one prompt, at the very start of
 * the turn (before its ordinary opening frames). Returns `false` when the
 * prompt is not an agy scenario, `true` to end the turn with `end_turn`, or
 * `'cancelled'` to answer a cancel the way the real agent does. An "AGY_LATE"
 * prompt only records its pending answer here; the write is anchored by
 * `agyLateAnswer`. `cancelWait` is the host's cancel-waiter factory.
 */
export async function agyPrompt(send, sessionId, text, cancelWait) {
  // agy echoes the user's own prompt as a `user_message_chunk` at the start of
  // every turn. The chat plane already shows that message, so the client must
  // drop the echo instead of folding its raw JSON into the answer.
  if (text.includes('AGY_ECHO')) {
    await send({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } })
  }
  if (text.includes('AGY_REAUDIT')) {
    const childId = `agy-child-${sessionId}-1`
    const recipient = text.includes('AGY_REAUDITUNKNOWN') ? 'agy-child-not-known' : childId
    const ids = agySendIds.get(sessionId) ?? []
    // AGY_REAUDITREPLAY re-sends the OLDEST send_message opening frame's id:
    // the replay shape a completed turn's tool frame has on the next prompt.
    const explicitReplayId = /AGY_REAUDITREPLAY=([\w-]+)/.exec(text)?.[1]
    const replay = explicitReplayId !== undefined || (text.includes('AGY_REAUDITREPLAY') && ids.length > 0)
    const toolCallId = explicitReplayId ?? (replay ? ids[0] : `agy_send_${ids.length + 1}`)
    if (!replay) {
      ids.push(toolCallId)
      agySendIds.set(sessionId, ids)
    }
    await send({
      sessionUpdate: 'tool_call',
      toolCallId,
      title: 'Run send_message',
      name: 'send_message',
      kind: 'other',
      status: 'pending',
      rawInput: { Message: 'Please re-audit the updated diff', Recipient: recipient },
    })
    await sleep(120)
    await send({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' })
    if (AGY_STORE !== undefined && !replay && !text.includes('AGY_REAUDITUNKNOWN')) {
      const childDir = join(AGY_STORE, 'brain', childId, '.system_generated', 'logs')
      const child = (stepIndex, type, status, content, extra) => {
        try {
          appendFileSync(join(childDir, 'transcript.jsonl'), agyStepLine(stepIndex, type, status, content, 'MODEL', extra))
        } catch {
          // Best effort: a transcript write never changes the agent's answer.
        }
      }
      setTimeout(() => child(4, 'GENERIC', 'RUNNING', '', { tool_calls: [{ name: 'run_command', args: { CommandLine: 'git diff' } }] }), 250)
      setTimeout(() => child(5, 'GENERIC', 'DONE', 'diff'), 400)
      // No report is scheduled here: the test appends it only after it has
      // observed the reopened row count these new steps (a fixed timer could
      // land in the same poll tick as the steps and hide them).
      setTimeout(() => child(6, 'PLANNER_RESPONSE', 'DONE', 'Re-audit complete: no must-fix items remain.'), 600)
    }
    await send({ sessionUpdate: 'agent_message_chunk', messageId: 'm-agy-reaudit', content: { type: 'text', text: 'AGY-REAUDIT-ACK' } })
    return true
  }
  if (text.includes('AGY_DISPATCH')) {
    if (text.includes('AGY_DISPATCHBATCH')) {
      const batchBase = Date.now()
      for (let i = 0; i < AGY_BATCH_IDS.length; i += 1) {
        await send(agyDispatchCall(AGY_BATCH_IDS[i], `Batch Researcher ${i + 1}`))
      }
      await sleep(120)
      for (let i = 0; i < AGY_BATCH_IDS.length; i += 1) {
        await send(agyDispatchResult(AGY_BATCH_IDS[i], sessionId, String(i + 1), true))
      }
      if (AGY_STORE !== undefined) {
        for (let i = 0; i < AGY_BATCH_IDS.length; i += 1) {
          agyCreationStep(sessionId, `agy-child-${sessionId}-${i + 1}`, AGY_BATCH_AGES[i], 0, batchBase)
        }
      }
      await send(agyDispatchAck)
      return true
    }
    if (text.includes('AGY_DISPATCHBACKLOG')) {
      await send(agyDispatchCall(AGY_DISPATCH_ID, 'License Migrator'))
      ensureAgyTranscript(sessionId)
      // The test pads the parent before releasing the late creation.
      await sleep(300)
    }
    const role = text.includes('AGY_DISPATCHBARE') ? undefined : 'License Migrator'
    await send(agyDispatchCall(AGY_DISPATCH_ID, role))
    if (text.includes('AGY_DISPATCHTWO')) await send(agyDispatchCall(AGY_DISPATCH_ID_TWO, 'Header Auditor'))
    if (text.includes('AGY_DISPATCHNORESULT')) {
      await send(agyDispatchAck)
      return true
    }
    if (text.includes('AGY_DISPATCHLATE')) {
      // The creation result lands AFTER the turn response (real wire: ~5s
      // after the call). The session-level tracker must still move the record.
      setTimeout(() => {
        void Promise.resolve(send(agyDispatchResult(AGY_DISPATCH_ID, sessionId, '1'))).catch(() => {})
      }, 200)
      await send(agyDispatchAck)
      return true
    }
    if (text.includes('AGY_DISPATCHSLOW')) {
      // A slow creation result, so a test can cancel first. The cancel is
      // acknowledged the way the real agent does (stopReason cancelled).
      const wasCancelled = await Promise.race([
        sleep(1_200).then(() => false),
        cancelWait(sessionId).then(() => true),
      ])
      if (wasCancelled) {
        // The child exists already: its creation result still lands late,
        // after the cancel — a terminal row must not be revived by it.
        setTimeout(() => {
          void Promise.resolve(send(agyDispatchResult(AGY_DISPATCH_ID, sessionId, '1'))).catch(() => {})
        }, 300)
        return 'cancelled'
      }
    } else {
      await sleep(120)
    }
    await send(agyDispatchResult(AGY_DISPATCH_ID, sessionId, '1', text.includes('AGY_DISPATCHWIRELESS') || text.includes('AGY_DISPATCHFAILWIRELESS') || text.includes('AGY_DISPATCHBACKLOG')))
    if (text.includes('AGY_DISPATCHTWO')) await send(agyDispatchResult(AGY_DISPATCH_ID_TWO, sessionId, '2'))
    // The child's transcript evidence (task 2) starts at the creation result.
    agyChildScript(sessionId, text)
    await send(agyDispatchAck)
    return true
  }
  // agy flushes the previous turn's late answer at the START of the next
  // prompt: replay it here, without any marker of its own (just text), so the
  // plugin's echo guard is the only thing that can drop it.
  const lateAnswer = agyLateAnswers.get(sessionId)
  if (lateAnswer !== undefined && text.includes('AGY_REPLAY')) {
    // agy also replays the PREVIOUS turn's completed tool frame. The id was
    // seen in a completed turn, so the client must open no second card.
    await send({ sessionUpdate: 'tool_call_update', toolCallId: AGY_CALL_ID, status: 'completed' })
    const lateThought = agyLateThoughts.get(sessionId)
    if (lateThought !== undefined) {
      await send({ sessionUpdate: 'agent_thought_chunk', messageId: 'm-agy-replay-thought', content: { type: 'text', text: lateThought } })
    }
    // The flush can end the turn with ONLY the thinking replayed: no visible
    // block and no card, so no segment is on air at close — the client must
    // still retire the echo record there.
    if (text.includes('AGY_REPLAY_THOUGHT_ONLY')) return true
    const partial = text.includes('AGY_REPLAY_PARTIAL') || text.includes('AGY_REPLAY_HOLD')
    const replay = partial ? lateAnswer.slice(0, Math.ceil(lateAnswer.length / 2)) : lateAnswer
    await send({ sessionUpdate: 'agent_message_chunk', messageId: 'm-agy-replay', content: { type: 'text', text: replay } })
    // The turn stays open mid-prefix so a cancel can close it segment-less.
    if (text.includes('AGY_REPLAY_HOLD')) {
      await sleep(1500)
      return true
    }
    // The turn ends in the middle of a strict prefix of the replayed answer:
    // the client must flush what it held instead of dropping it.
    if (partial) return true
  }

  if (AGY_STORE !== undefined && text.includes('AGY_LATE')) {
    // The late answer lands only in agy's own transcript, one second AFTER
    // this turn's response: `agyLateAnswer` owns the anchor and the write.
    const answer = `AGY-LATE-ANSWER ${text}`
    agyLateAnswers.set(sessionId, answer)
    agyLateThoughts.set(sessionId, `AGY-LATE-THOUGHT ${text}`)
    agyPendingLate.set(sessionId, answer)
  }
  return false
}

/**
 * End the turn the way agy does, and arm the late answer one second from now:
 * the delay is anchored to the TURN RESPONSE, not to the prompt, so a slow
 * turn cannot land its backlog inside the prompt that is still running.
 * Returns the prompt handler's terminal result.
 */
export function agyLateAnswer(sessionId) {
  const answer = agyPendingLate.get(sessionId)
  if (answer !== undefined) {
    agyPendingLate.delete(sessionId)
    ensureAgyTranscript(sessionId)
    const stepIndex = (agyStepIndex.get(sessionId) ?? 0) + 1
    agyStepIndex.set(sessionId, stepIndex)
    setTimeout(() => {
      try {
        const dir = join(AGY_STORE, 'brain', sessionId, '.system_generated', 'logs')
        mkdirSync(dir, { recursive: true })
        const thought = agyLateThoughts.get(sessionId)
        const line = JSON.stringify({
          step_index: stepIndex,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
          content: answer,
          ...(thought === undefined ? {} : { thinking: thought }),
        })
        appendFileSync(join(dir, 'transcript_full.jsonl'), `${line}\n`)
      } catch {
        // Best effort: a transcript write never changes the agent's answer.
      }
    }, 1000)
  }
  return { stopReason: 'end_turn' }
}

/**
 * Send the turn's opening tool card, preceded by agy's own completed card on
 * an "AGY_LATE" turn (its id is replayed by the next prompt, so the client must
 * open no second card for it).
 */
export async function sendOpeningToolCard(send, text, card) {
  if (AGY_STORE !== undefined && text.includes('AGY_LATE')) {
    await send({
      sessionUpdate: 'tool_call',
      toolCallId: AGY_CALL_ID,
      title: 'agy scheduled tool',
      kind: 'other',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'agy tool result' } }],
    })
  }
  await send(card)
}

/**
 * The `session/load` replay hook. Owns the generic `replay_tool` frame (moved
 * here verbatim so mock-agent.mjs stays inside its line ratchet) and, under
 * MOCK_AGY_LOAD_REPLAY, the historical dispatch + creation result. agy's real
 * replay shape is UNMEASURED (task-1 brief): the plugin must skip bookkeeping
 * for the whole load window fail-open, whatever the replay carries.
 */
export async function agyLoadReplay(send, sessionId) {
  await send({ sessionUpdate: 'tool_call', toolCallId: 'replay_tool', title: 'replayed tool', kind: 'other', status: 'completed' })
  if (process.env.MOCK_AGY_LOAD_REPLAY === undefined) return
  await send(agyDispatchCall(AGY_DISPATCH_ID, 'License Migrator'))
  await send(agyDispatchResult(AGY_DISPATCH_ID, sessionId, '1'))
}
