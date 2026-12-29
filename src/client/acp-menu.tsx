/**
 * The composer picker shell (`conversation.input.overlay`) in the native DSH
 * menu shape, split out of `acp-ui.tsx` to keep its size budget.
 *
 * The shell owns presentation only: the two-level root (cells with a value and
 * a right chevron) drilling into a list pane, the in-menu search, focus and
 * dismissal. NTR's own decisions — which axes exist, what the rows say, what a
 * pick writes — stay in `session-controls.tsx` / `menuFor` and arrive as the
 * `root` / `model` props. That is the "reuse the UI, keep the display logic"
 * split: the surface is the host's model-selector material, the content is
 * exactly the plugin's existing menu model.
 *
 * A single-pane `model` without a `root` remains supported: the agent-mode
 * control and the existing menu tests use it. Search appears above the
 * threshold, or when the caller forces it (the model axis does — a narrowed
 * list still scrolls and is the list people scan by name).
 */

import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AcpMenuKind, AcpMenuItem, AcpMenuSection } from './acp-ui.tsx'
import {
  NativeMenuAction, NativeMenuCell, NativeMenuError, NativeMenuGroup, NativeMenuList, NativeMenuOption,
  NativeMenuSearch, NativeMenuStatus, NativeMenuSurface, handleNativeMenuKey, popupPlaced, popupStyle,
  useAnchoredPopup,
} from './native-select.tsx'
import { placePopup } from './popup-placement.ts'
import type { PopupSide } from './popup-placement.ts'

/** Row count above which a single-pane picker grows its search box. */
export const MENU_SEARCH_THRESHOLD = 30

let openMenus = 0

/** Whether any picker surface is mounted; overlays yield Escape while one is open. */
export function acpMenuOpen(): boolean {
  return openMenus > 0
}

/** Compatibility export for the geometry tests: the pure placement rule. */
export { placePopup as placeMenu }

/** One root cell: the axis name, its value in force and the drill affordance. */
export interface AcpRootCell {
  kind: AcpMenuKind
  label: string
  value: ReactNode
  title?: string
}

/** The root pane handed to the shell. */
export interface AcpMenuRoot {
  /** Accessible label of the popup. Not painted: the native root has no header. */
  title: string
  cells: readonly AcpRootCell[]
}

/** The drilled pane's content, unchanged from the existing menu model. */
export interface AcpMenuModel {
  title: string
  note?: string
  sections: readonly AcpMenuSection[]
  error?: string
  loading?: boolean
}

/** Props of the shell. `root` + `paneKind` and a bare `model` are alternatives. */
export interface AcpMenuProps {
  /** Model-selector root; omitted for a single-pane picker. */
  root?: AcpMenuRoot
  /** Which drilled pane `model` describes; omitted while the root is shown. */
  paneKind?: AcpMenuKind
  /** The pane's content, or a standalone single-pane menu. */
  model?: AcpMenuModel
  /** The control that opened the popup; the card docks to it. */
  anchor?: HTMLElement | null
  /** Vertical placement preference relative to `anchor`; defaults to `above`. */
  side?: PopupSide
  /** Force the search box on regardless of row count. */
  searchable?: boolean
  /** Root cell click: the caller switches the pane. */
  onDrill?: (kind: AcpMenuKind) => void
  /** Drill pane back: the caller returns to the root. */
  onBack?: () => void
  onPick(itemId: string, sectionId: string): void
  onClose(): void
  /** Bilingual resolver (`acp.label`); the browser locale is the fallback. */
  label?: (zh: string, en: string) => string
}

/** Case-insensitive substring match against the fields a picker row shows. */
function matches(item: AcpMenuItem, needle: string): boolean {
  return item.label.toLowerCase().includes(needle)
    || (item.detail ?? '').toLowerCase().includes(needle)
    || (item.trailing ?? '').toLowerCase().includes(needle)
    || item.id.toLowerCase().includes(needle)
}

/**
 * Keep the rows a query matches: every `pinned` row survives untouched and
 * takes no part in matching or counting; the other rows must match `label`,
 * `detail`, `trailing` or `id`. Sections left with nothing are dropped, and a
 * blank query returns the sections unchanged.
 */
export function filterMenuSections(
  sections: readonly AcpMenuSection[],
  query: string,
): readonly AcpMenuSection[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') return sections
  const kept: AcpMenuSection[] = []
  for (const section of sections) {
    const sectionMatches = section.title !== undefined && section.title.toLowerCase().includes(needle)
    const items = section.items.filter(item => item.pinned === true || sectionMatches || matches(item, needle))
    if (items.length === 0) continue
    kept.push({ ...section, items })
  }
  return kept
}

