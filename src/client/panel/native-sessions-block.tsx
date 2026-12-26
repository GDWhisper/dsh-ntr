/**
 * The 「原生会话」 management block: list / page / delete an ACP agent's OWN
 * saved sessions (ACP `session/list` / `session/delete`), hosted inside the
 * top-level 「原生会话」 settings tab (`native-sessions-page.tsx`).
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
import { useEffect, useState } from 'react'
import type { AcpStore } from '../store.ts'
import type { NativeSessionDeleteSource, NativeSessionItemView, NativeSessionOwnerView } from '../../protocol.ts'
import { useUi } from './shared.ts'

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

/** Why a row cannot be deleted (the disabled button's `title`). */
function blockReasonTitle(item: NativeSessionItemView, acp: AcpStore, canDelete: boolean): string | undefined {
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
function confirmCopy(item: NativeSessionItemView, source: NativeSessionDeleteSource, acp: AcpStore): string {
  const archived = item.deleteBlockReason === 'owner_archived'
  const orphan = item.owner?.hostSession === 'absent'
  const suffix = archived
    ? acp.label(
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

export function NativeSessionsBlock({
  acp,
  agentId,
  agentName,
  active,
  showHeading = true,
}: {
  acp: AcpStore
  agentId: string
  agentName: string
  /** The tab is currently shown; entering it refreshes caps. */
  active: boolean
  /** Whether to render the block's own heading and intro line. */
  showHeading?: boolean
}) {
  const ui = useUi(acp)
  const entry = ui.agentSessions[agentId]
  const caps = entry?.caps
  const known = caps?.known === true
  const canList = caps?.canList === true
  const canDelete = caps?.canDelete === true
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
  const cwd = cwdDraft ?? cwdFromState

  // Every entry into the tab refreshes the memory-only capability read (never spawns).
  useEffect(() => {
    if (active) void acp.loadAgentSessionCaps(agentId)
  }, [active, agentId, acp])

  useEffect(() => {
    setCwdDraft(undefined)
    setCleared(false)
    setConfirming(undefined)
  }, [agentId])

  useEffect(() => {
    if (!active || confirming === undefined) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      // The request is on air: the confirmation stays put (its buttons are
      // disabled too), so Escape cannot hide an in-flight delete.
      if (deletingSessionId === confirming) return
      setConfirming(undefined)
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [active, confirming, deletingSessionId])

  // A row that disappeared (deleted / agent reset) closes its confirmation bar.
  useEffect(() => {
    if (confirming !== undefined && !items.some(item => item.sessionId === confirming)) setConfirming(undefined)
  }, [confirming, items])

  const changeCwd = (value: string): void => {
    setCwdDraft(value)
    setCleared(true)
    setConfirming(undefined)
  }

  const runList = (): void => {
    setCleared(false)
    setConfirming(undefined)
    void acp.listAgentSessions(agentId, { cwd, reset: true })
  }

  const listSource = caps?.listSource
  const deleteSource = caps?.deleteSource ?? 'acp'
  const buttonLabel = !known && listSource !== 'disk'
    ? acp.label('读取并列出', 'Read and list')
    : loaded ? acp.label('刷新', 'Refresh') : acp.label('列出会话', 'List sessions')
  const showList = !cleared

  // First mount happens on the tab's first entry (the parent gates it with
  // `sessionsEntered`), so there is no hidden-state early return here: once
  // mounted, the block stays mounted and keeps its draft/list state.
  return (
    <div className="dwa-native-sessions" role="region" aria-label={acp.label(`${agentName} 原生会话`, `${agentName} native sessions`)}>
      {showHeading && (
        <>
          <h3 className="dwa-subsection-title">{acp.label('原生会话', 'Native sessions')}</h3>
          <p className="dwa-hint">{acp.label('管理该 Agent 保存的会话；删除不会影响 DSH 对话。', 'Manage sessions saved by this agent; deleting them does not affect DSH conversations.')}</p>
        </>
      )}
      {supported === false ? (
        <p className="dwa-hint" role="status">{acp.label('当前宿主版本不支持原生会话管理。', 'This host version does not support native session management.')}</p>
      ) : known && !canList ? (
        <p className="dwa-hint" role="status">{acp.label('该 Agent 未声明 session/list 能力。', 'This agent does not advertise the session/list capability.')}</p>
      ) : (
        <>
          <div className="dwa-native-sessions-toolbar">
            <input
              type="text"
              className="dwa-input dwa-input-mono"
              aria-label={acp.label('工作目录', 'Working directory')}
              value={cwd}
              onChange={event => { changeCwd(event.target.value) }}
            />
            <select
              className="dwa-select"
              aria-label={acp.label('候选工作目录', 'Candidate working directories')}
              value={caps?.cwds.includes(cwd) === true ? cwd : ''}
              onChange={event => { if (event.target.value !== '') changeCwd(event.target.value) }}
            >
              <option value="">{acp.label('选择候选目录…', 'Pick a candidate directory…')}</option>
              {(caps?.cwds ?? []).map(candidate => (
                <option key={candidate} value={candidate}>{candidate}</option>
              ))}
            </select>
            <button
              type="button"
              className="dwa-btn"
              aria-busy={loading || undefined}
              disabled={loading}
              onClick={runList}
            >
              {buttonLabel}
            </button>
          </div>
          {showList && error !== undefined && <p className="dwa-error" role="alert">{error}</p>}
          {showList && deleteError !== undefined && <p className="dwa-error" role="alert">{deleteError}</p>}
          {showList && notice !== undefined && <p className="dwa-hint" role="status">{notice}</p>}
          {showList && loading && <p className="dwa-hint" role="status">{acp.label('正在读取会话…', 'Loading sessions…')}</p>}
          {showList && !loading && loaded && items.length === 0 && (
            <p className="dwa-hint" role="status">{acp.label('该工作目录下没有原生会话。', 'No native sessions in this working directory.')}</p>
          )}
          {showList && items.length > 0 && (
            <ul className="dwa-native-sessions-list" aria-label={acp.label('原生会话列表', 'Native sessions list')}>
              {items.map(item => {
                const badge = ownerBadge(item.owner, acp)
                const archivedAction = isArchivedDelete(item, canDelete)
                const reason = blockReasonTitle(item, acp, canDelete)
                const isConfirming = confirming === item.sessionId
                const busy = deletingSessionId === item.sessionId
                return (
                  <li key={item.sessionId} className="dwa-card dwa-native-session-row">
                    <div className="dwa-native-session-head">
                      <strong className="dwa-native-session-title">{item.title ?? item.sessionId}</strong>
                      {badge !== undefined && <span className={badge.className}>{badge.text}</span>}
                    </div>
                    <div className="dwa-hint dwa-mono">{item.sessionId}</div>
                    <div className="dwa-hint">{item.cwd}</div>
                    {item.updatedAt !== undefined && <div className="dwa-hint">{item.updatedAt}</div>}
                    {!isConfirming && (
                      <div className="dwa-native-session-actions">
                        <span
                          className={reason === undefined ? 'dwa-native-session-delete' : 'dwa-native-session-delete is-disabled'}
                          title={reason}
                        >
                          <button
                            type="button"
                            className="dwa-btn dwa-btn-danger"
                            disabled={reason !== undefined}
                            title={reason}
                            onClick={() => setConfirming(item.sessionId)}
                          >
                            {archivedAction ? acp.label('解绑并删除', 'Unlink & delete') : acp.label('删除', 'Delete')}
                          </button>
                        </span>
                      </div>
                    )}
                    {isConfirming && (
                      <div className="dwa-native-session-confirm" role="group" aria-label={acp.label('确认删除原生会话', 'Confirm native session delete')}>
                        <p className="dwa-hint">{confirmCopy(item, deleteSource, acp)}</p>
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
          {showList && nextCursor !== undefined && (
            <div className="dwa-native-session-actions">
              <button
                type="button"
                className="dwa-btn dwa-btn-secondary"
                aria-busy={loadingMore || undefined}
                disabled={loadingMore}
                onClick={() => { void acp.listAgentSessions(agentId, { cwd }) }}
              >
                {acp.label('加载更多', 'Load more')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
