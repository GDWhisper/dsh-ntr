/**
 * Native-looking context meter and click-open occupancy card.
 *
 * Dimensions, menu material and ring geometry mirror the host's ContextMeter.
 * Placement uses the plugin's measured popup hook rather than CSS anchor
 * positioning, so the card stays tethered on older browsers and WebViews too.
 * ACP reports only total used/size, so there are no breakdown rows or colours.
 * Agents that publish a discrete context-window config option (CodeBuddy
 * `context_window`, Qoder `contextWindow`) also get a slider footer below a
 * hairline divider.
 */
export const CONTEXT_METER_STYLE = `
.ntr-acp-meter { display: inline-flex; flex: none; }
.ntr-acp-meter-trigger { display: inline-flex; align-items: center; gap: 6px; flex: none; padding: 1px 8px; border: none; border-radius: var(--dsw-radius-sm, 6px); outline: none; background: transparent; color: var(--dsw-alias-label-tertiary, #9ca3af); font-family: inherit; font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); font-variant-numeric: tabular-nums; line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); white-space: nowrap; cursor: pointer; }
.ntr-acp-meter-trigger[aria-expanded="true"] { background: var(--dsw-alias-interactive-bg-hover, #0000000d); color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-meter-trigger:focus-visible { box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb)); }
@media (hover: hover) {
  .ntr-acp-meter-trigger:hover { background: var(--dsw-alias-interactive-bg-hover, #0000000d); color: var(--dsw-alias-label-secondary, #6b7280); }
}
.ntr-acp-meter-track { fill: none; stroke: var(--dsw-alias-border-l3, #e5e7eb); stroke-width: 2; }
.ntr-acp-meter-fill { fill: none; stroke: var(--dsw-alias-label-tertiary, #9ca3af); stroke-width: 2; stroke-linecap: round; }
.ntr-acp-meter-panel { position: fixed; z-index: 1100; box-sizing: border-box; width: min(280px, calc(100vw - 24px)); max-width: calc(100vw - 24px); max-height: calc(100dvh - 12px - max(12px, var(--dsh-frame-overlay-top, 12px))); min-height: 0; margin: 0; padding: 14px; overflow-x: hidden; overflow-y: auto; border: 0; border-radius: var(--dsw-radius-lg, 12px); background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #fff)); backdrop-filter: var(--dsw-menu-backdrop-filter, none); --dsw-elevation-stroke-color: var(--dsw-alias-border-l1, #d1d5db); box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(0, 0, 0, 0.18)); color: var(--dsw-alias-label-secondary, #6b7280); font-size: 12px; line-height: 20px; cursor: default; --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2, #d1d5db); --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2, #9ca3af); }
.ntr-acp-meter-header { display: flex; align-items: center; gap: 6px; }
.ntr-acp-meter-headline { color: var(--dsw-alias-label-tertiary, #9ca3af); }
.ntr-acp-meter-headline:empty { display: none; }
.ntr-acp-meter-reading { color: var(--dsw-alias-label-primary, #111827); font-weight: 500; font-variant-numeric: tabular-nums; }
.ntr-acp-meter-figures { margin-left: auto; color: var(--dsw-alias-label-primary, #111827); font-weight: 500; font-variant-numeric: tabular-nums; }
.ntr-acp-meter-bar { display: flex; gap: 1px; height: 5px; margin: 10px 0 2px; overflow: hidden; border-radius: 999px; corner-shape: round; background: var(--dsw-alias-interactive-bg-hover, #0000000d); }
.ntr-acp-meter-segment { flex: none; min-width: 2px; height: 100%; border-radius: 999px; background: var(--dsw-alias-label-tertiary, #9ca3af); }
.ntr-acp-meter-budget { margin-top: 12px; padding-top: 12px; border-top: 0.5px solid var(--dsw-alias-border-l2, #e5e7eb); }
.ntr-acp-meter-budget-label { margin-bottom: 10px; text-align: center; color: var(--dsw-alias-label-primary, #111827); font-size: 13px; line-height: 18px; font-weight: 500; font-variant-numeric: tabular-nums; }
.ntr-acp-meter-slider { position: relative; height: 28px; }
.ntr-acp-meter-slider.is-busy { opacity: 0.6; }
.ntr-acp-meter-range { position: absolute; inset: 0; z-index: 2; width: 100%; height: 100%; margin: 0; opacity: 0; touch-action: pan-y; cursor: pointer; }
.ntr-acp-meter-range[aria-disabled="true"] { cursor: default; }
.ntr-acp-meter-slider-track { position: relative; width: 100%; height: 28px; border-radius: 999px; corner-shape: round; overflow: hidden; background: var(--dsw-alias-interactive-bg-hover, #0000000d); }
.ntr-acp-meter-range:focus-visible + .ntr-acp-meter-slider-track { box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb)); }
.ntr-acp-meter-slider-fill { position: absolute; top: 0; bottom: 0; left: 0; min-width: 28px; border-radius: 999px; corner-shape: round; background: var(--dsw-alias-state-success-primary, #10b981); transition: width 120ms ease; }
.ntr-acp-meter-slider-dot { position: absolute; top: 50%; width: 6px; height: 6px; border-radius: 50%; corner-shape: round; transform: translate(-50%, -50%); background: var(--dsw-alias-border-l1, #d1d5db); pointer-events: none; }
.ntr-acp-meter-slider-dot.is-filled { background: rgba(255, 255, 255, 0.55); }
.ntr-acp-meter-slider-thumb { position: absolute; top: 50%; z-index: 1; box-sizing: border-box; width: 24px; height: 24px; border-radius: 50%; corner-shape: round; transform: translate(-50%, -50%); background: #ffffff; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2), 0 0 0 0.5px rgba(0, 0, 0, 0.08); pointer-events: none; transition: left 120ms ease, transform 120ms ease; }
.ntr-acp-meter-slider.is-dragging .ntr-acp-meter-slider-fill,
.ntr-acp-meter-slider.is-dragging .ntr-acp-meter-slider-thumb { transition: none; }
@media (hover: hover) {
  .ntr-acp-meter-slider:not(.is-busy):hover .ntr-acp-meter-slider-thumb { transform: translate(-50%, -50%) scale(1.05); }
}
.ntr-acp-meter-budget-ticks { position: relative; height: 16px; margin-top: 6px; color: var(--dsw-alias-label-tertiary, #9ca3af); font-size: 11px; line-height: 16px; font-variant-numeric: tabular-nums; }
.ntr-acp-meter-budget-ticks > span { position: absolute; top: 0; transform: translateX(-50%); white-space: nowrap; }
.ntr-acp-meter-budget-ticks > span.is-start { left: 0; min-width: 28px; text-align: center; transform: none; }
.ntr-acp-meter-budget-ticks > span.is-end { right: 0; min-width: 28px; text-align: center; transform: none; }
.ntr-acp-meter-budget-ticks > span.is-active { color: var(--dsw-alias-label-secondary, #6b7280); font-weight: 500; }
.ntr-acp-meter-error { margin-top: 6px; color: var(--dsw-alias-state-error-primary, #ef4444); font-size: 11px; line-height: 16px; }
@media (prefers-reduced-motion: reduce) {
  .ntr-acp-meter-slider-fill,
  .ntr-acp-meter-slider-thumb { transition: none; }
}
`
