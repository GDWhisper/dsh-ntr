/**
 * Shared browser-side kit for the ACP *conversation* surfaces: the composer
 * base (agent / model / thought level), its picker and the ACP view tab.
 *
 * Everything here is deliberately structural. The ACP plugin's client half may
 * not import the host runtime or any client package at runtime — the seats it
 * takes (`conversation.input.model`, `conversation.input.overlay`,
 * `conversation.view`) are declared by `dsh-client-ui-conversation`, and the
 * services it reads (`sessions`) are resolved by the entry in `index.tsx` and
 * handed over as plain functions. That is what keeps this bundle loadable in a
 * deployment that composes only a subset of the official client modules: an
 * absent service yields `undefined` and the surface hides itself instead of
 * breaking the plugin.
 *
 * NO MODEL DIRECTORY. This bundle used to read and write the host's per-session
 * model directory (`ctx.modelDirectories`) so an ACP agent could be expressed as
 * a route. That axis is retired: ACP is not a DSH provider, the route write
 * polluted the deployment default, and the GUI's catalog gate then refused the
 * plugin's own route with `session/model-unavailable`. The agent identity now
 * lives in this plugin's own state (`session/chat-list`), reached by its own
 * RPC — see docs/acp-convergence.md §2.2.
 *
 * THE ONE DUPLICATED CODEC: `splitAcpModelId` mirrors the host's
 * `splitAdapterModelId` (src/impl.ts). It cannot be imported from there — the
 * browser half must not pull host-plane modules into the bundle — and the
 * shared contract file is types-only by rule. Keep the two in step: they are
 * the only place that knows how `agentId` and `agentId@choice` are spelled.
 */

import type { CSSProperties, ReactNode } from 'react'
import { MOBILE_STYLE } from './acp-mobile-style.ts'
import { CONTEXT_METER_STYLE } from './context-meter-style.ts'
import { TAG_AFFORDANCE_STYLE } from './agent-tag-affordance.ts'
import { ELICITATION_STYLE } from './elicitation-style.ts'
import { PLAN_DOCK_STYLE } from './plan-dock-style.ts'
import { ADVISOR_STYLE } from './advisor-style.ts'
import { NATIVE_SELECT_STYLE } from './native-select-style.ts'
import { useSyncExternalStore } from 'react'
import type { AcpStore, UiState } from './store.ts'

// ---- Host-facing structural types ----

/** One adapter-provided reasoning effort (DSH `ModelReasoningEffort`). */
export interface AcpReasoningEffort {
  id: string
  name: string
  description?: string
}

/**
 * One model inside a provider group of the agent's OWN catalog (from
 * `agent/catalog`). Deliberately NOT DSH's model catalog: an ACP agent's models
 * are the agent's business, and DSH's directory has no per-session seam to
 * filter them with anyway (see the module header).
 */
export interface AcpModelEntry {
  id: string
  name: string
  description?: string
  reasoning?: { efforts: readonly AcpReasoningEffort[]; defaultEffort?: string }
}

/** One provider group inside an agent's own model catalog. */
export interface AcpModelGroup {
  id: string
  name: string
  models: readonly AcpModelEntry[]
}

/** The session's command + projection face (`SessionFace`), narrowed to what the cluster reads. */
export interface AcpSessionFace {
  command(line: string): Promise<
    { ok: true; value: { matched: boolean } } | { ok: false; error: { code: string; message: string } }
  >
  projections: {
    faceOf(key: string): {
      getSnapshot(): unknown
      subscribe(listener: () => void): () => void
    }
  }
}

/** What `index.tsx` hands every ACP conversation entry. */
export interface AcpChatInjected {
  acp: AcpStore
  /** Resolve the session's command/projection face; `undefined` before the session materializes. */
  faceFor(sessionId: string): AcpSessionFace | undefined
  /**
   * The runtime's `sessions.fork` face (the host's own branching primitive,
   * resolved structurally per call); `undefined` when the host half lacks it —
   * the branch button then renders disabled (`hostUnavailable`), never hidden.
   */
  hostFork?: () => AcpHostForkFace | undefined
  /** The workspace's `openSession` face (the branch click's final step). */
  openSession?: (sessionId: string) => void
}

/** The slice of the client runtime's session service the branch button needs. */
export interface AcpHostForkFace {
  /**
   * Fork the DSH session tree at the latest completed turn. Resolves the CHILD
   * session id; the host owns the cut-point snapping, history copy, `(1)`
   * title and workspace attribution — the plugin rewrites none of it.
   */
  fork(options: { sessionId: string; increaseTitle?: boolean }): Promise<unknown>
}

// ---- The session standard kit (framework-provided, declared structurally) ----

/**
 * The slice of the client runtime's `ConversationSnapshot` our composer entries
 * read: `running` triggers chat-list re-reads, while `pendingSubmissions` and
 * `blank` let the composer start the first-turn agent hand-off the moment the
 * user submits a message (before the host finishes spawning the ACP session).
 */
export interface AcpSessionSnapshot {
  running: boolean
  pendingSubmissions?: readonly unknown[]
  blank?: boolean
}

/**
 * `SessionStandardProps.useSession`: the selector hook the renderer binds per
 * session binding (see `standardKit` in `dsh-client-ui-renderer` —
 * `standard['sessionId'] = info.sessionId` and every `hooks` source becomes a
 * `use<Name>` selector hook).
 *
 * Declared structurally, like every other host-facing type here, because the
 * client runtime that merges `SessionStandardProps` is not part of a plugin's
 * dependency closure: `PropsRuntime<K>` resolves to `object` in a plugin's own
 * build, so the type cannot name these members even though the runtime hands
 * them over. THE MEMBERS ARE `sessionId` + `useSession` — owners pass neither,
 * and there is no `session` prop on any of these seats (reading one was a
 * shipped crash: `Cannot read properties of undefined (reading 'sessionId')`).
 */
export interface AcpSessionHook {
  <S>(selector: (snapshot: AcpSessionSnapshot) => S): S
}

// ---- The shared adapter-model codec (see the module header) ----

/** Split `agentId` / `agentId@choice`; mirrors the host's `splitAdapterModelId`. */
export function splitAcpModelId(model: string): { agentId: string; choice?: string } {
  const at = model.indexOf('@')
  if (at <= 0) return { agentId: model }
  return { agentId: model.slice(0, at), choice: model.slice(at + 1) }
}

/**
 * Build `agentId` / `agentId@choice`; mirrors the host's `buildAdapterModelId`.
 *
 * The inverse of {@link splitAcpModelId}, and a hand copy for the same reason:
 * the browser half cannot import the host plane. Needed where the browser has a
 * bare choice value (the agent's own current model, as `agent/catalog` reports
 * it) and must compare it against adapter model ids.
 */
