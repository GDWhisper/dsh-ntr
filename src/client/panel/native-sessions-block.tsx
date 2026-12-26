/**
 * The 「会话管理」 block: list / filter / page / delete an ACP agent's OWN
 * saved sessions (ACP `session/list` / `session/delete`), hosted inside the
 * top-level 「会话管理」 settings tab (`native-sessions-page.tsx`).
 *
 * All data comes from `UiState.agentSessions` (owned by `NativeSessionsService`);
 * this component only renders it and forwards the user's gestures. Entering the
 * tab reads capabilities (`agent/session-caps`, memory-only, never spawns) and
 * NEVER lists on its own — listing is always an explicit click. Deleting asks
 * for an inline confirmation first and never uses `window.confirm`.
 *
 * Every visible string goes through `acp.label(zh, en)`; colours come from the
 * shared `dwa-*` classes (host alias tokens only, no hardcoded values).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AcpStore } from '../store.ts'
import type { NativeSessionDeleteSource, NativeSessionItemView, NativeSessionOwnerView } from '../../protocol.ts'
import { AcpMenu, acpMenuOpen } from '../acp-menu.tsx'
import { ensureAcpStyle } from '../acp-ui.tsx'
import { copyTextToClipboard } from '../clipboard.ts'
import { useUi } from './shared.ts'
import {
  countSessionBuckets,
  filterNativeSessions,
  formatSessionUpdatedAt,
  normalizeDisplayPath,
  sameSessionCwd,
  shortSessionId,
  type NativeSessionFilter,
} from './native-sessions-helpers.ts'

/** Ownership badge for one listed row (undefined = no local reference). */
function ownerBadge(owner: NativeSessionOwnerView | undefined, acp: AcpStore): { text: string; className: string } | undefined {
  if (owner === undefined) return undefined
  if (owner.state === 'live' || owner.kind === 'advisor') {
    return { text: acp.label('正在使用', 'In use'), className: 'dwa-badge dwa-badge-warn' }
  }
  if (owner.hostSession === 'present') {
    return { text: acp.label('已被已释放对话引用', 'Referenced by a released conversation'), className: 'dwa-badge dwa-badge-info' }
  }
  if (owner.hostSession === 'archived') {
    return { text: acp.label('已被已归档对话引用', 'Referenced by an archived conversation'), className: 'dwa-badge dwa-badge-info' }
  }
  if (owner.hostSession === 'absent') {
    return { text: acp.label('可清理残留', 'Orphan can be cleaned up'), className: 'dwa-badge dwa-badge-success' }
  }
  return { text: acp.label('无法确认引用', 'Unverified reference'), className: 'dwa-badge dwa-badge-warn' }
}

/** Whether a row is blocked solely by archived DSH conversations (eligible for explicit unlink-and-delete). */
function isArchivedDelete(item: NativeSessionItemView, canDelete: boolean): boolean {
  return canDelete && !item.deletable && item.deleteBlockReason === 'owner_archived'
}

/** Why a row cannot be deleted (shown inline on the row AND on the disabled button's `title`). */
function blockReasonText(item: NativeSessionItemView, acp: AcpStore, canDelete: boolean): string | undefined {
  if (!canDelete) return acp.label('该 Agent 未声明 session/delete 能力', 'This agent does not advertise the session/delete capability')
  if (item.deletable || isArchivedDelete(item, canDelete)) return undefined
  switch (item.deleteBlockReason) {
    case 'session_in_use': return acp.label('仍被 NTR 对话使用', 'Still in use by an NTR conversation')
    case 'owner_present': return acp.label('对应 DSH 对话仍存在，请先归档该对话', 'The DSH conversation still exists; archive it first')
    case 'owner_unverified': return acp.label('无法确认对应 DSH 对话是否已删除', 'Cannot confirm whether the DSH conversation was deleted')
    default: return acp.label('当前不可删除', 'Cannot be deleted now')
  }
}

