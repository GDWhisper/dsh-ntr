/**
 * Host-side task actions exposed to the activity sidebar: sending a follow-up
 * message to an assistant-dispatched task session and stopping its running
 * turn. Kept out of `assistant-host.ts` so the wiring file stays under the
 * file-size warning threshold.
 */
import type { AssistantTaskView } from '../protocol/assistant.ts'
import type { AssistantSendRequest } from '../protocol/assistant-send.ts'
import type { AssistantTaskTracker } from './assistant-tasks.ts'

export type AssistantTaskActionResult<T> =
  | ({ ok: true } & T)
  | { ok: false; error: string; message: string }

export interface AssistantTaskActionSessionView {
  sessionId: string
  dshSessionId?: string
  running: boolean
}

export interface AssistantTaskActionDeps {
  taskTracker: Pick<AssistantTaskTracker, 'findBySessionId' | 'followUp'>
  listSessions: () => readonly AssistantTaskActionSessionView[]
  cancelSession: (sessionId: string) => Promise<void>
  /** Host agent cancel accessor for native task sessions (absent on older hosts). */
  getAgentCancel?: (sessionId: string) => ((cause: { kind: string }) => void) | undefined
}

export interface AssistantTaskActions {
  followUpTask(request: AssistantSendRequest): Promise<AssistantTaskActionResult<{ task: AssistantTaskView }>>
  stopTask(sessionId: string): Promise<AssistantTaskActionResult<Record<never, never>>>
}

export function createAssistantTaskActions(deps: AssistantTaskActionDeps): AssistantTaskActions {
  return {
    async followUpTask(request) {
      const existing = deps.taskTracker.findBySessionId(request.sessionId)
      if (existing === undefined) {
        return {
          ok: false,
          error: 'not_a_task',
          message: 'Only sessions dispatched by the assistant accept follow-up messages here',
        }
      }
      const res = await deps.taskTracker.followUp({
        sessionId: request.sessionId,
        message: request.message,
        ...(request.mode === undefined ? {} : { mode: request.mode }),
        ...(existing.channel === undefined ? {} : { channel: existing.channel }),
        agentId: existing.agentId,
      })
      if (!res.ok) return res
      return { ok: true, task: res.task }
    },

    async stopTask(sessionId) {
      const task = deps.taskTracker.findBySessionId(sessionId)
      if (task === undefined) {
        return {
          ok: false,
          error: 'not_a_task',
          message: 'Only sessions dispatched by the assistant can be stopped here',
        }
      }
      if (task.status !== 'running') {
        return { ok: false, error: 'not_running', message: 'This task is not running' }
      }
      const view = deps.listSessions().find(
        candidate => candidate.sessionId === sessionId || candidate.dshSessionId === sessionId,
      )
      if (view !== undefined) {
        if (view.running !== true) {
          return { ok: false, error: 'not_running', message: 'This task has no running turn to stop' }
        }
        await deps.cancelSession(view.sessionId)
        return { ok: true }
      }
      const cancel = deps.getAgentCancel?.(sessionId)
      if (cancel !== undefined) {
        cancel({ kind: 'user' })
        return { ok: true }
      }
      return { ok: false, error: 'unsupported', message: 'This host cannot cancel the task session' }
    },
  }
}
