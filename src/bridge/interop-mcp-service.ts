/**
 * Built-in narrow-scope MCP service (`dsh-acp-subagents`) for root NTR chat
 * sessions (`allowChatDelegate === true`). Exposes up to 5 tools (0 when no
 * other enabled ACP agent exists and no children belong to the session; 4
 * control tools when `delegate_task` is hidden after other agents disable):
 * - `delegate_task` (async or short-wait `wait=true`, depth = 1 `acp-local`)
 * - `wait_task` (wait on a running/follow-up child or consume deferred inbox notice)
 * - `send_message` (follow-up with busy pre-check against `canReplaceLocalChildTurn`)
 * - `list_agents` (real host running + residency state)
 * - `interrupt_agent` (ancestor interrupt without destroying session)
 */
import type { AcpDelegateResolved } from './delegate-service.ts'
import type { AcpDelegateSettings, AgentView } from '../protocol.ts'
import { ACP_PRESET_ID } from './state-paths.ts'
import { ACP_LOCAL_SUBAGENT_PROVIDER, acpLocalDelegateLabel } from './acp-local-provider.ts'
import { agentIdFromDelegateLabel, advisorToolFailureText, delegateRosterDocs, delegateRosterText, resolveDelegateAgentTarget } from '../impl.ts'
import { localChildRegistry } from './registries.ts'
import type {
  InteropCallerAgentLike,
  InteropDescendantEntry,
  InteropInboxMessageLike,
  InteropTargetResolution,
} from './interop-mcp-access.ts'
import type { InteropMcpToolResult } from './interop-mcp-http.ts'
import { extractSettledContent } from './settlement-deferral.ts'
import { buildInteropToolSchemas } from './interop-mcp-runtime.ts'

export type InteropChildRunState =
  | 'active'
  | 'waiting'
  | 'consumed-by-wait'
  | 'timed-out-async'
  | 'settled-async'

const DEFAULT_WAIT_TIMEOUT_MS = 45_000
const MIN_WAIT_TIMEOUT_MS = 1_000
const MAX_WAIT_TIMEOUT_MS = 120_000

interface TrackedChildRun {
  childId: string
  parentSessionId: string
  name: string
  targetAgentId: string
  runId?: string
  state: InteropChildRunState
  /** Token of the newest `awaitRunSettlement` call; only that call may move `state`. */
  waiter?: object
  stopReason?: string
  text?: string
  diagnostic?: string
  settled: boolean
  settledPromise: Promise<void>
  resolveSettled: () => void
}

export interface InteropActivationResultLike {
  readonly output?: readonly { readonly type?: unknown; readonly text?: unknown }[]
  readonly stopReason?: string
  readonly diagnostic?: string
}

export interface InteropActivationLike {
  readonly childId: string
  readonly name: string
  readonly result: Promise<InteropActivationResultLike>
  dispose?(): void
}

export interface InteropSubagentStartInfo {
  readonly runId?: string
  readonly provider?: string
  readonly parentSessionId?: string
  readonly id?: string
  readonly local?: boolean
}

export interface InteropSubagentEndInfo extends InteropSubagentStartInfo {
  readonly stopReason?: string
  readonly lastAssistantMessage?: readonly { readonly type?: unknown; readonly text?: unknown }[]
}

