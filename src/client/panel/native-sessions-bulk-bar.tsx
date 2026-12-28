/**
 * Batch selection toolbar & inline batch-delete confirmation bar for the
 * 「会话管理」 page.
 *
 * Keeps multi-select shortcuts (select visible / select all deletable / select
 * all archived / clear), live batch progress + stop control, and the inline
 * confirmation bar cohesive and out of `native-sessions-block.tsx`.
 */
import type { AcpStore } from '../store.ts'
import type { NativeSessionDeleteSource } from '../../protocol.ts'
import type { AgentSessionsUiState } from '../store/state.ts'
import { formatStorageBytes, type SelectionBreakdown } from './native-sessions-helpers.ts'

export interface NativeSessionsBulkBarProps {
  acp: AcpStore
  canDelete: boolean
  canDeleteArchivedDsh: boolean
  deleteSource: NativeSessionDeleteSource
  visibleSelectableCount: number
  allVisibleSelected: boolean
  deletableTotalCount: number
  archivedTotalCount: number
  selection: SelectionBreakdown
  confirmOpen: boolean
  batchState: AgentSessionsUiState['batchDelete']
  globalBusy: boolean
  onToggleAllVisible: () => void
  onSelectBucket: (bucket: 'deletable' | 'archived') => void
  onClearSelection: () => void
  onOpenConfirm: () => void
  onCloseConfirm: () => void
  onConfirmDelete: (deleteArchivedDsh: boolean) => void
  onStopBatch: () => void
}

function batchConfirmCopy(
  selection: SelectionBreakdown,
  source: NativeSessionDeleteSource,
  canDeleteArchivedDsh: boolean,
  acp: AcpStore,
): string {
  const partsZh: string[] = []
  const partsEn: string[] = []
  if (selection.deletableCount > 0) {
    partsZh.push(`${selection.deletableCount} 条可清理`)
    partsEn.push(`${selection.deletableCount} deletable`)
  }
  if (selection.archivedCount > 0) {
    partsZh.push(`${selection.archivedCount} 条已归档`)
    partsEn.push(`${selection.archivedCount} archived`)
  }
  const sizeNoteZh = selection.knownSizeBytes > 0 ? `（约 ${formatStorageBytes(selection.knownSizeBytes)}）` : ''
  const sizeNoteEn = selection.knownSizeBytes > 0 ? ` (~${formatStorageBytes(selection.knownSizeBytes)})` : ''
  const backendZh = source === 'cli'
    ? '将通过 agy 官方命令批量删除'
    : source === 'disk'
      ? '将直接从磁盘批量删除'
      : '将从 Agent 会话列表批量移除'
  const backendEn = source === 'cli'
    ? 'Will delete via agy\'s official command'
    : source === 'disk'
      ? 'Will delete directly from disk'
      : 'Will remove from the agent session list'
  const archivedSuffixZh = selection.archivedCount > 0
    ? canDeleteArchivedDsh
      ? '。已归档项默认仅解绑并保留 DSH 对话；选择「同时删除 DSH 已归档对话」将永久删除其聊天记录。'
      : '。已归档项会解除绑定，DSH 已归档对话本身保留。'
    : '，不影响 DSH 对话。'
  const archivedSuffixEn = selection.archivedCount > 0
    ? canDeleteArchivedDsh
      ? '. Archived rows unlink by default and keep DSH conversations; "Also delete archived DSH conversations" permanently deletes their chat history.'
      : '. Archived rows will be unlinked while keeping DSH conversations.'
    : '; DSH conversations are untouched.'
  return acp.label(
    `${backendZh} ${partsZh.join(' + ')} 会话${sizeNoteZh}${archivedSuffixZh}`,
    `${backendEn} ${partsEn.join(' + ')} session(s)${sizeNoteEn}${archivedSuffixEn}`,
  )
}

