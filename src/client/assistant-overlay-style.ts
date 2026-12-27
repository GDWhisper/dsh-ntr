/**
 * Scoped stylesheet for the assistant sidebar trailing badge, floating orb,
 * chat-first quick popover, responsive breakpoints, coarse-pointer targets,
 * and reduced-motion rules. Kept separate from `assistant-style.ts` so both
 * stay comfortably under the file-size warning threshold.
 */

const STYLE_ATTR = 'data-dsh-ntr-style'
const STYLE_ID = 'assistant-overlay'

const ASSISTANT_OVERLAY_CSS = `
/* Sidebar nav icon (NTR logo scaled to host icon size) */
.ntr-asst-nav-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.ntr-asst-nav-icon > .dwa-brand-mark,
.ntr-asst-nav-icon > .ntr-asst-logo-minimal {
  width: 100%;
  height: 100%;
}

.ntr-asst-logo-minimal {
  display: block;
  flex: none;
}

/* Sidebar trailing badge */
.ntr-asst-nav-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  color: var(--dsw-alias-label-primary-foreground, #fff);
  background: var(--dsw-alias-state-business-primary, #3f66e6);
}

.ntr-asst-nav-badge.is-attention { background: var(--dsw-alias-state-warn-primary, #b25e00); }
.ntr-asst-nav-badge.is-failed { background: var(--dsw-alias-state-error-primary, #c93b37); }
.ntr-asst-nav-badge.is-finished { background: var(--dsw-alias-state-success-primary, #1f7a4c); }

.ntr-asst-nav-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--dsw-alias-state-business-primary, #3f66e6);
}

.ntr-asst-nav-dot.is-attention { background: var(--dsw-alias-state-warn-primary, #b25e00); }
.ntr-asst-nav-dot.is-failed { background: var(--dsw-alias-state-error-primary, #c93b37); }
.ntr-asst-nav-dot.is-finished { background: var(--dsw-alias-state-success-primary, #1f7a4c); }
.ntr-asst-nav-dot.is-running {
  animation: ntr-asst-pulse 1.8s ease-in-out infinite;
}

/* Floating orb and chat-first popover */
.ntr-asst-overlay-root {
  position: fixed;
  inset: 0;
  z-index: 960;
  pointer-events: none;
}

.ntr-asst-orb {
  position: fixed;
  width: 48px;
  height: 48px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.14));
  background: var(--dsw-alias-bg-layer-1, #fff);
  box-shadow: var(--dsw-elevation-prominent, 0 8px 24px rgba(0, 0, 0, 0.16));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  pointer-events: auto;
  touch-action: none;
  user-select: none;
}

.ntr-asst-orb:active {
  cursor: grabbing;
}

.ntr-asst-orb:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3f66e6));
  outline-offset: 2px;
}

.ntr-asst-orb > .dwa-brand-mark,
.ntr-asst-orb > .ntr-asst-logo-minimal {
  width: 26px;
  height: 26px;
  pointer-events: none;
}

.ntr-asst-orb > .ntr-asst-logo-minimal {
  color: var(--dsw-alias-label-primary, #1f2329);
}

.ntr-asst-orb-badge {
  position: absolute;
  top: -3px;
  right: -3px;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  line-height: 18px;
  text-align: center;
  color: var(--dsw-alias-label-primary-foreground, #fff);
  background: var(--dsw-alias-state-business-primary, #3f66e6);
  pointer-events: none;
}

.ntr-asst-orb-badge.is-attention { background: var(--dsw-alias-state-warn-primary, #b25e00); }
.ntr-asst-orb-badge.is-failed { background: var(--dsw-alias-state-error-primary, #c93b37); }
.ntr-asst-orb-badge.is-finished { background: var(--dsw-alias-state-success-primary, #1f7a4c); }

.ntr-asst-orb-dot {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 10px;
  height: 10px;
  border-radius: 999px;
  border: 1.5px solid var(--dsw-alias-bg-layer-1, #fff);
  background: var(--dsw-alias-state-business-primary, #3f66e6);
  pointer-events: none;
}

.ntr-asst-orb-dot.is-running {
  animation: ntr-asst-pulse 1.8s ease-in-out infinite;
}

.ntr-asst-root.is-hidden .ntr-asst-dot.is-running,
.ntr-asst-overlay-root.is-hidden .ntr-asst-dot.is-running,
.ntr-asst-nav-dot.is-hidden.is-running,
.ntr-asst-overlay-root.is-hidden .ntr-asst-orb-dot.is-running,
.ntr-asst-orb.is-hidden .ntr-asst-orb-dot.is-running {
  animation-play-state: paused;
}

.ntr-asst-drawer {
  position: fixed;
  width: min(372px, calc(100vw - 24px));
  border-radius: var(--dsw-radius-lg, 14px);
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.14));
  background: var(--dsw-alias-bg-base, #fff);
  box-shadow: var(--dsw-elevation-prominent, 0 12px 36px rgba(0, 0, 0, 0.2));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  pointer-events: auto;
}

.ntr-asst-drawer-head {
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 10px 0 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  flex-shrink: 0;
}

.ntr-asst-drawer-head .ntr-asst-section-title {
  display: block;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ntr-asst-drawer-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
}

.ntr-asst-orb-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 2px;
}

.ntr-asst-orb-meta-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 4px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5f6570);
  font-size: 11.5px;
  cursor: pointer;
}

@media (max-width: 480px) {
  .ntr-asst-header {
    padding: 6px 12px;
  }
  .ntr-asst-chat-scroll {
    padding: 14px 12px 10px;
  }
  .ntr-asst-composer-wrap {
    padding: 6px 12px 12px;
  }
}

@media (pointer: coarse) {
  .ntr-asst-textarea,
  .ntr-asst-select {
    font-size: 16px;
  }
  .ntr-asst-btn,
  .ntr-asst-icon-btn,
  .ntr-asst-pill-btn,
  .ntr-asst-scope-btn,
  .ntr-asst-receipt-link,
  .ntr-asst-orb-meta-btn {
    min-height: 36px;
    min-width: 36px;
  }
  .ntr-asst-send-btn {
    width: 36px;
    height: 36px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ntr-asst-dot.is-running,
  .ntr-asst-nav-dot.is-running,
  .ntr-asst-orb-dot.is-running {
    animation: none;
  }
}
`

let mountedNode: HTMLStyleElement | null = null

export function ensureAssistantOverlayStyle(): void {
  if (typeof document === 'undefined' || document.head === null) return
  if (mountedNode !== null) {
    if (mountedNode.isConnected) return
    // A newer plugin module instance already replaced our sheet; do not overwrite it with stale CSS.
    if (document.head.querySelector(`style[${STYLE_ATTR}="${STYLE_ID}"]`) !== null) return
  }
  for (const node of Array.from(document.head.querySelectorAll(`style[${STYLE_ATTR}="${STYLE_ID}"]`))) {
    node.remove()
  }
  const style = document.createElement('style')
  style.setAttribute(STYLE_ATTR, STYLE_ID)
  style.textContent = ASSISTANT_OVERLAY_CSS
  document.head.appendChild(style)
  mountedNode = style
}
