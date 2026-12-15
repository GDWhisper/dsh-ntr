/**
 * The composer selector's popup (`conversation.input.overlay`).
 *
 * Kept next to — not inside — `session-controls.tsx`: the trigger belongs to
 * the model seat, the popup to the overlay seat, and separating them keeps the
 * trigger module inside its file-size ratchet. This module owns the two-level
 * pane state (root -> one drilled axis) and hands NTR's existing menu model
 * (`menuFor`) to the native shell (`AcpMenu`). The display decisions and the
 * write path are imported unchanged from `session-controls.tsx`; nothing about
 * which axis exists or what a pick does lives here.
 */
import { useEffect, useState } from 'react'
import type { AcpMenuKind, AcpMenuTarget } from './acp-ui.tsx'
import {
  AcpMenu, closeAcpMenu, ensureAcpStyle, openAcpSettingsDialog, setAcpMenuError, useAcpMenu, useUi,
} from './acp-ui.tsx'
import type { AcpClusterProps } from './session-controls.tsx'
import {
  OPEN_SETTINGS_ITEM, REFRESH_CATALOG_ITEM, advancedOptions, advisorSelectorView, boundSession,
  describeRoute, lockedAgentOf, menuFor, missingProgramAgents, routeAgentId, selectorView,
} from './session-controls.tsx'
import { displayedChoice, effectiveDefault } from './route-reasoning.ts'
import { FETCH_THOUGHT_ITEM } from './thought-card.ts'

/**
 * The selector's popup, living in the composer's overlay seat.
 *
 * It owns the two-level pane state (root -> one drilled axis) and renders
 * NTR's existing menu model through the native shell. It renders nothing
 * unless this session's trigger opened it, so a stale menu can never leak
 * across a session switch; the ACP-mode gate is repeated for the same reason
 * the earlier chip picker had it (the overlay slot is registered for every
 * conversation).
 */
