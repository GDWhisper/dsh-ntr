/**
 * Shared tool schemas and executor for the personal assistant's 5 tools.
 *
 * Used by both:
 * - `src/bridge/assistant-mcp.ts` (loopback HTTP MCP server for `{ kind: 'assistant' }` ACP processes)
 * - `src/bridge/assistant-native.ts` (in-process tool-call loop over `ctx.get('llm').stream`)
 */
import type {
  AssistantDispatchRequest,
  AssistantSnapshot,
  AssistantWorkspaceOption,
} from '../protocol/assistant.ts'
import { truncateAssistantDetail, validateAssistantDispatchRequest } from '../protocol/assistant.ts'
import type { AssistantDispatchResult } from './assistant-tasks.ts'

export interface AssistantToolSessionObservationLike {
  header?: { id?: string; cwd?: string }
  [Symbol.dispose]?: () => void
  dispose?: () => void
}

export interface AssistantToolDeps {
  listWorkspaces: () => readonly AssistantWorkspaceOption[]
  getDefaultWorkspaceId: () => string | undefined
  getSnapshot: () => Promise<AssistantSnapshot>
  isSessionHidden?: (sessionId: string) => boolean
  observeSession?: (sessionId: string) => Promise<AssistantToolSessionObservationLike | undefined>
  dispatchTask: (req: AssistantDispatchRequest) => Promise<AssistantDispatchResult>
  dismissNotification: (sessionId: string, cursorAt: number) => { ok: true } | { ok: false; message: string }
  onChanged?: () => void
}

export interface AssistantToolSchema {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface AssistantToolExecResult {
  text: string
  isError: boolean
}

function jsonText(value: unknown, isError = false): AssistantToolExecResult {
  return {
    text: JSON.stringify(value),
    isError,
  }
}

export const ASSISTANT_TOOL_SCHEMAS: readonly AssistantToolSchema[] = [
  {
    name: 'assistant_list_workspaces',
    description: 'List registered DSH project workspaces and the configured default dispatch workspace.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'assistant_list_sessions',
    description: 'List aggregated ACP and native DSH sessions (excludes hidden assistant sessions and archived rows by default).',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['attention', 'running', 'waiting', 'finished', 'failed', 'aborted', 'idle'] },
        source: { type: 'string', enum: ['acp', 'native'] },
        workspaceId: { type: 'string' },
        includeArchived: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'assistant_read_session_summary',
    description: 'Read bounded read-only status and metadata summary for one session id.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'assistant_dispatch_task',
    description: 'Dispatch a project-scoped task as a real top-level ACP or native DSH conversation inside a registered workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string' },
        workspaceId: { type: 'string' },
        channel: { type: 'string', enum: ['acp', 'native'] },
        agentId: { type: 'string' },
        agentPreset: { type: 'string' },
        model: {
          type: 'object',
          properties: {
            provider: { type: 'string' },
            model: { type: 'string' },
          },
          required: ['provider', 'model'],
          additionalProperties: false,
        },
        effort: { type: 'string' },
        title: { type: 'string' },
      },
      required: ['task'],
      additionalProperties: false,
    },
  },
  {
    name: 'assistant_dismiss_notification',
    description: 'Mark a session notification as read/dismissed up to cursorAt (epoch ms).',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        cursorAt: { type: 'number' },
      },
      required: ['sessionId', 'cursorAt'],
      additionalProperties: false,
    },
  },
]

