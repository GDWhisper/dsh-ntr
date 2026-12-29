/**
 * The settings page's permission surface: the cross-session ledger mirror (asks
 * whose conversation is not open, or which have no chat identity at all) and
 * the copy that names a failed connection test's cause.
 */
import { useState } from 'react'
import type { AcpStore, PendingPermission, UiState } from '../store.ts'
import type { Translate } from '../acp-view.tsx'
import { useAskForm } from '../ask-drafts.ts'
import { ElicitationAskCard } from '../elicitation-dock.tsx'
import { useDeadlineClock } from '../pending-dock.tsx'
import { permissionOptionLabel } from '../agent-label-text.ts'
import { PermissionOptionWarnings, questionExpiryLabel } from '../permission-dock.tsx'
import {
  draftAnswered,
  draftOf,
  pickDraftLabel,
  questionAnswersOf,
  questionNeedsExplicitSubmit,
  typeDraftCustom,
  type QuestionDrafts,
} from '../permission-question-card.tsx'
import type { AgentTestResult, PermissionAnswersInput } from '../../protocol.ts'

/**
 * The settings panel's permission-ledger rule.
 *
 * Pending asks are shown in the conversation card while that conversation is
 * open; this card is the cross-session mirror for the ones it cannot show —
 * asks belonging to another conversation, and `/acp` RPC-only asks with no
 * chat identity at all. It therefore appears whenever ANY ask is pending: a
 * pending entry with no conversation card would otherwise have no answer
 * surface anywhere.
 */
export function permissionLedgerCard(ui: Pick<UiState, 'permissions'> & Partial<Pick<UiState, 'elicitations'>>): { visible: boolean } {
  return { visible: ui.permissions.length > 0 || (ui.elicitations?.length ?? 0) > 0 }
}

/**
 * What the connection test's result block renders: a beginner-friendly headline,
 * plain-language next steps, optional quick-fix actions, and the raw technical
 * evidence tucked behind an expandable details drawer.
 */
export type AgentTestAction = 'open-advanced'

export interface AgentTestOutcome {
  ok: boolean
  /** Beginner-friendly headline (or the success summary line). */
  text: string
  /** Plain-language explanation & next steps; absent when the host gave no known cause. */
  hint?: string
  /** Optional navigation shortcut relevant to this failure. */
  action?: AgentTestAction
  /** Label for `action` in the current locale. */
  actionLabel?: string
  /** Whether restoring the preset's default launch command could help. */
  canUseDefault?: boolean
  /** Raw host error text (shown directly when `hint` is absent, or inside technical details). */
  rawError?: string
  /** Resolved executable path reported by the host, when available for technical details. */
  executablePath?: string
  /** The child's stderr tail — tucked into technical details. */
  detail: string[]
}

function testCommandLabel(result: Pick<AgentTestResult, 'command'>, t: Translate): string {
  return result.command === undefined || result.command === ''
    ? t('这个命令', 'this command')
    : t(`「${result.command}」`, `"${result.command}"`)
}

/**
 * Name the fix for a failed connection test in plain language.
 *
 * Every spawn failure used to arrive as ONE sentence — the SDK rejects the
 * pending `initialize` with "ACP connection closed" whatever went wrong — so
 * the two mistakes a user actually makes (the agent is not installed / the
 * launch command is wrong) were indistinguishable. The host reports WHICH one
 * happened (`AgentTestResult.failure`); this decides the sentence, because the
 * copy belongs to the browser that owns the locale.
 *
 * A pure function on purpose: the copy avoids low-level jargon (PATH, ACP
 * handshake, exit codes without context) so first-time users know what to do,
 * while raw technical evidence remains available in the details drawer.
 */
