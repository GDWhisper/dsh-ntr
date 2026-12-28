/**
 * Stylesheet for the elicitation form dock (`ElicitationDock` / `ElicitationAskCard`)
 * mounted in `conversation.input.dock` and mirrored in the settings ledger.
 *
 * Kept in its own module so `acp-ui.tsx` stays well under its line-count cap.
 */
export const ELICITATION_STYLE = `
.ntr-elicit-dock { gap: 8px; max-height: min(48vh, 460px); }
.ntr-elicit-cards { display: flex; flex-direction: column; gap: 8px; }
.ntr-elicit-cards[hidden] { display: none; }
.ntr-elicit-collapse { padding: 2px 6px; font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); }
.ntr-elicit-collapsed {
  display: flex; align-items: center; gap: 8px;
  padding: 6px 10px; border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db);
  background: var(--dsw-alias-bg-layer-1, #fff);
}
.ntr-elicit-collapsed-text { flex: 1; min-width: 0; color: var(--dsw-alias-label-secondary, #6b7280); word-break: break-word; }
.ntr-elicit-card {
  position: relative; overflow: hidden;
  display: flex; flex-direction: column; gap: 10px;
  padding-block: 12px; padding-inline: 16px 14px;
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1, #fff);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.04);
  font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(22px + var(--dsh-content-font-delta-secondary, 0px));
}
.ntr-elicit-card::before {
  content: ''; position: absolute; inset-inline-start: 0; top: 0; bottom: 0; width: 3px;
  background: var(--dsw-alias-state-business-primary, #2563eb);
}
.ntr-elicit-head { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.ntr-elicit-head-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 8px; min-width: 0; }
.ntr-elicit-title { flex: 1 1 auto; min-width: 0; font-size: var(--dsh-content-font-size, 14px); line-height: calc(24px + var(--dsh-content-font-delta, 0px)); font-weight: 600; color: var(--dsw-alias-label-primary, inherit); word-break: break-word; }
.ntr-elicit-head-meta { flex: none; display: inline-flex; align-items: center; gap: 6px; }
.ntr-elicit-step {
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); padding: 1px 7px; border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2, #f3f4f6);
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-variant-numeric: tabular-nums; white-space: nowrap;
}
.ntr-elicit-desc { color: var(--dsw-alias-label-secondary, #6b7280); word-break: break-word; }
.ntr-elicit-omitted { color: var(--dsw-alias-state-warn-primary, #d97706); }
.ntr-elicit-fields { display: flex; flex-direction: column; gap: 10px; }
.ntr-elicit-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.ntr-elicit-field-companion {
  gap: 5px; padding-top: 8px;
  border-top: 1px dashed var(--dsw-alias-border-l3, #e5e7eb);
}
.ntr-elicit-checkbox-row { flex-direction: row; align-items: center; flex-wrap: wrap; gap: 6px; cursor: pointer; }
.ntr-elicit-field-label { font-weight: 500; line-height: 1.5; color: var(--dsw-alias-label-primary, inherit); word-break: break-word; }
.ntr-elicit-field-companion > .ntr-elicit-field-label {
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); font-weight: 500; line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  color: var(--dsw-alias-label-secondary, #6b7280);
}
.ntr-elicit-required { margin-inline-start: 3px; color: var(--dsw-alias-state-error-primary, #b91c1c); }
.ntr-elicit-field-desc { font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); color: var(--dsw-alias-label-secondary, #6b7280); word-break: break-word; }
.ntr-elicit-options { display: flex; flex-direction: column; gap: 5px; }
.ntr-elicit-option {
  display: flex; align-items: flex-start; gap: 8px;
  font: inherit; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  padding: 7px 10px; border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db);
  background: var(--dsw-alias-bg-base, var(--dsw-alias-bg-layer-1, #fff));
  color: inherit; cursor: pointer; text-align: start;
  transition: border-color 120ms ease, background-color 120ms ease;
}
.ntr-elicit-option:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2, #f3f4f6);
  border-color: var(--dsw-alias-border-l1, #cbd5e1);
}
.ntr-elicit-option.is-selected {
  border-color: var(--dsw-alias-state-business-primary, #2563eb);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 8%, var(--dsw-alias-bg-layer-1, #fff));
}
.ntr-elicit-option:disabled { opacity: 0.5; cursor: default; }
.ntr-elicit-option:focus-visible, .ntr-elicit-submit:focus-visible, .ntr-elicit-secondary:focus-visible, .ntr-elicit-quiet:focus-visible, .ntr-elicit-input:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 2px;
}
.ntr-elicit-indicator {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 15px; height: 15px;
  margin-top: calc((20px + var(--dsh-content-font-delta-secondary, 0px) - 15px) / 2);
  color: var(--dsw-alias-label-tertiary, #9ca3af);
  transition: color 120ms ease;
}
.ntr-elicit-indicator > svg { display: block; width: 15px; height: 15px; }
.ntr-elicit-indicator.is-selected { color: var(--dsw-alias-state-business-primary, #2563eb); }
.ntr-elicit-option-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ntr-elicit-option-label { font-weight: 500; word-break: break-word; }
.ntr-elicit-rec-badge {
  display: inline-block; margin-inline-start: 4px; padding: 0 5px; border-radius: 4px;
  font-size: 10.5px; font-weight: 500; line-height: 1.5; vertical-align: 1px;
  color: var(--dsw-alias-state-business-primary, #2563eb);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 10%, transparent);
}
.ntr-elicit-option-desc { font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); color: var(--dsw-alias-label-secondary, #6b7280); word-break: break-word; }
.ntr-elicit-input {
  box-sizing: border-box; width: 100%; font: inherit; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  padding: 6px 10px; border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db);
  background: var(--dsw-alias-bg-base, var(--dsw-alias-bg-layer-1, #fff));
  color: inherit;
}
.ntr-elicit-input::placeholder { color: var(--dsw-alias-label-tertiary, #9ca3af); }
.ntr-elicit-actions {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px;
  padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l3, #e5e7eb);
}
.ntr-elicit-actions-nav, .ntr-elicit-actions-dismiss { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.ntr-elicit-submit {
  font: inherit; font-size: var(--dsh-content-font-size-secondary, 13px); font-weight: 500; line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); padding: 4px 12px;
  border-radius: 7px; border: 1px solid var(--dsw-alias-state-business-primary, #2563eb);
  background: var(--dsw-alias-state-business-primary, #2563eb);
  color: var(--dsw-alias-label-primary-foreground, #fff); cursor: pointer;
}
.ntr-elicit-submit:disabled { opacity: 0.5; cursor: default; }
.ntr-elicit-secondary {
  font: inherit; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); padding: 4px 10px;
  border-radius: 7px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db);
  background: var(--dsw-alias-bg-layer-2, #f3f4f6);
  color: var(--dsw-alias-label-primary, inherit); cursor: pointer;
}
.ntr-elicit-secondary:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-elicit-secondary:disabled { opacity: 0.5; cursor: default; }
.ntr-elicit-quiet {
  font: inherit; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); padding: 4px 8px;
  border-radius: 7px; border: 1px solid transparent; background: none;
  color: var(--dsw-alias-label-secondary, #6b7280); cursor: pointer;
}
.ntr-elicit-quiet:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, #0000000d); color: var(--dsw-alias-label-primary, inherit); }
.ntr-elicit-quiet:disabled { opacity: 0.5; cursor: default; }
`
