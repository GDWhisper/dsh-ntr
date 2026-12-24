// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcpBranchAction, HOST_BRANCH_LABELS, HOST_LIKE_LABELS, resolveHostFork } from '../src/client/branch-action.tsx'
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

  async fork(options: { sessionId: string; increaseTitle?: boolean }) {
    // Reproduces DSH host's implementation requirement:
    // accessing `this.list.getSnapshot()`
    const snapshot = this.list.getSnapshot()
    if (!snapshot || snapshot.length === 0) throw new Error('no session in list')
    return `${options.sessionId}-child`
  }
}

function createTestStore() {
  return new AcpStore(async (_channel, endpoint, payload) => {
    if (endpoint === 'session/chat-list') {
      return {
        ok: true,
        value: {
          sessions: [{ sessionId: 'acp-1', agentId: 'pi', fork: { supported: true } }],
          acpMode: true,
        },
      }
    }
    if (endpoint === 'session/chat-fork-adopt') {
      return { ok: true, value: { done: true } }
    }
    return { ok: true, value: {} }
  }, zh => zh)
}

function renderBranchAction(options: {
  store: AcpStore
  hostFork?: () => AcpHostForkFace | undefined
  openSession?: (id: string) => void
  actionsReveal?: string
  hostUnavailable?: boolean
  hostBranchLabel?: string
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

  const props: AcpChatInjected & { sessionId: string } = {
    sessionId: 'chat-1',
    acp: options.store,
    faceFor: () => undefined,
    hostFork: options.hostFork,
    openSession: options.openSession,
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

