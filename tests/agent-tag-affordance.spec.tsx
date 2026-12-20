// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import {
  TAG_AFFORDANCE_STYLE, TAG_BUZZ_MS, TAG_SWING_MS, useTagAffordance,
} from '../src/client/agent-tag-affordance.ts'
import type { TagAffordance } from '../src/client/agent-tag-affordance.ts'
import { AcpComposerAgentTag } from '../src/client/session-controls.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

interface StubAgent { id: string; title: string; command: string; args: string[] }

const AGY: StubAgent = { id: 'agy', title: 'agy', command: 'agy', args: ['acp'] }
const OTHER: StubAgent = { id: 'oc', title: 'opencode', command: 'opencode', args: ['acp'] }

function snapshotFor(agent: StubAgent) {
  return {
    agents: [{ ...agent, ready: true, defaultCwd: '/', cwd: '/' }],
    agentsLoaded: true,
    defaultAgent: agent.id,
    chatSessionsFor: 's1',
    chatSessions: [{ sessionId: 'acp-1', agentId: agent.id, agentTitle: agent.title, dshSessionId: 's1' }],
    chatChoice: {},
    chatBoundAgent: {},
    chatLockedAgent: { s1: agent.id },
    agentLockReveal: {},
    acpMode: { s1: true },
    seatCatalogs: {},
    detectedAgents: [],
    sessions: [],
    subagents: {},
    permissions: [],
    elicitations: [],
    notices: [],
    tagHalo: { mode: 'breath', speed: 'normal' },
    agentUsage: {},
    loadingAgentUsage: {},
  }
}

const storeFace = (getSnapshot: () => unknown, subscribe: (cb: () => void) => () => void) => ({
  subscribe,
  getSnapshot,
  loadChatSessions: () => Promise.resolve(),
  loadAgentCatalog: () => Promise.resolve(),
  loadAgentUsage: () => Promise.resolve(),
  label: (zh: string) => zh,
  canForkChat: () => true,
  forkStateOf: () => ({ kind: 'ready' as const }),
}) as never

function stubStore(agent: StubAgent) {
  const snapshot = snapshotFor(agent)
  return storeFace(() => snapshot, () => () => {})
}

/** A store whose locked agent can change, so the tag re-renders against a new binding. */
function switchableStore() {
  const listeners = new Set<() => void>()
  let snapshot = snapshotFor(AGY)
  return {
    store: storeFace(
      () => snapshot,
      cb => {
        listeners.add(cb)
        return () => { listeners.delete(cb) }
      },
    ),
    switchTo(agent: StubAgent) {
      snapshot = snapshotFor(agent)
      for (const listener of [...listeners]) listener()
    },
  }
}

const useSession = ((select: (snapshot: { running: boolean }) => unknown) => select({ running: false })) as never

let latest: TagAffordance | undefined

function Harness({ clickable }: { clickable: boolean }) {
  const affordance = useTagAffordance(clickable)
  latest = affordance
  return (
    <span
      data-testid="tag"
      ref={affordance.ref}
      onPointerEnter={affordance.onPointerEnter}
      onPointerDown={affordance.onPointerDown}
    />
  )
}

const MOTION_DECLARATION = /\b(scale|translate|rotate|transform|animation|transition|filter|outline)\s*:/

