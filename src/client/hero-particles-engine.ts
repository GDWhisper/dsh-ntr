/**
 * Offscreen icon rasterizer and particle simulation engine for the NTR empty
 * hero backdrop (`src/client/hero-particles.tsx`).
 *
 * Pure DOM/canvas logic with no React dependency:
 * - Built-in brand marks come from `agentLogoSvgMarkup` (single source in
 *   `agent-icon.tsx`) and are never duplicated here.
 * - Custom uploaded raster icons (`data:image/...;base64,...`) rasterize
 *   without tainting the canvas.
 * - Remote `http(s)` icons load with `crossOrigin = 'anonymous'`; any load or
 *   CORS taint failure falls back to the resolved brand SVG (or generic mark).
 * - Respects `prefers-reduced-motion: reduce` (renders one static frame, no
 *   rAF loop), `document.hidden`, and `IntersectionObserver` visibility.
 */
import type { AcpHeroBackdrop, AcpHeroBackdropSize } from '../protocol.ts'
import { DEFAULT_HERO_BACKDROP, findAgentIconError } from '../protocol.ts'
import { agentLogoSvgMarkup, resolveAgentBrand } from './agent-icon.tsx'
import {
  backdropMotionSpec,
  backdropParticleCap,
  backdropSizeSpec,
  drawAuroraFrame,
  drawConstellationFrame,
  drawParticlesBatch,
  extractAuroraPalette,
} from './hero-backdrop-styles.ts'
import type { DrawBucket, RgbColor } from './hero-backdrop-styles.ts'

export interface HeroParticleSource {
  /** Cache key identifying the agent + icon combination. */
  key: string
  agentId?: string
  title?: string
  icon?: string
}

export interface ParticleTarget {
  /** Normalized coordinates centered on the artwork's tight bounding box ([-0.5, 0.5]). */
  nx: number
  ny: number
  /** Deterministic jitter in normalized artwork units so points read organic. */
  jx: number
  jy: number
  r: number
  g: number
  b: number
  a: number
  size: number
  mono: boolean
}

export interface HeroLayout {
  cx: number
  cy: number
  scale: number
}

interface Particle {
  x: number
  y: number
  vx: number
  vy: number
  tx: number
  ty: number
  nx: number
  ny: number
  jx: number
  jy: number
  r: number
  g: number
  b: number
  a: number
  tr: number
  tg: number
  tb: number
  ta: number
  size: number
  mono: boolean
  phase: number
  driftSpeed: number
  driftAmp: number
  dying: boolean
}

interface SampledRaster {
  sourceKey: string
  width: number
  height: number
  data: Uint8ClampedArray
  isSvg: boolean
  image: HTMLImageElement
}

const SAMPLE_SIZE = 128
const MAX_PARTICLES = 1450
const ALPHA_THRESHOLD = 48
const SPRING_K = 36
const DAMPING = 7.4
const COLOR_LERP_RATE = 7.5
const MAX_DT = 0.05
// Slight margin below 16.67ms so 60Hz displays never skip alternate frames while
// 120Hz/144Hz screens stay capped near 60fps.
const MIN_FRAME_INTERVAL_MS = 1000 / 62

/** Deterministic hash in [0, 1) so particle jitter & sizing stay stable across frames. */
function hash01(seed: number): number {
  let x = (seed * 374761393 + 668265263) | 0
  x = Math.imul(x ^ (x >>> 13), 1274126177)
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296
}

