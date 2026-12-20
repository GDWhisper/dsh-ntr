/**
 * Rendering strategies for the NTR blank welcome screen backdrop:
 * - `particles`: quantized-color batched particle cloud.
 * - `aurora`: fluid brand-tinted radial orbs masked softly inside the icon plus
 *   subtle ambient halo orbs outside it.
 * - `constellation`: O(N) spatial-hash star network with distance-faded batched
 *   edges, pointer tethers, and layered star nodes.
 *
 * Pure canvas rendering helpers with zero React dependency.
 */
import type { AcpHeroBackdropDensity, AcpHeroBackdropMotion, AcpHeroBackdropSize, AcpHeroBackdropStyle } from '../protocol.ts'

export interface RenderParticle {
  x: number
  y: number
  r: number
  g: number
  b: number
  a: number
  size: number
  dying: boolean
  phase: number
}

export interface DrawBucket {
  css: string
  coords: number[]
  len: number
}

export interface RgbColor {
  r: number
  g: number
  b: number
}

export interface SizeSpec {
  widthRatio: number
  heightRatio: number
  min: number
  max: number
  centerYRatio: number
}

export interface MotionSpec {
  driftSpeedScale: number
  driftAmpScale: number
  waveAmpScale: number
  pointerRadius: number
  pointerForce: number
  auroraSpeed: number
}

const SIZE_SPECS: Record<AcpHeroBackdropSize, SizeSpec> = {
  compact: { widthRatio: 0.44, heightRatio: 0.5, min: 140, max: 340, centerYRatio: 0.42 },
  large: { widthRatio: 0.62, heightRatio: 0.68, min: 180, max: 540, centerYRatio: 0.45 },
  huge: { widthRatio: 0.78, heightRatio: 0.8, min: 220, max: 720, centerYRatio: 0.48 },
}

const PARTICLE_CAPS: Record<AcpHeroBackdropDensity, number> = {
  sparse: 720,
  normal: 1450,
  dense: 2150,
}

const CONSTELLATION_CAPS: Record<AcpHeroBackdropDensity, number> = {
  sparse: 140,
  normal: 220,
  dense: 310,
}

const MOTION_SPECS: Record<AcpHeroBackdropMotion, MotionSpec> = {
  calm: { driftSpeedScale: 0.45, driftAmpScale: 0.45, waveAmpScale: 0.35, pointerRadius: 110, pointerForce: 22, auroraSpeed: 0.32 },
  normal: { driftSpeedScale: 0.78, driftAmpScale: 0.78, waveAmpScale: 0.72, pointerRadius: 130, pointerForce: 34, auroraSpeed: 0.55 },
  lively: { driftSpeedScale: 1.0, driftAmpScale: 1.0, waveAmpScale: 1.0, pointerRadius: 145, pointerForce: 46, auroraSpeed: 0.85 },
}

export function backdropSizeSpec(size: AcpHeroBackdropSize): SizeSpec {
  return SIZE_SPECS[size] ?? SIZE_SPECS.huge
}

export function backdropParticleCap(style: AcpHeroBackdropStyle, density: AcpHeroBackdropDensity): number {
  const table = style === 'constellation' ? CONSTELLATION_CAPS : PARTICLE_CAPS
  return table[density] ?? table.normal
}

export function backdropMotionSpec(motion: AcpHeroBackdropMotion): MotionSpec {
  return MOTION_SPECS[motion] ?? MOTION_SPECS.lively
}

function clampByte(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(255, Math.round(n)))
}

/**
 * Extract up to 3 representative colors from sampled artwork pixels so the
 * aurora glow naturally reflects each brand (and blends tastefully on mono marks).
 */
