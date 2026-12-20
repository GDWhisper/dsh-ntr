// @vitest-environment jsdom
/**
 * NTR empty-hero agent-icon particle layer: SVG markup serialization (single
 * source from AGENT_ART), pixel-to-particle sampling, selected-agent
 * resolution, component gating, and PixelWhale suppression rule.
 */
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_ART, agentLogoSvgMarkup, type AgentBrand } from '../src/client/agent-icon.tsx'
import {
  computeHeroLayout,
  createHeroParticleEngine,
  parseColorToRgb,
  samplePixelsToTargets,
  svgMarkupToDataUrl,
} from '../src/client/hero-particles-engine.ts'
import { HERO_PARTICLES_ACTIVE_ATTR, NtrHeroParticles, resolveHeroParticleSource } from '../src/client/hero-particles.tsx'
import { extractAuroraPalette } from '../src/client/hero-backdrop-styles.ts'
import { validateHeroBackdrop } from '../src/impl/validate.ts'
import type { AcpStore, UiState } from '../src/client/store.ts'
import { DEFAULT_HERO_BACKDROP, normalizeHeroBackdrop, type AgentView } from '../src/protocol.ts'

afterEach(() => {
  cleanup()
  document.documentElement.removeAttribute('data-ntr-acp')
  document.documentElement.removeAttribute(HERO_PARTICLES_ACTIVE_ATTR)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function makeAgent(partial: Partial<AgentView> & { id: string }): AgentView {
  return {
    title: partial.id,
    command: 'cmd',
    args: [],
    state: 'stopped',
    sessionCount: 0,
    ...partial,
  }
}

function makeUi(overrides: Partial<UiState> = {}): UiState {
  return {
    agents: [
      makeAgent({ id: 'claude', title: 'Claude Code' }),
      makeAgent({ id: 'gemini', title: 'Gemini CLI' }),
      makeAgent({ id: 'custom', title: 'Custom', icon: '  data:image/png;base64,AAAA  ' }),
    ],
    detected: [],
    rosterLoaded: true,
    defaultAgent: undefined,
    autoDefault: undefined,
    idleTimeoutMinutes: 30,
    busy: false,
    error: undefined,
    notice: undefined,
    sessions: [],
    selectedSessionId: undefined,
    chatSessions: [],
    chatSessionsFor: undefined,
    chatBoundAgent: {},
    chatLockedAgent: {},
    chatPendingLock: {},
    chatChoice: {},
    acpMode: {},
    heroBackdrop: { ...DEFAULT_HERO_BACKDROP },
    stagedSession: undefined,
    seatDiag: 'idle',
    permissionSeatDiag: 'idle',
    slashDiag: 'idle',
    catalogByAgent: {},
    ...overrides,
  } as UiState
}

function makeStore(ui: UiState): AcpStore {
  return {
    getSnapshot: () => ui,
    subscribe: () => () => {},
  } as unknown as AcpStore
}

describe('agentLogoSvgMarkup', () => {
  it('serializes every brand in AGENT_ART plus generic with no unresolved currentColor', () => {
    const brands: AgentBrand[] = [...(Object.keys(AGENT_ART) as Exclude<AgentBrand, 'generic'>[]), 'generic']
    for (const brand of brands) {
      const svg = agentLogoSvgMarkup(brand, 'rgb(30, 41, 59)')
      expect(svg.startsWith('<svg ')).toBe(true)
      expect(svg.endsWith('</svg>')).toBe(true)
      expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"')
      expect(svg).not.toContain('currentColor')
      const url = svgMarkupToDataUrl(svg)
      expect(url.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
    }
  })

  it('escapes custom ink attributes and keeps special colored gradients/masks', () => {
    const openai = agentLogoSvgMarkup('openai', 'rgb(10, 20, 30)')
    expect(openai).toContain('fill="rgb(10, 20, 30)"')
    const escaped = agentLogoSvgMarkup('generic', '" onclick="bad')
    expect(escaped).toContain('&quot; onclick=&quot;bad')
    expect(escaped).not.toContain('onclick="bad')
    expect(agentLogoSvgMarkup('gemini')).toContain('<linearGradient id="g0"')
    expect(agentLogoSvgMarkup('codebuddy')).toContain('<radialGradient id="cb"')
    expect(agentLogoSvgMarkup('antigravity')).toContain('<mask id="ag-m"')
    expect(agentLogoSvgMarkup('codex')).toContain('<linearGradient id="codex"')
    const opencode = agentLogoSvgMarkup('opencode', 'rgb(1, 2, 3)')
    expect(opencode).toContain('viewBox="0 0 32 40"')
    expect(opencode).toContain('opacity="0.25"')
    expect(agentLogoSvgMarkup('auggie')).toContain('viewBox="0 0 16 16"')
    const kiro = agentLogoSvgMarkup('kiro')
    expect(kiro).toContain('fill="#9046FF"')
    expect(kiro).toContain('fill="#fff"')
    expect(kiro).toContain('fill="#000"')
    expect(agentLogoSvgMarkup('qoder', 'rgb(4, 5, 6)')).toContain('fill="rgb(4, 5, 6)"')
    expect(agentLogoSvgMarkup('kimi', 'rgb(7, 8, 9)')).toContain('fill="rgb(7, 8, 9)"')
    const cbCutout = agentLogoSvgMarkup('codebuddy', 'rgb(15, 17, 21)', { cutoutBadges: true })
    expect(cbCutout).toContain('<mask id="cb-m"')
    expect(cbCutout).toContain('mask="url(#cb-m)"')
    const kiroCutout = agentLogoSvgMarkup('kiro', 'rgb(15, 17, 21)', { cutoutBadges: true })
    expect(kiroCutout).toContain('<mask id="kiro-m"')
    expect(kiroCutout).toContain('mask="url(#kiro-m)"')
  })
})

describe('hero particle math helpers', () => {
  it('parses rgb, rgba, percentage rgb, short/long hex colors and falls back safely', () => {
    expect(parseColorToRgb('rgb(17, 24, 39)')).toEqual([17, 24, 39])
    expect(parseColorToRgb('rgba(217, 119, 87, 0.5)')).toEqual([217, 119, 87])
    expect(parseColorToRgb('rgb(100%, 50%, 0%)')).toEqual([255, 128, 0])
    expect(parseColorToRgb('#0af')).toEqual([0, 170, 255])
    expect(parseColorToRgb('#d97757')).toEqual([217, 119, 87])
    expect(parseColorToRgb('not-a-color')).toEqual([120, 125, 135])
  })

  it('positions the hero icon slightly above vertical center and clamps scale', () => {
    expect(computeHeroLayout(1000, 800)).toEqual({ cx: 500, cy: 384, scale: 640 })
    expect(computeHeroLayout(1400, 1000)).toEqual({ cx: 700, cy: 480, scale: 720 })
    expect(computeHeroLayout(200, 200)).toEqual({ cx: 100, cy: 96, scale: 220 })
  })

  it('returns empty targets for transparent or undersized pixel buffers', () => {
    expect(samplePixelsToTargets(new Uint8ClampedArray(0), 0, 0, { isDark: false, ink: [0, 0, 0] })).toEqual([])
    const blank = new Uint8ClampedArray(8 * 8 * 4)
    expect(samplePixelsToTargets(blank, 8, 8, { isDark: false, ink: [0, 0, 0] })).toEqual([])
  })

  it('classifies dark slate theme inks as mono and keeps monochrome PNGs visible', () => {
    // Regression: HSV saturation blew up on #111827 / #1e293b / #0f172a and
    // misclassified monochrome marks as chromatic (2x intended opacity).
    const slate = new Uint8ClampedArray([
      17, 24, 39, 255,
      30, 41, 59, 255,
      15, 23, 42, 255,
    ])
    const slateTargets = samplePixelsToTargets(slate, 3, 1, { isDark: false, ink: [17, 24, 39] })
    expect(slateTargets).toHaveLength(3)
    for (const p of slateTargets) {
      expect(p.mono).toBe(true)
      expect(p.a).toBeCloseTo(0.24, 3)
    }

    // Pure white-on-transparent PNG in light mode and pure black-on-transparent
    // PNG in dark mode must NOT vanish into cutouts.
    const whitePng = new Uint8ClampedArray([255, 255, 255, 255, 248, 248, 248, 255])
    const whiteLight = samplePixelsToTargets(whitePng, 2, 1, { isDark: false, ink: [17, 24, 39] })
    expect(whiteLight).toHaveLength(2)
    expect(whiteLight.every(p => p.mono && p.r === 17 && p.g === 24 && p.b === 39)).toBe(true)

    const blackPng = new Uint8ClampedArray([0, 0, 0, 255, 12, 12, 12, 255])
    const blackDark = samplePixelsToTargets(blackPng, 2, 1, { isDark: true, ink: [235, 238, 242] })
    expect(blackDark).toHaveLength(2)
    expect(blackDark.every(p => p.mono && p.r === 235 && p.g === 238 && p.b === 242)).toBe(true)
  })

  it('keeps the currentColor half of multi-tone marks with real host theme inks (Qoder/Kimi regression)', () => {
    // Host `--dsw-alias-label-primary` is rgb(15, 17, 21) in light mode and
    // rgb(249, 250, 251) in dark mode. RGB-threshold cutout skipping used to
    // erase the entire `currentColor` half of Qoder and Kimi.
    const w = 4
    const h = 1
    const qoderLight = new Uint8ClampedArray([
      // Two chromatic green pixels (#2ADB5C)
      42, 219, 92, 255,
      42, 219, 92, 255,
      // Two host light-mode ink pixels rgb(15, 17, 21)
      15, 17, 21, 255,
      15, 17, 21, 255,
    ])
    const light = samplePixelsToTargets(qoderLight, w, h, { isDark: false, ink: [15, 17, 21] })
    expect(light).toHaveLength(4)
    expect(light.filter(p => !p.mono)).toHaveLength(2)
    expect(light.filter(p => p.mono)).toHaveLength(2)

    const qoderDark = new Uint8ClampedArray([
      42, 219, 92, 255,
      42, 219, 92, 255,
      249, 250, 251, 255,
      249, 250, 251, 255,
    ])
    const dark = samplePixelsToTargets(qoderDark, w, h, { isDark: true, ink: [249, 250, 251] })
    expect(dark).toHaveLength(4)
    expect(dark.filter(p => !p.mono)).toHaveLength(2)
    expect(dark.filter(p => p.mono)).toHaveLength(2)
    expect(dark.find(p => !p.mono)!.a).toBeGreaterThan(light.find(p => !p.mono)!.a)
  })

  it('downsamples deterministically when exceeding maxParticles and normalizes to [-0.5, 0.5]', () => {
    const w = 16
    const h = 16
    const data = new Uint8ClampedArray(w * h * 4)
    for (let i = 0; i < w * h; i++) {
      data[i * 4] = 80
      data[i * 4 + 1] = 140
      data[i * 4 + 2] = 240
      data[i * 4 + 3] = 255
    }
    const a = samplePixelsToTargets(data, w, h, { maxParticles: 40, isDark: false, ink: [0, 0, 0] })
    const b = samplePixelsToTargets(data, w, h, { maxParticles: 40, isDark: false, ink: [0, 0, 0] })
    expect(a.length).toBeLessThanOrEqual(40)
    expect(a).toEqual(b)
    for (const p of a) {
      expect(p.nx).toBeGreaterThanOrEqual(-0.5)
      expect(p.nx).toBeLessThanOrEqual(0.5)
      expect(p.ny).toBeGreaterThanOrEqual(-0.5)
      expect(p.ny).toBeLessThanOrEqual(0.5)
    }
  })
})

describe('resolveHeroParticleSource', () => {
  it('stands down outside confirmed NTR mode or without a resolved agent', () => {
    expect(resolveHeroParticleSource(makeUi({ stagedSession: undefined }))).toBeUndefined()
    expect(resolveHeroParticleSource(makeUi({ stagedSession: { sessionId: 's1', isAcp: false } }))).toBeUndefined()
    expect(resolveHeroParticleSource(makeUi({
      stagedSession: { sessionId: 's1', isAcp: true },
      agents: [],
      defaultAgent: undefined,
      autoDefault: undefined,
    }))).toBeUndefined()
  })

  it('follows locked -> bound -> default/autoDefault precedence and trims custom icon', () => {
    expect(resolveHeroParticleSource(makeUi({
      stagedSession: { sessionId: 's1', isAcp: true },
      autoDefault: { agentId: 'gemini' },
    }))?.agentId).toBe('gemini')

    expect(resolveHeroParticleSource(makeUi({
      stagedSession: { sessionId: 's1', isAcp: true },
      defaultAgent: 'claude',
      autoDefault: { agentId: 'gemini' },
    }))?.agentId).toBe('claude')

    const bound = resolveHeroParticleSource(makeUi({
      stagedSession: { sessionId: 's1', isAcp: true },
      defaultAgent: 'claude',
      chatBoundAgent: { s1: 'custom' },
    }))
    expect(bound?.agentId).toBe('custom')
    expect(bound?.icon).toBe('data:image/png;base64,AAAA')

    expect(resolveHeroParticleSource(makeUi({
      stagedSession: { sessionId: 's1', isAcp: true },
      defaultAgent: 'claude',
      chatBoundAgent: { s1: 'gemini' },
      chatLockedAgent: { s1: 'deleted-agent' },
    }))?.agentId).toBe('deleted-agent')
  })
})

describe('NtrHeroParticles', () => {
  it('mounts no canvas when not in hero or not in NTR mode while preserving children', () => {
    const acp = makeStore(makeUi({
      stagedSession: { sessionId: 's1', isAcp: true },
      defaultAgent: 'claude',
    }))
    const nonHero = render(
      <NtrHeroParticles hero={false} acp={acp}><div data-testid="child">hello</div></NtrHeroParticles>,
    )
    expect(nonHero.container.querySelector('canvas[data-ntr-hero-particles]')).toBeNull()
    expect(nonHero.getByTestId('child').textContent).toBe('hello')

    cleanup()
    const nonAcp = makeStore(makeUi({
      stagedSession: { sessionId: 's1', isAcp: false },
      defaultAgent: 'claude',
    }))
    const res = render(
      <NtrHeroParticles hero acp={nonAcp}><div data-testid="child">hello</div></NtrHeroParticles>,
    )
    expect(res.container.querySelector('canvas[data-ntr-hero-particles]')).toBeNull()
    expect(res.getByTestId('child').textContent).toBe('hello')
  })

  it('mounts the particle canvas in confirmed NTR hero mode, sets active attr, and injects whale-suppression CSS', () => {
    const acp = makeStore(makeUi({
      stagedSession: { sessionId: 's1', isAcp: true },
      defaultAgent: 'gemini',
    }))
    const { container, getByTestId, unmount } = render(
      <NtrHeroParticles hero acp={acp}><div data-testid="child">welcome</div></NtrHeroParticles>,
    )
    const canvas = container.querySelector('canvas[data-ntr-hero-particles]')
    expect(canvas).not.toBeNull()
    expect(canvas?.getAttribute('data-agent-id')).toBe('gemini')
    expect(canvas?.getAttribute('aria-hidden')).toBe('true')
    expect(document.documentElement.hasAttribute(HERO_PARTICLES_ACTIVE_ATTR)).toBe(true)
    expect(getByTestId('child').textContent).toBe('welcome')

    const styles = Array.from(document.head.querySelectorAll('style')).map(node => node.textContent ?? '').join('\n')
    expect(styles).toContain('html[data-ntr-acp][data-ntr-hero-particles-active] canvas[data-home-whale]')
    expect(styles).toContain('.ntr-hero-frame { display: contents; }')
    expect(styles).toContain('.ntr-hero-particles')

    unmount()
    expect(document.documentElement.hasAttribute(HERO_PARTICLES_ACTIVE_ATTR)).toBe(false)
  })

  it('keeps the whale active attr unset when roster is empty or backdrop is disabled in NTR hero mode', () => {
    const acp = makeStore(makeUi({
      stagedSession: { sessionId: 's1', isAcp: true },
      agents: [],
      defaultAgent: undefined,
      autoDefault: undefined,
    }))
    const { container } = render(
      <NtrHeroParticles hero acp={acp}><div data-testid="child">empty</div></NtrHeroParticles>,
    )
    expect(container.querySelector('canvas[data-ntr-hero-particles]')).toBeNull()
    expect(document.documentElement.hasAttribute(HERO_PARTICLES_ACTIVE_ATTR)).toBe(false)

    cleanup()
    const disabled = makeStore(makeUi({
      stagedSession: { sessionId: 's1', isAcp: true },
      defaultAgent: 'claude',
      heroBackdrop: { ...DEFAULT_HERO_BACKDROP, enabled: false },
    }))
    const res = render(
      <NtrHeroParticles hero acp={disabled}><div data-testid="child">off</div></NtrHeroParticles>,
    )
    expect(res.container.querySelector('canvas[data-ntr-hero-particles]')).toBeNull()
    expect(document.documentElement.hasAttribute(HERO_PARTICLES_ACTIVE_ATTR)).toBe(false)
  })
})

describe('aurora & constellation helpers and validation', () => {
  it('validates hero backdrop payloads and normalizes partial/invalid values safely', () => {
    expect(validateHeroBackdrop(DEFAULT_HERO_BACKDROP)).toEqual(DEFAULT_HERO_BACKDROP)
    expect(() => validateHeroBackdrop({ ...DEFAULT_HERO_BACKDROP, style: 'sparkle' })).toThrow()
    expect(() => validateHeroBackdrop({ ...DEFAULT_HERO_BACKDROP, enabled: 'yes' })).toThrow()
    expect(normalizeHeroBackdrop(undefined)).toEqual(DEFAULT_HERO_BACKDROP)
    expect(normalizeHeroBackdrop({ enabled: false, style: 'future', size: 'large' })).toEqual({
      ...DEFAULT_HERO_BACKDROP,
      enabled: false,
      size: 'large',
    })
  })

  it('extracts distinct brand colors for aurora and falls back tastefully for monochrome icons', () => {
    const chromatic = extractAuroraPalette([
      { r: 42, g: 219, b: 92, mono: false },
      { r: 44, g: 216, b: 94, mono: false },
      { r: 49, g: 134, b: 255, mono: false },
    ], [15, 17, 21], false)
    expect(chromatic).toHaveLength(3)
    expect(chromatic[0]!.g).toBeGreaterThan(200)

    const mono = extractAuroraPalette([
      { r: 15, g: 17, b: 21, mono: true },
    ], [15, 17, 21], false)
    expect(mono).toHaveLength(3)
    expect(mono[0]).toEqual({ r: 15, g: 17, b: 21 })
  })
})

describe('aurora & constellation engine switching', () => {
  it('switches between particles, constellation, and aurora without throwing or re-fetching image', async () => {
    const images: { src: string; onload: (() => void) | null }[] = []
    let strokeCalls = 0
    let lineToCalls = 0
    let gradCalls = 0
    let drawImageCalls = 0
    const compositeOps: string[] = []

    class FakeImage {
      src = ''
      naturalWidth = 32
      naturalHeight = 32
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor() { images.push(this) }
    }
    const origGetContext = HTMLCanvasElement.prototype.getContext
    vi.stubGlobal('Image', FakeImage)
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    HTMLCanvasElement.prototype.getContext = function () {
      return {
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        drawImage: () => { drawImageCalls++ },
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: () => { lineToCalls++ },
        arc: vi.fn(),
        fill: vi.fn(),
        stroke: () => { strokeCalls++ },
        fillRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        createRadialGradient: () => { gradCalls++; return { addColorStop: vi.fn() } },
        createLinearGradient: () => ({ addColorStop: vi.fn() }),
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        set globalCompositeOperation(v: string) { compositeOps.push(v) },
        get globalCompositeOperation() { return compositeOps[compositeOps.length - 1] ?? 'source-over' },
        getImageData: () => {
          const buf = new Uint8ClampedArray(128 * 128 * 4)
          for (let y = 32; y < 96; y++) {
            for (let x = 32; x < 96; x++) {
              const i = (y * 128 + x) * 4
              buf[i] = 42
              buf[i + 1] = 219
              buf[i + 2] = 92
              buf[i + 3] = 255
            }
          }
          return { width: 128, height: 128, data: buf }
        },
      } as unknown as CanvasRenderingContext2D
    } as typeof HTMLCanvasElement.prototype.getContext

    const canvas = document.createElement('canvas')
    canvas.style.color = 'rgb(15, 17, 21)'
    canvas.getBoundingClientRect = () => ({
      left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}),
    })
    document.body.appendChild(canvas)

    const engine = createHeroParticleEngine(canvas, DEFAULT_HERO_BACKDROP)
    try {
      engine.setSource({ key: 'qoder', agentId: 'qoder', title: 'Qoder' })
      images[0]!.onload?.()
      await Promise.resolve()
      await Promise.resolve()
      expect(images).toHaveLength(1)

      // Switch to constellation: strokes mesh edges without re-fetching image,
      // and caps total edges so huge/dense icons never stall frames.
      engine.setOptions({ ...DEFAULT_HERO_BACKDROP, style: 'constellation', density: 'dense' })
      expect(images).toHaveLength(1)
      expect(strokeCalls).toBeGreaterThan(0)
      expect(lineToCalls).toBeLessThanOrEqual(1150)

      // Switch to aurora: paints gradients + masked icon silhouette without re-fetching image
      compositeOps.length = 0
      engine.setOptions({ ...DEFAULT_HERO_BACKDROP, style: 'aurora' })
      expect(images).toHaveLength(1)
      expect(gradCalls).toBeGreaterThan(0)
      expect(drawImageCalls).toBeGreaterThan(1)
      // Must switch from source-in (base wash) to source-atop (orbs & sweep)
      // so transparent gradient stops never erase the icon silhouette.
      const sourceInIdx = compositeOps.indexOf('source-in')
      const sourceAtopIdx = compositeOps.indexOf('source-atop')
      expect(sourceInIdx).toBeGreaterThanOrEqual(0)
      expect(sourceAtopIdx).toBeGreaterThan(sourceInIdx)
    } finally {
      engine.dispose()
      HTMLCanvasElement.prototype.getContext = origGetContext
      canvas.remove()
    }
  })
})

describe('createHeroParticleEngine runtime lifecycle', () => {
  interface MockImage {
    src: string
    crossOrigin?: string
    decoding?: string
    naturalWidth: number
    naturalHeight: number
    onload: (() => void) | null
    onerror: (() => void) | null
  }

  function installEngineEnv(opts: { reducedMotion?: boolean; taintFirstImage?: boolean } = {}) {
    const images: MockImage[] = []
    const rafQueue: FrameRequestCallback[] = []
    let nextRafId = 1
    let arcCalls = 0
    let fillCalls = 0
    const fillStyles: string[] = []
    let imageDataCallCount = 0

    class FakeImage implements MockImage {
      src = ''
      crossOrigin?: string
      decoding?: string
      naturalWidth = 32
      naturalHeight = 32
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor() {
        images.push(this)
      }
    }

    vi.stubGlobal('Image', FakeImage)
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return nextRafId++
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal('matchMedia', () => ({
      matches: opts.reducedMotion === true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))

    const origGetContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
      return {
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        arc: () => { arcCalls++ },
        fill: () => { fillCalls++ },
        fillRect: vi.fn(),
        set fillStyle(v: string) { fillStyles.push(v) },
        get fillStyle() { return fillStyles[fillStyles.length - 1] ?? '' },
        getImageData: () => {
          imageDataCallCount++
          if (opts.taintFirstImage === true && imageDataCallCount === 1) {
            throw new Error('SecurityError: tainted canvas')
          }
          const buf = new Uint8ClampedArray(128 * 128 * 4)
          for (let y = 40; y < 80; y += 8) {
            for (let x = 40; x < 80; x += 8) {
              const i = (y * 128 + x) * 4
              buf[i] = 217
              buf[i + 1] = 119
              buf[i + 2] = 87
              buf[i + 3] = 255
            }
          }
          return { width: 128, height: 128, data: buf }
        },
      } as unknown as CanvasRenderingContext2D
    } as typeof HTMLCanvasElement.prototype.getContext

    const canvas = document.createElement('canvas')
    canvas.style.color = 'rgb(17, 24, 39)'
    canvas.getBoundingClientRect = () => ({
      left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}),
    })
    document.body.appendChild(canvas)

    const flush = async (): Promise<void> => {
      await Promise.resolve()
      await Promise.resolve()
    }

    return {
      canvas,
      images,
      rafQueue,
      getArcCalls: () => arcCalls,
      getFillCalls: () => fillCalls,
      resetArcCalls: () => { arcCalls = 0; fillCalls = 0 },
      flush,
      restore: () => {
        HTMLCanvasElement.prototype.getContext = origGetContext
        canvas.remove()
      },
    }
  }

  it('draws a single static frame with no rAF loop under prefers-reduced-motion', async () => {
    const env = installEngineEnv({ reducedMotion: true })
    const engine = createHeroParticleEngine(env.canvas)
    try {
      engine.setSource({ key: 'claude', agentId: 'claude', title: 'Claude' })
      expect(env.images).toHaveLength(1)
      env.images[0]!.onload?.()
      await env.flush()
      expect(env.getArcCalls()).toBeGreaterThan(0)
      expect(env.rafQueue).toHaveLength(0)
    } finally {
      engine.dispose()
      env.restore()
    }
  })

  it('sets crossOrigin anonymous for remote icons and falls back to brand SVG on canvas taint', async () => {
    const env = installEngineEnv({ reducedMotion: true, taintFirstImage: true })
    const engine = createHeroParticleEngine(env.canvas)
    try {
      engine.setSource({ key: 'remote', agentId: 'claude', title: 'Claude', icon: 'https://example.com/icon.png' })
      expect(env.images).toHaveLength(1)
      expect(env.images[0]!.crossOrigin).toBe('anonymous')
      env.images[0]!.onload?.()
      await env.flush()
      // Fallback brand SVG image requested after SecurityError from tainted canvas
      expect(env.images).toHaveLength(2)
      expect(env.images[1]!.src.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
      env.images[1]!.onload?.()
      await env.flush()
      expect(env.getArcCalls()).toBeGreaterThan(0)
    } finally {
      engine.dispose()
      env.restore()
    }
  })

  it('ignores stale out-of-order loads and never flashes old raster on theme toggle during switch', async () => {
    const env = installEngineEnv({ reducedMotion: true })
    const engine = createHeroParticleEngine(env.canvas)
    try {
      engine.setSource({ key: 'a', agentId: 'custom', icon: 'data:image/png;base64,AAAA' })
      env.images[0]!.onload?.()
      await env.flush()
      expect(env.getArcCalls()).toBeGreaterThan(0)

      env.resetArcCalls()
      // Start switching to agent B (still pending)
      engine.setSource({ key: 'b', agentId: 'gemini' })
      const bImg = env.images[1]!

      // Theme toggles while B is still loading -> must NOT recolor/draw A's raster
      document.body.setAttribute('data-ds-dark-theme', '')
      engine.refreshTheme()
      expect(env.getArcCalls()).toBe(0)

      // Late resolution of B (seq superseded by refreshTheme's request) is ignored
      bImg.onload?.()
      await env.flush()
      expect(env.getArcCalls()).toBe(0)

      // Latest request resolves and draws
      const latestImg = env.images[env.images.length - 1]!
      latestImg.onload?.()
      await env.flush()
      expect(env.getArcCalls()).toBeGreaterThan(0)
    } finally {
      document.body.removeAttribute('data-ds-dark-theme')
      engine.dispose()
      env.restore()
    }
  })

  it('batches same-color particles into a single fill call and caps animation near 60fps', async () => {
    const env = installEngineEnv({ reducedMotion: false })
    const engine = createHeroParticleEngine(env.canvas)
    try {
      engine.setSource({ key: 'claude', agentId: 'claude', title: 'Claude' })
      env.images[0]!.onload?.()
      await env.flush()
      // First frame runs physics and draws all 25 particles in a batched fill()
      expect(env.rafQueue.length).toBe(1)
      const first = env.rafQueue.shift()!
      first(100)
      expect(env.getArcCalls()).toBe(25)
      expect(env.getFillCalls()).toBeLessThan(env.getArcCalls())

      // 8ms later (120Hz frame): skipped and rescheduled without redrawing
      env.resetArcCalls()
      const tooSoon = env.rafQueue.shift()!
      tooSoon(108)
      expect(env.getArcCalls()).toBe(0)
      expect(env.rafQueue.length).toBe(1)

      // 17ms after last draw (~60Hz frame): draws again
      const next = env.rafQueue.shift()!
      next(117)
      expect(env.getArcCalls()).toBe(25)
    } finally {
      engine.dispose()
      env.restore()
    }
  })

  it('attaches and removes pointerleave on documentElement instead of window', () => {
    const docAdd = vi.spyOn(document.documentElement, 'addEventListener')
    const docRemove = vi.spyOn(document.documentElement, 'removeEventListener')
    const winAdd = vi.spyOn(window, 'addEventListener')

    const env = installEngineEnv()
    const engine = createHeroParticleEngine(env.canvas)
    try {
      expect(docAdd.mock.calls.some(call => call[0] === 'pointerleave')).toBe(true)
      expect(winAdd.mock.calls.some(call => call[0] === 'pointerleave')).toBe(false)
    } finally {
      engine.dispose()
      expect(docRemove.mock.calls.some(call => call[0] === 'pointerleave')).toBe(true)
      env.restore()
    }
  })
})