export function NativeSessionsBulkBar(props: NativeSessionsBulkBarProps) {
  const {
    acp,
    canDelete,
    canDeleteArchivedDsh,
    deleteSource,
    visibleSelectableCount,
    allVisibleSelected,
    deletableTotalCount,
    archivedTotalCount,
    selection,
    confirmOpen,
    batchState,
    globalBusy,
    onToggleAllVisible,
    onSelectBucket,
    onClearSelection,
    onOpenConfirm,
    onCloseConfirm,
    onConfirmDelete,
    onStopBatch,
  } = props

  if (!canDelete) return null
  if (visibleSelectableCount === 0 && selection.total === 0 && deletableTotalCount === 0 && archivedTotalCount === 0 && batchState === undefined) {
    return null
  }

  const running = batchState !== undefined

  return (
    <div className="dwa-ns-bulk-stack">
      <div className="dwa-ns-bulk-bar" role="region" aria-label={acp.label('批量操作', 'Batch actions')}>
        <div className="dwa-ns-bulk-left">
          {visibleSelectableCount > 0 && (
            <label className="dwa-ns-select-all">
              <input
                type="checkbox"
                className="dwa-ns-checkbox"
                checked={allVisibleSelected}
                disabled={globalBusy}
                onChange={onToggleAllVisible}
              />
              <span>{acp.label(`全选当前 (${visibleSelectableCount})`, `Select shown (${visibleSelectableCount})`)}</span>
            </label>
          )}
          {deletableTotalCount > 0 && (
            <button
              type="button"
              className="dwa-btn dwa-btn-quiet dwa-ns-bulk-quick"
              disabled={globalBusy}
              onClick={() => { onSelectBucket('deletable') }}
            >
              {acp.label(`选中可清理 (${deletableTotalCount})`, `Select deletable (${deletableTotalCount})`)}
            </button>
          )}
          {archivedTotalCount > 0 && (
            <button
              type="button"
              className="dwa-btn dwa-btn-quiet dwa-ns-bulk-quick"
              disabled={globalBusy}
              onClick={() => { onSelectBucket('archived') }}
            >
              {acp.label(`选中已归档 (${archivedTotalCount})`, `Select archived (${archivedTotalCount})`)}
            </button>
          )}
        </div>
        <div className="dwa-ns-bulk-right">
          {running ? (
            <>
              <span className="dwa-hint dwa-ns-bulk-progress" role="status">
                {batchState.stopping
                  ? acp.label(`正在停止… (${batchState.completed}/${batchState.total})`, `Stopping… (${batchState.completed}/${batchState.total})`)
                  : acp.label(`正在删除 ${batchState.completed}/${batchState.total}…`, `Deleting ${batchState.completed}/${batchState.total}…`)}
              </span>
              <button
                type="button"
                className="dwa-btn dwa-ns-action-btn"
                disabled={batchState.stopping === true}
                onClick={onStopBatch}
              >
                {acp.label('停止剩余', 'Stop remaining')}
              </button>
            </>
          ) : selection.total > 0 ? (
            <>
              <span className="dwa-hint dwa-ns-bulk-count">
                {selection.knownSizeBytes > 0
                  ? acp.label(
                      `已选 ${selection.total} 条（约 ${formatStorageBytes(selection.knownSizeBytes)}）`,
                      `${selection.total} selected (~${formatStorageBytes(selection.knownSizeBytes)})`,
                    )
                  : acp.label(`已选 ${selection.total} 条`, `${selection.total} selected`)}
              </span>
              <button
                type="button"
                className="dwa-btn dwa-btn-quiet dwa-ns-action-btn"
                disabled={globalBusy}
                onClick={onClearSelection}
              >
                {acp.label('清空选择', 'Clear')}
              </button>
              <button
                type="button"
                className="dwa-btn dwa-btn-danger dwa-ns-action-btn"
                disabled={globalBusy}
                onClick={onOpenConfirm}
              >
                {acp.label(`批量删除 (${selection.total})`, `Delete selected (${selection.total})`)}
              </button>
            </>
          ) : null}
        </div>
      </div>
      {confirmOpen && !running && selection.total > 0 && (
        <div className="dwa-native-session-confirm" role="group" aria-label={acp.label('确认批量删除原生会话', 'Confirm batch native session delete')}>
          <p className="dwa-hint">{batchConfirmCopy(selection, deleteSource, canDeleteArchivedDsh, acp)}</p>
          <div className="dwa-native-session-actions">
            <button
              type="button"
              className="dwa-btn dwa-btn-danger"
              disabled={globalBusy}
              onClick={() => { onConfirmDelete(false) }}
            >
              {selection.archivedCount > 0
                ? acp.label(`确认删除 ${selection.total} 条（仅解绑已归档）`, `Confirm delete ${selection.total} (unlink archived only)`)
                : acp.label(`确认删除 ${selection.total} 条`, `Confirm delete ${selection.total}`)}
            </button>
            {selection.archivedCount > 0 && canDeleteArchivedDsh && (
              <button
                type="button"
                className="dwa-btn dwa-btn-danger"
                disabled={globalBusy}
                title={acp.label('永久删除所选已归档项对应的 DSH 对话记录，无法恢复', 'Permanently deletes the archived DSH conversations for selected archived rows; this cannot be undone')}
                onClick={() => { onConfirmDelete(true) }}
              >
                {acp.label('确认删除并同时删除 DSH 已归档对话', 'Delete & also remove archived DSH conversations')}
              </button>
            )}
            <button type="button" className="dwa-btn" disabled={globalBusy} onClick={onCloseConfirm}>
              {acp.label('取消', 'Cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
