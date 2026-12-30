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
import type { AcpConversationChoice } from '../protocol.ts'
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

export type AssistantDispatchResult =
  | { ok: true; task: AssistantTaskView }
  | { ok: false; error: AssistantDispatchErrorCode; message: string }

export interface AssistantTaskTrackerDeps {
  filePath?: string
  getSessionController: () => HostSessionControllerLike | undefined
  listWorkspaces: () => readonly AssistantWorkspaceOption[]
  getDefaultWorkspaceId: () => string | undefined
  getDefaultAgentId: () => string | undefined
  getDefaultDispatchChannel?: () => AssistantChannel
  getDefaultDispatchPreset?: () => string | undefined
  getDefaultDispatchNativeModel?: () => AssistantModelRef | undefined
  getDefaultDispatchNativeEffort?: () => string | undefined
  hasAgent: (agentId: string) => boolean
  /** Optional strict ACP dispatch allowlist + per-axis default resolver. */
  resolveAcpDispatchTarget?: (req: {
    agentId?: string
    acpModel?: string
    acpEffort?: string
    acpMode?: string
  }) =>
    | { ok: true; agentId: string; model?: string; effort?: string; mode?: string }
    | { ok: false; error: 'agent_unavailable'; message: string }
  bindChatAgent: (dshSessionId: string, agentId: string) => void
  /** Persist initial ACP choice axes (`agentId`, `modelId`, `effort`, `mode`) before the first prompt. */
  patchChatChoice?: (dshSessionId: string, patch: Partial<AcpConversationChoice>) => void
  /** Apply native provider/model/effort selection to a newly created native session. */
  selectNativeModel?: (dshSessionId: string, model: AssistantModelRef, effort?: string) => Promise<void> | void
  /** Best-effort cleanup for a blank DSH session if setup fails before the task row is registered. */
  archiveSession?: (dshSessionId: string) => Promise<void> | void
  onWarning?: (message: string) => void
  onTaskSettled?: (task: AssistantTaskView) => void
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
    const workspaceId = req.workspaceId ?? this.deps.getDefaultWorkspaceId()
    if (workspaceId === undefined || workspaceId.trim() === '') {
      return {
        ok: false,
        error: 'workspace_required',
        message: 'Select a target workspace or configure a default dispatch workspace first',
      }
    }
    const workspace = this.deps.listWorkspaces().find(ws => ws.id === workspaceId)
    if (workspace === undefined) {
      return {
        ok: false,
        error: 'workspace_not_found',
        message: `Workspace "${workspaceId}" is not registered on this host`,
      }
    }
    const hasAcpHint =
      req.agentId !== undefined
      || req.acpModel !== undefined
      || req.acpEffort !== undefined
      || req.acpMode !== undefined
    const hasNativeHint =
      req.agentPreset !== undefined
      || req.model !== undefined
      || req.effort !== undefined
    const channel: AssistantChannel =
      req.channel
      ?? (hasAcpHint
        ? 'acp'
        : hasNativeHint
          ? 'native'
          : (this.deps.getDefaultDispatchChannel?.() ?? 'acp'))

    let agentId: string
    let targetPreset = 'acp'
    let nativeModel: AssistantModelRef | undefined
    let nativeEffort: string | undefined
    let acpModel: string | undefined
    let acpEffort: string | undefined
    let acpMode: string | undefined

    if (channel === 'native') {
      const requestedPreset = req.agentPreset ?? this.deps.getDefaultDispatchPreset?.() ?? 'standard'
      if (requestedPreset === 'acp') {
        return { ok: false, error: 'agent_unavailable', message: 'Native dispatch preset must not be "acp"' }
      }
      targetPreset = requestedPreset
      nativeModel = req.model ?? this.deps.getDefaultDispatchNativeModel?.()
      nativeEffort = req.effort ?? (req.model === undefined ? this.deps.getDefaultDispatchNativeEffort?.() : undefined)
      if (nativeModel !== undefined && nativeModel.provider === 'acp') {
        return { ok: false, error: 'model_unavailable', message: 'Native dispatch model must not use provider "acp"' }
      }
      if (nativeModel === undefined && nativeEffort !== undefined) {
        return { ok: false, error: 'model_unavailable', message: 'Specify a native model when setting reasoning effort for native dispatch' }
      }
      agentId = nativeModel !== undefined ? `${nativeModel.provider}/${nativeModel.model}` : targetPreset
    } else if (this.deps.resolveAcpDispatchTarget !== undefined) {
      const resolved = this.deps.resolveAcpDispatchTarget({
        ...(req.agentId === undefined ? {} : { agentId: req.agentId }),
        ...(req.acpModel === undefined ? {} : { acpModel: req.acpModel }),
        ...(req.acpEffort === undefined ? {} : { acpEffort: req.acpEffort }),
        ...(req.acpMode === undefined ? {} : { acpMode: req.acpMode }),
      })
      if (!resolved.ok) return resolved
      agentId = resolved.agentId
      acpModel = resolved.model
      acpEffort = resolved.effort
      acpMode = resolved.mode
    } else {
      const resolvedAgent = req.agentId ?? this.deps.getDefaultAgentId()
      if (resolvedAgent === undefined || !this.deps.hasAgent(resolvedAgent)) {
        return {
          ok: false,
          error: 'agent_unavailable',
          message: resolvedAgent === undefined
            ? 'No ACP agent is configured for background task dispatch'
            : `Agent "${resolvedAgent}" is not available`,
        }
      }
      agentId = resolvedAgent
    }
    if (this.activeCount() >= ASSISTANT_MAX_ACTIVE_TASKS) {
      return {
        ok: false,
        error: 'capacity_exceeded',
        message: `Maximum of ${String(ASSISTANT_MAX_ACTIVE_TASKS)} concurrent dispatched tasks reached`,
      }
    }