export function extractAuroraPalette(
  samples: readonly { r: number; g: number; b: number; mono: boolean }[],
  ink: [number, number, number],
  isDark: boolean,
): RgbColor[] {
  const buckets = new Map<number, { count: number; r: number; g: number; b: number }>()
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!
    if (s.mono) continue
    // Coarse hue/tone bucket (32-step per channel) groups gradient regions cleanly.
    const br = Math.min(7, Math.floor(s.r / 32))
    const bg = Math.min(7, Math.floor(s.g / 32))
    const bb = Math.min(7, Math.floor(s.b / 32))
    const key = (br << 6) | (bg << 3) | bb
    const hit = buckets.get(key)
    if (hit !== undefined) {
      hit.count++
      hit.r += s.r
      hit.g += s.g
      hit.b += s.b
    } else {
      buckets.set(key, { count: 1, r: s.r, g: s.g, b: s.b })
    }
  }

  const ranked = Array.from(buckets.values())
    .sort((a, b) => b.count - a.count)
    .map(entry => ({
      r: clampByte(entry.r / entry.count),
      g: clampByte(entry.g / entry.count),
      b: clampByte(entry.b / entry.count),
    }))

  const picked: RgbColor[] = []
  for (const color of ranked) {
    if (picked.length >= 3) break
    // Ensure chosen orbs stay visually distinct instead of three near-identical hues.
    const tooClose = picked.some(p => Math.hypot(p.r - color.r, p.g - color.g, p.b - color.b) < 55)
    if (!tooClose) picked.push(color)
  }

  const fallbackAccent: RgbColor = isDark
    ? { r: 96, g: 165, b: 250 }
    : { r: 59, g: 130, b: 246 }
  const fallbackSecondary: RgbColor = isDark
    ? { r: 167, g: 139, b: 250 }
    : { r: 99, g: 102, b: 241 }
  const inkColor: RgbColor = { r: ink[0], g: ink[1], b: ink[2] }

  if (picked.length === 0) return [inkColor, fallbackAccent, fallbackSecondary]
  if (picked.length === 1) return [picked[0]!, inkColor, fallbackAccent]
  if (picked.length === 2) return [picked[0]!, picked[1]!, inkColor]
  return picked
}

/**
 * Quantized-color batched particle renderer: groups particles by 6-bit RGBA
 * bucket inside reused arrays to keep steady-state fill() calls minimal.
 */
export function drawParticlesBatch(
  ctx: CanvasRenderingContext2D,
  particles: readonly RenderParticle[],
  buckets: Map<number, DrawBucket>,
): void {
  for (const bucket of buckets.values()) bucket.len = 0
  for (let i = 0; i < particles.length; i++) {
    const p = particles[i]!
    if (p.a <= 0.004) continue
    const rq = Math.min(63, Math.max(0, Math.round(p.r / 4)))
    const gq = Math.min(63, Math.max(0, Math.round(p.g / 4)))
    const bq = Math.min(63, Math.max(0, Math.round(p.b / 4)))
    const aq = Math.min(63, Math.max(1, Math.round(p.a * 63)))
    const key = (rq << 18) | (gq << 12) | (bq << 6) | aq
    let bucket = buckets.get(key)
    if (bucket === undefined) {
      const rr = rq === 63 ? 255 : rq * 4
      const gg = gq === 63 ? 255 : gq * 4
      const bb = bq === 63 ? 255 : bq * 4
      bucket = { css: `rgba(${rr}, ${gg}, ${bb}, ${(aq / 63).toFixed(3)})`, coords: [], len: 0 }
      buckets.set(key, bucket)
    }
    const c = bucket.coords
    c[bucket.len++] = p.x
    c[bucket.len++] = p.y
    c[bucket.len++] = p.size
  }

  const tau = Math.PI * 2
  for (const [key, bucket] of buckets) {
    const len = bucket.len
    if (len === 0) {
      if (buckets.size > 160) buckets.delete(key)
      continue
    }
    const c = bucket.coords
    ctx.fillStyle = bucket.css
    ctx.beginPath()
    for (let j = 0; j < len; j += 3) {
      const x = c[j]!
      const y = c[j + 1]!
      const r = c[j + 2]!
      ctx.moveTo(x + r, y)
      ctx.arc(x, y, r, 0, tau)
    }
    ctx.fill()
  }
}

export interface AuroraRenderArgs {
  ctx: CanvasRenderingContext2D
  maskCanvas: HTMLCanvasElement
  width: number
  height: number
  cx: number
  cy: number
  scale: number
  elapsed: number
  isDark: boolean
  palette: readonly RgbColor[]
  sourceImage: CanvasImageSource | undefined
  sourceWidth: number
  sourceHeight: number
  pointerActive: boolean
  pointerX: number
  pointerY: number
  motion: MotionSpec
  fade: number
}