/** Execute one assistant tool call using the shared validated host surface. */
export async function executeAssistantTool(
  deps: AssistantToolDeps,
  name: string,
  args: Record<string, unknown>,
): Promise<AssistantToolExecResult> {
  switch (name) {
    case 'assistant_list_workspaces': {
      return jsonText({
        defaultDispatchWorkspaceId: deps.getDefaultWorkspaceId() ?? null,
        workspaces: deps.listWorkspaces(),
      })
    }

    case 'assistant_list_sessions': {
      const snap = await deps.getSnapshot()
      const includeArchived = args.includeArchived === true
      const status = typeof args.status === 'string' ? args.status : undefined
      const source = typeof args.source === 'string' ? args.source : undefined
      const workspaceId = typeof args.workspaceId === 'string' ? args.workspaceId : undefined
      const items = snap.items.filter(item => {
        if (!includeArchived && item.archived) return false
        if (status !== undefined && item.status !== status) return false
        if (source !== undefined && item.source !== source) return false
        if (workspaceId !== undefined && item.workspaceId !== workspaceId) return false
        return true
      })
      return jsonText({ badge: snap.badge, count: items.length, items })
    }

    case 'assistant_read_session_summary': {
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId.trim() : ''
      if (sessionId === '') return jsonText({ error: 'sessionId is required' }, true)
      if (deps.isSessionHidden?.(sessionId) === true) {
        return jsonText({ error: `Session "${sessionId}" not found` }, true)
      }
      const snap = await deps.getSnapshot()
      const matched = snap.items.find(item => item.sessionId === sessionId)
      if (matched === undefined && deps.observeSession === undefined) {
        return jsonText({ error: `Session "${sessionId}" not found` }, true)
      }
      let observedHeader: { id?: string; cwd?: string } | undefined
      if (deps.observeSession !== undefined) {
        let obs: AssistantToolSessionObservationLike | undefined
        try {
          obs = await deps.observeSession(sessionId)
          if (obs?.header !== undefined) {
            observedHeader = {
              ...(obs.header.id === undefined ? {} : { id: obs.header.id }),
              ...(obs.header.cwd === undefined ? {} : { cwd: obs.header.cwd }),
            }
          }
        } catch { /* best-effort host observation */ } finally {
          try {
            if (obs !== undefined) {
              if (typeof obs[Symbol.dispose] === 'function') obs[Symbol.dispose]!()
              else if (typeof obs.dispose === 'function') obs.dispose()
            }
          } catch { /* ignore dispose errors */ }
        }
      }
      if (matched === undefined && observedHeader === undefined) {
        return jsonText({ error: `Session "${sessionId}" not found` }, true)
      }
      return jsonText({
        sessionId,
        ...(matched === undefined ? {} : {
          source: matched.source,
          kind: matched.kind,
          title: matched.title,
          status: matched.status,
          statusDetail: truncateAssistantDetail(matched.statusDetail),
          workspaceId: matched.workspaceId,
          workspaceTitle: matched.workspaceTitle,
          updatedAt: matched.updatedAt,
          unread: matched.unread,
          openable: matched.openable,
        }),
        ...(observedHeader === undefined ? {} : { header: observedHeader }),
      })
    }

    case 'assistant_dispatch_task': {
      const parsed = validateAssistantDispatchRequest(args)
      if (!parsed.ok) return jsonText({ error: 'invalid_params', message: parsed.message }, true)
      const result = await deps.dispatchTask(parsed.request)
      if (!result.ok) return jsonText({ error: result.error, message: result.message }, true)
      return jsonText({ ok: true, task: result.task })
    }

    case 'assistant_dismiss_notification': {
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId.trim() : ''
      const cursorAt = args.cursorAt
      const maxCursor = Date.now() + 86_400_000
      if (
        sessionId === ''
        || typeof cursorAt !== 'number'
        || !Number.isFinite(cursorAt)
        || cursorAt < 0
        || cursorAt > Number.MAX_SAFE_INTEGER
        || cursorAt > maxCursor
      ) {
        return jsonText({ error: 'sessionId and valid non-negative cursorAt are required' }, true)
      }
      const saved = deps.dismissNotification(sessionId, cursorAt)
      if (!saved.ok) return jsonText({ error: saved.message }, true)
      deps.onChanged?.()
      return jsonText({ ok: true })
    }

    default:
      return jsonText({ error: `Unknown tool: ${name}` }, true)
  }
}