export interface InteropMcpServiceHost {
  continuableAvailable(): boolean
  agentViews(): readonly AgentView[]
  delegateSettings(): Pick<AcpDelegateSettings, 'agentDefaults' | 'defaultAgent' | 'globalDefaultAgent' | 'guidance' | 'agentOrder'> | undefined
  resolveDelegate(
    args: unknown,
    exec: { agent?: InteropCallerAgentLike; signal?: AbortSignal; excludeAgentId?: string },
  ): AcpDelegateResolved
  validateLocalCwd(resolved: AcpDelegateResolved): void
  childTurnBusy(dshSessionId: string, agentId: string): boolean
  canReplaceLocalChildTurn(dshSessionId: string, agentId: string): boolean
  getAgent(dshSessionId: string): InteropCallerAgentLike | undefined
  resolveOwnedChild(callerAgent: InteropCallerAgentLike, targetName: string, signal: AbortSignal): Promise<InteropTargetResolution>
  startActivation?(spec: {
    provider: string
    label: string
    prompt: Array<{ type: 'text'; text: string }>
    parent: unknown
    signal: AbortSignal
    delivery: 'parent'
    agentPreset: string
    cwd?: string
  }): Promise<InteropActivationLike>
  sendMessage?(
    sender: InteropCallerAgentLike,
    targetId: string,
    content: Array<{ type: 'text'; text: string }>,
    options: { signal: AbortSignal },
  ): Promise<string>
  listDescendants?(rootSessionId: string, signal?: AbortSignal): Promise<readonly InteropDescendantEntry[]>
  interrupt?(targetSessionId: string, authority: { kind: 'ancestor'; agent: InteropCallerAgentLike }): void
  /** Whether the delegate tools are live for this caller (absent = legacy always-on). */
  delegateAvailable?(callerAgentId: string | undefined): boolean
  /** Whether the on-demand advisor tool is live for this chat session. */
  advisorAvailable?(dshSessionId: string): Promise<boolean> | boolean
  /** Run one on-demand advisor consultation for the caller chat session. */
  advisorConsult?(callerAgent: InteropCallerAgentLike, signal: AbortSignal): Promise<string>
}

function okJson(payload: Record<string, unknown>): InteropMcpToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] }
}

function errText(text: string): InteropMcpToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}

function settledResult(
  agent: string,
  childId: string,
  stopReason: string,
  text: string,
  diagnostic?: string,
): InteropMcpToolResult {
  return okJson({
    status: 'settled',
    agent,
    childId,
    stopReason,
    text,
    ...(diagnostic === undefined ? {} : { diagnostic }),
  })
}

function timeoutAsyncResult(run: TrackedChildRun, note: string): InteropMcpToolResult {
  return okJson({ status: 'timeout_async', agent: run.name, childId: run.childId, note })
}

function blocksToText(blocks: readonly { readonly type?: unknown; readonly text?: unknown }[] | undefined): string {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text as string)
    .join('\n')
}

function parseWaitTimeout(raw: unknown, fieldName: string): number {
  if (raw === undefined) return DEFAULT_WAIT_TIMEOUT_MS
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new Error(`interop: ${fieldName} must be a finite number`)
  }
  return Math.min(MAX_WAIT_TIMEOUT_MS, Math.max(MIN_WAIT_TIMEOUT_MS, Math.trunc(raw)))
}

function createRunSlot(
  childId: string,
  parentSessionId: string,
  name: string,
  targetAgentId: string,
  runId?: string,
): TrackedChildRun {
  let resolveSettled = (): void => {}
  let settled = false
  const settledPromise = new Promise<void>(resolve => {
    resolveSettled = () => {
      if (settled) return
      settled = true
      run.settled = true
      resolve()
    }
  })
  const run: TrackedChildRun = {
    childId,
    parentSessionId,
    name,
    targetAgentId,
    ...(runId === undefined ? {} : { runId }),
    state: 'active',
    settled: false,
    settledPromise,
    resolveSettled,
  }
  return run
}

function findSettledInboxMessage(
  callerAgent: InteropCallerAgentLike,
  childId: string,
): InteropInboxMessageLike | undefined {
  const inbox = callerAgent.inbox
  if (inbox === undefined) return undefined
  const match = (msg: InteropInboxMessageLike): boolean =>
    msg.source?.kind === 'subagent-settled' && msg.source.senderSessionId === childId
  return inbox.nextTurn.find(match) ?? inbox.nextStep.find(match)
}

export class InteropMcpService {
  private readonly runs = new Map<string, TrackedChildRun>()

  constructor(private readonly host: InteropMcpServiceHost) {}

