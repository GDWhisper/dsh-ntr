/**
 * Pure popup geometry for the composer pickers, in viewport coordinates.
 *
 * The native DSH model / permission selectors dock their popup to the trigger
 * with CSS anchor positioning. This plugin cannot use the host's anchor
 * plumbing (the seats are rendered through a different slot tree), so the
 * popup is portaled to the body and positioned with this one pure function —
 * the same right-edge/above-first geometry the native menus use. Geometry is
 * separated from DOM measurement so the rule stays testable without a browser.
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
 * Place a popup whose right edge follows the trigger's right edge, above the
 * trigger when there is room and below it otherwise, then clamp it inside the
 * viewport. Matches the native menus' reading order: the last row stays under
 * the control that opened it.
 *
 * @param trigger - trigger rectangle in viewport coordinates.
 * @param menu - measured popup size.
 * @param viewport - visible viewport (defaults carry no offset).
 * @param gap - distance between trigger and popup.
 * @returns the popup's fixed-position `left` / `top`.
 */
export function placePopup(
  trigger: PopupTriggerRect,
  menu: PopupSize,
  viewport: PopupViewport,
  gap = 8,
): { x: number; y: number } {
  const vx = viewport.offsetLeft ?? 0
  const vy = viewport.offsetTop ?? 0
  const x = Math.min(
    Math.max(vx + gap, trigger.right - menu.width),
    Math.max(vx + gap, vx + viewport.width - menu.width - gap),
  )
  const above = trigger.top - menu.height - gap
  let y = above >= vy + gap ? above : trigger.bottom + gap
  if (y + menu.height > vy + viewport.height - gap) {
    y = Math.max(vy + gap, vy + viewport.height - menu.height - gap)
  }
  return { x, y }
}
