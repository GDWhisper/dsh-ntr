// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { closeAcpSettingsDialog, openAcpSettingsDialog } from '../../src/client/acp-ui.tsx'
import { AcpSettingsSection } from '../../src/client/panel.tsx'
import { AcpSettingsDialog } from '../../src/client/settings-dialog.tsx'
import { createPanelFixture } from '../panel-fixture.ts'
import type { AcpStore } from '../../src/client/store.ts'
import { reloadOutcomeText } from '../../src/client/panel/reload-plugin-button.tsx'
import type { ReloadOutcome } from '../../src/client/panel/reload-plugin-button.tsx'
import { ensureStyle } from '../../src/client/panel/styles.ts'
import { byRole, click, mountPanel, queryByRole } from './harness.ts'
import type { PanelFixture } from '../panel-fixture.ts'

/** Every store this file created, torn down after each case so no reload deadline outlives it. */
const createdStores: AcpStore[] = []

afterEach(() => {
  vi.restoreAllMocks()
  // Restores a Date frozen by a failed assertion as well as any fake timers.
  vi.useRealTimers()
  sessionStorage.clear()
  for (const store of createdStores) store.dispose()
  createdStores.length = 0
  closeAcpSettingsDialog()
  cleanup()
})

/** The harness mount, recording the store for teardown. */
async function mount(options: Parameters<typeof mountPanel>[0] = {}): Promise<PanelFixture> {
  const fixture = await mountPanel(options)
  createdStores.push(fixture.store)
  return fixture
}

/** Every line the footer can print; a confirmed reload prints none of them. */
const OUTCOME_PATTERN = /插件已重载|对话正在运行|重启 DSH|不支持重载|已停用|重载失败/

/** The status line the footer shows after an answer. */
function outcome(): HTMLElement {
  return byRole('status', OUTCOME_PATTERN)
}

