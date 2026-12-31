/**
 * The agent-reported credit figure on the host's turn-tail row
 * (`conversation.chat.assistant-actions`, order 25 — right after the branch
 * icon and before the host's "用量 … 时间" metadata).
 *
 * The host owns this row and gives plugins no slot between its token pill and
 * the clock, so this entry rides `extraActions` like the branch button. It
 * renders nothing outside confirmed ACP conversations or when the turn has no
 * credit reading; the host's own controls are untouched.
 */

import { useEffect } from 'react'
import { useUi } from './acp-ui.tsx'
import type { AcpChatInjected } from './acp-ui.tsx'
import { formatTurnCredits, turnCreditKey } from './store/turn-credits.ts'

export function AcpTurnCredits(props: AcpChatInjected & { sessionId: string; messageId?: string }) {
  const ui = useUi(props.acp)
  // The host's turn-tail can publish after the bridge's `turn/credits` frame;
  // every render of this row (including the tail's own arrival) retries the
  // pairing so the final turn never waits for a next user message.
  useEffect(() => {
    if (ui.acpMode[props.sessionId] === true) props.acp.flushTurnCredits(props.sessionId)
  })
  if (ui.acpMode[props.sessionId] !== true) return null
  if (ui.chatSessionsFor !== props.sessionId) return null
  if (props.messageId === undefined || props.messageId === '') return null
  const seq = props.resolveTurnSeq?.(props.sessionId, props.messageId)
  if (seq === undefined) return null
  const reading = ui.turnCredits[turnCreditKey(props.sessionId, seq)]
  if (reading === undefined) return null
  const parts: string[] = []
  if (reading.credits > 0) {
    const figure = formatTurnCredits(reading.credits)
    parts.push(props.acp.label(`${figure} 积分`, `${figure} credits`))
  }
  if (reading.freeCredits > 0) {
    const figure = formatTurnCredits(reading.freeCredits)
    parts.push(props.acp.label(`已省 ${figure} 积分`, `saved ${figure} credits`))
  }
  if (parts.length === 0) return null
  const title = reading.freeCredits > 0
    ? props.acp.label('免费模型未扣积分，按原价折算为已省积分', 'Free models are not billed; shown as original-price savings')
    : props.acp.label('本轮消耗积分', 'Credits used this turn')
  return (
    <span
      className="ntr-turn-credits"
      data-ntr-turn-credits=""
      title={title}
    >
      {parts.join(' · ')}
    </span>
  )
}