  /** Tool catalog exposed on `tools/list` excluding the caller's own agent id. */
  async listTools(
    callerAgentId?: string,
    callerSessionId?: string,
    signal?: AbortSignal,
  ): Promise<readonly Record<string, unknown>[]> {
    const delegate = this.host.delegateAvailable === undefined || this.host.delegateAvailable(callerAgentId) === true
    let advisor = false
    if (callerSessionId !== undefined && this.host.advisorAvailable !== undefined) {
      try { advisor = await this.host.advisorAvailable(callerSessionId) } catch { advisor = false }
    }
    if (!delegate) {
      return advisor
        ? buildInteropToolSchemas('', { includeDelegate: false, includeControl: false, includeAdvisor: true })
        : []
    }
    const views = this.host.agentViews()
    const settings = this.host.delegateSettings()
    const defaultTarget = resolveDelegateAgentTarget({
      configured: views,
      agentDefaults: settings?.agentDefaults,
      delegateDefault: settings?.defaultAgent,
      globalDefault: settings?.globalDefaultAgent,
      excludeAgentId: callerAgentId,
    })
    const docs = delegateRosterDocs(views, settings, callerAgentId)
    if (docs.length === 0) {
      const hasChildren = await this.hasExistingChildren(callerSessionId, signal)
      if (!hasChildren) {
        return advisor
          ? buildInteropToolSchemas('', { includeDelegate: false, includeControl: false, includeAdvisor: true })
          : []
      }
      return buildInteropToolSchemas('', { includeDelegate: false, includeAdvisor: advisor })
    }
    const roster = delegateRosterText(docs)
    const agentDesc = defaultTarget.ok
      ? `Optional target ACP agent id (defaults to "${defaultTarget.agentId}").\n${roster}`
      : `Target ACP agent id.\n${roster}`
    return buildInteropToolSchemas(agentDesc, { agentRequired: !defaultTarget.ok, guidance: settings?.guidance, includeAdvisor: advisor })
  }

  private async hasExistingChildren(callerSessionId: string | undefined, signal?: AbortSignal): Promise<boolean> {
    if (callerSessionId === undefined) return false
    for (const run of this.runs.values()) {
      if (run.parentSessionId === callerSessionId) return true
    }
    if (this.host.listDescendants === undefined) return false
    try {
      const entries = await this.host.listDescendants(callerSessionId, signal)
      return entries.some(entry => (
        (entry.kind === undefined || entry.kind === 'child')
        && (entry.mode === undefined || entry.mode === 'continuable')
      ))
    } catch {
      return false
    }
  }

  /** Handle `subagent/start` lifecycle event to track initial and cold-resumed child runs. */
  onSubagentStart(payload: unknown): void {
    const info = payload as InteropSubagentStartInfo | undefined
    if (info === undefined || typeof info.id !== 'string' || typeof info.parentSessionId !== 'string') return
    if (info.local !== true || info.provider !== ACP_LOCAL_SUBAGENT_PROVIDER) return
    const existing = this.runs.get(info.id)
    if (existing !== undefined && !existing.settled) {
      if (typeof info.runId === 'string') existing.runId = info.runId
      return
    }
    const targetAgentId = existing?.targetAgentId ?? localChildRegistry().get(info.id)?.targetAgentId ?? ''
    const next = createRunSlot(
      info.id,
      info.parentSessionId,
      existing?.name ?? info.id,
      targetAgentId,
      info.runId,
    )
    this.runs.set(info.id, next)
  }

  /** Handle `subagent/end` lifecycle event to settle the tracked run. */
  onSubagentEnd(payload: unknown): void {
    const info = payload as InteropSubagentEndInfo | undefined
    if (info === undefined || typeof info.id !== 'string') return
    const run = this.runs.get(info.id)
    if (run === undefined) return
    if (run.runId !== undefined && typeof info.runId === 'string' && run.runId !== info.runId) return
    if (typeof info.stopReason === 'string' && info.stopReason !== '') run.stopReason = info.stopReason
    if (info.lastAssistantMessage !== undefined) {
      const text = blocksToText(info.lastAssistantMessage)
      if (text !== '' || run.text === undefined) run.text = text
    }
    if (run.state === 'active' || run.state === 'timed-out-async') {
      run.state = 'settled-async'
    }
    run.resolveSettled()
  }

