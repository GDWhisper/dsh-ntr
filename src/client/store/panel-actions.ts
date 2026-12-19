/**
 * Direct `/acp` panel RPC actions, lifted out of `AcpStore` so the facade
 * stays inside its effective line budget.
 *
 * The service never imports `store.ts`: RPC calls, state reads/writes, error
 * notices and session selection arrive through {@link PanelActionsHost}.
 */

import type { ElicitationOutcome, PermissionAnswersInput } from '../../protocol.ts'
import type { UiState } from './state.ts'

/** What {@link PanelActionsService} needs from `AcpStore`, injected. */
export interface PanelActionsHost {
  call<T>(endpoint: string, payload?: unknown): Promise<T>
  mutate(patch: Partial<UiState>): void
  state(): UiState
  flashError(error: unknown): void
  resync(): Promise<void>
  selectSession(sessionId: string): void
}

export class PanelActionsService {
  constructor(private readonly host: PanelActionsHost) {}

  async startSession(agentId: string, cwd?: string): Promise<void> {
    try {
      const { sessionId } = await this.host.call<{ sessionId: string }>('session/start', { agentId, ...(cwd === undefined || cwd === '' ? {} : { cwd }) })
      await this.host.resync()
      this.host.selectSession(sessionId)
    } catch (error) {
      this.host.flashError(error)
    }
  }

  async sendPrompt(text: string): Promise<void> {
    const sessionId = this.host.state().activeSessionId
    if (sessionId === undefined || text.trim() === '') return
    this.host.mutate({ busy: true })
    try {
      await this.host.call('session/prompt', { sessionId, text })
    } catch (error) {
      this.host.flashError(error)
    } finally {
      this.host.mutate({ busy: false })
    }
  }

  async cancelActive(): Promise<void> {
    const sessionId = this.host.state().activeSessionId
    if (sessionId === undefined) return
    try {
      await this.host.call('session/cancel', { sessionId })
    } catch (error) {
      this.host.flashError(error)
    }
  }

  async closeActive(): Promise<void> {
    const sessionId = this.host.state().activeSessionId
    if (sessionId === undefined) return
    try {
      await this.host.call('session/close', { sessionId })
    } catch (error) {
      this.host.flashError(error)
    }
  }

  async setMode(modeId: string): Promise<void> {
    const sessionId = this.host.state().activeSessionId
    if (sessionId === undefined) return
    try {
      await this.host.call('session/mode-set', { sessionId, modeId })
    } catch (error) {
      this.host.flashError(error)
    }
  }

  async setConfigOption(configId: string, value: string): Promise<void> {
    const sessionId = this.host.state().activeSessionId
    if (sessionId === undefined) return
    try {
      await this.host.call('session/config-set', { sessionId, configId, value })
    } catch (error) {
      this.host.flashError(error)
    }
  }

  async respondPermission(requestId: string, optionId?: string, answers?: PermissionAnswersInput): Promise<void> {
    try {
      await this.host.call('permission/respond', {
        requestId,
        ...(optionId === undefined ? {} : { optionId }),
        ...(answers === undefined ? {} : { answers }),
      })
    } catch (error) {
      this.host.flashError(error)
      throw error
    }
  }

  async respondElicitation(requestId: string, outcome: ElicitationOutcome): Promise<void> {
    try {
      await this.host.call('elicitation/respond', { requestId, ...outcome })
    } catch (error) {
      this.host.flashError(error)
      throw error
    }
  }
}
