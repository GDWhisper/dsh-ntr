/**
 * The settings page's stylesheet.
 *
 * One string, replaced atomically per document: the host's micro-frontend gives
 * the plugin no CSS entry point, so `ensureStyle` mounts a tagged `<style>`
 * node on first render, removes any prior tagged or legacy anonymous panel
 * sheet left behind by a live plugin reload, and keeps a module-level node
 * reference so normal remounts avoid extra work.
 *
 * Colors follow constraint 34: host alias tokens first, literals only inside a
 * `var()` fallback.
 */
import { AGENT_ICON_FIELD_STYLE } from './agent-icon-field-style.ts'
import { NATIVE_SESSIONS_EXTRA_STYLE } from './native-sessions-style.ts'
import { DOUBAO_LOGIN_STYLE } from './doubao-login-style.ts'
import { DELEGATE_REORDER_STYLE } from './delegate-reorder-style.ts'
/**
 * The clock ticks the login readout's spinner is painted with: twelve radial
 * strokes on a 16 grid, the leading one solid and the rest fading behind it,
 * so a rotation that advances one tick at a time reads as a sweep. The stroke
 * is `currentColor` like every other icon here, and no colour is written down:
 * a CSS `mask-image` reads the image's ALPHA, so the ink is whatever the
 * element's own `color` is.
 */
