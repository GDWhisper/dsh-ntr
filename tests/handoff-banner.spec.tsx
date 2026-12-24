// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { HandoffBanner, handoffBadgeLabel, handoffBannerVisible } from '../src/client/handoff-banner.tsx'
import { AcpStore } from '../src/client/store.ts'
import type { UiState } from '../src/client/store.ts'
import type { AcpConversationChoice, ForkHandoffReason } from '../src/protocol.ts'

afterEach(() => {
  cleanup()
})

const REASONS: ForkHandoffReason[] = ['history', 'unsupported', 'released', 'fallback']

function baseUi(overrides: Partial<UiState> = {}): Pick<UiState, 'acpMode' | 'chatSessions' | 'chatSessionsFor' | 'chatChoice' | 'chatLockedAgent'> {
  return {
    acpMode: { 'chat-1': true },
    chatSessions: [],
    chatSessionsFor: 'chat-1',
    chatChoice: { 'chat-1': { agentId: 'pi', pendingHandoff: { reason: 'history' } } },
    chatLockedAgent: {},
    ...overrides,
  }
}

function makeStore(options: {
  label?: (zh: string, en: string) => string
  chatList?: (dshSessionId: string) => {
    sessions: Array<{ sessionId: string; agentId: string }>
    acpMode: boolean
    choice?: AcpConversationChoice
  }
} = {}) {
  const store = new AcpStore(async (_channel, endpoint) => {
    if (endpoint === 'session/chat-list') {
      return { ok: true, value: options.chatList?.('chat-1') ?? { sessions: [], acpMode: true } }
    }
    return { ok: true, value: {} }
  }, options.label ?? ((zh, _en) => zh))
  const apply = (event: unknown): Promise<void> =>
    (store as unknown as { applyEvent(event: unknown): Promise<void> }).applyEvent(event)
  return { store, apply }
}

describe('handoffBannerVisible', () => {
  it('is visible for each pending handoff reason on an unlocked ACP conversation with no live session', () => {
    for (const reason of REASONS) {
      const ui = baseUi({ chatChoice: { 'chat-1': { agentId: 'pi', pendingHandoff: { reason } } } })
      expect(handoffBannerVisible(ui, 'chat-1')).toBe(true)
    }
  })

  it('is hidden for non-ACP sessions, wrong loaded session, missing handoff, agent lock, or live session rows', () => {
    expect(handoffBannerVisible(baseUi({ acpMode: { 'chat-1': false } }), 'chat-1')).toBe(false)
    expect(handoffBannerVisible(baseUi({ acpMode: {} }), 'chat-1')).toBe(false)
    expect(handoffBannerVisible(baseUi({ chatSessionsFor: 'chat-2' }), 'chat-1')).toBe(false)
    expect(handoffBannerVisible(baseUi({ chatChoice: { 'chat-1': { agentId: 'pi' } } }), 'chat-1')).toBe(false)
    expect(handoffBannerVisible(baseUi({ chatChoice: {} }), 'chat-1')).toBe(false)
    expect(handoffBannerVisible(baseUi({ chatLockedAgent: { 'chat-1': 'pi' } }), 'chat-1')).toBe(false)
    expect(handoffBannerVisible(baseUi({
      chatSessions: [{ sessionId: 'acp-1', agentId: 'pi' } as UiState['chatSessions'][number]],
    }), 'chat-1')).toBe(false)
  })
})

describe('handoffBadgeLabel', () => {
  it('maps all four reasons to zh and en badges', () => {
    expect(REASONS.map(reason => handoffBadgeLabel(reason, (zh, _en) => zh))).toEqual([
      '从历史回复分支',
      '非原生分叉',
      '源自休眠会话',
      '原生分叉降级',
    ])
    expect(REASONS.map(reason => handoffBadgeLabel(reason, (_zh, en) => en))).toEqual([
      'From earlier turn',
      'Portable handoff',
      'From parked session',
      'Fallback from native fork',
    ])
  })
})

