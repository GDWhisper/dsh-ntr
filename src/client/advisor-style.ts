import { ADVISOR_PANEL_STYLE } from './advisor-panel-style.ts'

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
.ntr-advisor-control-icon {
  display: none;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
}
@media (hover: hover) {
  .ntr-advisor-control:hover {
    background: var(--dsw-alias-interactive-bg-hover, #0000000d);
    color: var(--dsw-alias-label-primary, #111827);
  }
}
.ntr-advisor-control[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-hover, #0000000d);
  color: var(--dsw-alias-label-primary, #111827);
}
.ntr-advisor-control:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb));
}
/* Compact icon-only trigger inside narrow composer bars (same 560px container
   threshold as InputBar.module.css and native-select-style.ts). */
@container (max-width: 560px) {
  .ntr-advisor-control {
    position: relative;
    justify-content: center;
    box-sizing: border-box;
    width: 28px;
    height: 28px;
    min-width: 28px;
    padding: 0;
  }
  .ntr-advisor-control-icon {
    display: inline-flex;
  }
  .ntr-advisor-control-label,
  .ntr-advisor-control-state {
    display: none;
  }
  .ntr-advisor-control:not(.is-on):not(.is-unconfigured) .ntr-advisor-control-icon {
    opacity: 0.72;
  }
  .ntr-advisor-control-dot {
    position: absolute;
    top: 2px;
    right: 2px;
    box-sizing: border-box;
    width: 6px;
    height: 6px;
    border: 1.5px solid var(--dsw-alias-label-tertiary, #9ca3af);
    border-radius: 50%;
    background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1, #ffffff));
    box-shadow: 0 0 0 1px var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1, #ffffff));
    pointer-events: none;
  }
  .ntr-advisor-control.is-on .ntr-advisor-control-dot {
    border: 0;
    background: var(--dsw-alias-state-success-primary, #16a34a);
  }
  .ntr-advisor-control.is-unconfigured .ntr-advisor-control-dot {
    border: 0;
    background: var(--dsw-alias-state-warn-label, #b45309);
  }
  @media (pointer: coarse) {
    .ntr-advisor-control {
      width: 32px;
      height: 32px;
      min-width: 32px;
      min-height: 32px;
    }
    .ntr-advisor-control-dot {
      top: 4px;
      right: 4px;
    }
  }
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
${ADVISOR_PANEL_STYLE}
`
