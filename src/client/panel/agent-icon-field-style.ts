/**
 * Styles for AgentIconField (agent-icon-field.tsx). panel/styles.ts appends
 * this string to its single stylesheet, after the shared button / input rules,
 * so these layout tweaks win without duplicating the whole settings-page skin.
 *
 * Every selector is scoped to .dwa-icon-field* and every color is a host
 * alias token with a literal fallback only inside var() (AGENTS.md
 * constraint 34): the host theme owns light / dark and no theme selector lives
 * here. The drag highlight reuses the same business-tertiary token the panel
 * already uses for info surfaces.
 */
export const AGENT_ICON_FIELD_STYLE = `
.dwa-icon-field { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.dwa-icon-field-label { display: block; }
.dwa-icon-field-main { display: flex; align-items: stretch; gap: 10px; min-width: 0; }
.dwa-icon-field-preview { flex: none; display: flex; align-items: center; }
.dwa-icon-field-drop {
  flex: 1 1 0; min-width: 0; box-sizing: border-box;
  display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px;
  padding: 8px 10px;
  border: 1px dashed var(--dsw-alias-border-l1, #9ca3af);
  border-radius: var(--ntr-radius-sm, 8px);
  background: var(--dsw-alias-bg-layer-2, #f9fafb);
  color: var(--dsw-alias-label-secondary, #4b5563);
  font-size: var(--ntr-font-xs, 12px);
  transition: border-color 0.15s ease, background 0.15s ease;
}
.dwa-icon-field-drop.is-dragover {
  border-color: var(--dsw-alias-button-primary-fill, #2563eb);
  background: var(--dsw-alias-state-business-tertiary, #dbeafe);
  color: var(--dsw-alias-label-primary, #111827);
}
.dwa-icon-field-drop-copy { min-width: 0; }
.dwa-icon-field-choose { flex: none; min-height: 26px; padding: 2px 8px; font-size: var(--ntr-font-xs, 12px); }
.dwa-icon-field-busy { color: var(--dsw-alias-label-secondary, #4b5563); }
.dwa-icon-field-urlrow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.dwa-icon-field-url { flex: 1 1 200px; width: auto; min-width: 0; }
.dwa-icon-field-remove { flex: none; }
.dwa-icon-field-hint { display: block; }
.dwa-icon-field-error { display: block; overflow-wrap: anywhere; }
.dwa-icon-field.is-disabled .dwa-icon-field-drop { opacity: 0.6; cursor: not-allowed; }
.dwa-icon-field.is-busy .dwa-icon-field-drop { cursor: progress; }
`
