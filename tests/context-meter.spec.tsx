// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AcpContextMeter } from '../src/client/context-meter.tsx'
import type { AcpContextMeterProps } from '../src/client/context-meter.tsx'
import { CONTEXT_METER_STYLE } from '../src/client/context-meter-style.ts'
import type { AcpStore } from '../src/client/store.ts'
import type { SessionView } from '../src/protocol.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

type Label = (zh: string, en: string) => string
const chinese: Label = zh => zh
const useSession = ((selector: (snapshot: { running: boolean }) => unknown) => selector({ running: false })) as AcpContextMeterProps['useSession']

function fakeStore(snapshot: Record<string, unknown>, loadChatSessions: ReturnType<typeof vi.fn>, label: Label): AcpStore {
  return {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadChatSessions,
    label,
  } as unknown as AcpStore
}

function snapshotWith(usage: SessionView['usage'], sessionId = 'chat-1'): Record<string, unknown> {
  return {
    acpMode: { [sessionId]: true },
    chatSessionsFor: sessionId,
    chatSessions: [{ agentId: 'pi', sessionId: 'acp-1', usage }],
  }
}

function mount(usage?: SessionView['usage'], label: Label = chinese, sessionId = 'chat-1') {
  const loadChatSessions = vi.fn(async () => {})
  const acp = fakeStore(snapshotWith(usage, sessionId), loadChatSessions, label)
  const view = render(<AcpContextMeter acp={acp} sessionId={sessionId} useSession={useSession} />)
  return { acp, loadChatSessions, sessionId, ...view }
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left, top, width, height, right: left + width, bottom: top + height, x: left, y: top,
    toJSON: () => ({}),
  } as DOMRect
}

/**
 * jsdom has no layout: every box measures 0×0, so the popup hook's measurement
 * never places the card and `popupStyle` leaves it `visibility: hidden` — which
 * also removes it from the accessibility tree. Give the two boxes real sizes so
 * the assertions exercise the placed card the browser would show.
 */
function defaultBox(element: HTMLElement): DOMRect {
  if (element.classList.contains('ntr-acp-meter-panel')) return rect(0, 0, 264, 60)
  if (element.classList.contains('ntr-acp-meter')) return rect(420, 600, 80, 22)
  return rect(0, 0, 0, 0)
}

/** Per-test geometry, so a case can move the trigger without leaking. */
let boxOf: (element: HTMLElement) => DOMRect = defaultBox

beforeEach(() => {
  boxOf = defaultBox
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return boxOf(this)
  })
})

