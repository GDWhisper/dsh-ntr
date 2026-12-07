/**
 * The ACP conversation's claim on two cells of the host's composer bar.
 *
 * Both cells are `single`, session-scoped slots the composer bar renders
 * unconditionally, and both are held by claims this module defines — one that
 * replaces the model seat with the ACP selector (`conversation.input.model`,
 * see {@link createModelSeatClaim}) and one that replaces the permission seat
 * with the agent's own mode switch (`conversation.input.permission`, see
 * {@link createPermissionSeatClaim}).
 *
 * WHAT IT IS: `conversation.input.model` is a `single` slot the host's composer
 * bar renders unconditionally, in the TRAILING group (`margin-left: auto`),
 * immediately before the activity/stop/submit chrome — which is exactly where
 * the host's own model selector sits. Its shipped occupant is
 * `client-ui-model-selection`'s `ModelSelect`, which reads the DSH model
 * directory and submits through `session.selectModel`, which in turn writes
 * `agentDefaultModel.saveSelection` — the process-wide default. On an ACP
 * conversation none of that describes anything real: the models belong to the
 * external agent (`agent/catalog`), so the seat would list providers this
 * conversation cannot use, and clicking one would poison the default for every
 * other conversation. Third-party seat plugins land in this same cell.
 *
 * SO THE CLAIM PUTS THE ACP BASE THERE. The ACP base (`AcpSessionControls`) is
 * the surface that already describes what this conversation runs on, and the
 * seat it has to displace is the one that would otherwise misdescribe it — one
 * cell, one occupant, and the position the host's own base occupied. The base
 * is installed by the ACP-mode gate in `index.tsx`, which holds the claim only
 * while the staged conversation runs the ACP preset and releases it the moment
 * it does not, so an ordinary conversation gets the native selector back and
 * sees no ACP chrome at all. That gate is the whole isolation story: the entry
 * does not exist outside ACP mode, rather than existing and rendering nothing.
 *
 * WHY A CLAIM AND NOT A `priority: -1` REGISTRATION: the declared rank is NOT
 * what decides this cell on the desktop runtime. The client runner (the facade
 * every bundle — including this one — is loaded through) REWRITES the priority
 * of every non-chain registration with its own page-global counter, which only
 * decreases:
 *
 *   // @deepseek-ai/dsh-cordis-client-runner, `guardedSlots`
 *   const spec = slots.spec(slot);
 *   let priority = options.priority;
 *   if (spec === undefined || spec.kind !== "chain") {
 *     priority = env.allocatePriority();   // `allocatePriority: () => --this.nextPriority`
 *     options.priority = priority;
 *   }
 *
 * So in a `single` cell (lowest live rank renders) the winner is simply
 * whoever registered LAST — a rival seat plugin that loads a moment after us
 * takes the cell no matter what either side declares. `dsh-thinking-effort`
 * provably does exactly that: it registers a model + reasoning slider into this
 * very cell, and it is a later registration, so it would stay on screen in ACP
 * conversations regardless of any rank we declare (and its own declared `-10`
 * is discarded just the same).
 *
 * The fix is therefore to treat the cell as a claim we VERIFY and, when a rival
 * took it, retake by registering again (a new registration is the lowest rank
 * on the page, which is what wins). That is the whole mechanism: read the
 * renderer's own winner view (`entriesOfSlot`, the same call the renderer's
 * outlet makes), compare it with our own component identities, and re-register
 * when it is not ours — bounded, and honest about giving up. Nothing else from
 * the retired seat machinery comes back: no abdicate recovery, no session-long
 * `seatBroken`, no rank arithmetic as an end in itself.
 *
 * WHAT THE CLAIM MUST CARRY: the occupant's own inject face. That is not an
 * optional extra — this cell is SESSION-scoped, so the renderer gives an entry
 * only the framework's standard kit (`sessionId`, `useSession`, …) unless the
 * entry declares an `inject`, and the ACP base reads `acp` and `faceFor`, both
 * of which arrive ONLY through it. Registering the occupant without one makes
 * it render with `acp === undefined`; the slot's error boundary catches the
 * resulting crash and reports it as an ABDICATION, which retires our entry from
 * the cell for the rest of that registration's life and hands the cell back to
 * the shipped `ModelSelect` — the native seat returns, the ACP base is gone,
 * and the gate never hears about it because `sync()` already verified the cell
 * and reported "held by the ACP base". So `inject` is a required option (a
 * compile error at the one call site) instead of an optional one (a silent
 * abdication at runtime). See {@link ModelSeatClaimOptions.inject}.
 *
 * The gate reads the session's own preset (`stagedIsAcpMode` in `acp-ui.tsx`)
 * rather than anything the plugin recorded, so it can never drift from the
 * roster.
 */

