/**
 * The 「会话管理」 block: list / filter / sort / bulk-delete an ACP agent's OWN
 * saved sessions (`session/list`, `session/delete`, `session/delete-batch`,
 * `session/archive-dsh`), hosted inside the top-level 「会话管理」 settings tab
 * (`native-sessions-page.tsx`).
 *
 * All data comes from `UiState.agentSessions` (owned by `NativeSessionsService`);
 * this component coordinates local triage state (cwd draft, all-directories
 * toggle, status/age filters, sort order, multi-select set, confirmations) and
 * delegates row rendering to `NativeSessionRow` and batch controls to
 * `NativeSessionsBulkBar`.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AcpStore } from '../store.ts'
import { AcpMenu, acpMenuOpen } from '../acp-menu.tsx'
import { ensureAcpStyle } from '../acp-ui.tsx'
import { copyTextToClipboard } from '../clipboard.ts'
import { useUi } from './shared.ts'
import {
  countSessionBuckets,
  filterNativeSessions,
  formatStorageBytes,
  isArchivedDelete,
  isRowSelectable,
  selectableRangeIds,
  sortNativeSessions,
  summarizeSelection,
  totalKnownSizeBytes,
  type NativeSessionAgeFilter,
  type NativeSessionFilter,
  type NativeSessionSort,
} from './native-sessions-helpers.ts'
import { NativeSessionsBulkBar } from './native-sessions-bulk-bar.tsx'
import { NativeSessionRow } from './native-sessions-row.tsx'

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
  onOpenDshSession,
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
  /** Optional host navigation callback to jump straight to a linked DSH conversation. */
  onOpenDshSession?: (dshSessionId: string) => void
}) {
  const ui = useUi(acp)
  ensureAcpStyle()
  const entry = ui.agentSessions[agentId]
  const caps = entry?.caps
  const known = caps?.known === true
  const canList = caps?.canList === true
  const canDelete = caps?.canDelete === true
  const canDeleteArchivedDsh = caps?.canDeleteArchivedDsh === true
  const canArchiveDsh = caps?.canArchiveDsh === true
  const supportsAllDirectories = caps?.supportsAllDirectories === true
  const supported = entry?.supported
  const loaded = entry?.loaded === true
  const loading = entry?.loading === true
  const loadingMore = entry?.loadingMore === true
  const loadingAll = entry?.loadingAll === true
  const items = entry?.items ?? []
  const cwdFromState = entry?.cwd ?? ''
  const allDirsFromState = entry?.allDirectories === true
  const deletingSessionId = entry?.deletingSessionId
  const batchState = entry?.batchDelete
  const archivingSessionId = entry?.archivingSessionId
  const error = entry?.error
  const deleteError = entry?.deleteError
  const notice = entry?.notice
  const nextCursor = entry?.nextCursor

  /** Local cwd draft; undefined = follow the store's cwd (caps default / last query). */
  const [cwdDraft, setCwdDraft] = useState<string | undefined>(undefined)
  /** Local all-directories draft; undefined = follow the store's mode. */
  const [allDirsDraft, setAllDirsDraft] = useState<boolean | undefined>(undefined)
  /** A cwd / scope edit invalidates the shown page until the next explicit list. */
  const [cleared, setCleared] = useState(false)
  /** The row whose inline confirmation bar is open. */
  const [confirming, setConfirming] = useState<string | undefined>(undefined)
  /** Whether the inline batch-delete confirmation bar is open. */
  const [batchConfirmOpen, setBatchConfirmOpen] = useState(false)
  /** Selected session ids for batch deletion. */
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set())
  /** Last clicked checkbox id for Shift+Click contiguous range selection. */
  const [lastSelectedAnchor, setLastSelectedAnchor] = useState<string | undefined>(undefined)
  /** Client-side triage filters, age cutoff, search query, and sort order. */
  const [filter, setFilter] = useState<NativeSessionFilter>('all')
  const [ageFilter, setAgeFilter] = useState<NativeSessionAgeFilter>('all')
  const [sort, setSort] = useState<NativeSessionSort>('newest')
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
  const allDirectories = allDirsDraft ?? allDirsFromState
  const globalBusy = deletingSessionId !== undefined || batchState !== undefined || archivingSessionId !== undefined || loadingAll

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      acp.nativeSessions.stopLoadAll(agentIdRef.current)
    }
  }, [acp])

  // Every entry into the tab refreshes the memory-only capability read (never spawns).
  useEffect(() => {
    if (active) void acp.loadAgentSessionCaps(agentId)
  }, [active, agentId, acp])

  useEffect(() => {
    setCwdDraft(undefined)
    setAllDirsDraft(undefined)
    setCleared(false)
    setConfirming(undefined)
    setBatchConfirmOpen(false)
    setSelectedIds(new Set())
    setLastSelectedAnchor(undefined)
    setFilter('all')
    setAgeFilter('all')
    setSort('newest')
    setSearchQuery('')
    setCopyState(undefined)
    setDirMenuOpen(false)
    return () => { acp.nativeSessions.stopLoadAll(agentId) }
  }, [agentId, acp])

  useEffect(() => {
    if (!active || (confirming === undefined && !batchConfirmOpen && batchState === undefined)) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || acpMenuOpen()) return
      // Consume Escape in capture phase so the host Settings dialog stays open
      // instead of closing behind the confirmation bar (or during an in-flight delete).
      event.preventDefault()
      event.stopPropagation()
      if (batchState !== undefined) return
      if (batchConfirmOpen) {
        setBatchConfirmOpen(false)
        return
      }
      if (deletingSessionId === confirming) return
      setConfirming(undefined)
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [active, confirming, batchConfirmOpen, deletingSessionId, batchState])

  const counts = useMemo(() => countSessionBuckets(items, canDelete), [items, canDelete])
  const filteredItems = useMemo(() => {
    const filtered = filterNativeSessions(items, filter, searchQuery, canDelete, ageFilter)
    return sortNativeSessions(filtered, sort)
  }, [items, filter, searchQuery, canDelete, ageFilter, sort])
  const totalSize = useMemo(() => totalKnownSizeBytes(items), [items])
  const hasAnySize = totalSize !== undefined
  const selection = useMemo(() => summarizeSelection(items, selectedIds, canDelete), [items, selectedIds, canDelete])
  const visibleSelectableIds = useMemo(
    () => filteredItems.filter(item => isRowSelectable(item, canDelete)).map(item => item.sessionId),
    [filteredItems, canDelete],
  )
  const allVisibleSelected = visibleSelectableIds.length > 0 && visibleSelectableIds.every(id => selectedIds.has(id))

  // Prune selection ids that vanished or became non-selectable (e.g. deleted or refreshed).
  useEffect(() => {
    if (selectedIds.size === 0) return
    const valid = new Set(items.filter(item => isRowSelectable(item, canDelete)).map(item => item.sessionId))
    let changed = false
    for (const id of selectedIds) {
      if (!valid.has(id)) { changed = true; break }
    }
    if (!changed) return
    const next = new Set<string>()
    for (const id of selectedIds) {
      if (valid.has(id)) next.add(id)
    }
    setSelectedIds(next)
    if (next.size === 0) setBatchConfirmOpen(false)
  }, [items, canDelete, selectedIds])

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
  }, [filter, counts.deletable, counts.orphan, counts.archived, counts.blocked])

  // If sort was `largest` but the agent reports no sizes, fall back cleanly to `newest`.
  useEffect(() => {
    if (sort === 'largest' && !hasAnySize) setSort('newest')
  }, [sort, hasAnySize])

  const invalidateForScopeChange = (): void => {
    acp.nativeSessions.stopLoadAll(agentId)
    setCleared(true)
    setConfirming(undefined)
    setBatchConfirmOpen(false)
    setSelectedIds(new Set())
    setLastSelectedAnchor(undefined)
    setFilter('all')
    setAgeFilter('all')
    setSearchQuery('')
  }

  const changeCwd = (value: string): void => {
    if (globalBusy) return
    setAllDirsDraft(false)
    setCwdDraft(value)
    invalidateForScopeChange()
  }

  const toggleAllDirectories = (): void => {
    if (globalBusy) return
    setDirMenuOpen(false)
    setAllDirsDraft(!allDirectories)
    invalidateForScopeChange()
  }

  const runList = (): void => {
    if (globalBusy) return
    acp.nativeSessions.stopLoadAll(agentId)
    setDirMenuOpen(false)
    setCleared(false)
    setConfirming(undefined)
    setBatchConfirmOpen(false)
    setSelectedIds(new Set())
    setLastSelectedAnchor(undefined)
    void acp.listAgentSessions(agentId, {
      ...(allDirectories ? { allDirectories: true } : { cwd }),
      reset: true,
    })
  }

  const copyId = (sessionId: string): void => {
    const ownerAgentId = agentId
    void copyTextToClipboard(sessionId).then(outcome => {
      if (!mountedRef.current || agentIdRef.current !== ownerAgentId) return
      setCopyState({ id: sessionId, outcome: outcome === 'copied' ? 'copied' : 'denied' })
    })
  }

  const toggleRowSelection = (sessionId: string, shiftKey: boolean): void => {
    if (globalBusy) return
    const next = new Set(selectedIds)
    const willSelect = !next.has(sessionId)
    if (shiftKey && lastSelectedAnchor !== undefined) {
      const range = selectableRangeIds(filteredItems, lastSelectedAnchor, sessionId, canDelete)
      for (const id of range) {
        if (willSelect) next.add(id)
        else next.delete(id)
      }
    } else if (willSelect) {
      next.add(sessionId)
    } else {
      next.delete(sessionId)
    }
    setSelectedIds(next)
    setLastSelectedAnchor(sessionId)
    if (next.size === 0) setBatchConfirmOpen(false)
  }

  const toggleAllVisible = (): void => {
    if (globalBusy) return
    const next = new Set(selectedIds)
    if (allVisibleSelected) {
      for (const id of visibleSelectableIds) next.delete(id)
    } else {
      for (const id of visibleSelectableIds) next.add(id)
    }
    setSelectedIds(next)
    if (next.size === 0) setBatchConfirmOpen(false)
  }

  const selectBucket = (bucket: 'deletable' | 'archived'): void => {
    if (globalBusy) return
    const next = new Set<string>()
    for (const item of items) {
      if (bucket === 'deletable' && item.deletable) next.add(item.sessionId)
      else if (bucket === 'archived' && isArchivedDelete(item, canDelete)) next.add(item.sessionId)
    }
    setSelectedIds(next)
    setConfirming(undefined)
    if (next.size === 0) setBatchConfirmOpen(false)
  }

  const clearSelection = (): void => {
    if (globalBusy) return
    setSelectedIds(new Set())
    setLastSelectedAnchor(undefined)
    setBatchConfirmOpen(false)
  }

  const runBatchDelete = (deleteArchivedDsh: boolean): void => {
    if (globalBusy || selection.total === 0) return
    acp.nativeSessions.stopLoadAll(agentId)
    const targetIds = [...selection.ids]
    const allowArchived = selection.archivedCount > 0
    const ownerAgentId = agentId
    setBatchConfirmOpen(false)
    setConfirming(undefined)
    void acp.nativeSessions.deleteSessionsBatch(agentId, targetIds, {
      ...(allowArchived ? { allowArchived: true } : {}),
      ...(allowArchived && deleteArchivedDsh ? { deleteArchivedDsh: true } : {}),
    }).then(outcome => {
      if (!mountedRef.current || agentIdRef.current !== ownerAgentId || outcome === undefined) return
      const keep = new Set<string>()
      // Keep failed and skipped items selected so the user can retry immediately.
      for (const f of outcome.failed) keep.add(f.sessionId)
      for (const id of outcome.skipped) keep.add(id)
      setSelectedIds(keep)
    })
  }

  const listSource = caps?.listSource
  const deleteSource = caps?.deleteSource ?? 'acp'
  const buttonLabel = !known && listSource !== 'disk'
    ? acp.label('读取并列出', 'Read and list')
    : loaded ? acp.label('刷新', 'Refresh') : acp.label('列出会话', 'List sessions')
  const showList = !cleared
  const hasCandidates = (caps?.cwds.length ?? 0) > 0
  useEffect(() => {
    if (globalBusy || !hasCandidates || allDirectories) setDirMenuOpen(false)
  }, [globalBusy, hasCandidates, allDirectories])
  const filterTabs: Array<{ id: NativeSessionFilter; label: string; count: number }> = [
    { id: 'all', label: acp.label('全部', 'All'), count: counts.all },
    { id: 'deletable', label: acp.label('可清理', 'Deletable'), count: counts.deletable },
    { id: 'orphan', label: acp.label('残留', 'Orphans'), count: counts.orphan },
    { id: 'archived', label: acp.label('已归档', 'Archived'), count: counts.archived },
    { id: 'blocked', label: acp.label('占用中', 'In use / blocked'), count: counts.blocked },
  ]
  const visibleFilterTabs = filterTabs.filter(tab => tab.id === 'all' || tab.count > 0 || filter === tab.id)
  const hasUnsupportedState = supported === false || (known && !canList)
  /* The list action lives inside the card that names it — the not-yet-loaded
     prompt and the "scope changed" prompt — so the instruction and the button
     are one unit. It only joins the toolbar once a page is on screen, or after
     a failed first list, which leaves no card to host it. */
  const listButtonInCard = !showList || (!loaded && error === undefined)
  const listButton = (
    <button
      ref={listButtonRef}
      type="button"
      // In the card it is that card's call to action; in the toolbar it stays
      // prominent only while nothing has been listed yet (a failed first list).
      className={listButtonInCard || !loaded ? 'dwa-btn dwa-btn-primary' : 'dwa-btn'}
      aria-busy={loading || undefined}
      disabled={loading || globalBusy}
      onClick={runList}
    >
      {buttonLabel}
    </button>
  )
  /* One card hosts the action, so the button keeps its DOM node across a cwd
     edit: the prompt rewrites itself, the control is not rebuilt. */
  const listCardTitle = (): string => {
    if (!showList) {
      return allDirectories
        ? acp.label(
            `已切换为全部目录，点击「${buttonLabel}」扫描所有项目的会话。`,
            `Switched to all directories. Click "${buttonLabel}" to scan sessions across projects.`,
          )
        : acp.label(
            `工作目录已更改，点击「${buttonLabel}」查看该目录的会话。`,
            `Working directory changed. Click "${buttonLabel}" to load sessions for this directory.`,
          )
    }
    if (loading) return acp.label('正在读取会话…', 'Loading sessions…')
    return acp.label(`点击「${buttonLabel}」读取会话`, `Click "${buttonLabel}" to load sessions`)
  }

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
            <div className={allDirectories ? 'dwa-ns-dir-combo is-all-dirs' : 'dwa-ns-dir-combo'}>
              <input
                type="text"
                className="dwa-input dwa-input-mono dwa-ns-dir-input"
                aria-label={acp.label('工作目录', 'Working directory')}
                placeholder={allDirectories ? acp.label('全部目录（跨项目扫描）', 'All directories (cross-project)') : acp.label('输入工作目录路径…', 'Enter working directory…')}
                disabled={globalBusy || allDirectories}
                value={allDirectories ? '' : cwd}
                onChange={event => { changeCwd(event.target.value) }}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !loading && !globalBusy) {
                    event.preventDefault()
                    runList()
                  }
                }}
              />
              {hasCandidates && !allDirectories && (
                <button
                  type="button"
                  className="dwa-ns-dir-picker-btn"
                  aria-label={acp.label('候选工作目录', 'Candidate working directories')}
                  title={acp.label('选择候选工作目录', 'Pick a candidate working directory')}
                  aria-haspopup="menu"
                  aria-expanded={dirMenuOpen}
                  disabled={globalBusy}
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
            {supportsAllDirectories && (
              <button
                type="button"
                className={allDirectories ? 'dwa-chip is-active dwa-ns-all-dirs-btn' : 'dwa-chip dwa-ns-all-dirs-btn'}
                aria-pressed={allDirectories}
                disabled={globalBusy}
                title={acp.label('切换是否跨全部工作目录列出原生会话', 'Toggle listing native sessions across all working directories')}
                onClick={toggleAllDirectories}
              >
                {acp.label('全部目录', 'All directories')}
              </button>
            )}
            {!listButtonInCard && listButton}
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
          {listButtonInCard && (
            <div className="dwa-ns-empty">
              <p className="dwa-ns-empty-title" role="status">
                {listCardTitle()}
              </p>
              {showList && !loading && (
                <p className="dwa-hint">
                  {acp.label(
                    '为避免自动启动智能体进程，这里仅在你点击后读取当前目录的会话记录。',
                    'To avoid starting agent processes automatically, sessions in this directory are loaded only when requested.',
                  )}
                </p>
              )}
              {listButton}
            </div>
          )}
          {showList && loading && loaded && <p className="dwa-hint dwa-ns-status" role="status">{acp.label('正在读取会话…', 'Loading sessions…')}</p>}
          {showList && !loading && loaded && items.length === 0 && (
            <div className="dwa-ns-empty" role="status">
              <p className="dwa-hint">
                {allDirectories
                  ? acp.label('没有找到任何原生会话。', 'No native sessions found.')
                  : acp.label('该工作目录下没有原生会话。', 'No native sessions in this working directory.')}
              </p>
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
                <div className="dwa-ns-triage-right">
                  <select
                    className="dwa-select dwa-ns-compact-select"
                    aria-label={acp.label('按时间筛选', 'Filter by age')}
                    value={ageFilter}
                    onChange={event => { setAgeFilter(event.target.value as NativeSessionAgeFilter) }}
                  >
                    <option value="all">{acp.label('全部时间', 'Any time')}</option>
                    <option value="7d">{acp.label('7 天前', 'Older than 7d')}</option>
                    <option value="30d">{acp.label('30 天前', 'Older than 30d')}</option>
                  </select>
                  <select
                    className="dwa-select dwa-ns-compact-select"
                    aria-label={acp.label('排序方式', 'Sort order')}
                    value={sort}
                    onChange={event => { setSort(event.target.value as NativeSessionSort) }}
                  >
                    <option value="newest">{acp.label('最近更新', 'Newest first')}</option>
                    <option value="oldest">{acp.label('最早更新', 'Oldest first')}</option>
                    <option value="title">{acp.label('按标题', 'Title A–Z')}</option>
                    {hasAnySize && <option value="largest">{acp.label('按体积', 'Largest first')}</option>}
                  </select>
                  <div className="dwa-ns-search-wrap">
                    <input
                      type="search"
                      className="dwa-input dwa-ns-search"
                      aria-label={acp.label('筛选会话', 'Filter sessions')}
                      placeholder={acp.label('按标题、ID 或目录筛选…', 'Filter by title, ID, or path…')}
                      value={searchQuery}
                      onChange={event => { setSearchQuery(event.target.value) }}
                    />
                    {searchQuery !== '' && (
                      <button
                        type="button"
                        className="dwa-ns-search-clear"
                        aria-label={acp.label('清空搜索', 'Clear search')}
                        onClick={() => { setSearchQuery('') }}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>
              </div>
              <NativeSessionsBulkBar
                acp={acp}
                canDelete={canDelete}
                canDeleteArchivedDsh={canDeleteArchivedDsh}
                deleteSource={deleteSource}
                visibleSelectableCount={visibleSelectableIds.length}
                allVisibleSelected={allVisibleSelected}
                deletableTotalCount={counts.deletable}
                archivedTotalCount={counts.archived}
                selection={selection}
                confirmOpen={batchConfirmOpen}
                batchState={batchState}
                globalBusy={globalBusy}
                onToggleAllVisible={toggleAllVisible}
                onSelectBucket={selectBucket}
                onClearSelection={clearSelection}
                onOpenConfirm={() => { setConfirming(undefined); setBatchConfirmOpen(true) }}
                onCloseConfirm={() => { setBatchConfirmOpen(false) }}
                onConfirmDelete={runBatchDelete}
                onStopBatch={() => { acp.nativeSessions.stopBatchDelete(agentId) }}
              />
              {filteredItems.length === 0 ? (
                <div className="dwa-ns-empty">
                  <p className="dwa-hint" role="status">{acp.label('没有匹配的会话。', 'No matching sessions.')}</p>
                  <button
                    type="button"
                    className="dwa-btn dwa-btn-quiet"
                    onClick={() => { setFilter('all'); setAgeFilter('all'); setSearchQuery('') }}
                  >
                    {acp.label('清除筛选', 'Clear filters')}
                  </button>
                </div>
              ) : (
                <ul className="dwa-agent-list dwa-native-sessions-list" aria-label={acp.label('原生会话列表', 'Native sessions list')}>
                  {filteredItems.map(item => (
                    <NativeSessionRow
                      key={item.sessionId}
                      acp={acp}
                      agentId={agentId}
                      item={item}
                      cwd={cwd}
                      allDirectories={allDirectories}
                      canDelete={canDelete}
                      canDeleteArchivedDsh={canDeleteArchivedDsh}
                      canArchiveDsh={canArchiveDsh}
                      deleteSource={deleteSource}
                      selected={selectedIds.has(item.sessionId)}
                      isConfirming={confirming === item.sessionId}
                      busy={deletingSessionId === item.sessionId}
                      archiving={archivingSessionId === item.sessionId}
                      globalBusy={globalBusy}
                      copyOutcome={copyState?.id === item.sessionId ? copyState.outcome : undefined}
                      onToggleSelect={toggleRowSelection}
                      onCopyId={copyId}
                      onRequestConfirm={id => { setBatchConfirmOpen(false); setConfirming(id) }}
                      onCancelConfirm={() => { setConfirming(undefined) }}
                      onOpenDshSession={onOpenDshSession}
                      onArchiveDsh={id => { void acp.nativeSessions.archiveLinkedDsh(agentId, id) }}
                    />
                  ))}
                </ul>
              )}
              <div className="dwa-ns-footer">
                <span className="dwa-hint">
                  {(() => {
                    const sizeSuffix = totalSize === undefined ? '' : acp.label(` · 共约 ${formatStorageBytes(totalSize)}`, ` · ~${formatStorageBytes(totalSize)}`)
                    if (filteredItems.length === items.length) {
                      return (nextCursor !== undefined
                        ? acp.label(`已加载 ${items.length} 条`, `Loaded ${items.length}`)
                        : acp.label(`共 ${items.length} 条`, `${items.length} total`)) + sizeSuffix
                    }
                    return acp.label(`显示 ${filteredItems.length} / ${items.length} 条`, `Showing ${filteredItems.length} of ${items.length}`) + sizeSuffix
                  })()}
                </span>
                {nextCursor !== undefined && (
                  <div className="dwa-ns-footer-actions">
                    <button
                      type="button"
                      className="dwa-btn dwa-btn-secondary"
                      aria-busy={(loadingMore && !loadingAll) || undefined}
                      disabled={loadingMore || loadingAll || globalBusy}
                      onClick={() => { void acp.listAgentSessions(agentId, allDirectories ? { allDirectories: true } : { cwd }) }}
                    >
                      {loadingMore && !loadingAll ? acp.label('正在加载…', 'Loading…') : acp.label('加载更多', 'Load more')}
                    </button>
                    {loadingAll ? (
                      <button
                        type="button"
                        className="dwa-btn"
                        onClick={() => { acp.nativeSessions.stopLoadAll(agentId) }}
                      >
                        {acp.label('停止加载', 'Stop loading')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="dwa-btn dwa-btn-quiet"
                        disabled={loadingMore || globalBusy}
                        onClick={() => { void acp.nativeSessions.loadAll(agentId) }}
                      >
                        {acp.label('加载全部', 'Load all')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
