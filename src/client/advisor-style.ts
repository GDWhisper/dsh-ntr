/**
 * Styles for the composer advisor control and its anchored card.
 *
 * Same material as the native picker surface (the card reuses
 * `.ntr-nselect-menu` for the surface itself) and the same token discipline:
 * host alias tokens first, literal colours only as var() fallbacks.
 */
export const ADVISOR_STYLE = `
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
.ntr-advisor-popover {
  width: min(320px, calc(100vw - 24px));
  min-width: min(260px, calc(100vw - 24px));
  max-width: min(340px, calc(100vw - 24px));
  max-height: min(420px, calc(100dvh - 96px));
  overflow-x: hidden;
  overflow-y: auto;
  padding: 10px;
  gap: 8px;
}
.ntr-advisor-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 4px 2px;
}
.ntr-advisor-pop-title {
  color: var(--dsw-alias-label-primary, #111827);
  font-size: 13px;
  line-height: 20px;
  font-weight: 600;
}
.ntr-advisor-pop-status {
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  line-height: 16px;
}
.ntr-advisor-pop-status.is-on {
  color: var(--dsw-alias-state-success-primary, #16a34a);
}
.ntr-advisor-pop-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 2px 4px;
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
}
.ntr-advisor-pop-note {
  padding: 4px;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-size: 12px;
  line-height: 18px;
}
.ntr-advisor-pop-seg {
  display: inline-flex;
  flex: 0 0 auto;
  gap: 2px;
  padding: 2px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-2, #f3f4f6);
}
.ntr-advisor-pop-seg > button {
  min-width: 38px;
  min-height: 26px;
  padding: 2px 10px;
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
@media (hover: hover) {
  .ntr-advisor-pop-seg > button:hover:not([aria-disabled="true"]) {
    background: var(--dsw-alias-interactive-bg-hover, #0000000d);
  }
}
.ntr-advisor-pop-seg > button.is-on {
  border-color: var(--dsw-alias-border-l2, #e5e7eb);
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  color: var(--dsw-alias-label-primary, #111827);
  font-weight: 550;
}
.ntr-advisor-pop-seg > button:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb));
}
.ntr-advisor-pop-seg > button[aria-disabled="true"] {
  opacity: 0.6;
  cursor: default;
}
.ntr-advisor-pop-summary {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-2, #f3f4f6);
}
.ntr-advisor-pop-summary-channel {
  color: var(--dsw-alias-label-primary, #111827);
  font-size: 12px;
  line-height: 18px;
  font-weight: 550;
  overflow-wrap: anywhere;
}
.ntr-advisor-pop-summary-model {
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  line-height: 16px;
  overflow-wrap: anywhere;
}
.ntr-advisor-pop-summary-fallback {
  color: var(--dsw-alias-label-caption, #9ca3af);
  font-size: 11px;
  line-height: 16px;
}
.ntr-advisor-pop-summary-model.is-stale,
.ntr-advisor-pop-summary-fallback.is-stale,
.ntr-advisor-pop-note.is-stale {
  color: var(--dsw-alias-state-warn-label, #b45309);
}
.ntr-advisor-pop-error {
  padding: 6px 8px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-interactive-bg-hover-danger, #fee2e2);
  color: var(--dsw-alias-state-error-primary, #b91c1c);
  font-size: 11px;
  line-height: 16px;
  word-break: break-word;
}
.ntr-advisor-pop-action {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 34px;
  padding: 5px 8px;
  border: none;
  border-radius: var(--dsw-radius-md, 8px);
  background: transparent;
  color: var(--dsw-alias-label-primary, #111827);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}
.ntr-advisor-pop-action:focus-visible {
  outline: none;
  background: var(--dsw-alias-interactive-bg-hover, #0000000d);
}
@media (hover: hover) {
  .ntr-advisor-pop-action:hover {
    background: var(--dsw-alias-interactive-bg-hover, #0000000d);
  }
}
.ntr-advisor-stop {
  align-self: flex-start;
  margin-top: 6px;
  min-height: 28px;
}
.ntr-advisor-activity {
  margin-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
  padding-top: 8px;
}
.ntr-advisor-activity-title,
.ntr-advisor-activity-outcome {
  font-size: 12px;
  font-weight: 550;
}
.ntr-advisor-activity-copy {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin: 6px 0;
  font-size: 12px;
  line-height: 18px;
}
.ntr-advisor-activity-actions {
  display: flex;
  gap: 6px;
}
.ntr-advisor-activity-actions > button {
  flex: 1;
}
.ntr-advisor-pop-action-hint {
  color: var(--dsw-alias-label-caption, #9ca3af);
  font-size: 18px;
  line-height: 16px;
}
`
