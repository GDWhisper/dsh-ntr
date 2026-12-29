/**
 * Pending ACP elicitation form asks (`elicitation/create`) for the staged DSH
 * conversation, rendered as composer-width cards above the composer
 * (`conversation.input.dock`).
 *
 * Mirrors `PermissionDock`: self-gated on the pending frame set for this
 * `dshSessionId` (renders nothing for non-NTR conversations or when idle),
 * keeps arrival order, and never hijacks global Enter/Escape shortcuts.
 */

import { useId, useState } from 'react'
import type { ElicitationFieldView, ElicitationOption, ElicitationOutcome } from '../protocol.ts'
import { ensureAcpStyle, useUi } from './acp-ui.tsx'
import { useAskForm } from './ask-drafts.ts'
import { DeadlineBadge, PendingDockShell, useDeadlineClock } from './pending-dock.tsx'
import {
  buildElicitationContent,
  companionTitleEchoes,
  elicitationCompanionOf,
  elicitationsForSession,
  groupElicitationFields,
  initialElicitationDraft,
  isCompanionEchoCopy,
  type AcpStore,
  type ElicitationDraft,
  type PendingElicitation,
} from './store.ts'

const BOILERPLATE_AGENT_QUESTIONS_RE = /^The agent has (?:(?:a|\d+)\s+)?questions?\.?$/i

export interface ElicitationDockProps {
  acp: AcpStore
  sessionId: string
}

export function ElicitationDock({ acp, sessionId }: ElicitationDockProps) {
  ensureAcpStyle()
  const ui = useUi(acp)
  const pending = elicitationsForSession(ui.elicitations, String(sessionId))
  const now = useDeadlineClock(pending.some(item => item.deadlineAt !== undefined))
  // Collapsing is a view preference, never persisted: a refresh or a new ask
  // keeps the user's choice for this mount only, and a newly arrived ask does
  // not pop the dock back open over the transcript they were reading.
  const [collapsed, setCollapsed] = useState(false)
  const cardsId = useId()
  if (pending.length === 0) return null
  // The collapsed row can only show one countdown: the ask that expires first
  // is the one the user would lose by staying collapsed.
  const nearestDeadline = pending.reduce<number | undefined>((nearest, item) => {
    if (item.deadlineAt === undefined) return nearest
    return nearest === undefined || item.deadlineAt < nearest ? item.deadlineAt : nearest
  }, undefined)
  return (
    <PendingDockShell
      className="ntr-elicit-dock"
      ariaLabel={acp.label('待回答的智能体提问', 'Pending agent questions')}
    >
      {collapsed && (
        <div className="ntr-elicit-collapsed">
          <span className="ntr-elicit-collapsed-text" aria-live="polite">
            {acp.label(
              `已收起 ${String(pending.length)} 个待回答的提问`,
              `${String(pending.length)} pending question(s) collapsed`,
            )}
          </span>
          <DeadlineBadge acp={acp} deadlineAt={nearestDeadline} now={now} mode="abort" />
          <button
            type="button"
            className="ntr-elicit-quiet"
            aria-expanded={false}
            aria-controls={cardsId}
            onClick={() => { setCollapsed(false) }}
          >
            {acp.label('展开', 'Expand')}
          </button>
        </div>
      )}
      {/* Cards stay mounted while collapsed (`hidden`, not unmounted) so paging
          position and typed drafts survive the round trip. The collapse gesture
          rides in each card's own head row, so the dock never spends a whole
          row of its own on it. */}
      <div className="ntr-elicit-cards" id={cardsId} hidden={collapsed}>
        {pending.map(item => (
          <ElicitationAskCard
            key={item.requestId}
            acp={acp}
            elicitation={item}
            now={now}
            collapseControlsId={cardsId}
            onCollapse={() => { setCollapsed(true) }}
          />
        ))}
      </div>
    </PendingDockShell>
  )
}

function omittedNotice(acp: AcpStore, fields: number | undefined, options: number | undefined): string {
  const parts: string[] = []
  if (fields !== undefined && fields > 0) parts.push(acp.label(`${String(fields)} 个字段`, `${String(fields)} field(s)`))
  if (options !== undefined && options > 0) parts.push(acp.label(`${String(options)} 个选项`, `${String(options)} option(s)`))
  return acp.label(
    `部分内容超过上限已省略：${parts.join('、')}`,
    `Content over the cap was omitted: ${parts.join(', ')}`,
  )
}

