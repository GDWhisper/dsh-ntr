/**
 * Side-cascade geometry for the advisor model row's thinking-level menu.
 *
 * The cascade opens on the right of the row and flips to its left when the
 * right edge would leave the visible viewport; the result is clamped on both
 * axes, including the visual viewport offsets used while zoomed or while an
 * on-screen keyboard shrinks the page. Kept pure so the edge cases are easy
 * to test without a browser layout engine.
 */
export interface AdvisorEffortMenuPlacement {
  left: number
  top: number
}

export interface AdvisorEffortViewport {
  width: number
  height: number
  offsetLeft?: number
  offsetTop?: number
}

const MARGIN = 8
const GAP = 6

export function placeAdvisorEffortMenu(
  row: { left: number; right: number; top: number },
  menu: { width: number; height: number },
  viewport: AdvisorEffortViewport,
): AdvisorEffortMenuPlacement {
  const vx = viewport.offsetLeft ?? 0
  const vy = viewport.offsetTop ?? 0
  const minLeft = vx + MARGIN
  const maxLeft = Math.max(minLeft, vx + viewport.width - menu.width - MARGIN)
  const preferred = row.right + GAP + menu.width <= vx + viewport.width - MARGIN
    ? row.right + GAP
    : row.left - menu.width - GAP
  const left = Math.min(Math.max(minLeft, preferred), maxLeft)
  let top = row.top
  if (top + menu.height > vy + viewport.height - MARGIN) {
    top = vy + viewport.height - menu.height - MARGIN
  }
  return { left, top: Math.max(vy + MARGIN, top) }
}