  /** Called synchronously from `agent/inbox/inserted` when `subagent-settled` arrives. */
  consumeWaiting(parentSessionId: string, childId: string, message: InteropInboxMessageLike): boolean {
    const run = this.runs.get(childId)
    if (run === undefined || run.parentSessionId !== parentSessionId || run.state !== 'waiting') return false
    run.state = 'consumed-by-wait'
    const parsed = extractSettledContent(message)
    if (run.stopReason === undefined) run.stopReason = parsed.stopReason
    if (run.text === undefined) run.text = parsed.text
    return true
  }

  /** Check if `childId` is tracked under `parentSessionId`. */
  ownsChild(parentSessionId: string, childId: string): boolean {
    return this.runs.get(childId)?.parentSessionId === parentSessionId
  }

  /** Inspect current tracked state (primarily for tests & diagnostics). */
  runStateOf(childId: string): InteropChildRunState | undefined {
    return this.runs.get(childId)?.state
  }

  async callTool(
    callerAgent: InteropCallerAgentLike,
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    callerAgentId?: string,
  ): Promise<InteropMcpToolResult> {
    if (name === 'advisor') return await this.handleAdvisor(callerAgent, signal)
    const delegate = this.host.delegateAvailable === undefined || this.host.delegateAvailable(callerAgentId) === true
    if (!delegate) return errText('interop: chat delegation is disabled for this session')
    switch (name) {
      case 'delegate_task': return await this.handleDelegateTask(callerAgent, args, signal, callerAgentId)
      case 'wait_task': return await this.handleWaitTask(callerAgent, args, signal)
      case 'send_message': return await this.handleSendMessage(callerAgent, args, signal)
      case 'list_agents': return await this.handleListAgents(callerAgent, signal)
      case 'interrupt_agent': return await this.handleInterruptAgent(callerAgent, args, signal)
      default: return errText(`interop: unknown tool "${name}"`)
    }
  }

  private async handleAdvisor(
    callerAgent: InteropCallerAgentLike,
    signal: AbortSignal,
  ): Promise<InteropMcpToolResult> {
    if (this.host.advisorConsult === undefined) {
      return { content: [{ type: 'text', text: advisorToolFailureText('disabled') }] }
    }
    try {
      const text = await this.host.advisorConsult(callerAgent, signal)
      return { content: [{ type: 'text', text: typeof text === 'string' && text !== '' ? text : advisorToolFailureText('protocol_error') }] }
    } catch {
      return { content: [{ type: 'text', text: advisorToolFailureText('provider_error') }] }
    }
  }

