/**
 * The `/acp` RPC face: session creation, the prompt turn loop, cancel / close,
 * mode / config writes, permission answers and the read-only transcript /
 * session views. The chat plane (`streamPrompt`) and the session start /
 * resume / stalled-reclaim flows stay on the manager; every capability this
 * cluster needs arrives through {@link BridgeRpcHost}, so this module never
 * imports `manager.ts` or `bridge.ts`. The manager keeps same-named delegates.
 */
import { realpathSync } from 'node:fs'
import type { ContentBlock } from '@agentclientprotocol/sdk'
import type { EventHub } from '../impl.ts'
import { AcpError, randomUUID, resolveSessionCwd } from '../impl.ts'
import type { AcpDelegatePolicy, AcpStartSessionOpts, ElicitationOutcome, PermissionAnswersInput } from '../protocol.ts'
import type { BridgeRegistryService } from './bridge-registry-service.ts'
import { describeError } from './errors.ts'
import { agentAcceptsImagePrompt } from './doubao-image-input.ts'
import { isSingleSessionProtocolAgent, type BridgeScope } from './identity.ts'
import type { SessionRegistryService } from './session-registry-service.ts'
import { agentRefusalDetail, clearSessionRefusals, snapshot } from './shape.ts'
import {
  applyRefusalFailure,
  plainErrorOf,
  resolveAgyTurnFailureFromRejection,
  resolveAgyTurnFailureFromResponse,
  sampleAgyDbBaseline,
  type AgyStoreContext,
} from './agy-failure.ts'
import { looksLikeAgyAuthExpiredReply } from './agy-session-db.ts'
import { chunkTextOf } from './turn-facts.ts'
import { hasPromptSlot, lifecycleOf } from './session-lifecycle.ts'
import { sessionClosedEvent } from './session-events.ts'
import type { LiveSession } from './turn-stream.ts'
import type { TurnWatchdogService } from './turn-watchdog-service.ts'
import type { AdvisorAcpSessionRestore } from './advisor-acp-session.ts'

/**
 * The manager capabilities this service leans on. Every member is a value or
 * an already-built sibling service, except the stalled-turn reclaim, which
 * stays on the manager because the chat plane runs the same reclaim before
 * its own acquisition.
 */
export interface BridgeRpcHost {
  /** The host event stream the turn and session frames are published on. */
  readonly hub: EventHub
  /** The process table: lookup, resume, prune and the bridge map itself. */
  readonly bridgeRegistry: BridgeRegistryService
  /** The turn-stream index and the stall watchdog's scan timer. */
  readonly watchdog: TurnWatchdogService
  /** The chat-session registry whose records a close drops. */
  readonly registry: SessionRegistryService
  /**
   * Take the agent process back from a turn the stall watchdog abandoned,
   * BEFORE the next prompt is sent (see `BridgeManager.prepareStalledSession`).
   */
  prepareStalledSession(session: LiveSession): Promise<{ ok: true; reset?: boolean } | { ok: false; message: string }>
  /** Resolve Antigravity store identity/root for DB-backed failure recovery. */
  agyStoreContext?(agentId: string): AgyStoreContext
  /** Clear the agent's last-login record after an auth-classified failure. */
  clearLastAuth?(agentId: string): void
  /**
   * Record that a prompt answered without an auth refusal (the login
   * surface's strongest evidence — see `AuthService.noteAuthState`).
   * Optional like `clearLastAuth`: a host without the auth service simply
   * never observes the state on this plane.
   */
  noteAuthenticated?(agentId: string): void
}

/** The `/acp` RPC surface of the bridge (routed by `dispatchRpc` in `impl.ts`). */
export class BridgeRpcService {
  constructor(private readonly host: BridgeRpcHost) {}

