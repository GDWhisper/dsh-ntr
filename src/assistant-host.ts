/**
 * Host wiring for the personal assistant (`AssistantService` +
 * `AssistantAggregator` + `AssistantRpcSurface` + coalesced SSE refresh).
 *
 * Lives beside `src/index.ts` so the host entry stays within its size cap
 * while keeping every optional DSH service lookup structural and fail-open.
 */
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { BridgeManager } from './bridge.ts'
import { localChildRegistry } from './bridge.ts'
import { AssistantMediaStore, registerAssistantMediaRoute } from './bridge/assistant-media-store.ts'
import {
  AssistantAggregator,
  workspaceMainDirectory,
  type AggregatedAcpAskInput,
  type AggregatedAcpSessionInput,
  type NativeSessionHeaderLike,
  type NativeSessionQueryLike,
  type NativeWorkspaceRegistryLike,
} from './bridge/assistant-aggregator.ts'
import { AssistantService, type AssistantAcpPort } from './bridge/assistant-service.ts'
import {
  AssistantBindingStore,
  AssistantStateStore,
  assistantGeneralWorkspaceDir,
  assistantWorkspaceDir,
  isSameDirectoryPath,
} from './bridge/assistant-store.ts'
import { AssistantAcpHistoryStore } from './bridge/assistant-acp-history-store.ts'
import { AssistantMemoryStore } from './bridge/assistant-memory-store.ts'
import { AssistantMemoryExtractor } from './bridge/assistant-memory-extractor.ts'
import { runAcpExtractionText, runNativeExtractionText } from './bridge/assistant-memory-runners.ts'
import { resolveAssistantMemorySettings } from './protocol/assistant-memory.ts'
import { AssistantNativeHistoryStore } from './bridge/assistant-native-store.ts'
import {
  AssistantNativeRunner,
  type AssistantAttachmentsStoreLike,
  type AssistantLlmLike,
} from './bridge/assistant-native.ts'
import { AssistantNativePort } from './bridge/assistant-native-port.ts'
import { createAssistantMcpRuntime, type AssistantMcpSessionObservationLike } from './bridge/assistant-mcp.ts'
import {
  GENERAL_WORKSPACE_MEMORY_ERROR,
  buildAssistantToolSchemas,
  executeAssistantTool,
  type AssistantToolDeps,
} from './bridge/assistant-tools.ts'
import { buildAssistantDispatchRoster } from './impl/assistant-dispatch.ts'
import { AssistantSendApprovalLedger } from './bridge/assistant-send-approval.ts'
import { AssistantTaskTracker, type HostSessionControllerLike } from './bridge/assistant-tasks.ts'
import {
  AssistantActivityRecorder,
  createAssistantMemoryActivityBridge,
  type AssistantMemoryMetaLike,
} from './bridge/assistant-activity.ts'
import { createAssistantTaskActions } from './bridge/assistant-task-actions.ts'
import type { EventHub } from './impl.ts'
import type { AssistantRpcSurface } from './impl/assistant-rpc.ts'
import { DOUBAO_CAPABILITY_COPY, isDoubaoCommand } from './protocol.ts'
import type { SessionView } from './protocol.ts'
import {
  ASSISTANT_GENERAL_WORKSPACE_TITLE,
  resolveAssistantChannel,
  type AssistantSnapshot,
  type AssistantWorkspaceOption,
} from './protocol/assistant.ts'

const BROADCAST_COALESCE_MS = 120
const STREAM_BROADCAST_COALESCE_MS = 250
// Assistant tool answers wait briefly for the background cold-title pump so
// session titles are real when the load is nearly done, without stalling the
// tool for the whole corpus.
const TOOL_TITLE_WAIT_MS = 2_000

interface SessionsListLike {
  list?: () => readonly { id: string; header?: NativeSessionHeaderLike }[]
}

interface HostEventsLike {
  on?(name: string, listener: (...args: unknown[]) => unknown): (() => void) | void
}

export interface AssistantHostInput {
  ctx: Context
  hub: EventHub
  manager: BridgeManager
  readWorkspaceRegistry?: () => NativeWorkspaceRegistryLike | undefined
  isHiddenByOthers: (sessionId: string) => boolean
  coalesceMs?: number
}

export interface AssistantHostHandle {
  hidesSession(sessionId: string): boolean
  inspectByAcpSessionId(agentId: string, acpSessionId: string): 'owned' | 'none' | 'unverified'
  invalidateByAcpSessionId(agentId: string, acpSessionId: string): boolean
  invalidateAgent(agentId: string): boolean
  onDomainChanged(): void
  readonly rpcSurface: AssistantRpcSurface
  dispose(): void
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : undefined
}

function sessionIdOfAgentEvent(payload: unknown): string | undefined {
  const agent = asRecord(asRecord(payload)?.agent)
  const session = asRecord(agent?.session)
  return typeof session?.id === 'string' && session.id !== '' ? session.id : undefined
}