describe('HandoffBanner', () => {
  it('renders title, reason badge, and body copy in zh for all four reasons', async () => {
    const expectedBadges: Record<ForkHandoffReason, string> = {
      history: '从历史回复分支',
      unsupported: '非原生分叉',
      released: '源自休眠会话',
      fallback: '原生分叉降级',
    }
    for (const reason of REASONS) {
      const { store } = makeStore({
        chatList: () => ({
          sessions: [],
          acpMode: true,
          choice: { agentId: 'pi', pendingHandoff: { reason } },
        }),
      })
      const { container, unmount } = render(createElement(HandoffBanner, { acp: store, sessionId: 'chat-1' }))
      const region = await waitFor(() => {
        const found = container.querySelector('.ntr-handoff-banner')
        expect(found).not.toBeNull()
        return found!
      })
      expect(region.getAttribute('role')).toBe('region')
      expect(region.getAttribute('aria-label')).toBe('分支会话 · 历史上下文交接')
      expect(container.querySelector('.ntr-handoff-banner-title')?.textContent).toBe('分支会话 · 历史上下文交接')
      expect(container.querySelector('.ntr-acp-badge')?.textContent).toBe(expectedBadges[reason])
      expect(container.querySelector('.ntr-handoff-banner-body')?.textContent).toBe(
        '发送首条消息时将自动注入截断后的历史对话作为上下文（不继承原会话缓存与隐藏状态），发送前可切换 Agent。',
      )
      unmount()
    }
  })

  it('renders English title, reason badges, and body copy in English locale', async () => {
    const expectedBadges: Record<ForkHandoffReason, string> = {
      history: 'From earlier turn',
      unsupported: 'Portable handoff',
      released: 'From parked session',
      fallback: 'Fallback from native fork',
    }
    for (const reason of REASONS) {
      const { store } = makeStore({
        label: (_zh, en) => en,
        chatList: () => ({
          sessions: [],
          acpMode: true,
          choice: { agentId: 'pi', pendingHandoff: { reason } },
        }),
      })
      const { container, unmount } = render(createElement(HandoffBanner, { acp: store, sessionId: 'chat-1' }))
      await waitFor(() => expect(container.querySelector('.ntr-handoff-banner')).not.toBeNull())
      expect(container.querySelector('.ntr-handoff-banner-title')?.textContent).toBe('Branched session · History handoff')
      expect(container.querySelector('.ntr-acp-badge')?.textContent).toBe(expectedBadges[reason])
      expect(container.querySelector('.ntr-handoff-banner-body')?.textContent).toBe(
        'Your first message will include truncated prior history as context in a fresh session (original cache and hidden state are not carried over). You can switch agents before sending.',
      )
      unmount()
    }
  })

  it('renders nothing when gates hide it even after choice loads', async () => {
    const { store } = makeStore({
      chatList: () => ({
        sessions: [],
        acpMode: true,
        choice: { agentId: 'pi' },
      }),
    })
    const { container } = render(createElement(HandoffBanner, { acp: store, sessionId: 'chat-1' }))
    await act(async () => { await store.loadChatSessions('chat-1', { force: true }) })
    expect(container.querySelector('.ntr-handoff-banner')).toBeNull()
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('tracks lock, first-turn rollback, and committed-turn lifecycle through the store snapshot', async () => {
    let committed = false
    const { store, apply } = makeStore({
      chatList: () => committed
        ? { sessions: [{ sessionId: 'acp-1', agentId: 'pi' }], acpMode: true, choice: { agentId: 'pi' } }
        : { sessions: [], acpMode: true, choice: { agentId: 'pi', pendingHandoff: { reason: 'history' } } },
    })
    const { container } = render(createElement(HandoffBanner, { acp: store, sessionId: 'chat-1' }))
    await act(async () => { await store.loadChatSessions('chat-1') })
    expect(container.querySelector('.ntr-handoff-banner')).not.toBeNull()

    // First message starts: chat/agent-locked hides the banner at once.
    await act(async () => { await apply({ type: 'chat/agent-locked', dshSessionId: 'chat-1', agentId: 'pi' }) })
    expect(container.querySelector('.ntr-handoff-banner')).toBeNull()

    // First turn produces nothing and rolls back: chatLockedAgent and chatSessions clear
    // while pendingHandoff is retained in chatChoice, so the banner reappears.
    await act(async () => { await apply({ type: 'chat/agent-unlocked', dshSessionId: 'chat-1' }) })
    expect(store.getSnapshot().chatLockedAgent['chat-1']).toBeUndefined()
    expect(store.getSnapshot().chatSessions).toEqual([])
    expect(store.getSnapshot().chatChoice['chat-1']?.pendingHandoff).toEqual({ reason: 'history' })
    expect(container.querySelector('.ntr-handoff-banner')).not.toBeNull()

    // Non-rollback turn completion clears pendingHandoff host-side; the refresh
    // triggered by turn/end (loadChatSessions force) merges the cleared choice.
    committed = true
    await act(async () => { await store.loadChatSessions('chat-1', { force: true }) })
    expect(store.getSnapshot().chatChoice['chat-1']?.pendingHandoff).toBeUndefined()
    expect(container.querySelector('.ntr-handoff-banner')).toBeNull()
  })
})
