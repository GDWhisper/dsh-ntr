/**
 * Stylesheet for the conversation plan dock (`AcpPlanDock`), mounted in
 * `conversation.input.dock`. Mirrors DSH's native `TodoPanel.module.css`
 * geometry and host design tokens so NTR conversations match native todos in
 * both light and dark themes, with safe fallbacks for older hosts and tests.
 */
export const PLAN_DOCK_STYLE = `
.ntr-plan-dock {
  box-sizing: border-box;
  flex: none;
  overflow: hidden;
  margin: 0 auto 14px;
  width: calc(
    100% -
    var(--dsh-composer-side-clearance, 16px) -
    var(--dsh-composer-side-clearance, 16px) -
    var(--dsh-composer-dock-inset, 8px) -
    var(--dsh-composer-dock-inset, 8px) -
    var(--dsh-composer-dock-inset, 8px) -
    var(--dsh-composer-dock-inset, 8px)
  );
  max-width: calc(
    var(--dsh-composer-card-max-width, 920px) -
    var(--dsh-composer-dock-inset, 8px) -
    var(--dsh-composer-dock-inset, 8px) -
    var(--dsh-composer-dock-inset, 8px) -
    var(--dsh-composer-dock-inset, 8px)
  );
  border: 0;
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1, #e5e7eb);
  border-radius: var(--dsw-radius-lg, 10px);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #fff));
  backdrop-filter: var(--dsw-menu-backdrop-filter, none);
  box-shadow: var(--dsw-elevation-panel, 0 2px 10px rgba(0, 0, 0, 0.08));
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2, rgba(0, 0, 0, 0.2));
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2, rgba(0, 0, 0, 0.35));
}
.ntr-plan-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 6px 12px;
}
.ntr-plan-header {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.ntr-plan-header:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb);
  outline-offset: 2px;
  border-radius: 6px;
}
.ntr-plan-lead {
  display: grid;
  flex: none;
  place-items: center;
  color: var(--dsw-alias-label-tertiary, #9ca3af);
}
.ntr-plan-title {
  flex: none;
  font-size: 13px;
  line-height: 24px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #111827);
}
.ntr-plan-progress {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  line-height: 20px;
  font-weight: 400;
  color: var(--dsw-alias-label-tertiary, #9ca3af);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ntr-plan-chevron {
  display: grid;
  flex: none;
  place-items: center;
  color: var(--dsw-alias-label-tertiary, #9ca3af);
}
.ntr-plan-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 180px;
  overflow-y: auto;
}
.ntr-plan-item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary, #4b5563);
}
.ntr-plan-glyph {
  display: grid;
  flex: none;
  place-items: center;
  width: 16px;
  height: 16px;
}
.ntr-plan-content {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ntr-plan-item[data-status="skipped"] .ntr-plan-content {
  color: var(--dsw-alias-label-tertiary, #9ca3af);
}
.ntr-plan-item[data-status="failed"] .ntr-plan-content {
  color: var(--dsw-alias-state-error-primary, #dc2626);
}
.ntr-plan-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-label-tertiary, #9ca3af);
}
.ntr-plan-dot.is-done {
  background: var(--dsw-alias-state-success-primary, #22c55e);
}
.ntr-plan-dot.is-ongoing {
  background: var(--dsw-alias-state-business-primary, #2563eb);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 20%, transparent);
}
.ntr-plan-dot.is-error {
  background: var(--dsw-alias-state-error-primary, #dc2626);
}
`
