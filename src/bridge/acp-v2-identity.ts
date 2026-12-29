/**
 * Which configured agents speak the draft ACP v2 wire: the built-in
 * `qoder-acp` preset only (an internal preset field; the settings form never
 * exposes or edits it). Everything else stays on the stable v1 connection.
 */
import type { AcpAgentDef } from '../protocol.ts'
import { AGENT_PRESETS } from './state-paths.ts'

export function isAcpV2Agent(def: Pick<AcpAgentDef, 'id'>): boolean {
  return AGENT_PRESETS.some(preset => preset.id === def.id && preset.acpProtocol === 'v2')
}
