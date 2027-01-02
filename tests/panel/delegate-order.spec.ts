// @vitest-environment jsdom
// Drag + keyboard ordering for the delegation cards: the rendered order follows
// `delegate.agentOrder`, each change writes the full visible id list through the
// same optimistic `ui/delegate-set` path as every other delegation control, and
// the configured baseline keeps its override fact + reset.
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DELEGATE_BASE, byRole, category, click, defaultAgentSelect, mountDefaults, optionValues, writes } from './harness.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function cardIds(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-delegate-card]'))
    .map(card => card.getAttribute('data-delegate-card') ?? '')
}

function cardOf(agentId: string): HTMLElement {
  const card = document.querySelector<HTMLElement>(`[data-delegate-card="${agentId}"]`)
  if (card === null) throw new Error(`no card for ${agentId}`)
  return card
}

/** jsdom has no layout: give the two cards stacked rectangles for midpoint math. */
function stubCardGeometry(): void {
  for (const [index, card] of Array.from(document.querySelectorAll<HTMLElement>('[data-delegate-card]')).entries()) {
    const top = index * 100
    vi.spyOn(card, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: top, top, left: 0, right: 320, bottom: top + 80, width: 320, height: 80, toJSON: () => ({}),
    } as DOMRect)
  }
}

describe('SubagentDefaults — card order', () => {
  it('renders cards and the default-agent options in the persisted order', async () => {
    await mountDefaults({ ...DELEGATE_BASE, agentOrder: ['pi', 'codebuddy'], globalDefaultAgent: 'pi' })
    await category('子智能体')
    expect(cardIds()).toEqual(['pi', 'codebuddy'])
    expect(optionValues(defaultAgentSelect())).toEqual(['', 'pi', 'codebuddy'])
  })

  it('moves with ArrowUp / ArrowDown, writes agentOrder, keeps focus and announces the position', async () => {
    const { calls } = await mountDefaults({ ...DELEGATE_BASE })
    await category('子智能体')
    const grip = byRole<HTMLButtonElement>('button', '拖动排序 · pi')
    grip.focus()
    fireEvent.keyDown(grip, { key: 'ArrowUp' })
    await waitFor(() => expect(writes(calls, 'ui/delegate-set')).toEqual([{ agentOrder: ['pi', 'codebuddy'] }]))
    await waitFor(() => expect(cardIds()).toEqual(['pi', 'codebuddy']))
    expect(document.activeElement).toBe(grip)
    expect(screen.getByText('已将「pi」移到第 1 位，共 2 个')).toBeDefined()
    // Boundary: the first card cannot move further up — no extra write.
    fireEvent.keyDown(grip, { key: 'ArrowUp' })
    expect(writes(calls, 'ui/delegate-set')).toHaveLength(1)
    // ArrowDown moves it back and focus follows the same card's grip.
    fireEvent.keyDown(document.activeElement ?? grip, { key: 'ArrowDown' })
    await waitFor(() => expect(writes(calls, 'ui/delegate-set')).toEqual([
      { agentOrder: ['pi', 'codebuddy'] },
      { agentOrder: ['codebuddy', 'pi'] },
    ]))
    await waitFor(() => expect(cardIds()).toEqual(['codebuddy', 'pi']))
    expect(document.activeElement).toBe(byRole<HTMLButtonElement>('button', '拖动排序 · pi'))
    expect(screen.getByText('已将「pi」移到第 2 位，共 2 个')).toBeDefined()
  })

  it('pointer-drags with a drop line, commits on release and clears drag state', async () => {
    const { calls } = await mountDefaults({ ...DELEGATE_BASE })
    await category('子智能体')
    stubCardGeometry()
    const grip = byRole<HTMLButtonElement>('button', '拖动排序 · pi')
    fireEvent.pointerDown(grip, { button: 0, pointerId: 7, pointerType: 'mouse', clientY: 110 })
    expect(cardOf('pi').className).toContain('is-dragging')
    fireEvent.pointerMove(document, { pointerId: 7, clientY: 30 })
    await waitFor(() => expect(cardOf('codebuddy').className).toContain('is-drop-before'))
    expect(cardOf('pi').className).not.toContain('is-drop-after')
    fireEvent.pointerUp(document, { pointerId: 7, clientY: 30 })
    await waitFor(() => expect(writes(calls, 'ui/delegate-set')).toEqual([{ agentOrder: ['pi', 'codebuddy'] }]))
    await waitFor(() => expect(cardIds()).toEqual(['pi', 'codebuddy']))
    expect(cardOf('pi').className).not.toContain('is-dragging')
    expect(screen.getByText('已将「pi」移到第 1 位，共 2 个')).toBeDefined()
  })

  it('does not write when a drag is dropped back in its own slot', async () => {
    const { calls } = await mountDefaults({ ...DELEGATE_BASE })
    await category('子智能体')
    stubCardGeometry()
    const grip = byRole<HTMLButtonElement>('button', '拖动排序 · pi')
    fireEvent.pointerDown(grip, { button: 0, pointerId: 8, clientY: 110 })
    fireEvent.pointerMove(document, { pointerId: 8, clientY: 160 })
    await waitFor(() => expect(cardOf('pi').className).not.toContain('is-drop-before'))
    fireEvent.pointerUp(document, { pointerId: 8, clientY: 160 })
    await waitFor(() => expect(cardOf('pi').className).not.toContain('is-dragging'))
    expect(writes(calls, 'ui/delegate-set')).toEqual([])
  })

  it('cancels an in-flight drag on Escape without writing', async () => {
    const { calls } = await mountDefaults({ ...DELEGATE_BASE })
    await category('子智能体')
    stubCardGeometry()
    const grip = byRole<HTMLButtonElement>('button', '拖动排序 · pi')
    fireEvent.pointerDown(grip, { button: 0, pointerId: 9, clientY: 110 })
    fireEvent.pointerMove(document, { pointerId: 9, clientY: 30 })
    await waitFor(() => expect(cardOf('codebuddy').className).toContain('is-drop-before'))
    const notCancelled = fireEvent.keyDown(document, { key: 'Escape' })
    expect(notCancelled).toBe(false)
    await waitFor(() => expect(cardOf('pi').className).not.toContain('is-dragging'))
    expect(cardOf('codebuddy').className).not.toContain('is-drop-before')
    expect(writes(calls, 'ui/delegate-set')).toEqual([])
    expect(screen.getByText('已取消排序')).toBeDefined()
  })

  it('shows the config-file order fact only on a real override and resets to it', async () => {
    const { calls } = await mountDefaults({
      ...DELEGATE_BASE,
      agentOrder: ['pi', 'codebuddy'],
      configured: { agentOrder: ['codebuddy', 'pi'] },
    })
    await category('子智能体')
    expect(cardIds()).toEqual(['pi', 'codebuddy'])
    expect(screen.getByText(/配置文件要求顺序：CodeBuddy → pi/)).toBeDefined()
    await click(byRole('button', '恢复配置文件的值'))
    await waitFor(() => expect(writes(calls, 'ui/delegate-set')).toEqual([{ reset: ['agentOrder'] }]))
    await waitFor(() => expect(cardIds()).toEqual(['codebuddy', 'pi']))
  })

  it('shows no order override fact when the effective order equals the config', async () => {
    await mountDefaults({ ...DELEGATE_BASE, agentOrder: ['pi', 'codebuddy'], configured: { agentOrder: ['pi', 'codebuddy'] } })
    await category('子智能体')
    expect(screen.queryByText(/配置文件要求顺序/)).toBeNull()
    expect(screen.queryByRole('button', { name: '恢复配置文件的值' })).toBeNull()
  })

  it('ignores an empty or stale config order when deciding whether to show the override fact', async () => {
    await mountDefaults({ ...DELEGATE_BASE, agentOrder: ['pi', 'codebuddy'], configured: { agentOrder: [] } })
    await category('子智能体')
    expect(screen.queryByText(/配置文件要求顺序/)).toBeNull()
    expect(screen.queryByRole('button', { name: '恢复配置文件的值' })).toBeNull()
    cleanup()

    await mountDefaults({
      ...DELEGATE_BASE,
      agentOrder: ['pi', 'ghost'],
      configured: { agentOrder: ['pi', 'ghost'] },
    })
    await category('子智能体')
    expect(cardIds()).toEqual(['pi', 'codebuddy'])
    expect(screen.queryByText(/配置文件要求顺序/)).toBeNull()
    expect(screen.queryByRole('button', { name: '恢复配置文件的值' })).toBeNull()
  })

  it('derives the configured order against the live roster, not the overridden card order', async () => {
    const { calls } = await mountDefaults({
      ...DELEGATE_BASE,
      agentOrder: ['alpha', 'gamma', 'beta'],
      configured: { agentOrder: ['alpha'] },
    }, {
      agents: [
        { id: 'alpha', title: 'Alpha', command: 'node', args: [] },
        { id: 'beta', title: 'Beta', command: 'node', args: [] },
        { id: 'gamma', title: 'Gamma', command: 'node', args: [] },
      ],
    })
    await category('子智能体')
    expect(cardIds()).toEqual(['alpha', 'gamma', 'beta'])
    // The config asks for alpha first, with the unlisted agents in registry
    // order: Alpha → Beta → Gamma (not Alpha → Gamma → Beta).
    expect(screen.getByText(/配置文件要求顺序：Alpha → Beta → Gamma/)).toBeDefined()
    await click(byRole('button', '恢复配置文件的值'))
    await waitFor(() => expect(writes(calls, 'ui/delegate-set')).toEqual([{ reset: ['agentOrder'] }]))
    await waitFor(() => expect(cardIds()).toEqual(['alpha', 'beta', 'gamma']))
  })

  it('drops a dragged card at the end of three cards, refreshing the drop from the release point', async () => {
    const { calls } = await mountDefaults({ ...DELEGATE_BASE }, {
      agents: [
        { id: 'alpha', title: 'Alpha', command: 'node', args: [] },
        { id: 'beta', title: 'Beta', command: 'node', args: [] },
        { id: 'gamma', title: 'Gamma', command: 'node', args: [] },
      ],
    })
    await category('子智能体')
    stubCardGeometry()
    const grip = byRole<HTMLButtonElement>('button', '拖动排序 · Alpha')
    fireEvent.pointerDown(grip, { button: 0, pointerId: 10, clientY: 10 })
    // No pointermove: the release point must refresh the drop target itself.
    fireEvent.pointerUp(document, { pointerId: 10, clientY: 260 })
    await waitFor(() => expect(writes(calls, 'ui/delegate-set')).toEqual([{ agentOrder: ['beta', 'gamma', 'alpha'] }]))
    await waitFor(() => expect(cardIds()).toEqual(['beta', 'gamma', 'alpha']))
    expect(cardOf('alpha').className).not.toContain('is-dragging')
    expect(cardOf('alpha').className).not.toContain('is-drop-after')
    expect(screen.getByText('已将「Alpha」移到第 3 位，共 3 个')).toBeDefined()
  })

  it('cancels the drag on window blur and pointercancel without writing', async () => {
    const { calls } = await mountDefaults({ ...DELEGATE_BASE })
    await category('子智能体')
    stubCardGeometry()
    const grip = byRole<HTMLButtonElement>('button', '拖动排序 · pi')
    fireEvent.pointerDown(grip, { button: 0, pointerId: 11, clientY: 110 })
    fireEvent.pointerMove(document, { pointerId: 11, clientY: 30 })
    await waitFor(() => expect(cardOf('codebuddy').className).toContain('is-drop-before'))
    fireEvent(window, new Event('blur'))
    await waitFor(() => expect(cardOf('pi').className).not.toContain('is-dragging'))
    expect(cardOf('codebuddy').className).not.toContain('is-drop-before')

    // A second session then dies via pointercancel.
    fireEvent.pointerDown(grip, { button: 0, pointerId: 12, clientY: 110 })
    fireEvent.pointerMove(document, { pointerId: 12, clientY: 30 })
    await waitFor(() => expect(cardOf('codebuddy').className).toContain('is-drop-before'))
    const cancel = new MouseEvent('pointercancel', { bubbles: true })
    Object.defineProperty(cancel, 'pointerId', { value: 12 })
    fireEvent(document, cancel)
    await waitFor(() => expect(cardOf('pi').className).not.toContain('is-dragging'))
    expect(cardOf('codebuddy').className).not.toContain('is-drop-before')
    expect(writes(calls, 'ui/delegate-set')).toEqual([])
    expect(screen.getByText('已取消排序')).toBeDefined()
  })

  it('cancels when pointer capture is lost and does not steal focus from another control', async () => {
    const { calls } = await mountDefaults({ ...DELEGATE_BASE })
    await category('子智能体')
    stubCardGeometry()
    const grip = byRole<HTMLButtonElement>('button', '拖动排序 · pi')
    fireEvent.pointerDown(grip, { button: 0, pointerId: 13, clientY: 110 })
    fireEvent.pointerMove(document, { pointerId: 13, clientY: 30 })
    await waitFor(() => expect(cardOf('codebuddy').className).toContain('is-drop-before'))
    const lost = new MouseEvent('lostpointercapture')
    Object.defineProperty(lost, 'pointerId', { value: 13 })
    grip.dispatchEvent(lost)
    await waitFor(() => expect(cardOf('pi').className).not.toContain('is-dragging'))
    expect(writes(calls, 'ui/delegate-set')).toEqual([])

    const other = document.createElement('button')
    document.body.append(other)
    other.focus()
    fireEvent.pointerDown(grip, { button: 0, pointerId: 14, clientY: 110 })
    fireEvent.pointerUp(document, { pointerId: 14, clientY: 30 })
    await waitFor(() => expect(writes(calls, 'ui/delegate-set')).toEqual([{ agentOrder: ['pi', 'codebuddy'] }]))
    await waitFor(() => expect(cardIds()).toEqual(['pi', 'codebuddy']))
    expect(document.activeElement).toBe(other)
    other.remove()
  })
})
