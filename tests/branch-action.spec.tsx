// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcpBranchAction, HOST_BRANCH_LABELS, HOST_LIKE_LABELS, resolveHostFork } from '../src/client/branch-action.tsx'
import { resolveTurnCutSeq } from '../src/client/index.tsx'
import { AcpStore } from '../src/client/store.ts'
import type { AcpChatInjected, AcpHostForkFace } from '../src/client/acp-ui.tsx'
import type { ChatSessionView } from '../src/protocol.ts'

const tails: HTMLElement[] = []
afterEach(() => {
  cleanup()
  while (tails.length > 0) tails.pop()!.remove()
})

class MockHostSessionsService {
  list = {
    getSnapshot() {
      return [{ sessionId: 'chat-1', title: 'Main conversation' }]
    },
  }

  async fork(options: { sessionId: string; increaseTitle?: boolean; atSeq?: number }) {
    // Reproduces DSH host's implementation requirement:
    // accessing `this.list.getSnapshot()`
    const snapshot = this.list.getSnapshot()
    if (!snapshot || snapshot.length === 0) throw new Error('no session in list')
    return `${options.sessionId}-child`
  }
}

function createTestStore(options: {
  rows?: ChatSessionView[]
  label?: (zh: string, en: string) => string
  onCall?: (endpoint: string, payload: unknown) => unknown
} = {}) {
  return new AcpStore(async (_channel, endpoint, payload) => {
    if (endpoint === 'session/chat-list') {
      return {
        ok: true,
        value: {
          sessions: options.rows ?? [{ sessionId: 'acp-1', agentId: 'pi', fork: { supported: true } }],
          acpMode: true,
        },
      }
    }
    if (endpoint === 'session/chat-fork-adopt') {
      return { ok: true, value: options.onCall?.(endpoint, payload) ?? { mode: 'native', sessionId: 's-child', acpSessionId: 's-child' } }
    }
    return { ok: true, value: {} }
  }, options.label ?? (zh => zh))
}

function tooltipOf(button: HTMLElement): string | undefined {
  return button.parentElement?.querySelector('[data-tooltip-label]')?.textContent ?? undefined
}

function renderBranchAction(options: {
  store: AcpStore
  hostFork?: () => AcpHostForkFace | undefined
  openSession?: (id: string) => void
  actionsReveal?: string
  hostUnavailable?: boolean
  hostBranchLabel?: string
  messageId?: string
  resolveForkAtSeq?: (sessionId: string, messageId?: string) => number | undefined
}) {
  const container = document.createElement('div')
  container.setAttribute('data-turn-tail', '')
  container.setAttribute('data-actions-reveal', options.actionsReveal ?? 'always')

  const hostButton = document.createElement('button')
  hostButton.setAttribute('aria-label', options.hostBranchLabel ?? '在新对话中分支')
  if (options.hostUnavailable) {
    hostButton.setAttribute('data-unavailable', '')
  }
  container.appendChild(hostButton)
  const slot = document.createElement('div')
  container.appendChild(slot)
  document.body.appendChild(container)
  tails.push(container)

  const props: AcpChatInjected & { sessionId: string; messageId?: string } = {
    sessionId: 'chat-1',
    acp: options.store,
    faceFor: () => undefined,
    hostFork: options.hostFork,
    openSession: options.openSession,
    messageId: options.messageId,
    resolveForkAtSeq: options.resolveForkAtSeq,
  }

  const result = render(createElement(AcpBranchAction, props), { container: slot })
  return { ...result, container }
}

