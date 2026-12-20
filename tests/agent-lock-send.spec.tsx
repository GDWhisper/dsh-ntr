// @vitest-environment jsdom
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { FORM_MS, SHATTER_MS } from '../src/client/agent-lock-anim.ts'
import { openAcpMenu, useAcpMenu } from '../src/client/acp-ui.tsx'
import type { AcpSessionSnapshot } from '../src/client/acp-ui.tsx'
import { AcpComposerAgentTag, AcpSessionControls } from '../src/client/session-controls.tsx'
import { AcpSessionMenu } from '../src/client/session-menu.tsx'
import { AcpStore } from '../src/client/store.ts'
import type { AgentView } from '../src/protocol.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const PI_AGENT: AgentView = {
  id: 'pi',
  title: 'Pi',
  command: 'pi-acp',
  args: [],
  cwd: '/',
  defaultCwd: '/',
  state: 'ready',
}

function makeSessionHook(initial: AcpSessionSnapshot) {
  let snap = initial
  const listeners = new Set<() => void>()
  const useSession = (<S,>(select: (s: AcpSessionSnapshot) => S): S => {
    const current = useSyncExternalStore(
      cb => {
        listeners.add(cb)
        return () => { listeners.delete(cb) }
      },
      () => snap,
    )
    return select(current)
  }) as never
  const set = (next: AcpSessionSnapshot): void => {
    snap = next
    for (const listener of [...listeners]) listener()
  }
  return { useSession, set }
}

function makeTestStore(options?: { chatList?: (dshSessionId: string) => { sessions: unknown[]; acpMode?: boolean; lockedAgentId?: string } }) {
  const store = new AcpStore(async (_channel, endpoint, payload) => {
    if (endpoint === 'agents/list') return { ok: true, value: { agents: [PI_AGENT] } }
    if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
    if (endpoint === 'default/agent') return { ok: true, value: { agentId: 'pi' } }
    if (endpoint === 'agents/detect') return { ok: true, value: { agents: [] } }
    if (endpoint === 'session/chat-list') {
      const id = (payload as { dshSessionId: string }).dshSessionId
      return { ok: true, value: options?.chatList?.(id) ?? { sessions: [], acpMode: true } }
    }
    throw new Error(`unmocked ${endpoint}`)
  }, zh => zh)
  const apply = (event: unknown): Promise<void> =>
    (store as unknown as { applyEvent(event: unknown): Promise<void> }).applyEvent(event)
  return { store, apply }
}

async function seedStore(store: AcpStore, sessionIds: string[]) {
  await store.resync()
  for (const id of sessionIds) {
    store.noteAcpMode(id, true)
    await store.loadChatSessions(id)
  }
}