import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'

/** Exact key of the composer's model seat (a `single`, session-scoped slot). */
export const MODEL_SEAT_KEY = 'conversation.input.model'

/**
 * Exact key of the composer's permission seat (a `single`, session-scoped
 * slot): the cell the host's Access mode control occupies. It selects the
 * file-write policy the HOST applies to its own tools, read from the
 * `permissions` projection `dsh-permission-presets` owns. An ACP conversation's
 * writes belong to the external agent's process, which never consults that
 * policy; the agent has its own `session/set_mode` vocabulary instead. In ACP
 * mode the claim therefore installs the agent-mode control
 * (`composer-mode.tsx`) in this seat, drawn with the native permission
 * selector's visual contract — one seat, one control, and never the host
 * Access mode beside it. Its lifetime must be exactly the ACP-mode verdict's
 * lifetime (see the claim's own note in `index.tsx`).
 */
export const PERMISSION_SEAT_KEY = 'conversation.input.permission'

/**
 * Declared rank of the first occupant we install.
 *
 * Honoured only by a registry that keeps what we declare (a statically composed
 * client, or a future runner that stops rewriting non-chain priorities): it
 * displaces a shipped occupant registering at the default rank 0. Under the
 * desktop runner the rank is overwritten with its own counter — see the module
 * header — which is why the claim verifies ownership instead of trusting this.
 */
export const MODEL_SEAT_PRIORITY = -1

/**
 * Rank of the first occupant the permission claim installs. Same meaning (and
 * same caveat) as {@link MODEL_SEAT_PRIORITY}; see {@link createSeatClaim} for
 * why a declared rank is never trusted as proof of ownership.
 */
export const PERMISSION_SEAT_PRIORITY = -1

/**
 * How many times ONE claim may retake the cell before it stops and says so.
 *
 * Each retake is triggered by evidence (the cell's winner is not ours), so a
 * normal page needs at most one; the cap only bounds a rival that registers in
 * a loop, and reaching it is reported rather than hidden.
 */
export const MAX_SEAT_CLAIMS = 4

/** One live entry in the cell, narrowed to what the claim reads. */
export interface SeatEntry {
  component?: unknown
  options?: { priority?: number; registrant?: string; id?: string; order?: number }
  /** Entry-owned inject face; needed when the claim reuses a shipped occupant. */
  inject?: (...args: unknown[]) => unknown
  /** Locale namespace the occupant's `t` is bound to; needed for the same reuse. */
  locale?: string
}

/** The slot-registry face this module uses (structural: the registry is not a dependency of this bundle). */
export interface SeatSlots {
  inject(key: string, callback: () => (() => void) | Iterable<() => void>): () => void
  /** Returns the entry's disposer (the registry hangs it on the caller's fiber too). */
  register(options: SeatRegisterOptions, component: unknown): () => void
  /** The renderer's winner view per cell; absent on a runtime that does not expose it. */
  entriesOfSlot?(key: string): readonly SeatEntry[]
  /** The declaration probe; absent on a runtime that does not expose it. */
  spec?(key: string): { kind?: string } | undefined
}

