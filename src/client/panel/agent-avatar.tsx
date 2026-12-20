/**
 * Colored brand avatars for the settings panel (`AddPicker`, `AgentRow`,
 * `SubagentDefaults`).
 *
 * Reuses the path geometry already bundled in `../agent-icon.tsx` wherever
 * possible, adds per-layer brand palettes / gradients for colored marks, and
 * falls back to the first two letters for unrecognized custom agents.
 *
 * WHY `useId()` for `<defs>`: the panel mounts multiple cards simultaneously
 * (including hidden tabs / collapsed accordions), so static gradient or mask
 * ids collide across `<svg>` instances and leave icons blank when one hides.
 * WHY `currentColor` on monochrome parts: `.dwa-agent-avatar.has-brand` binds
 * `color` to `--dsw-alias-label-primary`, so pure black marks invert cleanly
 * in dark themes without hardcoding theme selectors.
 */
import { useId, useState, type ReactNode } from 'react'
import { MARKS, resolveAgentBrand, type AgentBrand } from '../agent-icon.tsx'
import { findAgentIconError } from '../../protocol.ts'

type BrandMark = Exclude<AgentBrand, 'generic'>

interface MultiLayerSpec {
  readonly viewBox?: string
  readonly layers: ReadonlyArray<{ readonly d: string; readonly fill: string; readonly opacity?: number }>
}

const MULTI_LAYER_SPECS: Partial<Record<BrandMark, MultiLayerSpec>> = {
  claude: { layers: [{ d: MARKS.claude[0]!, fill: '#D97757' }] },
  qwen: { layers: [{ d: MARKS.qwen[0]!, fill: '#082DFF' }] },
  junie: { layers: [{ d: MARKS.junie[0]!, fill: '#47E054' }] },
  glm: { layers: [{ d: MARKS.glm[0]!, fill: '#3859FF' }] },
  qoder: {
    layers: [
      { d: MARKS.qoder[0]!, fill: '#2ADB5C' },
      { d: MARKS.qoder[1]!, fill: 'currentColor' },
    ],
  },
  kimi: {
    layers: [
      { d: MARKS.kimi[0]!, fill: '#1783FF' },
      { d: MARKS.kimi[1]!, fill: 'currentColor' },
    ],
  },
  devin: {
    layers: [
      { d: MARKS.devin[0]!, fill: '#3969CA' },
      { d: MARKS.devin[1]!, fill: '#21C19A' },
      { d: MARKS.devin[2]!, fill: '#0294DE' },
    ],
  },
  vibe: {
    layers: [
      { d: MARKS.vibe[0]!, fill: '#FFD800' },
      { d: MARKS.vibe[1]!, fill: '#FFAF00' },
      { d: MARKS.vibe[2]!, fill: '#FF8205' },
      { d: MARKS.vibe[3]!, fill: '#FA500F' },
      { d: MARKS.vibe[4]!, fill: '#E10500' },
    ],
  },
  opencode: {
    viewBox: '0 0 32 40',
    layers: [
      { d: 'M24 32H8V16H24V32Z', fill: 'currentColor', opacity: 0.25 },
      { d: 'M24 8H8V32H24V8ZM32 40H0V0H32V40Z', fill: 'currentColor' },
    ],
  },
  kiro: {
    layers: [
      { d: 'M18.8 0H5.2A5.2 5.2 0 000 5.2v13.6A5.2 5.2 0 005.2 24h13.6a5.2 5.2 0 005.2-5.2V5.2A5.2 5.2 0 0018.8 0z', fill: '#9046FF' },
      { d: 'M7.97 16.376c-1.644 3.642 1.86 4.556 4.443 2.424.76 2.39 3.608.607 4.631-1.247 2.251-4.084 1.342-8.249 1.108-9.108-1.6-5.859-9.6-5.869-10.976.03-.323 1.033-.328 2.206-.507 3.423-.09.617-.16 1.009-.393 1.655-.139.373-.323.7-.62 1.257-.458.865-.264 2.53 2.101 1.665l.224-.1h-.01l-.001.001z', fill: '#fff' },
      { d: 'M12.722 10.985c-.656 0-.755-.785-.755-1.252 0-.423.074-.756.218-.97a.61.61 0 01.537-.283c.229 0 .428.095.567.289.159.218.243.55.243.964 0 .785-.303 1.252-.805 1.252h-.005zm2.703 0c-.656 0-.755-.785-.755-1.252 0-.423.074-.756.219-.97a.61.61 0 01.536-.283c.229 0 .428.095.567.289.159.218.243.55.243.964 0 .785-.303 1.252-.805 1.252h-.005z', fill: '#000' },
    ],
  },
}

const CODEX_PATH = 'M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z'