describe('settings footer reload plugin button', () => {
  it('sits in the footer to the left of Feedback and confirms before reloading', async () => {
    const fixture = await mount({ pluginReloadBundle: { status: 'applied' } })
    const footer = document.querySelector('footer.dwa-health') as HTMLElement
    const reload = byRole('button', '重载插件', footer)
    const feedback = byRole('button', '问题反馈', footer)
    expect(reload.compareDocumentPosition(feedback) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(fixture.calls.filter(call => call.endpoint === 'plugin/reload-bundle')).toHaveLength(0)

    // First click only asks; nothing reaches the host yet. The recovery hint is given up front.
    await click(reload)
    const popconfirm = byRole('dialog', '确认重载插件', footer)
    expect(popconfirm.textContent).toContain('重新加载页面')
    expect(popconfirm.textContent).toContain('断开所有 NTR 智能体进程')
    expect(popconfirm.textContent).toContain('未保存的修改')
    expect(byRole('button', '确认重载', popconfirm).getAttribute('title')).toContain('请到宿主「插件」面板重新启用 dsh-ntr')
    // The confirming action is the red one, and the trigger stays put behind the popconfirm.
    expect(byRole('button', '确认重载', popconfirm).classList.contains('dwa-btn-danger-solid')).toBe(true)
    expect(reload.getAttribute('aria-expanded')).toBe('true')
    expect(fixture.calls.filter(call => call.endpoint === 'plugin/reload-bundle')).toHaveLength(0)

    await click(byRole('button', '取消', popconfirm))
    expect(queryByRole('dialog', '确认重载插件')).toBeNull()
    expect(byRole('button', '重载插件', footer).getAttribute('aria-expanded')).toBe('false')
    expect(fixture.calls.filter(call => call.endpoint === 'plugin/reload-bundle')).toHaveLength(0)

    await click(byRole('button', '重载插件', footer))
    await click(byRole('button', '确认重载', byRole('dialog', '确认重载插件', footer)))
    await waitFor(() => { expect(fixture.calls.filter(call => call.endpoint === 'plugin/reload-bundle')).toHaveLength(1) })
    await waitFor(() => { expect((byRole('button', '重载插件', footer) as HTMLButtonElement).disabled).toBe(false) })
    // A confirmed reload reloads the page: the footer says nothing about it.
    expect(queryByRole('status', OUTCOME_PATTERN)).toBeNull()
    // The host half is new: the page re-read it.
    expect(fixture.calls.map(call => call.endpoint)).toContain('plugin/update-check')
    expect(byRole('button', '重载插件', footer)).toBeDefined()
  })

  /** The replacement instance of the last mount: the first test remounts the section on it. */
  let lastReplacement: AcpStore | undefined
  const replacementStore = (): AcpStore => lastReplacement as AcpStore

  /** Mount the section the way the client entry does: the marker is consumed before any component. */
  async function mountReplacement(marker: string): Promise<void> {
    sessionStorage.setItem('dsh-ntr.bundle-reload', marker)
    const fixture = createPanelFixture({})
    createdStores.push(fixture.store)
    await fixture.ready
    // The client entry reads the marker once per instance, before components mount.
    void fixture.store.updateService.takeReloadConfirmation()
    lastReplacement = fixture.store
    render(createElement(AcpSettingsSection, { acp: fixture.store }))
  }

  it('consumes the reload marker on the replacement page without printing a confirmation', async () => {
    // The request leaves this marker; the page reloads and this fresh mount is
    // what the user sees. The footer prints no "reloaded" line for it.
    await mountReplacement(JSON.stringify({ at: Date.now() }))
    expect(sessionStorage.getItem('dsh-ntr.bundle-reload')).toBeNull()
    expect(queryByRole('status', OUTCOME_PATTERN)).toBeNull()
    // The same instance stays silent on a remount too.
    cleanup()
    render(createElement(AcpSettingsSection, { acp: replacementStore() }))
    expect(queryByRole('status', OUTCOME_PATTERN)).toBeNull()
  })

  it('does not confirm a stale marker', async () => {
    await mountReplacement(String(Date.now() - 31_000))
    await waitFor(() => { expect(sessionStorage.getItem('dsh-ntr.bundle-reload')).toBeNull() })
    expect(queryByRole('status', OUTCOME_PATTERN)).toBeNull()
  })

  it('renders the dialog the client entry reopens before the overlay mounts', async () => {
    const fixture = createPanelFixture({})
    createdStores.push(fixture.store)
    await fixture.ready
    // What the client entry does on apply: the page is written before the
    // overlay entry exists, and the overlay must still pick it up.
    openAcpSettingsDialog('logs', { fromHost: true })
    render(createElement(AcpSettingsDialog, { acp: fixture.store }))
    const dialog = byRole('dialog', 'NTR 设置')
    expect(dialog.textContent).toContain('连接诊断')
    closeAcpSettingsDialog()
    await waitFor(() => { expect(queryByRole('dialog', 'NTR 设置')).toBeNull() })
  })

  it('carries the open settings dialog into the request so the replacement can reopen it', async () => {
    openAcpSettingsDialog('logs')
    try {
      await mount({ pluginReloadBundle: { status: 'applied' } })
      await click(byRole('button', '重载插件'))
      await click(byRole('button', '确认重载'))
      await waitFor(() => { expect(sessionStorage.getItem('dsh-ntr.bundle-reload')).not.toBeNull() })
      expect(JSON.parse(sessionStorage.getItem('dsh-ntr.bundle-reload') ?? '{}')).toMatchObject({ resume: { page: 'logs', fromHost: false } })
    } finally {
      closeAcpSettingsDialog()
    }
    // Outside the dialog the request carries no page to reopen.
    cleanup()
    await mount({ pluginReloadBundle: { status: 'applied' } })
    await click(byRole('button', '重载插件'))
    await click(byRole('button', '确认重载'))
    await waitFor(() => { expect(sessionStorage.getItem('dsh-ntr.bundle-reload')).not.toBeNull() })
    expect(JSON.parse(sessionStorage.getItem('dsh-ntr.bundle-reload') ?? '{}').resume).toBeUndefined()
  })

  it.each([
    ['busy', '有对话正在运行'],
    ['restart-required', '重启 DSH'],
  ] as const)('puts the disabled fact ahead of a %s answer that carries it', async status => {
    // The host could not put the selection back: restarting DSH on the generic
    // advice would find NTR gone, so the disabled line must win.
    await mount({ pluginReloadBundle: { status, disabled: true, message: 'profile locked' } })
    await click(byRole('button', '重载插件'))
    await click(byRole('button', '确认重载'))
    await waitForOutcome('插件已停用：请到宿主「插件」面板重新启用 dsh-ntr。')
    expect(outcome().textContent).not.toContain('对话正在运行')
    expect(outcome().textContent).not.toContain('重启 DSH')
    // Whatever the status, the host's account of it stays reachable on the tooltip.
    expect(outcome().getAttribute('title')).toBe('profile locked')
    expect(outcome().textContent).not.toContain('profile locked')
  })

  it('keeps the diagnostic of a disabled outcome on the tooltip instead of dropping it', async () => {
    await mount({ pluginReloadBundle: { status: 'failed', disabled: true, message: 'EACCES: manifest locked' } })
    await click(byRole('button', '重载插件'))
    await click(byRole('button', '确认重载'))
    await waitForOutcome('插件已停用')
    expect(outcome().getAttribute('title')).toBe('EACCES: manifest locked')
    expect(outcome().textContent).not.toContain('EACCES')
  })

  it('marks the button busy while in flight and settles afterwards', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    await mount({ pluginReloadBundle: { status: 'applied' }, pluginReloadBundleGate: gate })
    await click(byRole('button', '重载插件'))
    await click(byRole('button', '确认重载'))
    const busyButton = byRole('button', '重载中…')
    expect(busyButton.getAttribute('aria-busy')).toBe('true')
    expect((busyButton as HTMLButtonElement).disabled).toBe(true)
    release!()
    await waitFor(() => { expect((byRole('button', '重载插件') as HTMLButtonElement).disabled).toBe(false) })
    const settled = byRole('button', '重载插件') as HTMLButtonElement
    expect(settled.disabled).toBe(false)
    expect(settled.getAttribute('aria-busy')).toBeNull()
    expect(queryByRole('status', OUTCOME_PATTERN)).toBeNull()
  })

  it('takes focus into the popconfirm and gives it back on every way out', async () => {
    await mount({ pluginReloadBundle: { status: 'busy' } })
    const trigger = byRole<HTMLButtonElement>('button', '重载插件')
    trigger.focus()
    await click(trigger)
    expect(document.activeElement).toBe(byRole('button', '确认重载'))
    await click(byRole('button', '取消'))
    expect(document.activeElement).toBe(byRole('button', '重载插件'))
    await click(byRole('button', '重载插件'))
    await click(byRole('button', '确认重载'))
    await waitForOutcome('有对话正在运行')
    expect(document.activeElement).toBe(byRole('button', '重载插件'))
  })

  it('closes the popconfirm on Escape and on an outside click', async () => {
    const fixture = await mount({ pluginReloadBundle: { status: 'applied' } })
    const trigger = byRole<HTMLButtonElement>('button', '重载插件')
    await click(trigger)
    expect(byRole('dialog', '确认重载插件')).toBeDefined()
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Escape' })
    })
    expect(queryByRole('dialog', '确认重载插件')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(fixture.calls.filter(call => call.endpoint === 'plugin/reload-bundle')).toHaveLength(0)

    await click(trigger)
    expect(byRole('dialog', '确认重载插件')).toBeDefined()
    await act(async () => {
      fireEvent.pointerDown(document.body)
    })
    expect(queryByRole('dialog', '确认重载插件')).toBeNull()
    expect(fixture.calls.filter(call => call.endpoint === 'plugin/reload-bundle')).toHaveLength(0)
  })

  it('keeps the host settings dialog open when Escape dismisses the popconfirm', async () => {
    const fixture = createPanelFixture({ pluginReloadBundle: { status: 'applied' } })
    createdStores.push(fixture.store)
    await fixture.ready
    openAcpSettingsDialog('logs')
    render(createElement(AcpSettingsDialog, { acp: fixture.store }))
    const dialog = byRole('dialog', 'NTR 设置')
    await click(byRole('button', '重载插件', dialog))
    expect(byRole('dialog', '确认重载插件', dialog)).toBeDefined()
    // The popconfirm consumes Escape in the capture phase; the host dialog's
    // bubble-phase listener must not see it and close the dialog behind it.
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Escape' })
    })
    expect(queryByRole('dialog', '确认重载插件')).toBeNull()
    expect(queryByRole('dialog', 'NTR 设置')).not.toBeNull()
  })

  it('toggles the popconfirm from the trigger without reading it as an outside click', async () => {
    await mount({ pluginReloadBundle: { status: 'applied' } })
    const trigger = byRole<HTMLButtonElement>('button', '重载插件')
    await click(trigger)
    expect(byRole('dialog', '确认重载插件')).toBeDefined()
    // The pointerdown the browser sends before the click lands inside the
    // wrapper: it must leave the popconfirm open for the click to toggle.
    await act(async () => {
      fireEvent.pointerDown(trigger)
    })
    expect(byRole('dialog', '确认重载插件')).toBeDefined()
    await click(trigger)
    expect(queryByRole('dialog', '确认重载插件')).toBeNull()
  })

  it('unmounts cleanly while a reload is in flight', async () => {
    const gate = new Promise<void>(() => {})
    await mount({ pluginReloadBundle: { status: 'applied' }, pluginReloadBundleGate: gate })
    await click(byRole('button', '重载插件'))
    await click(byRole('button', '确认重载'))
    expect(byRole('button', '重载中…')).toBeDefined()
    expect(() => { cleanup() }).not.toThrow()
    void gate
  })

  it('shows the busy refusal and keeps the button usable', async () => {
    await mount({ pluginReloadBundle: { status: 'busy', message: 'an ACP turn is running' } })
    await click(byRole('button', '重载插件'))
    await click(byRole('button', '确认重载'))
    await waitForOutcome('有对话正在运行，结束后再重载。')
    expect(outcome().textContent).not.toContain('an ACP turn is running')
  })

  it('tells an older host apart from a failure', async () => {
    // No `pluginReloadBundle` option: the fixture answers like a host half without the endpoint.
    await mount()
    await click(byRole('button', '重载插件'))
    await click(byRole('button', '确认重载'))
    await waitForOutcome('当前宿主不支持重载插件。')
  })

  it('points at the host Plugins panel when the plugin was left disabled', async () => {
    await mount({ pluginReloadBundle: { status: 'failed', disabled: true, message: 'boom' } })
    await click(byRole('button', '重载插件'))
    await click(byRole('button', '确认重载'))
    await waitForOutcome('插件已停用：请到宿主「插件」面板重新启用 dsh-ntr。')
  })

  it('rides the diagnostic along on a plain failure', async () => {
    await mount({ pluginReloadBundle: { status: 'failed', message: 'EACCES: read-only' } })
    await click(byRole('button', '重载插件'))
    await click(byRole('button', '确认重载'))
    await waitForOutcome('重载失败。 EACCES: read-only')
  })
})

