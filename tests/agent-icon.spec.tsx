// @vitest-environment jsdom
/**
 * The composer shows an agent mark instead of spending trigger width on the
 * agent name. These tests pin the family map and the accessible name; the
 * artwork itself is a build-time inline SVG, so there is nothing to fetch.
 */

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentIcon, agentMark } from '../src/client/agent-icon.tsx'

afterEach(cleanup)

describe('agent marks', () => {
  it('maps preset ids and renamed families to their mark', () => {
    expect(agentMark('claude', 'Claude Code')).toBe('claude')
    expect(agentMark('codex', 'Codex')).toBe('openai')
    expect(agentMark('gemini', 'Gemini CLI')).toBe('gemini')
    expect(agentMark('codebuddy', 'CodeBuddy Code')).toBe('codebuddy')
    expect(agentMark('pi', 'Pi Coding Agent')).toBe('pi')
    expect(agentMark('omp', 'Oh My Pi')).toBe('pi')
    expect(agentMark('agy', 'Antigravity CLI')).toBe('antigravity')
    expect(agentMark('qoder-cn', 'Qoder CN')).toBe('qoder')
    expect(agentMark(undefined, 'Anthropic Claude')).toBe('claude')
  })

  it('uses a neutral mark for a custom agent instead of guessing from a broad word', () => {
    expect(agentMark('my-agent', 'My custom ACP agent')).toBe('generic')
    expect(agentMark(undefined, undefined)).toBe('generic')
  })

  it('names the mark for screen readers and exposes the family as a data hook', () => {
    const { container } = render(<AgentIcon agentId="claude" title="Claude Code" />)
    const svg = container.querySelector('svg[data-agent-icon="claude"]')
    expect(svg).not.toBeNull()
    expect(svg?.getAttribute('role')).toBe('img')
    expect(svg?.getAttribute('aria-label')).toBe('Claude Code')
  })

  it('labels a generic mark rather than leaving an unnamed image', () => {
    const { container } = render(<AgentIcon agentId="custom" />)
    expect(container.querySelector('svg[data-agent-icon="generic"]')?.getAttribute('aria-label')).toBe('Agent')
  })
})
