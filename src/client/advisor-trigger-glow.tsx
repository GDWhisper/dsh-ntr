/**
 * The advisor header trigger's reviewing border glow. A tiny wrapper around
 * the host-matched bead controller: the glow spans mount with the trigger
 * (AdvisorPanel renders null until its session state exists) and the
 * controller's lifetime follows theirs.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createBorderGlowController, type BorderGlowController } from './advisor-glow.ts'

export const ADVISOR_GLOW_HEAD_CLASS = 'ntr-advisor-glow-head'
export const ADVISOR_GLOW_TAIL_CLASS = 'ntr-advisor-glow-tail'

/** Whether the user asked for reduced motion; unlike the host hook this never assumes a media-query service. */
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => (
    typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ))
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = (): void => { setReduced(query.matches) }
    update()
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', update)
      return () => { query.removeEventListener('change', update) }
    }
    // Older WebViews only expose the deprecated MediaQueryList listener API.
    if (typeof query.addListener === 'function') {
      query.addListener(update)
      return () => { query.removeListener(update) }
    }
    return
  }, [])
  return reduced
}

/** The two spans the shared border-glow controller animates; render inside the trigger button. */
export function AdvisorTriggerGlow({ active }: { active: boolean }): ReactNode {
  const reducedMotion = usePrefersReducedMotion()
  const glowRef = useRef<HTMLSpanElement>(null)
  const trackRef = useRef<HTMLSpanElement>(null)
  const controller = useRef<BorderGlowController | null>(null)

  useEffect(() => {
    const glow = glowRef.current
    const track = trackRef.current
    if (glow === null || track === null) return
    const created = createBorderGlowController(glow, track, {
      head: ADVISOR_GLOW_HEAD_CLASS,
      tail: ADVISOR_GLOW_TAIL_CLASS,
    })
    controller.current = created
    return () => {
      created.dispose()
      controller.current = null
    }
  }, [])

  useEffect(() => {
    controller.current?.setActive(active && !reducedMotion, reducedMotion)
  }, [active, reducedMotion])

  return (
    <span ref={glowRef} className="ntr-advisor-panel-glow" aria-hidden="true">
      <span ref={trackRef} className="ntr-advisor-panel-glow-track" />
    </span>
  )
}