/**
 * One registration's options, narrowed to what the claim passes. `inject` is
 * NOT optional in practice — see {@link ModelSeatClaimOptions.inject}.
 */
export interface SeatRegisterOptions {
  name: string
  /** List-slot cell to shadow; omitted for single/keyed registers. */
  id?: string
  /** Display position within the list; only meaningful with `id`. */
  order?: number
  /** Locale namespace the occupant's `t` is bound to. */
  locale?: string
  priority?: number
  /**
   * The session-scoped face factory the renderer calls with the scope binding's
   * key (and the store's actions) before rendering, merging its result into the
   * component's props. A session-scoped occupant that renders conversation
   * chrome without one arrives with only the standard kit — no `acp`, no
   * `faceFor` — and crashes on its first render.
   */
  inject?(sessionId: unknown, actions?: unknown): unknown
}

export interface ModelSeatClaimOptions {
  slots: SeatSlots
  /**
   * The occupant to install into the cell — the ACP base for an ACP-mode
   * conversation. Called once per installed entry and receives whatever props
   * the seat frame hands an entry (the injected face plus the standard kit),
   * so it must be the component itself and not a bound closure over one
   * session's props.
   */
  occupant(): unknown
  /**
   * The inject face every installed entry declares — REQUIRED, and the reason
   * is a failure mode that is silent by construction.
   *
   * `conversation.input.model` is a SESSION-scoped slot. The renderer composes
   * an entry's props as `{ ...standardKit, ...entryInject(sessionId, actions),
   * ...slotInject, ...ownerProps }` (`SessionEntry` → `renderEntry`), so the
   * standard kit alone carries only the framework's own shares (`sessionId`,
   * `useSession`, …). Everything this plugin's occupant reads beyond that —
   * `acp`, `faceFor` — arrives ONLY through the entry's own `inject`.
   *
   * Register without it and the occupant renders with `acp === undefined`. The
   * crash is caught by the slot's error boundary, which reports it as an
   * ABDICATION: the registry retires our entry from its cell for the rest of
   * that registration's life, and the outlet re-projects onto the cell's next
   * survivor — the shipped `ModelSelect`. The native seat is back, the ACP base
   * is gone, and nothing on the gate's side moves: the abdication happens
   * during React's render phase, after `sync()` already verified the cell and
   * reported "held by the ACP base". That is exactly how the base went missing
   * with the diagnostic still claiming it was installed.
   *
   * So this is a required option rather than an optional one: the omission is
   * then a compile error at the single call site instead of a runtime
   * abdication nobody can see.
   */
  inject(sessionId: unknown, actions?: unknown): unknown
  /** Every evaluation reports its verdict here (the gate forwards it to the ACP view's diagnostic line). */
  onDiag?(line: string): void
  maxClaims?: number
}

/**
 * Options for the permission claim. Unlike {@link ModelSeatClaimOptions}, both
 * the occupant and the inject face are OPTIONAL: this claim exists to hold an
 * EMPTY cell, so the defaults express what it is — nothing rendered, nothing
 * injected — and a caller only passes them to customize (the tests do).
 *
 * The default inject still matters: the cell is session-scoped, and an entry
 * without any inject receives only the framework's standard kit. A `null`
 * occupant reads none of it, so an omitted inject is harmless here — whereas
 * omitting one on the model seat is a silent abdication. The asymmetry is
 * deliberate: required where silence hides a failure, defaulted where silence
 * is the correct answer.
 */
export interface PermissionSeatClaimOptions {
  slots: SeatSlots
  /** Optional custom occupant; defaults to a component rendering null. */
  occupant?(): unknown
  /** Optional inject factory; defaults to providing an empty object `{}`. */
  inject?(sessionId: unknown, actions?: unknown): unknown
  /** Every evaluation reports its verdict here (the gate forwards it to the ACP view's diagnostic line). */
  onDiag?(line: string): void
  maxClaims?: number
}

