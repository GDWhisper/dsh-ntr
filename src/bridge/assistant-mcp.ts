/**
 * Isolated loopback HTTP MCP server dedicated exclusively to the personal
 * assistant's `{ kind: 'assistant' }` process scope.
 *
 * Reuses `InteropMcpHttpServer` (127.0.0.1:0, POST /mcp, bearer auth,
 * 401 non-loopback/invalid token) and registers itself via `setAssistantMcpSeam`
 * so `prepareRootInteropMcp` injects `dsh-assistant` ONLY into the assistant
 * scope — never into shared `{ kind: 'agent' }` processes.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type {
  AssistantDispatchRequest,
  AssistantSnapshot,
  AssistantWorkspaceOption,
} from '../protocol/assistant.ts'
import { truncateAssistantDetail, validateAssistantDispatchRequest } from '../protocol/assistant.ts'
import type { AssistantDispatchResult } from './assistant-tasks.ts'
import {
  InteropMcpHttpServer,
  type InteropMcpHttpHandler,
  type InteropMcpToolResult,
} from './interop-mcp-http.ts'
import { clearAssistantMcpSeam, DSH_ASSISTANT_MCP_NAME, setAssistantMcpSeam, type AssistantMcpSeam } from './mcp.ts'
import { PLUGIN_VERSION } from './identity.ts'

export interface AssistantMcpSessionObservationLike {
  header?: { id?: string; cwd?: string }
  [Symbol.dispose]?: () => void
  dispose?: () => void
}

export interface AssistantMcpDeps {
  listWorkspaces: () => readonly AssistantWorkspaceOption[]
  getDefaultWorkspaceId: () => string | undefined
  getSnapshot: () => Promise<AssistantSnapshot>
  isSessionHidden?: (sessionId: string) => boolean
  observeSession?: (sessionId: string) => Promise<AssistantMcpSessionObservationLike | undefined>
  dispatchTask: (req: AssistantDispatchRequest) => Promise<AssistantDispatchResult>
  dismissNotification: (sessionId: string, cursorAt: number) => { ok: true } | { ok: false; message: string }
  onChanged?: () => void
}

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

function jsonText(value: unknown, isError = false): InteropMcpToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    ...(isError ? { isError: true } : {}),
  }
}

export const ASSISTANT_MCP_TOOLS: readonly Record<string, unknown>[] = [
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
    description: 'Dispatch a project-scoped task as a real top-level NTR/ACP conversation inside a registered workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string' },
        workspaceId: { type: 'string' },
        agentId: { type: 'string' },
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

export interface AssistantMcpRuntime {
  readonly server: InteropMcpHttpServer
  authenticateToken(rawToken: string): boolean
  revokeAgent(agentId: string): void
  revokeAll(): void
  dispose(): void
}

export function createAssistantMcpRuntime(deps: AssistantMcpDeps): AssistantMcpRuntime {
  const tokensByAgent = new Map<string, string>()
  const activeHashes = new Set<string>()
  let disposed = false

  const revokeAgent = (agentId: string): void => {
    const existing = tokensByAgent.get(agentId)
    if (existing !== undefined) {
      activeHashes.delete(existing)
      tokensByAgent.delete(agentId)
    }
  }

  const revokeAll = (): void => {
    tokensByAgent.clear()
    activeHashes.clear()
  }

  const issueToken = (agentId: string): { token: string; tokenHash: string } | undefined => {
    if (disposed) return undefined
    // At most one live token per agent id for the assistant scope.
    revokeAgent(agentId)
    const token = randomBytes(32).toString('hex')
    const tokenHash = sha256Hex(token)
    tokensByAgent.set(agentId, tokenHash)
    activeHashes.add(tokenHash)
    return { token, tokenHash }
  }

  const authenticateToken = (rawToken: string): boolean => {
    if (rawToken === '') return false
    const candidate = Buffer.from(sha256Hex(rawToken), 'hex')
    for (const storedHex of activeHashes) {
      const stored = Buffer.from(storedHex, 'hex')
      if (stored.length === candidate.length && timingSafeEqual(stored, candidate)) return true
    }
    return false
  }

  const handler: InteropMcpHttpHandler = {
    serverInfo: { name: DSH_ASSISTANT_MCP_NAME, version: PLUGIN_VERSION || '0.0.0' },
    authenticateToken,
    listTools: () => ASSISTANT_MCP_TOOLS,
    callTool: async (_rawToken, params) => {
      const args = params.arguments
      switch (params.name) {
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
            let obs: AssistantMcpSessionObservationLike | undefined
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
          return jsonText({ error: `Unknown tool: ${params.name}` }, true)
      }
    },
  }

  const server = new InteropMcpHttpServer(handler)
  const seam: AssistantMcpSeam = {
    ensureUrl: async () => (disposed ? undefined : (await server.ensureStarted()).url),
    issueToken,
    revokeAgent,
  }
  setAssistantMcpSeam(seam)

  return {
    server,
    authenticateToken,
    revokeAgent,
    revokeAll,
    dispose: () => {
      disposed = true
      clearAssistantMcpSeam(seam)
      revokeAll()
      void server.stop().catch(() => {})
    },
  }
}
