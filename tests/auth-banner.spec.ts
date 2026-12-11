// @vitest-environment jsdom
/**
 * The unauthenticated card: exactly when the composer dock says
 * "agent 未登录" and embeds the shared login panel — and when it stays out
 * of the way. Mirrors the quota banner's two halves: a pure gate
 * (`authRefusalOf`, no DOM) plus a render check (the refusal repeats
 * verbatim IN THE BANNER, the 登录 entry is present, 收起 sits in the
 * banner's own title row, and nothing probes until clicked).
 *
 * The failure modes that matter: a card that outlives the refusal (the host
 * clears `authRefusal` on the next unrefused prompt), one that appears in a
 * conversation no NTR agent serves, a panel that spawns anything before
 * the user's click, and a card that keeps calling itself 未登录 after the
 * login it exists for has succeeded.
 */

import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthBanner } from '../src/client/auth-banner.tsx'
import { authRefusalOf } from '../src/client/login-panel.tsx'
import { AcpStore } from '../src/client/store.ts'
import type { UiState } from '../src/client/store.ts'
import type { ChatSessionView, SessionView } from '../src/protocol.ts'

afterEach(cleanup)

type BannerFacts = Pick<UiState, 'acpMode' | 'chatSessions' | 'chatSessionsFor' | 'sessions'>

const REFUSAL = '401 not authenticated: please log in first'

function row(overrides: Partial<ChatSessionView> = {}): ChatSessionView {
  return { agentId: 'opencode', sessionId: 'acp-1', ...overrides }
}

function session(overrides: Record<string, unknown> = {}): SessionView {
  const base: Record<string, unknown> = {
    sessionId: 'acp-1', agentId: 'opencode', acpSessionId: 'acp-1', cwd: '/w',
    running: true, closed: false, seq: 0,
  }
  return { ...base, ...overrides } as unknown as SessionView
}

function facts(overrides: Partial<BannerFacts> = {}): BannerFacts {
  return { acpMode: {}, chatSessions: [], chatSessionsFor: undefined, sessions: [], ...overrides }
}

describe('the auth card gate shows exactly this conversation\'s live auth refusal', () => {
  it('returns the agent id and message when this conversation\'s live session carries a refusal', () => {
    expect(authRefusalOf(facts({
      chatSessionsFor: 'chat-1',
      chatSessions: [row()],
      sessions: [session({ authRefusal: { message: REFUSAL } })],
    }), 'chat-1')).toEqual({ agentId: 'opencode', message: REFUSAL })
  })

  it('stays hidden while the session has no refusal (older host half included)', () => {
    expect(authRefusalOf(facts({
      chatSessionsFor: 'chat-1', chatSessions: [row()], sessions: [session()],
    }), 'chat-1')).toBeUndefined()
    expect(authRefusalOf(facts({
      chatSessionsFor: 'chat-1', chatSessions: [row()], sessions: [],
    }), 'chat-1')).toBeUndefined()
  })

  it('lets an explicit non-ACP verdict outrank a lingering refusal', () => {
    expect(authRefusalOf(facts({
      acpMode: { 'chat-1': false },
      chatSessionsFor: 'chat-1', chatSessions: [row()],
      sessions: [session({ authRefusal: { message: REFUSAL } })],
    }), 'chat-1')).toBeUndefined()
  })

  it('stays hidden for rows loaded for another conversation and for parked sessions', () => {
    expect(authRefusalOf(facts({
      chatSessionsFor: 'chat-2', chatSessions: [row()],
      sessions: [session({ authRefusal: { message: REFUSAL } })],
    }), 'chat-1')).toBeUndefined()
    expect(authRefusalOf(facts({
      chatSessionsFor: 'chat-1', chatSessions: [row({ released: true })],
      sessions: [session({ authRefusal: { message: REFUSAL } })],
    }), 'chat-1')).toBeUndefined()
  })

  it('finds the refusal on the SECOND live row (concurrent first turn)', () => {
    expect(authRefusalOf(facts({
      chatSessionsFor: 'chat-1',
      chatSessions: [row({ sessionId: 'acp-1' }), row({ sessionId: 'acp-2' })],
      sessions: [
        session({ sessionId: 'acp-1' }),
        session({ sessionId: 'acp-2', authRefusal: { message: REFUSAL } }),
      ],
    }), 'chat-1')).toEqual({ agentId: 'opencode', message: REFUSAL })
  })
})

