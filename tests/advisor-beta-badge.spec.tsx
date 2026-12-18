// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  ON_DEFAULT,
  drillModel,
  mount,
  openCard,
  session,
  setupAdvisorHarness,
} from './advisor-control-harness.tsx'

setupAdvisorHarness()

describe('Advisor card BETA marker', () => {
  it('marks the root title with the shared notice and drops it on drill-in panes', async () => {
    await mount({ session: session(), settings: ON_DEFAULT })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    expect(within(card).getByRole('button', { name: 'BETA' })).toBeTruthy()
    expect(within(card).getByText('该功能处于测试阶段，无法保证稳定性')).toBeTruthy()
    const pane = await drillModel(card)
    expect(within(pane).queryByRole('button', { name: 'BETA' })).toBeNull()
    await act(async () => { fireEvent.click(within(pane).getByRole('button', { name: '返回顾问菜单' })) })
    const root = screen.getByRole('dialog', { name: '顾问' })
    await act(async () => { fireEvent.click(within(root).getByRole('button', { name: '按需询问 · 顾问模式' })) })
    expect(within(screen.getByRole('dialog', { name: '顾问' })).queryByRole('button', { name: 'BETA' })).toBeNull()
  })

  it('lets a pinned badge tooltip claim Escape and keeps the card open for clicks inside its bubble', async () => {
    await mount({ session: session(), settings: ON_DEFAULT })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    const badge = within(card).getByRole('button', { name: 'BETA' })
    // The host Tooltip pins its bubble in document.body and claims Escape in a
    // document capture listener; the popover must only see an unclaimed Escape.
    const bubble = document.createElement('span')
    bubble.id = 'ntr-beta-tooltip-test'
    bubble.setAttribute('role', 'tooltip')
    bubble.textContent = '该功能处于测试阶段，无法保证稳定性'
    document.body.appendChild(bubble)
    badge.setAttribute('aria-describedby', bubble.id)
    const claimEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
    }
    document.addEventListener('keydown', claimEscape, true)
    try {
      await act(async () => { fireEvent.keyDown(bubble, { key: 'Escape' }) })
      expect(screen.getByRole('dialog', { name: '顾问' })).toBeTruthy()
      await act(async () => { fireEvent.pointerDown(bubble) })
      expect(screen.getByRole('dialog', { name: '顾问' })).toBeTruthy()
      await act(async () => { fireEvent.pointerDown(document.body) })
      expect(screen.queryByRole('dialog')).toBeNull()
    } finally {
      document.removeEventListener('keydown', claimEscape, true)
      bubble.remove()
    }
  })
})
