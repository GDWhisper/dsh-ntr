/**
 * The sidebar session menu's "release the ACP process" action.
 *
 * DSH's session row menu (right-click and the row's "…" button share one
 * popup) is assembled from structured `contextMenus` contributions: every
 * built-in row — pin, rename, read state, fork, copy id, archive — registers
 * one, and a contribution that resolves to no actions contributes no row. This
 * module registers the plugin's own contribution for the `session` target and
 * decides visibility from the browser's session snapshot alone: a row appears
 * only while the conversation has a LIVE ACP session, so a native conversation
 * (which never has one) can never be offered an ACP release.
 *
 * The gesture is the same process-scoped park the idle timer and the archive
 * release already perform (`session/chat-release` → `releaseAll`), so the
 * conversation stays resumable through `session/load`; the host answers why
 * when it refuses (work in flight, no reload capability).
 */

import { createElement } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionView } from '../protocol.ts'
import { NTR_GLYPH_PATHS } from './settings-nav-icon.ts'
import { ensureAcpStyle } from './acp-style.ts'
import type { AcpStore, UiState } from './store.ts'

/** The host's `contextMenus` service, narrowed to what this contribution uses. */
export interface SessionMenuFace {
  register(contribution: SessionReleaseContribution): () => void
  notify(text: string, success?: boolean): void
}

/** The captured row identity the host hands every `session` contribution. */
interface SessionTarget {
  readonly sessionId: string
}

/** One structured contribution for the shared session menu. */
interface SessionReleaseContribution {
  readonly id: string
  readonly target: 'session'
  readonly order: number
  resolve(target: SessionTarget, signal: AbortSignal): readonly SessionMenuAction[]
}

/** The subset of the host's action shape this row uses. */
interface SessionMenuAction {
  readonly id: string
  readonly label: string
  readonly failureLabel?: string
  readonly icon?: { readonly key: string }
  /** Render in the menu's pinned footer, alongside archive. */
  readonly afterContent?: boolean
  readonly run?: () => void | Promise<void>
}

/** Structural view of the host's keyed `contextMenu.icon` slot (declared by its menu overlay). */
interface IconSlots {
  readonly inject?: (slot: string, factory: () => () => void) => () => void
  readonly register?: (meta: Record<string, unknown>, component: unknown) => () => void
}

export const SESSION_RELEASE_MENU_ID = 'dsh-ntr.session-release'
/** Icon key registered into the host's `contextMenu.icon` keyed slot. */
export const SESSION_RELEASE_ICON_KEY = 'dsh-ntr.release'
/**
 * Between "在应用中打开" (500) and "归档会话" (600), inside the host's pinned
 * footer group (`afterContent: true`) so release and archive share one box.
 */
export const SESSION_RELEASE_MENU_ORDER = 550

/** The NTR open-frame N logo, in the menu icon's `currentColor` idiom (constraint 34). */
function NtrReleaseIcon() {
  return createElement('svg', {
    viewBox: '0 0 24 24',
    fill: 'none',
    'data-ntr-logo': '1',
    'aria-hidden': 'true',
  },
    createElement('path', {
      d: NTR_GLYPH_PATHS.shell, stroke: 'currentColor', strokeWidth: 2.0,
      strokeLinecap: 'round', strokeLinejoin: 'round',
    }),
    createElement('path', {
      d: NTR_GLYPH_PATHS.n, stroke: 'currentColor', strokeWidth: 2.2,
      strokeLinecap: 'round', strokeLinejoin: 'round',
    }),
    createElement('rect', {
      x: NTR_GLYPH_PATHS.core.x, y: NTR_GLYPH_PATHS.core.y,
      width: NTR_GLYPH_PATHS.core.size, height: NTR_GLYPH_PATHS.core.size,
      rx: NTR_GLYPH_PATHS.core.rx,
      transform: `rotate(45 ${NTR_GLYPH_PATHS.core.cx} ${NTR_GLYPH_PATHS.core.cy})`,
      fill: 'currentColor',
    }),
  )
}

/** The store face this feature reads (an `AcpStore` satisfies it). */
export type SessionReleaseStore = Pick<AcpStore, 'getSnapshot' | 'label' | 'releaseChatSession'>

/** The live ACP sessions serving one DSH conversation — the release opportunity. */
export function liveAcpSessionsFor(sessions: readonly SessionView[], dshSessionId: string): SessionView[] {
  return sessions.filter(session =>
    session.dshSessionId === dshSessionId && session.released !== true && session.closed !== true)
}

