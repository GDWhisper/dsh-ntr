/**
 * The 「原生会话」 settings tab's data layer (browser half).
 *
 * Mirrors the host's `SessionAdminService` over the `/acp` RPC: memory-only
 * capability reads, a cwd-filtered native session list with pagination, and a
 * single confirmed delete. Every write goes through `host.mutate`, so the
 * panel renders one snapshot.
 *
 * Two race guards live here, both per agent:
 * - a monotonic generation, bumped on every reset/refresh and on agent
 *   deletion: an older list answer is dropped instead of resurrecting stale
 *   rows or a deleted agent's tab state;
 * - a `deletedDuringList` id set, kept while at least one list request is in
 *   flight: a response that started before a delete settled must not bring the
 *   deleted row back. A `reset: true` list does NOT clear this set — a list
 *   started before the delete may still settle — it clears only once every
 *   in-flight list has settled.
 */

import type {
  AgentSessionCapsResult,
  AgentSessionDeleteResult,
  AgentSessionListResult,
  NativeSessionItemView,
} from '../../protocol.ts'
import type { AgentSessionsUiState, UiState } from './state.ts'

/** Compact session id for row metadata and notices (short ids stay intact; UUIDs shorten to 8 chars). */
export function shortSessionId(sessionId: string): string {
  return sessionId.length <= 12 ? sessionId : `${sessionId.slice(0, 8)}…`
}

/**
 * Display label for a session inside feedback notices: trimmed title capped by
 * Unicode code points so long titles do not bloat the banner, falling back to
 * `shortSessionId` when the row has no title.
 */
export function formatNoticeSessionName(title: string | undefined, sessionId: string, maxChars: number = 36): string {
  const trimmed = title?.trim() ?? ''
  if (trimmed === '') return shortSessionId(sessionId)
  const chars = Array.from(trimmed)
  return chars.length <= maxChars ? trimmed : `${chars.slice(0, maxChars).join('')}…`
}

/** What the native-sessions service needs from the store, injected. */
export interface NativeSessionsHost {
  /** The `/acp` RPC face (the store's own `call`, code-preserving errors included). */
  call<T>(endpoint: string, payload?: unknown): Promise<T>
  /** Commit one snapshot patch and notify listeners — the store's single writer. */
  mutate(patch: Partial<UiState>): void
  /** The current snapshot (reads only). */
  state(): UiState
  /** The store's locale-bound label resolver. */
  label(zh: string, en: string): string
  /** Surface an action failure in the settings page's notice line. */
  flashError(error: unknown): void
}

export interface NativeSessionsListOptions {
  cwd?: string
  cursor?: string
  reset?: boolean
}

const EMPTY_SESSIONS: AgentSessionsUiState = { cwd: '', items: [], loaded: false, loading: false, loadingMore: false }

function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** An older host half: no endpoint at all, or the method answered `unsupported`. */
function isUnsupportedError(error: unknown): boolean {
  const code = errorCodeOf(error)
  if (code === 'unsupported' || code === 'unknown_endpoint') return true
  return errorMessageOf(error).includes('unknown endpoint')
}

export class NativeSessionsService {
  /** Per-agent LIST answer generation: reset/refresh bumps it; agent deletion bumps the agent one below. */
  private readonly listGenerations = new Map<string, number>()
  /** Per-agent NOTICE generation: newer deletes / dismissals / resets keep an older in-flight list from overwriting notice. */
  private readonly noticeGenerations = new Map<string, number>()
  /** Per-agent CAPS answer generation: list-authored caps and newer caps reads bump it. */
  private readonly capsGenerations = new Map<string, number>()
  /** Per-agent lifetime generation: ONLY agent deletion bumps it (a cancelled tab must not write back). */
  private readonly agentGenerations = new Map<string, number>()
  /** Session ids deleted while at least one list request for the agent was in flight. */
  private readonly deletedDuringList = new Map<string, Set<string>>()
  /** In-flight list requests per agent; the deleted set clears when this reaches zero. */
  private readonly inFlightLists = new Map<string, number>()