/** Parse common CSS color strings (`rgb()`, `rgba()`, `#hex`, or browser-supported syntaxes) into an RGB triple. */
export function parseColorToRgb(raw: string): [number, number, number] {
  const value = raw.trim().toLowerCase()
  const rgbMatch = /^rgba?\(\s*([\d.]+)(%?)[,\s]+([\d.]+)(%?)[,\s]+([\d.]+)(%?)/.exec(value)
  if (rgbMatch !== null) {
    const channel = (num: string, pct: string): number =>
      pct === '%' ? clampByte((Number(num) / 100) * 255) : clampByte(Number(num))
    return [
      channel(rgbMatch[1]!, rgbMatch[2]!),
      channel(rgbMatch[3]!, rgbMatch[4]!),
      channel(rgbMatch[5]!, rgbMatch[6]!),
    ]
  }
  const hexMatch = /^#([0-9a-f]{3,8})$/.exec(value)
  if (hexMatch !== null) {
    const hex = hexMatch[1]!
    if (hex.length === 3 || hex.length === 4) {
      return [
        parseInt(hex[0]! + hex[0]!, 16),
        parseInt(hex[1]! + hex[1]!, 16),
        parseInt(hex[2]! + hex[2]!, 16),
      ]
    }
    if (hex.length === 6 || hex.length === 8) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
      ]
    }
  }
  // Browser fallback for modern color syntaxes (`oklch()`, `hsl()`, `color(srgb ...)`).
  if (typeof document !== 'undefined') {
    const probe = document.createElement('canvas')
    probe.width = 1
    probe.height = 1
    const pctx = probe.getContext('2d', { willReadFrequently: true })
    if (pctx !== null) {
      pctx.fillStyle = '#787d87'
      pctx.fillStyle = raw
      pctx.fillRect(0, 0, 1, 1)
      try {
        const px = pctx.getImageData(0, 0, 1, 1).data
        return [px[0]!, px[1]!, px[2]!]
      } catch {
        // Fall through to neutral default.
      }
    }
  }
  return [120, 125, 135]
}

function clampByte(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(255, Math.round(n)))
}

function rgbToCss(r: number, g: number, b: number): string {
  return `rgb(${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)})`
}

/**
 * Normalized chroma `(max - min) / 255` in [0, 1].
 *
 * Unlike HSV saturation `(max - min) / max`, chroma does not blow up on dark
 * slate theme inks (`#111827` → 0.086, `#1e293b` → 0.114, `#0f172a` → 0.106),
 * so monochrome glyphs stay correctly classified as `mono`.
 */
function colorChroma(r: number, g: number, b: number): number {
  return (Math.max(r, g, b) - Math.min(r, g, b)) / 255
}

const CHROMA_THRESHOLD = 0.16

/** Encode an SVG string as a safe UTF-8 data URL for offscreen Image loading. */
export function svgMarkupToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/**
 * Center the particle artwork slightly above vertical midpoint so it frames
 * the empty hero title and composer card without being hidden under the input.
 */
export function computeHeroLayout(width: number, height: number, size: AcpHeroBackdropSize = 'huge'): HeroLayout {
  const spec = backdropSizeSpec(size)
  const rawScale = Math.min(width * spec.widthRatio, height * spec.heightRatio)
  const scale = Math.max(spec.min, Math.min(spec.max, rawScale))
  return {
    cx: width * 0.5,
    cy: height * spec.centerYRatio,
    scale,
  }
}

/**
 * Convert raw RGBA pixels into softly tinted, normalized particle targets.
 *
 * Monochrome/low-saturation pixels adopt the host theme ink at quiet opacity
 * (matching the official PixelWhale's restraint), while chromatic brand pixels
 * keep a softened version of their own hue so each agent stays recognizable in
 * both light and dark themes.
 */