export function buildAcpModelId(agentId: string, choice?: string): string {
  return choice === undefined || choice === '' ? agentId : `${agentId}@${choice}`
}

/**
 * Whether a form value looks like an absolute path on some platform the plugin
 * runs on: POSIX (`/…`), a Windows drive path (`C:\…`, `C:/…`), or a UNC path
 * (`\\host\share…`, `//host/share…`). Mirrors the host's `isAbsolutePath`
 * (src/impl.ts) — the browser must pre-reject exactly what `validateAgentDef`
 * would reject, or a save the form enables dies on the host
 * (tests/acp-view.spec.ts asserts equivalence on a shared sample set).
 *
 * The extended-length `\\?\…` / `//?/…` family is rejected here too: the host's
 * workspace guard cannot interpret it, so a config written that way could never
 * resolve a cwd.
 */
export function isAbsolutePathLike(p: string): boolean {
  if (p.startsWith('\\\\?\\') || p.startsWith('//?/')) return false
  return p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\')
}

// ---- The connection form's command line (hand copy of src/impl.ts) ----

/**
 * Hand copies of the host's `tokenizeCommandLine` / `splitCommandLine` /
 * `quoteCommandToken` (src/impl.ts). The 命令 field is ONE command line — the
 * whole thing a user would paste into a terminal — and the panel has to parse
 * it exactly the way `validateAgentDef` will, or the "程序 / 参数" preview under
 * the field would lie about what the host is about to run. Same discipline as
 * `splitAcpModelId`: browser half cannot import the host plane, so
 * tests/acp-view.spec.ts asserts equivalence on a shared sample set.
 */
export function tokenizeCommandLine(raw: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quoted = false
  let touched = false
  let quote: '"' | "'" | undefined
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index] as string
    if (quote !== undefined) {
      if (char === '\\' && quote === '"' && raw[index + 1] === '"') {
        current += '"'
        index += 1
        continue
      }
      if (char === quote) {
        quote = undefined
        continue
      }
      current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      touched = true
      continue
    }
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') {
      if (touched || current !== '') tokens.push(current)
      current = ''
      touched = false
      continue
    }
    current += char
    touched = true
  }
  if (touched || current !== '') tokens.push(current)
  return tokens
}

/** First token = program, rest = arguments. Mirrors the host's `splitCommandLine`. */
export function splitCommandLine(raw: string): { command: string; args: string[] } {
  const tokens = tokenizeCommandLine(raw)
  return { command: tokens[0] ?? '', args: tokens.slice(1) }
}