function cardHeaderCopy(acp: AcpStore, elicitation: PendingElicitation): { headline: string; subtitles: string[] } {
  const title = elicitation.title?.trim() ?? ''
  const msg = elicitation.message.trim()
  const desc = elicitation.description?.trim() ?? ''
  const boilerplate = BOILERPLATE_AGENT_QUESTIONS_RE.test(msg)
  const headline = title !== ''
    ? title
    : (msg !== '' && !boilerplate
      ? msg
      : acp.label('智能体提问', 'Agent questions'))
  const subtitles: string[] = []
  if (title !== '' && msg !== '' && !boilerplate && msg !== title) subtitles.push(msg)
  if (desc !== '' && desc !== headline && !subtitles.includes(desc)) subtitles.push(desc)
  return { headline, subtitles }
}

function splitRecommendedOption(label: string): { text: string; recommended: boolean } {
  const trimmed = label.trim()
  const leading = /^\(Recommended\)\s+(.+)$/i.exec(trimmed)
  if (leading !== null) return { text: leading[1]!, recommended: true }
  const trailing = /^(.+?)\s*\(Recommended\)$/i.exec(trimmed)
  if (trailing !== null) return { text: trailing[1]!, recommended: true }
  return { text: label, recommended: false }
}

function companionFieldCopy(
  acp: AcpStore,
  field: ElicitationFieldView,
  companionTo: ElicitationFieldView | undefined,
): { label: string; description?: string; placeholder?: string } {
  if (companionTo === undefined) {
    return {
      label: field.title,
      ...(field.description === undefined ? {} : { description: field.description }),
    }
  }
  // Agents title this box "Other" (Antigravity) or "<question> (other)"
  // (OpenCode, and claude-agent-acp's "Other"). Both only restate the pairing
  // and repeat the question printed one line above, so the card supplies the
  // label; a title carrying its own meaning — including a distinct
  // "<something else> (other)" — is kept verbatim.
  const titleEchoes = isCompanionEchoCopy(field.title) || companionTitleEchoes(companionTo, field)
  const label = titleEchoes
    ? acp.label('其他补充（可选）', 'Other')
    : field.title
  const placeholder = acp.label('可在此输入补充说明或自定义回答…', 'Optional custom answer…')
  // Agents often repeat the whole question as "Optional free-form answer to: <question>",
  // or say nothing but "Type your own answer" — both are already covered by the
  // label above. A description carrying an instruction is kept.
  const suppressDesc = field.description === undefined || isCompanionEchoCopy(field.description)
  return {
    label,
    placeholder,
    ...(suppressDesc || field.description === undefined ? {} : { description: field.description }),
  }
}

/**
 * One pending form ask. `onCollapse` is supplied only by the conversation dock:
 * the settings-panel mirror renders the same card with no collapse gesture,
 * because collapsing there would hide nothing that covers a transcript.
 */
