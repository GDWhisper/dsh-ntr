// @vitest-environment jsdom
/**
 * The native two-level picker shell: root cells drill into a pane, the text
 * filter keeps NTR's matching rules, and pinned actions stay outside the radio
 * list. Mounts bare (no store, no provider); a null anchor keeps placement a
 * no-op while the portaled surface still renders.
 */

import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AcpMenu,
  MENU_SEARCH_THRESHOLD,
  filterMenuSections,
} from '../src/client/acp-menu.tsx'
import type { AcpMenuKind, AcpMenuItem, AcpMenuSection } from '../src/client/acp-ui.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/**
 * jsdom has no layout: give the trigger and the portaled card real boxes so
 * `useAnchoredPopup` can finish its first measurement (any other element keeps
 * a 120x28 box, like the native trigger).
 */
function stubPopupGeometry(): void {
  const box = (width: number, height: number, top: number): DOMRect => ({
    width, height, top, left: 0, right: width, bottom: top + height, x: 0, y: top, toJSON: () => ({}),
  }) as DOMRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('ntr-nselect-menu') ? box(240, 320, 200) : box(120, 28, 300)
  })
}

/** A focusable trigger planted outside the component tree, like the real seat. */
function mountAnchor(): HTMLButtonElement {
  const anchor = document.createElement('button')
  anchor.textContent = 'trigger'
  document.body.appendChild(anchor)
  return anchor
}

function items(count: number, overrides: (index: number) => Partial<AcpMenuItem> = () => ({})): AcpMenuItem[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `m-${index}`,
    label: `Model ${index}`,
    ...overrides(index),
  }))
}

function section(id: string, rows: AcpMenuItem[], title?: string): AcpMenuSection {
  return { id, ...(title === undefined ? {} : { title }), items: rows }
}

function renderMenu(sections: AcpMenuSection[], onPick = vi.fn(), onClose = vi.fn(), searchable?: boolean) {
  render(
    <AcpMenu
      model={{ title: 'Test menu', sections }}
      anchor={null}
      label={zh => zh}
      {...searchable === true ? { searchable } : {}}
      onPick={onPick}
      onClose={onClose}
    />,
  )
  return { onPick, onClose }
}

function rows(): HTMLElement[] {
  return screen.queryAllByRole('menuitemradio').concat(screen.queryAllByRole('menuitemcheckbox'))
}

describe('filterMenuSections', () => {
  it('matches label, detail and id, and drops empty sections', () => {
    const first = section('first', items(3, index => ({ id: `a-${index}`, label: `Alpha ${index}` })), 'First')
    const second = section('second', [
      { id: 'beta-row', label: 'Beta', detail: 'has a speedy detail' },
      { id: 'needle-id', label: 'Gamma' },
    ], 'Second')

    const speedy = filterMenuSections([first, second], 'speedy')
    expect(speedy).toHaveLength(1)
    expect(speedy[0]?.items.map(item => item.id)).toEqual(['beta-row'])

    expect(filterMenuSections([first, second], 'needle')[0]?.items.map(item => item.id)).toEqual(['needle-id'])
    expect(filterMenuSections([first, second], 'alpha 2')[0]?.items.map(item => item.id)).toEqual(['a-2'])
    expect(filterMenuSections([first, second], 'zzz')).toHaveLength(0)
    // A section-title match keeps every row of that group.
    const byTitle = filterMenuSections([first, second], 'first')
    expect(byTitle).toHaveLength(1)
    expect(byTitle[0]?.items.map(item => item.id)).toEqual(['a-0', 'a-1', 'a-2'])
  })

  it('leaves pinned rows out of matching and returns the list unchanged for a blank query', () => {
    const pinned: AcpMenuItem = { id: 'refresh', label: 'Refresh list', pinned: true }
    const list = [section('s', [...items(2), pinned])]
    expect(filterMenuSections(list, '')).toBe(list)
    const filtered = filterMenuSections(list, 'model 1')
    expect(filtered[0]?.items.map(item => item.id)).toEqual(['m-1', 'refresh'])
  })

  it('matches trailing metadata such as price multipliers while keeping pinned rows', () => {
    const pinned: AcpMenuItem = { id: 'refresh', label: 'Refresh list', pinned: true }
    const list = [section('s', [
      { id: 'auto', label: 'Auto', trailing: '0.3×' },
      { id: 'efficient', label: 'Efficient', trailing: '0.1×' },
      pinned,
    ])]
    expect(filterMenuSections(list, '0.1').flatMap(entry => entry.items.map(item => item.id))).toEqual(['efficient', 'refresh'])
    expect(filterMenuSections(list, '0.3×').flatMap(entry => entry.items.map(item => item.id))).toEqual(['auto', 'refresh'])
  })
})