export function agentTestHint(result: AgentTestResult, t: Translate): string | undefined {
  const failure = result.failure
  if (failure === undefined) return undefined
  switch (failure) {
    case 'not-found':
      return result.installTried === true
        ? t(
          '自动安装已完成，但启动命令里的程序还是找不到。请核对「高级」里的 npm 包名，并确认它与「启动命令」中的程序名一致。',
          'Auto-install finished, but the program in Launch Command still cannot be found. Check the npm package name under Advanced and make sure it matches the command name.',
        )
        : t(
          '电脑里还没有安装它，或系统找不到它的位置。请先安装该工具；如果你知道它的 npm 包名，也可以去「高级」填写后自动安装。',
          'It is not installed on this computer, or the system cannot locate it. Install the tool first, or enter its npm package name under Advanced to install it automatically.',
        )
    case 'install-failed':
      return t(
        '通过 npm 自动安装没有成功，程序尚未装上。请展开下方「查看技术详情」查看具体报错（常见原因：网络不通、包名写错或缺少权限）。',
        'Automatic installation via npm did not succeed. Expand “View technical details” below to see why (common causes: network issue, wrong package name, or permissions).',
      )
    case 'timeout':
      return t(
        '程序已启动，但在规定时间内没有响应连接。请确认它支持 ACP 模式，且「启动命令」中的参数填写完整。',
        'The program started, but did not respond in time. Make sure it supports ACP mode and Launch Command includes all required arguments.',
      )
    case 'handshake-failed':
      return t(
        '程序在建立连接前就断开了。请确认它支持 ACP 模式且「启动命令」填写正确，或展开下方「查看技术详情」查看输出。',
        'The program disconnected before setup finished. Make sure it supports ACP mode and Launch Command is right, or expand “View technical details” below.',
      )
    case 'start-failed': {
      // The OS refused to run the file: a permission fix, not an argument fix.
      const code = result.spawnError?.code
      if (code === 'EACCES' || code === 'EPERM') {
        return t(
          '系统找到了这个程序，但当前账号没有运行权限。请检查文件权限，或在「启动命令」中换成有权限的完整路径。',
          'The program was found, but your account lacks permission to run it. Check file permissions or use another executable path in Launch Command.',
        )
      }
      if (result.exit === undefined) {
        return t(
          '已找到程序，但没能成功启动。请检查「启动命令」是否正确，或展开下方「查看技术详情」查看原因。',
          'The program was found, but could not start. Check Launch Command, or expand “View technical details” below for details.',
        )
      }
      const codeNote = result.exit.code !== null
        ? t(`（退出码 ${String(result.exit.code)}）`, ` (exit code ${String(result.exit.code)})`)
        : ''
      // An exit before the handshake can be a wrong argument list OR a refused
      // login, so the sentence names BOTH in plain words.
      return t(
        `已找到程序，但刚启动就退出了${codeNote}。常见原因：启动参数不完整、还没有登录账号，或配置有误。可展开下方「查看技术详情」查看具体报错。`,
        `The program was found, but exited immediately${codeNote}. Common causes: missing launch arguments, not logged in yet, or a config error. Expand “View technical details” below for the output.`,
      )
    }
    default:
      // A kind this bundle does not know (host newer than the browser half):
      // say nothing rather than invent a fix for the wrong failure.
      return undefined
  }
}

/** Short, plain-language headline for a failed connection test. */
function agentTestFailureTitle(result: AgentTestResult, t: Translate): string {
  const name = testCommandLabel(result, t)
  switch (result.failure) {
    case 'not-found':
      return result.installTried === true
        ? t(`自动安装后仍找不到${name}`, `Still cannot find ${name} after auto-install`)
        : t(`未找到程序${name}`, `Could not find ${name}`)
    case 'install-failed':
      return t(`自动安装${name}失败`, `Auto-install for ${name} failed`)
    case 'timeout':
      return t(`连接${name}超时`, `Connection to ${name} timed out`)
    case 'handshake-failed':
      return t(`与${name}连接意外中断`, `Connection to ${name} closed unexpectedly`)
    case 'start-failed': {
      const code = result.spawnError?.code
      if (code === 'EACCES' || code === 'EPERM') {
        return t(`没有权限运行${name}`, `No permission to run ${name}`)
      }
      return result.exit === undefined
        ? t(`${name}未能启动`, `${name} failed to start`)
        : t(`${name}启动后立即退出`, `${name} exited right after starting`)
    }
    default:
      return t('连接测试未通过', 'Connection test failed')
  }
}

/** Build the structured UI model for `agent/test` (success or failure). */
export function buildAgentTestOutcome(result: AgentTestResult, t: Translate): AgentTestOutcome {
  if (result.ok) {
    return {
      ok: true,
      text: t('连接成功', 'Connected')
        + (result.agentInfo?.name !== undefined ? ` · ${result.agentInfo.name}` : '')
        + (result.agentInfo?.version !== undefined ? ` v${result.agentInfo.version}` : '')
        + ` · ${String(result.durationMs)}ms`,
      detail: result.stderr,
    }
  }
  const hint = agentTestHint(result, t)
  const rawError = result.error ?? t('未知错误', 'Unknown error')
  const action: AgentTestAction | undefined =
    result.failure === 'not-found' || result.failure === 'install-failed' ? 'open-advanced' : undefined
  const actionLabel = result.failure === 'not-found'
    ? (result.installTried === true
      ? t('去「高级」核对包名', 'Check package name in Advanced')
      : t('去「高级」填写 npm 包名', 'Set npm package in Advanced'))
    : result.failure === 'install-failed'
      ? t('去「高级」修改包名', 'Edit package name in Advanced')
      : undefined
  const canUseDefault = result.failure === 'not-found'
    || result.failure === 'timeout'
    || result.failure === 'handshake-failed'
    || (result.failure === 'start-failed' && result.spawnError?.code !== 'EACCES' && result.spawnError?.code !== 'EPERM')

  return {
    ok: false,
    text: hint === undefined ? t('连接测试未通过', 'Connection test failed') : agentTestFailureTitle(result, t),
    hint,
    action,
    actionLabel,
    canUseDefault,
    rawError,
    executablePath: result.executablePath,
    detail: result.stderr,
  }
}

