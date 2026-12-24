/**
 * The NTR branch button (slot `conversation.chat.assistant-actions`): in an
 * ACP conversation this is the ONLY branch entry — the host's like / dislike /
 * branch icons are hidden under `html[data-ntr-acp]` (see acp-ui.tsx), and
 * this button takes the host branch's place with the same icon, size and
 * row position (order 20, after the hidden feedback entry's order 10).
 *
 * Clicking runs the two-stage branch: the host forks the DSH session tree
 * first (`uiWorkspace.forkSession` or `sessions.fork`, with `atSeq` for
 * history branches), then the plugin adopts the ACP side
 * (`session/chat-fork-adopt` → native `session/fork` with server fallback, or
 * portable first-turn history handoff).
 *
 * Availability is `forkStateOf` over facts the button reads from others: the
 * row's `fork` verdict, the SSE running flag, the host-fork probe, the DOM
 * tail flags (`data-actions-reveal === "always"` and the host branch button's
 * `data-unavailable`), and `resolveForkAtSeq` for non-tail turns (fail-closed
 * without a cut seq).
 */

import { useLayoutEffect, useRef, useState } from 'react'
import type { ComponentType } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import { useUi } from './acp-ui.tsx'
import type { AcpChatInjected, AcpHostForkFace } from './acp-ui.tsx'
import { forkStateOf, isForkStateReady } from './store.ts'
import type { ChatForkState } from './store.ts'
import type { ForkHandoffReason } from '../protocol.ts'

/**
 * Resolves the host's branching primitive: `uiWorkspace.forkSession` when
 * present (places the child beside its parent in the sidebar, forwards
 * `atSeq` via the third options argument), else `sessions.fork` bound to
 * `sessionsService`. Returns `undefined` when neither is available.
 */
export function resolveHostFork(sessionsService: unknown, workspaceService?: unknown): AcpHostForkFace | undefined {
  try {
    const workspace = workspaceService as {
      forkSession?: (
        sessionId: string,
        onCreated?: (childId: string) => void,
        options?: { atSeq?: number },
      ) => Promise<unknown>
    } | null | undefined
    const forkSession = workspace?.forkSession
    if (typeof forkSession === 'function') {
      return {
        fork: options => forkSession.call(
          workspace,
          options.sessionId,
          undefined,
          options.atSeq === undefined ? undefined : { atSeq: options.atSeq },
        ),
      }
    }
    const sessions = sessionsService as {
      fork?: (options: { sessionId: string; increaseTitle?: boolean; atSeq?: number }) => Promise<unknown>
    } | null | undefined
    const fork = sessions?.fork
    return typeof fork === 'function'
      ? {
          fork: options => fork.call(sessions, {
            sessionId: options.sessionId,
            increaseTitle: options.increaseTitle,
            ...(options.atSeq === undefined ? {} : { atSeq: options.atSeq }),
          }),
        }
      : undefined
  } catch {
    return undefined
  }
}

/**
 * The host's own branch-button icon, picked per host generation. The icon
 * exports MOVED between shipped hosts — desktop 0.2.1-rc.2 has
 * `IconBranchOutlineRegular` / `…Medium` but NOT `…16`, newer packages export
 * `…16` — and a hard import of one name compiles to a plain property read
 * (`primitives.IconBranchOutline16`), so the missing export is `undefined`
 * and `<undefined />` throws "Element type is invalid". The slot's error
 * boundary then abdicates the whole entry: no button, no tooltip, nothing in
 * any log — the exact silent disappearance this picker exists to prevent.
 * Rendering the button never depends on the icon: with all three absent the
 * click still works, only the 28px glyph is missing.
 */
export function branchIconOf(source: Record<string, unknown>): ComponentType<Record<string, never>> | undefined {
  return (source.IconBranchOutline16 ?? source.IconBranchOutlineRegular ?? source.IconBranchOutlineMedium) as
    | ComponentType<Record<string, never>>
    | undefined
}
const BranchIcon = branchIconOf(primitives as unknown as Record<string, unknown>)
/** What the label reads for each state (zh / en pairs, per the plan's §D4). */
function tooltipFor(state: ChatForkState, label: (zh: string, en: string) => string): string {
  switch (state) {
    case 'ready': return label('在新对话中分支（继承完整会话上下文）', 'Branch into a new conversation (full session context)')
    case 'readyHistory': return label('从此回复分支（基于历史上下文新开会话）', 'Branch from this reply (new session with history context)')
    case 'readyUnsupported': return label('在新对话中分支（基于历史上下文新开会话）', 'Branch into a new conversation (new session with history context)')
    case 'readyReleased': return label('在新对话中分支（会话已休眠，基于历史上下文新开会话）', 'Branch into a new conversation (session parked; new session with history context)')
    case 'busy': return label('当前轮次结束后才能分叉', 'Wait for the current turn to finish')
    case 'notTail': return label('仅可从已完成轮次的最后一条消息分支', 'Available only on the last message of a completed turn')
    case 'hostUnavailable': return label('当前宿主不提供分叉', 'This host does not support branching')
  }
}

