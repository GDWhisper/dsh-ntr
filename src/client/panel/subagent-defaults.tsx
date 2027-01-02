/**
 * The agent delegation config (「子智能体委派配置」) of the subagent card. It edits
 * ONLY the `acp_delegate` tool's per-agent profile — which agent a delegation
 * lands on when the caller names none, and per-agent model / thought-level /
 * mode defaults plus the identity tag and the free-text description the caller
 * reads before choosing. It never touches the chat plane's own selections.
 *
 * Value chain per axis: explicit tool argument > this section's persisted
 * default > the agent process's own default. The view the host reports is the
 * authority; every write goes through `acp.setDelegateSettings` (immediate RPC,
 * optimistic + authoritative, revert-on-failure handled by the store).
 *
 * Stale marking is derived HERE against the catalog / roster — the host sends
 * no stale flag. A persisted value the catalog no longer offers is kept and
 * shown as a warning-colored「X（已失效）」option, never auto-cleared; a
 * default agent that left the roster is kept as「X（已删除）」. When the
 * catalog is simply unread there is no evidence of staleness, so the value is
 * kept as a plain option and a「获取目录」gesture offers to populate it.
 *
 * Catalog reads are the memory-only `loadCachedModels` (never spawns). The only
 * spawn is the explicit「获取目录 / 刷新目录」button (`probeModels`) in the model
 * field's label row: a probe can start an agent process, so freshness is never
 * bought by opening the page — the field shows the snapshot's age next to that
 * button and the user decides.
 * Reads are gated on the section being visible so a hidden page pulls nothing.
 *
 * Colors follow constraint 34 through host alias tokens; literals sit only in
 * var() fallbacks. Copy is one line per control (constraint 33); override facts
 * hang on the row they override and a reset appears only on a real override.
 */
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import type { AcpAgentCatalog, AcpCatalogChoice, AcpCatalogOption, AcpDelegateAgentDefaults, AcpDelegateSettings } from '../../protocol.ts'
import { DELEGATE_DESCRIPTION_MAX } from '../../protocol.ts'
import type { AcpStore, UiState } from '../store.ts'
import { orderDelegateAgentViews } from '../../impl/delegate-doc.ts'
import { PillSwitch } from '../skills-mcp-preference.tsx'
import { formatModelChoiceLabel, programKeyForAgent } from '../agent-label-text.ts'
import { AgentAvatar } from './agent-avatar.tsx'
import { IdentityField } from './delegate-identity.tsx'
import { DelegateDragHandle, useDelegateReorder } from './delegate-reorder.tsx'
import { SearchableSelect, type SearchableSelectOption } from './searchable-select.tsx'

/** Warn foreground for a kept-but-stale / deleted option (constraint 34). */
const WARN_FG = 'var(--dsw-alias-state-warn-primary, #b45309)'

/**
 * The thought-level option ONE model publishes, mirroring the host's
 * `CatalogService.modelReasoning` read rule on the cached `AcpAgentCatalog`:
 * `undefined` = never observed (no evidence), `null` = observed WITHOUT the
 * axis, an option = that model's own levels. With no model picked the catalog's
 * current model is the one described. Another model's levels are never borrowed.
 */
export function thoughtOptionForModel(
  catalog: AcpAgentCatalog | undefined,
  modelValue: string | undefined,
): AcpCatalogOption | null | undefined {
  if (catalog === undefined) return undefined
  const observed = modelValue !== undefined && modelValue !== ''
    ? modelValue
    : catalog.model?.currentValue ?? undefined
  if (observed === undefined) return catalog.thought ?? undefined
  const recorded = catalog.thoughtByModel
  if (recorded !== undefined && Object.prototype.hasOwnProperty.call(recorded, observed)) {
    return recorded[observed] ?? null
  }
  // A catalog written before the per-model map existed: its agent-level slot
  // describes the model it names, so that one model keeps its answer.
  if (catalog.model?.currentValue === observed) return catalog.thought ?? undefined
  return undefined
}

/**
 * The known choices for one axis. `undefined` = the catalog is UNREAD (no
 * staleness evidence: the kept value stays plain and the row offers「获取目录」);
 * `[]` = the catalog WAS read but the axis is absent, so a kept value is stale
 * (the runtime refuses an explicit model/mode and degrades a level with a note).
 * The effort axis distinguishes the same two states through the per-model
 * observation: `null` (observed without the axis) maps to `[]` here, while an
 * unobserved model stays `undefined` — no evidence, exactly like the host read.
 */
export function axisChoices(
  catalog: AcpAgentCatalog | undefined,
  axis: 'model' | 'effort' | 'mode',
  modelValue: string | undefined,
): AcpCatalogChoice[] | undefined {
  if (axis === 'effort') {
    const thought = thoughtOptionForModel(catalog, modelValue)
    if (thought === undefined) return undefined
    return thought === null ? [] : thought.choices
  }
  if (catalog === undefined) return undefined
  const slot = axis === 'model' ? catalog.model : catalog.mode
  return slot?.choices ?? []
}

/** A persisted value is stale only when a KNOWN list excludes it. */
export function isStaleValue(value: string | undefined, choices: AcpCatalogChoice[] | undefined): boolean {
  if (value === undefined || choices === undefined) return false
  return !choices.some(choice => choice.value === value)
}

/**
 * The agent process's own current VALUE on one axis — what a「默认」selection
 * resolves to at runtime, read from the SAME slots {@link
 * resolvedAxisDefaultLabel} spells out (one read rule, two consumers: the
 * dropdown's parentheses and the folded head's pill). `undefined` = nothing to
 * name: an unread catalog, a missing / boolean slot, a null or empty current
 * value, or — effort only — a model never observed with the axis. The pill name
 * comes from {@link axisValueName}, so a value absent from the axis's own list
 * spells raw instead of borrowing an alias.
 */
