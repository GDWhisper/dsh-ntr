/**
 * @vitest-environment jsdom
 *
 * Conversation content, assistant surfaces, and code/diff views must follow
 * the host's font-size settings (`dsh-client-ui-theme`) instead of hard-coded
 * pixel sizes. Settings chrome, native-looking menus, badges, and TodoPanel
 * mirrors intentionally keep the host's fixed-size scale (host copy: "字号大小 —
 * 仅影响会话内容的字号").
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ensureAcpStyle } from '../src/client/acp-style.ts'
import { ELICITATION_STYLE } from '../src/client/elicitation-style.ts'
import { ensureAssistantStyle } from '../src/client/assistant-style.ts'

function mountedCss(marker: string): string {
  return Array.from(document.head.querySelectorAll('style'))
    .map(node => node.textContent ?? '')
    .find(text => text.includes(marker)) ?? ''
}

/** Find a simple rule body by its exact selector text (outside media blocks too). */
function ruleBody(css: string, selector: string): string {
  const blocks = css.match(/[^{}]+\{[^{}]*\}/g) ?? []
  const found = blocks.filter((block) => {
    const head = block.slice(0, block.indexOf('{')).replace(/\/\*[\s\S]*?\*\//g, '').trim()
    const selectors = head.split(',').map(s => s.trim())
    return selectors.includes(selector)
  })
  if (found.length === 0) {
    throw new Error(`No rule found for ${selector}`)
  }
  // Merge in source order (later declarations override earlier ones), which
  // mirrors how the same selector gets amended later in a stylesheet.
  return found.map(block => block.slice(block.indexOf('{') + 1, -1)).join('\n')
}

function prop(body: string, name: string): string | undefined {
  const m = body.match(new RegExp(`(?:^|[;\\s])${name}\\s*:\\s*([^;}]+)`))
  return m?.[1]?.trim()
}

afterEach(() => {
  vi.resetModules()
})

describe('host font-size scale integration', () => {
  it('binds conversation bodies and assistant prose to --dsh-content-font-size with matching line-height delta', () => {
    ensureAcpStyle()
    ensureAssistantStyle()
    const acpCss = mountedCss('.ntr-acp-dialog-mask')
    const asstCss = document.head.querySelector('style[data-dsh-ntr-style="assistant"]')?.textContent ?? ''
    expect(acpCss).toContain('.ntr-permission-card')
    expect(asstCss).toContain('.ntr-asst-msg-user')

    for (const [css, selector, lineBase] of [
      [acpCss, '.ntr-acp-bubble', 22],
      [asstCss, '.ntr-asst-msg-user', 22],
      [asstCss, '.ntr-asst-msg-assistant', 24],
      [asstCss, '.ntr-asst-textarea', 22],
    ] as const) {
      const body = ruleBody(css, selector)
      expect(prop(body, 'font-size'), selector).toBe('var(--dsh-content-font-size, 14px)')
      expect(prop(body, 'line-height'), selector).toBe(`calc(${lineBase}px + var(--dsh-content-font-delta, 0px))`)
    }
  })

  it('binds permission cards, question forms, elicitation forms, banners, and assistant secondary rows to the secondary scale', () => {
    ensureAcpStyle()
    ensureAssistantStyle()
    const acpCss = mountedCss('.ntr-acp-dialog-mask')
    const asstCss = document.head.querySelector('style[data-dsh-ntr-style="assistant"]')?.textContent ?? ''
    const secVar = 'var(--dsh-content-font-size-secondary, 13px)'

    for (const selector of [
      '.ntr-pending-dock',
      '.ntr-permission-option',
      '.ntr-question-title',
      '.ntr-question-option',
      '.ntr-question-input',
      '.ntr-released-banner',
      '.ntr-handoff-banner',
      '.ntr-quota-banner',
      '.ntr-auth-banner',
      '.ntr-save-guard-toast',
      '.ntr-acp-tool-head',
      '.ntr-acp-plan-row',
    ]) {
      expect(prop(ruleBody(acpCss, selector), 'font-size'), selector).toBe(secVar)
    }
    for (const selector of ['.ntr-elicit-card', '.ntr-elicit-option', '.ntr-elicit-input', '.ntr-elicit-submit']) {
      expect(prop(ruleBody(ELICITATION_STYLE, selector), 'font-size'), selector).toBe(secVar)
    }
    for (const selector of ['.ntr-asst-root', '.ntr-asst-btn', '.ntr-asst-pill-btn', '.ntr-asst-banner', '.ntr-asst-scope-btn', '.ntr-asst-section-title']) {
      expect(prop(ruleBody(asstCss, selector), 'font-size'), selector).toBe(secVar)
    }

    // Secondary-scale elements must carry the secondary line-height delta (not
    // the primary delta or a unitless ratio that drifts out of sync).
    for (const selector of ['.ntr-pending-dock', '.ntr-permission-option', '.ntr-question-title', '.ntr-acp-plan-row']) {
      expect(prop(ruleBody(acpCss, selector), 'line-height'), selector).toContain('var(--dsh-content-font-delta-secondary, 0px)')
    }
  })

  it('follows the host code-font settings (0.4.0 codeFontSize + code family) on code blocks, diffs, and tool output', () => {
    ensureAcpStyle()
    const acpCss = mountedCss('.ntr-acp-dialog-mask')
    for (const selector of ['.ntr-acp-code', '.ntr-acp-tool-body', '.ntr-acp-diff-body', '.ntr-tool-diff-body', '.ntr-tool-diff-head']) {
      const body = ruleBody(acpCss, selector)
      expect(prop(body, 'font-family'), selector).toContain('var(--ds-font-family-code')
      expect(prop(body, 'font-size'), selector).toBe('var(--dsh-code-font-size, 11px)')
      expect(prop(body, 'line-height'), selector).toContain('var(--dsh-code-font-delta, 0px)')
    }
    const inlineCode = ruleBody(acpCss, '.ntr-acp-inline-code')
    expect(prop(inlineCode, 'font-size')).toBe('calc(12px + var(--dsh-code-font-delta, 0px))')
    expect(prop(inlineCode, 'line-height')).toBe('calc(19px + var(--dsh-code-font-delta, 0px))')
    // Tool IO card consumes the host's code-block-small font shorthand token.
    expect(prop(ruleBody(acpCss, '.ntr-tool-io-card'), 'font')).toContain('--dsw-font-markdown-code-block-small')
  })

  it('keeps settings chrome, native picker triggers, and TodoPanel mirror on their fixed host scales', async () => {
    const { ensureStyle } = await import('../src/client/panel/styles.ts')
    ensureStyle()
    const panelCss = document.head.querySelector('style[data-dsh-ntr-style="panel"]')?.textContent ?? ''
    ensureAcpStyle()
    const acpCss = mountedCss('.ntr-acp-dialog-mask')

    // Settings page scale (14/13/12 in dialog and feedback portal, 13/12/11 in dock strip) is unchanged.
    expect(panelCss).toMatch(/\.dwa-root,\s*\.dwa-root\s+\.dwa-login-strip,\s*\.dwa-feedback-layer\s*\{[^}]*--ntr-font:\s*14px;[^}]*--ntr-font-sm:\s*13px;[^}]*--ntr-font-xs:\s*12px;/)
    expect(prop(ruleBody(panelCss, '.dwa-root'), 'font-size')).toBe('var(--ntr-font)')
    expect(prop(ruleBody(panelCss, '.dwa-page-title'), 'font-size')).toBe('18px')

    // Settings-page mirror of ElicitationAskCard stays on --ntr-font-*.
    expect(prop(ruleBody(panelCss, '.dwa-root .ntr-elicit-card'), 'font-size')).toBe('var(--ntr-font-sm)')
    expect(prop(ruleBody(panelCss, '.dwa-root .ntr-elicit-title'), 'font-size')).toBe('var(--ntr-font)')
    expect(prop(ruleBody(panelCss, '.dwa-root .ntr-elicit-field-desc'), 'font-size')).toBe('var(--ntr-font-xs)')

    // Native-select triggers and composer seats mirror ModelSelect's fixed 13px.
    expect(prop(ruleBody(acpCss, '.ntr-nselect-trigger'), 'font-size')).toBe('13px')
    expect(prop(ruleBody(acpCss, '.ntr-advisor-control'), 'font-size')).toBe('13px')
    expect(prop(ruleBody(acpCss, '.ntr-acp-chip'), 'font-size')).toBe('12px')

    // Plan dock mirrors native TodoPanel's fixed 13px rows.
    expect(prop(ruleBody(acpCss, '.ntr-plan-title'), 'font-size')).toBe('13px')
    expect(prop(ruleBody(acpCss, '.ntr-plan-item'), 'font-size')).toBe('13px')

    // Coarse-pointer input auto-zoom guards still pin 16px on touch screens.
    expect(acpCss).toContain('.ntr-elicit-input { font-size: 16px; }')
    const asstOverlayCss = document.head.querySelector('style[data-dsh-ntr-style="assistant-overlay"]')?.textContent ?? ''
    expect(asstOverlayCss).toMatch(/@media\s*\(pointer:\s*coarse\)\s*\{[^}]*\.ntr-asst-textarea\s*\{\s*font-size:\s*16px;/)
  })

  it('keeps coarse-pointer 16px input guards after the variable-sized base rules in stylesheet order', () => {
    ensureAcpStyle()
    const acpCss = mountedCss('.ntr-acp-dialog-mask')
    const lastElicitInput = acpCss.lastIndexOf('.ntr-elicit-input { font-size: 16px; }')
    const firstElicitInput = acpCss.indexOf('.ntr-elicit-input {')
    expect(firstElicitInput).toBeGreaterThan(-1)
    expect(lastElicitInput).toBeGreaterThan(firstElicitInput)

    ensureAssistantStyle()
    const overlayCss = document.head.querySelector('style[data-dsh-ntr-style="assistant-overlay"]')?.textContent ?? ''
    const mainCss = document.head.querySelector('style[data-dsh-ntr-style="assistant"]')?.textContent ?? ''
    expect(overlayCss.indexOf('font-size: 16px;')).toBeGreaterThan(overlayCss.indexOf('.ntr-asst-textarea {'))
    expect(mainCss).toContain('font-family: inherit')
  })
})
