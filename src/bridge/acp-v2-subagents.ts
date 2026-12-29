/**
 * ACP v2 native-subagent facts (qoder-agent-acp standard `subagent_update` /
 * `session_message` + child-session traffic).
 *
 * The facade projects child content/tool frames onto the parent transcript
 * with the plugin's `dsh-ntr/parentToolCallId` + `dsh-ntr/childSessionId`
 * markers (main-chat filters hide them; the detail view reads them), while the
 * lifecycle control frames never enter the transcript — this adapter turns
 * them into the same SubagentRecord rows CodeBuddy / agy / OpenCode use.
 *
 * Pure observation: v2 subagent traffic never holds the parent turn open or
 * changes its ambient semantics (the turn's own state_update does that).
 * Non-terminal dispatches still contribute to idle-release accounting through
 * `activeWork` (the media are released only once child state is terminal).
 */
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import type { AcpAgentDef } from '../protocol.ts'
import { acpV2ChildSessionIdOf, acpV2ContentText, acpV2LaunchInfoOf, type AcpV2LaunchInfo } from '../impl.ts'
import { isAcpV2Agent } from './acp-v2-identity.ts'
import { dispatchRecord, pruneSessionDispatches } from './dispatch-shape.ts'
import { clipSubagentLabel } from './shape.ts'
import {
  factDispatchesOf,
  hasPendingFactDispatches,
  terminalizeFactDispatches,
  type SubagentAdapterContext,
  type SubagentFactAdapter,
  type SubagentFactLabel,
} from './subagent-adapter.ts'
import type { LiveSession } from './turn-stream.ts'
import type { BackgroundDispatch } from './types.ts'

export const ACP_V2_ADAPTER_ID = 'acp-v2'

type Rec = Record<string, unknown>

interface PendingChild {
  title?: string
  description?: string
  state?: Rec
  startedAt: number
  lastActivityAt: number
  launchId?: string
}

interface TrackerState {
  /** child ACP session id → launch tool call id (learned from session_message delegation). */
  childToTool: Map<string, string>
  /** Announcements / child state seen before the delegation linked a launch id. */
  pending: Map<string, PendingChild>
  /** Root Agent/Task launch frames by tool call id. */
  launches: Map<string, AcpV2LaunchInfo>
  /** Child tool call ids already counted (`toolCallId`). */
  seenTools: Set<string>
}

