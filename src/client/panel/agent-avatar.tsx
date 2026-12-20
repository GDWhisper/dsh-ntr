/**
 * Settings-panel avatar for an agent (AddPicker, AgentRow, SubagentDefaults).
 *
 * Brand artwork is NOT defined here: AGENT_ART in ../agent-icon.tsx is the
 * single source (colored layers; the mono composer glyph is derived from the
 * same data). This module adds the avatar wrapper: a configured icon image
 * first, then AgentBrandLogo, then two-letter initials for an unrecognised
 * custom agent.
 *
 * .dwa-agent-avatar.has-brand binds color to --dsw-alias-label-primary, so
 * layers that stay currentColor (brands without a colored palette) invert with
 * the host theme.
 */
import { useState, type ReactNode } from 'react'
import { AgentBrandLogo, resolveAgentBrand } from '../agent-icon.tsx'
import { findAgentIconError } from '../../protocol.ts'

/**
 * Settings-panel avatar for an agent: colored brand artwork for recognized
 * families, falling back to two-letter initials for custom agents.
 */
export function AgentAvatar(props: {
  agentId?: string
  title: string
  className?: string
  /** Configured agent icon; overrides the brand mark / initials when set. */
  icon?: string
}): ReactNode {
  const [failedIcon, setFailedIcon] = useState<string>()
  const brand = resolveAgentBrand(props.agentId, props.title)
  const baseClass = props.className ? `dwa-agent-avatar ${props.className}` : 'dwa-agent-avatar'
  const rawIcon = props.icon?.trim() ?? ''
  const custom = rawIcon !== '' && findAgentIconError(rawIcon) === undefined ? rawIcon : ''
  if (custom !== '' && failedIcon !== custom) {
    return (
      <span className={`${baseClass} has-custom-icon`} aria-hidden>
        <img src={custom} alt="" draggable={false} onError={() => { setFailedIcon(custom) }} />
      </span>
    )
  }
  if (brand === 'generic') {
    const initials = (props.title || props.agentId || '?').slice(0, 2).toUpperCase()
    return <span className={baseClass} aria-hidden>{initials}</span>
  }
  return (
    <span className={`${baseClass} has-brand`} data-agent-brand={brand} aria-hidden>
      <AgentBrandLogo brand={brand} />
    </span>
  )
}