  private async handleDelegateTask(
    callerAgent: InteropCallerAgentLike,
    args: Record<string, unknown>,
    signal: AbortSignal,
    callerAgentId?: string,
  ): Promise<InteropMcpToolResult> {
    if (!this.host.continuableAvailable() || this.host.startActivation === undefined) {
      return errText('interop: continuable ACP subagents are unavailable on this host (requires subagents, sessionPersistence, and sessionQuery)')
    }
    const wait = args.wait === undefined ? false : args.wait
    if (typeof wait !== 'boolean') return errText('interop: wait must be a boolean')

    let waitTimeoutMs: number
    let resolved: AcpDelegateResolved
    try {
      waitTimeoutMs = parseWaitTimeout(args.waitTimeoutMs, 'waitTimeoutMs')
      resolved = this.host.resolveDelegate(
        { ...args, continuable: true },
        { agent: callerAgent, signal, ...(callerAgentId === undefined ? {} : { excludeAgentId: callerAgentId }) },
      )
      this.host.validateLocalCwd(resolved)
    } catch (error) {
      return errText(error instanceof Error ? error.message : String(error))
    }

    const label = acpLocalDelegateLabel(resolved.agentId, resolved.task, resolved.choices)
    // Decouple `startActivation` signal from MCP request `signal` so cancelling/stopping
    // a waiting tool call does not roll back an independent `acp-local` child.
    const activationSignal = new AbortController().signal
    let activation: InteropActivationLike
    try {
      activation = await this.host.startActivation({
        provider: ACP_LOCAL_SUBAGENT_PROVIDER,
        label,
        prompt: [{ type: 'text', text: resolved.task }],
        parent: callerAgent,
        signal: activationSignal,
        delivery: 'parent',
        agentPreset: ACP_PRESET_ID,
        ...(resolved.cwd === undefined ? {} : { cwd: resolved.cwd }),
      })
    } catch (error) {
      return errText(error instanceof Error ? error.message : String(error))
    }

    let run = this.runs.get(activation.childId)
    if (run === undefined) {
      run = createRunSlot(activation.childId, callerAgent.id, activation.name, resolved.agentId)
      this.runs.set(activation.childId, run)
    } else {
      run.name = activation.name
      run.targetAgentId = resolved.agentId
    }
    const trackedRun = run
    void activation.result.then(res => {
      if (typeof res.stopReason === 'string' && res.stopReason !== '') trackedRun.stopReason = res.stopReason
      if (res.output !== undefined) {
        const text = blocksToText(res.output)
        if (text !== '' || trackedRun.text === undefined) trackedRun.text = text
      }
      if (typeof res.diagnostic === 'string' && res.diagnostic !== '') trackedRun.diagnostic = res.diagnostic
      trackedRun.resolveSettled()
    }, error => {
      trackedRun.stopReason = trackedRun.stopReason ?? 'error'
      trackedRun.diagnostic = trackedRun.diagnostic ?? (error instanceof Error ? error.message : String(error))
      trackedRun.resolveSettled()
    })

    if (!wait) {
      return okJson({
        status: 'started',
        agent: activation.name,
        childId: activation.childId,
        targetAgent: resolved.agentId,
        note: '子代理已在后台运行；你可以继续当前工作，或使用 wait_task 等待其完成。',
      })
    }

    if (trackedRun.settled || trackedRun.state === 'settled-async' || trackedRun.state === 'consumed-by-wait') {
      const pendingMsg = findSettledInboxMessage(callerAgent, activation.childId)
      if (pendingMsg !== undefined) callerAgent.inbox?.remove(pendingMsg.id)
      trackedRun.state = 'consumed-by-wait'
      await Promise.resolve()
      return settledResult(
        trackedRun.name, trackedRun.childId, trackedRun.stopReason ?? 'completed',
        trackedRun.text ?? '', trackedRun.diagnostic,
      )
    }

    trackedRun.state = 'waiting'
    return await this.awaitRunSettlement(trackedRun, waitTimeoutMs, signal)
  }

