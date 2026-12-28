/**
 * Native-looking context meter and click-open occupancy card.
 *
 * Dimensions, menu material and ring geometry mirror the host's ContextMeter.
 * Placement uses the plugin's measured popup hook rather than CSS anchor
 * positioning, so the card stays tethered on older browsers and WebViews too.
 * ACP reports only total used/size, so there are no breakdown rows or colours.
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
.ntr-acp-meter-panel { position: fixed; z-index: 1100; box-sizing: border-box; width: min(264px, calc(100vw - 24px)); max-width: calc(100vw - 24px); max-height: calc(100dvh - 12px - max(12px, var(--dsh-frame-overlay-top, 12px))); min-height: 0; margin: 0; padding: 12px; overflow-x: hidden; overflow-y: auto; border: 0; border-radius: var(--dsw-radius-lg, 10px); background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #fff)); backdrop-filter: var(--dsw-menu-backdrop-filter, none); --dsw-elevation-stroke-color: var(--dsw-alias-border-l1, #d1d5db); box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(0, 0, 0, 0.18)); color: var(--dsw-alias-label-secondary, #6b7280); font-size: 12px; line-height: 20px; cursor: default; --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2, #d1d5db); --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2, #9ca3af); }
.ntr-acp-meter-header { display: flex; align-items: center; gap: 6px; }
.ntr-acp-meter-headline { color: var(--dsw-alias-label-tertiary, #9ca3af); }
.ntr-acp-meter-headline:empty { display: none; }
.ntr-acp-meter-reading { color: var(--dsw-alias-label-primary, #111827); font-weight: 500; }
.ntr-acp-meter-figures { margin-left: auto; color: var(--dsw-alias-label-primary, #111827); font-weight: 500; font-variant-numeric: tabular-nums; }
.ntr-acp-meter-bar { display: flex; gap: 1px; height: 4px; margin: 10px 0 12px; overflow: hidden; border-radius: 999px; corner-shape: round; background: var(--dsw-alias-interactive-bg-hover, #0000000d); }
.ntr-acp-meter-segment { flex: none; min-width: 2px; height: 100%; border-radius: 1px; background: var(--dsw-alias-label-tertiary, #9ca3af); }
`