/** Quote one token for a command line — only when it needs it. */
export function quoteCommandToken(token: string): string {
  if (token !== '' && !/[\s"']/.test(token)) return token
  return `"${token.replaceAll('"', '\\"')}"`
}

/** Join a parsed command back into the single editable field (round-trips through `splitCommandLine`). */
export function formatCommandLine(command: string, args: readonly string[] = []): string {
  return [command, ...args].map(quoteCommandToken).join(' ')
}

// ---- React bindings ----

/** Subscribe to the ACP store (the panel and every chat surface share this). */
export function useUi(acp: AcpStore): UiState {
  return useSyncExternalStore(cb => acp.subscribe(cb), () => acp.getSnapshot())
}


// ---- The ACP-mode model seat (shadowing the native one) ----

/**
 * The ACP agent preset's id. THREE places must agree on it (no type system
 * spans them): the declaration's `config.id` in `presets/acp/acp.patch.yml`
 * (this bundle's own patch, carried by package.json `dsh.bundle.patch` — no
 * install step), the host half's `ACP_PRESET_ID` (`src/bridge.ts`), and this
 * constant (the browser cannot read the host plane). `acp` is the value the
 * session list reports for an ACP-mode session and the same string the host's
 * own `sessionAgentPreset` resolver reads back from the session log.
 */
export const ACP_PRESET_ID = 'acp'

/**
 * The bits of the client session list this plugin reads.
 *
 * Structural on purpose: the client runtime package is not a dependency of
 * this bundle, so the list is resolved as a plain observable at call time and
 * an unexpected shape simply reads as "no ACP session" — which leaves every ACP
 * surface hidden rather than broken.
 *
 * TWO SHAPES ship in the wild. DSH 0.1.7-rc.2's session controller
 * (`dsh-api-session-controller`) builds `{ ids, byId, phase,
 * projectionsBySession }` with NO `current` field at all — the staged session
 * is the row whose `retainedBy.mainView` count is positive (the same rule
 * `dsh-client-ui-session` uses to pick its main view), and the session's
 * preset rides `projectionValues.agentPreset` (folded from the
 * `agent-preset/selected` log event; the value is the preset's `id`).
 * Older runtimes carried a literal `current` plus a top-level `agentPreset`
 * on the row and a `currentAddress` marker for addressed subagent routes.
 */
export interface AcpSessionsSnapshot {
  /** Old runtimes only: the currently selected session id. */
  current?: string
  /** Old runtimes only: set when the current route is an addressed subagent session. */
  currentAddress?: unknown
  /** List rows by session id (both runtime shapes). */
  byId?: Record<string, AcpSessionsRow | undefined>
  /**
   * rc.2 shape: row ids in display order. A TIE-BREAK hint, never the
   * candidate set: `byId` is a superset of `ids` (the session controller adds
   * catalog-only and retained-scope rows to `byId` without giving them an
   * `ids` entry), so walking `ids` alone can miss the row the main view
   * actually retains. See {@link stagedSessionOf}.
   */
  ids?: readonly string[]
  phase?: string
}

/** One session-list row, narrowed to what the gate reads (both shapes). */
export interface AcpSessionsRow {
  id?: string
  /** Old runtimes: the preset at the top level. */
  agentPreset?: string
  /** rc.2: session projections, `agentPreset` among them. */
  projectionValues?: { agentPreset?: string } | undefined
  /** rc.2: per-surface retain counts; `mainView > 0` marks the staged session. */
  retainedBy?: { mainView?: number } | undefined
  /**
   * rc.2: `"subagent"` marks a subagent child session row. Such a row is still
   * a real conversation (for example a local NTR child opened from the
   * subagent catalog), so its own preset decides whether the NTR chrome owns
   * it — never the origin alone.
   */
  origin?: string
}

/**
 * The preset the row records, under either runtime spelling. `undefined` means
 * the row is silent (projections not loaded yet, or a runtime without presets)
 * — never "definitely not ACP".
 */
export function rowAgentPreset(row: AcpSessionsRow | undefined): string | undefined {
  return row?.agentPreset ?? row?.projectionValues?.agentPreset
}

/** The session the composer is staged on, derived per runtime shape. */
export interface AcpStagedSession {
  sessionId: string
  row?: AcpSessionsRow
  /** Old-runtime addressed subagent route: it is not a conversation this plugin may drive. */
  subagent: boolean
}

/**
 * Which session the composer is currently staged on.
 *
 * The renderer's own current scope binding is the first answer when the caller
 * passes it (`currentSessionId`, read from `uiSession.adapter.current` in the
 * browser entry): that is the exact session the host has selected, while the
 * list can retain more than one row in a multi-view layout. Falling back to
 * the list is still required — a host without that scope adapter, and the old
 * snapshot shape below, have no better source.
 *
 * Old runtimes answer from `snapshot.current` (with `currentAddress` as the
 * addressed-subagent marker). rc.2 has no `current`: the staged session is the
 * row the main view retains (`retainedBy.mainView > 0`) — the exact rule
 * `dsh-client-ui-session` applies, walked in the list's own `ids` order.
 * rc.2's `origin === "subagent"` marks a subagent child session row, NOT an
 * undriveable address: a local NTR child opened from the subagent catalog is a
 * real conversation with its own composer, so the same preset/verdict rules
 * apply to it as to any root row. `undefined` when nothing is staged yet (the
 * list has not loaded, or no row holds the main view): callers must stand down
 * rather than guess.
 *
 * A current id the list has no row for is ALSO `undefined`: without the row
 * there is no preset evidence to judge, so callers must stand down rather than
 * guess. The next list notification retries.
 */
export function stagedSessionOf(
  snapshot: AcpSessionsSnapshot | undefined,
  currentSessionId?: string,
): AcpStagedSession | undefined {
  if (snapshot === undefined) return undefined
  if (snapshot.current !== undefined) {
    return {
      sessionId: snapshot.current,
      row: snapshot.byId?.[snapshot.current],
      subagent: snapshot.currentAddress !== undefined,
    }
  }
  const byId = snapshot.byId ?? {}
  if (currentSessionId !== undefined) {
    const row = byId[currentSessionId]
    if (row === undefined) return undefined
    return { sessionId: currentSessionId, row, subagent: false }
  }
  // Candidate set is `byId`, NOT `ids`. In rc.2 the controller projects
  // `ids` from the host list only, then appends two fallback families to
  // `byId` without an `ids` entry: subagent-catalog children of a projected
  // parent, and live retained scopes carrying a subagent address. A retained
  // scope of either family can be the row holding the main view, so an
  // `ids`-only walk would report "nothing is staged" and every ACP surface
  // (this gate included) would stand down on a real ACP conversation.
  //
  // `ids` still matters: it is the display order, so when several rows retain
  // the main view (multi-view layouts) the one the list shows first wins —
  // the same row `dsh-client-ui-session` puts on screen. Everything outside
  // `ids` sorts last, in `byId` key order.
  const order = new Map<string, number>()
  for (const [index, id] of (snapshot.ids ?? []).entries()) order.set(id, index)
  const rank = (id: string): number => order.get(id) ?? Number.MAX_SAFE_INTEGER
  const candidates = Object.keys(byId).sort((a, b) => rank(a) - rank(b))
  const sessionId = candidates.find(id => (byId[id]?.retainedBy?.mainView ?? 0) > 0)
  if (sessionId === undefined) return undefined
  const row = byId[sessionId]
  return { sessionId, row, subagent: false }
}

/** Whether the staged session runs the ACP agent preset. */
export function stagedIsAcpMode(
  snapshot: AcpSessionsSnapshot | undefined,
  acpMode?: (sessionId: string) => boolean | undefined,
  currentSessionId?: string,
): boolean {
  const staged = stagedSessionOf(snapshot, currentSessionId)
  if (staged === undefined || staged.subagent) return false
  const listed = rowAgentPreset(staged.row)
  if (listed !== undefined) return listed === ACP_PRESET_ID
  return acpMode?.(staged.sessionId) === true
}

/** Staged main-view conversation id + ACP verdict (undefined when absent or subagent). */
export function stagedSessionVerdict(
  snapshot: AcpSessionsSnapshot | undefined,
  acpMode?: (sessionId: string) => boolean | undefined,
  currentSessionId?: string,
): { sessionId: string; isAcp: boolean } | undefined {
  const staged = stagedSessionOf(snapshot, currentSessionId)
  if (staged === undefined || staged.subagent) return undefined
  const listed = rowAgentPreset(staged.row)
  const isAcp = listed !== undefined ? listed === ACP_PRESET_ID : acpMode?.(staged.sessionId) === true
  return { sessionId: staged.sessionId, isAcp }
}

/**
 * The ACP-mode verdict a committed `agent-preset/selected` frame carries. The
 * frame is `[sessionId, agentPreset]` and the runtime broadcasts it the moment
 * a switch commits — before the appended session-log row is visible to a fresh
 * `session/chat-list` cold read, so re-reading the log from that frame folds the
 * PREVIOUS preset and the surface would lag one switch behind until a reload.
 * The frame's own preset is therefore the live path's fact source; the host read
 * only seeds a session this tab has never seen a frame for.
 */
export function acpModeFromPresetEvent(agentPreset: unknown): boolean {
  return agentPreset === ACP_PRESET_ID
}

/** The session list store as this bundle reads it (structural, see {@link AcpSessionsSnapshot}). */
export interface SessionListSource {
  getSnapshot(): AcpSessionsSnapshot | undefined
  subscribe(listener: () => void): () => void
}

// ---- The one open menu (composer overlay slot) ----

/** One drilled picker pane. */
export type AcpMenuKind = 'agent' | 'model' | 'thought' | 'advanced'

/**
 * What the composer overlay is showing: the selector's root pane (the native
 * two-level menu's first level) or one drilled axis. The root is not an axis —
 * it only lists the cells the trigger's display logic made visible.
 */
export type AcpMenuTarget = 'root' | AcpMenuKind

interface MenuState {
  sessionId: string
  kind: AcpMenuTarget
  /** The control that opened the picker; the popup docks to it. */
  trigger?: HTMLElement
  /** Last pick failure, rendered inside the open picker (its own retry surface). */
  error?: string
}

let menuState: MenuState | null = null
const menuListeners = new Set<() => void>()

function emitMenu(): void {
  for (const listener of [...menuListeners]) listener()
}

/** Toggle-style open: pressing the same trigger twice closes its menu. */
export function openAcpMenu(sessionId: string, kind: AcpMenuTarget, trigger?: HTMLElement): void {
  menuState = menuState !== null && menuState.sessionId === sessionId && menuState.kind === kind
    ? null
    : { sessionId, kind, ...trigger === undefined ? {} : { trigger } }
  emitMenu()
}

/** Close whatever picker is open (Escape, pick, outside pointer). */
export function closeAcpMenu(): void {
  if (menuState === null) return
  menuState = null
  emitMenu()
}

/**
 * Report a pick failure inside the open picker. The menu stays open on
 * purpose: a failed switch must not leave the user staring at a closed chip
 * with no idea whether it took effect.
 */
export function setAcpMenuError(error?: string): void {
  if (menuState === null) return
  menuState = { ...menuState, ...(error === undefined ? { error: undefined } : { error }) }
  emitMenu()
}

/** Subscribe to the open-picker state (both the chips and the overlay read it). */
export function useAcpMenu(): MenuState | null {
  return useSyncExternalStore(
    cb => {
      menuListeners.add(cb)
      return () => { menuListeners.delete(cb) }
    },
    () => menuState,
  )
}

// ---- The NTR settings dialog ----

/** Top-level page of the settings surface; a conversation entry can deep-link one. */
export type AcpSettingsPage = 'agents' | 'mcp' | 'skills' | 'add' | 'approvals' | 'processes' | 'subagents' | 'advisor' | 'appearance' | 'logs' | 'diagnostics'

/**
 * Open state of the frame-wide NTR settings dialog (`settings-dialog.tsx`).
 *
 * Module-level because the two ends live in unrelated slot trees: the trigger
 * is the composer's agent base (a session-scoped model-seat entry) and the
 * dialog itself rides the root `shell.overlay` layer. A React context cannot
 * span that boundary, so this is the same tiny external-store seam the menu
 * uses above.
 */
let settingsDialogOpen = false
let settingsDialogPage: AcpSettingsPage = 'agents'
const settingsDialogListeners = new Set<() => void>()

function emitSettingsDialog(): void {
  for (const listener of [...settingsDialogListeners]) listener()
}

/** Open the NTR settings dialog, optionally landing on one page. */
export function openAcpSettingsDialog(page: AcpSettingsPage = 'agents'): void {
  if (settingsDialogOpen && settingsDialogPage === page) return
  settingsDialogOpen = true
  settingsDialogPage = page
  emitSettingsDialog()
}

/** Close the NTR settings dialog (close button, mask click, Escape). */
export function closeAcpSettingsDialog(): void {
  if (!settingsDialogOpen) return
  settingsDialogOpen = false
  settingsDialogPage = 'agents'
  emitSettingsDialog()
}

/** Current dialog state, for tests and non-React readers. */
export function acpSettingsDialogIsOpen(): boolean {
  return settingsDialogOpen
}

/** Current requested page, for tests and non-React readers. */
export function acpSettingsDialogPage(): AcpSettingsPage {
  return settingsDialogPage
}

/** Subscribe to the dialog state (the root overlay entry reads it). */
export function useAcpSettingsDialogOpen(): boolean {
  return useSyncExternalStore(
    cb => {
      settingsDialogListeners.add(cb)
      return () => { settingsDialogListeners.delete(cb) }
    },
    acpSettingsDialogIsOpen,
  )
}

/** Subscribe to the requested page (the dialog hands it to `AcpSettingsSection`). */
export function useAcpSettingsDialogPage(): AcpSettingsPage {
  return useSyncExternalStore(
    cb => {
      settingsDialogListeners.add(cb)
      return () => { settingsDialogListeners.delete(cb) }
    },
    acpSettingsDialogPage,
  )
}

// ---- The subagent detail overlay ----

/**
 * Which worker's read-only detail overlay is open (Task 3b).
 *
 * Same seam as the settings dialog above, and for the same reason: the rows
 * live in the header's `subagent-catalog` cell, the overlay rides the root
 * `shell.overlay` layer, and no React context spans the two slot trees. The
 * key is the composite one (`dshSessionId + childId`): the same `toolCallId`
 * can repeat across conversations (plan §5.4).
 */
export interface SubagentDetailTarget {
  dshSessionId: string
  childId: string
}

let subagentDetailTarget: SubagentDetailTarget | null = null
const subagentDetailListeners = new Set<() => void>()

function emitSubagentDetail(): void {
  for (const listener of [...subagentDetailListeners]) listener()
}

/** Open the detail overlay for one worker (a row click in the panel). */
export function openSubagentDetail(dshSessionId: string, childId: string): void {
  if (subagentDetailTarget !== null
    && subagentDetailTarget.dshSessionId === dshSessionId
    && subagentDetailTarget.childId === childId) return
  subagentDetailTarget = { dshSessionId, childId }
  emitSubagentDetail()
}

/** Close the detail overlay (close button, backdrop click, Escape). */
export function closeSubagentDetail(): void {
  if (subagentDetailTarget === null) return
  subagentDetailTarget = null
  emitSubagentDetail()
}

/** Current target, for tests and non-React readers. */
export function subagentDetailIsOpen(): SubagentDetailTarget | null {
  return subagentDetailTarget
}

/** Subscribe to the open target (the root overlay entry reads it). */
export function useSubagentDetailTarget(): SubagentDetailTarget | null {
  return useSyncExternalStore(
    cb => {
      subagentDetailListeners.add(cb)
      return () => { subagentDetailListeners.delete(cb) }
    },
    subagentDetailIsOpen,
  )
}

// ---- Menu presentation ----

/** One selectable row of a picker. */
export interface AcpMenuItem {
  id: string
  label: string
  /** Optional leading mark (an agent brand or a permission glyph). */
  icon?: ReactNode
  detail?: string
  /**
   * Hover explanation when the visible {@link detail} cannot say enough on its
   * own (a disabled row has no click to explain itself). Falls back to detail.
   */
  title?: string
  /** Current value (rendered with the accent + a check). */
  active?: boolean
  /** Rendered with `aria-disabled` (still focusable/hoverable); activation is a no-op. */
  disabled?: boolean
  /** Leading status dot color (agent process state). */
  dot?: string
  /**
   * Render as a checkbox row (`menuitemcheckbox`) rather than a radio row.
   * The advanced base uses it for the agent's boolean config options: one row
   * whose check IS the current value, whose `id` is the value a click sets.
   */
  checkbox?: boolean
  /**
   * Action row that must survive the menu's render cap and query filtering
   * (the model picker's `刷新目录`). Pinned rows take no part in matching or
   * counting.
   */
  pinned?: boolean
}

/** One titled block of rows. */
export interface AcpMenuSection {
  id: string
  title?: string
  note?: string
  items: readonly AcpMenuItem[]
}

/**
 * The picker shell lives in `acp-menu.tsx` (its in-menu search pushed this
 * kit past its size budget). Re-exported as a VALUE so the existing imports
 * keep working; the module imports only types from here, so there is no
 * runtime cycle. `placeMenu` rides along for the existing geometry tests.
 */
export { AcpMenu, placeMenu } from './acp-menu.tsx'

// ---- Chips ----

/**
 * One composer chip. With `onClick` it is the trigger of a picker; without it
 * it is a static nameplate (the locked agent on the composer edge) — same
 * shape and no button semantics, so it does not read as a control that does
 * nothing. A trigger may draw a caret through `children` when it opens a
 * popup; static nameplates stay caret-free.
 *
 * `className` exists for the lock hand-off: the base needs the shatter
 * keyframes (`ntr-acp-shatter`) while it is still mounted, and that class must
 * ride the chip itself to keep the cluster's `:last-child` layout rule intact.
 *
 * Children and label are wrapped in ONE `.ntr-acp-tag-face` span, so a moving
 * plate can never leave its label behind: the chip stays the fixed hit area
 * while everything that paints or moves lives inside that face.
 */
export function AcpChip(props: {
  label: string
  title?: string
  active?: boolean
  onClick?: (trigger: HTMLElement) => void
  /** Accessibility relationship for the popup this chip opens. */
  popup?: 'menu' | 'dialog'
  children?: ReactNode
  style?: CSSProperties
  className?: string
}) {
  const onClick = props.onClick
  const className = `ntr-acp-chip${onClick === undefined ? ' is-static' : ''}${props.active === true ? ' is-active' : ''}${props.className === undefined ? '' : ` ${props.className}`}`
  const face = (
    <span className="ntr-acp-tag-face">
      {props.children}
      <span className="ntr-acp-chip-label">{props.label}</span>
    </span>
  )
  if (onClick === undefined) {
    return (
      <span className={className} title={props.title} style={props.style}>
        {face}
      </span>
    )
  }
  return (
    <button
      type="button"
      className={className}
      title={props.title}
      aria-haspopup={props.popup ?? 'menu'}
      onClick={(event) => { onClick(event.currentTarget) }}
      style={props.style}
    >
      {face}
    </button>
  )
}

/**
 * The debris layer of the lock hand-off (see `agent-lock-anim.ts`).
 *
 * `out` scatters the base's fragments; `in` plays the same particles backwards
 * under the arriving tag, so the plate reads as condensed from what the base
 * broke into. Purely decorative: `aria-hidden`, no pointer events, and the
 * whole layer is gone once the phase ends.
 */
interface AcpShard {
  /** Resting position inside the chip, in percent. */
  x: number
  y: number
  width: number
  height: number
  /**
   * Scatter offset and spin for the outbound half. The base sits at the RIGHT
   * of the composer bar while the tag hangs near its left edge, so the debris
   * drifts leftward: it reads as the same cloud that later streams in from the
   * right to re-form the tag (see `inX` / `inY`).
   */
  dx: number
  dy: number
  /** Where the inbound half starts: to the right of the tag, off toward the base. */
  inX: number
  inY: number
  rotate: number
  scale: number
  delay: number
}

const ACP_SHARDS: readonly AcpShard[] = [
  { x: 8, y: 30, width: 5, height: 7, dx: -42, dy: -22, inX: 150, inY: -18, rotate: -120, scale: 0.35, delay: 0 },
  { x: 18, y: 55, width: 4, height: 5, dx: -28, dy: 24, inX: 118, inY: 24, rotate: 90, scale: 0.55, delay: 20 },
  { x: 28, y: 20, width: 6, height: 4, dx: -20, dy: -30, inX: 196, inY: -10, rotate: -45, scale: 0.45, delay: 10 },
  { x: 38, y: 65, width: 5, height: 6, dx: -14, dy: 28, inX: 132, inY: 30, rotate: 140, scale: 0.4, delay: 30 },
  { x: 48, y: 35, width: 4, height: 8, dx: -36, dy: -26, inX: 210, inY: -4, rotate: 75, scale: 0.5, delay: 0 },
  { x: 56, y: 60, width: 6, height: 5, dx: -24, dy: 24, inX: 164, inY: 20, rotate: -90, scale: 0.55, delay: 25 },
  { x: 66, y: 25, width: 4, height: 4, dx: -30, dy: -20, inX: 128, inY: -24, rotate: 120, scale: 0.4, delay: 5 },
  { x: 74, y: 58, width: 5, height: 7, dx: -18, dy: 20, inX: 182, inY: 14, rotate: -140, scale: 0.5, delay: 15 },
  { x: 84, y: 32, width: 4, height: 5, dx: -10, dy: -14, inX: 112, inY: -32, rotate: 60, scale: 0.4, delay: 20 },
  { x: 13, y: 45, width: 3, height: 4, dx: -34, dy: 6, inX: 206, inY: 8, rotate: 180, scale: 0.3, delay: 35 },
  { x: 43, y: 48, width: 3, height: 3, dx: -26, dy: 16, inX: 176, inY: 4, rotate: -60, scale: 0.3, delay: 40 },
  { x: 88, y: 50, width: 3, height: 4, dx: -8, dy: 8, inX: 142, inY: 26, rotate: 160, scale: 0.3, delay: 35 },
]

export function AcpShatterParts(props: { mode: 'out' | 'in' }) {
  return (
    <span className={`ntr-acp-shards is-${props.mode}`} aria-hidden>
      {ACP_SHARDS.map((shard, index) => (
        <span
          key={index}
          className="ntr-acp-shard"
          style={{
            left: `${shard.x}%`,
            top: `${shard.y}%`,
            width: shard.width,
            height: shard.height,
            animationDelay: `${shard.delay}ms`,
            '--ntr-shard-dx': `${shard.dx}px`,
            '--ntr-shard-dy': `${shard.dy}px`,
            '--ntr-shard-in-x': `${shard.inX}px`,
            '--ntr-shard-in-y': `${shard.inY}px`,
            '--ntr-shard-rotate': `${shard.rotate}deg`,
            '--ntr-shard-scale': shard.scale,
          } as CSSProperties}
        />
      ))}
    </span>
  )
}

// ---- Styles ----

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
.ntr-acp-tag-face { position: relative; display: inline-flex; align-items: center; min-width: 0; min-height: inherit; padding: 2px 9px; border-radius: inherit; isolation: isolate; pointer-events: none; }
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
.ntr-acp-view { display: flex; flex-direction: column; height: 100%; min-height: 0; font-size: 13px; line-height: 1.6; }
.ntr-acp-view-head { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--dsw-alias-border-l2, #e5e7eb); font-size: 12px; color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-view-agent { font-weight: 600; color: inherit; }
.ntr-acp-view-meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 40%; direction: rtl; text-align: left; }
.ntr-acp-view-head .ntr-acp-more { margin-left: auto; }
/* The read-only subagent strip under the view head. It stays secondary to the
   transcript: a compact header, a capped scrolling row list, and no controls.
   Colors are host alias tokens only (constraint 34). */
.ntr-acp-subagents { display: flex; flex-direction: column; gap: 4px; padding: 6px 12px 8px; border-bottom: 1px solid var(--dsw-alias-border-l2, #e5e7eb); font-size: 12px; line-height: 1.5; }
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
.ntr-acp-subagent-row-aside { flex: none; display: inline-flex; align-items: center; justify-content: center; padding: 0 7px; border: none; border-radius: 6px; background: none; color: var(--dsw-alias-label-secondary, #6b7280); font: inherit; font-size: 11px; cursor: pointer; }
.ntr-acp-subagent-row-aside:hover { background: var(--dsw-alias-interactive-bg-active, #0000000d); color: inherit; }
.ntr-acp-subagent-row-aside:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 1px; }
.ntr-acp-subagent-row-main { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ntr-acp-subagent-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ntr-acp-subagent-row-meta { display: flex; flex-wrap: wrap; gap: 6px; color: var(--dsw-alias-label-tertiary, #9ca3af); font-variant-numeric: tabular-nums; }
.ntr-acp-bubble { max-width: 88%; padding: 8px 12px; border-radius: 12px; white-space: pre-wrap; word-break: break-word; }
.ntr-acp-bubble.is-user { align-self: flex-end; background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 12%, transparent); }
.ntr-acp-bubble.is-agent { align-self: flex-start; background: var(--dsw-alias-bg-layer-2, #f3f4f6); }
.ntr-acp-inline-code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; padding: 1px 4px; border-radius: 4px; background: color-mix(in srgb, currentColor 10%, transparent); }
.ntr-acp-code { margin: 6px 0; padding: 8px 10px; border-radius: 8px; background: #0f172a; color: #e2e8f0; overflow: auto; font-size: 12px; line-height: 1.5; }
.ntr-acp-thought { border-left: 3px solid var(--dsw-alias-border-l2, #d1d5db); padding-left: 8px; color: var(--dsw-alias-label-secondary, #6b7280); font-size: 12px; }
.ntr-acp-thought > summary { cursor: pointer; font-size: 11px; letter-spacing: 0.04em; text-transform: uppercase; }
.ntr-acp-thought-body { white-space: pre-wrap; padding: 4px 0 2px; }
.ntr-acp-tool { border: 1px solid var(--dsw-alias-border-l2, #e5e7eb); border-radius: 10px; background: var(--dsw-alias-bg-layer-1, #fff); overflow: hidden; }
.ntr-acp-tool.is-fail { border-color: var(--dsw-alias-state-error-secondary, #fca5a5); }
.ntr-acp-tool-head { display: flex; align-items: center; gap: 8px; padding: 7px 10px; font-size: 12px; }
.ntr-acp-tool-title { flex: 1; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ntr-acp-tool-body { margin: 0; padding: 8px 10px; border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb); background: var(--dsw-alias-bg-layer-2, #f9fafb); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; max-height: 340px; overflow: auto; }
.ntr-acp-tool-input { background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary, #111827); max-height: 240px; }
.ntr-acp-tool-meta { font-size: 11px; color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-diff { border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb); }
.ntr-acp-diff-head { display: flex; align-items: center; gap: 8px; padding: 5px 10px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; background: var(--dsw-alias-bg-layer-2, #f9fafb); }
.ntr-acp-diff-path { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ntr-acp-diff-stats .is-add { color: var(--dsw-alias-state-success-primary, #15803d); }
.ntr-acp-diff-stats .is-del { color: var(--dsw-alias-state-error-primary, #b91c1c); }
.ntr-acp-diff-body { max-height: 360px; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; line-height: 1.55; }
.ntr-acp-diff-row { display: flex; gap: 8px; padding: 0 10px; white-space: pre; }
.ntr-acp-diff-row.is-add { background: var(--dsw-alias-file-diff-added-bg, #dcfce7); }
.ntr-acp-diff-row.is-del { background: var(--dsw-alias-file-diff-deleted-bg, #fee2e2); }
.ntr-acp-diff-row.is-ctx { color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-diff-sign { width: 1ch; flex: none; opacity: 0.7; }
.ntr-acp-diff-text { overflow-x: auto; }
.ntr-acp-diff-note { padding: 4px 10px 6px; font-size: 11px; color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-more { font: inherit; font-size: 11.5px; padding: 3px 10px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: inherit; cursor: pointer; }
.ntr-acp-more:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-acp-more:disabled { opacity: 0.5; cursor: default; }
.ntr-acp-more.is-primary { border-color: transparent; background: var(--dsw-alias-button-primary-fill, #2563eb); color: var(--dsw-alias-label-primary-foreground, #fff); }
.ntr-acp-tool > .ntr-acp-more, .ntr-acp-empty-actions .ntr-acp-more { margin: 6px 10px; }
.ntr-acp-plan { border: 1px solid var(--dsw-alias-border-l2, #e5e7eb); border-radius: 10px; padding: 8px 10px; background: var(--dsw-alias-bg-layer-1, #fff); }
.ntr-acp-plan-head { font-size: 11px; letter-spacing: 0.04em; text-transform: uppercase; color: var(--dsw-alias-label-secondary, #6b7280); margin-bottom: 4px; }
.ntr-acp-plan-row { display: flex; align-items: baseline; gap: 8px; font-size: 12.5px; padding: 1px 0; }
.ntr-acp-plan-row.is-completed { color: var(--dsw-alias-label-secondary, #6b7280); text-decoration: line-through; }
.ntr-acp-plan-row.is-in_progress { font-weight: 600; }
.ntr-acp-plan-glyph { width: 1ch; flex: none; }
.ntr-acp-plan-prio { margin-left: auto; font-size: 10px; text-transform: uppercase; color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-notice { padding: 6px 10px; border-radius: 8px; font-size: 12px; }
.ntr-acp-notice.is-error { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #b91c1c) 12%, transparent); color: var(--dsw-alias-state-error-primary, #b91c1c); }
.ntr-acp-notice.is-info { background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-empty { margin: auto; max-width: 460px; text-align: center; display: flex; flex-direction: column; gap: 10px; padding: 24px; }
.ntr-acp-empty-title { font-size: 14px; font-weight: 600; }
.ntr-acp-empty-body { margin: 0; color: var(--dsw-alias-label-secondary, #6b7280); font-size: 12.5px; line-height: 1.7; }
.ntr-acp-empty-hint { color: var(--dsw-alias-label-secondary, #6b7280); font-size: 12px; }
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
  font-size: 12px; line-height: 1.5;
}
.ntr-permission-dock { gap: 6px; max-height: min(38vh, 320px); }
.ntr-permission-dock.is-question { max-height: min(48vh, 460px); }
.ntr-permission-card { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); border-left: 3px solid var(--dsw-alias-state-warn-primary, #d97706); border-radius: 10px; background: var(--dsw-alias-bg-layer-1, #fff); }
.ntr-permission-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.ntr-permission-tool { flex: none; font-weight: 600; }
.ntr-permission-reason { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-permission-deadline { flex: none; font-size: 11px; color: var(--dsw-alias-label-secondary, #6b7280); font-variant-numeric: tabular-nums; }
.ntr-permission-deadline.is-expired { color: var(--dsw-alias-state-warn-label, #b45309); font-weight: 600; }
.ntr-permission-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.ntr-permission-option, .ntr-permission-cancel { font: inherit; font-size: 12px; line-height: 1.4; padding: 4px 10px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: inherit; cursor: pointer; white-space: normal; text-align: left; }
.ntr-permission-option:hover:not(:disabled), .ntr-permission-cancel:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-permission-option:disabled, .ntr-permission-cancel:disabled { opacity: 0.5; cursor: default; }
.ntr-permission-option:focus-visible, .ntr-permission-cancel:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 2px; }
.ntr-permission-cancel { margin-left: auto; color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-permission-card.is-question { border-left-color: var(--dsw-alias-state-business-primary, #2563eb); }
.ntr-permission-actions.is-question { flex-direction: column; align-items: stretch; }
.ntr-permission-actions.is-question .ntr-permission-cancel { margin-left: 0; }
.ntr-permission-expiry { font-size: 11px; color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-permission-warnings { width: 100%; display: flex; flex-direction: column; gap: 3px; }
.ntr-permission-warning { padding: 4px 8px; border-radius: 6px; background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d97706) 10%, transparent); color: var(--dsw-alias-state-warn-label, #b45309); font-size: 11px; word-break: break-word; }
.ntr-permission-warning-option { font-weight: 600; }
.ntr-permission-error { padding: 4px 8px; border-radius: 6px; background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #b91c1c) 12%, transparent); color: var(--dsw-alias-state-error-primary, #b91c1c); font-size: 11px; word-break: break-word; }
/* ---- Structured question form (permission-question-card.tsx) ----
   The choices of a CodeBuddy AskUserQuestion are NOT its approval options, so
   they get their own list: full-width rows, one per label, description under it.
   The dock above already caps the height and scrolls; a card must not scroll on
   its own or the submit button would sit outside the visible area. */
/* The card folds to its head row (ntr-question-collapse in the head): the body
   stays mounted and is only hidden, so paging position and drafts survive. */
.ntr-question-body { display: flex; flex-direction: column; gap: 6px; }
.ntr-question-body[hidden] { display: none; }
.ntr-question-collapse { flex: none; white-space: nowrap; margin-left: auto; font: inherit; font-size: 11.5px; line-height: 1.4; padding: 1px 8px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: transparent; color: var(--dsw-alias-label-secondary, #6b7280); cursor: pointer; }
.ntr-question-collapse:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, #0000000d); color: var(--dsw-alias-label-primary, inherit); }
.ntr-question-collapse:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 2px; }
.ntr-question-block { display: flex; flex-direction: column; gap: 4px; }
.ntr-question-index { font-size: 11px; color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-question-title { font-size: 12px; line-height: 1.5; word-break: break-word; }
.ntr-question-header { margin-right: 6px; padding: 0 6px; border-radius: 5px; background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: var(--dsw-alias-label-secondary, #6b7280); font-size: 11px; }
.ntr-question-options { display: flex; flex-direction: column; gap: 4px; }
.ntr-question-option, .ntr-question-submit { display: flex; flex-direction: column; gap: 2px; font: inherit; font-size: 12px; line-height: 1.4; padding: 5px 10px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: inherit; cursor: pointer; white-space: normal; text-align: left; }
.ntr-question-option:hover:not(:disabled), .ntr-question-submit:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-question-option:disabled, .ntr-question-submit:disabled { opacity: 0.5; cursor: default; }
.ntr-question-option:focus-visible, .ntr-question-submit:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 2px; }
.ntr-question-option.is-picked { border-color: var(--dsw-alias-state-business-primary, #2563eb); background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 12%, transparent); font-weight: 600; }
.ntr-question-option-label { word-break: break-word; }
.ntr-question-option-desc { color: var(--dsw-alias-label-secondary, #6b7280); font-size: 11px; font-weight: 400; word-break: break-word; }
.ntr-question-submit { align-items: center; border-color: var(--dsw-alias-state-business-primary, #2563eb); color: var(--dsw-alias-state-business-primary, #2563eb); font-weight: 600; }
/* Paging: a multi-question ask shows ONE question per page, so the card stays
   the size of one decision and the Submit button never leaves the dock. */
.ntr-question-nav { display: flex; flex-wrap: wrap; gap: 6px; }
.ntr-question-nav-btn { font: inherit; font-size: 12px; line-height: 1.4; padding: 4px 10px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: inherit; cursor: pointer; }
.ntr-question-nav-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-question-nav-btn:disabled { opacity: 0.5; cursor: default; }
.ntr-question-nav-btn:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 2px; }
/* The user's own answer, which CodeBuddy's own clients offer per question. */
.ntr-question-custom { display: flex; flex-direction: column; gap: 3px; }
.ntr-question-custom-label { font-size: 11px; color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-question-input { box-sizing: border-box; width: 100%; font: inherit; font-size: 12px; line-height: 1.4; padding: 5px 8px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); background: var(--dsw-alias-bg-layer-1, #fff); color: inherit; }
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
  font-size: 12px; line-height: 1.5;
}
.ntr-released-banner-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ntr-released-banner-text { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
.ntr-released-banner-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.ntr-released-banner-title { font-weight: 600; }
.ntr-released-banner-time { font-size: 11px; color: var(--dsw-alias-label-tertiary, #9ca3af); font-variant-numeric: tabular-nums; }
.ntr-released-banner-reason { color: var(--dsw-alias-label-secondary, #6b7280); font-size: 11.5px; word-break: break-word; }
.ntr-released-banner-body { color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-released-banner .ntr-acp-more { flex: none; white-space: nowrap; }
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
  font-size: 12px; line-height: 1.5;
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
  font-size: 12px; line-height: 1.5;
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
  font-size: 12px;
  line-height: 1.5;
  pointer-events: auto;
}
.ntr-save-guard-toast.is-error { border-left-color: var(--dsw-alias-state-error-primary, #b91c1c); }
/* Conversation-corner HMR delay notice (shell.overlay anchored to scrollport top-right). */
.ntr-hmr-delay-stack { max-height: calc(100vh - 32px); overflow-y: auto; overscroll-behavior: contain; }
.ntr-hmr-delay-stack .ntr-save-guard-toast { max-width: min(340px, calc(100vw - 40px)); box-shadow: 0 4px 16px rgba(0, 0, 0, 0.1); }
/* Fold control for the failure rows beyond the six shown by default. */
.ntr-save-guard-fold {
  align-self: center;
  pointer-events: auto;
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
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
.ntr-advisor-control:hover { background: var(--dsw-alias-interactive-bg-hover, #0000000d); color: var(--dsw-alias-label-primary, #111827); }
.ntr-advisor-control-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-label-tertiary, #9ca3af); }
.ntr-advisor-control.is-on .ntr-advisor-control-dot { background: var(--dsw-alias-state-success-primary, #16a34a); }
.ntr-advisor-control.is-on { color: var(--dsw-alias-label-primary, #111827); }
.ntr-advisor-control-state { color: var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary, #9ca3af)); font-size: inherit; line-height: inherit; }
/* ---- NTR message actions (conversation.chat.assistant-actions) ---- */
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
   (0.3.0-rc.1 / rc.2), including es lowercase "buena respuesta". */
html[data-ntr-acp] [data-turn-tail] button[aria-label="在新对话中分支"]:not([data-ntr-branch]),
html[data-ntr-acp] [data-turn-tail] button[aria-label="Branch into a new conversation"]:not([data-ntr-branch]),
html[data-ntr-acp] [data-turn-tail] button[aria-label="新しい会話に分岐"]:not([data-ntr-branch]),
html[data-ntr-acp] [data-turn-tail] button[aria-label="Pasar a una nueva conversación"]:not([data-ntr-branch]),
html[data-ntr-acp] [data-turn-tail] button[aria-label="Lancez-vous dans une nouvelle conversation"]:not([data-ntr-branch]),
html[data-ntr-acp] [data-turn-tail] button[aria-label="Verzweigen Sie in ein neues Gespräch"]:not([data-ntr-branch]),
html[data-ntr-acp] [data-turn-tail] button[aria-label="Перейти к новому разговору"]:not([data-ntr-branch]),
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
.ntr-branch-error { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; line-height: calc(28px + var(--dsh-content-font-delta, 0px)); color: var(--dsw-alias-state-error-primary, #b91c1c); }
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
.ntr-acp-dialog-body { flex: 1; min-height: 0; overflow: auto; }
/* The section brings its own page scroll for the settings shell's content
   column; the dialog body is the scroll owner here. */
.ntr-acp-dialog-body > .dwa-root { max-width: none; overflow: visible; }
/* ---- Subagent detail overlay (shell.overlay, subagent-panel.tsx) ---- */
/* Reuses the settings dialog's layer / mask / frame; only the width and the
   body rhythm are its own. Read-only: there is no action row, and the only
   button in the frame is the close button. Long worker streams scroll inside
   the body (the dialog frame never grows past the viewport). */
.ntr-acp-subagent-detail { width: min(760px, calc(100vw - 48px)); height: min(720px, calc(100vh - 48px)); }
.ntr-acp-subagent-detail-summary { flex: none; padding: 4px 24px 12px; border-bottom: 1px solid var(--dsw-alias-border-l2, #e5e7eb); font-size: 12px; line-height: 1.6; }
.ntr-acp-subagent-detail-body { display: flex; flex-direction: column; gap: 14px; padding: 12px 24px 24px; font-size: 12px; line-height: 1.6; }
.ntr-acp-subagent-detail-head { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.ntr-acp-subagent-detail-head-line { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }
.ntr-acp-subagent-detail-name { font-size: 14px; font-weight: 600; word-break: break-word; }
.ntr-acp-subagent-detail-meta { display: flex; flex-wrap: wrap; gap: 10px; color: var(--dsw-alias-label-tertiary, #9ca3af); font-variant-numeric: tabular-nums; }
.ntr-acp-subagent-detail-section { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.ntr-acp-subagent-detail-heading { font-weight: 600; color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-subagent-detail-heading-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ntr-acp-subagent-detail-stream { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.ntr-acp-subagent-detail-line { word-break: break-word; }
.ntr-acp-subagent-detail-note { color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-subagent-detail-cut { color: var(--dsw-alias-state-warn-label, #b45309); }
.ntr-acp-subagent-detail-pre { margin: 0; max-height: 320px; overflow: auto; padding: 6px 8px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: var(--dsw-alias-label-primary, #111827); font-family: var(--ds-font-family-code, monospace); font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
.ntr-acp-subagent-detail-entry { display: flex; flex-direction: column; gap: 4px; padding-top: 8px; border-top: 1px dashed var(--dsw-alias-border-l2, #d1d5db); }
.ntr-acp-subagent-detail-entry-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }
.ntr-acp-subagent-detail-kind { flex: none; font-size: 11px; padding: 0 6px; border-radius: 4px; background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: var(--dsw-alias-label-secondary, #6b7280); font-family: var(--ds-font-family-code, monospace); }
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
.ntr-tool-io-card { display: flex; flex-direction: column; margin: 4px 0 4px 4px; border: 0.5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-lg, 10px); background: var(--dsw-alias-markdown-code-block, var(--dsw-alias-bg-layer-2)); font: var(--dsw-font-markdown-code-block-small, 12px/1.55 var(--ds-font-family-code, monospace)); }
.ntr-tool-io-section { display: grid; grid-template-columns: max-content 1fr; column-gap: 14px; align-items: baseline; padding: 12px 16px; max-height: 150px; overflow-y: auto; }
.ntr-tool-io-label { position: sticky; top: 0; align-self: start; color: var(--dsw-alias-label-caption); }
.ntr-tool-io-divider { flex: none; height: 0.5px; background: var(--dsw-alias-border-l2); }
.ntr-tool-io-text { min-width: 0; white-space: pre-wrap; word-break: break-word; color: var(--dsw-alias-label-secondary); }
.ntr-tool-io-text.is-command { font-family: var(--ds-font-family-code, monospace); color: var(--dsw-alias-label-primary); }
.ntr-tool-io-text[data-error] { color: var(--dsw-alias-state-error-primary); }
.ntr-tool-diff-body { margin: 4px 0 4px 4px; }
.ntr-tool-diff-list { display: flex; flex-direction: column; gap: 6px; margin: 4px 0 4px 4px; }
.ntr-tool-diff { border: 0.5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-lg, 10px); overflow: hidden; background: var(--dsw-alias-bg-base); }
.ntr-tool-diff-head { display: flex; align-items: center; gap: 8px; padding: 5px 10px; font-family: var(--ds-font-family-code, monospace); font-size: 11.5px; background: var(--dsw-alias-bg-layer-2); }
.ntr-tool-diff-path { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-primary); }
.ntr-tool-diff-stats .is-add { color: var(--dsw-alias-state-success-primary); }
.ntr-tool-diff-stats .is-del { color: var(--dsw-alias-state-error-primary); }
.ntr-tool-diff-body { max-height: 260px; overflow: auto; font-family: var(--ds-font-family-code, monospace); font-size: 11.5px; line-height: 1.55; }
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
${MOBILE_STYLE}${TAG_AFFORDANCE_STYLE}${NATIVE_SELECT_STYLE}${CONTEXT_METER_STYLE}${PLAN_DOCK_STYLE}${ADVISOR_STYLE}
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
