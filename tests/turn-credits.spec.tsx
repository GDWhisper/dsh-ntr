// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpTurnCredits } from '../src/client/turn-credits-action.tsx'
import { turnCreditKey } from '../src/client/store/turn-credits.ts'
import { createInitialUiState } from '../src/client/store/state.ts'
import type { AcpStore, UiState } from '../src/client/store.ts'
import type { AcpChatInjected } from '../src/client/acp-ui.tsx'

afterEach(() => cleanup())

function fakeStore(overrides: Partial<UiState> = {}): AcpStore {
  const state = { ...createInitialUiState(), ...overrides }
  return {
    getSnapshot: () => state,
    subscribe: () => () => {},
    flushTurnCredits: () => {},
    label: (zh: string, en: string) => zh || en,
  } as unknown as AcpStore
}

function face(store: AcpStore, seq?: number): AcpChatInjected & { sessionId: string; messageId?: string } {
  return {
    acp: store,
    sessionId: 'chat',
    messageId: 'm1',
    faceFor: () => undefined,
    resolveTurnSeq: () => seq,
  }
}

describe('AcpTurnCredits', () => {
  it('shows the turn credit reading before the host metadata when confirmed ACP', () => {
    const state = createInitialUiState()
    state.acpMode.chat = true
    state.chatSessionsFor = 'chat'
    state.turnCredits[turnCreditKey('chat', 42)] = { credits: 2.35, freeCredits: 0 }
    render(<AcpTurnCredits {...face(fakeStore(state), 42)} />)
    expect(screen.getByText('2.35 积分')).toBeTruthy()
  })

  it('shows free-model credits and shows both ledgers when both are present', () => {
    const state = createInitialUiState()
    state.acpMode.chat = true
    state.chatSessionsFor = 'chat'
    state.turnCredits[turnCreditKey('chat', 42)] = { credits: 0, freeCredits: 1.25 }
    const { rerender } = render(<AcpTurnCredits {...face(fakeStore(state), 42)} />)
    expect(screen.getByText('已省 1.25 积分')).toBeTruthy()
    state.turnCredits[turnCreditKey('chat', 42)] = { credits: 0.64, freeCredits: 1.25 }
    rerender(<AcpTurnCredits {...face(fakeStore(state), 42)} />)
    expect(screen.getByText('0.64 积分 · 已省 1.25 积分')).toBeTruthy()
  })

  it('renders nothing outside confirmed ACP turns or without a reading', () => {
    const state = createInitialUiState()
    state.chatSessionsFor = 'chat'
    state.turnCredits[turnCreditKey('chat', 42)] = { credits: 2, freeCredits: 0 }
    const { container, rerender } = render(<AcpTurnCredits {...face(fakeStore(state), 42)} />)
    expect(container.textContent).toBe('')
    state.acpMode.chat = true
    rerender(<AcpTurnCredits {...face(fakeStore(state), undefined)} />)
    expect(container.textContent).toBe('')
    state.turnCredits = {}
    rerender(<AcpTurnCredits {...face(fakeStore(state), 42)} />)
    expect(container.textContent).toBe('')
  })
})
