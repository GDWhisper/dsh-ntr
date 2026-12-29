/**
 * The native-looking select kit shared by the composer's two controls.
 *
 * WHY THIS FILE EXISTS: the DSH composer's model selector and permission
 * selector are not a component library — each lives inside its own client
 * plugin, is wired to that plugin's own service (model directory / permission
 * catalog), and is not exported. There is no public seam to render the host's
 * component with someone else's data. This kit therefore reuses the parts that
 * ARE shared and stable: the host's UI primitives (icons), its alias tokens,
 * and the measured visual contract of `ModelSelect` / `PermissionSelect`
 * (28px trigger, 13/20 text, 4px gap, caption chevron, 34px list rows, 4px
 * inset surface, promoted elevation, two-level root cells). The host's own
 * behaviour and state stay untouched: no model directory, no
 * `session.selectModel`, no `/permission` command, no team-collaboration slot.
 *
 * WHAT IS DELIBERATELY NOT HERE: any NTR data or decision. Visibility of an
 * axis, labels, sections, lock state and submission all stay in the calling
 * components; this module only turns props into the native shape. That split
 * keeps the visual layer replaceable without moving product logic into it.
 *
 * The popup is portaled to the body (the native menus do the same) because a
 * `single` composer seat is inside overflow clipping ancestors. Placement is
 * geometry-only (`popup-placement.ts`); the surface's look is in
 * `native-select-style.ts`.
 */

