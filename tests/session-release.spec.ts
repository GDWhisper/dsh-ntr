/**
 * The sidebar session menu's release row (browser half): visibility from the
 * session snapshot alone, the contribution's identity, and the copy each host
 * verdict produces.
 */

import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { ChatReleaseStatus, SessionView } from '../src/protocol.ts'
import { SESSION_RELEASE_MENU_STYLE } from '../src/client/acp-style.ts'
import {
  installSessionReleaseMenu,
  liveAcpSessionsFor,
  resolveSessionRelease,
  sessionReleaseVisible,
  SESSION_RELEASE_ICON_KEY,
  SESSION_RELEASE_MENU_ID,
  SESSION_RELEASE_MENU_ORDER,
  type SessionReleaseStore,
} from '../src/client/session-release.ts'

function session(overrides: Partial<SessionView> = {}): SessionView {
  return {
    sessionId: 'acp-1',
    agentId: 'codebuddy',
    acpSessionId: 'acp-1',
    cwd: '/work',
    running: false,
    closed: false,
    seq: 0,
    ...overrides,
  }
}

function storeWith(sessions: readonly SessionView[], status: ChatReleaseStatus = 'released'): SessionReleaseStore & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    getSnapshot: () => ({ sessions }) as never,
    label: (zh: string) => zh,
    releaseChatSession: async (dshSessionId: string) => {
      calls.push(dshSessionId)
      return status
    },
  }
}

