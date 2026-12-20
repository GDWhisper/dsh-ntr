// @vitest-environment jsdom
/**
 * The composer shows an agent mark instead of spending trigger width on the
 * agent name. These tests pin the family map and the accessible name; the
 * artwork itself is a build-time inline SVG, so there is nothing to fetch.
 */

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentIcon, agentMark, resolveAgentBrand } from '../src/client/agent-icon.tsx'

afterEach(cleanup)

describe('agent marks', () => {
  it('maps preset ids and renamed families to their mark', () => {
    expect(agentMark('claude', 'Claude Code')).toBe('claude')
    expect(agentMark('codex', 'Codex')).toBe('openai')
    expect(resolveAgentBrand('codex', 'Codex')).toBe('codex')
    expect(agentMark('gemini', 'Gemini CLI')).toBe('gemini')
    expect(agentMark('codebuddy', 'CodeBuddy Code')).toBe('codebuddy')
    expect(agentMark('pi', 'Pi Coding Agent')).toBe('pi')
    expect(agentMark('omp', 'Oh My Pi')).toBe('pi')
    expect(agentMark('agy', 'Antigravity CLI')).toBe('antigravity')
    expect(agentMark('qoder-cn', 'Qoder CN')).toBe('qoder')
    expect(agentMark('copilot', 'GitHub Copilot')).toBe('copilot')
    expect(agentMark('cline', 'Cline')).toBe('cline')
    expect(agentMark('kilo', 'Kilo Code')).toBe('kilo')
    expect(agentMark('kimi', 'Kimi Code')).toBe('kimi')
    expect(agentMark('auggie', 'Auggie CLI')).toBe('auggie')
    expect(agentMark('goose', 'Goose')).toBe('goose')
    expect(agentMark('junie', 'JetBrains Junie')).toBe('junie')
    expect(agentMark('devin', 'Devin')).toBe('devin')
    expect(agentMark('vibe', 'Mistral Vibe')).toBe('vibe')
    expect(agentMark('glm', 'GLM Agent')).toBe('glm')
    expect(agentMark('phanthy', 'Phanthy Code')).toBe('phanthy')
    expect(agentMark('phanthy-codeo', 'Phanthy Code')).toBe('phanthy')
    expect(agentMark('my-claude', 'Work')).toBe('claude')
    expect(resolveAgentBrand('my-openai-codex', 'OpenAI Codex')).toBe('codex')
    expect(resolveAgentBrand(undefined, 'OpenAI Codex')).toBe('codex')
    expect(agentMark(undefined, 'Anthropic Claude')).toBe('claude')
  })

  it('uses a neutral mark for a custom agent instead of guessing from a broad word, substring, or Object.prototype key', () => {
    expect(agentMark('my-agent', 'My custom ACP agent')).toBe('generic')
    expect(agentMark('my-prompt', 'Prompt Runner')).toBe('generic')
    expect(agentMark('api-proxy', 'API Strategy Agent')).toBe('generic')
    expect(agentMark('decline', 'Incline Mongoose Kilobyte Vibes')).toBe('generic')
    expect(agentMark('constructor', 'toString hasOwnProperty')).toBe('generic')
    expect(agentMark(undefined, undefined)).toBe('generic')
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
})
