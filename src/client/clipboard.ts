/**
 * The one clipboard write every surface that offers a copy gesture shares
 * (the diagnostics card and the login panel).
 *
 * The async Clipboard API is unavailable outside a secure context — the host
 * may be served over plain HTTP from a non-localhost origin — so the
 * hidden-textarea fallback is a real path, not a nicety; it is also the only
 * path some embedded browsers support at all. A copy that fails must say so,
 * never appear to succeed: a user who thinks they copied something and pastes
 * nothing has lost the thing they were trying to carry somewhere.
 */

export type ClipboardOutcome = 'copied' | 'clipboard-denied'

export async function copyTextToClipboard(text: string): Promise<ClipboardOutcome> {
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