/** Browser-locale fallback for the bare mounts (tests, a host without locale). */
function fallbackLabel(zh: string, en: string): string {
  if (typeof navigator !== 'undefined' && /^zh/i.test(navigator.language)) return zh
  return en
}

/**
 * The picker shell.
 *
 * Root pane: one cell per visible axis, in the native reading order (model,
 * effort, agent, advanced). Drilled pane: either the searchable model/agent
 * list or the effort/config rows, plus a footer for pinned actions so Enter
 * never fires one by accident. The panel is portaled to the body and docked to
 * its trigger, matching the native model selector's placement.
 */
export function AcpMenu(props: AcpMenuProps): ReactNode {
  const label = props.label ?? fallbackLabel
  const id = useId()
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement | null>(null)
  // Which pane this mount has already placed focus in. `null` = none yet, so a
  // single-pane mount (paneKind undefined) still runs its first focus pass.
  const focusedPane = useRef<string | null>(null)
  // The cell Escape / Shift+Tab left when it backed out of a drilled pane, so
  // the root focus pass can hand the keyboard back to it.
  const backTo = useRef<AcpMenuKind | null>(null)
  const { menuRef, position } = useAnchoredPopup(true, props.anchor ?? undefined, 'end', props.side)
  useEffect(() => {
    openMenus += 1
    return () => { openMenus -= 1 }
  }, [])

  const root = props.root
  const model = props.model
  // A bare `model` is a standalone single-pane picker (the agent-mode control
  // and the legacy tests); the model selector always has a root.
  const paneVisible = props.paneKind !== undefined || (root === undefined && model !== undefined)
  const focusKey = props.paneKind ?? (root === undefined ? 'single' : 'root')
  const total = model === undefined
    ? 0
    : model.sections.reduce((sum, section) => sum + section.items.filter(item => item.pinned !== true).length, 0)
  const showSearch = model !== undefined && (props.searchable === true || total > MENU_SEARCH_THRESHOLD)
  const view = model === undefined ? undefined : { ...model, sections: filterMenuSections(model.sections, query) }
  const pinned = (view?.sections ?? []).flatMap(section => section.items
    .filter(item => item.pinned === true)
    .map(item => ({ item, sectionId: section.id })))
  const empty = view !== undefined
    && view.sections.every(section => section.items.every(item => item.pinned === true))

  // A drilled pane replaces its trigger row; put focus somewhere useful. The
  // root starts on its first cell (or the cell that drilled in when Escape
  // came back), a searchable pane on the query box, and a plain pane on the
  // checked row (the value in force) or its first row.
  //
  // The pass waits for `popupPlaced`: a portaled card is `visibility: hidden`
  // until `useAnchoredPopup` has measured it, and the browser drops `focus()`
  // on that hidden first frame. Marking `focusedPane` before the placement
  // landed would spend the one pass and leave the keyboard on the trigger —
  // while the native menu contract requires the root cell to take focus.
  useEffect(() => {
    const menu = menuRef.current
    if (menu === null) return
    if (!popupPlaced(props.anchor, position)) return
    if (focusedPane.current === focusKey) return
    focusedPane.current = focusKey
    if (focusKey === 'root') {
      const cells = Array.from(menu.querySelectorAll<HTMLElement>('button[role="menuitem"]'))
      const origin = backTo.current
      backTo.current = null
      const index = origin === null || root === undefined
        ? -1
        : root.cells.findIndex(cell => cell.kind === origin)
      ;(index >= 0 ? cells[index] : cells[0])?.focus()
      return
    }
    if (showSearch) {
      searchRef.current?.focus()
      return
    }
    const checked = menu.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]:not(:disabled)')
    ;(checked ?? menu.querySelector<HTMLElement>('button[role="menuitemradio"]:not(:disabled)'))?.focus()
  }, [menuRef, focusKey, showSearch, props.anchor, position, root])

  useEffect(() => {
    const closeOutside = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return
      if (menuRef.current?.contains(event.target) === true) return
      if (props.anchor?.contains(event.target) === true) return
      props.onClose()
    }
    document.addEventListener('pointerdown', closeOutside, true)
    return () => { document.removeEventListener('pointerdown', closeOutside, true) }
  }, [menuRef, props.anchor, props.onClose])

  // Dismissal cannot live on the surface: focus is not guaranteed to be inside
  // the portaled card (Tab leaves it, the trigger keeps it for the placement
  // frame), and a keydown listener on the card only sees keys that already
  // belong to it. The old popup listened on `document`; the rebuilt shell kept
  // the handler on the card and so lost both Escape and Shift+Tab whenever
  // focus sat elsewhere. This is the native menu contract: Escape and
  // Shift+Tab leave a drilled pane first and otherwise close back to the
  // trigger, which takes focus again. Both keys are consumed in the capture
  // phase so a page-level Escape handler cannot fire behind an open menu.
  const paneKind = props.paneKind
  const onBack = props.onBack
  const onClose = props.onClose
  const anchor = props.anchor
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.defaultPrevented) return
      if (event.key !== 'Escape' && !(event.key === 'Tab' && event.shiftKey)) return
      event.preventDefault()
      event.stopPropagation()
      if (paneKind !== undefined && root !== undefined) {
        backTo.current = paneKind
        onBack?.()
        return
      }
      onClose()
      anchor?.focus()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => { document.removeEventListener('keydown', onKeyDown, true) }
  }, [anchor, onBack, onClose, paneKind, root])

  useEffect(() => {
    if (showSearch) return
    setQuery('')
  }, [showSearch])

  if (root === undefined && model === undefined) return null

  const pickFirst = (): void => {
    if (view === undefined) return
    const first = view.sections.flatMap(section => section.items
      .filter(item => item.pinned !== true && item.disabled !== true)
      .map(item => ({ item, sectionId: section.id })))[0]
    if (first !== undefined) props.onPick(first.item.id, first.sectionId)
  }

  // Arrow navigation only; dismissal is the document-level capture listener
  // above (Escape / Shift+Tab must work while focus is outside the card).
  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    handleNativeMenuKey(event)
  }

  const surface = (
    <NativeMenuSurface
      menuRef={menuRef}
      id={`${id}-menu`}
      style={props.anchor === undefined || props.anchor === null ? undefined : popupStyle(position)}
      className={props.paneKind === undefined ? undefined : 'is-pane'}
      onKeyDown={onMenuKeyDown}
    >
      {props.paneKind === undefined && root !== undefined && (
        <div className="ntr-nselect-list" role="menu" aria-label={root.title}>
          {root.cells.map(cell => (
            <NativeMenuCell
              key={cell.kind}
              label={cell.label}
              value={cell.value}
              title={cell.title}
              onClick={() => { props.onDrill?.(cell.kind) }}
            />
          ))}
        </div>
      )}
      {paneVisible && model !== undefined && view !== undefined && (
        <>
          {showSearch && (
            <NativeMenuSearch
              inputRef={searchRef}
              value={query}
              placeholder={label('搜索…', 'Search…')}
              ariaLabel={label('搜索菜单项', 'Search menu items')}
              onChange={setQuery}
              onSubmit={pickFirst}
            />
          )}
          {model.loading === true && <NativeMenuStatus>{label('正在读取…', 'Loading…')}</NativeMenuStatus>}
          {model.note !== undefined && <div className="ntr-nselect-note">{model.note}</div>}
          {model.error !== undefined && <NativeMenuError text={model.error} />}
          {pinned.length > 0 && (
            <div className="ntr-nselect-footer">
              {pinned.map(({ item, sectionId }) => (
                <NativeMenuAction
                  key={`${sectionId}/${item.id}`}
                  label={item.label}
                  detail={item.detail}
                  title={item.title ?? item.detail}
                  disabled={item.disabled === true}
                  onClick={() => { props.onPick(item.id, sectionId) }}
                />
              ))}
            </div>
          )}
          <NativeMenuList id={`${id}-rows`} ariaLabel={model.title}>
            {view.sections.map(section => {
              const rows = section.items.filter(item => item.pinned !== true)
              if (rows.length === 0) return null
              return (
                <NativeMenuGroup key={section.id} label={section.title} note={section.note}>
                  {rows.map(item => (
                    <NativeMenuOption
                      key={`${section.id}/${item.id}`}
                      label={item.label}
                      icon={item.icon}
                      detail={item.detail}
                      trailing={item.trailing}
                      active={item.active}
                      checkbox={item.checkbox}
                      disabled={item.disabled === true}
                      dot={item.dot}
                      title={item.title ?? item.detail}
                      onClick={() => { props.onPick(item.id, section.id) }}
                    />
                  ))}
                </NativeMenuGroup>
              )
            })}
            {query.trim() !== '' && total > 0 && view.sections.every(section => section.items.every(item => item.pinned === true))
              && <NativeMenuStatus>{label('没有匹配项', 'No matching items')}</NativeMenuStatus>}
            {query.trim() === '' && empty && <NativeMenuStatus>—</NativeMenuStatus>}
          </NativeMenuList>
        </>
      )}
    </NativeMenuSurface>
  )

  return createPortal(surface, document.body)
}
