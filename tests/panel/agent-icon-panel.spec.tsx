// @vitest-environment jsdom
/**
 * End-to-end settings-panel wiring for the optional agent icon: the link input
 * saves through agent/save, the roster avatar shows the saved image, clearing
 * removes the key, an invalid link blocks the save, and the add-custom-agent wizard
 * carries the icon too.
 */
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { byRole, click, detail, mountPanel, payloads, textbox } from './harness.ts'

afterEach(cleanup)

const ICON = 'https://example.com/icon.png'

function avatarInRow(buttonName: string): HTMLElement {
  return byRole('button', buttonName).closest('.dwa-agent-card') as HTMLElement
}

describe('the agent icon in the settings panel', () => {
  it('saves a pasted icon link, shows it on the roster avatar, and clears it again', async () => {
    const fixture = await mountPanel()
    await click(byRole('button', '管理 CodeBuddy'))
    await detail('连接')
    const icon = textbox('图标链接')
    expect(icon.value).toBe('')
    expect(byRole<HTMLButtonElement>('button', /^保存/).disabled).toBe(true)
    fireEvent.change(icon, { target: { value: ICON } })
    // The 2s reset timer is armed inside the save handler and the panel fixture
    // answers agent/save synchronously, so fake timers wrap the save click too;
    // no waitFor runs while fake timers are active.
    vi.useFakeTimers()
    try {
      await click(byRole('button', '保存更改'))
      expect(payloads(fixture, 'agent/save')).toHaveLength(1)
      expect(payloads(fixture, 'agent/save')[0]).toMatchObject({ id: 'codebuddy', icon: ICON })
      expect(avatarInRow('收起 CodeBuddy').querySelector('.dwa-agent-avatar.has-custom-icon img')?.getAttribute('src')).toBe(ICON)

      fireEvent.change(textbox('图标链接'), { target: { value: '' } })
      // The just-saved button reads ✓ 已保存 for two seconds before it returns to 保存更改.
      expect(byRole('button', '✓ 已保存')).toBeDefined()
      await act(async () => { vi.advanceTimersByTime(2000) })
      expect(byRole('button', '保存更改')).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
    await click(byRole('button', '保存更改'))
    await waitFor(() => expect(payloads(fixture, 'agent/save')).toHaveLength(2))
    expect(payloads(fixture, 'agent/save')[1]).not.toHaveProperty('icon')
    await waitFor(() => expect(avatarInRow('收起 CodeBuddy').querySelector('.dwa-agent-avatar.has-brand svg')).not.toBeNull())
    expect(avatarInRow('收起 CodeBuddy').querySelector('.dwa-agent-avatar.has-custom-icon img')).toBeNull()
  }, 30_000)

  it('blocks saving an invalid icon URL and explains the problem at the field', async () => {
    const fixture = await mountPanel()
    await click(byRole('button', '管理 CodeBuddy'))
    await detail('连接')
    const icon = textbox('图标链接')
    fireEvent.change(icon, { target: { value: 'javascript:alert(1)' } })
    expect(screen.getByRole('alert').textContent).toContain('http://')
    expect(byRole<HTMLButtonElement>('button', /^保存/).disabled).toBe(true)
    expect(payloads(fixture, 'agent/save')).toEqual([])
  }, 30_000)

  it('carries an icon from the add-custom-agent wizard into agent/save', async () => {
    const fixture = await mountPanel()
    await click(byRole('button', '添加智能体'))
    await click(byRole('button', /自定义/))
    await click(byRole('button', '下一步'))
    fireEvent.change(textbox('Agent ID'), { target: { value: 'local-helper' } })
    fireEvent.change(textbox('显示名'), { target: { value: '我的本地助手' } })
    fireEvent.change(textbox('启动命令（程序 + 参数）'), { target: { value: 'local-acp --stdio' } })
    fireEvent.change(textbox('图标链接'), { target: { value: 'https://example.com/local.png' } })
    expect(byRole<HTMLButtonElement>('button', '保存并启用').disabled).toBe(false)
    fireEvent.change(textbox('图标链接'), { target: { value: 'not a link' } })
    expect(byRole<HTMLButtonElement>('button', '保存并启用').disabled).toBe(true)
    fireEvent.change(textbox('图标链接'), { target: { value: 'https://example.com/local.png' } })
    await click(byRole('button', '保存并启用'))
    await waitFor(() => expect(payloads(fixture, 'agent/save')).toHaveLength(1))
    expect(payloads(fixture, 'agent/save')[0]).toMatchObject({ id: 'local-helper', icon: 'https://example.com/local.png' })
  }, 30_000)
})