describe('send-time agent base to edge tag transition', () => {
  it('starts shatter -> form immediately on message submit before chat/agent-locked arrives, and does not replay on host confirmation', async () => {
    vi.useFakeTimers()
    const { store, apply } = makeTestStore()
    await seedStore(store, ['s1'])
    const session = makeSessionHook({ running: false, pendingSubmissions: [], blank: true })

    const { container } = render(
      <>
        <AcpSessionControls acp={store} sessionId="s1" useSession={session.useSession} />
        <AcpComposerAgentTag acp={store} sessionId="s1" useSession={session.useSession} />
      </>,
    )

    // Before send: agent base chip is visible; no edge tag yet.
    expect(container.querySelector('.ntr-nselect-trigger [data-agent-icon="pi"]')).not.toBeNull()
    expect(container.querySelector('.ntr-acp-tag')).toBeNull()

    // User sends: DSH adds pendingSubmission synchronously before running flips or host answers.
    act(() => {
      session.set({ running: false, pendingSubmissions: [{ requestId: 'req-1' }], blank: true })
    })

    expect(store.getSnapshot().chatPendingLock?.['s1']).toBe('pi')
    expect(store.getSnapshot().agentLockReveal['s1']).toBe(1)
    expect(container.querySelector('.ntr-acp-shatter')).not.toBeNull()
    expect(container.querySelector('.ntr-acp-tag')).toBeNull()

    // Shatter completes -> base unmounts and tag condenses in.
    act(() => {
      vi.advanceTimersByTime(SHATTER_MS)
    })
    expect(container.querySelector('.ntr-nselect-trigger')).toBeNull()
    // A recognised agent leads its locked nameplate with its brand mark beside
    // the readable name: `[icon] Pi`, so the prefixed `NTR · Pi` is gone. Only
    // an iconless custom agent keeps the legacy text (agent-tag-icon.spec.tsx).
    const formingTag = container.querySelector('.ntr-acp-tag.is-forming')
    expect(formingTag?.textContent).toContain('Pi')
    expect(formingTag?.textContent).not.toContain('NTR ·')
    expect(container.querySelector('.ntr-acp-tag [data-agent-icon="pi"]')).not.toBeNull()

    // Host later finishes spawning and emits chat/agent-locked: must confirm without replaying.
    await act(async () => {
      await apply({ type: 'chat/agent-locked', dshSessionId: 's1', agentId: 'pi' })
    })
    expect(store.getSnapshot().chatLockedAgent['s1']).toBe('pi')
    expect(store.getSnapshot().chatPendingLock?.['s1']).toBeUndefined()
    expect(store.getSnapshot().agentLockReveal['s1']).toBe(1)
    expect(container.querySelector('.ntr-acp-tag.is-forming')).not.toBeNull()

    act(() => {
      vi.advanceTimersByTime(FORM_MS)
    })
    expect(container.querySelector('.ntr-acp-tag')).not.toBeNull()
    expect(container.querySelector('.ntr-acp-tag.is-forming')).toBeNull()
  })

  it('does not replay when session/chat-list races ahead of chat/agent-locked', async () => {
    let lockedOnHost: string | undefined
    const { store, apply } = makeTestStore({
      chatList: () => ({ sessions: [], acpMode: true, ...(lockedOnHost === undefined ? {} : { lockedAgentId: lockedOnHost }) }),
    })
    await seedStore(store, ['s1'])

    store.notePendingChatLock('s1', 'pi')
    expect(store.getSnapshot().agentLockReveal['s1']).toBe(1)

    lockedOnHost = 'pi'
    await store.loadChatSessions('s1')
    expect(store.getSnapshot().chatLockedAgent['s1']).toBe('pi')
    expect(store.getSnapshot().chatPendingLock?.['s1']).toBeUndefined()
    expect(store.getSnapshot().agentLockReveal['s1']).toBe(1)

    await apply({ type: 'chat/agent-locked', dshSessionId: 's1', agentId: 'pi' })
    expect(store.getSnapshot().agentLockReveal['s1']).toBe(1)
  })

  it('restores the base when the first turn fails before chat/agent-locked, and animates again on retry', async () => {
    vi.useFakeTimers()
    const { store } = makeTestStore()
    await seedStore(store, ['s1'])
    const session = makeSessionHook({ running: false, pendingSubmissions: [], blank: true })

    const { container } = render(
      <>
        <AcpSessionControls acp={store} sessionId="s1" useSession={session.useSession} />
        <AcpComposerAgentTag acp={store} sessionId="s1" useSession={session.useSession} />
      </>,
    )

    act(() => {
      session.set({ running: true, pendingSubmissions: [], blank: true })
    })
    expect(store.getSnapshot().chatPendingLock?.['s1']).toBe('pi')
    expect(store.getSnapshot().agentLockReveal['s1']).toBe(1)

    act(() => {
      vi.advanceTimersByTime(SHATTER_MS + FORM_MS)
    })
    expect(container.querySelector('.ntr-acp-tag')).not.toBeNull()

    // Spawn/prompt failed before host locked -> running returns false, lock clears, base returns.
    act(() => {
      session.set({ running: false, pendingSubmissions: [], blank: false })
    })
    expect(store.getSnapshot().chatPendingLock?.['s1']).toBeUndefined()
    expect(container.querySelector('.ntr-acp-tag')).toBeNull()
    expect(container.querySelector('.ntr-nselect-trigger [data-agent-icon="pi"]')).not.toBeNull()

    // Retry: a fresh send starts a fresh reveal ceremony.
    act(() => {
      session.set({ running: true, pendingSubmissions: [], blank: false })
    })
    expect(store.getSnapshot().chatPendingLock?.['s1']).toBe('pi')
    expect(store.getSnapshot().agentLockReveal['s1']).toBe(2)
    expect(container.querySelector('.ntr-acp-shatter')).not.toBeNull()
  })

  it('stays unlocked on chat/agent-unlocked even if running is briefly still true, and animates on retry', async () => {
    vi.useFakeTimers()
    const { store, apply } = makeTestStore()
    await seedStore(store, ['s1'])
    const session = makeSessionHook({ running: false, pendingSubmissions: [], blank: true })

    const { container } = render(
      <>
        <AcpSessionControls acp={store} sessionId="s1" useSession={session.useSession} />
        <AcpComposerAgentTag acp={store} sessionId="s1" useSession={session.useSession} />
      </>,
    )

    act(() => {
      session.set({ running: true, pendingSubmissions: [], blank: true })
    })
    await act(async () => {
      await apply({ type: 'chat/agent-locked', dshSessionId: 's1', agentId: 'pi' })
    })
    act(() => {
      vi.advanceTimersByTime(SHATTER_MS + FORM_MS)
    })

    // Rollback arrives slightly before turn/end flips running -> false.
    await act(async () => {
      await apply({ type: 'chat/agent-unlocked', dshSessionId: 's1' })
    })
    expect(store.getSnapshot().chatLockedAgent['s1']).toBeUndefined()
    expect(store.getSnapshot().chatPendingLock?.['s1']).toBeUndefined()
    expect(container.querySelector('.ntr-acp-tag')).toBeNull()
    expect(container.querySelector('.ntr-nselect-trigger [data-agent-icon="pi"]')).not.toBeNull()

    act(() => {
      session.set({ running: false, pendingSubmissions: [], blank: false })
    })
    act(() => {
      session.set({ running: true, pendingSubmissions: [], blank: false })
    })
    expect(store.getSnapshot().agentLockReveal['s1']).toBe(2)
    expect(container.querySelector('.ntr-acp-shatter')).not.toBeNull()
  })

  it('does not trigger an optimistic lock when switching onto another session already running a later turn', async () => {
    const { store } = makeTestStore({
      chatList: id => ({ sessions: [], acpMode: true, ...(id === 's2' ? { lockedAgentId: 'pi' } : {}) }),
    })
    await store.resync()
    store.noteAcpMode('s1', true)
    store.noteAcpMode('s2', true)
    await store.loadChatSessions('s1')

    const s1 = makeSessionHook({ running: false, pendingSubmissions: [], blank: true })
    const s2 = makeSessionHook({ running: true, pendingSubmissions: [], blank: false })

    const { rerender } = render(
      <AcpSessionControls acp={store} sessionId="s1" useSession={s1.useSession} />,
    )

    // Switch to s2, which is already running turn 2 (non-blank), before its chat-list returns.
    rerender(<AcpSessionControls acp={store} sessionId="s2" useSession={s2.useSession} />)

    expect(store.getSnapshot().chatPendingLock?.['s2']).toBeUndefined()
    expect(store.getSnapshot().agentLockReveal['s2']).toBeUndefined()
  })

  it('restores the base when pendingSubmissions clears without running ever turning true', async () => {
    vi.useFakeTimers()
    const { store } = makeTestStore()
    await seedStore(store, ['s1'])
    const session = makeSessionHook({ running: false, pendingSubmissions: [], blank: true })

    const { container } = render(
      <>
        <AcpSessionControls acp={store} sessionId="s1" useSession={session.useSession} />
        <AcpComposerAgentTag acp={store} sessionId="s1" useSession={session.useSession} />
      </>,
    )

    act(() => {
      session.set({ running: false, pendingSubmissions: [{ requestId: 'req-1' }], blank: true })
    })
    expect(store.getSnapshot().chatPendingLock?.['s1']).toBe('pi')

    // Submission abandoned before prompt even started running.
    act(() => {
      session.set({ running: false, pendingSubmissions: [], blank: true })
    })
    expect(store.getSnapshot().chatPendingLock?.['s1']).toBeUndefined()
    expect(container.querySelector('.ntr-acp-tag')).toBeNull()
    expect(container.querySelector('.ntr-nselect-trigger [data-agent-icon="pi"]')).not.toBeNull()
  })

  it('handles mismatched optimistic vs host agent without a third reveal when chat-list races ahead', async () => {
    let lockedOnHost: string | undefined
    const { store, apply } = makeTestStore({
      chatList: () => ({ sessions: [], acpMode: true, ...(lockedOnHost === undefined ? {} : { lockedAgentId: lockedOnHost }) }),
    })
    await seedStore(store, ['s1'])

    store.notePendingChatLock('s1', 'pi')
    expect(store.getSnapshot().agentLockReveal['s1']).toBe(1)

    // In-flight list read with no lock yet must keep the pending lock & reveal marker intact.
    await store.loadChatSessions('s1')
    expect(store.getSnapshot().chatPendingLock?.['s1']).toBe('pi')

    // Host actually locked to 'omp'; list read arrives first, bumping reveal once to 2.
    lockedOnHost = 'omp'
    await store.loadChatSessions('s1')
    expect(store.getSnapshot().chatLockedAgent['s1']).toBe('omp')
    expect(store.getSnapshot().chatPendingLock?.['s1']).toBeUndefined()
    expect(store.getSnapshot().agentLockReveal['s1']).toBe(2)

    // Late chat/agent-locked for 'omp' must not bump a third time.
    await apply({ type: 'chat/agent-locked', dshSessionId: 's1', agentId: 'omp' })
    expect(store.getSnapshot().agentLockReveal['s1']).toBe(2)
  })

  it('closes an open agent picker the moment the user sends a message', async () => {
    const { store } = makeTestStore()
    await seedStore(store, ['s1'])
    const session = makeSessionHook({ running: false, pendingSubmissions: [], blank: true })

    function MenuObserver() {
      const menu = useAcpMenu()
      return <span data-testid="menu-state">{menu ? menu.kind : 'closed'}</span>
    }

    const { getByTestId, container } = render(
      <>
        <AcpSessionControls acp={store} sessionId="s1" useSession={session.useSession} />
        <AcpSessionMenu acp={store} sessionId="s1" useSession={session.useSession} />
        <MenuObserver />
      </>,
    )

    const anchor = container.querySelector('[data-ntr-selector="model"]') as HTMLElement
    act(() => {
      openAcpMenu('s1', 'root', anchor)
    })
    expect(getByTestId('menu-state').textContent).toBe('root')

    act(() => {
      session.set({ running: false, pendingSubmissions: [{ requestId: 'req-1' }], blank: true })
    })
    expect(getByTestId('menu-state').textContent).toBe('closed')
  })

  it('locks immediately on send in a non-blank unlocked ACP conversation and cleans up when returning after an away failure or acpMode switch', async () => {
    const { store } = makeTestStore()
    await seedStore(store, ['s1', 's2'])
    const s1 = makeSessionHook({ running: false, pendingSubmissions: [], blank: false })
    const s2 = makeSessionHook({ running: false, pendingSubmissions: [], blank: true })

    const { rerender, container } = render(
      <AcpSessionControls acp={store} sessionId="s1" useSession={s1.useSession} />,
    )

    act(() => {
      s1.set({ running: false, pendingSubmissions: [{ requestId: 'req-1' }], blank: false })
    })
    expect(store.getSnapshot().chatPendingLock?.['s1']).toBe('pi')

    // Switch away to s2 while s1's send fails in background (becomes idle without host lock).
    rerender(<AcpSessionControls acp={store} sessionId="s2" useSession={s2.useSession} />)
    s1.set({ running: false, pendingSubmissions: [], blank: false })

    // Switching back to idle s1 clears stale pending lock immediately.
    rerender(<AcpSessionControls acp={store} sessionId="s1" useSession={s1.useSession} />)
    expect(store.getSnapshot().chatPendingLock?.['s1']).toBeUndefined()
    expect(container.querySelector('.ntr-nselect-trigger [data-agent-icon="pi"]')).not.toBeNull()

    // Leaving ACP mode clears any pending lock too.
    act(() => {
      s1.set({ running: true, pendingSubmissions: [], blank: false })
    })
    expect(store.getSnapshot().chatPendingLock?.['s1']).toBe('pi')
    act(() => {
      store.noteAcpMode('s1', false)
    })
    expect(store.getSnapshot().chatPendingLock?.['s1']).toBeUndefined()
  })
})