export function processDefaultValue(
  catalog: AcpAgentCatalog | undefined,
  axis: 'model' | 'effort' | 'mode',
  modelValue: string | undefined,
): string | undefined {
  const slot = axis === 'effort'
    ? thoughtOptionForModel(catalog, modelValue)
    : axis === 'model' ? catalog?.model : catalog?.mode
  if (slot === undefined || slot === null || slot.kind === 'boolean') return undefined
  const value = slot.currentValue
  return value === null || value === '' ? undefined : value
}

/**
 * The copy the「默认」option wraps a row in, plus the markers the unlisted and
 * stale rows append. Held once and reused by the width budget below, so a
 * wording change cannot silently break the cap.
 */
const OPTION_COPY = {
  defaultOpen: { zh: '默认（', en: 'Default (' },
  defaultClose: { zh: '）', en: ')' },
  unlisted: { zh: '，未在列表中', en: ', not listed' },
  stale: { zh: '（已失效）', en: ' (stale)' },
} as const

/** Columns one string occupies: East Asian wide and emoji code points take two. */
export function textColumns(text: string): number {
  let columns = 0
  for (const character of text) columns += wideCharacter(character) ? 2 : 1
  return columns
}

function wideCharacter(character: string): boolean {
  const code = character.codePointAt(0) ?? 0
  return (code >= 0x1100 && code <= 0x115f) // Hangul Jamo
    || (code >= 0x2e80 && code <= 0xa4cf) // CJK radicals … Yi
    || (code >= 0xac00 && code <= 0xd7a3) // Hangul syllables
    || (code >= 0xf900 && code <= 0xfaff) // CJK compatibility ideographs
    || (code >= 0xfe30 && code <= 0xfe4f) // CJK compatibility forms
    || (code >= 0xff00 && code <= 0xff60) // Fullwidth forms
    || (code >= 0xffe0 && code <= 0xffe6)
    || (code >= 0x1f300 && code <= 0x1faff) // Emoji
}

/**
 * The widest a RENDERED option may get, in text columns — the number a native
 * `<select>` popup sizes itself to (it has no CSS cap of any kind). One agent's
 * paragraph-long mode description pushed the list past the dialog (user
 * report, 2026-11-23). 56 columns stays inside the panel's own content width.
 *
 * The popup sizes to the WIDEST option, and the「默认」row carries decoration
 * around an ordinary row, so the row budget is what remains after that.
 */
export const CHOICE_OPTION_MAX = 56

/** Widest「默认」decoration across both locales, measured from the copy above. */
const DEFAULT_WRAPPER_COLUMNS = Math.max(
  textColumns(OPTION_COPY.defaultOpen.zh) + textColumns(OPTION_COPY.defaultClose.zh),
  textColumns(OPTION_COPY.defaultOpen.en) + textColumns(OPTION_COPY.defaultClose.en),
)
/** Widest unlisted marker across both locales. */
const UNLISTED_MARK_COLUMNS = Math.max(textColumns(OPTION_COPY.unlisted.zh), textColumns(OPTION_COPY.unlisted.en))
/** Widest stale marker across both locales. */
const STALE_MARK_COLUMNS = Math.max(textColumns(OPTION_COPY.stale.zh), textColumns(OPTION_COPY.stale.en))

/**
 * Widest row text: {@link CHOICE_OPTION_MAX} less the「默认」wrapper, so the
 * default row (and every marked row) stays inside the popup budget too.
 */
export const CHOICE_LABEL_MAX = CHOICE_OPTION_MAX - DEFAULT_WRAPPER_COLUMNS

/** Widest raw value the unlisted「默认」row may spell — marker and wrapper budgeted. */
const UNLISTED_VALUE_MAX = CHOICE_OPTION_MAX - DEFAULT_WRAPPER_COLUMNS - UNLISTED_MARK_COLUMNS

/** Widest raw value a stale kept row may spell — the stale marker budgeted. */
const STALE_VALUE_MAX = CHOICE_OPTION_MAX - STALE_MARK_COLUMNS

/**
 * Cut one label at `max` columns, preferring the last word that still fits —
 * the last space is used only when it leaves at least 14 columns of row, so
 * the tail is not thrown away for a two-word sliver. `…` marks the cut, cut
 * points stay on code-point boundaries, and rows that already fit come back
 * untouched ("name · description" rows and camelCase model names included).
 */
export function clipChoiceText(text: string, max: number = CHOICE_LABEL_MAX): string {
  if (textColumns(text) <= max) return text
  let columns = 0
  let end = 0
  for (const character of text) {
    const width = wideCharacter(character) ? 2 : 1
    // One column is reserved for the ellipsis.
    if (columns + width > max - 1) break
    columns += width
    end += character.length
  }
  let head = text.slice(0, end)
  const space = head.lastIndexOf(' ')
  if (space >= 0 && textColumns(head.slice(0, space)) >= max - 14) head = head.slice(0, space)
  return `${head.trimEnd()}…`
}

/**
 * The row text ONE catalog choice spells — the single source shared by the
 * axis dropdown's ordinary rows and the「默认」parentheses. The agent's own
 * description rides along (consumption multipliers live there), so same-name
 * variants stay distinguishable; no description → the bare name. The row is
 * capped at {@link CHOICE_LABEL_MAX} columns so a long description cannot
 * widen the native list (see {@link CHOICE_OPTION_MAX}'s note).
 */
export function choiceLabel(choice: AcpCatalogChoice, program?: string): string {
  const display = formatModelChoiceLabel(program, choice.name)
  const name = display.inline
  const desc = choice.description?.trim()
  const hasDesc = desc !== undefined && desc !== '' && desc !== display.trailing
  const row = hasDesc ? `${name} · ${desc}` : name
  return clipChoiceText(row)
}

/**
 * The process-own default LABEL one axis's「默认」option spells out in
 * parentheses, read from the slot's `currentValue` ({@link
 * processDefaultValue}) — the same fact the whole UI treats as the agent
 * process's own current default. `undefined` = nothing to name (unread
 * catalog, missing / boolean slot, no current value), so the
 * option stays plain「默认」. The effort axis reads the SAME effective-model
 * slot as `axisChoices`. A hit spells the SAME `choiceLabel` text as that
 * choice's ordinary row (`listed: true`), so the parentheses match a row
 * verbatim. A value absent from `choices` — or a choice with an empty name —
 * falls back to the raw value with `listed: false` (the option marks it
 * 「未在列表中」, and the control's hover title explains why no description is
 * available); no alias mapping is ever guessed, and the raw fallback is capped
 * like every other row so one long id cannot widen the list either.
 */