function authStore(endpoints: string[] = []) {
  const rows: ChatSessionView[] = [{ agentId: 'opencode', sessionId: 'acp-1' }]
  const store = new AcpStore(async (_channel, endpoint) => {
    endpoints.push(endpoint)
    if (endpoint === 'session/chat-list') return { ok: true, value: { sessions: rows, acpMode: true } }
    if (endpoint === 'agent/auth-methods') {
      return {
        ok: true,
        value: {
          methods: [
            { id: 'terminal-login', name: 'Terminal login', kind: 'terminal', args: ['--login'] },
            { id: 'api-key', name: 'API key', kind: 'agent', apiKeyClass: true, envVar: 'OPENAI_API_KEY' },
          ],
          terminalWindow: true,
        },
      }
    }
    return { ok: true, value: {} }
  }, zh => zh)
  const apply = (event: unknown): Promise<void> =>
    (store as unknown as { applyEvent(event: unknown): Promise<void> }).applyEvent(event)
  const base: Record<string, unknown> = {
    sessionId: 'acp-1', agentId: 'opencode', acpSessionId: 'acp-1', cwd: '/w',
    running: false, closed: false, seq: 0,
  }
  return {
    store,
    apply,
    async seed(withRefusal = true): Promise<void> {
      await store.loadChatSessions('chat-1')
      await apply({ type: 'session/created', sessionId: 'acp-1', session: base })
      await apply({
        type: 'session/meta',
        sessionId: 'acp-1',
        session: withRefusal ? { ...base, authRefusal: { message: REFUSAL } } : base,
      })
    },
  }
}

