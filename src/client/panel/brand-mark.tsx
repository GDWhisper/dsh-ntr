/**
 * Animated 3-color brand mark for the NTR settings page header.
 *
 * Uses the same expanded open-frame N geometry as `icon.svg` (36x36 viewBox,
 * defaulting to 36x36 when `size` is omitted, no masks or ids so multiple mounts never collide).
 * Each of the three shapes (shell frame, inner N, floating diamond core) holds
 * its distinct brand color (#4D6BFE blue, #7C3AED violet, #06B6D4 cyan) for
 * 24% of the 6s cycle and shifts cleanly over 9.33% (0.56s) in sync with each
 * 90-degree diamond turn around (27.2, 9.4). Under `prefers-reduced-motion:
 * reduce`, both animations stop on the static 3-color resting state.
 */

const BRAND_MARK_CSS = `
.dwa-brand-mark { width: 36px; height: 36px; flex: none; display: block; }
.dwa-brand-mark .ntr-bm-shell { stroke: #4D6BFE; animation: ntr-bm-stroke 6s ease-in-out infinite; }
.dwa-brand-mark .ntr-bm-n { stroke: #7C3AED; animation: ntr-bm-stroke 6s ease-in-out -2s infinite; }
.dwa-brand-mark .ntr-bm-core { fill: #06B6D4; animation: ntr-bm-fill 6s ease-in-out -4s infinite; }
.dwa-brand-mark .ntr-bm-core-spin {
  transform-box: view-box;
  transform-origin: 27.2px 9.4px;
  animation: ntr-bm-spin 6s ease-in-out infinite;
}
@keyframes ntr-bm-stroke {
  0%, 24% { stroke: #4D6BFE; }
  33.33%, 57.33% { stroke: #7C3AED; }
  66.67%, 90.67% { stroke: #06B6D4; }
  100% { stroke: #4D6BFE; }
}
@keyframes ntr-bm-fill {
  0%, 24% { fill: #4D6BFE; }
  33.33%, 57.33% { fill: #7C3AED; }
  66.67%, 90.67% { fill: #06B6D4; }
  100% { fill: #4D6BFE; }
}
@keyframes ntr-bm-spin {
  0%, 24% { transform: rotate(0deg); }
  33.33%, 57.33% { transform: rotate(90deg); }
  66.67%, 90.67% { transform: rotate(180deg); }
  100% { transform: rotate(270deg); }
}
.dwa-brand-mark.is-paused .ntr-bm-shell,
.dwa-brand-mark.is-paused .ntr-bm-n,
.dwa-brand-mark.is-paused .ntr-bm-core,
.dwa-brand-mark.is-paused .ntr-bm-core-spin { animation-play-state: paused; }
@media (prefers-reduced-motion: reduce) {
  .dwa-brand-mark .ntr-bm-shell,
  .dwa-brand-mark .ntr-bm-n,
  .dwa-brand-mark .ntr-bm-core,
  .dwa-brand-mark .ntr-bm-core-spin { animation: none; }
}
`

/** Decorative 3-color shifting open-frame N mark with a gently turning diamond core. */
export function NtrBrandMark({ size, paused = false }: { size?: number; paused?: boolean } = {}) {
  const dim = size ?? 36
  return (
    <svg
      className={`dwa-brand-mark${paused ? ' is-paused' : ''}`}
      width={dim}
      height={dim}
      viewBox="0 0 36 36"
      fill="none"
      style={size === undefined ? undefined : { width: size, height: size }}
      aria-hidden="true"
    >
      <style>{BRAND_MARK_CSS}</style>
      <path
        className="ntr-bm-shell"
        d="M16 5.5 H10.5 A6 6 0 0 0 4.5 11.5 V25.5 A6 6 0 0 0 10.5 31.5 H24.5 A6 6 0 0 0 30.5 25.5 V19.2"
        strokeWidth="3.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        className="ntr-bm-n"
        d="M11.6 25 V12.6 L23.0 25 V17.2"
        strokeWidth="3.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <g className="ntr-bm-core-spin">
        <rect
          className="ntr-bm-core"
          x="22.6"
          y="4.8"
          width="9.2"
          height="9.2"
          rx="2.3"
          transform="rotate(45 27.2 9.4)"
        />
      </g>
    </svg>
  )
}
