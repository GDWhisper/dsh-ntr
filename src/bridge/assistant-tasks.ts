/**
 * Durable tracker and dispatcher for project-scoped tasks created by the
 * personal assistant.
 *
 * Each task creates a REAL top-level NTR/ACP conversation inside the target
 * workspace via the optional host `sessionController` service so the task
 * appears in the left sidebar workspace tree, stays openable/continuable, and
 * survives `dsh-ntr` hot reloads (its fiber belongs to `sessionController`).
 * No hidden parent `Agent` is required.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  ASSISTANT_MAX_ACTIVE_TASKS,
  ASSISTANT_TASKS_FILE,
  ASSISTANT_TASKS_MAX,
  ASSISTANT_TASKS_VERSION,
  truncateAssistantDetail,
  type AssistantChannel,
  type AssistantDispatchRequest,
  type AssistantModelRef,
  type AssistantTaskStatus,
  type AssistantTaskView,
  type AssistantWorkspaceOption,
} from '../protocol/assistant.ts'
import { buildAdapterModelId } from '../impl/catalog.ts'
import { resolveAssistantDispatchPlan, type AssistantDispatchAttempt } from '../impl/assistant-dispatch.ts'
import type { AcpConversationChoice } from '../protocol.ts'
import type { AssistantDispatchSettings } from '../protocol/assistant-dispatch.ts'
import { pluginStateDir } from './state-paths.ts'

interface StoredAssistantTasksFile {
  version: number
  tasks: AssistantTaskView[]
}

/** Structural subset of DSH's `ctx.sessionController` (verified on 0.3.0-rc.4). */
export interface HostSessionControllerLike {
  create(request: { workspaceId?: string; cwd?: string; sessionId?: string; agentPreset?: string }): Promise<{ sessionId: string; agentPreset?: string }>
  rename?(request: { sessionId: string; title: string }): Promise<unknown>
  selectModel?(request: { sessionId: string; provider: string; model: string; reasoningEffort?: string }): Promise<unknown>
  prompt(
    request: {
      requestId: string
      sessionId: string
      mode: 'queue' | 'steer'
      content: readonly { type: 'text'; text: string }[]
    },
    signal: AbortSignal,
  ): Promise<unknown>
}

export interface AssistantFollowUpRequest {
  sessionId: string
  message: string
  mode?: 'queue' | 'steer'
  /** Metadata used only when adopting a session not yet tracked in `tasks`. */
  origin?: 'dispatch' | 'external'
  sessionTitle?: string
  workspaceId?: string
  workspaceTitle?: string
  cwd?: string
  channel?: AssistantChannel
  agentId?: string
}

export type AssistantDispatchErrorCode =
  | 'dispatch_unavailable'
  | 'workspace_required'
  | 'workspace_not_found'
  | 'agent_unavailable'
  | 'model_unavailable'
  | 'capacity_exceeded'
  | 'provider_error'

export interface AssistantDispatchFallbackInfo {
  from: string
  to: string
  reason: string
}

export type AssistantDispatchResult =
  | { ok: true; task: AssistantTaskView; fallback?: AssistantDispatchFallbackInfo }
  | { ok: false; error: AssistantDispatchErrorCode; message: string }

