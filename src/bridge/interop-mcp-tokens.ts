import { createHash, randomBytes } from 'node:crypto'

/**
 * In-memory metadata for one issued caller bearer token bound to a single
 * isolated root NTR chat session (`{ kind: 'chat', dshSessionId }`). Raw
 * tokens are hashed with SHA-256 on issue and NEVER stored, logged, or echoed.
 */
export interface InteropCallerBinding {
  readonly tokenHash: string
  readonly callerDshSessionId: string
  readonly agentId: string
  /** Monotonic per-conversation counter incremented on every create/resume/fork. */
  readonly generation: number
  readonly revoked: boolean
}

function sha256Hex(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex')
}

/**
 * Process-local store for root-session MCP caller tokens.
 *
 * Tokens live strictly in memory: never persisted to `agents.json`,
 * `model-catalog.json`, or logs. Revocation marks the binding revoked and
 * drops it from the active lookup index immediately.
 */
export class InteropTokenStore {
  private readonly activeByHash = new Map<string, InteropCallerBinding>()
  private readonly activeHashBySession = new Map<string, string>()
  private readonly generations = new Map<string, number>()

  /**
   * Issue a fresh 32-byte hex bearer token for `callerDshSessionId` on
   * `agentId`, immediately revoking any earlier token held by that conversation.
   */
  issue(callerDshSessionId: string, agentId: string): { token: string; binding: InteropCallerBinding } {
    this.revokeSession(callerDshSessionId)
    const token = randomBytes(32).toString('hex')
    const tokenHash = sha256Hex(token)
    const generation = (this.generations.get(callerDshSessionId) ?? 0) + 1
    this.generations.set(callerDshSessionId, generation)
    const binding: InteropCallerBinding = {
      tokenHash,
      callerDshSessionId,
      agentId,
      generation,
      revoked: false,
    }
    this.activeByHash.set(tokenHash, binding)
    this.activeHashBySession.set(callerDshSessionId, tokenHash)
    return { token, binding }
  }

  /** Resolve a bearer token to its active binding, or `undefined` if unknown or revoked. */
  resolve(rawToken: string | undefined): InteropCallerBinding | undefined {
    if (typeof rawToken !== 'string' || rawToken === '') return undefined
    const binding = this.activeByHash.get(sha256Hex(rawToken))
    if (binding === undefined || binding.revoked) return undefined
    return binding
  }

  /** Immediately revoke one specific token by its hash (no-op if already rotated or revoked). */
  revokeTokenHash(tokenHash: string): void {
    const existing = this.activeByHash.get(tokenHash)
    if (existing === undefined) return
    this.activeByHash.delete(tokenHash)
    if (this.activeHashBySession.get(existing.callerDshSessionId) === tokenHash) {
      this.activeHashBySession.delete(existing.callerDshSessionId)
    }
  }

  /** Immediately revoke the active token for one DSH conversation, if any. */
  revokeSession(callerDshSessionId: string): void {
    const existingHash = this.activeHashBySession.get(callerDshSessionId)
    if (existingHash === undefined) return
    this.activeHashBySession.delete(callerDshSessionId)
    const existing = this.activeByHash.get(existingHash)
    if (existing !== undefined) {
      // Mutate/drop cleanly: clearing from `activeByHash` prevents unbounded growth.
      this.activeByHash.delete(existingHash)
    }
  }

  /** Immediately revoke every active token issued for `agentId`. */
  revokeAgent(agentId: string): void {
    for (const [hash, binding] of [...this.activeByHash.entries()]) {
      if (binding.agentId !== agentId) continue
      this.activeByHash.delete(hash)
      if (this.activeHashBySession.get(binding.callerDshSessionId) === hash) {
        this.activeHashBySession.delete(binding.callerDshSessionId)
      }
    }
  }

  /** Revoke all active tokens (host shutdown). */
  revokeAll(): void {
    this.activeByHash.clear()
    this.activeHashBySession.clear()
  }

  /** Number of currently active tokens (for diagnostics and tests). */
  get activeCount(): number {
    return this.activeByHash.size
  }

  /** Latest generation counter issued for `callerDshSessionId` (0 if never issued). */
  generationOf(callerDshSessionId: string): number {
    return this.generations.get(callerDshSessionId) ?? 0
  }
}

/** BridgeManager-to-AgentBridge hook for lazy interop HTTP server startup & token lifecycle. */
export interface InteropMcpBridgeSeam {
  ensureUrl(): Promise<string | undefined>
  issueToken(callerDshSessionId: string, agentId: string): { readonly token: string; readonly tokenHash: string }
  revokeTokenHash(tokenHash: string): void
  revokeSession(callerDshSessionId: string): void
  /** Whether the runtime tool-mode advisor currently needs this server injected. */
  advisorToolActive?(): boolean
}

export function createInteropBridgeSeam(
  tokens: InteropTokenStore,
  getUrlEnsurer: () => (() => Promise<string | undefined>) | undefined,
  advisorToolActive?: () => boolean,
): InteropMcpBridgeSeam {
  return {
    ensureUrl: () => getUrlEnsurer()?.() ?? Promise.resolve(undefined),
    issueToken: (callerDshSessionId, agentId) => {
      const { token, binding } = tokens.issue(callerDshSessionId, agentId)
      return { token, tokenHash: binding.tokenHash }
    },
    revokeTokenHash: tokenHash => { tokens.revokeTokenHash(tokenHash) },
    revokeSession: callerDshSessionId => { tokens.revokeSession(callerDshSessionId) },
    ...(advisorToolActive === undefined ? {} : { advisorToolActive }),
  }
}
