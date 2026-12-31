/**
 * The shared BETA marker for advisor and assistant surfaces. The host Tooltip
 * pins the notice on hover, keyboard focus, or tap, so the explanation is
 * reachable without a mouse as well.
 */
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { ensureAcpStyle } from './acp-ui.tsx'
import type { AcpStore } from './store.ts'

const NOTICE = ['该功能处于测试阶段，无法保证稳定性', 'This feature is in beta; stability is not guaranteed'] as const

export function BetaBadge(props: { acp: AcpStore }) {
  ensureAcpStyle()
  const { acp } = props
  const notice = acp.label(NOTICE[0], NOTICE[1])
  return (
    <Tooltip label={notice} side="top" portal delayMs={120} maxWidth={260} openOnClick>
      <button type="button" className="ntr-beta-badge">
        BETA
      </button>
    </Tooltip>
  )
}
