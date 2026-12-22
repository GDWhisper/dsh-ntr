// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { NtrBrandMark } from '../../src/client/panel/brand-mark.tsx'
import { mountPanel } from './harness.ts'

afterEach(() => {
  cleanup()
})

describe('NtrBrandMark', () => {
  it('renders the 36px open-frame N mark with synced 3-color hold/shift, spinning diamond, and reduced-motion guard', () => {
    const { container } = render(<NtrBrandMark />)
    const svg = container.querySelector('svg.dwa-brand-mark')
    expect(svg).not.toBeNull()
    expect(svg!.getAttribute('aria-hidden')).toBe('true')
    expect(svg!.getAttribute('width')).toBe('36')
    expect(svg!.getAttribute('height')).toBe('36')
    expect(svg!.getAttribute('viewBox')).toBe('0 0 36 36')
    expect(svg!.querySelectorAll('mask, defs, [id]').length).toBe(0)
    expect(svg!.querySelectorAll('path').length).toBe(2)

    const core = svg!.querySelector('g.ntr-bm-core-spin rect.ntr-bm-core')
    expect(core).not.toBeNull()
    expect(core!.getAttribute('x')).toBe('22.6')
    expect(core!.getAttribute('y')).toBe('4.8')
    expect(core!.getAttribute('width')).toBe('9.2')
    expect(core!.getAttribute('height')).toBe('9.2')
    expect(core!.getAttribute('rx')).toBe('2.3')
    expect(core!.getAttribute('transform')).toBe('rotate(45 27.2 9.4)')

    const css = svg!.querySelector('style')?.textContent ?? ''
    expect(css).toContain('.ntr-bm-shell { stroke: #4D6BFE; animation: ntr-bm-stroke 6s ease-in-out infinite; }')
    expect(css).toContain('.ntr-bm-n { stroke: #7C3AED; animation: ntr-bm-stroke 6s ease-in-out -2s infinite; }')
    expect(css).toContain('.ntr-bm-core { fill: #06B6D4; animation: ntr-bm-fill 6s ease-in-out -4s infinite; }')
    expect(css).toContain('transform-box: view-box;')
    expect(css).toContain('transform-origin: 27.2px 9.4px;')
    expect(css).toContain('@keyframes ntr-bm-stroke')
    expect(css).toContain('@keyframes ntr-bm-fill')
    expect(css).toContain('@keyframes ntr-bm-spin')

    const reducedAt = css.indexOf('@media (prefers-reduced-motion: reduce)')
    expect(reducedAt).toBeGreaterThan(css.indexOf('@keyframes ntr-bm-spin'))
    const reducedBlock = css.slice(reducedAt)
    for (const sel of ['.ntr-bm-shell', '.ntr-bm-n', '.ntr-bm-core', '.ntr-bm-core-spin']) {
      expect(reducedBlock).toContain(sel)
    }
    expect(reducedBlock).toContain('animation: none;')
  })

  it('mounts inside the settings page heading without changing its accessible name', async () => {
    await mountPanel()
    const heading = screen.getByRole('heading', { name: 'NTR 设置' })
    expect(heading.classList.contains('dwa-page-title')).toBe(true)
    const mark = heading.querySelector('svg.dwa-brand-mark')
    expect(mark).not.toBeNull()
    expect(mark!.getAttribute('aria-hidden')).toBe('true')
  })
})
