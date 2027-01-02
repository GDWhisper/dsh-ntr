// @vitest-environment jsdom
/**
 * Settings-panel brand avatars: every shipped preset renders an inline brand
 * SVG (with collision-free `<defs>` ids across simultaneous mounts), custom
 * agents fall back to two-letter initials, and all three panel surfaces wire
 * `AgentAvatar` into `.dwa-agent-avatar`.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentAvatar } from '../../src/client/panel/agent-avatar.tsx'
import { DEFAULT_KNOWN_PRESETS } from '../../src/client/store/presets.ts'
import { category, click, DELEGATE_BASE, mountDefaults, mountPanel } from './harness.ts'

afterEach(cleanup)

describe('AgentAvatar', () => {
  it('renders an inline SVG brand logo for every shipped preset', () => {
    for (const preset of DEFAULT_KNOWN_PRESETS) {
      const { container, unmount } = render(<AgentAvatar agentId={preset.id} title={preset.name} />)
      const avatar = container.querySelector('.dwa-agent-avatar.has-brand')
      expect(avatar, `preset ${preset.id} should render has-brand`).not.toBeNull()
      expect(avatar?.getAttribute('aria-hidden')).toBe('true')
      expect(avatar?.getAttribute('data-agent-brand')).not.toBe('generic')
      expect(container.querySelector('svg')).not.toBeNull()
      unmount()
    }
  })

  it('falls back to two-letter initials for unrecognized custom agents and Object.prototype names', () => {
    const { container } = render(
      <>
        <AgentAvatar agentId="my-custom" title="My Custom Agent" />
        <AgentAvatar agentId="constructor" title="toString" />
      </>,
    )
    const avatars = container.querySelectorAll('.dwa-agent-avatar')
    expect(avatars).toHaveLength(2)
    expect(avatars[0]?.classList.contains('has-brand')).toBe(false)
    expect(avatars[0]?.textContent).toBe('MY')
    expect(avatars[1]?.classList.contains('has-brand')).toBe(false)
    expect(avatars[1]?.textContent).toBe('TO')
    expect(container.querySelector('svg')).toBeNull()
  })

  it('keeps distinct viewBoxes and valid url(#id) references across simultaneous <defs> mounts', () => {
    const { container } = render(
      <>
        <AgentAvatar agentId="codex" title="Codex" />
        <AgentAvatar agentId="codex" title="Codex" />
        <AgentAvatar agentId="gemini" title="Gemini CLI" />
        <AgentAvatar agentId="gemini" title="Gemini CLI" />
        <AgentAvatar agentId="codebuddy" title="CodeBuddy Code" />
        <AgentAvatar agentId="codebuddy" title="CodeBuddy Code" />
        <AgentAvatar agentId="agy" title="Antigravity CLI" />
        <AgentAvatar agentId="agy" title="Antigravity CLI" />
        <AgentAvatar agentId="auggie" title="Auggie CLI" />
        <AgentAvatar agentId="opencode" title="OpenCode" />
      </>,
    )
    expect(container.querySelector('[data-agent-brand="auggie"] svg')?.getAttribute('viewBox')).toBe('0 0 16 16')
    expect(container.querySelector('[data-agent-brand="opencode"] svg')?.getAttribute('viewBox')).toBe('0 0 32 40')

    const ids = [...container.querySelectorAll('[id]')].map(node => node.id)
    expect(ids.length).toBeGreaterThan(8)
    const idSet = new Set(ids)
    expect(idSet.size).toBe(ids.length)

    // Every url(#...) reference must resolve to an existing scoped <defs>/<mask>/<filter> id.
    const urlRefs = [...container.innerHTML.matchAll(/url\(#([^)]+)\)/g)].map(m => m[1]!)
    expect(urlRefs.length).toBeGreaterThan(8)
    for (const ref of urlRefs) expect(idSet.has(ref)).toBe(true)
  })

  it('renders a configured icon image before the brand mark and falls back on a load error', () => {
    const icon = 'https://example.com/icon.png'
    const custom = render(<AgentAvatar agentId="my-custom" title="My Custom Agent" icon={icon} />)
    const img = custom.container.querySelector('.dwa-agent-avatar.has-custom-icon img') as HTMLImageElement
    expect(img.getAttribute('src')).toBe(icon)
    fireEvent.error(img)
    expect(custom.container.querySelector('.dwa-agent-avatar')?.textContent).toBe('MY')
    expect(custom.container.querySelector('img')).toBeNull()

    const brand = render(<AgentAvatar agentId="claude" title="Claude Code" icon={icon} />)
    expect(brand.container.querySelector('.dwa-agent-avatar.has-custom-icon img')).not.toBeNull()
    fireEvent.error(brand.container.querySelector('img') as HTMLElement)
    expect(brand.container.querySelector('.dwa-agent-avatar.has-brand svg')).not.toBeNull()

    const invalid = render(<AgentAvatar agentId="my-custom" title="My Custom Agent" icon="javascript:alert(1)" />)
    expect(invalid.container.querySelector('img')).toBeNull()
    expect(invalid.container.querySelector('.dwa-agent-avatar')?.textContent).toBe('MY')
  })
})

describe('panel surfaces using AgentAvatar', () => {
  it('shows brand logos in the add-agent picker while keeping + on Custom, and updates the agent list row', async () => {
    await mountPanel({
      agents: [
        { id: 'claude', title: 'Claude Code', command: 'npx', args: ['-y', '@agentclientprotocol/claude-agent-acp'] },
        { id: 'my-custom', title: 'My Custom', command: 'my-bin', args: [] },
      ],
    })
    const claudeCard = screen.getByText('Claude Code').closest('.dwa-agent-row')!
    expect(claudeCard.querySelector('.dwa-agent-avatar.has-brand svg')).not.toBeNull()

    const customCard = screen.getByText('My Custom').closest('.dwa-agent-row')!
    expect(customCard.querySelector('.dwa-agent-avatar')?.textContent).toBe('MY')
    expect(customCard.querySelector('.dwa-agent-avatar svg')).toBeNull()

    await click(screen.getByRole('button', { name: '添加智能体' }))
    const picker = screen.getByRole('region', { name: '添加智能体' })
    const codexPick = within(picker).getByRole('button', { name: /Codex/ })
    expect(codexPick.querySelector('.dwa-agent-avatar.has-brand svg')).not.toBeNull()
    const customPick = within(picker).getByRole('button', { name: /自定义/ })
    expect(customPick.querySelector('.dwa-agent-avatar')?.textContent).toBe('+')
  })

  it('renders brand logos in SubagentDefaults accordion headers and initials for custom agents', async () => {
    await mountDefaults(DELEGATE_BASE, {
      agents: [
        { id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'] },
        { id: 'custom-one', title: 'Custom One', command: 'custom-bin', args: [] },
      ],
    })
    await category('子智能体')
    // The expanded model-axis button also carries the agent title in its
    // aria-label; scope the query to the accordion head itself.
    const headOf = (agentId: string, name: RegExp) =>
      within(document.getElementById(`dwa-delegate-defaults-${agentId}`)!.parentElement!.querySelector('.dwa-acc-head')!)
        .getByRole('button', { name: new RegExp(`^${name.source}`) })
        .closest<HTMLElement>('.dwa-acc-toggle')!
    const cbHead = headOf('codebuddy', /CodeBuddy/)
    expect(cbHead.querySelector('.dwa-agent-avatar.dwa-acc-avatar.has-brand svg')).not.toBeNull()
    const customHead = headOf('custom-one', /Custom One/)
    expect(customHead.querySelector('.dwa-agent-avatar.dwa-acc-avatar')?.textContent).toBe('CU')
    expect(customHead.querySelector('svg')).toBeNull()
  })
})
