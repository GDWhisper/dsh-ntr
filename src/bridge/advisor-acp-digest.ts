/**
 * Small domain-separated SHA-256 helper for durable advisor metadata.
 * Only hashes leave the process; the raw cursor signatures and workspace diff
 * stay in memory. Kept in the bridge layer because `src/impl/` is Node-free.
 */
import { createHash } from 'node:crypto'

export function advisorDigest(domain: string, value: string): string {
  return createHash('sha256').update(`${domain}\u0000${value}`, 'utf8').digest('hex')
}
