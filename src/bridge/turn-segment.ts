/**
 * The shapes the turn state machine passes around: one driver step's stream
 * segment and the two unions a turn closes with.
 *
 * They live outside `turn-stream.ts` so the background services (detached-worker
 * hold, ambient wait) can name a segment and a closing outcome without a
 * type-only import back into the controller module: the dependency graph stays
 * one-way (services → these types), and no service ever imports the class that
 * owns the state.
 */
import type { AcpToolCallSnapshot, AcpTurnUsage, CompactionEnvelopeFilter } from '../impl.ts'
import type { StreamChunk } from '../protocol.ts'
import type { AsyncQueue } from './async-queue.ts'

/**
 * One driver step's stream: its own chunk queue and block state. A turn is
 * MANY segments when it carries tool calls — each segment ends where a tool
 * card should sit as the LAST block of the settled assistant message, so the
 * host loop executes the card between two assistant messages exactly like a
 * native multi-step turn (see docs/acp-convergence.md §1.7).
 */
export interface SegmentState {
  queue: AsyncQueue<StreamChunk>
  /** Block index within THIS segment (the host accumulator is per-stream-call). */
  index: number
  activeType: 'reasoning' | 'text' | 'tool-call' | null
  activeText: string
  /** Streaming stripper for CodeBuddy's compaction envelope (message chunks only). */
  envelope?: CompactionEnvelopeFilter
  /** UTF-16 units of this segment's text and reasoning chunks (the usage estimate). */
  outputChars: number
  /** The open tool-call block's snapshot, while `activeType === 'tool-call'`. */
  activeToolCall: AcpToolCallSnapshot | undefined
  /** Whether this segment opened at least one tool-call block. */
  hasCard: boolean
  /**
   * The segment belongs to an ambient wait: the agent folded our prompt into a
   * background drain it started itself. Tool traffic is recorded (so the
   * transcript and any parked tool-output waiter get it) but opens NO card —
   * a card would make the host loop execute a tool for a turn whose answer has
   * not even started streaming yet.
   */
  ambient: boolean
  /**
   * Whether this segment's open card was settled early (see
   * `settleOpenCard`), and the `argsRaw` snapshot last sent in `block-end`.
   * Later restatements refresh `block-end` on a throttled window so the host's
   * preparing row stays current without emitting post-seal deltas.
   */
  cardSettled: boolean
  settledArgsRaw: string
  finished: boolean
}

/** How one segment's stream ends, in `StreamChunk.finish` terms. */
export type SegmentFinishReason =
  | { kind: 'stop' }
  | { kind: 'aborted'; failure?: { message: string; code: string } }
  | { kind: 'error'; failure?: { message: string; code: string } }

/** Why a turn ended, as seen by {@link TurnStreamController.settle}. */
export type TurnSettle =
  | { kind: 'stop'; stopReason: string; refusal?: string; usage?: AcpTurnUsage }
  | { kind: 'cancelled'; usage?: AcpTurnUsage }
  | { kind: 'error'; message: string; code?: string; errorKind?: 'quota' | 'auth' }
