/**
 * NTR empty-hero backdrop (`conversation.hero.frame` HOC layer).
 *
 * Paints the currently selected ACP agent's icon as a soft, interactive
 * particle cloud behind the blank welcome screen — matching the lifecycle of
 * the host's official PixelWhale (`hero === true` only, unmounted once the
 * conversation enters the active phase). Registered at `order: -1` with its own
 * id so the React tree depth stays stable and normal chats never remount or
 * lose the official whale.
 */
import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import type { AcpStore, UiState } from './store.ts'
import { ensureAcpStyle, useUi } from './acp-ui.tsx'
import { effectiveDefault } from './route-reasoning.ts'
import { boundSession, lockedAgentOf, routeAgentId } from './session-controls.tsx'
import { createHeroParticleEngine } from './hero-particles-engine.ts'
import type { HeroParticleEngine, HeroParticleSource } from './hero-particles-engine.ts'

export const HERO_FRAME_SLOT = 'conversation.hero.frame'
export const HERO_PARTICLES_ID = 'ntr-agent-particles'
export const HERO_PARTICLES_ACTIVE_ATTR = 'data-ntr-hero-particles-active'

/**
 * Resolve the agent icon source to render behind the blank NTR hero screen.
 *
 * Reuses the exact same precedence as the composer (`lockedAgentOf` →
 * `routeAgentId` with `effectiveDefault`) so the backdrop always names the
 * agent the next message will reach. Returns `undefined` outside confirmed NTR
 * mode or when no agent is resolved yet.
 */
export function resolveHeroParticleSource(ui: UiState): HeroParticleSource | undefined {
  const staged = ui.stagedSession
  if (staged === undefined || !staged.isAcp) return undefined
  const sessionId = staged.sessionId
  const bound = boundSession(ui, sessionId)
  const lockedTo = lockedAgentOf(ui.chatLockedAgent[sessionId], bound, ui.chatPendingLock?.[sessionId])
  const agentId = lockedTo ?? routeAgentId(ui.chatBoundAgent[sessionId], bound, ui.agents, effectiveDefault(ui))
  if (agentId === undefined) return undefined
  const agent = ui.agents.find(item => item.id === agentId)
  const title = agent?.title
  const icon = agent?.icon?.trim() || undefined
  return {
    key: `${agentId}\u0000${title ?? ''}\u0000${icon ?? ''}`,
    agentId,
    title,
    icon,
  }
}

export interface NtrHeroParticlesProps {
  hero: boolean
  children: ReactNode
  acp: AcpStore
}

export function NtrHeroParticles(props: NtrHeroParticlesProps): ReactNode {
  ensureAcpStyle()
  const ui = useUi(props.acp)
  const backdrop = ui.heroBackdrop
  const source = props.hero && backdrop.enabled ? resolveHeroParticleSource(ui) : undefined
  const active = source !== undefined
  const sourceKey = source?.key
  const sourceAgentId = source?.agentId
  const sourceTitle = source?.title
  const sourceIcon = source?.icon

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const engineRef = useRef<HeroParticleEngine | undefined>(undefined)

  useEffect(() => {
    if (!active) return
    const canvas = canvasRef.current
    if (canvas === null) return
    // Suppress the official PixelWhale only while a particle canvas actually
    // mounts, so an empty roster or cold boot before agents/list keeps the whale.
    const root = typeof document !== 'undefined' ? document.documentElement : undefined
    root?.setAttribute(HERO_PARTICLES_ACTIVE_ATTR, '')
    const engine = createHeroParticleEngine(canvas, backdrop)
    engineRef.current = engine

    // Track host light/dark and same-scheme custom theme switches without
    // hard-injecting `theme`; engine.refreshTheme deduplicates unchanged ink.
    let observer: MutationObserver | undefined
    if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
      observer = new MutationObserver(() => { engine.refreshTheme() })
      observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style'] })
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-ds-theme-source'] })
    }

    return () => {
      observer?.disconnect()
      engine.dispose()
      engineRef.current = undefined
      root?.removeAttribute(HERO_PARTICLES_ACTIVE_ATTR)
    }
  }, [active])

  useEffect(() => {
    if (!active) return
    engineRef.current?.setOptions(backdrop)
  }, [active, backdrop.enabled, backdrop.style, backdrop.size, backdrop.density, backdrop.motion])

  useEffect(() => {
    if (!active || sourceKey === undefined) return
    engineRef.current?.setSource({
      key: sourceKey,
      agentId: sourceAgentId,
      title: sourceTitle,
      icon: sourceIcon,
    })
  }, [active, sourceKey, sourceAgentId, sourceTitle, sourceIcon])

  return (
    <div className="ntr-hero-frame">
      {active && (
        <canvas
          ref={canvasRef}
          className="ntr-hero-particles"
          data-ntr-hero-particles=""
          data-backdrop-style={backdrop.style}
          data-agent-id={sourceAgentId ?? ''}
          aria-hidden="true"
        />
      )}
      {props.children}
    </div>
  )
}
