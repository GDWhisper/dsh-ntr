// @vitest-environment jsdom
/**
 * Advisor composer control (`conversation.input.left`): host-gated visibility,
 * the unconfigured settings lead, and the per-session switch write.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AdvisorControl } from '../src/client/advisor-control.tsx'
import { acpSettingsDialogIsOpen, acpSettingsDialogPage, closeAcpSettingsDialog } from '../src/client/acp-ui.tsx'
import type { AcpAdvisorSessionState, AcpAdvisorSettings } from '../src/protocol.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'
import { makeStore } from './store/harness.ts'

afterEach(() => {
  cleanup()
  closeAcpSettingsDialog()
})

function rpcWith(state: AcpAdvisorSessionState, calls: Array<{ endpoint: string; payload: unknown }>) {
  return async (endpoint: string, payload: unknown) => {
    calls.push({ endpoint, payload })
    if (endpoint === 'session/advisor') return { ok: true, value: { advisor: state } }
    if (endpoint === 'session/advisor-set') {
      const enabled = (payload as { enabled: boolean }).enabled
      return { ok: true, value: { advisor: { ...state, enabled, recorded: true } } }
    }
    return { ok: true, value: {} }
  }
}

describe('AdvisorControl', () => {
  it('stays hidden on NTR conversations (the selector dock owns that switch)', async () => {
    const localCalls: Array<{ endpoint: string; payload: unknown }> = []
    const { store } = makeStore(rpcWith({ eligible: true, visible: false, enabled: true, configured: true, ntr: true }, localCalls))
    const { container } = render(<AdvisorControl acp={store} sessionId="chat-1" />)
    await act(async () => { await store.advisor.loadSession('chat-1') })
    expect(container.textContent).toBe('')
  })

  it('stays hidden when the host marks the control not visible', async () => {
    const localCalls: Array<{ endpoint: string; payload: unknown }> = []
    const { store } = makeStore(rpcWith({ eligible: true, visible: false, enabled: true, configured: true }, localCalls))
    const { container } = render(<AdvisorControl acp={store} sessionId="chat-1" />)
    await act(async () => { await store.advisor.loadSession('chat-1') })
    expect(container.textContent).toBe('')
  })

  it('shows the unconfigured control and leads to the settings dialog on click', async () => {
    const localCalls: Array<{ endpoint: string; payload: unknown }> = []
    const { store } = makeStore(rpcWith({ eligible: true, visible: true, enabled: true, configured: false }, localCalls))
    render(<AdvisorControl acp={store} sessionId="chat-1" />)
    await act(async () => { await store.advisor.loadSession('chat-1') })
    const button = screen.getByRole('button', { name: '顾问（未配置）' })
    expect(button.getAttribute('data-advisor')).toBe('unconfigured')
    await act(async () => { fireEvent.click(button) })
    expect(acpSettingsDialogIsOpen()).toBe(true)
    expect(acpSettingsDialogPage()).toBe('advisor')
    expect(localCalls.some(call => call.endpoint === 'session/advisor-set')).toBe(false)
  })

  it('toggles the configured session switch through session/advisor-set', async () => {
    const localCalls: Array<{ endpoint: string; payload: unknown }> = []
    const { store } = makeStore(rpcWith({ eligible: true, visible: true, enabled: true, configured: true }, localCalls))
    render(<AdvisorControl acp={store} sessionId="chat-1" />)
    await act(async () => { await store.advisor.loadSession('chat-1') })
    const button = screen.getByRole('button', { name: /顾问/ })
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(button.textContent).toContain('开')
    await act(async () => { fireEvent.click(button) })
    expect(localCalls).toContainEqual({ endpoint: 'session/advisor-set', payload: { dshSessionId: 'chat-1', enabled: false } })
    expect(screen.getByRole('button', { name: /顾问/ }).getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByRole('button', { name: /顾问/ }).textContent).toContain('关')
  })

  it('shows 未启用 and leads to settings while the master switch is off', async () => {
    const settings: AcpAdvisorSettings = {
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: false,
      model: { provider: 'p', model: 'm' },
      nativeDefaultEnabled: true,
    }
    const localCalls: Array<{ endpoint: string; payload: unknown }> = []
    const { store } = makeStore(async (endpoint, payload) => {
      localCalls.push({ endpoint, payload })
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: settings } }
      if (endpoint === 'session/advisor') {
        return { ok: true, value: { advisor: { eligible: true, visible: true, enabled: true, configured: true, masterEnabled: false } } }
      }
      return { ok: true, value: {} }
    })
    await act(async () => { await store.advisor.refresh() })
    render(<AdvisorControl acp={store} sessionId="chat-1" />)
    await act(async () => { await store.advisor.loadSession('chat-1') })
    const button = screen.getByRole('button', { name: /顾问/ })
    expect(button.getAttribute('data-advisor')).toBe('disabled')
    expect(button.textContent).toContain('未启用')
    expect(button.getAttribute('aria-pressed')).toBeNull()
    await act(async () => { fireEvent.click(button) })
    expect(acpSettingsDialogIsOpen()).toBe(true)
    expect(acpSettingsDialogPage()).toBe('advisor')
    expect(localCalls.some(call => call.endpoint === 'session/advisor-set')).toBe(false)
  })

  it('derives visibility, configured and default state from live settings changes', async () => {
    let settings: AcpAdvisorSettings = {
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      model: { provider: 'p', model: 'm' },
      showNativeControl: true,
      nativeDefaultEnabled: false,
    }
    const sessionState: AcpAdvisorSessionState = { eligible: true, visible: true, enabled: false, configured: true }
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: settings } }
      if (endpoint === 'ui/advisor-set') {
        const patch = payload as Record<string, unknown>
        settings = { ...settings }
        for (const key of ['showNativeControl', 'nativeDefaultEnabled', 'enabled', 'channel'] as const) {
          if (patch[key] !== undefined) settings[key] = patch[key] as boolean & string
        }
        if (patch.model === null) delete settings.model
        else if (patch.model !== undefined) settings.model = patch.model as { provider: string; model: string }
        if (patch.acp === null) delete settings.acp
        else if (patch.acp !== undefined) settings.acp = patch.acp as AcpAdvisorSettings['acp']
        return { ok: true, value: { advisor: settings } }
      }
      if (endpoint === 'session/advisor') return { ok: true, value: { advisor: sessionState } }
      return { ok: true, value: {} }
    })
    await act(async () => { await store.advisor.refresh() })
    render(<AdvisorControl acp={store} sessionId="chat-1" />)
    await act(async () => { await store.advisor.loadSession('chat-1') })
    expect(screen.getByRole('button', { name: /顾问/ }).getAttribute('aria-pressed')).toBe('false')
    // The native default switch reaches the already-loaded conversation.
    await act(async () => { await store.advisor.setSettings({ nativeDefaultEnabled: true }) })
    expect(screen.getByRole('button', { name: /顾问/ }).getAttribute('aria-pressed')).toBe('true')
    // Clearing the model turns the control into the settings lead.
    await act(async () => { await store.advisor.setSettings({ model: null }) })
    expect(screen.getByRole('button', { name: '顾问（未配置）' })).toBeTruthy()
    // Re-configuring a model restores the toggle.
    await act(async () => { await store.advisor.setSettings({ model: { provider: 'p', model: 'm' } }) })
    expect(screen.getByRole('button', { name: /顾问/ }).getAttribute('aria-pressed')).toBe('true')
    // Switching to the ACP channel with no ACP selection turns the control into the settings lead.
    await act(async () => { await store.advisor.setSettings({ channel: 'acp' }) })
    expect(screen.getByRole('button', { name: '顾问（未配置）' })).toBeTruthy()
    await act(async () => { await store.advisor.setSettings({ acp: { agentId: 'cb', model: 'm1' } }) })
    expect(screen.getByRole('button', { name: /顾问/ }).getAttribute('aria-pressed')).toBe('true')
    // Hiding the control removes it entirely (D14: 关 = 控件完全不出现).
    await act(async () => { await store.advisor.setSettings({ showNativeControl: false }) })
    expect(screen.queryByRole('button', { name: /顾问/ })).toBeNull()
  })
})
