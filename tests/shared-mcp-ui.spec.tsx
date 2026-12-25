// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcpSettingsSection } from '../src/client/panel.tsx'
import { ensureStyle } from '../src/client/panel/styles.ts'
import { SharedMcpPreference } from '../src/client/shared-mcp-preference.tsx'
import type { UiState } from '../src/client/store.ts'
import type { AcpSharedMcpSettings } from '../src/protocol.ts'
import { AcpStore, type RpcCall } from '../src/client/store.ts'
import { SettingsService } from '../src/client/store/settings.ts'

afterEach(cleanup)

function fakeStore(sharedMcp: AcpSharedMcpSettings | undefined) {
  const setSharedMcp = vi.fn(async () => {})
  const setAgentSharedMcp = vi.fn(async () => {})
  const acp = { setSharedMcp, setAgentSharedMcp, label: (zh: string) => zh } as unknown as AcpStore
  const ui = { sharedMcp } as UiState
  return { acp, ui, setSharedMcp, setAgentSharedMcp }
}

describe('SharedMcpPreference', () => {
  it('saves valid shared MCP JSON, toggles host sync, renders host badges, and toggles per-agent opt-out', async () => {
    const { acp, ui, setSharedMcp, setAgentSharedMcp } = fakeStore({
      servers: [],
      hostSyncEnabled: false,
      hostAvailable: true,
      hostServers: [
        { name: 'mem', transport: 'stdio', enabled: true, hasCwd: true, syncable: true },
        { name: 'gh', transport: 'stdio', enabled: true, hasCredentialTemplate: true, syncable: false },
        { name: 'oauth-srv', transport: 'http', enabled: true, hasOAuth: true, syncable: false },
        { name: 'paused', transport: 'http', enabled: false, syncable: false },
        { name: 'extra', transport: 'http', enabled: true, syncable: false },
      ],
    })
    const { container } = render(createElement(SharedMcpPreference, {
      acp,
      ui,
      agents: [{ id: 'a1', name: 'CodeBuddy', enabled: true }],
    }))

    // Host card uses split layout + host badge classes, with no nested card containers.
    expect(container.querySelectorAll('.dwa-card .dwa-skills-card')).toHaveLength(0)
    expect(container.querySelectorAll('.dwa-row-split').length).toBe(2)
    expect(screen.getByText('mem')).toBeTruthy()
    const syncableBadge = screen.getByText('可同步（忽略 cwd）')
    const credBadge = screen.getByText('含凭据模板（已跳过）')
    const oauthBadge = screen.getByText('需要 OAuth（已跳过）')
    const disabledBadge = screen.getByText('已停用')
    expect(syncableBadge.className).toContain('dwa-badge-success')
    expect(credBadge.className).toContain('dwa-badge-warn')
    expect(oauthBadge.className).toContain('dwa-badge-warn')
    expect(disabledBadge.className).toBe('dwa-badge')
    // Listed but over the sync budget: the badge must not promise delivery.
    expect(screen.getByText('超出上限（未同步）').className).toContain('dwa-badge-warn')

    // Per-agent section carries an explicit subsection heading & scope copy.
    expect(screen.getByRole('heading', { name: '按智能体开关' })).toBeTruthy()
    expect(screen.getByText(/私有配置与 DSH 技能发现不受影响/)).toBeTruthy()

    // Edit global JSON and save.
    const textarea = screen.getByLabelText('全局 MCP 服务器 JSON') as HTMLTextAreaElement
    expect(textarea.getAttribute('spellcheck')).toBe('false')
    expect(textarea.className).toContain('dwa-input')
    expect(textarea.className).toContain('dwa-input-mono')
    const saveBtn = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement
    expect(saveBtn.disabled).toBe(true)

    fireEvent.change(textarea, { target: { value: 'not-json' } })
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(saveBtn.disabled).toBe(true)

    // Schema-invalid arrays must also fail client validation before reaching the host.
    for (const bad of [
      '{}',
      '[{}]',
      JSON.stringify([{ name: 'a', transport: 'stdio' }]),
      JSON.stringify([{ name: 'a', transport: 'http' }]),
      JSON.stringify([{ name: 'a', transport: 'acp', command: '/bin/a' }]),
      JSON.stringify([{ name: 'dup', transport: 'stdio', command: '/a' }, { name: 'dup', transport: 'http', url: 'https://x' }]),
    ]) {
      fireEvent.change(textarea, { target: { value: bad } })
      expect(screen.getByRole('alert')).toBeTruthy()
      expect(saveBtn.disabled).toBe(true)
    }

    const validJson = JSON.stringify([{ name: 'ctx', transport: 'stdio', command: '/usr/bin/ctx' }])
    fireEvent.change(textarea, { target: { value: validJson } })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(saveBtn.disabled).toBe(false)
    await act(async () => { fireEvent.click(saveBtn) })
    expect(setSharedMcp).toHaveBeenCalledWith({
      servers: [{ name: 'ctx', transport: 'stdio', command: '/usr/bin/ctx' }],
    })

    // Toggle host sync switch.
    const hostSwitch = screen.getByRole('checkbox', { name: '同步 DSH 宿主 MCP' }) as HTMLInputElement
    expect(hostSwitch.checked).toBe(false)
    await act(async () => { fireEvent.click(hostSwitch) })
    expect(setSharedMcp).toHaveBeenCalledWith({ hostSyncEnabled: true })

    // Toggle per-agent switch.
    const agentSwitch = screen.getByRole('checkbox', { name: '对 CodeBuddy 启用统一 MCP' }) as HTMLInputElement
    expect(agentSwitch.checked).toBe(true)
    await act(async () => { fireEvent.click(agentSwitch) })
    expect(setAgentSharedMcp).toHaveBeenCalledWith('a1', false)

    // Per-host switch appears only on eligible rows (not host-disabled, templated, OAuth, or over-limit).
    const memSwitch = screen.getByRole('checkbox', { name: '同步宿主 MCP mem' }) as HTMLInputElement
    expect(memSwitch.checked).toBe(true)
    expect(screen.queryByRole('checkbox', { name: '同步宿主 MCP gh' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: '同步宿主 MCP oauth-srv' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: '同步宿主 MCP paused' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: '同步宿主 MCP extra' })).toBeNull()
    await act(async () => { fireEvent.click(memSwitch) })
    expect(setSharedMcp).toHaveBeenCalledWith({ disabledHostServers: ['mem'] })
  })

  it('renders per-server switches for saved shared servers and user-disabled host rows without dirtying JSON', async () => {
    const { acp, ui, setSharedMcp } = fakeStore({
      servers: [
        { name: 'alpha', transport: 'stdio', command: '/usr/bin/alpha' },
        { name: 'beta', transport: 'http', url: 'https://beta.example/mcp' },
      ],
      disabledSharedServers: ['beta'],
      hostSyncEnabled: false,
      hostAvailable: true,
      disabledHostServers: ['mem-off'],
      hostServers: [
        { name: 'mem-on', transport: 'stdio', enabled: true, syncable: true },
        { name: 'mem-off', transport: 'stdio', enabled: true, syncable: false },
      ],
    })
    render(createElement(SharedMcpPreference, { acp, ui, agents: [] }))

    const saveBtn = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement
    expect(saveBtn.disabled).toBe(true)

    const alphaSwitch = screen.getByRole('checkbox', { name: '启用全局 MCP alpha' }) as HTMLInputElement
    const betaSwitch = screen.getByRole('checkbox', { name: '启用全局 MCP beta' }) as HTMLInputElement
    expect(alphaSwitch.checked).toBe(true)
    expect(betaSwitch.checked).toBe(false)
    await act(async () => { fireEvent.click(alphaSwitch) })
    expect(setSharedMcp).toHaveBeenCalledWith({ disabledSharedServers: ['beta', 'alpha'] })
    await act(async () => { fireEvent.click(betaSwitch) })
    expect(setSharedMcp).toHaveBeenCalledWith({ disabledSharedServers: [] })

    // User-disabled host row stays toggleable even while host sync master is OFF.
    expect(screen.getByText('已在 NTR 中停用').className).toBe('dwa-badge')
    const memOffSwitch = screen.getByRole('checkbox', { name: '同步宿主 MCP mem-off' }) as HTMLInputElement
    expect(memOffSwitch.checked).toBe(false)
    await act(async () => { fireEvent.click(memOffSwitch) })
    expect(setSharedMcp).toHaveBeenCalledWith({ disabledHostServers: [] })
    expect(saveBtn.disabled).toBe(true)
  })

  it('preserves dirty draft across background resync and canonicalizes after own save completes', () => {
    const { acp, ui } = fakeStore({ servers: [], hostSyncEnabled: false, hostAvailable: false })
    const { rerender } = render(createElement(SharedMcpPreference, { acp, ui, agents: [] }))
    const textarea = screen.getByLabelText('全局 MCP 服务器 JSON') as HTMLTextAreaElement

    fireEvent.change(textarea, { target: { value: '[{"name":"draft-edit","transport":"stdio","command":"/bin/draft"}]' } })
    // Simulate another client/host resync updating ui.sharedMcp while user has an unsubmitted edit.
    const resyncedUi = {
      sharedMcp: {
        servers: [{ name: 'remote-server', transport: 'http' as const, url: 'https://remote.example/mcp' }],
        hostSyncEnabled: false,
        hostAvailable: false,
      },
    } as UiState
    rerender(createElement(SharedMcpPreference, { acp, ui: resyncedUi, agents: [] }))
    expect(textarea.value).toBe('[{"name":"draft-edit","transport":"stdio","command":"/bin/draft"}]')
  })

  it('canonicalizes textarea after saving unformatted JSON once host echoes it back', async () => {
    let resolveSave!: () => void
    const setSharedMcp = vi.fn(() => new Promise<void>(resolve => { resolveSave = resolve }))
    const acp = { setSharedMcp, setAgentSharedMcp: vi.fn(async () => {}), label: (zh: string) => zh } as unknown as AcpStore
    const ui1 = { sharedMcp: { servers: [], hostSyncEnabled: false, hostAvailable: false } } as UiState
    const { rerender } = render(createElement(SharedMcpPreference, { acp, ui: ui1, agents: [] }))
    const textarea = screen.getByLabelText('全局 MCP 服务器 JSON') as HTMLTextAreaElement
    const saveBtn = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement

    const compact = '[{"name":"saved","transport":"stdio","command":"/bin/saved"}]'
    fireEvent.change(textarea, { target: { value: compact } })
    fireEvent.click(saveBtn)

    const ui2 = {
      sharedMcp: {
        servers: [{ name: 'saved', transport: 'stdio' as const, command: '/bin/saved' }],
        hostSyncEnabled: false,
        hostAvailable: false,
      },
    } as UiState
    rerender(createElement(SharedMcpPreference, { acp, ui: ui2, agents: [] }))
    await act(async () => { resolveSave() })
    expect(textarea.value).toBe(JSON.stringify([{ name: 'saved', transport: 'stdio', command: '/bin/saved' }], null, 2))
  })

  it('ignores concurrent switch clicks while a toggle RPC is in flight', async () => {
    let resolveHost!: () => void
    let resolveAgent!: () => void
    const setSharedMcp = vi.fn(() => new Promise<void>(resolve => { resolveHost = resolve }))
    const setAgentSharedMcp = vi.fn(() => new Promise<void>(resolve => { resolveAgent = resolve }))
    const acp = { setSharedMcp, setAgentSharedMcp, label: (zh: string) => zh } as unknown as AcpStore
    const ui = { sharedMcp: { servers: [], hostSyncEnabled: false, hostAvailable: true, hostServers: [] } } as UiState
    render(createElement(SharedMcpPreference, { acp, ui, agents: [{ id: 'a1', name: 'CodeBuddy', enabled: true }] }))

    const hostSwitch = screen.getByRole('checkbox', { name: '同步 DSH 宿主 MCP' }) as HTMLInputElement
    fireEvent.click(hostSwitch)
    fireEvent.click(hostSwitch)
    expect(setSharedMcp).toHaveBeenCalledTimes(1)
    await act(async () => { resolveHost() })
    fireEvent.click(hostSwitch)
    expect(setSharedMcp).toHaveBeenCalledTimes(2)

    const agentSwitch = screen.getByRole('checkbox', { name: '对 CodeBuddy 启用统一 MCP' }) as HTMLInputElement
    fireEvent.click(agentSwitch)
    fireEvent.click(agentSwitch)
    expect(setAgentSharedMcp).toHaveBeenCalledTimes(1)
    await act(async () => { resolveAgent() })
    fireEvent.click(agentSwitch)
    expect(setAgentSharedMcp).toHaveBeenCalledTimes(2)
  })

  it('ignores concurrent per-server shared and host toggle clicks while in flight', async () => {
    let resolveShared!: () => void
    let resolveHost!: () => void
    let callIdx = 0
    const setSharedMcp = vi.fn(() => new Promise<void>(resolve => {
      callIdx += 1
      if (callIdx === 1) resolveShared = resolve
      else resolveHost = resolve
    }))
    const acp = { setSharedMcp, setAgentSharedMcp: vi.fn(async () => {}), label: (zh: string) => zh } as unknown as AcpStore
    const ui = {
      sharedMcp: {
        servers: [
          { name: 'alpha', transport: 'stdio' as const, command: '/usr/bin/alpha' },
          { name: 'beta', transport: 'http' as const, url: 'https://beta.example/mcp' },
        ],
        hostSyncEnabled: true,
        hostAvailable: true,
        hostServers: [
          { name: 'h1', transport: 'stdio' as const, enabled: true, syncable: true },
          { name: 'h2', transport: 'http' as const, enabled: true, syncable: true },
        ],
      },
    } as UiState
    render(createElement(SharedMcpPreference, { acp, ui, agents: [] }))

    fireEvent.click(screen.getByRole('checkbox', { name: '启用全局 MCP alpha' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '启用全局 MCP beta' }))
    expect(setSharedMcp).toHaveBeenCalledTimes(1)

    // Host toggle list has an independent guard so it can proceed concurrently.
    fireEvent.click(screen.getByRole('checkbox', { name: '同步宿主 MCP h1' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '同步宿主 MCP h2' }))
    expect(setSharedMcp).toHaveBeenCalledTimes(2)

    await act(async () => {
      resolveShared()
      resolveHost()
    })
  })

  it('hides host sync card when hostAvailable is false', () => {
    const { acp, ui } = fakeStore({ servers: [], hostSyncEnabled: false, hostAvailable: false })
    render(createElement(SharedMcpPreference, { acp, ui, agents: [] }))
    expect(screen.queryByRole('heading', { name: '同步 DSH 宿主 MCP' })).toBeNull()
  })

  it('names the host rather than one MCP source, in both languages', () => {
    const hostCardText = (label: (zh: string, en: string) => string): string => {
      const acp = { label } as unknown as AcpStore
      const ui = { sharedMcp: { servers: [], hostSyncEnabled: false, hostAvailable: true, hostServers: [] } } as UiState
      const { container, unmount } = render(createElement(SharedMcpPreference, { acp, ui, agents: [] }))
      const text = container.textContent ?? ''
      unmount()
      return text
    }

    // Two sources feed this card, so the empty state may only report what was found.
    expect(hostCardText(zh => zh)).toContain('未在宿主配置中发现 MCP 服务器。')
    expect(hostCardText((_zh, en) => en)).toContain('No MCP servers found in the host configuration.')
    expect(hostCardText(zh => zh)).not.toMatch(/dsh-mcp-manager/)
    expect(hostCardText((_zh, en) => en)).not.toMatch(/dsh-mcp-manager/)
  })

  it('shows MCP tab in AcpSettingsSection and refreshes ui/shared-mcp when navigating to it', async () => {
    let hostCount = 0
    const rpc: RpcCall = async (_channel, endpoint) => {
      if (endpoint === 'agents/list') return { ok: true, value: { agents: [] } }
      if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
      if (endpoint === 'agents/detect') return { ok: true, value: { agents: [] } }
      if (endpoint === 'ui/shared-mcp') {
        hostCount += 1
        return {
          ok: true,
          value: {
            sharedMcp: {
              servers: [],
              hostSyncEnabled: false,
              hostAvailable: true,
              hostServers: hostCount > 1
                ? [{ name: 'fresh-host-mcp', transport: 'http', enabled: true, syncable: true }]
                : [],
            },
          },
        }
      }
      return { ok: true, value: {} }
    }
    const store = new AcpStore(rpc, (zh: string) => zh)
    await store.resync()
    expect(hostCount).toBe(1)
    render(createElement(AcpSettingsSection, { acp: store }))
    const tab = screen.getByRole('button', { name: 'MCP' })
    await act(async () => { fireEvent.click(tab) })
    expect(hostCount).toBe(2)
    expect(screen.getByRole('heading', { name: '全局 MCP 服务器' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: '同步 DSH 宿主 MCP' })).toBeTruthy()
    expect(screen.getByText('fresh-host-mcp')).toBeTruthy()
  })

  it('uses only valid host theme tokens in panel stylesheet rules for MCP', () => {
    ensureStyle()
    const css = Array.from(document.head.querySelectorAll('style'))
      .map(el => el.textContent ?? '')
      .join('\n')
    for (const invalidToken of [
      '--font-mono',
      '--border-subtle',
      '--text-tertiary',
      '--bg-success-subtle',
      '--bg-warning-subtle',
      '--text-success',
      '--text-warning',
      '--bg-subtle',
    ]) {
      expect(css).not.toContain(invalidToken)
    }
    expect(css).toContain('textarea:focus-visible')
    expect(css).toContain('.dwa-mcp-agents')
    expect(css).toContain('var(--ntr-line-quiet)')
  })

  it('keeps security/host badges and omits switches when ineligible host rows also appear in disabledHostServers', () => {
    const { acp, ui } = fakeStore({
      servers: [],
      hostSyncEnabled: true,
      hostAvailable: true,
      disabledHostServers: ['paused', 'gh', 'oauth-srv'],
      hostServers: [
        { name: 'paused', transport: 'http', enabled: false, syncable: false },
        { name: 'gh', transport: 'stdio', enabled: true, hasCredentialTemplate: true, syncable: false },
        { name: 'oauth-srv', transport: 'http', enabled: true, hasOAuth: true, syncable: false },
      ],
    })
    render(createElement(SharedMcpPreference, { acp, ui, agents: [] }))
    expect(screen.getByText('已停用')).toBeTruthy()
    expect(screen.getByText('含凭据模板（已跳过）')).toBeTruthy()
    expect(screen.getByText('需要 OAuth（已跳过）')).toBeTruthy()
    expect(screen.queryByText('已在 NTR 中停用')).toBeNull()
    expect(screen.queryByRole('checkbox', { name: '同步宿主 MCP paused' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: '同步宿主 MCP gh' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: '同步宿主 MCP oauth-srv' })).toBeNull()
  })

  it('blocks a same-tick shared server toggle while JSON save is starting', async () => {
    let resolveSave!: () => void
    const setSharedMcp = vi.fn(() => new Promise<void>(resolve => { resolveSave = resolve }))
    const acp = { setSharedMcp, setAgentSharedMcp: vi.fn(async () => {}), label: (zh: string) => zh } as unknown as AcpStore
    const ui = {
      sharedMcp: {
        servers: [{ name: 'alpha', transport: 'stdio' as const, command: '/usr/bin/alpha' }],
        hostSyncEnabled: false,
        hostAvailable: false,
      },
    } as UiState
    render(createElement(SharedMcpPreference, { acp, ui, agents: [] }))

    fireEvent.change(screen.getByLabelText('全局 MCP 服务器 JSON'), {
      target: { value: JSON.stringify([{ name: 'beta', transport: 'http', url: 'https://beta.example/mcp' }]) },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '启用全局 MCP alpha' }))
    expect(setSharedMcp).toHaveBeenCalledTimes(1)
    expect(setSharedMcp).toHaveBeenCalledWith({
      servers: [{ name: 'beta', transport: 'http', url: 'https://beta.example/mcp' }],
    })
    await act(async () => { resolveSave() })
  })
})