describe('popconfirm stylesheet', () => {
  it('opens above the footer, clamps to the column, and paints the confirm red from host tokens', () => {
    document.head.innerHTML = ''
    ensureStyle()
    const css = document.head.querySelector('style[data-dsh-ntr-style="panel"]')?.textContent ?? ''
    // Above, never below: the footer is the last row of the page.
    expect(css).toMatch(/\.dwa-popconfirm\s*\{[^}]*bottom:\s*calc\(100% \+ 6px\);/)
    expect(css).toMatch(/\.dwa-popconfirm\s*\{[^}]*right:\s*0;/)
    // The width follows the column, so a narrow wrapped footer cannot clip it.
    expect(css).toMatch(/\.dwa-popconfirm\s*\{[^}]*width:\s*min\(320px,\s*100%\);/)
    // The footer is the anchor that column measurement hangs off.
    expect(css).toMatch(/\.dwa-health\s*\{[^}]*position:\s*relative;/)
    expect(css).toMatch(/\.dwa-btn-danger-solid\s*\{[^}]*background:\s*var\(--ntr-danger\);[^}]*color:\s*var\(--dsw-alias-label-primary-foreground, #fff\);/)
  })
})

describe('reloadOutcomeText', () => {
  const label = (zh: string): string => zh
  const acp = { label } as unknown as Parameters<typeof reloadOutcomeText>[1]

  it('names the missing hot reloader and other restart reasons apart', () => {
    expect(reloadOutcomeText({ status: 'restart-required', restartReason: 'no-hmr' }, acp)).toContain('未启用热重载')
    expect(reloadOutcomeText({ status: 'restart-required', restartReason: 'package-moved' }, acp)).toBe('宿主要求重启后才能生效，请重启 DSH。')
  })

  it('covers every refusal status', () => {
    const states: ReloadOutcome[] = [
      { status: 'busy' },
      { status: 'restart-required' },
      { status: 'unsupported' },
      { status: 'failed' },
    ]
    for (const state of states) expect(reloadOutcomeText(state, acp)).not.toBe('')
  })
})

async function waitForOutcome(text: string): Promise<void> {
  await waitFor(() => { expect(outcome().textContent).toContain(text) })
}