export function resolvedAxisDefaultLabel(
  catalog: AcpAgentCatalog | undefined,
  axis: 'model' | 'effort' | 'mode',
  modelValue: string | undefined,
  program?: string,
): { text: string; listed: boolean } | undefined {
  const value = processDefaultValue(catalog, axis, modelValue)
  if (value === undefined) return undefined
  const choice = (axisChoices(catalog, axis, modelValue) ?? []).find(candidate => candidate.value === value)
  return choice !== undefined && choice.name !== ''
    ? { text: choiceLabel(choice, axis === 'model' ? program : undefined), listed: true }
    // The marker's columns come out of the same option budget, so the「默认」
    // row cannot become the widest row and widen the popup after all.
    : { text: clipChoiceText(value, UNLISTED_VALUE_MAX), listed: false }
}

/** The「默认」option's text for one resolved process default, in the active locale. */
function defaultOptionText(acp: AcpStore, label: { text: string; listed: boolean }): string {
  const { defaultOpen, defaultClose, unlisted } = OPTION_COPY
  // Clamped HERE as well, not only by `resolvedAxisDefaultLabel`: the budget
  // belongs to the rendering point, so a future caller cannot widen the popup.
  const text = label.listed
    ? clipChoiceText(label.text, CHOICE_LABEL_MAX)
    : clipChoiceText(label.text, UNLISTED_VALUE_MAX)
  const middle = label.listed ? text : `${text}${unlisted.zh}`
  const middleEn = label.listed ? text : `${text}${unlisted.en}`
  return acp.label(`${defaultOpen.zh}${middle}${defaultClose.zh}`, `${defaultOpen.en}${middleEn}${defaultClose.en}`)
}

/** The kept-row text of a value the catalog no longer offers, in the active locale. */
function staleValueText(acp: AcpStore, text: string): string {
  const { stale } = OPTION_COPY
  return acp.label(`${text}${stale.zh}`, `${text}${stale.en}`)
}

/** Whether an agent may participate in `acp_delegate` (absent = enabled). */
export function isDelegateAgentEnabled(
  agentDefaults: Record<string, AcpDelegateAgentDefaults> | undefined,
  agentId: string,
): boolean {
  return agentDefaults?.[agentId]?.enabled !== false
}

/** Array equality for the persisted delegation order; the empty list means the same as absent. */
function sameAgentOrder(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = a ?? []
  const right = b ?? []
  return left.length === right.length && left.every((id, index) => id === right[index])
}

/** Canonical equality of two per-agent entries (absent axis = follow default, absent enabled = true). */
export function delegateEntriesEqual(
  a: AcpDelegateAgentDefaults | undefined,
  b: AcpDelegateAgentDefaults | undefined,
): boolean {
  return (a?.enabled !== false) === (b?.enabled !== false)
    && (a?.model ?? undefined) === (b?.model ?? undefined)
    && (a?.effort ?? undefined) === (b?.effort ?? undefined)
    && (a?.mode ?? undefined) === (b?.mode ?? undefined)
    && (a?.description ?? undefined) === (b?.description ?? undefined)
    && (a?.identity ?? undefined) === (b?.identity ?? undefined)
}

/**
 * The caller-facing description input. The draft lives in the ROW (not here) so
 * the identity control can read what the user is typing before it is committed:
 * a preset pick must never overwrite an un-blurred edit. This component is
 * therefore controlled — typing must not fire one RPC per keystroke, while a
 * value that lands from another tab (or a config reset) replaces the draft
 * through the row's sync effect.
 */
function DescriptionInput(props: {
  acp: AcpStore
  title: string
  draft: string
  onDraft: (raw: string) => void
  onCommit: (raw: string) => void
}) {
  const { acp, title, draft, onDraft, onCommit } = props
  const label = acp.label('描述（写给主智能体看）', 'Description (shown to the caller)')
  return (
    <label className="dwa-field" style={{ marginTop: 12 }}>
      <span className="dwa-field-label">{label}</span>
      <input
        className="dwa-input"
        aria-label={`${label} · ${title}`}
        maxLength={DELEGATE_DESCRIPTION_MAX}
        placeholder={acp.label('这个 agent 擅长什么，什么时候该用它', 'What this agent is good at, and when to use it')}
        value={draft}
        onChange={event => onDraft(event.target.value)}
        onBlur={() => onCommit(draft)}
      />
    </label>
  )
}

/** The「当前：X」fact the default option names; undefined when nothing is set. */
export function resolvedDefaultAgent(delegate: AcpDelegateSettings): string | undefined {
  return delegate.resolvedDefaultAgent ?? delegate.globalDefaultAgent
}

/**
 * How old the cached catalog is, in words — the fact that makes a stale value
 * self-explanatory without spending a probe. `undefined` when the snapshot was
 * never dated (an older host file).
 */
export function catalogAge(updatedAt: number | undefined, now: number = Date.now()): { zh: string; en: string } | undefined {
  if (updatedAt === undefined || updatedAt <= 0) return undefined
  const minutes = Math.floor(Math.max(0, now - updatedAt) / 60_000)
  if (minutes < 1) return { zh: '刚刚', en: 'a moment ago' }
  if (minutes < 60) return { zh: `${minutes} 分钟前`, en: `${minutes} min ago` }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return { zh: `${hours} 小时前`, en: `${hours} h ago` }
  const days = Math.floor(hours / 24)
  return { zh: `${days} 天前`, en: `${days} d ago` }
}