describe('AcpBranchAction component and resolveHostFork integration', () => {
  it('successfully branches conversation when hostFork is bound via resolveHostFork', async () => {
    const store = createTestStore()
    await store.loadChatSessions('chat-1')

    const hostService = new MockHostSessionsService()
    const openSession = vi.fn()

    const { getByRole } = renderBranchAction({
      store,
      hostFork: () => resolveHostFork(hostService),
      openSession,
    })

    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    expect(ntrButton).toBeDefined()
    expect(ntrButton.getAttribute('data-ntr-branch')).toBe('')
    expect(ntrButton.hasAttribute('data-unavailable')).toBe(false)

    await act(async () => {
      fireEvent.click(ntrButton)
    })

    expect(openSession).toHaveBeenCalledWith('chat-1-child')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('fails with Cannot read properties of undefined (reading getSnapshot) if fork is unbound', async () => {
    const store = createTestStore()
    await store.loadChatSessions('chat-1')

    const hostService = new MockHostSessionsService()
    const openSession = vi.fn()

    // Reproduces the exact buggy pattern that previously discarded `this` context:
    const buggyHostFork = () => {
      const fork = hostService.fork
      return typeof fork === 'function' ? { fork } : undefined
    }

    const { getByRole } = renderBranchAction({
      store,
      hostFork: buggyHostFork,
      openSession,
    })

    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    await act(async () => {
      fireEvent.click(ntrButton)
    })

    // openSession should NOT be called on failure
    expect(openSession).not.toHaveBeenCalled()

    // The failure line should be rendered in the document
    const alert = screen.getByRole('alert')
    expect(alert).toBeDefined()
    expect(alert.textContent).toContain("Cannot read properties of undefined (reading 'getSnapshot')")
  })

  it('renders disabled button when hostFork returns undefined (host unavailable)', async () => {
    const store = createTestStore()
    await store.loadChatSessions('chat-1')

    const { getByRole } = renderBranchAction({
      store,
      hostFork: () => undefined,
    })

    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    expect(ntrButton.getAttribute('aria-disabled')).toBe('true')
    expect(ntrButton.getAttribute('data-unavailable')).toBe('true')
  })

  it('renders inline failure alert when hostService.fork throws a custom error', async () => {
    const store = createTestStore()
    await store.loadChatSessions('chat-1')

    const hostService = {
      async fork() {
        throw new Error('disk full: unable to snapshot session')
      },
    }
    const openSession = vi.fn()

    const { getByRole } = renderBranchAction({
      store,
      hostFork: () => resolveHostFork(hostService),
      openSession,
    })

    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    await act(async () => {
      fireEvent.click(ntrButton)
    })

    expect(openSession).not.toHaveBeenCalled()
    const alert = screen.getByRole('alert')
    expect(alert).toBeDefined()
    expect(alert.textContent).toBe('disk full: unable to snapshot session')
  })

  it('renders disabled when not on the turn tail', async () => {
    const store = createTestStore()
    await store.loadChatSessions('chat-1')

    const hostService = new MockHostSessionsService()

    const { getByRole } = renderBranchAction({
      store,
      hostFork: () => resolveHostFork(hostService),
      actionsReveal: 'hover', // not 'always'
    })

    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    expect(ntrButton.getAttribute('aria-disabled')).toBe('true')
    expect(ntrButton.getAttribute('data-unavailable')).toBe('true')
  })

  it('disables when a non-zh/en host branch button is marked data-unavailable', async () => {
    const store = createTestStore()
    await store.loadChatSessions('chat-1')

    const { getByRole } = renderBranchAction({
      store,
      hostFork: () => resolveHostFork(new MockHostSessionsService()),
      hostBranchLabel: '新しい会話に分岐',
      hostUnavailable: true,
    })

    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    expect(ntrButton.getAttribute('aria-disabled')).toBe('true')
    expect(ntrButton.getAttribute('data-unavailable')).toBe('true')
  })

  it('detects tail readiness with the DSH 0.4.0 Russian host branch label', async () => {
    const store = createTestStore()
    await store.loadChatSessions('chat-1')

    const { getByRole, container } = renderBranchAction({
      store,
      hostFork: () => resolveHostFork(new MockHostSessionsService()),
      hostBranchLabel: 'Ответвить в новый диалог',
      hostUnavailable: true,
    })

    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    expect(ntrButton.getAttribute('data-unavailable')).toBe('true')
    expect(ntrButton.getAttribute('aria-disabled')).toBe('true')

    const hostButton = container.querySelector<HTMLButtonElement>('button:not([data-ntr-branch])')!
    await act(async () => { hostButton.removeAttribute('data-unavailable') })
    await waitFor(() => expect(ntrButton.hasAttribute('data-unavailable')).toBe(false))
    expect(ntrButton.getAttribute('aria-disabled')).toBeNull()
  })

  it('updates tail readiness when the host mutates the turn-tail DOM without a React render', async () => {
    const store = createTestStore()
    await store.loadChatSessions('chat-1')

    const { getByRole, container } = renderBranchAction({
      store,
      hostFork: () => resolveHostFork(new MockHostSessionsService()),
      actionsReveal: 'hover',
    })
    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    expect(ntrButton.getAttribute('data-unavailable')).toBe('true')
    const hostButton = container.querySelector<HTMLButtonElement>('button:not([data-ntr-branch])')!

    await act(async () => {
      container.setAttribute('data-actions-reveal', 'always')
      await Promise.resolve()
    })
    await waitFor(() => expect(ntrButton.hasAttribute('data-unavailable')).toBe(false))
    expect(ntrButton.getAttribute('aria-disabled')).toBeNull()

    await act(async () => {
      hostButton.setAttribute('data-unavailable', '')
      await Promise.resolve()
    })
    await waitFor(() => expect(ntrButton.getAttribute('data-unavailable')).toBe('true'))

    await act(async () => {
      hostButton.removeAttribute('data-unavailable')
      await Promise.resolve()
    })
    await waitFor(() => expect(ntrButton.hasAttribute('data-unavailable')).toBe(false))

    await act(async () => {
      container.setAttribute('data-actions-reveal', 'hover')
      await Promise.resolve()
    })
    await waitFor(() => expect(ntrButton.getAttribute('data-unavailable')).toBe('true'))

    // Replacing the sibling host button (childList mutation) re-reads its
    // data-unavailable attribute as well.
    const replacement = document.createElement('button')
    replacement.setAttribute('aria-label', '在新对话中分支')
    replacement.setAttribute('data-unavailable', '')
    await act(async () => {
      container.setAttribute('data-actions-reveal', 'always')
      hostButton.replaceWith(replacement)
      await Promise.resolve()
    })
    await waitFor(() => expect(ntrButton.getAttribute('data-unavailable')).toBe('true'))

    await act(async () => {
      replacement.removeAttribute('data-unavailable')
      await Promise.resolve()
    })
    await waitFor(() => expect(ntrButton.hasAttribute('data-unavailable')).toBe(false))
  })

  it('prefers the live chat row over a stale released row', async () => {
    const store = new AcpStore(async (_channel, endpoint) => {
      if (endpoint === 'session/chat-list') {
        return {
          ok: true,
          value: {
            sessions: [
              { agentId: 'pi', sessionId: 'acp-old', released: true, fork: { supported: false, reason: 'released' } },
              { agentId: 'pi', sessionId: 'acp-live', fork: { supported: true } },
            ],
            acpMode: true,
          },
        }
      }
      return { ok: true, value: {} }
    }, zh => zh)
    await store.loadChatSessions('chat-1')

    const { getByRole } = renderBranchAction({
      store,
      hostFork: () => resolveHostFork(new MockHostSessionsService()),
    })
    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    expect(ntrButton.hasAttribute('data-unavailable')).toBe(false)
  })

  it('clears liveRunning and refreshes the row when a non-active session ends its turn', async () => {
    let listed: ChatSessionView[] = [{ agentId: 'pi', sessionId: 'acp-1', fork: { supported: true } }]
    let reads = 0
    const store = new AcpStore(async (_channel, endpoint) => {
      if (endpoint === 'session/chat-list') {
        reads += 1
        return { ok: true, value: { sessions: listed, acpMode: true } }
      }
      return { ok: true, value: {} }
    }, zh => zh)
    const apply = (event: unknown): Promise<void> =>
      (store as unknown as { applyEvent(event: unknown): Promise<void> }).applyEvent(event)
    const session = (sessionId: string, dshSessionId: string): Record<string, unknown> => ({
      sessionId, agentId: 'pi', acpSessionId: sessionId, dshSessionId, cwd: '/w', running: false, closed: false, seq: 0,
    })

    await store.loadChatSessions('chat-1')
    await apply({ type: 'session/created', sessionId: 'other', session: session('other', 'chat-other') })
    await apply({ type: 'session/created', sessionId: 'acp-1', session: session('acp-1', 'chat-1') })
    // A stale host read from the running turn carries the busy verdict.
    listed = [{ agentId: 'pi', sessionId: 'acp-1', fork: { supported: false, reason: 'busy' } }]
    await apply({ type: 'turn/start', sessionId: 'acp-1', turnId: 't1', text: 'hi' })
    await vi.waitFor(() => expect(store.getSnapshot().chatSessions[0]?.fork).toEqual({ supported: false, reason: 'busy' }))
    expect(store.getSnapshot().sessions.find(s => s.sessionId === 'acp-1')?.running).toBe(true)

    const { getByRole } = renderBranchAction({
      store,
      hostFork: () => resolveHostFork(new MockHostSessionsService()),
    })
    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    expect(ntrButton.getAttribute('data-unavailable')).toBe('true')

    listed = [{ agentId: 'pi', sessionId: 'acp-1', fork: { supported: true } }]
    const readsBeforeEnd = reads
    await apply({ type: 'turn/end', sessionId: 'acp-1', turnId: 't1', stopReason: 'end_turn' })
    expect(store.getSnapshot().sessions.find(s => s.sessionId === 'acp-1')?.running).toBe(false)
    expect(reads).toBe(readsBeforeEnd + 1)
    await waitFor(() => expect(ntrButton.hasAttribute('data-unavailable')).toBe(false))
  })

  it('native tail (ready) shows full-context tooltip and opens child on both native and server fallback adopt', async () => {
    let adoptPayload: unknown
    let serverMode: 'native' | 'fallback' = 'native'
    const store = createTestStore({
      onCall: (endpoint, payload) => {
        if (endpoint === 'session/chat-fork-adopt') {
          adoptPayload = payload
          return serverMode === 'native'
            ? { mode: 'native', sessionId: 'acp-child', acpSessionId: 'acp-child' }
            : { mode: 'portable', reason: 'fallback' }
        }
        return {}
      },
    })
    await store.loadChatSessions('chat-1')
    const forkSpy = vi.fn(async (options: { sessionId: string; atSeq?: number; increaseTitle?: boolean }) => `${options.sessionId}-child`)
    const openSession = vi.fn()
    const resolveForkAtSeq = vi.fn(() => 88)

    const { getByRole } = renderBranchAction({
      store,
      hostFork: () => ({ fork: forkSpy }),
      openSession,
      messageId: 'm-tail',
      resolveForkAtSeq,
    })
    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    expect(ntrButton.hasAttribute('data-unavailable')).toBe(false)
    expect(tooltipOf(ntrButton)).toBe('在新对话中分支（继承完整会话上下文）')

    await act(async () => { fireEvent.click(ntrButton) })
    expect(forkSpy).toHaveBeenCalledWith({ sessionId: 'chat-1', increaseTitle: true, atSeq: 88 })
    expect(adoptPayload).toEqual({ dshSessionId: 'chat-1-child', parentDshSessionId: 'chat-1', mode: 'native', fallbackOnError: true })
    expect(openSession).toHaveBeenCalledWith('chat-1-child')

    // Server-side native failure falls back to portable handoff — still opens the child.
    serverMode = 'fallback'
    await act(async () => { fireEvent.click(ntrButton) })
    expect(openSession).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('native tail (ready) uses English full-context tooltip in English locale', async () => {
    const store = createTestStore({ label: (_zh, en) => en })
    await store.loadChatSessions('chat-1')
    const { getByRole } = renderBranchAction({
      store,
      hostFork: () => resolveHostFork(new MockHostSessionsService()),
    })
    expect(tooltipOf(getByRole('button', { name: 'Branch into a new conversation' }))).toBe('Branch into a new conversation (full session context)')
  })

  it('earlier historical turn (readyHistory) re-resolves atSeq on click and forks portably with reason history', async () => {
    const calls: Array<{ endpoint: string; payload: unknown }> = []
    const store = createTestStore({
      onCall: (endpoint, payload) => {
        calls.push({ endpoint, payload })
        return { mode: 'portable', reason: 'history' }
      },
    })
    await store.loadChatSessions('chat-1')
    const forkSpy = vi.fn(async (options: { sessionId: string; atSeq?: number; increaseTitle?: boolean }) => `${options.sessionId}-child`)
    const openSession = vi.fn()
    // Render resolves 41, click resolves 42 — click's fresh seq must win.
    let currentSeq: number | undefined = 41
    const resolveForkAtSeq = vi.fn(() => currentSeq)

    const { getByRole } = renderBranchAction({
      store,
      hostFork: () => ({ fork: forkSpy }),
      openSession,
      actionsReveal: 'hover',
      messageId: 'm-early',
      resolveForkAtSeq,
    })
    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    expect(ntrButton.hasAttribute('data-unavailable')).toBe(false)
    expect(ntrButton.getAttribute('aria-disabled')).toBeNull()
    expect(tooltipOf(ntrButton)).toBe('从此回复分支（基于历史上下文新开会话）')

    currentSeq = 42
    await act(async () => { fireEvent.click(ntrButton) })
    expect(forkSpy).toHaveBeenCalledWith({ sessionId: 'chat-1', increaseTitle: true, atSeq: 42 })
    expect(calls).toEqual([
      { endpoint: 'session/chat-fork-adopt', payload: { dshSessionId: 'chat-1-child', parentDshSessionId: 'chat-1', mode: 'portable', reason: 'history' } },
    ])
    expect(openSession).toHaveBeenCalledWith('chat-1-child')
  })

  it('earlier historical turn without resolveForkAtSeq or with undefined/non-integer seq fails closed (notTail)', async () => {
    for (const resolveForkAtSeq of [undefined, () => undefined, () => -1, () => 1.5] as const) {
      const store = createTestStore()
      await store.loadChatSessions('chat-1')
      const { getByRole, unmount } = renderBranchAction({
        store,
        hostFork: () => resolveHostFork(new MockHostSessionsService()),
        actionsReveal: 'hover',
        resolveForkAtSeq,
      })
      const ntrButton = getByRole('button', { name: '在新对话中分支' })
      expect(ntrButton.getAttribute('aria-disabled')).toBe('true')
      expect(tooltipOf(ntrButton)).toBe('仅可从已完成轮次的最后一条消息分支')
      unmount()
    }
  })

  it('earlier historical turn fails closed cleanly on click when atSeq vanishes at click time', async () => {
    const store = createTestStore()
    await store.loadChatSessions('chat-1')
    const forkSpy = vi.fn(async () => 'should-not-happen')
    const openSession = vi.fn()
    let currentSeq: number | undefined = 41
    const { getByRole } = renderBranchAction({
      store,
      hostFork: () => ({ fork: forkSpy }),
      openSession,
      actionsReveal: 'hover',
      messageId: 'm-early',
      resolveForkAtSeq: () => currentSeq,
    })
    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    expect(ntrButton.getAttribute('aria-disabled')).toBeNull()
    currentSeq = undefined
    await act(async () => { fireEvent.click(ntrButton) })
    expect(forkSpy).not.toHaveBeenCalled()
    expect(openSession).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('无法定位该回复的分支切点')
  })

  it('earlier historical turn with host data-unavailable stays disabled (notTail) even when atSeq exists', async () => {
    const store = createTestStore()
    await store.loadChatSessions('chat-1')
    const { getByRole } = renderBranchAction({
      store,
      hostFork: () => resolveHostFork(new MockHostSessionsService()),
      actionsReveal: 'hover',
      hostUnavailable: true,
      resolveForkAtSeq: () => 42,
    })
    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    expect(ntrButton.getAttribute('aria-disabled')).toBe('true')
  })

  it('tail with unsupported agent is enabled (readyUnsupported) and sends portable handoff with reason unsupported', async () => {
    let adoptPayload: unknown
    const store = createTestStore({
      rows: [{ agentId: 'codebuddy', sessionId: 'acp-1', fork: { supported: false, reason: 'unsupported' } }],
      onCall: (_endpoint, payload) => {
        adoptPayload = payload
        return { mode: 'portable', reason: 'unsupported' }
      },
    })
    await store.loadChatSessions('chat-1')
    const forkSpy = vi.fn(async (options: { sessionId: string; atSeq?: number; increaseTitle?: boolean }) => `${options.sessionId}-child`)
    const openSession = vi.fn()
    const { getByRole } = renderBranchAction({
      store,
      hostFork: () => ({ fork: forkSpy }),
      openSession,
      messageId: 'm-tail',
      resolveForkAtSeq: () => 50,
    })
    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    expect(ntrButton.hasAttribute('data-unavailable')).toBe(false)
    expect(tooltipOf(ntrButton)).toBe('在新对话中分支（基于历史上下文新开会话）')

    await act(async () => { fireEvent.click(ntrButton) })
    expect(forkSpy).toHaveBeenCalledWith({ sessionId: 'chat-1', increaseTitle: true, atSeq: 50 })
    expect(adoptPayload).toEqual({ dshSessionId: 'chat-1-child', parentDshSessionId: 'chat-1', mode: 'portable', reason: 'unsupported' })
    expect(openSession).toHaveBeenCalledWith('chat-1-child')
  })

  it('tail on a released session is enabled (readyReleased) and sends portable handoff with reason released', async () => {
    let adoptPayload: unknown
    const store = createTestStore({
      rows: [{ agentId: 'pi', sessionId: 'acp-1', released: true, fork: { supported: false, reason: 'released' } }],
      onCall: (_endpoint, payload) => {
        adoptPayload = payload
        return { mode: 'portable', reason: 'released' }
      },
    })
    await store.loadChatSessions('chat-1')
    const forkSpy = vi.fn(async (options: { sessionId: string; atSeq?: number; increaseTitle?: boolean }) => `${options.sessionId}-child`)
    const openSession = vi.fn()
    const { getByRole } = renderBranchAction({
      store,
      hostFork: () => ({ fork: forkSpy }),
      openSession,
    })
    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    expect(ntrButton.hasAttribute('data-unavailable')).toBe(false)
    expect(tooltipOf(ntrButton)).toBe('在新对话中分支（会话已休眠，基于历史上下文新开会话）')

    await act(async () => { fireEvent.click(ntrButton) })
    // No resolveForkAtSeq -> omit atSeq so the host defaults to its latest completed turn.
    expect(forkSpy).toHaveBeenCalledWith({ sessionId: 'chat-1', increaseTitle: true })
    expect(adoptPayload).toEqual({ dshSessionId: 'chat-1-child', parentDshSessionId: 'chat-1', mode: 'portable', reason: 'released' })
    expect(openSession).toHaveBeenCalledWith('chat-1-child')
  })

  it('busy state disables clicking and shows the busy tooltip even on the tail', async () => {
    const store = createTestStore({
      rows: [{ agentId: 'pi', sessionId: 'acp-1', fork: { supported: false, reason: 'busy' } }],
    })
    await store.loadChatSessions('chat-1')
    const { getByRole } = renderBranchAction({
      store,
      hostFork: () => resolveHostFork(new MockHostSessionsService()),
    })
    const ntrButton = getByRole('button', { name: '在新对话中分支' })
    expect(ntrButton.getAttribute('aria-disabled')).toBe('true')
    expect(tooltipOf(ntrButton)).toBe('当前轮次结束后才能分叉')
  })
})

describe('resolveHostFork', () => {
  it('prefers uiWorkspace.forkSession with (sessionId, undefined, { atSeq }) when present', async () => {
    const forkSession = vi.fn(async (sessionId: string) => `${sessionId}-ws-child`)
    const sessionsFork = vi.fn(async () => 'sessions-child')
    const face = resolveHostFork({ fork: sessionsFork }, { forkSession })
    expect(face).toBeDefined()

    const child = await face!.fork({ sessionId: 'chat-1', increaseTitle: true, atSeq: 33 })
    expect(child).toBe('chat-1-ws-child')
    expect(forkSession).toHaveBeenCalledWith('chat-1', undefined, { atSeq: 33 })
    expect(sessionsFork).not.toHaveBeenCalled()

    await face!.fork({ sessionId: 'chat-1', increaseTitle: true })
    expect(forkSession).toHaveBeenLastCalledWith('chat-1', undefined, undefined)
  })

  it('uses uiWorkspace.forkSession even when sessions.fork is absent, else falls back to bound sessions.fork', async () => {
    const forkSession = vi.fn(async () => 'ws-child')
    expect(resolveHostFork(undefined, { forkSession })).toBeDefined()
    expect(await resolveHostFork(undefined, { forkSession })!.fork({ sessionId: 'x' })).toBe('ws-child')

    const sessions = {
      marker: 'bound',
      fork(options: { sessionId: string; increaseTitle?: boolean; atSeq?: number }) {
        void this.marker
        expect(this.marker).toBe('bound')
        return Promise.resolve({ options })
      },
    }
    const face = resolveHostFork(sessions, { forkSession: 'not-a-function' })
    const result = await face!.fork({ sessionId: 's1', increaseTitle: true, atSeq: 7 }) as { options: Record<string, unknown> }
    expect(result.options).toEqual({ sessionId: 's1', increaseTitle: true, atSeq: 7 })

    const noAtSeq = await face!.fork({ sessionId: 's1', increaseTitle: true }) as { options: Record<string, unknown> }
    expect('atSeq' in noAtSeq.options).toBe(false)
    expect(resolveHostFork({}, {})).toBeUndefined()
  })
})

describe('resolveTurnCutSeq', () => {
  function fakeUiConversation(turns: unknown, opts: { useArray?: boolean } = {}): unknown {
    const snapshot = opts.useArray
      ? { timeline: { turns } }
      : { timeline: { turns: new Map((turns as Array<{ id: string }>).map((t, i) => [i, t])) } }
    return {
      binding: (id: string) => id === 'chat-1'
        ? { target: (t: string) => t === 'chat' ? { getSnapshot: () => snapshot } : undefined }
        : undefined,
    }
  }

  it('returns tail.seq (or turn.end.seq fallback) for the turn matching messageId', () => {
    const turns = [
      {
        data: { get: () => ({ seq: 12, closing: { finalNode: { messageId: 'm1' } } }) },
        end: { seq: 13 },
      },
      {
        data: { get: () => ({ seq: undefined, closing: { finalNode: { messageId: 'm2' } } }) },
        end: { seq: 27 },
      },
    ]
    expect(resolveTurnCutSeq(fakeUiConversation(turns), 'chat-1', 'm1')).toBe(12)
    expect(resolveTurnCutSeq(fakeUiConversation(turns), 'chat-1', 'm2')).toBe(27)
    expect(resolveTurnCutSeq(fakeUiConversation(turns, { useArray: true }), 'chat-1', 'm2')).toBe(27)
  })

  it('returns undefined for missing messageId, missing service, or non-matching messageId (never matches null messageId)', () => {
    const turns = [
      { data: { get: () => ({ seq: 10, closing: null }) } },
      { data: { get: () => ({ seq: 20, closing: { finalNode: { messageId: 'm1' } } }) } },
    ]
    expect(resolveTurnCutSeq(fakeUiConversation(turns), 'chat-1', undefined)).toBeUndefined()
    expect(resolveTurnCutSeq(fakeUiConversation(turns), 'chat-1', 'other')).toBeUndefined()
    expect(resolveTurnCutSeq(fakeUiConversation(turns), 'other-chat', 'm1')).toBeUndefined()
    expect(resolveTurnCutSeq(undefined, 'chat-1', 'm1')).toBeUndefined()
    expect(resolveTurnCutSeq(null, 'chat-1', 'm1')).toBeUndefined()
    expect(resolveTurnCutSeq({}, 'chat-1', 'm1')).toBeUndefined()
  })

  it('returns undefined on malformed snapshots and negative or non-integer seq', () => {
    expect(resolveTurnCutSeq({ binding: () => { throw new Error('boom') } }, 'chat-1', 'm1')).toBeUndefined()
    const convFor = (turn: unknown) => ({
      binding: () => ({ target: () => ({ getSnapshot: () => ({ timeline: { turns: new Map([[1, turn]]) } }) }) }),
    })
    expect(resolveTurnCutSeq(convFor(null), 'chat-1', 'm1')).toBeUndefined()
    expect(resolveTurnCutSeq(convFor({}), 'chat-1', 'm1')).toBeUndefined()
    expect(resolveTurnCutSeq(convFor({ data: {} }), 'chat-1', 'm1')).toBeUndefined()
    for (const seq of ['x', -1, 1.25, Number.NaN]) {
      expect(resolveTurnCutSeq(convFor({ data: { get: () => ({ seq, closing: { finalNode: { messageId: 'm1' } } }) } }), 'chat-1', 'm1')).toBeUndefined()
    }
  })
})

describe('localized host message-action selectors', () => {
  const acpUiSource = readFileSync(resolve(process.cwd(), 'src/client/acp-style.ts'), 'utf8')
  const nonBranchLabels = [
    '有问题的回答', '取消标记',
    'Bad response', 'Remove rating',
    '良い回答', '悪い回答', '評価を取り消す',
    'buena respuesta', 'Mala respuesta', 'Eliminar calificación',
    'Bonne réponse', 'Mauvaise réponse', 'Supprimer la note',
    'Gute Resonanz', 'Schlechte Reaktion', 'Bewertung entfernen',
    'Хороший ответ', 'Плохой ответ', 'Удалить оценку',
    'Boa resposta', 'Resposta ruim', 'Remover avaliação',
  ]

  it('keeps acp-style.ts hiding rules aligned with all 8 host locales and shared label exports', () => {
    for (const label of HOST_BRANCH_LABELS) {
      expect(acpUiSource).toContain(`html[data-ntr-acp] [data-turn-tail] button[aria-label="${label}"]:not([data-ntr-branch])`)
    }
    for (const label of [...HOST_LIKE_LABELS, ...nonBranchLabels]) {
      expect(acpUiSource).toContain(`html[data-ntr-acp] [data-turn-tail] button[aria-label="${label}"]`)
    }
  })
})