    this.startingCount++
    let countedStarting = true
    const abortController = new AbortController()
    const tempKey = `pending-${randomUUID()}`
    this.abortControllers.set(tempKey, abortController)
    let createdSessionId: string | undefined
    try {
      const created = await controller.create({
        workspaceId: workspace.id,
        agentPreset: targetPreset,
      })
      createdSessionId = created.sessionId
      if (this.disposed || abortController.signal.aborted) {
        await this.cleanupOrphanSession(createdSessionId)
        return { ok: false, error: 'dispatch_unavailable', message: 'Assistant task dispatch was cancelled during shutdown' }
      }
      const title = req.title?.trim() || defaultTaskTitle(req.task)
      if (typeof controller.rename === 'function') {
        try {
          await controller.rename({ sessionId: createdSessionId, title })
        } catch { /* title assignment is best-effort */ }
      }
      if (this.disposed || abortController.signal.aborted) {
        await this.cleanupOrphanSession(createdSessionId)
        return { ok: false, error: 'dispatch_unavailable', message: 'Assistant task dispatch was cancelled during shutdown' }
      }
      if (channel === 'native') {
        if (nativeModel !== undefined) {
          if (typeof this.deps.selectNativeModel === 'function') {
            await this.deps.selectNativeModel(createdSessionId, nativeModel, nativeEffort)
          } else if (typeof controller.selectModel === 'function') {
            await controller.selectModel({
              sessionId: createdSessionId,
              provider: nativeModel.provider,
              model: nativeModel.model,
              ...(nativeEffort === undefined ? {} : { reasoningEffort: nativeEffort }),
            })
          }
        }
      } else {
        this.deps.bindChatAgent(createdSessionId, agentId)
        if (
          this.deps.patchChatChoice !== undefined
          && (acpModel !== undefined || acpEffort !== undefined || acpMode !== undefined)
        ) {
          this.deps.patchChatChoice(createdSessionId, {
            agentId,
            ...(acpModel === undefined ? {} : { modelId: buildAdapterModelId(agentId, acpModel) }),
            ...(acpEffort === undefined ? {} : { effort: acpEffort }),
            ...(acpMode === undefined ? {} : { mode: acpMode }),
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
        channel,
        agentId,
        ...(channel === 'native' ? { agentPreset: targetPreset } : {}),
        ...(nativeModel === undefined ? {} : { provider: nativeModel.provider, model: nativeModel.model }),
        task: req.task,
        origin: 'dispatch',
        status: 'running',
        createdAt: nowMs,
        updatedAt: nowMs,
      }
      this.tasks.unshift(task)
      this.sessionToTask.set(createdSessionId, task)
      this.runGen.set(task.id, 1)
      this.acceptedPromptGen.set(task.id, 1)
      this.abortControllers.delete(tempKey)
      this.abortControllers.set(task.id, abortController)
      // Transition from startingCount to the running row immediately so the
      // task is never double-counted against the 8-slot concurrency cap.
      this.startingCount = Math.max(0, this.startingCount - 1)
      countedStarting = false
      this.evictOldTasks()
      this.persist()

      await controller.prompt(
        {
          requestId: `asst-dispatch-${randomUUID()}`,
          sessionId: createdSessionId,
          mode: 'queue',
          content: [{ type: 'text', text: req.task }],
        },
        abortController.signal,
      )
      this.deps.onChanged?.()
      return { ok: true, task: { ...task } }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (createdSessionId !== undefined) {
        const existing = this.sessionToTask.get(createdSessionId)
        if (existing !== undefined && existing.status === 'running') {
          this.settleTask(existing, 'failed', message)
        } else if (existing === undefined) {
          await this.cleanupOrphanSession(createdSessionId)
        }
      }
      return { ok: false, error: 'provider_error', message }
    } finally {
      this.abortControllers.delete(tempKey)
      if (countedStarting) this.startingCount = Math.max(0, this.startingCount - 1)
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
    try {
      this.deps.onTaskSettled?.({ ...task })
    } catch { /* observer errors must not corrupt task state */ }
    this.deps.onChanged?.()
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
