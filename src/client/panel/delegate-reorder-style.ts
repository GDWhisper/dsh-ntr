/*
 * Reorder affordance for the delegation cards (`delegate-reorder.tsx`).
 * Appended by panel/styles.ts after the shared card rules so these layout
 * tweaks win without growing that warning-band file; every color is a host
 * alias token (or --ntr-accent) with no theme selector of its own.
 */
export const DELEGATE_REORDER_STYLE = `
.dwa-acc-head { gap: 8px; }
.dwa-acc-grip { flex: none; display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; width: 24px; height: 32px; margin-left: 4px; padding: 0; border: 0; border-radius: var(--ntr-radius-sm); background: transparent; color: var(--ntr-muted); cursor: grab; touch-action: none; -webkit-user-select: none; user-select: none; }
.dwa-acc-grip + .dwa-acc-toggle { padding-left: 4px; }
@media (hover: hover) {
  .dwa-acc-grip:hover { background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: var(--dsw-alias-label-primary, #111827); }
}
.dwa-acc-grip:focus-visible { outline: 2px solid var(--ntr-accent); outline-offset: -2px; background: var(--dsw-alias-bg-layer-2, #f3f4f6); }
.dwa-acc-grip:active { cursor: grabbing; }
.dwa-default-list > .dwa-preference-block { position: relative; }
.dwa-default-list > .dwa-preference-block.is-dragging { opacity: 0.55; }
.dwa-default-list > .dwa-preference-block.is-drop-before::before,
.dwa-default-list > .dwa-preference-block.is-drop-after::after { content: ''; position: absolute; left: 0; right: 0; height: 3px; background: var(--ntr-accent); pointer-events: none; z-index: 2; }
.dwa-default-list > .dwa-preference-block.is-drop-before::before { top: 0; }
.dwa-default-list > .dwa-preference-block.is-drop-after::after { bottom: 0; }
.dwa-default-list > .dwa-preference-block:has(.dwa-acc-grip:focus-visible) { outline: 2px solid var(--ntr-accent); outline-offset: 1px; }
`