/**
 * The ledger card. Gated on `permissionLedgerCard` — the same rule the store
 * side reads — so it appears exactly while some ask has no answer surface
 * elsewhere.
 */
export function PermissionMirrorCard(props: { acp: AcpStore; ui: UiState }) {
  const { acp, ui } = props
  const now = useDeadlineClock(ui.elicitations.some(e => e.deadlineAt !== undefined))
  if (!permissionLedgerCard(ui).visible) return null
  return (
    <div className="dwa-card dwa-card-warn" style={{ marginBottom: 16 }}>
      <div style={{ fontWeight: 600, marginBottom: 4 }}>
        {acp.label('待处理权限与提问', 'Pending Permissions & Questions')}
      </div>
      <div className="dwa-hint" style={{ marginBottom: 8 }}>
        {acp.label(
          '对话打开时在那边的卡片上回答；这里兜底显示其他会话的询问。',
          'Answer in the conversation card while that conversation is open; this list covers the asks whose conversation is not.',
        )}
      </div>
      {ui.permissions.map(permission => {
        const question = permission.askKind === 'question'
        const expiry = questionExpiryLabel(acp, permission)
        return (
          <div
            key={permission.requestId}
            style={question
              ? { display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 6, marginBottom: 8 }
              : { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}
          >
            <span style={question ? { fontWeight: 600 } : { flex: 1, minWidth: 160 }}>
              {question ? (
                // A STRUCTURED question prints its own text per question below,
                // so repeating `reason` (which IS the first question's text)
                // would print the same sentence twice. The heading therefore
                // carries the same glanceable tag the conversation card uses.
                permission.questions === undefined
                  ? (permission.reason ?? permission.toolName)
                  : (permission.questions.length === 1
                    ? acp.label('提问', 'Question')
                    : acp.label(`${String(permission.questions.length)} 个问题`, `${String(permission.questions.length)} questions`))
              ) : (
                <>
                  <span style={{ fontWeight: 600 }}>{permission.toolName}</span>
                  {permission.reason !== undefined && (
                    <span style={{ color: 'var(--ntr-muted)' }}> · {permission.reason}</span>
                  )}
                </>
              )}
            </span>
            {permission.questions === undefined
              ? (
                  <>
                    {permission.options.map(option => {
                      const name = permissionOptionLabel(acp, permission.program, option, permission.askKind)
                      return (
                        <button
                          key={option.optionId}
                          type="button"
                          className="dwa-btn"
                          style={question ? { textAlign: 'left' } : undefined}
                          title={option.warning === undefined ? name : `${name}\n${option.warning}`}
                          onClick={() => { void acp.respondPermission(permission.requestId, option.optionId).catch(() => undefined) }}
                        >
                          {name}
                        </button>
                      )
                    })}
                    <button
                      type="button"
                      className="dwa-btn dwa-btn-quiet"
                      style={question ? { textAlign: 'left' } : undefined}
                      onClick={() => { void acp.respondPermission(permission.requestId).catch(() => undefined) }}
                    >
                      {acp.label('取消', 'Cancel')}
                    </button>
                  </>
                )
              // A structured question's choices are NOT its approval options
              // (`allow_always` / `allow` / `reject`), so it needs a real form.
              : <MirrorQuestionForm acp={acp} permission={permission} />}
            <PermissionOptionWarnings options={permission.options} acp={acp} program={permission.program} askKind={permission.askKind} />
            {expiry !== undefined && (
              <div className="dwa-hint" style={{ fontSize: 11 }}>{expiry}</div>
            )}
          </div>
        )
      })}
      {ui.elicitations.map(elicitation => (
        <div key={elicitation.requestId} style={{ marginTop: 8 }}>
          <ElicitationAskCard acp={acp} elicitation={elicitation} now={now} />
        </div>
      ))}
    </div>
  )
}

/**
 * The settings-page form for a structured question (CodeBuddy `AskUserQuestion`).
 *
 * WHY it exists here at all: this card is the ONLY answer surface for an ask
 * whose conversation is not open, and an `/acp` RPC ask never has one. Rendering
 * the approval options instead would offer "Always Allow" as the answer to a
 * question — the exact confusion the conversation card was built to remove.
 *
 * Same interaction rules as `PermissionQuestionCard`, inline-styled to match the
 * rest of this card (the dock's CSS classes are not loaded on this page).
 */
function MirrorQuestionForm(props: { acp: AcpStore; permission: PendingPermission }) {
  const { acp, permission } = props
  const questions = permission.questions ?? []
  const { draft: drafts, step, setDraft: setDrafts, setStep } = useAskForm<QuestionDrafts>(
    acp,
    permission.requestId,
    () => ({}),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const paged = questions.length > 1
  const lastStep = Math.max(0, questions.length - 1)
  const safeStep = Math.min(step, lastStep)
  const mustSubmit = questionNeedsExplicitSubmit(questions, drafts)
  const complete = questions.every((_, index) => draftAnswered(draftOf(drafts, index)))
  const send = (answers?: PermissionAnswersInput): void => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    // A failure is SHOWN, not swallowed like the approval buttons below: an
    // answer that never reached the agent leaves it waiting forever.
    void acp.respondPermission(permission.requestId, undefined, answers)
      .catch((failure: unknown) => { setError(failure instanceof Error ? failure.message : String(failure)) })
      .finally(() => { setBusy(false) })
  }
  const choose = (index: number, label: string, multi: boolean): void => {
    if (busy) return
    const updated = setDrafts(previous => ({ ...previous, [index]: pickDraftLabel(draftOf(previous, index), label, multi) }))
    if (!questionNeedsExplicitSubmit(questions, updated)) {
      send(questionAnswersOf(questions, updated))
      return
    }
    // Same rule as the conversation card: a decided single-select page moves on.
    if (paged && !multi && safeStep < lastStep) setStep(safeStep + 1)
  }
  const type = (index: number, text: string, multi: boolean): void => {
    if (busy) return
    setDrafts(previous => ({ ...previous, [index]: typeDraftCustom(draftOf(previous, index), text, multi) }))
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {questions.map((question, index) => {
        if (paged && index !== safeStep) return null
        const draft = draftOf(drafts, index)
        return (
          <div key={`${String(index)}:${question.question}`} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {paged && (
              <div style={{ color: 'var(--ntr-muted)', fontSize: 11 }}>
                {acp.label(`第 ${String(index + 1)} / ${String(questions.length)} 题`, `Question ${String(index + 1)} of ${String(questions.length)}`)}
              </div>
            )}
            <div style={{ fontSize: 12, lineHeight: 1.5 }}>
              {question.header !== undefined && (
                <span style={{ color: 'var(--ntr-muted)' }}>{question.header} · </span>
              )}
              {question.question}
            </div>
            {question.options.map((option, optionIndex) => {
              const picked = draft.labels.includes(option.label)
              return (
                <button
                  // Index in the key: two options may share a label (or be
                  // truncated to one), and a duplicate key would reuse state.
                  key={`${String(optionIndex)}:${option.label}`}
                  type="button"
                  className="dwa-btn"
                  style={{ textAlign: 'left', ...(picked ? { fontWeight: 600 } : {}) }}
                  disabled={busy}
                  onClick={() => { choose(index, option.label, question.multiSelect === true) }}
                >
                  {option.label}
                  {option.description !== undefined && (
                    <span style={{ color: 'var(--ntr-muted)' }}> · {option.description}</span>
                  )}
                </button>
              )
            })}
            <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ color: 'var(--ntr-muted)', fontSize: 11 }}>
                {acp.label('其他（自定义输入）', 'Other (custom answer)')}
              </span>
              <input
                type="text"
                className="dwa-input"
                style={{ fontSize: 12, padding: '4px 8px' }}
                value={draft.custom}
                disabled={busy}
                placeholder={acp.label('可在此输入自定义回答…', 'Type your own answer…')}
                onChange={event => { type(index, event.target.value, question.multiSelect === true) }}
              />
            </label>
          </div>
        )
      })}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {paged && (
          <>
            <button
              type="button"
              className="dwa-btn"
              disabled={busy || safeStep === 0}
              onClick={() => { setStep(safeStep - 1) }}
            >
              {acp.label('上一题', 'Previous')}
            </button>
            <button
              type="button"
              className="dwa-btn"
              disabled={busy || safeStep >= lastStep}
              onClick={() => { setStep(safeStep + 1) }}
            >
              {acp.label('下一题', 'Next')}
            </button>
          </>
        )}
        {mustSubmit && (
          <button
            type="button"
            className="dwa-btn"
            disabled={busy || !complete}
            onClick={() => { send(questionAnswersOf(questions, drafts)) }}
          >
            {busy && mustSubmit ? acp.label('提交中…', 'Submitting…') : acp.label('提交', 'Submit')}
          </button>
        )}
        <button
          type="button"
          className="dwa-btn dwa-btn-quiet"
          disabled={busy}
          onClick={() => { send() }}
        >
          {acp.label('取消', 'Cancel')}
        </button>
      </div>
      {error !== undefined && (
        <div
          className="dwa-hint"
          role="alert"
          style={{ color: 'var(--dsw-alias-state-error-primary, #b91c1c)' }}
        >
          {error}
        </div>
      )}
    </div>
  )
}
