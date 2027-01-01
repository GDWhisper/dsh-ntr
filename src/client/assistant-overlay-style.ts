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
  z-index: 1;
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
  z-index: 2;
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

/* Activity drawer auto-summary text */
.ntr-asst-summary-text {
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  color: var(--dsw-alias-label-secondary, #5f6570);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  max-height: 220px;
  overflow-y: auto;
}

.ntr-asst-summary-text:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3f66e6));
  outline-offset: 1px;
}

/* Activity drawer live status strip */
.ntr-asst-now {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  color: var(--dsw-alias-label-secondary, #5f6570);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-now-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ntr-asst-now.is-busy .ntr-asst-now-text {
  color: var(--dsw-alias-label-primary, #1f2329);
}

/* Activity drawer context occupancy meter */
.ntr-asst-ctx {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  color: var(--dsw-alias-label-secondary, #5f6570);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-ctx-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 200px;
  min-width: 0;
}

.ntr-asst-ctx-label {
  flex-shrink: 0;
}

.ntr-asst-ctx-bar {
  flex: 1;
  min-width: 48px;
  height: 6px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.06));
  overflow: hidden;
}

.ntr-asst-ctx-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--dsw-alias-state-business-primary, #3f66e6);
  transition: width 160ms ease;
}

.ntr-asst-ctx-fill.is-high {
  background: var(--dsw-alias-state-warn-primary, #b25e00);
}

.ntr-asst-ctx-value {
  flex-shrink: 0;
  color: var(--dsw-alias-label-tertiary, #8f96a3);
  font-variant-numeric: tabular-nums;
}

/* Activity drawer memory status strip */
.ntr-asst-memory {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  color: var(--dsw-alias-label-secondary, #5f6570);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-memory-label {
  flex-shrink: 0;
}

/* Activity drawer timeline */
.ntr-asst-act-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ntr-asst-act-filters {
  display: inline-flex;
  gap: 4px;
  flex-wrap: wrap;
}

.ntr-asst-act-filter {
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.1));
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5f6570);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  cursor: pointer;
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-act-filter.is-on {
  color: var(--dsw-alias-label-primary, #1f2329);
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3f66e6) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3f66e6) 10%, transparent);
}

.ntr-asst-act-filter:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3f66e6));
  outline-offset: 1px;
}

.ntr-asst-act-search {
  flex: 1 1 120px;
  min-width: 0;
  height: 24px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.1));
  background: var(--dsw-alias-bg-layer-1, #fff);
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-act-search:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3f66e6));
  outline-offset: 1px;
}

.ntr-asst-act-groups {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ntr-asst-act-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ntr-asst-act-day {
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  color: var(--dsw-alias-label-tertiary, #8f96a3);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-act-time {
  flex-shrink: 0;
  color: var(--dsw-alias-label-tertiary, #8f96a3);
  font-variant-numeric: tabular-nums;
}

.ntr-asst-act-kind {
  flex-shrink: 0;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #1f2329);
}

.ntr-asst-act-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Activity drawer task cards */
.ntr-asst-card.is-unread {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3f66e6) 35%, transparent);
}

.ntr-asst-unread-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--dsw-alias-state-business-primary, #3f66e6);
}

.ntr-asst-task-ask {
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  color: var(--dsw-alias-label-secondary, #5f6570);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ntr-asst-task-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.ntr-asst-followup {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ntr-asst-followup-input {
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  min-height: 52px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12));
  background: var(--dsw-alias-bg-base, #fff);
  color: var(--dsw-alias-label-primary, #1f2329);
  font-family: inherit;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-followup-input:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3f66e6));
  outline-offset: 1px;
}

.ntr-asst-followup-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.ntr-asst-detail.is-error {
  color: var(--dsw-alias-state-error-primary, #c93b37);
}

.ntr-asst-pill.is-finished {
  color: var(--dsw-alias-state-success-primary, #1f7a4c);
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, #1f7a4c) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #1f7a4c) 10%, transparent);
}

.ntr-asst-pill.is-running {
  color: var(--dsw-alias-state-business-primary, #3f66e6);
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3f66e6) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3f66e6) 10%, transparent);
}