  async startSession(agentId: string, cwd: string | undefined, opts?: AcpStartSessionOpts): Promise<{ sessionId: string; cwd: string }> {
    // A1: an `/acp` session gets its own process. The token is only the bridge
    // key; later lookups find the session by the id it was registered with.
    // The definition decides (the binary limits the process, not the id); an
    // unknown id falls through to the shared slot and `bridgeFor` throws.
    const def = this.host.bridgeRegistry.defOf(agentId)
    const scope: BridgeScope = opts?.assistantScope === true
      ? { kind: 'assistant' }
      : isSingleSessionProtocolAgent(def ?? { id: agentId })
        ? { kind: 'ephemeral', token: randomUUID() }
        : { kind: 'agent' }
    if (opts === undefined) {
      // The legacy `/acp` path, verbatim: roots-only fence inside openSession,
      // no spawn alignment. `cwd` is additive on the answer (the resolved
      // session directory), never a behaviour change.
      const session = await this.host.bridgeRegistry.bridgeFor(agentId, scope).createSession(cwd)
      return { sessionId: session.sessionId, cwd: session.cwd }
    }
    // The delegated path (plan §3): validate BEFORE any spawn — `bridgeFor` is
    // pure bookkeeping, so a refused cwd (`cwd_denied` / `bad_cwd` / `no_cwd`,
    // thrown verbatim for the delegate layer to wrap with the agent id) never
    // starts a throwaway process. The extra roots are the CALLING session's
    // workspace (user-picked, the chat path's same authorization); the fence
    // itself is unchanged. `alignSpawnCwd` then runs the agent PROCESS in the
    // validated directory — agents like codebuddy fix their workspace at spawn.
    const bridge = this.host.bridgeRegistry.bridgeFor(agentId, scope)
    const extraRoots = opts.extraRoots ?? []
    const resolved = resolveSessionCwd(bridge.def, cwd, p => realpathSync(p), extraRoots)
    const sessionMeta = {
      ...(opts.hidden === true ? { hidden: true } : {}),
      ...(opts.alignSpawnCwd === true ? { alignSpawnCwd: true } : {}),
    }
    const session = await bridge.createSession(
      resolved,
      extraRoots,
      opts.alignSpawnCwd === true ? resolved : undefined,
      Object.keys(sessionMeta).length === 0 ? undefined : sessionMeta,
    )
    return { sessionId: session.sessionId, cwd: session.cwd }
  }

