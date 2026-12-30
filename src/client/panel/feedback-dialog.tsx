/**
 * 「问题反馈」dialog on the settings page footer.
 *
 * The form mirrors the repository's own GitHub issue forms
 * (`.github/ISSUE_TEMPLATE/bug_report.yml` / `feature_request.yml`): every
 * field id below is the `id` in that YAML, because GitHub's issue forms accept
 * prefills through `?template=<file>&<field-id>=...` query parameters. The
 * collected values therefore land in the matching template fields and the user
 * only ticks the confirmation checkboxes and submits on GitHub.
 *
 * No GitHub token is involved: the browser never creates an issue by itself,
 * it opens GitHub's prefilled new-issue page in a new tab. A blocked popup
 * leaves the dialog open with the same URL as a link, so the content is never
 * lost.
 */
import { useEffect, useRef, useState } from 'react'
import type { ClipboardEvent as ReactClipboardEvent, FormEvent, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import type { AcpStore } from '../store.ts'
import { pluginRepoUrl } from '../../protocol.ts'

export type FeedbackKind = 'bug' | 'feature'

/** All values of the feedback form (only the chosen kind's fields are sent). */
export interface FeedbackDraft {
  kind: FeedbackKind
  title: string
  area: string
  agent?: string
  versions?: string
  steps?: string
  behavior?: string
  logs?: string
  extra?: string
  problem?: string
  proposal?: string
  alternatives?: string
}

/**
 * Options copied verbatim from the issue-form dropdowns: a YAML issue form
 * prefills a dropdown only when the query value matches one of its options.
 */
export const BUG_AREAS = [
  'agent 启动或 ACP 连接失败 / Agent launch or ACP connection failure',
  '模型、思考等级、配置选项 / Model, thought level, config options',
  '权限审批 / Permission approvals',
  '界面显示 / UI display',
  '内置更新 / Built-in update',
  '其他 / Other',
] as const

export const FEATURE_AREAS = [
  'agent 进程或 ACP 协议 / Agent process or ACP protocol',
  '会话绑定、模型与配置选项 / Session binding, model and config options',
  '权限审批 / Permission approvals',
  '对话界面与设置页 / Conversation UI and settings page',
  '内置更新与发版 / Built-in update and releases',
  '其他 / Other',
] as const

/** The GitHub new-issue URL for a filled draft (template + field-id params). */
export function feedbackIssueUrl(draft: FeedbackDraft): string {
  const prefix = draft.kind === 'bug' ? '[Bug]' : '[Feature]'
  const bare = draft.title.trim()
  const title = bare.toLowerCase().startsWith(prefix.toLowerCase()) ? bare : `${prefix} ${bare}`
  const params = new URLSearchParams()
  params.set('template', draft.kind === 'bug' ? 'bug_report.yml' : 'feature_request.yml')
  params.set('title', title)
  params.set('area', draft.area.trim())
  if (draft.kind === 'bug') {
    params.set('agent', (draft.agent ?? '').trim())
    params.set('versions', (draft.versions ?? '').trim())
    params.set('steps', (draft.steps ?? '').trim())
    params.set('behavior', (draft.behavior ?? '').trim())
    params.set('logs', (draft.logs ?? '').trim())
    const extra = (draft.extra ?? '').trim()
    if (extra !== '') params.set('extra', extra)
  } else {
    params.set('problem', (draft.problem ?? '').trim())
    params.set('proposal', (draft.proposal ?? '').trim())
    const alternatives = (draft.alternatives ?? '').trim()
    if (alternatives !== '') params.set('alternatives', alternatives)
  }
  return `${pluginRepoUrl()}/issues/new?${params.toString()}`
}

interface RequiredField {
  key: string
  value: string
  name: string
}

export function FeedbackDialog(props: {
  acp: AcpStore
  pluginVersion?: string
  onClose: () => void
}): React.ReactElement {
  const { acp, onClose } = props
  const label = (zh: string, en: string): string => acp.label(zh, en)
  const [kind, setKind] = useState<FeedbackKind>('bug')
  const [title, setTitle] = useState('')
  const [area, setArea] = useState('')
  const [agent, setAgent] = useState('')
  const [versions, setVersions] = useState(props.pluginVersion === undefined ? '' : `dsh-ntr ${props.pluginVersion}`)
  const [steps, setSteps] = useState('')
  const [behavior, setBehavior] = useState('')
  const [logs, setLogs] = useState('')
  const [extra, setExtra] = useState('')
  const [problem, setProblem] = useState('')
  const [proposal, setProposal] = useState('')
  const [alternatives, setAlternatives] = useState('')
  const [missing, setMissing] = useState<string[]>([])
  const [openedUrl, setOpenedUrl] = useState<string | undefined>(undefined)
  const [pasteHint, setPasteHint] = useState(false)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const titleRef = useRef<HTMLInputElement | null>(null)

  // Focus the title without letting the browser scroll the scrollable body:
  // `autoFocus` scrolled the 反馈类型 label out of view when the dialog opened.
  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true })
  }, [])

  // Capture phase, and stop the event: an Escape that closes this popup must
  // not close the settings dialog behind it (the host settings shell stays put).
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [onClose])

  // aria-modal claims the background is inert, so Tab must not walk out of
  // the dialog into the settings page hidden behind the mask.
  const trapTab = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Tab') return
    const root = dialogRef.current
    if (root === null) return
    const focusable = Array.from(root.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )).filter(element => !element.hidden && element.getAttribute('aria-hidden') !== 'true')
    if (focusable.length === 0) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = document.activeElement
    if (event.shiftKey) {
      if (active === first || root.contains(active) === false) {
        event.preventDefault()
        last.focus()
      }
    } else if (active === last || root.contains(active) === false) {
      event.preventDefault()
      first.focus()
    }
  }

  const clearMissing = (): void => {
    if (missing.length > 0) setMissing([])
    if (openedUrl !== undefined) setOpenedUrl(undefined)
  }

  const switchKind = (next: FeedbackKind): void => {
    if (next === kind) return
    setKind(next)
    setArea('')
    clearMissing()
  }

  const invalid = (key: string): boolean => missing.includes(key)

  // A textarea cannot hold an image; prefilled issue URLs cannot carry one
  // either. Swallow the paste and point at the GitHub page, where the same
  // textarea uploads pasted/dropped screenshots.
  const onPaste = (event: ReactClipboardEvent<HTMLFormElement>): void => {
    const items = event.clipboardData?.items
    if (items === undefined) return
    let hasImage = false
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index]
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        hasImage = true
        break
      }
    }
    if (!hasImage) return
    event.preventDefault()
    setPasteHint(true)
  }

  const fields = ((): RequiredField[] => {
    const common: RequiredField[] = [
      { key: 'title', value: title, name: label('标题', 'Title') },
      { key: 'area', value: area, name: label('涉及范围', 'Area') },
    ]
    if (kind === 'bug') {
      return [
        ...common,
        { key: 'agent', value: agent, name: label('使用的 agent', 'Agent') },
        { key: 'versions', value: versions, name: label('版本与环境', 'Versions and environment') },
        { key: 'steps', value: steps, name: label('复现步骤', 'Steps to reproduce') },
        { key: 'behavior', value: behavior, name: label('预期行为与实际行为', 'Expected and actual behavior') },
        { key: 'logs', value: logs, name: label('「测试」输出与日志', 'Test output and logs') },
      ]
    }
    return [
      ...common,
      { key: 'problem', value: problem, name: label('想解决什么问题', 'Problem to solve') },
      { key: 'proposal', value: proposal, name: label('期望的行为或方案', 'Desired behavior or solution') },
    ]
  })()
  const missingNames = fields.filter(field => invalid(field.key)).map(field => field.name)

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const blanks = fields.filter(field => field.value.trim() === '').map(field => field.key)
    if (blanks.length > 0) {
      setMissing(blanks)
      setOpenedUrl(undefined)
      return
    }
    setMissing([])
    const url = feedbackIssueUrl({
      kind,
      title,
      area,
      agent,
      versions,
      steps,
      behavior,
      logs,
      extra,
      problem,
      proposal,
      alternatives,
    })
    let opened = false
    try {
      if (typeof window !== 'undefined' && typeof window.open === 'function') {
        const win = window.open(url, '_blank')
        if (win !== null && win !== undefined) {
          try { win.opener = null } catch { /* cross-origin: opener already severed by the browser */ }
          opened = true
        }
      }
    } catch {
      opened = false
    }
    if (opened) {
      onClose()
      return
    }
    setOpenedUrl(url)
  }

  const areas: readonly string[] = kind === 'bug' ? BUG_AREAS : FEATURE_AREAS
  const inputValue = (setter: (value: string) => void) => (event: { target: { value: string } }): void => {
    setter(event.target.value)
    clearMissing()
  }

  const layer = (
    <div className="dwa-feedback-layer">
      <div className="dwa-feedback-mask" aria-hidden onClick={onClose} />
      <div
        ref={dialogRef}
        className="dwa-feedback-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={label('问题反馈', 'Feedback')}
        onKeyDown={trapTab}
      >
        <div className="dwa-feedback-head">
          <h2 className="dwa-feedback-title">{label('问题反馈', 'Feedback')}</h2>
          <button
            type="button"
            className="dwa-btn dwa-btn-quiet dwa-feedback-close"
            title={label('关闭', 'Close')}
            aria-label={label('关闭问题反馈', 'Close feedback')}
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        <p className="dwa-hint dwa-feedback-lead">
          {label(
            '填写后会打开 GitHub 上对应的 issue 模板（已预填），勾选确认项并提交即可。',
            'Submitting opens the matching GitHub issue template with these fields prefilled; tick the confirmations and submit there.',
          )}
        </p>
        <form className="dwa-feedback-form" noValidate onSubmit={submit} onPaste={onPaste}>
          <div className="dwa-feedback-body">
            <div className="dwa-field">
              <span className="dwa-field-label">{label('反馈类型', 'Feedback type')}</span>
              <div className="dwa-seg" role="group" aria-label={label('反馈类型', 'Feedback type')}>
                <button
                  type="button"
                  className={kind === 'bug' ? 'is-on' : ''}
                  aria-pressed={kind === 'bug'}
                  onClick={() => switchKind('bug')}
                >
                  {label('问题报告', 'Bug report')}
                </button>
                <button
                  type="button"
                  className={kind === 'feature' ? 'is-on' : ''}
                  aria-pressed={kind === 'feature'}
                  onClick={() => switchKind('feature')}
                >
                  {label('功能建议', 'Feature request')}
                </button>
              </div>
            </div>
            <label className="dwa-field">
              <span className="dwa-field-label">{label('标题', 'Title')}</span>
              <input
                ref={titleRef}
                className="dwa-input"
                type="text"
                value={title}
                required
                aria-invalid={invalid('title') || undefined}
                onChange={inputValue(setTitle)}
              />
            </label>
            <label className="dwa-field">
              <span className="dwa-field-label">{label('涉及范围', 'Area')}</span>
              <select
                className="dwa-select"
                value={area}
                required
                aria-label={label('涉及范围', 'Area')}
                aria-invalid={invalid('area') || undefined}
                onChange={inputValue(setArea)}
              >
                <option value="">{label('请选择', 'Select…')}</option>
                {areas.map(option => <option key={option} value={option}>{option}</option>)}
              </select>
            </label>
            {kind === 'bug' && (
              <>
                <div className="dwa-form-row">
                  <label className="dwa-form-col">
                    <span className="dwa-field-label">{label('使用的 agent', 'Agent')}</span>
                    <input
                      className="dwa-input"
                      type="text"
                      value={agent}
                      required
                      aria-invalid={invalid('agent') || undefined}
                      placeholder={label('如 codebuddy、opencode', 'e.g. codebuddy, opencode')}
                      onChange={inputValue(setAgent)}
                    />
                  </label>
                  <label className="dwa-form-col">
                    <span className="dwa-field-label">{label('版本与环境', 'Versions and environment')}</span>
                    <input
                      className="dwa-input"
                      type="text"
                      value={versions}
                      required
                      aria-invalid={invalid('versions') || undefined}
                      placeholder={label('dsh-ntr 版本、DSH 版本、操作系统、Node 版本', 'dsh-ntr version, DSH version, OS, Node version')}
                      onChange={inputValue(setVersions)}
                    />
                  </label>
                </div>
                <label className="dwa-field">
                  <span className="dwa-field-label">{label('复现步骤', 'Steps to reproduce')}</span>
                  <textarea
                    className="dwa-input dwa-feedback-textarea"
                    value={steps}
                    required
                    aria-invalid={invalid('steps') || undefined}
                    placeholder={label('从打开会话到报错，一步步写', 'From opening the session to the error, step by step')}
                    onChange={inputValue(setSteps)}
                  />
                </label>
                <label className="dwa-field">
                  <span className="dwa-field-label">{label('预期行为与实际行为', 'Expected and actual behavior')}</span>
                  <textarea
                    className="dwa-input dwa-feedback-textarea"
                    value={behavior}
                    required
                    aria-invalid={invalid('behavior') || undefined}
                    onChange={inputValue(setBehavior)}
                  />
                </label>
                <label className="dwa-field">
                  <span className="dwa-field-label">{label('「测试」输出与日志', 'Test output and logs')}</span>
                  <textarea
                    className="dwa-input dwa-feedback-textarea"
                    value={logs}
                    required
                    aria-invalid={invalid('logs') || undefined}
                    placeholder={label('贴设置页「测试」结果与日志；请删掉密钥和 token', 'Paste the "Test" result and logs; remove keys and tokens')}
                    onChange={inputValue(setLogs)}
                  />
                </label>
                <label className="dwa-field">
                  <span className="dwa-field-label">{label('补充信息（可选）', 'Additional context (optional)')}</span>
                  <textarea
                    className="dwa-input dwa-feedback-textarea"
                    value={extra}
                    placeholder={label('文字补充；截图请在打开的 GitHub 页面粘贴或拖拽上传', 'Text notes; paste or drag screenshots on the GitHub page')}
                    onChange={inputValue(setExtra)}
                  />
                </label>
              </>
            )}
            {kind === 'feature' && (
              <>
                <label className="dwa-field">
                  <span className="dwa-field-label">{label('想解决什么问题', 'Problem to solve')}</span>
                  <textarea
                    className="dwa-input dwa-feedback-textarea"
                    value={problem}
                    required
                    aria-invalid={invalid('problem') || undefined}
                    placeholder={label('写清场景和现在的限制，不要只写一句功能名', 'Describe the scenario and the current limitation; do not just name the feature')}
                    onChange={inputValue(setProblem)}
                  />
                </label>
                <label className="dwa-field">
                  <span className="dwa-field-label">{label('期望的行为或方案', 'Desired behavior or solution')}</span>
                  <textarea
                    className="dwa-input dwa-feedback-textarea"
                    value={proposal}
                    required
                    aria-invalid={invalid('proposal') || undefined}
                    placeholder={label('你希望怎么用、界面或配置长什么样', 'How you want to use it, and what the UI or config should look like')}
                    onChange={inputValue(setProposal)}
                  />
                </label>
                <label className="dwa-field">
                  <span className="dwa-field-label">{label('备选方案或补充信息（可选）', 'Alternatives or additional context (optional)')}</span>
                  <textarea
                    className="dwa-input dwa-feedback-textarea"
                    value={alternatives}
                    onChange={inputValue(setAlternatives)}
                  />
                </label>
              </>
            )}
          </div>
          <div className="dwa-feedback-foot">
            {pasteHint && (
              <div className="dwa-hint" role="status">
                {label(
                  '这里不能粘贴图片：提交后请在 GitHub 的 issue 页面里直接粘贴或拖拽上传截图。',
                  'Images cannot be pasted here: paste or drag screenshots on the GitHub issue page after submitting.',
                )}
              </div>
            )}
            {missing.length > 0 && (
              <div className="dwa-error" role="alert">
                {label(`请先填写：${missingNames.join('、')}`, `Please fill in: ${missingNames.join(', ')}`)}
              </div>
            )}
            {openedUrl !== undefined && (
              <div className="dwa-feedback-opened" role="status">
                <span>{label('新标签页没有打开？', 'The new tab did not open?')}</span>
                <a href={openedUrl} target="_blank" rel="noreferrer noopener">{label('点此前往 GitHub', 'Open GitHub')}</a>
              </div>
            )}
            <div className="dwa-form-actions">
              <button type="button" className="dwa-btn" onClick={onClose}>{label('取消', 'Cancel')}</button>
              <button type="submit" className="dwa-btn dwa-btn-primary">{label('提交到 GitHub', 'Submit to GitHub')}</button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
  return typeof document === 'undefined' ? layer : createPortal(layer, document.body)
}
