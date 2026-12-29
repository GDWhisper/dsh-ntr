/**
 * Which agents speak the draft ACP v2 wire.
 *
 * Two sources, in order:
 * 1. a built-in preset explicitly tagged `acpProtocol: 'v2'` (no probe cost),
 * 2. a runtime negotiation hint: an untagged agent whose v1 connection proved
 *    v2-only is remembered by id (plus command/args fingerprint when known) for
 *    the rest of this host process. A changed launch definition invalidates the
 *    hint; nothing is persisted.
 */
import type { AcpAgentDef } from '../protocol.ts'
import { AGENT_PRESETS } from './state-paths.ts'

type ProtocolIdentity = Pick<AcpAgentDef, 'id'> & Partial<Pick<AcpAgentDef, 'command' | 'args'>>

const negotiatedV2 = new Map<string, string>()
const hintOwners = new Map<string, Set<object>>()

function fingerprintOf(def: ProtocolIdentity): string | undefined {
  if (typeof def.command !== 'string' || def.command === '') return undefined
  return JSON.stringify([def.id, def.command, def.args ?? []])
}

function forgetHint(id: string): void {
  negotiatedV2.delete(id)
  hintOwners.delete(id)
}

/** Whether the built-in preset table declares this agent as ACP v2. */
export function isDeclaredAcpV2Agent(def: ProtocolIdentity | undefined): boolean {
  return def !== undefined && AGENT_PRESETS.some(preset => preset.id === def.id && preset.acpProtocol === 'v2')
}

export function isAcpV2Agent(def: ProtocolIdentity | undefined): boolean {
  if (def === undefined) return false
  if (isDeclaredAcpV2Agent(def)) return true
  const hint = negotiatedV2.get(def.id)
  if (hint === undefined) return false
  const fingerprint = fingerprintOf(def)
  if (fingerprint !== undefined && fingerprint !== hint) {
    forgetHint(def.id)
    return false
  }
  return true
}

/** Record a successful v2 negotiation for this live agent definition. */
export function markAcpV2Agent(def: ProtocolIdentity, owner?: object): void {
  negotiatedV2.set(def.id, fingerprintOf(def) ?? def.id)
  if (owner === undefined) return
  const owners = hintOwners.get(def.id) ?? new Set<object>()
  owners.add(owner)
  hintOwners.set(def.id, owners)
}

/** Register a bridge that actually initialized over v2 on an existing hint. */
export function claimAcpV2Agent(def: ProtocolIdentity, owner: object): void {
  if (!negotiatedV2.has(def.id)) return
  const owners = hintOwners.get(def.id) ?? new Set<object>()
  owners.add(owner)
  hintOwners.set(def.id, owners)
}

/**
 * Drop one bridge's claim on the hint. Returns whether the hint itself was
 * cleared; false means another bridge already relies on its v2 negotiation.
 */
export function unmarkAcpV2Agent(def: ProtocolIdentity, owner?: object): boolean {
  if (owner !== undefined) {
    const owners = hintOwners.get(def.id)
    owners?.delete(owner)
    if (owners !== undefined && owners.size > 0) return false
  }
  forgetHint(def.id)
  return true
}

/** Test seam: drop every runtime negotiation hint. */
export function resetAcpProtocolHints(): void {
  negotiatedV2.clear()
  hintOwners.clear()
}