/** Inline confirmation copy per delete backend (one sentence per constraint 33). */
function confirmCopy(item: NativeSessionItemView, source: NativeSessionDeleteSource, acp: AcpStore, canDeleteArchivedDsh: boolean): string {
  const archived = item.deleteBlockReason === 'owner_archived'
  const orphan = item.owner?.hostSession === 'absent'
  const suffix = archived
    ? canDeleteArchivedDsh
      ? acp.label(
          '同时解除与已归档对话的绑定。默认保留已归档对话，取消归档后再发消息会开启新的 Agent 会话；选择「同时删除 DSH 已归档对话」则永久删除其聊天记录。',
          'Also unlinks archived conversations. They are kept by default, and sending a message after unarchiving starts a new agent session; "Also delete archived DSH conversations" permanently deletes their chat history.',
        )
      : acp.label(
          '同时解除与已归档对话的绑定；宿主的已归档对话本身保留，但取消归档后再发消息会开启新的 Agent 会话。',
          'Also unlinks archived conversations; the archived DSH conversations themselves remain, and sending a message after unarchiving will start a new agent session.',
        )
    : orphan
      ? acp.label('同时清理已失效的本地残留记录。', 'Local leftover records that are no longer valid will also be cleaned up.')
      : ''
  if (source === 'cli') {
    return acp.label(
      '通过 agy 官方命令删除本地会话及其子代理会话，不影响 DSH 对话；其他进程占用的会话会跳过。',
      'Deletes the local session and its subagent sessions via agy\'s official command; DSH conversations are unaffected and sessions open elsewhere are skipped.',
    ) + suffix
  }
  if (source === 'disk') {
    return acp.label(
      '直接从磁盘删除该会话的本地文件，不经过 Agent 协议，不影响 DSH 对话。',
      'Deletes this session\'s local files directly from disk without the Agent protocol; DSH conversations are unaffected.',
    ) + suffix
  }
  return acp.label(
    '从 Agent 会话列表移除，不会删除 DSH 对话；范围由 Agent 决定。',
    'Removes the session from the agent session list; DSH conversations are untouched; the scope is decided by the agent.',
  ) + suffix
}

function ChevronDownIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 6l4 4 4-4" />
    </svg>
  )
}