  constructor(private readonly host: NativeSessionsHost) {}

  private listGenerationOf(agentId: string): number {
    return this.listGenerations.get(agentId) ?? 0
  }

  private noticeGenerationOf(agentId: string): number {
    return this.noticeGenerations.get(agentId) ?? 0
  }

  private bumpNoticeGeneration(agentId: string): void {
    this.noticeGenerations.set(agentId, this.noticeGenerationOf(agentId) + 1)
  }

  private capsGenerationOf(agentId: string): number {
    return this.capsGenerations.get(agentId) ?? 0
  }

  private bumpCapsGeneration(agentId: string): void {
    this.capsGenerations.set(agentId, this.capsGenerationOf(agentId) + 1)
  }

  private agentGenerationOf(agentId: string): number {
    return this.agentGenerations.get(agentId) ?? 0
  }

  /** Whether a list answer started at these generations is still the current one. */
  private listAnswerCurrent(agentId: string, listGeneration: number, agentGeneration: number): boolean {
    return this.listGenerationOf(agentId) === listGeneration && this.agentGenerationOf(agentId) === agentGeneration
  }

  /** Whether a caps answer is still current (a newer caps read or list-authored caps wins). */
  private capsAnswerCurrent(agentId: string, capsGeneration: number, agentGeneration: number): boolean {
    return this.capsGenerationOf(agentId) === capsGeneration && this.agentGenerationOf(agentId) === agentGeneration
  }

  private entryOf(agentId: string): AgentSessionsUiState {
    return this.host.state().agentSessions[agentId] ?? EMPTY_SESSIONS
  }

  /** Commit one per-agent state patch (plus an optional sibling UiState patch). */
  private patchAgent(agentId: string, patch: Partial<AgentSessionsUiState>, extra: Partial<UiState> = {}): void {
    const state = this.host.state()
    const current = state.agentSessions[agentId] ?? EMPTY_SESSIONS
    this.host.mutate({ ...extra, agentSessions: { ...state.agentSessions, [agentId]: { ...current, ...patch } } })
  }

  /**
   * `agent/session-caps`: memory-only capability + cwd read (never spawns a
   * process). `unsupported` / `unknown_endpoint` marks the tab unsupported;
   * every other failure is a page-level error and keeps any existing caps.
   */
  async loadCaps(agentId: string): Promise<void> {
    this.bumpCapsGeneration(agentId)
    const capsGeneration = this.capsGenerationOf(agentId)
    const agentGeneration = this.agentGenerationOf(agentId)
    try {
      const caps = await this.host.call<AgentSessionCapsResult>('agent/session-caps', { agentId })
      if (!this.capsAnswerCurrent(agentId, capsGeneration, agentGeneration)) return
      const current = this.entryOf(agentId)
      this.patchAgent(agentId, {
        caps,
        error: undefined,
        cwd: current.cwd !== '' ? current.cwd : (caps.defaultCwd ?? caps.cwds[0] ?? ''),
      })
    } catch (error) {
      if (!this.capsAnswerCurrent(agentId, capsGeneration, agentGeneration)) return
      if (isUnsupportedError(error)) {
        this.patchAgent(agentId, { supported: false, error: undefined })
        return
      }
      this.patchAgent(agentId, { error: errorMessageOf(error) })
    }
  }

