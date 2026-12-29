/**
 * The NTR settings dialog, opened from the agent base's empty-roster menu.
 *
 * WHY A DIALOG OF OUR OWN: the host settings shell owns its open state and
 * exposes no programmatic way in. The sidebar seat that receives `openSettings`
 * (`settings.launcher`) is a single-occupant slot already held by the account
 * menu, and `openSection` is only handed to `settings.onboarding` registrants —
 * so a conversation surface cannot drive the shell's modal. This dialog mounts
 * the SAME `AcpSettingsSection` the shell mounts, on the frame's overlay layer
 * (`shell.overlay`): one settings surface, two entrances, no duplicated
 * configuration logic.
 *
 * The trigger (composer model seat) and this dialog (root overlay) live in
 * unrelated slot trees, so the open state is the module-level store in
 * `acp-ui.tsx` (`openAcpSettingsDialog`).
 */

import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { acpMenuOpen } from './acp-menu.tsx'
import { AcpSettingsSection } from './panel.tsx'
import {
  closeAcpSettingsDialog,
  ensureAcpStyle,
  useAcpSettingsDialogFromHost,
  useAcpSettingsDialogOpen,
  useAcpSettingsDialogPage,
} from './acp-ui.tsx'
import type { AcpStore } from './store.ts'

/** The root overlay entry's inject face. */
export interface AcpSettingsDialogProps {
  acp: AcpStore
  openSession?: (sessionId: string) => void
}

/** Frame-wide NTR settings surface; renders nothing while closed. */
export function AcpSettingsDialog(props: AcpSettingsDialogProps) {
  ensureAcpStyle()
  const { acp } = props
  const open = useAcpSettingsDialogOpen()
  const page = useAcpSettingsDialogPage()
  const fromHost = useAcpSettingsDialogFromHost()
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (event.isComposing || event.defaultPrevented) return
      // Inner surfaces (menus and a pinned tooltip) claim Escape in the
      // capture phase. Only an Escape that reaches the document in the bubble
      // phase — after those surfaces had their chance to consume it — closes
      // the dialog. A still-open menu remains a safety net for older surfaces.
      if (acpMenuOpen()) return
      event.preventDefault()
      event.stopPropagation()
      closeAcpSettingsDialog()
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [open])
  if (!open) return null
  const title = acp.label('NTR 设置', 'NTR settings')
  const layer = (
    <div className="ntr-acp-dialog-layer">
      <div className="ntr-acp-dialog-mask" aria-hidden onClick={closeAcpSettingsDialog} />
      <div className="ntr-acp-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <div className="ntr-acp-dialog-head">
          <span className="ntr-acp-dialog-title">{title}</span>
          <button
            type="button"
            className="ntr-acp-dialog-close"
            title={acp.label('关闭', 'Close')}
            aria-label={acp.label('关闭 NTR 设置', 'Close NTR settings')}
            autoFocus
            onClick={closeAcpSettingsDialog}
          >
            ✕
          </button>
        </div>
        <div className="ntr-acp-dialog-body">
          <AcpSettingsSection
            acp={acp}
            initialPage={page}
            standalone
            onCollapse={fromHost ? closeAcpSettingsDialog : undefined}
            openSession={props.openSession === undefined ? undefined : (id => {
              closeAcpSettingsDialog()
              props.openSession?.(id)
            })}
          />
        </div>
      </div>
    </div>
  )
  // Portal to body so the dialog escapes AppFrame's z-index:20 overlayLayer
  // and stays interactive above the host settings modal (including #root inert).
  return typeof document === 'undefined' ? layer : createPortal(layer, document.body)
}
