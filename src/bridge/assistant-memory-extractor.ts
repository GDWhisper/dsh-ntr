/**
 * Background throttled memory extractor for the personal assistant.
 *
 * Uses message-ID cursors (immune to the 120-message sliding window cap),
 * resets cleanly on channel switches or conversation reset (aborting in-flight
 * runs so stale outputs never clobber a fresh conversation), records
 * `expectedHash` for every workspace in scope, and retains pending turns on
 * transient failures so updates are retried rather than silently dropped.
 */
import { resolveAssistantChannel, type AssistantChatMessage, type AssistantSettings } from '../protocol/assistant.ts'
import {
  ASSISTANT_MEMORY_EXTRACT_MAX_INPUT_CHARS,
  resolveAssistantMemorySettings,
  type AssistantMemoryModelRef,
} from '../protocol/assistant-memory.ts'
import type { AssistantMemoryStore } from './assistant-memory-store.ts'

export interface MemoryExtractionRouteNative {
  kind: 'native'
  model: AssistantMemoryModelRef
  effort?: string
}

export interface MemoryExtractionRouteAcp {
  kind: 'acp'
  agentId: string
  model?: string
  effort?: string
}

export type MemoryExtractionRoute = MemoryExtractionRouteNative | MemoryExtractionRouteAcp

export interface MemoryExtractorDeps {
  memoryStore: AssistantMemoryStore
  getSettings: () => AssistantSettings
  getRecentMessages: () => readonly AssistantChatMessage[]
  listWorkspaces: () => ReadonlyArray<{ id: string; title: string }>
  resolveDefaultAcpAgent: () => string | undefined
  runNativeText: (input: {
    model: AssistantMemoryModelRef
    effort?: string
    system: string
    prompt: string
    signal: AbortSignal
  }) => Promise<string>
  runAcpText?: (input: {
    agentId: string
    model?: string
    effort?: string
    prompt: string
    signal: AbortSignal
  }) => Promise<string>
  onMemoryChanged?: () => void
  onWarning?: (message: string) => void
}

export interface ParsedMemoryExtraction {
  global?: string
  projects?: Record<string, string>
}

const EXTRACTION_SYSTEM_PROMPT = [
  'You maintain durable, concise Markdown memory files for a personal coding assistant.',
  'Analyze the new conversation turns and the current memory files, then return ONLY a single JSON object matching:',
  '{"global"?: string, "projects"?: { "<workspaceId>": string }}',
  'Rules:',
  '- Omit a key (or return {}) when nothing durable needs to be added, updated, or removed.',
  '- When returning a value for "global" or a workspaceId, return the FULL merged Markdown document (deduplicated, concise, <= 7 KB), NOT a diff or append snippet.',
  '- Save ONLY durable cross-session facts: user preferences, language/style conventions, recurring workflows, project architecture decisions, and explicit "remember/forget" requests.',
  '- IGNORE one-off task instructions, transient status updates, guesses, raw code dumps, logs, and ANY credentials/passwords/tokens/API keys.',
  '- Output raw JSON only — no markdown fences, no commentary.',
].join('\n')

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Extract and validate JSON output from a model response (tolerant of code fences). */
export function parseMemoryExtractionJson(raw: string): ParsedMemoryExtraction | undefined {
  let trimmed = raw.trim()
  if (trimmed === '') return undefined
  const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  if (fenceMatch?.[1] !== undefined) trimmed = fenceMatch[1].trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed) as unknown
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start < 0 || end <= start) return undefined
    try {
      parsed = JSON.parse(trimmed.slice(start, end + 1)) as unknown
    } catch {
      return undefined
    }
  }
  if (!isRecord(parsed)) return undefined
  const out: ParsedMemoryExtraction = {}
  if (typeof parsed.global === 'string') {
    out.global = parsed.global.trim()
  }
  if (isRecord(parsed.projects)) {
    const projects: Record<string, string> = {}
    for (const [workspaceId, value] of Object.entries(parsed.projects)) {
      if (workspaceId.trim() !== '' && typeof value === 'string') {
        projects[workspaceId.trim()] = value.trim()
      }
    }
    if (Object.keys(projects).length > 0) out.projects = projects
  }
  return out
}