  /**
   * `agent/session-list`: one page of the agent's native sessions.
   *
   * `reset` (refresh / cwd change) clears the previous rows and bumps the
   * generation; a page append (no reset) keeps the existing rows and merges
   * new rows by `sessionId`. A late answer from an older generation is
   * dropped, and rows deleted while the request was in flight stay filtered
   * out. The old global `UiState.notice` is cleared here too, so a delete
   * failure's page-top banner does not linger after a re-list.
   */
  async list(agentId: string, opts: NativeSessionsListOptions = {}): Promise<void> {
    const reset = opts.reset === true
    if (reset) {
      this.listGenerations.set(agentId, this.listGenerationOf(agentId) + 1)
      this.bumpNoticeGeneration(agentId)
    }
    const listGeneration = this.listGenerationOf(agentId)
    const noticeGeneration = this.noticeGenerationOf(agentId)
    const agentGeneration = this.agentGenerationOf(agentId)
    const current = this.entryOf(agentId)
    const cwd = opts.cwd ?? current.cwd
    const cursor = reset ? opts.cursor : (opts.cursor ?? current.nextCursor)
    const wasLoaded = current.loaded
    const initial = reset || !wasLoaded
    const state = this.host.state()
    this.patchAgent(agentId, {
      cwd,
      ...(reset ? { items: [], nextCursor: undefined, error: undefined, deleteError: undefined, notice: undefined } : {}),
      ...(initial ? { loading: true, loadingMore: false } : { loadingMore: true }),
    }, state.notice === undefined ? {} : { notice: undefined })

    this.inFlightLists.set(agentId, (this.inFlightLists.get(agentId) ?? 0) + 1)
    try {
      const result = await this.host.call<AgentSessionListResult>('agent/session-list', {
        agentId,
        ...(cwd === '' ? {} : { cwd }),
        ...(cursor === undefined ? {} : { cursor }),
      })
      if (!this.listAnswerCurrent(agentId, listGeneration, agentGeneration)) return
      const deleted = this.deletedDuringList.get(agentId)
      const existing = reset || initial ? [] : this.entryOf(agentId).items
      const existingCount = existing.length
      const seen = new Set(existing.map(item => item.sessionId))
      const merged: NativeSessionItemView[] = [...existing]
      for (const item of result.sessions) {
        if (deleted !== undefined && deleted.has(item.sessionId)) continue
        if (seen.has(item.sessionId)) continue
        seen.add(item.sessionId)
        merged.push(item)
      }
      const addedCount = merged.length - existingCount
      const notice = !initial
        ? addedCount === 0
          ? result.nextCursor !== undefined
            ? this.host.label('本页没有新会话（还有更多）', 'No new sessions on this page (more available)')
            : this.host.label('没有更多新会话', 'No more new sessions')
          : result.nextCursor !== undefined
            ? this.host.label(`已加载 ${addedCount} 条新会话（还有更多）`, `Loaded ${addedCount} new session${addedCount === 1 ? '' : 's'} (more available)`)
            : this.host.label(`已加载 ${addedCount} 条新会话，已全部显示`, `Loaded ${addedCount} new session${addedCount === 1 ? '' : 's'}; all shown`)
        : reset && wasLoaded
          ? merged.length === 0
            ? this.host.label('已刷新，当前目录没有原生会话', 'Refreshed; no native sessions in this directory')
            : result.nextCursor !== undefined
              ? this.host.label(`已刷新，已加载 ${merged.length} 条会话（还有更多）`, `Refreshed; loaded ${merged.length} session${merged.length === 1 ? '' : 's'} (more available)`)
              : this.host.label(`已刷新，共 ${merged.length} 条会话`, `Refreshed; ${merged.length} session${merged.length === 1 ? '' : 's'} total`)
          : merged.length === 0
            ? undefined
            : result.nextCursor !== undefined
              ? this.host.label(`已加载 ${merged.length} 条会话（还有更多）`, `Loaded ${merged.length} session${merged.length === 1 ? '' : 's'} (more available)`)
              : this.host.label(`已加载 ${merged.length} 条会话`, `Loaded ${merged.length} session${merged.length === 1 ? '' : 's'}`)
      const before = this.entryOf(agentId)
      const canDeleteArchivedDsh = result.canDeleteArchivedDsh ?? before.caps?.canDeleteArchivedDsh
      const caps: AgentSessionCapsResult = {
        ...(before.caps ?? {
          agentId,
          known: true,
          canList: result.canList,
          canDelete: result.canDelete,
          defaultCwd: result.cwd,
          cwds: [],
        }),
        agentId,
        // A disk-list answer proves no ACP handshake: keep the handshake flag
        // from `agent/session-caps` rather than fabricating `known: true`.
        known: result.listSource === 'disk' ? (before.caps?.known ?? false) : true,
        canList: result.canList,
        canDelete: result.canDelete,
        ...(canDeleteArchivedDsh === undefined ? {} : { canDeleteArchivedDsh }),
        listSource: result.listSource ?? 'acp',
        deleteSource: result.deleteSource ?? 'acp',
      }
      // The handshake behind this list is authoritative caps: a slow caps read
      // that started earlier must not overwrite it when it finally answers.
      this.bumpCapsGeneration(agentId)
      const noticeIsCurrent = this.noticeGenerationOf(agentId) === noticeGeneration
      if (noticeIsCurrent) this.bumpNoticeGeneration(agentId)
      this.patchAgent(agentId, {
        items: merged,
        nextCursor: result.nextCursor,
        loaded: true,
        loading: false,
        loadingMore: false,
        error: undefined,
        ...(noticeIsCurrent ? { notice } : {}),
        caps,
        cwd: result.cwd,
      })
    } catch (error) {
      if (!this.listAnswerCurrent(agentId, listGeneration, agentGeneration)) return
      const unsupported = errorCodeOf(error) === 'session_list_unsupported'
      const before = this.entryOf(agentId)
      const noticeIsCurrent = this.noticeGenerationOf(agentId) === noticeGeneration
      if (unsupported) this.bumpCapsGeneration(agentId)
      if (noticeIsCurrent) this.bumpNoticeGeneration(agentId)
      this.patchAgent(agentId, {
        loading: false,
        loadingMore: false,
        error: errorMessageOf(error),
        ...(noticeIsCurrent ? { notice: undefined } : {}),
        ...(unsupported
          ? {
              caps: {
                ...(before.caps ?? { agentId, known: true, canList: false, canDelete: false, cwds: [] }),
                agentId,
                known: true,
                canList: false,
              },
            }
          : {}),
      })
    } finally {
      const remaining = Math.max(0, (this.inFlightLists.get(agentId) ?? 1) - 1)
      if (remaining === 0) {
        this.inFlightLists.delete(agentId)
        this.deletedDuringList.delete(agentId)
      } else {
        this.inFlightLists.set(agentId, remaining)
      }
    }
  }

