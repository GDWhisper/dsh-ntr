/**
 * The press affordance of a CLICKABLE composer tag, and the stylesheet that
 * draws it.
 *
 * WHAT IT IS: a nameplate that does something when clicked (today only an agy
 * tag, which opens the account-usage card) has to say so before the click.
 * This module owns that answer end to end: hovering lifts and enlarges the
 * nameplate and gives it one damped swing, a press dips it, buzzes and asks the
 * device for a short haptic pulse, and it keeps an outer ring for as long as its
 * card is open. A tag with no `onClick` gets NONE of it — a plate that swings
 * when it cannot be clicked teaches the wrong thing.
 *
 * THE CLICK TARGET NEVER MOVES. The chip is the fixed hit area and paints
 * nothing; every transform below lands on `.ntr-acp-tag-face`, the inner
 * `pointer-events: none` carrier that holds both the painted plate and the
 * label — so the nameplate moves as one body and the hit area cannot follow it.
 * A swing or a press that moved the chip would drag the hit area — and the
 * `:hover` that drives it — around with it, which is how a hover starts
 * flickering and a click starts missing.
 *
 * WHY NOT PURE CSS: an animation hung on `:hover` / `:active` is cut dead the
 * moment the pointer leaves, so the two keyframe animations are replayed from a
 * class plus a timer. The states themselves use the individual `scale` /
 * `translate` / `filter` properties, which compose with `transform` instead of
 * replacing it. Both animations step aside while `is-forming` owns the carrier's
 * `animation`, and the halo's own animation lives on the plate's face, so
 * nothing here overwrites the lock hand-off or the breathing halo.
 *
 * WHY A MODULE OF ITS OWN: `acp-ui.tsx` and `session-controls.tsx` both sit on
 * the file-size ratchet, and a style block plus a two-handler hook is a
 * self-contained concern — the same reason `acp-mobile-style.ts` holds the
 * responsive rules. `TAG_AFFORDANCE_STYLE` is appended to `acp-ui.tsx`'s
 * `STYLE`, so these rules come last and win the equal-specificity ties against
 * the halo.
 */

import { useCallback, useEffect, useRef } from 'react'
import type { RefObject } from 'react'

/** Keep in step with the `ntr-acp-tag-swing` keyframes. */
export const TAG_SWING_MS = 520
/** Keep in step with the `ntr-acp-tag-buzz` keyframes. */
export const TAG_BUZZ_MS = 220

type TagAnim = 'is-swing' | 'is-buzz'

const TAG_ANIM_MS: Record<TagAnim, number> = { 'is-swing': TAG_SWING_MS, 'is-buzz': TAG_BUZZ_MS }

export interface TagAffordance {
  ref: RefObject<HTMLSpanElement | null>
  onPointerEnter: () => void
  onPointerDown: () => void
}

/**
 * The handlers a clickable tag's span wears. `clickable` mirrors the chip's
 * `onClick`: false adds no class at all, so a static plate stays inert. Every
 * timer is cleared on unmount, and re-triggering restarts the animation rather
 * than queueing a second one.
 */
export function useTagAffordance(clickable: boolean): TagAffordance {
  const ref = useRef<HTMLSpanElement>(null)
  const timers = useRef(new Map<TagAnim, ReturnType<typeof setTimeout>>())
  const stop = useCallback((anim: TagAnim) => {
    ref.current?.classList.remove(anim)
    const pending = timers.current.get(anim)
    if (pending !== undefined) clearTimeout(pending)
    timers.current.delete(anim)
  }, [])
  const play = useCallback((anim: TagAnim) => {
    const node = ref.current
    if (node === null) return
    stop(anim)
    void node.offsetWidth // restart the animation instead of ignoring the re-trigger
    node.classList.add(anim)
    timers.current.set(anim, setTimeout(() => { node.classList.remove(anim) }, TAG_ANIM_MS[anim]))
  }, [stop])
  useEffect(() => () => {
    for (const timer of timers.current.values()) clearTimeout(timer)
    timers.current.clear()
  }, [])
  const onPointerEnter = useCallback(() => { if (clickable) play('is-swing') }, [clickable, play])
  const onPointerDown = useCallback(() => {
    if (!clickable) return
    // A press supersedes a running swing: both own the carrier's `animation`, so
    // leaving the swing on would let its timer cut the buzz short and restart it.
    stop('is-swing')
    play('is-buzz')
    // Haptics where the platform has them. A desktop browser has no `vibrate`,
    // so the visual buzz is the whole answer there.
    navigator.vibrate?.(12)
  }, [clickable, play, stop])
  return { ref, onPointerEnter, onPointerDown }
}

