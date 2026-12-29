/**
 * ACP protocol auto-negotiation orchestration, kept out of `agent-bridge.ts`
 * (line-ratchet warning band) so the bridge only supplies wiring callbacks.
 *
 * Default stays ACP v1. Only genuine v2-only signals (v2/protocol-version error
 * text, or Method Not Found on the actual initialize/session/new/session/load
 * negotiation phases) trigger one restart over ACP v2. Inner probe/admin
 * failures never qualify on bare -32601. Switching refuses to tear down a
 * bridge with live sessions; concurrent callers share one in-flight restart.
 */
import { isAcpV2OnlyFailure, type AcpProtocolPhase } from '../impl.ts'

export interface AcpNegotiationContext {
  /** Stable per-bridge key so concurrent callers wait for one shared upgrade. */
  owner?: object
  /** Session-phase classifier mode (defaults to `session-new`). */
  phase?: AcpProtocolPhase
  /** True when this agent is declared by preset or already has a v2 hint. */
  isV2(): boolean
  /** True only for a built-in preset tagged `acpProtocol: 'v2'`. */
  declaredV2(): boolean
  mark(): void
  claim(): void
  /** Returns whether the shared hint was cleared (false when another bridge owns it). */
  unmark(): boolean
  /** A live-session-free bridge may be restarted on the other protocol. */
  canSwitch(): boolean
  /** Drop the current connection/process and reset bridge state for a fresh start. */
  reset(): void
  /** Ensure a fresh connection is ready (used after a session-phase rejection). */
  restart(): Promise<void>
}

export interface AcpSpawnNegotiationContext extends AcpNegotiationContext {
  setStarting(): void
  initProtocolVersion(): unknown
}

const upgrading = new WeakMap<object, Promise<void>>()

/** Retry one session-phase operation once over ACP v2 after a v2-only v1 rejection. */
export async function runWithAcpV2Retry<T>(ctx: AcpNegotiationContext, work: () => Promise<T>): Promise<T> {
  const wasV2 = ctx.isV2()
  try {
    return await work()
  } catch (error) {
    const key = ctx.owner
    const flight = key === undefined ? undefined : upgrading.get(key)
    const v2Signal = isAcpV2OnlyFailure(error, ctx.phase ?? 'session-new')
    // A concurrent first session may lose its v1 connection to another caller's
    // upgrade (connection-closed / unreachable); join that shared flight instead
    // of surfacing a spurious failure.
    if ((!v2Signal && flight === undefined) || (wasV2 && ctx.isV2())) throw error
    if (ctx.isV2()) {
      if (flight !== undefined) await flight
      if (wasV2) throw error
      ctx.claim()
      return await work()
    }
    if (!ctx.canSwitch()) throw error
    ctx.mark()
    ctx.reset()
    const restarting = ctx.restart().then(() => {
      ctx.claim()
    }, error2 => {
      ctx.unmark()
      throw error2
    }).finally(() => {
      if (key !== undefined && upgrading.get(key) === restarting) upgrading.delete(key)
    })
    if (key !== undefined) upgrading.set(key, restarting)
    await restarting
    return await work()
  }
}

/** Start once on v1 (or the declared/remembered v2), retrying over the other protocol when needed. */
export async function runWithAcpV2SpawnNegotiation(
  ctx: AcpSpawnNegotiationContext,
  epoch: number,
  spawn: (epoch: number) => Promise<void>,
): Promise<void> {
  try {
    await spawn(epoch)
    if (ctx.initProtocolVersion() === 2 && ctx.isV2()) {
      ctx.claim()
      return
    }
    if (ctx.initProtocolVersion() !== 2 || ctx.isV2()) return
  } catch (error) {
    if (ctx.isV2() && !ctx.declaredV2()) {
      // A remembered hint can be stale (binary replaced by a v1-only build):
      // drop this bridge's ownership and fall back to a v1 start once.
      if (!ctx.unmark()) throw error
      ctx.reset()
      ctx.setStarting()
      await spawn(epoch)
      return
    }
    if (ctx.isV2() || !isAcpV2OnlyFailure(error, 'initialize')) throw error
  }
  ctx.mark()
  ctx.reset()
  ctx.setStarting()
  try {
    await spawn(epoch)
    ctx.claim()
  } catch (error) {
    ctx.unmark()
    throw error
  }
}