/** Every rule that declares motion, with its selector. Media blocks are unwrapped and keyframes skipped. */
function motionRules(css: string): { selector: string; body: string }[] {
  const cleaned = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@media[^{]*\{/g, '')
  const rules: { selector: string; body: string }[] = []
  for (const chunk of cleaned.split('}')) {
    const brace = chunk.indexOf('{')
    if (brace === -1) continue
    const selector = chunk.slice(0, brace).trim()
    const body = chunk.slice(brace + 1)
    if (selector.startsWith('@')) continue
    if (/^(from|to|\d+%)$/.test(selector)) continue
    if (!MOTION_DECLARATION.test(body)) continue
    rules.push({ selector, body })
  }
  return rules
}

/** The `STYLE` template of `acp-style.ts`, with the injected sibling stylesheets stubbed out. */
function acpUiStyle(): string {
  const source = readFileSync(resolve(process.cwd(), 'src/client/acp-style.ts'), 'utf8')
  const open = source.indexOf('`', source.indexOf('const STYLE = '))
  const close = source.indexOf('`', open + 1)
  return source.slice(open + 1, close).replace(/\$\{[A-Z_]+\}/g, '/* injected */')
}

describe('clickable composer tag affordance', () => {
  it('ships a balanced stylesheet whose durations match the exported constants', () => {
    expect((TAG_AFFORDANCE_STYLE.match(/\{/g) ?? []).length).toBe((TAG_AFFORDANCE_STYLE.match(/\}/g) ?? []).length)
    expect(TAG_AFFORDANCE_STYLE).toContain(`ntr-acp-tag-swing ${TAG_SWING_MS}ms`)
    expect(TAG_AFFORDANCE_STYLE).toContain(`ntr-acp-tag-buzz ${TAG_BUZZ_MS}ms`)
    // Movement only: the shared translucent hover wash must not come back here.
    expect(TAG_AFFORDANCE_STYLE).not.toContain('--dsw-alias-interactive-bg-active')
    expect(TAG_AFFORDANCE_STYLE).toContain('@media (prefers-reduced-motion: reduce)')
  })

  it('never puts motion on the hit area: every transform rule ends at the face', () => {
    const rules = motionRules(TAG_AFFORDANCE_STYLE)
    expect(rules.length).toBeGreaterThan(0)
    expect(rules.filter(rule => !rule.selector.includes('.ntr-acp-tag-face')).map(rule => rule.selector)).toEqual([])
  })

  it('pivots the swing and the hover scale on one unconditional origin', () => {
    // The swing's class is removed by its timer while the pointer is still
    // hovering: a `transform-origin` declared on `.is-swing` alone would snap
    // back to the centre under a live `scale: 1.05` and shift the whole plate.
    const origins = TAG_AFFORDANCE_STYLE
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('}')
      .filter(chunk => /transform-origin\s*:/.test(chunk))
      .map(chunk => chunk.slice(0, chunk.indexOf('{')).trim())
    expect(origins.length).toBe(1)
    expect(origins[0]).not.toContain('.is-swing')
    expect(origins[0]).toContain('.ntr-acp-tag-face')
  })

  it('keeps the tag span and its chip free of motion in the shared stylesheet too', () => {
    // The tag span's static `translateY(-50%)` (half above the card edge) is the
    // only motion-ish declaration the hit area may carry.
    const offenders: string[] = []
    for (const rule of motionRules(acpUiStyle())) {
      if (!rule.selector.includes('.ntr-acp-tag') || rule.selector.includes('.ntr-acp-tag-face')) continue
      const bad = rule.body
        .split(';')
        .map(declaration => declaration.trim())
        .filter(declaration => MOTION_DECLARATION.test(declaration))
        .filter(declaration => !/^transform:\s*translateY\(-50%\)$/.test(declaration))
      if (bad.length > 0) offenders.push(`${rule.selector} { ${bad.join('; ')} }`)
    }
    expect(offenders).toEqual([])
  })

  it('keeps the tag chip inert, painted only by the plate, and mounts the affordance stylesheet', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/client/acp-style.ts'), 'utf8')
    // The chip paints nothing and owns the plate's stacking context. Both the
    // plain and the static hover must lose the shared wash: the shared static
    // rule is an equal-specificity tie that only a tag-scoped copy can win.
    expect(source).toContain('.ntr-acp-tag > .ntr-acp-chip:hover, .ntr-acp-tag > .ntr-acp-chip.is-static:hover { background: none; }')
    expect(source).toContain('isolation: isolate')
    // The plate is a pointer-transparent motion layer; its face does the painting.
    expect(source).toMatch(/\.ntr-acp-tag-plate \{[^}]*pointer-events: none/)
    expect(source).toMatch(/\.ntr-acp-tag-plate::before \{[^}]*background:/)
    // Halo and forming animation moved onto the face carrier with the plate.
    expect(source).toContain('.ntr-acp-tag.is-alive > .ntr-acp-chip > .ntr-acp-tag-face > .ntr-acp-tag-plate::before')
    expect(source).toContain('.ntr-acp-tag.is-forming > .ntr-acp-chip > .ntr-acp-tag-face')
    expect(source).toContain('${TAG_AFFORDANCE_STYLE}')
  })

  it('swings on enter and buzzes on press, then clears each class on its own timer', () => {
    vi.useFakeTimers()
    const { getByTestId } = render(<Harness clickable />)
    const tag = getByTestId('tag')
    act(() => { latest?.onPointerEnter() })
    expect(tag.classList.contains('is-swing')).toBe(true)
    act(() => { vi.advanceTimersByTime(TAG_SWING_MS + 1) })
    expect(tag.classList.contains('is-swing')).toBe(false)
    act(() => { latest?.onPointerDown() })
    expect(tag.classList.contains('is-buzz')).toBe(true)
    act(() => { vi.advanceTimersByTime(TAG_BUZZ_MS + 1) })
    expect(tag.classList.contains('is-buzz')).toBe(false)
  })

  it('restarts a re-triggered animation instead of ignoring it', () => {
    vi.useFakeTimers()
    const { getByTestId } = render(<Harness clickable />)
    const tag = getByTestId('tag')
    act(() => { latest?.onPointerEnter() })
    act(() => { vi.advanceTimersByTime(TAG_SWING_MS - 1) })
    act(() => { latest?.onPointerEnter() })
    act(() => { vi.advanceTimersByTime(TAG_SWING_MS - 1) })
    // The first run's timer must not have removed the class the re-trigger owns.
    expect(tag.classList.contains('is-swing')).toBe(true)
    act(() => { vi.advanceTimersByTime(2) })
    expect(tag.classList.contains('is-swing')).toBe(false)
  })

  it('lets a press supersede a running swing', () => {
    vi.useFakeTimers()
    const { getByTestId } = render(<Harness clickable />)
    const tag = getByTestId('tag')
    act(() => { latest?.onPointerEnter() })
    act(() => { latest?.onPointerDown() })
    expect(tag.classList.contains('is-swing')).toBe(false)
    expect(tag.classList.contains('is-buzz')).toBe(true)
    // The swing's superseded timer must not come back and cut the buzz short.
    act(() => { vi.advanceTimersByTime(TAG_SWING_MS) })
    expect(tag.classList.contains('is-swing')).toBe(false)
    expect(tag.classList.contains('is-buzz')).toBe(false)
  })

  it('adds nothing for a static tag', () => {
    vi.useFakeTimers()
    const { getByTestId } = render(<Harness clickable={false} />)
    const tag = getByTestId('tag')
    act(() => { latest?.onPointerEnter() })
    act(() => { latest?.onPointerDown() })
    expect(tag.className).toBe('')
  })

  it('asks the device for a haptic pulse on a clickable press only', () => {
    const vibrate = vi.fn()
    Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true, writable: true })
    try {
      const clickable = render(<Harness clickable />)
      act(() => { latest?.onPointerDown() })
      expect(vibrate).toHaveBeenCalledWith(12)
      clickable.unmount()

      render(<Harness clickable={false} />)
      act(() => { latest?.onPointerDown() })
      expect(vibrate).toHaveBeenCalledTimes(1)
    } finally {
      Reflect.deleteProperty(navigator, 'vibrate')
    }
  })

  it('wears the affordance on an agy tag only, and rings it while the usage card is open', () => {
    const { container } = render(<AcpComposerAgentTag acp={stubStore(AGY)} sessionId="s1" useSession={useSession} />)
    const tag = container.querySelector('.ntr-acp-tag')
    expect(tag?.classList.contains('is-clickable')).toBe(true)
    expect(tag?.classList.contains('is-open')).toBe(false)
    // The moving plate lives inside the chip, which stays the click target.
    const chip = container.querySelector('.ntr-acp-chip') as HTMLElement
    expect(chip.tagName).toBe('BUTTON')
    expect(chip.querySelector('.ntr-acp-tag-plate')).not.toBeNull()
    // Plate and label share one motion carrier: a plate that moved on its own
    // would leave the name behind.
    const face = chip.querySelector('.ntr-acp-tag-face') as HTMLElement
    expect(face.querySelector(':scope > .ntr-acp-tag-plate')).not.toBeNull()
    expect(face.querySelector(':scope > .ntr-acp-chip-label')?.textContent).toBe('agy')
    expect(face.querySelector(':scope > .ntr-acp-tag-icon [data-agent-icon="antigravity"]')).not.toBeNull()

    fireEvent.pointerOver(tag as HTMLElement)
    expect(tag?.classList.contains('is-swing')).toBe(true)
    fireEvent.pointerDown(tag as HTMLElement)
    expect(tag?.classList.contains('is-buzz')).toBe(true)

    fireEvent.click(chip)
    expect(container.querySelector('.ntr-acp-tag')?.classList.contains('is-open')).toBe(true)
    expect(document.body.querySelector('.ntr-acp-usage-card')).not.toBeNull()
  })

  it('drops the open ring and the card when the locked agent changes', () => {
    const { store, switchTo } = switchableStore()
    const { container } = render(<AcpComposerAgentTag acp={store} sessionId="s1" useSession={useSession} />)
    fireEvent.click(container.querySelector('.ntr-acp-chip') as HTMLElement)
    expect(container.querySelector('.ntr-acp-tag')?.classList.contains('is-open')).toBe(true)
    expect(document.body.querySelector('.ntr-acp-usage-card')).not.toBeNull()

    act(() => { switchTo(OTHER) })
    const tag = container.querySelector('.ntr-acp-tag')
    expect(tag?.classList.contains('is-open')).toBe(false)
    expect(tag?.classList.contains('is-clickable')).toBe(false)
    expect(document.body.querySelector('.ntr-acp-usage-card')).toBeNull()
  })

  it('re-reads the quota when switching between two agy conversations', () => {
    // The host reuses ONE component instance across a conversation switch (see
    // the same `rerender` shape in agent-lock-send.spec.tsx), so `warmUsage` can
    // stay 'agy' while the conversation under the tag changed: two agy
    // conversations resolve to the same agent id. A switch must still re-check
    // the freshness window, which it can only do if `sessionId` is a dependency.
    const loadAgentUsage = vi.fn(() => Promise.resolve())
    const listeners = new Set<() => void>()
    // A stable object per conversation: the store's snapshot identity must not
    // change between renders, or useSyncExternalStore re-renders forever. Both
    // rows are kept in BOTH snapshots, like the real store accumulates them —
    // otherwise a stale in-between render could drop `warmUsage` to undefined
    // and let the buggy version pass on the identity bounce alone.
    const rows = { chatLockedAgent: { s1: 'agy', s2: 'agy' }, acpMode: { s1: true, s2: true } }
    const snapshots = {
      s1: { ...snapshotFor(AGY), chatSessionsFor: 's1', ...rows },
      s2: { ...snapshotFor(AGY), chatSessionsFor: 's2', ...rows },
    }
    let current = snapshots.s1
    const store = {
      ...storeFace(() => current, cb => { listeners.add(cb); return () => { listeners.delete(cb) } }),
      loadAgentUsage,
    } as never
    const switchTo = (sessionId: 's1' | 's2'): void => {
      current = snapshots[sessionId]
      for (const listener of [...listeners]) listener()
    }

    const { rerender } = render(<AcpComposerAgentTag acp={store} sessionId="s1" useSession={useSession} />)
    expect(loadAgentUsage).toHaveBeenCalledTimes(1)
    expect(loadAgentUsage).toHaveBeenNthCalledWith(1, 'agy')

    // Same store, same instance, same agy agent — only the conversation changes.
    switchTo('s2')
    rerender(<AcpComposerAgentTag acp={store} sessionId="s2" useSession={useSession} />)
    expect(loadAgentUsage).toHaveBeenCalledTimes(2)
    expect(loadAgentUsage).toHaveBeenNthCalledWith(2, 'agy')

    // Switching back re-checks too: the window is per conversation, not a
    // one-shot warm of the agent.
    switchTo('s1')
    rerender(<AcpComposerAgentTag acp={store} sessionId="s1" useSession={useSession} />)
    expect(loadAgentUsage).toHaveBeenCalledTimes(3)
  })

  it('leaves a non-agy tag static', () => {
    const { container } = render(<AcpComposerAgentTag acp={stubStore(OTHER)} sessionId="s1" useSession={useSession} />)
    const tag = container.querySelector('.ntr-acp-tag') as HTMLElement
    expect(tag.classList.contains('is-clickable')).toBe(false)
    fireEvent.pointerOver(tag)
    fireEvent.pointerDown(tag)
    expect(tag.classList.contains('is-swing')).toBe(false)
    expect(tag.classList.contains('is-buzz')).toBe(false)
    const chip = container.querySelector('.ntr-acp-chip')
    expect(chip?.tagName).toBe('SPAN')
    expect(chip?.querySelector('.ntr-acp-tag-plate')).not.toBeNull()
  })
})
