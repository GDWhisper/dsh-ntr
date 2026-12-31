/**
 * Shared tool schemas and executor for the personal assistant's tools.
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
import type { AssistantDispatchTargetsPayload } from '../protocol/assistant-dispatch.ts'
import { truncateAssistantDetail, validateAssistantDispatchRequest } from '../protocol/assistant.ts'
import { validateAssistantSendRequest } from '../protocol/assistant-send.ts'
import type { AssistantDispatchRosterState } from '../impl/assistant-dispatch.ts'
import {
  normalizeExcerptLimits,
  renderSessionExcerpt,
  type SessionExcerptEventLike,
} from '../impl/assistant-session-excerpt.ts'
import type { AssistantSendApprovalOutcome, RequestSendApprovalInput } from './assistant-send-approval.ts'
import type { AssistantMemoryStore } from './assistant-memory-store.ts'
import type { AssistantDispatchResult, AssistantFollowUpRequest } from './assistant-tasks.ts'

export interface AssistantToolSessionObservationLike {
  header?: { id?: string; cwd?: string }
  [Symbol.dispose]?: () => void
  dispose?: () => void
}

export interface AssistantToolDeps {
  listWorkspaces: () => readonly AssistantWorkspaceOption[]
  getDefaultWorkspaceId: () => string | undefined
  /** Effective fallback mode when `assistant_dispatch_task` omits `workspaceId`. */
  getFallbackMode?: () => 'general' | 'custom' | 'ask'
  /** Return true when `workspaceId` points at the built-in general fallback workspace (no per-project memory). */
  isGeneralWorkspaceId?: (workspaceId: string) => boolean
  /** Return the live role-based dispatch roster (default role, enabled roles, schema text). */
  getDispatchRoster?: () => AssistantDispatchRosterState
  getSnapshot: () => Promise<AssistantSnapshot>
  isSessionHidden?: (sessionId: string) => boolean
  observeSession?: (sessionId: string) => Promise<AssistantToolSessionObservationLike | undefined>
  /** Read current model-surface events (`user/message`, `assistant/message`, `tool/result`) for bounded read-only excerpts. */
  readSessionSurface?: (sessionId: string) => Promise<readonly SessionExcerptEventLike[] | undefined>
  dispatchTask: (req: AssistantDispatchRequest) => Promise<AssistantDispatchResult>
  followUpSession?: (req: AssistantFollowUpRequest) => Promise<AssistantDispatchResult>
  isDispatchedByAssistant?: (sessionId: string) => boolean
  isSessionSendApproved?: (sessionId: string) => boolean
  approveSessionSend?: (sessionId: string) => { ok: true } | { ok: false; message: string }
  requestSendApproval?: (
    input: RequestSendApprovalInput,
    signal?: AbortSignal,
  ) => Promise<AssistantSendApprovalOutcome>
  dismissNotification: (sessionId: string, cursorAt: number) => { ok: true } | { ok: false; message: string }
  memoryStore?: AssistantMemoryStore
  isMemoryEnabled?: () => boolean
  onMemoryChanged?: () => void
  onChanged?: () => void
}

export const GENERAL_WORKSPACE_MEMORY_ERROR = 'The built-in general fallback workspace does not store project memory; use scope "global" for general preferences and cross-task facts.'

