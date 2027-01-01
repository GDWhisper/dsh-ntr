/**
 * dsh-ntr browser entry: builds the store over the Connection RPC face and
 * contributes every public seat — the settings section, the ACP conversation
 * view, the agent-native mode control, and the ACP base in the composer's
 * model seat (installed by the ACP-mode gate, which is what keeps it out of
 * every non-ACP conversation).
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SlotComponent } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// The chat package's client types carry the SlotMap augmentation for
// `conversation.chat.assistant-actions` (the branch entry's seat). Type-only:
// erased at build, and the seat is owned by the host's chat module at runtime.
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import { AcpStore, type RpcCall } from './store.ts'
import { turnsFromSnapshot } from './store/turn-credits.ts'
import { AcpSettingsSection } from './panel.tsx'
import { ASSISTANT_PANEL_ID, AssistantNavIcon, AssistantNavTrailing, AssistantPanel } from './assistant-panel.tsx'
import { assistantDisplayName } from '../protocol/assistant.ts'
import { AssistantOverlay } from './assistant-overlay.tsx'
import { ASSISTANT_OPEN_PANEL_EVENT } from './assistant-desktop-notify.ts'
import { AcpComposerMode } from './composer-mode.tsx'
import { AcpContextMeter } from './context-meter.tsx'
import { AcpComposerAgentTag, AcpSessionControls } from './session-controls.tsx'
import { AcpSessionMenu } from './session-menu.tsx'
import { AcpConversationView } from './acp-view.tsx'
import { AcpSettingsDialog } from './settings-dialog.tsx'
import { SaveGuardToast } from './save-guard-toast.tsx'
import { installPluginReloadGuard, PluginReloadPrompt } from './plugin-reload.tsx'
import { AdvisorReviewOverlay } from './advisor-overlay.tsx'
import { AdvisorControl } from './advisor-control.tsx'
import { AdvisorPanel } from './advisor-panel.tsx'
import { SubagentDetailDialog } from './subagent-detail.tsx'
import { PermissionDock } from './permission-dock.tsx'
import { ElicitationDock } from './elicitation-dock.tsx'
import { installAcpPlanDock } from './plan-dock.tsx'
import { ReleasedBanner } from './released-banner.tsx'
import { HandoffBanner } from './handoff-banner.tsx'
import { QuotaBanner } from './quota-banner.tsx'
import { AuthBanner } from './auth-banner.tsx'
import { AcpBranchAction, HOST_BRANCH_LABELS, HOST_LIKE_LABELS, resolveHostFork } from './branch-action.tsx'
import { AcpTurnCredits } from './turn-credits-action.tsx'
import { createActivityPillClaim, DOCK_SLOT } from './activity-pill.tsx'
import { createSubagentCatalogClaim, subagentCatalogDiagIsWorthWarn, SUBAGENT_CATALOG_SLOT } from './subagent-activity.tsx'
import { installSubagentSessionActivity } from './subagent-session-activity.ts'
import {
  createModelSeatClaim,
  createPermissionSeatClaim,
  MODEL_SEAT_KEY,
  PERMISSION_SEAT_KEY,
} from './model-seat.tsx'
import type { ModelSeatClaim, SeatSlots } from './model-seat.tsx'
import { acpModeFromPresetEvent, ACP_PRESET_ID, ACP_SETTINGS_PAGES, openAcpSettingsDialog, rowAgentPreset, stagedIsAcpMode, stagedSessionOf, stagedSessionVerdict } from './acp-ui.tsx'
import type { AcpChatInjected, AcpHostForkFace, AcpSettingsPage, AcpSessionFace, AcpSessionsSnapshot, SessionListSource } from './acp-ui.tsx'
import { createSlashIsolation, slashAcpVerdict } from './slash-isolation.ts'
import type { CommandUiLike, SlashSource } from './slash-isolation.ts'
import { SETTINGS_NAV_LABEL, installSettingsNavIcon } from './settings-nav-icon.ts'
import { installAcpToolView } from './acp-tool-view.tsx'
import { installSessionReleaseMenu } from './session-release.ts'
import { HERO_FRAME_SLOT, HERO_PARTICLES_ID, NtrHeroParticles } from './hero-particles.tsx'

export const name = 'dsh-ntr-client'
export const inject = ['slots', 'connection']

/** Structural view of the browser Connection handle (official type is not merged into Context). */
interface BrowserConnection {
  rpc?: {
    call(channel: string, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<
      | { ok: true; value: unknown }
      | { ok: false; error: { code: string; message: string } }
    >
  }
}

/**
 * Optional services, resolved structurally rather than injected. Declaring
 * `sessions` in `inject` would make this plugin fail to load in a deployment
 * that composes only a subset of the official client modules — and it is read
 * through `ctx.get` at call time, so a late-arriving service still answers.
 */
interface StructuralServices {
  sessions: {
    binding(sessionId: string): { session?: unknown } | undefined
    /** The client runtime's session list store (see `AcpSessionsSnapshot`). */
    list?: SessionListSource
    /**
     * The runtime's own branching primitive (`forkAt`'s engine): forks the DSH
     * session tree at the latest completed turn and resolves the child id.
     * Read structurally and used under try/catch — an absent `fork` is the
     * branch button's `hostUnavailable` state, never a load failure.
     */
    fork?: (options: { sessionId: string; increaseTitle?: boolean; atSeq?: number }) => Promise<unknown>
  }
  /**
   * The shell conversation assembly (`uiConversation`): `binding(id).target('chat')
   * .getSnapshot()` exposes `timeline.turns` used to resolve a turn's cut seq.
   */
  uiConversation: {
    binding?(sessionId: string): {
      target?(target: string): { getSnapshot?(): unknown } | undefined
    } | undefined
  }
  /**
   * The renderer's Session scope adapter (`uiSession.adapter`). Its `current`
   * observable is the host's own selection — the session the composer is
   * actually staged on — while the list can retain more than one row in a
   * multi-view layout. Read structurally and used under try/catch: a host
   * without it falls back to the list's main-view scan.
   */
  uiSession: {
    adapter?: {
      current?: {
        getSnapshot(): { key?: unknown } | undefined
        subscribe?(listener: () => void): () => void
      }
    }
  }
  /**
   * The shell workspace service (`ctx.get("uiWorkspace")`): `openSession`
   * focuses a session in the main view — the branch click's final step.
   */
  uiWorkspace: {
    openSession?(sessionId: string): void
    forkSession?(sessionId: string, onCreated?: (childId: string) => void, options?: { atSeq?: number }): Promise<unknown>
  }
  /** Layout service (`ctx.get("layout")`) used to switch back to the conversation panel (`null`). */
  layout: {
    selectPanel?(panelId: string | null): void
  }
}


/**
 * Resolve the `turn/end` seq (`turn-tail.seq`, falling back to `turn.end.seq`)
 * of the turn whose closing final assistant message has `messageId`. Pure and
 * defensive: missing service, malformed snapshot, or non-negative-safe-integer
 * failure all return `undefined` (the history branch then fails closed).
 */
export function resolveTurnCutSeq(
  uiConversation: unknown,
  sessionId: string,
  messageId?: string,
): number | undefined {
  if (messageId === undefined || messageId === '') return undefined
  try {
    const conv = uiConversation as {
      binding?: (id: string) => { target?: (t: string) => { getSnapshot?: () => unknown } | undefined } | undefined
    } | null | undefined
    if (typeof conv?.binding !== 'function') return undefined
    const snapshot = conv.binding(sessionId)?.target?.('chat')?.getSnapshot?.()
    for (const item of turnsFromSnapshot(snapshot)) {
      if (item === null || typeof item !== 'object') continue
      const turn = item as {
        data?: { get?: (key: string) => unknown }
        end?: { seq?: unknown }
      }
      if (typeof turn.data?.get !== 'function') continue
      const tail = turn.data.get('turn-tail') as {
        seq?: unknown
        closing?: { finalNode?: { messageId?: unknown } | null } | null
      } | undefined
      if (tail === null || typeof tail !== 'object') continue
      if (tail.closing?.finalNode?.messageId !== messageId) continue
      const seq = tail.seq ?? turn.end?.seq
      return typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0 ? seq : undefined
    }
    return undefined
  } catch {
    return undefined
  }
}

const browserPrefersZh = typeof navigator !== 'undefined' && /^zh\b/i.test(navigator.language)

/**
 * The NTR scope marker (`html[data-ntr-acp]`): the ONLY hook the message-action
 * hiding CSS keys on, so the host's like / dislike / branch icons disappear in
 * exactly the conversations this gate has confirmed to run the ACP preset —
 * and reappear the moment the evidence stops answering (every `standDown`
 * clears it; non-ACP sessions never see it). Idempotent per call.
 */
const setScopeMarker = (active: boolean): void => {
  if (typeof document === 'undefined') return
  document.documentElement.toggleAttribute('data-ntr-acp', active)
}

/**
 * One-shot sanity probe for the aria-label hiding: the host's action buttons
 * carry LOCALIZED labels and no data-* hook, so a copy change (or a ninth
 * locale) silently un-hides them while everything else keeps working. Once
 * the marker is on and a turn tail is actually on screen, check that at least
 * one label the rules key on still exists and leave one console line for
 * whoever debugs "the icons came back" — dev-visible, never user UI.
 */
let probedHostLabels = false
const probeHostActionLabels = (): void => {
  if (probedHostLabels || typeof document === 'undefined') return
  // No turn tail rendered yet: the check would answer from nothing, so leave
  // the probe armed for the next activation instead of burning it once.
  if (document.querySelector('[data-turn-tail]') === null) return
  probedHostLabels = true
  const found = document.querySelector([
    ...HOST_BRANCH_LABELS.map(label => `button:not([data-ntr-branch])[aria-label="${label}"]`),
    ...HOST_LIKE_LABELS.map(label => `button[aria-label="${label}"]`),
  ].join(', '))
  if (found === null) {
    console.warn('[dsh-ntr] none of the host message-action labels matched; the like/dislike/branch icons may not be hidden in NTR conversations')
  }
}

/**
 * Structural view of the shell's locale service (`@deepseek-ai/dsh-client-locale`).
 *
 * Read through {@link ctx.get} rather than injected: a composition without the
 * service must still load, and the label pairs carry their own browser-derived
 * fallback for exactly that case.
 */
interface LocaleFace {
  resolveText?(text: Record<string, string>): string
  subscribe?(listener: () => void): () => void
}

/**
 * The production console sink for the `subagent-catalog` claim and its
 * self-drawn panel: one line per verdict change, then only the lines
 * {@link subagentCatalogDiagIsWorthWarn} calls worth a breadcrumb. Exported so
 * the browser tests can push a real panel fail-open reason through the same
 * sink the gate installs.
 */
export function createSubagentCatalogDiagSink(): (line: string) => void {
  let previous = 'idle'
  return (line: string): void => {
    if (line === previous) return
    previous = line
    if (!subagentCatalogDiagIsWorthWarn(line)) return
    console.warn(`[dsh-ntr] ${line}`)
  }
}

/**
 * The production console sink for the Session panel activity registration:
 * one line per distinct verdict, every line worth a breadcrumb (there is no
 * "ordinary" failure here — a host with the service registers, a host without
 * it never runs the body). Exported so the browser tests can push a real
 * verdict through the same sink the entry installs.
 */
export function createSessionActivityDiagSink(): (line: string) => void {
  let previous = 'idle'
  return (line: string): void => {
    if (line === previous) return
    previous = line
    console.warn(`[dsh-ntr] ${line}`)
  }
}

/**
 * How long a host verdict may stand as the gate's ONLY fact source before the
 * gate asks the host again.
 *
 * The gate prefers the staged session row's own preset. On a host whose client
 * rows carry no `agentPreset` the row is silent, and then the
 * `session/chat-list` verdict is all there is — and it used to be asked ONCE
 * per session, for the rest of the page's life. A preset switch that no
 * `agent-preset/selected` frame announced (the `remote` face absent when this
 * effect ran, or a runtime that never forwards the frame) therefore left the
 * gate judging a conversation that had already left ACP mode: both cells stayed
 * claimed, and the permission cell's product is an ABSENCE — an ordinary
 * conversation silently lost its Access mode control with nothing on screen to
 * say why. The host reads the session log every switch is appended to, so
 * re-asking is what lets the truth arrive late; the bound keeps that at one
 * round-trip per window per staged session instead of one per store mutation
 * (the resolve-loop the one-shot ask was bought to prevent).
 */
const ACP_MODE_VERDICT_TTL_MS = 2000

/**
 * Slash-source discovery retry (see the slash-isolation effect): a source
 * registers with no event, so a module that loads after this one is found by
 * polling the roster a bounded number of times. 20 × 500ms covers a slow page
 * load; the timer stops as soon as a source is wrapped.
 */
const SLASH_SYNC_ATTEMPTS = 20
const SLASH_SYNC_DELAY_MS = 500

export function apply(ctx: Context): void {
  const connection = ctx.get('connection') as BrowserConnection | undefined
  const rpc = connection?.rpc
  if (rpc === undefined) {
    throw new Error('dsh-ntr: browser connection.rpc is unavailable')
  }
  const call: RpcCall = (channel, endpoint, payload) => rpc.call(channel, endpoint, payload)

  /**
   * Resolve one optional service without injecting it. A plain `ctx.get` at
   * call time keeps the plugin loadable when the service is absent AND picks it
   * up when it arrives later — which an `inject` dependency cannot do without
   * also making its absence fatal.
   */
  const service = <T,>(name: string): T | undefined => (ctx as unknown as { get(key: string): unknown }).get(name) as T | undefined

  /**
   * Resolve a Chinese/English pair against the shell's active locale. Read per
   * call, so a language switch reaches every render-time `label()` call without
   * rebuilding the store. A host without the locale service keeps the
   * browser-derived choice the pairs shipped with.
   */
  const label = (zhText: string, enText: string): string => {
    const resolved = service<LocaleFace>('locale')?.resolveText?.({ zh: zhText, en: enText })
    return typeof resolved === 'string' && resolved !== '' ? resolved : browserPrefersZh ? zhText : enText
  }

  const store = new AcpStore(call, label, () => service<StructuralServices['uiConversation']>('uiConversation'), () => { window.location.reload() }); store.start()
  // This bundle may be the replacement a confirmed plugin reload installed:
  // reopen the dialog the reload was started from, or its confirmation (which
  // lives in that dialog's footer) has nowhere to show.
  const replacement = store.updateService.takeReloadConfirmation()
  const resume = replacement?.resume
  // The marker is page storage: only a page this bundle knows is reopened.
  if (resume !== undefined && (ACP_SETTINGS_PAGES as readonly string[]).includes(resume.page)) {
    openAcpSettingsDialog(resume.page as AcpSettingsPage, { fromHost: resume.fromHost })
  }
  // The quota cadence outlives components but not the bundle; register teardown
  // before optional guards so a failure there cannot leak the store or stream.
  ctx.effect(() => () => { store.dispose() }, 'dsh-ntr: agy usage cadence')
  installPluginReloadGuard(ctx, store)

  // The sidebar session menu's release row. Self-gated to conversations with a
  // live ACP session, so a host without the shared menu (or a native
  // conversation) simply sees nothing.
  installSessionReleaseMenu(ctx, store)

  // A locale switch changes no data, only which side of each pair renders;
  // republishing the snapshot is what re-runs them. Attached through
  // `internal/service` so a late-arriving locale service is still hooked.
  ctx.effect(() => {
    let stop: (() => void) | undefined
    const attach = (): void => {
      if (stop !== undefined) return
      stop = service<LocaleFace>('locale')?.subscribe?.(() => { store.refreshLocale() })
    }
    attach()
    const stopService = ctx.on('internal/service', attach)
    return () => {
      stopService()
      stop?.()
    }
  }, 'dsh-ntr: locale switch re-render')

  /** This session's command/projection face (`ctx.sessions`); `undefined` before it materializes. */
  const faceFor = (sessionId: string): AcpSessionFace | undefined => {
    try {
      return service<StructuralServices['sessions']>('sessions')?.binding(sessionId)?.session as AcpSessionFace | undefined
    } catch {
      return undefined
    }
  }

  /**
   * The runtime's `sessions.fork`, resolved per call: `undefined` renders the
   * branch button disabled (`hostUnavailable`) instead of hiding it, so a
   * host that gains the primitive later is picked up on the next render.
   */
  const hostFork = (): AcpHostForkFace | undefined => {
    try {
      return resolveHostFork(
        service<StructuralServices['sessions']>('sessions'),
        service<StructuralServices['uiWorkspace']>('uiWorkspace'),
      )
    } catch {
      return undefined
    }
  }

  const resolveForkAtSeq = (sessionId: string, messageId?: string): number | undefined => {
    try {
      return resolveTurnCutSeq(service<StructuralServices['uiConversation']>('uiConversation'), sessionId, messageId)
    } catch {
      return undefined
    }
  }

  /** Focus a session in the workspace (the branch click's last step). */
  const openSession = (sessionId: string): void => {
    try {
      service<StructuralServices['uiWorkspace']>('uiWorkspace')?.openSession?.(sessionId)
    } catch {
      // Opening is presentation; a host without the workspace service leaves
      // the branched session in the sidebar list, reachable by hand.
    }
  }
  const openAssistantSession = (sessionId: string): void => {
    openSession(sessionId)
    try {
      service<StructuralServices['layout']>('layout')?.selectPanel?.(null)
    } catch { /* older host without layout.selectPanel */ }
  }

  /** The injected face every ACP conversation entry receives. */
  const chatFace = (sessionId: unknown): AcpChatInjected & { sessionId: string } => ({
    acp: store,
    sessionId: String(sessionId),
    faceFor,
    hostFork,
    resolveForkAtSeq,
    resolveTurnSeq: resolveForkAtSeq,
    openSession,
  })

  ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'acp-agents',
    order: 120,
    label: () => SETTINGS_NAV_LABEL,
    inject: () => ({ acp: store, openSession: openAssistantSession }),
  }, AcpSettingsSection)), 'dsh-ntr: settings section')
  ctx.effect(() => installSettingsNavIcon(), 'dsh-ntr: settings nav icon')
  // Personal assistant sidebar entry, trailing badge, matching main panel, and
  // optional floating orb overlay. `mainMounted` tracks whether the keyed main
  // panel is currently registered so the orb never calls selectPanel on a
  // missing entry when `sidebarPanelEnabled === false`.
  ctx.effect(() => {
    let mounted = false
    let disposers: Array<() => void> = []
    let navDisposer: (() => void) | undefined
    let mountedNavLabel: string | undefined
    let navFailedForLabel: string | undefined
    const disposeNav = (): void => {
      if (navDisposer === undefined) return
      try { navDisposer() } catch { /* ignore late slot disposal */ }
      navDisposer = undefined
      mountedNavLabel = undefined
    }
    const registerNav = (displayName: string): void => {
      disposeNav()
      try {
        navDisposer = ctx.slots.inject('sidebar.panellist' as never, () => ctx.slots.register({
          name: 'sidebar.panellist' as never,
          id: ASSISTANT_PANEL_ID,
          order: 20,
          label: () => assistantDisplayName(store.getSnapshot().assistant?.settings, label),
          inject: () => ({ acp: store }),
        } as never, AssistantNavIcon as unknown as SlotComponent<any>))
        mountedNavLabel = displayName
        navFailedForLabel = undefined
      } catch {
        // Record the failure for this label so streaming store updates don't
        // spin retrying a missing optional host slot.
        navFailedForLabel = displayName
      }
    }
    const unmount = (): void => {
      disposeNav()
      navFailedForLabel = undefined
      for (const dispose of disposers) {
        try { dispose() } catch { /* ignore late slot disposal */ }
      }
      disposers = []
      mounted = false
    }
    const mount = (displayName: string): void => {
      if (mounted) {
        if (mountedNavLabel !== displayName && navFailedForLabel !== displayName) registerNav(displayName)
        return
      }
      let mainDisposer: (() => void) | undefined
      try {
        mainDisposer = ctx.slots.inject('main' as never, () => ctx.slots.register({
          name: 'main' as never,
          key: ASSISTANT_PANEL_ID,
          inject: () => ({ acp: store, onOpenSession: openAssistantSession }),
        } as never, AssistantPanel as unknown as SlotComponent<any>))
      } catch {
        // Without the matching `main` entry, registering the sidebar button
        // would throw `layout.selectPanel: main panel is not registered`.
        return
      }
      mounted = true
      disposers.push(mainDisposer)
      registerNav(displayName)
      try {
        disposers.push(ctx.slots.inject('sidebar.panellist.trailing' as never, () => ctx.slots.register({
          name: 'sidebar.panellist.trailing' as never,
          id: ASSISTANT_PANEL_ID,
          inject: () => ({ acp: store }),
        } as never, AssistantNavTrailing as unknown as SlotComponent<any>)))
      } catch { /* host missing optional sidebar slot */ }
    }
    const expandAssistantPanel = (): void => {
      const trySelect = (): void => {
        try { service<StructuralServices['layout']>('layout')?.selectPanel?.(ASSISTANT_PANEL_ID) } catch { /* ignore missing panel */ }
      }
      if (!mounted) {
        void store.assistant.updateSettings({ sidebarPanelEnabled: true }).then(ok => {
          if (!ok) return
          sync()
          if (mounted) trySelect()
        })
        return
      }
      trySelect()
    }
    const openPanelFromNotification = (): void => {
      try { window.focus() } catch { /* focus may be blocked outside a user gesture */ }
      expandAssistantPanel()
    }
    if (typeof window !== 'undefined') window.addEventListener(ASSISTANT_OPEN_PANEL_EVENT, openPanelFromNotification)
    const sync = (): void => {
      const snap = store.getSnapshot()
      const enabled = snap.assistantSupported !== false && (snap.assistant?.settings.sidebarPanelEnabled ?? true)
      if (enabled) mount(assistantDisplayName(snap.assistant?.settings, label))
      else unmount()
    }
    sync()
    const unsub = store.subscribe(sync)
    let overlayDisposer: (() => void) | undefined
    try {
      overlayDisposer = ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'acp-assistant-overlay',
        order: 48,
        inject: () => ({
          acp: store,
          onOpenSession: openAssistantSession,
          onExpandPanel: expandAssistantPanel,
        }),
      }, AssistantOverlay as unknown as SlotComponent<any>))
    } catch { /* host missing shell.overlay */ }
    return () => {
      if (typeof window !== 'undefined') window.removeEventListener(ASSISTANT_OPEN_PANEL_EVENT, openPanelFromNotification)
      unsub()
      try { overlayDisposer?.() } catch { /* ignore */ }
      unmount()
    }
  }, 'dsh-ntr: personal assistant surface')
  ctx.effect(() => installAcpToolView(ctx, store), 'dsh-ntr: ACP tool view')
  // Empty-hero agent-icon particle backdrop. Registered unconditionally at
  // order -1 (wrapping PixelWhale via display:contents) so the React tree
  // depth never shifts across mode transitions; the component mounts no canvas
  // outside confirmed NTR hero state.
  ctx.effect(() => ctx.slots.inject(HERO_FRAME_SLOT, () => ctx.slots.register({
    name: HERO_FRAME_SLOT,
    id: HERO_PARTICLES_ID,
    order: -1,
    inject: () => ({ acp: store }),
  }, NtrHeroParticles as unknown as SlotComponent<any>)), 'dsh-ntr: hero agent particles')

  // The same NTR settings, opened from the composer when the agent roster is
  // empty (the agent base's picker action). It rides the frame's overlay layer
  // because the composer seat and the dialog live in unrelated slot trees; the
  // host settings shell has no programmatic open seam, so the dialog mounts the
  // same section the shell mounts (see settings-dialog.tsx). Renders nothing
  // while closed.
  ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'acp-settings-dialog',
    order: 30,
    inject: () => ({ acp: store, openSession: openAssistantSession }),
  }, AcpSettingsDialog as unknown as SlotComponent<any>)), 'dsh-ntr: NTR settings dialog')

  // A profile write held by the save gate is visible wherever the user is:
  // the host settings page keeps its own save request pending, and this global
  // overlay states why and offers the explicit force gesture. It renders null
  // when no write is pending, so ordinary saves never see it.
  ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'acp-save-guard-toast',
    order: 40,
    inject: () => ({ acp: store }),
  }, SaveGuardToast as unknown as SlotComponent<any>)), 'dsh-ntr: save guard toast')

  ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'acp-plugin-reload',
    order: 42,
    inject: () => ({ acp: store }),
  }, PluginReloadPrompt as unknown as SlotComponent<any>)), 'dsh-ntr: post-update page reload')

  // Advisor mode's transient overlay: the reviewing indicator and the
  // full-chain-failure notice (D13 / D18). Renders null when idle.
  ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'acp-advisor-overlay',
    order: 45,
    inject: () => ({ acp: store }),
  }, AdvisorReviewOverlay as unknown as SlotComponent<any>)), 'dsh-ntr: advisor overlay')

  // Advisor mode's composer switch (D14): the one in-conversation entry for
  // both native and NTR conversations. The host answers eligibility per session
  // (root sessions); clicking opens the advisor card. The component hides
  // itself otherwise.
  ctx.effect(() => ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left',
    id: 'acp-advisor-control',
    order: 20,
    inject: (sessionId: unknown) => chatFace(sessionId),
  }, AdvisorControl as unknown as SlotComponent<any>)), 'dsh-ntr: advisor composer control')

  ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions',
    id: 'acp-advisor-panel',
    order: 25,
    inject: (sessionId: unknown) => chatFace(sessionId),
  }, AdvisorPanel as unknown as SlotComponent<any>)), 'dsh-ntr: advisor header panel')

  // The subagent panel's read-only detail. The rows live in the header's
  // `subagent-catalog` cell and this dialog on the frame overlay, so its open
  // target is the module-level store in acp-ui.tsx. It renders null while no
  // row is chosen; the dialog itself offers no action beyond closing.
  ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'acp-subagent-detail',
    order: 50,
    inject: () => ({ acp: store }),
  }, SubagentDetailDialog as unknown as SlotComponent<any>)), 'dsh-ntr: subagent detail overlay')

  // DSH 0.3.0's Session panel: the plugin's own worker records as a live
  // activity beside the host's grey `external` rows. A host without the
  // service (0.2.2) never runs the body and keeps the header claim as its
  // only entry, so this is installed for every conversation rather than from
  // the ACP-mode gate: a session with no records reports no items, and the
  // panel draws no section for an empty activity.
  installSubagentSessionActivity(ctx, store, createSessionActivityDiagSink())

  // The agent's OWN mode switch does NOT get a seat of its own: it takes the
  // host composer's permission seat through the same ACP-mode claim that owns
  // the model seat (see `createPermissionSeatClaim` below). That is the slot
  // the native permission selector occupies, and the mode control's visual
  // contract is exactly that selector; the adapter between the two is
  // `composer-mode.tsx`. Registering it unconditionally in
  // `conversation.input.left` as well would put two controls for one setting
  // on screen.

  // The agent's OWN context occupancy in the composer's bottom info row
  // (`conversation.composer.dock` — the dock below the input card where the
  // host renders its native ContextMeter) is installed by the ACP-mode gate
  // below, with the same lifetime as the NTR view tab and the seats. It is
  // NOT registered unconditionally: in an ordinary conversation this row must
  // hold the host's native meter and nothing of ours (see `holdAuxEntries`).

  // Its picker rides the composer's overlay seat — the platform's home for
  // menus, so the popup floats above the card instead of being clipped by it.
  ctx.effect(() => ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
    name: 'conversation.input.overlay',
    id: 'acp-menu',
    order: 10,
    inject: (sessionId: unknown) => chatFace(sessionId),
  }, AcpSessionMenu as unknown as SlotComponent<any>)), 'dsh-ntr: composer ACP picker')

  // The agent tag riding the composer card's top edge. The agent base steps
  // aside after the conversation's first ACP turn, which also LOCKS the
  // conversation to its agent (`agentBaseHidden` in session-controls.tsx); this
  // tag is the read-only nameplate that keeps naming it. It shares the overlay
  // seat with the picker itself; both are positioned floating entries inside
  // the card, while the tag is pinned to the card's top edge
  // (`.ntr-acp-tag`). Registered for every conversation, gated inside the
  // component.
  ctx.effect(() => ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
    name: 'conversation.input.overlay',
    id: 'acp-agent-tag',
    order: 5,
    inject: (sessionId: unknown) => chatFace(sessionId),
  }, AcpComposerAgentTag as unknown as SlotComponent<any>)), 'dsh-ntr: composer agent tag')

  // Pending permission, elicitation & plan entries for the staged conversation (`conversation.input.dock`).
  installAcpPlanDock(ctx, chatFace)
  ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'acp-permissions',
    order: 10,
    inject: (sessionId: unknown) => chatFace(sessionId),
  }, PermissionDock as unknown as SlotComponent<any>)), 'dsh-ntr: conversation permission dock')
  ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'acp-elicitations',
    order: 11,
    inject: (sessionId: unknown) => chatFace(sessionId),
  }, ElicitationDock as unknown as SlotComponent<any>)), 'dsh-ntr: conversation elicitation dock')

  // Released-session banner (`conversation.input.dock`).
  ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'acp-released-banner',
    order: 20,
    inject: (sessionId: unknown) => chatFace(sessionId),
  }, ReleasedBanner as unknown as SlotComponent<any>)), 'dsh-ntr: released-session banner')

  // Portable-branch history handoff banner (`conversation.input.dock`).
  ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'ntr-handoff-banner',
    order: 29,
    inject: (sessionId: unknown) => chatFace(sessionId),
  }, HandoffBanner as unknown as SlotComponent<any>)), 'dsh-ntr: handoff banner')

  // The rate-limit banner in the same dock seat: an agent that refuses a prompt
  // for quota reasons answers with a RESOLVE and puts the reason in the response
  // `_meta`, so the turn ends cleanly with no error surface at all — the message
  // looks accepted and then ignored. One row names the cause and repeats the
  // agent's own text (the reset time in it is the fact the user needs). Gated
  // inside the component on the live SessionView's `quotaRefusal`, which only a
  // conversation the agent actually refused carries; no action button, because
  // the model picker is already in the composer.
  ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'acp-quota-banner',
    order: 30,
    inject: (sessionId: unknown) => chatFace(sessionId),
  }, QuotaBanner as unknown as SlotComponent<any>)), 'dsh-ntr: rate-limit banner')

  // The unauthenticated card in the same dock seat: an agent that refuses a
  // prompt for auth reasons (the `-32000` rejection, or an auth detail on a
  // refusal) leaves the turn dead with nothing actionable. One row names the
  // cause in the agent's own words and embeds the shared login panel — the
  // settings row's panel, with the terminal command / copy / window-run
  // gestures. Gated inside the component on the live SessionView's
  // `authRefusal`, which only a conversation the agent actually refused
  // carries; no auto-resend (the failed message stays put).
  ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'acp-auth-banner',
    order: 31,
    inject: (sessionId: unknown) => chatFace(sessionId),
  }, AuthBanner as unknown as SlotComponent<any>)), 'dsh-ntr: auth banner')

  // The NTR branch entry riding the host's own assistant-actions row
  // (`conversation.chat.assistant-actions` — list, session scope; the
  // positional inject argument is the chat session id, like every other
  // session slot). Registered for EVERY conversation; the component gates
  // itself on the confirmed ACP verdict (non-ACP renders nothing), and the
  // `data-ntr-branch` attribute it stamps is the CSS pass that keeps the
  // hiding rules from swallowing the plugin's own button (same aria-label as
  // the host's). Order 20 puts it after the (hidden) feedback entry's 10 —
  // visually the spot the host's own branch button occupied.
  ctx.effect(() => ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions',
    id: 'ntr-branch',
    order: 20,
    inject: (sessionId: unknown) => chatFace(sessionId),
  }, AcpBranchAction as unknown as SlotComponent<any>)), 'dsh-ntr: message branch action')

  // Agent-reported credit consumption on the same turn-tail row, after the
  // branch icon (order 25) and before the host's usage/clock metadata.
  ctx.effect(() => ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions',
    id: 'ntr-turn-credits',
    order: 25,
    inject: (sessionId: unknown) => chatFace(sessionId),
  }, AcpTurnCredits as unknown as SlotComponent<any>)), 'dsh-ntr: turn credits action')

  /**
   * The client runtime's session list store, read structurally. Used to find
   * the session the composer is staged on and whether it runs the ACP preset —
   * which is what every ACP conversation entry keys off.
   */
  const sessionsList = (): SessionListSource | undefined => {
    const list = service<StructuralServices['sessions']>('sessions')?.list
    if (list === undefined || typeof list.getSnapshot !== 'function' || typeof list.subscribe !== 'function') return undefined
    return list
  }

  /**
   * The renderer's current Session scope observable, when this host exposes it.
   * This is the source the host's own main-view picker prefers; the list's
   * retained rows are only the fallback for hosts without the adapter.
   */
  const currentScopeSource = (): NonNullable<StructuralServices['uiSession']['adapter']>['current'] => {
    try {
      const current = service<StructuralServices['uiSession']>('uiSession')?.adapter?.current
      return current !== undefined && typeof current.getSnapshot === 'function' ? current : undefined
    } catch {
      return undefined
    }
  }

  /** The session the composer is actually staged on, if the runtime can say. */
  const currentScopeSessionId = (): string | undefined => {
    try {
      const key = currentScopeSource()?.getSnapshot?.()?.key
      return typeof key === 'string' && key !== '' ? key : undefined
    } catch {
      return undefined
    }
  }

  /** The host-side verdict for the seat gate, when we hold one (`AcpStore.acpMode`). */
  const acpModeVerdict = (sessionId: string): boolean | undefined => store.getSnapshot().acpMode[sessionId]

  ctx.effect(() => {
    let stopWatch: (() => void) | undefined
    /** Subscription to the renderer's current Session binding (see `currentScopeSource`). */
    let stopCurrent: (() => void) | undefined
    /**
     * The claim on the host's model seat, held while the staged conversation
     * runs the ACP preset. That cell is where the host's own base sits (the
     * trailing group, right before the submit button), so the claim installs
     * the ACP base there rather than blanking it — one cell, one occupant, and
     * the position the user expects. Ownership of the cell is NOT settled by
     * the rank a registration declares — the client runner rewrites non-chain
     * priorities with its own page-global counter, so the last registrant
     * wins — which is why the claim verifies the cell's winner and retakes it
     * when a rival (a shipped occupant, or a third-party seat plugin later in
     * the load order) is holding it. See model-seat.tsx.
     */
    let claim: ModelSeatClaim | undefined
    /**
     * Claim on the host's native permission seat (`conversation.input.permission`),
     * held while the staged conversation runs in ACP mode to blank out the
     * Access mode dropdown — the DSH read-only / workspace-write /
     * danger-full-access knob, which describes policies this runtime applies to
     * ITS OWN tools and therefore says nothing about a separate agent process.
     *
     * Unlike the model seat, the right answer here is an empty cell rather than
     * an ACP replacement: the ACP agent's own permission surface is what it
     * sends over `session/request_permission`, and there is nothing of ours to
     * put in this slot. So the occupant is a component that renders `null`.
     *
     * That makes the lifecycle discipline load-bearing in a way the model seat
     * does not rely on: the evidence for taking the cell (the staged preset) is
     * derived from a store that can go silent, while the entry itself is
     * indistinguishable from a permanent one to anyone looking at the screen.
     * A claim that outlives its reason has silently removed a control from
     * ordinary conversations, so {@link standDown} runs on every path that is
     * not a confirmed ACP verdict — including the ones where no verdict is
     * available yet.
     */
    let permissionClaim: ModelSeatClaim | undefined
    /**
     * Claim on the dock's `activity` cell (`conversation.composer.dock`, id
     * `activity`), held for the same ACP-mode spell as the two seats. The
     * occupant renders the HOST's ActivityPill with the plugin's burst speed
     * patched into its `sessionStats`; it is a list cell, so the claim is
     * identified by id rather than by the slot's heads[0]. If the host shape is
     * not one this bundle knows, no claim is created and the native pill stays.
     */
    let activityClaim: ModelSeatClaim | undefined
    let activityDiag = 'idle'
    const noteActivityDiag = (line: string): void => {
      if (line === activityDiag) return
      activityDiag = line
      // Success and the ordinary older-host "no activity entry" are silent; a
      // shape mismatch or a lost registration must leave a breadcrumb. The ACP
      // view has no line for this surface, and a missing speed fix is otherwise
      // invisible.
      if (!/failed|missing|taken|gave up|still held/.test(line)) return
      console.warn(`[dsh-ntr] ${line}`)
    }
    /**
     * Claim on the header's `subagent-catalog` cell
     * (`conversation.session.header.actions`, id `subagent-catalog`), held for
     * the same ACP-mode spell. The occupant hands ACP conversations to the
     * plugin's self-drawn trigger + list (fed by the host's catalog projection
     * and the plugin's own six-state records) and renders the HOST's component
     * with its original props everywhere else. No host entry / inject / locale
     * -> no claim and the native trigger stays.
     */
    let subagentCatalogClaim: ModelSeatClaim | undefined
    const noteSubagentCatalogDiag = createSubagentCatalogDiagSink()
    /**
     * ACP-only auxiliary entries: the NTR view tab and the composer's context
     * ring. Unlike the two seats these are `list` slots with no visibility
     * predicate of their own, so "self-hide in the component" cannot remove a
     * tab from the header or free the native bottom row. They are installed by
     * this gate for exactly the same lifetime as the claims and disposed on
     * every stand-down — a standard conversation then has no NTR tab at all,
     * and the host's native context meter sits alone in its dock row.
     */
    let viewEntry: (() => void) | undefined
    let meterEntry: (() => void) | undefined
    const releaseAuxEntries = (): void => {
      try { viewEntry?.() } catch {}
      viewEntry = undefined
      try { meterEntry?.() } catch {}
      meterEntry = undefined
    }
    const holdAuxEntries = (): void => {
      // A refused registration leaves the native surface in place (fail-open);
      // the next evaluation retries when the slot is declared.
      if (viewEntry === undefined) {
        try {
          viewEntry = ctx.slots.inject('conversation.view', () => ctx.slots.register({
            name: 'conversation.view',
            id: 'acp',
            order: 20,
            label: () => label('NTR', 'NTR'),
            inject: (sessionId: unknown) => chatFace(sessionId),
          }, AcpConversationView as unknown as SlotComponent<any>))
        } catch {
          viewEntry = undefined
        }
      }
      if (meterEntry === undefined) {
        try {
          meterEntry = ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
            name: 'conversation.composer.dock',
            id: 'acp-context-meter',
            order: 10,
            inject: (sessionId: unknown) => chatFace(sessionId),
          }, AcpContextMeter as unknown as SlotComponent<any>))
        } catch {
          meterEntry = undefined
        }
      }
    }
    /**
     * Last diagnostic line from {@link syncAcpMode}. Every way this gate can
     * end with the native seat still on screen used to be silent — an inner
     * `catch { return [] }` and an outer `catch { … }` between them swallowed
     * both the registration failure and the inject failure, leaving "the ACP
     * conversation still shows the native model picker" with nothing to read
     * it from. This string is the gate's own account of what it last decided,
     * verified or not, and why; the ACP view renders it.
     */
    let seatDiag = 'idle'
    let permissionSeatDiag = 'idle'
    /** The session this gate last judged; its ask ledger entry dies with the gate. */
    let judgedSessionId: string | undefined
    /**
     * Hand every ACP-only surface back: both composer cells, the NTR view tab
     * and the context ring.
     *
     * Every path that is not "this staged conversation is CONFIRMED to run the
     * ACP preset" ends here — including the paths that carry no verdict at all
     * (no session list, nothing staged, an old-runtime addressed subagent
     * route). rc.2 subagent-origin rows are real child conversations and
     * follow their own preset like any other row. Standing
     * down is the only safe default, because keeping a blanking entry installed
     * while the evidence has gone silent hides a control the user needs: the
     * cells sit in every conversation's composer bar, so an entry that outlives
     * its reason is indistinguishable from a permanent one. The next evaluation
     * re-installs if ACP mode is confirmed again, so this is not a decision
     * about the conversation — only about whose chrome is on screen while we
     * cannot answer.
     */
    const standDown = (reason: string): void => {
      seatDiag = reason
      // The permission line names the release explicitly: "staged X is not in
      // ACP mode" and "staged X is ACP mode" are the two states a reader has
      // to tell apart, and the seat this claim holds renders nothing — so
      // without the word, "released" and "re-installed on the next evidence"
      // read identically in the one place either is observable.
      permissionSeatDiag = `${reason} (released)`
      disarmVerdictReask()
      setScopeMarker(false)
      releaseAuxEntries()
      if (claim !== undefined) { claim.release(); claim = undefined }
      if (permissionClaim !== undefined) { permissionClaim.release(); permissionClaim = undefined }
      if (activityClaim !== undefined) { activityClaim.release(); activityClaim = undefined }
      if (subagentCatalogClaim !== undefined) { subagentCatalogClaim.release(); subagentCatalogClaim = undefined }
    }
    /**
     * Re-ask timer for the staged session, armed while the row is silent and a
     * verdict is held (see {@link ACP_MODE_VERDICT_TTL_MS}). A re-ask needs a
     * trigger of its own: on the host shape this covers nothing else moves —
     * the row never speaks, the frame path may be dead, and a page with no
     * store traffic would otherwise never re-run the gate, which is exactly
     * how a stale verdict became permanent. One timer at a time, because the
     * gate judges exactly one staged session; cleared whenever the row speaks,
     * whenever the gate stands down, and on teardown.
     */
    let verdictReask: ReturnType<typeof setTimeout> | undefined
    const armVerdictReask = (): void => {
      if (verdictReask !== undefined) return
      verdictReask = setTimeout(() => {
        verdictReask = undefined
        runGate()
      }, ACP_MODE_VERDICT_TTL_MS)
    }
    const disarmVerdictReask = (): void => {
      if (verdictReask === undefined) return
      clearTimeout(verdictReask)
      verdictReask = undefined
    }
    const syncAcpMode = (): void => {
      const list = sessionsList()
      const snapshot = list?.getSnapshot() as AcpSessionsSnapshot | undefined
      if (list === undefined) {
        standDown('no session list service')
        return
      }
      // Prefer the renderer's own current selection; the list's retained rows
      // are the fallback for hosts without the scope adapter. A multi-view
      // layout can leave several rows retained, and judging the first one (or
      // the one the previous switch left behind) would hold the ACP chrome
      // while an ordinary conversation is on screen — the reported drift.
      const current = currentScopeSessionId()
      const staged = stagedSessionOf(snapshot, current)
      if (staged === undefined) {
        standDown('no staged session (nothing retains the main view)')
        return
      }
      if (staged.subagent) {
        standDown(`staged ${staged.sessionId} is an old-runtime addressed subagent route`)
        return
      }
      // The gate prefers the runtime's own session row; on hosts whose rows
      // carry no `agentPreset` the row is silent and only our host-side report
      // can answer. Ask while the row is silent AND we hold no verdict — the
      // store subscriber below re-runs this gate when the answer lands
      // (`loadChatSessions` dedups racing asks in flight too). An ask that came
      // back without an answer is reported unsettled and retracted here, so the
      // next tick asks again rather than parking the session forever.
      //
      // A verdict that IS held is re-asked once it ages past
      // {@link ACP_MODE_VERDICT_TTL_MS}: while the row is silent it is this
      // gate's only fact source, and the host's log read is the one place a
      // switch the runtime never framed can still be learned from.
      const verdictHeld = acpModeVerdict(staged.sessionId) !== undefined || store.hasAcpModeVerdict(staged.sessionId)
      judgedSessionId = staged.sessionId
      if (rowAgentPreset(staged.row) === undefined
        && store.claimAcpAsk(staged.sessionId, ACP_MODE_VERDICT_TTL_MS)) {
        // `settleVerdict` on the TTL re-ask only: the answer of a read the gate
        // itself commissioned may settle a verdict a frame had settled (see
        // `acpVerdicts`), which is what lets a switch the runtime never framed
        // still reach this gate. A composer reader's answer keeps deferring to
        // the frame, because the host's log read can lag a switch by one.
        void store.loadChatSessions(staged.sessionId, verdictHeld ? { settleVerdict: true } : undefined)
      } else if (!verdictHeld) {
        // The previous ask for this session came back without a verdict (or is
        // still in flight). Withdraw the one-shot mark so the round-trip can be
        // repeated: without this, one silent failure pins the native seat in
        // place for the rest of the page's life with nothing to show why.
        store.releaseAcpAsk(staged.sessionId)
      }
      // An ACP conversation's models belong to the external agent, so the
      // host's native model seat must not be on screen here — it would list
      // providers this conversation cannot use, and clicking one writes the
      // process-wide default model. The seat is also exactly where the host's
      // own base sat (the trailing group, before the submit button), which is
      // where the ACP base belongs — so instead of blanking the cell we install
      // the ACP base in it. See model-seat.tsx for why occupying it is not
      // enough on its own.
      //
      // The Access mode selector beside it (`conversation.input.permission`)
      // has no ACP counterpart to be replaced with: it selects the file-write
      // policy THIS runtime applies to its own tools, which a separate agent
      // process never consults, so in ACP mode the honest thing to render is
      // nothing. Both cells follow the same evidence — the staged
      // conversation's preset — through one {@link standDown}, so neither can
      // stay claimed after the evidence for it stops answering.
      if (!stagedIsAcpMode(snapshot, acpModeVerdict, current)) {
        // The row's own verdict is authoritative even when it says no: fold it
        // into the store so every per-conversation surface (the branch
        // button's ACP gate included) stops rendering without waiting for a
        // host read. A silent row folds nothing — that case is the ask path's.
        if (rowAgentPreset(staged.row) !== undefined) store.noteAcpMode(staged.sessionId, false)
        standDown(`staged ${staged.sessionId} is not in ACP mode`)
        return
      }
      // The row speaks, so the host verdict is not this gate's only fact
      // source and no re-ask timer is needed. The same fold in the affirmative
      // direction: the runtime row IS the preset truth, and the branch
      // button's gate reads the folded map, not the snapshot.
      if (rowAgentPreset(staged.row) !== undefined) {
        store.noteAcpMode(staged.sessionId, rowAgentPreset(staged.row) === ACP_PRESET_ID)
        disarmVerdictReask()
      }
      // Stays re-runnable on purpose: the seat is not declared before the
      // composer bar mounts, a registration can be refused, and the cell can be
      // taken from us later. The claim reports each of those through the
      // diagnostic line instead of pretending the base is installed — the
      // next evaluation (store mutation, list notification, preset frame, or a
      // change to the cell itself) simply tries again.
      seatDiag = `staged ${staged.sessionId} is ACP mode`
      setScopeMarker(true)
      probeHostActionLabels()
      claim ??= createModelSeatClaim({
        slots: ctx.slots as unknown as SeatSlots,
        occupant: () => AcpSessionControls,
        // The occupant's own face — REQUIRED by the claim, and the reason is a
        // silent failure this gate could never see: `conversation.input.model`
        // is session-scoped, so without it the entry renders with the standard
        // kit alone (`acp === undefined`), the slot's error boundary abdicates
        // our entry from the cell, and the native seat comes back while the
        // diagnostic still says "held by the ACP base". See model-seat.tsx.
        inject: (sessionId: unknown) => chatFace(sessionId),
        onDiag: (line) => { seatDiag = `staged ${staged.sessionId} · ${line}` },
      })
      claim.sync()

      permissionSeatDiag = `staged ${staged.sessionId} is ACP mode`
      permissionClaim ??= createPermissionSeatClaim({
        slots: ctx.slots as unknown as SeatSlots,
        // The permission seat now renders the agent's own mode switch instead
        // of the host Access mode. Same visual contract as the native
        // permission selector; the data and the write path are the plugin's.
        occupant: () => AcpComposerMode,
        // Session-scoped seat: without the injected face the entry receives
        // only the standard kit and the slot's error boundary abdicates it
        // (same failure mode as the model seat above).
        inject: (sessionId: unknown) => chatFace(sessionId),
        onDiag: (line) => { permissionSeatDiag = `staged ${staged.sessionId} · ${line}` },
      })
      permissionClaim.sync()
      // The dock's activity pill is a list CELL, not a whole slot: this claim
      // shadows the shipped `activity` entry by id and renders it back with the
      // plugin's burst speed. No host entry / inject / locale -> undefined and
      // the native pill is untouched; the next evaluation retries.
      activityClaim ??= createActivityPillClaim({
        slots: ctx.slots as unknown as SeatSlots,
        inject: (sessionId: unknown) => chatFace(sessionId),
        onDiag: noteActivityDiag,
      })
      activityClaim?.sync()
      // The header's subagent catalog trigger is the same kind of cell: same
      // id, lower priority. In an ACP conversation the occupant swaps in the
      // plugin's self-drawn trigger + read-only list (host projection joined
      // with the plugin's six-state records); an ordinary conversation, or a
      // host shape the panel cannot serve, renders the host component with its
      // original props. Missing host entry / inject / locale -> no claim, the
      // native trigger stays; a later evaluation retries.
      subagentCatalogClaim ??= createSubagentCatalogClaim({
        slots: ctx.slots as unknown as SeatSlots,
        inject: (sessionId: unknown) => chatFace(sessionId),
        onDiag: noteSubagentCatalogDiag,
      })
      subagentCatalogClaim?.sync()
      // The tab and the occupancy ring have the same lifetime as the claims:
      // they exist only while this staged conversation is an ACP one, and a
      // stand-down disposes them (a standard conversation must not see an NTR
      // tab, and the host's native bottom row must stand alone there).
      holdAuxEntries()
      // Confirmed ACP on a silent row: the verdict is all the evidence there
      // is, so it gets a re-ask deadline (see {@link ACP_MODE_VERDICT_TTL_MS}).
      if (rowAgentPreset(staged.row) === undefined) armVerdictReask()
    }
    // A committed preset switch rewrites the session the gate judged. The
    // runtime's frame carries the new preset, so fold it straight into the
    // verdict map — see the handler for why re-reading the log there would be a
    // step behind. Structural `remote` (not injected): an older runtime without
    // it simply never gets this refresh path, and the one-shot ask still applies.
    //
    // Resolved through {@link attach} rather than once when this effect ran: a
    // page that loads this bundle before the gateway publishes `remote` used to
    // lose the frame path for the rest of its life, and on a host whose rows
    // are silent the frame is the only live fact source there is. The
    // subscription is made once (the guard), and `internal/service` re-runs the
    // attach whenever a service appears — the same late-arrival path the
    // session list already uses.
    let stopPreset: (() => void) | undefined
    const attachPresetFrames = (): void => {
      if (stopPreset !== undefined) return
      const remote = (ctx as unknown as { get(key: string): unknown }).get('remote') as
        | { $on?(event: string, listener: (...args: unknown[]) => void): () => void }
        | undefined
      if (typeof remote?.$on !== 'function') return
      stopPreset = remote.$on('agent-preset/selected', (...args: unknown[]) => {
        // `[sessionId, agentPreset]`: the frame carries the committed preset, so
        // fold IT rather than re-asking the host. The runtime broadcasts this
        // the moment the switch commits, while the appended session-log row is
        // not yet visible to a fresh `session/chat-list` cold read — reading
        // there folds the PREVIOUS preset, which kept the surface one switch
        // behind until a page reload (the reported "switching into or out of ACP
        // mode only moves the model seat after a refresh" symptom). The host read
        // stays the cold path for a session this tab has no frame for.
        const sessionId = args[0]
        if (typeof sessionId !== 'string') return
        // A frame supersedes both a held verdict and a pending one-shot ask.
        store.releaseAcpAsk(sessionId)
        if (args.length >= 2) {
          // The late answer to an ask that predates the frame must not win: it
          // describes the log from before the switch.
          store.abandonChatSessionRead(sessionId)
          store.noteAcpMode(sessionId, acpModeFromPresetEvent(args[1]))
        } else {
          // A frame carrying no preset can only be honoured by a fresh host
          // read — the behaviour the fold replaced.
          store.invalidateAcpMode(sessionId)
        }
        runGate()
      })
    }
    const attach = (): void => {
      const list = sessionsList()
      if (list !== undefined && stopWatch === undefined) stopWatch = list.subscribe(runGate)
      // The selection can move without the list changing (a tab or sidebar
      // click), and `uiSession.current` is the host's own answer to "which
      // conversation is on screen". Re-run the gate on that transition so the
      // ACP chrome leaves before the newly staged ordinary conversation paints.
      const current = currentScopeSource()
      if (current?.subscribe !== undefined && stopCurrent === undefined) {
        try {
          stopCurrent = current.subscribe(runGate)
        } catch {
          stopCurrent = undefined
        }
      }
      attachPresetFrames()
      runGate()
    }
    /**
     * Wrap {@link syncAcpMode} so every evaluation also publishes its verdict
     * to the store. The gate runs on every store mutation, list notification,
     * preset frame and change to the model-seat cell itself, so the published
     * line is always the latest verdict — which is the whole point: the visible
     * symptom ("the native seat is still there") looks identical whether the
     * seat was never declared, refused us, or was taken by a rival, and only
     * this line tells them apart.
     *
     * NOT RE-ENTRANT, and deliberately so. The host's slot registry emits
     * `slots/changed` SYNCHRONOUSLY from inside `slots.register` and from
     * inside an entry's disposer (`SlotCore.markDirty` → the registry's
     * `onMutate` bridge → `ctx.emit`), and the store re-runs this gate from
     * inside its own `mutate`. So an evaluation that installs or releases an
     * entry re-enters itself from within its own call stack — and a nested
     * evaluation reads the SAME evidence (neither the session snapshot nor the
     * store has changed), so it can only repeat the decision. Worse, a nested
     * install sees `installed.length === 0` because the outer install has not
     * pushed its disposer yet, registers a second entry, and that entry's own
     * `slots/changed` re-enters again: an unbounded registration pile whose
     * store-subscriber feedback never settles. A nested run is therefore
     * dropped — the evaluation already in flight judged this evidence and is
     * about to publish its verdict, and the next trigger tries again.
     */
    let gateRunning = false
    const runGate = (): void => {
      if (gateRunning) return
      gateRunning = true
      try {
        syncAcpMode()
        store.noteStagedSession(stagedSessionVerdict(sessionsList()?.getSnapshot(), acpModeVerdict, currentScopeSessionId()))
        store.noteSeatDiag(seatDiag)
        store.notePermissionSeatDiag(permissionSeatDiag)
      } finally { gateRunning = false }
    }
    attach()
    // The store mutates when `session/chat-list` answers, so the fallback
    // verdict arriving is what re-runs this gate — the list subscription alone
    // cannot see it (the runtime rows are silent on these hosts).
    const stopStore = store.subscribe(runGate)
    // The cell can be taken by someone else at any moment (the runner ranks the
    // most recent registration lowest, so a seat plugin loading or re-mounting
    // after us wins). `slots/changed` carries the key, and the claim's `sync`
    // retakes the cell only when it is actually holding something that is not
    // ours — so this is evidence-driven, not a poll.
    const stopCell = ctx.on('slots/changed', (...args: unknown[]) => {
      if (args[0] !== MODEL_SEAT_KEY
        && args[0] !== PERMISSION_SEAT_KEY
        && args[0] !== DOCK_SLOT
        && args[0] !== SUBAGENT_CATALOG_SLOT) return
      runGate()
    })
    // Late services: the runtime's session list normally exists before this
    // module applies, but a build that loads us first must not end up without
    // the gate for the rest of the page's life.
    const stopService = ctx.on('internal/service', attach)
    return () => {
      stopService()
      stopStore()
      stopCell()
      stopPreset?.()
      stopWatch?.()
      stopCurrent?.()
      if (judgedSessionId !== undefined) store.releaseAcpAsk(judgedSessionId)
      disarmVerdictReask()
      // The scope marker dies with the gate: a reload (HMR) must not leave the
      // hiding CSS pointed at conversations nothing confirms anymore.
      setScopeMarker(false)
      releaseAuxEntries()
      if (claim !== undefined) { claim.release(); claim = undefined }
      if (permissionClaim !== undefined) { permissionClaim.release(); permissionClaim = undefined }
      if (activityClaim !== undefined) { activityClaim.release(); activityClaim = undefined }
      if (subagentCatalogClaim !== undefined) { subagentCatalogClaim.release(); subagentCatalogClaim = undefined }
      store.noteStagedSession(undefined)
      store.noteSeatDiag('gate disposed'); store.notePermissionSeatDiag('gate disposed')
    }
  }, 'dsh-ntr: ACP mode tracking')

  /**
   * Slash isolation (`src/client/slash-isolation.ts`): in an ACP conversation
   * the composer's `/` menu, Enter and Space adjudication belong to the AGENT.
   * The host's slash sources describe commands THIS runtime would execute, and
   * a name they recognize never reaches the prompt sink — so `/model` in an NTR
   * conversation would run DSH's model picker instead of reaching the agent.
   *
   * The host pipeline offers no per-session seam (adjudication polls sources in
   * registration order; duplicates throw; no availability hook), so the live
   * sources are wrapped in memory. The verdict is the same two-source read the
   * seat gate uses: the staged row's own preset, else the host's answer.
   *
   * Re-runs on `internal/service` (a late `inputTriggers`) and on store traffic
   * (a source registering after us), and is idempotent. Everything is restored
   * on teardown so a plugin reload never leaves the previous instance's
   * callbacks behind.
   */
  ctx.effect(() => {
    let warned = ''
    const isolation = createSlashIsolation({
      sources: () => {
        const triggers = service<{ live?: { sources?: unknown } }>('inputTriggers')
        // A host WITHOUT the trigger service has no slash menu, so there is
        // nothing to isolate and nothing to report. A service whose shape is
        // not what this module knows is different: that returns undefined and
        // is reported (the seam degraded open, which needs a line).
        if (triggers === undefined) return []
        const sources = triggers.live?.sources
        return Array.isArray(sources) ? sources as SlashSource[] : undefined
      },
      verdict: (sessionId) => slashAcpVerdict(
        sessionsList()?.getSnapshot(),
        sessionId,
        id => store.getSnapshot().acpMode[id],
        currentScopeSessionId(),
      ),
      ensureVerdict: async (sessionId) => {
        const held = (): boolean | undefined => slashAcpVerdict(
          sessionsList()?.getSnapshot(),
          sessionId,
          id => store.getSnapshot().acpMode[id],
          currentScopeSessionId(),
        )
        const known = held()
        if (known !== undefined) return known
        await store.loadChatSessions(sessionId)
        return held()
      },
      // The LIVE session's declaration wins; a conversation that has not sent
      // its first message yet falls back to the agent-level cache learned from
      // earlier sessions (`agent/catalog` → `commands`). That fallback is what
      // makes `/` list the agent's commands immediately, like the native menu,
      // instead of waiting for a session that only the first message creates.
      commands: async (sessionId) => {
        const live = store.chatSessionCommands(sessionId)
        if (live !== undefined) return live
        const agentId = store.chatAgentFor(sessionId)
        if (agentId === undefined) return undefined
        const cached = store.agentCommands(agentId)
        if (cached !== undefined) return cached
        // `agent/catalog` is pure memory on the host — no probe is spawned by
        // this read (constraint 8); an agent with no cached list simply stays
        // absent, and the menu shows nothing until its first session declares.
        await store.loadAgentCatalog(agentId)
        return store.agentCommands(agentId)
      },
      // The skill source's rows: whatever is in force (fresh read of the
      // CURRENT binding), else one fetch — the TTL and the agent resolution
      // live in the store, and an agent switch invalidates by composite-key
      // mismatch, so the next open re-asks on its own. No refresh machinery.
      skills: async (sessionId) => {
        const held = store.skillRowsFor(sessionId)
        if (held !== undefined) return held
        await store.loadAgentSkills(sessionId)
        return store.skillRowsFor(sessionId)
      },
      skillInsertion: (sessionId, token) => store.skillInsertionFor(sessionId, token),
      refresh: (sessionId) => { void store.loadChatSessions(sessionId) },
      commandUi: () => service<CommandUiLike>('commandUi'),
      sectionLabels: () => ({ add: label('添加', 'Add'), commands: label('指令', 'Commands') }),
      onDiag: (line) => {
        store.noteSlashDiag(line)
        // Console once per distinct line: the NTR view shows the same string,
        // but a shape change is exactly the kind of thing a bug report needs a
        // timestamped console record of.
        if (warned === line) return
        warned = line
        if (line !== 'idle') console.warn(`[dsh-ntr] slash isolation: ${line}`)
      },
    })
    /**
     * Sources register with no event of their own: `inputTriggers` announces
     * the SERVICE, not the roster. A client module that loads after this one
     * therefore adds the `command` source in silence. The retry below is the
     * bounded answer to that gap — stop as soon as something is wrapped, and
     * give up after {@link SLASH_SYNC_ATTEMPTS} so a host with no slash
     * pipeline does not keep a timer alive.
     */
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let attempts = 0
    const sync = (): void => {
      if (isolation.sync()) {
        if (retryTimer !== undefined) {
          clearTimeout(retryTimer)
          retryTimer = undefined
        }
        return
      }
      // The service's arrival is announced (`internal/service`), so there is
      // nothing to poll for until it exists; the gap this retry closes is a
      // roster that is still empty while the service is already there.
      if (service('inputTriggers') === undefined) return
      if (retryTimer !== undefined || attempts >= SLASH_SYNC_ATTEMPTS) return
      attempts += 1
      retryTimer = setTimeout(() => {
        retryTimer = undefined
        sync()
      }, SLASH_SYNC_DELAY_MS)
    }
    sync()
    const stopService = ctx.on('internal/service', sync)
    // Store traffic is guaranteed after mount; sync is cheap and idempotent
    // once everything is wrapped.
    const stopStore = store.subscribe(sync)
    return () => {
      if (retryTimer !== undefined) clearTimeout(retryTimer)
      stopStore()
      stopService()
      isolation.dispose()
      store.noteSlashDiag('idle')
    }
  }, 'dsh-ntr: slash isolation')

  // The ACP view tab: the agent's real stream (tool cards, plans, unified
  // diffs). Session-scope list entry; the view ring renders it one tab at a
  // time. Meanwhile the agent's prose and thinking ride the NATIVE chat plane
  // through the LLM adapter — see docs/acp-convergence.md §2.1.
  //
  // It is installed by the ACP-mode gate above (`holdAuxEntries`) and NOT at
  // plugin load: the host projects every registered `conversation.view` entry
  // into EVERY session's tab strip, so an unconditional registration showed
  // the NTR tab on ordinary conversations too. The gate's lifetime is the
  // only per-session seam the host offers.
}
