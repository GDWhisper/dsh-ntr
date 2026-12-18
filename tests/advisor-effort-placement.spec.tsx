// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { placeAdvisorEffortMenu } from '../src/client/advisor-effort-placement.ts'
import { mount, ON_DEFAULT, openCard, session, setupAdvisorHarness } from './advisor-control-harness.tsx'

setupAdvisorHarness()

const originalWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth')
const originalHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight')
const originalVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport')

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
}

afterEach(() => {
  if (originalWidth !== undefined) Object.defineProperty(window, 'innerWidth', originalWidth)
  if (originalHeight !== undefined) Object.defineProperty(window, 'innerHeight', originalHeight)
  if (originalVisualViewport !== undefined) Object.defineProperty(window, 'visualViewport', originalVisualViewport)
  else Reflect.deleteProperty(window, 'visualViewport')
  vi.unstubAllGlobals()
})

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect
}

describe('placeAdvisorEffortMenu', () => {
  it('opens to the right of the row when it fits, otherwise flips to its left', () => {
    const row = { left: 300, right: 550, top: 120 }
    expect(placeAdvisorEffortMenu(row, { width: 240, height: 200 }, { width: 900, height: 600 }))
      .toEqual({ left: 556, top: 120 })
    expect(placeAdvisorEffortMenu(row, { width: 240, height: 200 }, { width: 700, height: 600 }))
      .toEqual({ left: 54, top: 120 })
  })

  it('clamps both axes to the visual viewport and its offsets', () => {
    const row = { left: 20, right: 100, top: 130 }
    expect(placeAdvisorEffortMenu(row, { width: 240, height: 200 }, {
      width: 300, height: 300, offsetLeft: 20, offsetTop: 10,
    })).toEqual({ left: 28, top: 102 })
    expect(placeAdvisorEffortMenu({ left: 20, right: 100, top: 0 }, { width: 240, height: 200 }, {
      width: 300, height: 300, offsetLeft: 20, offsetTop: 10,
    }).top).toBe(18)
  })
})

describe('advisor effort cascade viewport adaptation', () => {
  it('keeps the cascade on-screen at both edges and follows a viewport resize', async () => {
    setViewport(600, 300)
    const { store } = await mount({
      session: session(),
      settings: { ...ON_DEFAULT, reasoningEffort: 'xhigh' },
      models: [{ provider: 'p', model: 'm', name: 'Model M' }],
      modelInfo: { 'p/m': { efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'xhigh' } },
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    const summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    await waitFor(() => {
      expect(store.getSnapshot().advisorModelInfo?.['p\u0000m']?.efforts).toEqual(['low', 'medium', 'high', 'xhigh'])
    })
    // The row moves with the root card, whose fixed top is applied after a position update.
    const cardTop = (): number => {
      const root = document.querySelector<HTMLElement>('.ntr-advisor-popover')
      const top = root === null ? 0 : Number.parseFloat(root.style.top)
      return Number.isFinite(top) ? top : 0
    }
    const baseRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement): DOMRect {
      if (this.classList.contains('ntr-advisor-effort-menu')) return rect(0, 0, 240, 200)
      if (this.classList.contains('ntr-advisor-pop-model')) return rect(300, cardTop() + 100, 250, 60)
      return baseRect.call(this)
    })
    await act(async () => { fireEvent.mouseEnter(summary) })
    const menu = screen.getByRole('menu', { name: '顾问思考等级' })
    await waitFor(() => {
      expect(menu.style.left).toBe('54px')
      expect(menu.style.top).toBe('92px')
      expect(menu.style.maxHeight).toBe('284px')
    })
    // A taller + wider window moves the root, the row and the cascade; the next
    // measurement must use the committed row position, not the pre-update rect.
    await act(async () => {
      setViewport(850, 500)
      window.dispatchEvent(new Event('resize'))
    })
    await waitFor(() => {
      expect(menu.style.left).toBe('556px')
      expect(menu.style.top).toBe('292px')
    })
  })

  it('re-measures and flips when the cascade grows after its first placement', async () => {
    setViewport(700, 500)
    const callbacks: (() => void)[] = []
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        callbacks.push(() => callback([], this as unknown as ResizeObserver))
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const { store } = await mount({
      session: session(),
      settings: { ...ON_DEFAULT, reasoningEffort: 'xhigh' },
      models: [{ provider: 'p', model: 'm', name: 'Model M' }],
      modelInfo: { 'p/m': { efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'xhigh' } },
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    const summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    await waitFor(() => {
      expect(store.getSnapshot().advisorModelInfo?.['p\u0000m']?.efforts).toEqual(['low', 'medium', 'high', 'xhigh'])
    })
    const baseRect = HTMLElement.prototype.getBoundingClientRect
    let menuWidth = 190
    let menuHeight = 120
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement): DOMRect {
      if (this.classList.contains('ntr-advisor-effort-menu')) return rect(0, 0, menuWidth, menuHeight)
      if (this.classList.contains('ntr-advisor-pop-model')) return rect(280, 100, 200, 60)
      return baseRect.call(this)
    })
    await act(async () => { fireEvent.mouseEnter(summary) })
    const menu = screen.getByRole('menu', { name: '顾问思考等级' })
    await waitFor(() => { expect(menu.style.left).toBe('486px') })
    // Simulate options arriving late and widening the card without any window event.
    menuWidth = 240
    menuHeight = 300
    await act(async () => { for (const notify of callbacks) notify() })
    await waitFor(() => {
      expect(menu.style.left).toBe('34px')
      expect(menu.style.top).toBe('100px')
    })
  })
})

