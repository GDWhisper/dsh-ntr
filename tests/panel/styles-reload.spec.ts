/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

describe('panel stylesheet hot-reload hygiene', () => {
  beforeEach(() => {
    document.head.innerHTML = ''
    vi.resetModules()
  })

  it('replaces legacy anonymous panel stylesheets while keeping unrelated and partial-match styles', async () => {
    const unrelated = document.createElement('style')
    unrelated.textContent = '.host-app-rule { color: red; }'
    document.head.appendChild(unrelated)

    const siblingTagged = document.createElement('style')
    siblingTagged.setAttribute('data-dsh-ntr-style', 'other')
    siblingTagged.textContent = '.dwa-root { } .dwa-preferences { } .dwa-preference-row { }'
    document.head.appendChild(siblingTagged)

    const partialAnonymous = document.createElement('style')
    partialAnonymous.textContent = '.dwa-root { padding: 12px; }'
    document.head.appendChild(partialAnonymous)

    const stale = document.createElement('style')
    stale.textContent = `
.dwa-root { padding: 28px 32px; }
.dwa-preferences { border: 1px solid #e5e7eb; }
.dwa-preference-row { display: flex; }
@container (max-width: 640px) {
  .dwa-preference-row { align-items: flex-start; flex-direction: column; }
  .dwa-title-short-row { align-items: flex-start; flex-direction: column; gap: 6px; }
  .dwa-title-short-controls { width: 100%; }
}
`
    document.head.appendChild(stale)

    const { ensureStyle } = await import('../../src/client/panel/styles.ts')
    ensureStyle()

    const styles = Array.from(document.head.querySelectorAll('style'))
    expect(styles).toHaveLength(4)
    expect(styles[0]).toBe(unrelated)
    expect(styles[1]).toBe(siblingTagged)
    expect(styles[2]).toBe(partialAnonymous)
    expect(stale.isConnected).toBe(false)
    expect(styles[3]?.getAttribute('data-dsh-ntr-style')).toBe('panel')
  })

  it('replaces prior tagged panel stylesheets on module reload without letting a stale instance clobber the newer one', async () => {
    const first = await import('../../src/client/panel/styles.ts')
    first.ensureStyle()
    const firstNode = document.head.querySelector('style[data-dsh-ntr-style="panel"]')
    expect(firstNode).not.toBeNull()

    // Same module instance reuses the connected node.
    first.ensureStyle()
    expect(document.head.querySelector('style[data-dsh-ntr-style="panel"]')).toBe(firstNode)

    // Simulated live plugin reload starts a fresh module instance in the same document.
    vi.resetModules()
    const second = await import('../../src/client/panel/styles.ts')
    second.ensureStyle()
    const secondNode = document.head.querySelector('style[data-dsh-ntr-style="panel"]')

    expect(Array.from(document.head.querySelectorAll('style[data-dsh-ntr-style="panel"]'))).toHaveLength(1)
    expect(firstNode?.isConnected).toBe(false)
    expect(secondNode).not.toBe(firstNode)

    // A still-mounted component from the old module instance must not overwrite the newer sheet.
    first.ensureStyle()
    expect(document.head.querySelector('style[data-dsh-ntr-style="panel"]')).toBe(secondNode)
    expect(secondNode?.isConnected).toBe(true)

    // If the sheet is completely removed from the document, the module recovers by remounting it.
    document.head.innerHTML = ''
    first.ensureStyle()
    expect(document.head.querySelectorAll('style[data-dsh-ntr-style="panel"]')).toHaveLength(1)
  })

  it('keeps base rows horizontal, guards select sizing, and avoids bare row stacking at 640px', async () => {
    const { ensureStyle } = await import('../../src/client/panel/styles.ts')
    ensureStyle()
    const css = document.head.querySelector('style[data-dsh-ntr-style="panel"]')?.textContent ?? ''

    expect(css).toMatch(/\.dwa-preference-row\s*\{[^}]*flex-direction:\s*row;/)
    expect(css).toMatch(/\.dwa-title-short-row\s*\{[^}]*flex-direction:\s*row;/)
    expect(css).toMatch(/\.dwa-title-short-controls\s*\{[^}]*width:\s*auto;/)
    expect(css).toMatch(/\.dwa-title-short-input\s*\{[^}]*flex:\s*none;/)
    expect(css).toMatch(/\.dwa-preference-row\s*>\s*\.dwa-select\s*\{[^}]*flex:\s*0\s+0\s+auto;[^}]*width:\s*220px;/)

    const at640Start = css.indexOf('@container (max-width: 640px)')
    expect(at640Start).toBeGreaterThan(-1)
    const at640Block = css.slice(at640Start, css.indexOf('@media (pointer: coarse)', at640Start))
    expect(at640Block).not.toMatch(/\.dwa-preference-row\s*\{[^}]*flex-direction:\s*column/)
    expect(at640Block).toMatch(/\.dwa-preference-row\.is-wrap-narrow\s*\{[^}]*flex-direction:\s*column/)
  })

  it('delegates outer horizontal padding to the shell and aligns panel density with host settings', async () => {
    const { ensureStyle } = await import('../../src/client/panel/styles.ts')
    ensureStyle()
    const css = document.head.querySelector('style[data-dsh-ntr-style="panel"]')?.textContent ?? ''

    expect(css).toMatch(/\.dwa-root\s*\{[^}]*padding:\s*8px\s+0;/)
    expect(css).not.toMatch(/@media\s*\(max-width:\s*640px\)\s*\{\s*\.dwa-root\s*\{[^}]*padding:/)
    expect(css).toMatch(/\.dwa-root,\s*\.dwa-login-strip,\s*\.ntr-auth-banner,\s*\.dwa-feedback-layer\s*\{[^}]*--ntr-font:\s*13px;[^}]*--ntr-font-sm:\s*12px;[^}]*--ntr-font-xs:\s*11px;/)
    expect(css).toMatch(/\.dwa-root,\s*\.dwa-root\s+\.dwa-login-strip,\s*\.dwa-feedback-layer\s*\{[^}]*--ntr-font:\s*14px;[^}]*--ntr-font-sm:\s*13px;[^}]*--ntr-font-xs:\s*12px;/)
    expect(css).toMatch(/\.dwa-page-title\s*\{[^}]*font-size:\s*18px;[^}]*line-height:\s*28px;/)
    expect(css).toMatch(/\.dwa-page-actions\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;[^}]*gap:\s*8px;[^}]*margin-left:\s*auto;/)
    expect(css).toMatch(/\.dwa-btn\s*\{[^}]*min-height:\s*34px;/)
    const btnPos = css.indexOf('.dwa-btn {')
    const expandPos = css.indexOf('.dwa-btn.dwa-expand-btn {')
    expect(expandPos).toBeGreaterThan(btnPos)
    expect(css).toMatch(/\.dwa-btn\.dwa-expand-btn\s*\{[^}]*width:\s*34px;[^}]*height:\s*34px;[^}]*padding:\s*0;/)
    expect(css).toMatch(/\.dwa-expand-btn\s*>\s*svg\s*\{[^}]*width:\s*16px;[^}]*height:\s*16px;/)
    expect(css).toMatch(/\.dwa-select\s*\{[^}]*min-height:\s*34px;/)
    expect(css).toMatch(/\.dwa-seg\s*>\s*button\s*\{[^}]*min-height:\s*30px;/)
    expect(css).toMatch(/\.dwa-preference-row\s*\{[^}]*padding:\s*14px\s+16px;/)
    expect(css).toMatch(/\.dwa-preference-block\s*\{[^}]*padding:\s*16px;/)
    expect(css).toMatch(/\.dwa-badge\s*\{[^}]*font-size:\s*11px;/)
    expect(css).toMatch(/@container\s*\(max-width:\s*640px\)[\s\S]*?\.dwa-tabs\s*\{[^}]*gap:\s*12px;[^}]*font-size:\s*var\(--ntr-font-sm\);/)

    const { ensureAcpStyle } = await import('../../src/client/acp-style.ts')
    ensureAcpStyle()
    const acpCss = Array.from(document.head.querySelectorAll('style'))
      .map(node => node.textContent ?? '')
      .find(text => text.includes('.ntr-acp-dialog-mask')) ?? ''
    expect(acpCss).toMatch(/\.ntr-acp-dialog-body\s*\{[^}]*padding:\s*0\s+24px\s+24px;[^}]*box-sizing:\s*border-box;/)
    expect(acpCss).toMatch(/@media\s*\(max-width:\s*640px\)[\s\S]*?\.ntr-acp-dialog-body\s*\{[^}]*padding:\s*0\s+16px\s+16px;/)
  })
})