describe('AcpMenu search', () => {
  it(`shows and focuses the box above ${MENU_SEARCH_THRESHOLD} rows`, () => {
    renderMenu([section('s', items(MENU_SEARCH_THRESHOLD + 1))])
    const input = screen.getByRole('searchbox', { name: '搜索菜单项' })
    expect(screen.getByPlaceholderText('搜索…')).toBeTruthy()
    expect(document.activeElement).toBe(input)
  })

  it('keeps short menus without a box, and forces one on request', () => {
    renderMenu([section('s', items(MENU_SEARCH_THRESHOLD - 1))])
    expect(screen.queryByRole('searchbox')).toBeNull()
    cleanup()

    renderMenu([section('s', items(4))], vi.fn(), vi.fn(), true)
    expect(screen.getByRole('searchbox')).toBeTruthy()
  })

  it('does not count pinned rows toward the threshold', () => {
    const pinned: AcpMenuItem = { id: 'refresh', label: 'Refresh list', pinned: true }
    renderMenu([section('s', [...items(MENU_SEARCH_THRESHOLD), pinned])])
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('filters the rows and says so when nothing matches', () => {
    renderMenu([section('s', items(31))])
    const input = screen.getByRole('searchbox')
    fireEvent.change(input, { target: { value: 'Model 12' } })
    expect(rows().map(row => row.textContent)).toEqual(['Model 12'])
    fireEvent.change(input, { target: { value: 'zzz' } })
    expect(rows()).toHaveLength(0)
    expect(screen.getByText('没有匹配项')).toBeTruthy()
  })

  it('Enter picks the first available row, never a pinned action', () => {
    const onPick = vi.fn()
    const pinned: AcpMenuItem = { id: 'refresh', label: 'Refresh list', pinned: true }
    renderMenu([section('s', [pinned, ...items(31)])], onPick)
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' })
    expect(onPick).toHaveBeenCalledWith('m-0', 's')
  })
})

describe('AcpMenu pinned actions', () => {
  const pinned: AcpMenuItem = {
    id: 'refresh',
    label: 'Refresh list',
    detail: 're-read the model list',
    pinned: true,
  }

  it('renders a pinned row as a footer action outside the radio list', () => {
    const onPick = vi.fn()
    renderMenu([section('s', [...items(3), pinned])], onPick)

    const button = screen.getByRole('menuitem', { name: 'Refresh list' })
    const list = screen.getByRole('menu')
    expect(list.contains(button)).toBe(false)
    expect(button.parentElement?.className).toBe('ntr-nselect-footer')
    expect(button.getAttribute('title')).toBe('re-read the model list')
    expect(rows()).toHaveLength(3)

    fireEvent.click(button)
    expect(onPick).toHaveBeenCalledWith('refresh', 's')
  })

  it('renders a probing pinned action as an aria-disabled action that cannot fire', () => {
    const onPick = vi.fn()
    renderMenu([section('s', [{ ...pinned, disabled: true }])], onPick)
    const button = screen.getByRole('menuitem', { name: 'Refresh list' })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.hasAttribute('disabled')).toBe(false)
    fireEvent.click(button)
    expect(onPick).not.toHaveBeenCalled()
  })

  it('draws no footer when there is neither a pinned action nor a hint', () => {
    renderMenu([section('s', items(3))])
    expect(document.querySelector('.ntr-nselect-footer')).toBeNull()
  })
})

describe('AcpMenu row explanations', () => {
  it('lets an item title explain an unavailable row on hover while its detail stays visible', () => {
    const onPick = vi.fn()
    renderMenu([section('s', [{
      id: 'pi', label: 'Pi', detail: '未找到程序', title: '未找到启动程序。打开 NTR 设置查看。', disabled: true,
    }])], onPick)
    const row = screen.getByRole('menuitemradio', { name: /Pi/ })
    expect(row.textContent).toContain('未找到程序')
    expect(row.getAttribute('title')).toBe('未找到启动程序。打开 NTR 设置查看。')
    // Focusable/hoverable rather than native-disabled; activation is guarded.
    expect(row.hasAttribute('disabled')).toBe(false)
    expect(row.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(row)
    expect(onPick).not.toHaveBeenCalled()
  })

  it('Enter skips an unavailable row and picks the first available one', () => {
    const onPick = vi.fn()
    renderMenu([section('s', [
      { id: 'missing', label: 'Missing', disabled: true },
      ...items(1),
    ])], onPick, vi.fn(), true)
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' })
    expect(onPick).toHaveBeenCalledWith('m-0', 's')
  })
})

describe('AcpMenu keyboard and dismissal', () => {
  it('Escape closes a single-pane menu', () => {
    const { onClose } = renderMenu([section('s', items(3))])
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a pointerdown outside the panel closes it', () => {
    const { onClose } = renderMenu([section('s', items(3))])
    fireEvent(document.body, new Event('pointerdown', { bubbles: true }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape dismisses while focus is outside the card, and hands it back to the trigger', () => {
    const anchor = mountAnchor()
    const onClose = vi.fn()
    try {
      // No geometry stub: the card is still on its hidden pre-measurement
      // frame, so focus cannot be inside it. The old surface listened on
      // `document`; the rebuilt one only listened on the portaled card, which
      // made this exact state undismissable.
      render(<Harness anchor={anchor} onClose={onClose} />)
      anchor.focus()
      fireEvent.keyDown(anchor, { key: 'Escape' })
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(document.activeElement).toBe(anchor)
    } finally {
      anchor.remove()
    }
  })

  it('Shift+Tab dismisses the menu like Escape', () => {
    const { onClose } = renderMenu([section('s', items(3))])
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Tab', shiftKey: true })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

function Harness(props: {
  anchor?: HTMLElement | null
  onPick?: (itemId: string, sectionId: string) => void
  onClose?: () => void
  onBack?: () => void
}) {
  const [pane, setPane] = useState<AcpMenuKind | undefined>(undefined)
  return (
    <AcpMenu
      root={{
        title: '模型与智能体',
        cells: [
          { kind: 'model', label: '模型', value: 'Pi-1' },
          { kind: 'agent', label: '智能体', value: 'Pi' },
        ],
      }}
      {...pane === undefined ? {} : {
        paneKind: pane,
        model: { title: '模型', sections: [section('model', items(3))] },
      }}
      anchor={props.anchor ?? null}
      label={zh => zh}
      onDrill={kind => { setPane(kind) }}
      onBack={() => { props.onBack?.(); setPane(undefined) }}
      onPick={props.onPick ?? vi.fn()}
      onClose={props.onClose ?? vi.fn()}
    />
  )
}

describe('AcpMenu root pane', () => {
  it('lists one cell per visible axis and drills into the clicked one', () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)

    const cells = screen.getAllByRole('menuitem')
    expect(cells).toHaveLength(2)
    expect(cells[0]?.textContent).toBe('模型Pi-1')
    expect(document.activeElement).toBe(cells[0])
    expect(screen.queryByRole('searchbox')).toBeNull()

    fireEvent.click(cells[0] as HTMLElement)
    expect(screen.getByRole('menu').getAttribute('aria-label')).toBe('模型')
    expect(rows()).toHaveLength(3)
  })

  it('Escape in a drilled pane returns to the root instead of closing', () => {
    const onBack = vi.fn()
    const onClose = vi.fn()
    render(<Harness onBack={onBack} onClose={onClose} />)
    fireEvent.click(screen.getAllByRole('menuitem')[0] as HTMLElement)
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
    // The root is back with both cells.
    expect(screen.getAllByRole('menuitem')).toHaveLength(2)
  })

  it('hands the keyboard back to the cell that drilled in', () => {
    render(<Harness />)
    fireEvent.click(screen.getAllByRole('menuitem')[1] as HTMLElement)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    const cells = screen.getAllByRole('menuitem')
    expect(cells).toHaveLength(2)
    expect(document.activeElement).toBe(cells[1])
  })

  it('does not take focus while the anchored popup is still on its hidden frame', () => {
    // jsdom measures every box as 0x0, so `useAnchoredPopup` never lands a
    // position: the element is frozen on the `visibility: hidden` frame that
    // a browser refuses to focus. The focus pass must wait instead of moving
    // the caret into an invisible card (where the browser would then drop it
    // and never retry).
    const anchor = mountAnchor()
    try {
      anchor.focus()
      render(<Harness anchor={anchor} />)
      expect(document.activeElement).toBe(anchor)
    } finally {
      anchor.remove()
    }
  })

  it('focuses the first root cell only once the anchored popup has been placed', () => {
    stubPopupGeometry()
    const anchor = mountAnchor()
    // A browser refuses to focus an element inside a `visibility: hidden`
    // card; jsdom does not, so record the card's visibility at the moment
    // focus lands instead. The pre-measurement frame must never take the
    // root's one focus pass (the bug this pins was exactly that lost pass).
    const visibilityAtFocus: string[] = []
    const originalFocus = HTMLElement.prototype.focus
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
      const menu = this.closest<HTMLElement>('.ntr-nselect-menu')
      if (menu !== null) visibilityAtFocus.push(menu.style.visibility)
      originalFocus.call(this)
    })
    try {
      render(<Harness anchor={anchor} />)
      expect(document.activeElement).toBe(screen.getAllByRole('menuitem')[0])
      expect(visibilityAtFocus).toEqual([''])
    } finally {
      anchor.remove()
    }
  })

  it('does not draw a search box on the root even when the pane is large', () => {
    render(<Harness />)
    expect(screen.queryByRole('searchbox')).toBeNull()
    fireEvent.click(screen.getAllByRole('menuitem')[0] as HTMLElement)
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('renders trailing metadata in its own right-side slot before the checkmark', () => {
    renderMenu([section('s', [
      { id: 'auto', label: 'Auto', trailing: '0.3×', active: true },
      { id: 'ultimate', label: 'Ultimate', trailing: '2×', active: false },
      { id: 'plain', label: 'Plain', active: false },
    ])])
    const autoRow = screen.getByRole('menuitemradio', { name: /Auto/ })
    expect(autoRow.querySelector('.ntr-nselect-option-label')?.textContent).toBe('Auto')
    expect(autoRow.querySelector('.ntr-nselect-option-trailing')?.textContent).toBe('0.3×')
    const children = Array.from(autoRow.children)
    const trailingIdx = children.findIndex(el => el.classList.contains('ntr-nselect-option-trailing'))
    const checkIdx = children.findIndex(el => el.classList.contains('ntr-nselect-check'))
    expect(trailingIdx).toBeGreaterThan(-1)
    expect(checkIdx).toBe(trailingIdx + 1)

    const plainRow = screen.getByRole('menuitemradio', { name: 'Plain' })
    expect(plainRow.querySelector('.ntr-nselect-option-trailing')).toBeNull()
  })
})
