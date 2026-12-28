/**
 * Additional styles for 「会话管理」 batch selection, sort/age controls,
 * linked DSH jump pills, previews, and all-directory toggle.
 *
 * Follows constraint 34: host alias tokens only, literals only inside `var()`
 * fallbacks. Imported into `styles.ts` like `agent-icon-field-style.ts` so
 * `styles.ts` stays below the file-size warning threshold.
 */
export const NATIVE_SESSIONS_EXTRA_STYLE = [
  '.dwa-ns-dir-combo.is-all-dirs { background: var(--dsw-alias-bg-layer-2, #f9fafb); }',
  '.dwa-ns-all-dirs-btn.dwa-chip { min-height: 34px; padding: 0 10px; flex: none; }',
  '.dwa-ns-all-dirs-btn.dwa-chip.is-active { background: var(--dsw-alias-state-business-tertiary, #dbeafe); border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 35%, transparent); color: var(--dsw-alias-state-business-primary, #2563eb); font-weight: 500; }',
  '.dwa-ns-triage-right { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }',
  '.dwa-ns-compact-select.dwa-select { width: auto; min-width: 96px; min-height: 30px; padding: 3px 26px 3px 8px; font-size: var(--ntr-font-xs); }',
  '.dwa-ns-search-wrap { position: relative; display: flex; align-items: center; flex: 0 1 220px; min-width: 150px; }',
  '.dwa-ns-search-wrap .dwa-ns-search.dwa-input { flex: 1 1 auto; width: 100%; padding-right: 26px; }',
  '.dwa-ns-search-clear { position: absolute; right: 4px; width: 20px; height: 20px; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 4px; background: transparent; color: var(--ntr-muted); font-size: 11px; cursor: pointer; }',
  '.dwa-root .dwa-ns-search-clear:focus-visible { outline: 2px solid var(--ntr-accent); outline-offset: 1px; color: var(--dsw-alias-label-primary, #111827); }',
  '.dwa-ns-bulk-stack { display: flex; flex-direction: column; gap: var(--ntr-gap-2); }',
  '.dwa-ns-bulk-bar { display: flex; align-items: center; justify-content: space-between; gap: var(--ntr-gap-2); flex-wrap: wrap; padding: 8px 12px; border: var(--ntr-line-quiet); border-radius: var(--ntr-radius-sm); background: var(--dsw-alias-bg-layer-2, #f9fafb); }',
  '.dwa-ns-bulk-left, .dwa-ns-bulk-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }',
  '.dwa-ns-select-all { display: inline-flex; align-items: center; gap: 6px; font-size: var(--ntr-font-xs); color: var(--dsw-alias-label-primary, #111827); cursor: pointer; user-select: none; }',
  '.dwa-ns-bulk-quick.dwa-btn { min-height: 26px; padding: 2px 8px; font-size: var(--ntr-font-xs); }',
  '.dwa-ns-bulk-count, .dwa-ns-bulk-progress { margin: 0; font-size: var(--ntr-font-xs); }',
  '.dwa-ns-check-wrap { flex: none; display: inline-flex; align-items: center; justify-content: center; padding: 2px; cursor: pointer; }',
  '.dwa-ns-check-wrap.is-disabled { cursor: not-allowed; opacity: 0.45; }',
  '.dwa-ns-checkbox { width: 15px; height: 15px; margin: 0; accent-color: var(--ntr-accent); cursor: inherit; }',
  '.dwa-native-session-row.is-selected { background: color-mix(in srgb, var(--dsw-alias-state-business-tertiary, #dbeafe) 38%, var(--dsw-alias-bg-layer-1, #fff)); }',
  '.dwa-ns-preview { margin: 0; font-size: var(--ntr-font-xs); color: var(--dsw-alias-label-secondary, #4b5563); overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; }',
  '.dwa-ns-size { font-variant-numeric: tabular-nums; }',
  '.dwa-ns-link-btn { border: var(--ntr-line-quiet); border-radius: 4px; background: var(--dsw-alias-bg-layer-2, #f9fafb); padding: 1px 6px; font: inherit; color: var(--dsw-alias-state-business-primary, #2563eb); cursor: pointer; max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
  '.dwa-root .dwa-ns-link-btn:focus-visible { outline: 2px solid var(--ntr-accent); outline-offset: 1px; }',
  '.dwa-ns-link-tag { border: var(--ntr-line-quiet); border-radius: 4px; background: var(--dsw-alias-bg-layer-2, #f9fafb); padding: 1px 6px; max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
  '.dwa-ns-row-action { gap: 6px; flex-wrap: wrap; }',
  '.dwa-ns-footer-actions { display: flex; align-items: center; gap: var(--ntr-gap-2); flex-wrap: wrap; }',
  '@media (hover: hover) { .dwa-ns-search-clear:hover { color: var(--dsw-alias-label-primary, #111827); background: var(--dsw-alias-interactive-bg-active, #f3f4f6); } .dwa-ns-link-btn:hover { background: var(--dsw-alias-state-business-tertiary, #dbeafe); } }',
  '@container (max-width: 480px) { .dwa-ns-triage-right { width: 100%; } .dwa-ns-search-wrap { flex: 1 1 100%; } .dwa-ns-bulk-bar { flex-direction: column; align-items: stretch; } .dwa-ns-bulk-right { justify-content: flex-end; } }',
].join('\n')
