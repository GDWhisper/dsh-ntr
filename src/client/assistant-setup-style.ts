/**
 * Scoped stylesheet for the assistant first-run setup card (rendered in the
 * conversation surface while the assistant has no usable channel). Kept apart
 * from `assistant-style.ts` so that file stays under the size warning line.
 */

const STYLE_ATTR = 'data-dsh-ntr-style'
const STYLE_ID = 'assistant-setup'

const ASSISTANT_SETUP_CSS = `
.ntr-asst-setup-models {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 4px;
  max-width: 560px;
  max-height: 176px;
  overflow-y: auto;
  padding: 2px;
}

.ntr-asst-setup-hint {
  margin: 0;
  max-width: 440px;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  color: var(--dsw-alias-label-secondary, #5f6570);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-setup-error {
  margin: 0;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  color: var(--dsw-alias-state-error-primary, #c93b37);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.ntr-asst-setup-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
}
`

let mountedNode: HTMLStyleElement | null = null

export function ensureAssistantSetupStyle(): void {
  if (typeof document === 'undefined' || document.head === null) return
  if (mountedNode !== null) {
    if (mountedNode.isConnected) return
    if (document.head.querySelector(`style[${STYLE_ATTR}="${STYLE_ID}"]`) !== null) return
  }
  for (const node of Array.from(document.head.querySelectorAll(`style[${STYLE_ATTR}="${STYLE_ID}"]`))) {
    node.remove()
  }
  const style = document.createElement('style')
  style.setAttribute(STYLE_ATTR, STYLE_ID)
  style.textContent = ASSISTANT_SETUP_CSS
  document.head.appendChild(style)
  mountedNode = style
}