export function samplePixelsToTargets(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  opts: { maxParticles?: number; isDark: boolean; ink: [number, number, number] },
): ParticleTarget[] {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) return []
  const maxParticles = opts.maxParticles ?? MAX_PARTICLES

  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  let opaqueCount = 0

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4
    for (let x = 0; x < width; x++) {
      const idx = rowOffset + x * 4
      const a = data[idx + 3]!
      if (a < ALPHA_THRESHOLD) continue
      opaqueCount++
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  if (opaqueCount === 0 || maxX < minX || maxY < minY) return []

  const boxW = maxX - minX + 1
  const boxH = maxY - minY + 1
  const span = Math.max(boxW, boxH)
  const centerX = minX + boxW * 0.5
  const centerY = minY + boxH * 0.5

  // Estimate a grid stride that lands near maxParticles without oversampling.
  const step = Math.max(1, Math.floor(Math.sqrt(opaqueCount / maxParticles)))
  const raw: ParticleTarget[] = []
  const ink = opts.ink
  const colorMixToInk = opts.isDark ? 0.08 : 0.1
  const colorAlpha = opts.isDark ? 0.4 : 0.34
  const monoAlpha = opts.isDark ? 0.26 : 0.24

  // Keep every opaque pixel: host `--dsw-alias-label-primary` is rgb(15, 17, 21)
  // in light mode and rgb(249, 250, 251) in dark mode, so RGB-based cutout
  // heuristics would delete the `currentColor` half of multi-tone marks like
  // Qoder and Kimi. Solid badge cutouts (codebuddy, kiro) are carved out as
  // real alpha transparency via `agentLogoSvgMarkup(..., { cutoutBadges: true })`.
  for (let y = minY; y <= maxY; y += step) {
    const rowOffset = y * width * 4
    for (let x = minX; x <= maxX; x += step) {
      const idx = rowOffset + x * 4
      const alpha = data[idx + 3]!
      if (alpha < ALPHA_THRESHOLD) continue
      const pr = data[idx]!
      const pg = data[idx + 1]!
      const pb = data[idx + 2]!
      const alphaFactor = alpha / 255

      const isMono = colorChroma(pr, pg, pb) < CHROMA_THRESHOLD
      const seed = y * 4099 + x * 131
      const jx = (hash01(seed + 1) - 0.5) * (step / span) * 0.38
      const jy = (hash01(seed + 2) - 0.5) * (step / span) * 0.38
      const size = 1.6 + hash01(seed + 3) * 1.4

      if (isMono) {
        raw.push({
          nx: (x - centerX) / span,
          ny: (y - centerY) / span,
          jx,
          jy,
          r: ink[0],
          g: ink[1],
          b: ink[2],
          a: monoAlpha * alphaFactor,
          size,
          mono: true,
        })
      } else {
        raw.push({
          nx: (x - centerX) / span,
          ny: (y - centerY) / span,
          jx,
          jy,
          r: pr + (ink[0] - pr) * colorMixToInk,
          g: pg + (ink[1] - pg) * colorMixToInk,
          b: pb + (ink[2] - pb) * colorMixToInk,
          a: colorAlpha * alphaFactor,
          size,
          mono: false,
        })
      }
    }
  }

  if (raw.length <= maxParticles) return raw
  // Deterministic stride downsampling keeps the silhouette even and test-stable.
  const out: ParticleTarget[] = []
  const ratio = raw.length / maxParticles
  for (let i = 0; i < maxParticles; i++) {
    out.push(raw[Math.floor(i * ratio)]!)
  }
  return out
}

function loadImage(url: string, crossOrigin?: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    if (crossOrigin !== undefined) img.crossOrigin = crossOrigin
    img.decoding = 'async'
    img.onload = () => { resolve(img) }
    img.onerror = () => { reject(new Error('image load failed')) }
    img.src = url
  })
}

function rasterizeImage(img: HTMLImageElement, sourceKey: string, isSvg: boolean): SampledRaster | undefined {
  const off = document.createElement('canvas')
  off.width = SAMPLE_SIZE
  off.height = SAMPLE_SIZE
  const ctx = off.getContext('2d', { willReadFrequently: true })
  if (ctx === null) return undefined

  const iw = img.naturalWidth || img.width || SAMPLE_SIZE
  const ih = img.naturalHeight || img.height || SAMPLE_SIZE
  const pad = 6
  const avail = SAMPLE_SIZE - pad * 2
  const ratio = Math.min(avail / iw, avail / ih)
  const dw = Math.max(1, iw * ratio)
  const dh = Math.max(1, ih * ratio)
  const dx = (SAMPLE_SIZE - dw) * 0.5
  const dy = (SAMPLE_SIZE - dh) * 0.5

  ctx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE)
  ctx.drawImage(img, dx, dy, dw, dh)
  try {
    const imgData = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE)
    return { sourceKey, width: imgData.width, height: imgData.height, data: imgData.data, isSvg, image: img }
  } catch {
    // Tainted canvas (remote image without CORS headers): caller falls back to SVG.
    return undefined
  }
}