describe('advisor effort cascade visual viewport', () => {
  it('prefers the visual viewport, follows its scroll/resize, caps height, and removes listeners', async () => {
    setViewport(1000, 700)
    const vv = Object.assign(new EventTarget(), { width: 600, height: 260, offsetLeft: 50, offsetTop: 20 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
    const addVv = vi.spyOn(vv, 'addEventListener')
    const removeVv = vi.spyOn(vv, 'removeEventListener')
    const { store } = await mount({
      session: session(),
      settings: { ...ON_DEFAULT, reasoningEffort: 'xhigh' },
      models: [{ provider: 'p', model: 'm', name: 'Model M' }],
      modelInfo: { 'p/m': { efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'xhigh' } },
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    const summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    await waitFor(() => {
      expect(store.getSnapshot().advisorModelInfo?.['p\u0000m']?.efforts).toEqual(['low', 'medium', 'high', 'xhigh'])
    })
    const baseRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement): DOMRect {
      if (this.classList.contains('ntr-advisor-effort-menu')) return rect(0, 0, 240, 300)
      if (this.classList.contains('ntr-advisor-pop-model')) return rect(300, 150, 250, 60)
      return baseRect.call(this)
    })
    await act(async () => { fireEvent.mouseEnter(summary) })
    const menu = screen.getByRole('menu', { name: '顾问思考等级' })
    await waitFor(() => {
      expect(menu.style.left).toBe('58px')
      expect(menu.style.top).toBe('28px')
      expect(menu.style.maxHeight).toBe('244px')
    })
    const added = addVv.mock.calls.filter(call => call[0] === 'scroll' || call[0] === 'resize')
    expect(added.map(call => call[0]).sort()).toEqual(['resize', 'scroll'])

    await act(async () => {
      vv.offsetLeft = 100
      vv.dispatchEvent(new Event('scroll'))
    })
    await waitFor(() => { expect(menu.style.left).toBe('108px') })
    await act(async () => {
      vv.offsetTop = 60
      vv.dispatchEvent(new Event('resize'))
    })
    await waitFor(() => { expect(menu.style.top).toBe('68px') })

    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(screen.queryByRole('menu', { name: '顾问思考等级' })).toBeNull()
    for (const [type, listener] of added) expect(removeVv).toHaveBeenCalledWith(type, listener)
  })
})