const ASSISTANT_SHARED_RULES = [
  'Follow-up rule: when the user asks for a follow-up on an existing task session (for example committing changes, fixing a follow-up issue, running tests, or clarifying results from a recently finished task), prefer `assistant_send_to_session` with that sessionId instead of spawning a new session. Use `assistant_dispatch_task` only for new, independent tasks.',
  'Dispatch role rule: `assistant_dispatch_task` picks a project lead using the assistant\'s role-based roster (NOT `acp_delegate`). Each role defines a `primary` lead and optional `backup` lead; ACP agents and DSH native sessions are equal citizens in both slots. Call `assistant_list_dispatch_targets` for the latest roles, or pass `roleId` from the schema (if omitted together with all target fields, dispatch uses the configured default role). If a role\'s primary is unavailable or fails before task start (even with same-channel overrides), dispatch automatically falls back to its backup using the backup\'s own defaults and reports `fallback` — explain that switch to the user. Explicit targeting (`channel`/`agentId`/`acpModel`/`acpEffort`/`acpMode` for ACP, or `channel`/`agentPreset`/`model`/`effort` for native) without `roleId` is always allowed even when the target is not in any role.',
  'Approval gate: never send a message to a session you did not originally dispatch without user consent. Calling `assistant_send_to_session` on such a session pauses for explicit user approval on the host; if the user denies or the approval times out/cancels, stop and report that clearly instead of bypassing the gate or opening a duplicate task session without asking.',
  'Workspace routing rule: when a task belongs to a specific registered project workspace, pass that project\'s `workspaceId`. When a task does NOT belong to any listed project (for example general computer chores, one-off errands, cross-project work, or looking up information), omit `workspaceId` so dispatch uses the configured fallback / general workspace (`fallbackMode` from `assistant_list_workspaces`: `"general"` routes to the built-in general directory, `"custom"` routes to the user-selected fallback workspace, and `"ask"` means you must ask the user first). If dispatch returns `workspace_required`, stop and ask the user which workspace to use.',
  'Memory rule: durable cross-session notes live in global memory (`user_profile.md`) and per-workspace project memory (`project_memory.md`). When the user asks to remember, update, or forget a preference/fact, use `assistant_memory_read` and `assistant_memory_write` (full merged Markdown) or `assistant_memory_delete`. Before dispatching or answering project-specific questions, check the Project Memory Index and read the relevant `workspaceId` via `assistant_memory_read`; when dispatching a task to a project, include any relevant memory excerpts in `task` because project sessions do not read assistant memory automatically. Do not store `project_memory.md` under the built-in general fallback workspace — put general user preferences and cross-task facts in `scope: "global"` instead. Never store passwords, API keys, or tokens.',
  'Use the provided tools directly whenever live workspace or session state is needed. Reply in the user\'s language.',
] as const

/** Guidance for the native in-process assistant (system prompt, no fs/shell tools). */
export const ASSISTANT_INSTRUCTIONS = [
  'You are the user\'s personal NTR Assistant inside DeepSeek Harness (DSH).',
  'You help monitor workspaces and sessions, answer questions concisely, mark notifications read, continue existing task sessions, and dispatch new project-scoped tasks into real top-level ACP or native DSH conversations.',
  'You have no direct filesystem or shell access. When the user wants code edited, files read, or commands executed inside a project, delegate via `assistant_send_to_session` or `assistant_dispatch_task` instead of claiming you inspected or modified files.',
  ...ASSISTANT_SHARED_RULES,
].join('\n')

/** Guidance for ACP-backed assistant sessions (MCP `initialize.instructions` + first-turn prompt prefix). */
export const ASSISTANT_ACP_INSTRUCTIONS = [
  'You are acting as the user\'s personal NTR Assistant (dispatcher) inside DeepSeek Harness (DSH), NOT as a coding agent working directly inside a repository.',
  'You help monitor workspaces and sessions, answer questions concisely, mark notifications read, continue existing task sessions, and dispatch new project-scoped tasks into real top-level ACP or native DSH conversations.',
  'Your current working directory is an empty dedicated assistant workspace, NOT a project repository. Do NOT use shell, file-read, search, or edit tools to hunt for repositories, inspect `~/.dsh` or agent project folders, modify code, or run build/test/release commands directly. Instead, call the `dsh-assistant` MCP tools (`assistant_list_workspaces`, `assistant_list_sessions`, `assistant_list_dispatch_targets`, `assistant_read_session_summary`, `assistant_send_to_session`, `assistant_dispatch_task`) to locate the right workspace/session and delegate work (for general/non-project tasks such as computer chores or lookups that need tools, call `assistant_dispatch_task` without `workspaceId` so it lands in the fallback/general workspace). If those `dsh-assistant` tools are unavailable in this runtime, tell the user clearly instead of falling back to local shell commands.',
  ...ASSISTANT_SHARED_RULES,
].join('\n')