export function ElicitationAskCard(props: {
  acp: AcpStore
  elicitation: PendingElicitation
  now?: number
  onCollapse?: () => void
  collapseControlsId?: string
}) {
  ensureAcpStyle()
  const { acp, elicitation, now, onCollapse, collapseControlsId } = props
  const ownNow = useDeadlineClock(now === undefined && elicitation.deadlineAt !== undefined)
  const effectiveNow = now ?? ownNow
  // Draft and page live in the store-scoped cache (`ask-drafts.ts`), not in
  // component state: switching chats remounts the whole dock, and the answers
  // already typed must still be there when the user comes back.
  const { draft, step, setDraft, setStep } = useAskForm<ElicitationDraft>(
    acp,
    elicitation.requestId,
    () => initialElicitationDraft(elicitation.fields),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const pages = groupElicitationFields(elicitation.fields)
  const lastStep = Math.max(0, pages.length - 1)
  const safeStep = Math.min(step, lastStep)
  const currentPage = pages[safeStep] ?? []
  const paged = pages.length > 1
  const visibleFields = paged ? currentPage : elicitation.fields

  const submit = (outcome: ElicitationOutcome): void => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    void acp.respondElicitation(elicitation.requestId, outcome)
      .catch((failure: unknown) => {
        setError(failure instanceof Error ? failure.message : String(failure))
      })
      .finally(() => { setBusy(false) })
  }

  const onAccept = (): void => {
    const fields = safeStep < lastStep ? currentPage : elicitation.fields
    const built = buildElicitationContent(fields, draft, (zh, en) => acp.label(zh, en))
    if (!built.ok) {
      setError(built.error)
      return
    }
    if (safeStep < lastStep) {
      setError(undefined)
      setStep(safeStep + 1)
      return
    }
    submit({ action: 'accept', content: built.content })
  }

  const setField = (name: string, value: string | boolean | string[]): void => {
    setError(undefined)
    setDraft(prev => ({ ...prev, [name]: value }))
  }

  const { headline, subtitles } = cardHeaderCopy(acp, elicitation)

  return (
    <div className="ntr-elicit-card">
      <div className="ntr-elicit-head">
        <div className="ntr-elicit-head-row">
          <div className="ntr-elicit-title">{headline}</div>
          {(paged || elicitation.deadlineAt !== undefined || onCollapse !== undefined) && (
            <div className="ntr-elicit-head-meta">
              {paged && (
                <span className="ntr-elicit-step" aria-live="polite">
                  {acp.label(`问题 ${String(safeStep + 1)} / ${String(pages.length)}`, `Question ${String(safeStep + 1)} of ${String(pages.length)}`)}
                </span>
              )}
              <DeadlineBadge acp={acp} deadlineAt={elicitation.deadlineAt} now={effectiveNow} mode="abort" />
              {onCollapse !== undefined && (
                <button
                  type="button"
                  className="ntr-elicit-quiet ntr-elicit-collapse"
                  aria-expanded
                  aria-controls={collapseControlsId}
                  title={acp.label('收起提问卡，避免遮挡聊天内容', 'Collapse the question cards so they stop covering the chat')}
                  onClick={onCollapse}
                >
                  {acp.label('收起', 'Collapse')}
                </button>
              )}
            </div>
          )}
        </div>
        {subtitles.map((line, i) => (
          <div key={i} className="ntr-elicit-desc">{line}</div>
        ))}
      </div>
      {visibleFields.length > 0 && (
        <div className="ntr-elicit-fields">
          {visibleFields.map((field, index) => {
            // The companion relation is read from the SCHEMA SHAPE, never from a
            // `<key>_other` suffix: agents name the key differently
            // (Antigravity `_other`, OpenCode `_custom`) while meaning the same
            // thing.
            const companionTo = elicitationCompanionOf(visibleFields, index)
            return (
              <ElicitationFieldRow
                key={field.name}
                acp={acp}
                field={field}
                companionTo={companionTo}
                value={draft[field.name]}
                disabled={busy}
                onChange={value => { setField(field.name, value) }}
              />
            )
          })}
        </div>
      )}
      {safeStep === lastStep && ((elicitation.omittedFields ?? 0) > 0 || (elicitation.omittedOptions ?? 0) > 0) && (
        <div className="ntr-elicit-desc ntr-elicit-omitted">
          {omittedNotice(acp, elicitation.omittedFields, elicitation.omittedOptions)}
        </div>
      )}
      <div className="ntr-elicit-actions">
        <div className="ntr-elicit-actions-nav">
          {safeStep > 0 && (
            <button type="button" className="ntr-elicit-secondary" disabled={busy} onClick={() => { setError(undefined); setStep(safeStep - 1) }}>
              {acp.label('上一步', 'Back')}
            </button>
          )}
          <button type="button" className="ntr-elicit-submit" disabled={busy} onClick={onAccept}>
            {safeStep < lastStep ? acp.label('下一步', 'Next') : acp.label('提交', 'Submit')}
          </button>
        </div>
        <div className="ntr-elicit-actions-dismiss">
          <button type="button" className="ntr-elicit-quiet" disabled={busy} onClick={() => { submit({ action: 'decline' }) }}>
            {acp.label('跳过', 'Decline')}
          </button>
          <button type="button" className="ntr-elicit-quiet" disabled={busy} onClick={() => { submit({ action: 'cancel' }) }}>
            {acp.label('取消', 'Cancel')}
          </button>
        </div>
      </div>
      {error !== undefined && (
        <div className="ntr-permission-error" role="alert">{error}</div>
      )}
    </div>
  )
}

function ElicitationIndicator({ kind, active }: { kind: 'radio' | 'checkbox'; active: boolean }) {
  return (
    <span className={`ntr-elicit-indicator${active ? ' is-selected' : ''}`} aria-hidden="true">
      <svg viewBox="0 0 16 16" width="15" height="15" fill="none">
        {kind === 'radio' ? (
          <>
            <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.5" />
            {active && <circle cx="8" cy="8" r="3.25" fill="currentColor" />}
          </>
        ) : active ? (
          <>
            <rect x="1.75" y="1.75" width="12.5" height="12.5" rx="3.25" fill="currentColor" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="M4.6 8.2 7 10.6 11.4 5.6"
              stroke="var(--dsw-alias-label-primary-foreground, #fff)"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        ) : (
          <rect x="1.75" y="1.75" width="12.5" height="12.5" rx="3.25" stroke="currentColor" strokeWidth="1.5" />
        )}
      </svg>
    </span>
  )
}