  async prompt(sessionId: string, prompt: string | ContentBlock[]): Promise<{ turnId: string }> {
    let located = await this.host.bridgeRegistry.locateOrResume(sessionId)
    // The watchdog abandoned a previous turn here and the agent may still be
    // holding its prompt slot on the old process: reclaim BEFORE sending, or
    // this message queues behind a turn that will never answer.
    if (located.session.orphanPromptTurnSeq !== undefined) {
      const prepared = await this.host.prepareStalledSession(located.session)
      if (!prepared.ok) throw new AcpError('agent_unresponsive', prepared.message)
      // Without `session/load` there is nothing to re-locate: the record was
      // dropped on purpose, and "/acp" has no conversation to recreate it from.
      // Re-locating anyway would surface a misleading `unknown_session`.
      if (prepared.reset === true) {
        throw new AcpError('session_reset', `acp: agent "${located.session.agentId}" does not support session resume; start a new session`)
      }
      // A resumable reclaim released the record: re-locate what is live now.
      located = await this.host.bridgeRegistry.locateOrResume(sessionId)
    }
    const { bridge, session } = located
    // The agent prompt slot is SHARED with chat turns: `running` alone misses
    // a chat turn whose cancellation already released it (`running` false,
    // the prompt slot still naming the agent-side turn), and a live chat
    // controller means a continuation step may resume the SAME agent turn.
    // A controller that already SETTLED (kept only so its card's continuation
    // can still stream) has given the agent slot back: `/acp` may use it, and
    // advancing `turnSeq` retires it — the behaviour the stale-controller
    // watchdog case pins.
    const chatController = session.turnController
    if (session.running
      || hasPromptSlot(session)
      || (chatController !== undefined && !chatController.stale && !chatController.hasSettled)) {
      throw new AcpError('turn_in_flight', 'acp: this session already has a prompt in flight')
    }

    const blocks: ContentBlock[] = typeof prompt === 'string'
      ? [{ type: 'text', text: prompt }]
      : prompt

    if (blocks.length === 0) {
      throw new AcpError('empty_prompt', 'acp: prompt cannot be empty')
    }

    const hasImages = blocks.some(b => b.type === 'image')
    if (hasImages && !agentAcceptsImagePrompt(bridge)) {
      throw new AcpError('image_unsupported', `acp: agent "${bridge.def.id}" does not support image input`)
    }

    // Claim the SAME slot the chat path claims (`claimTurn` + `beginTurn`): an
    // `/acp` turn in flight must make the next chat prompt wait, and vice
    // versa. The settler is idempotent and generation-guarded; the turn still
    // ends through `turn/end` below, so chat and RPC turns share one gate
    // without sharing a stream controller. The generation advances BEFORE the
    // slot is claimed: the slot carries it, and a superseded settler compares.
    session.running = true
    session.turnSeq += 1
    const endTurn = bridge.beginTurn(session)
    const turnGen = session.turnSeq
    session.lastAgentActivityAt = Date.now()
    session.activeToolCalls.clear()
    // A new turn owns the session from here: any reclaim marker named an
    // earlier generation and must not suppress THIS turn's settle.
    session.reclaimedTurnSeq = undefined
    // This prompt consumes Antigravity's backlog flush on the RAW face (no
    // controller folds it): the committed echo guard's one replay chance is
    // spent here, so retire it — a dead key must not swallow the next chat
    // turn's real answer. The transcript still shows the replay. If runPrompt
    // later refuses and the flush never happened, the record is NOT restored:
    // a visible duplicate beats a dead key silently eating an answer.
    session.lateEcho = undefined
    this.host.watchdog.armStallTimer()
    const turnId = randomUUID()
    const promptText = typeof prompt === 'string'
      ? prompt
      : blocks.filter(b => b.type === 'text').map(b => (b as { text: string }).text).join('\n')
    this.host.hub.broadcast({ type: 'turn/start', sessionId, turnId, text: promptText })
    const startSeq = session.transcript.head
    const agyBaseline = this.host.agyStoreContext === undefined
      ? undefined
      : sampleAgyDbBaseline(this.host.agyStoreContext(session.agentId), session.acpSessionId)
    void bridge.runPrompt(session, blocks, turnId, turnGen)
      .then(result => {
        if (session.reclaimedTurnSeq === turnGen) {
          session.reclaimedTurnSeq = undefined
          return
        }
        if (session.turnSeq !== turnGen) return
        this.clearOrphanPrompt(session, turnGen)
        const turnEntries = session.transcript.since(startSeq)
        const hadVisibleReply = turnEntries.some(entry => {
          const kind = (entry.update as { sessionUpdate?: unknown }).sessionUpdate
          return kind === 'agent_message_chunk' || kind === 'agent_thought_chunk' || kind === 'tool_call'
        })
        let shouldInspectDb = result.stopReason !== 'cancelled' && !hadVisibleReply
        if (result.stopReason !== 'cancelled' && hadVisibleReply) {
          let replyText = ''
          for (const entry of turnEntries) {
            const update = entry.update as { sessionUpdate?: unknown; content?: unknown }
            if (update.sessionUpdate !== 'agent_message_chunk') continue
            replyText += chunkTextOf(update.content)
            if (replyText.length > 264) break
          }
          shouldInspectDb = looksLikeAgyAuthExpiredReply(replyText)
        }
        const resolved = resolveAgyTurnFailureFromResponse(
          session.agentId,
          agyBaseline,
          result,
          shouldInspectDb,
          this.host.hub,
        )
        const refusal = applyRefusalFailure(resolved, session, this.host.hub, id => this.host.clearLastAuth?.(id))
        if (refusal === undefined) clearSessionRefusals(this.host.hub, session)
        // The chat plane's twin: an answered `/acp` prompt is login
        // evidence too (the manager's `streamPrompt` branch notes it the
        // same way). A generic error settles below without noting — it
        // says nothing about credentials either way — and neither does a
        // cancelled turn (the user stopped it; no credential was proven).
        if (refusal === undefined && resolved?.kind !== 'error' && result.stopReason !== 'cancelled') this.host.noteAuthenticated?.(session.agentId)
        endTurn()
        session.running = false
        if (refusal !== undefined) {
          this.host.hub.broadcast({ type: 'turn/end', sessionId, turnId, error: refusal.turnError, errorKind: refusal.errorKind })
        } else if (resolved?.kind === 'error') {
          this.host.hub.broadcast({ type: 'turn/end', sessionId, turnId, error: resolved.message })
        } else {
          this.host.hub.broadcast({ type: 'turn/end', sessionId, turnId, stopReason: result.stopReason })
        }
      })
      .catch((error: unknown) => {
        if (session.reclaimedTurnSeq === turnGen) {
          session.reclaimedTurnSeq = undefined
          return
        }
        if (session.turnSeq !== turnGen) return
        if (lifecycleOf(session) !== 'live') {
          this.clearOrphanPrompt(session, turnGen)
          return
        }
        this.clearOrphanPrompt(session, turnGen)
        const failure = resolveAgyTurnFailureFromRejection(session.agentId, agyBaseline, error, this.host.hub)
        const refusalFailure = applyRefusalFailure(failure, session, this.host.hub, id => this.host.clearLastAuth?.(id))
        endTurn()
        session.running = false
        this.host.hub.broadcast({
          type: 'turn/end',
          sessionId,
          turnId,
          error: refusalFailure !== undefined ? refusalFailure.turnError : plainErrorOf(failure).message,
          ...(refusalFailure !== undefined ? { errorKind: refusalFailure.errorKind } : {}),
        })
      })
      // Every outcome — normal answer, failure, reclaim early-return, or a
      // close's rejection — releases the shared prompt slot exactly once.
      .finally(() => { endTurn() })
    return { turnId }
  }