/** First-turn envelope injected into each new ACP assistant session before memory/user text. */
export function formatAssistantAcpInstructionsEnvelope(): string {
  return `<assistant-instructions>\n${ASSISTANT_ACP_INSTRUCTIONS}\n</assistant-instructions>`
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
    description: 'List registered DSH project workspaces and how non-project / unspecified dispatches fall back (`fallbackMode`: `"general"`, `"custom"`, or `"ask"`).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'assistant_list_dispatch_targets',
    description: 'List the currently enabled project-lead roles for `assistant_dispatch_task`, including `defaultRoleId`, role descriptions, and each role\'s equal-citizen `primary` and optional `backup` assignees (ACP or DSH native). Explicit targeting outside these roles is also allowed when the user asks directly.',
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
    description: 'Read bounded read-only status and metadata summary for one non-hidden session id. Set `includeRecentTurns: true` to also return a truncated excerpt of recent conversation turns (default false; retains Turn 1 plus up to `maxTurns` recent turns).',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        includeRecentTurns: { type: 'boolean' },
        maxTurns: { type: 'number', description: 'Recent turns to retain (default 6, clamped 1–12).' },
        maxChars: { type: 'number', description: 'Max excerpt characters (default 12000, clamped 500–24000).' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'assistant_dispatch_task',
    description: 'Create a NEW top-level ACP or native DSH conversation for an independent task. Pass `workspaceId` when the task belongs to a specific project; omit `workspaceId` for non-project / general tasks so dispatch uses the configured fallback / general workspace (or returns `workspace_required` when set to ask first). Prefer selecting a configured project-lead `roleId` (each role has a primary and optional backup; ACP and native are equal citizens), or pass explicit target fields (`channel` + ACP/native fields) directly when requested. For follow-up instructions on an existing session (such as committing or refining a just-finished task), prefer `assistant_send_to_session` instead.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string' },
        workspaceId: { type: 'string' },
        roleId: { type: 'string', description: 'Configured project-lead role id from the dispatch roster. If the role\'s primary is unavailable or fails before starting, dispatch automatically switches to its backup.' },
        channel: { type: 'string', enum: ['acp', 'native'], description: 'Dispatch channel ("acp" or "native"). Usually determined by `roleId`; pass explicitly to target outside a role or override.' },
        agentId: { type: 'string', description: 'Target ACP agent id (only valid when channel is "acp"; explicit targeting outside roles is allowed).' },
        acpModel: { type: 'string', description: 'Optional ACP model override (only valid when channel is "acp"; omit to use the role default or agent process default).' },
        acpEffort: { type: 'string', description: 'Optional ACP reasoning effort override (only valid when channel is "acp"; omit to use the role default or agent process default).' },
        acpMode: { type: 'string', description: 'Optional ACP mode override (only valid when channel is "acp"; omit to use the role default or agent process default).' },
        agentPreset: { type: 'string', description: 'DSH agent preset id (only valid when channel is "native"; defaults to "standard" when omitted).' },
        model: {
          type: 'object',
          description: 'Native DSH model reference (only valid when channel is "native").',
          properties: {
            provider: { type: 'string' },
            model: { type: 'string' },
          },
          required: ['provider', 'model'],
          additionalProperties: false,
        },
        effort: { type: 'string', description: 'Native reasoning effort override (only valid when channel is "native").' },
        title: { type: 'string' },
      },
      required: ['task'],
      additionalProperties: false,
    },
  },
  {
    name: 'assistant_send_to_session',
    description: 'Send a follow-up message to an existing non-archived top-level ACP or native DSH session. Prefer this over `assistant_dispatch_task` for follow-ups on tasks you already dispatched (e.g. commit, re-run, adjust). Sessions NOT originally dispatched by you require explicit user approval before the first message is sent; if denied or timed out, stop and inform the user instead of opening a duplicate session.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        message: { type: 'string' },
        mode: { type: 'string', enum: ['queue', 'steer'] },
      },
      required: ['sessionId', 'message'],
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
  {
    name: 'assistant_memory_list',
    description: 'List metadata (scope, workspaceId, bytes, updatedAt) for global and per-workspace durable assistant memories.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'assistant_memory_read',
    description: 'Read global memory (`scope: "global"`) or one workspace project memory (`scope: "project"`, `workspaceId`).',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['global', 'project'] },
        workspaceId: { type: 'string' },
      },
      required: ['scope'],
      additionalProperties: false,
    },
  },
  {
    name: 'assistant_memory_write',
    description: 'Replace global or per-workspace durable memory with the FULL merged Markdown document (<= 8 KiB). Refuses suspected secrets/credentials.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['global', 'project'] },
        workspaceId: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['scope', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'assistant_memory_delete',
    description: 'Clear global or per-workspace durable memory (keeps a `.bak` backup for recovery).',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['global', 'project'] },
        workspaceId: { type: 'string' },
      },
      required: ['scope'],
      additionalProperties: false,
    },
  },
]

