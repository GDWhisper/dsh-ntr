// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { category, click, detail, expectHiddenButMounted, mountPanel, payloads, textbox } from './harness.ts'

afterEach(cleanup)

describe('AcpSettingsSection editing', () => {
  it('preserves connection and partial MCP drafts across detail tabs, categories, and collapse', async () => {
    const fixture = await mountPanel()
    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    await detail('连接')
    const title = textbox('显示名')
    const command = textbox('启动命令（程序 + 参数）')
    fireEvent.change(title, { target: { value: 'CodeBuddy 本地草稿' } })
    fireEvent.change(command, { target: { value: 'codebuddy --acp --verbose' } })
    await detail('高级')
    const mcp = screen.getByRole('textbox', { name: 'MCP 服务器（JSON）' }) as HTMLTextAreaElement
    const partialJson = '[{"name":"unfinished"'
    fireEvent.change(mcp, { target: { value: partialJson } })
    await detail('模型')
    expectHiddenButMounted(title)
    expectHiddenButMounted(command)
    expectHiddenButMounted(mcp)
    await category('审批时限')
    await category('对话外观')
    await category('智能体')
    await click(screen.getByRole('button', { name: '收起 CodeBuddy' }))
    expectHiddenButMounted(mcp)
    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    await detail('连接')
    expect(textbox('显示名')).toBe(title)
    expect(title.value).toBe('CodeBuddy 本地草稿')
    expect(textbox('启动命令（程序 + 参数）')).toBe(command)
    expect(command.value).toBe('codebuddy --acp --verbose')
    await detail('高级')
    expect(screen.getByRole('textbox', { name: 'MCP 服务器（JSON）' })).toBe(mcp)
    expect(mcp.value).toBe(partialJson)
    expect(payloads(fixture, 'agent/save')).toEqual([])
    expect(payloads(fixture, 'agent/probe-models')).toEqual([])
  })

  it('preserves the model search itself when the row or category is hidden', async () => {
    const fixture = await mountPanel()
    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    const search = textbox('搜索模型')
    fireEvent.change(search, { target: { value: 'sonnet' } })
    await detail('连接')
    expectHiddenButMounted(search)
    await category('对话外观')
    await category('智能体')
    await click(screen.getByRole('button', { name: '收起 CodeBuddy' }))
    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    await detail('模型')
    expect(textbox('搜索模型')).toBe(search)
    expect(search.value).toBe('sonnet')
    expect(screen.getByRole('button', { name: /Claude Sonnet 4/ })).toBeDefined()
    expect(payloads(fixture, 'agent/probe-models')).toEqual([])
  })

  it('disables unchanged saves and enables Save changes only while the form is dirty', async () => {
    const fixture = await mountPanel()
    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    await detail('连接')
    const save = screen.getByRole('button', { name: /^保存/ }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    const title = textbox('显示名')
    fireEvent.change(title, { target: { value: 'CodeBuddy 已编辑' } })
    expect((screen.getByRole('button', { name: '保存更改' }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.change(title, { target: { value: 'CodeBuddy' } })
    expect(save.disabled).toBe(true)
    fireEvent.change(title, { target: { value: 'CodeBuddy 已编辑' } })
    await click(screen.getByRole('button', { name: '保存更改' }))
    expect(payloads(fixture, 'agent/save')).toHaveLength(1)
    expect(payloads(fixture, 'agent/save')[0]).toMatchObject({ id: 'codebuddy', title: 'CodeBuddy 已编辑', command: 'codebuddy', args: ['--acp'] })
    expect(screen.getByRole('button', { name: '收起 CodeBuddy 已编辑' })).toBeDefined()
    await act(async () => { await fixture.store.resync() })
    expect(textbox('显示名').value).toBe('CodeBuddy 已编辑')
    expect(save.disabled).toBe(true)
  })

  it('can clear an idle-release override and becomes clean again after saving', async () => {
    const fixture = await mountPanel({ agents: [{
      id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'],
      cwd: '/workspace/ntr-demo', allowedCwdRoots: ['/workspace/ntr-demo'], idleTimeoutMs: 0,
    }] })
    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    await detail('高级')
    const save = screen.getByRole('button', { name: '保存更改' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.change(textbox('空闲释放覆盖（毫秒）'), { target: { value: '' } })
    expect(save.disabled).toBe(false)
    await click(save)
    expect(payloads(fixture, 'agent/save')).toHaveLength(1)
    expect(payloads(fixture, 'agent/save')[0]).not.toHaveProperty('idleTimeoutMs')
    await act(async () => { await fixture.store.resync() })
    expect(save.disabled).toBe(true)
  })

  // Both flows below make a dozen store writes, and every one re-renders the
  // whole settings section in jsdom — hence the explicit timeout.
  it('mounts Add only on demand and retains its draft on return', async () => {
    const fixture = await mountPanel()
    await click(screen.getByRole('button', { name: '添加智能体' }))
    expect(screen.queryByRole('button', { name: '管理 CodeBuddy' })).toBeNull()
    await click(screen.getByRole('button', { name: /自定义/ }))
    await click(screen.getByRole('button', { name: '下一步' }))
    const id = textbox('Agent ID')
    const title = textbox('显示名')
    const command = textbox('启动命令（程序 + 参数）')
    fireEvent.change(id, { target: { value: 'local-helper' } })
    fireEvent.change(title, { target: { value: '我的本地助手' } })
    fireEvent.change(command, { target: { value: 'local-acp --stdio' } })
    await click(screen.getByRole('button', { name: '返回智能体列表' }))
    expectHiddenButMounted(title)
    expectHiddenButMounted(command)
    expect(screen.getByRole('button', { name: '管理 CodeBuddy' })).toBeDefined()
    await category('对话外观')
    await category('智能体')
    await click(screen.getByRole('button', { name: '添加智能体' }))
    expect(textbox('显示名')).toBe(title)
    expect(title.value).toBe('我的本地助手')
    expect(textbox('启动命令（程序 + 参数）')).toBe(command)
    expect(command.value).toBe('local-acp --stdio')
    expect(id.value).toBe('local-helper')
    expect(payloads(fixture, 'agent/save')).toEqual([])
  }, 30_000)

  it('saves a custom agent and finishes from the done card', async () => {
    const fixture = await mountPanel()
    await click(screen.getByRole('button', { name: '添加智能体' }))
    await click(screen.getByRole('button', { name: /自定义/ }))
    await click(screen.getByRole('button', { name: '下一步' }))
    fireEvent.change(textbox('Agent ID'), { target: { value: 'local-helper' } })
    fireEvent.change(textbox('显示名'), { target: { value: '我的本地助手' } })
    fireEvent.change(textbox('启动命令（程序 + 参数）'), { target: { value: 'local-acp --stdio' } })
    await click(screen.getByRole('button', { name: '保存并启用' }))
    await waitFor(() => expect(payloads(fixture, 'agent/save')).toHaveLength(1))
    expect(payloads(fixture, 'agent/save')[0]).toMatchObject({ id: 'local-helper', title: '我的本地助手', command: 'local-acp', args: ['--stdio'] })
    // Saving no longer throws the user back to the list: it lands on the done
    // card (login is on offer there, never pushed), and the list is one click away.
    expect(screen.getByText('我的本地助手 已添加')).toBeDefined()
    expect(payloads(fixture, 'agent/auth-methods')).toEqual([])
    await click(screen.getByRole('button', { name: '完成' }))
    expect(screen.getByRole('button', { name: '管理 我的本地助手' })).toBeDefined()
    expect(screen.queryByRole('button', { name: '返回智能体列表' })).toBeNull()
    expect(screen.getByRole('region', { name: '已接入的智能体' })).toBeDefined()
  }, 30_000)

  it('persists model selection and auto-discovery only through lightweight RPCs', async () => {
    const fixture = await mountPanel()
    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    await click(screen.getByRole('button', { name: /Claude Sonnet 4/ }))
    // Selecting every published model collapses back to the unset default-open
    // state (`exposedModels` absent), not to an explicit full list.
    await waitFor(() => expect(payloads(fixture, 'agent/set-exposed-models')).toEqual([
      { agentId: 'codebuddy' },
    ]))
    await click(screen.getByRole('button', { name: '全部取消' }))
    await waitFor(() => expect(payloads(fixture, 'agent/set-exposed-models').at(-1)).toEqual({ agentId: 'codebuddy', exposedModels: [] }))
    await click(screen.getByRole('checkbox', { name: '自动发现新模型' }))
    expect(payloads(fixture, 'agent/set-auto-discover-models')).toEqual([{ agentId: 'codebuddy', autoDiscoverModels: false }])
    await act(async () => { await fixture.store.resync() })
    expect((screen.getByRole('checkbox', { name: '自动发现新模型' }) as HTMLInputElement).checked).toBe(false)
    expect((screen.getByRole('button', { name: '全部取消' }) as HTMLButtonElement).disabled).toBe(true)
    expect(payloads(fixture, 'agent/save')).toEqual([])
    expect(payloads(fixture, 'agent/probe-models')).toEqual([])
    expect(payloads(fixture, 'agent/stop')).toEqual([])
  })

  it('marks nativeVisible as experimental and shows its compatibility limits when enabled', async () => {
    const fixture = await mountPanel()
    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    // The switch lives with the model surfaces it governs, not under Advanced.
    await detail('模型')
    expect(screen.queryByText(/实验性兼容限制/)).toBeNull()

    const box = screen.getByRole('checkbox', { name: '原生模型选择器可见' }) as HTMLInputElement
    expect(within(box.closest('.dwa-model-switch') as HTMLElement).getByText('实验性')).toBeDefined()
    expect(box.checked).toBe(false)
    await click(box)
    expect(payloads(fixture, 'agent/set-native-visible')).toEqual([{ agentId: 'codebuddy', nativeVisible: true }])
    expect(box.checked).toBe(true)
    expect(screen.getByText(/实验性兼容限制：仅提供基础对话与审批/)).toBeDefined()

    await click(box)
    expect(payloads(fixture, 'agent/set-native-visible')).toEqual([
      { agentId: 'codebuddy', nativeVisible: true },
      { agentId: 'codebuddy', nativeVisible: false },
    ])
    expect(box.checked).toBe(false)
    expect(screen.queryByText(/实验性兼容限制/)).toBeNull()
    expect(payloads(fixture, 'agent/save')).toEqual([])
    // The lightweight RPC keeps the form clean, so a later full save stays disabled.
    await detail('连接')
    expect((screen.getByRole('button', { name: '保存更改' }) as HTMLButtonElement).disabled).toBe(true)

    // Advanced no longer carries it, and the add wizard has no model surface
    // to hang it on yet.
    await detail('高级')
    expect(screen.queryByRole('checkbox', { name: '原生模型选择器可见' })).toBeNull()
    await click(screen.getByRole('button', { name: '添加智能体' }))
    expect(screen.queryByRole('checkbox', { name: '原生模型选择器可见' })).toBeNull()
  })

  it('rolls the nativeVisible switch back on a failed write and keeps the form clean on external updates', async () => {
    const fixture = await mountPanel({ agentNativeVisibleError: 'acp: write failed' })
    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    await detail('模型')
    const box = screen.getByRole('checkbox', { name: '原生模型选择器可见' }) as HTMLInputElement
    const row = box.closest('.dwa-model-switch') as HTMLElement
    expect(box.checked).toBe(false)

    await click(box)
    // The host refused: the optimistic flip is undone and the reason is shown
    // right under this row (the store also raises its page-level notice, which
    // is a different surface — the row's own line is what this pins).
    expect(box.checked).toBe(false)
    expect(within(row).getByText('acp: write failed')).toBeDefined()
    expect(screen.queryByText(/实验性兼容限制/)).toBeNull()
    // A failed lightweight write leaves the form clean; nothing is queued for a full save.
    expect(payloads(fixture, 'agent/save')).toEqual([])

    // An outside `agent/exposure` landing on a new host value retires the failure
    // notice: it describes a write that no longer contradicts anything.
    await act(async () => {
      await fixture.applyEvent({
        type: 'agent/exposure',
        agentId: 'codebuddy',
        autoDiscoverModels: true,
        skillsMcpEnabled: true,
        sharedMcpEnabled: true,
        nativeVisible: true,
      })
    })
    expect(box.checked).toBe(true)
    expect(within(row).queryByText('acp: write failed')).toBeNull()
    // Still no dirty form: the value rode in through the event, not the editor.
    await detail('连接')
    expect((screen.getByRole('button', { name: '保存更改' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('does not render allowChatDelegate in AgentDetails Advanced tab and preserves it across agent/exposure and agent/save', async () => {
    const fixture = await mountPanel()
    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    await detail('高级')
    expect(screen.queryByRole('checkbox', { name: '允许在对话中委派 ACP 子智能体' })).toBeNull()

    // External `agent/exposure` updates keep the agent form clean and preserve the flag on full saves.
    await act(async () => {
      await fixture.applyEvent({
        type: 'agent/exposure',
        agentId: 'codebuddy',
        autoDiscoverModels: true,
        skillsMcpEnabled: true,
        sharedMcpEnabled: true,
        allowChatDelegate: true,
      })
    })
    expect((screen.getByRole('button', { name: '保存更改' }) as HTMLButtonElement).disabled).toBe(true)

    await detail('连接')
    fireEvent.change(textbox('显示名'), { target: { value: 'CodeBuddy 改名' } })
    await click(screen.getByRole('button', { name: '保存更改' }))
    expect(payloads(fixture, 'agent/save')).toHaveLength(1)
    expect(payloads(fixture, 'agent/save')[0]).toMatchObject({ id: 'codebuddy', allowChatDelegate: true })
    await act(async () => { await fixture.store.resync() })

    await act(async () => {
      await fixture.applyEvent({
        type: 'agent/exposure',
        agentId: 'codebuddy',
        autoDiscoverModels: true,
        skillsMcpEnabled: true,
        sharedMcpEnabled: true,
      })
    })
    const card = screen.getByRole('button', { name: '收起 CodeBuddy 改名' }).closest('.dwa-agent-card') as HTMLElement
    expect(within(card).getByText('配置已保存')).toBeDefined()
    expect((within(card).getByRole('button', { name: /保存/ }) as HTMLButtonElement).disabled).toBe(true)

    await click(screen.getByRole('button', { name: '添加智能体' }))
    expect(screen.queryByRole('checkbox', { name: '允许在对话中委派 ACP 子智能体' })).toBeNull()
  })

  it('clears the plugin default by pressing the「默认」badge itself', async () => {
    const fixture = await mountPanel()
    await click(screen.getByRole('button', { name: '管理 pi' }))
    await click(screen.getByRole('button', { name: '设为默认智能体' }))
    expect(payloads(fixture, 'default/agent-set')).toEqual([{ agentId: 'pi' }])
    // The badge IS the un-set gesture: no second button exists beside it, and
    // pressing it sends the EMPTY payload that clears the pointer.
    const badge = screen.getByRole('button', { name: '取消 pi 的默认智能体身份' })
    expect(within(badge).getByText('默认')).toBeDefined()
    await click(badge)
    expect(payloads(fixture, 'default/agent-set')).toEqual([{ agentId: 'pi' }, {}])
    expect(fixture.store.getSnapshot().defaultAgent).toBeUndefined()
    // With no explicit default the card says so instead of implying the user
    // chose this agent — the fact has to be visible next to the gesture.
    await click(screen.getByRole('button', { name: '设为默认智能体' }))
    expect(screen.queryByText('未设默认，自动沿用上次使用的智能体')).toBeNull()
  })

  it('says which agent serves new NTR sessions while none is explicit', async () => {
    // Start from "no explicit default", the only state this hint exists for.
    const fixture = await mountPanel({ defaultAgentId: null })
    expect(fixture.store.getSnapshot().defaultAgent).toBeUndefined()
    // The host's derived answer is the FIRST configured agent (CodeBuddy here),
    // so its card carries the reason; a collapsed card carries nothing.
    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    const hint = screen.getByText('未设默认，自动选用名册中的第一个智能体')
    // Collapsing keeps the body mounted (the panel preserves drafts), so the hint
    // is hidden rather than unmounted — same contract as the other card bodies.
    await click(screen.getByRole('button', { name: '收起 CodeBuddy' }))
    expectHiddenButMounted(hint)
  })

  it('persists the plugin default and appearance through their own RPCs', async () => {
    const fixture = await mountPanel()
    await click(screen.getByRole('button', { name: '管理 pi' }))
    await click(screen.getByRole('button', { name: '设为默认智能体' }))
    expect(payloads(fixture, 'default/agent-set')).toEqual([{ agentId: 'pi' }])
    await category('对话外观')
    await click(screen.getByRole('button', { name: '快速' }))
    await click(screen.getByRole('button', { name: '常亮' }))
    expect(payloads(fixture, 'ui/tag-halo-set')).toEqual([
      { halo: { mode: 'breath', speed: 'fast' } }, { halo: { mode: 'steady', speed: 'fast' } },
    ])
    await click(screen.getByRole('button', { name: '[NTR]' }))
    expect(payloads(fixture, 'ui/session-title-prefix-set')).toEqual([{ mode: 'ntr', titlePrefix: true }])
    await act(async () => { await fixture.store.resync() })
    expect(fixture.store.getSnapshot().defaultAgent).toBe('pi')
    expect(fixture.store.getSnapshot().tagHalo).toEqual({ mode: 'steady', speed: 'fast' })
    expect(fixture.store.getSnapshot().titlePrefix).toBe(true)
    expect(fixture.store.getSnapshot().titlePrefixMode).toBe('ntr')
    expect(screen.queryByRole('button', { name: '快速' })).toBeNull()
    expect(payloads(fixture, 'agent/save')).toEqual([])
    expect(payloads(fixture, 'agent/probe-models')).toEqual([])
  })

  it('switches title prefix to agent mode, edits short names, and restores presets', async () => {
    const fixture = await mountPanel()
    await category('对话外观')
    expect(screen.queryByRole('group', { name: '智能体标题简写' })).toBeNull()
    await click(screen.getByRole('button', { name: '智能体名' }))
    expect(payloads(fixture, 'ui/session-title-prefix-set')).toEqual([{ mode: 'agent', titlePrefix: true }])

    const group = screen.getByRole('group', { name: '智能体标题简写' })
    const piInput = within(group).getByLabelText('pi 标题简写') as HTMLInputElement
    const cbInput = within(group).getByLabelText('CodeBuddy 标题简写') as HTMLInputElement
    expect(piInput.value).toBe('Pi')
    expect(cbInput.value).toBe('CB')
    expect(within(group).queryByRole('button', { name: /恢复/ })).toBeNull()

    await act(async () => {
      fireEvent.change(piInput, { target: { value: 'PiBot' } })
    })
    await act(async () => {
      fireEvent.keyDown(piInput, { key: 'Enter' })
      fireEvent.blur(piInput)
    })
    expect(payloads(fixture, 'ui/session-title-prefix-set')).toEqual([
      { mode: 'agent', titlePrefix: true },
      { shortNames: { pi: 'PiBot' } },
    ])
    expect(piInput.value).toBe('PiBot')
    expect(piInput.closest('.dwa-title-short-row')?.classList.contains('is-custom')).toBe(true)

    await click(within(group).getByRole('button', { name: '恢复 pi 的预设简写' }))
    expect(payloads(fixture, 'ui/session-title-prefix-set').at(-1)).toEqual({ shortNames: { pi: null } })
    expect(piInput.value).toBe('Pi')
    expect(within(group).queryByRole('button', { name: /恢复/ })).toBeNull()

    // Modify both and verify「全部恢复预设」clears them in one RPC.
    await act(async () => {
      fireEvent.change(piInput, { target: { value: 'P1' } })
      fireEvent.blur(piInput)
    })
    await act(async () => {
      fireEvent.change(cbInput, { target: { value: 'Buddy' } })
      fireEvent.blur(cbInput)
    })
    await click(within(group).getByRole('button', { name: '全部恢复预设' }))
    expect(payloads(fixture, 'ui/session-title-prefix-set').at(-1)).toEqual({
      shortNames: { pi: null, codebuddy: null },
    })
    expect(piInput.value).toBe('Pi')
    expect(cbInput.value).toBe('CB')
    expect(within(group).queryByRole('button', { name: '全部恢复预设' })).toBeNull()

    // Escape prevents default (so the settings dialog stays open) and reverts draft.
    await act(async () => {
      fireEvent.change(piInput, { target: { value: 'TempName' } })
    })
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    await act(async () => {
      piInput.dispatchEvent(esc)
    })
    expect(esc.defaultPrevented).toBe(true)
    expect(piInput.value).toBe('Pi')

    // IME composition Enter must not commit prematurely.
    const countBeforeIme = payloads(fixture, 'ui/session-title-prefix-set').length
    await act(async () => {
      fireEvent.change(piInput, { target: { value: 'PiIme' } })
      fireEvent.keyDown(piInput, { key: 'Enter', isComposing: true })
    })
    expect(payloads(fixture, 'ui/session-title-prefix-set').length).toBe(countBeforeIme)

    // Code-point length alert (>24 emoji) blocks sending a doomed RPC.
    await act(async () => {
      fireEvent.change(piInput, { target: { value: '😀'.repeat(25) } })
      fireEvent.blur(piInput)
    })
    expect(within(group).getByRole('alert').textContent).toContain('最多 24 个字符')
    expect(payloads(fixture, 'ui/session-title-prefix-set').length).toBe(countBeforeIme)
  })

  it('switches and disables the welcome backdrop effect through ui/hero-backdrop-set', async () => {
    const fixture = await mountPanel()
    await category('对话外观')
    const group = screen.getByRole('group', { name: '欢迎页背景' })
    await click(within(group).getByRole('button', { name: '动态流光' }))
    expect(within(group).queryByText('粒子密度')).toBeNull()
    await click(within(group).getByRole('button', { name: '星座网格' }))
    expect(within(group).getByText('星点密度')).toBeDefined()
    await click(within(group).getByRole('button', { name: '偏大' }))
    await click(within(group).getByRole('button', { name: '关闭' }))
    expect(within(group).queryByText('图标大小')).toBeNull()
    expect(payloads(fixture, 'ui/hero-backdrop-set')).toEqual([
      { backdrop: { enabled: true, style: 'aurora', size: 'huge', density: 'normal', motion: 'lively' } },
      { backdrop: { enabled: true, style: 'constellation', size: 'huge', density: 'normal', motion: 'lively' } },
      { backdrop: { enabled: true, style: 'constellation', size: 'large', density: 'normal', motion: 'lively' } },
      { backdrop: { enabled: false, style: 'constellation', size: 'large', density: 'normal', motion: 'lively' } },
    ])
    await act(async () => { await fixture.store.resync() })
    expect(fixture.store.getSnapshot().heroBackdrop).toEqual({
      enabled: false, style: 'constellation', size: 'large', density: 'normal', motion: 'lively',
    })
  })

  it('shows every published model as selected when exposedModels is unset', async () => {
    // Issue #23: a fresh agent carries no filter, so the default-open rule must
    // fill the card with the whole catalog instead of an empty selection.
    const fixture = await mountPanel({
      agents: [{
        id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'],
        cwd: '/workspace/ntr-demo', allowedCwdRoots: ['/workspace/ntr-demo'],
      }],
    })
    const card = screen.getByRole('button', { name: '管理 CodeBuddy' }).closest('.dwa-agent-card') as HTMLElement
    // Collapsed default-open rows have not read the catalog cache yet: they
    // must say "All models by default" rather than falsely claiming 0 selected.
    expect(within(card).getByText('默认全部模型')).toBeDefined()
    expect(payloads(fixture, 'agent/cached-models')).toEqual([])
    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    await detail('模型')
    expect(within(card).getByText('2 个已选模型')).toBeDefined()
    expect(screen.getByText('已选 2/2')).toBeDefined()
    for (const row of screen.getAllByRole('button', { name: /DeepSeek V3/ })) {
      expect(row.className).toContain('is-on')
    }
    expect(payloads(fixture, 'agent/set-exposed-models')).toEqual([])
  })

  it('keeps the row summary aligned with a single-model catalog, explicit empty selection, and unread cache', async () => {
    const singleCatalog = {
      agentId: 'codebuddy', updatedAt: 1_700_000_000_000,
      catalog: {
        model: {
          configId: 'model', name: 'Model', currentValue: 'gemini-4-hydrogen',
          choices: [{ value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }],
        },
      },
    }
    const fixture = await mountPanel({
      agents: [
        {
          id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'],
          cwd: '/workspace/ntr-demo', allowedCwdRoots: ['/workspace/ntr-demo'],
        },
        {
          id: 'pi', title: 'pi', command: 'pi-acp', args: [],
          cwd: '/workspace/ntr-demo', allowedCwdRoots: ['/workspace/ntr-demo'],
          exposedModels: [],
        },
      ],
      catalogs: { codebuddy: singleCatalog },
    })
    const cbCard = screen.getByRole('button', { name: '管理 CodeBuddy' }).closest('.dwa-agent-card') as HTMLElement
    const piCard = screen.getByRole('button', { name: '管理 pi' }).closest('.dwa-agent-card') as HTMLElement
    expect(within(cbCard).getByText('默认全部模型')).toBeDefined()
    expect(within(piCard).getByText('0 个已选模型')).toBeDefined()

    // External `agent/exposure` updates reach even a still-collapsed row.
    await act(async () => {
      await fixture.applyEvent({
        type: 'agent/exposure',
        agentId: 'pi',
        exposedModels: ['gpt-5', 'retired-model'],
        autoDiscoverModels: true,
        skillsMcpEnabled: true,
        sharedMcpEnabled: true,
      })
    })
    expect(within(piCard).getByText('2 个已选模型')).toBeDefined()

    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    expect(within(cbCard).getByText('1 个已选模型')).toBeDefined()
    expect(within(cbCard).getByText('已选 1/1')).toBeDefined()

    // Unchecking the sole model sets exposedModels=[]; checking it again
    // collapses back to undefined — the row summary must track both transitions
    // and survive the debounced RPC + resync round-trip.
    await click(within(cbCard).getByRole('button', { name: /Gemini 4 Hydrogen/ }))
    expect(within(cbCard).getByText('0 个已选模型')).toBeDefined()
    expect(within(cbCard).getByText('已选 0/1')).toBeDefined()
    await waitFor(() => expect(payloads(fixture, 'agent/set-exposed-models')).toEqual([
      { agentId: 'codebuddy', exposedModels: [] },
    ]))
    expect(within(cbCard).getByText('0 个已选模型')).toBeDefined()

    await click(within(cbCard).getByRole('button', { name: /Gemini 4 Hydrogen/ }))
    expect(within(cbCard).getByText('1 个已选模型')).toBeDefined()
    expect(within(cbCard).getByText('已选 1/1')).toBeDefined()
    await waitFor(() => expect(payloads(fixture, 'agent/set-exposed-models')).toEqual([
      { agentId: 'codebuddy', exposedModels: [] },
      { agentId: 'codebuddy' },
    ]))
    expect(within(cbCard).getByText('1 个已选模型')).toBeDefined()

    await click(within(cbCard).getByRole('button', { name: '收起 CodeBuddy' }))
    expect(within(cbCard).getByText('1 个已选模型')).toBeDefined()
    expect(payloads(fixture, 'agent/save')).toEqual([])
  })

  it('uses default-open wording when the catalog is missing and singular/plural English counts', async () => {
    await mountPanel({
      agents: [{
        id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'],
        cwd: '/workspace/ntr-demo', allowedCwdRoots: ['/workspace/ntr-demo'],
      }],
      catalogs: { codebuddy: null },
      locale: (_zh, en) => en,
    })
    const card = screen.getByRole('button', { name: 'Manage CodeBuddy' }).closest('.dwa-agent-card') as HTMLElement
    expect(within(card).getByText('All models by default')).toBeDefined()
    await click(screen.getByRole('button', { name: 'Manage CodeBuddy' }))
    expect(within(card).getByText('All models by default')).toBeDefined()
    expect(within(card).getByText('All by default')).toBeDefined()

    cleanup()
    const fixture = await mountPanel({
      agents: [
        {
          id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'],
          cwd: '/workspace/ntr-demo', allowedCwdRoots: ['/workspace/ntr-demo'],
        },
        {
          id: 'pi', title: 'pi', command: 'pi-acp', args: [],
          cwd: '/workspace/ntr-demo', allowedCwdRoots: ['/workspace/ntr-demo'],
        },
      ],
      catalogs: {
        codebuddy: {
          agentId: 'codebuddy', updatedAt: 1_700_000_000_000,
          catalog: {
            model: {
              configId: 'model', name: 'Model', currentValue: 'gemini-4-hydrogen',
              choices: [{ value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }],
            },
          },
        },
      },
      locale: (_zh, en) => en,
    })
    const enCard = screen.getByRole('button', { name: 'Manage CodeBuddy' }).closest('.dwa-agent-card') as HTMLElement
    const enPiCard = screen.getByRole('button', { name: 'Manage pi' }).closest('.dwa-agent-card') as HTMLElement
    await click(screen.getByRole('button', { name: 'Manage CodeBuddy' }))
    expect(within(enCard).getByText('1 selected model')).toBeDefined()
    await click(within(enCard).getByRole('button', { name: /Gemini 4 Hydrogen/ }))
    expect(within(enCard).getByText('0 selected models')).toBeDefined()
    await waitFor(() => expect(payloads(fixture, 'agent/set-exposed-models')).toEqual([
      { agentId: 'codebuddy', exposedModels: [] },
    ]))
    await click(within(enPiCard).getByRole('button', { name: 'Manage pi' }))
    expect(within(enPiCard).getByText('2 selected models')).toBeDefined()
  })

  it('never calls a selection withdrawn before the catalog has been read', async () => {
    // A host with no cached catalog (`null`) answers a read with nothing. The
    // card used to read "no rows" as "the agent withdrew every model", so each
    // configured model got a 「已下架」 chip whose click DELETES it from
    // exposedModels — while the list's own empty copy said the catalog had
    // never been read.
    const fixture = await mountPanel({ catalogs: { codebuddy: null } })
    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    await detail('模型')

    const card = screen.getByRole('button', { name: '收起 CodeBuddy' }).closest('.dwa-agent-card') as HTMLElement
    expect(within(card).getByText('尚未读取模型目录，点「检测可用模型」从 Agent 读取。')).toBeDefined()
    // Nothing is accused of having been withdrawn…
    expect(within(card).queryByText(/已下架但仍选中/)).toBeNull()
    // …but the checked value still has to be reachable, because this strip is
    // the only surface that names it (the deleted 已选模型 pane used to).
    expect(within(card).getByText(/暂无法核对/)).toBeDefined()
    const strip = within(card).getByText(/暂无法核对/).closest('.dwa-model-stale') as HTMLElement
    expect(strip.className).toContain('is-neutral')
    expect(strip.className).not.toContain('dwa-hint')
    // The count reads honestly: one selected. The empty catalog takes the
    // "no denominator" branch, so it counts the selection rather than claiming
    // a 0/0 fraction over a list nobody has read.
    expect(within(card).getByText('已选 1')).toBeDefined()
    expect(payloads(fixture, 'agent/set-exposed-models')).toEqual([])
  })

  it('keeps a selected model the agent no longer publishes visible and removable', async () => {
    // The lower 已选模型 pane used to be the only surface that named these.
    // With one list, a selected value the catalog no longer carries would have
    // no row at all — the badge above would count a model nobody could see.
    const fixture = await mountPanel({
      agents: [{
        id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'],
        cwd: '/workspace/ntr-demo', allowedCwdRoots: ['/workspace/ntr-demo'],
        exposedModels: ['deepseek-v3', 'retired-model'],
      }],
    })
    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    await detail('模型')

    // 已选 1/2 = one of the two published models is checked; the third selected
    // value (`retired-model`) is not in the catalog, so it is counted separately
    // by the strip below rather than being folded into that fraction.
    expect(screen.getByText('已选 1/2')).toBeDefined()
    expect(screen.getByText(/已下架但仍选中 1 个/)).toBeDefined()

    // Removing it from the strip deselects it like any other row would.
    await click(screen.getByRole('button', { name: '取消勾选 retired-model' }))
    await waitFor(() => expect(payloads(fixture, 'agent/set-exposed-models').at(-1)).toEqual({
      agentId: 'codebuddy', exposedModels: ['deepseek-v3'],
    }))
    expect(screen.queryByText(/已下架但仍选中/)).toBeNull()
    expect(payloads(fixture, 'agent/save')).toEqual([])
  })

  it('paints the withdrawn-models strip in warning ink and keeps its two bulk buttons adjacent', async () => {
    await mountPanel()
    const style = [...document.head.querySelectorAll('style')]
      .map(node => node.textContent ?? '')
      .find(text => text.includes('.dwa-model-stale')) ?? ''

    // The strip must carry the warning colour. A `dwa-hint` wrapper inside it
    // set muted ink on the sentence, so the warning looked like a footnote.
    const strip = style.slice(style.indexOf('.dwa-model-stale {'))
    expect(strip.slice(0, strip.indexOf('}'))).toContain('var(--ntr-warn)')
    // And its type has to come from the strip, since no hint class supplies it.
    expect(strip.slice(0, strip.indexOf('}'))).toContain('var(--ntr-font-xs)')

    // Only the FIRST bulk button may take the auto margin. Applying it to both
    // split the free space and floated 全部勾选 into the middle of the header,
    // away from the 全部取消 it belongs beside.
    expect(style).toContain('.dwa-model-pane-head > .dwa-btn:first-of-type { margin-left: auto; }')
    const generic = style.slice(style.indexOf('.dwa-model-pane-head .dwa-btn {'))
    expect(generic.slice(0, generic.indexOf('}'))).not.toContain('margin-left')
  })

  it('never drops a stale selection by collapsing a full catalogue back to default-open', async () => {
    // With a stale value in play, checking the last unchecked published model
    // must NOT collapse the selection to `undefined`: `undefined` means "the
    // catalogue", so the stale value would silently disappear — the exact loss
    // the strip above exists to prevent.
    const fixture = await mountPanel({
      agents: [{
        id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'],
        cwd: '/workspace/ntr-demo', allowedCwdRoots: ['/workspace/ntr-demo'],
        exposedModels: ['deepseek-v3', 'retired-model'],
      }],
    })
    await click(screen.getByRole('button', { name: '管理 CodeBuddy' }))
    await detail('模型')

    // Check the one published model that is not yet selected: now the selection
    // covers the whole catalogue AND carries a stale value.
    await click(screen.getByRole('button', { name: /Claude Sonnet 4/ }))
    await waitFor(() => expect(payloads(fixture, 'agent/set-exposed-models').at(-1)).toEqual({
      agentId: 'codebuddy', exposedModels: ['deepseek-v3', 'retired-model', 'claude-sonnet-4'],
    }))
    // The stale value survived the round trip and is still named on screen.
    expect(screen.getByText(/已下架但仍选中 1 个/)).toBeDefined()
  })
})
