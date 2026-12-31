/**
 * Scoped stylesheet for the conversation-first personal assistant panel,
 * on-demand activity drawer, floating orb chat popover, sidebar trailing
 * badge, and settings tab. Strictly consumes host `--dsw-alias-*` tokens with
 * fallbacks, keeps font-weight <= 500, and handles narrow viewports, coarse
 * pointers, and reduced motion.
 */

import { ensureAssistantMsgStyle } from './assistant-msg-style.ts'
import { ensureAssistantOverlayStyle } from './assistant-overlay-style.ts'

const STYLE_ATTR = 'data-dsh-ntr-style'
const STYLE_ID = 'assistant'

const ASSISTANT_CSS = `
.ntr-asst-root {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  background: var(--dsw-alias-bg-base, #fff);
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  overflow: hidden;
}

.ntr-asst-main-layer {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ntr-asst-header {
  min-height: 48px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 6px 18px;
  border-bottom: 1px solid transparent;
  flex-shrink: 0;
}

.ntr-asst-header.has-line {
  border-bottom-color: var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
}

.ntr-asst-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ntr-asst-avatar {
  width: 24px;
  height: 24px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3f66e6) 10%, var(--dsw-alias-bg-layer-2, #f4f5f7));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.ntr-asst-avatar:has(> .ntr-asst-logo-minimal) {
  background: var(--dsw-alias-bg-layer-2, #f4f5f7);
  color: var(--dsw-alias-label-primary, #1f2329);
}

.ntr-asst-avatar > .dwa-brand-mark,
.ntr-asst-avatar > .ntr-asst-logo-minimal {
  width: 15px;
  height: 15px;
}

.ntr-asst-avatar.is-sm {
  width: 22px;
  height: 22px;
  border-radius: 7px;
}

.ntr-asst-avatar.is-sm > .dwa-brand-mark,
.ntr-asst-avatar.is-sm > .ntr-asst-logo-minimal {
  width: 13px;
  height: 13px;
}

.ntr-asst-avatar.is-hero {
  width: 48px;
  height: 48px;
  border-radius: 16px;
  box-shadow: var(--dsw-elevation-panel, 0 2px 8px rgba(0, 0, 0, 0.06));
}

.ntr-asst-avatar.is-hero > .dwa-brand-mark,
.ntr-asst-avatar.is-hero > .ntr-asst-logo-minimal {
  width: 26px;
  height: 26px;
}

.ntr-asst-title {
  margin: 0;
  min-width: 0;
  font-size: var(--dsh-content-font-size, 14px);
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #1f2329);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: calc(24px + var(--dsh-content-font-delta, 0px));
}

.ntr-asst-state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  color: var(--dsw-alias-label-tertiary, #8f96a3);
  white-space: nowrap;
  flex-shrink: 0;
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.ntr-asst-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  font-weight: 400;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.03));
  color: var(--dsw-alias-label-secondary, #5f6570);
  white-space: nowrap;
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-pill.is-attention {
  color: var(--dsw-alias-state-warn-primary, #b25e00);
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b25e00) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b25e00) 10%, transparent);
}

.ntr-asst-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.1));
  background: var(--dsw-alias-bg-layer-1, #fff);
  color: var(--dsw-alias-label-secondary, #5f6570);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  font-weight: 400;
  cursor: pointer;
  white-space: nowrap;
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-pill-btn.is-attention {
  color: var(--dsw-alias-state-warn-primary, #b25e00);
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b25e00) 34%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b25e00) 8%, transparent);
}

.ntr-asst-pill-btn.is-running,
.ntr-asst-pill-btn.is-open {
  color: var(--dsw-alias-state-business-primary, #3f66e6);
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3f66e6) 32%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3f66e6) 8%, transparent);
}

.ntr-asst-icon-btn {
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5f6570);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}

.ntr-asst-icon-btn:disabled {
  opacity: 0.4;
  cursor: default;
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
  font-size: var(--dsh-content-font-size-secondary, 13px);
  font-weight: 400;
  cursor: pointer;
  white-space: nowrap;
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.ntr-asst-btn.is-quiet {
  border-color: transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5f6570);
}

@media (hover: hover) {
  .ntr-asst-pill-btn:hover {
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05));
    color: var(--dsw-alias-label-primary, #1f2329);
  }
  .ntr-asst-icon-btn:not(:disabled):hover,
  .ntr-asst-btn:not(:disabled):hover {
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05));
    color: var(--dsw-alias-label-primary, #1f2329);
  }
  .ntr-asst-starter-chip:not(:disabled):hover {
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05));
    color: var(--dsw-alias-label-primary, #1f2329);
  }
  .ntr-asst-receipt-link:hover {
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05));
    color: var(--dsw-alias-state-business-primary, #3f66e6);
  }
  .ntr-asst-row-link:hover {
    color: var(--dsw-alias-state-business-primary, #3f66e6);
  }
  .ntr-asst-orb-meta-btn:hover {
    color: var(--dsw-alias-label-primary, #1f2329);
  }
}

.ntr-asst-btn:focus-visible,
.ntr-asst-pill-btn:focus-visible,
.ntr-asst-icon-btn:focus-visible,
.ntr-asst-starter-chip:focus-visible,
.ntr-asst-receipt-link:focus-visible,
.ntr-asst-row-link:focus-visible,
.ntr-asst-send-btn:focus-visible,
.ntr-asst-scope-btn:focus-visible,
.ntr-asst-orb-meta-btn:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3f66e6));
  outline-offset: 1px;
}

.ntr-asst-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin: 8px 18px 0;
  padding: 8px 12px;
  border-radius: 9px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b25e00) 30%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b25e00) 8%, transparent);
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  flex-shrink: 0;
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-banner.is-compact {
  margin: 8px 12px 0;
  padding: 6px 10px;
}

.ntr-asst-banner.is-error {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #c93b37) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #c93b37) 8%, transparent);
}

/* Conversation-first single-column surface */
.ntr-asst-chat-surface {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ntr-asst-chat-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 24px 12px;
  display: flex;
  flex-direction: column;
}

.ntr-asst-chat-surface.is-compact .ntr-asst-chat-scroll {
  padding: 12px 14px 10px;
}

.ntr-asst-chat-col {
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
  flex: 1;
}

.ntr-asst-chat-surface.is-compact .ntr-asst-chat-col {
  gap: 12px;
}

/* Empty welcome hero */
.ntr-asst-hero {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 12px;
  padding: 28px 12px 32px;
}

.ntr-asst-hero.is-compact {
  gap: 8px;
  padding: 18px 8px;
}

.ntr-asst-hero-title {
  margin: 0;
  font-size: calc(var(--dsh-content-font-size, 14px) + 6px);
  font-weight: 500;
  letter-spacing: -0.01em;
  color: var(--dsw-alias-label-primary, #1f2329);
  line-height: calc(30px + var(--dsh-content-font-delta, 0px));
}

.ntr-asst-hero.is-compact .ntr-asst-hero-title {
  font-size: calc(var(--dsh-content-font-size, 14px) + 1px);
  line-height: calc(22px + var(--dsh-content-font-delta, 0px));
}

.ntr-asst-hero-sub {
  margin: 0;
  max-width: 440px;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  color: var(--dsw-alias-label-secondary, #5f6570);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-hero.is-compact .ntr-asst-hero-sub {
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-starters {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 6px;
  max-width: 560px;
}

.ntr-asst-starter-chip {
  padding: 7px 13px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
  background: var(--dsw-alias-bg-layer-1, #fff);
  color: var(--dsw-alias-label-secondary, #5f6570);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  font-weight: 400;
  cursor: pointer;
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-starter-chip:disabled {
  opacity: 0.5;
  cursor: default;
}

/* Conversation messages */
.ntr-asst-messages {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.ntr-asst-chat-surface.is-compact .ntr-asst-messages {
  gap: 12px;
}

.ntr-asst-msg-user {
  align-self: flex-end;
  max-width: 78%;
  padding: 10px 14px;
  border-radius: 16px 16px 4px 16px;
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3f66e6) 12%, var(--dsw-alias-bg-layer-1, #fff));
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: var(--dsh-content-font-size, 14px);
  line-height: calc(22px + var(--dsh-content-font-delta, 0px));
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.ntr-asst-msg-row {
  align-self: flex-start;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  max-width: 92%;
  min-width: 0;
}

.ntr-asst-msg-assistant {
  min-width: 0;
  font-size: var(--dsh-content-font-size, 14px);
  line-height: calc(24px + var(--dsh-content-font-delta, 0px));
  color: var(--dsw-alias-label-primary, #1f2329);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.ntr-asst-msg-user.is-error,
.ntr-asst-msg-assistant.is-error {
  color: var(--dsw-alias-state-error-primary, #c93b37);
}

.ntr-asst-msg-activity {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 4px;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(18px + var(--dsh-content-font-delta-secondary, 0px));
  font-weight: 400;
  color: var(--dsw-alias-label-tertiary, #737882);
}

.ntr-asst-msg-activity .ntr-asst-dot {
  width: 6px;
  height: 6px;
  opacity: 0.72;
}

.ntr-asst-msg-activity.is-inline {
  display: inline-flex;
  margin-top: 0;
}

/* Inline read-only task receipt cards (reassurance) */
.ntr-asst-hero-receipts {
  display: flex;
  justify-content: center;
  width: 100%;
}

.ntr-asst-receipts {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  max-width: 520px;
}

.ntr-asst-receipt {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.03));
  min-width: 0;
}

.ntr-asst-receipt-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.ntr-asst-receipt-title {
  font-size: var(--dsh-content-font-size-secondary, 13px);
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #1f2329);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: calc(22px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-receipt-sub {
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  color: var(--dsw-alias-label-secondary, #5f6570);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-receipt-link {
  padding: 4px 7px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5f6570);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

/* Relayed inline approvals */
.ntr-asst-relay-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ntr-asst-relay-label {
  flex: 1;
  min-width: 0;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  font-weight: 500;
  color: var(--dsw-alias-state-warn-primary, #b25e00);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: calc(22px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-inline-ask {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 12px;
  border-radius: 11px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b25e00) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b25e00) 6%, var(--dsw-alias-bg-base, #fff));
}

/* Composer */
.ntr-asst-composer-wrap {
  flex-shrink: 0;
  padding: 8px 24px 18px;
  background: var(--dsw-alias-bg-base, #fff);
}

.ntr-asst-chat-surface.is-compact .ntr-asst-composer-wrap {
  padding: 8px 12px 12px;
  border-top: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
}

.ntr-asst-composer-col {
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ntr-asst-composer-box {
  border-radius: 16px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.14));
  background: var(--dsw-alias-bg-layer-1, #fff);
  box-shadow: var(--dsw-elevation-panel, 0 2px 8px rgba(0, 0, 0, 0.05));
  padding: 10px 12px 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ntr-asst-composer-box.is-compact {
  border-radius: 12px;
  padding: 7px 10px;
  flex-direction: row;
  align-items: center;
  gap: 8px;
}

.ntr-asst-composer-box:focus-within {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3f66e6) 55%, var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.14)));
}

.ntr-asst-textarea {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  border: none;
  outline: none;
  resize: none;
  background: transparent;
  min-height: 24px;
  max-height: 150px;
  padding: 0;
  color: var(--dsw-alias-label-primary, #1f2329);
  font-family: inherit;
  font-size: var(--dsh-content-font-size, 14px);
  line-height: calc(22px + var(--dsh-content-font-delta, 0px));
}

.ntr-asst-composer-box.is-compact .ntr-asst-textarea {
  flex: 1;
  font-size: var(--dsh-content-font-size, 14px);
  max-height: 96px;
  line-height: calc(20px + var(--dsh-content-font-delta, 0px));
}

.ntr-asst-composer-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ntr-asst-composer-hint {
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  color: var(--dsw-alias-label-tertiary, #8f96a3);
  line-height: calc(18px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-composer-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}

.ntr-asst-send-btn {
  width: 30px;
  height: 30px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: var(--dsw-alias-label-primary, #1f2329);
  color: var(--dsw-alias-bg-base, #fff);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}

.ntr-asst-composer-box.is-compact .ntr-asst-send-btn {
  width: 26px;
  height: 26px;
}

.ntr-asst-send-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.ntr-asst-send-btn.is-stop {
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-state-business-primary, #2563eb));
  color: var(--dsw-alias-label-primary-foreground, #fff);
}

.ntr-asst-error-text {
  color: var(--dsw-alias-state-error-primary, #c93b37);
}

/* On-demand slide-over read-only activity drawer */
.ntr-asst-drawer-scrim {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.14);
  z-index: 20;
}

.ntr-asst-side-drawer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: min(352px, 92%);
  background: var(--dsw-alias-bg-base, #fff);
  border-left: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  box-shadow: var(--dsw-elevation-prominent, 0 12px 36px rgba(0, 0, 0, 0.18));
  display: flex;
  flex-direction: column;
  z-index: 21;
}

.ntr-asst-side-drawer-head {
  height: 48px;
  padding: 0 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.ntr-asst-side-drawer-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px 18px;
}

.ntr-asst-drawer-content {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.ntr-asst-scope-bar {
  display: flex;
  align-items: center;
}

.ntr-asst-scope-seg {
  display: inline-flex;
  width: 100%;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.03));
  gap: 2px;
}

.ntr-asst-scope-btn {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5f6570);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  font-weight: 400;
  cursor: pointer;
  white-space: nowrap;
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-scope-btn.is-on {
  background: var(--dsw-alias-bg-base, #fff);
  color: var(--dsw-alias-label-primary, #1f2329);
  font-weight: 500;
  box-shadow: var(--dsw-elevation-panel, 0 1px 4px rgba(0, 0, 0, 0.08));
}

.ntr-asst-scope-count {
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  color: var(--dsw-alias-label-tertiary, #8f96a3);
  line-height: calc(18px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-drawer-note {
  margin: 4px 0 0;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  color: var(--dsw-alias-label-tertiary, #8f96a3);
}

.ntr-asst-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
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
  font-size: var(--dsh-content-font-size-secondary, 13px);
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #1f2329);
  line-height: calc(22px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.ntr-asst-card {
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08));
  background: var(--dsw-alias-bg-layer-1, #fff);
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.ntr-asst-card.is-attention {
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b25e00) 40%, transparent);
}

.ntr-asst-row-top {
  display: flex;
  align-items: center;
  gap: 7px;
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
  background: var(--dsw-alias-state-business-primary, #3f66e6);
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
  font-size: var(--dsh-content-font-size-secondary, 13px);
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: calc(22px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-row-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  color: var(--dsw-alias-label-secondary, #5f6570);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-detail {
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  color: var(--dsw-alias-label-secondary, #5f6570);
  overflow-wrap: anywhere;
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-empty {
  padding: 16px 12px;
  border-radius: 9px;
  border: 1px dashed var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12));
  color: var(--dsw-alias-label-secondary, #5f6570);
  text-align: center;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-softcap-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px 16px;
  flex-wrap: wrap;
}

.ntr-asst-softcap-head > :first-child {
  min-width: 0;
  flex: 1 1 220px;
}

.ntr-asst-preset-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ntr-asst-preset-btn {
  min-height: 26px;
  padding: 2px 10px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12));
  background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.03));
  color: var(--dsw-alias-label-secondary, #5f6570);
  font: inherit;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  font-weight: 400;
  cursor: pointer;
  white-space: nowrap;
  line-height: calc(18px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-preset-btn.is-on {
  border-color: var(--dsw-alias-state-business-primary, #3f66e6);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3f66e6) 10%, var(--dsw-alias-bg-layer-1, #fff));
  color: var(--dsw-alias-state-business-primary, #3f66e6);
  font-weight: 500;
}

.ntr-asst-preset-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

@media (hover: hover) {
  .ntr-asst-preset-btn:not(:disabled):not(.is-on):hover {
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05));
    color: var(--dsw-alias-label-primary, #1f2329);
  }
}

.ntr-asst-preset-btn:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3f66e6));
  outline-offset: 1px;
}

.ntr-asst-settings-stack {
  display: flex;
  flex-direction: column;
  gap: 22px;
  margin-top: 18px;
}

.ntr-asst-group-head {
  margin: 0 0 8px 2px;
}

.ntr-asst-group-head > .dwa-group-label {
  margin: 0;
  font-size: var(--ntr-font-xs, 12px);
  font-weight: 500;
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary, #4b5563);
}

.ntr-asst-group-copy {
  margin: 2px 0 0;
  font-size: var(--ntr-font-xs, 12px);
  line-height: 1.45;
  color: var(--dsw-alias-label-tertiary, #737882);
}

.ntr-asst-settings-details {
  border-top: var(--ntr-line-quiet, 1px solid var(--dsw-alias-border-l3, #eef0f3));
}

.ntr-asst-settings-details > summary {
  cursor: pointer;
  list-style-position: inside;
  padding: 12px 16px;
  font-size: var(--ntr-font-xs, 12px);
  font-weight: 500;
  color: var(--dsw-alias-label-secondary, #5f6570);
  user-select: none;
}

.ntr-asst-settings-details > summary:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3f66e6));
  outline-offset: -2px;
}

.ntr-asst-settings-details:not([open]) > summary:focus-visible {
  border-radius: 0 0 var(--ntr-radius, 10px) var(--ntr-radius, 10px);
}

@media (hover: hover) {
  .ntr-asst-settings-details > summary:hover {
    background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.03));
    color: var(--dsw-alias-label-primary, #1f2329);
  }
}

.ntr-asst-settings-details[open] > summary {
  border-bottom: var(--ntr-line-quiet, 1px solid var(--dsw-alias-border-l3, #eef0f3));
}

`

let mountedNode: HTMLStyleElement | null = null

export function ensureAssistantStyle(): void {
  if (typeof document === 'undefined' || document.head === null) return
  if (mountedNode !== null) {
    if (mountedNode.isConnected) {
      ensureAssistantOverlayStyle()
      ensureAssistantMsgStyle()
      return
    }
    if (document.head.querySelector(`style[${STYLE_ATTR}="${STYLE_ID}"]`) !== null) {
      ensureAssistantOverlayStyle()
      ensureAssistantMsgStyle()
      return
    }
  }
  for (const node of Array.from(document.head.querySelectorAll(`style[${STYLE_ATTR}="${STYLE_ID}"]`))) {
    node.remove()
  }
  const style = document.createElement('style')
  style.setAttribute(STYLE_ATTR, STYLE_ID)
  style.textContent = ASSISTANT_CSS
  document.head.appendChild(style)
  mountedNode = style
  ensureAssistantOverlayStyle()
  ensureAssistantMsgStyle()
}