export function AcpSessionMenu(props: AcpClusterProps) {
  ensureAcpStyle()
  const { acp, sessionId } = props
  const ui = useUi(acp)
  const menu = useAcpMenu()
  const [pane, setPane] = useState<AcpMenuTarget>('root')
  const [busy, setBusy] = useState(false)
  const bound = boundSession(ui, sessionId)
  const agents = ui.agents
  const missingPrograms = missingProgramAgents(agents, ui.detectedAgents)
  // Same lock rule as the selector: a locked conversation belongs to its agent
  // even when the host's bound-agent mirror or the plugin default says
  // otherwise — the menu must list ITS extras, not a stranger's.
  const lockedTo = lockedAgentOf(ui.chatLockedAgent[sessionId], bound, ui.chatPendingLock?.[sessionId])
  const agentId = lockedTo ?? routeAgentId(ui.chatBoundAgent[sessionId], bound, agents, effectiveDefault(ui))
  // The SAME displayed pick the trigger read (`session-controls.tsx`): one
  // reader for both mounts, and the SAME `agentId` it resolved. `describeRoute`
  // and the advanced base below must agree with the control that opened this
  // card, or the two name different levels (`displayedChoice`).
  const choice = displayedChoice(ui, sessionId, agentId)
  const catalog = agentId === undefined ? undefined : ui.seatCatalogs[agentId]
  const served = agentId !== undefined
  useEffect(() => {
    if (menu !== null && served && agentId !== undefined) void acp.loadAgentCatalog(agentId)
  }, [acp, menu, served, agentId])
  const acpMode = ui.acpMode[sessionId]
  useEffect(() => {
    if (menu !== null && acpMode === true) void acp.advisor?.loadSession?.(sessionId)
  }, [acp, menu, sessionId, acpMode])
  // Closing (or switching sessions) returns the next opening to the root; a
  // drilled pane is a property of one open popup, not of the menu store.
  useEffect(() => {
    if (menu === null || menu.sessionId !== sessionId) setPane('root')
  }, [menu, sessionId])

  if (menu === null || menu.sessionId !== sessionId) return null
  // A stale picker must not outlive the conversation's ACP mode (the gate
  // releases the view/tab, but the overlay is unconditionally registered).
  if (ui.acpMode[sessionId] !== true) return null
  const route = describeRoute(
    agents,
    bound,
    lockedTo === undefined ? effectiveDefault(ui) : undefined,
    catalog,
    lockedTo ?? ui.chatBoundAgent[sessionId],
    // `choice` is `displayedChoice(ui, sessionId)` — the trigger's own reader,
    // and the advanced base's input below. The popup used to pass the
    // conversation's record alone, so a card opened before the first pick named
    // the catalog's default level while the trigger that opened it named the
    // remembered one.
    choice,
  )
  const agentListed = agentId !== undefined && agents.some(agent => agent.id === agentId)
  const extras = advancedOptions(catalog, choice)
  const advisor = advisorSelectorView(ui.advisorSessions?.[sessionId], ui.advisor)
  const selector = selectorView({
    acp,
    route,
    agents,
    agentListed,
    ...lockedTo === undefined ? {} : { lockedTo },
    rosterLoaded: ui.agentsLoaded,
    extras,
    advisor,
  })
  // A root that lost every cell (roster removed mid-open) has nothing to
  // show; closing is the only honest state.
  if (selector.cells.length === 0) return null

  // A menu-model bug must never retire the whole picker: a render throw inside
  // this slot entry makes the error boundary ABDICATE it for the rest of the
  // session. Show the failure inside the menu instead of dying.
  const paneModel = (kind: AcpMenuKind): ReturnType<typeof menuFor> | undefined => {
    try {
      const probeKind = kind === 'model' || kind === 'thought'
      const probing = probeKind && agentId !== undefined && ui.probingModels[agentId] === true
      // The thought card only owns a probe error while it IS the unknown card.
      const ownError = kind === 'thought' && route.thoughtUnknown === undefined ? undefined : (agentId === undefined ? undefined : ui.probeErrors[agentId])
      const menuError = menu.error ?? ownError
      return menuFor(kind, {
        acp,
        agents,
        missingPrograms,
        route,
        ...catalog === undefined ? {} : { catalog },
        ...choice === undefined ? {} : { choice },
        ...probing ? { probing: true } : {},
        ...menuError === undefined ? {} : { error: menuError },
        ...advisor.show ? { advisor: { enabled: advisor.enabled, configured: advisor.configured, masterEnabled: advisor.masterEnabled } } : {},
      })
    } catch (error) {
      return {
        title: acp.label('NTR', 'NTR'),
        sections: [],
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  const pick = async (sectionId: string, itemId: string): Promise<void> => {
    // Everything here writes into the PLUGIN's own binding for this chat
    // session — never a DSH model route (see the module header).
    try {
      if (sectionId === 'model' && itemId === REFRESH_CATALOG_ITEM) {
        // The one explicit refresh gesture: an `agent/probe-models` request.
        // Opening the menu never probes; this row does. Keep the picker open so
        // the fresh list (or the probe error) lands where the user asked.
        if (agentId !== undefined) await acp.probeModels(agentId)
        return
      }
      if (sectionId === 'thought' && itemId === FETCH_THOUGHT_ITEM) {
        // The unknown card's gesture: the same probe RPC, one model. Keep the
        // menu open so the fetched levels (or the failure) land where the user
        // asked; a success re-renders this pane with the real level rows.
        if (agentId !== undefined && route.thoughtUnknown !== undefined) await acp.probeModels(agentId, route.thoughtUnknown)
        return
      }
      if (sectionId === 'agent' && itemId === OPEN_SETTINGS_ITEM) {
        // The empty roster's way out (see `agentSection`): there is no agent to
        // bind, so this row opens the NTR settings surface instead. Close the
        // picker first — the dialog is a frame overlay and the menu must not
        // linger behind it.
        closeAcpMenu()
        openAcpSettingsDialog()
        return
      }
      if (sectionId === 'advisor') {
        if (itemId === OPEN_SETTINGS_ITEM) {
          closeAcpMenu()
          openAcpSettingsDialog('advisor')
          return
        }
        if (itemId === 'on' || itemId === 'off') await acp.advisor.setSession(sessionId, itemId === 'on')
      } else if (sectionId === 'agent') {
        await acp.bindChatAgent(sessionId, itemId)
      } else if (sectionId === 'model') {
        await acp.setChatSessionModel(sessionId, itemId, agentId)
      } else if (sectionId === 'thought') {
        await acp.setChatSessionEffort(sessionId, itemId === 'provider-default' ? undefined : itemId, agentId)
      } else if (sectionId.startsWith('config:')) {
        // One section per extra option; the id after the prefix names the
        // agent's own `configId` (see advancedSections).
        await acp.setChatSessionConfig(sessionId, sectionId.slice('config:'.length), itemId, agentId)
      } else {
        return
      }
      await acp.loadChatSessions(sessionId)
      closeAcpMenu()
    } catch (error) {
      setAcpMenuError(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <AcpMenu
      root={{ title: acp.label('模型与智能体', 'Model and agent'), cells: selector.cells }}
      {...pane === 'root' ? {} : { paneKind: pane, model: paneModel(pane) }}
      anchor={menu.trigger}
      searchable={pane === 'model' || pane === 'agent'}
      onDrill={kind => { setPane(kind) }}
      onBack={() => { setPane('root') }}
      onPick={(itemId, sectionId) => {
        if (busy) return
        setAcpMenuError(undefined)
        setBusy(true)
        void pick(sectionId, itemId).finally(() => { setBusy(false) })
      }}
      onClose={() => {
        setPane('root')
        closeAcpMenu()
      }}
    />
  )
}
