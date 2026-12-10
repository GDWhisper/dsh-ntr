/**
 * The browser half of failure diagnostics: fetch a snapshot, fetch the retained
 * reports, and put either on the clipboard.
 *
 * Deliberately NOT stored in `UiState`: a snapshot is a point-in-time capture
 * of process facts, and holding one in the store would both go stale silently
 * and pull `session/update` churn into a panel that never renders it. The panel
 * asks for one when the user clicks, exactly like `agent/test`.
 *
 * Clipboard access is best-effort: the host may be served over plain HTTP from
 * a non-localhost origin, where `navigator.clipboard` is absent. A copy that
 * fails must say so, never appear to succeed — a user who thinks they copied a
 * report and pastes nothing has lost the diagnostic they were trying to send.
 */
import type {
  AcpDiagnosticsSnapshot,
  DiagnosticsListResult,
  DiagnosticsSnapshotPayload,
} from '../../protocol.ts'

/**
 * How a copy attempt ended, so the card can say something true and useful.
 *
 * `host-error` and `clipboard-denied` are kept apart because the fix differs:
 * one is "this host/plugin build cannot produce a report", the other is "grant
 * clipboard access (or use HTTPS/localhost)".
 */
export type DiagnosticsCopyOutcome = 'copied' | 'clipboard-denied' | 'host-error' | 'not-found'

export interface DiagnosticsHost {
  call<T>(endpoint: string, payload?: unknown): Promise<T>
  label(zh: string, en: string): string
  flashError(error: unknown): void
}

export class DiagnosticsClientService {
  constructor(private readonly host: DiagnosticsHost) {}

  /** Take one snapshot from the host. Throws on an unsupported / failed host. */
  async snapshot(payload: DiagnosticsSnapshotPayload = {}): Promise<AcpDiagnosticsSnapshot> {
    return await this.host.call<AcpDiagnosticsSnapshot>('diagnostics/snapshot', payload)
  }

  /** The retained failure reports, newest first. */
  async list(): Promise<DiagnosticsListResult> {
    return await this.host.call<DiagnosticsListResult>('diagnostics/list')
  }

  /** One retained report's text. */
  async read(name: string): Promise<string> {
    const result = await this.host.call<{ name: string; text: string }>('diagnostics/read', { name })
    return result.text
  }

  /**
   * Snapshot the host and copy it.
   *
   * The three outcomes are DISTINCT on purpose: "the host half does not support
   * this" and "your browser refused the clipboard" need different advice, and
   * telling a user to paste from a clipboard that was never written is exactly
   * the dead end this card exists to remove.
   */
  async copySnapshot(): Promise<DiagnosticsCopyOutcome> {
    try {
      return await this.copy((await this.snapshot()).text)
    } catch (error) {
      this.host.flashError(error)
      return 'host-error'
    }
  }

  /**
   * Read one retained report and copy it.
   *
   * `not-found` is kept apart from `host-error` because the advice differs: the
   * report was pruned (only the newest 20 are kept), and updating the plugin
   * would not bring it back.
   */
  async copyReport(name: string): Promise<DiagnosticsCopyOutcome> {
    let text: string
    try {
      text = await this.read(name)
    } catch (error) {
      if ((error as { code?: string } | undefined)?.code === 'not_found') return 'not-found'
      this.host.flashError(error)
      return 'host-error'
    }
    return await this.copy(text)
  }

  /**
   * Put text on the clipboard.
   *
   * The async Clipboard API is unavailable outside a secure context, so the
   * hidden-textarea fallback is a real path, not a nicety. It is also the only
   * path some embedded browsers support at all.
   */
  async copy(text: string): Promise<DiagnosticsCopyOutcome> {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText !== undefined) {
        await navigator.clipboard.writeText(text)
        return 'copied'
      }
    } catch {
      // Permission denied, or an insecure origin that exposes the API but
      // rejects the write. Fall through to the selection-based path.
    }
    let area: HTMLTextAreaElement | undefined
    try {
      if (typeof document === 'undefined') return 'clipboard-denied'
      area = document.createElement('textarea')
      area.value = text
      // Off-screen but still selectable: `display: none` cannot be selected.
      area.style.position = 'fixed'
      area.style.top = '-2000px'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      const copied = typeof document.execCommand === 'function' && document.execCommand('copy')
      return copied === true ? 'copied' : 'clipboard-denied'
    } catch {
      return 'clipboard-denied'
    } finally {
      // Remove the helper even when `execCommand` threw: a leftover node would
      // swallow the next copy's selection.
      area?.parentNode?.removeChild(area)
    }
  }
}