const AURORA_MASK_SIZE = 512

/**
 * Dynamic aurora renderer: orbits fluid brand-tinted radial orbs both behind
 * the hero (soft ambient halo) and masked inside the crisp agent icon silhouette.
 */
export function drawAuroraFrame(args: AuroraRenderArgs): void {
  const { ctx, maskCanvas, width, height, cx, cy, scale, elapsed, isDark, palette, motion } = args
  if (palette.length === 0 || args.fade <= 0.01) return
  const t = elapsed * motion.auroraSpeed
  const driftX = args.pointerActive ? (args.pointerX - cx) * 0.12 : 0
  const driftY = args.pointerActive ? (args.pointerY - cy) * 0.12 : 0

  // 1. Subtle ambient halo orbs orbiting behind the icon.
  const haloAlpha = (isDark ? 0.18 : 0.14) * args.fade
  for (let i = 0; i < Math.min(3, palette.length); i++) {
    const color = palette[i]!
    const angle = t * (0.55 + i * 0.18) + i * 2.1
    const ox = cx + Math.cos(angle) * scale * (0.24 + i * 0.06) + driftX * (0.5 + i * 0.2)
    const oy = cy + Math.sin(angle * 0.85) * scale * (0.18 + i * 0.05) + driftY * (0.5 + i * 0.2)
    const radius = scale * (0.56 + 0.1 * Math.sin(t * 0.7 + i))
    const grad = ctx.createRadialGradient(ox, oy, 0, ox, oy, radius)
    grad.addColorStop(0, `rgba(${color.r}, ${color.g}, ${color.b}, ${haloAlpha.toFixed(3)})`)
    grad.addColorStop(0.55, `rgba(${color.r}, ${color.g}, ${color.b}, ${(haloAlpha * 0.35).toFixed(3)})`)
    grad.addColorStop(1, `rgba(${color.r}, ${color.g}, ${color.b}, 0)`)
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.arc(ox, oy, radius, 0, Math.PI * 2)
    ctx.fill()
  }

  // 2. Crisp icon silhouette filled with flowing brand-colored aurora light.
  if (args.sourceImage === undefined || args.sourceWidth <= 0 || args.sourceHeight <= 0) return
  if (maskCanvas.width !== AURORA_MASK_SIZE) maskCanvas.width = AURORA_MASK_SIZE
  if (maskCanvas.height !== AURORA_MASK_SIZE) maskCanvas.height = AURORA_MASK_SIZE
  const mctx = maskCanvas.getContext('2d')
  if (mctx === null) return

  mctx.globalCompositeOperation = 'source-over'
  mctx.clearRect(0, 0, AURORA_MASK_SIZE, AURORA_MASK_SIZE)

  const ratio = Math.min(AURORA_MASK_SIZE / args.sourceWidth, AURORA_MASK_SIZE / args.sourceHeight) * 0.92
  const dw = args.sourceWidth * ratio
  const dh = args.sourceHeight * ratio
  mctx.drawImage(args.sourceImage, (AURORA_MASK_SIZE - dw) * 0.5, (AURORA_MASK_SIZE - dh) * 0.5, dw, dh)

  mctx.globalCompositeOperation = 'source-in'
  // Base wash keeps the full icon silhouette alpha intact; subsequent orbs and
  // the specular sweep MUST use `source-atop` so transparent gradient stops do
  // not erase the silhouette via Porter-Duff `source-in`.
  const base = palette[0]!
  mctx.fillStyle = `rgba(${base.r}, ${base.g}, ${base.b}, 1)`
  mctx.fillRect(0, 0, AURORA_MASK_SIZE, AURORA_MASK_SIZE)

  mctx.globalCompositeOperation = 'source-atop'
  for (let i = 0; i < palette.length; i++) {
    const color = palette[i]!
    const angle = -t * (0.72 + i * 0.24) + i * 2.094
    const gx = AURORA_MASK_SIZE * (0.5 + Math.cos(angle) * 0.32) + (driftX / Math.max(1, scale)) * AURORA_MASK_SIZE * 0.28
    const gy = AURORA_MASK_SIZE * (0.5 + Math.sin(angle * 1.13) * 0.32) + (driftY / Math.max(1, scale)) * AURORA_MASK_SIZE * 0.28
    const gr = AURORA_MASK_SIZE * (0.64 + 0.14 * Math.sin(t * 0.9 + i * 1.7))
    const grad = mctx.createRadialGradient(gx, gy, 0, gx, gy, gr)
    grad.addColorStop(0, `rgba(${color.r}, ${color.g}, ${color.b}, 0.95)`)
    grad.addColorStop(1, `rgba(${color.r}, ${color.g}, ${color.b}, 0)`)
    mctx.fillStyle = grad
    mctx.fillRect(0, 0, AURORA_MASK_SIZE, AURORA_MASK_SIZE)
  }

  // Subtle moving specular sweep across the icon glass surface.
  const sweepPos = ((t * 0.28) % 2.2) - 0.6
  const sx = AURORA_MASK_SIZE * sweepPos
  const sweepSpan = AURORA_MASK_SIZE * 0.25
  const sweep = mctx.createLinearGradient(sx - sweepSpan, 0, sx + sweepSpan, AURORA_MASK_SIZE)
  sweep.addColorStop(0, 'rgba(255, 255, 255, 0)')
  sweep.addColorStop(0.5, `rgba(255, 255, 255, ${isDark ? 0.34 : 0.42})`)
  sweep.addColorStop(1, 'rgba(255, 255, 255, 0)')
  mctx.fillStyle = sweep
  mctx.fillRect(0, 0, AURORA_MASK_SIZE, AURORA_MASK_SIZE)
  mctx.globalCompositeOperation = 'source-over'

  const drawX = cx - scale * 0.5
  const drawY = cy - scale * 0.5
  ctx.save()
  ctx.globalAlpha = (isDark ? 0.52 : 0.42) * args.fade
  ctx.drawImage(maskCanvas, drawX, drawY, scale, scale)
  ctx.restore()
  void width
  void height
}