export interface AssistantTaskTrackerDeps {
  filePath?: string
  getSessionController: () => HostSessionControllerLike | undefined
  listWorkspaces: () => readonly AssistantWorkspaceOption[]
  getDefaultWorkspaceId: () => string | undefined
  /** When true (and no custom fallback workspace is set), refuse auto-fallback and ask the user. */
  isFallbackAskOnly?: () => boolean
  /** Lazily ensure/register the built-in general workspace when a non-project task omits `workspaceId`. */
  resolveFallbackWorkspace?: () => Promise<AssistantWorkspaceOption | undefined>
  getDefaultAgentId: () => string | undefined
  /** Return the assistant's role-based dispatch roster settings. */
  getDispatchSettings?: () => AssistantDispatchSettings | undefined
  hasAgent: (agentId: string) => boolean
  bindChatAgent: (dshSessionId: string, agentId: string) => void
  /** Persist initial ACP choice axes (`agentId`, `modelId`, `effort`, `mode`) before the first prompt. */
  patchChatChoice?: (dshSessionId: string, patch: Partial<AcpConversationChoice>) => void
  /** Apply native provider/model/effort selection to a newly created native session. */
  selectNativeModel?: (dshSessionId: string, model: AssistantModelRef, effort?: string) => Promise<void> | void
  /** Best-effort cleanup for a blank DSH session if setup fails before the task row is registered. */
  archiveSession?: (dshSessionId: string) => Promise<void> | void
  onWarning?: (message: string) => void
  onTaskSettled?: (task: AssistantTaskView) => void
  /** Observer for durable task transitions (activity timeline). */
  onTaskActivity?: (kind: 'dispatched' | 'followup' | 'settled', task: AssistantTaskView) => void
  onChanged?: () => void
  now?: () => number
}

function defaultTaskTitle(task: string): string {
  const firstLine = task.split(/\r?\n/, 1)[0]?.trim() ?? task.trim()
  return firstLine.length <= 48 ? firstLine : `${firstLine.slice(0, 47)}…`
}

function isValidTask(value: unknown): value is AssistantTaskView {
  if (value === null || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return (
    typeof row.id === 'string'
    && typeof row.sessionId === 'string'
    && typeof row.title === 'string'
    && typeof row.workspaceId === 'string'
    && typeof row.workspaceTitle === 'string'
    && typeof row.cwd === 'string'
    && typeof row.agentId === 'string'
    && typeof row.task === 'string'
    && (row.origin === undefined || row.origin === 'dispatch' || row.origin === 'external')
    && (row.status === 'running' || row.status === 'finished' || row.status === 'failed' || row.status === 'aborted')
    && typeof row.createdAt === 'number'
    && typeof row.updatedAt === 'number'
  )
}

function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, filePath)
  } catch (err) {
    try { rmSync(tmp, { force: true }) } catch { /* ignore temp cleanup errors */ }
    throw err
  }
}

export class AssistantTaskTracker {
  private readonly filePath: string
  private readonly now: () => number
  private readonly tasks: AssistantTaskView[] = []
  private readonly abortControllers = new Map<string, AbortController>()
  private readonly sessionToTask = new Map<string, AssistantTaskView>()
  private readonly runGen = new Map<string, number>()
  private readonly followUpInFlight = new Map<string, number>()
  private readonly acceptedPromptGen = new Map<string, number>()
  private startingCount = 0
  private corrupt = false
  private disposed = false

  private readonly onWarning: (message: string) => void

  constructor(private readonly deps: AssistantTaskTrackerDeps) {
    this.filePath = deps.filePath ?? join(pluginStateDir(), ASSISTANT_TASKS_FILE)
    this.now = deps.now ?? (() => Date.now())
    this.onWarning = deps.onWarning ?? (message => { console.warn(message) })
    this.loadFromDisk()
  }

