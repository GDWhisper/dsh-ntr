/**
 * Pure formatting and batch-delete/load-all helpers for `NativeSessionsService`.
 *
 * Kept separate from `src/client/store/session-admin.ts` so both files stay
 * cohesive and well below the file-size threshold.
 */

import type { AgentSessionDeleteBatchFailure, NativeSessionDeleteSource } from '../../protocol.ts'

export interface BatchDeleteOutcome {
  deleted: string[]
  failed: AgentSessionDeleteBatchFailure[]
  /** Ids never attempted because the user stopped or a request-level error aborted remaining chunks. */
  skipped: string[]
  stopped: boolean
  cleanedOrphans: number
  unlinkedArchived: number
  deletedArchivedDshCount: number
  freedBytes: number
  cleanupErrors: string[]
}

/** Format a byte size cleanly for notices and row metadata. */
export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function compactBatchId(sessionId: string): string {
  return sessionId.length <= 12 ? sessionId : `${sessionId.slice(0, 8)}…`
}

/** Build the summary notice + optional error banner for a completed/stopped batch delete. */
export function formatBatchDeleteSummary(
  outcome: BatchDeleteOutcome,
  deleteSource: NativeSessionDeleteSource,
  label: (zh: string, en: string) => string,
): { notice?: string; error?: string } {
  const deletedCount = outcome.deleted.length
  const failedCount = outcome.failed.length
  const skippedCount = outcome.skipped.length
  const zhParts: string[] = []
  const enParts: string[] = []
  if (deletedCount > 0) {
    if (deleteSource === 'cli') {
      zhParts.push(`已通过 agy 官方命令批量删除 ${deletedCount} 条会话`)
      enParts.push(`Deleted ${deletedCount} session${deletedCount === 1 ? '' : 's'} via agy's official command`)
    } else if (deleteSource === 'disk') {
      zhParts.push(`已从磁盘批量删除 ${deletedCount} 条会话`)
      enParts.push(`Deleted ${deletedCount} session${deletedCount === 1 ? '' : 's'} from disk`)
    } else {
      zhParts.push(`已批量移除 ${deletedCount} 条会话`)
      enParts.push(`Removed ${deletedCount} session${deletedCount === 1 ? '' : 's'}`)
    }
    if (outcome.freedBytes > 0) {
      const size = formatStorageBytes(outcome.freedBytes)
      zhParts.push(`释放约 ${size}`)
      enParts.push(`freed ~${size}`)
    }
    if (outcome.unlinkedArchived > 0) {
      zhParts.push(`已解绑 ${outcome.unlinkedArchived} 条已归档引用`)
      enParts.push(`unlinked ${outcome.unlinkedArchived} archived reference${outcome.unlinkedArchived === 1 ? '' : 's'}`)
    }
    if (outcome.deletedArchivedDshCount > 0) {
      zhParts.push(`已删除 ${outcome.deletedArchivedDshCount} 个已归档 DSH 对话`)
      enParts.push(`deleted ${outcome.deletedArchivedDshCount} archived DSH conversation${outcome.deletedArchivedDshCount === 1 ? '' : 's'}`)
    }
    if (outcome.cleanedOrphans > 0) {
      zhParts.push(`已清理 ${outcome.cleanedOrphans} 条残留记录`)
      enParts.push(`cleaned ${outcome.cleanedOrphans} orphan record${outcome.cleanedOrphans === 1 ? '' : 's'}`)
    }
  }
  if (outcome.stopped) {
    zhParts.push('已停止剩余删除')
    enParts.push('stopped remaining deletions')
  }
  const notice = zhParts.length > 0 ? label(zhParts.join('，'), enParts.join(', ')) : undefined

  const errParts: string[] = []
  if (failedCount > 0) {
    const sep = label('；', '; ')
    const preview = outcome.failed.slice(0, 3).map(f => `${compactBatchId(f.sessionId)}: ${f.message}`).join(sep)
    const more = failedCount > 3 ? label(` 等 ${failedCount} 条`, ` (+${failedCount - 3} more)`) : ''
    errParts.push(label(
      `${failedCount} 条会话删除失败（已保留勾选以便重试）：${preview}${more}`,
      `${failedCount} session${failedCount === 1 ? '' : 's'} failed to delete (kept selected to retry): ${preview}${more}`,
    ))
  }
  if (skippedCount > 0 && !outcome.stopped) {
    errParts.push(label(
      `其余 ${skippedCount} 条未执行（已保留勾选以便重试）。`,
      `${skippedCount} remaining session${skippedCount === 1 ? '' : 's'} were not attempted (kept selected to retry).`,
    ))
  }
  if (outcome.cleanupErrors.length > 0) {
    const sep = label('；', '; ')
    errParts.push(label(
      `部分已归档 DSH 对话归档记录未清理干净：${outcome.cleanupErrors.slice(0, 2).join(sep)}`,
      `Some host archive cleanup failed: ${outcome.cleanupErrors.slice(0, 2).join(sep)}`,
    ))
  }
  const error = errParts.length > 0 ? errParts.join(' ') : undefined
  return { notice, error }
}