import {
  useCallback, useEffect, useLayoutEffect, useRef, useState,
} from 'react'
import type {
  CSSProperties, ComponentType, KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject,
} from 'react'
import {
  IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconCloseFillRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { placePopup } from './popup-placement.ts'
import type { PopupAlign, PopupSide } from './popup-placement.ts'

type IconComponent = ComponentType<{ className?: string; size?: number }> | undefined

/** Join class names without pulling a dependency for three strings. */
function cx(...parts: Array<string | false | undefined>): string {
  return parts.filter(part => part !== undefined && part !== false && part !== '').join(' ')
}

/** Render a host icon when this host ships it; an older host degrades to no glyph. */
function HostIcon(props: { icon: IconComponent; className?: string; size?: number }): ReactNode {
  const Icon = props.icon
  if (Icon === undefined) return null
  return <Icon className={props.className} {...props.size === undefined ? {} : { size: props.size }} />
}

/* ---- Triggers ---- */

/** Which native trigger this is: the model seat or the permission seat. */
export type NativeTriggerKind = 'model' | 'permission'

/** Props of the shared trigger. */
export interface NativeSelectTriggerProps {
  /** Native family to draw; the permission variant is heavier and narrower. */
  kind: NativeTriggerKind
  /** The value in force (model name, agent label, mode name). */
  label: ReactNode
  /**
   * Optional leading agent mark. The model trigger uses it for the agent
   * identity while the agent base is still on screen.
   */
  prefixIcon?: ReactNode
  /**
   * Optional leading control mark. The permission trigger uses the native
   * permission glyph for the mode in force; its label disappears on a narrow
   * composer so the control stays icon-sized like the host's.
   */
  icon?: ReactNode
  /** Decorations painted over the trigger (the lock hand-off's debris layer). */
  decoration?: ReactNode
  /** Optional trailing caption (the effort level beside the model name). */
  caption?: ReactNode
  /** Tooltip; the native triggers use the same string as the visible label. */
  title?: string
  /** Accessible name when the visible text alone would not say what opens. */
  ariaLabel?: string
  /** The popup this control owns. */
  menuId?: string
  open?: boolean
  disabled?: boolean
  /** Test/integration hook, distinct from a host-owned class name. */
  selector: string
  className?: string
  onClick: (trigger: HTMLButtonElement) => void
}

/**
 * One composer trigger in the native shape.
 *
 * The model variant is 13/20/400 label-secondary with a caption effort text;
 * the permission variant is 13/20/500. Both are 28px high, 4px gap, rounded
 * transparent hover target. The narrow-screen cap is expressed in
 * container-query units so the host's own row (a `container-type: inline-size`)
 * can shrink the label rather than push the submit button out — the send
 * button must stay reachable (issue #42).
 */
export function NativeSelectTrigger(props: NativeSelectTriggerProps): ReactNode {
  const permission = props.kind === 'permission'
  return (
    <button
      type="button"
      className={cx('ntr-nselect-trigger', permission && 'is-permission', props.open === true && 'is-open', props.className)}
      data-ntr-selector={props.selector}
      data-dsh-adapt="off"
      aria-label={props.ariaLabel}
      aria-haspopup="menu"
      aria-expanded={props.open === true}
      aria-controls={props.open === true ? props.menuId : undefined}
      title={props.title}
      disabled={props.disabled === true}
      onClick={event => { props.onClick(event.currentTarget) }}
    >
      {props.prefixIcon !== undefined && (
        <span className="ntr-nselect-prefix-icon">{props.prefixIcon}</span>
      )}
      {props.icon !== undefined && <span className="ntr-nselect-icon">{props.icon}</span>}
      <span className="ntr-nselect-label">{props.label}</span>
      {props.caption !== undefined && <span className="ntr-nselect-caption">{props.caption}</span>}
      {props.decoration}
      <span className={cx('ntr-nselect-chevron', props.open === true && 'is-open')} aria-hidden>
        <HostIcon icon={IconChevronDownOutlineRegular} />
      </span>
    </button>
  )
}

/* ---- Popup geometry ---- */

/** What {@link useAnchoredPopup} returns to a popup component. */
export interface AnchoredPopup {
  menuRef: RefObject<HTMLDivElement | null>
  /** Fixed-position coordinates; `undefined` while the first measurement runs. */
  position: { left: number; top: number } | undefined
}

/**
 * Keep a portaled popup docked to its trigger.
 *
 * The native menu uses CSS anchor positioning; a portaled plugin popup has no
 * anchor-name plumbing to inherit, so this measures both boxes and applies the
 * same geometry through `placePopup`. A ResizeObserver keeps the placement
 * correct while the pane changes size (search results, an error strip), and
 * resize/scroll listeners keep it attached to the trigger. The popup stays
 * hidden for the one frame before the first measurement rather than flashing
 * at the viewport origin.
 *
 * `align` picks which trigger edge the popup follows: the composer's trailing
 * pickers hang their right edge off the trigger (`end`, the default), while the
 * context meter's card hangs its left edge off the ring (`start`).
 */
export function useAnchoredPopup(
  open: boolean,
  anchor: HTMLElement | undefined,
  align: PopupAlign = 'end',
  side: PopupSide = 'above',
): AnchoredPopup {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [position, setPosition] = useState<{ left: number; top: number }>()

  const update = useCallback(() => {
    const menu = menuRef.current
    if (menu === null || anchor === undefined || !anchor.isConnected) return
    const trigger = anchor.getBoundingClientRect()
    const rect = menu.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    const next = placePopup(trigger, { width: rect.width, height: rect.height }, {
      width: window.innerWidth,
      height: window.innerHeight,
    }, { align, side })
    setPosition(current => current !== undefined && current.left === next.x && current.top === next.y
      ? current
      : { left: next.x, top: next.y })
  }, [align, anchor, side])

  useLayoutEffect(() => {
    if (!open) {
      setPosition(undefined)
      return
    }
    const menu = menuRef.current
    if (menu === null) return
    update()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update)
    observer?.observe(menu)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, update])

  return { menuRef, position }
}

/** Convenience: the inline style a portaled surface needs from its placement. */
export function popupStyle(position: { left: number; top: number } | undefined): CSSProperties {
  return position === undefined ? { visibility: 'hidden' } : { left: position.left, top: position.top }
}

/**
 * Whether the portaled surface has finished its first placement (and is
 * therefore visible). Until then it is `visibility: hidden` (see
 * `popupStyle`), and the browser silently drops `focus()` on a hidden element,
 * so callers that move focus into the popup must wait for this. A bare mount
 * without an anchor never measures — its surface is visible from the first
 * frame, so it is placed by definition.
 */
export function popupPlaced(
  anchor: HTMLElement | null | undefined,
  position: { left: number; top: number } | undefined,
): boolean {
  return anchor === null || anchor === undefined || position !== undefined
}

/* ---- Popup surface ---- */