function ElicitationOptionButton(props: {
  acp: AcpStore
  kind: 'radio' | 'checkbox'
  option: ElicitationOption
  active: boolean
  disabled: boolean
  onClick: () => void
}) {
  const { acp, kind, option, active, disabled, onClick } = props
  const { text, recommended } = splitRecommendedOption(option.label)
  return (
    <button
      type="button"
      role={kind}
      aria-checked={active}
      disabled={disabled}
      className={`ntr-elicit-option${active ? ' is-selected' : ''}`}
      onClick={onClick}
    >
      <ElicitationIndicator kind={kind} active={active} />
      <span className="ntr-elicit-option-body">
        <span className="ntr-elicit-option-label">
          <span>{text}</span>
          {recommended && (
            <>
              {' '}
              <span className="ntr-elicit-rec-badge">{acp.label('推荐', 'Recommended')}</span>
            </>
          )}
        </span>
        {option.description !== undefined && (
          <span className="ntr-elicit-option-desc">{option.description}</span>
        )}
      </span>
    </button>
  )
}

function ElicitationFieldRow(props: {
  acp: AcpStore
  field: ElicitationFieldView
  companionTo?: ElicitationFieldView
  value: string | boolean | string[] | undefined
  disabled: boolean
  onChange: (value: string | boolean | string[]) => void
}) {
  const { acp, field, companionTo, value, disabled, onChange } = props

  if (field.kind === 'boolean') {
    const checked = value === true
    return (
      <label className="ntr-elicit-field ntr-elicit-checkbox-row">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={e => { onChange(e.target.checked) }}
        />
        <span className="ntr-elicit-field-label">
          {field.title}
          {field.required && <span className="ntr-elicit-required">*</span>}
        </span>
        {field.description !== undefined && <span className="ntr-elicit-field-desc">{field.description}</span>}
      </label>
    )
  }

  if (field.kind === 'single-select' && field.options !== undefined && field.options.length > 0) {
    const selected = typeof value === 'string' ? value : ''
    return (
      <div className="ntr-elicit-field" role="radiogroup" aria-label={field.title}>
        <div className="ntr-elicit-field-label">
          {field.title}
          {field.required && <span className="ntr-elicit-required">*</span>}
        </div>
        {field.description !== undefined && <div className="ntr-elicit-field-desc">{field.description}</div>}
        <div className="ntr-elicit-options">
          {field.options.map(option => (
            <ElicitationOptionButton
              key={option.value}
              acp={acp}
              kind="radio"
              option={option}
              active={selected === option.value}
              disabled={disabled}
              onClick={() => { onChange(option.value) }}
            />
          ))}
        </div>
      </div>
    )
  }

  if (field.kind === 'multi-select' && field.options !== undefined && field.options.length > 0) {
    const selected = Array.isArray(value) ? value : []
    const toggle = (optionValue: string): void => {
      const next = selected.includes(optionValue)
        ? selected.filter(v => v !== optionValue)
        : [...selected, optionValue]
      onChange(next)
    }
    return (
      <div className="ntr-elicit-field" role="group" aria-label={field.title}>
        <div className="ntr-elicit-field-label">
          {field.title}
          {field.required && <span className="ntr-elicit-required">*</span>}
        </div>
        {field.description !== undefined && <div className="ntr-elicit-field-desc">{field.description}</div>}
        <div className="ntr-elicit-options">
          {field.options.map(option => (
            <ElicitationOptionButton
              key={option.value}
              acp={acp}
              kind="checkbox"
              option={option}
              active={selected.includes(option.value)}
              disabled={disabled}
              onClick={() => { toggle(option.value) }}
            />
          ))}
        </div>
      </div>
    )
  }

  const inputType = field.kind === 'number' || field.kind === 'integer'
    ? 'number'
    : field.format === 'email'
      ? 'email'
      : field.format === 'uri'
        ? 'url'
        : field.format === 'date'
          ? 'date'
          : 'text'
  const copy = companionFieldCopy(acp, field, companionTo)

  return (
    <label className={`ntr-elicit-field${companionTo !== undefined ? ' ntr-elicit-field-companion' : ''}`}>
      <span className="ntr-elicit-field-label">
        {copy.label}
        {field.required && <span className="ntr-elicit-required">*</span>}
      </span>
      {copy.description !== undefined && <span className="ntr-elicit-field-desc">{copy.description}</span>}
      <input
        type={inputType}
        className="ntr-elicit-input"
        value={typeof value === 'string' ? value : ''}
        placeholder={copy.placeholder}
        disabled={disabled}
        step={field.kind === 'integer' ? 1 : field.kind === 'number' ? 'any' : undefined}
        min={field.minimum}
        max={field.maximum}
        minLength={field.minLength}
        maxLength={field.maxLength}
        onChange={e => { onChange(e.target.value) }}
      />
    </label>
  )
}
