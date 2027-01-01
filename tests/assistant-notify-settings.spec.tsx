// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AssistantNotifySettings } from '../src/client/assistant-notify-settings.tsx'
import { AssistantSettingsTab } from '../src/client/assistant-settings-tab.tsx'
import type { AssistantSettings } from '../src/protocol/assistant.ts'
import { makeFakeStore } from './assistant-ui-harness.ts'

class FakeNotification {
  static permission: NotificationPermission = 'default'
  static requestPermission = vi.fn(async (): Promise<NotificationPermission> => {
    FakeNotification.permission = 'granted'
    return 'granted'
  })
  onclick: (() => void) | null = null
  close(): void {}
  constructor(_title: string, _options?: NotificationOptions) {}
}

beforeEach(() => {
  FakeNotification.permission = 'default'
  FakeNotification.requestPermission = vi.fn(async (): Promise<NotificationPermission> => {
    FakeNotification.permission = 'granted'
    return 'granted'
  })
  vi.stubGlobal('Notification', FakeNotification)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function setup(settings: AssistantSettings = { sidebarPanelEnabled: true, floatingOrbEnabled: false }) {
  const { acp } = makeFakeStore({})
  const patch = vi.fn(async () => true)
  render(<AssistantNotifySettings acp={acp} settings={settings} saving={false} patch={patch} />)
  return { patch }
}

describe('Assistant desktop notification settings', () => {
  it('mounts the desktop notifications group inside the assistant settings tab', () => {
    const { acp, ui } = makeFakeStore({})
    render(<AssistantSettingsTab acp={acp} ui={ui} />)
    expect(screen.getByRole('heading', { level: 4, name: '桌面通知' })).toBeTruthy()
    expect(screen.getByRole('group', { name: '完成回答通知' })).toBeTruthy()
    expect(screen.getByRole('group', { name: '通知时机' })).toBeTruthy()
  })

  it('defaults to enabled with blur timing and grants browser permission on demand', async () => {
    const { patch } = setup()
    expect(screen.getByRole('button', { name: '开启' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '失焦时' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText(/尚未授权/)).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '授权通知' }))
    })
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1)
    expect(screen.getByText(/已授权/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '授权通知' })).toBeNull()
    expect(patch).not.toHaveBeenCalled()
  })

  it('patches enable state and timing mode selections', async () => {
    const { patch } = setup({
      sidebarPanelEnabled: true,
      floatingOrbEnabled: false,
      notifications: { enabled: true, mode: 'blur' },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    })
    expect(patch).toHaveBeenLastCalledWith({ notifications: { enabled: false } })

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '每次完成' }))
    })
    expect(patch).toHaveBeenLastCalledWith({ notifications: { mode: 'always' } })

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '后台时' }))
    })
    expect(patch).toHaveBeenLastCalledWith({ notifications: { mode: 'hidden' } })
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled()
  })

  it('asks for permission when enabling with the default permission state', async () => {
    const { patch } = setup({
      sidebarPanelEnabled: true,
      floatingOrbEnabled: false,
      notifications: { enabled: false, mode: 'hidden' },
    })
    expect(screen.getByRole('button', { name: '后台时' }).getAttribute('aria-pressed')).toBe('true')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '开启' }))
    })
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1)
    expect(patch).toHaveBeenCalledWith({ notifications: { enabled: true } })
    expect(screen.getByText(/已授权/)).toBeTruthy()
  })

  it('explains denied and unsupported permission states without a grant button', () => {
    FakeNotification.permission = 'denied'
    setup()
    expect(screen.getByText(/已被浏览器拒绝/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '授权通知' })).toBeNull()
    cleanup()

    vi.stubGlobal('Notification', undefined)
    setup()
    expect(screen.getByText(/不支持系统桌面通知/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '授权通知' })).toBeNull()
  })
})
