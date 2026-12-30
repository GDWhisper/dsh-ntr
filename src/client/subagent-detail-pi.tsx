/**
 * Read-only step view for one Pi (`pi-subagents`) child session read from
 * `run-0/session.jsonl` (`source: 'pi-transcript'`).
 *
 * Reuses the detail overlay's existing alias-token classes
 * (`ntr-acp-subagent-detail-*`) so no extra stylesheet is needed. Pure
 * presentation + fail-open rendering for every entry shape (constraint 29).
 */
import type { SubagentDetailEntry } from '../protocol.ts'
import type { Translate } from './acp-view.tsx'

export interface PiStepView {
  kind: 'notice' | 'cut' | 'meta' | 'user' | 'text' | 'reasoning' | 'tool' | 'error' | 'unknown'
  notice?: string
  detail?: string
  title?: string
  status?: string
  text?: string
  input?: string
  output?: string
  error?: string
  createdAt?: number
  raw?: string
}

function objectRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function prettyValue(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2) ?? String(value)
  } catch {
    return String(value)
  }
}

function statusTone(status: string): string {
  if (status === 'failed' || status === 'error') return 'fail'
  if (status === 'running' || status === 'in_progress' || status === 'pending') return 'busy'
  if (status === 'completed' || status === 'complete' || status === 'succeeded') return 'done'
  return 'idle'
}

export function describePiStep(update: unknown): PiStepView {
  const object = objectRecord(update)
  if (object === undefined) return { kind: 'unknown', raw: prettyValue(update) }
  if (typeof object.notice === 'string') {
    return {
      kind: 'notice',
      notice: object.notice,
      ...(typeof object.detail === 'string' ? { detail: object.detail } : {}),
    }
  }
  if (object.truncated === true && typeof object.text === 'string') {
    return { kind: 'cut', text: object.text }
  }
  const kind = typeof object.kind === 'string' ? object.kind : 'unknown'
  const createdAt = typeof object.createdAt === 'number' && Number.isFinite(object.createdAt)
    ? object.createdAt
    : undefined
  const status = typeof object.status === 'string' && object.status !== '' ? object.status : undefined
  if (kind === 'user' || kind === 'text' || kind === 'reasoning' || kind === 'meta') {
    return {
      kind,
      ...(typeof object.title === 'string' && object.title !== '' ? { title: object.title } : {}),
      text: typeof object.text === 'string' ? object.text : prettyValue(object),
      ...(createdAt === undefined ? {} : { createdAt }),
    }
  }
  if (kind === 'tool') {
    return {
      kind: 'tool',
      title: typeof object.title === 'string' && object.title !== '' ? object.title : 'tool',
      ...(status === undefined ? {} : { status }),
      ...(object.input === undefined ? {} : { input: prettyValue(object.input) }),
      ...(object.output === undefined ? {} : { output: prettyValue(object.output) }),
      ...(object.error === undefined ? {} : { error: prettyValue(object.error) }),
      ...(createdAt === undefined ? {} : { createdAt }),
    }
  }
  if (kind === 'error') {
    return {
      kind: 'error',
      ...(status === undefined ? {} : { status }),
      error: typeof object.error === 'string' ? object.error : prettyValue(object.error ?? object),
      ...(createdAt === undefined ? {} : { createdAt }),
    }
  }
  return {
    kind: 'unknown',
    ...(status === undefined ? {} : { status }),
    ...(createdAt === undefined ? {} : { createdAt }),
    raw: prettyValue(object),
  }
}

function stepKindLabel(kind: PiStepView['kind'], t: Translate): string {
  switch (kind) {
    case 'user': return t('任务', 'task')
    case 'text': return t('回复', 'response')
    case 'reasoning': return t('思考过程', 'reasoning')
    case 'tool': return t('工具步', 'tool step')
    case 'error': return t('错误', 'error')
    case 'meta': return t('会话信息', 'session info')
    case 'cut': return t('截断步骤', 'cut step')
    default: return t('未知步骤', 'unknown step')
  }
}

