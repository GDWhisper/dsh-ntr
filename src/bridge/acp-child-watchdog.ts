/** Bound one local-child ACP prompt by live silence and absolute budgets. */
import type { AcpEvent } from '../protocol.ts'
import { DELEGATE_TIMEOUT_MAX_MS } from '../protocol.ts'
import type { LiveSession } from './live-session.ts'

export interface AcpChildTurnWatchdogHost {
  hub: { subscribe(sink: (event: AcpEvent) => void): () => void }
  timeoutMs(): number
  cancel(session: LiveSession): void
}

interface ActivePrompt {
  touch(): void
  stop(): void
}

/**
 * The local provider has no external `SubagentRun` wrapper, so the manager
 * applies the same two bounds at the ACP prompt seam: the live delegate silence
 * window and the fixed absolute backstop. Completion stops both timers.
 */
export class AcpChildTurnWatchdog {
  private readonly active = new Map<string, ActivePrompt>()
  private readonly unsubscribe: () => void
  private disposed = false

  constructor(private readonly host: AcpChildTurnWatchdogHost) {
    this.unsubscribe = host.hub.subscribe(event => {
      if (event.type === 'session/update' || event.type === 'permission/expired') {
        this.active.get(event.sessionId)?.touch()
      }
    })
  }

  start(session: LiveSession, onTimeout: (message: string, code: string) => void): () => void {
    this.stop(session.sessionId)
    let silenceTimer: ReturnType<typeof setTimeout> | undefined
    let absoluteTimer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const cleanup = (): void => {
      if (silenceTimer !== undefined) clearTimeout(silenceTimer)
      if (absoluteTimer !== undefined) clearTimeout(absoluteTimer)
      silenceTimer = undefined
      absoluteTimer = undefined
    }
    const expire = (message: string, code: string): void => {
      if (settled) return
      settled = true
      cleanup()
      if (this.active.get(session.sessionId) === prompt) this.active.delete(session.sessionId)
      try { this.host.cancel(session) } catch { /* the terminal error still settles the turn */ }
      onTimeout(message, code)
    }
    const touch = (): void => {
      if (settled) return
      if (silenceTimer !== undefined) clearTimeout(silenceTimer)
      silenceTimer = setTimeout(() => {
        expire(`acp-local: timed out after ${String(this.host.timeoutMs())}ms of silence`, 'delegate_timeout')
      }, this.host.timeoutMs())
    }
    const stop = (): void => {
      if (settled) return
      settled = true
      cleanup()
      if (this.active.get(session.sessionId) === prompt) this.active.delete(session.sessionId)
    }
    const prompt: ActivePrompt = { touch, stop }
    this.active.set(session.sessionId, prompt)
    absoluteTimer = setTimeout(() => {
      expire(`acp-local: timed out after ${String(DELEGATE_TIMEOUT_MAX_MS)}ms absolute budget`, 'delegate_timeout')
    }, DELEGATE_TIMEOUT_MAX_MS)
    touch()
    return stop
  }

  stop(sessionId: string): void {
    this.active.get(sessionId)?.stop()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubscribe()
    for (const sessionId of this.active.keys()) this.stop(sessionId)
  }
}
