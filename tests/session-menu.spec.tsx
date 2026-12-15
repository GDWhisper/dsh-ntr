// @vitest-environment jsdom
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { acpSettingsDialogIsOpen, acpSettingsDialogPage, closeAcpMenu, closeAcpSettingsDialog, openAcpMenu } from '../src/client/acp-ui.tsx'
import type { AcpSessionSnapshot } from '../src/client/acp-ui.tsx'
import { AcpSessionControls } from '../src/client/session-controls.tsx'
import { AcpSessionMenu } from '../src/client/session-menu.tsx'
import { AcpStore } from '../src/client/store.ts'
import type { AcpAdvisorSessionState, AcpAdvisorSettings, AcpAutoDefaultAnswer, AgentCatalogResult, AgentView, DetectedAgentInfo } from '../src/protocol.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'

afterEach(() => {
  cleanup()
  // The open-picker and settings-dialog states are module-level (`acp-ui.tsx`),
  // so they outlive a mounted tree: leaving the picker open makes the next
  // test's `openAcpMenu` a TOGGLE that closes the card instead of opening it.
  closeAcpMenu()
  closeAcpSettingsDialog()
})

/**
 * The composer's trigger (`conversation.input.model`) and its popup
 * (`conversation.input.overlay`) are two separate mounts of one state. They
 * must name the same value — the defect this file exists for is exactly that
 * they did not: with no pick recorded yet, the trigger folded in the host's
 * derived first-turn route while the popup read the conversation's record
 * alone, so an agy conversation read `Extra` on the base and `High` in the card
 * it opened (and the card checked the wrong level row).
 */

const AGY: AgentView = {
  id: 'agy',
  title: 'Antigravity CLI',
  command: 'agy',
  args: [],
  allowedCwdRoots: [],
  state: 'ready',
  liveSessions: [],
}

