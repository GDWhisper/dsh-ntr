// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { AcpComposerAgentTag } from '../src/client/session-controls.tsx'
import { agentTagChip, agentTagIcon } from '../src/client/agent-tag-chip.ts'

afterEach(cleanup)

const DATA_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

interface StubAgent { id: string; title: string; icon?: string }

const acp = { label: (zh: string) => zh } as never
const useSession = ((select: (snapshot: { running: boolean }) => unknown) => select({ running: false })) as never

function snapshotFor(agent: StubAgent) {
  return {
    agents: [{ ...agent, command: 'agent', args: [], state: 'ready', liveSessions: [] }],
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

function stubStore(agent: StubAgent) {
  const snapshot = snapshotFor(agent)
  return {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadChatSessions: () => Promise.resolve(),
    loadAgentCatalog: () => Promise.resolve(),
    loadAgentUsage: () => Promise.resolve(),
    label: (zh: string) => zh,
    canForkChat: () => true,
    forkStateOf: () => ({ kind: 'ready' as const }),
  } as never
}

describe('agentTagIcon', () => {
  it('uses a valid configured icon first, then a recognised brand mark, else no icon', () => {
    expect(agentTagIcon({ agentId: 'my-agent', title: 'My Agent', icon: 'https://example.com/a.png' }))
      .toEqual({ kind: 'image', src: 'https://example.com/a.png' })
    expect(agentTagIcon({ agentId: 'my-agent', title: 'My Agent', icon: DATA_ICON }))
      .toEqual({ kind: 'image', src: DATA_ICON })
    expect(agentTagIcon({ agentId: 'pi', title: 'Pi' })).toEqual({ kind: 'brand', agentId: 'pi', title: 'Pi' })
    expect(agentTagIcon({ agentId: 'pi', title: 'Pi', icon: DATA_ICON })).toEqual({ kind: 'image', src: DATA_ICON })
    // The custom roster entry has no family mark and no configured icon: the
    // legacy text-only nameplate is the only identity left.
    expect(agentTagIcon({ agentId: 'my-agent', title: 'My Agent' })).toBeUndefined()
    expect(agentTagIcon({ agentId: 'my-agent', title: 'My Agent', icon: 'javascript:alert(1)' })).toBeUndefined()
  })

  it('recognises the same brand families as the avatar, so a brand-like custom entry is not iconless', () => {
    expect(agentTagIcon({ agentId: 'my-claude', title: 'Work' })).toEqual({ kind: 'brand', agentId: 'my-claude', title: 'Work' })
    expect(agentTagIcon({ agentId: 'pi', title: 'Pi', icon: 'javascript:alert(1)' }))
      .toEqual({ kind: 'brand', agentId: 'pi', title: 'Pi' })
  })

  it('drops NTR · only when an icon is present', () => {
    expect(agentTagChip('Pi', acp, false, { kind: 'brand', agentId: 'pi', title: 'Pi' }).label).toBe('Pi')
    expect(agentTagChip('My Agent', acp, false, { kind: 'image', src: DATA_ICON }).label).toBe('My Agent')
    expect(agentTagChip('My Agent', acp, false, undefined).label).toBe('NTR · My Agent')
  })
})

describe('the locked composer tag icon', () => {
  it('leads a preset nameplate with its brand mark and drops the NTR prefix', () => {
    const { container } = render(<AcpComposerAgentTag acp={stubStore({ id: 'pi', title: 'Pi' })} sessionId="s1" useSession={useSession} />)
    const tag = container.querySelector('.ntr-acp-tag') as HTMLElement
    expect(tag.querySelector('[data-agent-icon="pi"]')).not.toBeNull()
    expect(tag.querySelector('.ntr-acp-chip-label')?.textContent).toBe('Pi')
    expect(tag.textContent).not.toContain('NTR ·')
  })

  it('keeps the legacy NTR · name for a custom agent with no icon', () => {
    const { container } = render(<AcpComposerAgentTag acp={stubStore({ id: 'my-agent', title: 'My Agent' })} sessionId="s1" useSession={useSession} />)
    const tag = container.querySelector('.ntr-acp-tag') as HTMLElement
    expect(tag.querySelector('.ntr-acp-tag-icon')).toBeNull()
    expect(tag.querySelector('.ntr-acp-chip-label')?.textContent).toBe('NTR · My Agent')
  })

  it('shows a configured icon image before the agent name', () => {
    const { container } = render(<AcpComposerAgentTag acp={stubStore({ id: 'my-agent', title: 'My Agent', icon: DATA_ICON })} sessionId="s1" useSession={useSession} />)
    const tag = container.querySelector('.ntr-acp-tag') as HTMLElement
    const img = tag.querySelector('.ntr-acp-tag-icon img') as HTMLImageElement
    expect(img.getAttribute('src')).toBe(DATA_ICON)
    expect(tag.querySelector('.ntr-acp-chip-label')?.textContent).toBe('My Agent')
    expect(tag.textContent).not.toContain('NTR ·')
  })

  it('falls back to the brand mark when a preset icon fails, and to NTR · name for a custom agent', () => {
    const preset = render(<AcpComposerAgentTag acp={stubStore({ id: 'pi', title: 'Pi', icon: 'https://example.com/broken.png' })} sessionId="s1" useSession={useSession} />)
    fireEvent.error(preset.container.querySelector('.ntr-acp-tag-icon img') as HTMLElement)
    const presetTag = preset.container.querySelector('.ntr-acp-tag') as HTMLElement
    expect(presetTag.querySelector('[data-agent-icon="pi"]')).not.toBeNull()
    expect(presetTag.querySelector('.ntr-acp-chip-label')?.textContent).toBe('Pi')
    preset.unmount()

    const custom = render(<AcpComposerAgentTag acp={stubStore({ id: 'my-agent', title: 'My Agent', icon: 'https://example.com/broken.png' })} sessionId="s1" useSession={useSession} />)
    fireEvent.error(custom.container.querySelector('.ntr-acp-tag-icon img') as HTMLElement)
    const customTag = custom.container.querySelector('.ntr-acp-tag') as HTMLElement
    expect(customTag.querySelector('.ntr-acp-tag-icon')).toBeNull()
    expect(customTag.querySelector('.ntr-acp-chip-label')?.textContent).toBe('NTR · My Agent')
  })
})