  private async handleWaitTask(
    callerAgent: InteropCallerAgentLike,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<InteropMcpToolResult> {
    if (typeof args.agent !== 'string' || args.agent.trim() === '') {
      return errText('interop: agent must be a non-empty string')
    }
    let timeoutMs: number
    try {
      timeoutMs = parseWaitTimeout(args.timeoutMs, 'timeoutMs')
    } catch (error) {
      return errText(error instanceof Error ? error.message : String(error))
    }

    const target = await this.host.resolveOwnedChild(callerAgent, args.agent, signal)
    if (!target.ok) return errText(target.reason)
    const targetId = target.targetId

    // Check active runs BEFORE checking `nextTurn` deferred notices: if Run 1's
    // settlement was deferred into `nextTurn`, and the caller then started Run 2
    // via `send_message`, `wait_task` must wait for Run 2 rather than consuming
    // Run 1's stale notice.
    const existing = this.runs.get(targetId)
    if (existing !== undefined && !existing.settled) {
      existing.state = 'waiting'
      return await this.awaitRunSettlement(existing, timeoutMs, signal)
    }

    const childAgent = this.host.getAgent(targetId)
    if (childAgent?.status === 'running') {
      const targetAgentId = existing?.targetAgentId ?? localChildRegistry().get(targetId)?.targetAgentId ?? ''
      const run = createRunSlot(targetId, callerAgent.id, existing?.name ?? args.agent, targetAgentId)
      run.state = 'waiting'
      this.runs.set(targetId, run)
      return await this.awaitRunSettlement(run, timeoutMs, signal)
    }

    // Only when no run is currently active, pick up any unconsumed deferred notice in `nextTurn`.
    const deferredMsg = findSettledInboxMessage(callerAgent, targetId)
    if (deferredMsg !== undefined) {
      callerAgent.inbox?.remove(deferredMsg.id)
      const extracted = extractSettledContent(deferredMsg)
      if (existing !== undefined) {
        existing.state = 'consumed-by-wait'
        existing.stopReason = existing.stopReason ?? extracted.stopReason
        existing.text = existing.text ?? extracted.text
      }
      return settledResult(
        existing?.name ?? args.agent, targetId,
        existing?.stopReason ?? extracted.stopReason, existing?.text ?? extracted.text, existing?.diagnostic,
      )
    }

    return okJson({
      status: 'idle',
      agent: existing?.name ?? args.agent,
      childId: targetId,
      ...(existing?.stopReason === undefined ? {} : { stopReason: existing.stopReason }),
      ...(existing?.text === undefined ? {} : { text: existing.text }),
      note: '子代理当前处于空闲状态，没有正在进行的后台运行。',
    })
  }

  private async awaitRunSettlement(
    run: TrackedChildRun,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<InteropMcpToolResult> {
    // The NEWEST wait owns the run's state. An older wait whose abort (or
    // timeout) reaches the server after a newer one claimed the run must time
    // out for itself alone: flipping the shared state to `timed-out-async`
    // would make `consumeWaiting` refuse the settlement, and the parent would
    // be woken by a notice for a run whose result the newer wait already
    // returned.
    const waiter = {}
    run.waiter = waiter
    const owns = (): boolean => run.waiter === waiter
    if (signal.aborted) {
      if (run.state === 'waiting' && owns()) run.state = 'timed-out-async'
      return timeoutAsyncResult(run, '等待已取消，子代理仍在后台继续执行。')
    }

    return await new Promise<InteropMcpToolResult>(resolve => {
      let finished = false
      const cleanup = (): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
      }
      const onAbort = (): void => {
        if (finished) return
        finished = true
        cleanup()
        if (run.state === 'waiting' && owns()) run.state = 'timed-out-async'
        resolve(timeoutAsyncResult(run, '等待已取消，子代理仍在后台继续执行。'))
      }
      const timer = setTimeout(() => {
        if (finished) return
        // If `agent/inbox/inserted` already consumed this settlement (`consumed-by-wait`),
        // never override it with a timeout: the settle that follows resolves this wait.
        if (run.state === 'consumed-by-wait') return
        finished = true
        cleanup()
        // Only the newest wait owns the run's state. An older one whose run was
        // already given up on (`timed-out-async`) or reactivated by a follow-up
        // (`active`) times out for itself alone instead of hanging on a slot
        // nobody resolves for it any more.
        if (run.state === 'waiting' && owns()) run.state = 'timed-out-async'
        resolve(timeoutAsyncResult(run, '等待超时，子代理仍在后台继续执行；完成后会自动通知你。'))
      }, timeoutMs)
      signal.addEventListener('abort', onAbort, { once: true })

      void run.settledPromise.then(async () => {
        // Yield one microtask so `activation.result` (resolved right after `subagent/end`)
        // can attach `diagnostic` before we serialize the answer.
        await Promise.resolve()
        if (finished) return
        finished = true
        cleanup()
        if (run.state === 'waiting' && owns()) run.state = 'consumed-by-wait'
        resolve(settledResult(run.name, run.childId, run.stopReason ?? 'completed', run.text ?? '', run.diagnostic))
      })
    })
  }

  private async handleSendMessage(
    callerAgent: InteropCallerAgentLike,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<InteropMcpToolResult> {
    if (typeof args.agent !== 'string' || args.agent.trim() === '') return errText('interop: agent must be a non-empty string')
    if (typeof args.message !== 'string' || args.message.trim() === '') return errText('interop: message must be a non-empty string')
    if (this.host.sendMessage === undefined) return errText('interop: host subagent sendMessage is unavailable')

    const target = await this.host.resolveOwnedChild(callerAgent, args.agent, signal)
    if (!target.ok) return errText(target.reason)
    const targetId = target.targetId

    // MCP calls bypass `tools/pre-execute`, so enforce the exact same busy admission gate here.
    const child = localChildRegistry().get(targetId)
    const childAgent = this.host.getAgent(targetId)
    const targetAgentId = child?.targetAgentId ?? this.runs.get(targetId)?.targetAgentId ?? ''
    const busy = (childAgent?.status === 'running')
      || (targetAgentId !== '' && this.host.childTurnBusy(targetId, targetAgentId))
    if (busy && (targetAgentId === '' || !this.host.canReplaceLocalChildTurn(targetId, targetAgentId))) {
      return errText('turn_in_flight: acp-local child is busy and its current turn cannot be replaced')
    }

    const previousRunId = this.runs.get(targetId)?.runId
    let messageId: string
    try {
      messageId = await this.host.sendMessage(callerAgent, targetId, [{ type: 'text', text: args.message }], { signal })
    } catch (error) {
      return errText(error instanceof Error ? error.message : String(error))
    }

    const current = this.runs.get(targetId)
    if (current === undefined || (current.settled && current.runId === previousRunId)) {
      const next = createRunSlot(targetId, callerAgent.id, current?.name ?? args.agent, targetAgentId, current?.runId)
      this.runs.set(targetId, next)
    } else {
      if (current.name === current.childId && args.agent !== '') current.name = args.agent
      if (!current.settled && current.state === 'timed-out-async') current.state = 'active'
    }

    return okJson({ status: 'sent', agent: args.agent, childId: targetId, messageId })
  }

  private async handleListAgents(callerAgent: InteropCallerAgentLike, signal: AbortSignal): Promise<InteropMcpToolResult> {
    if (this.host.listDescendants === undefined) return okJson({ agents: [] })
    let entries: readonly InteropDescendantEntry[]
    try {
      entries = await this.host.listDescendants(callerAgent.id, signal)
    } catch (error) {
      return errText(error instanceof Error ? error.message : String(error))
    }
    const agents = entries
      .filter(entry => (entry.kind === undefined || entry.kind === 'child') && (entry.mode === undefined || entry.mode === 'continuable'))
      .map(entry => {
        const targetAgent = typeof entry.label === 'string' ? agentIdFromDelegateLabel(entry.label) : undefined
        const childAgent = this.host.getAgent(entry.id)
        const running = childAgent?.status === 'running'
          || (targetAgent !== undefined && this.host.childTurnBusy(entry.id, targetAgent))
        const status = running ? 'running' : entry.activity === 'running' ? 'idle' : 'suspended'
        return {
          name: entry.name ?? entry.id,
          childId: entry.id,
          ...(targetAgent === undefined ? {} : { targetAgent }),
          status,
          ...(this.runs.get(entry.id)?.state === undefined ? {} : { waitState: this.runs.get(entry.id)?.state }),
        }
      })
    return okJson({ agents })
  }

  private async handleInterruptAgent(
    callerAgent: InteropCallerAgentLike,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<InteropMcpToolResult> {
    if (typeof args.agent !== 'string' || args.agent.trim() === '') return errText('interop: agent must be a non-empty string')
    if (this.host.interrupt === undefined) return errText('interop: host subagent interrupt is unavailable')
    const target = await this.host.resolveOwnedChild(callerAgent, args.agent, signal)
    if (!target.ok) return errText(target.reason)
    try {
      this.host.interrupt(target.targetId, { kind: 'ancestor', agent: callerAgent })
    } catch (error) {
      return errText(error instanceof Error ? error.message : String(error))
    }
    return okJson({ status: 'interrupted', agent: args.agent, childId: target.targetId })
  }
}