function mapAcpSessionView(view: SessionView): AggregatedAcpSessionInput {
  const dshId = view.dshSessionId
  const child = dshId === undefined ? undefined : localChildRegistry().get(dshId)
  const delegatedChild = child !== undefined
  const errorDetail = view.quotaRefusal?.message ?? view.authRefusal?.message ?? view.releaseReason
  return {
    sessionId: view.sessionId,
    ...(dshId === undefined ? {} : { dshSessionId: dshId }),
    ...(view.hidden === true ? { hidden: true as const } : {}),
    ...(delegatedChild ? { delegatedChild: true } : {}),
    ...(child?.parentSessionId === undefined ? {} : { parentSessionId: child.parentSessionId }),
    cwd: view.cwd,
    ...(view.title === undefined ? {} : { title: view.title }),
    running: view.running,
    closed: view.closed,
    ...(view.released === undefined ? {} : { released: view.released }),
    ...(view.releasedAt === undefined ? {} : { updatedAt: view.releasedAt }),
    ...(errorDetail === undefined ? {} : { errorDetail }),
  }
}

function mapTurnEndStatus(stopReason: string | undefined, error: string | undefined): 'finished' | 'failed' | 'aborted' {
  if (error !== undefined && error !== '') return 'failed'
  if (stopReason === 'cancelled') return 'aborted'
  if (stopReason === 'refusal') return 'failed'
  return 'finished'
}

function mapNativeTurnEndStatus(kind: string | undefined): 'finished' | 'failed' | 'aborted' {
  if (kind === 'aborted' || kind === 'cancelled' || kind === 'interrupted') return 'aborted'
  if (kind === 'error' || kind === 'blocked') return 'failed'
  return 'finished'
}