export interface ConstellationRenderArgs {
  ctx: CanvasRenderingContext2D
  particles: readonly RenderParticle[]
  buckets: Map<number, DrawBucket>
  scale: number
  isDark: boolean
  ink: [number, number, number]
  pointerActive: boolean
  pointerX: number
  pointerY: number
  pointerRadius: number
}

const EDGE_ALPHA_TIERS = 3
const MAX_LINKS_PER_NODE = 6
const MAX_TOTAL_EDGES = 1150
const MAX_POINTER_TETHERS = 28

// Reused scratch storage so constellation frames allocate zero arrays or maps at steady state.
const constellationGrid = new Map<number, { items: number[]; len: number }>()
const constellationTiers: { segs: number[]; len: number }[] = Array.from(
  { length: EDGE_ALPHA_TIERS },
  () => ({ segs: [], len: 0 }),
)
let constellationLinks: Uint8Array = new Uint8Array(0)

/**
 * Spatial-hash constellation renderer: connects nearby drifting star nodes in
 * O(N) time with per-node degree and total-edge caps, batches edges into 3
 * opacity tiers without per-edge sqrt, and paints crisp star dots on top.
 */
export function drawConstellationFrame(args: ConstellationRenderArgs): void {
  const { ctx, particles, scale, isDark, ink, pointerActive, pointerX, pointerY, pointerRadius } = args
  const n = particles.length
  if (n === 0) return

  if (constellationLinks.length < n) {
    constellationLinks = new Uint8Array(Math.max(n, 320))
  } else {
    constellationLinks.fill(0, 0, n)
  }

  for (const cell of constellationGrid.values()) cell.len = 0
  for (let t = 0; t < EDGE_ALPHA_TIERS; t++) constellationTiers[t]!.len = 0

  const linkDist = Math.max(42, Math.min(110, scale * 0.15))
  const linkDistSq = linkDist * linkDist
  const cellSize = linkDist

  for (let i = 0; i < n; i++) {
    const p = particles[i]!
    if (p.dying || p.a <= 0.02) continue
    const gx = Math.floor(p.x / cellSize)
    const gy = Math.floor(p.y / cellSize)
    const key = ((gx + 0x8000) << 16) | ((gy + 0x8000) & 0xffff)
    let cell = constellationGrid.get(key)
    if (cell === undefined) {
      cell = { items: [], len: 0 }
      constellationGrid.set(key, cell)
    }
    cell.items[cell.len++] = i
  }

  const tetherRadius = pointerRadius * 1.15
  const tetherRadiusSq = tetherRadius * tetherRadius
  let totalEdges = 0
  let pointerTethers = 0

  for (let i = 0; i < n; i++) {
    const a = particles[i]!
    if (a.dying || a.a <= 0.02) continue

    if (totalEdges < MAX_TOTAL_EDGES && constellationLinks[i]! < MAX_LINKS_PER_NODE) {
      const gx = Math.floor(a.x / cellSize)
      const gy = Math.floor(a.y / cellSize)

      outer: for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const cell = constellationGrid.get(((gx + dx + 0x8000) << 16) | ((gy + dy + 0x8000) & 0xffff))
          if (cell === undefined || cell.len === 0) continue
          const items = cell.items
          for (let k = 0; k < cell.len; k++) {
            const j = items[k]!
            if (j <= i) continue
            if (constellationLinks[j]! >= MAX_LINKS_PER_NODE) continue
            const b = particles[j]!
            const rx = b.x - a.x
            const ry = b.y - a.y
            const distSq = rx * rx + ry * ry
            if (distSq > linkDistSq) continue
            // Classify proximity using squared ratio to avoid per-edge sqrt.
            const tier = Math.min(EDGE_ALPHA_TIERS - 1, Math.floor((1 - distSq / linkDistSq) * EDGE_ALPHA_TIERS))
            const bucket = constellationTiers[tier]!
            const segs = bucket.segs
            segs[bucket.len++] = a.x
            segs[bucket.len++] = a.y
            segs[bucket.len++] = b.x
            segs[bucket.len++] = b.y
            constellationLinks[i] = (constellationLinks[i]! + 1)
            constellationLinks[j] = (constellationLinks[j]! + 1)
            totalEdges++
            if (totalEdges >= MAX_TOTAL_EDGES || constellationLinks[i]! >= MAX_LINKS_PER_NODE) break outer
          }
        }
      }
    }

    if (pointerActive && pointerTethers < MAX_POINTER_TETHERS) {
      const px = pointerX - a.x
      const py = pointerY - a.y
      const pDistSq = px * px + py * py
      if (pDistSq <= tetherRadiusSq) {
        const tier = Math.min(EDGE_ALPHA_TIERS - 1, Math.floor((1 - pDistSq / tetherRadiusSq) * EDGE_ALPHA_TIERS))
        const bucket = constellationTiers[tier]!
        const segs = bucket.segs
        segs[bucket.len++] = a.x
        segs[bucket.len++] = a.y
        segs[bucket.len++] = pointerX
        segs[bucket.len++] = pointerY
        pointerTethers++
      }
    }
  }

  const baseLineAlpha = isDark ? 0.28 : 0.22
  ctx.lineWidth = 1
  for (let t = 0; t < EDGE_ALPHA_TIERS; t++) {
    const bucket = constellationTiers[t]!
    const len = bucket.len
    if (len === 0) continue
    const segs = bucket.segs
    const alpha = baseLineAlpha * ((t + 1) / EDGE_ALPHA_TIERS)
    ctx.strokeStyle = `rgba(${ink[0]}, ${ink[1]}, ${ink[2]}, ${alpha.toFixed(3)})`
    ctx.beginPath()
    for (let s = 0; s < len; s += 4) {
      ctx.moveTo(segs[s]!, segs[s + 1]!)
      ctx.lineTo(segs[s + 2]!, segs[s + 3]!)
    }
    ctx.stroke()
  }

  // Keep cell map bounded across extreme window resizes.
  if (constellationGrid.size > 256) constellationGrid.clear()

  // Draw crisp star nodes on top of the mesh using the same batched painter.
  drawParticlesBatch(ctx, particles, args.buckets)
}