export interface SeatClaimOptions {
  slots: SeatSlots
  slotKey: string
  /**
   * List-slot cell id to hold. Omitted for single/keyed seats; a list slot
   * needs it because its winner view is one entry PER id, not one per slot.
   */
  entryId?: string
  /** Display order for the installed list entry (same cell, so usually the shipped order). */
  order?: number
  /** Locale namespace the installed occupant resolves `t` against. */
  locale?: string
  basePriority: number
  occupant(): unknown
  inject?(sessionId: unknown, actions?: unknown): unknown
  label?: string
  onDiag?(line: string): void
  maxClaims?: number
}

export interface ModelSeatClaim {
  /** Hold or retake the cell; idempotent, so it can run on every gate evaluation. */
  sync(): void
  /** Whether the last verified observation found our entry winning the cell. */
  readonly holding: boolean
  /** Release every entry this claim installed (the gate's stand-down). */
  release(): void
}

/** Where the cell stood, as far as this bundle can tell. */
interface CellView {
  /**
   * `false` while the composer bar has not mounted the seat. `inject` WAITS
   * for the declaration instead of failing, so an undeclared seat and a seat
   * held by someone else both read as "the winner is not ours" through the
   * winner view alone — and only one of them justifies a retake.
   */
  declared: boolean
  /** `false` when the runtime exposes no winner view — ownership cannot be verified there. */
  verified: boolean
  entry?: SeatEntry
}

/**
 * Core generic slot claim engine.
 *
 * Installs and holds an occupant into a single-occupant slot, verifying via
 * `entriesOfSlot` and performing bounded retakes if displaced by later registrations.
 */
export function createSeatClaim(options: SeatClaimOptions): ModelSeatClaim {
  const { slots, slotKey, basePriority, occupant, inject, entryId } = options
  const label = options.label ?? slotKey
  const onDiag = options.onDiag
  const maxClaims = options.maxClaims ?? MAX_SEAT_CLAIMS
  const ours = new Set<unknown>()
  const declared = new Set<number>()
  const installed: Array<() => void> = []
  let retakes = 0
  let holding = false

  const say = (line: string): void => onDiag?.(line)

  const describe = (entry: SeatEntry | undefined): string => {
    if (entry === undefined) return 'no occupant'
    const who = entry.options?.registrant
    const rank = entry.options?.priority
    if (who === undefined && rank === undefined) return 'another entry'
    return `${who ?? 'an unnamed entry'} (rank ${rank ?? 0})`
  }

  const cell = (): CellView => {
    let isDeclared = true
    if (typeof slots.spec === 'function') {
      try { isDeclared = slots.spec(slotKey) !== undefined } catch { isDeclared = false }
    }
    if (typeof slots.entriesOfSlot !== 'function') return { declared: isDeclared, verified: false }
    try {
      const heads = slots.entriesOfSlot(slotKey) ?? []
      // A list slot projects one winner per id, so the cell this claim owns is
      // the head WITH that id — not heads[0], which may be a sibling cell.
      const entry = entryId === undefined ? heads[0] : heads.find(head => head.options?.id === entryId)
      return { declared: isDeclared, verified: true, ...entry === undefined ? {} : { entry } }
    } catch {
      return { declared: isDeclared, verified: false }
    }
  }

  const install = (head: SeatEntry | undefined): boolean => {
    const base = installed.length === 0 ? basePriority : basePriority - 1 - retakes
    let rank = Math.min((head?.options?.priority ?? 0) - 1, base)
    while (declared.has(rank)) rank -= 1
    const component = (props: unknown): unknown => {
      const target = occupant() as (p: unknown) => unknown
      return target(props)
    }
    ours.add(component)
    declared.add(rank)
    try {
      installed.push(slots.inject(slotKey, () => slots.register({
        name: slotKey,
        ...(entryId === undefined ? {} : { id: entryId }),
        ...(options.order === undefined ? {} : { order: options.order }),
        ...(options.locale === undefined ? {} : { locale: options.locale }),
        priority: rank,
        ...(inject ? { inject } : {}),
      }, component)))
      return true
    } catch (error) {
      ours.delete(component)
      declared.delete(rank)
      say(`${label}: registration failed (${error instanceof Error ? error.message : String(error)})`)
      return false
    }
  }

  return {
    get holding(): boolean { return holding },
    sync(): void {
      if (installed.length === 0 && !install(undefined)) return
      const view = cell()
      if (!view.declared) {
        holding = false
        say(`${slotKey}: waiting for the host to declare the seat`)
        return
      }
      if (!view.verified) {
        holding = true
        say(`${slotKey}: occupied (ownership is not verifiable on this runtime)`)
        return
      }
      if (ours.has(view.entry?.component)) {
        holding = true
        say(`${slotKey}: held by the ACP base${retakes === 0 ? '' : ` (retook it ${retakes}×)`}`)
        return
      }
      const incumbent = view
      if (retakes >= maxClaims) {
        holding = false
        say(`${slotKey}: taken by ${describe(incumbent.entry)} — gave up after ${maxClaims} retakes`)
        return
      }
      retakes += 1
      if (!install(incumbent.entry)) return
      const settled = cell()
      if (settled.verified && ours.has(settled.entry?.component)) {
        holding = true
        say(`${slotKey}: retook it from ${describe(incumbent.entry)} (retake ${retakes})`)
        return
      }
      holding = false
      say(`${slotKey}: still held by ${describe(settled.entry ?? incumbent.entry)} after retake ${retakes}`)
    },
    release(): void {
      while (installed.length > 0) {
        try { installed.pop()?.() } catch {}
      }
      ours.clear()
      declared.clear()
      retakes = 0
      holding = false
    },
  }
}

