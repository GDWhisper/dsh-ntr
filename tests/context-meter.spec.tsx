// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AcpContextMeter, findContextWindowOption,
} from '../src/client/context-meter.tsx'
import type { AcpContextMeterProps } from '../src/client/context-meter.tsx'
import { CONTEXT_METER_STYLE } from '../src/client/context-meter-style.ts'
import type { AcpStore } from '../src/client/store.ts'
import type { AgentCatalogResult, SessionView } from '../src/protocol.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

type Label = (zh: string, en: string) => string
const chinese: Label = zh => zh
const useSession = ((selector: (snapshot: { running: boolean }) => unknown) => selector({ running: false })) as AcpContextMeterProps['useSession']

function fakeStore(
  snapshot: Record<string, unknown>,
  fns: {
    loadChatSessions: ReturnType<typeof vi.fn>
    loadAgentCatalog: ReturnType<typeof vi.fn>
    setChatSessionConfig: ReturnType<typeof vi.fn>
  },
  label: Label,
): AcpStore {
  return {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadChatSessions: fns.loadChatSessions,
    loadAgentCatalog: fns.loadAgentCatalog,
    setChatSessionConfig: fns.setChatSessionConfig,
    label,
  } as unknown as AcpStore
}

function snapshotWith(
  usage: SessionView['usage'],
  sessionId = 'chat-1',
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    acpMode: { [sessionId]: true },
    chatSessionsFor: sessionId,
    chatSessions: [{ agentId: 'pi', sessionId: 'acp-1', usage }],
    agents: [{ id: 'pi', title: 'Pi', command: 'pi-acp', state: 'ready' }],
    chatBoundAgent: {},
    chatLockedAgent: {},
    chatPendingLock: {},
    chatChoice: {},
    seatCatalogs: {},
    ...extra,
  }
}

function codebuddyCatalog(currentValue = '600000'): AgentCatalogResult {
  return {
    agentId: 'codebuddy',
    title: 'CodeBuddy',
    base: { id: 'codebuddy', name: 'CodeBuddy' },
    variants: [],
    extras: [
      {
        configId: 'context_window',
        name: 'Context',
        currentValue,
        choices: [
          { id: '300000', name: '300K', description: '300K context budget' },
          { id: '600000', name: '600K', description: '600K context budget' },
          { id: '960000', name: '960K', description: '960K context budget' },
        ],
      },
    ],
  }
}

function qoderCatalog(currentValue = '200000'): AgentCatalogResult {
  return {
    agentId: 'qoder',
    title: 'Qoder',
    base: { id: 'qoder', name: 'Qoder' },
    variants: [],
    extras: [
      {
        configId: 'contextWindow',
        name: 'Context window',
        currentValue,
        choices: [
          { id: '1000000', name: '1M' },
          { id: '200000', name: '200K' },
          { id: '400000', name: '400K' },
        ],
      },
    ],
  }
}