async function rasterizeSource(source: HeroParticleSource, inkCss: string): Promise<SampledRaster | undefined> {
  const rawIcon = source.icon?.trim() ?? ''
  if (rawIcon !== '' && findAgentIconError(rawIcon) === undefined) {
    const isRemote = /^https?:\/\//i.test(rawIcon)
    try {
      const img = await loadImage(rawIcon, isRemote ? 'anonymous' : undefined)
      const raster = rasterizeImage(img, source.key, false)
      if (raster !== undefined) return raster
    } catch {
      // Fall through to the brand artwork SVG.
    }
  }
  const brand = resolveAgentBrand(source.agentId, source.title)
  const svg = agentLogoSvgMarkup(brand, inkCss, { cutoutBadges: true })
  try {
    const img = await loadImage(svgMarkupToDataUrl(svg))
    return rasterizeImage(img, source.key, true)
  } catch {
    return undefined
  }
}

/** Shuffle indices deterministically so morph transitions fan out organically. */
function buildMorphedOrder(count: number, seed: number): number[] {
  const indices = Array.from({ length: count }, (_, i) => i)
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(hash01(seed + i * 17) * (i + 1))
    const tmp = indices[i]!
    indices[i] = indices[j]!
    indices[j] = tmp
  }
  return indices
}

export interface HeroParticleEngine {
  setSource(source: HeroParticleSource | undefined): void
  setOptions(options: AcpHeroBackdrop): void
  refreshTheme(): void
  dispose(): void
}