  private loadFromDisk(): void {
    if (!existsSync(this.filePath)) return
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<StoredAssistantTasksFile>
      if (parsed.version !== ASSISTANT_TASKS_VERSION || !Array.isArray(parsed.tasks)) {
        this.corrupt = true
        this.onWarning(`dsh-ntr assistant-tasks: unsupported file version or shape; persistence is paused (${this.filePath})`)
        return
      }
      let reconciled = false
      const nowMs = this.now()
      for (const item of parsed.tasks) {
        if (!isValidTask(item)) continue
        // A task persisted as 'running' did not survive the host restart;
        // reconcile it so stale rows can never permanently exhaust the 8-slot cap.
        if (item.status === 'running') {
          item.status = 'aborted'
          item.updatedAt = nowMs
          item.finishedAt = nowMs
          item.summary = item.summary ?? 'Host restarted before task finished'
          reconciled = true
        }
        this.tasks.push(item)
        this.sessionToTask.set(item.sessionId, item)
      }
      if (reconciled) this.persist()
    } catch (err) {
      this.corrupt = true
      const message = err instanceof Error ? err.message : String(err)
      this.onWarning(`dsh-ntr assistant-tasks: corrupt file (${message}); persistence is paused (${this.filePath})`)
    }
  }

  private persist(): void {
    if (this.corrupt) return
    try {
      atomicWriteJson(this.filePath, {
        version: ASSISTANT_TASKS_VERSION,
        tasks: this.tasks.slice(0, ASSISTANT_TASKS_MAX),
      } satisfies StoredAssistantTasksFile)
    } catch { /* best-effort durable history; runtime state stays coherent */ }
  }

  list(): AssistantTaskView[] {
    return this.tasks.map(task => ({ ...task }))
  }

  activeCount(): number {
    let count = this.startingCount
    for (const task of this.tasks) {
      if (task.status === 'running') count++
    }
    return count
  }

  findBySessionId(sessionId: string): AssistantTaskView | undefined {
    const task = this.sessionToTask.get(sessionId)
    return task === undefined ? undefined : { ...task }
  }

  /** True only when this session was originally created by `assistant_dispatch_task`. */
  isDispatchedByAssistant(sessionId: string): boolean {
    const task = this.sessionToTask.get(sessionId)
    return task !== undefined && task.origin !== 'external'
  }

  /**
   * Send a follow-up message to an existing top-level session, reopening a
   * settled task row (or adopting an approved external session with
   * `origin: 'external'`) so the next `turn/end` settles and notifies normally.
   */
  async followUp(req: AssistantFollowUpRequest): Promise<AssistantDispatchResult> {
    if (this.disposed) {
      return { ok: false, error: 'dispatch_unavailable', message: 'Assistant task dispatcher is shut down' }
    }
    const controller = this.deps.getSessionController()
    if (controller === undefined || typeof controller.prompt !== 'function') {
      return {
        ok: false,
        error: 'dispatch_unavailable',
        message: 'This host does not expose sessionController for sending follow-up messages',
      }
    }
    const existing = this.sessionToTask.get(req.sessionId)
    const wasRunning = existing !== undefined && existing.status === 'running'
    if (!wasRunning && this.activeCount() >= ASSISTANT_MAX_ACTIVE_TASKS) {
      return {
        ok: false,
        error: 'capacity_exceeded',
        message: `Maximum of ${String(ASSISTANT_MAX_ACTIVE_TASKS)} concurrent dispatched tasks reached`,
      }
    }

    const nowMs = this.now()
    let prevSnapshot: AssistantTaskView | undefined
    let prevIndex = -1
    let task: AssistantTaskView
    let createdRow = false
    let abortController: AbortController
    let gen: number

    if (existing !== undefined) {
      prevSnapshot = { ...existing }
      prevIndex = this.tasks.indexOf(existing)
      gen = this.runGen.get(existing.id) ?? 0
      if (!wasRunning) {
        gen += 1
        this.runGen.set(existing.id, gen)
        this.acceptedPromptGen.delete(existing.id)
      }
      existing.status = 'running'
      existing.updatedAt = nowMs
      delete existing.finishedAt
      delete existing.summary
      if (prevIndex > 0) {
        this.tasks.splice(prevIndex, 1)
        this.tasks.unshift(existing)
      }
      task = existing
      abortController = this.abortControllers.get(existing.id) ?? new AbortController()
      if (!this.abortControllers.has(existing.id)) {
        this.abortControllers.set(existing.id, abortController)
      }
    } else {
      const title = req.sessionTitle?.trim() || defaultTaskTitle(req.message)
      task = {
        id: `task-${randomUUID()}`,
        sessionId: req.sessionId,
        title,
        workspaceId: req.workspaceId ?? '',
        workspaceTitle: req.workspaceTitle ?? req.cwd ?? '',
        cwd: req.cwd ?? '',
        ...(req.channel === undefined ? {} : { channel: req.channel }),
        agentId: req.agentId ?? req.channel ?? 'session',
        task: req.message,
        origin: req.origin ?? 'external',
        status: 'running',
        createdAt: nowMs,
        updatedAt: nowMs,
      }
      gen = 1
      this.runGen.set(task.id, gen)
      this.tasks.unshift(task)
      this.sessionToTask.set(req.sessionId, task)
      abortController = new AbortController()
      this.abortControllers.set(task.id, abortController)
      createdRow = true
      this.evictOldTasks()
    }

    const prevInFlight = this.followUpInFlight.get(task.id) ?? 0
    this.followUpInFlight.set(task.id, prevInFlight + 1)
    this.persist()
    this.deps.onChanged?.()

    try {
      await controller.prompt(
        {
          requestId: `asst-followup-${randomUUID()}`,
          sessionId: req.sessionId,
          mode: req.mode ?? 'queue',
          content: [{ type: 'text', text: req.message }],
        },
        abortController.signal,
      )
      if ((this.runGen.get(task.id) ?? 0) === gen && task.status === 'running') {
        this.acceptedPromptGen.set(task.id, gen)
      }
      this.notifyTaskActivity('followup', task)
      return { ok: true, task: { ...task } }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const inFlight = this.followUpInFlight.get(task.id) ?? 0
      const accepted = this.acceptedPromptGen.get(task.id) === gen
      const sameRun = (this.runGen.get(task.id) ?? 0) === gen
      // Roll back only if no sibling follow-up is in flight or already accepted
      // for this run generation and no live turn event has settled the task.
      if (inFlight <= 1 && !accepted && sameRun && task.status === 'running' && this.sessionToTask.get(req.sessionId) === task) {
        if (createdRow) {
          const idx = this.tasks.indexOf(task)
          if (idx >= 0) this.tasks.splice(idx, 1)
          this.sessionToTask.delete(req.sessionId)
          this.abortControllers.delete(task.id)
          this.runGen.delete(task.id)
          this.acceptedPromptGen.delete(task.id)
          this.persist()
          this.deps.onChanged?.()
        } else if (prevSnapshot !== undefined && !wasRunning) {
          Object.assign(task, prevSnapshot)
          if (prevSnapshot.finishedAt === undefined) delete task.finishedAt
          if (prevSnapshot.summary === undefined) delete task.summary
          this.abortControllers.delete(task.id)
          this.acceptedPromptGen.delete(task.id)
          if (prevIndex > 0) {
            const curIdx = this.tasks.indexOf(task)
            if (curIdx >= 0) {
              this.tasks.splice(curIdx, 1)
              this.tasks.splice(Math.min(prevIndex, this.tasks.length), 0, task)
            }
          }
          this.persist()
          this.deps.onChanged?.()
        }
      }
      return { ok: false, error: 'provider_error', message }
    } finally {
      const remaining = (this.followUpInFlight.get(task.id) ?? 1) - 1
      if (remaining <= 0) this.followUpInFlight.delete(task.id)
      else this.followUpInFlight.set(task.id, remaining)
    }
  }

  async dispatch(req: AssistantDispatchRequest): Promise<AssistantDispatchResult> {
    if (this.disposed) {
      return { ok: false, error: 'dispatch_unavailable', message: 'Assistant task dispatcher is shut down' }
    }
    const controller = this.deps.getSessionController()
    if (controller === undefined || typeof controller.create !== 'function' || typeof controller.prompt !== 'function') {
      return {
        ok: false,
        error: 'dispatch_unavailable',
        message: 'This host does not expose sessionController for creating project sessions',
      }
    }
    const plan = resolveAssistantDispatchPlan({
      req,
      dispatch: this.deps.getDispatchSettings?.(),
      defaultAcpAgentId: this.deps.getDefaultAgentId(),
    })
    if (!plan.ok) return plan
    if (this.activeCount() >= ASSISTANT_MAX_ACTIVE_TASKS) {
      return {
        ok: false,
        error: 'capacity_exceeded',
        message: `Maximum of ${String(ASSISTANT_MAX_ACTIVE_TASKS)} concurrent dispatched tasks reached`,
      }
    }

    const explicitRaw = req.workspaceId?.trim() || undefined
    const customDefaultRaw = this.deps.getDefaultWorkspaceId()?.trim() || undefined
    const explicitOrCustomId = explicitRaw ?? customDefaultRaw
    let workspace: AssistantWorkspaceOption | undefined
    const resolveFallback = this.deps.resolveFallbackWorkspace
    if (explicitOrCustomId !== undefined) {
      workspace = this.deps.listWorkspaces().find(ws => ws.id === explicitOrCustomId)
      if (workspace === undefined) {
        return {
          ok: false,
          error: 'workspace_not_found',
          message: `Workspace "${explicitOrCustomId}" is not registered on this host`,
        }
      }
    } else if (this.deps.isFallbackAskOnly?.() === true) {
      return {
        ok: false,
        error: 'workspace_required',
        message: 'Fallback workspace auto-creation is disabled (ask first); ask the user which workspace to use',
      }
    } else if (resolveFallback === undefined) {
      return {
        ok: false,
        error: 'workspace_required',
        message: 'Select a target workspace or configure a fallback workspace first',
      }
    }

    // Fail fast on static target validation before lazily creating/registering the built-in general workspace.
    if (workspace === undefined && !plan.attempts.some(attempt => this.validateAttempt(attempt) === undefined)) {
      let lastError: { error: 'agent_unavailable' | 'model_unavailable'; message: string } | undefined
      let firstFrom: string | undefined
      let firstReason: string | undefined
      for (let i = 0; i < plan.attempts.length; i++) {
        const attempt = plan.attempts[i]
        const err = this.validateAttempt(attempt)!
        if (i < plan.attempts.length - 1) {
          firstFrom = attempt.label
          firstReason = err.message
        }
        lastError = err
      }
      const combined = firstFrom !== undefined && firstReason !== undefined && lastError !== undefined
        ? `${lastError.message} (primary "${firstFrom}" also failed: ${firstReason})`
        : (lastError?.message ?? 'No dispatch target available')
      return { ok: false, error: lastError?.error ?? 'agent_unavailable', message: combined }
    }

    let fallbackFrom: string | undefined
    let fallbackReason: string | undefined
    // Hold one reserved starting slot across fallback workspace creation and the
    // full primary/backup attempt loop so concurrent dispatches cannot steal it.
    this.startingCount++
    const slotState = { held: true }
    try {
      if (workspace === undefined) {
        try {
          workspace = await resolveFallback!()
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return {
            ok: false,
            error: 'workspace_required',
            message: `Failed to prepare built-in general workspace: ${message}`,
          }
        }
        if (this.disposed) {
          return { ok: false, error: 'dispatch_unavailable', message: 'Assistant task dispatcher is shut down' }
        }
        if (workspace === undefined) {
          return {
            ok: false,
            error: 'workspace_required',
            message: 'Select a target workspace or configure a fallback workspace first',
          }
        }
      }
      for (let i = 0; i < plan.attempts.length; i++) {
        const attempt = plan.attempts[i]
        const hasBackup = i < plan.attempts.length - 1
        const validationError = this.validateAttempt(attempt)
        if (validationError !== undefined) {
          if (hasBackup) {
            fallbackFrom = attempt.label
            fallbackReason = validationError.message
            this.onWarning(`Assistant dispatch role "${plan.roleId ?? ''}" primary failed validation (${validationError.message}); falling back to backup`)
            continue
          }
          const combined = fallbackFrom !== undefined && fallbackReason !== undefined
            ? `${validationError.message} (primary "${fallbackFrom}" also failed: ${fallbackReason})`
            : validationError.message
          return { ok: false, error: validationError.error, message: combined }
        }

        const launched = await this.launchAttempt({
          controller,
          workspace,
          req,
          roleId: plan.roleId,
          attempt,
          canFallback: hasBackup,
          slotState,
        })
        if (launched.ok) {
          if (attempt.slot === 'backup' && fallbackFrom !== undefined && fallbackReason !== undefined) {
            return {
              ok: true,
              task: launched.task,
              fallback: {
                from: fallbackFrom,
                to: attempt.label,
                reason: fallbackReason,
              },
            }
          }
          return { ok: true, task: launched.task }
        }
        if (launched.retryable && hasBackup && !this.disposed) {
          fallbackFrom = attempt.label
          fallbackReason = launched.message
          this.onWarning(`Assistant dispatch role "${plan.roleId ?? ''}" primary failed to start (${launched.message}); falling back to backup`)
          continue
        }
        const combined = fallbackFrom !== undefined && fallbackReason !== undefined
          ? `${launched.message} (primary "${fallbackFrom}" also failed: ${fallbackReason})`
          : launched.message
        return { ok: false, error: launched.error, message: combined }
      }
      return { ok: false, error: 'agent_unavailable', message: 'No dispatch target available' }
    } finally {
      if (slotState.held) {
        this.startingCount = Math.max(0, this.startingCount - 1)
        slotState.held = false
      }
    }
  }

  private validateAttempt(
    attempt: AssistantDispatchAttempt,
  ): { error: 'agent_unavailable' | 'model_unavailable'; message: string } | undefined {
    if (attempt.channel === 'native') {
      const preset = attempt.agentPreset ?? 'standard'
      if (preset === 'acp') {
        return { error: 'agent_unavailable', message: 'Native dispatch preset must not be "acp"' }
      }
      if (attempt.nativeModel !== undefined && attempt.nativeModel.provider === 'acp') {
        return { error: 'model_unavailable', message: 'Native dispatch model must not use provider "acp"' }
      }
      if (attempt.nativeModel === undefined && attempt.nativeEffort !== undefined) {
        return { error: 'model_unavailable', message: 'Specify a native model when setting reasoning effort for native dispatch' }
      }
      return undefined
    }
    if (attempt.agentId === undefined || !this.deps.hasAgent(attempt.agentId)) {
      return {
        error: 'agent_unavailable',
        message: attempt.agentId === undefined
          ? 'No ACP agent is configured for background task dispatch'
          : `Agent "${attempt.agentId}" is not available`,
      }
    }
    return undefined
  }

  private async launchAttempt(input: {
    controller: HostSessionControllerLike
    workspace: AssistantWorkspaceOption
    req: AssistantDispatchRequest
    roleId?: string
    attempt: AssistantDispatchAttempt
    canFallback: boolean
    slotState: { held: boolean }
  }): Promise<
    | { ok: true; task: AssistantTaskView }
    | { ok: false; error: AssistantDispatchErrorCode; message: string; retryable: boolean }
  > {
    const { controller, workspace, req, roleId, attempt, canFallback, slotState } = input
    const targetPreset = attempt.channel === 'native' ? (attempt.agentPreset ?? 'standard') : 'acp'
    const agentId = attempt.channel === 'native'
      ? (attempt.nativeModel !== undefined ? `${attempt.nativeModel.provider}/${attempt.nativeModel.model}` : targetPreset)
      : attempt.agentId!

    if (!slotState.held) {
      this.startingCount++
      slotState.held = true
    }
    const abortController = new AbortController()
    const tempKey = `pending-${randomUUID()}`
    this.abortControllers.set(tempKey, abortController)
    let createdSessionId: string | undefined
    let registeredTaskId: string | undefined
    try {
      const created = await controller.create({
        workspaceId: workspace.id,
        agentPreset: targetPreset,
      })
      createdSessionId = created.sessionId
      if (this.disposed || abortController.signal.aborted) {
        await this.cleanupOrphanSession(createdSessionId)
        return { ok: false, error: 'dispatch_unavailable', message: 'Assistant task dispatch was cancelled during shutdown', retryable: false }
      }
      const title = req.title?.trim() || defaultTaskTitle(req.task)
      if (typeof controller.rename === 'function') {
        try {
          await controller.rename({ sessionId: createdSessionId, title })
        } catch { /* title assignment is best-effort */ }
      }
      if (this.disposed || abortController.signal.aborted) {
        await this.cleanupOrphanSession(createdSessionId)
        return { ok: false, error: 'dispatch_unavailable', message: 'Assistant task dispatch was cancelled during shutdown', retryable: false }
      }
      if (attempt.channel === 'native') {
        if (attempt.nativeModel !== undefined) {
          if (typeof this.deps.selectNativeModel === 'function') {
            await this.deps.selectNativeModel(createdSessionId, attempt.nativeModel, attempt.nativeEffort)
          } else if (typeof controller.selectModel === 'function') {
            await controller.selectModel({
              sessionId: createdSessionId,
              provider: attempt.nativeModel.provider,
              model: attempt.nativeModel.model,
              ...(attempt.nativeEffort === undefined ? {} : { reasoningEffort: attempt.nativeEffort }),
            })
          }
        }
      } else {
        this.deps.bindChatAgent(createdSessionId, agentId)
        if (
          this.deps.patchChatChoice !== undefined
          && (attempt.acpModel !== undefined || attempt.acpEffort !== undefined || attempt.acpMode !== undefined)
        ) {
          this.deps.patchChatChoice(createdSessionId, {
            agentId,
            ...(attempt.acpModel === undefined ? {} : { modelId: buildAdapterModelId(agentId, attempt.acpModel) }),
            ...(attempt.acpEffort === undefined ? {} : { effort: attempt.acpEffort }),
            ...(attempt.acpMode === undefined ? {} : { mode: attempt.acpMode }),
          })
        }
      }

      const nowMs = this.now()
      const task: AssistantTaskView = {
        id: `task-${randomUUID()}`,
        sessionId: createdSessionId,
        title,
        workspaceId: workspace.id,
        workspaceTitle: workspace.title || workspace.path,
        cwd: workspace.path,
        channel: attempt.channel,
        ...(roleId === undefined ? {} : { roleId }),
        agentId,
        ...(attempt.channel === 'native' ? { agentPreset: targetPreset } : {}),
        ...(attempt.nativeModel === undefined ? {} : { provider: attempt.nativeModel.provider, model: attempt.nativeModel.model }),
        task: req.task,
        origin: 'dispatch',
        status: 'running',
        createdAt: nowMs,
        updatedAt: nowMs,
      }
      registeredTaskId = task.id
      this.tasks.unshift(task)
      this.sessionToTask.set(createdSessionId, task)
      this.runGen.set(task.id, 1)
      this.abortControllers.delete(tempKey)
      this.abortControllers.set(task.id, abortController)
      // Transition the reserved slot to the running task row synchronously so
      // activeCount() never dips or double-counts across awaits.
      this.startingCount = Math.max(0, this.startingCount - 1)
      slotState.held = false
      this.persist()
      this.deps.onChanged?.()

      await controller.prompt(
        {
          requestId: `asst-dispatch-${randomUUID()}`,
          sessionId: createdSessionId,
          mode: 'queue',
          content: [{ type: 'text', text: req.task }],
        },
        abortController.signal,
      )
      if ((this.runGen.get(task.id) ?? 0) === 1 && task.status === 'running') {
        this.acceptedPromptGen.set(task.id, 1)
      }
      this.evictOldTasks()
      this.persist()
      this.deps.onChanged?.()
      this.notifyTaskActivity('dispatched', task)
      return { ok: true, task: { ...task } }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const aborted = this.disposed || abortController.signal.aborted
      if (createdSessionId !== undefined) {
        const existing = this.sessionToTask.get(createdSessionId)
        if (existing !== undefined) {
          if (
            existing.status === 'running'
            && canFallback
            && !aborted
            && registeredTaskId === existing.id
            && this.acceptedPromptGen.get(existing.id) === undefined
            && (this.followUpInFlight.get(existing.id) ?? 0) === 0
          ) {
            // Re-acquire the reserved starting slot synchronously before deleting
            // the provisional row so concurrent dispatches cannot steal it.
            if (!slotState.held) {
              this.startingCount++
              slotState.held = true
            }
            const idx = this.tasks.indexOf(existing)
            if (idx >= 0) this.tasks.splice(idx, 1)
            this.sessionToTask.delete(createdSessionId)
            this.abortControllers.delete(existing.id)
            this.runGen.delete(existing.id)
            this.acceptedPromptGen.delete(existing.id)
            this.persist()
            await this.cleanupOrphanSession(createdSessionId)
            this.deps.onChanged?.()
            return { ok: false, error: 'provider_error', message, retryable: true }
          }
          if (existing.status === 'running') {
            this.settleTask(existing, 'failed', message)
            this.evictOldTasks()
            this.persist()
          }
          return { ok: false, error: 'provider_error', message, retryable: false }
        }
        await this.cleanupOrphanSession(createdSessionId)
      }
      return { ok: false, error: 'provider_error', message, retryable: !aborted }
    } finally {
      this.abortControllers.delete(tempKey)
    }
  }

  private async cleanupOrphanSession(sessionId: string): Promise<void> {
    if (typeof this.deps.archiveSession !== 'function') return
    try {
      await this.deps.archiveSession(sessionId)
    } catch { /* best-effort orphan session cleanup */ }
  }

  private evictOldTasks(): void {
    if (this.tasks.length <= ASSISTANT_TASKS_MAX) return
    // Prefer evicting settled rows so active running tasks stay tracked.
    for (let i = this.tasks.length - 1; i >= 0 && this.tasks.length > ASSISTANT_TASKS_MAX; i--) {
      if (this.tasks[i].status !== 'running') {
        const [removed] = this.tasks.splice(i, 1)
        this.sessionToTask.delete(removed.sessionId)
      }
    }
    while (this.tasks.length > ASSISTANT_TASKS_MAX) {
      const removed = this.tasks.pop()
      if (removed !== undefined) this.sessionToTask.delete(removed.sessionId)
    }
  }

  /** Settle the tracked task matching a finished ACP/DSH turn (`turn/end`). */
  noteTurnEnd(sessionId: string, status: Exclude<AssistantTaskStatus, 'running'>, summary?: string): boolean {
    const task = this.sessionToTask.get(sessionId)
    if (task === undefined || task.status !== 'running') return false
    this.settleTask(task, status, summary)
    return true
  }

  private settleTask(task: AssistantTaskView, status: Exclude<AssistantTaskStatus, 'running'>, summary?: string): void {
    const ts = this.now()
    task.status = status
    task.updatedAt = ts
    task.finishedAt = ts
    const cleanSummary = truncateAssistantDetail(summary)
    if (cleanSummary !== undefined) task.summary = cleanSummary
    this.abortControllers.delete(task.id)
    this.acceptedPromptGen.delete(task.id)
    this.persist()
    this.notifyTaskActivity('settled', task)
    try {
      this.deps.onTaskSettled?.({ ...task })
    } catch { /* observer errors must not corrupt task state */ }
    this.deps.onChanged?.()
  }

  private notifyTaskActivity(kind: 'dispatched' | 'followup' | 'settled', task: AssistantTaskView): void {
    try {
      this.deps.onTaskActivity?.(kind, { ...task })
    } catch { /* observer errors must not corrupt task state */ }
  }

  dispose(): void {
    this.disposed = true
    for (const ac of this.abortControllers.values()) ac.abort()
    this.abortControllers.clear()
    this.followUpInFlight.clear()
    this.acceptedPromptGen.clear()
    let changed = false
    const ts = this.now()
    for (const task of this.tasks) {
      if (task.status === 'running') {
        task.status = 'aborted'
        task.updatedAt = ts
        task.finishedAt = ts
        task.summary = task.summary ?? 'Host unloaded before task finished'
        changed = true
      }
    }
    if (changed) this.persist()
  }
}
