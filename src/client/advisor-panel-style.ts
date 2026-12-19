/**
 * Header review panel (conversation.session.header.actions) styles.
 * Kept beside advisor-style.ts so the started style module stays readable and
 * under the repository's effective-line gate.
 */
export const ADVISOR_PANEL_STYLE = `
/* ---- Header review panel (conversation.session.header.actions) ---- */
.ntr-advisor-panel {
  position: relative;
  display: inline-flex;
  min-width: 0;
}
.ntr-advisor-panel-trigger {
  position: relative;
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
  /* The glow overlay is the border while a review runs: a transparent border
     keeps the pill's layout box, and the overlay covers that same box. */
  border-color: transparent;
}
/* While a review runs the trigger border carries the same travelling
   head-and-tail glow as the host's Session panel toggle: a masked 1px ring
   holding a solid head bead and fading radial-gradient tail beads animated by
   advisor-glow.ts. The overlay is out of flow; an idle trigger runs nothing. */
.ntr-advisor-panel-glow {
  position: absolute;
  /* inset resolves against the padding box; -1px reaches the border box the
     host's border-less Button gives its own glow. Matches the trigger border. */
  inset: -1px;
  overflow: clip;
  border-radius: inherit;
  color: var(--dsw-alias-label-secondary, #6b7280);
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3, #c7ccd4);
  pointer-events: none;
  opacity: 0;
  transition: opacity 400ms cubic-bezier(0.2, 0, 0, 1);
}
.ntr-advisor-panel-trigger.is-reviewing .ntr-advisor-panel-glow { opacity: 1; }
.ntr-advisor-panel-glow-track {
  --ntr-advisor-glow-ring: 1px;
  display: none;
  box-sizing: border-box;
  position: absolute;
  inset: 0;
  padding: var(--ntr-advisor-glow-ring);
  overflow: clip;
  border-radius: inherit;
  mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0);
  opacity: 0.4;
}
.ntr-advisor-panel-glow-track[data-active] { display: block; }
.ntr-advisor-glow-head,
.ntr-advisor-glow-tail {
  position: absolute;
  top: 0;
  left: 0;
  aspect-ratio: 1;
  border-radius: 50%;
  corner-shape: round;
}
.ntr-advisor-glow-head { background: currentColor; }
.ntr-advisor-glow-tail { background: radial-gradient(closest-side, currentColor 0%, transparent 100%); }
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
  max-width: min(400px, calc(100vw - 24px));
  max-height: min(528px, calc(100dvh - 120px));
  overflow-x: hidden;
  overflow-y: auto;
  padding: 0;
  gap: 0;
}
.ntr-advisor-panel-menu.has-detail {
  width: min(720px, calc(100vw - 24px));
  max-width: min(720px, calc(100vw - 24px));
  height: min(528px, calc(100dvh - 120px));
  overflow: hidden;
}
.ntr-advisor-panel-menu.has-detail.is-solo {
  width: min(480px, calc(100vw - 24px));
  max-width: min(480px, calc(100vw - 24px));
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
  flex: none;
  gap: 4px 8px;
  padding: 10px 14px 9px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
}
.ntr-advisor-panel-title {
  color: var(--dsw-alias-label-primary, #111827);
  font-size: 13px;
  line-height: 20px;
  font-weight: 600;
}
.ntr-advisor-panel-counts {
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-size: 11.5px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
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
.ntr-advisor-panel-badge.is-unconfigured {
  color: var(--dsw-alias-state-warn-label, #b45309);
}
.ntr-advisor-panel-sub {
  flex: 1 1 auto;
  margin-left: auto;
  text-align: right;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  line-height: 16px;
}
.ntr-advisor-panel-body {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}
.ntr-advisor-panel-menu:not(.has-detail) .ntr-advisor-panel-body {
  display: block;
}
.ntr-advisor-list-pane {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}
.ntr-advisor-panel-menu.has-detail .ntr-advisor-list-pane {
  flex: 0 0 236px;
  width: 236px;
  border-right: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
  background: var(--dsw-alias-bg-layer-2, #f4f5f7);
}
.ntr-advisor-panel-menu.has-detail.is-solo .ntr-advisor-list-pane {
  display: none;
}
.ntr-advisor-list-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  flex: none;
  gap: 8px;
  padding: 10px 12px 6px;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-size: 11px;
  line-height: 16px;
  font-weight: 550;
}
.ntr-advisor-list-hint {
  flex: none;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-weight: 400;
}
.ntr-advisor-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 0;
  padding: 0 7px 10px;
  min-width: 0;
  min-height: 0;
}
.ntr-advisor-panel-menu.has-detail .ntr-advisor-list {
  flex: 1 1 auto;
  overflow-y: auto;
}
.ntr-advisor-panel-menu:not(.has-detail) .ntr-advisor-list {
  padding-bottom: 10px;
}
.ntr-advisor-record {
  min-width: 0;
  list-style: none;
}
.ntr-advisor-record-btn {
  display: flex;
  flex-direction: column;
  width: 100%;
  padding: 7px 8px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.ntr-advisor-record-btn:hover {
  background: var(--dsw-alias-interactive-bg-active, #0000000d);
}
.ntr-advisor-record-btn.is-selected {
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  border-color: var(--dsw-alias-border-l2, #e3e6eb);
  box-shadow: inset 2px 0 0 var(--dsw-alias-state-business-primary, #2563eb), 0 1px 2px rgba(0, 0, 0, 0.04);
}
.ntr-advisor-record-btn:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb));
  outline-offset: -1px;
  box-shadow: none;
}
.ntr-advisor-record-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.ntr-advisor-record-outcome {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-size: 12px;
  line-height: 18px;
  font-weight: 550;
}
.ntr-advisor-record-outcome::before {
  content: "";
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.ntr-advisor-record-outcome.is-advice {
  color: var(--dsw-alias-state-warn-label, #b45309);
}
.ntr-advisor-record-outcome.is-no_concerns {
  color: var(--dsw-alias-state-success-primary, #16a34a);
}
.ntr-advisor-record-outcome.is-timed_out,
.ntr-advisor-record-outcome.is-model_unavailable,
.ntr-advisor-record-outcome.is-provider_error,
.ntr-advisor-record-outcome.is-protocol_error {
  color: var(--dsw-alias-state-error-primary, #b91c1c);
}
.ntr-advisor-record-outcome.is-cancelled {
  color: var(--dsw-alias-label-tertiary, #6b7280);
}
.ntr-advisor-record-outcome.is-reviewing {
  color: var(--dsw-alias-state-business-primary, #2563eb);
}
.ntr-advisor-record-outcome.is-reviewing::before {
  animation: ntr-advisor-record-pulse 1.6s ease-in-out infinite;
}
@keyframes ntr-advisor-record-pulse {
  50% { opacity: 0.3; }
}
@media (prefers-reduced-motion: reduce) {
  .ntr-advisor-record-outcome.is-reviewing::before { animation: none; }
  .ntr-advisor-panel-glow { transition: none; }
  .ntr-advisor-panel-glow-track[data-active] { display: none; }
}
.ntr-advisor-record-flag {
  flex: none;
  padding: 0 5px;
  border-radius: 4px;
  font-size: 10.5px;
  line-height: 16px;
}
.ntr-advisor-record-flag.is-warn {
  background: var(--dsw-alias-state-warn-tertiary, #fffbeb);
  color: var(--dsw-alias-state-warn-label, #b45309);
}
.ntr-advisor-record-flag.is-bad {
  background: var(--dsw-alias-state-error-tertiary, #fef2f2);
  color: var(--dsw-alias-state-error-primary, #b91c1c);
}
.ntr-advisor-record-time {
  flex: none;
  margin-left: auto;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.ntr-advisor-record-chevron {
  flex: none;
  width: 6px;
  height: 6px;
  margin-left: 1px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  transform: rotate(-45deg);
}
.ntr-advisor-record-pos {
  display: block;
  margin-top: 1px;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-size: 11px;
  line-height: 16px;
}
.ntr-advisor-record-gist {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 1;
  margin-top: 2px;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-size: 11.5px;
  line-height: 17px;
}

.ntr-advisor-detail {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  background: var(--dsw-alias-bg-layer-1, #ffffff);
}
.ntr-advisor-detail:focus {
  outline: none;
}
.ntr-advisor-detail:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb));
  outline-offset: -2px;
}
.ntr-advisor-detail-head {
  display: flex;
  align-items: baseline;
  flex: none;
  gap: 8px;
  padding: 12px 16px 0;
}
.ntr-advisor-detail-head .ntr-advisor-record-outcome {
  font-size: 12.5px;
}
.ntr-advisor-detail-time {
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.ntr-advisor-detail-duration {
  margin-left: auto;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.ntr-advisor-detail-close {
  flex: none;
  min-height: 22px;
  padding: 0 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  line-height: 16px;
  cursor: pointer;
}
.ntr-advisor-detail-close:hover {
  background: var(--dsw-alias-interactive-bg-active, #0000000d);
  color: var(--dsw-alias-label-primary, #111827);
}
.ntr-advisor-detail-sub {
  flex: none;
  padding: 2px 16px 0;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  line-height: 16px;
}
.ntr-advisor-detail-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 16px 8px;
}
.ntr-advisor-detail-foot {
  flex: none;
  padding: 0 16px 2px;
  border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
}
.ntr-advisor-detail-note {
  margin: 4px 0;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-size: 12px;
  line-height: 18px;
}
.ntr-advisor-detail-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  flex: none;
  gap: 6px 8px;
  padding: 9px 16px 11px;
  border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
}
.ntr-advisor-detail-actions > button {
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
  .ntr-advisor-detail-actions > button:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-active, #f3f4f6);
  }
}
.ntr-advisor-detail-actions > .ntr-advisor-pending-confirm {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 45%, transparent);
  color: var(--dsw-alias-state-business-primary, #2563eb);
}
.ntr-advisor-detail-actions > .ntr-advisor-error,
.ntr-advisor-detail-actions > .ntr-advisor-pop-hint {
  flex: 1 1 100%;
}

.ntr-advisor-facts > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 8px 0 7px;
  list-style: none;
  cursor: pointer;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-size: 11px;
  line-height: 16px;
}
.ntr-advisor-facts > summary::-webkit-details-marker {
  display: none;
}
.ntr-advisor-facts-label {
  flex: none;
  font-weight: 550;
}
.ntr-advisor-facts-brief {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary, #6b7280);
}
.ntr-advisor-facts-chevron {
  flex: none;
  width: 6px;
  height: 6px;
  margin-left: auto;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  opacity: 0.55;
  transform: rotate(45deg) translateY(-2px);
  transition: transform 0.15s ease;
}
.ntr-advisor-facts[open] .ntr-advisor-facts-chevron {
  transform: rotate(225deg) translateY(1px);
}
.ntr-advisor-facts-grid {
  display: grid;
  gap: 4px;
  margin: 0;
  padding: 8px 0 4px;
  border-top: 1px solid var(--dsw-alias-border-l3, #eef0f3);
}
.ntr-advisor-facts-row {
  display: grid;
  grid-template-columns: 38px minmax(0, 1fr);
  gap: 8px;
}
.ntr-advisor-facts-row dt {
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  line-height: 16px;
}
.ntr-advisor-facts-row dd {
  margin: 0;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-size: 11px;
  line-height: 16px;
  overflow-wrap: anywhere;
}

/* Shared with the transient overlay and the settings card; keep these rules
   even though the header panel no longer renders the full activity list. */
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
.ntr-advisor-stop {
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
  .ntr-advisor-stop:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-active, #f3f4f6);
  }
}
.ntr-advisor-empty {
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 12px;
  line-height: 18px;
  padding: 0 8px 10px;
}
.ntr-advisor-list,
.ntr-advisor-detail-scroll {
  scrollbar-width: thin;
  scrollbar-color: var(--dsw-alias-border-l1, #c7ccd4) transparent;
}

@media (max-width: 640px) {
  .ntr-advisor-panel-menu.has-detail .ntr-advisor-list-pane {
    display: none;
  }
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