export function createHeroParticleEngine(canvas: HTMLCanvasElement, initialOptions: AcpHeroBackdrop = DEFAULT_HERO_BACKDROP): HeroParticleEngine {
  const ctx = canvas.getContext('2d')
  const noop: HeroParticleEngine = {
    setSource() {},
    setOptions() {},
    refreshTheme() {},
    dispose() {},
  }
  if (ctx === null || typeof window === 'undefined') return noop

  let options: AcpHeroBackdrop = { ...initialOptions }
  let disposed = false
  let width = 0
  let height = 0
  let dpr = 1
  let visible = true
  let rafId = 0
  let lastTime = 0
  let elapsed = 0
  let loadSeq = 0
  let morphSeed = 1
  let pointerX = 0
  let pointerY = 0
  let pointerActive = false
  let currentSource: HeroParticleSource | undefined
  let currentRaster: SampledRaster | undefined
  let lastThemeKey = ''
  let particles: Particle[] = []
  let auroraPalette: RgbColor[] = []
  let auroraFade = 0
  const drawBuckets = new Map<number, DrawBucket>()
  const auroraMaskCanvas = document.createElement('canvas')

  const readTheme = (): { key: string; isDark: boolean; ink: [number, number, number]; inkCss: string } => {
    const isDark = document.body.hasAttribute('data-ds-dark-theme')
    const raw = getComputedStyle(canvas).color
    const ink = parseColorToRgb(raw)
    const inkCss = rgbToCss(ink[0], ink[1], ink[2])
    return { key: `${isDark ? 'dark' : 'light'}|${inkCss}`, isDark, ink, inkCss }
  }

  const reducedMedia = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : undefined
  const isReduced = (): boolean => reducedMedia?.matches === true

  const hasDrawableContent = (): boolean =>
    options.style === 'aurora'
      ? currentRaster !== undefined || auroraPalette.length > 0
      : particles.length > 0

  const canRunLoop = (): boolean =>
    !disposed && !isReduced() && !document.hidden && visible && width > 0 && height > 0 && hasDrawableContent()

  const stopLoop = (): void => {
    if (rafId !== 0) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    lastTime = 0
  }

  const drawFrame = (): void => {
    if (disposed || width <= 0 || height <= 0) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)

    const layout = computeHeroLayout(width, height, options.size)
    const theme = readTheme()
    const motion = backdropMotionSpec(options.motion)

    if (options.style === 'aurora') {
      drawAuroraFrame({
        ctx,
        maskCanvas: auroraMaskCanvas,
        width,
        height,
        cx: layout.cx,
        cy: layout.cy,
        scale: layout.scale,
        elapsed,
        isDark: theme.isDark,
        palette: auroraPalette,
        sourceImage: currentRaster?.image,
        sourceWidth: currentRaster?.image.naturalWidth || currentRaster?.image.width || SAMPLE_SIZE,
        sourceHeight: currentRaster?.image.naturalHeight || currentRaster?.image.height || SAMPLE_SIZE,
        pointerActive,
        pointerX,
        pointerY,
        motion,
        fade: isReduced() ? 1 : auroraFade,
      })
      return
    }

    if (options.style === 'constellation') {
      drawConstellationFrame({
        ctx,
        particles,
        buckets: drawBuckets,
        scale: layout.scale,
        isDark: theme.isDark,
        ink: theme.ink,
        pointerActive,
        pointerX,
        pointerY,
        pointerRadius: motion.pointerRadius,
      })
      return
    }

    drawParticlesBatch(ctx, particles, drawBuckets)
  }

  const snapToTargets = (): void => {
    const layout = computeHeroLayout(width, height, options.size)
    const alive: Particle[] = []
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i]!
      if (p.dying) continue
      p.tx = layout.cx + (p.nx + p.jx) * layout.scale
      p.ty = layout.cy + (p.ny + p.jy) * layout.scale
      p.x = p.tx
      p.y = p.ty
      p.vx = 0
      p.vy = 0
      p.r = p.tr
      p.g = p.tg
      p.b = p.tb
      p.a = p.ta
      alive.push(p)
    }
    particles = alive
    auroraFade = currentRaster !== undefined ? 1 : 0
  }

  const updateLayoutTargets = (): void => {
    if (width <= 0 || height <= 0) return
    const layout = computeHeroLayout(width, height, options.size)
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i]!
      p.tx = layout.cx + (p.nx + p.jx) * layout.scale
      p.ty = layout.cy + (p.ny + p.jy) * layout.scale
    }
  }

  const step = (now: number): void => {
    rafId = 0
    if (!canRunLoop()) return
    if (lastTime !== 0 && now - lastTime < MIN_FRAME_INTERVAL_MS) {
      rafId = requestAnimationFrame(step)
      return
    }
    const dt = lastTime === 0 ? 1 / 60 : Math.min(MAX_DT, Math.max(0.001, (now - lastTime) / 1000))
    lastTime = now
    elapsed += dt

    if (options.style === 'aurora') {
      const targetFade = currentRaster !== undefined ? 1 : 0
      auroraFade += (targetFade - auroraFade) * Math.min(1, dt * 4.2)
      drawFrame()
      if (canRunLoop()) rafId = requestAnimationFrame(step)
      return
    }

    const layout = computeHeroLayout(width, height, options.size)
    const motion = backdropMotionSpec(options.motion)
    const drag = Math.exp(-DAMPING * dt)
    const colorStep = Math.min(1, COLOR_LERP_RATE * dt)
    let write = 0

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i]!
      if (!p.dying) {
        const speed = p.driftSpeed * motion.driftSpeedScale
        const amp = p.driftAmp * motion.driftAmpScale
        const breatheX = Math.sin(elapsed * speed + p.phase) * amp
        const breatheY = Math.cos(elapsed * speed * 0.86 + p.phase * 1.37) * amp
        const waveX = Math.sin(elapsed * 0.7 * motion.driftSpeedScale + p.ny * 4.2 + p.nx * 1.6) * 4.5 * motion.waveAmpScale
        const waveY = Math.cos(elapsed * 0.62 * motion.driftSpeedScale + p.nx * 3.8 - p.ny * 1.4) * 5.2 * motion.waveAmpScale
        let goalX = layout.cx + (p.nx + p.jx) * layout.scale + breatheX + waveX
        let goalY = layout.cy + (p.ny + p.jy) * layout.scale + breatheY + waveY

        if (pointerActive) {
          const dx = goalX - pointerX
          const dy = goalY - pointerY
          const distSq = dx * dx + dy * dy
          const radius = motion.pointerRadius
          if (distSq > 0.001 && distSq < radius * radius) {
            const dist = Math.sqrt(distSq)
            const strength = (1 - dist / radius) ** 2 * motion.pointerForce
            goalX += (dx / dist) * strength
            goalY += (dy / dist) * strength
          }
        }

        const ax = (goalX - p.x) * SPRING_K
        const ay = (goalY - p.y) * SPRING_K
        p.vx = (p.vx + ax * dt) * drag
        p.vy = (p.vy + ay * dt) * drag
        p.x += p.vx * dt
        p.y += p.vy * dt
      } else {
        p.vx *= drag
        p.vy *= drag
        p.x += p.vx * dt
        p.y += p.vy * dt
      }

      const pulse = 0.78 + 0.22 * Math.sin(elapsed * p.driftSpeed * 1.15 + p.phase)
      p.r += (p.tr - p.r) * colorStep
      p.g += (p.tg - p.g) * colorStep
      p.b += (p.tb - p.b) * colorStep
      p.a += (p.ta * (p.dying ? 1 : pulse) - p.a) * colorStep

      if (p.dying && p.a < 0.008) continue
      particles[write++] = p
    }
    particles.length = write
    drawFrame()
    if (canRunLoop()) {
      rafId = requestAnimationFrame(step)
    }
  }

  const ensureLoop = (): void => {
    if (disposed || width <= 0 || height <= 0) return
    if (isReduced()) {
      stopLoop()
      snapToTargets()
      drawFrame()
      return
    }
    if (!canRunLoop()) {
      stopLoop()
      if (!disposed && !hasDrawableContent() && width > 0 && height > 0) drawFrame()
      return
    }
    if (rafId === 0) {
      rafId = requestAnimationFrame(step)
    }
  }

  const applyTargets = (targets: ParticleTarget[], morph = true): void => {
    const layout = computeHeroLayout(width > 0 ? width : 640, height > 0 ? height : 480, options.size)
    const living = particles.filter(p => !p.dying)
    const firstMount = living.length === 0
    const next: Particle[] = []
    const order = morph
      ? buildMorphedOrder(targets.length, morphSeed++)
      : Array.from({ length: targets.length }, (_, i) => i)
    const shared = Math.min(living.length, targets.length)

    for (let i = 0; i < shared; i++) {
      const p = living[i]!
      const t = targets[order[i]!]!
      p.nx = t.nx
      p.ny = t.ny
      p.jx = t.jx
      p.jy = t.jy
      p.tx = layout.cx + (t.nx + t.jx) * layout.scale
      p.ty = layout.cy + (t.ny + t.jy) * layout.scale
      p.tr = t.r
      p.tg = t.g
      p.tb = t.b
      p.ta = t.a
      p.size = t.size
      p.mono = t.mono
      p.dying = false
      next.push(p)
    }

    for (let i = shared; i < targets.length; i++) {
      const t = targets[order[i]!]!
      const tx = layout.cx + (t.nx + t.jx) * layout.scale
      const ty = layout.cy + (t.ny + t.jy) * layout.scale
      const angle = hash01(morphSeed * 31 + i * 7) * Math.PI * 2
      const spread = (firstMount ? 0.32 : 0.14) * layout.scale * (0.4 + hash01(i * 19 + 3) * 0.6)
      const startX = !morph || isReduced() ? tx : layout.cx + Math.cos(angle) * spread
      const startY = !morph || isReduced() ? ty : layout.cy + Math.sin(angle) * spread
      next.push({
        x: startX,
        y: startY,
        vx: 0,
        vy: 0,
        tx,
        ty,
        nx: t.nx,
        ny: t.ny,
        jx: t.jx,
        jy: t.jy,
        r: t.r,
        g: t.g,
        b: t.b,
        a: isReduced() ? t.a : 0,
        tr: t.r,
        tg: t.g,
        tb: t.b,
        ta: t.a,
        size: t.size,
        mono: t.mono,
        phase: hash01(i * 13 + 5) * Math.PI * 2,
        driftSpeed: 0.85 + hash01(i * 29 + 11) * 1.0,
        driftAmp: 3.5 + hash01(i * 37 + 17) * 5.0,
        dying: false,
      })
    }

    if (!isReduced()) {
      for (let i = shared; i < living.length; i++) {
        const p = living[i]!
        const dx = p.x - layout.cx
        const dy = p.y - layout.cy
        const len = Math.hypot(dx, dy) || 1
        p.vx += (dx / len) * 65
        p.vy += (dy / len) * 65
        p.ta = 0
        p.dying = true
        next.push(p)
      }
    }

    particles = next
    ensureLoop()
  }

  const recolorFromCurrentRaster = (morph = false): void => {
    if (currentRaster === undefined) return
    const theme = readTheme()
    const targets = samplePixelsToTargets(currentRaster.data, currentRaster.width, currentRaster.height, {
      maxParticles: backdropParticleCap(options.style, options.density),
      isDark: theme.isDark,
      ink: theme.ink,
    })
    auroraPalette = extractAuroraPalette(targets, theme.ink, theme.isDark)
    if (options.style === 'aurora') {
      // Aurora renders the silhouette + palette directly; skip allocating
      // particle objects until the user switches back to a particle mode.
      particles = []
      auroraFade = isReduced() ? 1 : 0
      ensureLoop()
      return
    }
    if (options.style === 'constellation') {
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i]!
        // Give constellation stars clear hierarchy (occasional brighter major stars).
        const isMajor = i % 7 === 0
        t.size = isMajor ? 2.8 : 1.7
        t.a = Math.min(0.68, t.a * (isMajor ? 1.8 : 1.35))
      }
    }
    applyTargets(targets, morph)
  }

  const loadAndApply = (source: HeroParticleSource | undefined, morph = true): void => {
    const seq = ++loadSeq
    if (source === undefined) {
      currentRaster = undefined
      auroraPalette = []
      auroraFade = 0
      applyTargets([], morph)
      return
    }
    const theme = readTheme()
    lastThemeKey = theme.key
    auroraFade = 0
    void rasterizeSource(source, theme.inkCss).then((raster) => {
      if (disposed || seq !== loadSeq) return
      currentRaster = raster
      if (raster === undefined) {
        auroraPalette = []
        applyTargets([], morph)
        return
      }
      const liveTheme = readTheme()
      lastThemeKey = liveTheme.key
      recolorFromCurrentRaster(morph)
    })
  }

  const measure = (): void => {
    if (disposed) return
    const rect = canvas.getBoundingClientRect()
    const nextW = Math.round(rect.width)
    const nextH = Math.round(rect.height)
    const nextDpr = Math.min(window.devicePixelRatio || 1, 2)
    if (nextW === width && nextH === height && nextDpr === dpr) return
    width = nextW
    height = nextH
    dpr = nextDpr
    if (width > 0 && height > 0) {
      canvas.width = Math.max(1, Math.round(width * dpr))
      canvas.height = Math.max(1, Math.round(height * dpr))
      updateLayoutTargets()
      if (isReduced()) {
        snapToTargets()
        drawFrame()
      } else {
        ensureLoop()
      }
    } else {
      stopLoop()
    }
  }

  const onPointerMove = (event: PointerEvent): void => {
    if (disposed || isReduced() || width <= 0 || height <= 0) return
    const rect = canvas.getBoundingClientRect()
    const lx = event.clientX - rect.left
    const ly = event.clientY - rect.top
    if (lx >= 0 && lx <= rect.width && ly >= 0 && ly <= rect.height) {
      pointerX = lx
      pointerY = ly
      pointerActive = true
    } else {
      pointerActive = false
    }
  }

  const onPointerClear = (): void => {
    pointerActive = false
  }

  const onVisibilityChange = (): void => {
    if (document.hidden) {
      pointerActive = false
      stopLoop()
    } else {
      ensureLoop()
    }
  }

  const onReducedMotionChange = (): void => {
    pointerActive = false
    ensureLoop()
  }

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined
  ro?.observe(canvas)
  const io = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
      if (entries.length === 0) return
      visible = entries.some(entry => entry.isIntersecting)
      if (visible) ensureLoop()
      else stopLoop()
    })
    : undefined
  io?.observe(canvas)

  window.addEventListener('pointermove', onPointerMove, { passive: true })
  document.documentElement.addEventListener('pointerleave', onPointerClear, { passive: true })
  document.addEventListener('pointercancel', onPointerClear, { passive: true })
  window.addEventListener('blur', onPointerClear)
  document.addEventListener('visibilitychange', onVisibilityChange)
  reducedMedia?.addEventListener?.('change', onReducedMotionChange)

  measure()

  return {
    setSource(source) {
      if (disposed) return
      if (source?.key === currentSource?.key) return
      currentSource = source
      // Drop the previous source's raster immediately so a theme toggle while
      // the new icon is still loading never flashes the old agent's particles.
      currentRaster = undefined
      auroraPalette = []
      auroraFade = 0
      drawBuckets.clear()
      loadAndApply(source, true)
    },
    setOptions(next) {
      if (disposed) return
      const prev = options
      options = { ...next }
      const needsResample = prev.style !== next.style || prev.density !== next.density
      if (needsResample) {
        drawBuckets.clear()
        if (currentRaster !== undefined) {
          recolorFromCurrentRaster(prev.style !== next.style)
        } else {
          ensureLoop()
        }
        return
      }
      if (prev.size !== next.size) {
        updateLayoutTargets()
      }
      if (isReduced()) {
        snapToTargets()
        drawFrame()
      } else {
        ensureLoop()
      }
    },
    refreshTheme() {
      if (disposed) return
      if (currentSource === undefined) return
      const theme = readTheme()
      if (theme.key === lastThemeKey && currentRaster?.sourceKey === currentSource.key) return
      lastThemeKey = theme.key
      drawBuckets.clear()
      if (currentRaster !== undefined && currentRaster.sourceKey === currentSource.key && !currentRaster.isSvg) {
        recolorFromCurrentRaster()
      } else {
        const shouldMorph = currentRaster?.sourceKey !== currentSource.key
        loadAndApply(currentSource, shouldMorph)
      }
    },
    dispose() {
      disposed = true
      loadSeq++
      stopLoop()
      ro?.disconnect()
      io?.disconnect()
      window.removeEventListener('pointermove', onPointerMove)
      document.documentElement.removeEventListener('pointerleave', onPointerClear)
      document.removeEventListener('pointercancel', onPointerClear)
      window.removeEventListener('blur', onPointerClear)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      reducedMedia?.removeEventListener?.('change', onReducedMotionChange)
      currentRaster = undefined
      auroraPalette = []
      auroraMaskCanvas.width = 0
      auroraMaskCanvas.height = 0
      drawBuckets.clear()
      particles = []
    },
  }
}
