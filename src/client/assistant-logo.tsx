/**
 * Shared logo renderer for all NTR Assistant surfaces.
 *
 * Switches between the 3-color animated `NtrBrandMark` (`'animated'`, default)
 * and the monochrome `currentColor` open-frame N glyph (`'minimal'`, matching
 * the settings nav icon). Both variants honor an explicit `size` via width,
 * height, and inline style so stale stylesheets cannot blow up small icons.
 */
import { useSyncExternalStore } from 'react'
import { NtrBrandMark } from './panel/brand-mark.tsx'
import { NTR_GLYPH_PATHS } from './settings-nav-icon.ts'
import type { AssistantLogoStyle } from '../protocol/assistant.ts'

const visibilityListeners = new Set<() => void>()

function handleVisibilityChange(): void {
  for (const listener of [...visibilityListeners]) listener()
}

function subscribePageHidden(listener: () => void): () => void {
  if (typeof document === 'undefined') return () => {}
  if (visibilityListeners.size === 0) {
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }
  visibilityListeners.add(listener)
  return () => {
    visibilityListeners.delete(listener)
    if (visibilityListeners.size === 0) {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }
}

function readPageHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden === true
}

/** Shared `document.hidden` subscription so assistant animations pause off-screen without duplicate listeners. */
export function usePageHidden(): boolean {
  return useSyncExternalStore(subscribePageHidden, readPageHidden, () => false)
}

export interface AssistantLogoProps {
  style?: AssistantLogoStyle
  size?: number
}

export function AssistantLogo({ style = 'animated', size }: AssistantLogoProps) {
  const pageHidden = usePageHidden()
  if (style === 'minimal') {
    const dim = size ?? 24
    return (
      <svg
        className="ntr-asst-logo-minimal"
        width={dim}
        height={dim}
        viewBox="0 0 24 24"
        fill="none"
        style={size === undefined ? undefined : { width: size, height: size }}
        data-ntr-logo="1"
        aria-hidden="true"
      >
        <path
          d={NTR_GLYPH_PATHS.shell}
          stroke="currentColor"
          strokeWidth={2.0}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={NTR_GLYPH_PATHS.n}
          stroke="currentColor"
          strokeWidth={2.2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <rect
          x={NTR_GLYPH_PATHS.core.x}
          y={NTR_GLYPH_PATHS.core.y}
          width={NTR_GLYPH_PATHS.core.size}
          height={NTR_GLYPH_PATHS.core.size}
          rx={NTR_GLYPH_PATHS.core.rx}
          transform={`rotate(45 ${NTR_GLYPH_PATHS.core.cx} ${NTR_GLYPH_PATHS.core.cy})`}
          fill="currentColor"
        />
      </svg>
    )
  }
  return <NtrBrandMark size={size} paused={pageHidden} />
}
