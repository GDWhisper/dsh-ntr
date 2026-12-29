/**
 * Adaptive top-level category tabs for `AcpSettingsSection` (Priority+ overflow).
 *
 * Keeps visible tabs on one clean horizontal line with no silent right-edge
 * clipping. When the container cannot fit every tab (for example, inside the
 * ~564px desktop settings shell with 11 Chinese tabs, English labels, or narrow
 * mobile viewports), trailing tabs collapse into a trailing「更多」menu rendered
 * via the shared portaled `AcpMenu`.
 *
 * Measurement uses hidden non-interactive `<span>` clones inheriting `.dwa-tabs`
 * typography and gap so screen readers and role queries never see duplicate
 * buttons. When layout width is unavailable (e.g. jsdom), every tab renders
 * inline.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AcpSettingsPage } from '../acp-ui.tsx'
import { ensureAcpStyle } from '../acp-ui.tsx'
import { AcpMenu } from '../acp-menu.tsx'
import type { AcpStore } from '../store.ts'

export interface SettingsTabItem {
  id: AcpSettingsPage
  label: string
  /** Whether to show an unread indicator dot (used by the Logs tab). */
  dot?: boolean
}

const FIT_TOLERANCE_PX = 0.5

/**
 * Pure Priority+ calculation: returns how many leading tabs fit on one row.
 * Returns `itemWidths.length` when width is unmeasurable (`<= 0`) or all tabs
 * fit without the「更多」trigger.
 */
export function computeVisibleTabCount(
  containerWidth: number,
  itemWidths: readonly number[],
  moreWidth: number,
  gap: number,
): number {
  const count = itemWidths.length
  if (count === 0 || containerWidth <= 0 || !Number.isFinite(containerWidth)) return count
  const safeGap = Number.isFinite(gap) && gap > 0 ? gap : 0
  const safeMore = Number.isFinite(moreWidth) && moreWidth > 0 ? moreWidth : 0
  let total = 0
  for (let i = 0; i < count; i += 1) {
    const w = itemWidths[i] ?? 0
    if (!Number.isFinite(w) || w < 0) return count
    total += (i === 0 ? 0 : safeGap) + w
  }
  if (total <= containerWidth + FIT_TOLERANCE_PX) return count

  let used = 0
  let visible = 0
  for (let i = 0; i < count; i += 1) {
    const w = itemWidths[i] ?? 0
    const nextUsed = i === 0 ? w : used + safeGap + w
    const needed = nextUsed + safeGap + safeMore
    if (needed <= containerWidth + FIT_TOLERANCE_PX) {
      used = nextUsed
      visible = i + 1
    } else {
      break
    }
  }
  return visible
}

function MoreChevron({ open }: { open: boolean }) {
  const Icon = IconChevronDownOutlineRegular
  return (
    <span className={`dwa-tabs-more-chevron${open ? ' is-open' : ''}`} aria-hidden="true">
      {Icon !== undefined
        ? <Icon size={12} />
        : (
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 6l4 4 4-4" />
          </svg>
        )}
    </span>
  )
}