/**
 * Whether the release row belongs on this conversation. An empty answer is
 * the normal answer: no ACP session ever ran here, every one is already parked,
 * or an older host half does not report `dshSessionId` (and then nothing can be
 * released through this row anyway).
 */
export function sessionReleaseVisible(ui: Pick<UiState, 'sessions'>, sessionId: string): boolean {
  return liveAcpSessionsFor(ui.sessions, sessionId).length > 0
}

/**
 * Register the contribution once the host's `contextMenus` service is present.
 *
 * The service is optional by design: a host that composes no shared context
 * menu has nothing to contribute to, so the plugin contributes nothing rather
 * than failing to load. `ctx.inject` waits for a late-arriving service and
 * disposes the child scope (and with it the registration) with this bundle.
 */
export function installSessionReleaseMenu(ctx: Context, acp: SessionReleaseStore): void {
  // The menu overlay declares `contextMenu.icon` as a keyed slot. Register our
  // NTR glyph there so the release row gets the same host-sized, token-tinted
  // icon treatment as the built-in rows; a host without that slot simply gets
  // the row without an icon.
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => {
      ensureAcpStyle()
      const slots = (ctx as unknown as { slots?: IconSlots }).slots
      if (typeof slots?.inject !== 'function' || typeof slots.register !== 'function') return () => {}
      const register = slots.register.bind(slots)
      return slots.inject('contextMenu.icon', () =>
        register({ name: 'contextMenu.icon', key: SESSION_RELEASE_ICON_KEY }, NtrReleaseIcon))
    }, 'dsh-ntr: session release menu icon')
  }
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['contextMenus'], (injected: Context) => {
    const menus = (injected as unknown as { contextMenus?: SessionMenuFace }).contextMenus
    if (menus === undefined || typeof menus.register !== 'function') return
    injected.effect(() => menus.register({
      id: SESSION_RELEASE_MENU_ID,
      target: 'session',
      order: SESSION_RELEASE_MENU_ORDER,
      resolve: target => resolveSessionRelease(menus, acp, target.sessionId),
    }), 'dsh-ntr: session release menu')
  })
}

/**
 * The actions one opened row contributes: one row while something is live,
 * nothing otherwise. Synchronous on purpose — the shared popup waits for every
 * contribution to settle before it opens, so a host round-trip here would
 * delay (and, past its resolution budget, fail) the whole menu.
 */
export function resolveSessionRelease(
  menus: Pick<SessionMenuFace, 'notify'>,
  acp: SessionReleaseStore,
  sessionId: string,
): readonly SessionMenuAction[] {
  if (!sessionReleaseVisible(acp.getSnapshot(), sessionId)) return []
  return [{
    id: 'release',
    label: acp.label('释放 ACP 进程', 'Release ACP process'),
    failureLabel: acp.label('释放 ACP 进程失败', 'Failed to release the ACP process'),
    icon: { key: SESSION_RELEASE_ICON_KEY },
    afterContent: true,
    run: () => releaseFromMenu(menus, acp, sessionId),
  }]
}

/** Run the gesture and say what the host answered — success or the reason it refused. */
async function releaseFromMenu(
  menus: Pick<SessionMenuFace, 'notify'>,
  acp: SessionReleaseStore,
  sessionId: string,
): Promise<void> {
  const status = await acp.releaseChatSession(sessionId)
  switch (status) {
    case 'released':
      menus.notify(acp.label(
        '已释放 ACP 进程；下一条消息会自动恢复。',
        'ACP process released; your next message resumes it.',
      ), true)
      return
    case 'busy':
      menus.notify(acp.label(
        'agent 正在工作，没有释放。',
        'The agent is still working; nothing was released.',
      ))
      return
    case 'no-resume':
      menus.notify(acp.label(
        '该 agent 不支持恢复会话，释放会丢失上下文，已取消。',
        'This agent cannot reload sessions, so releasing would lose the conversation; nothing was released.',
      ))
      return
    case 'none':
      menus.notify(acp.label(
        '没有可释放的 ACP 进程。',
        'There is no live ACP process to release.',
      ))
      return
    default:
      menus.notify(acp.label(
        '当前宿主不支持释放 ACP 进程。',
        'This host does not support releasing an ACP process.',
      ))
  }
}