  /** Bring a parked hidden advisor session live (session/load) without starting a turn. */
  async ensureLive(sessionId: string, restore?: AdvisorAcpSessionRestore): Promise<void> {
    await this.host.bridgeRegistry.ensureAdvisorSessionLive(sessionId, restore)
  }

  /** The late answer landed (or failed): the turn is no longer an orphan. */
  clearOrphanPrompt(session: LiveSession, turnGen: number): void {
    if (session.orphanPromptTurnSeq === turnGen) session.orphanPromptTurnSeq = undefined
  }

  async cancel(sessionId: string): Promise<void> {
    const live = this.host.bridgeRegistry.tryLocate(sessionId)
    if (live === undefined) return // released/stale session: nothing to cancel
    await live.bridge.cancel(live.session)
  }

  async closeSession(sessionId: string): Promise<void> {
    // The turn stream of this session dies with it: a continuation step that
    // is already on its way must not resume a closed session.
    this.host.watchdog.disposeTurnStreamsOf(controller => controller.session.sessionId === sessionId)
    const live = this.host.bridgeRegistry.tryLocate(sessionId)
    if (live !== undefined) {
      await live.bridge.closeSession(live.session, 'closed')
      this.host.registry.forgetDshSession(sessionId)
      const key = this.host.bridgeRegistry.keyOfBridge(live.bridge)
      if (key !== undefined) this.host.bridgeRegistry.pruneBridge(key)
      return
    }
    // A released session has no process left to close; just drop the record.
    for (const [key, bridge] of this.host.bridgeRegistry.bridges) {
      const released = bridge.hasReleased(sessionId)
      if (released === undefined) continue
      if (bridge.dropReleased(sessionId)) {
        this.host.hub.broadcast(sessionClosedEvent({ sessionId, dshSessionId: released.dshSessionId }, 'closed'))
        this.host.bridgeRegistry.pruneBridge(key)
        return
      }
    }
    throw new AcpError('unknown_session', `acp: no live session ${sessionId}`)
  }

  /** Delegation-only session policy (`LiveSession.permissionPolicy`); set before the first prompt, no RPC face of its own. */
  setPermissionPolicy(sessionId: string, policy: AcpDelegatePolicy): void {
    const live = this.host.bridgeRegistry.tryLocate(sessionId)
    if (live === undefined) throw new AcpError('unknown_session', `acp: no live session ${sessionId}`)
    live.session.permissionPolicy = policy
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    const { bridge, session } = await this.host.bridgeRegistry.locateOrResume(sessionId)
    await bridge.setMode(session, modeId)
  }

  async setConfigOption(sessionId: string, configId: string, value: string | boolean): Promise<void> {
    const { bridge, session } = await this.host.bridgeRegistry.locateOrResume(sessionId)
    await bridge.setConfigOption(session, configId, value)
  }

