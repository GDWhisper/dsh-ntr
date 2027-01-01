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
  /** Resolve the `turn/end` seq for a turn-tail reply `messageId` (absent on older hosts). */
  resolveForkAtSeq?: (sessionId: string, messageId?: string) => number | undefined
  /** Same host turn-tail seq lookup, used by the per-turn credit reading. */
  resolveTurnSeq?: (sessionId: string, messageId?: string) => number | undefined
  /** The workspace's `openSession` face (the branch click's final step). */
  openSession?: (sessionId: string) => void
}

/** The slice of the client runtime's session service the branch button needs. */
export interface AcpHostForkFace {
  /**
   * Fork the DSH session tree at `atSeq` (or the latest completed turn when
   * omitted). Resolves the CHILD session id; the host owns the cut-point
   * snapping, history copy, `(1)` title and workspace attribution.
   */
  fork(options: { sessionId: string; atSeq?: number; increaseTitle?: boolean }): Promise<unknown>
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
/** Every page of the NTR settings surface, in navigation order; the type follows the list. */
export const ACP_SETTINGS_PAGES = ['agents', 'mcp', 'skills', 'add', 'approvals', 'processes', 'subagents', 'advisor', 'assistant', 'sessions', 'appearance', 'logs'] as const
export type AcpSettingsPage = (typeof ACP_SETTINGS_PAGES)[number]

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
let settingsDialogFromHost = false
const settingsDialogListeners = new Set<() => void>()

function emitSettingsDialog(): void {
  for (const listener of [...settingsDialogListeners]) listener()
}

/** Open the NTR settings dialog, optionally landing on one page. */
export function openAcpSettingsDialog(
  page: AcpSettingsPage = 'agents',
  options?: { fromHost?: boolean },
): void {
  const fromHost = options?.fromHost === true
  if (settingsDialogOpen && settingsDialogPage === page && settingsDialogFromHost === fromHost) return
  settingsDialogOpen = true
  settingsDialogPage = page
  settingsDialogFromHost = fromHost
  emitSettingsDialog()
}

/** Close the NTR settings dialog (close button, mask click, Escape). */
export function closeAcpSettingsDialog(): void {
  if (!settingsDialogOpen) return
  settingsDialogOpen = false
  settingsDialogPage = 'agents'
  settingsDialogFromHost = false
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

/** Whether the dialog was expanded from the host settings panel. */
export function acpSettingsDialogFromHost(): boolean {
  return settingsDialogFromHost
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

/** Subscribe to whether the dialog can return to the host settings panel. */
export function useAcpSettingsDialogFromHost(): boolean {
  return useSyncExternalStore(
    cb => {
      settingsDialogListeners.add(cb)
      return () => { settingsDialogListeners.delete(cb) }
    },
    acpSettingsDialogFromHost,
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
  /** Optional right-aligned metadata rendered before the check column (e.g. price multiplier). */
  trailing?: string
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

export { ensureAcpStyle } from './acp-style.ts'
