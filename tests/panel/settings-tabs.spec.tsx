// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AcpSettingsSection } from '../../src/client/panel.tsx'
import { SettingsTabs, computeVisibleTabCount } from '../../src/client/panel/settings-tabs.tsx'
import type { SettingsTabItem } from '../../src/client/panel/settings-tabs.tsx'
import { ensureStyle } from '../../src/client/panel/styles.ts'
import { placePopup } from '../../src/client/popup-placement.ts'
import type { AcpSettingsPage } from '../../src/client/acp-ui.tsx'
import type { AcpStore } from '../../src/client/store.ts'
import { createPanelFixture } from '../panel-fixture.ts'

function fakeStore(locale: 'zh' | 'en' = 'zh'): AcpStore {
  return {
    label: (zh: string, en: string) => (locale === 'zh' ? zh : en),
  } as unknown as AcpStore
}

function rectOf(width: number): DOMRect {
  return {
    width,
    height: 40,
    top: 0,
    left: 0,
    right: width,
    bottom: 40,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect
}

const SAMPLE_ITEMS: readonly SettingsTabItem[] = [
  { id: 'agents', label: '智能体' },
  { id: 'mcp', label: 'MCP' },
  { id: 'skills', label: '技能' },
  { id: 'approvals', label: '审批时限' },
  { id: 'processes', label: '进程管理' },
  { id: 'sessions', label: '会话管理' },
  { id: 'appearance', label: '对话外观' },
  { id: 'logs', label: '日志', dot: true },
]

const SAMPLE_ITEMS_EN: readonly SettingsTabItem[] = [
  { id: 'agents', label: 'Agents' },
  { id: 'mcp', label: 'MCP' },
  { id: 'skills', label: 'Skills' },
  { id: 'approvals', label: 'Approval deadlines' },
  { id: 'processes', label: 'Processes' },
  { id: 'sessions', label: 'Session management' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'logs', label: 'Logs' },
]

describe('computeVisibleTabCount', () => {
  it('returns all items when unmeasurable or empty', () => {
    expect(computeVisibleTabCount(300, [], 60, 12)).toBe(0)
    expect(computeVisibleTabCount(0, [50, 50], 60, 12)).toBe(2)
    expect(computeVisibleTabCount(-10, [50, 50], 60, 12)).toBe(2)
    expect(computeVisibleTabCount(Number.NaN, [50, 50], 60, 12)).toBe(2)
  })

  it('keeps all items inline when total fits within subpixel tolerance', () => {
    expect(computeVisibleTabCount(112, [50, 50], 60, 12)).toBe(2)
    expect(computeVisibleTabCount(111.6, [50, 50], 60, 12)).toBe(2)
  })

  it('reserves space for gap and More trigger when overflowing', () => {
    // widths: 50, 50, 50, 50; gap: 10; more: 40.
    // total = 230. At container = 180:
    // 1 item: 50 + 10 + 40 = 100 <= 180
    // 2 items: 110 + 10 + 40 = 160 <= 180
    // 3 items: 170 + 10 + 40 = 220 > 180 -> returns 2
    expect(computeVisibleTabCount(180, [50, 50, 50, 50], 40, 10)).toBe(2)
  })

  it('handles variable tab widths and returns 0 when even the first item plus More exceeds width', () => {
    expect(computeVisibleTabCount(190, [42, 30, 88, 60], 48, 12)).toBe(2)
    expect(computeVisibleTabCount(80, [60, 60], 40, 10)).toBe(0)
  })
})

describe('placePopup side preference', () => {
  it('prefers below when side is below and space permits, and flips above when constrained', () => {
    const belowPos = placePopup(
      { left: 400, right: 480, top: 200, bottom: 240 },
      { width: 200, height: 120 },
      { width: 960, height: 800 },
      { align: 'end', side: 'below' },
    )
    expect(belowPos.y).toBe(248)

    const flippedPos = placePopup(
      { left: 400, right: 480, top: 680, bottom: 720 },
      { width: 200, height: 120 },
      { width: 960, height: 800 },
      { align: 'end', side: 'below' },
    )
    expect(flippedPos.y).toBe(552)

    // Default remains above-first for composer pickers.
    const defaultPos = placePopup(
      { left: 400, right: 480, top: 200, bottom: 240 },
      { width: 200, height: 120 },
      { width: 960, height: 800 },
      { align: 'end' },
    )
    expect(defaultPos.y).toBe(72)
  })
})

describe('SettingsTabs', () => {
  let navWidth = 0
  let padLeft = 0
  let padRight = 0
  let itemWidths: number[] = []
  let defaultItemWidth = 60
  let moreWidth = 56
  let observers: Array<() => void> = []
  let resolveFonts: (() => void) | undefined
  let origResizeObserver: typeof globalThis.ResizeObserver
  let origRect: typeof Element.prototype.getBoundingClientRect
  let origGetComputedStyle: typeof globalThis.getComputedStyle
  let origFonts: PropertyDescriptor | undefined

  beforeEach(() => {
    navWidth = 0
    padLeft = 0
    padRight = 0
    itemWidths = []
    defaultItemWidth = 60
    moreWidth = 56
    observers = []
    resolveFonts = undefined

    origFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
    const fontsPromise = new Promise<void>(resolve => { resolveFonts = resolve })
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready: fontsPromise },
    })

    origResizeObserver = globalThis.ResizeObserver
    globalThis.ResizeObserver = class MockResizeObserver {
      private cb: () => void
      constructor(cb: ResizeObserverCallback) {
        this.cb = () => cb([], this as unknown as ResizeObserver)
        observers.push(this.cb)
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    } as unknown as typeof ResizeObserver

    origRect = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function mockRect(this: Element): DOMRect {
      if (this.classList.contains('dwa-tabs-nav')) return rectOf(navWidth)
      if (this.hasAttribute('data-tab-measure-more')) return rectOf(moreWidth)
      if (this.hasAttribute('data-tab-measure')) {
        const parent = this.parentElement
        const idx = parent ? Array.from(parent.querySelectorAll('[data-tab-measure]')).indexOf(this) : -1
        return rectOf(itemWidths[idx] ?? defaultItemWidth)
      }
      if (this.classList.contains('dwa-tabs-more-trigger')) return rectOf(moreWidth)
      if (this.classList.contains('ntr-nselect-menu')) {
        return {
          width: 220,
          height: 160,
          top: 48,
          left: 180,
          right: 400,
          bottom: 208,
          x: 180,
          y: 48,
          toJSON: () => ({}),
        } as DOMRect
      }
      return origRect.call(this)
    }

    origGetComputedStyle = globalThis.getComputedStyle
    globalThis.getComputedStyle = function mockStyle(elt: Element, pseudoElt?: string | null): CSSStyleDeclaration {
      const base = origGetComputedStyle(elt, pseudoElt)
      if (!elt.classList.contains('dwa-tabs-nav')) return base
      const overrides: Record<string, string> = {
        columnGap: '12px',
        'column-gap': '12px',
        gap: '12px',
        paddingLeft: `${padLeft}px`,
        'padding-left': `${padLeft}px`,
        paddingRight: `${padRight}px`,
        'padding-right': `${padRight}px`,
      }
      return new Proxy(base, {
        get(target, prop) {
          if (typeof prop === 'string' && prop in overrides) return overrides[prop]
          if (prop === 'getPropertyValue') {
            return (name: string) => (name in overrides ? overrides[name] : target.getPropertyValue(name))
          }
          const value = Reflect.get(target, prop, target)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    }
  })

  afterEach(() => {
    cleanup()
    globalThis.ResizeObserver = origResizeObserver
    Element.prototype.getBoundingClientRect = origRect
    globalThis.getComputedStyle = origGetComputedStyle
    if (origFonts !== undefined) Object.defineProperty(document, 'fonts', origFonts)
    else Reflect.deleteProperty(document, 'fonts')
    vi.restoreAllMocks()
  })

  it('renders every tab inline with no duplicate buttons when width is unmeasurable', () => {
    navWidth = 0
    render(<SettingsTabs acp={fakeStore()} items={SAMPLE_ITEMS} activePage="agents" onSelect={() => {}} />)
    const nav = screen.getByRole('navigation', { name: 'NTR 设置分类' })
    expect(within(nav).getAllByRole('button').map(button => button.textContent)).toEqual([
      '智能体', 'MCP', '技能', '审批时限', '进程管理', '会话管理', '对话外观', '日志',
    ])
  })

  it('collapses trailing tabs into More menu, bubbles unread dot, and supports selection, outside-click, and Escape', () => {
    navWidth = 400
    const onSelect = vi.fn<(page: AcpSettingsPage) => void>()
    render(<SettingsTabs acp={fakeStore()} items={SAMPLE_ITEMS} activePage="agents" onSelect={onSelect} />)
    const nav = screen.getByRole('navigation', { name: 'NTR 设置分类' })
    const buttons = within(nav).getAllByRole('button')
    expect(buttons.slice(0, 4).map(button => button.textContent)).toEqual(['智能体', 'MCP', '技能', '审批时限'])
    const moreBtn = buttons[4]!
    expect(moreBtn.getAttribute('aria-haspopup')).toBe('menu')
    expect(moreBtn.getAttribute('aria-expanded')).toBe('false')
    expect(moreBtn.getAttribute('aria-label')).toBe('更多设置分类（有未读日志）')
    expect(moreBtn.querySelector('.dwa-log-dot')?.getAttribute('aria-hidden')).toBe('true')
    expect(moreBtn.classList.contains('is-active')).toBe(false)

    fireEvent.click(moreBtn)
    expect(moreBtn.getAttribute('aria-expanded')).toBe('true')
    const menu = screen.getByRole('menu', { name: '更多设置分类' })
    const rows = within(menu).getAllByRole('menuitemradio')
    expect(rows.map(row => row.textContent)).toEqual(['进程管理', '会话管理', '对话外观', '日志'])
    expect(rows[3]?.querySelector('.ntr-nselect-dot')).not.toBeNull()

    fireEvent.click(rows[2]!)
    expect(onSelect).toHaveBeenCalledWith('appearance')
    expect(screen.queryByRole('menu', { name: '更多设置分类' })).toBeNull()
    expect(document.activeElement).toBe(moreBtn)

    // Clicking outside closes the menu.
    fireEvent.click(moreBtn)
    expect(screen.getByRole('menu', { name: '更多设置分类' })).toBeTruthy()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menu', { name: '更多设置分类' })).toBeNull()

    // Clicking an inline tab closes the menu and selects the inline tab.
    fireEvent.click(moreBtn)
    expect(screen.getByRole('menu', { name: '更多设置分类' })).toBeTruthy()
    fireEvent.click(buttons[1]!)
    expect(onSelect).toHaveBeenCalledWith('mcp')
    expect(screen.queryByRole('menu', { name: '更多设置分类' })).toBeNull()

    // Escape closes the menu and restores focus to More trigger.
    fireEvent.click(moreBtn)
    expect(screen.getByRole('menu', { name: '更多设置分类' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: '更多设置分类' })).toBeNull()
    expect(document.activeElement).toBe(moreBtn)
  })

  it('subtracts horizontal padding and handles variable widths, extreme narrowing, and font load re-measure', async () => {
    // Variable widths: [40, 30, 50, 90, 60, 60, 60, 40].
    // With padding 20 + 20 = 40 inside navWidth 300 -> contentWidth 260:
    // 3 items: 40 + 12 + 30 + 12 + 50 = 144; + 12 + 56 = 212 <= 260
    // 4 items: 144 + 12 + 90 = 246; + 12 + 56 = 314 > 260 -> visible = 3.
    navWidth = 300
    padLeft = 20
    padRight = 20
    itemWidths = [40, 30, 50, 90, 60, 60, 60, 40]
    render(<SettingsTabs acp={fakeStore()} items={SAMPLE_ITEMS} activePage="agents" onSelect={() => {}} />)
    const nav = screen.getByRole('navigation', { name: 'NTR 设置分类' })
    expect(within(nav).getAllByRole('button').slice(0, -1).map(b => b.textContent)).toEqual(['智能体', 'MCP', '技能'])

    // After fonts load with wider glyphs, tabs re-measure automatically.
    await act(async () => {
      itemWidths = [120, 120, 120, 120, 120, 120, 120, 120]
      resolveFonts?.()
    })
    expect(within(nav).getAllByRole('button')).toHaveLength(2) // first tab + More

    // Extreme narrow width leaves only the More trigger.
    act(() => {
      navWidth = 100
      padLeft = 0
      padRight = 0
      for (const cb of observers) cb()
    })
    const remaining = within(nav).getAllByRole('button')
    expect(remaining).toHaveLength(1)
    expect(remaining[0]?.classList.contains('dwa-tabs-more-trigger')).toBe(true)
  })

  it('formats English aria-label cleanly across default, active-only, unread-only, and combined states', () => {
    navWidth = 400
    const { rerender } = render(<SettingsTabs acp={fakeStore('en')} items={SAMPLE_ITEMS_EN} activePage="agents" onSelect={() => {}} />)
    let moreBtn = screen.getByRole('button', { name: /More settings categories/ })
    expect(moreBtn.getAttribute('aria-label')).toBe('More settings categories')
    expect(moreBtn.getAttribute('title')).toBeNull()

    rerender(<SettingsTabs acp={fakeStore('en')} items={SAMPLE_ITEMS_EN} activePage="logs" onSelect={() => {}} />)
    moreBtn = screen.getByRole('button', { name: /More settings categories/ })
    expect(moreBtn.classList.contains('is-active')).toBe(true)
    expect(moreBtn.getAttribute('aria-label')).toBe('More settings categories (current: Logs)')
    expect(moreBtn.getAttribute('title')).toBe('Current: Logs')

    const withUnread = SAMPLE_ITEMS_EN.map(item => (item.id === 'logs' ? { ...item, dot: true } : item))
    rerender(<SettingsTabs acp={fakeStore('en')} items={withUnread} activePage="agents" onSelect={() => {}} />)
    moreBtn = screen.getByRole('button', { name: /More settings categories/ })
    expect(moreBtn.getAttribute('aria-label')).toBe('More settings categories (unread logs)')

    rerender(<SettingsTabs acp={fakeStore('en')} items={withUnread} activePage="logs" onSelect={() => {}} />)
    moreBtn = screen.getByRole('button', { name: /More settings categories/ })
    expect(moreBtn.getAttribute('aria-label')).toBe('More settings categories (current: Logs, unread logs)')

    fireEvent.click(moreBtn)
    const menu = screen.getByRole('menu', { name: 'More settings categories' })
    const logsRow = within(menu).getByRole('menuitemradio', { name: 'Logs' })
    expect(logsRow.getAttribute('aria-checked')).toBe('true')
  })

  it('resets menuOpen to false when widened so re-narrowing keeps the menu closed', () => {
    navWidth = 400
    render(<SettingsTabs acp={fakeStore()} items={SAMPLE_ITEMS} activePage="agents" onSelect={() => {}} />)
    const moreBtn = screen.getByRole('button', { name: /更多设置分类/ })
    fireEvent.click(moreBtn)
    expect(screen.getByRole('menu', { name: '更多设置分类' })).toBeTruthy()

    act(() => {
      navWidth = 900
      for (const cb of observers) cb()
    })
    expect(screen.queryByRole('menu', { name: '更多设置分类' })).toBeNull()
    expect(screen.queryByRole('button', { name: /更多设置分类/ })).toBeNull()

    act(() => {
      navWidth = 400
      for (const cb of observers) cb()
    })
    expect(screen.getByRole('button', { name: /更多设置分类/ }).getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('menu', { name: '更多设置分类' })).toBeNull()
  })

  it('constrains the measurement row, keeps nav overflow visible, and matches active font weight', () => {
    document.head.innerHTML = ''
    ensureStyle()
    const css = document.head.querySelector('style[data-dsh-ntr-style="panel"]')?.textContent ?? ''
    expect(css).toMatch(/\.dwa-tabs\s*>\s*button\[aria-pressed="true"\]\s*\{[^}]*font-weight:\s*500;/)
    expect(css).toMatch(/\.dwa-tabs\s*>\s*button\.dwa-tabs-more-trigger\.is-active\s*\{[^}]*font-weight:\s*500;/)
    expect(css).toMatch(/\.dwa-tabs-measure\s*\{[^}]*right:\s*0;[^}]*overflow:\s*hidden;/)
    expect(css).toMatch(/\.dwa-tabs-measure\s*>\s*\.dwa-tab-item\s*\{[^}]*font-weight:\s*500;/)
    expect(css).toMatch(/@container\s*\(max-width:\s*640px\)[\s\S]*?\.dwa-tabs\.dwa-tabs-nav\s*\{\s*overflow:\s*visible;\s*\}/)
  })

  it('supports overflowed sessions lazy mount, deep-link initialPage, and clearing unread logs inside AcpSettingsSection', async () => {
    navWidth = 340
    defaultItemWidth = 62
    moreWidth = 56
    const fixture = createPanelFixture()
    await fixture.ready
    await act(async () => {
      await fixture.applyEvent({ type: 'agent/notice', agentId: 'pi', level: 'error', text: 'boom' })
    })
    render(createElement(AcpSettingsSection, { acp: fixture.store, initialPage: 'logs' }))
    await waitFor(() => {
      expect(screen.getByRole('region', { name: '运行日志' })).toBeTruthy()
    })
    // Deep link to logs clears unread logs immediately even when logs lives inside More.
    const moreBtn = screen.getByRole('button', { name: /更多设置分类/ })
    expect(moreBtn.classList.contains('is-active')).toBe(true)
    expect(moreBtn.querySelector('.dwa-log-dot')).toBeNull()

    // Picking 会话管理 from overflow lazily mounts its page.
    fireEvent.click(moreBtn)
    const menu = screen.getByRole('menu', { name: '更多设置分类' })
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: '会话管理' }))
    await waitFor(() => {
      expect(screen.getByRole('region', { name: '会话管理' })).toBeTruthy()
    })
  })
})
