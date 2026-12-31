/**
 * Shared stylesheet for the ACP conversation surfaces (`src/client/acp-ui.tsx`).
 * Extracted verbatim so `acp-ui.tsx` stays well under the file-size cap while
 * keeping the `ensureAcpStyle` single-mount contract unchanged.
 */
import { MOBILE_STYLE } from './acp-mobile-style.ts'
import { CONTEXT_METER_STYLE } from './context-meter-style.ts'
import { TAG_AFFORDANCE_STYLE } from './agent-tag-affordance.ts'
import { ELICITATION_STYLE } from './elicitation-style.ts'
import { PLAN_DOCK_STYLE } from './plan-dock-style.ts'
import { ADVISOR_STYLE } from './advisor-style.ts'
import { NATIVE_SELECT_STYLE } from './native-select-style.ts'

// ---- Styles ----

/**
 * The session menu's "释放 ACP 进程" joins the host's pinned footer group
 * (`afterContent: true`) so it shares one box with "归档会话". Archive declares
 * `separatorBefore`, which would otherwise draw a hairline between the two;
 * suppress that one divider only when our NTR logo row precedes it.
 */
export const SESSION_RELEASE_MENU_STYLE = `
[data-context-menu] > [role="presentation"]:last-child > div:has(button[role="menuitem"] svg[data-ntr-logo]) + div > [role="separator"]:first-child {
  display: none;
}
`