const SPINNER_TICKS = (() => {
  const ticks = Array.from({ length: 12 }, (_, i) => `<path d="M8 1.6V4.4" transform="rotate(${String(i * 30)} 8 8)" stroke-opacity="${(1 - i * 0.07).toFixed(2)}"/>`).join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">${ticks}</svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
})()
const STYLE = `
/* The design variables are declared for every root the sheet reaches beyond
   the settings page: the two surfaces the shared login panel is mounted into
   OUTSIDE it (the conversation card's own strip, and the card's banner) and
   the body-level portal of the feedback dialog. Without this the panel's
   buttons, hints and command block rendered unstyled in the dock — and once
   the settings page had been opened, every --ntr-* fell back to nothing
   while the text inherited the banner's error ink. */
.dwa-root, .dwa-login-strip, .ntr-auth-banner, .dwa-feedback-layer {
  --ntr-gap-1: 4px; --ntr-gap-2: 8px; --ntr-gap-3: 12px; --ntr-gap-4: 16px;
  --ntr-radius: 12px; --ntr-radius-sm: 8px;
  --ntr-font: 13px; --ntr-font-sm: 12px; --ntr-font-xs: 11px;
  --ntr-line: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
  /* Row dividers INSIDE a card: one step lighter than a card's own edge, so a
     card reads as one surface and its rows read as its contents. */
  --ntr-line-quiet: 1px solid var(--dsw-alias-border-l3, #eef0f3);
  /* The only elevation in the panel. Kept literal on purpose: the host theme
     publishes colours, not shadows, so a token here would be invented.
     Black, not a tinted near-black: §11 exempts exactly this form, and a
     shadow is not an ink color that has to follow the theme. */
  --ntr-shadow: 0 1px 2px rgba(0, 0, 0, 0.04), 0 1px 1px rgba(0, 0, 0, 0.02);
  --ntr-muted: var(--dsw-alias-label-secondary, #6b7280);
  --ntr-danger: var(--dsw-alias-state-error-primary, #dc2626);
  --ntr-warn: var(--dsw-alias-state-warn-label, #b45309);
  --ntr-success: color-mix(in srgb, var(--dsw-alias-state-success-primary, #16a34a) 72%, var(--dsw-alias-label-primary, #111827));
  --ntr-accent: var(--dsw-alias-button-primary-fill, #2563eb);
}
.dwa-root, .dwa-root .dwa-login-strip, .dwa-feedback-layer {
  /* Match the host settings pages' 14 / 13 / 12 type scale while keeping the
     conversation-dock auth banner and login card at their compact sizes. */
  --ntr-font: 14px; --ntr-font-sm: 13px; --ntr-font-xs: 12px;
}
.dwa-root {
  /* Outer horizontal gutter belongs to the shell (host .options or
     .ntr-acp-dialog-body), matching GeneralSection / AccountSection. */
  width: 100%; max-width: 960px; box-sizing: border-box; margin: 0 auto;
  padding: 8px 0; min-width: 0; container-type: inline-size; font-size: var(--ntr-font); line-height: 1.5;
}
/* The dock banner paints itself in error ink; the login panel below it is a
   different surface and must not inherit that. */
.dwa-login-strip { color: var(--dsw-alias-label-primary, #111827); }
.dwa-root [hidden] { display: none !important; }
.dwa-root button, .dwa-root input, .dwa-root select, .dwa-root textarea,
.dwa-feedback-layer button, .dwa-feedback-layer input, .dwa-feedback-layer select, .dwa-feedback-layer textarea { font-family: inherit; }
.dwa-root input, .dwa-root textarea, .dwa-feedback-layer input, .dwa-feedback-layer textarea { min-width: 0; }
.dwa-tabs { display: flex; gap: 24px; flex-wrap: wrap; border-bottom: var(--ntr-line); margin-bottom: 24px; }
.dwa-tabs > button { display: inline-flex; align-items: center; font: inherit; color: var(--ntr-muted); background: transparent; border: 0; border-bottom: 2px solid transparent; padding: 0 0 12px; min-height: 40px; white-space: nowrap; cursor: pointer; }
.dwa-tabs > button:hover { color: var(--dsw-alias-label-primary, #111827); }
.dwa-tabs > button[aria-pressed="true"] { color: var(--dsw-alias-label-primary, #111827); border-bottom-color: currentColor; font-weight: 500; }
.dwa-tabs-nav { position: relative; flex-wrap: nowrap; }
.dwa-tabs-nav > .dwa-tabs-more-trigger { margin-left: auto; }
.dwa-tabs-more-trigger { gap: 4px; flex: none; }
.dwa-tabs-more-trigger > .dwa-log-dot { margin-left: 2px; }
.dwa-tabs > button.dwa-tabs-more-trigger.is-active { color: var(--dsw-alias-label-primary, #111827); border-bottom-color: currentColor; font-weight: 500; }
@media (hover: hover) {
  .dwa-tabs > button.dwa-tabs-more-trigger:hover { color: var(--dsw-alias-label-primary, #111827); }
}
.dwa-tabs-more-chevron { display: inline-flex; align-items: center; justify-content: center; flex: none; transition: transform 120ms ease; }
.dwa-tabs-more-chevron.is-open { transform: rotate(180deg); }
.dwa-tabs-measure { position: absolute; top: 0; left: 0; right: 0; display: flex; gap: inherit; height: 0; overflow: hidden; visibility: hidden; pointer-events: none; white-space: nowrap; }
.dwa-tabs-measure > .dwa-tab-item { display: inline-flex; align-items: center; flex: none; font: inherit; font-weight: 500; white-space: nowrap; }
.dwa-detail-tabs { margin: 4px 0 20px; gap: 20px; }
.dwa-detail-tabs > button { font-size: var(--ntr-font-sm); }
/* The login readout's spinner: the right end of the tab row, on the labels'
   own line. The row's height is the buttons', so it cannot move the tab's
   content. The 3px top offset centres the 14px glyph on the first text line;
   flex-start alone glued it to the container's top edge. */
.dwa-detail-tabs > .dwa-tab-status { margin-left: auto; align-self: flex-start; margin-top: 3px; flex: none; }
/* A native indeterminate <progress> with its bars hidden, painted through the
   tick mask. The paint is the BORDER, not a background: forced colors keeps
   borders (in a system ink) and drops backgrounds, so the spinner survives
   there without a hard-coded colour. A mask rather than a background image, so
   the element's own color (a theme token) is the ink. */
.dwa-tab-spinner {
  --dwa-ticks: ${SPINNER_TICKS};
  display: block; box-sizing: border-box; width: 14px; height: 14px; margin: 0; padding: 0;
  border: 7px solid;
  appearance: none; -webkit-appearance: none;
  color: var(--ntr-muted);
  mask: var(--dwa-ticks) center / 100% 100% no-repeat;
  -webkit-mask: var(--dwa-ticks) center / 100% 100% no-repeat;
  animation: dwa-tab-spin 1s steps(12, end) infinite;
}
.dwa-tab-spinner:indeterminate::-webkit-progress-bar,
.dwa-tab-spinner:indeterminate::-webkit-progress-value,
.dwa-tab-spinner:indeterminate::-moz-progress-bar { display: none; background: none; }
@keyframes dwa-tab-spin { to { rotate: 1turn; } }
@media (prefers-reduced-motion: reduce) {
  /* Slow the ticks right down rather than stopping them: the readout is still
     running, and the user still has to see that. */
  .dwa-tab-spinner { animation-duration: 4s; }
}
.dwa-row-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dwa-notice { display: flex; align-items: center; gap: 12px; margin-bottom: 16px; }
.dwa-notice > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.dwa-empty { text-align: center; padding: 40px 16px; color: var(--ntr-muted); }
.dwa-empty h3 { font-size: 16px; font-weight: 550; color: var(--dsw-alias-label-primary, #111827); margin: 0 0 8px; }
.dwa-empty .dwa-btn { margin-top: 20px; }
/* position: relative makes the footer the popconfirm's anchor: the popover
   follows the CONTENT column's right edge (not the trigger's, which sits a
   「问题反馈」 button in from that edge and clips off-screen on a phone). */
.dwa-health { position: relative; display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-top: 24px; color: var(--ntr-muted); font-size: var(--ntr-font-sm); flex-wrap: wrap; }
.dwa-footer-link { text-decoration: none; }
/* 「问题反馈」dialog: portaled to document.body (above the settings dialog), so
   it carries the --ntr-* token scope on the layer instead of inheriting it
   from .dwa-root. */
.dwa-feedback-layer { position: fixed; inset: 0; z-index: 1100; display: flex; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; }
.dwa-feedback-mask { position: absolute; inset: 0; background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.4)); }
.dwa-feedback-dialog { position: relative; display: flex; flex-direction: column; width: min(560px, 100%); max-height: calc(100vh - 32px); overflow: hidden; box-sizing: border-box; border-radius: var(--ntr-radius); background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary, #111827); box-shadow: var(--dsw-elevation-prominent, 0 24px 60px rgba(0, 0, 0, 0.25)); font-size: var(--ntr-font); line-height: 1.5; }
.dwa-feedback-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex: none; padding: 18px 22px 0; }
.dwa-feedback-title { margin: 0; font-size: 16px; font-weight: 600; }
.dwa-feedback-close.dwa-btn { min-height: 30px; width: 30px; padding: 0; }
.dwa-feedback-lead { margin: 8px 0 0; padding: 0 22px; flex: none; }
.dwa-feedback-form { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
/* The scroll container spans the dialog edge to edge: the scrollbar rides the
   dialog's right rim while symmetric gutters + padding keep the fields on the
   same center line as the header and the footer. */
.dwa-feedback-body { display: flex; flex-direction: column; gap: 12px; flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; padding: 14px 22px 12px; scrollbar-gutter: stable both-edges; scrollbar-width: thin; scrollbar-color: var(--dsw-alias-border-l2, #d1d5db) transparent; }
.dwa-feedback-body::-webkit-scrollbar { width: 10px; }
.dwa-feedback-body::-webkit-scrollbar-track { background: transparent; }
.dwa-feedback-body::-webkit-scrollbar-thumb { background: var(--dsw-alias-border-l2, #d1d5db); border: 3px solid transparent; border-radius: 999px; background-clip: padding-box; }
.dwa-feedback-body::-webkit-scrollbar-thumb:hover { background: var(--dsw-alias-border-l1, #9ca3af); border: 3px solid transparent; background-clip: padding-box; }
.dwa-feedback-body .dwa-form-row { margin-bottom: 0; }
.dwa-feedback-foot { flex: none; display: flex; flex-direction: column; gap: 8px; padding: 10px 22px 22px; }
.dwa-feedback-foot .dwa-form-actions { margin-top: 0; }
.dwa-feedback-textarea { min-height: 76px; resize: vertical; }
.dwa-feedback-opened { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; font-size: var(--ntr-font-xs); color: var(--ntr-muted); }
.dwa-feedback-opened a { color: var(--ntr-accent); }
@media (max-width: 520px) {
  .dwa-feedback-layer { padding: 8px; }
  .dwa-feedback-dialog { max-height: calc(100vh - 16px); }
  .dwa-feedback-head { padding: 14px 16px 0; }
  .dwa-feedback-lead { padding: 0 16px; }
  .dwa-feedback-body { padding: 12px 16px 10px; }
  .dwa-feedback-foot { padding: 10px 16px 18px; }
  .dwa-feedback-body .dwa-form-row { flex-direction: column; }
}
.dwa-back { margin-bottom: 16px; }
.dwa-root button:focus-visible, .dwa-root input:focus-visible, .dwa-root select:focus-visible, .dwa-root textarea:focus-visible, .dwa-root summary:focus-visible,
.dwa-feedback-layer button:focus-visible, .dwa-feedback-layer input:focus-visible, .dwa-feedback-layer select:focus-visible, .dwa-feedback-layer textarea:focus-visible,
.dwa-login-strip button:focus-visible {
  outline: 2px solid var(--ntr-accent); outline-offset: 2px;
}
.dwa-page-header { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 24px; }
.dwa-page-heading { min-width: 0; }
.dwa-page-actions { display: flex; align-items: center; gap: 8px; flex: none; margin-left: auto; }
.dwa-page-title { margin: 0; font-size: 18px; line-height: 28px; font-weight: 550; letter-spacing: -0.02em; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dwa-page-description { margin: 4px 0 0; color: var(--ntr-muted); font-size: var(--ntr-font-sm); line-height: 1.55; }
.dwa-btn {
  min-height: 34px; box-sizing: border-box; font: inherit; border-radius: var(--ntr-radius-sm);
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: var(--dsw-alias-bg-layer-1, #fff);
  padding: 5px 14px; cursor: pointer; color: inherit; font-size: var(--ntr-font-sm);
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  white-space: nowrap; transition: background 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
}
.dwa-btn:hover { background: var(--dsw-alias-interactive-bg-active, #f3f4f6); border-color: var(--dsw-alias-border-l1, #9ca3af); }
.dwa-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.dwa-btn-primary { background: var(--ntr-accent); color: var(--dsw-alias-label-primary-foreground, #fff); border-color: transparent; font-weight: 550; }
.dwa-btn-primary:hover { background: var(--ntr-accent); border-color: transparent; opacity: 0.88; }
.dwa-btn-secondary { background: var(--dsw-alias-bg-layer-2, #f3f4f6); }
.dwa-btn-quiet { background: transparent; border-color: transparent; color: var(--ntr-muted); }
.dwa-btn-quiet:hover { border-color: transparent; color: var(--dsw-alias-label-primary, #111827); }
.dwa-btn-danger { color: var(--ntr-danger); border-color: var(--dsw-alias-state-error-secondary, #fca5a5); }
.dwa-btn-danger:hover { background: var(--dsw-alias-interactive-bg-hover-danger, #fee2e2); }
/* Filled red: the popconfirm's confirming action (mirror of .dwa-btn-primary
   over the error pair — the host flips its foreground with the mode, so the
   dark-mode red-400 keeps readable ink instead of white-on-light-red). */
.dwa-btn-danger-solid { background: var(--ntr-danger); color: var(--dsw-alias-label-primary-foreground, #fff); border-color: transparent; font-weight: 550; }
.dwa-btn-danger-solid:hover { background: var(--ntr-danger); border-color: transparent; opacity: 0.88; }
.dwa-btn.dwa-expand-btn {
  width: 34px; height: 34px; min-height: 34px; padding: 0; flex: none;
  color: var(--dsw-alias-label-secondary, #4b5563);
}
@media (hover: hover) {
  .dwa-btn.dwa-expand-btn:hover {
    background: var(--dsw-alias-interactive-bg-active, #f3f4f6);
    border-color: var(--dsw-alias-border-l1, #9ca3af);
    color: var(--dsw-alias-label-primary, #111827);
  }
}
.dwa-expand-btn > svg { width: 16px; height: 16px; display: block; flex: none; }
/* ── The panel's one grammar: label → card → row ──────────────────────────
 * Three levels, three treatments, and nothing else:
 *   label  a small secondary-ink line above a card (.dwa-section-title);
 *   card   the only elevated surface, and cards never nest (a block that
 *          needs its own boundary becomes its own card, listed under the
 *          section's first one);
 *   row    a divider-separated band inside one card (.dwa-preference-*).
 * Before this, every control sat in the same white slab separated by uniform
 * 1px rules at 14 / 13 / 12px of bold, so a section, an agent and a field all
 * looked like peers. */
.dwa-section { margin-bottom: 28px; }
.dwa-section-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 10px; }
.dwa-section-title { font-size: var(--ntr-font-sm); font-weight: 650; margin: 0; display: flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-secondary, #4b5563); }
/* 子智能体委派配置 is a SECOND label of the 子智能体 page, not a title inside a card: it
 * sits at the same weight as the page's own section label, because its cards
 * are siblings of that section's card. */
.dwa-subsection-title { font-size: var(--ntr-font-sm); font-weight: 650; color: var(--dsw-alias-label-secondary, #4b5563); }
.dwa-section-copy { margin: 3px 0 0; font-size: var(--ntr-font-xs); color: var(--ntr-muted); }
.dwa-card { border: var(--ntr-line); border-radius: var(--ntr-radius); padding: 16px; background: var(--dsw-alias-bg-layer-1, #fff); font-size: var(--ntr-font); line-height: 1.55; }
/* A card's own title and one-line copy (used where the card IS the section). */
.dwa-row-title { margin: 0; font-size: var(--ntr-font); font-weight: 600; color: var(--dsw-alias-label-primary, #111827); display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dwa-row-desc { margin: 2px 0 0; font-size: var(--ntr-font-sm); color: var(--ntr-muted); }
/* Label/copy on one side, the control on the other; wraps to a stack before it
 * squeezes either half. */
.dwa-row-split { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.dwa-row-main { min-width: 0; flex: 1 1 220px; }
.dwa-row-side { display: flex; align-items: center; gap: 8px; flex: none; flex-wrap: wrap; }
/* A select on the row's right: wide enough to read a model name, and capped so
   a long「默认（…）」option cannot stretch the row past the card. A CLASS, not an
   inline style — an inline flex-basis survives the stack-to-column query below,
   where that basis would become a 320px-tall empty box above the control. */
.dwa-row-side-select { flex: 0 1 320px; min-width: 200px; }
.dwa-card-warn { border-color: color-mix(in srgb, var(--ntr-warn) 30%, var(--dsw-alias-border-l2, #e5e7eb)); background: var(--dsw-alias-state-warn-tertiary, #fffbeb); }
.dwa-mode-banner { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 5px 16px; align-items: start; margin-bottom: 24px; padding: 14px 16px; }
.dwa-mode-title { display: flex; align-items: center; gap: 8px; font-weight: 650; }
.dwa-mode-copy { grid-column: 1 / -1; color: var(--ntr-muted); font-size: var(--ntr-font-xs); }
.dwa-mode-source { display: block; margin-top: 5px; overflow-wrap: anywhere; opacity: 0.85; }
.dwa-badge { font-size: 11px; line-height: 1.4; border-radius: 999px; padding: 2px 8px; background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: var(--ntr-muted); font-weight: 550; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.dwa-badge-success { background: var(--dsw-alias-state-success-tertiary, #dcfce7); color: var(--ntr-success); }
.dwa-badge-warn { background: var(--dsw-alias-state-warn-tertiary, #fef3c7); color: var(--ntr-warn); }
.dwa-badge-info { background: var(--dsw-alias-state-business-tertiary, #dbeafe); color: var(--dsw-alias-state-business-primary, #2563eb); }
/* The「默认」badge IS the clear-default gesture (see DefaultBadge in
   agent-row.tsx): it keeps the badge look at rest and swaps its label to the
   action while engaged. A <button> carries browser chrome, so the badge
   appearance is restored here — same treatment the update / version badges
   already use. */
.dwa-default-badge { border: 0; font-family: inherit; cursor: pointer; display: inline-grid; grid-template-areas: 'label'; align-items: center; justify-items: center; }
.dwa-default-badge:hover,
.dwa-default-badge:focus-visible { background: var(--dsw-alias-interactive-bg-hover-danger, #fee2e2); color: var(--ntr-danger); }
.dwa-default-badge[aria-busy] { opacity: 0.6; cursor: progress; }
/* Hover and focus swap the label: the resting copy names the STATE, the engaged
   copy names the ACTION. focus-visible is included so a keyboard user gets the
   same promise a mouse user sees. Both labels share ONE grid cell so the badge
   always measures its widest one — engaging it cannot widen the row and push the
   pointer out, which would fire hover-out and make the label flicker. */
.dwa-default-badge-rest, .dwa-default-badge-hover { grid-area: label; white-space: nowrap; }
.dwa-default-badge-hover { visibility: hidden; }
.dwa-default-badge:hover .dwa-default-badge-rest,
.dwa-default-badge:focus-visible .dwa-default-badge-rest { visibility: hidden; }
.dwa-default-badge:hover .dwa-default-badge-hover,
.dwa-default-badge:focus-visible .dwa-default-badge-hover { visibility: visible; }
/* The 已登录 badge doubles as the logout entry when the host advertises a
   verified path (LoginStateBadge): same two-labels-one-cell rule as the
   默认 badge above, so engaging it can never widen the info line. */
.dwa-login-badge { border: 0; font-family: inherit; cursor: pointer; display: inline-grid; grid-template-areas: 'label'; align-items: center; justify-items: center; }
.dwa-login-badge:hover,
.dwa-login-badge:focus-visible { background: var(--dsw-alias-interactive-bg-hover-danger, #fee2e2); color: var(--ntr-danger); }
.dwa-login-badge[aria-busy] { opacity: 0.6; cursor: progress; }
.dwa-login-badge-rest, .dwa-login-badge-hover { grid-area: label; white-space: nowrap; }
.dwa-login-badge-hover { visibility: hidden; }
.dwa-login-badge:hover .dwa-login-badge-rest,
.dwa-login-badge:focus-visible .dwa-login-badge-rest { visibility: hidden; }
.dwa-login-badge:hover .dwa-login-badge-hover,
.dwa-login-badge:focus-visible .dwa-login-badge-hover { visibility: visible; }
/* The logout confirm popover: the ⋯ menu's shell, sized for a sentence. */
.dwa-logout-menu { min-width: 260px; max-width: 320px; padding: 8px; gap: 6px; }
.dwa-logout-text { margin: 0; font-size: var(--ntr-font-sm); line-height: 1.5; }
.dwa-logout-command { display: block; overflow-wrap: anywhere; }
.dwa-logout-error { margin: 0; font-size: var(--ntr-font-xs); line-height: 1.5; color: var(--ntr-danger); }
.dwa-logout-actions { display: flex; justify-content: flex-end; gap: 6px; }
/* The update badge is a button (it expands the update card): strip the
   browser's default button chrome, keep the badge look. */
.dwa-update-badge { border: 0; font-family: inherit; cursor: pointer; }
.dwa-update-badge:hover { opacity: 0.85; }
/* The version badge doubles as the update entry: same badge look, no chrome. */
.dwa-version-btn { border: 0; font-family: inherit; cursor: pointer; }
.dwa-version-btn:hover { opacity: 0.85; }
.dwa-version { font-family: var(--ds-font-family-code, monospace); }
/* The update card sits between the page header and the permission mirror. */
.dwa-update-card { margin-bottom: 16px; }
.dwa-update-summary { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; font-weight: 550; }
.dwa-update-copy { margin: 6px 0 0; color: var(--ntr-muted); font-size: var(--ntr-font-xs); }
.dwa-update-message { margin: 6px 0 0; color: var(--ntr-muted); font-size: var(--ntr-font-xs); white-space: pre-wrap; overflow-wrap: anywhere; }
.dwa-update-actions { margin-top: 10px; }
/* The release-notes preview: its own block under the card's copy, with a
   separator so a long body never reads as part of the sentence above it. The
   body scrolls (40vh) instead of stretching the card; every rule below uses a
   host token, with a light fallback only where the host may lack one. */
.dwa-update-notes { margin-top: 12px; padding-top: 12px; border-top: var(--ntr-line); display: grid; gap: 6px; }
.dwa-update-notes-head { margin: 0; font-size: var(--ntr-font-xs); font-weight: 550; }
.dwa-update-notes-body { max-height: 40vh; overflow: auto; font-size: var(--ntr-font-xs); line-height: 1.6; overflow-wrap: anywhere; }
.dwa-update-notes-body > :first-child { margin-top: 0; }
.dwa-update-notes-body > :last-child { margin-bottom: 0; }
.dwa-update-notes-body h4, .dwa-update-notes-body h5, .dwa-update-notes-body h6 { margin: 10px 0 4px; font-size: 1em; font-weight: 600; }
.dwa-update-notes-body p { margin: 6px 0; }
.dwa-update-notes-body ul { margin: 6px 0; padding-left: 18px; }
.dwa-update-notes-body li { margin: 2px 0; }
.dwa-update-notes-body code { font-family: var(--ds-font-family-code, ui-monospace, monospace); background: var(--dsw-alias-markdown-inline-code, rgba(0, 0, 0, 0.06)); border-radius: 4px; padding: 0 3px; }
.dwa-update-notes-body a { color: var(--dsw-alias-button-primary-fill, #2563eb); text-decoration: underline; }
.dwa-update-notes-url { color: var(--ntr-muted); font-size: var(--ntr-font-xs); overflow-wrap: anywhere; }
.dwa-update-notes-url a { color: inherit; text-decoration: underline; }
.dwa-dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; flex-shrink: 0; }
/* The agent roster is ONE card, and each agent is a row inside it — the same
 * grammar as every other settings section, so the 智能体 page stops being a
 * bare list separated by rules. NO overflow clipping here on purpose: the
 * ⋯ menu (.dwa-menu, absolute inside a relatively positioned wrapper) is
 * painted past the last row, and clipping the card would cut the whole menu —
 * including its「确认移除？」confirmation — off at the bottom edge. Nothing in a
 * row touches the rounded corners, so the radius needs no clip to hold. */
.dwa-agent-list { display: flex; flex-direction: column; border: var(--ntr-line); border-radius: var(--ntr-radius); background: var(--dsw-alias-bg-layer-1, #fff); box-shadow: var(--ntr-shadow); }
.dwa-agent-card { min-width: 0; }
.dwa-agent-card + .dwa-agent-card { border-top: var(--ntr-line-quiet); }
.dwa-agent-row { display: grid; grid-template-columns: 38px minmax(0, 1fr) auto; align-items: center; gap: 14px; padding: 14px 16px; }
.dwa-agent-avatar { display: grid; place-items: center; width: 38px; height: 38px; border: var(--ntr-line); border-radius: 9px; background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: var(--ntr-muted); font: 12px var(--ds-font-family-code, monospace); }
/* Brand SVGs bind currentColor to the primary label token so monochrome marks
   adapt to both light and dark host themes, while initials keep muted ink. */
.dwa-agent-avatar.has-brand { color: var(--dsw-alias-label-primary, #111827); }
.dwa-agent-avatar > svg { width: 22px; height: 22px; display: block; }
.dwa-agent-avatar.has-custom-icon { overflow: hidden; padding: 0; }
.dwa-agent-avatar.has-custom-icon > img { width: 100%; height: 100%; object-fit: cover; display: block; }
.dwa-caret { font-size: 14px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; width: 1em; }
.dwa-caret-btn { font: inherit; border: none; background: var(--dsw-alias-bg-layer-2, #f3f4f6); width: 28px; height: 28px; padding: 0; border-radius: var(--ntr-radius-sm); display: inline-flex; align-items: center; justify-content: center; color: var(--ntr-muted); cursor: pointer; }
.dwa-caret-btn:hover { background: var(--dsw-alias-interactive-bg-active, #e5e7eb); color: inherit; }
.dwa-agent-summary { min-width: 0; }
.dwa-agent-titleline { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
.dwa-agent-name { font-size: var(--ntr-font); font-weight: 550; overflow-wrap: anywhere; }
.dwa-agent-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 4px; color: var(--ntr-muted); font-size: var(--ntr-font-xs); }
.dwa-agent-meta-separator { opacity: 0.45; }
/* The detail body lines up with the row's own text column: 16px card inset +
   38px avatar + 14px gap. */
.dwa-agent-body { padding: 4px 16px 18px 68px; }
/* The install strip sits between the row and the body: visible in "Add agent"
   too, where the agent row is hidden and the preset is first picked. */
.dwa-install-strip { padding: 0 16px 12px 68px; }
/* ── The login panel (shared by the settings row's「登录」tab and the conversation card) ──
 * The settings variant is plain tab content: the tab already frames it, so it
 * carries no border or inset of its own and the page's "cards never nest"
 * grammar holds again. The card variant (.dwa-login-strip-card) is laid out by
 * the dock banner in acp-ui.tsx. */
.dwa-login-strip-strip { display: flex; flex-direction: column; gap: 12px; }
/* The release grouping: a labelled select above the list, and the OTHER
   release's methods folded into one block. The fold's buttons stay live (picking
   the other release is a legitimate answer, it just must not be the default),
   so it reads as a quieter section, not a disabled one. */
.dwa-login-version { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dwa-login-version-label { font-size: var(--ntr-font-sm); font-weight: 600; color: var(--dsw-alias-label-secondary, #4b5563); }
.dwa-login-version > .dwa-select { width: auto; min-width: 200px; max-width: 100%; }
.dwa-login-other { display: flex; flex-direction: column; gap: 8px; }
.dwa-login-other-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dwa-login-other-head > .dwa-btn { flex: none; }
.dwa-login-other-head > .dwa-hint { flex: 1 1 220px; min-width: 0; }
.dwa-login-other-body { display: flex; flex-direction: column; gap: 12px; padding-top: 10px; border-top: var(--ntr-line-quiet); }
.dwa-login-method { display: flex; flex-direction: column; gap: 8px; }
.dwa-login-method + .dwa-login-method { padding-top: 12px; border-top: var(--ntr-line); }
.dwa-login-method-title {
  display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap;
  font-size: var(--ntr-font); font-weight: 600; color: var(--dsw-alias-label-primary, #111827);
}
/* The command is a code surface with the copy key INSIDE it, so a long line
   scrolls within the block instead of breaking mid-token. */
.dwa-login-command {
  display: flex; align-items: center; gap: 8px; min-width: 0;
  padding: 6px 6px 6px 10px;
  border: var(--ntr-line); border-radius: var(--ntr-radius-sm);
  background: var(--dsw-alias-bg-layer-1, #fff);
}
.dwa-login-command-text {
  flex: 1; min-width: 0; margin: 0; overflow-x: auto; white-space: pre;
  font-family: var(--ds-font-family-code, ui-monospace), SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: var(--ntr-font-sm); line-height: 1.6;
}
.dwa-login-command .dwa-btn { flex: none; min-height: 26px; padding: 2px 8px; font-size: var(--ntr-font-xs); }
.dwa-login-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dwa-login-note { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dwa-login-note > .dwa-hint { flex: 1 1 260px; }
.dwa-login-env {
  font-family: var(--ds-font-family-code, ui-monospace), SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  background: var(--dsw-alias-markdown-inline-code, rgba(0, 0, 0, 0.06));
  border-radius: 4px; padding: 0 3px;
}
.dwa-install-log { max-height: 120px; overflow: auto; font-family: monospace; font-size: var(--ntr-font-xs); white-space: pre-wrap; color: var(--ntr-muted); margin: 8px 0 0; }
.dwa-subsection { min-width: 0; }
.dwa-form-row { display: flex; gap: var(--ntr-gap-3); margin-bottom: 14px; align-items: stretch; }
.dwa-form-col { flex: 1; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
/* Field labels sit one step below a row title and use secondary ink: primary
   ink is reserved for the thing the row IS (its title, an agent's name), so a
   form of eight labels cannot compete with the card's own hierarchy. */
.dwa-form-label { font-size: var(--ntr-font-sm); font-weight: 600; color: var(--dsw-alias-label-secondary, #4b5563); }
.dwa-hint { font-size: var(--ntr-font-xs); line-height: 1.55; color: var(--ntr-muted); }
.dwa-error { font-size: var(--ntr-font-xs); color: var(--ntr-danger); }
/* The permission ledger mirrors ElicitationAskCard inside the settings page.
   In conversation its type follows the host content scale; inside settings it
   stays on --ntr-font-* like every other settings card. Higher specificity than
   elicitation-style.ts so style injection order cannot flip it. */
.dwa-root .ntr-elicit-card, .dwa-root .ntr-elicit-collapse { font-size: var(--ntr-font-sm); line-height: 1.5; }
.dwa-root .ntr-elicit-title { font-size: var(--ntr-font); line-height: 1.5; }
.dwa-root .ntr-elicit-step,
.dwa-root .ntr-elicit-field-companion > .ntr-elicit-field-label,
.dwa-root .ntr-elicit-field-desc,
.dwa-root .ntr-elicit-option-desc { font-size: var(--ntr-font-xs); line-height: 1.45; }
.dwa-root .ntr-elicit-option,
.dwa-root .ntr-elicit-input,
.dwa-root .ntr-elicit-submit,
.dwa-root .ntr-elicit-secondary,
.dwa-root .ntr-elicit-quiet { font-size: var(--ntr-font-sm); line-height: 1.4; }
.dwa-root .ntr-elicit-input { font-size: var(--ntr-font-sm); }
.dwa-input { min-height: 36px; font: inherit; font-size: var(--ntr-font-sm); padding: 7px 10px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); border-radius: var(--ntr-radius-sm); background: var(--dsw-alias-bg-layer-1, #fff); color: inherit; width: 100%; box-sizing: border-box; }
.dwa-select { min-height: 34px; font: inherit; font-size: var(--ntr-font-sm); padding: 5px 10px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); border-radius: var(--ntr-radius-sm); background: var(--dsw-alias-bg-layer-1, #fff); color: inherit; width: 100%; box-sizing: border-box; max-width: 100%; }
.dwa-select-button { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; text-align: left; cursor: pointer; }
.dwa-select-button:disabled { opacity: 0.5; cursor: not-allowed; }
.dwa-select-button-value { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dwa-select-button > .dwa-caret { flex: none; color: var(--ntr-muted); }
.dwa-input:hover, .dwa-select:hover { border-color: var(--dsw-alias-border-l1, #9ca3af); }
.dwa-input:focus, .dwa-select:focus { border-color: var(--ntr-accent); }
.dwa-input-mono, .dwa-mono { font-family: var(--ds-font-family-code, ui-monospace), SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
.dwa-stderr { max-height: 120px; overflow: auto; font-family: monospace; font-size: var(--ntr-font-xs); white-space: pre-wrap; color: var(--ntr-warn); margin: 12px 0 0; }
.dwa-default-hint { background: var(--dsw-alias-bg-layer-2, #f9fafb); border: var(--ntr-line); border-radius: var(--ntr-radius-sm); padding: 10px 12px; font-size: var(--ntr-font-sm); display: flex; align-items: center; justify-content: space-between; margin: 12px 0 14px; gap: 12px; }
.dwa-default-hint code { overflow-wrap: anywhere; word-break: break-all; }
.dwa-form-actions { display: flex; align-items: center; gap: 8px; margin-top: 16px; padding-top: 14px; border-top: var(--ntr-line); flex-wrap: wrap; }
.dwa-form-actions .dwa-btn-primary { min-width: 88px; }
.dwa-save-confirm { margin-top: 12px; }
.dwa-save-confirm-actions { display: flex; justify-content: flex-end; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 10px; }

/* 「原生会话」 tab: the cwd toolbar / row actions are plain flex rows (the
   shared .dwa-form-actions adds a dividing rule that belongs to form footers,
   not to a toolbar above the list or a button under one row). */
.dwa-native-sessions { display: flex; flex-direction: column; gap: var(--ntr-gap-3); }
.dwa-native-sessions-toolbar { display: flex; align-items: center; gap: var(--ntr-gap-2); flex-wrap: wrap; }
.dwa-ns-agent-select { flex: 0 1 180px; min-width: 140px; width: auto; min-height: 34px; }
.dwa-ns-dir-combo {
  display: flex; align-items: stretch; flex: 1 1 220px; min-width: 0;
  border: var(--ntr-line); border-radius: var(--ntr-radius-sm);
  background: var(--dsw-alias-bg-layer-1, #fff); overflow: hidden;
}
.dwa-ns-dir-combo:focus-within {
  /* One ring around the whole combo: the inner input and button suppress their
     own focus outlines so keyboard focus is not drawn twice. */
  outline: 2px solid var(--ntr-accent); outline-offset: 1px;
}
.dwa-ns-dir-input.dwa-input {
  flex: 1 1 auto; min-width: 0; width: auto; border: 0; border-radius: 0;
  background: transparent; min-height: 32px; padding: 4px 10px;
}
.dwa-ns-dir-input.dwa-input:focus-visible { outline: none; }
.dwa-ns-dir-picker-btn {
  flex: 0 0 34px; display: inline-flex; align-items: center; justify-content: center;
  border: 0; border-left: var(--ntr-line-quiet); background: transparent; padding: 0;
  color: var(--ntr-muted); cursor: pointer;
}
.dwa-root .dwa-ns-dir-picker-btn:focus-visible {
  outline: none;
  background: var(--dsw-alias-interactive-bg-active, #f3f4f6);
  color: var(--dsw-alias-label-primary, #111827);
}
.dwa-ns-dir-picker-btn[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-active, #f3f4f6);
  color: var(--dsw-alias-label-primary, #111827);
}
.dwa-ns-dir-picker-btn:disabled { opacity: 0.5; cursor: not-allowed; }
@media (hover: hover) {
  .dwa-ns-dir-picker-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, #f3f4f6); color: var(--dsw-alias-label-primary, #111827); }
  .dwa-ns-id-btn:hover { color: var(--dsw-alias-label-primary, #111827); text-decoration: underline; }
}
.dwa-native-sessions-toolbar > .dwa-btn { flex: none; width: auto; }
.dwa-ns-feedback-stack { position: sticky; top: 8px; z-index: 3; display: flex; flex-direction: column; gap: 6px; }
.dwa-ns-feedback-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.dwa-ns-feedback-close {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 24px; height: 24px; padding: 0; border: 0; border-radius: 4px;
  background: transparent; color: currentColor; opacity: 0.72; font: inherit; line-height: 1; cursor: pointer;
}
.dwa-root .dwa-ns-feedback-close:focus-visible { outline: 2px solid var(--ntr-accent); outline-offset: 1px; opacity: 1; }
@media (hover: hover) {
  .dwa-ns-feedback-close:hover { opacity: 1; background: color-mix(in srgb, currentColor 10%, transparent); }
}
.dwa-ns-empty {
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
  padding: 36px 20px; text-align: center;
  border: var(--ntr-line-quiet); border-radius: var(--ntr-radius);
  background: var(--dsw-alias-bg-layer-1, #fff);
}
.dwa-ns-empty-title { margin: 0; font-size: var(--ntr-font); font-weight: 500; color: var(--dsw-alias-label-primary, #111827); }
/* The list action sits inside the prompt card, so it needs its own step below the copy. */
.dwa-ns-empty .dwa-btn-primary { margin-top: 4px; }
.dwa-ns-status { padding: 12px 4px; margin: 0; }
.dwa-ns-triage { display: flex; align-items: center; justify-content: space-between; gap: var(--ntr-gap-2); flex-wrap: wrap; }
.dwa-ns-filters { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.dwa-ns-filters .dwa-chip.is-active {
  background: var(--dsw-alias-state-business-tertiary, #dbeafe);
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 35%, transparent);
  color: var(--dsw-alias-state-business-primary, #2563eb);
  font-weight: 500;
}
.dwa-ns-search.dwa-input { flex: 0 1 220px; min-width: 150px; width: auto; min-height: 30px; padding: 4px 10px; font-size: var(--ntr-font-sm); }
@media (pointer: coarse) {
  .dwa-ns-dir-input.dwa-input, .dwa-ns-search.dwa-input { font-size: 16px; }
}
.dwa-native-sessions-list { list-style: none; margin: 0; padding: 0; }
.dwa-native-session-row { display: flex; flex-direction: column; padding: 12px 16px; gap: 8px; }
.dwa-ns-row-main { display: flex; align-items: center; justify-content: space-between; gap: var(--ntr-gap-3); min-width: 0; }
.dwa-ns-row-info { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1 1 auto; }
.dwa-native-session-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.dwa-native-session-head .dwa-badge { white-space: normal; max-width: 100%; }
.dwa-native-session-title { min-width: 0; overflow-wrap: anywhere; font-size: var(--ntr-font); font-weight: 500; color: var(--dsw-alias-label-primary, #111827); }
.dwa-ns-meta { display: flex; align-items: center; gap: 6px 10px; flex-wrap: wrap; font-size: var(--ntr-font-xs); color: var(--ntr-muted); min-width: 0; }
.dwa-ns-id-btn {
  border: 0; background: transparent; padding: 0; font: inherit; color: inherit; cursor: pointer;
  border-radius: 4px;
}
.dwa-ns-cwd { overflow-wrap: anywhere; }
.dwa-ns-block-reason { color: var(--ntr-muted); }
.dwa-ns-row-action { flex: none; display: flex; align-items: center; }
.dwa-ns-action-btn.dwa-btn { min-height: 30px; padding: 4px 12px; font-size: var(--ntr-font-xs); }
.dwa-native-session-actions { display: flex; align-items: center; justify-content: flex-end; gap: var(--ntr-gap-2); flex-wrap: wrap; }
.dwa-native-session-confirm { display: flex; flex-direction: column; gap: var(--ntr-gap-2); padding: 10px 12px; border: var(--ntr-line); border-radius: var(--ntr-radius-sm); background: var(--dsw-alias-state-warn-tertiary, #fffbeb); }
.dwa-native-session-confirm > p { margin: 0; }
.dwa-ns-footer { display: flex; align-items: center; justify-content: space-between; gap: var(--ntr-gap-2); flex-wrap: wrap; padding: 2px 2px 0; }
@container (max-width: 480px) {
  .dwa-ns-row-main { flex-direction: column; align-items: flex-start; gap: 8px; }
  .dwa-ns-row-info { width: 100%; }
  .dwa-ns-row-action { align-self: flex-end; }
  .dwa-ns-agent-select { flex: 1 1 100%; }
  .dwa-ns-search.dwa-input { flex: 1 1 100%; }
}
/* A disabled button suppresses hover events in browsers, so the wrapper owns the
   title tooltip and takes pointer events over the greyed-out button. */
.dwa-native-session-delete.is-disabled { cursor: not-allowed; }
.dwa-native-session-delete.is-disabled .dwa-btn:disabled { pointer-events: none; }
.dwa-save-confirm-sessions { word-break: break-all; }
/* The keep-or-replace texts: a preset description and the one it would replace,
   both shown in full. Pre-wrap keeps a hand-written multi-sentence description
   readable; the secondary label colour is the quiet side of the pair, so the
   incoming preset text above reads as the louder one. */
.dwa-identity-swap-text { display: block; white-space: pre-wrap; word-break: break-word; margin-top: 4px; color: var(--dsw-alias-label-secondary, #4b5563); }
.dwa-form-actions > .dwa-hint:first-child { margin-right: auto; }
.dwa-form-actions > .dwa-hint:last-child:not(:first-child) { width: 100%; }
.dwa-menu-wrap { position: relative; }
.dwa-menu-wrap > .dwa-btn { width: 32px; padding: 0; }
.dwa-menu { position: absolute; right: 0; top: calc(100% + 4px); z-index: 20; min-width: 190px; max-width: calc(100vw - 24px); border: var(--ntr-line); border-radius: var(--ntr-radius-sm); background: var(--dsw-alias-bg-layer-1, #fff); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12); padding: 4px; display: flex; flex-direction: column; }
.dwa-menu-item { font: inherit; font-size: var(--ntr-font-sm); text-align: left; border: none; background: none; padding: 7px 10px; border-radius: 5px; cursor: pointer; color: inherit; }
.dwa-menu-item:hover { background: var(--dsw-alias-interactive-bg-active, #f3f4f6); }
.dwa-menu-item-danger { color: var(--ntr-danger); }
.dwa-menu-confirm { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; padding: 4px; }
/* The popconfirm: the ⋯ menu's shell, anchored ABOVE the footer (the last row —
   a downward popover would open past the page edge) and hanging its right edge
   off the footer's, which is the widest anchor this row has. Its width never
   exceeds the column, so a wrapped narrow footer cannot push the actions
   button out of reach. */
.dwa-popconfirm-wrap { display: inline-flex; }
.dwa-popconfirm { position: absolute; right: 0; bottom: calc(100% + 6px); z-index: 20; width: min(320px, 100%); box-sizing: border-box; border: var(--ntr-line); border-radius: var(--ntr-radius-sm); background: var(--dsw-alias-bg-layer-1, #fff); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12); padding: 10px; display: flex; flex-direction: column; gap: 8px; }
.dwa-popconfirm-text { margin: 0; font-size: var(--ntr-font-sm); line-height: 1.5; }
.dwa-popconfirm-actions { display: flex; justify-content: flex-end; gap: 6px; }
/* ── 添加智能体向导（add-wizard.tsx · add-picker.tsx） ────────────────────
 * 三步：选择智能体 → 安装并连接 → 登录并完成。步骤条只标位置；每一步的主动作
 * 吸在视口底部，列表再长也够得着。第二步是两张并列的卡：左边说「会发生什么」
 * （事实 + 将执行的命令 + 折叠的高级设置），右边说「现在到哪了」。 */
.dwa-wiz-stepper { list-style: none; display: flex; margin: 0 0 18px; padding: 0; }
.dwa-wiz-stepper > li { flex: 1; display: flex; align-items: center; gap: 8px; min-width: 0; padding: 0 10px 10px 0; border-bottom: 2px solid var(--dsw-alias-border-l2, #e5e7eb); color: var(--ntr-muted); font-size: var(--ntr-font-sm); }
.dwa-wiz-stepper > li + li { padding-left: 10px; }
.dwa-wiz-step-num { flex: none; display: grid; place-items: center; width: 20px; height: 20px; box-sizing: border-box; border: 1.5px solid var(--dsw-alias-border-l1, #9ca3af); border-radius: 50%; background: var(--dsw-alias-bg-layer-1, #fff); font-size: var(--ntr-font-xs); font-weight: 650; }
.dwa-wiz-stepper > li.is-current { color: var(--dsw-alias-label-primary, #111827); font-weight: 600; border-bottom-color: var(--ntr-accent); }
.dwa-wiz-stepper > li.is-current .dwa-wiz-step-num { border-color: transparent; background: var(--ntr-accent); color: var(--dsw-alias-label-primary-foreground, #fff); }
.dwa-wiz-stepper > li.is-done .dwa-wiz-step-num { border-color: transparent; background: var(--dsw-alias-state-success-tertiary, #dcfce7); color: var(--ntr-success); }
.dwa-wiz-foot { position: sticky; bottom: 0; z-index: 2; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 16px; padding: 12px 0 6px; border-top: var(--ntr-line); background: var(--dsw-alias-bg-layer-1, #fff); }
.dwa-wiz-foot-hint { margin-right: auto; color: var(--ntr-muted); font-size: var(--ntr-font-sm); }
.dwa-wiz-grid { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: 14px; align-items: start; }
.dwa-wiz-single { display: grid; gap: 14px; }
.dwa-wiz-card { display: grid; gap: 12px; min-width: 0; }
.dwa-wiz-facts { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; font-size: var(--ntr-font-sm); }
.dwa-wiz-facts > li { position: relative; padding-left: 14px; }
.dwa-wiz-facts > li::before { content: ""; position: absolute; left: 2px; top: 0.62em; width: 5px; height: 5px; border-radius: 50%; background: var(--dsw-alias-label-tertiary, #8791a0); }
.dwa-wiz-steps { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
.dwa-wiz-steps > li { display: grid; grid-template-columns: 18px minmax(0, 1fr); gap: 8px; align-items: start; padding: 5px 0; font-size: var(--ntr-font-sm); }
.dwa-wiz-step-ico { display: grid; place-items: center; width: 16px; height: 16px; margin-top: 1px; box-sizing: border-box; border-radius: 50%; font-size: 10px; font-weight: 700; }
.dwa-wiz-steps > li.is-pending { color: var(--ntr-muted); }
.dwa-wiz-steps > li.is-pending .dwa-wiz-step-ico { border: 1.5px solid var(--dsw-alias-border-l1, #9ca3af); }
.dwa-wiz-steps > li.is-running .dwa-wiz-step-ico { border: 1.5px solid color-mix(in srgb, var(--ntr-accent) 25%, transparent); border-top-color: var(--ntr-accent); animation: dwa-wiz-spin 0.8s linear infinite; }
.dwa-wiz-steps > li.is-done .dwa-wiz-step-ico { background: var(--dsw-alias-state-success-tertiary, #dcfce7); color: var(--ntr-success); }
.dwa-wiz-steps > li.is-failed .dwa-wiz-step-ico { background: var(--dsw-alias-state-error-tertiary, #fef2f2); color: var(--ntr-danger); }
.dwa-wiz-steps > li.is-warn .dwa-wiz-step-ico { background: var(--dsw-alias-state-warn-tertiary, #fffbeb); color: var(--ntr-warn); }
.dwa-wiz-step-note { display: block; color: var(--ntr-muted); font-size: var(--ntr-font-xs); }
@keyframes dwa-wiz-spin { to { rotate: 1turn; } }
.dwa-wiz-callout { padding: 10px 12px; border: var(--ntr-line); border-radius: var(--ntr-radius-sm); background: var(--dsw-alias-bg-layer-2, #f3f4f6); font-size: var(--ntr-font-sm); line-height: 1.6; }
.dwa-wiz-callout.is-success { background: var(--dsw-alias-state-success-tertiary, #dcfce7); border-color: color-mix(in srgb, var(--ntr-success) 26%, var(--dsw-alias-border-l2, #e5e7eb)); }
.dwa-wiz-callout.is-warn { background: var(--dsw-alias-state-warn-tertiary, #fffbeb); border-color: color-mix(in srgb, var(--ntr-warn) 30%, var(--dsw-alias-border-l2, #e5e7eb)); }
.dwa-wiz-callout.is-danger { background: var(--dsw-alias-state-error-tertiary, #fef2f2); border-color: color-mix(in srgb, var(--ntr-danger) 24%, var(--dsw-alias-border-l2, #e5e7eb)); }
.dwa-wiz-callout-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
.dwa-wiz-sessions { overflow-wrap: anywhere; }
.dwa-wiz-log > summary { cursor: pointer; color: var(--ntr-muted); font-size: var(--ntr-font-sm); }
.dwa-wiz-log > pre { margin: 6px 0 0; padding: 8px 10px; max-height: 150px; overflow: auto; border: var(--ntr-line); border-radius: var(--ntr-radius-sm); background: var(--dsw-alias-bg-layer-2, #f3f4f6); font: 11px/1.6 var(--ds-font-family-code, monospace); white-space: pre-wrap; overflow-wrap: anywhere; color: var(--ntr-muted); }
.dwa-wiz-conn { display: grid; gap: 12px; }
.dwa-wiz-conn > p { margin: 0; }
.dwa-wiz-checklist { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; font-size: var(--ntr-font-sm); }
.dwa-wiz-checklist > li { display: grid; grid-template-columns: 16px minmax(0, 1fr); gap: 8px; }
.dwa-wiz-checklist > li > span:first-child { font-weight: 700; color: var(--ntr-success); }
.dwa-wiz-checklist > li.is-warn > span:first-child { color: var(--ntr-warn); }
.dwa-wiz-checklist > li.is-todo { color: var(--ntr-muted); }
.dwa-wiz-checklist > li.is-todo > span:first-child { color: var(--ntr-muted); }
.dwa-sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
/* 选择列表：每张卡只说清这台机器上的状态（已安装 / 未安装 / 需手动安装）；启动命令与下一步在第二步 */
.dwa-pick-toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 14px; }
.dwa-pick-search { flex: 1 1 220px; max-width: 320px; min-height: 32px; }
.dwa-pick-count { margin-left: 5px; opacity: 0.7; font-variant-numeric: tabular-nums; }
.dwa-pick-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(208px, 1fr)); gap: 12px; }
.dwa-pick-card { display: grid; grid-template-columns: 38px minmax(0, 1fr); grid-template-areas: 'avatar name' 'avatar status'; gap: 4px 12px; align-items: center; padding: 14px; text-align: left; font: inherit; color: inherit; cursor: pointer; border: var(--ntr-line); border-radius: var(--ntr-radius); background: var(--dsw-alias-bg-layer-1, #fff); box-shadow: var(--ntr-shadow); transition: border-color 0.15s ease; }
.dwa-pick-card:hover { border-color: var(--dsw-alias-border-l1, #9ca3af); }
.dwa-pick-card[aria-pressed="true"] { border-color: var(--ntr-accent); box-shadow: 0 0 0 1px var(--ntr-accent), var(--ntr-shadow); }
.dwa-pick-card.is-custom { border-style: dashed; box-shadow: none; }
.dwa-pick-card.is-custom[aria-pressed="true"] { box-shadow: 0 0 0 1px var(--ntr-accent); }
.dwa-pick-card > .dwa-agent-avatar { grid-area: avatar; }
.dwa-pick-name { grid-area: name; font-weight: 600; overflow-wrap: anywhere; }
.dwa-pick-status { grid-area: status; justify-self: start; }
.dwa-chip { min-height: 30px; font: inherit; font-size: var(--ntr-font-sm); border: var(--ntr-line); border-radius: 999px; padding: 4px 12px; background: var(--dsw-alias-bg-layer-1, #fff); cursor: pointer; color: inherit; }
.dwa-chip:hover { background: var(--dsw-alias-interactive-bg-active, #f3f4f6); }
.dwa-chip-list { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin: 0 0 12px; }
.dwa-switch { display: inline-flex; align-items: center; gap: 7px; font-size: var(--ntr-font-sm); cursor: pointer; user-select: none; }
/* The capsule switch (DSH 技能发现, both levels): a track with a knob that
   slides. The real checkbox covers the track and stays transparent, so the
   pointer, the keyboard and assistive tech keep the platform's own behaviour;
   the track and the knob are plain spans. Colours are host alias tokens
   (constraint 34), and the global reduced-motion rule already kills the two
   transitions below. The off track uses a LABEL token rather than a border one
   on purpose: the white knob is what says "off", and it needs 3:1 against the
   track (WCAG 1.4.11) — the border greys are lighter than that. */
.dwa-pill { position: relative; display: inline-flex; flex: none; cursor: pointer; }
.dwa-pill input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.dwa-pill-track { display: inline-flex; align-items: center; box-sizing: border-box; width: 34px; height: 20px; padding: 2px; border-radius: 999px; background: var(--dsw-alias-label-tertiary, #6b7280); transition: background 0.15s ease; }
.dwa-pill-knob { width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-bg-layer-1, #fff); transition: transform 0.15s ease; }
.dwa-pill input:checked + .dwa-pill-track { background: var(--ntr-accent); }
.dwa-pill input:checked + .dwa-pill-track .dwa-pill-knob { transform: translateX(14px); }
/* The input is transparent, so its own outline would be too: the ring goes on
   the track the user actually sees. */
.dwa-pill input:focus-visible + .dwa-pill-track { outline: 2px solid var(--ntr-accent); outline-offset: 2px; }
/* Locked capability (Doubao cannot receive MCP servers): the switch stays visible as OFF but cannot be clicked, and an inline note beside the row's name says why. */
.dwa-pill.is-disabled { cursor: not-allowed; }
.dwa-pill.is-disabled input { cursor: not-allowed; }
.dwa-pill.is-disabled .dwa-pill-track { opacity: 0.45; }
.dwa-lock-note { margin-left: 8px; color: var(--ntr-muted); font-size: var(--ntr-font-xs); font-weight: 400; }
/* The per-agent model switches: the option on the left, its explanation on the
 * right. A two-column grid rather than a flex row — a flex row let every copy
 * shrink into a narrow ribbon hugging its own label, so the two rows had no
 * shared reading edge and the panel's right half stayed empty. The left column
 * is sized by its content (with a floor wide enough for the longest label plus
 * its badge); everything else belongs to the copy. */
.dwa-model-switches { margin-top: 12px; display: flex; flex-direction: column; gap: 10px; }
.dwa-model-switch { display: grid; grid-template-columns: minmax(160px, auto) minmax(0, 1fr); align-items: start; gap: 6px 16px; padding: 10px 12px; border-radius: var(--ntr-radius-sm); background: var(--dsw-alias-bg-layer-2, #f9fafb); }
.dwa-model-switch-control { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.dwa-model-switch-control .dwa-switch { margin-top: 1px; }
.dwa-model-switch-copy { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
/* The DSH 技能发现 master card: one row — the capability and its one-line copy
   on the left, the switch on the right. It owns the 技能 page, so nothing here
   is positioned relative to the agent roster; the per-agent list below it is a
   separate block, not part of this card. */
.dwa-skills-card { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; box-shadow: var(--ntr-shadow); }
.dwa-skills-card-text { min-width: 0; }
/* The switch's side of the card: centred, so the info icon loses the top margin
   it needed when the card stacked its contents. */
.dwa-skills-card-control { display: inline-flex; align-items: center; gap: 10px; flex: none; }
.dwa-skills-card-control .dwa-info-btn { margin-top: 0; }
/* The per-agent opt-outs listed under the master card: the same row visual
   language the other settings rows use, so the list reads as the card's
   continuation instead of a second section with its own heading. The surface
   itself is declared with the other card rules, near the end of the sheet. */
/* The row's right side: the switch plus a fixed-width warning slot beside it,
   so a warning appearing changes colour only, never the layout. */
.dwa-skills-row-control { display: inline-flex; align-items: center; gap: 8px; }
/* The red exclamation that pops when a row is turned ON while the master switch
   is off. Host alias token for the colour (constraint 34); the same circled
   glyph shape as the info icon, in danger ink so it reads as a warning. */
.dwa-skills-warn { flex: none; width: 18px; height: 18px; padding: 0; border: 1px solid var(--ntr-danger); border-radius: 50%; background: none; color: var(--ntr-danger); font: inherit; font-size: 12px; font-weight: 700; line-height: 1; cursor: help; display: inline-flex; align-items: center; justify-content: center; }
.dwa-setting-copy { color: var(--ntr-muted); font-size: var(--ntr-font-xs); }
/* The settings rows' info icon: a real focusable button (keyboard users reach
   the tooltip through it), drawn as a quiet glyph so it never competes with
   the row's own label. */
.dwa-info-btn { flex-shrink: 0; width: 16px; height: 16px; padding: 0; margin-top: 2px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); border-radius: 50%; background: none; color: var(--dsw-alias-label-tertiary, #6b7280); font: inherit; font-size: 10px; line-height: 1; font-style: italic; cursor: help; display: inline-flex; align-items: center; justify-content: center; }
.dwa-info-btn:hover, .dwa-info-btn:focus-visible { color: var(--dsw-alias-label-primary, #111827); border-color: var(--dsw-alias-label-tertiary, #9ca3af); }
/* ONE list, not two: the row's own mark says whether it is selected, so a
 * second「已选模型」pane only restated the same fact while pushing the rest of the
 * card off the screen. The list keeps the whole column. */
.dwa-model-pane { min-width: 0; max-height: 360px; display: flex; flex-direction: column; border: var(--ntr-line); border-radius: var(--ntr-radius-sm); background: var(--dsw-alias-bg-layer-1, #fff); overflow: hidden; }
/* Selected values the agent no longer publishes. An exception strip under the
 * list, never folded into it: these rows exist nowhere else, and a quiet box
 * keeps them from reading as part of the catalog above. The type is declared
 * HERE rather than through a .dwa-hint child: that class sets muted ink, which
 * would override the warning colour on the one sentence that has to carry it.
 * The chip row reuses .dwa-chip-list but drops its 12px bottom margin — the
 * strip owns the spacing, and the chip list is its last child. */
.dwa-model-stale { display: flex; flex-direction: column; gap: 6px; padding: 9px 12px; border-radius: var(--ntr-radius-sm); background: var(--dsw-alias-state-warn-tertiary, #fffbeb); color: var(--ntr-warn); font-size: var(--ntr-font-xs); line-height: 1.55; }
/* "Checked, but nothing to check them against yet" is not a warning: the
 * neutral tone says the card is waiting for a catalog read, not that the agent
 * withdrew anything. Same treatment the warn boxes use for their own neutral
 * step (see .dwa-deadline-warn.is-neutral). */
.dwa-model-stale.is-neutral { background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: var(--ntr-muted); }
.dwa-model-stale .dwa-chip-list { margin: 0; }
.dwa-model-pane-head { display: flex; align-items: center; gap: 6px; padding: 7px 9px; border-bottom: var(--ntr-line); font-size: var(--ntr-font-xs); font-weight: 600; color: var(--dsw-alias-label-secondary, #4b5563); }
/* Only the FIRST button is pushed to the right edge; a second bulk action sits
 * beside it. The rule used to be margin-left:auto on every .dwa-btn in the
 * head, which was fine while there was exactly one — with two, the auto margins
 * split the free space and left 全部勾选 floating mid-header, away from the
 * 全部取消 it belongs next to. */
.dwa-model-pane-head .dwa-btn { min-height: 26px; padding: 2px 8px; font-size: var(--ntr-font-xs); }
.dwa-model-pane-head > .dwa-btn:first-of-type { margin-left: auto; }
.dwa-model-pane-head .dwa-caret-btn { flex: none; width: 22px; height: 22px; background: transparent; }
.dwa-model-pane-head .dwa-caret-btn:hover { background: var(--dsw-alias-interactive-bg-active, #e5e7eb); }
.dwa-model-pane.is-collapsed .dwa-model-pane-head { border-bottom: none; }
.dwa-model-pane.is-collapsed .dwa-model-list { display: none; }
.dwa-model-list { display: flex; flex-direction: column; gap: 2px; padding: 5px; flex: 1 1 auto; min-height: 0; overflow-y: auto; }
.dwa-preset-row { display: flex; align-items: flex-start; gap: 8px; width: 100%; border: none; background: none; padding: 8px 10px; border-radius: 5px; cursor: pointer; color: var(--dsw-alias-label-primary, #111827); font: inherit; text-align: left; }
.dwa-preset-row:hover { background: var(--dsw-alias-interactive-bg-active, #f3f4f6); }
.dwa-preset-row.is-on { background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 8%, transparent); }
.dwa-preset-row-mark { width: 14px; flex: none; padding-top: 1px; text-align: center; font-size: var(--ntr-font-sm); color: var(--ntr-muted); }
.dwa-preset-row.is-on .dwa-preset-row-mark { color: var(--dsw-alias-state-business-primary, #2563eb); }
.dwa-preset-row-body { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.dwa-preset-row-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.dwa-preset-row-name { font-size: var(--ntr-font-sm); font-weight: 500; color: var(--dsw-alias-label-primary, #111827); }
.dwa-preset-row-id { font-size: 11px; color: var(--ntr-muted); }
.dwa-preset-row-desc { font-size: var(--ntr-font-xs); line-height: 1.45; color: var(--ntr-muted); overflow-wrap: anywhere; }
.dwa-model-section { margin-top: 12px; display: flex; flex-direction: column; gap: 8px; font-size: var(--ntr-font-xs); }
.dwa-model-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
/* The actions group keeps 「检测可用模型」 and the filter together and wraps as
   one unit; the status line takes the leftover space on the first row, so a
   narrow panel puts [detect][search] on its own row starting under the label
   instead of floating them to the right edge. */
.dwa-model-toolbar-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dwa-model-status { margin-left: auto; white-space: nowrap; }
.dwa-model-search { width: 200px; min-height: 30px; }
.dwa-model-empty { padding: 6px; }
.dwa-model-row { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 40px; border: none; background: none; padding: 7px 8px; border-radius: 5px; cursor: pointer; color: inherit; font: inherit; font-size: var(--ntr-font-sm); text-align: left; }
.dwa-model-row:hover { background: var(--dsw-alias-interactive-bg-active, #f3f4f6); }
.dwa-model-row.is-on { background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 8%, transparent); color: var(--dsw-alias-state-business-primary, #2563eb); }
.dwa-model-row-mark { width: 12px; flex: none; text-align: center; opacity: 0.75; }
.dwa-model-row-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* Name and credit keep their room; the id is the only cell that collapses. */
.dwa-model-row-desc { flex: 0 0 auto; max-width: 45%; opacity: 0.75; font-size: var(--ntr-font-sm); font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The trailing 14px is reserved for the fade mask: while the id fits, the
   gradient only covers empty padding; once it overflows, its tail dissolves
   instead of ending in a hard ellipsis. armModelIdMarquee reads the same
   padding to scroll the full text under the pointer. */
.dwa-model-row-value { flex: 0 1 auto; flex-shrink: 1000; box-sizing: border-box; min-width: 0; max-width: 45%; padding-right: 14px; opacity: 0.55; font-size: 10px; overflow: hidden; white-space: nowrap; mask-image: linear-gradient(to right, #000 calc(100% - 14px), transparent); -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 14px), transparent); }
.dwa-model-row-value-text { display: inline-block; white-space: nowrap; }
.dwa-model-row:hover .dwa-model-row-value-text { animation: dwa-model-id-marquee var(--dwa-id-duration, 1.4s) ease-in-out 0.2s infinite alternate; }
@keyframes dwa-model-id-marquee {
  from { transform: translateX(0); }
  to { transform: translateX(var(--dwa-id-shift, 0px)); }
}
.dwa-seg { display: inline-flex; gap: 2px; padding: 3px; box-sizing: border-box; border-radius: var(--ntr-radius-sm); border: var(--ntr-line); background: var(--dsw-alias-bg-layer-2, #f3f4f6); vertical-align: middle; }
.dwa-seg > button { min-height: 30px; font: inherit; font-size: var(--ntr-font-sm); color: var(--ntr-muted); border: 1px solid transparent; border-radius: 5px; background: transparent; padding: 3px 12px; cursor: pointer; white-space: nowrap; }
.dwa-seg > button:hover { background: var(--dsw-alias-interactive-bg-active, #f3f4f6); }
.dwa-seg > button.is-on { background: var(--dsw-alias-bg-layer-1, #fff); border: var(--ntr-line); color: var(--dsw-alias-label-primary, #111827); font-weight: 550; }
/* Every settings row on every page lives in one of these: the card is the
 * surface, a row is a band inside it, and the divider between rows is one step
 * lighter than the card's own edge. The container owns the boundary now, which
 * is why the blocks carry padding instead of their own top rules. */
.dwa-preferences { border: var(--ntr-line); border-radius: var(--ntr-radius); background: var(--dsw-alias-bg-layer-1, #fff); box-shadow: var(--ntr-shadow); overflow: hidden; }
.dwa-preference-row { display: flex; flex-direction: row; align-items: center; justify-content: space-between; gap: 16px; padding: 14px 16px; }
.dwa-preference-row > :first-child { min-width: 0; flex: 1 1 auto; }
.dwa-preference-row > .dwa-seg,
.dwa-preference-row > .dwa-input,
.dwa-preference-row > .dwa-pill { flex: none; }
/* Never use flex-basis on .dwa-select: if the row switches to column layout
   at any breakpoint, a horizontal basis turns into a giant vertical height. */
.dwa-preference-row > .dwa-select { flex: 0 0 auto; width: 220px; min-width: 140px; max-width: 100%; align-self: center; }
.dwa-preference-controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end; flex: 0 1 auto; min-width: 0; max-width: 100%; }
.dwa-preference-select-slot { flex: 0 1 220px; min-width: 140px; max-width: 100%; }
.dwa-preference-row.is-stack { align-items: stretch; flex-direction: column; gap: 8px; }
.dwa-preference-row.is-stack > :first-child { flex: none; width: 100%; }
.dwa-preference-row.is-stack > .dwa-select { width: 100%; align-self: stretch; }
.dwa-preference-row.is-wrap-narrow > .dwa-seg { flex-wrap: wrap; max-width: 100%; }
.dwa-preference-row + .dwa-preference-row { border-top: var(--ntr-line-quiet); }
/* A control that needs the whole row: the label sits above it, not beside
   it. A right-aligned segmented control squeezed its labels into two lines
   each (中/止, 自动推/进), which read as broken rather than as choices. */
.dwa-preference-block { padding: 16px; }
.dwa-preference-block + .dwa-preference-block { border-top: var(--ntr-line-quiet); }
/* One card per logical feature with a quiet external label above it; inner
   rows stay horizontal inside the ~540px settings modal without nested boxes,
   grey slabs, or vertical guide rails. */
.dwa-group-stack { display: flex; flex-direction: column; gap: 16px; }
.dwa-group-label {
  margin: 0 0 6px 4px;
  font-size: var(--ntr-font-xs);
  font-weight: 500;
  color: var(--ntr-muted);
}
.dwa-preference-note { display: flex; flex-direction: column; gap: 6px; padding: 10px 16px; }
.dwa-preference-row + .dwa-preference-note,
.dwa-preference-note + .dwa-preference-row { border-top: var(--ntr-line-quiet); }
/* An informational hint: the same tinted-box grammar as the standing-fact
   notices (no left rule — the tint is the signal), with an info glyph ahead
   of the copy so it reads as guidance rather than plain row text. Info tone
   is the host business pair; body ink uses the same 72% primary mix as
   --ntr-success so both themes keep readable contrast. */
.dwa-tip { display: flex; align-items: flex-start; gap: 8px; padding: 9px 12px; border-radius: var(--ntr-radius-sm); background: var(--dsw-alias-state-business-tertiary, #dbeafe); color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 72%, var(--dsw-alias-label-primary, #111827)); font-size: var(--ntr-font-xs); line-height: 1.55; }
.dwa-tip-icon { flex: none; display: inline-flex; margin-top: 2px; color: var(--dsw-alias-state-business-primary, #2563eb); }
.dwa-tip-icon > svg { width: 14px; height: 14px; display: block; }
.dwa-tip-body { margin: 0; min-width: 0; overflow-wrap: anywhere; }
@media (forced-colors: active) {
  .dwa-title-short-bracket:focus-within { outline: 2px solid Highlight; outline-offset: 1px; }
}
/* INLINE on purpose: the readout beside it is an inline pill, so a row's label
   and the row's own state share one line instead of stacking as two blocks. */
.dwa-preference-label { font-size: var(--ntr-font); font-weight: 600; display: inline; }
.dwa-preference-copy { margin-top: 2px; color: var(--ntr-muted); font-size: var(--ntr-font-xs); }
.dwa-seg-wide { display: flex; width: 100%; margin-top: 10px; }
.dwa-seg-wide > button { flex: 1; }
/* The state of a bounded value (a slider rung, a hand-filled window): a pill
   beside the row's label, NOT a 20px headline. The label is the row's
   identity and the value is its current state, so they belong on one line —
   as a headline it outranked the section title above it. */
.dwa-deadline-value {
  display: inline-flex; align-items: center; margin: 0 0 0 8px; padding: 1px 9px;
  border-radius: 999px; background: var(--dsw-alias-state-business-tertiary, #dbeafe);
  color: var(--dsw-alias-state-business-primary, #2563eb);
  font-size: var(--ntr-font-sm); font-weight: 650; font-variant-numeric: tabular-nums; line-height: 1.6;
}
.dwa-deadline-range { width: 100%; margin-top: 10px; accent-color: var(--ntr-accent); }
.dwa-deadline-range:disabled { opacity: 0.4; }
/* Tick labels center on the exact rung fraction (inline left from tickLeft);
   space-between drifted them off the track when label widths differed. */
.dwa-deadline-ticks { position: relative; height: 1.5em; margin-top: 2px; color: var(--ntr-muted); font-size: 10px; }
.dwa-deadline-ticks > span { position: absolute; top: 0; transform: translateX(-50%); white-space: nowrap; }
.dwa-deadline-ticks > span:first-child { transform: none; }
.dwa-deadline-ticks > span:last-child { transform: translateX(-100%); }
/* The facts that make a number here meaningless, in warning ink rather than
   the muted gray every other hint uses: the value the config file is
   outranking, on the row it belongs to. */
.dwa-deadline-flag { margin-top: 4px; font-size: var(--ntr-font-xs); font-weight: 550; color: var(--ntr-warn); }
/* A standing fact a control cannot put in its own label (a rung that masks
   host tools, a mode that answers on your behalf): a tinted box. No rule on
   the left edge — that is decoration pretending to be hierarchy; the tint is
   the signal. Tones are host alias pairs (constraint 34). */
.dwa-deadline-warn { margin-top: 10px; padding: 9px 12px; border-radius: var(--ntr-radius-sm); background: var(--dsw-alias-state-warn-tertiary, #fffbeb); color: var(--ntr-warn); font-size: var(--ntr-font-xs); line-height: 1.55; }
.dwa-deadline-warn.is-neutral { background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: var(--dsw-alias-label-primary, #111827); }
.dwa-deadline-warn.is-success { background: var(--dsw-alias-state-success-tertiary, #dcfce7); color: var(--ntr-success); }
.dwa-deadline-warn.is-danger { background: var(--dsw-alias-interactive-bg-hover-danger, #fee2e2); color: var(--ntr-danger); }
/* Native-session sticky feedback bars reuse .dwa-deadline-warn tones with an
   opaque layer-1 backing so scrolled rows never bleed through dark-theme tints. */
.dwa-ns-feedback.dwa-deadline-warn {
  margin-top: 0; display: flex; align-items: flex-start; gap: 8px;
  border: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
  box-shadow: var(--ntr-shadow);
}
.dwa-ns-feedback.dwa-deadline-warn.is-danger {
  border-color: color-mix(in srgb, var(--ntr-danger) 26%, var(--dsw-alias-border-l2, #e5e7eb));
  background:
    linear-gradient(var(--dsw-alias-state-error-tertiary, #fef2f2), var(--dsw-alias-state-error-tertiary, #fef2f2)),
    var(--dsw-alias-bg-layer-1, #fff);
}
.dwa-ns-feedback.dwa-deadline-warn.is-success {
  border-color: color-mix(in srgb, var(--ntr-success) 26%, var(--dsw-alias-border-l2, #e5e7eb));
  background:
    linear-gradient(var(--dsw-alias-state-success-tertiary, #dcfce7), var(--dsw-alias-state-success-tertiary, #dcfce7)),
    var(--dsw-alias-bg-layer-1, #fff);
}
.dwa-deadline-reset { display: flex; justify-content: flex-end; margin-top: 8px; }
/* A reset directly inside a card footer or group stack lets its parent own the gap. */
.dwa-preferences > .dwa-deadline-reset { margin-top: 0; padding: 12px 16px; border-top: var(--ntr-line-quiet); }
.dwa-group-stack > .dwa-deadline-reset { margin-top: 0; }
/* Per-agent title short-name editor inside the「标题标识」card.
   The reset button lives in a fixed-width slot to the LEFT of the [short]
   pill so every pill keeps one aligned right edge and toggling custom/preset
   never shifts neighboring layout. */
.dwa-title-short-panel { padding: 10px 16px 14px; border-top: var(--ntr-line-quiet); background: transparent; }
.dwa-title-short-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 24px; margin-bottom: 8px; }
.dwa-title-short-restore-all { padding: 2px 8px; min-height: 24px; font-size: var(--ntr-font-xs); flex-shrink: 0; }
.dwa-title-short-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(220px, 100%), 1fr)); gap: 6px; }
.dwa-title-short-cell { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.dwa-title-short-row {
  display: flex; flex-direction: row; align-items: center; justify-content: space-between; gap: 6px;
  min-width: 0; min-height: 32px; padding: 3px 6px 3px 8px;
  border: var(--ntr-line-quiet); border-radius: var(--ntr-radius-sm);
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #111827) 2%, transparent);
}
.dwa-title-short-row.is-custom {
  border-color: color-mix(in srgb, var(--ntr-warn) 45%, var(--dsw-alias-border-l2, #e5e7eb));
}
.dwa-title-short-row.is-invalid {
  border-color: var(--ntr-danger);
}
.dwa-title-short-name {
  flex: 1; min-width: 0; font-size: var(--ntr-font-xs); font-weight: 500;
  color: var(--dsw-alias-label-secondary, #4b5563);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.dwa-title-short-controls { display: flex; align-items: center; gap: 3px; flex-shrink: 0; width: auto; }
.dwa-title-short-reset-slot { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 22px; flex: none; }
.dwa-title-short-bracket {
  display: inline-flex; align-items: center; gap: 1px;
  height: 24px; padding: 0 5px;
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db); border-radius: 5px;
  background: var(--dsw-alias-bg-layer-1, #fff);
  color: var(--ntr-muted);
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: var(--ntr-font-xs);
  cursor: text;
}
.dwa-title-short-bracket:focus-within {
  border-color: var(--ntr-accent);
  background: var(--dsw-alias-bg-layer-1, #fff);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--ntr-accent) 20%, transparent);
}
.dwa-title-short-input {
  flex: none; width: 60px; height: 22px; min-height: 0; padding: 0 2px;
  border: 0; background: transparent; box-shadow: none; outline: none;
  text-align: center;
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: var(--ntr-font-xs);
  color: var(--dsw-alias-label-primary, #111827);
}
.dwa-root .dwa-title-short-input:focus-visible { outline: none; }
.dwa-title-short-reset {
  display: inline-flex; align-items: center; justify-content: center;
  width: 18px; height: 22px; padding: 0;
  border: 0; border-radius: 4px;
  background: transparent; color: var(--ntr-warn);
  font-size: 13px; line-height: 1; cursor: pointer;
}
.dwa-title-short-reset:hover { background: var(--dsw-alias-state-warn-tertiary, #fffbeb); }
.dwa-title-short-flag { font-size: var(--ntr-font-xs); font-weight: 550; color: var(--ntr-warn); padding-left: 2px; }
/* Runtime log: one bounded list, newest first. The time column never wraps;
   the message is the only cell that may break anywhere. */
.dwa-log-list { list-style: none; margin: 0; padding: 0; border: var(--ntr-line); border-radius: var(--ntr-radius); overflow: hidden; }
.dwa-log-row { display: flex; align-items: baseline; gap: 8px; padding: 6px 10px; font-size: var(--ntr-font-sm); border-top: var(--ntr-line); min-width: 0; }
.dwa-log-row:first-child { border-top: 0; }
.dwa-log-row.is-error { background: var(--dsw-alias-state-error-tertiary, #fef2f2); }
.dwa-log-row.is-quiet { opacity: 0.78; }
.dwa-advisor-fields { flex-basis: 100%; margin-left: 0; overflow-wrap: anywhere; }
.dwa-log-time { color: var(--ntr-muted); white-space: nowrap; }
.dwa-log-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.dwa-log-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ntr-danger); display: inline-block; margin-left: 6px; }
.dwa-log-level.is-info { background: var(--dsw-alias-state-business-tertiary, #dbeafe); color: var(--dsw-alias-state-business-primary, #2563eb); }
.dwa-log-level.is-error { background: var(--dsw-alias-state-error-tertiary, #fef2f2); color: var(--ntr-danger); }
/* ── The per-agent delegation config (「子智能体委派配置」) ────────────────────
 * One card per agent. The head is the summary line — name plus what this
 * agent's delegation profile actually overrides — and the whole band is the
 * fold button, so folding one agent never means hunting for a caret. The body
 * stays MOUNTED and is display-toggled: an in-progress description draft (a
 * local value committed on blur) must survive folding, exactly like the agent
 * roster cards above. */
.dwa-default-list { display: flex; flex-direction: column; gap: 10px; margin-top: 12px; }
/* The cards are .dwa-preference-block too, so the tests and the row grammar
 * still find one block per agent; the list overrides the row treatment (a row
 * is a band in a card, a card is its own boundary). */
.dwa-default-list > .dwa-preference-block {
  padding: 0; border: var(--ntr-line); border-radius: var(--ntr-radius);
  background: var(--dsw-alias-bg-layer-1, #fff); box-shadow: var(--ntr-shadow); overflow: hidden;
}
.dwa-acc-head { display: flex; align-items: center; gap: 12px; width: 100%; box-sizing: border-box; }
.dwa-acc-toggle { flex: 1 1 0; min-width: 0; display: grid; grid-template-columns: 32px minmax(0, 1fr); align-items: center; gap: 12px; padding: 12px 0 12px 16px; border: 0; background: transparent; font: inherit; color: inherit; text-align: left; cursor: pointer; }
.dwa-acc-toggle:hover, .dwa-acc-caret:hover { background: color-mix(in srgb, var(--dsw-alias-bg-layer-2, #f3f4f6) 55%, transparent); }
.dwa-acc-toggle:focus-visible { outline-offset: -2px; border-radius: var(--ntr-radius); }
.dwa-acc-head.is-disabled .dwa-acc-avatar, .dwa-acc-head.is-disabled .dwa-acc-name { opacity: 0.55; }
.dwa-acc-side { display: inline-flex; align-items: center; gap: 10px; flex: none; padding-right: 12px; }
.dwa-acc-divider { width: 1px; height: 18px; background: var(--dsw-alias-border-l3, #eef0f3); flex: none; }
.dwa-acc-caret { padding: 8px 4px; border-radius: var(--ntr-radius-sm); color: var(--ntr-muted); cursor: pointer; }
.dwa-acc-avatar { width: 32px; height: 32px; border-radius: var(--ntr-radius-sm); font-size: var(--ntr-font-xs); }
.dwa-acc-avatar > svg { width: 18px; height: 18px; }
.dwa-acc-titles { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.dwa-acc-name { font-size: var(--ntr-font); font-weight: 600; overflow-wrap: anywhere; }
.dwa-acc-pills { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
/* Every axis value the head names — the profile's own pick and the process
   default it falls back to alike — reads as ONE badge: the value is the fact,
   and a second colour would only say which of them the user typed, which the
   body's dropdowns already answer. */
.dwa-sum-pill { box-sizing: border-box; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 0 7px; border-radius: 5px; font-size: var(--ntr-font-xs); line-height: 1.6; background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: var(--ntr-muted); }
.dwa-sum-pill.is-value { background: var(--dsw-alias-state-business-tertiary, #dbeafe); color: var(--dsw-alias-state-business-primary, #2563eb); font-weight: 550; }
/* A profile that outranks the config file says so even while folded: the head
   is the only band a collapsed card shows, and constraint 33 does not allow an
   override fact to hide behind a click. */
.dwa-sum-pill.is-warn { background: var(--dsw-alias-state-warn-tertiary, #fef3c7); color: var(--ntr-warn); font-weight: 550; }
/* Stale axis pills keep their suffix visible when a long value id truncates.
   white-space: pre preserves the leading space in the English " (stale)" mark
   inside its own flex item. */
.dwa-sum-pill.is-stale { display: inline-flex; align-items: center; }
.dwa-sum-pill-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dwa-sum-pill-mark { flex: none; white-space: pre; }
/* One step of surface, tinted: the head is the summary, the body is the form. */
.dwa-acc-body { padding: 14px 16px 16px; border-top: var(--ntr-line-quiet); background: color-mix(in srgb, var(--dsw-alias-bg-layer-2, #f3f4f6) 42%, var(--dsw-alias-bg-layer-1, #fff)); }
/* The three axes are ONE decision, so they get one row of three equal
   columns. The old flex: 1 1 150px wrapped them into a lopsided 2+1 at the
   panel's usual width, and the odd one out stretched full width. */
.dwa-axis-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 12px; }
.dwa-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.dwa-field-label { font-size: var(--ntr-font-xs); font-weight: 600; color: var(--dsw-alias-label-secondary, #4b5563); }
.dwa-field-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
/* One row: the age may truncate, the refresh action never wraps onto a second
   line and stagger the three aligned selects in the wide three-column grid. */
.dwa-field-tools { display: inline-flex; align-items: center; justify-content: flex-end; gap: 8px; min-width: 0; }
.dwa-field-meta { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ntr-muted); font-size: var(--ntr-font-xs); }
/* The model field's catalog refresh is a quiet label-row action, not another
   full-height button competing with the settings form's primary controls. */
.dwa-field-tools .dwa-btn { flex: none; min-height: 24px; padding: 2px 8px; font-size: var(--ntr-font-xs); }
/* A short numeric input (minutes): the row says what it is, so the box does
   not need the full width the other inputs take. */
.dwa-input-short { max-width: 132px; }
/* ── The 技能 page ────────────────────────────────────────────────────────
 * The master switch is a card and the per-agent opt-outs are the card's own
 * continuation: one surface, rows inside it, no second heading. Not clipped
 * for the same reason the roster is not: each row carries a host Tooltip, and
 * a clipped card would cut the bubble off at the bottom edge. */
.dwa-skills-agents { margin-top: 12px; border: var(--ntr-line); border-radius: var(--ntr-radius); background: var(--dsw-alias-bg-layer-1, #fff); box-shadow: var(--ntr-shadow); }
.dwa-skills-agents .dwa-preference-row { padding: 14px 16px; }
@container (max-width: 480px) {
  .dwa-preference-row:has(> .dwa-select),
  .dwa-preference-row:has(> .dwa-preference-controls) { align-items: stretch; flex-direction: column; gap: 8px; }
  .dwa-preference-row:has(> .dwa-select) > :first-child,
  .dwa-preference-row:has(> .dwa-preference-controls) > :first-child { flex: none; width: 100%; }
  .dwa-preference-row > .dwa-select { flex: none; width: 100%; min-width: 0; max-width: 100%; align-self: stretch; }
  .dwa-preference-row > .dwa-preference-controls { justify-content: flex-start; width: 100%; }
  .dwa-preference-select-slot { flex: 1 1 160px; min-width: 0; }
}
@container (max-width: 420px) {
  .dwa-preference-row { align-items: flex-start; flex-direction: column; gap: 10px; }
  .dwa-preference-row > :first-child { flex: none; width: 100%; }
  .dwa-preference-row > .dwa-select { flex: none; width: 100%; min-width: 0; max-width: 100%; align-self: stretch; }
  .dwa-skills-agents .dwa-preference-row { flex-direction: row; align-items: center; }
  .dwa-skills-agents .dwa-preference-row > :first-child { flex: 1; width: auto; }
  .dwa-row-split.is-keep-row { flex-direction: column; align-items: stretch; }
  .dwa-row-split.is-keep-row > .dwa-row-main { flex: none; }
}
@container (max-width: 640px) {
  .dwa-page-header { align-items: flex-start; flex-wrap: wrap; }
  /* The roster card owns its own padding now, so a stacked body must keep the
     card's inset instead of running to the edge. */
  .dwa-agent-body { padding-left: 16px; }
  .dwa-install-strip { padding-left: 16px; }
  .dwa-agent-row { grid-template-columns: 32px minmax(0, 1fr) auto; gap: 10px; }
  .dwa-agent-avatar { width: 32px; height: 32px; }
  .dwa-agent-avatar > svg { width: 18px; height: 18px; }
  .dwa-section-heading { flex-wrap: wrap; }
  .dwa-tabs { gap: 12px; flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; font-size: var(--ntr-font-sm); }
  .dwa-tabs > button { flex: none; }
  /* The tab row scrolls sideways here, so the status pins to its right edge
     (with the card's own ground behind it) instead of scrolling out of view. */
  .dwa-tabs > .dwa-tab-status { position: sticky; right: 0; padding-left: 12px; background: var(--dsw-alias-bg-layer-1, #fff); }
  .dwa-tabs::-webkit-scrollbar { display: none; }
  .dwa-tabs.dwa-tabs-nav { overflow: visible; }
  .dwa-log-row { flex-wrap: wrap; }
  .dwa-mcp-host-row { flex-wrap: wrap; }
  .dwa-model-pane-head { flex-wrap: wrap; }
  .dwa-model-row-desc, .dwa-model-row-value { max-width: 34%; }
  .dwa-notice { flex-wrap: wrap; }
  .dwa-seg-wide > button { padding-inline: 5px; }
  .dwa-model-toolbar-actions { width: 100%; }
  .dwa-model-search { flex: 1 1 auto; width: auto; }
  /* The option/explanation pair stacks: the left column's floor plus a readable
     copy column do not both fit, and a squeezed copy was the original problem. */
  .dwa-model-switch { grid-template-columns: minmax(0, 1fr); }
  /* Keep ordinary setting rows horizontal inside the ~540px modal dialog; only
     stack wide 4-choice segmented rows or truly phone-narrow viewports below. */
  .dwa-preference-row.is-wrap-narrow { align-items: flex-start; flex-direction: column; gap: 10px; }
  .dwa-preference-row.is-wrap-narrow > :first-child { flex: none; width: 100%; }
  .dwa-default-hint { align-items: flex-start; flex-direction: column; }
  /* The wizard's two cards stack; the step labels shrink rather than wrap. */
  .dwa-wiz-grid { grid-template-columns: minmax(0, 1fr); }
  .dwa-wiz-stepper > li { gap: 6px; font-size: var(--ntr-font-xs); }
  /* The three axes stack rather than shrink: three selects of ~90px each
     truncate every model name into noise. */
  .dwa-axis-grid { grid-template-columns: minmax(0, 1fr); }
  .dwa-row-split:not(.is-keep-row) { flex-direction: column; align-items: stretch; }
  /* The split's halves are sized by its ROW axis (flex-basis 220px); once the
     split stacks, that basis becomes a HEIGHT and leaves a dead gap under a
     one-line label. */
  .dwa-row-split:not(.is-keep-row) > .dwa-row-main { flex: none; }
  .dwa-row-side-select { flex: none; width: 100%; min-width: 0; }
  /* The slider's scale: up to eight rungs with full unit words ("15 分钟")
     need a smaller face before they can collide on a narrow panel. Labels
     sit at fixed rung fractions (tickLeft), so a shorter scale does not
     spread wider — the smaller face is what keeps neighbors apart. */
  .dwa-deadline-ticks { font-size: 8.5px; letter-spacing: -0.02em; }
}
@media (pointer: coarse) and (max-width: 640px) {
  .dwa-input, .dwa-select { font-size: 16px; }
}
@media (prefers-reduced-motion: reduce) {
  .dwa-root *, .dwa-root *::before, .dwa-root *::after { transition: none !important; }
  .dwa-model-row:hover .dwa-model-row-value-text { animation: none !important; }
  /* The running step still has to read as running: slow the spinner, don't stop it. */
  .dwa-wiz-steps > li.is-running .dwa-wiz-step-ico { animation-duration: 2.4s !important; }
}

.dwa-mcp-card { display: flex; flex-direction: column; gap: 10px; box-shadow: var(--ntr-shadow); }
.dwa-mcp-card + .dwa-mcp-card { margin-top: 12px; }
.dwa-mcp-textarea { min-height: 112px; resize: vertical; }
.dwa-mcp-host-list { display: flex; flex-direction: column; gap: 6px; padding-top: 10px; border-top: var(--ntr-line-quiet); }
.dwa-mcp-host-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: var(--ntr-font-sm); }
.dwa-mcp-row-control { display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0; }
.dwa-mcp-host-name { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.dwa-mcp-host-name code { overflow-wrap: anywhere; word-break: break-all; }
.dwa-mcp-host-transport { font-size: var(--ntr-font-xs); color: var(--ntr-muted); }
.dwa-mcp-agents { margin-top: 20px; }
.dwa-mcp-agents .dwa-skills-agents { margin-top: 0; }
.dwa-test-result {
  margin-top: 10px; padding: 12px 14px; border-radius: var(--ntr-radius-sm);
  border: var(--ntr-line); background: var(--dsw-alias-bg-layer-2, #f9fafb);
  display: flex; flex-direction: column; gap: 8px; min-width: 0;
  font-size: var(--ntr-font-sm); line-height: 1.55;
}
.dwa-test-result.is-success {
  border-color: color-mix(in srgb, var(--ntr-success) 26%, var(--dsw-alias-border-l2, #e5e7eb));
  background: var(--dsw-alias-state-success-tertiary, #dcfce7);
}
.dwa-test-result.is-danger {
  border-color: color-mix(in srgb, var(--ntr-danger) 24%, var(--dsw-alias-border-l2, #e5e7eb));
  background: var(--dsw-alias-state-error-tertiary, #fef2f2);
}
.dwa-test-announcement { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.dwa-test-title { display: flex; align-items: baseline; gap: 6px; font-weight: 600; color: var(--dsw-alias-label-primary, #111827); overflow-wrap: anywhere; min-width: 0; }
.dwa-test-title > span:last-child { min-width: 0; }
.dwa-test-result.is-success .dwa-test-title { color: var(--ntr-success); }
.dwa-test-result.is-danger .dwa-test-title { color: var(--ntr-danger); }
.dwa-test-hint { color: var(--dsw-alias-label-primary, #111827); white-space: pre-wrap; word-break: break-word; }
.dwa-test-raw-inline { font-size: var(--ntr-font-xs); color: var(--ntr-muted); white-space: pre-wrap; word-break: break-word; }
.dwa-test-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dwa-test-details { padding-top: 6px; border-top: var(--ntr-line-quiet); min-width: 0; }
.dwa-test-details-summary { font-size: var(--ntr-font-xs); color: var(--ntr-muted); cursor: pointer; user-select: none; border-radius: 4px; }
.dwa-test-details-summary:hover { color: var(--dsw-alias-label-primary, #111827); }
.dwa-test-details-body { margin-top: 8px; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.dwa-test-detail-block { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.dwa-test-detail-line { font-size: var(--ntr-font-xs); color: var(--dsw-alias-label-secondary, #4b5563); white-space: pre-wrap; word-break: break-all; }
.dwa-test-stderr {
  margin: 0; padding: 8px 10px; border-radius: 6px; border: var(--ntr-line-quiet);
  background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-secondary, #4b5563);
}
${AGENT_ICON_FIELD_STYLE}
${NATIVE_SESSIONS_EXTRA_STYLE}
${DOUBAO_LOGIN_STYLE}
${DELEGATE_REORDER_STYLE}
`

const PANEL_STYLE_ID = 'panel'

let mountedNode: HTMLStyleElement | null = null

function isLegacyPanelStyle(node: Element): boolean {
  if (node.hasAttribute('data-dsh-ntr-style')) return false
  const text = node.textContent ?? ''
  return text.includes('.dwa-root') && text.includes('.dwa-preferences') && text.includes('.dwa-preference-row')
}

export function ensureStyle(): void {
  if (typeof document === 'undefined' || !document.head) return
  if (mountedNode !== null) {
    if (mountedNode.isConnected) return
    // A newer plugin module instance already replaced our sheet; do not overwrite it with stale CSS.
    if (document.head.querySelector(`style[data-dsh-ntr-style="${PANEL_STYLE_ID}"]`) !== null) return
  }
  for (const node of Array.from(document.head.querySelectorAll('style'))) {
    if (node.getAttribute('data-dsh-ntr-style') === PANEL_STYLE_ID || isLegacyPanelStyle(node)) {
      node.remove()
    }
  }
  const node = document.createElement('style')
  node.setAttribute('data-dsh-ntr-style', PANEL_STYLE_ID)
  node.textContent = STYLE
  document.head.appendChild(node)
  mountedNode = node
}