export function createAssistantHost(input: AssistantHostInput): AssistantHostHandle {
  const { ctx, hub, manager, isHiddenByOthers } = input
  const readWorkspaceRegistry = input.readWorkspaceRegistry ?? ((): NativeWorkspaceRegistryLike | undefined => {
    for (const key of ['workspaceRegistry', 'workspace'] as const) {
      const candidate = ctx.get(key) as NativeWorkspaceRegistryLike | undefined
      if (candidate === undefined) continue
      try {
        if (Array.isArray(candidate.archivedSessionIds) || typeof candidate.list === 'function') {
          return candidate
        }
      } catch { /* registry not started yet; try fallback */ }
    }
    return undefined
  })
  const coalesceMs = input.coalesceMs ?? BROADCAST_COALESCE_MS
  const streamCoalesceMs = input.coalesceMs ?? STREAM_BROADCAST_COALESCE_MS
  const bindingStore = new AssistantBindingStore()
  const stateStore = new AssistantStateStore()
  const activityRecorder = new AssistantActivityRecorder({ stateStore })
  const nativeHistoryStore = new AssistantNativeHistoryStore()
  const acpHistoryStore = new AssistantAcpHistoryStore()
  const memoryStore = new AssistantMemoryStore()
  const loadMemoryMeta = (): AssistantMemoryMetaLike | undefined => {
    try {
      return memoryStore.loadMeta()
    } catch {
      return undefined
    }
  }
  const memoryActivity = createAssistantMemoryActivityBridge({
    activityRecorder,
    loadMeta: loadMemoryMeta,
    workspaceTitleOf: workspaceId => readWorkspaces().find(ws => ws.id === workspaceId)?.title,
    workspaceTitles: () => new Map(readWorkspaces().map(ws => [ws.id, ws.title])),
    isEnabled: () => resolveAssistantMemorySettings(stateStore.getSettings().memory).enabled,
  })
  const extractionHiddenIds = new Set<string>()

  let disposed = false
  let pendingBroadcast: ReturnType<typeof setTimeout> | undefined
  let pendingStreamBroadcast: ReturnType<typeof setTimeout> | undefined
  const acpToDsh = new Map<string, string>()

  const resolvePublicId = (acpSessionId: string, fallbackDshId?: string): string => {
    if (fallbackDshId !== undefined && fallbackDshId !== '') {
      acpToDsh.set(acpSessionId, fallbackDshId)
      return fallbackDshId
    }
    const views = manager.sessions() as SessionView[]
    const match = views.find(v => v.sessionId === acpSessionId)
    if (match?.dshSessionId !== undefined && match.dshSessionId !== '') {
      acpToDsh.set(acpSessionId, match.dshSessionId)
      return match.dshSessionId
    }
    return acpToDsh.get(acpSessionId) ?? acpSessionId
  }

  const scheduleBroadcast = (): void => {
    if (disposed || pendingBroadcast !== undefined) return
    pendingBroadcast = setTimeout(() => {
      pendingBroadcast = undefined
      if (disposed) return
      hub.broadcast({
        type: 'assistant/changed',
        binding: assistant.getBindingView(),
        generatedAt: Date.now(),
      })
    }, coalesceMs)
  }

  const scheduleStreamBroadcast = (): void => {
    if (disposed || pendingStreamBroadcast !== undefined) return
    pendingStreamBroadcast = setTimeout(() => {
      pendingStreamBroadcast = undefined
      if (disposed) return
      hub.broadcast({
        type: 'assistant/messages',
        messages: assistant.getMessages(),
        binding: assistant.getBindingView(),
      })
    }, streamCoalesceMs)
  }

  const flushStreamBroadcast = (): void => {
    if (disposed) return
    if (pendingStreamBroadcast !== undefined) {
      clearTimeout(pendingStreamBroadcast)
      pendingStreamBroadcast = undefined
    }
    hub.broadcast({
      type: 'assistant/messages',
      messages: assistant.getMessages(),
      binding: assistant.getBindingView(),
    })
  }

  const port: AssistantAcpPort = {
    defOf: agentId => manager.defOf(agentId),
    resolvedDefaultAgent: () => manager.defaultAgent() ?? manager.autoDefaultAgent().agentId,
    startSession: (agentId, cwd, opts) => manager.startSession(agentId, cwd, opts),
    ensureLive: (sessionId, restore) => manager.ensureSessionLive(sessionId, restore),
    acpSessionId: sessionId => manager.acpSessionIdOf(sessionId),
    sessionOptions: sessionId => manager.sessionOptions(sessionId),
    setConfigOption: (sessionId, configId, value) => manager.setConfigOption(sessionId, configId, value),
    prompt: (sessionId, prompt) => manager.prompt(sessionId, prompt),
    cancel: sessionId => manager.cancel(sessionId),
    closeSession: sessionId => manager.closeSession(sessionId),
  }

  const readDispatchRoster = () => buildAssistantDispatchRoster(stateStore.getSettings())

  const nativeRunner = new AssistantNativeRunner({
    getLlm: () => ctx.get('llm') as AssistantLlmLike | undefined,
    getAttachments: () => ctx.get('attachments') as AssistantAttachmentsStoreLike | undefined,
    getTools: () => buildAssistantToolSchemas(readDispatchRoster()).map(tool => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    })),
    executeTool: (name, args, signal) => executeAssistantTool(toolDeps, name, args, signal),
  })

  const readMemoryContext = (tag: 'assistant-memory' | 'memory-update') => {
    const memSettings = resolveAssistantMemorySettings(stateStore.getSettings().memory)
    if (!memSettings.enabled) return undefined
    const titles = new Map<string, string>()
    const excludedIds = new Set<string>()
    for (const ws of readWorkspaces()) {
      if (ws.isGeneral === true) excludedIds.add(ws.id)
      else titles.set(ws.id, ws.title)
    }
    const bundle = memoryStore.buildContextBundle(titles, tag, excludedIds.size > 0 ? excludedIds : undefined)
    return bundle.text === '' ? undefined : bundle
  }

  const acpMediaStore = new AssistantMediaStore(join(assistantWorkspaceDir(), '.thumbnails', 'acp'))
  const nativeMediaStore = new AssistantMediaStore(join(assistantWorkspaceDir(), '.thumbnails', 'native'))
  const unregisterMediaRoute = registerAssistantMediaRoute(ctx, [acpMediaStore, nativeMediaStore])

  const nativePort = new AssistantNativePort({
    runner: nativeRunner,
    historyStore: nativeHistoryStore,
    mediaStore: nativeMediaStore,
    getSettings: () => stateStore.getSettings(),
    getMemoryContext: readMemoryContext,
    getLlm: () => typeof ctx.get === 'function'
      ? ctx.get('llm') as AssistantLlmLike | undefined
      : undefined,
    onTurnComplete: () => { memoryExtractor.noteTurnCompleted() },
    onBindingChange: () => { scheduleBroadcast() },
    onMessagesChange: immediate => {
      if (immediate) flushStreamBroadcast()
      else scheduleStreamBroadcast()
    },
  })

  const assistant = new AssistantService({
    port,
    bindingStore,
    getSettings: () => stateStore.getSettings(),
    native: nativePort,
    acpHistoryStore,
    mediaStore: acpMediaStore,
    getMemoryContext: readMemoryContext,
    onTurnComplete: () => { memoryExtractor.noteTurnCompleted() },
    onBindingChange: () => { scheduleBroadcast() },
    onMessagesChange: immediate => {
      if (immediate) flushStreamBroadcast()
      else scheduleStreamBroadcast()
    },
  })
  if (resolveAssistantChannel(stateStore.getSettings()) === 'native') {
    nativePort.refreshContextWindow()
  }

  const memoryExtractor = new AssistantMemoryExtractor({
    memoryStore,
    getSettings: () => stateStore.getSettings(),
    getRecentMessages: () => assistant.getMessages(),
    listWorkspaces: () => readWorkspaces().filter(ws => ws.isGeneral !== true).map(ws => ({ id: ws.id, title: ws.title })),
    resolveDefaultAcpAgent: () => port.resolvedDefaultAgent(),
    runNativeText: req => runNativeExtractionText(
      () => ctx.get('llm') as AssistantLlmLike | undefined,
      req,
    ),
    runAcpText: req => runAcpExtractionText(
      {
        startSession: (agentId, cwd, opts) => manager.startSession(agentId, cwd, opts),
        setPermissionPolicy: (sessionId, policy) => manager.setPermissionPolicy(sessionId, policy),
        sessionOptions: sessionId => manager.sessionOptions(sessionId),
        setConfigOption: (sessionId, configId, value) => manager.setConfigOption(sessionId, configId, value),
        prompt: (sessionId, prompt) => manager.prompt(sessionId, prompt),
        cancel: sessionId => manager.cancel(sessionId),
        closeSession: sessionId => manager.closeSession(sessionId),
        subscribe: sink => hub.subscribe(sink),
      },
      assistantWorkspaceDir(),
      extractionHiddenIds,
      req,
    ),
    onMemoryChanged: () => { memoryActivity.recordLatest(); scheduleBroadcast() },
  })

  const aggregator = new AssistantAggregator({
    stateStore,
    getBindingView: () => assistant.getBindingView(),
    getAssistantSessionId: () => assistant.getAssistantSessionId(),
    isSessionHidden: sessionId => assistant.hidesSession(sessionId) || extractionHiddenIds.has(sessionId) || isHiddenByOthers(sessionId),
    listAcpSessions: () => (manager.sessions() as SessionView[]).map(mapAcpSessionView),
    listAcpPendingAsks: (): AggregatedAcpAskInput[] => {
      const asks: AggregatedAcpAskInput[] = []
      for (const perm of manager.pendingPermissionViews()) {
        if (assistant.hidesSession(perm.sessionId) || extractionHiddenIds.has(perm.sessionId)) continue
        asks.push({
          requestId: perm.requestId,
          sessionId: perm.sessionId,
          ...(perm.dshSessionId === undefined ? {} : { dshSessionId: perm.dshSessionId }),
          label: perm.reason ?? perm.toolName,
        })
      }
      for (const elicit of manager.pendingElicitationViews()) {
        if (assistant.hidesSession(elicit.sessionId) || extractionHiddenIds.has(elicit.sessionId)) continue
        asks.push({
          requestId: elicit.requestId,
          sessionId: elicit.sessionId,
          ...(elicit.dshSessionId === undefined ? {} : { dshSessionId: elicit.dshSessionId }),
          label: elicit.title ?? elicit.message,
        })
      }
      return asks
    },
    listLiveNativeSessions: () => {
      const sessions = (ctx.get('sessions') as SessionsListLike | undefined)
      if (typeof sessions?.list !== 'function') return []
      const out: { id: string; header: NativeSessionHeaderLike }[] = []
      for (const session of sessions.list()) {
        if (typeof session?.id !== 'string' || session.id === '') continue
        out.push({
          id: session.id,
          header: {
            id: session.id,
            ...(session.header?.createdAt === undefined ? {} : { createdAt: session.header.createdAt }),
            ...(session.header?.cwd === undefined ? {} : { cwd: session.header.cwd }),
            ...(session.header?.parentSession === undefined ? {} : { parentSession: session.header.parentSession }),
            ...(session.header?.origin === undefined ? {} : { origin: session.header.origin }),
          },
        })
      }
      return out
    },
    getSessionQuery: () => ctx.get('sessionQuery') as NativeSessionQueryLike | undefined,
    getWorkspaceRegistry: () => readWorkspaceRegistry(),
    getAssistantTasks: () => taskTracker.list(),
    // Background cold-title loads land after the snapshot returned; re-broadcast
    // so the panel picks up real session titles without polling.
    onTitlesLoaded: scheduleBroadcast,
  })

  const readWorkspaces = (): AssistantWorkspaceOption[] => {
    try {
      const registry = readWorkspaceRegistry()
      const generalDir = assistantGeneralWorkspaceDir()
      const options: AssistantWorkspaceOption[] = []
      for (const ws of registry?.list?.() ?? []) {
        try {
          const path = workspaceMainDirectory(registry, ws)
          if (path === undefined) continue
          const isGeneral = isSameDirectoryPath(path, generalDir)
          options.push({ id: ws.id, title: ws.title, path, ...(isGeneral ? { isGeneral: true as const } : {}) })
        } catch { /* one broken entry must not clear the workspace options */ }
      }
      return options
    } catch {
      return []
    }
  }

  const isGeneralWorkspaceId = (workspaceId: string): boolean => (
    readWorkspaces().some(ws => ws.id === workspaceId && ws.isGeneral === true)
  )

  const readFallbackMode = (): 'general' | 'custom' | 'ask' => {
    const settings = stateStore.getSettings()
    if (settings.defaultDispatchWorkspaceId !== undefined) return 'custom'
    if (settings.dispatchFallbackAskOnly === true) return 'ask'
    return 'general'
  }

  let pendingGeneralWorkspace: Promise<AssistantWorkspaceOption | undefined> | undefined

  const resolveFallbackWorkspace = async (): Promise<AssistantWorkspaceOption | undefined> => {
    const existing = readWorkspaces().find(ws => ws.isGeneral === true)
    if (existing !== undefined) return existing
    if (pendingGeneralWorkspace !== undefined) return pendingGeneralWorkspace
    const registry = readWorkspaceRegistry()
    if (typeof registry?.create !== 'function') return undefined
    const generalDir = resolve(assistantGeneralWorkspaceDir())
    const job = (async (): Promise<AssistantWorkspaceOption | undefined> => {
      mkdirSync(generalDir, { recursive: true })
      const created = await registry.create!(generalDir, ASSISTANT_GENERAL_WORKSPACE_TITLE)
      const path = workspaceMainDirectory(registry, created) ?? generalDir
      return {
        id: created.id,
        title: created.title,
        path,
        isGeneral: true,
      }
    })()
    pendingGeneralWorkspace = job
    try {
      return await job
    } finally {
      if (pendingGeneralWorkspace === job) pendingGeneralWorkspace = undefined
    }
  }

  const taskTracker = new AssistantTaskTracker({
    getSessionController: () => ctx.get('sessionController') as HostSessionControllerLike | undefined,
    listWorkspaces: readWorkspaces,
    getDefaultWorkspaceId: () => stateStore.getSettings().defaultDispatchWorkspaceId,
    isFallbackAskOnly: () => stateStore.getSettings().dispatchFallbackAskOnly === true,
    resolveFallbackWorkspace,
    getDefaultAgentId: () => manager.defaultAgent(),
    getDispatchSettings: () => stateStore.getSettings().dispatch,
    hasAgent: agentId => manager.defOf(agentId) !== undefined,
    bindChatAgent: (dshSessionId, agentId) => manager.bindChatAgent(dshSessionId, agentId),
    patchChatChoice: (dshSessionId, patch) => manager.patchChatChoice(dshSessionId, patch),
    selectNativeModel: async (dshSessionId, model, effort) => {
      const agents = ctx.get('agents') as {
        get?(id: string): { model?: { select?(selection: { provider: string; model: string; reasoningEffort?: string }): void } } | undefined
      } | undefined
      const liveAgent = typeof agents?.get === 'function' ? agents.get(dshSessionId) : undefined
      if (typeof liveAgent?.model?.select === 'function') {
        liveAgent.model.select({
          provider: model.provider,
          model: model.model,
          ...(effort === undefined ? {} : { reasoningEffort: effort }),
        })
        return
      }
      const controller = ctx.get('sessionController') as HostSessionControllerLike | undefined
      if (typeof controller?.selectModel === 'function') {
        await controller.selectModel({
          sessionId: dshSessionId,
          provider: model.provider,
          model: model.model,
          ...(effort === undefined ? {} : { reasoningEffort: effort }),
        })
        return
      }
      throw new Error('This host cannot select a specific native model for dispatched sessions')
    },
    archiveSession: async dshSessionId => {
      const registry = readWorkspaceRegistry() as { archiveSession?: (id: string) => Promise<void> } | undefined
      if (typeof registry?.archiveSession === 'function') {
        await registry.archiveSession(dshSessionId)
      }
    },
    onTaskSettled: task => {
      const outcomeLabel =
        task.status === 'finished'
          ? '已完成'
          : task.status === 'aborted'
            ? '已中止'
            : '执行失败'
      const detail = task.summary === undefined ? '' : `：${task.summary}`
      const noticeStatus = task.status === 'failed' ? 'error' : task.status === 'aborted' ? 'cancelled' : 'done'
      const noticeText = `项目任务「${task.title}」（${task.workspaceTitle}）${outcomeLabel}${detail}`
      assistant.noteTaskNotice(noticeText, noticeStatus)
      activityRecorder.taskNotice(task, noticeText)
      scheduleStreamBroadcast()
    },
    onTaskActivity: (kind, task) => { activityRecorder.task(kind, task) },
    onChanged: scheduleBroadcast,
  })

  const taskActions = createAssistantTaskActions({
    taskTracker,
    listSessions: () => manager.sessions() as SessionView[],
    cancelSession: sessionId => manager.cancel(sessionId),
    getAgentCancel: sessionId => {
      const agents = ctx.get('agents') as {
        get?(id: string): { cancel?(cause: { kind: string }): void } | undefined
      } | undefined
      const agent = typeof agents?.get === 'function' ? agents.get(sessionId) : undefined
      const cancel = agent?.cancel
      if (typeof cancel !== 'function') return undefined
      return cause => { cancel.call(agent, cause) }
    },
  })

  const unsubHub = hub.subscribe(event => {
    switch (event.type) {
      case 'session/update': {
        if (assistant.noteUpdate(event.sessionId, event.update)) scheduleStreamBroadcast()
        break
      }
      case 'turn/end': {
        if (assistant.hidesSession(event.sessionId)) {
          assistant.noteTurnEnd(event.sessionId, event.turnId, event.stopReason, event.error)
          scheduleBroadcast()
        } else {
          const publicId = resolvePublicId(event.sessionId)
          const status = mapTurnEndStatus(event.stopReason, event.error)
          aggregator.noteAcpTurnEnd(publicId, status, event.error)
          taskTracker.noteTurnEnd(publicId, status, event.error)
          scheduleBroadcast()
        }
        break
      }
      case 'session/released': {
        if (assistant.hidesSession(event.sessionId)) {
          // Only revoke when the active bound/live assistant session parks —
          // delayed teardown of a retired orphan must not kill a new session's token.
          if (event.sessionId === assistant.getAssistantSessionId()) {
            assistantMcp.revokeAll()
            sendApprovals.cancelAll()
          }
          assistant.noteReleased(event.sessionId)
        } else {
          const publicId = resolvePublicId(event.sessionId, event.session.dshSessionId)
          taskTracker.noteTurnEnd(publicId, 'aborted', event.reason || 'Session released')
        }
        scheduleBroadcast()
        break
      }
      case 'session/closed': {
        if (assistant.hidesSession(event.sessionId)) {
          if (event.sessionId === assistant.getAssistantSessionId()) {
            assistantMcp.revokeAll()
            sendApprovals.cancelAll()
          }
          assistant.noteClosed(event.sessionId)
        } else {
          const publicId = resolvePublicId(event.sessionId, event.dshSessionId)
          taskTracker.noteTurnEnd(publicId, 'aborted', `Session closed (${event.reason})`)
          acpToDsh.delete(event.sessionId)
        }
        scheduleBroadcast()
        break
      }
      case 'session/created':
      case 'session/meta': {
        resolvePublicId(event.sessionId, event.session.dshSessionId)
        scheduleBroadcast()
        break
      }
      case 'session/reset': {
        if (assistant.hidesSession(event.sessionId) && event.sessionId === assistant.getAssistantSessionId()) {
          flushStreamBroadcast()
        }
        break
      }
      case 'turn/start': {
        if (assistant.hidesSession(event.sessionId) && event.sessionId === assistant.getAssistantSessionId()) {
          flushStreamBroadcast()
        }
        scheduleBroadcast()
        break
      }
      case 'permission/request':
      case 'elicitation/request': {
        const publicId = event.dshSessionId ?? resolvePublicId(event.sessionId)
        const task = taskTracker.findBySessionId(publicId) ?? taskTracker.findBySessionId(event.sessionId)
        if (task !== undefined && task.status === 'running') {
          const detail = event.type === 'permission/request'
            ? (event.reason ?? event.toolName)
            : (event.title ?? event.message)
          activityRecorder.taskAttention(task, detail, `ask-${event.requestId}`)
        }
        scheduleBroadcast()
        break
      }
      case 'permission/resolved':
      case 'permission/expired':
      case 'elicitation/resolved':
      case 'agent/status': {
        scheduleBroadcast()
        break
      }
      default:
        break
    }
  })

  const hostDisposers: Array<() => void> = []
  const events = ctx as unknown as HostEventsLike
  const listen = (name: string, fn: (...args: unknown[]) => unknown): void => {
    if (typeof events.on !== 'function') return
    try {
      const off = events.on(name, fn)
      if (typeof off === 'function') hostDisposers.push(off)
    } catch { /* optional host event */ }
  }

  listen('agent/status', (...args: unknown[]) => {
    const payload = asRecord(args[0])
    const sid = sessionIdOfAgentEvent(payload)
    if (sid === undefined || isAcpOwnedDshSession(sid)) return
    if (payload?.status === 'running' || payload?.status === 'idle') {
      aggregator.noteNativeAgentStatus(sid, payload.status)
      scheduleBroadcast()
    }
  })

  listen('agent/disposed', (...args: unknown[]) => {
    const sid = sessionIdOfAgentEvent(args[0])
    if (sid !== undefined) {
      aggregator.noteNativeDisposed(sid)
      scheduleBroadcast()
    }
  })

  listen('session/disposed', (...args: unknown[]) => {
    const session = asRecord(args[0])
    if (typeof session?.id === 'string' && session.id !== '') {
      aggregator.noteNativeDisposed(session.id)
      scheduleBroadcast()
    }
  })

  const isAcpOwnedDshSession = (sid: string): boolean => {
    if (manager.lockedAgentFor(sid) !== undefined) return true
    return (manager.sessions() as SessionView[]).some(view => view.dshSessionId === sid)
  }

  listen('session/event', (...args: unknown[]) => {
    const session = asRecord(args[0])
    const event = asRecord(args[1])
    const sid = typeof session?.id === 'string' && session.id !== '' ? session.id : undefined
    if (sid === undefined || typeof event?.type !== 'string') return
    const data = asRecord(event.data)
    if (event.type === 'session/title') {
      if (typeof data?.title === 'string') {
        aggregator.noteNativeTitle(sid, data.title)
        scheduleBroadcast()
      }
      return
    }
    if (isAcpOwnedDshSession(sid)) return
    switch (event.type) {
      case 'turn/start':
        aggregator.noteNativeTurnStart(sid)
        scheduleBroadcast()
        break
      case 'turn/end': {
        const reason = asRecord(data?.reason)
        const kind = typeof reason?.kind === 'string' ? reason.kind : undefined
        const errObj = asRecord(reason?.error)
        const summary =
          typeof errObj?.message === 'string'
            ? errObj.message
            : typeof reason?.message === 'string'
              ? reason.message
              : undefined
        aggregator.noteNativeTurnEnd(sid, kind, summary)
        taskTracker.noteTurnEnd(sid, mapNativeTurnEndStatus(kind), summary)
        scheduleBroadcast()
        break
      }
      case 'approval/asked': {
        const id = typeof data?.id === 'string' ? data.id : undefined
        if (id !== undefined) {
          const toolName = typeof data?.toolName === 'string' ? data.toolName : undefined
          aggregator.noteNativeApprovalAsked(sid, id, toolName)
          const task = taskTracker.findBySessionId(sid)
          if (task !== undefined && task.status === 'running') {
            activityRecorder.taskAttention(task, toolName, `approval-${id}`)
          }
          scheduleBroadcast()
        }
        break
      }
      case 'approval/decided': {
        const id = typeof data?.id === 'string' ? data.id : undefined
        if (id !== undefined) {
          aggregator.noteNativeApprovalDecided(sid, id)
          scheduleBroadcast()
        }
        break
      }
      default:
        break
    }
  })

  const sendApprovals = new AssistantSendApprovalLedger({
    onChanged: scheduleBroadcast,
  })

  const buildSnapshot = async (opts?: { waitForTitlesMs?: number }): Promise<AssistantSnapshot> => {
    const snap = await aggregator.buildSnapshot(opts)
    const contextStatus = assistant.getContextStatus()
    activityRecorder.observeContextStatus(contextStatus)
    const assistantPermissions = manager.pendingPermissionViews().filter(view => assistant.hidesSession(view.sessionId))
    const assistantElicitations = manager.pendingElicitationViews().filter(view => assistant.hidesSession(view.sessionId))
    const assistantSendApprovals = sendApprovals.list()
    // Include asks, elicitations, and send approvals from the assistant so
    // the sidebar badge matches the inbox and never silently hides a stalled turn.
    const assistantAskCount =
      assistantPermissions.length + assistantElicitations.length + assistantSendApprovals.length
    const attention = snap.badge.attention + assistantAskCount
    const badge = assistantAskCount > 0
      ? {
          ...snap.badge,
          attention,
          tone: 'attention' as const,
          count: attention,
        }
      : snap.badge
    return {
      ...snap,
      badge,
      messages: assistant.getMessages(),
      assistantPermissions,
      assistantElicitations,
      ...(assistantSendApprovals.length === 0 ? {} : { assistantSendApprovals }),
      workspaces: readWorkspaces(),
      tasks: taskTracker.list(),
      contextStatus,
      activityEvents: stateStore.listActivityEvents(),
      pendingNoticeCount: assistant.getPendingNoticeCount(),
      memoryStatus: memoryActivity.status(),
    }
  }

  const toolDeps: AssistantToolDeps = {
    listWorkspaces: readWorkspaces,
    getDefaultWorkspaceId: () => stateStore.getSettings().defaultDispatchWorkspaceId,
    getFallbackMode: readFallbackMode,
    isGeneralWorkspaceId,
    getDispatchRoster: readDispatchRoster,
    getSnapshot: () => buildSnapshot({ waitForTitlesMs: TOOL_TITLE_WAIT_MS }),
    isSessionHidden: sessionId => assistant.hidesSession(sessionId) || extractionHiddenIds.has(sessionId) || isHiddenByOthers(sessionId),
    observeSession: async sessionId => {
      const query = ctx.get('sessionQuery') as { observeSession?: (id: string) => Promise<AssistantMcpSessionObservationLike> } | undefined
      if (typeof query?.observeSession !== 'function') return undefined
      return query.observeSession(sessionId)
    },
    readSessionSurface: async sessionId => {
      const query = ctx.get('sessionQuery') as {
        readSurface?: (id: string) => Promise<{ events?: readonly { type?: unknown; data?: unknown }[] } | undefined>
      } | undefined
      if (typeof query?.readSurface !== 'function') return undefined
      const surface = await query.readSurface(sessionId)
      return Array.isArray(surface?.events) ? surface.events : undefined
    },
    dispatchTask: req => taskTracker.dispatch(req),
    followUpSession: req => taskTracker.followUp(req),
    isDispatchedByAssistant: sessionId => taskTracker.isDispatchedByAssistant(sessionId),
    isSessionSendApproved: sessionId => stateStore.isSessionSendApproved(sessionId),
    approveSessionSend: sessionId => stateStore.approveSessionSend(sessionId),
    requestSendApproval: (input, signal) => sendApprovals.request(input, signal),
    dismissNotification: (sessionId, cursorAt) => stateStore.dismiss(sessionId, cursorAt),
    memoryStore,
    isMemoryEnabled: () => resolveAssistantMemorySettings(stateStore.getSettings().memory).enabled,
    onMemoryChanged: () => { memoryActivity.recordLatest(); scheduleBroadcast() },
    onChanged: scheduleBroadcast,
  }

  const assistantMcp = createAssistantMcpRuntime(toolDeps)

  const rpcSurface: AssistantRpcSurface = {
    snapshot: () => buildSnapshot(),
    updateSettings: patch => {
      // Doubao cannot receive the `dsh-assistant` MCP server its hidden session
      // requires, so it must never be picked as the assistant's dedicated agent.
      if (typeof patch.overrideAgentId === 'string') {
        const def = manager.defOf(patch.overrideAgentId)
        if (def !== undefined && isDoubaoCommand(def)) {
          return { ok: false, error: 'unsupported', message: DOUBAO_CAPABILITY_COPY.assistantOverride.en }
        }
      }
      const saved = stateStore.updateSettings(patch)
      if (saved.ok) assistant.syncSettings()
      return saved
    },
    prompt: (text, attachments, coldWakeAction) => assistant.sendPrompt(text, attachments, coldWakeAction),
    compact: async () => {
      if (resolveAssistantChannel(stateStore.getSettings()) !== 'native') {
        return { ok: false, error: 'unsupported_channel', message: 'Local compaction applies only to the native channel; send /compact to the ACP agent instead.' }
      }
      return nativePort.compactNow()
    },
    applyShadowSummary: () => {
      if (resolveAssistantChannel(stateStore.getSettings()) !== 'native') {
        return { ok: false, error: 'unsupported_channel', message: 'Shadow summaries apply only to the native channel.' }
      }
      return nativePort.applyShadowSummary()
    },
    cancel: () => {
      sendApprovals.cancelAll()
      return assistant.cancel()
    },
    reset: async () => {
      const res = await assistant.reset()
      if (res.ok) {
        memoryExtractor.noteConversationReset()
        sendApprovals.cancelAll()
        assistantMcp.revokeAll()
      }
      return res
    },
    dismiss: (sessionId, cursorAt) => stateStore.dismiss(sessionId, cursorAt),
    dismissMany: entries => stateStore.dismissMany(entries),
    dispatch: req => taskTracker.dispatch(req),
    followUpTask: req => taskActions.followUpTask(req),
    stopTask: sessionId => taskActions.stopTask(sessionId),
    decideSendApproval: (approvalId, decision) => sendApprovals.decide(approvalId, decision),
    memoryList: () => memoryStore.list(),
    memoryRead: (scope, workspaceId) => memoryStore.read(scope, workspaceId),
    memorySave: async req => {
      const workspaceId = req.workspaceId?.trim()
      if (req.scope === 'project' && workspaceId !== undefined && workspaceId !== '' && isGeneralWorkspaceId(workspaceId)) {
        return {
          ok: false,
          error: 'invalid_params',
          message: GENERAL_WORKSPACE_MEMORY_ERROR,
        }
      }
      const res = await memoryStore.write(req)
      if (res.ok) memoryActivity.record(req.scope, req.workspaceId)
      return res
    },
    memoryDelete: async (scope, workspaceId, expectedHash) => {
      const res = await memoryStore.delete(scope, workspaceId, expectedHash)
      if (res.ok) memoryActivity.record(scope, workspaceId)
      return res
    },
    memoryRestore: async (scope, workspaceId, expectedHash) => {
      const res = await memoryStore.restoreBackup(scope, workspaceId, expectedHash)
      if (res.ok) memoryActivity.record(scope, workspaceId)
      return res
    },
    onChanged: scheduleBroadcast,
  }

  return {
    hidesSession: sessionId => assistant.hidesSession(sessionId) || extractionHiddenIds.has(sessionId),
    inspectByAcpSessionId: (agentId, acpSessionId) => bindingStore.inspectByAcpSessionId(agentId, acpSessionId),
    invalidateByAcpSessionId: (agentId, acpSessionId) => assistant.invalidateByAcpSessionId(agentId, acpSessionId),
    invalidateAgent: agentId => assistant.invalidateAgent(agentId),
    onDomainChanged: scheduleBroadcast,
    rpcSurface,
    dispose: () => {
      disposed = true
      if (pendingBroadcast !== undefined) {
        clearTimeout(pendingBroadcast)
        pendingBroadcast = undefined
      }
      if (pendingStreamBroadcast !== undefined) {
        clearTimeout(pendingStreamBroadcast)
        pendingStreamBroadcast = undefined
      }
      unsubHub()
      unregisterMediaRoute()
      memoryExtractor.dispose()
      sendApprovals.dispose()
      nativePort.dispose()
      assistantMcp.dispose()
      taskTracker.dispose()
      aggregator.dispose()
      for (const off of hostDisposers) {
        try { off() } catch { /* ignore teardown failures */ }
      }
      hostDisposers.length = 0
    },
  }
}