function isExtractableMessage(msg: AssistantChatMessage): boolean {
  if (msg.status === 'streaming' || msg.status === 'error' || msg.status === 'cancelled') return false
  if (msg.text.trim() === '') return false
  // Skip synthetic project-task completion notices (`n-*` / `nn-*`).
  if (msg.role === 'assistant' && /^nn?-/.test(msg.id)) return false
  return true
}

function sliceAfterCursor(
  messages: readonly AssistantChatMessage[],
  lastExtractedId: string | undefined,
): AssistantChatMessage[] {
  const usable = messages.filter(isExtractableMessage)
  if (lastExtractedId === undefined) return usable
  const idx = usable.findIndex(m => m.id === lastExtractedId)
  // If the cursor id was evicted by the 120-message sliding window, process the surviving window.
  if (idx < 0) return usable
  return usable.slice(idx + 1)
}

function buildConversationExcerpt(messages: readonly AssistantChatMessage[], maxChars: number): string {
  if (messages.length === 0) return ''
  const lines: string[] = []
  let used = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    const label = msg.role === 'user' ? 'User' : 'Assistant'
    const entry = `${label}: ${msg.text.trim()}`
    if (used + entry.length > maxChars && lines.length > 0) break
    lines.push(entry.length > maxChars ? `${entry.slice(0, maxChars - 1)}…` : entry)
    used += entry.length + 2
  }
  lines.reverse()
  return lines.join('\n\n')
}

export class AssistantMemoryExtractor {
  private readonly warn: (message: string) => void
  private pendingTurns = 0
  private lastExtractedMsgId: string | undefined
  private lastChannel: 'acp' | 'native'
  private turnSeq: number
  private resetEpoch = 0
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private inFlight: AbortController | undefined
  private rerunRequested = false
  private disposed = false
  private lastWarnKey: string | undefined

  constructor(private readonly deps: MemoryExtractorDeps) {
    this.warn = deps.onWarning ?? (message => { console.warn(message) })
    this.lastChannel = resolveAssistantChannel(deps.getSettings())
    this.turnSeq = deps.memoryStore.loadMeta().lastExtractedTurnSeq ?? 0
  }

  private warnOnce(key: string, message: string): void {
    if (this.lastWarnKey === key) return
    this.lastWarnKey = key
    this.warn(`dsh-ntr assistant-memory-extractor: ${message}`)
  }

  private syncChannel(): void {
    const nextChannel: 'acp' | 'native' = resolveAssistantChannel(this.deps.getSettings())
    if (nextChannel !== this.lastChannel) {
      this.lastChannel = nextChannel
      this.noteConversationReset()
    }
  }

