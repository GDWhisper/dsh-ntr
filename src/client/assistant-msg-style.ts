/**
 * Scoped stylesheet for assistant message content, Markdown polish, action bars,
 * sticky-scroll pill, context progress bar, cold-wake card, send-approval
 * preview, reset confirmation modal, thinking/tool cards, and lightbox fallback.
 *
 * Strictly reuses host `--dsw-alias-*` / `--dsh-content-font-size*` tokens and
 * keeps authored font-weight <= 500 (host markdown typography owns its own scale).
 */

const STYLE_ATTR = 'data-dsh-ntr-style'
const STYLE_ID = 'assistant-msg'

const ASSISTANT_MSG_CSS = `
/* Assistant Markdown wrapper — reset inherited pre-wrap from .ntr-asst-msg-assistant */
.ntr-asst-markdown {
  min-width: 0;
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}

/* Host UserMessageBubble layout-only companion (preserves host bubble surface) */
.ntr-asst-msg-user-host {
  align-self: flex-end;
  max-width: 78%;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.ntr-asst-msg-user-host.is-error {
  color: var(--dsw-alias-state-error-primary, #c93b37);
}

.ntr-asst-markdown > *:first-child {
  margin-top: 0;
}

.ntr-asst-markdown > *:last-child {
  margin-bottom: 0;
}

.ntr-asst-markdown .md-table-wide {
  max-width: 100%;
  overflow-x: auto;
}

.ntr-asst-markdown .md-code-block {
  max-width: 100%;
}

.ntr-asst-markdown.is-compact {
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-markdown-fallback {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* Distinct button semantic accents without inline styles */
.ntr-asst-btn.is-primary-outline {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3f66e6) 45%, transparent);
  color: var(--dsw-alias-state-business-primary, #3f66e6);
  font-weight: 500;
}

.ntr-asst-btn.is-danger-outline {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #c93b37) 45%, transparent);
  color: var(--dsw-alias-state-error-primary, #c93b37);
  font-weight: 500;
}

@media (hover: hover) {
  .ntr-asst-btn.is-primary-outline:not(:disabled):hover {
    background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3f66e6) 10%, transparent);
  }
  .ntr-asst-btn.is-danger-outline:not(:disabled):hover {
    background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #c93b37) 10%, transparent);
  }
}

/* Cold-wake prompt bar */
.ntr-asst-cold-wake {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  margin-bottom: 6px;
  border-radius: var(--dsw-radius-md, 10px);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #1f2329) 4%, var(--dsw-alias-bg-base, #fff));
}

.ntr-asst-cold-wake-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

/* Native context token meter strip */
.ntr-asst-context-strip {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 6px;
}

.ntr-asst-context-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--dsw-alias-label-tertiary, #8f96a3);
}

.ntr-asst-context-track {
  width: 100%;
  height: 3px;
  border-radius: 999px;
  background: var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.16));
  overflow: hidden;
}

.ntr-asst-context-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--dsw-alias-state-business-primary, #3f66e6);
  transition: width 180ms ease;
}

.ntr-asst-context-fill.is-warn {
  background: var(--dsw-alias-state-warn-primary, #b25e00);
}

.ntr-asst-context-fill.is-danger {
  background: var(--dsw-alias-state-error-primary, #c93b37);
}

/* External session send-approval preview */
.ntr-asst-send-preview {
  max-height: 120px;
  overflow-y: auto;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  padding: 6px 8px;
  border-radius: var(--dsw-radius-sm, 8px);
  border: 1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.18));
  background: var(--dsw-alias-bg-base, #fff);
  color: var(--dsw-alias-label-primary, #1f2329);
}

.ntr-asst-send-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

/* Modal & Lightbox fallbacks */
.ntr-asst-modal-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.ntr-asst-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(0, 0, 0, 0.36);
  backdrop-filter: blur(4px);
}

.ntr-asst-modal-card {
  width: min(400px, 100%);
  padding: 18px 20px;
  border-radius: var(--dsw-radius-lg, 14px);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
  background: var(--dsw-alias-bg-layer-1, #fff);
  box-shadow: var(--dsw-elevation-prominent, 0 12px 36px rgba(0, 0, 0, 0.24));
  color: var(--dsw-alias-label-primary, #1f2329);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ntr-asst-modal-title {
  margin: 0;
  font-size: var(--dsh-content-font-size, 15px);
  font-weight: 500;
  line-height: calc(22px + var(--dsh-content-font-delta, 0px));
}

.ntr-asst-modal-desc {
  margin: 0;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  color: var(--dsw-alias-label-secondary, #5f6570);
}

.ntr-asst-lightbox-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1250;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.78);
}

.ntr-asst-lightbox-img {
  max-width: min(92vw, 1280px);
  max-height: 88vh;
  border-radius: var(--dsw-radius-sm, 8px);
  object-fit: contain;
}

.ntr-asst-lightbox-close {
  position: fixed;
  top: 16px;
  right: 16px;
  width: 36px;
  height: 36px;
  border: 1px solid rgba(255, 255, 255, 0.24);
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.45);
  color: #fff;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}

/* Message footer actions & metadata (Phase 2) */
.ntr-asst-msg-user-wrap {
  align-self: flex-end;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
  max-width: 100%;
}

.ntr-asst-msg-body-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ntr-asst-msg-meta-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 22px;
  opacity: 0.72;
  transition: opacity 140ms ease;
}

.ntr-asst-msg-row:hover .ntr-asst-msg-meta-row,
.ntr-asst-msg-row:focus-within .ntr-asst-msg-meta-row,
.ntr-asst-msg-user-wrap:hover .ntr-asst-msg-meta-row,
.ntr-asst-msg-user-wrap:focus-within .ntr-asst-msg-meta-row {
  opacity: 1;
}

@media (hover: hover) {
  .ntr-asst-msg-meta-row.is-subtle {
    opacity: 0;
  }
  .ntr-asst-msg-row:hover .ntr-asst-msg-meta-row.is-subtle,
  .ntr-asst-msg-row:focus-within .ntr-asst-msg-meta-row.is-subtle,
  .ntr-asst-msg-user-wrap:hover .ntr-asst-msg-meta-row.is-subtle,
  .ntr-asst-msg-user-wrap:focus-within .ntr-asst-msg-meta-row.is-subtle {
    opacity: 1;
  }
}

.ntr-asst-msg-action {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, #8f96a3);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  font-weight: 400;
  cursor: pointer;
}

.ntr-asst-msg-action:disabled {
  opacity: 0.4;
  cursor: default;
}

.ntr-asst-msg-action:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3f66e6));
  outline-offset: 1px;
}

@media (hover: hover) {
  .ntr-asst-msg-action:not(:disabled):hover {
    background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.1));
    color: var(--dsw-alias-label-primary, #1f2329);
  }
}

.ntr-asst-msg-time {
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 2px);
  color: var(--dsw-alias-label-tertiary, #8f96a3);
  padding: 0 4px;
  white-space: nowrap;
}

.ntr-asst-msg-status-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 2px);
  color: var(--dsw-alias-label-secondary, #5f6570);
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #1f2329) 4%, var(--dsw-alias-bg-base, #fff));
  border: 1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.14));
}

.ntr-asst-msg-empty {
  color: var(--dsw-alias-label-tertiary, #8f96a3);
  font-style: italic;
}

/* Distinct task-completion notice row */
.ntr-asst-notice-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--dsw-radius-md, 10px);
  border: 1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.16));
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #1f2329) 3.5%, var(--dsw-alias-bg-base, #fff));
  color: var(--dsw-alias-label-secondary, #5f6570);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-notice-row .ntr-asst-msg-body-wrap {
  gap: 2px;
}

.ntr-asst-notice-row .ntr-asst-msg-time {
  padding: 0;
}

.ntr-asst-notice-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-state-business-primary, #3f66e6);
  margin-top: 2px;
  flex-shrink: 0;
}

/* Floating jump-to-bottom button */
.ntr-asst-scroll-anchor {
  position: relative;
  height: 0;
  display: flex;
  justify-content: center;
  pointer-events: none;
}

.ntr-asst-scroll-btn {
  position: absolute;
  bottom: 8px;
  z-index: 8;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
  background: var(--dsw-alias-bg-layer-1, #fff);
  box-shadow: var(--dsw-elevation-panel, 0 4px 12px rgba(0, 0, 0, 0.14));
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  cursor: pointer;
}

@media (hover: hover) {
  .ntr-asst-scroll-btn:hover {
    background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.08));
  }
}

/* Slash command hint menu */
.ntr-asst-slash-menu {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px;
  margin-bottom: 6px;
  border-radius: var(--dsw-radius-sm, 8px);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22));
  background: var(--dsw-alias-bg-layer-1, #fff);
  box-shadow: var(--dsw-elevation-panel, 0 4px 12px rgba(0, 0, 0, 0.1));
}

.ntr-asst-slash-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  text-align: left;
  cursor: pointer;
}

.ntr-asst-slash-item:hover,
.ntr-asst-slash-item:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.08));
}

.ntr-asst-slash-desc {
  color: var(--dsw-alias-label-tertiary, #8f96a3);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Receipt overflow row */
.ntr-asst-receipt-more {
  align-self: flex-start;
  padding: 2px 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5f6570);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  cursor: pointer;
}

@media (hover: hover) {
  .ntr-asst-receipt-more:hover {
    background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.08));
    color: var(--dsw-alias-label-primary, #1f2329);
  }
}

/* Quiet, borderless reasoning disclosure so reply prose stays visually primary */
.ntr-asst-reasoning {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  min-width: 0;
  max-width: 100%;
}

.ntr-asst-reasoning .ntr-asst-reasoning-disclosure {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  width: 100%;
  max-width: 100%;
}

.ntr-asst-reasoning .ntr-asst-reasoning-disclosure > :not(.ntr-asst-reasoning-row) {
  align-self: stretch;
}

.ntr-asst-reasoning .ntr-asst-reasoning-row {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  flex: 0 0 auto;
  gap: 4px;
  width: auto;
  max-width: calc(100% + 6px);
  height: auto;
  min-height: 20px;
  padding: 1px 6px;
  margin-left: -6px;
  border: none;
  border-radius: 5px;
  background: transparent;
  box-shadow: none;
  color: var(--dsw-alias-label-tertiary, #737882);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(18px + var(--dsh-content-font-delta-secondary, 0px));
  font-weight: 400;
  text-align: left;
  cursor: pointer;
  transition: color 140ms ease, background 140ms ease;
}

.ntr-asst-reasoning .ntr-asst-reasoning-row:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3f66e6));
  outline-offset: 1px;
}

@media (hover: hover) {
  .ntr-asst-reasoning .ntr-asst-reasoning-row:hover {
    background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.08));
    color: var(--dsw-alias-label-secondary, #5f6570);
  }
}

.ntr-asst-reasoning .ntr-asst-reasoning-leading {
  width: 12px;
  height: 12px;
  margin-right: 0;
  flex-shrink: 0;
}

.ntr-asst-reasoning .ntr-asst-reasoning-row svg {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  opacity: 0.8;
}

.ntr-asst-reasoning .ntr-asst-reasoning-title {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: inherit;
  line-height: inherit;
  font-weight: 400;
}

.ntr-asst-reasoning .ntr-asst-reasoning-row span {
  font-size: inherit;
  line-height: inherit;
  font-weight: 400;
}

.ntr-asst-reasoning-body {
  align-self: stretch;
  margin: 3px 0 2px 5px;
  padding: 2px 0 2px 10px;
  border-left: 2px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.2));
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(18px + var(--dsh-content-font-delta-secondary, 0px));
  color: var(--dsw-alias-label-tertiary, #737882);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 220px;
  overflow-y: auto;
}

/* Phase 3: Tool calls, Error card, Sent image thumbnails */
.ntr-asst-part-box {
  border-radius: var(--dsw-radius-sm, 8px);
  border: 1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.16));
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #1f2329) 3.5%, var(--dsw-alias-bg-base, #fff));
  overflow: hidden;
}

.ntr-asst-part-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 5px 8px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5f6570);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  font-weight: 400;
  text-align: left;
  cursor: pointer;
}

.ntr-asst-part-toggle-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ntr-asst-part-body {
  padding: 8px 12px 10px;
  border-top: 1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.12));
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(19px + var(--dsh-content-font-delta-secondary, 0px));
  color: var(--dsw-alias-label-secondary, #5f6570);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 280px;
  overflow-y: auto;
}

.ntr-asst-tools-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ntr-asst-tool-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ntr-asst-tool-label {
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 2px);
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary, #8f96a3);
}

.ntr-asst-tool-pre {
  margin: 0;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-base, rgba(0, 0, 0, 0.04));
  border: 1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.14));
  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12px;
  line-height: 17px;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 200px;
  overflow: auto;
}

.ntr-asst-tool-error {
  color: var(--dsw-alias-state-error-primary, #c93b37);
}

.ntr-asst-error-card {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary, #c93b37) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #c93b37) 8%, transparent);
  color: var(--dsw-alias-state-error-primary, #c93b37);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(19px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-error-card-body {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.ntr-asst-error-code {
  display: inline-block;
  margin-right: 6px;
  padding: 0 5px;
  border-radius: 4px;
  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11px;
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #c93b37) 14%, transparent);
}

.ntr-asst-msg-thumb-btn {
  padding: 0;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.2));
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.08));
  overflow: hidden;
  cursor: pointer;
  display: inline-flex;
  line-height: 0;
}

.ntr-asst-msg-thumb-img {
  width: 96px;
  height: 72px;
  object-fit: cover;
  display: block;
}

.ntr-asst-header-meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 200px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 2px);
  color: var(--dsw-alias-label-secondary, #5f6570);
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.08));
  border: 1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.14));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ntr-asst-part-disclosure {
  width: 100%;
}

.ntr-asst-part-box .ntr-asst-disclosure-row {
  padding: 6px 10px;
  min-height: 30px;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  color: var(--dsw-alias-label-secondary, #5f6570);
}

.ntr-asst-tool-accessory {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  padding-left: 8px;
  flex-shrink: 0;
}

.ntr-asst-part-box .ntr-asst-disclosure-body {
  padding: 8px 12px 10px;
  border-top: 1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.12));
  display: flex;
  flex-direction: column;
  gap: 8px;
}
`

let mountedMsgNode: HTMLStyleElement | null = null

export function ensureAssistantMsgStyle(): void {
  if (typeof document === 'undefined' || document.head === null) return
  if (mountedMsgNode !== null && mountedMsgNode.isConnected) return
  const existing = document.head.querySelector(`style[${STYLE_ATTR}="${STYLE_ID}"]`)
  if (existing instanceof HTMLStyleElement) {
    mountedMsgNode = existing
    return
  }
  const style = document.createElement('style')
  style.setAttribute(STYLE_ATTR, STYLE_ID)
  style.textContent = ASSISTANT_MSG_CSS
  document.head.appendChild(style)
  mountedMsgNode = style
}