describe('SettingsService.setSharedMcp', () => {
  it('optimistically prunes removed shared names, keeps re-enabled host rows syncable mid-flight, and serializes concurrent writes', async () => {
    let snapshot: UiState = {
      sharedMcp: {
        servers: [
          { name: 'alpha', transport: 'stdio', command: '/usr/bin/alpha' },
          { name: 'beta', transport: 'http', url: 'https://beta.example/mcp' },
        ],
        disabledSharedServers: ['alpha'],
        hostSyncEnabled: true,
        hostAvailable: true,
        disabledHostServers: ['h-off'],
        hostServers: [
          { name: 'h-off', transport: 'stdio', enabled: true, syncable: false },
          { name: 'h-on', transport: 'http', enabled: true, syncable: true },
        ],
      },
    } as UiState
    const flashError = vi.fn()
    const calls: Array<{ patch: Record<string, unknown>; resolve: (v: unknown) => void; reject: (e: unknown) => void }> = []
    const service = new SettingsService({
      call: (_endpoint, payload) => new Promise((resolve, reject) => {
        calls.push({ patch: payload as Record<string, unknown>, resolve, reject })
      }),
      mutate: patch => { snapshot = { ...snapshot, ...patch } },
      state: () => snapshot,
      flashError,
    })

    // 1. Re-enabling an excluded host row optimistically flips syncable=true (no over-limit flash / unmount).
    const reenable = service.setSharedMcp({ disabledHostServers: [] })
    expect(snapshot.sharedMcp?.disabledHostServers).toBeUndefined()
    expect(snapshot.sharedMcp?.hostServers?.find(r => r.name === 'h-off')?.syncable).toBe(true)
    expect(calls).toHaveLength(1)

    // 2. Enqueue a concurrent shared-server save while #1 is in flight (FIFO: RPC #2 does not start yet).
    const save = service.setSharedMcp({
      servers: [{ name: 'beta', transport: 'http', url: 'https://beta.example/mcp' }],
    })
    expect(calls).toHaveLength(1)

    // #1 fails → rolls back to h-off excluded, flashes error, THEN #2 starts from the rolled-back state.
    calls[0].reject(new Error('host toggle failed'))
    await reenable
    expect(flashError).toHaveBeenCalledTimes(1)
    expect(calls).toHaveLength(2)
    // While #2 is in flight, disabledSharedServers is optimistically pruned and empty key deleted.
    expect(snapshot.sharedMcp?.disabledSharedServers).toBeUndefined()
    expect('disabledSharedServers' in (snapshot.sharedMcp ?? {})).toBe(false)
    expect(snapshot.sharedMcp?.disabledHostServers).toEqual(['h-off'])

    calls[1].resolve({
      sharedMcp: {
        ...snapshot.sharedMcp,
        servers: [{ name: 'beta', transport: 'http', url: 'https://beta.example/mcp' }],
        disabledHostServers: ['h-off'],
      },
    })
    await save
    expect(snapshot.sharedMcp?.disabledHostServers).toEqual(['h-off'])
    expect(snapshot.sharedMcp?.servers).toEqual([{ name: 'beta', transport: 'http', url: 'https://beta.example/mcp' }])
  })
})
