/**
 * Test stand-in for the host's `@deepseek-ai/dsh-client-ui-primitives` (see
 * vitest.config.ts): the real module lives in the shell's runtime module
 * table, so tests bind a structural stub — the Tooltip renders its children
 * plus the label inline (so fixed tooltip copy can be asserted verbatim) and
 * the icons are empty markers, which is all the branch action's tests need to
 * observe. All three branch-icon names exist here (the real host generations
 * each carry only some — see branch-action.tsx), so the default pick resolves
 * to `IconBranchOutline16`.
 */
import { createElement, type ReactNode } from 'react'

export function IconBranchOutline16(): null {
  return null
}

export function IconBranchOutlineRegular(): null {
  return null
}

export function IconBranchOutlineMedium(): null {
  return null
}

// Native select kit glyphs: structural in unit tests (layout is CSS-tested),
// so empty markers are enough for the composer specs to observe their seats.
export function IconChevronDownOutlineRegular(): null {
  return null
}

export function IconChevronRightOutlineRegular(): null {
  return null
}

export function IconCheckOutlineRegular(): null {
  return null
}

export function IconCloseFillRegular(): null {
  return null
}

// Permission glyphs: structural only in unit tests (the components are
// asserted by their seats, not their artwork).
export function PermissionIconReadOnlyRegular(): null {
  return null
}

export function PermissionIconWorkspaceWriteRegular(): null {
  return null
}

export function PermissionIconFullAccessRegular(): null {
  return null
}

export function PermissionIconAutoReviewRegular(): null {
  return null
}

export function Tooltip(props: { label?: unknown; side?: unknown; children: ReactNode }): ReactNode {
  return createElement(
    'span',
    { 'data-tooltip-stub': '' },
    props.children,
    typeof props.label === 'string' ? createElement('span', { 'data-tooltip-label': '' }, props.label) : null,
  )
}