export function SettingsTabs({
  acp,
  items,
  activePage,
  onSelect,
}: {
  acp: AcpStore
  items: readonly SettingsTabItem[]
  activePage: AcpSettingsPage
  onSelect: (page: AcpSettingsPage) => void
}) {
  ensureAcpStyle()
  const navRef = useRef<HTMLElement | null>(null)
  const measureRef = useRef<HTMLDivElement | null>(null)
  const moreRef = useRef<HTMLButtonElement | null>(null)
  const [visibleCount, setVisibleCount] = useState(items.length)
  const [menuOpen, setMenuOpen] = useState(false)

  const moreLabel = acp.label('更多', 'More')
  const itemsKey = items.map(item => `${item.id}:${item.label}:${item.dot === true ? '1' : '0'}`).join('\0')

  const measure = useCallback((): void => {
    const nav = navRef.current
    const row = measureRef.current
    if (nav === null || row === null) return
    const navRect = nav.getBoundingClientRect()
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(nav) : undefined
    const padLeft = style !== undefined ? (parseFloat(style.paddingLeft) || 0) : 0
    const padRight = style !== undefined ? (parseFloat(style.paddingRight) || 0) : 0
    const contentWidth = navRect.width - padLeft - padRight
    const rawGap = style !== undefined ? (parseFloat(style.columnGap) || parseFloat(style.gap) || 0) : 0
    const itemNodes = Array.from(row.querySelectorAll<HTMLElement>('[data-tab-measure]'))
    const itemWidths = itemNodes.map(node => node.getBoundingClientRect().width)
    const moreNode = row.querySelector<HTMLElement>('[data-tab-measure-more]')
    const moreWidth = moreNode?.getBoundingClientRect().width ?? 0
    const next = computeVisibleTabCount(contentWidth, itemWidths, moreWidth, rawGap)
    setVisibleCount(prev => (prev === next ? prev : next))
  }, [])

  useLayoutEffect(() => {
    measure()
  }, [measure, itemsKey, moreLabel])

  useEffect(() => {
    const nav = navRef.current
    if (nav === null) return
    let disposed = false
    const observer = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
        if (!disposed) measure()
      })
      : undefined
    observer?.observe(nav)
    const fontsReady = typeof document !== 'undefined' ? document.fonts?.ready : undefined
    if (fontsReady !== undefined) {
      void fontsReady.then(() => {
        if (!disposed) measure()
      })
    }
    return () => {
      disposed = true
      observer?.disconnect()
    }
  }, [measure])

  const clampedVisible = Math.min(Math.max(0, visibleCount), items.length)
  const visibleItems = items.slice(0, clampedVisible)
  const overflowItems = items.slice(clampedVisible)
  const activeOverflow = overflowItems.find(item => item.id === activePage)
  const overflowHasUnread = overflowItems.some(item => item.dot === true)

  useEffect(() => {
    if (overflowItems.length === 0 && menuOpen) {
      setMenuOpen(false)
    }
  }, [overflowItems.length, menuOpen])

  const moreAriaLabel = (() => {
    const base = acp.label('更多设置分类', 'More settings categories')
    const details: string[] = []
    if (activeOverflow !== undefined) {
      details.push(acp.label(`当前：${activeOverflow.label}`, `current: ${activeOverflow.label}`))
    }
    if (overflowHasUnread) {
      details.push(acp.label('有未读日志', 'unread logs'))
    }
    if (details.length === 0) return base
    return acp.label(`${base}（${details.join('，')}）`, `${base} (${details.join(', ')})`)
  })()

  const moreTitle = activeOverflow !== undefined
    ? acp.label(`当前：${activeOverflow.label}`, `Current: ${activeOverflow.label}`)
    : undefined

  return (
    <nav
      ref={navRef}
      className="dwa-tabs dwa-tabs-nav"
      aria-label={acp.label('NTR 设置分类', 'NTR settings categories')}
    >
      {visibleItems.map(item => (
        <button
          key={item.id}
          type="button"
          aria-pressed={activePage === item.id}
          onClick={() => {
            if (menuOpen) setMenuOpen(false)
            onSelect(item.id)
          }}
        >
          {item.label}
          {item.dot === true && <span className="dwa-log-dot" aria-hidden="true" />}
        </button>
      ))}
      {overflowItems.length > 0 && (
        <button
          ref={moreRef}
          type="button"
          className={`dwa-tabs-more-trigger${activeOverflow !== undefined ? ' is-active' : ''}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={moreAriaLabel}
          title={moreTitle}
          onClick={() => setMenuOpen(open => !open)}
        >
          <span>{moreLabel}</span>
          {overflowHasUnread && <span className="dwa-log-dot" aria-hidden="true" />}
          <MoreChevron open={menuOpen} />
        </button>
      )}
      {menuOpen && overflowItems.length > 0 && (
        <AcpMenu
          anchor={moreRef.current}
          side="below"
          label={(zh, en) => acp.label(zh, en)}
          model={{
            title: acp.label('更多设置分类', 'More settings categories'),
            sections: [{
              id: 'overflow',
              items: overflowItems.map(item => ({
                id: item.id,
                label: item.label,
                active: activePage === item.id,
                dot: item.dot === true ? 'var(--ntr-danger)' : undefined,
              })),
            }],
          }}
          onPick={itemId => {
            setMenuOpen(false)
            onSelect(itemId as AcpSettingsPage)
            moreRef.current?.focus()
          }}
          onClose={() => setMenuOpen(false)}
        />
      )}
      {/* Measurement clones mirror .dwa-tabs item metrics without creating duplicate buttons. */}
      <div ref={measureRef} className="dwa-tabs-measure" aria-hidden="true">
        {items.map(item => (
          <span key={item.id} className="dwa-tab-item" data-tab-measure="">
            {item.label}
            {item.dot === true && <span className="dwa-log-dot" />}
          </span>
        ))}
        {/* Always reserve the dot width here so incoming unread logs cannot shift visible tabs. */}
        <span className="dwa-tab-item dwa-tabs-more-trigger" data-tab-measure-more="">
          <span>{moreLabel}</span>
          <span className="dwa-log-dot" />
          <MoreChevron open={false} />
        </span>
      </div>
    </nav>
  )
}