function noticeCopy(notice: string | undefined, detail: string | undefined, t: Translate): string {
  if (notice === 'unreadable') {
    return t(
      '读不到这个 Pi 子智能体的会话记录（session.jsonl 不存在或不可读）。',
      'Cannot read this Pi subagent session file (session.jsonl not found or unreadable).',
    )
  }
  if (notice === 'truncated_window') {
    return t(
      '仅读取了子会话最新的 4 MiB 内容，更早的步骤未展开。',
      'Only the latest 4 MiB of the child session was read; earlier steps are omitted.',
    )
  }
  if (notice === 'bad_lines') {
    return t(
      `跳过了 ${detail ?? '若干'} 行无法解析的记录。`,
      `Skipped ${detail ?? 'some'} unreadable JSONL lines.`,
    )
  }
  return `${t('读取提示', 'read notice')}: ${notice ?? ''}`
}

function PiStepRow({ entry, view, t }: { entry: SubagentDetailEntry; view: PiStepView; t: Translate }) {
  const cut = entry.truncatedChars !== undefined && entry.truncatedChars > 0
  return (
    <div className="ntr-acp-subagent-detail-entry" data-step-type={view.kind}>
      <div className="ntr-acp-subagent-detail-entry-head">
        <span className="ntr-acp-subagent-detail-kind">{stepKindLabel(view.kind, t)}</span>
        {view.title !== undefined && (
          <span className="ntr-acp-subagent-detail-entry-title">{view.title}</span>
        )}
        {view.status !== undefined && (
          <span className={`ntr-acp-badge is-${statusTone(view.status)}`}>{view.status}</span>
        )}
        {view.createdAt !== undefined && (
          <span className="ntr-acp-subagent-detail-note">{new Date(view.createdAt).toLocaleTimeString()}</span>
        )}
        {cut && (
          <span className="ntr-acp-subagent-detail-cut">
            {t(`负载截断 ${String(entry.truncatedChars)} 字符`, `payload cut · ${String(entry.truncatedChars)} chars`)}
          </span>
        )}
      </div>
      {view.kind === 'reasoning' && view.text !== undefined && view.text !== '' && (
        <details className="ntr-acp-subagent-detail-thought" open>
          <summary>{t('思考过程', 'reasoning')}</summary>
          <pre className="ntr-acp-subagent-detail-pre">{view.text}</pre>
        </details>
      )}
      {view.kind !== 'reasoning' && view.text !== undefined && view.text !== '' && (
        <pre className="ntr-acp-subagent-detail-pre">{view.text}</pre>
      )}
      {view.input !== undefined && view.input !== '' && (
        <pre className="ntr-acp-subagent-detail-pre">{view.input}</pre>
      )}
      {view.output !== undefined && view.output !== '' && (
        <details className="ntr-acp-subagent-detail-thought">
          <summary>{t('输出', 'output')}</summary>
          <pre className="ntr-acp-subagent-detail-pre">{view.output}</pre>
        </details>
      )}
      {view.error !== undefined && (
        <div className="ntr-acp-subagent-detail-line">
          <span className="ntr-acp-badge is-fail">{t('错误', 'error')}</span> <span>{view.error}</span>
        </div>
      )}
      {view.raw !== undefined && (
        <pre className="ntr-acp-subagent-detail-pre">{view.raw}</pre>
      )}
    </div>
  )
}

export function PiStepStream({ entries, t }: { entries: readonly SubagentDetailEntry[]; t: Translate }) {
  const views = entries.map(entry => ({ entry, view: describePiStep(entry.update) }))
  const steps = views.filter(item => item.view.kind !== 'notice')
  const notices = views.filter(item => item.view.kind === 'notice')
  return (
    <div className="ntr-acp-subagent-detail-stream">
      {steps.map(({ entry, view }, index) => (
        <PiStepRow key={`${String(entry.seq)}:${String(index)}`} entry={entry} view={view} t={t} />
      ))}
      {notices.map(({ entry, view }, index) => (
        <div key={`notice:${String(entry.seq)}:${String(index)}`} className="ntr-acp-subagent-detail-note" data-notice={view.notice ?? 'unknown'}>
          {noticeCopy(view.notice, view.detail, t)}
        </div>
      ))}
    </div>
  )
}