const ANTIGRAVITY_BLOBS = [
  { d: 'M-1.018-3.992c-.408 3.591 2.686 6.89 6.91 7.37 4.225.48 7.98-2.043 8.387-5.633.408-3.59-2.686-6.89-6.91-7.37-4.225-.479-7.98 2.043-8.387 5.633z', fill: '#FFE432', x: -3.288, y: -11.917, w: 19.838, h: 17.587, std: 1.117 },
  { d: 'M15.269 7.747c1.058 4.557 5.691 7.374 10.348 6.293 4.657-1.082 7.575-5.653 6.516-10.21-1.058-4.556-5.691-7.374-10.348-6.292-4.657 1.082-7.575 5.653-6.516 10.21z', fill: '#FC413D', x: 4.251, y: -13.493, w: 38.9, h: 38.565, std: 5.4 },
  { d: 'M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z', fill: '#00B95C', x: -21.889, y: -10.592, w: 40.955, h: 36.517, std: 4.591 },
  { d: 'M-7.608 14.703c3.352 3.424 9.126 3.208 12.896-.483 3.77-3.69 4.108-9.459.756-12.883C2.69-2.087-3.083-1.871-6.853 1.82c-3.77 3.69-4.108 9.458-.755 12.883z', fill: '#00B95C', x: -19.099, y: -10.278, w: 36.632, h: 36.595, std: 4.591 },
  { d: 'M9.932 27.617c1.04 4.482 5.384 7.303 9.7 6.3 4.316-1.002 6.971-5.448 5.93-9.93-1.04-4.483-5.384-7.304-9.7-6.301-4.316 1.002-6.971 5.448-5.93 9.93z', fill: '#3186FF', x: 0.981, y: 8.758, w: 33.533, h: 34.087, std: 4.363 },
  { d: 'M2.572-8.185C.392-3.329 2.778 2.472 7.9 4.771c5.122 2.3 11.042.227 13.222-4.63 2.18-4.855-.205-10.656-5.327-12.955-5.122-2.3-11.042-.227-13.222 4.63z', fill: '#FBBC04', x: -6.143, y: -21.659, w: 35.978, h: 35.276, std: 3.954 },
  { d: 'M-3.267 38.686c-5.277-2.072 3.742-19.117 5.984-24.83 2.243-5.712 8.34-8.664 13.616-6.592 5.278 2.071 11.533 13.482 9.29 19.195-2.242 5.713-23.613 14.298-28.89 12.227z', fill: '#3186FF', x: -11.96, y: -0.46, w: 45.114, h: 46.523, std: 3.531 },
  { d: 'M28.71 17.471c-1.413 1.649-5.1.808-8.236-1.878-3.135-2.687-4.531-6.201-3.118-7.85 1.412-1.649 5.1-.808 8.235 1.878s4.532 6.2 3.119 7.85z', fill: '#749BFF', x: 10.485, y: 0.58, w: 25.094, h: 24.054, std: 3.159 },
  { d: 'M18.163 9.077c5.81 3.93 12.502 4.19 14.946.577 2.443-3.612-.287-9.727-6.098-13.658-5.81-3.931-12.502-4.19-14.946-.577-2.443 3.612.287 9.727 6.098 13.658z', fill: '#FC413D', x: 5.833, y: -12.467, w: 33.508, h: 30.007, std: 2.669 },
  { d: 'M-.915 2.684c-1.44 3.473-.97 6.967 1.05 7.804 2.02.837 4.824-1.3 6.264-4.772 1.44-3.473.97-6.967-1.05-7.804-2.02-.837-4.824 1.3-6.264 4.772z', fill: '#FFEE48', x: -8.355, y: -8.876, w: 22.194, h: 26.151, std: 3.303 },
] as const

function CodexLogo({ uid }: { uid: string }) {
  const gradId = `${uid}-codex`
  return (
    <svg viewBox="2 2 20 20" fill="none">
      <defs>
        <linearGradient id={gradId} x1="12" x2="12" y1="3" y2="21" gradientUnits="userSpaceOnUse">
          <stop stopColor="#B1A7FF" />
          <stop offset="0.5" stopColor="#7A9DFF" />
          <stop offset="1" stopColor="#3941FF" />
        </linearGradient>
      </defs>
      <path d={CODEX_PATH} fill={`url(#${gradId})`} />
    </svg>
  )
}

function GeminiLogo({ uid }: { uid: string }) {
  const g0 = `${uid}-gem-0`
  const g1 = `${uid}-gem-1`
  const g2 = `${uid}-gem-2`
  const star = MARKS.gemini[0]!
  return (
    <svg viewBox="0 0 24 24" fill="none">
      <defs>
        <linearGradient id={g0} x1="7" x2="11" y1="15.5" y2="12" gradientUnits="userSpaceOnUse">
          <stop stopColor="#08B962" />
          <stop offset="1" stopColor="#08B962" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={g1} x1="8" x2="11.5" y1="5.5" y2="11" gradientUnits="userSpaceOnUse">
          <stop stopColor="#F94543" />
          <stop offset="1" stopColor="#F94543" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={g2} x1="3.5" x2="17.5" y1="13.5" y2="12" gradientUnits="userSpaceOnUse">
          <stop stopColor="#FABC12" />
          <stop offset="0.46" stopColor="#FABC12" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={star} fill="#3186FF" />
      <path d={star} fill={`url(#${g0})`} />
      <path d={star} fill={`url(#${g1})`} />
      <path d={star} fill={`url(#${g2})`} />
    </svg>
  )
}