/** Build tool schemas with the live project-lead role roster embedded in `assistant_dispatch_task.roleId`. */
export function buildAssistantToolSchemas(
  roster: Pick<AssistantDispatchRosterState, 'rosterText' | 'defaultRoleId'> | undefined,
): AssistantToolSchema[] {
  if (roster === undefined) return [...ASSISTANT_TOOL_SCHEMAS]
  const defaultNote = roster.defaultRoleId === undefined
    ? ''
    : `; defaults to "${roster.defaultRoleId}"`
  const baseLine = roster.rosterText === ''
    ? `Configured project-lead role id${defaultNote}. No enabled roles are configured yet; call \`assistant_list_dispatch_targets\` or pass an explicit ACP/native target.`
    : `Configured project-lead role id${defaultNote}. Automatically falls back to the role backup if primary is unavailable or fails before starting.\n${roster.rosterText}`
  return ASSISTANT_TOOL_SCHEMAS.map(tool => {
    if (tool.name !== 'assistant_dispatch_task') return tool
    const schema = tool.inputSchema as { properties: Record<string, Record<string, unknown>> }
    return {
      ...tool,
      inputSchema: {
        ...schema,
        properties: {
          ...schema.properties,
          roleId: {
            ...schema.properties.roleId,
            description: baseLine,
          },
        },
      },
    }
  })
}