/**
 * Exact `message.branch` aria-labels shipped by `@deepseek-ai/dsh-client-ui-chat`
 * across host locales (zh, en, ja, es, fr, de, ru, pt; ru renamed in 0.4.0).
 * Shared between the tail-readiness DOM lookup and the probe in `index.tsx`.
 */
export const HOST_BRANCH_LABELS = [
  '在新对话中分支',
  'Branch into a new conversation',
  '新しい会話に分岐',
  'Pasar a una nueva conversación',
  'Lancez-vous dans une nouvelle conversation',
  'Verzweigen Sie in ein neues Gespräch',
  'Перейти к новому разговору',
  'Ответвить в новый диалог',
  'Ramifique para uma nova conversa',
] as const

/**
 * Exact `action.like` aria-labels shipped by `@deepseek-ai/dsh-client-ui-message-feedback`
 * across all 8 host locales (note `es` ships lowercase `"buena respuesta"`).
 */
export const HOST_LIKE_LABELS = [
  '好的回答',
  'Good response',
  '良い回答',
  'buena respuesta',
  'Bonne réponse',
  'Gute Resonanz',
  'Хороший ответ',
  'Boa resposta',
] as const

const HOST_BRANCH_SELECTOR = HOST_BRANCH_LABELS
  .map(label => `button[aria-label="${label}"]:not([data-ntr-branch])`)
  .join(', ')

/** Read `isTail` and the host branch button's own `data-unavailable` veto from the enclosing tail. */
function readTailDomFacts(tail: Element | null): { isTail: boolean; hostBranchUnavailable: boolean } {
  const hostBranch = tail?.querySelector(HOST_BRANCH_SELECTOR) ?? null
  return {
    isTail: tail?.getAttribute('data-actions-reveal') === 'always',
    hostBranchUnavailable: hostBranch?.hasAttribute('data-unavailable') === true,
  }
}