/** One axis dropdown: 「默认」 + known choices + the kept persisted value. */
function AxisSelect(props: {
  acp: AcpStore
  title: string
  axis: 'model' | 'effort' | 'mode'
  program?: string
  value: string | undefined
  choices: AcpCatalogChoice[] | undefined
  /** Resolved process-own default label; undefined keeps the option plain「默认」. */
  defaultLabel?: { text: string; listed: boolean }
  onChange: (value: string | undefined) => void
  /** Optional inline controls beside the field label (the model field carries the catalog refresh). */
  header?: ReactNode
}) {
  const { acp, title, axis, program, value, choices, defaultLabel, onChange, header } = props
  const selectId = useId()
  const axisName = axis === 'model' ? acp.label('模型', 'Model')
    : axis === 'effort' ? acp.label('思考等级', 'Thought level')
      : acp.label('权限', 'Permission')
  const stale = isStaleValue(value, choices)
  // A persisted value the known list omits stays selectable; an unread catalog
  // keeps it plain (no staleness evidence yet).
  const kept = value !== undefined && !(choices ?? []).some(choice => choice.value === value)
  // An agent can report a current value it never lists (CodeBuddy reports
  // `hy4free` while offering `hy4flash-free`), so there is no description for
  // it. The marker says that in plain words; the hover title explains why
  // without spending one of the row's copy lines (constraint 33).
  const unlistedHint = defaultLabel === undefined || defaultLabel.listed
    ? undefined
    : acp.label(
      `${defaultLabel.text} 是智能体报告的当前值，但它自己的列表里没有这一项，所以没有说明可显示。`,
      `${defaultLabel.text} is what the agent reports as current, but the agent's own list does not include it, so no description is available.`,
    )
  const defaultOptionLabel = defaultLabel === undefined ? acp.label('默认', 'Default') : defaultOptionText(acp, defaultLabel)
  if (axis === 'model') {
    const staleModelDetail = acp.label(
      '目录中已无该模型，请重新选择或恢复默认。',
      'This model is no longer in the catalog; pick another or reset to default.',
    )
    const modelOptions: SearchableSelectOption[] = [
      { id: '', label: defaultOptionLabel },
      ...(kept && value !== '' ? [{
        id: value,
        label: stale ? staleValueText(acp, value) : value,
        ...(stale ? { detail: staleModelDetail } : {}),
      }] : []),
      ...(choices ?? []).map(choice => {
        const desc = choice.description?.trim()
        const rawName = choice.name === '' ? choice.value : choice.name
        const display = formatModelChoiceLabel(program, rawName)
        const hasDesc = desc !== undefined && desc !== '' && desc !== display.trailing
        return {
          id: choice.value,
          label: hasDesc ? display.inline : display.label,
          ...(!hasDesc && display.trailing !== undefined ? { trailing: display.trailing } : {}),
          ...(hasDesc ? { detail: desc, selectedDetail: desc } : {}),
        }
      }),
    ]
    return (
      <div className="dwa-field" title={unlistedHint}>
        <div className="dwa-field-head">
          <label className="dwa-field-label" htmlFor={selectId}>{axisName}</label>
          {header !== undefined && <span className="dwa-field-tools">{header}</span>}
        </div>
        <SearchableSelect
          acp={acp}
          id={selectId}
          label={`${axisName} · ${title}`}
          value={value ?? ''}
          options={modelOptions}
          title={value === undefined || value === '' ? unlistedHint : undefined}
          onPick={id => onChange(id === '' ? undefined : id)}
        />
      </div>
    )
  }
  return (
    <div className="dwa-field" title={unlistedHint}>
      <div className="dwa-field-head">
        <label className="dwa-field-label" htmlFor={selectId}>{axisName}</label>
        {header !== undefined && <span className="dwa-field-tools">{header}</span>}
      </div>
      <select
        id={selectId}
        className="dwa-select"
        aria-label={`${axisName} · ${title}`}
        value={value ?? ''}
        onChange={event => onChange(event.target.value === '' ? undefined : event.target.value)}
      >
        <option value="">{defaultOptionLabel}</option>
        {(choices ?? []).map(choice => (
          // The agent's own description rides along (consumption multipliers live
          // there) — the same fact the chat model menu shows as the row detail.
          <option key={choice.value} value={choice.value}>
            {choiceLabel(choice)}
          </option>
        ))}
        {kept && (
          <option value={value} style={stale ? { color: WARN_FG } : undefined}>
            {stale ? staleValueText(acp, clipChoiceText(value, STALE_VALUE_MAX)) : clipChoiceText(value)}
          </option>
        )}
      </select>
    </div>
  )
}

/** A chosen axis's own NAME, for the summary pills: a pill is a fact, not a
 *  menu row, so it never carries the description's consumption multiplier. */
function axisValueName(choices: AcpCatalogChoice[] | undefined, value: string, program?: string): string {
  const hit = choices?.find(choice => choice.value === value)
  if (hit === undefined || hit.name === '') return value
  return formatModelChoiceLabel(program, hit.name).label
}

/**
 * One configured agent's delegation profile, as a foldable card.
 *
 * The head is the summary line: the agent's name, one badge per axis naming the
 * value that will actually run — the profile's own pick and the agent process's
 * current value alike, in one style — plus whether the profile outranks the
 * config file. The old layout could not show any of that without reading four
 * controls and comparing them with「默认」, and that is why the head exists at
 * all. The body is the form: the three axes as one row of three equal columns
 * (the old `flex: 1 1 150px` wrapped them into a lopsided 2+1), the description,
 * and the config-file reset when one really outranks the config. The catalog's
 * age and refresh gesture sit with the model select itself, so finding the
 * model picker never means hunting for a footer below the fold.
 *
 * Folding is display-toggled, never unmounted: the description keeps a local
 * draft that is committed on blur, and folding mid-edit must not lose it.
 */