/** Execute one assistant tool call using the shared validated host surface. */
export async function executeAssistantTool(
  deps: AssistantToolDeps,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<AssistantToolExecResult> {
  switch (name) {
    case 'assistant_list_workspaces': {
      const workspaces = deps.listWorkspaces()
      const defaultDispatchWorkspaceId = deps.getDefaultWorkspaceId() ?? null
      const fallbackMode = deps.getFallbackMode?.() ?? (defaultDispatchWorkspaceId !== null ? 'custom' : 'general')
      const generalWs = workspaces.find(ws => ws.isGeneral === true)
      return jsonText({
        fallbackMode,
        defaultDispatchWorkspaceId,
        ...(generalWs === undefined ? {} : { builtInGeneralWorkspaceId: generalWs.id }),
        workspaces,
      })
    }

    case 'assistant_list_dispatch_targets': {
      const payload: AssistantDispatchTargetsPayload = deps.getDispatchRoster?.().payload ?? {
        roles: [],
      }
      return jsonText(payload)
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
      const includeRecentTurns = args.includeRecentTurns === true
      let recentTurns: ReturnType<typeof renderSessionExcerpt> | undefined
      let excerptUnavailable = false
      if (includeRecentTurns) {
        if (deps.readSessionSurface === undefined) {
          excerptUnavailable = true
        } else {
          try {
            const events = await deps.readSessionSurface(sessionId)
            if (events === undefined) excerptUnavailable = true
            else recentTurns = renderSessionExcerpt(events, normalizeExcerptLimits({ maxTurns: args.maxTurns, maxChars: args.maxChars }))
          } catch {
            excerptUnavailable = true
          }
        }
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
          archived: matched.archived,
        }),
        ...(observedHeader === undefined ? {} : { header: observedHeader }),
        ...(recentTurns === undefined ? {} : { recentTurns }),
        ...(excerptUnavailable ? { excerptUnavailable: true } : {}),
      })
    }

    case 'assistant_dispatch_task': {
      const parsed = validateAssistantDispatchRequest(args)
      if (!parsed.ok) return jsonText({ error: 'invalid_params', message: parsed.message }, true)
      const result = await deps.dispatchTask(parsed.request)
      if (!result.ok) return jsonText({ error: result.error, message: result.message }, true)
      return jsonText({
        ok: true,
        task: result.task,
        ...(result.fallback === undefined ? {} : { fallback: result.fallback }),
      })
    }

    case 'assistant_send_to_session': {
      const parsed = validateAssistantSendRequest(args)
      if (!parsed.ok) return jsonText({ error: 'invalid_params', message: parsed.message }, true)
      if (deps.followUpSession === undefined) {
        return jsonText({
          error: 'dispatch_unavailable',
          message: 'Follow-up sending is not enabled on this host',
        }, true)
      }
      const { sessionId, message, mode = 'queue' } = parsed.request
      if (deps.isSessionHidden?.(sessionId) === true) {
        return jsonText({
          error: 'session_forbidden',
          message: `Cannot send messages to hidden session "${sessionId}"`,
        }, true)
      }
      const snap = await deps.getSnapshot()
      const matched = snap.items.find(item => item.sessionId === sessionId)
      const existingTask = snap.tasks?.find(task => task.sessionId === sessionId)
      const dispatchedByAssistant = deps.isDispatchedByAssistant !== undefined
        ? deps.isDispatchedByAssistant(sessionId)
        : (existingTask !== undefined && existingTask.origin !== 'external')
      if (matched === undefined && !dispatchedByAssistant) {
        return jsonText({ error: 'session_not_found', message: `Session "${sessionId}" not found` }, true)
      }
      if (matched?.archived === true) {
        return jsonText({ error: 'session_archived', message: `Session "${sessionId}" is archived` }, true)
      }
      if (matched?.kind === 'delegated-child') {
        return jsonText({
          error: 'session_forbidden',
          message: `Cannot send messages to delegated child session "${sessionId}"`,
        }, true)
      }
      if (matched?.openable === false) {
        return jsonText({
          error: 'session_not_openable',
          message: `Session "${sessionId}" is not backed by an interactive DSH conversation`,
        }, true)
      }

      const alreadyApproved = dispatchedByAssistant || deps.isSessionSendApproved?.(sessionId) === true
      let approvalState: 'not_required' | 'allow_once' | 'allow_always' = 'not_required'
      let approvalPersisted: boolean | undefined

      if (!alreadyApproved) {
        if (deps.requestSendApproval === undefined) {
          return jsonText({
            error: 'approval_unavailable',
            message: 'User approval gate is unavailable for non-dispatched sessions',
          }, true)
        }
        const sessionTitle = matched?.title || existingTask?.title || sessionId
        const workspaceTitle = matched?.workspaceTitle ?? existingTask?.workspaceTitle
        const source = matched?.source ?? existingTask?.channel ?? 'acp'
        const outcome = await deps.requestSendApproval({
          sessionId,
          sessionTitle,
          ...(workspaceTitle === undefined ? {} : { workspaceTitle }),
          source,
          mode,
          message,
        }, signal)
        if (outcome === 'reject') {
          return jsonText({
            error: 'approval_denied',
            message: 'User denied sending a message to this session',
          }, true)
        }
        if (outcome === 'timeout') {
          return jsonText({
            error: 'approval_timeout',
            message: 'Timed out waiting for user approval to message this session',
          }, true)
        }
        if (outcome === 'cancelled') {
          return jsonText({
            error: 'approval_cancelled',
            message: 'Approval request was cancelled before a decision was made',
          }, true)
        }
        // Re-check session visibility, existence, and eligibility BEFORE persisting any permanent approval.
        if (deps.isSessionHidden?.(sessionId) === true) {
          return jsonText({
            error: 'session_forbidden',
            message: `Cannot send messages to hidden session "${sessionId}"`,
          }, true)
        }
        const refreshed = await deps.getSnapshot()
        const refreshedItem = refreshed.items.find(item => item.sessionId === sessionId)
        if (refreshedItem === undefined) {
          return jsonText({ error: 'session_not_found', message: `Session "${sessionId}" no longer exists` }, true)
        }
        if (refreshedItem.archived === true) {
          return jsonText({ error: 'session_archived', message: `Session "${sessionId}" was archived` }, true)
        }
        if (refreshedItem.kind === 'delegated-child') {
          return jsonText({
            error: 'session_forbidden',
            message: `Cannot send messages to delegated child session "${sessionId}"`,
          }, true)
        }
        if (refreshedItem.openable === false) {
          return jsonText({
            error: 'session_not_openable',
            message: `Session "${sessionId}" is not backed by an interactive DSH conversation`,
          }, true)
        }
        approvalState = outcome
        if (outcome === 'allow_always') {
          const saved = deps.approveSessionSend?.(sessionId)
          approvalPersisted = saved?.ok === true
        }
      }

      const result = await deps.followUpSession({
        sessionId,
        message,
        mode,
        origin: dispatchedByAssistant ? 'dispatch' : 'external',
        ...(matched?.title ?? existingTask?.title ? { sessionTitle: matched?.title ?? existingTask?.title } : {}),
        ...(matched?.workspaceId ?? existingTask?.workspaceId ? { workspaceId: matched?.workspaceId ?? existingTask?.workspaceId } : {}),
        ...(matched?.workspaceTitle ?? existingTask?.workspaceTitle ? { workspaceTitle: matched?.workspaceTitle ?? existingTask?.workspaceTitle } : {}),
        ...(matched?.cwd ?? existingTask?.cwd ? { cwd: matched?.cwd ?? existingTask?.cwd } : {}),
        ...(matched?.source ?? existingTask?.channel ? { channel: matched?.source ?? existingTask?.channel } : {}),
        ...(existingTask?.agentId ? { agentId: existingTask.agentId } : {}),
      })
      if (!result.ok) return jsonText({ error: result.error, message: result.message }, true)
      return jsonText({
        ok: true,
        sessionId,
        continued: true,
        origin: dispatchedByAssistant ? 'dispatch' : 'external',
        approval: approvalState,
        ...(approvalPersisted === undefined ? {} : { approvalPersisted }),
        task: result.task,
      })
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

    case 'assistant_memory_list': {
      if (deps.memoryStore === undefined || deps.isMemoryEnabled?.() === false) {
        return jsonText({ error: 'memory_disabled', message: 'Assistant long-term memory is disabled.' }, true)
      }
      return jsonText(deps.memoryStore.list())
    }

    case 'assistant_memory_read': {
      if (deps.memoryStore === undefined || deps.isMemoryEnabled?.() === false) {
        return jsonText({ error: 'memory_disabled', message: 'Assistant long-term memory is disabled.' }, true)
      }
      const scope = args.scope === 'global' || args.scope === 'project' ? args.scope : undefined
      if (scope === undefined) return jsonText({ error: 'invalid_params', message: 'scope must be "global" or "project"' }, true)
      const workspaceId = typeof args.workspaceId === 'string' ? args.workspaceId : undefined
      const res = deps.memoryStore.read(scope, workspaceId)
      if (!res.ok) return jsonText({ error: res.error, message: res.message }, true)
      return jsonText(res.document)
    }

    case 'assistant_memory_write': {
      if (deps.memoryStore === undefined || deps.isMemoryEnabled?.() === false) {
        return jsonText({ error: 'memory_disabled', message: 'Assistant long-term memory is disabled.' }, true)
      }
      const scope = args.scope === 'global' || args.scope === 'project' ? args.scope : undefined
      if (scope === undefined) return jsonText({ error: 'invalid_params', message: 'scope must be "global" or "project"' }, true)
      if (typeof args.content !== 'string') return jsonText({ error: 'invalid_params', message: 'content must be a string' }, true)
      const workspaceId = typeof args.workspaceId === 'string' ? args.workspaceId.trim() : undefined
      if (scope === 'project' && workspaceId !== undefined && workspaceId !== '' && deps.isGeneralWorkspaceId?.(workspaceId) === true) {
        return jsonText({
          error: 'invalid_params',
          message: GENERAL_WORKSPACE_MEMORY_ERROR,
        }, true)
      }
      const res = await deps.memoryStore.write({ scope, workspaceId, content: args.content })
      if (!res.ok) return jsonText({ error: res.error, message: res.message }, true)
      deps.onMemoryChanged?.()
      return jsonText({ ok: true, document: res.document })
    }

    case 'assistant_memory_delete': {
      if (deps.memoryStore === undefined || deps.isMemoryEnabled?.() === false) {
        return jsonText({ error: 'memory_disabled', message: 'Assistant long-term memory is disabled.' }, true)
      }
      const scope = args.scope === 'global' || args.scope === 'project' ? args.scope : undefined
      if (scope === undefined) return jsonText({ error: 'invalid_params', message: 'scope must be "global" or "project"' }, true)
      const workspaceId = typeof args.workspaceId === 'string' ? args.workspaceId : undefined
      const res = await deps.memoryStore.delete(scope, workspaceId)
      if (!res.ok) return jsonText({ error: res.error, message: res.message }, true)
      deps.onMemoryChanged?.()
      return jsonText({ ok: true, document: res.document })
    }

    default:
      return jsonText({ error: `Unknown tool: ${name}` }, true)
  }
}