/** Props of the portaled surface. */
export interface NativeMenuSurfaceProps {
  menuRef?: RefObject<HTMLDivElement | null>
  id?: string
  role?: 'menu' | 'group' | 'listbox'
  ariaLabel?: string
  className?: string
  style?: CSSProperties
  onKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void
  children: ReactNode
}

/** The elevated popup card, matching the native menu surface material. */
export function NativeMenuSurface(props: NativeMenuSurfaceProps): ReactNode {
  return (
    <div
      ref={props.menuRef}
      id={props.id}
      role={props.role}
      aria-label={props.ariaLabel}
      className={cx('ntr-nselect-menu', props.className)}
      style={props.style}
      data-dsh-adapt="off"
      onKeyDown={props.onKeyDown}
    >
      {props.children}
    </div>
  )
}

/* ---- Root cells ---- */

/** One two-level root cell: label, current value, right chevron. */
export function NativeMenuCell(props: {
  label: string
  value: ReactNode
  title?: string
  onClick: () => void
}): ReactNode {
  return (
    <button type="button" role="menuitem" className="ntr-nselect-cell" title={props.title} onClick={props.onClick}>
      <span className="ntr-nselect-cell-label">{props.label}</span>
      <span className="ntr-nselect-cell-value">{props.value}</span>
      <span className="ntr-nselect-cell-chevron" aria-hidden>
        <HostIcon icon={IconChevronRightOutlineRegular} />
      </span>
    </button>
  )
}

/* ---- List rows ---- */

/** One selectable row; radio is the default, checkbox for the advanced booleans. */
export function NativeMenuOption(props: {
  label: ReactNode
  icon?: ReactNode
  detail?: string
  trailing?: ReactNode
  active?: boolean
  checkbox?: boolean
  disabled?: boolean
  dot?: string
  title?: string
  id?: string
  onClick: () => void
  onFocus?: () => void
}): ReactNode {
  const unavailable = props.disabled === true
  return (
    <button
      type="button"
      id={props.id}
      role={props.checkbox === true ? 'menuitemcheckbox' : 'menuitemradio'}
      aria-checked={props.active === true}
      // `aria-disabled`, not the disabled attribute: a native-disabled button
      // drops hover and focus, taking the row's only explanation (title/detail)
      // with it, and it would leave keyboard users unable to learn why the row
      // is inert. The click guard keeps activation a no-op.
      aria-disabled={unavailable || undefined}
      className={cx('ntr-nselect-option', props.active === true && 'is-active')}
      title={props.title}
      onClick={unavailable ? undefined : props.onClick}
      onFocus={props.onFocus}
    >
      {props.icon !== undefined && <span className="ntr-nselect-option-icon" aria-hidden>{props.icon}</span>}
      {props.dot !== undefined && <span className="ntr-nselect-dot" style={{ background: props.dot }} aria-hidden />}
      <span className="ntr-nselect-option-copy">
        <span className="ntr-nselect-option-label">{props.label}</span>
        {props.detail !== undefined && <span className="ntr-nselect-option-detail">{props.detail}</span>}
      </span>
      {props.trailing !== undefined && <span className="ntr-nselect-option-trailing">{props.trailing}</span>}
      <span className="ntr-nselect-check" aria-hidden>
        {props.active === true && <HostIcon icon={IconCheckOutlineRegular} />}
      </span>
    </button>
  )
}

/** One action row (refresh / open settings), kept separate from value rows. */
export function NativeMenuAction(props: {
  label: ReactNode
  detail?: string
  disabled?: boolean
  title?: string
  onClick: () => void
}): ReactNode {
  const unavailable = props.disabled === true
  return (
    <button
      type="button"
      role="menuitem"
      className="ntr-nselect-action"
      aria-label={typeof props.label === 'string' ? props.label : undefined}
      aria-disabled={unavailable || undefined}
      title={props.title}
      onClick={unavailable ? undefined : props.onClick}
    >
      <span className="ntr-nselect-option-copy">
        <span className="ntr-nselect-option-label">{props.label}</span>
        {props.detail !== undefined && <span className="ntr-nselect-option-detail">{props.detail}</span>}
      </span>
    </button>
  )
}

