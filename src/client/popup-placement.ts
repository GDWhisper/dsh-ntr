/**
 * Pure popup geometry for portaled plugin surfaces, in viewport coordinates.
 *
 * The native DSH selectors dock their popup to the trigger with CSS anchor
 * positioning. This plugin cannot use the host's anchor plumbing (the seats are
 * rendered through a different slot tree), so popups are portaled to the body
 * and positioned with this one pure function. Which trigger edge they follow is
 * per-surface and must match the native counterpart: the composer's trailing
 * pickers hang their right edge off the trigger, the context meter's card hangs
 * its left edge off the ring. Geometry is separated from DOM measurement so the
 * rule stays testable without a browser.
 */

/** The trigger's viewport rectangle (the four edges, not x/y plus size). */
export interface PopupTriggerRect {
  left: number
  right: number
  top: number
  bottom: number
}

/** The popup's measured size. */
export interface PopupSize {
  width: number
  height: number
}

/** The layout viewport (optionally with a visual-viewport offset). */
export interface PopupViewport {
  width: number
  height: number
  offsetLeft?: number
  offsetTop?: number
}

/**
 * Which trigger edge the popup follows horizontally. The native surfaces split
 * by where they sit: the composer's trailing pickers (model, permission) hang
 * their RIGHT edge off the trigger, while the context meter's card hangs its
 * LEFT edge off the ring and grows rightward.
 */
export type PopupAlign = 'start' | 'end'

/** Vertical side preference relative to the trigger (`above` is the default). */
export type PopupSide = 'above' | 'below'

/** Options of {@link placePopup}. */
export interface PopupPlacementOptions {
  /** Distance between trigger and popup, in px. */
  gap?: number
  /** Edge the popup follows; `end` (the default) is right-to-right. */
  align?: PopupAlign
  /** Vertical side to prefer before flipping; `above` matches composer pickers. */
  side?: PopupSide
}

/**
 * Place a popup whose chosen horizontal edge follows the same trigger edge,
 * above the trigger when there is room and below it otherwise, then clamp it
 * inside the viewport. Matches the native surfaces' reading order: the last row
 * stays under the control that opened it.
 *
 * @param trigger - trigger rectangle in viewport coordinates.
 * @param menu - measured popup size.
 * @param viewport - visible viewport (defaults carry no offset).
 * @param options - gap and the trigger edge to follow.
 * @returns the popup's fixed-position `left` / `top`.
 */
export function placePopup(
  trigger: PopupTriggerRect,
  menu: PopupSize,
  viewport: PopupViewport,
  options: PopupPlacementOptions = {},
): { x: number; y: number } {
  const gap = options.gap ?? 8
  const vx = viewport.offsetLeft ?? 0
  const vy = viewport.offsetTop ?? 0
  const preferred = options.align === 'start' ? trigger.left : trigger.right - menu.width
  const x = Math.min(
    Math.max(vx + gap, preferred),
    Math.max(vx + gap, vx + viewport.width - menu.width - gap),
  )
  const above = trigger.top - menu.height - gap
  const below = trigger.bottom + gap
  let y = options.side === 'below'
    ? (below + menu.height <= vy + viewport.height - gap ? below : (above >= vy + gap ? above : below))
    : (above >= vy + gap ? above : below)
  if (y + menu.height > vy + viewport.height - gap) {
    y = Math.max(vy + gap, vy + viewport.height - menu.height - gap)
  }
  return { x, y }
}