/* Activity drawer delegated-child grouping */
.ntr-asst-session-group {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.ntr-asst-child-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin-left: 16px;
  padding-left: 10px;
  border-left: 1px dashed var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12));
}

.ntr-asst-card.is-child {
  background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.02));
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
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  cursor: pointer;
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

/* Composer attachments, drag-and-drop overlay, and bottom-left plus button */
.ntr-asst-chat-surface {
  position: relative;
}

.ntr-asst-drop-overlay {
  position: absolute;
  inset: 10px;
  z-index: 15;
  border-radius: 14px;
  border: 1.5px dashed var(--dsw-alias-state-business-primary, #3f66e6);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3f66e6) 10%, var(--dsw-alias-bg-base, #fff));
  color: var(--dsw-alias-state-business-primary, #3f66e6);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  font-weight: 500;
  pointer-events: none;
  line-height: calc(22px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-chat-surface .ntr-asst-composer-box.is-compact {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
}

.ntr-asst-composer-compact-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ntr-asst-composer-foot-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ntr-asst-composer-box.is-dragging {
  border-style: dashed;
  border-color: var(--dsw-alias-state-business-primary, #3f66e6);
}

.ntr-asst-attach-btn {
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.1));
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5f6570);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}

.ntr-asst-composer-box.is-compact .ntr-asst-attach-btn {
  width: 26px;
  height: 26px;
}

.ntr-asst-attach-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.ntr-asst-attach-btn:focus-visible,
.ntr-asst-draft-att-remove:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3f66e6));
  outline-offset: 1px;
}

.ntr-asst-draft-atts,
.ntr-asst-msg-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ntr-asst-msg-attachments {
  margin-bottom: 4px;
}

.ntr-asst-msg-attachments:last-child {
  margin-bottom: 0;
}

.ntr-asst-draft-att,
.ntr-asst-msg-att-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 220px;
  min-width: 0;
  padding: 3px 6px 3px 7px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.1));
  background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.04));
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-draft-att.is-image {
  padding-left: 3px;
}

.ntr-asst-draft-att-thumb {
  width: 24px;
  height: 24px;
  border-radius: 5px;
  object-fit: cover;
  flex-shrink: 0;
}

.ntr-asst-att-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ntr-asst-att-size {
  color: var(--dsw-alias-label-tertiary, #8f96a3);
  font-size: 10.5px;
  white-space: nowrap;
  flex-shrink: 0;
}

.ntr-asst-draft-att-remove {
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5f6570);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}

.ntr-asst-draft-att-remove:disabled {
  opacity: 0.4;
  cursor: default;
}

@media (hover: hover) {
  .ntr-asst-attach-btn:not(:disabled):hover,
  .ntr-asst-draft-att-remove:not(:disabled):hover {
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06));
    color: var(--dsw-alias-label-primary, #1f2329);
  }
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
  .ntr-asst-textarea {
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
  .ntr-asst-send-btn,
  .ntr-asst-attach-btn,
  .ntr-asst-composer-box.is-compact .ntr-asst-send-btn,
  .ntr-asst-composer-box.is-compact .ntr-asst-attach-btn {
    width: 36px;
    height: 36px;
  }
  .ntr-asst-draft-att-remove {
    width: 28px;
    height: 28px;
  }
}

@media (max-width: 520px) {
  .ntr-asst-drawer {
    left: 8px !important;
    right: 8px !important;
    top: auto !important;
    bottom: max(8px, env(safe-area-inset-bottom, 8px)) !important;
    width: auto !important;
    height: min(76vh, 560px) !important;
    height: min(76dvh, 560px) !important;
    max-height: min(76vh, 560px) !important;
    max-height: min(76dvh, 560px) !important;
    border-radius: var(--dsw-radius-lg, 16px) var(--dsw-radius-lg, 16px) 12px 12px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ntr-asst-dot.is-running,
  .ntr-asst-nav-dot.is-running,
  .ntr-asst-orb-dot.is-running {
    animation: none;
  }
  .ntr-asst-ctx-fill {
    transition: none;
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
