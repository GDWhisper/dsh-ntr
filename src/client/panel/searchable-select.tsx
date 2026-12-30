/**
 * A settings-row select with the NTR picker's searchable menu surface.
 *
 * The trigger keeps the `.dwa-select` look so it sits beside the native
 * `<select>` controls; the open menu is the same `AcpMenu` single-pane shell
 * the composer uses (search box always on, radio rows, keyboard and dismissal
 * contract). The host's `ModelSelect` is neither exported nor data-agnostic, so
 * the advisor card reuses NTR's own surface instead.
 */
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { AcpStore } from '../store.ts'
import { AcpMenu } from '../acp-menu.tsx'
import { ensureAcpStyle } from '../acp-ui.tsx'
import type { AcpMenuItem, AcpMenuSection } from '../acp-ui.tsx'

export interface SearchableSelectOption {
  id: string
  label: string
  detail?: string
  /** Optional right-aligned secondary metadata (e.g. price multiplier). */
  trailing?: string
  /** Rendered with `aria-disabled` (still hoverable/focusable); pick is a no-op. */
  disabled?: boolean
  /**
   * Short fact repeated on the trigger while this option is in force (the
   * agent's model description / credit multiplier). Deliberately separate from
   * `detail`: `detail` also carries menu-only explanations (a stale warning)
   * that must not be pasted onto the closed trigger.
   */
  selectedDetail?: string
  /** Group heading (provider / agent name); options keep their first-seen group order. */
  group?: string
}

export interface SearchableSelectProps {
  acp: AcpStore
  label: string
  value: string
  options: readonly SearchableSelectOption[]
  id?: string
  title?: string
  disabled?: boolean
  onPick: (id: string) => void
}

export function SearchableSelect(props: SearchableSelectProps): ReactNode {
  const { acp, label, value, options, disabled } = props
  ensureAcpStyle()
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (disabled === true) setOpen(false)
  }, [disabled])
  const selected = options.find(option => option.id === value)
  const shown = selected?.label ?? ''
  // The trigger says WHICH value is in force, so it repeats the same
  // description the rows carry — two same-name variants (one free, one paid)
  // are otherwise indistinguishable once the menu is closed.
  const shownTrailing = selected?.trailing?.trim()
  const shownDetail = selected?.selectedDetail?.trim()
  const shownParts = [shown]
  if (shownTrailing !== undefined && shownTrailing !== '') shownParts.push(shownTrailing)
  if (shownDetail !== undefined && shownDetail !== '' && shownDetail !== shownTrailing) shownParts.push(shownDetail)
  const shownText = shownParts.join(' · ')
  // The empty-id row is the "clear / not selected" action: pinned to the
  // footer so it never matches the search or becomes Enter's first pick, and
  // omitted while already empty (the trigger already reads as unselected).
  const sections: AcpMenuSection[] = []
  const grouped = new Map<string, AcpMenuItem[]>()
  const order: Array<{ key: string; title?: string }> = []
  let clear: AcpMenuItem | undefined
  for (const option of options) {
    if (option.id === '') {
      if (option.id !== value) clear = { id: option.id, label: option.label, pinned: true }
      continue
    }
    const key = option.group ?? ''
    let items = grouped.get(key)
    if (items === undefined) {
      items = []
      grouped.set(key, items)
      order.push({ key, ...(key === '' ? {} : { title: key }) })
    }
    items.push({
      id: option.id,
      label: option.label,
      ...(option.detail === undefined ? {} : { detail: option.detail }),
      ...(option.trailing === undefined ? {} : { trailing: option.trailing }),
      ...(option.disabled === true ? { disabled: true } : {}),
      active: option.id === value,
    })
  }
  order.forEach((entry, index) => {
    sections.push({
      id: `group-${String(index)}`,
      ...(entry.title === undefined ? {} : { title: entry.title }),
      items: grouped.get(entry.key) ?? [],
    })
  })
  if (clear !== undefined) sections.push({ id: 'clear', items: [clear] })
  return (
    <>
      <button
        type="button"
        id={props.id}
        className="dwa-select dwa-select-button"
        aria-label={shownText === '' ? label : `${label}: ${shownText}`}
        title={props.title ?? (shownText === '' ? undefined : shownText)}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled === true}
        onClick={event => {
          setAnchor(event.currentTarget)
          setOpen(current => !current)
        }}
      >
        <span className="dwa-select-button-value">{shownText}</span>
        <span className="dwa-caret" aria-hidden>{open ? '▴' : '▾'}</span>
      </button>
      {open && anchor !== null && (
        <AcpMenu
          model={{
            title: label,
            sections,
          }}
          anchor={anchor}
          searchable
          label={acp.label}
          onPick={(id) => {
            setOpen(false)
            props.onPick(id)
          }}
          onClose={() => { setOpen(false) }}
        />
      )}
    </>
  )
}