  /**
   * `agent/session-delete`: one confirmed delete for one row. A second call
   * while this agent already has a delete in flight is ignored. Success drops
   * the row locally (and records it for any in-flight list); failure keeps the
   * row, writes the inline `deleteError` and flashes the page notice.
   */
  async deleteSession(agentId: string, sessionId: string, opts?: { allowArchived?: boolean; deleteArchivedDsh?: boolean }): Promise<void> {
    const current = this.entryOf(agentId)
    if (current.deletingSessionId !== undefined) return
    const targetAtStart = current.items.find(item => item.sessionId === sessionId)
    const deleteSourceAtStart = current.caps?.deleteSource
    // A LIST refresh is not this delete's concern: only the agent lifetime
    // (deletion) may invalidate the answer. If a list is in flight, the id is
    // recorded so its late answer filters the row out.
    const agentGeneration = this.agentGenerationOf(agentId)
    const state = this.host.state()
    this.bumpNoticeGeneration(agentId)
    this.patchAgent(agentId, {
      deletingSessionId: sessionId,
      deleteError: undefined,
      notice: undefined,
    }, state.notice === undefined ? {} : { notice: undefined })
    try {
      const payload = {
        agentId,
        sessionId,
        ...(opts?.allowArchived === true ? { allowArchived: true } : {}),
        ...(opts?.deleteArchivedDsh === true ? { deleteArchivedDsh: true } : {}),
      }
      const result = await this.host.call<AgentSessionDeleteResult>('agent/session-delete', payload)
      if (this.agentGenerationOf(agentId) !== agentGeneration) return
      if ((this.inFlightLists.get(agentId) ?? 0) > 0) {
        let set = this.deletedDuringList.get(agentId)
        if (set === undefined) {
          set = new Set<string>()
          this.deletedDuringList.set(agentId, set)
        }
        set.add(sessionId)
      }
      const before = this.entryOf(agentId)
      const target = before.items.find(item => item.sessionId === sessionId) ?? targetAtStart
      const targetName = formatNoticeSessionName(target?.title, sessionId)
      const deleteSource = before.caps?.deleteSource ?? deleteSourceAtStart ?? 'acp'
      const dshDeleted = result.deletedArchivedDsh?.length ?? 0
      const zhParts = deleteSource === 'cli'
        ? [`已通过 agy 官方命令删除会话「${targetName}」`]
        : deleteSource === 'disk'
          ? [`已从磁盘删除会话「${targetName}」`]
          : [`已从 Agent 会话列表移除「${targetName}」`]
      const enParts = deleteSource === 'cli'
        ? [`Deleted session "${targetName}" via agy's official command`]
        : deleteSource === 'disk'
          ? [`Deleted session "${targetName}" from disk`]
          : [`Removed "${targetName}" from the agent session list`]
      if (result.unlinkedArchived === true) {
        zhParts.push('已解除与已归档对话的绑定')
        enParts.push('unlinked archived conversations')
      }
      if (dshDeleted > 0) {
        zhParts.push(`已删除 ${dshDeleted} 个已归档 DSH 对话`)
        enParts.push(`deleted ${dshDeleted} archived DSH conversation${dshDeleted === 1 ? '' : 's'}`)
      }
      if (result.cleanedOrphan === true) {
        zhParts.push('已清理本地残留记录')
        enParts.push('cleaned up local leftover records')
      }
      const notice = this.host.label(zhParts.join('，'), enParts.join(', '))
      const cleanupError = result.archivedDshCleanupError === undefined
        ? undefined
        : this.host.label(
            `已归档 DSH 对话已删除，但归档记录没有清理干净：${result.archivedDshCleanupError}`,
            `The archived DSH conversations were deleted, but leftover host records could not be cleaned up: ${result.archivedDshCleanupError}`,
          )
      this.bumpNoticeGeneration(agentId)
      this.patchAgent(agentId, {
        items: before.items.filter(item => item.sessionId !== sessionId),
        deletingSessionId: undefined,
        deleteError: cleanupError,
        notice,
      })
    } catch (error) {
      if (this.agentGenerationOf(agentId) !== agentGeneration) return
      this.patchAgent(agentId, { deletingSessionId: undefined, deleteError: errorMessageOf(error) })
      this.host.flashError(error)
    }
  }

  /** Dismiss the inline status notice for one agent without clearing rows or errors. */
  clearNotice(agentId: string): void {
    const state = this.host.state()
    const current = state.agentSessions[agentId]
    if (current === undefined || current.notice === undefined) return
    this.bumpNoticeGeneration(agentId)
    this.patchAgent(agentId, { notice: undefined })
  }

  /**
   * Drop one agent's tab state and bump its generation (agent deletion): a
   * late answer can no longer write back. Never triggers an RPC.
   */
  reset(agentId: string): void {
    this.agentGenerations.set(agentId, this.agentGenerationOf(agentId) + 1)
    this.bumpNoticeGeneration(agentId)
    this.bumpCapsGeneration(agentId)
    this.deletedDuringList.delete(agentId)
    const state = this.host.state()
    if (!Object.prototype.hasOwnProperty.call(state.agentSessions, agentId)) return
    const next = { ...state.agentSessions }
    delete next[agentId]
    this.host.mutate({ agentSessions: next })
  }
}