export const TAG_AFFORDANCE_STYLE = `
/* ---- Clickable composer tag: press affordance ---- */
/* Every rule here ends at .ntr-acp-tag-face: the chip stays the fixed hit area
   and the face is the only thing that moves. The pivot is the plate's left hang
   point and it is declared ONCE, on the resting face — scaling and swinging
   must share it, or the class the swing timer removes at the end would move the
   origin back to the centre and the still-scaled plate would jump a few pixels
   sideways (a real defect, fixed by keeping the origin unconditional). */
.ntr-acp-tag.is-clickable > .ntr-acp-chip > .ntr-acp-tag-face {
  transform-origin: 14px 50%;
  transition: scale 180ms cubic-bezier(0.2, 0.9, 0.3, 1.2), translate 180ms ease-out, filter 180ms linear;
}
.ntr-acp-tag.is-clickable:hover > .ntr-acp-chip > .ntr-acp-tag-face {
  scale: 1.05;
  translate: 0 -1px;
  filter: drop-shadow(0 4px 8px color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 30%, transparent));
}
.ntr-acp-tag.is-clickable:active > .ntr-acp-chip > .ntr-acp-tag-face { scale: 0.96; translate: 0 1px; transition-duration: 70ms; }
.ntr-acp-tag.is-clickable:not(.is-forming).is-swing > .ntr-acp-chip > .ntr-acp-tag-face { animation: ntr-acp-tag-swing 520ms cubic-bezier(0.36, 0.07, 0.19, 0.97) both; }
.ntr-acp-tag.is-clickable:not(.is-forming).is-buzz > .ntr-acp-chip > .ntr-acp-tag-face { animation: ntr-acp-tag-buzz 220ms linear both; }
/* The card is open: the outer ring stays for as long as it is. */
.ntr-acp-tag.is-clickable.is-open > .ntr-acp-chip > .ntr-acp-tag-face {
  outline: 2px solid color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 35%, transparent);
  outline-offset: 2px;
}
@keyframes ntr-acp-tag-swing {
  0% { rotate: 0deg; } 20% { rotate: 3.5deg; } 45% { rotate: -2.2deg; } 70% { rotate: 1.1deg; } 100% { rotate: 0deg; }
}
@keyframes ntr-acp-tag-buzz {
  0% { translate: 0 0; } 12% { translate: -2px 0; } 28% { translate: 2px 0; } 44% { translate: -1.5px 0; } 60% { translate: 1.2px 0; } 76% { translate: -0.7px 0; } 100% { translate: 0 0; }
}
@media (prefers-reduced-motion: reduce) {
  /* Nothing moves, but a clickable plate must still read as pressable: the
     shared hover wash is gone, so the glow and the open ring carry it alone. */
  .ntr-acp-tag.is-clickable > .ntr-acp-chip > .ntr-acp-tag-face { transition: none; }
  .ntr-acp-tag.is-clickable:hover > .ntr-acp-chip > .ntr-acp-tag-face,
  .ntr-acp-tag.is-clickable:active > .ntr-acp-chip > .ntr-acp-tag-face { scale: none; translate: none; }
  .ntr-acp-tag.is-clickable:not(.is-forming).is-swing > .ntr-acp-chip > .ntr-acp-tag-face,
  .ntr-acp-tag.is-clickable:not(.is-forming).is-buzz > .ntr-acp-chip > .ntr-acp-tag-face { animation: none; }
}
`