const STYLE = `
/* The agent tag after the base retires. It rides the composer card's top edge:
   the overlay anchor is a zero-height absolute box at that edge, so translateY
   (-50%) puts half the tag above the card and half inside it — a nameplate
   hanging on the box. Above the menu's siblings but below the picker (z 100). */
.ntr-acp-tag { position: absolute; top: 0; left: 24px; z-index: 90; transform: translateY(-50%); display: inline-flex; max-width: calc(100% - 48px); }
/* The chip is the FIXED hit area: it keeps the resting plate's box and paints
   nothing, and it is the ONLY thing that can be hit — the face below is
   pointer-transparent, so no motion can drag the click target (or the :hover
   driving it) around. Its padding and border are gone because the face now
   carries them; isolation keeps the plate's negative z-index inside the face. */
.ntr-acp-tag > .ntr-acp-chip { font-size: 11px; line-height: 1.35; padding: 0; border: 0; background: none; box-shadow: none; isolation: isolate; }
/* A tag chip never takes the shared hover wash: a static plate must stay inert and a clickable one says "pressable" with motion instead (agent-tag-affordance.ts). */
.ntr-acp-tag > .ntr-acp-chip:hover, .ntr-acp-tag > .ntr-acp-chip.is-static:hover { background: none; }
.ntr-acp-tag > .ntr-acp-chip.is-active { background: none; color: var(--dsw-alias-state-business-primary, #2563eb); }
/* The face is the ONE motion carrier: plate and label are both inside it, so a
   swing, a press or the forming animation moves the nameplate as one rigid
   body — a plate that moved while its label stayed put read as two objects.
   padding 2px 9px is the tag chip's old 1px border + 1px/8px padding, so the
   painted plate is exactly the box the chip used to paint. min-height: inherit
   keeps the plate as tall as the chip wherever a host rule enlarges the hit
   area (coarse pointers). */
.ntr-acp-tag-face { position: relative; display: inline-flex; align-items: center; gap: 4px; min-width: 0; min-height: inherit; padding: 2px 9px; border-radius: inherit; isolation: isolate; pointer-events: none; }
/* The nameplate's leading glyph (a configured image or the brand mark):
   flex:none so a long agent name ellipsizes instead of crushing it. */
.ntr-acp-tag-icon { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 16px; height: 16px; border-radius: 4px; overflow: hidden; }
.ntr-acp-tag-icon > svg { width: 14px; height: 14px; display: block; }
.ntr-acp-tag-icon > img { width: 100%; height: 100%; object-fit: cover; display: block; }
/* The plate paints and nothing else: its ::before is the face (background /
   border / shadow / halo), so the halo owns the face's animation while the
   affordance owns the carrier's. */
.ntr-acp-tag-plate { position: absolute; inset: 0; z-index: -1; border-radius: inherit; pointer-events: none; }
.ntr-acp-tag-plate::before { content: ''; position: absolute; inset: 0; border-radius: inherit; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1, #fff)); box-shadow: 0 2px 10px rgba(0, 0, 0, 0.12); }
.ntr-acp-tag > .ntr-acp-chip.is-active > .ntr-acp-tag-face > .ntr-acp-tag-plate::before { border-color: var(--dsw-alias-state-business-primary, #2563eb); background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 10%, transparent); }
.ntr-acp-chip { position: relative; display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 220px; font: inherit; font-size: 12px; line-height: 1.4; padding: 3px 8px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: inherit; cursor: pointer; }
.ntr-acp-chip:hover { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-acp-chip.is-static { cursor: default; }
.ntr-acp-chip.is-static:hover { background: var(--dsw-alias-bg-layer-2, #f3f4f6); }
.ntr-acp-chip.is-active { border-color: var(--dsw-alias-state-business-primary, #2563eb); color: var(--dsw-alias-state-business-primary, #2563eb); background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 10%, transparent); }
.ntr-acp-chip-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* In NTR mode, AcpContextMeter owns the composer dock's context ring; hide the
   host's native ContextMeter (which now sees request/context.contextWindow
   needed by non-NTR compaction-basic) without affecting ActivityPill or AcpContextMeter. */
html[data-ntr-acp] [data-composer-dock] > span:not(.ntr-acp-meter):has(button[aria-haspopup="dialog"]) { display: none; }
/* NTR empty-hero agent-icon particle layer (src/client/hero-particles.tsx).
   display:contents keeps the host scrollBody as a direct flex item of .body;
   suppressing the official PixelWhale only when a particle canvas is mounted
   shrinks its canvas to 0x0 so its drawable() guard skips atlas fetches/rAF,
   while an empty roster or cold boot before agents/list keeps the whale. */
.ntr-hero-frame { display: contents; }
.ntr-hero-particles { position: absolute; inset: 0; z-index: -1; width: 100%; height: 100%; display: block; pointer-events: none; color: var(--dsw-alias-label-primary, #111827); }
html[data-ntr-acp][data-ntr-hero-particles-active] canvas[data-home-whale] { display: none; }
/* The lock hand-off (src/client/agent-lock-anim.ts): the outgoing agent base
   breaks into debris for 460ms, then the edge tag condenses from the same
   particles. Both halves read one shared clock in that module; these durations
   must stay equal to SHATTER_MS / FORM_MS there. */
.ntr-acp-shards { position: absolute; inset: 0; display: block; pointer-events: none; overflow: visible; }
.ntr-acp-shard { position: absolute; border-radius: 1px; background: currentColor; opacity: 0; }
.ntr-acp-shards.is-out .ntr-acp-shard { animation: ntr-acp-shard-out 460ms cubic-bezier(0.2, 0.7, 0.3, 1) both; }
.ntr-acp-shards.is-in .ntr-acp-shard { animation: ntr-acp-shard-in 540ms cubic-bezier(0.16, 0.84, 0.28, 1) both; }
.ntr-acp-chip.ntr-acp-shatter { animation: ntr-acp-shatter-chip 460ms cubic-bezier(0.4, 0, 0.8, 0.4) both; pointer-events: none; }
.ntr-acp-tag.is-forming > .ntr-acp-chip > .ntr-acp-tag-face { animation: ntr-acp-form-chip 540ms cubic-bezier(0.16, 0.84, 0.28, 1) both; }
/* A live agent's nameplate breathes: a soft blue halo pulses while the ACP
   session serving this conversation is up and not released (agentTagAlive in
   session-controls.tsx). The period comes from the settings card through the
   --ntr-halo-period variable on the tag span; the halo lives on the plate's
   face, and the base shadow rides inside every keyframe so it never flickers. */
.ntr-acp-tag.is-alive > .ntr-acp-chip > .ntr-acp-tag-face > .ntr-acp-tag-plate::before {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 40%, transparent);
  animation: ntr-acp-tag-breath var(--ntr-halo-period, 3.2s) ease-in-out infinite;
}
/* Steady mode: the same halo, constant. Same rule as reduced-motion below. */
.ntr-acp-tag.is-alive.is-steady > .ntr-acp-chip > .ntr-acp-tag-face > .ntr-acp-tag-plate::before {
  animation: none;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.12), 0 0 6px color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 35%, transparent), 0 0 14px color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 20%, transparent);
}
@keyframes ntr-acp-tag-breath {
  0%, 100% { box-shadow: 0 2px 10px rgba(0, 0, 0, 0.12), 0 0 4px color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 18%, transparent); }
  50% { box-shadow: 0 2px 10px rgba(0, 0, 0, 0.12), 0 0 9px color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 50%, transparent), 0 0 18px color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 28%, transparent); }
}
@keyframes ntr-acp-shatter-chip {
  0% { opacity: 1; transform: none; filter: blur(0); }
  22% { opacity: 1; transform: scale(1.05); filter: blur(0); }
  55% { opacity: 0.55; filter: blur(1.5px); }
  100% { opacity: 0; transform: scale(0.84); filter: blur(4px); }
}
@keyframes ntr-acp-form-chip {
  0% { opacity: 0; transform: scale(0.55) translateY(2px); filter: blur(6px); }
  60% { opacity: 1; filter: blur(0); }
  100% { opacity: 1; transform: none; filter: blur(0); }
}
@keyframes ntr-acp-shard-out {
  0% { opacity: 0; transform: translate(0, 0) scale(1) rotate(0deg); }
  18% { opacity: 0.95; }
  100% { opacity: 0; transform: translate(var(--ntr-shard-dx), var(--ntr-shard-dy)) scale(var(--ntr-shard-scale)) rotate(var(--ntr-shard-rotate)); }
}
@keyframes ntr-acp-shard-in {
  0% { opacity: 0; transform: translate(var(--ntr-shard-in-x), var(--ntr-shard-in-y)) scale(var(--ntr-shard-scale)) rotate(var(--ntr-shard-rotate)); }
  22% { opacity: 0.9; }
  70% { opacity: 0.5; }
  100% { opacity: 0; transform: translate(0, 0) scale(0.35) rotate(0deg); }
}
@media (prefers-reduced-motion: reduce) {
  .ntr-acp-shards { display: none; }
  .ntr-acp-chip.ntr-acp-shatter, .ntr-acp-tag.is-forming > .ntr-acp-chip > .ntr-acp-tag-face { animation: none; }
  /* No pulsing, but the alive state stays visible as a static halo. */
  .ntr-acp-tag.is-alive > .ntr-acp-chip > .ntr-acp-tag-face > .ntr-acp-tag-plate::before {
    animation: none;
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.12), 0 0 6px color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 35%, transparent);
  }}
.ntr-acp-seat { display: inline-flex; align-items: center; gap: 6px; max-width: 260px; font: inherit; font-size: 12px; line-height: 1.4; padding: 4px 10px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: inherit; cursor: pointer; }
.ntr-acp-seat:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-acp-seat:disabled { opacity: 0.5; cursor: default; }
.ntr-acp-seat.is-open { border-color: var(--dsw-alias-state-business-primary, #2563eb); color: var(--dsw-alias-state-business-primary, #2563eb); }
.ntr-acp-seat.is-detached { border-color: var(--dsw-alias-state-warn-label, #d97706); color: var(--dsw-alias-state-warn-label, #d97706); }
.ntr-acp-seat-main { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ntr-acp-seat-sub { color: var(--dsw-alias-label-secondary, #6b7280); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ntr-acp-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
/* ---- ACP view tab ---- */
.ntr-acp-view { display: flex; flex-direction: column; height: 100%; min-height: 0; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); }
.ntr-acp-view-head { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--dsw-alias-border-l2, #e5e7eb); font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-view-agent { font-weight: 600; color: inherit; }
.ntr-acp-view-meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 40%; direction: rtl; text-align: left; }
.ntr-acp-view-head .ntr-acp-more { margin-left: auto; }
/* The read-only subagent strip under the view head. It stays secondary to the
   transcript: a compact header, a capped scrolling row list, and no controls.
   Colors are host alias tokens only (constraint 34). */
.ntr-acp-subagents { display: flex; flex-direction: column; gap: 4px; padding: 6px 12px 8px; border-bottom: 1px solid var(--dsw-alias-border-l2, #e5e7eb); font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); }
.ntr-acp-subagents-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.ntr-acp-subagents-title { font-weight: 600; color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-subagents-count { color: var(--dsw-alias-label-tertiary, #9ca3af); font-variant-numeric: tabular-nums; }
.ntr-acp-subagents-note { color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-subagents-rows { display: flex; flex-direction: column; gap: 2px; max-height: 132px; overflow: auto; }
.ntr-acp-subagents-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.ntr-acp-subagents-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ntr-acp-subagents-meta { flex: none; color: var(--dsw-alias-label-tertiary, #9ca3af); font-variant-numeric: tabular-nums; white-space: nowrap; }
.ntr-acp-stream { flex: 1; min-height: 0; overflow: auto; padding: 12px 14px 24px; display: flex; flex-direction: column; gap: 10px; }
.ntr-acp-badge { font-size: 11px; padding: 1px 8px; border-radius: 999px; border: 1px solid transparent; }
.ntr-acp-badge.is-done { color: color-mix(in srgb, var(--dsw-alias-state-success-primary, #22c55e) 72%, var(--dsw-alias-label-primary, #111827)); background: var(--dsw-alias-state-success-tertiary, #dcfce7); }
.ntr-acp-badge.is-busy { color: var(--dsw-alias-state-business-primary, #1d4ed8); background: var(--dsw-alias-state-business-tertiary, #dbeafe); }
.ntr-acp-badge.is-warn { color: var(--dsw-alias-state-warn-label, #b45309); background: var(--dsw-alias-state-warn-tertiary, #fef3c7); }
.ntr-acp-badge.is-fail { color: var(--dsw-alias-state-error-primary, #b91c1c); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #b91c1c) 12%, transparent); }
.ntr-acp-badge.is-idle { color: var(--dsw-alias-label-secondary, #6b7280); background: var(--dsw-alias-bg-layer-2, #f3f4f6); }
/* ---- ACP header subagent panel (conversation.session.header.actions) ---- */
/* The self-drawn trigger and its read-only dropdown (subagent-panel.tsx). The
   list is a fixed-position layer measured from the trigger, so the header band
   cannot clip it; colors are host alias tokens only (constraint 34). */
.ntr-acp-subagent-panel { position: relative; display: inline-flex; }
.ntr-acp-subagent-trigger { display: inline-flex; align-items: center; gap: 5px; max-width: 240px; font: inherit; font-size: 12px; line-height: 1.4; padding: 3px 8px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: inherit; cursor: pointer; }
.ntr-acp-subagent-trigger:hover { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-acp-subagent-trigger:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 2px; }
.ntr-acp-subagent-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--dsw-alias-label-tertiary, #9ca3af); }
.ntr-acp-subagent-trigger.is-running .ntr-acp-subagent-dot { background: var(--dsw-alias-state-business-primary, #2563eb); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 18%, transparent); }
.ntr-acp-subagent-trigger.is-running { border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 40%, transparent); }
.ntr-acp-subagent-count { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
.ntr-acp-subagent-chevron { flex: none; font-size: 10px; color: var(--dsw-alias-label-tertiary, #9ca3af); }
.ntr-acp-subagent-menu { position: fixed; z-index: 900; display: flex; flex-direction: column; gap: 2px; max-height: min(320px, 50vh); overflow: auto; padding: 6px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); border-radius: 10px; background: var(--dsw-alias-bg-layer-1, #fff); box-shadow: 0 12px 32px rgba(0, 0, 0, 0.16); font-size: 12px; line-height: 1.5; }
.ntr-acp-subagent-row { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.ntr-acp-subagent-row-wrap { display: flex; align-items: stretch; gap: 2px; min-width: 0; }
/* The whole row opens the read-only detail (external) or navigates to the
   child session (native). A real button keeps Enter / Space working. */
.ntr-acp-subagent-row-button { display: flex; flex-direction: column; gap: 1px; flex: 1; width: 100%; min-width: 0; padding: 4px 6px; border: none; border-radius: 6px; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.ntr-acp-subagent-row-button:hover { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-acp-subagent-row-button:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 1px; }
.ntr-acp-subagent-row-aside { flex: none; display: inline-flex; align-items: center; justify-content: center; padding: 0 7px; border: none; border-radius: 6px; background: none; color: var(--dsw-alias-label-secondary, #6b7280); font: inherit; font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); cursor: pointer; line-height: calc(18px + var(--dsh-content-font-delta-secondary, 0px)); }
.ntr-acp-subagent-row-aside:hover { background: var(--dsw-alias-interactive-bg-active, #0000000d); color: inherit; }
.ntr-acp-subagent-row-aside:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 1px; }
.ntr-acp-subagent-row-main { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ntr-acp-subagent-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ntr-acp-subagent-row-meta { display: flex; flex-wrap: wrap; gap: 6px; color: var(--dsw-alias-label-tertiary, #9ca3af); font-variant-numeric: tabular-nums; }
.ntr-acp-bubble { max-width: 88%; padding: 8px 12px; border-radius: 12px; font-size: var(--dsh-content-font-size, 14px); line-height: calc(22px + var(--dsh-content-font-delta, 0px)); white-space: pre-wrap; word-break: break-word; }
.ntr-acp-bubble.is-user { align-self: flex-end; background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 12%, transparent); }
.ntr-acp-bubble.is-agent { align-self: flex-start; background: var(--dsw-alias-bg-layer-2, #f3f4f6); }
.ntr-acp-inline-code { font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: calc(12px + var(--dsh-code-font-delta, 0px)); padding: 1px 4px; border-radius: 4px; background: color-mix(in srgb, currentColor 10%, transparent); line-height: calc(19px + var(--dsh-code-font-delta, 0px)); }
.ntr-acp-code { margin: 6px 0; padding: 8px 10px; border-radius: 8px; background: #0f172a; color: #e2e8f0; overflow: auto; font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--dsh-code-font-size, 11px); line-height: calc(19px + var(--dsh-code-font-delta, 0px)); }
.ntr-acp-thought { border-left: 3px solid var(--dsw-alias-border-l2, #d1d5db); padding-left: 8px; color: var(--dsw-alias-label-secondary, #6b7280); font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); }
.ntr-acp-thought > summary { cursor: pointer; font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); letter-spacing: 0.04em; text-transform: uppercase; }
.ntr-acp-thought-body { white-space: pre-wrap; padding: 4px 0 2px; }
.ntr-acp-tool { border: 1px solid var(--dsw-alias-border-l2, #e5e7eb); border-radius: 10px; background: var(--dsw-alias-bg-layer-1, #fff); overflow: hidden; }
.ntr-acp-tool.is-fail { border-color: var(--dsw-alias-state-error-secondary, #fca5a5); }
.ntr-acp-tool-head { display: flex; align-items: center; gap: 8px; padding: 7px 10px; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(24px + var(--dsh-content-font-delta, 0px)); }
.ntr-acp-tool-title { flex: 1; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ntr-acp-tool-body { margin: 0; padding: 8px 10px; border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb); background: var(--dsw-alias-bg-layer-2, #f9fafb); font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--dsh-code-font-size, 11px); line-height: calc(19px + var(--dsh-code-font-delta, 0px)); white-space: pre-wrap; word-break: break-word; max-height: 340px; overflow: auto; }
.ntr-acp-tool-input { background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary, #111827); max-height: 240px; }
.ntr-acp-tool-meta { color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-diff { border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb); }
.ntr-acp-diff-head { display: flex; align-items: center; gap: 8px; padding: 5px 10px; font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--dsh-code-font-size, 11px); background: var(--dsw-alias-bg-layer-2, #f9fafb); line-height: calc(19px + var(--dsh-code-font-delta, 0px)); }
.ntr-acp-diff-path { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ntr-acp-diff-stats .is-add { color: var(--dsw-alias-state-success-primary, #15803d); }
.ntr-acp-diff-stats .is-del { color: var(--dsw-alias-state-error-primary, #b91c1c); }
.ntr-acp-diff-body { max-height: 360px; overflow: auto; font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: var(--dsh-code-font-size, 11px); line-height: calc(19px + var(--dsh-code-font-delta, 0px)); }
.ntr-acp-diff-row { display: flex; gap: 8px; padding: 0 10px; white-space: pre; }
.ntr-acp-diff-row.is-add { background: var(--dsw-alias-file-diff-added-bg, #dcfce7); }
.ntr-acp-diff-row.is-del { background: var(--dsw-alias-file-diff-deleted-bg, #fee2e2); }
.ntr-acp-diff-row.is-ctx { color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-diff-sign { width: 1ch; flex: none; opacity: 0.7; }
.ntr-acp-diff-text { overflow-x: auto; }
.ntr-acp-diff-note { padding: 4px 10px 6px; font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-more { font: inherit; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); padding: 3px 10px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: inherit; cursor: pointer; }
.ntr-acp-more:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-acp-more:disabled { opacity: 0.5; cursor: default; }
.ntr-acp-more.is-primary { border-color: transparent; background: var(--dsw-alias-button-primary-fill, #2563eb); color: var(--dsw-alias-label-primary-foreground, #fff); }
.ntr-acp-tool > .ntr-acp-more, .ntr-acp-empty-actions .ntr-acp-more { margin: 6px 10px; }
.ntr-acp-plan { border: 1px solid var(--dsw-alias-border-l2, #e5e7eb); border-radius: 10px; padding: 8px 10px; background: var(--dsw-alias-bg-layer-1, #fff); }
.ntr-acp-plan-head { font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); letter-spacing: 0.04em; text-transform: uppercase; color: var(--dsw-alias-label-secondary, #6b7280); margin-bottom: 4px; }
.ntr-acp-plan-row { display: flex; align-items: baseline; gap: 8px; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); padding: 1px 0; }
.ntr-acp-plan-row.is-completed { color: var(--dsw-alias-label-secondary, #6b7280); text-decoration: line-through; }
.ntr-acp-plan-row.is-in_progress { font-weight: 600; }
.ntr-acp-plan-glyph { width: 1ch; flex: none; }
.ntr-acp-plan-prio { margin-left: auto; font-size: 10px; text-transform: uppercase; color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-notice { padding: 6px 10px; border-radius: 8px; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); }
.ntr-acp-notice.is-error { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #b91c1c) 12%, transparent); color: var(--dsw-alias-state-error-primary, #b91c1c); }
.ntr-acp-notice.is-info { background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-empty { margin: auto; max-width: 460px; text-align: center; display: flex; flex-direction: column; gap: 10px; padding: 24px; }
.ntr-acp-empty-title { font-size: var(--dsh-content-font-size, 14px); line-height: calc(24px + var(--dsh-content-font-delta, 0px)); font-weight: 600; }
.ntr-acp-empty-body { margin: 0; color: var(--dsw-alias-label-secondary, #6b7280); font-size: var(--dsh-content-font-size, 14px); line-height: calc(24px + var(--dsh-content-font-delta, 0px)); }
.ntr-acp-empty-hint { color: var(--dsw-alias-label-secondary, #6b7280); font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); }
.ntr-acp-seat-diag { font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace); opacity: 0.72; word-break: break-word; }
.ntr-acp-empty-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; }
/* ---- Pending permission asks (conversation.input.dock) ---- */
/* The dock slot is the full conversation column, but the composer card inside
   it is narrower (InputBar: side clearance + card max width). Mirror that
   formula so each ask lines up with the input box instead of spanning the
   column. The list owns a bounded height and scrolls so a burst of asks cannot
   push the composer off screen. */
.ntr-pending-dock {
  box-sizing: border-box;
  width: calc(100% - var(--dsh-composer-side-clearance, 16px) - var(--dsh-composer-side-clearance, 16px));
  max-width: var(--dsh-composer-card-max-width, 920px);
  margin: 0 auto 14px;
  display: flex; flex-direction: column;
  overflow-y: auto;
  font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}
.ntr-permission-dock { gap: 6px; max-height: min(38vh, 320px); }
.ntr-permission-dock.is-question { max-height: min(48vh, 460px); }
.ntr-permission-card { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); border-left: 3px solid var(--dsw-alias-state-warn-primary, #d97706); border-radius: 10px; background: var(--dsw-alias-bg-layer-1, #fff); }
.ntr-permission-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.ntr-permission-tool { flex: none; font-weight: 600; }
.ntr-permission-reason { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-permission-deadline { flex: none; font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); color: var(--dsw-alias-label-secondary, #6b7280); font-variant-numeric: tabular-nums; }
.ntr-permission-deadline.is-expired { color: var(--dsw-alias-state-warn-label, #b45309); font-weight: 600; }
.ntr-permission-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.ntr-permission-option, .ntr-permission-cancel { font: inherit; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); padding: 4px 10px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: inherit; cursor: pointer; white-space: normal; text-align: left; }
.ntr-permission-option:hover:not(:disabled), .ntr-permission-cancel:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-permission-option:disabled, .ntr-permission-cancel:disabled { opacity: 0.5; cursor: default; }
.ntr-permission-option:focus-visible, .ntr-permission-cancel:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 2px; }
.ntr-permission-cancel { margin-left: auto; color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-permission-card.is-question { border-left-color: var(--dsw-alias-state-business-primary, #2563eb); }
.ntr-permission-actions.is-question { flex-direction: column; align-items: stretch; }
.ntr-permission-actions.is-question .ntr-permission-cancel { margin-left: 0; }
.ntr-permission-expiry { font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-permission-warnings { width: 100%; display: flex; flex-direction: column; gap: 3px; }
.ntr-permission-warning { padding: 4px 8px; border-radius: 6px; background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d97706) 10%, transparent); color: var(--dsw-alias-state-warn-label, #b45309); font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); word-break: break-word; }
.ntr-permission-warning-option { font-weight: 600; }
.ntr-permission-error { padding: 4px 8px; border-radius: 6px; background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #b91c1c) 12%, transparent); color: var(--dsw-alias-state-error-primary, #b91c1c); font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); word-break: break-word; }
/* ---- Structured question form (permission-question-card.tsx) ----
   The choices of a CodeBuddy AskUserQuestion are NOT its approval options, so
   they get their own list: full-width rows, one per label, description under it.
   The dock above already caps the height and scrolls; a card must not scroll on
   its own or the submit button would sit outside the visible area. */
/* The card folds to its head row (ntr-question-collapse in the head): the body
   stays mounted and is only hidden, so paging position and drafts survive. */
.ntr-question-body { display: flex; flex-direction: column; gap: 6px; }
.ntr-question-body[hidden] { display: none; }
.ntr-question-collapse { flex: none; white-space: nowrap; margin-left: auto; font: inherit; font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); padding: 1px 8px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: transparent; color: var(--dsw-alias-label-secondary, #6b7280); cursor: pointer; }
.ntr-question-collapse:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, #0000000d); color: var(--dsw-alias-label-primary, inherit); }
.ntr-question-collapse:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 2px; }
.ntr-question-block { display: flex; flex-direction: column; gap: 4px; }
.ntr-question-index { font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-question-title { font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(22px + var(--dsh-content-font-delta-secondary, 0px)); word-break: break-word; }
.ntr-question-header { margin-right: 6px; padding: 0 6px; border-radius: 5px; background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: var(--dsw-alias-label-secondary, #6b7280); font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); }
.ntr-question-options { display: flex; flex-direction: column; gap: 4px; }
.ntr-question-option { display: flex; flex-direction: column; gap: 2px; font: inherit; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(22px + var(--dsh-content-font-delta-secondary, 0px)); padding: 5px 10px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: inherit; cursor: pointer; white-space: normal; text-align: left; }
.ntr-question-option:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-question-option:disabled { opacity: 0.5; cursor: default; }
.ntr-question-option:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 2px; }
.ntr-question-option.is-picked { border-color: var(--dsw-alias-state-business-primary, #2563eb); background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 12%, transparent); font-weight: 600; }
.ntr-question-option-label { word-break: break-word; }
.ntr-question-option-desc { color: var(--dsw-alias-label-secondary, #6b7280); font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); font-weight: 400; line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); word-break: break-word; }
.ntr-question-submit { font: inherit; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); padding: 4px 12px; border-radius: 7px; border: 1px solid var(--dsw-alias-state-business-primary, #2563eb); background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: var(--dsw-alias-state-business-primary, #2563eb); font-weight: 600; cursor: pointer; white-space: nowrap; text-align: center; }
.ntr-question-submit:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-question-submit:disabled { opacity: 0.5; cursor: default; }
.ntr-question-submit:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 2px; }
/* Footer shares ONE row: paging on the left, Submit + Cancel on the right
   (margin-left: auto keeps the pair right-aligned even without paging).
   Submit uses the same 20px line box + 4px vertical padding as nav/cancel. */
.ntr-permission-actions.is-question-form .ntr-question-submit-group { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-left: auto; }
.ntr-permission-actions.is-question-form .ntr-permission-cancel { margin-left: 0; }
/* Paging: a multi-question ask shows ONE question per page, so the card stays
   the size of one decision and the Submit button never leaves the dock. */
.ntr-question-nav { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.ntr-question-nav-btn { font: inherit; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); padding: 4px 10px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: inherit; cursor: pointer; white-space: nowrap; }
.ntr-question-nav-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-question-nav-btn:disabled { opacity: 0.5; cursor: default; }
.ntr-question-nav-btn:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 2px; }
/* The user's own answer, which CodeBuddy's own clients offer per question. */
.ntr-question-custom { display: flex; flex-direction: column; gap: 3px; }
.ntr-question-custom-label { font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-question-input { box-sizing: border-box; width: 100%; font: inherit; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); padding: 5px 8px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: var(--dsw-alias-bg-layer-1, #fff); color: inherit; }
.ntr-question-input::placeholder { color: var(--dsw-alias-label-tertiary, #9ca3af); }
.ntr-question-input:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 1px; }
/* ---- Elicitation form dock (conversation.input.dock, elicitation-dock.tsx) ---- */
${ELICITATION_STYLE}
/* ---- Released-session banner (conversation.input.dock, released-banner.tsx) ---- */
/* Same composer-width formula as the permission dock above: the slot spans
   the column, the card lines up with the input box. One row of state + one
   action; the error pins under it, beside the button that failed. */
.ntr-released-banner {
  box-sizing: border-box;
  width: calc(100% - var(--dsh-composer-side-clearance, 16px) - var(--dsh-composer-side-clearance, 16px));
  max-width: var(--dsh-composer-card-max-width, 920px);
  margin: 0 auto;
  display: flex; flex-direction: column; gap: 6px;
  padding: 8px 12px;
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db);
  border-left: 3px solid var(--dsw-alias-state-warn-primary, #d97706);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1, #fff);
  font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}
.ntr-released-banner-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ntr-released-banner-text { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
.ntr-released-banner-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.ntr-released-banner-title { font-weight: 600; }
.ntr-released-banner-time { font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); color: var(--dsw-alias-label-tertiary, #9ca3af); font-variant-numeric: tabular-nums; }
.ntr-released-banner-reason { color: var(--dsw-alias-label-secondary, #6b7280); font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); word-break: break-word; }
.ntr-released-banner-body { color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-released-banner .ntr-acp-more { flex: none; white-space: nowrap; }
/* ---- Portable-branch handoff banner (conversation.input.dock, handoff-banner.tsx) ---- */
.ntr-handoff-banner {
  box-sizing: border-box;
  width: calc(100% - var(--dsh-composer-side-clearance, 16px) - var(--dsh-composer-side-clearance, 16px));
  max-width: var(--dsh-composer-card-max-width, 920px);
  margin: 0 auto;
  display: flex; flex-direction: column; gap: 4px;
  padding: 8px 12px;
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db);
  border-left: 3px solid var(--dsw-alias-state-business-primary, #2563eb);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1, #fff);
  font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}
.ntr-handoff-banner-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.ntr-handoff-banner-title { font-weight: 600; }
.ntr-handoff-banner-body { color: var(--dsw-alias-label-secondary, #6b7280); }
/* ---- Rate-limit banner (conversation.input.dock, quota-banner.tsx) ---- */
/* Same composer-width formula as the released banner: the slot spans the
   column, the card lines up with the input box. One row of state and the
   agent's own message; no action, so the row is a single line pair. The
   error pairing is the one this repo already uses everywhere else
   (state-error-tertiary ground / state-error-primary foreground, the same
   tokens the settings log rows use), so the banner follows the theme instead
   of a fixed red. No state-danger-* token exists in the host bundles — only
   state-error-* is referenced there. */
.ntr-quota-banner {
  box-sizing: border-box;
  width: calc(100% - var(--dsh-composer-side-clearance, 16px) - var(--dsh-composer-side-clearance, 16px));
  max-width: var(--dsh-composer-card-max-width, 920px);
  margin: 0 auto;
  display: flex; flex-direction: column; gap: 6px;
  padding: 8px 12px;
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db);
  border-left: 3px solid var(--dsw-alias-state-error-primary, #dc2626);
  border-radius: 10px;
  background: var(--dsw-alias-state-error-tertiary, #fef2f2);
  color: var(--dsw-alias-state-error-primary, #dc2626);
  font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}
.ntr-quota-banner-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ntr-quota-banner-text { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
.ntr-quota-banner-title { font-weight: 600; }
/* The agent's message is a full sentence with a reset time in it, so it wraps
   rather than ellipsizing (an ellipsis here would hide the reset time). */
.ntr-quota-banner-body { word-break: break-word; }
/* The unauthenticated card: the same error pairing as the quota banner (the
   agent refused this conversation), but it carries the shared login panel
   instead of a bare message — the fix is one click from the failure. */
.ntr-auth-banner {
  box-sizing: border-box;
  width: calc(100% - var(--dsh-composer-side-clearance, 16px) - var(--dsh-composer-side-clearance, 16px));
  max-width: var(--dsh-composer-card-max-width, 920px);
  margin: 0 auto;
  display: flex; flex-direction: column; gap: 6px;
  padding: 8px 12px;
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db);
  border-left: 3px solid var(--dsw-alias-state-error-primary, #dc2626);
  border-radius: 10px;
  background: var(--dsw-alias-state-error-tertiary, #fef2f2);
  color: var(--dsw-alias-state-error-primary, #dc2626);
  font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}
.ntr-auth-banner-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ntr-auth-banner-text { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
.ntr-auth-banner-title { font-weight: 600; }
/* The agent's message is a full sentence (often carrying a device code or a
   URL), so it wraps rather than ellipsizing. It stays in the banner: the
   banner says WHY, the panel below says HOW. */
.ntr-auth-banner-body { word-break: break-word; }
/* The login panel is a different surface from the banner it sits in. The
   quiet divider appears only once the method list is open, where the two
   would otherwise read as one paragraph. */
.ntr-auth-banner .dwa-login-strip-card { display: flex; flex-direction: column; gap: 10px; }
.ntr-auth-banner .dwa-login-strip-card.is-divided {
  padding-top: 10px;
  border-top: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 20%, transparent);
}
/* The login worked and the refused message simply did not go out: the card
   is no longer a failure, so it stops wearing the failure colours. */
.ntr-auth-banner.is-authenticated {
  border-color: var(--dsw-alias-border-l2, #d1d5db);
  border-left-color: var(--dsw-alias-state-success-primary, #16a34a);
  background: var(--dsw-alias-state-success-tertiary, #dcfce7);
  color: var(--ntr-success);
}
/* ---- Save gate toast (shell.overlay, save-guard-toast.tsx) ---- */
/* A profile write is held while an ACP turn runs. The host settings page keeps
   its own save promise pending; this toast is the visible reason and the
   explicit force gesture. The stack pins itself to the TOP of the viewport,
   centered, so it does not depend on any settings/composer slot being mounted
   and never covers the composer at the bottom. */
.ntr-save-guard-stack {
  max-height: calc(100vh - 32px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.ntr-save-guard-toast {
  box-sizing: border-box;
  max-width: min(420px, calc(100vw - 40px));
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db);
  border-left: 3px solid var(--dsw-alias-state-warn-primary, #d97706);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1, #fff);
  color: var(--dsw-alias-label-primary, #111827);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  pointer-events: auto;
}
.ntr-save-guard-toast.is-error { border-left-color: var(--dsw-alias-state-error-primary, #b91c1c); }
/* Conversation-corner notices (shell.overlay anchored to scrollport top-right):
   the HMR delay banner and the advisor reviewing card share the corner. */
.ntr-hmr-delay-stack,
.ntr-advisor-corner-stack { max-height: calc(100vh - 32px); overflow-y: auto; overscroll-behavior: contain; }
.ntr-hmr-delay-stack .ntr-save-guard-toast,
.ntr-advisor-corner-stack .ntr-save-guard-toast { max-width: min(340px, calc(100vw - 40px)); box-shadow: 0 4px 16px rgba(0, 0, 0, 0.1); }
/* Fold control for the failure rows beyond the six shown by default. */
.ntr-save-guard-fold {
  align-self: center;
  pointer-events: auto;
  font: inherit;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  padding: 4px 10px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l2, #d1d5db);
  background: var(--dsw-alias-bg-layer-1, #fff);
  color: var(--dsw-alias-label-secondary, #6b7280);
  cursor: pointer;
}
.ntr-save-guard-fold:hover { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-save-guard-title { font-weight: 600; }
.ntr-save-guard-body { color: var(--dsw-alias-label-secondary, #6b7280); word-break: break-word; }
.ntr-save-guard-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
.ntr-save-guard-confirm {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px dashed var(--dsw-alias-border-l2, #d1d5db);
}
.ntr-save-guard-confirm-agents { color: var(--dsw-alias-label-secondary, #6b7280); word-break: break-word; }
.ntr-save-guard-error { color: var(--dsw-alias-state-error-primary, #b91c1c); word-break: break-word; }
/* ---- Advisor mode (advisor-overlay.tsx / advisor-control.tsx, D13/D14) ---- */
.ntr-advisor-toast { border-left-color: var(--dsw-alias-state-business-primary, #2563eb); }
.ntr-advisor-toast.is-error { border-left-color: var(--dsw-alias-state-error-primary, #b91c1c); }
.ntr-advisor-elapsed { font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary, #6b7280); font-weight: 400; }
/* Same measured type scale and box as .ntr-nselect-trigger (the native seat material). */
.ntr-advisor-control { display: inline-flex; align-items: center; gap: 4px; min-height: 28px; padding: 0 8px; border: none; border-radius: var(--dsw-radius-sm, 6px); background: none; color: var(--dsw-alias-label-secondary, #6b7280); font: inherit; font-size: 13px; line-height: 20px; font-weight: 400; cursor: pointer; }
.ntr-advisor-control-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-label-tertiary, #9ca3af); }
.ntr-advisor-control.is-on .ntr-advisor-control-dot { background: var(--dsw-alias-state-success-primary, #16a34a); }
.ntr-advisor-control.is-unconfigured .ntr-advisor-control-dot { background: var(--dsw-alias-state-warn-label, #b45309); }
.ntr-advisor-control.is-on { color: var(--dsw-alias-label-primary, #111827); }
.ntr-advisor-control-state { color: var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary, #9ca3af)); font-size: inherit; line-height: inherit; }
/* ---- NTR message actions (conversation.chat.assistant-actions) ---- */
/* Agent-reported credits on the turn-tail row, matching the host's secondary
   metadata typography (MessageIconActions .timeEnd / .endInfo). */
.ntr-turn-credits { font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(24px + var(--dsh-content-font-delta, 0px)); color: var(--dsw-alias-label-tertiary, #9ca3af); white-space: nowrap; font-variant-numeric: tabular-nums; }
/* In an NTR conversation the host's like / dislike / branch icons are the
   plugin's business (the agent decides its own feedback surface, and the
   host's branch would fork a conversation the agent does not remember). The
   three icons hide under the html[data-ntr-acp] scope marker, by their
   LOCALIZED aria-labels — the only stable handles the host leaves (its button
   classes are CSS-module hashes and there is no data-* hook). Hiding the
   button is the WHOLE job: the host's Tooltip clones its child without a
   wrapper element, so there is no container left behind to plug the row gap
   — and any :has(> button…) rule would match the actions row itself (and the
   list slot's shared display:contents anchor), hiding the entire row. The
   :not([data-ntr-branch]) exemption is the pass our OWN button carries —
   same label, same row. Known fragility: a host copy change or a ninth
   locale un-hides the icons; the entry probes the labels once per page and
   warns in the console. All 8 host locales (zh, en, ja, es, fr, de, ru, pt)
   are copied verbatim from dsh-client-ui-chat and dsh-client-ui-message-feedback
   (0.3.0-rc.1 / rc.2; ru branch renamed in 0.4.0, keeping both), including es lowercase "buena respuesta". */
html[data-ntr-acp] [data-turn-tail] button[aria-label="在新对话中分支"]:not([data-ntr-branch]),
html[data-ntr-acp] [data-turn-tail] button[aria-label="Branch into a new conversation"]:not([data-ntr-branch]),
html[data-ntr-acp] [data-turn-tail] button[aria-label="新しい会話に分岐"]:not([data-ntr-branch]),
html[data-ntr-acp] [data-turn-tail] button[aria-label="Pasar a una nueva conversación"]:not([data-ntr-branch]),
html[data-ntr-acp] [data-turn-tail] button[aria-label="Lancez-vous dans une nouvelle conversation"]:not([data-ntr-branch]),
html[data-ntr-acp] [data-turn-tail] button[aria-label="Verzweigen Sie in ein neues Gespräch"]:not([data-ntr-branch]),
html[data-ntr-acp] [data-turn-tail] button[aria-label="Перейти к новому разговору"]:not([data-ntr-branch]),
html[data-ntr-acp] [data-turn-tail] button[aria-label="Ответвить в новый диалог"]:not([data-ntr-branch]),
html[data-ntr-acp] [data-turn-tail] button[aria-label="Ramifique para uma nova conversa"]:not([data-ntr-branch]),
html[data-ntr-acp] [data-turn-tail] button[aria-label="好的回答"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="有问题的回答"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="取消标记"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Good response"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Bad response"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Remove rating"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="良い回答"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="悪い回答"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="評価を取り消す"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="buena respuesta"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Mala respuesta"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Eliminar calificación"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Bonne réponse"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Mauvaise réponse"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Supprimer la note"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Gute Resonanz"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Schlechte Reaktion"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Bewertung entfernen"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Хороший ответ"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Плохой ответ"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Удалить оценку"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Boa resposta"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Resposta ruim"],
html[data-ntr-acp] [data-turn-tail] button[aria-label="Remover avaliação"] {
  display: none !important;
}
/* The plugin's own branch button, dressed exactly like the host's .action
   class (the values are copied from the host's compiled CSS, token colors
   only). It rides the same actions row, so the host's row gap, font-delta
   sizing and the [data-actions-reveal] hover rules already govern it. */
.ntr-branch-action {
  width: calc(28px + var(--dsh-content-font-delta, 0px));
  height: calc(28px + var(--dsh-content-font-delta, 0px));
  color: var(--dsw-alias-label-tertiary, #9ca3af);
  cursor: pointer;
  background: none;
  border: none;
  border-radius: 28px;
  justify-content: center;
  align-items: center;
  padding: 6px;
  display: inline-flex;
}
.ntr-branch-action svg { width: calc(15px + var(--dsh-content-font-delta, 0px)); height: calc(15px + var(--dsh-content-font-delta, 0px)); }
.ntr-branch-action:hover { background: var(--dsw-alias-interactive-bg-hover, #0000000d); color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-branch-action[data-unavailable] { cursor: default; opacity: 0.4; }
.ntr-branch-action[data-unavailable]:hover { color: var(--dsw-alias-label-tertiary, #9ca3af); background: none; }
.ntr-branch-action:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 2px; }
/* A failed branch click, pinned in the row beside the button (the conversation
   surface of the settings banner the store also writes). One line, truncated;
   the full text is the title tooltip and the banner. */
.ntr-branch-error { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height: calc(28px + var(--dsh-content-font-delta, 0px)); color: var(--dsw-alias-state-error-primary, #b91c1c); }
/* ---- NTR settings dialog (shell.overlay) ---- */
/* Frame-wide surface opened from the agent base's empty-roster menu. The
   overlay layer itself is click-through, so the layer opts back in and blocks
   the app while it is up. */
.ntr-acp-dialog-layer { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; pointer-events: auto; }
.ntr-acp-dialog-mask { position: absolute; inset: 0; background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.4)); }
.ntr-acp-dialog {
  position: relative; display: flex; flex-direction: column; overflow: hidden;
  width: min(920px, calc(100vw - 48px)); height: min(820px, calc(100vh - 48px));
  background: var(--dsw-alias-bg-layer-2, #fff); color: inherit;
  border-radius: 24px; box-shadow: var(--dsw-elevation-prominent, 0 24px 60px rgba(0, 0, 0, 0.25));
}
.ntr-acp-dialog-head { flex: none; display: flex; align-items: center; gap: 8px; padding: 16px 16px 8px 24px; }
.ntr-acp-dialog-title { flex: 1; font-size: 16px; font-weight: 600; }
.ntr-acp-dialog-close { font: inherit; font-size: 14px; line-height: 1; width: 30px; height: 30px; padding: 0; border: none; border-radius: 999px; background: none; color: inherit; cursor: pointer; }
.ntr-acp-dialog-close:hover { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-acp-dialog-body { flex: 1; min-height: 0; overflow: auto; padding: 0 24px 24px; box-sizing: border-box; }
/* The section brings its own page scroll for the settings shell's content
   column; the dialog body owns the horizontal/bottom gutter and scroll here,
   mirroring the host settings shell's .options. */
.ntr-acp-dialog-body > .dwa-root { max-width: none; overflow: visible; }
/* ---- Subagent detail overlay (shell.overlay, subagent-panel.tsx) ---- */
/* Reuses the settings dialog's layer / mask / frame; only the width and the
   body rhythm are its own. Read-only: there is no action row, and the only
   button in the frame is the close button. Long worker streams scroll inside
   the body (the dialog frame never grows past the viewport). */
.ntr-acp-subagent-detail { width: min(760px, calc(100vw - 48px)); height: min(720px, calc(100vh - 48px)); }
.ntr-acp-subagent-detail-summary { flex: none; padding: 4px 24px 12px; border-bottom: 1px solid var(--dsw-alias-border-l2, #e5e7eb); font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(22px + var(--dsh-content-font-delta-secondary, 0px)); }
.ntr-acp-subagent-detail-body { display: flex; flex-direction: column; gap: 14px; padding: 12px 24px 24px; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(22px + var(--dsh-content-font-delta-secondary, 0px)); }
.ntr-acp-subagent-detail-head { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.ntr-acp-subagent-detail-head-line { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }
.ntr-acp-subagent-detail-name { font-size: var(--dsh-content-font-size, 14px); line-height: calc(24px + var(--dsh-content-font-delta, 0px)); font-weight: 600; word-break: break-word; }
.ntr-acp-subagent-detail-meta { display: flex; flex-wrap: wrap; gap: 10px; color: var(--dsw-alias-label-tertiary, #9ca3af); font-variant-numeric: tabular-nums; }
.ntr-acp-subagent-detail-section { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.ntr-acp-subagent-detail-heading { font-weight: 600; color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-subagent-detail-heading-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ntr-acp-subagent-detail-stream { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.ntr-acp-subagent-detail-line { word-break: break-word; }
.ntr-acp-subagent-detail-note { color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-subagent-detail-cut { color: var(--dsw-alias-state-warn-label, #b45309); }
.ntr-acp-subagent-detail-pre { margin: 0; max-height: 320px; overflow: auto; padding: 6px 8px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: var(--dsw-alias-label-primary, #111827); font-family: var(--ds-font-family-code, monospace); font-size: var(--dsh-code-font-size, 11px); line-height: calc(19px + var(--dsh-code-font-delta, 0px)); white-space: pre-wrap; word-break: break-word; }
.ntr-acp-subagent-detail-entry { display: flex; flex-direction: column; gap: 4px; padding-top: 8px; border-top: 1px dashed var(--dsw-alias-border-l2, #d1d5db); }
.ntr-acp-subagent-detail-entry-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }
.ntr-acp-subagent-detail-kind { flex: none; font-size: calc(11px + var(--dsh-code-font-delta, 0px)); padding: 0 6px; border-radius: 4px; background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: var(--dsw-alias-label-secondary, #6b7280); font-family: var(--ds-font-family-code, monospace); line-height: calc(16px + var(--dsh-code-font-delta, 0px)); }
.ntr-acp-subagent-detail-entry-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ntr-acp-subagent-detail-thought { color: var(--dsw-alias-label-secondary, #6b7280); }
/* ---- ACP chat toolview (tool.call.toolview, acp-tool-view.tsx) ---- */
.ntr-tool-root { display: flex; flex-direction: column; position: relative; }
.ntr-tool-visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.ntr-tool-disclosure { display: flex; flex-direction: column; }
.ntr-tool-row { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--dsw-alias-label-secondary); font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(24px + var(--dsh-content-font-delta, 0px)); }
.ntr-tool-row[data-expandable] { cursor: pointer; }
.ntr-tool-leading { flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; }
.ntr-tool-title { flex: none; font-weight: 400; color: var(--dsw-alias-label-primary); }
.ntr-tool-sep { flex: none; width: 2px; height: 2px; border-radius: 1px; margin: 0 8px; background: var(--dsw-alias-label-caption); }
.ntr-tool-summary { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(24px + var(--dsh-content-font-delta, 0px)); }
.ntr-tool-summary.is-error { color: var(--dsw-alias-state-error-primary); }
.ntr-tool-summary.is-stopped { color: var(--dsw-alias-state-warn-label); }
.ntr-tool-file-link { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin: 0; padding: 0; border: none; background: none; font: inherit; text-align: left; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(24px + var(--dsh-content-font-delta, 0px)); color: inherit; text-decoration: underline dotted; text-decoration-color: currentColor; text-decoration-thickness: 1px; text-underline-offset: 3px; cursor: pointer; }
.ntr-tool-body-wrap { display: flex; flex-direction: column; }
.ntr-tool-io-card { display: flex; flex-direction: column; margin: 4px 0 4px 4px; border: 0.5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-lg, 10px); background: var(--dsw-alias-markdown-code-block, var(--dsw-alias-bg-layer-2)); font: var(--dsw-font-markdown-code-block-small, 11px/16px var(--ds-font-family-code, monospace)); }
.ntr-tool-io-section { display: grid; grid-template-columns: max-content 1fr; column-gap: 14px; align-items: baseline; padding: 12px 16px; max-height: 150px; overflow-y: auto; }
.ntr-tool-io-label { position: sticky; top: 0; align-self: start; color: var(--dsw-alias-label-caption); }
.ntr-tool-io-divider { flex: none; height: 0.5px; background: var(--dsw-alias-border-l2); }
.ntr-tool-io-text { min-width: 0; white-space: pre-wrap; word-break: break-word; color: var(--dsw-alias-label-secondary); }
.ntr-tool-io-text.is-command { font-family: var(--ds-font-family-code, monospace); color: var(--dsw-alias-label-primary); }
.ntr-tool-io-text[data-error] { color: var(--dsw-alias-state-error-primary); }
.ntr-tool-diff-body { margin: 4px 0 4px 4px; }
.ntr-tool-diff-list { display: flex; flex-direction: column; gap: 6px; margin: 4px 0 4px 4px; }
.ntr-tool-diff { border: 0.5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-lg, 10px); overflow: hidden; background: var(--dsw-alias-bg-base); }
.ntr-tool-diff-head { display: flex; align-items: center; gap: 8px; padding: 5px 10px; font-family: var(--ds-font-family-code, monospace); font-size: var(--dsh-code-font-size, 11px); line-height: calc(16px + var(--dsh-code-font-delta, 0px)); background: var(--dsw-alias-bg-layer-2); }
.ntr-tool-diff-path { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-primary); }
.ntr-tool-diff-stats .is-add { color: var(--dsw-alias-state-success-primary); }
.ntr-tool-diff-stats .is-del { color: var(--dsw-alias-state-error-primary); }
.ntr-tool-diff-body { max-height: 260px; overflow: auto; font-family: var(--ds-font-family-code, monospace); font-size: var(--dsh-code-font-size, 11px); line-height: calc(16px + var(--dsh-code-font-delta, 0px)); }
.ntr-tool-diff-row { display: flex; gap: 8px; padding: 0 10px; white-space: pre; }
.ntr-tool-diff-row.is-add { background: var(--dsw-alias-file-diff-added-bg); }
.ntr-tool-diff-row.is-del { background: var(--dsw-alias-file-diff-deleted-bg); }
.ntr-tool-diff-row.is-ctx { color: var(--dsw-alias-label-secondary); }
.ntr-tool-diff-sign { width: 1ch; flex: none; opacity: 0.7; }
.ntr-tool-diff-text { overflow-x: auto; }
.ntr-tool-inspect { display: inline-flex; align-self: flex-start; align-items: center; gap: 4px; margin: 4px 0 2px 4px; padding: 2px 8px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 999px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; cursor: pointer; }
.ntr-tool-inspect:hover { background: var(--dsw-alias-interactive-bg-hover-solid); color: var(--dsw-alias-label-primary); }
/* ---- Shared BETA badge (beta-badge.tsx) ---- */
.ntr-beta-badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  padding: 2px 8px;
  border: 0;
  border-radius: 999px;
  background: var(--dsw-alias-state-business-tertiary, #dbeafe);
  color: var(--dsw-alias-state-business-primary, #2563eb);
  font: inherit;
  font-size: 11px;
  line-height: 1.4;
  font-weight: 550;
  white-space: nowrap;
  cursor: help;
}
.ntr-beta-badge:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb));
  outline-offset: 2px;
}
.ntr-plugin-reload { position: fixed; inset: auto 20px 20px auto; z-index: 1002; width: min(420px, calc(100vw - 40px)); max-height: calc(100dvh - 40px); overflow-y: auto; box-sizing: border-box; }
.ntr-plugin-reload-tasks { margin: 8px 0; padding-inline-start: 20px; max-height: 160px; overflow-y: auto; overflow-wrap: anywhere; font-size: 13px; }
.ntr-plugin-reload .ntr-save-guard-actions { flex-wrap: wrap; }
.ntr-plugin-reload .ntr-save-guard-title { font-weight: 500; }
.ntr-plugin-reload .ntr-acp-more.is-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-fill, #2563eb); }
.ntr-plugin-reload button:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb)); outline-offset: 2px; }
${MOBILE_STYLE}${TAG_AFFORDANCE_STYLE}${NATIVE_SELECT_STYLE}${CONTEXT_METER_STYLE}${PLAN_DOCK_STYLE}${ADVISOR_STYLE}${SESSION_RELEASE_MENU_STYLE}
`

let styleMounted = false

/** Mount the shared stylesheet once (same pattern as the settings panel's). */
export function ensureAcpStyle(): void {
  if (styleMounted || typeof document === 'undefined') return
  styleMounted = true
  const node = document.createElement('style')
  node.textContent = STYLE
  document.head.appendChild(node)
}