/**
 * Take and hold the composer's model seat for one ACP-mode spell.
 *
 * Lifecycle: the gate creates a claim when the staged conversation enters ACP
 * mode, calls `sync()` on every evaluation (store mutation, session-list
 * notification, preset frame, and any change to the cell itself), and calls
 * `release()` when the conversation leaves ACP mode or the gate tears down.
 */
export function createModelSeatClaim(options: ModelSeatClaimOptions): ModelSeatClaim {
  return createSeatClaim({
    slots: options.slots,
    slotKey: MODEL_SEAT_KEY,
    basePriority: MODEL_SEAT_PRIORITY,
    occupant: options.occupant,
    inject: options.inject,
    label: 'model seat',
    onDiag: options.onDiag,
    maxClaims: options.maxClaims,
  })
}

/** Null placeholder component for blanking a slot. */
const BlankSlotOccupant = (): null => null

/** Empty inject face provider for slots that require an inject definition. */
const emptyInject = (): Record<string, never> => ({})

/**
 * Take and hold the composer's permission seat for one ACP-mode spell.
 *
 * Same lifecycle as {@link createModelSeatClaim} — created when the staged
 * conversation enters ACP mode, `sync()`ed on every gate evaluation,
 * `release()`d the instant it leaves. Production installs the agent-mode
 * control as the occupant (`index.tsx`); the default `null` occupant remains
 * for callers that only need the host Access mode suppressed. A permission
 * claim that outlives its
 * reason does not render an obvious wrong thing on an ACP conversation; it
 * silently removes a control from ordinary ones, and every path through the
 * gate that cannot confirm the verdict releases it.
 */
export function createPermissionSeatClaim(options: PermissionSeatClaimOptions): ModelSeatClaim {
  return createSeatClaim({
    slots: options.slots,
    slotKey: PERMISSION_SEAT_KEY,
    basePriority: PERMISSION_SEAT_PRIORITY,
    occupant: options.occupant ?? (() => BlankSlotOccupant),
    inject: options.inject ?? emptyInject,
    label: 'permission seat',
    onDiag: options.onDiag,
    maxClaims: options.maxClaims,
  })
}
