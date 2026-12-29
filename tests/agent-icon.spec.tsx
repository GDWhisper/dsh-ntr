// @vitest-environment jsdom
/**
 * Agent brand artwork: AGENT_ART (colored layers) is the single source. The
 * composer glyph (AgentIcon) is derived from the same layers, while
 * AgentBrandLogo paints the colored artwork used by settings avatars.
 */

import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AGENT_ART, AgentBrandLogo, AgentIcon, resolveAgentBrand } from '../src/client/agent-icon.tsx'

afterEach(cleanup)

describe('agent marks', () => {
  it('maps preset ids and renamed families to their brand', () => {
    expect(resolveAgentBrand('claude', 'Claude Code')).toBe('claude')
    expect(resolveAgentBrand('codex', 'Codex')).toBe('codex')
    expect(resolveAgentBrand('gemini', 'Gemini CLI')).toBe('gemini')
    expect(resolveAgentBrand('codebuddy', 'CodeBuddy Code')).toBe('codebuddy')
    expect(resolveAgentBrand('pi', 'Pi Coding Agent')).toBe('pi')
    expect(resolveAgentBrand('omp', 'Oh My Pi')).toBe('pi')
    expect(resolveAgentBrand('agy', 'Antigravity CLI')).toBe('antigravity')
    expect(resolveAgentBrand('qoder-cn', 'Qoder CN')).toBe('qoder')
    expect(resolveAgentBrand('qoder-cn-acp', 'Qoder CN (ACP v2)')).toBe('qoder')
    expect(resolveAgentBrand('copilot', 'GitHub Copilot')).toBe('copilot')
    expect(resolveAgentBrand('cline', 'Cline')).toBe('cline')
    expect(resolveAgentBrand('kilo', 'Kilo Code')).toBe('kilo')
    expect(resolveAgentBrand('kimi', 'Kimi Code')).toBe('kimi')
    expect(resolveAgentBrand('auggie', 'Auggie CLI')).toBe('auggie')
    expect(resolveAgentBrand('goose', 'Goose')).toBe('goose')
    expect(resolveAgentBrand('junie', 'JetBrains Junie')).toBe('junie')
    expect(resolveAgentBrand('devin', 'Devin')).toBe('devin')
    expect(resolveAgentBrand('vibe', 'Mistral Vibe')).toBe('vibe')
    expect(resolveAgentBrand('glm', 'GLM Agent')).toBe('glm')
    expect(resolveAgentBrand('phanthy', 'Phanthy Code')).toBe('phanthy')
    expect(resolveAgentBrand('phanthy-codeo', 'Phanthy Code')).toBe('phanthy')
    expect(resolveAgentBrand('my-claude', 'Work')).toBe('claude')
    expect(resolveAgentBrand('my-openai-codex', 'OpenAI Codex')).toBe('codex')
    expect(resolveAgentBrand(undefined, 'OpenAI Codex')).toBe('codex')
    expect(resolveAgentBrand(undefined, 'Anthropic Claude')).toBe('claude')
  })

  it('uses a neutral mark for a custom agent instead of guessing from a broad word, substring, or Object.prototype key', () => {
    expect(resolveAgentBrand('my-agent', 'My custom ACP agent')).toBe('generic')
    expect(resolveAgentBrand('my-prompt', 'Prompt Runner')).toBe('generic')
    expect(resolveAgentBrand('api-proxy', 'API Strategy Agent')).toBe('generic')
    expect(resolveAgentBrand('decline', 'Incline Mongoose Kilobyte Vibes')).toBe('generic')
    expect(resolveAgentBrand('constructor', 'toString hasOwnProperty')).toBe('generic')
    expect(resolveAgentBrand(undefined, undefined)).toBe('generic')
  })

  it('names the mark for screen readers and exposes the family as a data hook', () => {
    const { container } = render(<AgentIcon agentId="claude" title="Claude Code" />)
    const svg = container.querySelector('svg[data-agent-icon="claude"]')
    expect(svg).not.toBeNull()
    expect(svg?.getAttribute('role')).toBe('img')
    expect(svg?.getAttribute('aria-label')).toBe('Claude Code')
  })

  it('keeps auggie viewBox aligned with its 16x16 artwork', () => {
    const { container } = render(<AgentIcon agentId="auggie" title="Auggie CLI" />)
    const svg = container.querySelector('svg[data-agent-icon="auggie"]')
    expect(svg?.getAttribute('viewBox')).toBe('0 0 16 16')
  })

  it('labels a generic mark rather than leaving an unnamed image', () => {
    const { container } = render(<AgentIcon agentId="custom" />)
    expect(container.querySelector('svg[data-agent-icon="generic"]')?.getAttribute('aria-label')).toBe('Agent')
  })

  it('renders a configured icon image instead of the brand mark and falls back on load error', () => {
    const icon = 'https://example.com/icon.png'
    const { container } = render(<AgentIcon agentId="claude" title="Claude Code" icon={icon} />)
    const img = container.querySelector('img[data-agent-icon="custom"]') as HTMLImageElement
    expect(img.getAttribute('src')).toBe(icon)
    expect(img.getAttribute('aria-label')).toBe('Claude Code')
    fireEvent.error(img)
    expect(container.querySelector('svg[data-agent-icon="claude"]')).not.toBeNull()
  })

  it('ignores an invalid configured icon value and keeps the brand mark', () => {
    const { container } = render(<AgentIcon agentId="claude" title="Claude Code" icon="javascript:alert(1)" />)
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('svg[data-agent-icon="claude"]')).not.toBeNull()
  })
})