function safeSeqOf(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

export function AcpBranchAction(props: AcpChatInjected & { sessionId: string; messageId?: string }) {
  const ui = useUi(props.acp)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [pending, setPending] = useState(false)
  /**
   * Two separate DOM facts from the enclosing `[data-turn-tail]`:
   * `isTail` (`data-actions-reveal === "always"`) and `hostBranchUnavailable`
   * (the host branch button's own `data-unavailable`). Re-read after EVERY
   * render (no dep array) plus via MutationObserver, because the host flips
   * them without notifying this store. A missing marker fails closed on
   * `isTail` rather than risking a cut the user is not looking at.
   */
  const [isTail, setIsTail] = useState(false)
  const [hostBranchUnavailable, setHostBranchUnavailable] = useState(false)
  const tailObserver = useRef<MutationObserver | undefined>(undefined)
  const observedTail = useRef<Element | null>(null)
  useLayoutEffect(() => {
    const tail = buttonRef.current?.closest('[data-turn-tail]') ?? null
    const facts = readTailDomFacts(tail)
    setIsTail(facts.isTail)
    setHostBranchUnavailable(facts.hostBranchUnavailable)
    if (tail === observedTail.current) return
    observedTail.current = tail
    tailObserver.current?.disconnect()
    tailObserver.current = undefined
    if (tail === null || typeof MutationObserver !== 'function') return
    const observer = new MutationObserver(records => {
      if (records.every(record => record.target === buttonRef.current)) return
      const next = readTailDomFacts(buttonRef.current?.closest('[data-turn-tail]') ?? null)
      setIsTail(next.isTail)
      setHostBranchUnavailable(next.hostBranchUnavailable)
    })
    observer.observe(tail, {
      attributes: true,
      attributeFilter: ['data-actions-reveal', 'data-unavailable'],
      childList: true,
      subtree: true,
    })
    tailObserver.current = observer
  })
  useLayoutEffect(() => () => {
    tailObserver.current?.disconnect()
    tailObserver.current = undefined
    observedTail.current = null
  }, [])
  /**
   * The click's local failure line. The store ALSO flashes the same reason
   * into the settings banner, but the user is HERE — without this row the
   * click would "do nothing" visibly, the exact invisibility the permission
   * dock's pinned-error pattern exists to prevent.
   */
  const [failure, setFailure] = useState<string | undefined>(undefined)

  // ACP conversations only, fail-closed: the slot renders in EVERY
  // conversation, and the confirmed verdict (`session/chat-list`, folded from
  // the runtime row by the seat gate) is the same fact the scope marker and
  // the CSS hiding run on. `undefined` renders nothing. The row guard keeps
  // the button from rendering on a conversation whose rows have not landed —
  // without it a rc.2-style host (verdict folded from the row preset, ahead
  // of the list read) would show a disabled button flashing the `released`
  // tooltip for a perfectly live conversation.
  if (ui.acpMode[props.sessionId] !== true) return null
  if (ui.chatSessionsFor !== props.sessionId) return null

  const row = ui.chatSessions.find(session => !session.released) ?? ui.chatSessions[0]
  const forkFace = props.hostFork?.()
  // The row's `running` only refreshes on a chat-list read, so a turn that
  // just started would leave it stale for seconds; the SSE-facing session
  // view is the live copy of the same fact.
  const liveRunning = row !== undefined && ui.sessions.some(s => s.sessionId === row.sessionId && s.running)
  const atSeq = safeSeqOf(props.resolveForkAtSeq?.(props.sessionId, props.messageId))
  const state = forkStateOf(row, forkFace !== undefined, { isTail, hostBranchUnavailable, hasAtSeq: atSeq !== undefined }, liveRunning)
  const disabled = !isForkStateReady(state) || pending
  const branchLabel = props.acp.label('在新对话中分支', 'Branch into a new conversation')

  const onClick = (): void => {
    if (!isForkStateReady(state) || pending) return
    let mode: 'native' | 'portable'
    let reason: ForkHandoffReason | undefined
    if (state === 'ready') {
      mode = 'native'
    } else {
      mode = 'portable'
      reason = state === 'readyHistory' ? 'history' : state === 'readyUnsupported' ? 'unsupported' : 'released'
    }
    // Re-resolve the cut seq on click: a history branch cannot fall back to
    // "latest turn" when its cut seq vanished — fail closed without forking.
    const cutAtSeq = safeSeqOf(props.resolveForkAtSeq?.(props.sessionId, props.messageId))
    if (reason === 'history' && cutAtSeq === undefined) {
      setFailure(props.acp.label(
        '无法定位该回复的分支切点，未创建分支会话。',
        'Could not resolve the cut point for this reply; no branch session was created.',
      ))
      return
    }
    setPending(true)
    setFailure(undefined)
    void props.acp.forkChatSession(props.sessionId, (sessionId, cutSeq) => {
      // Re-resolved per click: a face that vanished between render and click
      // fails loudly in the notice banner and the local line instead of
      // throwing here.
      const face = props.hostFork?.()
      if (face === undefined) throw new Error('acp: host fork service is gone')
      return face.fork({ sessionId, increaseTitle: true, ...(cutSeq === undefined ? {} : { atSeq: cutSeq }) })
    }, { mode, ...(reason === undefined ? {} : { reason }), atSeq: cutAtSeq }).then(outcome => {
      // A failure opens NOTHING and says why, right here.
      if ('childId' in outcome) props.openSession?.(outcome.childId)
      else setFailure(outcome.failure)
    }).finally(() => { setPending(false) })
  }

  return (
    <>
      <Tooltip label={tooltipFor(state, props.acp.label)} side="bottom">
        <button
          ref={buttonRef}
          type="button"
          className="ntr-branch-action"
          data-dsh-adapt="off"
          aria-label={branchLabel}
          aria-disabled={disabled || undefined}
          data-ntr-branch=""
          data-unavailable={disabled || undefined}
          onClick={disabled ? undefined : onClick}
        >
          {BranchIcon === undefined ? null : <BranchIcon />}
        </button>
      </Tooltip>
      {failure !== undefined && (
        <span className="ntr-branch-error" role="alert" title={failure}>{failure}</span>
      )}
    </>
  )
}
