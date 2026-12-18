/**
 * Styles for the composer advisor control, its session settings card, and the
 * conversation-header advisor panel.
 *
 * Same material as the native picker surface (both cards reuse
 * `.ntr-nselect-menu` for the surface itself) and the same token discipline:
 * host alias tokens first, literal colours only as var() fallbacks. Nothing
 * here touches host selectors or forces touch-sized targets on desktop.
 */
export const ADVISOR_STYLE = `
/* ---- Composer trigger ---- */
.ntr-advisor-control {
  flex: none;
  white-space: nowrap;
}
.ntr-advisor-control[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-hover, #0000000d);
  color: var(--dsw-alias-label-primary, #111827);
}
.ntr-advisor-control:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb));
}

/* ---- Session settings card (portaled .ntr-nselect-menu surface) ---- */
.ntr-advisor-popover {
  width: min(320px, calc(100vw - 24px));
  min-width: min(260px, calc(100vw - 24px));
  max-width: min(328px, calc(100vw - 24px));
  max-height: min(480px, calc(100dvh - 96px));
  overflow-x: hidden;
  overflow-y: auto;
  padding: 6px;
  gap: 2px;
}
.ntr-advisor-popover button:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb));
}
.ntr-advisor-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 30px;
  padding: 4px 7px 2px;
}
.ntr-advisor-pop-title {
  display: inline-flex;
  flex: 1;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--dsw-alias-label-primary, #111827);
  font-size: 13px;
  line-height: 20px;
  font-weight: 600;
}
.ntr-advisor-popover > :not(.ntr-nselect-list) {
  flex-shrink: 0;
}
.ntr-advisor-pop-back {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 24px;
  height: 24px;
  padding: 0 0 1px;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font: inherit;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}
.ntr-advisor-pop-mode {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  flex: none;
  min-height: 24px;
  padding: 2px 4px 2px 6px;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font: inherit;
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.ntr-advisor-pop-mode > span {
  color: var(--dsw-alias-label-caption, #9ca3af);
  font-size: 14px;
  line-height: 12px;
  margin-top: -1px;
}
@media (hover: hover) {
  .ntr-advisor-pop-back:hover {
    background: var(--dsw-alias-interactive-bg-hover, #0000000d);
    color: var(--dsw-alias-label-primary, #111827);
  }
  .ntr-advisor-pop-mode:hover {
    background: var(--dsw-alias-interactive-bg-hover, #0000000d);
    color: var(--dsw-alias-label-primary, #111827);
  }
  .ntr-advisor-pop-mode:hover > span {
    color: var(--dsw-alias-label-secondary, #6b7280);
  }
}
.ntr-advisor-pop-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ntr-advisor-pop-footer {
  display: flex;
  flex-direction: column;
}
.ntr-advisor-pop-model-copy {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.ntr-advisor-pop-model-line {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.ntr-advisor-pop-session .ntr-advisor-pop-label,
.ntr-advisor-pop-model-line .ntr-advisor-pop-label {
  flex: none;
  color: var(--dsw-alias-label-primary, #111827);
  font-size: 13px;
  line-height: 20px;
  font-weight: 550;
}
.ntr-advisor-pop-model .ntr-advisor-pop-summary-model {
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-size: 13px;
  line-height: 20px;
  font-weight: 400;
}
.ntr-advisor-pop-model-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  line-height: 16px;
}
.ntr-advisor-pop-model-meta .ntr-advisor-pop-summary-channel {
  color: inherit;
  font-size: inherit;
  line-height: inherit;
  font-weight: 400;
}
.ntr-advisor-pop-model-meta .ntr-advisor-pop-summary-effort {
  display: inline-flex;
  align-items: center;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-weight: 500;
}
.ntr-advisor-pop-model-meta .ntr-advisor-pop-summary-effort::after {
  content: '';
  display: inline-block;
  margin-left: 4px;
  width: 0;
  height: 0;
  border-left: 3px solid transparent;
  border-right: 3px solid transparent;
  border-top: 4px solid currentColor;
  opacity: 0.65;
}
.ntr-advisor-pop-meta-sep {
  color: var(--dsw-alias-label-caption, #9ca3af);
}
.ntr-advisor-effort-menu {
  z-index: 1101;
  min-width: min(184px, calc(100vw - 16px));
  max-width: min(240px, calc(100vw - 16px));
  max-height: min(320px, calc(100dvh - 16px));
  overflow-y: auto;
}
.ntr-advisor-pop-model .ntr-advisor-pop-summary-model.is-stale {
  color: var(--dsw-alias-state-warn-label, #b45309);
}
.ntr-advisor-pop-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 34px;
  padding: 6px 7px;
  border-radius: var(--dsw-radius-md, 8px);
}
.ntr-advisor-pop-row-copy {
  flex: 1;
  min-width: 0;
}
.ntr-advisor-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: none;
  box-sizing: border-box;
  width: 34px;
  height: 20px;
  padding: 2px;
  border: none;
  border-radius: 999px;
  background: var(--dsw-alias-label-tertiary, #6b7280);
  cursor: pointer;
  transition: background-color 160ms ease;
}
.ntr-advisor-switch-knob {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.2);
  transition: transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.ntr-advisor-switch[aria-checked="true"] {
  background: var(--dsw-alias-button-primary-fill, #2563eb);
}
.ntr-advisor-switch[aria-checked="true"] .ntr-advisor-switch-knob {
  transform: translateX(14px);
}
.ntr-advisor-switch[aria-disabled="true"] {
  opacity: 0.55;
  cursor: default;
}
@media (hover: hover) {
  .ntr-advisor-switch:hover:not([aria-disabled="true"]) {
    filter: brightness(0.96);
  }
}
.ntr-advisor-pop-label {
  color: var(--dsw-alias-label-primary, #111827);
  font-size: 13px;
  line-height: 18px;
}
.ntr-advisor-pop-hint {
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  line-height: 16px;
  overflow-wrap: anywhere;
}
.ntr-advisor-popover > .ntr-advisor-pop-hint {
  padding: 0 7px;
}
.ntr-advisor-pop-note {
  padding: 4px 7px;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.ntr-advisor-pop-seg {
  display: inline-flex;
  flex: 0 0 auto;
  gap: 2px;
  padding: 2px;
  border-radius: var(--dsw-radius-sm, 6px);
  background: var(--dsw-alias-interactive-bg-hover, #0000000d);
}
.ntr-advisor-pop-seg > button {
  min-width: 36px;
  min-height: 24px;
  padding: 2px 9px;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
@media (hover: hover) {
  .ntr-advisor-pop-seg > button:hover:not([aria-disabled="true"]):not(.is-on) {
    color: var(--dsw-alias-label-primary, #111827);
  }
}
.ntr-advisor-pop-seg > button.is-on {
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  color: var(--dsw-alias-label-primary, #111827);
  font-weight: 550;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}
.ntr-advisor-pop-seg > button:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb));
}
.ntr-advisor-pop-seg > button[aria-disabled="true"] {
  opacity: 0.6;
  cursor: default;
}
.ntr-advisor-pop-source {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  padding: 2px 7px;
}
.ntr-advisor-pop-source-badge {
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  line-height: 16px;
  font-weight: 500;
  overflow-wrap: anywhere;
}
.ntr-advisor-pop-source-badge[data-advisor-source="session"] {
  color: var(--dsw-alias-label-primary, #111827);
  font-weight: 550;
}
.ntr-advisor-pop-link {
  flex: none;
  padding: 2px 6px;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-state-business-primary, #2563eb);
  font: inherit;
  font-size: 11px;
  line-height: 16px;
  cursor: pointer;
}
@media (hover: hover) {
  .ntr-advisor-pop-link:hover {
    background: var(--dsw-alias-interactive-bg-hover, #0000000d);
  }
}
.ntr-advisor-pop-summary-fallback {
  color: var(--dsw-alias-label-caption, #9ca3af);
  font-size: 11px;
  line-height: 16px;
  overflow-wrap: anywhere;
}
.ntr-advisor-pop-summary-model.is-stale,
.ntr-advisor-pop-summary-fallback.is-stale,
.ntr-advisor-pop-note.is-stale {
  color: var(--dsw-alias-state-warn-label, #b45309);
}
.ntr-advisor-pop-error {
  margin: 2px 0;
  padding: 7px 7px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-interactive-bg-hover-danger, #fee2e2);
  color: var(--dsw-alias-state-error-primary, #b91c1c);
  font-size: 11px;
  line-height: 16px;
  word-break: break-word;
}
.ntr-advisor-pop-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 2px 7px;
}
.ntr-advisor-pop-field .dwa-select {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-height: 30px;
  padding: 4px 8px;
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db);
  border-radius: var(--dsw-radius-sm, 6px);
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  color: var(--dsw-alias-label-primary, #111827);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
}
.ntr-advisor-pop-field .dwa-select-button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  text-align: left;
  cursor: pointer;
}
.ntr-advisor-pop-field .dwa-select-button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.ntr-advisor-pop-field .dwa-select-button-value {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ntr-advisor-pop-field .dwa-select-button > .dwa-caret {
  flex: none;
  color: var(--dsw-alias-label-tertiary, #6b7280);
}
@media (hover: hover) {
  .ntr-advisor-pop-field .dwa-select:hover:not(:disabled) {
    border-color: var(--dsw-alias-border-l1, #9ca3af);
  }
}
.ntr-advisor-pop-select {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-height: 30px;
  padding: 4px 8px;
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db);
  border-radius: var(--dsw-radius-sm, 6px);
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  color: var(--dsw-alias-label-primary, #111827);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
}
.ntr-advisor-pop-select:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb));
}
.ntr-advisor-pop-action {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 34px;
  padding: 6px 7px;
  border: none;
  border-radius: var(--dsw-radius-md, 8px);
  background: transparent;
  color: var(--dsw-alias-label-primary, #111827);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.ntr-advisor-pop-action:focus-visible {
  outline: none;
  background: var(--dsw-alias-interactive-bg-hover, #0000000d);
}
.ntr-advisor-pop-model {
  align-items: center;
  gap: 8px;
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
  touch-action: manipulation;
}
@media (hover: hover) {
  .ntr-advisor-pop-action:hover {
    background: var(--dsw-alias-interactive-bg-hover, #0000000d);
  }
}
.ntr-advisor-pop-action-hint {
  flex: none;
  width: 14px;
  color: var(--dsw-alias-label-caption, #9ca3af);
  font-size: 16px;
  line-height: 16px;
  text-align: center;
  transition: color 120ms ease, transform 120ms ease;
}
@media (hover: hover) {
  .ntr-advisor-pop-action:hover .ntr-advisor-pop-action-hint {
    color: var(--dsw-alias-label-secondary, #6b7280);
  }
  .ntr-advisor-pop-model:hover .ntr-advisor-pop-action-hint {
    transform: translateX(1px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .ntr-advisor-pop-action,
  .ntr-advisor-pop-action-hint,
  .ntr-advisor-pop-mode,
  .ntr-advisor-pop-seg > button,
  .ntr-advisor-switch,
  .ntr-advisor-switch-knob {
    transition: none;
  }
  .ntr-advisor-pop-model:hover .ntr-advisor-pop-action-hint {
    transform: none;
  }
}

/* ---- Header review panel (conversation.session.header.actions) ---- */
.ntr-advisor-panel {
  position: relative;
  display: inline-flex;
  min-width: 0;
}
.ntr-advisor-panel-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  max-width: min(360px, 46vw);
  padding: 3px 8px;
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2, #f3f4f6);
  color: inherit;
  font: inherit;
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
}
.ntr-advisor-panel-trigger:hover {
  background: var(--dsw-alias-interactive-bg-active, #0000000d);
}
.ntr-advisor-panel-trigger[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-active, #0000000d);
}
.ntr-advisor-panel-trigger:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb);
  outline-offset: 2px;
}
.ntr-advisor-panel-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-label-tertiary, #9ca3af);
}
.ntr-advisor-panel-trigger.is-reviewing .ntr-advisor-panel-dot {
  background: var(--dsw-alias-state-business-primary, #2563eb);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 18%, transparent);
}
.ntr-advisor-panel-trigger.is-advice .ntr-advisor-panel-dot,
.ntr-advisor-panel-trigger.is-unconfigured .ntr-advisor-panel-dot {
  background: var(--dsw-alias-state-warn-label, #b45309);
}
.ntr-advisor-panel-trigger.is-passed .ntr-advisor-panel-dot {
  background: var(--dsw-alias-state-success-primary, #16a34a);
}
.ntr-advisor-panel-trigger.is-failed .ntr-advisor-panel-dot {
  background: var(--dsw-alias-state-error-primary, #b91c1c);
}
.ntr-advisor-panel-trigger.is-cancelled .ntr-advisor-panel-dot,
.ntr-advisor-panel-trigger.is-disabled .ntr-advisor-panel-dot,
.ntr-advisor-panel-trigger.is-unreviewed .ntr-advisor-panel-dot {
  background: var(--dsw-alias-label-tertiary, #9ca3af);
}
.ntr-advisor-panel-trigger.is-reviewing {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 40%, transparent);
}
.ntr-advisor-panel-name,
.ntr-advisor-panel-status,
.ntr-advisor-panel-sep {
  flex: none;
  white-space: nowrap;
}
.ntr-advisor-panel-status {
  color: var(--dsw-alias-label-primary, #111827);
  font-weight: 550;
}
.ntr-advisor-panel-sep {
  color: var(--dsw-alias-label-caption, #9ca3af);
}
.ntr-advisor-panel-extra {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-variant-numeric: tabular-nums;
}
.ntr-advisor-panel-pending-count {
  color: var(--dsw-alias-state-warn-label, #b45309);
  font-weight: 550;
}
.ntr-advisor-panel-chevron {
  flex: none;
  width: 0;
  height: 0;
  margin-left: 1px;
  border-left: 4px solid transparent;
  border-right: 4px solid transparent;
  border-top: 5px solid var(--dsw-alias-label-tertiary, #9ca3af);
}
.ntr-advisor-panel-trigger[aria-expanded="true"] .ntr-advisor-panel-chevron {
  transform: rotate(180deg);
}
@media (max-width: 640px) {
  .ntr-advisor-panel-trigger {
    max-width: 62vw;
    flex-wrap: wrap;
  }
  .ntr-advisor-panel-extra {
    display: flex;
    flex: 1 0 100%;
    flex-wrap: wrap;
    gap: 4px;
    order: 2;
    overflow: visible;
    white-space: normal;
  }
  .ntr-advisor-panel-extra > .ntr-advisor-panel-sep:first-child {
    display: none;
  }
  .ntr-advisor-panel-chevron {
    order: 1;
  }
}
.ntr-advisor-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
.ntr-advisor-panel-menu {
  box-sizing: border-box;
  width: min(400px, calc(100vw - 24px));
  min-width: min(300px, calc(100vw - 24px));
  max-width: min(420px, calc(100vw - 24px));
  max-height: min(480px, calc(100dvh - 120px));
  overflow-x: hidden;
  overflow-y: auto;
  padding: 10px;
  gap: 8px;
}
.ntr-advisor-panel-menu:focus-visible {
  outline: none;
  box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(0, 0, 0, 0.16)), 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb));
}
.ntr-advisor-panel-menu button {
  font: inherit;
}
.ntr-advisor-panel-menu button:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb));
}
.ntr-advisor-panel-menu button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.ntr-advisor-panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 8px;
  padding: 0 4px 2px;
}
.ntr-advisor-panel-title {
  color: var(--dsw-alias-label-primary, #111827);
  font-size: 13px;
  line-height: 20px;
  font-weight: 600;
}
.ntr-advisor-panel-badge {
  flex: none;
  font-size: 11px;
  line-height: 16px;
  font-weight: 550;
  color: var(--dsw-alias-label-secondary, #6b7280);
}
.ntr-advisor-panel-badge.is-reviewing {
  color: var(--dsw-alias-state-business-primary, #2563eb);
}
.ntr-advisor-panel-badge.is-advice,
.ntr-advisor-panel-badge.is-unconfigured {
  color: var(--dsw-alias-state-warn-label, #b45309);
}
.ntr-advisor-panel-badge.is-passed {
  color: var(--dsw-alias-state-success-primary, #16a34a);
}
.ntr-advisor-panel-badge.is-failed {
  color: var(--dsw-alias-state-error-primary, #b91c1c);
}
.ntr-advisor-panel-sub {
  flex: 1 1 100%;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  line-height: 16px;
}
.ntr-advisor-section-title {
  color: var(--dsw-alias-label-primary, #111827);
  font-size: 12px;
  line-height: 18px;
  font-weight: 550;
}
.ntr-advisor-review-elapsed {
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
.ntr-advisor-review-active,
.ntr-advisor-pending-list,
.ntr-advisor-history {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 4px 0;
  border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
  min-width: 0;
}
.ntr-advisor-pending-list {
  gap: 8px;
}
.ntr-advisor-pending {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.ntr-advisor-pending + .ntr-advisor-pending {
  padding-top: 8px;
  border-top: 1px dashed var(--dsw-alias-border-l2, #e5e7eb);
}
.ntr-advisor-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
}
.ntr-advisor-meta > span {
  overflow-wrap: anywhere;
}
.ntr-advisor-advice {
  margin: 4px 0;
  padding: 6px 8px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-2, #f3f4f6);
  color: var(--dsw-alias-label-primary, #111827);
  font-size: 12px;
  line-height: 18px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.ntr-advisor-error {
  padding: 4px 6px;
  border-radius: var(--dsw-radius-sm, 6px);
  background: var(--dsw-alias-interactive-bg-hover-danger, #fee2e2);
  color: var(--dsw-alias-state-error-primary, #b91c1c);
  font-size: 11px;
  line-height: 16px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.ntr-advisor-stop-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}
.ntr-advisor-stop,
.ntr-advisor-pending-actions > button {
  min-height: 28px;
  padding: 3px 10px;
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db);
  border-radius: var(--dsw-radius-sm, 6px);
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  color: var(--dsw-alias-label-primary, #111827);
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
@media (hover: hover) {
  .ntr-advisor-stop:hover:not(:disabled),
  .ntr-advisor-pending-actions > button:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-active, #f3f4f6);
  }
}
.ntr-advisor-pending-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
}
.ntr-advisor-pending-confirm {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 45%, transparent);
  color: var(--dsw-alias-state-business-primary, #2563eb);
}
.ntr-advisor-history {
  min-width: 0;
}
.ntr-advisor-empty {
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 12px;
  line-height: 18px;
}
.ntr-advisor-activity-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.ntr-advisor-activity {
  margin-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
  padding-top: 8px;
  min-width: 0;
}
.ntr-advisor-activity:first-child {
  margin-top: 2px;
  border-top: none;
  padding-top: 0;
}
.ntr-advisor-activity-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
}
.ntr-advisor-activity-title,
.ntr-advisor-activity-outcome {
  font-size: 12px;
  font-weight: 550;
  color: var(--dsw-alias-label-primary, #111827);
}
.ntr-advisor-activity-outcome.is-advice {
  color: var(--dsw-alias-state-warn-label, #b45309);
}
.ntr-advisor-activity-outcome.is-no_concerns {
  color: var(--dsw-alias-state-success-primary, #16a34a);
}
.ntr-advisor-activity-outcome.is-timed_out,
.ntr-advisor-activity-outcome.is-model_unavailable,
.ntr-advisor-activity-outcome.is-provider_error,
.ntr-advisor-activity-outcome.is-protocol_error {
  color: var(--dsw-alias-state-error-primary, #b91c1c);
}
.ntr-advisor-duration {
  margin-left: auto;
  white-space: nowrap;
}
.ntr-advisor-activity-copy {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin: 6px 0;
  font-size: 12px;
  line-height: 18px;
}

/* The strict-mode criteria live behind the phrase itself so the settings row
   stays one line. The host Tooltip owns the bubble and its portal; the dotted
   underline is the only persistent affordance, and focus-visible matches it. */
.ntr-advisor-threshold-help {
  display: inline-block;
  padding: 0;
  border: 0;
  background: none;
  color: var(--dsw-alias-label-primary, #111827);
  font: inherit;
  line-height: inherit;
  white-space: nowrap;
  text-decoration-line: underline;
  text-decoration-style: dotted;
  text-decoration-thickness: 1px;
  text-underline-offset: 2px;
  cursor: help;
}
.ntr-advisor-threshold-help:hover {
  text-decoration-style: solid;
}
.ntr-advisor-threshold-help:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb));
  outline-offset: 2px;
  border-radius: 2px;
}
`