export function NativeSessionsBlock({
  acp,
  agentId,
  agentName,
  active,
  showHeading = true,
  agentSelector,
}: {
  acp: AcpStore
  agentId: string
  agentName: string
  /** The tab is currently shown; entering it refreshes caps. */
  active: boolean
  /** Whether to render the block's own heading and intro line. */
  showHeading?: boolean
  /** Optional inline agent selector rendered at the start of the compact toolbar. */
  agentSelector?: ReactNode
}) {
  const ui = useUi(acp)
  ensureAcpStyle()
  const entry = ui.agentSessions[agentId]
  const caps = entry?.caps
  const known = caps?.known === true
  const canList = caps?.canList === true
  const canDelete = caps?.canDelete === true
  const canDeleteArchivedDsh = caps?.canDeleteArchivedDsh === true
  const supported = entry?.supported
  const loaded = entry?.loaded === true
  const loading = entry?.loading === true
  const loadingMore = entry?.loadingMore === true
  const items = entry?.items ?? []
  const cwdFromState = entry?.cwd ?? ''
  const deletingSessionId = entry?.deletingSessionId
  const error = entry?.error
  const deleteError = entry?.deleteError
  const notice = entry?.notice
  const nextCursor = entry?.nextCursor

  /** Local cwd draft; undefined = follow the store's cwd (caps default / last query). */
  const [cwdDraft, setCwdDraft] = useState<string | undefined>(undefined)
  /** A cwd edit invalidates the shown page until the next explicit list. */
  const [cleared, setCleared] = useState(false)
  /** The row whose inline confirmation bar is open. */
  const [confirming, setConfirming] = useState<string | undefined>(undefined)
  /** Client-side triage filter and title/id search over loaded rows. */
  const [filter, setFilter] = useState<NativeSessionFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  /** Brief copy feedback per session id (`copied` or `denied`). */
  const [copyState, setCopyState] = useState<{ id: string; outcome: 'copied' | 'denied' } | undefined>(undefined)
  /** Custom candidate-directory menu (avoids OS select popups overflowing the modal). */
  const [dirMenuOpen, setDirMenuOpen] = useState(false)
  const [dirMenuAnchor, setDirMenuAnchor] = useState<HTMLElement | null>(null)
  const mountedRef = useRef(true)
  const agentIdRef = useRef(agentId)
  const listButtonRef = useRef<HTMLButtonElement | null>(null)
  agentIdRef.current = agentId
  const cwd = cwdDraft ?? cwdFromState

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  // Every entry into the tab refreshes the memory-only capability read (never spawns).
  useEffect(() => {
    if (active) void acp.loadAgentSessionCaps(agentId)
  }, [active, agentId, acp])

  useEffect(() => {
    setCwdDraft(undefined)
    setCleared(false)
    setConfirming(undefined)
    setFilter('all')
    setSearchQuery('')
    setCopyState(undefined)
    setDirMenuOpen(false)
  }, [agentId])

  useEffect(() => {
    if (!active || confirming === undefined) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || acpMenuOpen()) return
      // Consume Escape in capture phase so the host Settings dialog stays open
      // instead of closing behind the confirmation bar (or during an in-flight delete).
      event.preventDefault()
      event.stopPropagation()
      if (deletingSessionId === confirming) return
      setConfirming(undefined)
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [active, confirming, deletingSessionId])

  const counts = countSessionBuckets(items, canDelete)
  const filteredItems = filterNativeSessions(items, filter, searchQuery, canDelete)

  // A row that disappeared (deleted / agent reset / filtered away) closes its
  // confirmation bar unless its own delete is currently in flight.
  useEffect(() => {
    if (confirming === undefined || deletingSessionId === confirming) return
    if (!filteredItems.some(item => item.sessionId === confirming)) setConfirming(undefined)
  }, [confirming, deletingSessionId, filteredItems])

  useEffect(() => {
    if (copyState === undefined) return
    const timer = setTimeout(() => { setCopyState(undefined) }, 1600)
    return () => { clearTimeout(timer) }
  }, [copyState])

  // If the last row in the active bucket was removed, return to `all` instead of showing a fake empty state.
  useEffect(() => {
    if (filter !== 'all' && counts[filter] === 0) setFilter('all')
  }, [filter, counts.deletable, counts.archived, counts.blocked])

  const changeCwd = (value: string): void => {
    if (deletingSessionId !== undefined) return
    setCwdDraft(value)
    setCleared(true)
    setConfirming(undefined)
    setFilter('all')
    setSearchQuery('')
  }

  const runList = (): void => {
    if (deletingSessionId !== undefined) return
    setDirMenuOpen(false)
    setCleared(false)
    setConfirming(undefined)
    void acp.listAgentSessions(agentId, { cwd, reset: true })
  }

  const copyId = (sessionId: string): void => {
    const ownerAgentId = agentId
    void copyTextToClipboard(sessionId).then(outcome => {
      if (!mountedRef.current || agentIdRef.current !== ownerAgentId) return
      setCopyState({ id: sessionId, outcome: outcome === 'copied' ? 'copied' : 'denied' })
    })
  }

  const listSource = caps?.listSource
  const deleteSource = caps?.deleteSource ?? 'acp'
  const buttonLabel = !known && listSource !== 'disk'
    ? acp.label('读取并列出', 'Read and list')
    : loaded ? acp.label('刷新', 'Refresh') : acp.label('列出会话', 'List sessions')
  const showList = !cleared
  const hasCandidates = (caps?.cwds.length ?? 0) > 0
  const deleting = deletingSessionId !== undefined
  useEffect(() => {
    if (deleting || !hasCandidates) setDirMenuOpen(false)
  }, [deleting, hasCandidates])
  const filterTabs: Array<{ id: NativeSessionFilter; label: string; count: number }> = [
    { id: 'all', label: acp.label('全部', 'All'), count: counts.all },
    { id: 'deletable', label: acp.label('可清理', 'Deletable'), count: counts.deletable },
    { id: 'archived', label: acp.label('已归档', 'Archived'), count: counts.archived },
    { id: 'blocked', label: acp.label('占用中', 'In use / blocked'), count: counts.blocked },
  ]
  const visibleFilterTabs = filterTabs.filter(tab => tab.id === 'all' || tab.count > 0 || filter === tab.id)
  const listActionClass = !loaded && !cleared ? 'dwa-btn dwa-btn-primary' : 'dwa-btn'
  const hasUnsupportedState = supported === false || (known && !canList)

  // First mount happens on the tab's first entry (the parent gates it with
  // `sessionsEntered`), so there is no hidden-state early return here: once
  // mounted, the block stays mounted and keeps its draft/list state.
  return (
    <div className="dwa-native-sessions" role="region" aria-label={acp.label(`${agentName} 原生会话`, `${agentName} native sessions`)}>
      {showHeading && (
        <>
          <h3 className="dwa-subsection-title">{acp.label('原生会话', 'Native sessions')}</h3>
          <p className="dwa-hint">{acp.label('查看并清理该 Agent 保存在本地的会话；活跃对话受保护，已归档对话可解绑后删除。', 'Inspect and clean up sessions saved by this agent; active conversations stay protected, and archived ones can be unlinked and deleted.')}</p>
        </>
      )}
      {hasUnsupportedState ? (
        <>
          {agentSelector !== undefined && (
            <div className="dwa-native-sessions-toolbar">
              {agentSelector}
            </div>
          )}
          {supported === false ? (
            <p className="dwa-hint" role="status">{acp.label('当前宿主版本不支持原生会话管理。', 'This host version does not support native session management.')}</p>
          ) : (
            <p className="dwa-hint" role="status">{acp.label('该 Agent 未声明 session/list 能力。', 'This agent does not advertise the session/list capability.')}</p>
          )}
        </>
      ) : (
        <>
          <div className="dwa-native-sessions-toolbar">
            {agentSelector}
            <div className="dwa-ns-dir-combo">
              <input
                type="text"
                className="dwa-input dwa-input-mono dwa-ns-dir-input"
                aria-label={acp.label('工作目录', 'Working directory')}
                placeholder={acp.label('输入工作目录路径…', 'Enter working directory…')}
                disabled={deleting}
                value={cwd}
                onChange={event => { changeCwd(event.target.value) }}
              />
              {hasCandidates && (
                <button
                  type="button"
                  className="dwa-ns-dir-picker-btn"
                  aria-label={acp.label('候选工作目录', 'Candidate working directories')}
                  title={acp.label('选择候选工作目录', 'Pick a candidate working directory')}
                  aria-haspopup="menu"
                  aria-expanded={dirMenuOpen}
                  disabled={deleting}
                  onClick={event => {
                    setDirMenuAnchor(event.currentTarget)
                    setDirMenuOpen(current => !current)
                  }}
                >
                  <ChevronDownIcon />
                </button>
              )}
            </div>
            {dirMenuOpen && dirMenuAnchor !== null && (
              <AcpMenu
                model={{
                  title: acp.label('候选工作目录', 'Candidate working directories'),
                  sections: [{
                    id: 'cwds',
                    items: (caps?.cwds ?? []).map(candidate => ({
                      id: candidate,
                      label: candidate,
                      active: candidate === cwd,
                    })),
                  }],
                }}
                anchor={dirMenuAnchor}
                label={acp.label}
                onPick={picked => {
                  setDirMenuOpen(false)
                  if (picked !== cwd) changeCwd(picked)
                  dirMenuAnchor.focus()
                }}
                onClose={() => { setDirMenuOpen(false) }}
              />
            )}
            <button
              ref={listButtonRef}
              type="button"
              className={listActionClass}
              aria-busy={loading || undefined}
              disabled={loading || deleting}
              onClick={runList}
            >
              {buttonLabel}
            </button>
          </div>
          {showList && (error !== undefined || deleteError !== undefined || notice !== undefined) && (
            <div className="dwa-ns-feedback-stack">
              {error !== undefined && (
                <div className="dwa-deadline-warn is-danger dwa-ns-feedback" role="alert">
                  <span className="dwa-ns-feedback-text">{error}</span>
                </div>
              )}
              {deleteError !== undefined && (
                <div className="dwa-deadline-warn is-danger dwa-ns-feedback" role="alert">
                  <span className="dwa-ns-feedback-text">{deleteError}</span>
                </div>
              )}
              {notice !== undefined && (
                <div className="dwa-deadline-warn is-success dwa-ns-feedback" role="status">
                  <span className="dwa-ns-feedback-text">{notice}</span>
                  <button
                    type="button"
                    className="dwa-ns-feedback-close"
                    aria-label={acp.label('关闭提示', 'Dismiss notice')}
                    onClick={() => {
                      acp.clearAgentSessionNotice(agentId)
                      listButtonRef.current?.focus({ preventScroll: true })
                    }}
                  >
                    ✕
                  </button>
                </div>
              )}
            </div>
          )}
          {!showList && (
            <div className="dwa-ns-empty" role="status">
              <p className="dwa-hint">
                {acp.label(
                  `工作目录已更改，点击「${buttonLabel}」查看该目录的会话。`,
                  `Working directory changed. Click "${buttonLabel}" to load sessions for this directory.`,
                )}
              </p>
            </div>
          )}
          {showList && !loading && !loaded && error === undefined && (
            <div className="dwa-ns-empty" role="status">
              <p className="dwa-ns-empty-title">
                {acp.label(`点击「${buttonLabel}」读取会话`, `Click "${buttonLabel}" to load sessions`)}
              </p>
              <p className="dwa-hint">
                {acp.label(
                  '为避免自动启动智能体进程，这里仅在你点击后读取当前目录的会话记录。',
                  'To avoid starting agent processes automatically, sessions in this directory are loaded only when requested.',
                )}
              </p>
            </div>
          )}
          {showList && loading && <p className="dwa-hint dwa-ns-status" role="status">{acp.label('正在读取会话…', 'Loading sessions…')}</p>}
          {showList && !loading && loaded && items.length === 0 && (
            <div className="dwa-ns-empty" role="status">
              <p className="dwa-hint">{acp.label('该工作目录下没有原生会话。', 'No native sessions in this working directory.')}</p>
            </div>
          )}
          {showList && items.length > 0 && (
            <>
              <div className="dwa-ns-triage">
                <div className="dwa-ns-filters" role="group" aria-label={acp.label('按状态筛选', 'Filter by status')}>
                  {visibleFilterTabs.map(tab => (
                    <button
                      key={tab.id}
                      type="button"
                      className={filter === tab.id ? 'dwa-chip is-active' : 'dwa-chip'}
                      aria-pressed={filter === tab.id}
                      onClick={() => { setFilter(tab.id) }}
                    >
                      {`${tab.label} ${tab.count}`}
                    </button>
                  ))}
                </div>
                <input
                  type="search"
                  className="dwa-input dwa-ns-search"
                  aria-label={acp.label('筛选会话', 'Filter sessions')}
                  placeholder={acp.label('按标题或 ID 筛选…', 'Filter by title or ID…')}
                  value={searchQuery}
                  onChange={event => { setSearchQuery(event.target.value) }}
                />
              </div>
              {filteredItems.length === 0 ? (
                <div className="dwa-ns-empty">
                  <p className="dwa-hint" role="status">{acp.label('没有匹配的会话。', 'No matching sessions.')}</p>
                  <button
                    type="button"
                    className="dwa-btn dwa-btn-quiet"
                    onClick={() => { setFilter('all'); setSearchQuery('') }}
                  >
                    {acp.label('清除筛选', 'Clear filters')}
                  </button>
                </div>
              ) : (
                <ul className="dwa-agent-list dwa-native-sessions-list" aria-label={acp.label('原生会话列表', 'Native sessions list')}>
                  {filteredItems.map(item => {
                    const badge = ownerBadge(item.owner, acp)
                    const archivedAction = isArchivedDelete(item, canDelete)
                    const reason = blockReasonText(item, acp, canDelete)
                    const isConfirming = confirming === item.sessionId
                    const busy = deletingSessionId === item.sessionId
                    const showCwd = !sameSessionCwd(item.cwd, cwd)
                    const shortId = shortSessionId(item.sessionId)
                    const rowCopyOutcome = copyState?.id === item.sessionId ? copyState.outcome : undefined
                    const copyText = rowCopyOutcome === 'copied'
                      ? acp.label('已复制', 'Copied')
                      : rowCopyOutcome === 'denied'
                        ? acp.label('复制失败', 'Copy failed')
                        : item.title === undefined
                          ? acp.label('复制 ID', 'Copy ID')
                          : shortId
                    const copyLabel = rowCopyOutcome === 'copied'
                      ? acp.label(`已复制会话 ID ${item.sessionId}`, `Copied session ID ${item.sessionId}`)
                      : rowCopyOutcome === 'denied'
                        ? acp.label(`复制会话 ID 失败 ${item.sessionId}`, `Failed to copy session ID ${item.sessionId}`)
                        : acp.label(`复制会话 ID ${item.sessionId}`, `Copy session ID ${item.sessionId}`)
                    const formattedTime = item.updatedAt === undefined
                      ? undefined
                      : formatSessionUpdatedAt(item.updatedAt, (zh, en) => acp.label(zh, en))
                    return (
                      <li key={item.sessionId} className="dwa-agent-card dwa-native-session-row">
                        <div className="dwa-ns-row-main">
                          <div className="dwa-ns-row-info">
                            <div className="dwa-native-session-head">
                              <strong className="dwa-native-session-title">{item.title ?? item.sessionId}</strong>
                              {badge !== undefined && <span className={badge.className}>{badge.text}</span>}
                            </div>
                            <div className="dwa-ns-meta">
                              {formattedTime !== undefined && (
                                <span title={item.updatedAt}>{formattedTime}</span>
                              )}
                              <button
                                type="button"
                                className="dwa-ns-id-btn dwa-mono"
                                title={rowCopyOutcome === 'denied' ? acp.label('浏览器拒绝了剪贴板访问', 'Clipboard access was denied') : item.sessionId}
                                aria-label={copyLabel}
                                onClick={() => { copyId(item.sessionId) }}
                              >
                                {copyText}
                              </button>
                              {showCwd && (
                                <span className="dwa-mono dwa-ns-cwd" title={item.cwd}>{normalizeDisplayPath(item.cwd)}</span>
                              )}
                              {reason !== undefined && (
                                <span className="dwa-ns-block-reason">{reason}</span>
                              )}
                            </div>
                          </div>
                          {!isConfirming && (
                            <div className="dwa-ns-row-action">
                              <span
                                className={reason === undefined ? 'dwa-native-session-delete' : 'dwa-native-session-delete is-disabled'}
                                title={reason}
                              >
                                <button
                                  type="button"
                                  className="dwa-btn dwa-btn-danger dwa-ns-action-btn"
                                  disabled={reason !== undefined}
                                  title={reason}
                                  onClick={() => setConfirming(item.sessionId)}
                                >
                                  {archivedAction ? acp.label('解绑并删除', 'Unlink & delete') : acp.label('删除', 'Delete')}
                                </button>
                              </span>
                            </div>
                          )}
                        </div>
                        {isConfirming && (
                          <div className="dwa-native-session-confirm" role="group" aria-label={acp.label('确认删除原生会话', 'Confirm native session delete')}>
                            <p className="dwa-hint">{confirmCopy(item, deleteSource, acp, canDeleteArchivedDsh)}</p>
                            <div className="dwa-native-session-actions">
                              <button
                                type="button"
                                className="dwa-btn dwa-btn-danger"
                                aria-busy={busy || undefined}
                                disabled={busy}
                                onClick={() => {
                                  void acp.deleteAgentSession(
                                    agentId,
                                    item.sessionId,
                                    archivedAction ? { allowArchived: true } : undefined,
                                  )
                                }}
                              >
                                {archivedAction ? acp.label('确认解绑并删除', 'Confirm unlink & delete') : acp.label('确认删除', 'Confirm delete')}
                              </button>
                              {archivedAction && canDeleteArchivedDsh && (
                                <button
                                  type="button"
                                  className="dwa-btn dwa-btn-danger"
                                  aria-busy={busy || undefined}
                                  disabled={busy}
                                  title={acp.label('永久删除已归档 DSH 对话的聊天记录，无法恢复', 'Permanently deletes the archived DSH conversation history; this cannot be undone')}
                                  onClick={() => {
                                    void acp.deleteAgentSession(agentId, item.sessionId, {
                                      allowArchived: true,
                                      deleteArchivedDsh: true,
                                    })
                                  }}
                                >
                                  {acp.label('同时删除 DSH 已归档对话', 'Also delete archived DSH conversations')}
                                </button>
                              )}
                              <button type="button" className="dwa-btn" disabled={busy} onClick={() => setConfirming(undefined)}>
                                {acp.label('取消', 'Cancel')}
                              </button>
                            </div>
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
              <div className="dwa-ns-footer">
                <span className="dwa-hint">
                  {filteredItems.length === items.length
                    ? nextCursor !== undefined
                      ? acp.label(`已加载 ${items.length} 条`, `Loaded ${items.length}`)
                      : acp.label(`共 ${items.length} 条`, `${items.length} total`)
                    : acp.label(`显示 ${filteredItems.length} / ${items.length} 条`, `Showing ${filteredItems.length} of ${items.length}`)}
                </span>
                {nextCursor !== undefined && (
                  <button
                    type="button"
                    className="dwa-btn dwa-btn-secondary"
                    aria-busy={loadingMore || undefined}
                    disabled={loadingMore}
                    onClick={() => { void acp.listAgentSessions(agentId, { cwd }) }}
                  >
                    {loadingMore ? acp.label('正在加载…', 'Loading…') : acp.label('加载更多', 'Load more')}
                  </button>
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
