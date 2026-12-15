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
import type { AcpMenuItem } from '../acp-ui.tsx'

export interface SearchableSelectOption {
  id: string
  label: string
  detail?: string
}

export interface SearchableSelectProps {
  acp: AcpStore
  label: string
  value: string
  options: readonly SearchableSelectOption[]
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
  // The empty-id row is the "clear / not selected" action: pinned to the
  // footer so it never matches the search or becomes Enter's first pick, and
  // omitted while already empty (the trigger already reads as unselected).
  const menuItems: AcpMenuItem[] = []
  for (const option of options) {
    if (option.id === '') {
      if (option.id !== value) menuItems.push({ id: option.id, label: option.label, pinned: true })
      continue
    }
    menuItems.push({
      id: option.id,
      label: option.label,
      ...(option.detail === undefined ? {} : { detail: option.detail }),
      active: option.id === value,
    })
  }
  return (
    <>
      <button
        type="button"
        className="dwa-select dwa-select-button"
        aria-label={shown === '' ? label : `${label}: ${shown}`}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled === true}
        onClick={event => {
          setAnchor(event.currentTarget)
          setOpen(current => !current)
        }}
      >
        <span className="dwa-select-button-value">{shown}</span>
        <span className="dwa-caret" aria-hidden>{open ? '▴' : '▾'}</span>
      </button>
      {open && anchor !== null && (
        <AcpMenu
          model={{
            title: label,
            sections: [{
              id: 'value',
              items: menuItems,
            }],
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