function isRecord(value: unknown): value is Rec {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function errorMessageOf(error: unknown): string | undefined {
  if (typeof error === 'string') return error !== '' ? error : undefined
  if (!isRecord(error)) return undefined
  return nonEmptyString(error.message)
    ?? (isRecord(error.error) ? nonEmptyString(error.error.message) : undefined)
}

function labelFor(launch: AcpV2LaunchInfo | undefined, child: PendingChild | undefined): SubagentFactLabel {
  const type = launch?.type
  const title = child?.title ?? launch?.description ?? launch?.title
  const head = type ?? 'agent'
  const body = title === undefined || title === '' || title === head ? '' : title
  const line = body === '' ? head : `${head} · ${body}`
  return {
    label: clipSubagentLabel(line),
    identified: type !== undefined || body !== '',
    ...(type === undefined ? {} : { type }),
  }
}

/** Label extractor for the shared adapter contract (Agent/Task launch frames). */
export function acpV2DispatchLabel(update: Record<string, unknown>): SubagentFactLabel | undefined {
  const launch = acpV2LaunchInfoOf(update)
  return launch === undefined ? undefined : labelFor(launch, undefined)
}

export function createAcpV2SubagentAdapter(ctx: SubagentAdapterContext): SubagentFactAdapter {
  const states = new WeakMap<LiveSession, TrackerState>()

  function stateOf(session: LiveSession): TrackerState {
    let state = states.get(session)
    if (state === undefined) {
      state = { childToTool: new Map(), pending: new Map(), launches: new Map(), seenTools: new Set() }
      states.set(session, state)
    }
    return state
  }

  function pendingOf(state: TrackerState, childId: string, now: number): PendingChild {
    let pending = state.pending.get(childId)
    if (pending === undefined) {
      pending = { startedAt: now, lastActivityAt: now }
      state.pending.set(childId, pending)
    }
    return pending
  }

  function refreshLabel(dispatch: BackgroundDispatch, launch: AcpV2LaunchInfo | undefined, child: PendingChild | undefined): void {
    const fact = labelFor(launch, child)
    if (!fact.identified && dispatch.catalogLabelIdentified) return
    dispatch.catalogLabel = fact.label
    dispatch.catalogLabelIdentified = fact.identified
    if (fact.type !== undefined && dispatch.subagentType === undefined) dispatch.subagentType = fact.type
  }

  function reportCatalog(session: LiveSession, dispatch: BackgroundDispatch): void {
    if (dispatch.catalogReported) return
    if (!dispatch.catalogLabelIdentified) return
    if (ctx.reportCatalog(session, `acp:${dispatch.toolCallId}`, dispatch.catalogLabel)) {
      dispatch.catalogReported = true
    }
  }

  function sync(session: LiveSession, dispatch: BackgroundDispatch): void {
    const dshSessionId = session.dshSessionId
    if (dshSessionId === undefined) return
    const record = dispatchRecord(dispatch, dshSessionId)
    const transition = dispatch.reportedStatus !== record.status
    if (transition) dispatch.reportedStatus = record.status
    ctx.noteRecords([record], { announce: transition, persist: transition })
  }

  function ensureDispatch(
    session: LiveSession,
    state: TrackerState,
    toolCallId: string,
    now: number,
    launch: AcpV2LaunchInfo | undefined,
    child: PendingChild | undefined,
  ): BackgroundDispatch {
    const dispatches = factDispatchesOf(session, ACP_V2_ADAPTER_ID, true)!
    const existing = dispatches.get(toolCallId)
    if (existing !== undefined) return existing
    const fact = labelFor(launch, child)
    const dispatch: BackgroundDispatch = {
      toolCallId,
      status: launch?.background === true ? 'in_progress' : '',
      completed: false,
      detached: launch?.background === true,
      sawWorkerUpdate: false,
      catalogLabel: fact.label,
      catalogLabelIdentified: fact.identified,
      catalogReported: false,
      startedAt: child?.startedAt ?? now,
      lastActivityAt: now,
      ...(fact.type === undefined ? {} : { subagentType: fact.type }),
      counts: { updates: 1, toolCalls: 0, textChars: 0 },
    }
    dispatches.set(toolCallId, dispatch)
    pruneSessionDispatches(dispatches)
    return dispatch
  }

  function applyChildState(
    dispatch: BackgroundDispatch,
    stateUpdate: Rec,
    now: number,
  ): void {
    const stateName = nonEmptyString(stateUpdate.state)
    if (stateName === 'running' || stateName === 'requires_action') {
      if (dispatch.terminal === undefined) {
        dispatch.status = 'in_progress'
        dispatch.sawWorkerUpdate = true
      }
      return
    }
    if (stateName !== 'idle' || dispatch.terminal !== undefined) return
    const stopReason = nonEmptyString(stateUpdate.stopReason)
    const error = stateUpdate.error
    const failed = stopReason === 'error' || (error !== undefined && error !== null && stopReason !== 'cancelled')
    dispatch.terminal = stopReason === 'cancelled' ? 'cancelled' : failed ? 'failed' : 'completed'
    dispatch.completed = true
    dispatch.endedAt = now
    dispatch.status = dispatch.terminal === 'failed' ? 'failed' : dispatch.terminal === 'cancelled' ? 'cancelled' : 'completed'
    if (failed) dispatch.error = errorMessageOf(error) ?? error ?? 'subagent failed'
    dispatch.openWorkerToolCalls?.clear()
  }

  function handleProjectedChildUpdate(
    session: LiveSession,
    state: TrackerState,
    raw: Rec,
    parentCallId: string,
    childId: string,
    now: number,
  ): void {
    const dispatches = factDispatchesOf(session, ACP_V2_ADAPTER_ID, true)!
    const dispatch = dispatches.get(parentCallId) ?? dispatches.get(state.childToTool.get(childId) ?? '')
    if (dispatch === undefined) return
    const kind = nonEmptyString(raw.sessionUpdate) ?? ''
    // A child's final report can arrive as a mirrored text chunk after its
    // idle state already terminalized the row; keep counting the text (and
    // persist it) without reopening the record.
    if (dispatch.terminal !== undefined) {
      if (kind !== 'agent_message_chunk') return
      const text = acpV2ContentText(raw.content)
      if (text === '') return
      dispatch.counts.updates += 1
      dispatch.counts.textChars += text.length
      const dshSessionId = session.dshSessionId
      if (dshSessionId !== undefined) {
        ctx.noteRecords([dispatchRecord(dispatch, dshSessionId)], { announce: false, persist: true })
      }
      return
    }
    dispatch.lastActivityAt = now
    dispatch.counts.updates += 1
    dispatch.sawWorkerUpdate = true
    if (dispatch.status === '') dispatch.status = 'in_progress'
    if (kind === 'agent_message_chunk') {
      dispatch.counts.textChars += acpV2ContentText(raw.content).length
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      const toolCallId = nonEmptyString(raw.toolCallId)
      if (toolCallId !== undefined) {
        const key = `${childId}:${toolCallId}`
        if (!state.seenTools.has(key)) {
          state.seenTools.add(key)
          dispatch.counts.toolCalls += 1
        }
        const status = nonEmptyString(raw.status)
        const open = dispatch.openWorkerToolCalls ??= new Map()
        if (status === 'completed' || status === 'failed' || status === 'cancelled') open.delete(toolCallId)
        else if (status === 'pending' || status === 'in_progress') open.set(toolCallId, open.get(toolCallId) ?? now)
        else if (kind === 'tool_call' && (raw.status === undefined || raw.status === null)) open.set(toolCallId, open.get(toolCallId) ?? now)
      }
    }
    reportCatalog(session, dispatch)
    sync(session, dispatch)
  }

  function handleLaunchUpdate(
    session: LiveSession,
    state: TrackerState,
    raw: Rec,
    launch: AcpV2LaunchInfo,
    now: number,
  ): void {
    state.launches.set(launch.toolCallId, launch)
    const dispatches = factDispatchesOf(session, ACP_V2_ADAPTER_ID, true)!
    const existing = dispatches.get(launch.toolCallId)
    const dispatch = ensureDispatch(session, state, launch.toolCallId, now, launch, undefined)
    dispatch.lastActivityAt = now
    dispatch.subagentType ??= launch.type
    if (launch.background) dispatch.detached = true
    refreshLabel(dispatch, launch, undefined)
    const status = nonEmptyString(raw.status)
    // A background subagent settles its launch call immediately while the
    // child keeps running; wait for the child's own terminal state.
    const deferCompleted = status === 'completed' && dispatch.detached && dispatch.terminal === undefined
    if (status !== undefined && status !== '' && dispatch.terminal === undefined && !deferCompleted) {
      dispatch.status = status
      if (status === 'in_progress' || status === 'pending') dispatch.sawWorkerUpdate = true
    }
    if (!deferCompleted && (status === 'completed' || status === 'failed' || status === 'cancelled')) {
      if (dispatch.terminal === undefined) {
        dispatch.terminal = status === 'failed' ? 'failed' : status === 'cancelled' ? 'cancelled' : 'completed'
        dispatch.completed = true
        dispatch.endedAt = now
        if (status === 'failed') dispatch.error = raw.content ?? raw.rawOutput ?? 'launch failed'
        dispatch.openWorkerToolCalls?.clear()
      }
    }
    if (existing !== undefined) dispatch.counts.updates += 1
    reportCatalog(session, dispatch)
    sync(session, dispatch)
  }

  function handleSubagentUpdate(session: LiveSession, state: TrackerState, raw: Rec, now: number): void {
    const childId = nonEmptyString(raw.sessionId)
    if (childId === undefined) return
    const child = pendingOf(state, childId, now)
    if (nonEmptyString(raw.title) !== undefined) child.title = nonEmptyString(raw.title)
    if (typeof raw.description === 'string' && raw.description !== '') child.description = raw.description
    if (isRecord(raw.state)) child.state = raw.state
    child.lastActivityAt = now
    const launchId = child.launchId ?? state.childToTool.get(childId)
    if (launchId === undefined) return
    const dispatch = factDispatchesOf(session, ACP_V2_ADAPTER_ID, true)!.get(launchId)
    if (dispatch === undefined || dispatch.terminal !== undefined) return
    const launch = state.launches.get(launchId)
    refreshLabel(dispatch, launch, child)
    if (child.state !== undefined) applyChildState(dispatch, child.state, now)
    dispatch.lastActivityAt = now
    reportCatalog(session, dispatch)
    sync(session, dispatch)
  }

  function handleSessionMessage(session: LiveSession, state: TrackerState, raw: Rec, now: number): void {
    const sender = nonEmptyString(raw.senderSessionId)
    const recipient = nonEmptyString(raw.recipientSessionId)
    const messageId = nonEmptyString(raw.messageId)
    // Only the root's copy of a delegation (root -> child) links the child to
    // its launch tool call id; the mirrored reply (child -> root) is ignored.
    if (sender !== session.acpSessionId || recipient === undefined || recipient === session.acpSessionId) return
    if (messageId === undefined) return
    const child = pendingOf(state, recipient, now)
    child.launchId = messageId
    child.lastActivityAt = now
    state.childToTool.set(recipient, messageId)
    const launch = state.launches.get(messageId)
    const dispatches = factDispatchesOf(session, ACP_V2_ADAPTER_ID, true)!
    const dispatch = ensureDispatch(session, state, messageId, now, launch, child)
    dispatch.lastActivityAt = now
    dispatch.subagentType ??= launch?.type
    if (launch?.background === true) dispatch.detached = true
    refreshLabel(dispatch, launch, child)
    if (dispatch.terminal === undefined) {
      dispatch.sawWorkerUpdate = true
      if (dispatch.status === '') dispatch.status = 'in_progress'
    }
    if (child.state !== undefined) applyChildState(dispatch, child.state, now)
    reportCatalog(session, dispatch)
    sync(session, dispatch)
  }

  function handleChildState(session: LiveSession, state: TrackerState, raw: Rec, now: number): void {
    const childId = acpV2ChildSessionIdOf(raw)
    if (childId === undefined) return
    const child = pendingOf(state, childId, now)
    child.state = raw
    child.lastActivityAt = now
    const launchId = child.launchId ?? state.childToTool.get(childId)
    if (launchId === undefined) return
    const dispatch = factDispatchesOf(session, ACP_V2_ADAPTER_ID, true)!.get(launchId)
    if (dispatch === undefined) return
    applyChildState(dispatch, raw, now)
    if (dispatch.terminal === undefined) dispatch.lastActivityAt = now
    reportCatalog(session, dispatch)
    sync(session, dispatch)
  }

  return {
    id: ACP_V2_ADAPTER_ID,
    matchesAgent: (def: AcpAgentDef) => isAcpV2Agent(def),
    label: update => acpV2DispatchLabel(update),
    recognize: (session: LiveSession, update: SessionUpdate) => {
      if (session.loadingHistory === true) return
      const raw = update as unknown as Rec
      const kind = nonEmptyString(raw.sessionUpdate) ?? ''
      const now = Date.now()
      const state = stateOf(session)
      if (kind === 'subagent_update') {
        handleSubagentUpdate(session, state, raw, now)
        return
      }
      if (kind === 'session_message') {
        handleSessionMessage(session, state, raw, now)
        return
      }
      if (kind === 'state_update') {
        handleChildState(session, state, raw, now)
        return
      }
      const projectedParent = typeof raw._meta === 'object' && raw._meta !== null
        ? (raw._meta as Rec)['dsh-ntr/parentToolCallId']
        : undefined
      const childId = acpV2ChildSessionIdOf(raw)
      if (typeof projectedParent === 'string' && projectedParent !== '' && childId !== undefined) {
        handleProjectedChildUpdate(session, state, raw, projectedParent, childId, now)
        return
      }
      if (kind === 'tool_call' || kind === 'tool_call_update') {
        const launch = acpV2LaunchInfoOf(raw)
        if (launch !== undefined) {
          handleLaunchUpdate(session, state, raw, launch, now)
          return
        }
        const toolCallId = nonEmptyString(raw.toolCallId)
        if (toolCallId === undefined) return
        const dispatch = factDispatchesOf(session, ACP_V2_ADAPTER_ID, true)!.get(toolCallId)
        if (dispatch === undefined || dispatch.terminal !== undefined) return
        const status = nonEmptyString(raw.status)
        // qoder-agent-acp acknowledges a background launch with a content-less
        // completed tool_call_update (status completed + capabilities only),
        // then sends the real terminal frames when the child finishes.
        if (status === 'completed' && raw.content === undefined && raw.rawOutput === undefined) {
          dispatch.detached = true
          dispatch.lastActivityAt = now
          dispatch.counts.updates += 1
          if (dispatch.status === '' || dispatch.status === 'pending') dispatch.status = 'in_progress'
          reportCatalog(session, dispatch)
          sync(session, dispatch)
          return
        }
        if (status === 'completed' || status === 'failed' || status === 'cancelled') {
          dispatch.lastActivityAt = now
          dispatch.counts.updates += 1
          dispatch.terminal = status === 'failed' ? 'failed' : status === 'cancelled' ? 'cancelled' : 'completed'
          dispatch.completed = true
          dispatch.endedAt = now
          if (status === 'failed') dispatch.error = raw.content ?? raw.rawOutput ?? 'launch failed'
          dispatch.openWorkerToolCalls?.clear()
          reportCatalog(session, dispatch)
          sync(session, dispatch)
        }
      }
    },
    observe: () => {},
    activeWork: (session, silenceMs, openToolCeilingMs, now, withinWindows) =>
      hasPendingFactDispatches(session, ACP_V2_ADAPTER_ID, silenceMs, openToolCeilingMs, now, withinWindows),
    detail: () => undefined,
    terminalize: (session, status, onlyIds) =>
      terminalizeFactDispatches(factDispatchesOf(session, ACP_V2_ADAPTER_ID), session.dshSessionId, status, onlyIds),
    prune: () => {},
    disarm: session => {
      states.delete(session)
      session.subagentFacts?.delete(ACP_V2_ADAPTER_ID)
    },
  }
}