function AgentDefaultsRow(props: {
  acp: AcpStore
  ui: UiState
  delegate: AcpDelegateSettings
  agentId: string
  title: string
  /** Folded or open — owned by the section so「全部收起」can drive every row. */
  open: boolean
  onToggle: () => void
  /** Card classes from the reorder hook (`dwa-preference-block` plus drag/drop marks). */
  cardClass: string
  /** Dedicated drag grip; absent when only one card exists. */
  dragHandle?: ReactNode
}) {
  const { acp, ui, delegate, agentId, title, open, onToggle, cardClass, dragHandle } = props
  const catalog = ui.modelCatalogs[agentId]?.catalog
  const program = programKeyForAgent(ui.agents, agentId)
  const age = catalogAge(ui.modelCatalogs[agentId]?.updatedAt)
  const entry = delegate.agentDefaults?.[agentId]
  const configuredEntry = delegate.configured?.agentDefaults?.[agentId]
  const probing = ui.probingModels[agentId] === true
  const probeError = ui.probeErrors[agentId]
  const catalogMissing = ui.modelCatalogs[agentId] === undefined
  const bodyId = `dwa-delegate-defaults-${agentId}`

  // Write one axis by replacing the whole entry (the ui/delegate-set contract):
  // keep the other axes as they are, set or drop this one. A no-op writes nothing.
  const writeAxis = (axis: 'model' | 'effort' | 'mode', value: string | undefined): void => {
    const next: AcpDelegateAgentDefaults = { ...entry }
    if (value === undefined) delete next[axis]
    else next[axis] = value
    if (delegateEntriesEqual(next, entry)) return
    void acp.setDelegateSettings({ agentDefaults: { [agentId]: next } })
  }
  const writeEnabled = (nextEnabled: boolean): void => {
    const next: AcpDelegateAgentDefaults = { ...entry }
    if (nextEnabled) delete next.enabled
    else next.enabled = false
    if (delegateEntriesEqual(next, entry)) return
    void acp.setDelegateSettings({ agentDefaults: { [agentId]: next } })
  }
  // The description rides in the SAME entry (one per-agent profile): blank
  // deletes it so the schema renders no dangling separator.
  const writeDescription = (raw: string): void => {
    const next: AcpDelegateAgentDefaults = { ...entry }
    const trimmed = raw.trim()
    if (trimmed === '') delete next.description
    else next.description = trimmed
    if (delegateEntriesEqual(next, entry)) return
    void acp.setDelegateSettings({ agentDefaults: { [agentId]: next } })
  }
  // The identity tag rides in the same entry. It is descriptive only, so a
  // write never touches the axes — and `delegateEntriesEqual` keeps a re-pick
  // of the current tag from spending an RPC.
  const writeIdentity = (identity: string | undefined): void => {
    const next: AcpDelegateAgentDefaults = { ...entry }
    if (identity === undefined) delete next.identity
    else next.identity = identity
    if (delegateEntriesEqual(next, entry)) return
    void acp.setDelegateSettings({ agentDefaults: { [agentId]: next } })
  }
  // The seeding write: identity and description land TOGETHER, so a preset
  // pick is one entry write (and one re-registration), never two. The
  // description written is the preset's own text, so the row's draft syncs to
  // it through the effect below.
  const writeIdentityWithDescription = (identity: string, description: string): void => {
    const next: AcpDelegateAgentDefaults = { ...entry, identity, description }
    if (delegateEntriesEqual(next, entry)) return
    void acp.setDelegateSettings({ agentDefaults: { [agentId]: next } })
  }

  // The description draft lives HERE, one level up, so the identity control can
  // read what the user is typing before it is committed: a preset pick must
  // never overwrite an un-blurred edit. The sync effect keeps a value that
  // lands from elsewhere (a config reset, a preset seed, another tab) winning
  // over the draft, exactly as the input's own effect used to do.
  const committedDescription = entry?.description ?? ''
  const [descriptionDraft, setDescriptionDraft] = useState(committedDescription)
  const seenDescription = useRef(committedDescription)
  useEffect(() => {
    if (seenDescription.current === committedDescription) return
    seenDescription.current = committedDescription
    setDescriptionDraft(committedDescription)
  }, [committedDescription])

  const enabled = entry?.enabled !== false
  const hasIdentity = (entry?.identity?.trim() ?? '') !== ''
  const hasDescription = (entry?.description?.trim() ?? '') !== ''
  // Override fact + reset only when the config file names an entry that the
  // running value outranks (constraint 33). Reset deletes the override entry.
  const overridden = configuredEntry !== undefined && !delegateEntriesEqual(configuredEntry, entry)
  // The override fact is ONE line: a 300-character description would blow the
  // row apart, so it is clipped like every other long value in the card.
  const configuredDescription = configuredEntry?.description
  const shownDescription = configuredDescription === undefined || configuredDescription.length <= 24
    ? configuredDescription
    : `${configuredDescription.slice(0, 24)}…`
  const configuredText = configuredEntry === undefined ? '' : [
    configuredEntry.enabled === false ? acp.label('已禁用', 'disabled') : undefined,
    configuredEntry.identity === undefined ? undefined : acp.label(`身份 ${configuredEntry.identity}`, `identity ${configuredEntry.identity}`),
    configuredEntry.model === undefined ? undefined : acp.label(`模型 ${configuredEntry.model}`, `model ${configuredEntry.model}`),
    configuredEntry.effort === undefined ? undefined : acp.label(`等级 ${configuredEntry.effort}`, `effort ${configuredEntry.effort}`),
    configuredEntry.mode === undefined ? undefined : acp.label(`权限 ${configuredEntry.mode}`, `permission ${configuredEntry.mode}`),
    shownDescription === undefined ? undefined : acp.label(`描述「${shownDescription}」`, `description "${shownDescription}"`),
  ].filter(part => part !== undefined).join(' · ')

  // One pill per axis: the value this profile SETS, or — for an axis left on
  // 「默认」— the agent process's own current value the cached catalog reports.
  // Normal values share one `.dwa-sum-pill.is-value` badge. A persisted value
  // the known catalog no longer offers flips to `.dwa-sum-pill.is-warn.is-stale`
  // with the same「（已失效）」marker as the body's dropdown, so staleness is
  // visible while folded instead of hiding behind a click. The marker sits in
  // its own non-shrinking span so a narrow container truncates the id rather
  // than clipping the warning off the end.
  type AxisPill =
    | { axis: 'model' | 'effort' | 'mode'; baseText: string; stale: true; mark: string }
    | { axis: 'model' | 'effort' | 'mode'; baseText: string; stale: false }
  const axisPills: AxisPill[] = (['model', 'effort', 'mode'] as const).flatMap<AxisPill>(axis => {
    const picked = entry?.[axis]
    const value = picked ?? processDefaultValue(catalog, axis, entry?.model)
    if (value === undefined) return []
    const choices = axisChoices(catalog, axis, entry?.model)
    const stale = isStaleValue(picked, choices)
    const axisName = axis === 'model' ? acp.label('模型', 'Model')
      : axis === 'effort' ? acp.label('等级', 'Level')
        : acp.label('权限', 'Permission')
    const baseText = `${axisName} ${axisValueName(choices, value, axis === 'model' ? program : undefined)}`
    return stale
      ? [{ axis, baseText, stale: true as const, mark: acp.label(OPTION_COPY.stale.zh, OPTION_COPY.stale.en) }]
      : [{ axis, baseText, stale: false as const }]
  })

  return (
    <div className={cardClass} data-delegate-card={agentId}>
      <div className={`dwa-acc-head${enabled ? '' : ' is-disabled'}`}>
        {dragHandle}
        <button
          type="button"
          className="dwa-acc-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
        >
          <AgentAvatar agentId={agentId} title={title} icon={ui.agents.find(agent => agent.id === agentId)?.icon} className="dwa-acc-avatar" />
          <span className="dwa-acc-titles">
            <span className="dwa-acc-name">{title}</span>
            <span className="dwa-acc-pills">
              {enabled ? (
                <>
                  {/* The identity leads: it is the coarsest fact about the agent
                      and the one the caller compares across rows, so it reads
                      before the per-axis values. Same badge as every other
                      value — one style, per the unification above. */}
                  {hasIdentity && (
                    <span className="dwa-sum-pill is-value">{acp.label(`身份 ${entry!.identity}`, `identity ${entry!.identity}`)}</span>
                  )}
                  {axisPills.length === 0
                    ? <span className="dwa-sum-pill">{acp.label('全部跟随进程默认', 'All follow the process')}</span>
                    : axisPills.map(pill => pill.stale ? (
                      <span
                        key={pill.axis}
                        className="dwa-sum-pill is-warn is-stale"
                        title={`${pill.baseText}${pill.mark}`}
                      >
                        <span className="dwa-sum-pill-text">{pill.baseText}</span>
                        <span className="dwa-sum-pill-mark">{pill.mark}</span>
                      </span>
                    ) : (
                      <span key={pill.axis} className="dwa-sum-pill is-value">{pill.baseText}</span>
                    ))}
                  {!hasIdentity && (
                    <span className="dwa-sum-pill is-warn">{acp.label('未填身份', 'No identity')}</span>
                  )}
                  {!hasDescription && (
                    <span className="dwa-sum-pill is-warn">{acp.label('未填描述', 'No description')}</span>
                  )}
                </>
              ) : (
                <span className="dwa-sum-pill">{acp.label('已禁用', 'Disabled')}</span>
              )}
              {overridden && <span className="dwa-sum-pill is-warn">{acp.label('覆盖配置文件', 'Overrides config')}</span>}
            </span>
          </span>
        </button>
        <span className="dwa-acc-side">
          <span className="dwa-acc-divider" aria-hidden="true" />
          <PillSwitch
            checked={enabled}
            label={acp.label(`参与子智能体委派 · ${title}`, `Enable subagent delegation · ${title}`)}
            onChange={writeEnabled}
          />
          <span className="dwa-caret dwa-acc-caret" aria-hidden="true" onClick={onToggle}>{open ? '▴' : '▾'}</span>
        </span>
      </div>

      <div className="dwa-acc-body" id={bodyId} hidden={!open}>
        {!enabled && (
          <div className="dwa-deadline-warn is-neutral" style={{ marginTop: 0, marginBottom: 12 }}>
            {acp.label(
              '当前已禁用子智能体委派，启用后以下配置生效。',
              'Subagent delegation is disabled; these settings take effect once enabled.',
            )}
          </div>
        )}
        <div className="dwa-axis-grid">
          <AxisSelect
            acp={acp}
            title={title}
            axis="model"
            program={program}
            value={entry?.model}
            choices={axisChoices(catalog, 'model', entry?.model)}
            defaultLabel={resolvedAxisDefaultLabel(catalog, 'model', entry?.model, program)}
            onChange={value => writeAxis('model', value)}
            header={(
              <>
                {!probing && age !== undefined && (
                  <span className="dwa-field-meta">{acp.label(`目录更新于 ${age.zh}`, `Catalog read ${age.en}`)}</span>
                )}
                <button
                  type="button"
                  className="dwa-btn dwa-btn-secondary"
                  disabled={probing}
                  title={acp.label('向智能体重新读取模型列表', 'Re-read the model list from the agent')}
                  onClick={() => void acp.probeModels(agentId)}
                >
                  {probing
                    ? (catalogMissing ? acp.label('正在获取目录…', 'Fetching catalog…') : acp.label('正在刷新目录…', 'Refreshing catalog…'))
                    : (catalogMissing ? acp.label('获取目录', 'Fetch catalog') : acp.label('刷新目录', 'Refresh catalog'))}
                </button>
              </>
            )}
          />
          <AxisSelect acp={acp} title={title} axis="effort" value={entry?.effort} choices={axisChoices(catalog, 'effort', entry?.model)} defaultLabel={resolvedAxisDefaultLabel(catalog, 'effort', entry?.model)} onChange={value => writeAxis('effort', value)} />
          <AxisSelect acp={acp} title={title} axis="mode" value={entry?.mode} choices={axisChoices(catalog, 'mode', entry?.model)} defaultLabel={resolvedAxisDefaultLabel(catalog, 'mode', entry?.model)} onChange={value => writeAxis('mode', value)} />
        </div>
        {probeError !== undefined && (
          <div className="dwa-error" style={{ marginTop: 8, wordBreak: 'break-word' }}>⚠ {probeError}</div>
        )}
        {entry?.model === undefined && (
          <div className="dwa-preference-copy" style={{ marginTop: 8 }}>
            {acp.label('等级作用于运行时实际模型，不支持会自动丢弃。', 'The level applies to the runtime model; unsupported values are dropped.')}
          </div>
        )}
        <IdentityField
          acp={acp}
          title={title}
          identity={entry?.identity}
          description={descriptionDraft}
          onIdentity={writeIdentity}
          onIdentityWithDescription={writeIdentityWithDescription}
        />
        <DescriptionInput acp={acp} title={title} draft={descriptionDraft} onDraft={setDescriptionDraft} onCommit={writeDescription} />
        <div className="dwa-preference-copy">
          {acp.label('描述会写进 acp_delegate 的 agent 选项说明，主智能体据此挑选。', 'Shown in acp_delegate\'s agent parameter description so the caller can pick.')}
        </div>
        {overridden && (
          <div className="dwa-deadline-flag">
            ⚠ {acp.label(`配置文件要求：${configuredText || '全部默认'}`, `The config file asks for: ${configuredText || 'all defaults'}.`)}
          </div>
        )}
        {overridden && (
          <div className="dwa-deadline-reset">
            <button type="button" className="dwa-btn dwa-btn-quiet" onClick={() => void acp.setDelegateSettings({ agentDefaults: { [agentId]: null } })}>
              {acp.label('恢复配置文件的值', 'Use config file value')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * The agent delegation config section: a default-agent picker, then one foldable
 * card per configured agent. Mounted inside SubagentCard; returns nothing on a
 * host half that reports no delegate view (the card already gates, this is
 * defensive).
 *
 * The two levels are SIBLINGS, not a card inside a card: the picker is one card
 * and each agent's profile is its own, because a fold is a boundary and nesting
 * two surfaces would put two borders around one boundary. The section label
 * carries the one rule shared by all of them (「默认」follows the agent
 * process), so no card has to repeat it.
 */
export function SubagentDefaults(props: { acp: AcpStore; ui: UiState }) {
  const { acp, ui } = props
  const delegate = ui.delegate
  const rootRef = useRef<HTMLDivElement | null>(null)
  const requested = useRef<Set<string>>(new Set())
  // Fold state lives here so one control can drive every card. FOLDED is the
  // default: this section answers "who can I delegate to, and what does that
  // agent change?" — one summary line per agent answers both, and the form is
  // one click away on that agent's own head. The OPEN set is what's remembered
  // rather than the folded one, so folded stays the zero state: a roster that
  // arrives after the first render is folded too, with no state to migrate.
  // Kept ABOVE the early returns: a section that first renders with no roster
  // must not gain a hook when one fills in.
  const [openIds, setOpenIds] = useState<readonly string[]>([])
  // Re-check visibility every render: the page wrapper toggles `hidden` without
  // remounting, and a hidden section must not pull catalogs (constraint 8).
  // `loadCachedModels` is memory-only and deduped, so the guard keeps it cheap.
  // Freshness stays the user's call: a probe can start an agent process, so the
  // page only reads the snapshot, shows its age beside「刷新目录」, and lets the
  // user decide when to spend the spawn.
  useEffect(() => {
    if (delegate === undefined) return
    if (rootRef.current === null || rootRef.current.closest('[hidden]') !== null) return
    for (const agent of ui.agents) {
      if (requested.current.has(agent.id)) continue
      requested.current.add(agent.id)
      void acp.loadCachedModels(agent.id)
    }
  })
  const roster = delegate === undefined ? [] : orderDelegateAgentViews(ui.agents, delegate.agentOrder)
  // The reorder hook owns pointer + keyboard state; it must run before the
  // early return so the section's hook order stays stable while the delegate
  // view is still arriving.
  const reorder = useDelegateReorder({
    ids: roster.map(agent => agent.id),
    titleOf: id => roster.find(agent => agent.id === id)?.title ?? id,
    label: (zh, en) => acp.label(zh, en),
    onReorder: ids => { void acp.setDelegateSettings({ agentOrder: [...ids] }) },
    enabled: roster.length > 1,
  })
  if (delegate === undefined) return null

  const enabledRoster = roster.filter(agent => isDelegateAgentEnabled(delegate.agentDefaults, agent.id))
  const allDisabled = roster.length > 0 && enabledRoster.length === 0
  const current = delegate.defaultAgent
  const configuredDefault = delegate.configured?.defaultAgent
  if (roster.length === 0 && current === undefined && configuredDefault === undefined) return null

  const rosterIds = new Set(roster.map(agent => agent.id))
  const deleted = current !== undefined && !rosterIds.has(current)
  const currentDisabled = current !== undefined && rosterIds.has(current) && !isDelegateAgentEnabled(delegate.agentDefaults, current)
  const currentTitle = roster.find(agent => agent.id === current)?.title ?? current
  const resolved = resolvedDefaultAgent(delegate)
  const globalDisabled = current === undefined && resolved !== undefined && rosterIds.has(resolved) && !isDelegateAgentEnabled(delegate.agentDefaults, resolved)
  const defaultOptionLabel = resolved === undefined
    ? acp.label('默认（未设置）', 'Default (not set)')
    : globalDisabled
      ? acp.label(`默认（当前：${resolved}，已禁用）`, `Default (now: ${resolved}, disabled)`)
      : acp.label(`默认（当前：${resolved}）`, `Default (now: ${resolved})`)
  const defaultOverridden = configuredDefault !== undefined && configuredDefault !== current
  // Compare what the user can see: stale ids left behind in either order list
  // are ignored, and an empty configured list means the registry order.
  const configuredOrder = delegate.configured?.agentOrder
  const configuredVisible = configuredOrder === undefined || configuredOrder.length === 0
    ? undefined
    : orderDelegateAgentViews(ui.agents, configuredOrder).map(agent => agent.id)
  const orderOverridden = configuredVisible !== undefined && !sameAgentOrder(configuredVisible, roster.map(agent => agent.id))
  const configuredOrderText = configuredVisible === undefined
    ? ''
    : configuredVisible.map(id => roster.find(agent => agent.id === id)?.title ?? id).join(' → ')
  const shownConfiguredOrder = configuredOrderText.length > 72 ? `${configuredOrderText.slice(0, 71)}…` : configuredOrderText

  const isOpen = (id: string): boolean => openIds.includes(id)
  const toggleAgent = (id: string): void => {
    setOpenIds(current => current.includes(id) ? current.filter(other => other !== id) : [...current, id])
  }
  const allFolded = roster.length > 0 && !roster.some(agent => isOpen(agent.id))

  return (
    <div ref={rootRef} style={{ marginTop: 28 }}>
      <div className="dwa-section-heading">
        <div>
          <h4 className="dwa-section-title dwa-subsection-title">{acp.label('子智能体委派配置', 'Agent delegation')}</h4>
          <p className="dwa-section-copy">
            {acp.label(
              '只影响 acp_delegate；拖动卡片调整顺序，「默认」跟随智能体进程自身。',
              'Affects acp_delegate only; drag cards to reorder, and "Default" follows the agent process itself.',
            )}
          </p>
        </div>
        {roster.length > 1 && (
          <button
            type="button"
            className="dwa-btn dwa-btn-quiet"
            onClick={() => setOpenIds(allFolded ? roster.map(agent => agent.id) : [])}
          >
            {allFolded
              ? acp.label('全部展开', 'Expand all')
              : acp.label('全部收起', 'Collapse all')}
          </button>
        )}
      </div>

      {allDisabled && (
        <div className="dwa-deadline-warn" style={{ marginTop: 0, marginBottom: 12 }}>
          {acp.label(
            '所有智能体均已禁用，当前无法通过 acp_delegate 委派任务。',
            'All agents are disabled; acp_delegate cannot run delegations right now.',
          )}
        </div>
      )}

      <div className="dwa-preferences">
        <div className="dwa-preference-block">
          <div className="dwa-row-split">
            <div className="dwa-row-main">
              <div className="dwa-preference-label">{acp.label('默认子智能体', 'Default agent')}</div>
              <div className="dwa-preference-copy">
                {acp.label('委派未指明子智能体时使用；「默认」跟随「设为默认智能体」的选择。', 'Used when a delegation names no agent; "Default" follows "Set as default agent".')}
              </div>
            </div>
            <div className="dwa-row-side dwa-row-side-select">
              <select
                className="dwa-select"
                aria-label={acp.label('默认子智能体', 'Default agent')}
                value={current ?? ''}
                onChange={event => {
                  const value = event.target.value
                  if (value === '') void acp.resetDelegateSetting('defaultAgent')
                  else void acp.setDelegateSettings({ defaultAgent: value })
                }}
              >
                <option value="">{defaultOptionLabel}</option>
                {enabledRoster.map(agent => (
                  <option key={agent.id} value={agent.id}>{agent.title}</option>
                ))}
                {deleted && (
                  <option value={current} style={{ color: WARN_FG }}>
                    {acp.label(`${current}（已删除）`, `${current} (deleted)`)}
                  </option>
                )}
                {currentDisabled && (
                  <option value={current} style={{ color: WARN_FG }}>
                    {acp.label(`${currentTitle}（已禁用）`, `${currentTitle} (disabled)`)}
                  </option>
                )}
              </select>
            </div>
          </div>
          {currentDisabled && (
            <div className="dwa-deadline-flag">
              ⚠ {acp.label('当前指定的默认子智能体已禁用，未指明智能体的委派将回落或报错。', 'The selected default subagent is disabled; delegations without an agent will fall back or fail.')}
            </div>
          )}
          {globalDisabled && (
            <div className="dwa-deadline-flag">
              ⚠ {acp.label('当前跟随的全局默认智能体已禁用，未指明智能体的委派将无法执行。', 'The global default agent currently followed is disabled; delegations without an agent will fail.')}
            </div>
          )}
          {defaultOverridden && (
            <div className="dwa-deadline-flag">
              ⚠ {acp.label(`配置文件要求：${configuredDefault}`, `The config file asks for ${configuredDefault}.`)}
            </div>
          )}
          {defaultOverridden && (
            <div className="dwa-deadline-reset">
              <button type="button" className="dwa-btn dwa-btn-secondary" onClick={() => void acp.resetDelegateSetting('defaultAgent')}>
                {acp.label('恢复配置文件的值', 'Use config file value')}
              </button>
            </div>
          )}
          {orderOverridden && (
            <div className="dwa-deadline-flag" title={configuredOrderText}>
              ⚠ {acp.label(`配置文件要求顺序：${shownConfiguredOrder}`, `The config file asks for this order: ${shownConfiguredOrder}`)}
            </div>
          )}
          {orderOverridden && (
            <div className="dwa-deadline-reset">
              <button type="button" className="dwa-btn dwa-btn-secondary" onClick={() => void acp.resetDelegateSetting('agentOrder')}>
                {acp.label('恢复配置文件的值', 'Use config file value')}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* One card per agent, as siblings of the picker above — not rows inside
          it: each one's fold is its own boundary, and a nested card would put
          two surfaces inside each other. */}
      <div className="dwa-default-list" ref={reorder.listRef}>
        {roster.map((agent, index) => (
          <AgentDefaultsRow
            key={agent.id}
            acp={acp}
            ui={ui}
            delegate={delegate}
            agentId={agent.id}
            title={agent.title}
            open={isOpen(agent.id)}
            onToggle={() => toggleAgent(agent.id)}
            cardClass={reorder.cardClass(agent.id, index)}
            dragHandle={roster.length > 1 ? (
              <DelegateDragHandle
                title={agent.title}
                label={(zh, en) => acp.label(zh, en)}
                handlers={reorder.gripProps(agent.id)}
              />
            ) : undefined}
          />
        ))}
      </div>
      <span className="dwa-sr-only" role="status" aria-live="polite" aria-atomic="true">{reorder.status}</span>
    </div>
  )
}