function CodeBuddyLogo({ uid }: { uid: string }) {
  const gradId = `${uid}-cb`
  return (
    <svg viewBox="0 0 24 24" fill="none">
      <defs>
        <radialGradient
          id={gradId}
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="matrix(-9.00009 -16 16 -9.00009 21 24.5)"
        >
          <stop stopColor="#2EA99D" />
          <stop offset="1" stopColor="#6C4DFF" />
        </radialGradient>
      </defs>
      <path
        d="M18.821 0H5.18A5.179 5.179 0 000 5.179V18.82A5.179 5.179 0 005.179 24H18.82A5.179 5.179 0 0024 18.821V5.18A5.179 5.179 0 0018.821 0z"
        fill={`url(#${gradId})`}
      />
      {MARKS.codebuddy.map(d => <path key={d.slice(0, 24)} d={d} fill="#fff" />)}
    </svg>
  )
}

function AntigravityLogo({ uid }: { uid: string }) {
  const maskId = `${uid}-ag-m`
  return (
    <svg viewBox="0 0 24 24" fill="none">
      <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="1" width="24" height="23">
        <path d={MARKS.antigravity[0]!} fill="#fff" />
      </mask>
      <g mask={`url(#${maskId})`}>
        {ANTIGRAVITY_BLOBS.map((blob, idx) => (
          <g key={idx} filter={`url(#${uid}-ag-${idx})`}>
            <path d={blob.d} fill={blob.fill} />
          </g>
        ))}
      </g>
      <defs>
        {ANTIGRAVITY_BLOBS.map((blob, idx) => (
          <filter
            key={idx}
            id={`${uid}-ag-${idx}`}
            x={blob.x}
            y={blob.y}
            width={blob.w}
            height={blob.h}
            filterUnits="userSpaceOnUse"
            colorInterpolationFilters="sRGB"
          >
            <feFlood floodOpacity="0" result="BackgroundImageFix" />
            <feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
            <feGaussianBlur stdDeviation={blob.std} />
          </filter>
        ))}
      </defs>
    </svg>
  )
}

function renderBrandSvg(brand: BrandMark, uid: string): ReactNode {
  if (brand === 'codex') return <CodexLogo uid={uid} />
  if (brand === 'gemini') return <GeminiLogo uid={uid} />
  if (brand === 'codebuddy') return <CodeBuddyLogo uid={uid} />
  if (brand === 'antigravity') return <AntigravityLogo uid={uid} />
  const multi = MULTI_LAYER_SPECS[brand]
  if (multi !== undefined) {
    return (
      <svg viewBox={multi.viewBox ?? '0 0 24 24'} fill="none">
        {multi.layers.map((layer, idx) => (
          <path key={idx} d={layer.d} fill={layer.fill} opacity={layer.opacity} />
        ))}
      </svg>
    )
  }
  const monoPaths = MARKS[brand]
  const viewBox = brand === 'auggie' ? '0 0 16 16' : '0 0 24 24'
  return (
    <svg viewBox={viewBox} fill="currentColor" fillRule="evenodd">
      {monoPaths.map(d => <path key={d.slice(0, 24)} d={d} />)}
    </svg>
  )
}

/**
 * Settings-panel avatar for an agent: colored brand SVG for recognized
 * families, falling back to two-letter initials for custom agents.
 */
export function AgentAvatar(props: {
  agentId?: string
  title: string
  className?: string
  /** Configured agent icon; overrides the brand mark / initials when set. */
  icon?: string
}): ReactNode {
  const uid = useId()
  const [failedIcon, setFailedIcon] = useState<string>()
  const brand = resolveAgentBrand(props.agentId, props.title)
  const baseClass = props.className ? `dwa-agent-avatar ${props.className}` : 'dwa-agent-avatar'
  const rawIcon = props.icon?.trim() ?? ''
  const custom = rawIcon !== '' && findAgentIconError(rawIcon) === undefined ? rawIcon : ''
  if (custom !== '' && failedIcon !== custom) {
    return (
      <span className={`${baseClass} has-custom-icon`} aria-hidden>
        <img src={custom} alt="" draggable={false} onError={() => { setFailedIcon(custom) }} />
      </span>
    )
  }
  if (brand === 'generic') {
    const initials = (props.title || props.agentId || '?').slice(0, 2).toUpperCase()
    return <span className={baseClass} aria-hidden>{initials}</span>
  }
  return (
    <span className={`${baseClass} has-brand`} data-agent-brand={brand} aria-hidden>
      {renderBrandSvg(brand, uid)}
    </span>
  )
}