/** agy as observed: four levels, catalog default `high`. */
const CATALOG: AgentCatalogResult = {
  agentId: 'agy',
  title: 'Antigravity CLI',
  base: { id: 'agy', name: 'Antigravity CLI · Gemini 4 Hydrogen' },
  variants: [{ id: 'agy@gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }],
  currentModel: { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
  reasoning: {
    efforts: [
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'high', name: 'High' },
      { id: 'xhigh', name: 'Extra' },
    ],
    defaultEffort: 'high',
  },
  mode: {
    currentValue: 'default',
    choices: [{ id: 'default', name: 'Default' }, { id: 'auto', name: 'Auto' }],
  },
  probed: true,
  updatedAt: 1,
}

/** The record the host keeps for the newest ACP turn (agy at `xhigh`). */
const AUTO: AcpAutoDefaultAnswer = { agentId: 'agy', source: 'last-used', modelId: 'agy@gemini-4-hydrogen', effort: 'xhigh' }

function makeSessionHook(initial: AcpSessionSnapshot) {
  let snap = initial
  const listeners = new Set<() => void>()
  const useSession = (<S,>(select: (s: AcpSessionSnapshot) => S): S => {
    const current = useSyncExternalStore(
      cb => {
        listeners.add(cb)
        return () => { listeners.delete(cb) }
      },
      () => snap,
    )
    return select(current)
  }) as never
  return { useSession, set: (next: AcpSessionSnapshot): void => {
    snap = next
    for (const listener of [...listeners]) listener()
  } }
}

/** A store that answers the surfaces this file mounts, over the given options. */
function makeStore(options: {
  autoDefault?: AcpAutoDefaultAnswer
  choice?: Record<string, unknown>
  defaultAgent?: string
  advisor?: AcpAdvisorSessionState
  advisorSettings?: AcpAdvisorSettings
  detectedAgents?: DetectedAgentInfo[]
  calls?: Array<{ endpoint: string; payload?: unknown }>
}) {
  return new AcpStore(async (_channel: unknown, endpoint: string, payload?: unknown) => {
    options.calls?.push({ endpoint, payload })
    if (endpoint === 'agents/list') return { ok: true, value: { agents: [AGY] } }
    if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
    if (endpoint === 'default/agent') {
      return { ok: true, value: options.defaultAgent === undefined ? {} : { agentId: options.defaultAgent } }
    }
    if (endpoint === 'default/agent-auto') {
      return { ok: true, value: options.autoDefault === undefined ? {} : { auto: options.autoDefault } }
    }
    if (endpoint === 'agents/detect') return { ok: true, value: { agents: options.detectedAgents ?? [] } }
    if (endpoint === 'agent/catalog') return { ok: true, value: CATALOG }
    if (endpoint === 'session/chat-list') {
      return { ok: true, value: { sessions: [], acpMode: true, ...(options.choice === undefined ? {} : { choice: options.choice }) } }
    }
    if (endpoint === 'ui/advisor') {
      return { ok: true, value: { advisor: options.advisorSettings ?? DEFAULT_ADVISOR_SETTINGS } }
    }
    if (endpoint === 'session/advisor') {
      return { ok: true, value: { advisor: options.advisor ?? { eligible: false, visible: false, enabled: false, configured: false } } }
    }
    if (endpoint === 'session/advisor-set') {
      const enabled = (payload as { enabled: boolean }).enabled
      return { ok: true, value: { advisor: { ...(options.advisor ?? { eligible: true, visible: false, configured: true, ntr: true as const }), enabled, recorded: true } } }
    }
    throw new Error(`unmocked ${endpoint}`)
  }, zh => zh)
}

async function seed(store: AcpStore): Promise<void> {
  await store.resync()
  store.noteAcpMode('s1', true)
  await store.loadChatSessions('s1')
  // The seat reads its catalog through an effect; load it up front so the
  // first render already carries the model / level surface (the mounts under
  // test must not depend on an async read landing before an assertion).
  await store.loadAgentCatalog('agy')
}

/** The trigger's effort caption — the text the screenshot showed as "… Extra". */
function triggerCaption(container: HTMLElement): string | undefined {
  return container.querySelector('.ntr-nselect-caption')?.textContent ?? undefined
}

/** The open card's root cells, as `label -> value`. */
function rootCells(): Record<string, string> {
  const cells: Record<string, string> = {}
  for (const cell of document.querySelectorAll('.ntr-nselect-cell')) {
    const label = cell.querySelector('.ntr-nselect-cell-label')?.textContent
    const value = cell.querySelector('.ntr-nselect-cell-value')?.textContent
    if (label !== undefined && label !== null && value !== undefined && value !== null) cells[label] = value
  }
  return cells
}

/** Drill into one root cell (the value the user reads at the top of the card). */
function drill(label: string): void {
  const cell = Array.from(document.querySelectorAll('.ntr-nselect-cell'))
    .find(row => row.querySelector('.ntr-nselect-cell-label')?.textContent === label)
  if (cell === undefined) throw new Error(`no root cell labelled ${label}`)
  act(() => {
    fireEvent.click(cell as HTMLElement)
  })
}

/** The checked row of the drilled pane, by its visible label. */
function checkedRow(): string | undefined {
  const row = document.querySelector('[role="menuitemradio"][aria-checked="true"]')
  return row?.querySelector('.ntr-nselect-option-label')?.textContent ?? undefined
}

describe('the composer trigger and its card describe one state', () => {
  it('names the remembered thought level in both, before the first pick', async () => {
    const store = makeStore({ autoDefault: AUTO })
    await seed(store)
    // Nothing picked yet: the derived route is what the host will actually run
    // (`AutoDefaultService.overlayDisplayed` seeds exactly these into the turn).
    expect(store.getSnapshot().chatChoice['s1']).toBeUndefined()

    const session = makeSessionHook({ running: false, pendingSubmissions: [], blank: true })
    const { container } = render(
      <>
        <AcpSessionControls acp={store} sessionId="s1" useSession={session.useSession} />
        <AcpSessionMenu acp={store} sessionId="s1" useSession={session.useSession} />
      </>,
    )

    // The base names the remembered level, not the catalog's own default.
    expect(triggerCaption(container)).toBe('Extra')

    const anchor = container.querySelector('[data-ntr-selector="model"]') as HTMLElement
    act(() => {
      openAcpMenu('s1', 'root', anchor)
    })
    // The card opened by that base must agree with it — this is the defect.
    expect(rootCells()['推理等级']).toBe('Extra')
    // ...and so must the row it checks once drilled in: the reported card also
    // marked the wrong level.
    drill('推理等级')
    expect(checkedRow()).toBe('Extra')
  })

  it('keeps the catalog default when no route is remembered', async () => {
    // The same surface with nothing remembered: the catalog speaks, and both
    // mounts say the same thing. Guards the fix from collapsing every state
    // onto "remembered or nothing".
    const store = makeStore({ autoDefault: { agentId: 'agy', source: 'first-available' } })
    await seed(store)
    const session = makeSessionHook({ running: false, pendingSubmissions: [], blank: true })
    const { container } = render(
      <>
        <AcpSessionControls acp={store} sessionId="s1" useSession={session.useSession} />
        <AcpSessionMenu acp={store} sessionId="s1" useSession={session.useSession} />
      </>,
    )
    expect(triggerCaption(container)).toBe('High')
    const anchor = container.querySelector('[data-ntr-selector="model"]') as HTMLElement
    act(() => {
      openAcpMenu('s1', 'root', anchor)
    })
    expect(rootCells()['推理等级']).toBe('High')
  })

  it('lets a recorded pick outrank the derived route in both', async () => {
    const store = makeStore({
      autoDefault: AUTO,
      choice: { agentId: 'agy', modelId: 'agy@gemini-4-hydrogen', effort: 'low' },
    })
    await seed(store)
    const session = makeSessionHook({ running: false, pendingSubmissions: [], blank: true })
    const { container } = render(
      <>
        <AcpSessionControls acp={store} sessionId="s1" useSession={session.useSession} />
        <AcpSessionMenu acp={store} sessionId="s1" useSession={session.useSession} />
      </>,
    )
    expect(triggerCaption(container)).toBe('Low')
    const anchor = container.querySelector('[data-ntr-selector="model"]') as HTMLElement
    act(() => {
      openAcpMenu('s1', 'root', anchor)
    })
    expect(rootCells()['推理等级']).toBe('Low')
  })

  it('keeps the remembered level when that same agent is the explicit default', async () => {
    // An explicit default names which agent new conversations use; it says
    // nothing about the model or level within it, and the host seeds the
    // remembered ones regardless. Suppressing them here showed the catalog's
    // `High` while the turn ran `Extra` — the same run/display split, reached
    // through the settings page instead of through a missing pick.
    const store = makeStore({ autoDefault: AUTO, defaultAgent: 'agy' })
    await seed(store)
    const session = makeSessionHook({ running: false, pendingSubmissions: [], blank: true })
    const { container } = render(
      <>
        <AcpSessionControls acp={store} sessionId="s1" useSession={session.useSession} />
        <AcpSessionMenu acp={store} sessionId="s1" useSession={session.useSession} />
      </>,
    )
    expect(triggerCaption(container)).toBe('Extra')
    const anchor = container.querySelector('[data-ntr-selector="model"]') as HTMLElement
    act(() => {
      openAcpMenu('s1', 'root', anchor)
    })
    expect(rootCells()['推理等级']).toBe('Extra')
    drill('推理等级')
    expect(checkedRow()).toBe('Extra')
  })
})

describe('the conversation agent list meets an uninstalled program', () => {
  it('greys the configured agent, says why, and points at NTR settings on hover', async () => {
    const store = makeStore({
      autoDefault: AUTO,
      detectedAgents: [{
        id: 'agy', name: 'Antigravity CLI', detected: false, defaultCommand: 'agy', defaultArgs: [],
        currentConfig: { id: 'agy', title: 'Antigravity CLI', command: 'agy', args: [] },
      }],
    })
    await seed(store)
    const session = makeSessionHook({ running: false, pendingSubmissions: [], blank: true })
    const { container } = render(
      <>
        <AcpSessionControls acp={store} sessionId="s1" useSession={session.useSession} />
        <AcpSessionMenu acp={store} sessionId="s1" useSession={session.useSession} />
      </>,
    )
    const anchor = container.querySelector('[data-ntr-selector="model"]') as HTMLElement
    act(() => { openAcpMenu('s1', 'root', anchor) })
    drill('智能体')
    const row = document.querySelector('[role="menuitemradio"]') as HTMLButtonElement
    expect(row.textContent).toContain('Antigravity CLI')
    expect(row.textContent).toContain('未找到程序')
    expect(row.getAttribute('aria-disabled')).toBe('true')
    expect(row.hasAttribute('disabled')).toBe(false)
    expect(row.getAttribute('title')).toContain('NTR 设置')
  })
})

describe('the NTR selector dock owns the advisor switch', () => {
  it('shows the advisor cell, drills to On/Off and writes the session switch', async () => {
    const calls: Array<{ endpoint: string; payload?: unknown }> = []
    const advisorSettings: AcpAdvisorSettings = {
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      model: { provider: 'p', model: 'm' },
      nativeDefaultEnabled: true,
      showNativeControl: false,
    }
    const store = makeStore({
      autoDefault: AUTO,
      advisor: { eligible: true, visible: false, enabled: true, configured: true, ntr: true },
      advisorSettings,
      calls,
    })
    await seed(store)
    await store.advisor.loadSession('s1')
    const session = makeSessionHook({ running: false, pendingSubmissions: [], blank: true })
    const { container } = render(
      <>
        <AcpSessionControls acp={store} sessionId="s1" useSession={session.useSession} />
        <AcpSessionMenu acp={store} sessionId="s1" useSession={session.useSession} />
      </>,
    )
    const anchor = container.querySelector('[data-ntr-selector="model"]') as HTMLElement
    act(() => { openAcpMenu('s1', 'root', anchor) })
    expect(rootCells()['顾问']).toBe('开')
    drill('顾问')
    expect(checkedRow()).toBe('开')
    const offRow = Array.from(document.querySelectorAll('[role="menuitemradio"]'))
      .find(row => row.textContent?.includes('关')) as HTMLElement
    act(() => { fireEvent.click(offRow) })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(calls).toContainEqual({ endpoint: 'session/advisor-set', payload: { dshSessionId: 's1', enabled: false } })
    // The native composer control stays absent on NTR conversations (D14).
    expect(document.querySelector('[data-advisor]')).toBeNull()
  })

  it('leads an unconfigured advisor to the advisor settings tab', async () => {
    const store = makeStore({
      autoDefault: AUTO,
      advisor: { eligible: true, visible: false, enabled: false, configured: false, ntr: true },
      advisorSettings: { ...DEFAULT_ADVISOR_SETTINGS },
    })
    await seed(store)
    await store.advisor.loadSession('s1')
    const session = makeSessionHook({ running: false, pendingSubmissions: [], blank: true })
    const { container } = render(
      <>
        <AcpSessionControls acp={store} sessionId="s1" useSession={session.useSession} />
        <AcpSessionMenu acp={store} sessionId="s1" useSession={session.useSession} />
      </>,
    )
    const anchor = container.querySelector('[data-ntr-selector="model"]') as HTMLElement
    act(() => { openAcpMenu('s1', 'root', anchor) })
    expect(rootCells()['顾问']).toBe('未配置')
    drill('顾问')
    const configure = Array.from(document.querySelectorAll('[role="menuitemradio"]'))
      .find(row => row.textContent?.includes('配置顾问')) as HTMLElement
    act(() => { fireEvent.click(configure) })
    expect(acpSettingsDialogIsOpen()).toBe(true)
    expect(acpSettingsDialogPage()).toBe('advisor')
  })

  it('reads 未启用 while the master switch is off and routes to advisor settings', async () => {
    const store = makeStore({
      autoDefault: AUTO,
      advisor: { eligible: true, visible: false, enabled: true, configured: true, ntr: true, masterEnabled: false },
      advisorSettings: {
        ...DEFAULT_ADVISOR_SETTINGS,
        enabled: false,
        model: { provider: 'p', model: 'm' },
        nativeDefaultEnabled: true,
        showNativeControl: false,
      },
    })
    await seed(store)
    await store.advisor.loadSession('s1')
    const session = makeSessionHook({ running: false, pendingSubmissions: [], blank: true })
    const { container } = render(
      <>
        <AcpSessionControls acp={store} sessionId="s1" useSession={session.useSession} />
        <AcpSessionMenu acp={store} sessionId="s1" useSession={session.useSession} />
      </>,
    )
    const anchor = container.querySelector('[data-ntr-selector="model"]') as HTMLElement
    act(() => { openAcpMenu('s1', 'root', anchor) })
    expect(rootCells()['顾问']).toBe('未启用')
    drill('顾问')
    const settingsRow = Array.from(document.querySelectorAll('[role="menuitemradio"]'))
      .find(row => row.textContent?.includes('前往设置启用顾问')) as HTMLElement
    expect(settingsRow).toBeDefined()
    act(() => { fireEvent.click(settingsRow) })
    expect(acpSettingsDialogIsOpen()).toBe(true)
    expect(acpSettingsDialogPage()).toBe('advisor')
  })
})
