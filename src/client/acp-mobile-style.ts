/**
 * Responsive mobile & WebView-island rules appended to `acp-ui.tsx`'s stylesheet.
 *
 * Kept in its own module so `acp-ui.tsx` stays within its file-size baseline.
 * Targets two environments verified against `dsh-Go`:
 * 1. `html[data-dsh-go-island][data-dsh-go-island-form="panel"]` (`dsh-go.chat`
 *    sheet): intermediate wrappers are `position: static` and the frame is
 *    clamped to `[72px, 360px]` with `overflow-x: hidden`, so top-hanging tags
 *    (`translateY(-50%)`) and upward-floating menus get clipped unless rendered
 *    inline.
 * 2. Narrow viewports (`<= 640px`) and coarse-pointer WebViews (`dsh-Go` Web mode):
 *    allows flex rows to wrap, caps modal/dialog/menu dimensions with `100dvh`,
 *    and avoids iOS input auto-zoom.
 */
export const MOBILE_STYLE = `
/* ---- dsh-Go WebView island (dsh-go.chat panel sheet) ---- */
html[data-dsh-go-island][data-dsh-go-island-form="panel"] .ntr-acp-tag {
  position: static; top: auto; left: auto; transform: none;
  max-width: 100%; margin: 0 0 6px;
}
html[data-dsh-go-island][data-dsh-go-island-form="panel"] .ntr-acp-cluster {
  flex-wrap: wrap;
}
html[data-dsh-go-island][data-dsh-go-island-form="panel"] .ntr-acp-cluster > .ntr-acp-chip:last-child {
  flex: 0 1 auto;
}
html[data-dsh-go-island][data-dsh-go-island-form="panel"] .ntr-acp-chip {
  min-width: 0; max-width: 100%;
}
html[data-dsh-go-island][data-dsh-go-island-form="panel"] .ntr-acp-menu {
  box-sizing: border-box;
  position: static; bottom: auto; left: auto; transform: none !important;
  width: 100%; max-height: 260px; margin-top: 6px;
}
html[data-dsh-go-island] .ntr-pending-dock,
html[data-dsh-go-island] .ntr-released-banner,
html[data-dsh-go-island] .ntr-quota-banner {
  width: 100%; margin-inline: 0;
}
html[data-dsh-go-island][data-dsh-go-island-form="panel"] .ntr-permission-dock { max-height: 240px; }
html[data-dsh-go-island][data-dsh-go-island-form="panel"] .ntr-elicit-dock { max-height: 260px; }

/* ---- Narrow mobile viewports ---- */
@media (max-width: 640px) {
  .ntr-acp-cluster { flex-wrap: wrap; }
  .ntr-acp-cluster > .ntr-acp-chip:last-child { flex: 0 1 auto; }
  .ntr-acp-chip { max-width: 100%; min-width: 0; }
  .ntr-acp-menu { box-sizing: border-box; width: min(360px, calc(100vw - 16px)); max-height: min(420px, 60dvh); }
  .ntr-acp-subagent-menu { max-height: min(320px, 50dvh); }
  .ntr-acp-menu-actions { flex-wrap: wrap; }
  .ntr-acp-menu-item-label { min-width: 0; flex-shrink: 1; }
  .ntr-acp-view-head,
  .ntr-acp-subagents-row,
  .ntr-acp-tool-head,
  .ntr-acp-diff-head,
  .ntr-tool-diff-head,
  .ntr-permission-head,
  .ntr-released-banner-row,
  .ntr-save-guard-actions { flex-wrap: wrap; }
  .ntr-acp-view-meta { max-width: 100%; }
  .ntr-acp-badge,
  .ntr-acp-diff-stats,
  .ntr-tool-diff-stats,
  .ntr-acp-plan-prio { flex: none; white-space: nowrap; }
  .ntr-acp-plan-row > span:not(.ntr-acp-plan-glyph):not(.ntr-acp-plan-prio) { min-width: 0; overflow-wrap: anywhere; }
  .ntr-permission-tool { flex: 0 1 auto; min-width: 0; overflow-wrap: anywhere; }
  .ntr-permission-cancel { margin-left: 0; }
  .ntr-permission-dock { max-height: min(38dvh, 320px); }
  .ntr-elicit-dock { max-height: min(46dvh, 420px); }
  .ntr-branch-error { max-width: min(260px, 60vw); }
  .ntr-acp-dialog {
    width: calc(100vw - 16px); height: min(820px, calc(100dvh - 16px));
    border-radius: 16px;
  }
  .ntr-acp-dialog-head { padding: 12px 12px 8px 16px; }
  .ntr-acp-subagent-detail {
    width: calc(100vw - 16px); height: min(720px, calc(100dvh - 16px));
    border-radius: 16px;
  }
  .ntr-acp-subagent-detail-summary { padding: 4px 16px 12px; }
  .ntr-acp-subagent-detail-body { padding: 12px 16px 16px; }
  .ntr-acp-subagent-detail-heading-row { flex-wrap: wrap; }
  .ntr-acp-subagent-detail-meta > span { min-width: 0; overflow-wrap: anywhere; }
}

@media (pointer: coarse) {
  .ntr-acp-chip,
  .ntr-acp-subagent-trigger { min-height: 32px; }
  .ntr-permission-option,
  .ntr-permission-cancel,
  .ntr-elicit-option,
  .ntr-elicit-submit,
  .ntr-elicit-secondary,
  .ntr-elicit-quiet,
  .ntr-acp-menu-item,
  .ntr-acp-more { min-height: 36px; }
}

@media (pointer: coarse) and (max-width: 640px) {
  .ntr-acp-menu-search,
  .ntr-elicit-input { font-size: 16px; }
}
`
