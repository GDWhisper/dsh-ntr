/**
 * The failure-diagnostics card on the settings page's Logs tab.
 *
 * WHY IT LIVES ON THE LOGS TAB: that is where a user already goes after
 * something failed, and the runtime log is the only other thing on the page
 * that describes a past failure. Two entry points for "why did it break" would
 * be one too many.
 *
 * The card does two things the runtime log cannot:
 * - It takes a snapshot ON DEMAND, so the report describes the machine right
 *   now (processes, stderr, the frames behind a silence) rather than whatever
 *   `agent/notice` lines happened to still be in browser memory.
 * - It lists the reports the host WROTE ITSELF when a turn was force-finalized,
 *   so the evidence is still there after a refresh, a restart, or a night's
 *   sleep — the case that made the original report unreproducible.
 */
import { useEffect, useState } from 'react'
import type { AcpStore } from '../store.ts'
import type { DiagnosticsCopyOutcome } from '../store/diagnostics.ts'
import type { DiagnosticsReportFile } from '../../protocol.ts'

/**
 * `HH:MM:SS` for one report row. Hand-built for the same reason the runtime
 * log's clock is: a locale-formatted time would make two reports taken a minute
 * apart read differently depending on the browser's locale settings.
 */
function reportClock(at: number): string {
  const date = new Date(at)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function reasonText(kind: DiagnosticsReportFile['kind'], label: (zh: string, en: string) => string): string {
  switch (kind) {
    case 'inactivity_timeout': return label('无响应超时', 'No activity')
    case 'agent_crashed': return label('进程崩溃', 'Agent crashed')
    case 'start_failed': return label('启动失败', 'Start failed')
    default: return label('手动', 'Manual')
  }
}

export function DiagnosticsCard(props: { acp: AcpStore }): React.ReactElement {
  const { acp } = props
  const [reports, setReports] = useState<DiagnosticsReportFile[]>([])
  const [busy, setBusy] = useState<'copy' | `copy:${string}` | 'refresh' | undefined>(undefined)
  const [status, setStatus] = useState<string | undefined>(undefined)
  /** `undefined` = not asked yet; `false` = this host half cannot keep reports. */
  const [hostSupportsReports, setHostSupportsReports] = useState<boolean | undefined>(undefined)
  /** A read that failed for a transient reason, told apart from `unsupported`. */
  const [listFailed, setListFailed] = useState(false)

  const label = (zh: string, en: string): string => acp.label(zh, en)

  const refresh = async (): Promise<void> => {
    setBusy('refresh')
    try {
      const result = await acp.diagnostics.list()
      setReports(result.reports)
      setHostSupportsReports(true)
      setListFailed(false)
    } catch (error) {
      // Distinguish "this host half predates the feature" (`unsupported`) from
      // "the read failed just now". Only the first one justifies the empty
      // state's "update the plugin" wording; a transient failure must not tell
      // the user their plugin is old.
      setReports([])
      const code = (error as { code?: string } | undefined)?.code
      setHostSupportsReports(code === 'unsupported' ? false : undefined)
      setListFailed(code === 'unsupported' ? false : true)
    } finally {
      setBusy(undefined)
    }
  }

  // One read on mount. Deliberately NOT polled: a report directory only changes
  // when a turn fails, and the user is looking at the card precisely because one
  // just did — the manual refresh is enough and keeps this page silent.
  useEffect(() => { void refresh() /* eslint-disable-line */ }, [])

  /** One true sentence per outcome; the advice differs, so the wording must. */
  const copyMessage = (outcome: DiagnosticsCopyOutcome, subject: 'snapshot' | 'report'): string => {
    if (outcome === 'copied') {
      return subject === 'snapshot'
        ? label('已复制到剪贴板，直接粘贴给对方即可。', 'Copied — paste it to whoever is helping.')
        : label('已复制该报告。', 'Report copied.')
    }
    if (outcome === 'host-error') {
      return label('这个插件版本还不能生成诊断报告，请先更新插件。', 'This plugin build cannot produce a report; update the plugin first.')
    }
    if (outcome === 'not-found') {
      return label('这份报告已被清理掉了（只保留最近 20 份）。请改用「复制诊断」。', 'That report has already been pruned (only the newest 20 are kept). Use "Copy diagnostics" instead.')
    }
    return subject === 'snapshot'
      ? label('复制失败：浏览器拒绝了剪贴板访问。报告文件在 ~/.dsh/dsh-ntr/diagnostics 下，可直接打开复制。', 'Copy failed: the browser blocked clipboard access. The reports live in ~/.dsh/dsh-ntr/diagnostics — open one from there.')
      : label('复制失败：浏览器拒绝了剪贴板访问。可在 ~/.dsh/dsh-ntr/diagnostics 下直接打开该文件。', 'Copy failed: the browser blocked clipboard access — open the file directly from ~/.dsh/dsh-ntr/diagnostics.')
  }

  const copySnapshot = async (): Promise<void> => {
    setBusy('copy')
    try {
      setStatus(copyMessage(await acp.diagnostics.copySnapshot(), 'snapshot'))
    } finally {
      setBusy(undefined)
    }
  }

  const copyReport = async (name: string): Promise<void> => {
    setBusy(`copy:${name}`)
    try {
      setStatus(copyMessage(await acp.diagnostics.copyReport(name), 'report'))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <section className="dwa-section" aria-label={label('故障诊断', 'Failure diagnostics')}>
      <div className="dwa-section-heading">
        <div>
          <h3 className="dwa-section-title">{label('故障诊断', 'Failure diagnostics')}</h3>
          <p className="dwa-section-copy">
            {label(
              '回合失败时，把当前状态整理成一份可以直接粘贴给维护者的报告。',
              'Turns the current state into one report you can paste to a maintainer.',
            )}
          </p>
        </div>
        <button type="button" className="dwa-btn dwa-btn-primary" onClick={() => { void copySnapshot() }} disabled={busy !== undefined}>
          {busy === 'copy' ? label('复制中…', 'Copying…') : label('复制诊断', 'Copy diagnostics')}
        </button>
      </div>

      {status !== undefined && <div className="dwa-hint" role="status">{status}</div>}

      <div className="dwa-preference-row">
        <span>{label('失败时自动保存的报告', 'Reports saved when a turn fails')}</span>
        <button type="button" className="dwa-btn dwa-btn-quiet" onClick={() => { void refresh() }} disabled={busy !== undefined}>
          {busy === 'refresh' ? label('读取中…', 'Loading…') : label('刷新', 'Refresh')}
        </button>
      </div>

      {reports.length === 0
        ? (
          <div className="dwa-empty" role="status">
            {listFailed
              ? label(
                '读取报告列表失败，可点「刷新」再试一次。',
                'Could not read the report list; try "Refresh" again.',
              )
              : hostSupportsReports === false
                ? label(
                  '当前插件版本不支持自动保存报告；上面的「复制诊断」仍然可用。',
                  'This plugin build does not keep reports; "Copy diagnostics" above still works.',
                )
                : label(
                  '还没有自动保存的报告。回合卡住（长时间没有任何动静）被强制结束时会自动留一份；正常结束、手动取消不会。',
                  'No saved reports yet. A turn that stalls (goes silent) and gets force-finalized saves one; a normal finish or a cancel does not.',
                )}
          </div>
        )
        : (
          <ul className="dwa-log-list">
            {reports.map(report => (
              <li key={report.name} className="dwa-log-row">
                <span className="dwa-log-time dwa-mono">{reportClock(report.at)}</span>
                <span className="dwa-badge">{reasonText(report.kind, label)}</span>
                {report.agentId !== undefined && <span className="dwa-badge">{report.agentId}</span>}
                <span className="dwa-log-text dwa-mono">{report.name}</span>
                <button
                  type="button"
                  className="dwa-btn dwa-btn-quiet"
                  onClick={() => { void copyReport(report.name) }}
                  disabled={busy !== undefined}
                >
                  {busy === `copy:${report.name}` ? label('复制中…', 'Copying…') : label('复制', 'Copy')}
                </button>
              </li>
            ))}
          </ul>
        )}
    </section>
  )
}