/** A titled block of rows. */
export function NativeMenuGroup(props: { label?: string; note?: string; children: ReactNode }): ReactNode {
  return (
    <div className="ntr-nselect-group" role="group" aria-label={props.label}>
      {props.label !== undefined && <div className="ntr-nselect-group-label">{props.label}</div>}
      {props.note !== undefined && <div className="ntr-nselect-note">{props.note}</div>}
      {props.children}
    </div>
  )
}

/** The scrollable list body. */
export function NativeMenuList(props: { children: ReactNode; id?: string; ariaLabel?: string }): ReactNode {
  return (
    <div id={props.id} className="ntr-nselect-list scrollable" role="menu" aria-label={props.ariaLabel}>
      {props.children}
    </div>
  )
}

/* ---- Search ---- */

/** The in-menu search field with the native clear affordance. */
export function NativeMenuSearch(props: {
  value: string
  placeholder: string
  ariaLabel: string
  disabled?: boolean
  inputRef?: RefObject<HTMLInputElement | null>
  onChange: (value: string) => void
  onSubmit?: () => void
}): ReactNode {
  return (
    <div className="ntr-nselect-search-row">
      <input
        ref={props.inputRef}
        type="text"
        role="searchbox"
        className="ntr-nselect-search"
        aria-label={props.ariaLabel}
        placeholder={props.placeholder}
        value={props.value}
        readOnly={props.disabled === true}
        onChange={event => { props.onChange(event.target.value) }}
        onKeyDown={event => {
          if (event.key === 'Enter' && event.nativeEvent.isComposing === false) props.onSubmit?.()
        }}
      />
      {props.value !== '' && (
        <button
          type="button"
          className="ntr-nselect-search-clear"
          aria-label={props.ariaLabel}
          disabled={props.disabled === true}
          onClick={() => { props.onChange('') }}
        >
          <HostIcon icon={IconCloseFillRegular} />
        </button>
      )}
    </div>
  )
}

/* ---- Status strips ---- */

/** A quiet status line (loading, note, empty list). */
export function NativeMenuStatus(props: { children: ReactNode }): ReactNode {
  return <div className="ntr-nselect-status" role="status">{props.children}</div>
}

/** A failure strip. The caller keeps the picker open, exactly like the portfolio. */
export function NativeMenuError(props: { text: string }): ReactNode {
  return <div className="ntr-nselect-error" role="alert">{props.text}</div>
}

/* ---- Keyboard ---- */

/**
 * Shared arrow-key movement for the composer popups: arrow keys cycle the
 * enabled menuitem rows, and everything else is left to the native
 * button/input behaviour. Focus enters at the end the step comes from when
 * nothing inside the menu owns it.
 *
 * Dismissal is deliberately NOT here: the surface must dismiss while focus is
 * outside the portaled card (Tab can leave it, the trigger keeps focus for the
 * first frame), so the popup shell listens for Escape / Shift+Tab on
 * `document` in the capture phase instead of relying on a bubbling keydown.
 */
export function handleNativeMenuKey(event: ReactKeyboardEvent<HTMLElement>): void {
  if (event.nativeEvent.isComposing) return
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const root = event.currentTarget
  const items = Array.from(root.querySelectorAll<HTMLElement>(
    'button[role^="menuitem"]:not(:disabled)',
  ))
  if (items.length === 0) return
  event.preventDefault()
  const active = items.findIndex(item => item === document.activeElement)
  const offset = event.key === 'ArrowDown' ? 1 : -1
  const next = active === -1
    ? (offset > 0 ? 0 : items.length - 1)
    : (active + offset + items.length) % items.length
  items[next]?.focus()
}

/**
 * Focus the checked row of a freshly drilled pane, else its first enabled row.
 * Mirrors the native menu's pane-entry focus; keeps keyboard users on the value
 * in force rather than at the top of a long list.
 */
export function usePaneFocus(open: boolean, pane: string, menuRef: RefObject<HTMLDivElement | null>): void {
  useEffect(() => {
    if (!open) return
    const root = menuRef.current
    if (root === null) return
    const checked = root.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]:not(:disabled)')
    const target = checked ?? root.querySelector<HTMLElement>('button[role="menuitemradio"]:not(:disabled)')
    target?.focus()
  }, [open, pane, menuRef])
}