describe('session release menu', () => {
  it('only sees live ACP sessions of THIS conversation', () => {
    const live = session({ dshSessionId: 'chat-1' })
    const other = session({ sessionId: 'acp-2', acpSessionId: 'acp-2', dshSessionId: 'chat-2' })
    const released = session({ sessionId: 'acp-3', acpSessionId: 'acp-3', dshSessionId: 'chat-1', released: true })
    const closed = session({ sessionId: 'acp-4', acpSessionId: 'acp-4', dshSessionId: 'chat-1', closed: true })
    // An `/acp`-RPC session has no conversation; an older host half reports no
    // `dshSessionId` at all. Neither can be released through a chat row.
    const rpcOnly = session({ sessionId: 'acp-5', acpSessionId: 'acp-5' })
    const sessions = [live, other, released, closed, rpcOnly]
    expect(liveAcpSessionsFor(sessions, 'chat-1')).toEqual([live])
    expect(sessionReleaseVisible({ sessions }, 'chat-1')).toBe(true)
    expect(sessionReleaseVisible({ sessions }, 'chat-2')).toBe(true)
    expect(sessionReleaseVisible({ sessions: [released, closed, rpcOnly] }, 'chat-1')).toBe(false)
    expect(sessionReleaseVisible({ sessions: [] }, 'chat-1')).toBe(false)
  })

  it('contributes no row for a native conversation and one row while a process is live', () => {
    const notify = vi.fn()
    const menus = { notify }
    expect(resolveSessionRelease(menus, storeWith([]), 'chat-1')).toEqual([])
    expect(resolveSessionRelease(menus, storeWith([session({ dshSessionId: 'chat-1', released: true })]), 'chat-1')).toEqual([])

    const actions = resolveSessionRelease(menus, storeWith([session({ dshSessionId: 'chat-1' })]), 'chat-1')
    expect(actions).toHaveLength(1)
    expect(actions[0]).toMatchObject({
      id: 'release',
      label: '释放 ACP 进程',
      failureLabel: '释放 ACP 进程失败',
      icon: { key: SESSION_RELEASE_ICON_KEY },
      afterContent: true,
    })
  })

  it('shares archive’s pinned footer box (between open-in-app 500 and archive 600) with the NTR logo', () => {
    // Built-in orders: fork 300, copy-id 450, open-in-app 500, archive 600.
    expect(SESSION_RELEASE_MENU_ORDER).toBeGreaterThan(500)
    expect(SESSION_RELEASE_MENU_ORDER).toBeLessThan(600)
    // Archive declares `separatorBefore`; hide only that divider when our logo row precedes it.
    expect(SESSION_RELEASE_MENU_STYLE).toContain('svg[data-ntr-logo]')
    expect(SESSION_RELEASE_MENU_STYLE).toContain('[role="separator"]')
    expect(SESSION_RELEASE_MENU_STYLE).toContain('display: none')
  })

  it('reports what the host answered, success and every refusal', async () => {
    const cases: Array<[ChatReleaseStatus, string, boolean]> = [
      ['released', '已释放 ACP 进程；下一条消息会自动恢复。', true],
      ['busy', 'agent 正在工作，没有释放。', false],
      ['no-resume', '该 agent 不支持恢复会话，释放会丢失上下文，已取消。', false],
      ['none', '没有可释放的 ACP 进程。', false],
      ['unsupported', '当前宿主不支持释放 ACP 进程。', false],
    ]
    for (const [status, text, success] of cases) {
      const notify = vi.fn()
      const store = storeWith([session({ dshSessionId: 'chat-1' })], status)
      const action = resolveSessionRelease({ notify }, store, 'chat-1')[0]
      expect(action).toBeDefined()
      await action.run?.()
      expect(store.calls).toEqual(['chat-1'])
      expect(notify).toHaveBeenCalledWith(text, ...(success ? [true] as const : [] as const))
    }
  })

  it('propagates a transport failure so the host menu can show its failure label', async () => {
    const store: SessionReleaseStore = {
      getSnapshot: () => ({ sessions: [session({ dshSessionId: 'chat-1' })] }) as never,
      label: (zh: string) => zh,
      releaseChatSession: async () => { throw new Error('offline') },
    }
    const action = resolveSessionRelease({ notify: vi.fn() }, store, 'chat-1')[0]
    await expect(action.run?.()).rejects.toThrow('offline')
  })

  it('registers one structured contribution once the host service is available', () => {
    const registered: Array<{
      id: string
      target: string
      order: number
      resolve(target: { sessionId: string }, signal: AbortSignal): unknown
    }> = []
    let unregistered = false
    const menus = {
      register: (contribution: (typeof registered)[number]) => {
        registered.push(contribution)
        return () => { unregistered = true }
      },
      notify: vi.fn(),
    }
    const disposers: Array<() => void> = []
    const ctx = {
      inject: (_deps: string[], callback: (injected: unknown) => void) => {
        callback({
          contextMenus: menus,
          effect: (fn: () => () => void) => {
            const dispose = fn()
            disposers.push(dispose)
            return dispose
          },
        })
      },
    } as unknown as Context
    installSessionReleaseMenu(ctx, storeWith([session({ dshSessionId: 'chat-1' })]))
    expect(registered).toHaveLength(1)
    expect(registered[0]).toMatchObject({
      id: SESSION_RELEASE_MENU_ID,
      target: 'session',
      order: SESSION_RELEASE_MENU_ORDER,
    })
    // The contribution lives in the injected fiber: unloading the plugin must
    // withdraw it, not leave a dead menu row behind.
    disposers[0]?.()
    expect(unregistered).toBe(true)
    // A host without the shared menu service contributes nothing, and one
    // without `ctx.inject` at all must not fail the bundle.
    installSessionReleaseMenu({} as Context, storeWith([]))
  })

  it('registers the monochrome NTR logo in the keyed contextMenu.icon slot', () => {
    const registered: Array<{ meta: Record<string, unknown>; component: () => unknown }> = []
    let disposed = false
    const slots = {
      inject: (slot: string, factory: () => () => void) => {
        if (slot !== 'contextMenu.icon') throw new Error(`unexpected slot ${slot}`)
        return factory()
      },
      register: (meta: Record<string, unknown>, component: () => unknown) => {
        registered.push({ meta, component })
        return () => { disposed = true }
      },
    }
    let effectCleanup: (() => void) | undefined
    const ctx = {
      effect: (fn: () => () => void) => { effectCleanup = fn(); return () => {} },
      slots,
      inject: () => {},
    } as unknown as Context
    installSessionReleaseMenu(ctx, storeWith([]))
    expect(registered).toHaveLength(1)
    expect(registered[0].meta).toEqual({ name: 'contextMenu.icon', key: SESSION_RELEASE_ICON_KEY })
    const svg = registered[0].component() as {
      props: { viewBox?: string; children?: Array<{ props: Record<string, unknown> }> }
    }
    expect(svg.props.viewBox).toBe('0 0 24 24')
    expect(svg.props.children?.map(child => child.props.stroke ?? child.props.fill)).toEqual([
      'currentColor', 'currentColor', 'currentColor',
    ])
    effectCleanup?.()
    expect(disposed).toBe(true)
    // Older hosts without the keyed slot still load cleanly.
    installSessionReleaseMenu({ effect: (fn: () => () => void) => fn() } as unknown as Context, storeWith([]))
  })
})