  /** Notify the extractor that one assistant turn completed successfully. */
  noteTurnCompleted(): void {
    if (this.disposed) return
    this.syncChannel()
    const mem = resolveAssistantMemorySettings(this.deps.getSettings().memory)
    if (!mem.enabled || !mem.autoExtract) {
      this.clearTimer()
      return
    }
    this.turnSeq++
    this.pendingTurns++
    if (this.pendingTurns >= mem.extractEveryTurns) {
      this.clearTimer()
      void this.trigger('turns')
      return
    }
    this.clearTimer()
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined
      if (!this.disposed) void this.trigger('idle')
    }, mem.extractIdleMs)
  }

  /** Clear local pending state and abort in-flight work on conversation reset or channel switch (never deletes memory). */
  noteConversationReset(): void {
    this.resetEpoch++
    this.clearTimer()
    this.pendingTurns = 0
    this.lastExtractedMsgId = undefined
    this.rerunRequested = false
    this.inFlight?.abort()
    this.inFlight = undefined
  }

  dispose(): void {
    this.disposed = true
    this.resetEpoch++
    this.clearTimer()
    this.inFlight?.abort()
    this.inFlight = undefined
  }

  private clearTimer(): void {
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer)
      this.idleTimer = undefined
    }
  }

  private resolveRoute(): MemoryExtractionRoute | undefined {
    const settings = this.deps.getSettings()
    const mem = resolveAssistantMemorySettings(settings.memory)
    if (mem.extractMode === 'native') {
      if (mem.extractNativeModel === undefined) return undefined
      return {
        kind: 'native',
        model: mem.extractNativeModel,
        ...(mem.extractNativeEffort === undefined ? {} : { effort: mem.extractNativeEffort }),
      }
    }
    if (mem.extractMode === 'acp') {
      if (mem.extractAcpAgentId === undefined) return undefined
      return {
        kind: 'acp',
        agentId: mem.extractAcpAgentId,
        ...(mem.extractAcpModel === undefined ? {} : { model: mem.extractAcpModel }),
        ...(mem.extractAcpEffort === undefined ? {} : { effort: mem.extractAcpEffort }),
      }
    }
    // extractMode === 'follow' (do not reuse unrelated native/acp extraction overrides)
    if (resolveAssistantChannel(settings) === 'native') {
      if (settings.nativeModel === undefined) return undefined
      return {
        kind: 'native',
        model: settings.nativeModel,
        ...(settings.nativeEffort === undefined ? {} : { effort: settings.nativeEffort }),
      }
    }
    const agentId = settings.overrideAgentId ?? this.deps.resolveDefaultAcpAgent()
    if (agentId === undefined) return undefined
    const model = settings.overrideAgentId !== undefined ? settings.overrideModel : undefined
    const effort = settings.overrideAgentId !== undefined ? settings.overrideEffort : undefined
    return {
      kind: 'acp',
      agentId,
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
    }
  }

  async trigger(_reason: 'turns' | 'idle'): Promise<void> {
    if (this.disposed) return
    this.syncChannel()
    const mem = resolveAssistantMemorySettings(this.deps.getSettings().memory)
    if (!mem.enabled || !mem.autoExtract) return
    if (this.pendingTurns === 0) return
    if (this.inFlight !== undefined) {
      this.rerunRequested = true
      return
    }
    const route = this.resolveRoute()
    if (route === undefined) return
    if (route.kind === 'acp' && this.deps.runAcpText === undefined) return

    const newMessages = sliceAfterCursor(this.deps.getRecentMessages(), this.lastExtractedMsgId)
    const excerpt = buildConversationExcerpt(newMessages, ASSISTANT_MEMORY_EXTRACT_MAX_INPUT_CHARS)
    if (excerpt === '') {
      this.pendingTurns = 0
      return
    }
    const capturedCursorId = newMessages[newMessages.length - 1]!.id

    const globalRead = this.deps.memoryStore.read('global')
    const globalHashAtStart = globalRead.ok ? (globalRead.document.hash ?? '') : ''
    const globalCurrent = globalRead.ok ? globalRead.document.content : ''
    const workspaces = this.deps.listWorkspaces()
    const knownWorkspaceIds = new Set(workspaces.map(ws => ws.id))
    const projectHashesAtStart = new Map<string, string>()
    const projectSections: string[] = []
    for (const ws of workspaces) {
      const proj = this.deps.memoryStore.read('project', ws.id)
      if (!proj.ok) continue
      // Track expectedHash for ALL known workspaces so inferred empty projects cannot bypass concurrency checks.
      projectHashesAtStart.set(ws.id, proj.document.hash ?? '')
      if (proj.document.content.trim() !== '') {
        projectSections.push(`### ${ws.title} (${ws.id})\n${proj.document.content.trim()}`)
      }
    }

    const promptParts = [
      '## Available Workspaces',
      workspaces.length === 0 ? '(none)' : workspaces.map(ws => `- ${ws.title} (${ws.id})`).join('\n'),
      '## Current Global Memory (user_profile.md)',
      globalCurrent.trim() === '' ? '(empty)' : globalCurrent.trim(),
      '## Current Project Memories',
      projectSections.length === 0 ? '(none)' : projectSections.join('\n\n'),
      '## Recent Conversation Turns',
      excerpt,
    ]
    const prompt = promptParts.join('\n\n')
    const capturedTurnSeq = this.turnSeq
    const capturedEpoch = this.resetEpoch
    const consumedPending = this.pendingTurns
    this.pendingTurns = 0

    const controller = new AbortController()
    this.inFlight = controller
    let restorePending = false
    try {
      const raw = route.kind === 'native'
        ? await this.deps.runNativeText({
            model: route.model,
            ...(route.effort === undefined ? {} : { effort: route.effort }),
            system: EXTRACTION_SYSTEM_PROMPT,
            prompt,
            signal: controller.signal,
          })
        : await this.deps.runAcpText!({
            agentId: route.agentId,
            ...(route.model === undefined ? {} : { model: route.model }),
            ...(route.effort === undefined ? {} : { effort: route.effort }),
            prompt: `${EXTRACTION_SYSTEM_PROMPT}\n\n${prompt}`,
            signal: controller.signal,
          })
      if (this.disposed || controller.signal.aborted || this.resetEpoch !== capturedEpoch) return
      const parsed = parseMemoryExtractionJson(raw)
      if (parsed === undefined) {
        restorePending = true
        this.warnOnce('parse_error', 'extraction output was not valid JSON; will retry on next turn')
        return
      }
      this.lastWarnKey = undefined
      let changed = false
      let writeFailed = false

      if (parsed.global !== undefined && parsed.global !== globalCurrent.trim()) {
        const res = await this.deps.memoryStore.write({
          scope: 'global',
          content: parsed.global,
          expectedHash: globalHashAtStart,
        })
        if (this.disposed || this.resetEpoch !== capturedEpoch) return
        if (res.ok) changed = true
        else if (res.error === 'persist_failed') {
          writeFailed = true
          this.warnOnce(`global:${res.error}`, res.message)
        } else if (res.error !== 'conflict') {
          this.warnOnce(`global:${res.error}`, res.message)
        }
      }

      if (parsed.projects !== undefined) {
        for (const [workspaceId, content] of Object.entries(parsed.projects)) {
          if (!knownWorkspaceIds.has(workspaceId)) continue
          const prevHash = projectHashesAtStart.get(workspaceId) ?? ''
          const res = await this.deps.memoryStore.write({
            scope: 'project',
            workspaceId,
            content,
            expectedHash: prevHash,
          })
          if (this.disposed || this.resetEpoch !== capturedEpoch) return
          if (res.ok) changed = true
          else if (res.error === 'persist_failed') {
            writeFailed = true
            this.warnOnce(`project:${res.error}`, res.message)
          } else if (res.error !== 'conflict') {
            this.warnOnce(`project:${res.error}`, res.message)
          }
        }
      }

      if (writeFailed) {
        restorePending = true
        return
      }
      this.lastExtractedMsgId = capturedCursorId
      await this.deps.memoryStore.noteExtracted(capturedTurnSeq)
      if (changed) this.deps.onMemoryChanged?.()
    } catch (err) {
      if (!this.disposed && !controller.signal.aborted && this.resetEpoch === capturedEpoch) {
        restorePending = true
        this.warnOnce('run_error', `extraction failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    } finally {
      if (restorePending && !this.disposed && this.resetEpoch === capturedEpoch) {
        this.pendingTurns += consumedPending
      }
      if (this.inFlight === controller) this.inFlight = undefined
      if (this.rerunRequested && !this.disposed && this.resetEpoch === capturedEpoch) {
        this.rerunRequested = false
        void this.trigger('turns')
      }
    }
  }
}