describe('AuthBanner renders the refusal and the shared login panel', () => {
  it('prints the agent message verbatim in the BANNER and offers 登录 without probing yet', async () => {
    const endpoints: string[] = []
    const { store, seed } = authStore(endpoints)
    await seed()
    render(createElement(AuthBanner, { acp: store, sessionId: 'chat-1' }))
    const banner = screen.getByRole('region', { name: 'agent 未登录' })
    expect(banner.textContent).toContain(REFUSAL)
    // The agent's words belong to the banner, not to the panel below it.
    expect(banner.querySelector('.ntr-auth-banner-body')?.textContent).toBe(REFUSAL)
    expect(screen.getByRole('button', { name: /登录 OpenCode|登录 opencode/ })).toBeTruthy()
    // Nothing probed on mount: the probe is behind the click.
    expect(endpoints).not.toContain('agent/auth-methods')
  })

  it('probes on the 登录 click, shows the terminal command but no api-key button', async () => {
    const { store, seed } = authStore()
    await seed()
    render(createElement(AuthBanner, { acp: store, sessionId: 'chat-1' }))
    fireEvent.click(screen.getByRole('button', { name: /登录 OpenCode|登录 opencode/ }))
    // The terminal method shows its command (def args from the preset are
    // empty here, so the line is program + method args).
    const region = await screen.findByRole('region', { name: /OpenCode 登录|opencode 登录/ })
    expect(region.textContent).toContain('--login')
    expect(screen.getByRole('button', { name: '复制命令' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '在终端中运行登录' })).toBeTruthy()
    // The api-key-class method gets the env-var row and NO login button.
    expect(region.textContent).toContain('OPENAI_API_KEY')
    expect(screen.queryByRole('button', { name: /API key登录/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /使用API key/ })).toBeNull()
  })

  it('puts 收起 in the banner\'s own title row and divides the open panel from the refusal', async () => {
    const { store, seed } = authStore()
    await seed()
    render(createElement(AuthBanner, { acp: store, sessionId: 'chat-1' }))
    expect(screen.queryByRole('button', { name: '收起' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /登录 OpenCode|登录 opencode/ }))
    const region = await screen.findByRole('region', { name: /OpenCode 登录|opencode 登录/ })
    expect(region.className).toContain('is-divided')
    const collapse = screen.getByRole('button', { name: '收起' })
    expect(collapse.closest('.ntr-auth-banner-row')).toBeTruthy()
    expect(collapse.closest('.dwa-login-strip')).toBeNull()
    fireEvent.click(collapse)
    expect(screen.queryByRole('button', { name: '收起' })).toBeNull()
    expect(screen.getByRole('button', { name: /登录 OpenCode|登录 opencode/ })).toBeTruthy()
  })

  it('turns into the green 已登录 card once the host observed a login — and resends nothing', async () => {
    const { store, seed, apply } = authStore()
    await seed()
    render(createElement(AuthBanner, { acp: store, sessionId: 'chat-1' }))
    // The refusal record is still on screen (the refused message never went
    // out), but the agent is now observed as logged in.
    await act(async () => {
      await apply({
        type: 'agent/exposure',
        agentId: 'opencode',
        autoDiscoverModels: true,
        skillsMcpEnabled: true,
        authState: 'authenticated',
      })
    })
    const banner = screen.getByRole('region', { name: '已登录' })
    expect(banner.className).toContain('is-authenticated')
    expect(banner.textContent).toContain('上一条消息没有发出，重新发送即可。')
    expect(screen.queryByRole('button', { name: /登录 OpenCode|登录 opencode/ })).toBeNull()
    expect(screen.queryByRole('button', { name: '收起' })).toBeNull()
  })

  it('starts closed again when the same agent refuses a later turn', async () => {
    const { store, seed, apply } = authStore()
    await seed()
    render(createElement(AuthBanner, { acp: store, sessionId: 'chat-1' }))
    fireEvent.click(screen.getByRole('button', { name: /登录 OpenCode|登录 opencode/ }))
    expect(await screen.findByRole('button', { name: '收起' })).toBeTruthy()
    // The login worked: the green face takes over, and the panel behind it
    // goes with it.
    await act(async () => {
      await apply({
        type: 'agent/exposure',
        agentId: 'opencode',
        autoDiscoverModels: true,
        skillsMcpEnabled: true,
        authState: 'authenticated',
      })
    })
    expect(screen.getByRole('region', { name: '已登录' })).toBeTruthy()
    // The agent refuses again later: the card must come back CLOSED, not
    // expanded with the method list of a panel nobody opened this time.
    await act(async () => {
      await apply({
        type: 'agent/exposure',
        agentId: 'opencode',
        autoDiscoverModels: true,
        skillsMcpEnabled: true,
        authState: 'unauthenticated',
      })
    })
    expect(screen.queryByRole('button', { name: '收起' })).toBeNull()
    expect(screen.getByRole('button', { name: /登录 OpenCode|登录 opencode/ })).toBeTruthy()
  })

  it('renders nothing when the conversation\'s session carries no refusal', async () => {
    const { store, seed } = authStore()
    await seed(false)
    const { container } = render(createElement(AuthBanner, { acp: store, sessionId: 'chat-1' }))
    expect(container.innerHTML).toBe('')
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('renders nothing in a conversation the rows belong to another chat', async () => {
    const { store, seed } = authStore()
    await seed()
    const { container } = render(createElement(AuthBanner, { acp: store, sessionId: 'chat-9' }))
    expect(container.innerHTML).toBe('')
  })
})

describe('LoginPanel', () => {
  it('never probes on mount, and hands the open gesture to its caller', async () => {
    const endpoints: string[] = []
    const { store, seed } = authStore(endpoints)
    await seed()
    const { LoginPanel } = await import('../src/client/login-panel.tsx')
    const onOpenChange = vi.fn()
    render(createElement(LoginPanel, { acp: store, agentId: 'opencode', open: false, onOpenChange }))
    expect(screen.getByRole('button', { name: /登录 OpenCode|登录 opencode/ })).toBeTruthy()
    expect(endpoints).not.toContain('agent/auth-methods')
    fireEvent.click(screen.getByRole('button', { name: /登录 OpenCode|登录 opencode/ }))
    expect(onOpenChange).toHaveBeenCalledWith(true)
    expect(endpoints).toContain('agent/auth-methods')
  })
})
