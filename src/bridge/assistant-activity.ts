/**
 * Host-side recorder for the personal assistant's bounded activity timeline.
 *
 * Builds normalized events from task / summary / memory / attention
 * transitions and persists them through `AssistantStateStore`. Recording is
 * strictly best-effort: a failing state write must never break task dispatch,
 * compaction, or memory extraction.
 */
import { truncateAssistantDetail, type AssistantTaskView } from '../protocol/assistant.ts'
import {
  buildAssistantMemoryStatus,
  type AssistantActivityEventInput,
  type AssistantActivityEventKind,
  type AssistantMemoryStatusView,
} from '../protocol/assistant-activity.ts'
import type { AssistantContextStatusView } from '../protocol/assistant-context.ts'
import type { AssistantStateStore } from './assistant-store.ts'

export interface AssistantMemoryMetaLike {
  globalUpdatedAt?: number
  projects: Record<string, { workspaceId: string; updatedAt?: number }>
}

export interface AssistantActivityRecorderDeps {
  stateStore: AssistantStateStore
  now?: () => number
}

export type AssistantTaskActivityKind = 'dispatched' | 'followup' | 'settled'

export class AssistantActivityRecorder {
  private readonly now: () => number
  private lastSummaryUpdatedAt: number | undefined

  constructor(private readonly deps: AssistantActivityRecorderDeps) {
    this.now = deps.now ?? (() => Date.now())
  }

  private record(input: AssistantActivityEventInput): void {
    try {
      this.deps.stateStore.appendActivityEvent(input)
    } catch { /* activity log is best-effort; never break task/summary flows */ }
  }

  private taskBase(
    kind: AssistantActivityEventKind,
    task: AssistantTaskView,
    at: number,
  ): AssistantActivityEventInput {
    return {
      kind,
      at,
      taskId: task.id,
      sessionId: task.sessionId,
      title: task.title,
      workspaceTitle: task.workspaceTitle,
      agentId: task.agentId,
    }
  }

  /** Record a task dispatch, follow-up, or settled outcome. */
  task(kind: AssistantTaskActivityKind, task: AssistantTaskView): void {
    const at = this.now()
    if (kind === 'settled') {
      this.record({
        ...this.taskBase('task-settled', task, at),
        status: task.status,
        ...(task.summary === undefined ? {} : { detail: truncateAssistantDetail(task.summary) }),
      })
      return
    }
    this.record({
      ...this.taskBase(kind === 'dispatched' ? 'task-dispatched' : 'task-followup', task, at),
      detail: truncateAssistantDetail(task.task),
    })
  }

  /** Record that a running task session raised an approval/question ask. */
  taskAttention(task: AssistantTaskView, detail: string | undefined, id?: string): void {
    this.record({
      ...this.taskBase('task-attention', task, this.now()),
      ...(id === undefined ? {} : { id: id.length > 512 ? id.slice(0, 512) : id }),
      ...(detail === undefined ? {} : { detail: truncateAssistantDetail(detail) }),
    })
  }

  /** Record the completion notice queued for the assistant after a task settles. */
  taskNotice(task: AssistantTaskView, text: string): void {
    this.record({
      ...this.taskBase('task-notice', task, this.now()),
      detail: truncateAssistantDetail(text),
    })
  }

  /** Record a rolling-summary update after manual compaction or shadow promotion. */
  summaryUpdated(coveredTurns: number, at: number = this.now()): void {
    this.record({
      kind: 'summary-updated',
      at,
      turns: coveredTurns,
    })
  }

  /**
   * Record a `summary-updated` event when the rolling summary's `updatedAt`
   * advances past the first observed baseline (snapshot observation seam).
   */
  observeContextStatus(
    status: Pick<AssistantContextStatusView, 'rollingSummaryUpdatedAt' | 'rollingSummaryTurns'>,
  ): void {
    const at = status.rollingSummaryUpdatedAt
    if (at === undefined || !Number.isFinite(at) || at <= 0) return
    if (this.lastSummaryUpdatedAt === undefined) {
      this.lastSummaryUpdatedAt = at
      return
    }
    if (at <= this.lastSummaryUpdatedAt) return
    this.lastSummaryUpdatedAt = at
    this.summaryUpdated(status.rollingSummaryTurns ?? 0, at)
  }

  /** Record a memory document write/delete/restore. */
  memoryUpdated(scope: 'global' | 'project', workspaceTitle?: string): void {
    this.record({
      kind: 'memory-updated',
      at: this.now(),
      scope,
      ...(workspaceTitle === undefined || workspaceTitle === '' ? {} : { title: workspaceTitle }),
    })
  }

  /** Record a memory change detected from metadata: the most recently updated document wins. */
  memoryUpdatedFromMeta(
    meta: AssistantMemoryMetaLike,
    titleOf?: (workspaceId: string) => string | undefined,
  ): void {
    let scope: 'global' | 'project' = 'global'
    let workspaceId: string | undefined
    let latestAt = meta.globalUpdatedAt ?? -1
    for (const record of Object.values(meta.projects)) {
      if ((record.updatedAt ?? -1) > latestAt) {
        latestAt = record.updatedAt ?? -1
        scope = 'project'
        workspaceId = record.workspaceId
      }
    }
    this.memoryUpdated(scope, scope === 'project' && workspaceId !== undefined ? titleOf?.(workspaceId) : undefined)
  }
}

/** Project memory-store metadata into the snapshot memory-status view. */
export function assistantMemoryStatusFromMeta(
  meta: AssistantMemoryMetaLike,
  enabled: boolean,
  workspaceTitles: ReadonlyMap<string, string>,
): AssistantMemoryStatusView {
  return buildAssistantMemoryStatus(
    {
      ...(meta.globalUpdatedAt === undefined ? {} : { globalUpdatedAt: meta.globalUpdatedAt }),
      projects: Object.values(meta.projects).map(record => ({
        workspaceId: record.workspaceId,
        ...(record.updatedAt === undefined ? {} : { updatedAt: record.updatedAt }),
      })),
    },
    enabled,
    workspaceTitles,
  )
}

export interface AssistantMemoryActivityBridgeDeps {
  activityRecorder: AssistantActivityRecorder
  loadMeta: () => AssistantMemoryMetaLike | undefined
  workspaceTitleOf: (workspaceId: string | undefined) => string | undefined
  workspaceTitles: () => ReadonlyMap<string, string>
  isEnabled: () => boolean
}

export interface AssistantMemoryActivityBridge {
  /** Record one explicit memory write/delete/restore. */
  record(scope: 'global' | 'project', workspaceId?: string): void
  /** Record a memory change detected from metadata (latest-updated document wins). */
  recordLatest(): void
  /** Current snapshot memory-status projection. */
  status(): AssistantMemoryStatusView
}

export function createAssistantMemoryActivityBridge(
  deps: AssistantMemoryActivityBridgeDeps,
): AssistantMemoryActivityBridge {
  return {
    record: (scope, workspaceId) => {
      deps.activityRecorder.memoryUpdated(
        scope,
        scope === 'project' ? deps.workspaceTitleOf(workspaceId) : undefined,
      )
    },
    recordLatest: () => {
      const meta = deps.loadMeta()
      if (meta !== undefined) deps.activityRecorder.memoryUpdatedFromMeta(meta, deps.workspaceTitleOf)
    },
    status: () => {
      const enabled = deps.isEnabled()
      const meta = deps.loadMeta()
      return meta === undefined
        ? { enabled }
        : assistantMemoryStatusFromMeta(meta, enabled, deps.workspaceTitles())
    },
  }
}
