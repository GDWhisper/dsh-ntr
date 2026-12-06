/**
 * Real-looking host primitives for the screenshot bundle. The runtime module
 * table is not present in a standalone page, so the fixture aliases the host
 * package to these SVGs; the production bundle still loads the host's own.
 */
import type { ReactNode } from 'react'

interface IconProps { className?: string; size?: number }

function svg(path: string, props: IconProps, viewBox = '0 0 16 16'): ReactNode {
  return (
    <svg
      viewBox={viewBox}
      width={props.size ?? 16}
      height={props.size ?? 16}
      className={props.className}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  )
}

export function IconChevronDownOutlineRegular(props: IconProps): ReactNode {
  return svg('M3.5 6 8 10.5 12.5 6', props)
}

export function IconChevronRightOutlineRegular(props: IconProps): ReactNode {
  return svg('M6 3.5 10.5 8 6 12.5', props)
}

export function IconCheckOutlineRegular(props: IconProps): ReactNode {
  return svg('M3 8.5 6.5 12 13 4.5', props)
}

export function IconCloseFillRegular(props: IconProps): ReactNode {
  return svg('M4 4l8 8M12 4l-8 8', props)
}

/** The native permission selector's semantic glyphs, drawn as the host's
 *  currentColor marks (lock / pencil-square / unlocked / sparkle-eye). */
export function PermissionIconReadOnlyRegular(props: IconProps): ReactNode {
  return svg('M8 3.2c-2.1 0-3.8 1.7-3.8 3.8v1.2H4v1.5h1.2v3.1H3.8v1.5h8.4v-1.5H11V9.7h1.2V8.2H11V7c0-2.1-1.7-3.8-3.8-3.8Zm-2.3 5h4.6v1.2H5.7V8.2Zm1.2-1.5V7c0-1.2 1-2.2 2.2-2.2s2.2 1 2.2 2.2v1.2H6.9Z', props)
}

export function PermissionIconWorkspaceWriteRegular(props: IconProps): ReactNode {
  return svg('M3.5 6.5h9v5h-9v-5Zm1.5 1.5v2h6V8H5Zm7.8-4.6 2.6 2.6-4.9 4.9-3 .4.4-3 4.9-4.9Z', props)
}

export function PermissionIconFullAccessRegular(props: IconProps): ReactNode {
  return svg('M8 3.2c-2.1 0-3.8 1.7-3.8 3.8v1.2H4v1.5h1.2v3.1H3.8v1.5h8.4v-1.5H11V9.7h1.2V8.2H11V7c0-2.1-1.7-3.8-3.8-3.8Zm2.2 4.2H5.8V7c0-1.2 1-2.2 2.2-2.2s2.2 1 2.2 2.2v1.4Z', props)
}

export function PermissionIconAutoReviewRegular(props: IconProps): ReactNode {
  return svg('M8 2.5 9.4 5l2.8.4-2 2 .5 2.8L8 8.9l-2.7 1.3.5-2.8-2-2L6.6 5 8 2.5Zm0 10.2 1.2 2.1 2.4.4-1.7 1.7.4 2.4L8 18.1l-2.3 1.2.4-2.4-1.7-1.7 2.4-.4L8 12.7Z', props)
}

export function Tooltip(props: { children?: ReactNode }): ReactNode {
  return props.children ?? null
}
