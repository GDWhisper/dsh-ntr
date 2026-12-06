// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { AcpMenu, placeMenu } from '../src/client/acp-menu.tsx'
import { MOBILE_STYLE } from '../src/client/acp-mobile-style.ts'
import { AcpBranchAction } from '../src/client/branch-action.tsx'
import { AcpComposerMode } from '../src/client/composer-mode.tsx'
import { AcpComposerAgentTag, AcpSessionControls } from '../src/client/session-controls.tsx'
import { OwnSubagentCatalog, placeSubagentMenu } from '../src/client/subagent-panel.tsx'

afterEach(() => {
  cleanup()
  document.documentElement.removeAttribute('data-dsh-go-island')
  document.documentElement.removeAttribute('data-dsh-go-island-form')
})

describe('mobile & dsh-Go responsive layout adaptation', () => {
  it('places AcpMenu within visualViewport offsets (keyboard/zoom safe)', () => {
    const trigger = { left: 260, right: 350, top: 20, bottom: 52 }
    const menu = { width: 320, height: 220 }
    const viewport = { width: 375, height: 420, offsetLeft: 10, offsetTop: 24 }
    const placed = placeMenu(trigger, menu, viewport)
    expect(placed.x).toBe(30)
    expect(placed.y).toBe(60)
  })

  it('flips or clamps OwnSubagentCatalog dropdown upward when near bottom edge', () => {
    const flipped = placeSubagentMenu({ left: 20, top: 340, bottom: 370 }, { width: 390, height: 400 }, 160)
    expect(flipped.top).toBe(175)
    expect(flipped.width).toBe(336)

    const clamped = placeSubagentMenu({ left: 20, top: 40, bottom: 70 }, { width: 390, height: 200 }, 160)
    expect(clamped.top).toBe(24)
  })

  it('skips popup transform and preserves island chip taps inside dsh-go.chat panel islands', () => {
    document.documentElement.setAttribute('data-dsh-go-island', '')
    document.documentElement.setAttribute('data-dsh-go-island-form', 'panel')
    const anchor = document.createElement('button')
    anchor.className = 'ntr-acp-chip'
    anchor.getBoundingClientRect = () => ({ left: 20, right: 120, top: 10, bottom: 38, width: 100, height: 28, x: 20, y: 10, toJSON: () => ({}) })

    const onClose = vi.fn()
    const onPick = vi.fn()
    const model = {
      title: 'Models',
      sections: [{ id: 'm', items: [{ id: 'm1', label: 'Model 1' }] }],
    }

    const host = document.createElement('div')
    host.setAttribute('data-dsh-go-island', 'frame block')
    host.appendChild(anchor)
    document.body.appendChild(host)
    try {
      render(
        <AcpMenu model={model} anchor={anchor} onPick={onPick} onClose={onClose} />,
        { container: host.appendChild(document.createElement('div')) },
      )
      const menuEl = document.querySelector('.ntr-nselect-menu') as HTMLElement
      expect(menuEl.style.transform).toBe('')

      fireEvent(anchor, new Event('pointerdown', { bubbles: true }))
      expect(onClose).not.toHaveBeenCalled()

      fireEvent(document.body, new Event('pointerdown', { bubbles: true }))
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      host.remove()
    }
  })

  it('keeps stylesheet braces balanced, includes island & narrow rules, and avoids extra display:none !important', () => {
    expect((MOBILE_STYLE.match(/\{/g) ?? []).length).toBe((MOBILE_STYLE.match(/\}/g) ?? []).length)
    expect(MOBILE_STYLE).toContain('html[data-dsh-go-island][data-dsh-go-island-form="panel"] .ntr-acp-tag')
    expect(MOBILE_STYLE).toContain('html[data-dsh-go-island][data-dsh-go-island-form="panel"] .ntr-nselect-menu')
    expect(MOBILE_STYLE).toContain('@media (max-width: 640px)')
    expect(MOBILE_STYLE).toContain('.ntr-permission-tool')
    expect(MOBILE_STYLE).toContain('100dvh')
    expect(MOBILE_STYLE).not.toContain('display: none !important;')

    const stylesSource = readFileSync(resolve(process.cwd(), 'src/client/panel/styles.ts'), 'utf8')
    expect((stylesSource.match(/\{/g) ?? []).length).toBe((stylesSource.match(/\}/g) ?? []).length)
    expect(stylesSource).toContain('.dwa-menu-confirm { display: flex; align-items: center; flex-wrap: wrap;')
    expect(stylesSource).toContain('overflow-x: auto')
  })

  it('marks compact inline controls with data-dsh-adapt="off" so coarse-pointer 44px rules do not bloat them', () => {
    const snapshot = {
      agents: [{ id: 'cb', title: 'CodeBuddy', command: 'cb', ready: true, defaultCwd: '/', cwd: '/' }],
      agentsLoaded: true,
      defaultAgent: 'cb',
      chatSessionsFor: 's1',
      chatSessions: [{ sessionId: 'acp-1', agentId: 'cb', agentTitle: 'CodeBuddy', dshSessionId: 's1', modes: { currentModeId: 'code', availableModes: [{ id: 'code', name: 'Code' }] } }],
      chatChoice: {},
      chatBoundAgent: {},
      chatLockedAgent: { s1: 'cb' },
      agentLockReveal: {},
      acpMode: { s1: true, s2: true },
      seatCatalogs: {},
      detectedAgents: [],
      sessions: [],
      subagents: {},
      permissions: [],
      elicitations: [],
      notices: [],
      tagHalo: { mode: 'pulse', speed: 'normal' },
    }
    const stubStore = {
      subscribe: () => () => {},
      getSnapshot: () => snapshot,
      loadChatSessions: () => Promise.resolve(),
      loadAgentCatalog: () => Promise.resolve(),
      label: (zh: string) => zh,
      canForkChat: () => true,
      forkStateOf: () => ({ kind: 'ready' as const }),
    } as never

    const useSession = ((sel: (s: { running: boolean }) => unknown) => sel({ running: false })) as never

    const { container: c1 } = render(<AcpSessionControls acp={stubStore} sessionId="s2" useSession={useSession} />)
    expect(c1.querySelector('.ntr-nselect-trigger')?.getAttribute('data-dsh-adapt')).toBe('off')

    const { container: cTag } = render(<AcpComposerAgentTag acp={stubStore} sessionId="s1" useSession={useSession} />)
    expect(cTag.querySelector('.ntr-acp-tag')?.getAttribute('data-dsh-adapt')).toBe('off')

    const { container: c2 } = render(<AcpComposerMode acp={stubStore} sessionId="s1" useSession={useSession} />)
    expect(c2.querySelector('.ntr-nselect-trigger')?.getAttribute('data-dsh-adapt')).toBe('off')

    const { container: cBranch } = render(<AcpBranchAction acp={stubStore} sessionId="s1" useSession={useSession} host={() => null} />)
    expect(cBranch.querySelector('.ntr-branch-action')?.getAttribute('data-dsh-adapt')).toBe('off')

    const useSessionsSub = ((sel: (s: { projectionsBySession: Record<string, unknown> }) => unknown) =>
      sel({ projectionsBySession: { s1: { values: { subagentCatalog: [{ id: 'sub-1', createdAt: 1, label: 'worker', mode: 'external' }] } } } })) as never
    const { container: c3 } = render(
      <OwnSubagentCatalog acp={stubStore} host={() => null} sessionId="s1" useSessions={useSessionsSub} />,
    )
    expect(c3.querySelector('.ntr-acp-subagent-panel')?.getAttribute('data-dsh-adapt')).toBe('off')
  })
})