describe('AGENT_ART is the single source of brand artwork', () => {
  it('derives the monochrome glyph from the colored layers', () => {
    for (const brand of ['claude', 'kiro', 'vibe'] as const) {
      const art = AGENT_ART[brand]
      const mono = art.layers.filter(layer => layer.mono !== false)
      const { container, unmount } = render(<AgentIcon agentId={brand} title={brand} />)
      const paths = [...container.querySelectorAll('svg[data-agent-icon="' + brand + '"] path')]
      expect(paths.map(path => path.getAttribute('d'))).toEqual(mono.map(layer => layer.d))
      // Monochrome: no colored fill leaks from the source layers (the SVG
      // parent paints them with currentColor instead).
      expect(paths.every(path => path.getAttribute('fill') === null)).toBe(true)
      unmount()
    }
  })

  it('omits colored-only layers from the mono glyph but keeps them in the colored logo', () => {
    const kiro = AGENT_ART.kiro
    expect(kiro.layers.filter(layer => layer.mono === false)).toHaveLength(2)
    const mono = render(<AgentIcon agentId="kiro" title="Kiro" />)
    expect(mono.container.querySelectorAll('svg path')).toHaveLength(1)
    expect(mono.container.querySelector('svg path')?.getAttribute('d')).toBe(kiro.layers[1]!.d)
    mono.unmount()
    const color = render(<AgentBrandLogo brand="kiro" />)
    const fills = [...color.container.querySelectorAll('path')].map(path => path.getAttribute('fill'))
    expect(fills).toEqual(['#9046FF', '#fff', '#000'])
  })

  it('paints the same layers in color and reuses the path for a gradient mark', () => {
    const claude = render(<AgentBrandLogo brand="claude" />)
    const path = claude.container.querySelector('path')!
    expect(path.getAttribute('d')).toBe(AGENT_ART.claude.layers[0]!.d)
    expect(path.getAttribute('fill')).toBe('#D97757')
    claude.unmount()

    const codex = render(<AgentBrandLogo brand="codex" />)
    expect(codex.container.innerHTML).toContain('linearGradient')
    expect(codex.container.querySelector('path')?.getAttribute('d')).toBe(AGENT_ART.codex.layers[0]!.d)
    codex.unmount()

    // The same path powers the mono glyph, without the gradient paint.
    const mono = render(<AgentIcon agentId="codex" title="Codex" />)
    expect(mono.container.querySelector('svg[data-agent-icon="codex"] path')?.getAttribute('d')).toBe(AGENT_ART.codex.layers[0]!.d)
  })

  it('gives every brand non-empty artwork and derives each mono path from its layer', () => {
    for (const [brand, art] of Object.entries(AGENT_ART)) {
      expect(art.layers.length, brand).toBeGreaterThan(0)
      const mono = art.layers.filter(layer => layer.mono !== false)
      expect(mono.length, brand).toBeGreaterThan(0)
      const { container, unmount } = render(<AgentIcon agentId={brand} title={brand} />)
      const svg = container.querySelector('svg[data-agent-icon="' + brand + '"]')
      expect(svg?.getAttribute('fill'), brand).toBe('currentColor')
      expect(svg?.getAttribute('fill-rule'), brand).toBe('evenodd')
      const paths = [...(svg?.querySelectorAll('path') ?? [])]
      expect(paths.map(path => path.getAttribute('d')), brand).toEqual(mono.map(layer => layer.d))
      expect(paths.map(path => path.getAttribute('opacity')), brand)
        .toEqual(mono.map(layer => layer.opacity === undefined ? null : String(layer.opacity)))
      unmount()
    }
  })

  it('paints every non-special colored logo from its source layers (fill, opacity, fill-rule)', () => {
    for (const [brand, art] of Object.entries(AGENT_ART)) {
      if (art.colored !== undefined) continue
      const { container, unmount } = render(<AgentBrandLogo brand={brand as keyof typeof AGENT_ART} />)
      const svg = container.querySelector('svg')
      expect(svg?.getAttribute('fill-rule'), brand).toBe(art.fillRule ?? null)
      const paths = [...(svg?.querySelectorAll('path') ?? [])]
      expect(paths.map(path => path.getAttribute('d')), brand).toEqual(art.layers.map(layer => layer.d))
      expect(paths.map(path => path.getAttribute('fill')), brand)
        .toEqual(art.layers.map(layer => layer.fill ?? 'currentColor'))
      expect(paths.map(path => path.getAttribute('opacity')), brand)
        .toEqual(art.layers.map(layer => layer.opacity === undefined ? null : String(layer.opacity)))
      unmount()
    }
  })

  it('keeps layer opacity in the derived mono glyph (opencode inner square at 25%)', () => {
    const { container } = render(<AgentIcon agentId="opencode" title="OpenCode" />)
    const paths = [...container.querySelectorAll('svg[data-agent-icon="opencode"] path')]
    expect(paths.map(path => path.getAttribute('d'))).toEqual(AGENT_ART.opencode.layers.map(layer => layer.d))
    expect(paths.map(path => path.getAttribute('opacity'))).toEqual(['0.25', null])
  })
})
