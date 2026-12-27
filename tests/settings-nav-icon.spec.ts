// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { SETTINGS_NAV_LABEL, installSettingsNavIcon } from '../src/client/settings-nav-icon.ts'

/** Flush the rAF-coalesced scan the installer schedules. */
const flushRaf = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))

/** Build the host's settings nav row: nav > button > span(label) + gear svg. */
function makeNavRow(labelText: string) {
  document.body.innerHTML = ''
  const nav = document.createElement('nav')
  const button = document.createElement('button')
  const span = document.createElement('span')
  span.textContent = labelText
  const gear = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  gear.setAttribute('width', '16')
  gear.setAttribute('height', '16')
  gear.setAttribute('class', 'navIcon')
  button.appendChild(span)
  button.appendChild(gear)
  nav.appendChild(button)
  document.body.appendChild(nav)
  return { nav, button, span, gear }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('installSettingsNavIcon', () => {
  it('swaps the gear on the row whose label matches, copying geometry and class', async () => {
    const { button, gear } = makeNavRow(SETTINGS_NAV_LABEL)
    const cleanup = installSettingsNavIcon()
    await flushRaf()

    const glyph = button.querySelector('svg')
    expect(glyph).not.toBeNull()
    expect(glyph).not.toBe(gear)
    expect(glyph!.getAttribute('width')).toBe('16')
    expect(glyph!.getAttribute('height')).toBe('16')
    expect(glyph!.getAttribute('class')).toBe('navIcon')
    expect(glyph!.getAttribute('aria-hidden')).toBe('true')
    // Open-frame N with floating diamond core: two stroked paths (shell + N)
    // and one rotated rounded diamond rect, using currentColor with no masks or ids.
    expect(glyph!.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(glyph!.getAttribute('fill')).toBe('none')
    const paths = Array.from(glyph!.querySelectorAll('path'))
    expect(paths.length).toBe(2)
    for (const path of paths) expect(path.getAttribute('stroke')).toBe('currentColor')
    const core = glyph!.querySelector('rect')
    expect(core).not.toBeNull()
    expect(core!.getAttribute('fill')).toBe('currentColor')
    expect(core!.getAttribute('transform')).toContain('rotate(45')
    expect(glyph!.querySelectorAll('mask, defs, [id]').length).toBe(0)
    expect(button.hasAttribute('data-dsh-ntr-nav-icon')).toBe(true)
    cleanup()
  })

  it('leaves the gear untouched on a non-matching row', async () => {
    const { button, gear } = makeNavRow('Other Section')
    const cleanup = installSettingsNavIcon()
    await flushRaf()

    expect(button.querySelector('svg')).toBe(gear)
    expect(button.hasAttribute('data-dsh-ntr-nav-icon')).toBe(false)
    cleanup()
  })

  it('is idempotent across repeated scans and observer re-triggers', async () => {
    const { button } = makeNavRow(SETTINGS_NAV_LABEL)
    const cleanup = installSettingsNavIcon()
    await flushRaf()
    const firstGlyph = button.querySelector('svg')
    expect(firstGlyph!.hasAttribute('data-dsh-ntr-glyph')).toBe(true)

    // Simulate a DOM mutation that re-fires the observer, then flush again.
    button.appendChild(document.createElement('i'))
    await flushRaf()
    await flushRaf()

    expect(button.querySelector('svg')).toBe(firstGlyph)
    expect(button.querySelectorAll('svg').length).toBe(1)
    cleanup()
  })

  it('re-swaps when React rebuilds the gear without our glyph marker', async () => {
    const { button, gear } = makeNavRow(SETTINGS_NAV_LABEL)
    const cleanup = installSettingsNavIcon()
    await flushRaf()
    const firstGlyph = button.querySelector('svg')
    expect(firstGlyph).not.toBe(gear)

    // A locale/key change makes React drop our glyph and insert a fresh gear.
    // The button-level marker survives, so a global-flag implementation would
    // never swap again; the glyph-level marker is what lets us recover.
    firstGlyph!.replaceWith(gear)
    expect(button.querySelector('svg')).toBe(gear)
    button.appendChild(document.createElement('i')) // fire the observer
    await flushRaf()
    await flushRaf()

    const secondGlyph = button.querySelector('svg')
    expect(secondGlyph).not.toBe(gear)
    expect(secondGlyph!.hasAttribute('data-dsh-ntr-glyph')).toBe(true)
    cleanup()
  })

  it('does not mint a second glyph when a foreign svg precedes our glyph', async () => {
    const { button } = makeNavRow(SETTINGS_NAV_LABEL)
    const cleanup = installSettingsNavIcon()
    await flushRaf()
    const glyph = button.querySelector('svg')!

    // React inserts an unrelated svg AHEAD of our glyph. Keying on "first svg"
    // would treat it as a gear and mint a second glyph; the whole-row marker
    // check must skip the row instead.
    const foreign = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    button.insertBefore(foreign, glyph)
    button.appendChild(document.createElement('i')) // fire the observer
    await flushRaf()
    await flushRaf()

    expect(button.querySelectorAll('[data-dsh-ntr-glyph]').length).toBe(1)
    expect(button.contains(glyph)).toBe(true)
    cleanup()
  })

  it('two concurrent installers do not cross-restore each other on cleanup', async () => {
    const { button } = makeNavRow(SETTINGS_NAV_LABEL)
    const cleanupA = installSettingsNavIcon()
    await flushRaf()
    const cleanupB = installSettingsNavIcon() // sees the glyph, swaps nothing
    await flushRaf()

    expect(button.querySelectorAll('[data-dsh-ntr-glyph]').length).toBe(1)
    cleanupA() // restores the gear (glyph was still connected)
    await flushRaf()

    // B's records are empty, so its cleanup must be a no-op and not re-swap.
    cleanupB()
    await flushRaf()
    expect(button.querySelectorAll('[data-dsh-ntr-glyph]').length).toBe(0)
    expect(button.querySelector('svg')!.getAttribute('class')).toBe('navIcon')
  })

  it('cleanup restores the original gear and drops the marker', async () => {
    const { button, gear } = makeNavRow(SETTINGS_NAV_LABEL)
    const cleanup = installSettingsNavIcon()
    await flushRaf()
    expect(button.contains(gear)).toBe(false)

    cleanup()

    expect(button.querySelector('svg')).toBe(gear)
    expect(button.hasAttribute('data-dsh-ntr-nav-icon')).toBe(false)
    // A post-cleanup mutation must not re-apply (observer disconnected).
    button.appendChild(document.createElement('i'))
    await flushRaf()
    expect(button.querySelector('svg')).toBe(gear)
  })

  it('re-applies on a freshly mounted row after the first was torn down', async () => {
    const first = makeNavRow(SETTINGS_NAV_LABEL)
    const cleanup = installSettingsNavIcon()
    await flushRaf()
    expect(first.button.hasAttribute('data-dsh-ntr-nav-icon')).toBe(true)

    // Panel closes: its nav unmounts. A fresh mount must be swapped again.
    document.body.innerHTML = ''
    const second = makeNavRow(SETTINGS_NAV_LABEL)
    // Trigger the observer with the new subtree.
    second.nav.appendChild(document.createElement('i'))
    await flushRaf()
    await flushRaf()

    expect(second.button.hasAttribute('data-dsh-ntr-nav-icon')).toBe(true)
    expect(second.button.querySelectorAll('path').length).toBe(2)
    expect(second.button.querySelector('rect')).not.toBeNull()
    cleanup()
  })

  it('leaves the fixed 3-color NTR brand mark untouched when another nav row is named NTR', async () => {
    const { nav, button: settingsBtn, gear: settingsGear } = makeNavRow(SETTINGS_NAV_LABEL)
    const assistantBtn = document.createElement('button')
    const assistantLabel = document.createElement('span')
    assistantLabel.textContent = SETTINGS_NAV_LABEL
    const glyphWrap = document.createElement('span')
    glyphWrap.className = 'ntr-asst-nav-icon'
    const brandSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    brandSvg.setAttribute('class', 'dwa-brand-mark')
    glyphWrap.appendChild(brandSvg)
    assistantBtn.appendChild(assistantLabel)
    assistantBtn.appendChild(glyphWrap)
    nav.appendChild(assistantBtn)

    const cleanup = installSettingsNavIcon()
    await flushRaf()

    // The real settings row still gets swapped to the monochrome NTR glyph.
    expect(settingsBtn.querySelector('svg')).not.toBe(settingsGear)
    expect(settingsBtn.hasAttribute('data-dsh-ntr-nav-icon')).toBe(true)
    // The assistant launcher named "NTR" keeps its nested 3-color brand mark.
    expect(assistantBtn.querySelector('svg')).toBe(brandSvg)
    expect(assistantBtn.hasAttribute('data-dsh-ntr-nav-icon')).toBe(false)

    // Minimal assistant logo variant is also preserved when named "NTR".
    const minimalBtn = document.createElement('button')
    const minimalLabel = document.createElement('span')
    minimalLabel.textContent = SETTINGS_NAV_LABEL
    const minimalSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    minimalSvg.setAttribute('class', 'ntr-asst-logo-minimal')
    minimalSvg.setAttribute('data-ntr-logo', '1')
    minimalBtn.appendChild(minimalLabel)
    minimalBtn.appendChild(minimalSvg)
    nav.appendChild(minimalBtn)
    await flushRaf()
    expect(minimalBtn.querySelector('svg')).toBe(minimalSvg)
    expect(minimalBtn.hasAttribute('data-dsh-ntr-nav-icon')).toBe(false)
    cleanup()
  })
})