  /**
   * Answer one pending permission ask.
   *
   * Async because a CodeBuddy question's answer is NOT an `optionId`: it has to
   * reach the agent over a private extension method BEFORE the ledger entry is
   * settled, or a failed delivery would look like a delivered answer. The
   * bridge owns both the connection and the ledger, so it does the send; this
   * method only routes to the bridge holding the ask.
   */
  async respondPermission(requestId: string, optionId: string | undefined, answers?: PermissionAnswersInput): Promise<void> {
    if (answers !== undefined) {
      // A structured answer needs the bridge's CONNECTION, so it cannot go
      // through `respondInBridges` (which reports "done" synchronously).
      for (const bridge of this.host.bridgeRegistry.bridges.values()) {
        if (!bridge.permissions.has(requestId)) continue
        await bridge.respondCodebuddyQuestion(requestId, answers)
        return
      }
      throw new AcpError('unknown_request', `acp: no pending permission ${requestId}`)
    }
    for (const bridge of this.host.bridgeRegistry.bridges.values()) {
      if (!bridge.permissions.has(requestId)) continue
      if (bridge.permissions.pendingOf(requestId)?.questions === undefined) break
      // A question's approval options are NOT answers: settling one as
      // `selected` would grant `allow` and make the agent believe the user
      // declined to answer. Only `answers` can settle a structured ask, so an
      // `optionId` here is a caller bug.
      if (optionId !== undefined) {
        throw new AcpError('bad_payload', 'acp: a question must be answered with `answers`, not `optionId`')
      }
      // Cancellation IS legal (it is the card's 取消 button), but not while an
      // answer is mid-delivery: that answer has already left for the agent, so
      // settling the ledger as cancelled would hide the card and tell the
      // conversation "cancelled" while the agent acts on the answer it got.
      if (bridge.isAnswering(requestId)) {
        throw new AcpError('unknown_request', 'acp: this answer is already on its way to the agent')
      }
      break
    }
    this.respondInBridges(requestId, 'permission', bridge => {
      if (!bridge.permissions.has(requestId)) return false
      bridge.permissions.respond(requestId, optionId === undefined ? { outcome: 'cancelled' } : { outcome: 'selected', optionId })
      return true
    })
  }

  respondElicitation(requestId: string, outcome: ElicitationOutcome): void {
    this.respondInBridges(requestId, 'elicitation', bridge => {
      if (!bridge.elicitations.has(requestId)) return false
      bridge.elicitations.respond(requestId, outcome)
      return true
    })
  }

  private respondInBridges(
    requestId: string,
    kind: string,
    tryRespond: (bridge: import('./agent-bridge.ts').AgentBridge) => boolean,
  ): void {
    for (const bridge of this.host.bridgeRegistry.bridges.values()) {
      if (tryRespond(bridge)) return
    }
    throw new AcpError('unknown_request', `acp: no pending ${kind} ${requestId}`)
  }

  transcript(sessionId: string, afterSeq: number | undefined): { session: unknown; entries: Array<{ seq: number; update: unknown }> } {
    const live = this.host.bridgeRegistry.tryLocate(sessionId)
    if (live !== undefined) {
      return { session: snapshot(live.session), entries: live.session.transcript.since(afterSeq ?? 0) }
    }
    // A released session still serves its pre-crash transcript for viewing.
    for (const bridge of this.host.bridgeRegistry.bridges.values()) {
      const released = bridge.hasReleased(sessionId)
      if (released !== undefined) {
        return { session: snapshot(released), entries: released.transcript.since(afterSeq ?? 0) }
      }
    }
    throw new AcpError('unknown_session', `acp: no live session ${sessionId}`)
  }

  /** Highest transcript seq right now, for an attempt to ignore replay/older entries. */
  transcriptHead(sessionId: string): number {
    const live = this.host.bridgeRegistry.tryLocate(sessionId)
    if (live !== undefined) return live.session.transcript.head
    for (const bridge of this.host.bridgeRegistry.bridges.values()) {
      const released = bridge.hasReleased(sessionId)
      if (released !== undefined) return released.transcript.head
    }
    throw new AcpError('unknown_session', `acp: no live session ${sessionId}`)
  }

  sessions(): unknown[] {
    const visible = (list: LiveSession[]): LiveSession[] => list.filter(session => session.hidden !== true)
    return [...this.host.bridgeRegistry.bridges.values()].flatMap(b => [...visible(b.sessionList), ...visible(b.releasedList)].map(snapshot))
  }
}
