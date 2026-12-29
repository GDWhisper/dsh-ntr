/**
 * Styles for the native-looking composer select kit (`native-select.tsx`).
 *
 * These are the measured visual rules of the host's `ModelSelect` and
 * `PermissionSelect`: 28px trigger, 13/20 label-secondary text, 4px gap,
 * caption-tone effort text and chevron, 34px list rows with a trailing check,
 * a 4px-inset elevated surface with a 240-420px width envelope. Only the
 * selectors and the axis composition are NTR's; every dimension, tone and
 * radius is copied from the host so the two controls read as the same material
 * as the native ones next door.
 *
 * Colour discipline follows the repository rule: host alias tokens first,
 * literal colours only as var() fallbacks. The surface uses the menu material
 * tokens (`--dsw-menu-surface-fill`, `--dsw-menu-backdrop-filter`,
 * `--dsw-elevation-prominent`) with layer fallbacks for hosts that predate
 * them.
 */
export const NATIVE_SELECT_STYLE = `
/* ---- Trigger ---- */
.ntr-nselect-trigger {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  /* The native trigger's preferred width; the cap is row-relative so the
     submit button (34px + gap + slack) always keeps its place on a narrow
     composer. 56px mirrors the cluster cap from issue #42. */
  max-width: min(360px, calc(100cqw - 56px));
  height: 28px;
  padding: 0 4px 0 8px;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
  font-weight: 400;
  text-align: left;
  cursor: pointer;
}
.ntr-nselect-trigger.is-permission {
  max-width: min(220px, calc(45cqw - 40px));
  font-weight: 500;
}
@media (hover: hover) {
  .ntr-nselect-trigger:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover, #0000000d);
  }
}
.ntr-nselect-trigger:focus-visible {
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb));
}
.ntr-nselect-trigger:disabled {
  color: var(--dsw-alias-label-dimmed, #9ca3af);
  cursor: default;
}
/* Agent mark on the model trigger: identity without spending the label's
   pixels, so a phone-sized composer keeps the model name readable. */
.ntr-nselect-prefix-icon,
.ntr-nselect-icon {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
}
.ntr-nselect-prefix-icon svg,
.ntr-nselect-icon svg {
  width: 14px;
  height: 14px;
}
/* Configured agent icon (AgentIcon's <img> branch): same box as the brand
   glyph, cover-cropped so a non-square image is not squashed. */
.ntr-nselect-prefix-icon img,
.ntr-nselect-icon img {
  display: block;
  width: 14px;
  height: 14px;
  border-radius: 3px;
  object-fit: cover;
}
/* The host permission trigger turns icon-only at this composer width; NTR's
   permission seat follows the same rule instead of wrapping to a second row. */
@container (max-width: 460px) {
  .ntr-nselect-trigger.is-permission:has(.ntr-nselect-icon) .ntr-nselect-label {
    display: none;
  }
}
.ntr-nselect-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ntr-nselect-caption {
  /* The effort level is short and must stay readable: it never shrinks, the
     model label ellipsizes when the trigger runs out of width. */
  flex: 0 0 auto;
  max-width: 50%;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-caption, #9ca3af);
}
.ntr-nselect-chevron {
  display: inline-flex;
  flex: 0 0 auto;
  color: var(--dsw-alias-label-caption, #9ca3af);
  transition: transform 120ms ease;
}
.ntr-nselect-chevron.is-open {
  transform: rotate(180deg);
}
.ntr-nselect-trigger.ntr-acp-shatter {
  animation: ntr-acp-shatter-chip 460ms cubic-bezier(0.4, 0, 0.8, 0.4) both;
  pointer-events: none;
}

/* ---- Surface ---- */
.ntr-nselect-menu {
  box-sizing: border-box;
  position: fixed;
  z-index: 1100;
  display: flex;
  flex-direction: column;
  width: fit-content;
  height: fit-content;
  min-width: min(240px, calc(100vw - 24px));
  max-width: min(420px, calc(100vw - 24px));
  max-height: min(360px, calc(100dvh - 96px));
  overflow: hidden;
  padding: 4px;
  border: 0;
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-menu-surface-fill, var(--dsw-alias-bg-layer-1, #ffffff));
  backdrop-filter: var(--dsw-menu-backdrop-filter, none);
  box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(0, 0, 0, 0.16));
  color: var(--dsw-alias-label-primary, #111827);
  outline: none;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2, #d1d5db);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2, #9ca3af);
}
.ntr-nselect-menu.is-mode {
  min-width: min(180px, calc(100vw - 24px));
  max-width: min(280px, calc(100vw - 24px));
  max-height: min(320px, calc(100dvh - 96px));
}
.ntr-nselect-list {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
}

/* ---- Root cells (the two-level menu's first pane) ---- */
.ntr-nselect-cell {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 6px;
  width: auto;
  min-width: 100%;
  height: 34px;
  padding: 0 8px;
  border: none;
  border-radius: var(--dsw-radius-md, 8px);
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-primary, #111827);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}
.ntr-nselect-cell:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover, #0000000d);
}
@media (hover: hover) {
  .ntr-nselect-cell:hover {
    background: var(--dsw-alias-interactive-bg-hover, #0000000d);
  }
}
.ntr-nselect-cell-label {
  flex: 0 0 auto;
  white-space: nowrap;
}
.ntr-nselect-cell-value {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: right;
  color: var(--dsw-alias-label-tertiary, #6b7280);
}
.ntr-nselect-cell-chevron {
  display: inline-flex;
  flex: 0 0 auto;
  width: 12px;
  height: 12px;
  color: var(--dsw-alias-menu-icon, #9ca3af);
}

/* ---- Option rows ---- */
.ntr-nselect-option {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 6px;
  width: auto;
  min-width: 100%;
  min-height: 34px;
  padding: 5px 7px;
  border: none;
  border-radius: var(--dsw-radius-md, 8px);
  outline: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.ntr-nselect-option:focus-visible,
.ntr-nselect-option.is-active:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-interactive-bg-hover, #0000000d);
}
@media (hover: hover) {
  .ntr-nselect-option:hover:not(:disabled):not([aria-disabled="true"]) {
    background: var(--dsw-alias-interactive-bg-hover, #0000000d);
  }
}
.ntr-nselect-option:disabled,
.ntr-nselect-option[aria-disabled="true"] {
  color: var(--dsw-alias-label-dimmed, #9ca3af);
  cursor: default;
}
.ntr-nselect-option-icon {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary, #6b7280);
}
.ntr-nselect-option-icon svg {
  width: 16px;
  height: 16px;
}
.ntr-nselect-option-icon img {
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 3px;
  object-fit: cover;
}
.ntr-nselect-option-copy {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}
.ntr-nselect-option-label {
  overflow: hidden;
  font-size: 13px;
  line-height: 18px;
  font-weight: 400;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ntr-nselect-option-detail {
  overflow: hidden;
  color: var(--dsw-alias-label-caption, #9ca3af);
  font-size: 11px;
  line-height: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ntr-nselect-option-trailing {
  flex: 0 0 auto;
  margin-left: 6px;
  color: var(--dsw-alias-label-caption, #9ca3af);
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ntr-nselect-check {
  display: grid;
  place-items: center;
  flex: 0 0 14px;
  color: var(--dsw-alias-label-primary, #111827);
}
.ntr-nselect-check svg {
  width: 14px;
  height: 14px;
}
.ntr-nselect-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
}

/* ---- Action rows (refresh / open settings) ---- */
.ntr-nselect-action {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 6px;
  width: auto;
  min-width: 100%;
  min-height: 34px;
  padding: 5px 7px;
  border: none;
  border-radius: var(--dsw-radius-md, 8px);
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.ntr-nselect-action:hover:not(:disabled):not([aria-disabled="true"]),
.ntr-nselect-action:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover, #0000000d);
}
.ntr-nselect-action:disabled,
.ntr-nselect-action[aria-disabled="true"] {
  color: var(--dsw-alias-label-dimmed, #9ca3af);
  cursor: default;
}
.ntr-nselect-footer {
  display: flex;
  flex-direction: column;
  margin-top: 3px;
  padding-top: 3px;
  border-top: 0.5px solid var(--dsw-alias-border-l2, #e5e7eb);
}

/* ---- Group heading ---- */
.ntr-nselect-group {
  display: flex;
  flex-direction: column;
}
.ntr-nselect-group-label {
  padding: 6px 8px 2px;
  color: var(--dsw-alias-label-caption, #9ca3af);
  font-size: 11px;
  line-height: 16px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ntr-nselect-note {
  padding: 2px 8px 6px;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  line-height: 16px;
}

/* ---- Search ---- */
.ntr-nselect-search-row {
  position: relative;
  flex-shrink: 0;
  margin: 2px 0 3px;
}
.ntr-nselect-search {
  box-sizing: border-box;
  width: 100%;
  height: auto;
  padding: 5px 34px 5px 7px;
  border: 0;
  border-radius: var(--dsw-radius-md, 8px);
  outline: none;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
  line-height: normal;
}
.ntr-nselect-search::placeholder {
  color: var(--dsw-alias-label-caption, #9ca3af);
}
.ntr-nselect-search-clear {
  position: absolute;
  top: 50%;
  right: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 50%;
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7280);
  cursor: pointer;
  transform: translateY(-50%);
}
.ntr-nselect-search-clear:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover, #0000000d);
}
@media (hover: hover) {
  .ntr-nselect-search-clear:hover {
    background: var(--dsw-alias-interactive-bg-hover, #0000000d);
  }
}
@media (pointer: coarse) {
  .ntr-nselect-search {
    font-size: 16px;
  }
}

/* ---- Status strips ---- */
.ntr-nselect-status {
  padding: 8px;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 12px;
  line-height: 18px;
}
.ntr-nselect-error {
  margin-bottom: 3px;
  padding: 6px 7px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-interactive-bg-hover-danger, #fee2e2);
  color: var(--dsw-alias-state-error-primary, #b91c1c);
  font-size: 11px;
  line-height: 16px;
  word-break: break-word;
}

/* ---- Narrow composer ---- */
@container (max-width: 560px) {
  .ntr-nselect-trigger {
    max-width: calc(100cqw - 56px);
    padding-left: 6px;
  }
  /* The model trigger shares the row with the tools group (permission seat)
     and the submit button. At this width its max-content width is what pushes
     the trailing group onto a second line for long model names; cap it so the
     tools and the submit button keep their line, and let the label ellipsize
     like the native selector does. */
  .ntr-nselect-trigger:not(.is-permission) {
    max-width: calc(100cqw - 150px);
  }
  .ntr-nselect-trigger.is-permission {
    max-width: min(160px, calc(45cqw - 32px));
  }
}

@media (prefers-reduced-motion: reduce) {
  .ntr-nselect-chevron {
    transition: none;
  }
}
`
