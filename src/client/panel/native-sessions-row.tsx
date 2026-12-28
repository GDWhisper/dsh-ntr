/**
 * One native session row inside the 「会话管理」 list, extracted from
 * `native-sessions-block.tsx` so row rendering (selection checkbox, linked
 * DSH jump/archive buttons, size & preview snippet, inline delete confirmation)
 * stays clean and well within the file-size gate.
 */
import type { MouseEvent } from 'react'
import type { AcpStore } from '../store.ts'
import type { NativeSessionDeleteSource, NativeSessionItemView, NativeSessionLinkedDshView, NativeSessionOwnerView } from '../../protocol.ts'
import {
  formatSessionUpdatedAt,
  formatStorageBytes,
  isArchivedDelete,
  isRowSelectable,
  normalizeDisplayPath,
  sameSessionCwd,
  shortSessionId,
} from './native-sessions-helpers.ts'

/** Ownership badge for one listed row (undefined = no local reference). */
export function ownerBadge(owner: NativeSessionOwnerView | undefined, acp: AcpStore): { text: string; className: string } | undefined {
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

/** Why a row cannot be deleted (shown inline on the row AND on the disabled button's `title`). */
export function blockReasonText(item: NativeSessionItemView, acp: AcpStore, canDelete: boolean): string | undefined {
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
export function confirmCopy(item: NativeSessionItemView, source: NativeSessionDeleteSource, acp: AcpStore, canDeleteArchivedDsh: boolean): string {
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

function linkedDshLabel(link: NativeSessionLinkedDshView): string {
  const trimmed = link.title?.trim() ?? ''
  if (trimmed === '') return shortSessionId(link.dshSessionId)
  const chars = Array.from(trimmed)
  return chars.length <= 28 ? trimmed : `${chars.slice(0, 28).join('')}…`
}

export interface NativeSessionRowProps {
  acp: AcpStore
  agentId: string
  item: NativeSessionItemView
  cwd: string
  allDirectories: boolean
  canDelete: boolean
  canDeleteArchivedDsh: boolean
  canArchiveDsh: boolean
  deleteSource: NativeSessionDeleteSource
  selected: boolean
  isConfirming: boolean
  busy: boolean
  archiving: boolean
  globalBusy: boolean
  copyOutcome?: 'copied' | 'denied'
  onToggleSelect: (sessionId: string, shiftKey: boolean) => void
  onCopyId: (sessionId: string) => void
  onRequestConfirm: (sessionId: string) => void
  onCancelConfirm: () => void
  onOpenDshSession?: (dshSessionId: string) => void
  onArchiveDsh: (sessionId: string) => void
}

export function NativeSessionRow(props: NativeSessionRowProps) {
  const {
    acp,
    agentId,
    item,
    cwd,
    allDirectories,
    canDelete,
    canDeleteArchivedDsh,
    canArchiveDsh,
    deleteSource,
    selected,
    isConfirming,
    busy,
    archiving,
    globalBusy,
    copyOutcome,
    onToggleSelect,
    onCopyId,
    onRequestConfirm,
    onCancelConfirm,
    onOpenDshSession,
    onArchiveDsh,
  } = props
  const badge = ownerBadge(item.owner, acp)
  const archivedAction = isArchivedDelete(item, canDelete)
  const selectable = isRowSelectable(item, canDelete)
  const reason = blockReasonText(item, acp, canDelete)
  const showCwd = allDirectories || !sameSessionCwd(item.cwd, cwd)
  const shortId = shortSessionId(item.sessionId)
  const copyText = copyOutcome === 'copied'
    ? acp.label('已复制', 'Copied')
    : copyOutcome === 'denied'
      ? acp.label('复制失败', 'Copy failed')
      : item.title === undefined
        ? acp.label('复制 ID', 'Copy ID')
        : shortId
  const copyLabel = copyOutcome === 'copied'
    ? acp.label(`已复制会话 ID ${item.sessionId}`, `Copied session ID ${item.sessionId}`)
    : copyOutcome === 'denied'
      ? acp.label(`复制会话 ID 失败 ${item.sessionId}`, `Failed to copy session ID ${item.sessionId}`)
      : acp.label(`复制会话 ID ${item.sessionId}`, `Copy session ID ${item.sessionId}`)
  const formattedTime = item.updatedAt === undefined
    ? undefined
    : formatSessionUpdatedAt(item.updatedAt, (zh, en) => acp.label(zh, en))
  const linkedVisible = (item.owner?.linkedDshSessions ?? []).filter(link => link.state !== 'absent')
  const canArchiveThis = canArchiveDsh && item.deleteBlockReason === 'owner_present' && linkedVisible.some(link => link.state === 'present')
  const titleDisplay = item.title ?? item.sessionId
  const showPreview = item.preview !== undefined && item.preview !== '' && item.preview !== item.title

  const handleCheckClick = (event: MouseEvent<HTMLInputElement>): void => {
    onToggleSelect(item.sessionId, event.shiftKey)
  }

  return (
    <li className={selected ? 'dwa-agent-card dwa-native-session-row is-selected' : 'dwa-agent-card dwa-native-session-row'}>
      <div className="dwa-ns-row-main">
        {canDelete && (
          <label
            className={selectable ? 'dwa-ns-check-wrap' : 'dwa-ns-check-wrap is-disabled'}
            title={selectable ? acp.label('勾选用于批量删除', 'Select for batch delete') : reason}
          >
            <input
              type="checkbox"
              className="dwa-ns-checkbox"
              aria-label={acp.label(`选择会话 ${titleDisplay}`, `Select session ${titleDisplay}`)}
              checked={selected}
              disabled={!selectable || globalBusy}
              onChange={() => { /* handled in onClick to capture shiftKey */ }}
              onClick={handleCheckClick}
            />
          </label>
        )}
        <div className="dwa-ns-row-info">
          <div className="dwa-native-session-head">
            <strong className="dwa-native-session-title">{titleDisplay}</strong>
            {badge !== undefined && <span className={badge.className}>{badge.text}</span>}
          </div>
          {showPreview && (
            <p className="dwa-ns-preview" title={item.preview}>{item.preview}</p>
          )}
          <div className="dwa-ns-meta">
            {formattedTime !== undefined && (
              <span title={item.updatedAt}>{formattedTime}</span>
            )}
            {item.sizeBytes !== undefined && (
              <span className="dwa-mono dwa-ns-size" title={acp.label(`约 ${item.sizeBytes} 字节`, `~${item.sizeBytes} bytes`)}>
                {formatStorageBytes(item.sizeBytes)}
              </span>
            )}
            <button
              type="button"
              className="dwa-ns-id-btn dwa-mono"
              title={copyOutcome === 'denied' ? acp.label('浏览器拒绝了剪贴板访问', 'Clipboard access was denied') : item.sessionId}
              aria-label={copyLabel}
              onClick={() => { onCopyId(item.sessionId) }}
            >
              {copyText}
            </button>
            {showCwd && (
              <span className="dwa-mono dwa-ns-cwd" title={item.cwd}>{normalizeDisplayPath(item.cwd)}</span>
            )}
            {linkedVisible.map(link => (
              onOpenDshSession !== undefined && (link.state === 'live' || link.state === 'present') ? (
                <button
                  key={link.dshSessionId}
                  type="button"
                  className="dwa-ns-link-btn"
                  title={acp.label(`打开关联对话：${link.title ?? link.dshSessionId}`, `Open linked conversation: ${link.title ?? link.dshSessionId}`)}
                  onClick={() => { onOpenDshSession(link.dshSessionId) }}
                >
                  {acp.label(`对话：${linkedDshLabel(link)}`, `Chat: ${linkedDshLabel(link)}`)}
                </button>
              ) : (
                <span
                  key={link.dshSessionId}
                  className="dwa-ns-link-tag"
                  title={link.title ?? link.dshSessionId}
                >
                  {acp.label(`对话：${linkedDshLabel(link)}`, `Chat: ${linkedDshLabel(link)}`)}
                </span>
              )
            ))}
            {reason !== undefined && (
              <span className="dwa-ns-block-reason">{reason}</span>
            )}
          </div>
        </div>
        {!isConfirming && (
          <div className="dwa-ns-row-action">
            {canArchiveThis && (
              <button
                type="button"
                className="dwa-btn dwa-ns-action-btn"
                aria-busy={archiving || undefined}
                disabled={globalBusy}
                title={acp.label('归档对应的 DSH 对话，归档后即可解绑并删除此原生会话', 'Archive the linked DSH conversation so this native session can be unlinked & deleted')}
                onClick={() => { onArchiveDsh(item.sessionId) }}
              >
                {archiving ? acp.label('归档中…', 'Archiving…') : acp.label('归档对话', 'Archive chat')}
              </button>
            )}
            <span
              className={reason === undefined ? 'dwa-native-session-delete' : 'dwa-native-session-delete is-disabled'}
              title={reason}
            >
              <button
                type="button"
                className="dwa-btn dwa-btn-danger dwa-ns-action-btn"
                disabled={reason !== undefined || globalBusy}
                title={reason}
                onClick={() => onRequestConfirm(item.sessionId)}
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
            <button type="button" className="dwa-btn" disabled={busy} onClick={onCancelConfirm}>
              {acp.label('取消', 'Cancel')}
            </button>
          </div>
        </div>
      )}
    </li>
  )
}