function mount(usage?: SessionView['usage'], label: Label = chinese, sessionId = 'chat-1', extra: Record<string, unknown> = {}) {
  const loadChatSessions = vi.fn(async () => {})
  const loadAgentCatalog = vi.fn(async () => {})
  const setChatSessionConfig = vi.fn(async () => {})
  const acp = fakeStore(
    snapshotWith(usage, sessionId, extra),
    { loadChatSessions, loadAgentCatalog, setChatSessionConfig },
    label,
  )
  const view = render(<AcpContextMeter acp={acp} sessionId={sessionId} useSession={useSession} />)
  return { acp, loadChatSessions, loadAgentCatalog, setChatSessionConfig, sessionId, ...view }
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
  if (element.classList.contains('ntr-acp-meter-panel')) return rect(0, 0, 280, 60)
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
      if (element.classList.contains('ntr-acp-meter-panel')) return rect(0, 0, 280, 60)
      if (element.classList.contains('ntr-acp-meter')) return rect(1000, 600, 20, 22)
      return rect(0, 0, 0, 0)
    }
    mount({ used: 28, size: 100 })
    fireEvent.click(screen.getByRole('button'))
    // Left-aligned at 1000 would run 280px past the 1024 viewport, so the card
    // stops at the right gutter instead.
    expect(screen.getByRole('dialog').style.left).toBe('736px')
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
    expect(CONTEXT_METER_STYLE).toContain('.ntr-acp-meter-range:focus-visible + .ntr-acp-meter-slider-track')
    expect(CONTEXT_METER_STYLE).toContain('touch-action: pan-y')
    expect(CONTEXT_METER_STYLE).not.toContain('anchor(')
    expect(CONTEXT_METER_STYLE).not.toContain('position-try')
  })

  it('shows no slider when the agent publishes no context-window option', () => {
    mount({ used: 50_000, size: 200_000 })
    fireEvent.click(screen.getByRole('button'))
    const card = screen.getByRole('dialog')
    expect(within(card).queryByRole('slider')).toBeNull()
  })

  it('renders the CodeBuddy context_window slider and loads its catalog on open', () => {
    const { loadAgentCatalog } = mount({ used: 145_100, size: 600_000 }, chinese, 'chat-1', {
      chatSessions: [{ agentId: 'codebuddy', sessionId: 'acp-1', usage: { used: 145_100, size: 600_000 } }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'codebuddy' },
      seatCatalogs: { codebuddy: codebuddyCatalog('600000') },
    })
    fireEvent.click(screen.getByRole('button'))
    expect(loadAgentCatalog).toHaveBeenCalledWith('codebuddy')
    const card = screen.getByRole('dialog')
    const slider = within(card).getByRole('slider', { name: '上下文' }) as HTMLInputElement
    expect(slider.min).toBe('0')
    expect(slider.max).toBe('2')
    expect(slider.value).toBe('1')
    expect(slider.getAttribute('aria-valuetext')).toBe('600K 上下文')
    expect(within(card).getByText('600K 上下文')).toBeTruthy()
    expect(within(card).getByText('300K')).toBeTruthy()
    expect(within(card).getByText('960K')).toBeTruthy()
    expect(card.querySelector('.ntr-acp-meter-slider-fill')?.getAttribute('style')).toContain('0.5')
    expect(card.querySelector('.ntr-acp-meter-slider-thumb')?.getAttribute('style')).toContain('0.5')
    const dots = Array.from(card.querySelectorAll('.ntr-acp-meter-slider-dot'))
    expect(dots.map(dot => dot.classList.contains('is-filled'))).toEqual([true, true, false])
    expect(dots[1]?.getAttribute('style')).toContain('0.5')
  })

  it('renders Qoder contextWindow sorted ascending by numeric capacity', () => {
    mount({ used: 50_000, size: 200_000 }, chinese, 'chat-1', {
      chatSessions: [{ agentId: 'qoder', sessionId: 'acp-1', usage: { used: 50_000, size: 200_000 } }],
      agents: [{ id: 'qoder', title: 'Qoder', command: 'qoder-agent-acp', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'qoder' },
      seatCatalogs: { qoder: qoderCatalog('400000') },
    })
    fireEvent.click(screen.getByRole('button'))
    const card = screen.getByRole('dialog')
    const slider = within(card).getByRole('slider', { name: 'Context window' }) as HTMLInputElement
    expect(slider.value).toBe('1')
    expect(within(card).getByText('400K 上下文')).toBeTruthy()
    const ticks = Array.from(card.querySelectorAll('.ntr-acp-meter-budget-ticks > span')).map(el => el.textContent)
    expect(ticks).toEqual(['200K', '400K', '1M'])
  })

  it('draws no slider when the live row truth omits the axis the catalog still lists', () => {
    // The reported bug: switching to a model CodeBuddy publishes no
    // `context_window` for must retire the slider, not keep a thumb that
    // writes a value the agent rejects.
    mount({ used: 190_000, size: 1_000_000 }, chinese, 'chat-1', {
      chatSessions: [{
        agentId: 'codebuddy',
        sessionId: 'acp-1',
        usage: { used: 190_000, size: 1_000_000 },
        configOptions: [
          { configId: 'model', name: 'Model', type: 'select', category: 'model', currentValue: 'deepseek', options: [{ value: 'deepseek', name: 'DeepSeek' }] },
          { configId: 'sandbox', name: 'Sandbox', type: 'select', currentValue: 'false', options: [{ value: 'true', name: 'On' }, { value: 'false', name: 'Off' }] },
        ],
      }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'codebuddy' },
      seatCatalogs: { codebuddy: codebuddyCatalog('300000') },
    })
    fireEvent.click(screen.getByRole('button'))
    const card = screen.getByRole('dialog')
    expect(within(card).queryByRole('slider')).toBeNull()
  })

  it('follows the row truth for the option set and its current value', () => {
    // The row answers with only two stops and says 300K is in force; the
    // stale catalog union (three stops, 600K) must not leak into the card.
    mount({ used: 50_000, size: 300_000 }, chinese, 'chat-1', {
      chatSessions: [{
        agentId: 'codebuddy',
        sessionId: 'acp-1',
        usage: { used: 50_000, size: 300_000 },
        configOptions: [{
          configId: 'context_window', name: 'Context', type: 'select', currentValue: '300000',
          options: [{ value: '300000', name: '300K' }, { value: '600000', name: '600K' }],
        }],
      }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'codebuddy' },
      seatCatalogs: { codebuddy: codebuddyCatalog('600000') },
    })
    fireEvent.click(screen.getByRole('button'))
    const slider = within(screen.getByRole('dialog')).getByRole('slider', { name: '上下文' }) as HTMLInputElement
    expect(slider.max).toBe('1')
    expect(slider.value).toBe('0')
    expect(screen.getByText('300K 上下文')).toBeTruthy()
    expect(screen.queryByText('960K')).toBeNull()
  })

  it('prefers the conversation pick over the catalog currentValue and ignores picks from another agent', () => {
    const first = mount({ used: 50_000, size: 600_000 }, chinese, 'chat-1', {
      chatSessions: [{ agentId: 'codebuddy', sessionId: 'acp-1', usage: { used: 50_000, size: 600_000 } }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'codebuddy' },
      chatChoice: { 'chat-1': { agentId: 'codebuddy', extraConfigs: { context_window: '960000' } } },
      seatCatalogs: { codebuddy: codebuddyCatalog('300000') },
    })
    fireEvent.click(screen.getByRole('button'))
    expect((screen.getByRole('slider') as HTMLInputElement).value).toBe('2')
    expect(screen.getByText('960K 上下文')).toBeTruthy()
    first.unmount()

    mount({ used: 50_000, size: 600_000 }, chinese, 'chat-1', {
      chatSessions: [{ agentId: 'codebuddy', sessionId: 'acp-1', usage: { used: 50_000, size: 600_000 } }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'codebuddy' },
      chatChoice: { 'chat-1': { agentId: 'qoder', extraConfigs: { context_window: '960000' } } },
      seatCatalogs: { codebuddy: codebuddyCatalog('300000') },
    })
    fireEvent.click(screen.getByRole('button'))
    expect((screen.getByRole('slider') as HTMLInputElement).value).toBe('0')
    expect(screen.getByText('300K 上下文')).toBeTruthy()
  })

  it('commits immediately on keyboard/direct change and refreshes chat sessions', async () => {
    const { setChatSessionConfig, loadChatSessions } = mount({ used: 100_000, size: 600_000 }, chinese, 'chat-1', {
      chatSessions: [{ agentId: 'codebuddy', sessionId: 'acp-1', usage: { used: 100_000, size: 600_000 } }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'codebuddy' },
      seatCatalogs: { codebuddy: codebuddyCatalog('300000') },
    })
    fireEvent.click(screen.getByRole('button'))
    loadChatSessions.mockClear()
    const slider = screen.getByRole('slider')
    fireEvent.change(slider, { target: { value: '2' } })
    expect(setChatSessionConfig).toHaveBeenCalledTimes(1)
    expect(setChatSessionConfig).toHaveBeenCalledWith('chat-1', 'context_window', '960000', 'codebuddy')
    await Promise.resolve()
    await Promise.resolve()
    expect(loadChatSessions).toHaveBeenCalledWith('chat-1', { force: true })
  })

  it('batches pointer drag to one commit on release (even outside the slider) and discards cancelled/blurred drags', async () => {
    const { setChatSessionConfig } = mount({ used: 100_000, size: 600_000 }, chinese, 'chat-1', {
      chatSessions: [{ agentId: 'codebuddy', sessionId: 'acp-1', usage: { used: 100_000, size: 600_000 } }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'codebuddy' },
      seatCatalogs: { codebuddy: codebuddyCatalog('300000') },
    })
    fireEvent.click(screen.getByRole('button'))
    const slider = screen.getByRole('slider') as HTMLInputElement

    // Right-click does not enter drag state or trigger a save.
    fireEvent.pointerDown(slider, { button: 2, pointerId: 9 })
    fireEvent.pointerUp(document.body, { pointerId: 9 })
    expect(setChatSessionConfig).not.toHaveBeenCalled()

    // Drag across 600K -> 960K and release outside the input; commit once.
    fireEvent.pointerDown(slider, { button: 0, pointerId: 1 })
    fireEvent.change(slider, { target: { value: '1' } })
    expect(screen.getByText('600K 上下文')).toBeTruthy()
    expect(setChatSessionConfig).not.toHaveBeenCalled()
    fireEvent.change(slider, { target: { value: '2' } })
    expect(screen.getByText('960K 上下文')).toBeTruthy()
    expect(setChatSessionConfig).not.toHaveBeenCalled()
    fireEvent.pointerUp(document.body, { pointerId: 1 })
    expect(setChatSessionConfig).toHaveBeenCalledTimes(1)
    expect(setChatSessionConfig).toHaveBeenCalledWith('chat-1', 'context_window', '960000', 'codebuddy')
    await vi.waitFor(() => { expect(slider.getAttribute('aria-disabled')).toBeNull() })
    expect(slider.closest('.ntr-acp-meter-slider')?.classList.contains('is-dragging')).toBe(false)

    // Cancelled drag restores the committed readout and sends nothing.
    setChatSessionConfig.mockClear()
    fireEvent.pointerDown(slider, { button: 0, pointerId: 2 })
    fireEvent.change(slider, { target: { value: '1' } })
    expect(screen.getByText('600K 上下文')).toBeTruthy()
    fireEvent.pointerCancel(window, { pointerId: 2 })
    expect(screen.getByText('300K 上下文')).toBeTruthy()
    expect(setChatSessionConfig).not.toHaveBeenCalled()

    // Blur mid-drag discards draft without committing.
    fireEvent.pointerDown(slider, { button: 0, pointerId: 3 })
    fireEvent.change(slider, { target: { value: '2' } })
    expect(screen.getByText('960K 上下文')).toBeTruthy()
    fireEvent.blur(slider)
    fireEvent.pointerUp(document.body, { pointerId: 3 })
    expect(screen.getByText('300K 上下文')).toBeTruthy()
    expect(setChatSessionConfig).not.toHaveBeenCalled()

    // Dragging away and returning to the committed stop sends nothing.
    fireEvent.pointerDown(slider, { button: 0, pointerId: 4 })
    fireEvent.change(slider, { target: { value: '1' } })
    fireEvent.change(slider, { target: { value: '0' } })
    fireEvent.pointerUp(document.body, { pointerId: 4 })
    expect(setChatSessionConfig).not.toHaveBeenCalled()
  })

  it('keeps keyboard focus on the slider while a save is in flight and clears stale errors on return or close', async () => {
    let resolveSave!: () => void
    let rejectSave!: (reason?: unknown) => void
    const view = mount({ used: 100_000, size: 600_000 }, chinese, 'chat-1', {
      chatSessions: [{ agentId: 'codebuddy', sessionId: 'acp-1', usage: { used: 100_000, size: 600_000 } }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'codebuddy' },
      seatCatalogs: { codebuddy: codebuddyCatalog('300000') },
    })
    fireEvent.click(screen.getByRole('button'))
    const slider = screen.getByRole('slider') as HTMLInputElement
    slider.focus()
    expect(document.activeElement).toBe(slider)

    view.setChatSessionConfig.mockImplementationOnce(() => new Promise<void>(resolve => { resolveSave = resolve }))
    fireEvent.change(slider, { target: { value: '1' } })
    expect(slider.getAttribute('aria-disabled')).toBe('true')
    expect(slider.value).toBe('1')
    expect(screen.getByText('600K 上下文')).toBeTruthy()
    expect(document.activeElement).toBe(slider)
    // Extra change while busy is ignored without firing another RPC.
    fireEvent.change(slider, { target: { value: '2' } })
    expect(view.setChatSessionConfig).toHaveBeenCalledTimes(1)
    expect(slider.value).toBe('1')
    resolveSave()
    await vi.waitFor(() => { expect(slider.getAttribute('aria-disabled')).toBeNull() })
    expect(document.activeElement).toBe(slider)

    // Dragging and releasing holds the target stop until the RPC settles (no snap-back flicker).
    let resolveDrag!: () => void
    view.setChatSessionConfig.mockImplementationOnce(() => new Promise<void>(resolve => { resolveDrag = resolve }))
    fireEvent.pointerDown(slider, { button: 0, pointerId: 7 })
    fireEvent.change(slider, { target: { value: '2' } })
    fireEvent.pointerUp(document.body, { pointerId: 7 })
    expect(slider.value).toBe('2')
    expect(screen.getByText('960K 上下文')).toBeTruthy()
    expect(screen.getByRole('dialog').querySelector('.ntr-acp-meter-slider-fill')?.getAttribute('style')).toContain('1 *')
    // Simulate ChatChoiceService writing the pick synchronously before resolving.
    const committedSnapshot = snapshotWith({ used: 100_000, size: 600_000 }, 'chat-1', {
      chatSessions: [{ agentId: 'codebuddy', sessionId: 'acp-1', usage: { used: 100_000, size: 600_000 } }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'codebuddy' },
      chatChoice: { 'chat-1': { agentId: 'codebuddy', extraConfigs: { context_window: '960000' } } },
      seatCatalogs: { codebuddy: codebuddyCatalog('300000') },
    })
    view.acp.getSnapshot = () => committedSnapshot
    view.rerender(<AcpContextMeter acp={view.acp} sessionId="chat-1" useSession={useSession} />)
    resolveDrag()
    await vi.waitFor(() => { expect(slider.getAttribute('aria-disabled')).toBeNull() })
    expect(slider.value).toBe('2')
    expect(screen.getByText('960K 上下文')).toBeTruthy()

    // Returning to the committed stop clears a prior inline error and reverts on failure.
    view.setChatSessionConfig.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectSave = reject }))
    fireEvent.change(slider, { target: { value: '1' } })
    expect(slider.value).toBe('1')
    rejectSave(new Error('save failed'))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'save failed')
    await vi.waitFor(() => { expect(slider.getAttribute('aria-disabled')).toBeNull() })
    expect(slider.value).toBe('2')
    fireEvent.pointerDown(slider, { button: 0, pointerId: 5 })
    fireEvent.change(slider, { target: { value: '1' } })
    fireEvent.change(slider, { target: { value: '2' } })
    fireEvent.pointerUp(document.body, { pointerId: 5 })
    expect(screen.queryByRole('alert')).toBeNull()

    // A rejection arriving after the card closes must not appear on reopen.
    let rejectAfterClose!: (reason?: unknown) => void
    view.setChatSessionConfig.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectAfterClose = reject }))
    fireEvent.change(slider, { target: { value: '0' } })
    expect(slider.value).toBe('0')
    fireEvent.keyDown(document, { key: 'Escape' })
    rejectAfterClose(new Error('closed error'))
    await Promise.resolve()
    await Promise.resolve()
    fireEvent.click(screen.getByRole('button'))
    expect(screen.queryByRole('alert')).toBeNull()
    expect((screen.getByRole('slider') as HTMLInputElement).value).toBe('2')
  })

  it('keeps the refusal visible when a frame retires the very axis it refused', async () => {
    let rejectSave!: (reason?: unknown) => void
    const view = mount({ used: 100_000, size: 600_000 }, chinese, 'chat-1', {
      chatSessions: [{ agentId: 'codebuddy', sessionId: 'acp-1', usage: { used: 100_000, size: 600_000 } }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'codebuddy' },
      seatCatalogs: { codebuddy: codebuddyCatalog('300000') },
    })
    view.setChatSessionConfig.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSave = reject }))
    fireEvent.click(screen.getByRole('button'))
    fireEvent.change(screen.getByRole('slider'), { target: { value: '1' } })
    rejectSave(new Error('Allowed: <none>'))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Allowed: <none>')

    // A truth that lands with the refusal retires the axis entirely: the
    // slider goes (its cause vanished) but the ANSWER stays readable — an
    // error that self-deletes together with its own cause explains nothing.
    const staleTruth = snapshotWith({ used: 100_000, size: 600_000 }, 'chat-1', {
      chatSessions: [{
        agentId: 'codebuddy',
        sessionId: 'acp-1',
        usage: { used: 100_000, size: 600_000 },
        configOptions: [{ configId: 'sandbox', name: 'Sandbox', type: 'select', currentValue: 'false', options: [{ value: 'true', name: 'On' }, { value: 'false', name: 'Off' }] }],
      }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'codebuddy' },
      seatCatalogs: { codebuddy: codebuddyCatalog('300000') },
    })
    view.acp.getSnapshot = () => staleTruth
    view.rerender(<AcpContextMeter acp={view.acp} sessionId="chat-1" useSession={useSession} />)
    expect(screen.queryByRole('slider')).toBeNull()
    expect(screen.getByRole('alert')).toHaveProperty('textContent', 'Allowed: <none>')
  })

  it('shows an inline error when saving fails and ignores stale failures after session switch', async () => {
    let rejectSave!: (reason?: unknown) => void
    const view = mount({ used: 100_000, size: 600_000 }, chinese, 'chat-1', {
      chatSessions: [{ agentId: 'codebuddy', sessionId: 'acp-1', usage: { used: 100_000, size: 600_000 } }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'codebuddy' },
      seatCatalogs: { codebuddy: codebuddyCatalog('300000') },
    })
    view.setChatSessionConfig.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSave = reject }))
    fireEvent.click(screen.getByRole('button'))
    fireEvent.change(screen.getByRole('slider'), { target: { value: '1' } })
    rejectSave(new Error('agent rejected option'))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'agent rejected option')

    // Stale rejection after switching sessions must not leak into chat-2.
    let rejectStale!: (reason?: unknown) => void
    view.setChatSessionConfig.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectStale = reject }))
    fireEvent.change(screen.getByRole('slider'), { target: { value: '2' } })
    const nextSnapshot = snapshotWith({ used: 100_000, size: 600_000 }, 'chat-2', {
      chatSessions: [{ agentId: 'codebuddy', sessionId: 'acp-2', usage: { used: 100_000, size: 600_000 } }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-2': 'codebuddy' },
      seatCatalogs: { codebuddy: codebuddyCatalog('300000') },
    })
    view.acp.getSnapshot = () => nextSnapshot
    view.rerender(<AcpContextMeter acp={view.acp} sessionId="chat-2" useSession={useSession} />)
    rejectStale(new Error('stale error'))
    await Promise.resolve()
    await Promise.resolve()
    fireEvent.click(screen.getByRole('button'))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('hides the thumb/fill for an unrecognised value (numeric or text) and still allows picking stop 0', () => {
    const first = mount({ used: 100_000, size: 500_000 }, chinese, 'chat-1', {
      chatSessions: [{ agentId: 'codebuddy', sessionId: 'acp-1', usage: { used: 100_000, size: 500_000 } }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'codebuddy' },
      seatCatalogs: { codebuddy: codebuddyCatalog('500000') },
    })
    fireEvent.click(screen.getByRole('button'))
    const card = screen.getByRole('dialog')
    expect(within(card).getByText('500K 上下文')).toBeTruthy()
    expect(card.querySelector('.ntr-acp-meter-slider-fill')).toBeNull()
    expect(card.querySelector('.ntr-acp-meter-slider-thumb')).toBeNull()
    const slider = within(card).getByRole('slider')
    fireEvent.pointerDown(slider, { button: 0, pointerId: 1 })
    fireEvent.pointerCancel(window, { pointerId: 1 })
    expect(first.setChatSessionConfig).not.toHaveBeenCalled()
    fireEvent.pointerDown(slider, { button: 0, pointerId: 2 })
    fireEvent.pointerUp(slider, { pointerId: 2 })
    expect(first.setChatSessionConfig).toHaveBeenCalledWith('chat-1', 'context_window', '300000', 'codebuddy')
    first.unmount()

    mount({ used: 100_000, size: 500_000 }, chinese, 'chat-1', {
      chatSessions: [{ agentId: 'codebuddy', sessionId: 'acp-1', usage: { used: 100_000, size: 500_000 } }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'codebuddy' },
      seatCatalogs: { codebuddy: codebuddyCatalog('auto') },
    })
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText('auto 上下文')).toBeTruthy()
  })

  it('aligns 2-stop and 4-stop sliders evenly along the track', () => {
    const twoStop: AgentCatalogResult = {
      agentId: 'codebuddy',
      title: 'CodeBuddy',
      base: { id: 'codebuddy', name: 'CodeBuddy' },
      variants: [],
      extras: [{
        configId: 'context_window',
        name: 'Context',
        currentValue: '500000',
        choices: [{ id: '200000', name: '200K' }, { id: '500000', name: '500K' }],
      }],
    }
    const view2 = mount({ used: 100_000, size: 500_000 }, chinese, 'chat-1', {
      chatSessions: [{ agentId: 'codebuddy', sessionId: 'acp-1', usage: { used: 100_000, size: 500_000 } }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'codebuddy' },
      seatCatalogs: { codebuddy: twoStop },
    })
    fireEvent.click(screen.getByRole('button'))
    const ticks2 = Array.from(screen.getByRole('dialog').querySelectorAll('.ntr-acp-meter-budget-ticks > span'))
    expect(ticks2.map(el => el.className)).toEqual(['is-start', 'is-end is-active'])
    view2.unmount()

    const fourStop: AgentCatalogResult = {
      ...twoStop,
      extras: [{
        configId: 'context_window',
        name: 'Context',
        currentValue: '400000',
        choices: [
          { id: '200000', name: '200K' },
          { id: '400000', name: '400K' },
          { id: '600000', name: '600K' },
          { id: '800000', name: '800K' },
        ],
      }],
    }
    mount({ used: 100_000, size: 400_000 }, chinese, 'chat-1', {
      chatSessions: [{ agentId: 'codebuddy', sessionId: 'acp-1', usage: { used: 100_000, size: 400_000 } }],
      agents: [{ id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', state: 'ready' }],
      chatLockedAgent: { 'chat-1': 'codebuddy' },
      seatCatalogs: { codebuddy: fourStop },
    })
    fireEvent.click(screen.getByRole('button'))
    const card = screen.getByRole('dialog')
    expect(card.querySelector('.ntr-acp-meter-slider-thumb')?.getAttribute('style')).toContain(String(1 / 3))
    expect(Array.from(card.querySelectorAll('.ntr-acp-meter-budget-ticks > span')).map(el => el.textContent))
      .toEqual(['200K', '400K', '600K', '800K'])
  })
})

describe('findContextWindowOption', () => {
  it('ignores single-choice and boolean options', () => {
    expect(findContextWindowOption([
      { configId: 'context_window', name: 'Context', choices: [{ id: '300000', name: '300K' }] },
    ])).toBeUndefined()
    expect(findContextWindowOption([
      { configId: 'context_window', name: 'Context', kind: 'boolean', choices: [{ id: 'true', name: 'On' }, { id: 'false', name: 'Off' }] },
    ])).toBeUndefined()
  })
})
