/**
 * Scoped stylesheet for the personal assistant panel, inbox, sidebar trailing
 * badge, and settings tab. Strictly consumes host `--dsw-alias-*` tokens with
 * fallbacks, keeps font-weight <= 500, and handles narrow viewports and
 * reduced motion.
 */

const STYLE_ATTR = 'data-dsh-ntr-style'
const STYLE_ID = 'assistant'

const ASSISTANT_CSS = `
.ntr-asst-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  background: var(--dsw-alias-bg-base, #fff);
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: 13px;
  line-height: 1.5;
  overflow: hidden;
}

.ntr-asst-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 14px 20px;
  border-bottom: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  flex-shrink: 0;
}

.ntr-asst-heading {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.ntr-asst-title {
  margin: 0;
  font-size: 16px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #1f2329);
}

.ntr-asst-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ntr-asst-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 400;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.03));
  color: var(--dsw-alias-label-secondary, #5f6570);
  white-space: nowrap;
}

.ntr-asst-pill.is-attention {
  color: var(--dsw-alias-state-warn-primary, #b25e00);
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b25e00) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b25e00) 10%, transparent);
}

.ntr-asst-pill.is-error {
  color: var(--dsw-alias-state-error-primary, #c93b37);
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #c93b37) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #c93b37) 10%, transparent);
}

.ntr-asst-pill.is-running {
  color: var(--dsw-alias-brand-primary, #3f66e6);
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #3f66e6) 30%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3f66e6) 10%, transparent);
}

.ntr-asst-pill.is-ok {
  color: var(--dsw-alias-state-success-primary, #1f7a4c);
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, #1f7a4c) 30%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #1f7a4c) 10%, transparent);
}

.ntr-asst-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12));
  background: var(--dsw-alias-bg-layer-1, #fff);
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: 12px;
  font-weight: 400;
  cursor: pointer;
  white-space: nowrap;
}

.ntr-asst-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.ntr-asst-btn.is-primary {
  background: var(--dsw-alias-brand-primary, #3f66e6);
  border-color: transparent;
  color: var(--dsw-alias-label-inverse, #fff);
}

.ntr-asst-btn.is-quiet {
  border-color: transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5f6570);
}

@media (hover: hover) {
  .ntr-asst-btn:not(:disabled):hover {
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05));
  }
  .ntr-asst-btn.is-primary:not(:disabled):hover {
    filter: brightness(0.95);
  }
  .ntr-asst-row-link:hover {
    color: var(--dsw-alias-brand-primary, #3f66e6);
  }
}

.ntr-asst-btn:focus-visible,
.ntr-asst-row-link:focus-visible,
.ntr-asst-input:focus-visible,
.ntr-asst-select:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, #3f66e6);
  outline-offset: 1px;
}

.ntr-asst-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin: 12px 20px 0;
  padding: 9px 12px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b25e00) 30%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b25e00) 9%, transparent);
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: 12px;
}

.ntr-asst-banner.is-error {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #c93b37) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #c93b37) 9%, transparent);
}

.ntr-asst-grid {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(300px, 0.85fr);
  overflow: hidden;
}

@media (max-width: 900px) {
  .ntr-asst-grid {
    grid-template-columns: minmax(0, 1fr);
    overflow-y: auto;
  }
  .ntr-asst-pane {
    overflow: visible;
  }
  .ntr-asst-chat {
    border-left: none;
    border-top: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
    min-height: 360px;
  }
}

.ntr-asst-pane {
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  padding: 16px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.ntr-asst-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ntr-asst-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.ntr-asst-section-title {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #1f2329);
}

.ntr-asst-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ntr-asst-card {
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  background: var(--dsw-alias-bg-layer-1, #fff);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.ntr-asst-card.is-attention {
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b25e00) 40%, transparent);
}

.ntr-asst-row-top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ntr-asst-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--dsw-alias-label-tertiary, #8f96a3);
}

.ntr-asst-dot.is-attention { background: var(--dsw-alias-state-warn-primary, #b25e00); }
.ntr-asst-dot.is-failed { background: var(--dsw-alias-state-error-primary, #c93b37); }
.ntr-asst-dot.is-finished { background: var(--dsw-alias-state-success-primary, #1f7a4c); }
.ntr-asst-dot.is-running {
  background: var(--dsw-alias-brand-primary, #3f66e6);
  animation: ntr-asst-pulse 1.8s ease-in-out infinite;
}

@keyframes ntr-asst-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}

.ntr-asst-row-link {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ntr-asst-row-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, #5f6570);
}

.ntr-asst-detail {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, #5f6570);
  overflow-wrap: anywhere;
}

.ntr-asst-empty {
  padding: 18px 14px;
  border-radius: 9px;
  border: 1px dashed var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12));
  color: var(--dsw-alias-label-secondary, #5f6570);
  text-align: center;
  font-size: 12px;
}

.ntr-asst-chat {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  border-left: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.015));
}

.ntr-asst-chat-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  flex-shrink: 0;
}

.ntr-asst-messages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ntr-asst-msg {
  max-width: 92%;
  padding: 8px 12px;
  border-radius: 10px;
  font-size: 13px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.ntr-asst-msg.is-user {
  align-self: flex-end;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3f66e6) 14%, var(--dsw-alias-bg-base, #fff));
  color: var(--dsw-alias-label-primary, #1f2329);
}

.ntr-asst-msg.is-assistant {
  align-self: flex-start;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  background: var(--dsw-alias-bg-layer-1, #fff);
}

.ntr-asst-msg.is-error {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #c93b37) 35%, transparent);
  color: var(--dsw-alias-state-error-primary, #c93b37);
}

.ntr-asst-composer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  flex-shrink: 0;
}

.ntr-asst-input {
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  min-height: 64px;
  max-height: 180px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.14));
  background: var(--dsw-alias-bg-layer-1, #fff);
  color: var(--dsw-alias-label-primary, #1f2329);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.45;
}

@media (pointer: coarse) {
  .ntr-asst-input,
  .ntr-asst-select {
    font-size: 16px;
  }
  .ntr-asst-btn {
    min-height: 36px;
    min-width: 36px;
  }
}

.ntr-asst-composer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.ntr-asst-select {
  min-width: 140px;
  padding: 6px 10px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.14));
  background: var(--dsw-alias-bg-layer-1, #fff);
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: 12px;
  max-width: 100%;
}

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
  color: var(--dsw-alias-label-inverse, #fff);
  background: var(--dsw-alias-brand-primary, #3f66e6);
}

.ntr-asst-nav-badge.is-attention { background: var(--dsw-alias-state-warn-primary, #b25e00); }
.ntr-asst-nav-badge.is-failed { background: var(--dsw-alias-state-error-primary, #c93b37); }
.ntr-asst-nav-badge.is-finished { background: var(--dsw-alias-state-success-primary, #1f7a4c); }

.ntr-asst-nav-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--dsw-alias-brand-primary, #3f66e6);
}

.ntr-asst-nav-dot.is-attention { background: var(--dsw-alias-state-warn-primary, #b25e00); }
.ntr-asst-nav-dot.is-failed { background: var(--dsw-alias-state-error-primary, #c93b37); }
.ntr-asst-nav-dot.is-finished { background: var(--dsw-alias-state-success-primary, #1f7a4c); }
.ntr-asst-nav-dot.is-running {
  animation: ntr-asst-pulse 1.8s ease-in-out infinite;
}

.ntr-asst-inline-ask {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b25e00) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b25e00) 6%, transparent);
}

.ntr-asst-dispatch-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.02));
}

.ntr-asst-dispatch-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ntr-asst-dispatch-row > .ntr-asst-select {
  flex: 1;
  min-width: 120px;
}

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
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary, #3f66e6));
  outline-offset: 2px;
}

.ntr-asst-orb > .dwa-brand-mark {
  width: 26px;
  height: 26px;
  pointer-events: none;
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
  color: var(--dsw-alias-label-inverse, #fff);
  background: var(--dsw-alias-brand-primary, #3f66e6);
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
  background: var(--dsw-alias-brand-primary, #3f66e6);
  pointer-events: none;
}

.ntr-asst-orb-dot.is-running {
  animation: ntr-asst-pulse 1.8s ease-in-out infinite;
}

.ntr-asst-orb.is-hidden .ntr-asst-orb-dot.is-running {
  animation: none;
}

.ntr-asst-drawer {
  position: fixed;
  width: min(380px, calc(100vw - 24px));
  max-height: min(560px, calc(100dvh - 104px));
  border-radius: var(--dsw-radius-lg, 12px);
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.14));
  background: var(--dsw-alias-bg-base, #fff);
  box-shadow: var(--dsw-elevation-prominent, 0 12px 36px rgba(0, 0, 0, 0.2));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  pointer-events: auto;
}

.ntr-asst-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  flex-shrink: 0;
}

.ntr-asst-drawer-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

@media (prefers-reduced-motion: reduce) {
  .ntr-asst-dot.is-running,
  .ntr-asst-nav-dot.is-running,
  .ntr-asst-orb-dot.is-running {
    animation: none;
  }
}
`

export function ensureAssistantStyle(): void {
  if (typeof document === 'undefined' || document.head === null) return
  if (document.head.querySelector(`style[${STYLE_ATTR}="${STYLE_ID}"]`) !== null) return
  const style = document.createElement('style')
  style.setAttribute(STYLE_ATTR, STYLE_ID)
  style.textContent = ASSISTANT_CSS
  document.head.appendChild(style)
}