describe('AcpContextMeter', () => {
  it('opens the native-style occupancy card from the ring button', () => {
    const { loadChatSessions } = mount({ used: 12_345, size: 200_000 })
    const trigger = screen.getByRole('button', { name: '上下文已用 6% · 12.3K / 200K' })
    expect(loadChatSessions).toHaveBeenCalledWith('chat-1')
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.getAttribute('data-dsh-adapt')).toBe('off')
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(trigger.title).toBe('')
    const card = screen.getByRole('dialog', { name: '上下文占用' })
    expect(trigger.getAttribute('aria-controls')).toBe(card.id)
    expect(card.getAttribute('data-dsh-adapt')).toBe('off')
    expect(within(card).getByText('6%')).toBeTruthy()
    expect(within(card).getByText('12.3K / 200K')).toBeTruthy()
    expect(card.querySelector('.ntr-acp-meter-segment')?.getAttribute('style')).toContain('width: 6%')
    // ACP has no system/tools/messages breakdown; do not invent native detail rows.
    expect(within(card).queryByText('系统提示词')).toBeNull()
    expect(within(card).queryByText('工具')).toBeNull()
    expect(within(card).queryByText('消息')).toBeNull()

    fireEvent.click(trigger)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger.title).toBe('上下文已用 6% · 12.3K / 200K')
  })

  it('keeps inside pointers and composing Escape alive, then dismisses normally', () => {
    mount({ used: 28, size: 100 })
    const trigger = screen.getByRole('button')
    fireEvent.click(trigger)
    const card = screen.getByRole('dialog')
    fireEvent.pointerDown(card)
    fireEvent.pointerDown(trigger)
    fireEvent.keyDown(document, { key: 'Escape', isComposing: true })
    expect(screen.getByRole('dialog')).toBeTruthy()

    const prevented = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    prevented.preventDefault()
    fireEvent(document, prevented)
    expect(screen.getByRole('dialog')).toBeTruthy()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(trigger)
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('renders nothing without a usable sample and closes if the sample disappears', () => {
    const empty = mount(undefined)
    expect(screen.queryByRole('button')).toBeNull()
    empty.unmount()
    const invalid = mount({ used: 1, size: 0 })
    expect(screen.queryByRole('button')).toBeNull()
    invalid.unmount()

    const { acp, rerender, sessionId } = mount({ used: 28, size: 100 })
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByRole('dialog')).toBeTruthy()
    const emptySnapshot = snapshotWith(undefined)
    acp.getSnapshot = () => emptySnapshot
    rerender(<AcpContextMeter acp={acp} sessionId={sessionId} useSession={useSession} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    // A returning sample re-arms the trigger but must not re-open the card.
    const restored = snapshotWith({ used: 28, size: 100 })
    acp.getSnapshot = () => restored
    rerender(<AcpContextMeter acp={acp} sessionId={sessionId} useSession={useSession} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('false')
  })

  it('closes when the conversation leaves NTR or the component is reused for another session', () => {
    const first = mount({ used: 28, size: 100 })
    fireEvent.click(screen.getByRole('button'))
    const offSnapshot = snapshotWith({ used: 28, size: 100 })
    offSnapshot.acpMode = { 'chat-1': false }
    first.acp.getSnapshot = () => offSnapshot
    first.rerender(<AcpContextMeter acp={first.acp} sessionId="chat-1" useSession={useSession} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    // Coming back into NTR and getting a sample again must not pop the card
    // open on its own: `available` restoring only re-enables the trigger.
    const back = snapshotWith({ used: 30, size: 100 })
    first.acp.getSnapshot = () => back
    first.rerender(<AcpContextMeter acp={first.acp} sessionId="chat-1" useSession={useSession} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('false')
    first.unmount()

    const second = mount({ used: 28, size: 100 })
    fireEvent.click(screen.getByRole('button'))
    const nextSnapshot = snapshotWith({ used: 40, size: 100 }, 'chat-2')
    second.acp.getSnapshot = () => nextSnapshot
    second.rerender(<AcpContextMeter acp={second.acp} sessionId="chat-2" useSession={useSession} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps the headline monolingual when host and browser locales differ', () => {
    // The real label falls back to the browser language for an empty resolved
    // string. Placeholder splitting must never pass an empty half to it.
    const englishWithChineseBrowserFallback: Label = (zh, en) => en !== '' ? en : zh
    mount({ used: 12_345, size: 200_000 }, englishWithChineseBrowserFallback)
    fireEvent.click(screen.getByRole('button', { name: '6% of context used · 12.3K / 200K' }))
    const card = screen.getByRole('dialog', { name: 'Context usage' })
    expect(within(card).getByText('of context used')).toBeTruthy()
    expect(card.textContent).not.toContain('上下文已用')
  })

  it('draws no fake segment at zero and clamps an over-capacity sample', () => {
    const zero = mount({ used: 0, size: 100 })
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByRole('dialog').querySelector('.ntr-acp-meter-segment')).toBeNull()
    zero.unmount()

    mount({ used: 200, size: 100 })
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByRole('dialog').querySelector('.ntr-acp-meter-segment')?.getAttribute('style')).toContain('width: 100%')
  })

  it('measures the popup instead of relying on CSS anchor support, hanging its left edge off the ring', () => {
    mount({ used: 28, size: 100 })
    fireEvent.click(screen.getByRole('button'))
    const card = screen.getByRole('dialog')
    // Above the trigger (top 600) and left-aligned to the ring's left edge, so
    // the card starts under the ring and runs rightward — the native meter's
    // geometry. The composer pickers' right-aligned variant would put it at
    // 500 − 264 = 236 instead.
    expect(card.style.left).toBe('420px')
    expect(card.style.top).toBe('532px')
    expect(card.style.visibility).not.toBe('hidden')
  })

  it('flips below when the ring sits near the top edge, and clamps at the left gutter', () => {
    boxOf = element => {
      if (element.classList.contains('ntr-acp-meter-panel')) return rect(0, 0, 264, 60)
      if (element.classList.contains('ntr-acp-meter')) return rect(2, 10, 80, 22)
      return rect(0, 0, 0, 0)
    }
    mount({ used: 28, size: 100 })
    fireEvent.click(screen.getByRole('button'))
    const card = screen.getByRole('dialog')
    // No room above (10 − 60 − 8 < 8), so it drops below the trigger; a ring 2px
    // from the left edge would push the card under the gutter, so it stops there.
    expect(card.style.top).toBe('40px')
    expect(card.style.left).toBe('8px')
  })

  it('slides back at the right edge so the card never leaves the viewport', () => {
    boxOf = element => {
      if (element.classList.contains('ntr-acp-meter-panel')) return rect(0, 0, 264, 60)
      if (element.classList.contains('ntr-acp-meter')) return rect(1000, 600, 20, 22)
      return rect(0, 0, 0, 0)
    }
    mount({ used: 28, size: 100 })
    fireEvent.click(screen.getByRole('button'))
    // Left-aligned at 1000 would run 264px past the 1024 viewport, so the card
    // stops at the right gutter instead.
    expect(screen.getByRole('dialog').style.left).toBe('752px')
  })

  it('re-measures on each open so a moved ring does not reuse stale coordinates', () => {
    const view = mount({ used: 28, size: 100 })
    const trigger = screen.getByRole('button')
    fireEvent.click(trigger)
    expect(view.getByRole('dialog').style.top).toBe('532px')
    fireEvent.click(trigger)
    expect(screen.queryByRole('dialog')).toBeNull()

    boxOf = element => {
      if (element.classList.contains('ntr-acp-meter-panel')) return rect(0, 0, 264, 60)
      if (element.classList.contains('ntr-acp-meter')) return rect(120, 300, 80, 22)
      return rect(0, 0, 0, 0)
    }
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog').style.top).toBe('232px')
  })

  it('keeps stylesheet braces balanced and includes the keyboard focus ring', () => {
    expect((CONTEXT_METER_STYLE.match(/\{/g) ?? []).length).toBe((CONTEXT_METER_STYLE.match(/\}/g) ?? []).length)
    expect(CONTEXT_METER_STYLE).toContain('.ntr-acp-meter-trigger:focus-visible')
    expect(CONTEXT_METER_STYLE).not.toContain('anchor(')
    expect(CONTEXT_METER_STYLE).not.toContain('position-try')
  })
})
