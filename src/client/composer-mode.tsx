/**
 * The agent's own mode switch, rendered in the host composer's permission seat
 * (`conversation.input.permission`) with the native permission selector's
 * look.
 *
 * WHY THIS SEAT: the host's Access mode (仅可查看 / 工作区内修改 / 完全权限)
 * describes DSH's write policy and says nothing about an external agent
 * process; an ACP conversation has its own `session/set_mode` vocabulary
 * (`plan`, `acceptEdits`, …). The two controls therefore never share a screen
 * (audit finding F27): the ACP-mode gate occupies the Access seat, and this is
 * what stands there instead. Its position and visual chrome are the native
 * permission selector's — 28px trigger, 13/20/500 label, caption chevron — while
 * the OPTIONS, the precedence of "which mode is in force" and the write path
 * stay exactly the plugin's own (see `modeInForce` / `agentModeVisible`).
 *
 * The host supplies the data by chat session id (`session/chat-list`), so the
 * control renders nothing until an ACP agent has actually run in this
 * conversation, and nothing at all for an agent that declares no modes.
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ComponentType, ReactNode } from 'react'
import {
  PermissionIconAutoReviewRegular, PermissionIconFullAccessRegular,
  PermissionIconReadOnlyRegular, PermissionIconWorkspaceWriteRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { AcpSessionHook } from './acp-ui.tsx'
import { AcpMenu } from './acp-menu.tsx'
import { configChoiceText, programKeyForAgent } from './agent-label-text.ts'
import { effectiveDefault } from './route-reasoning.ts'
import { NativeSelectTrigger } from './native-select.tsx'
import type { AcpStore } from './store.ts'

/**
 * The props this occupant actually receives: our injected face (which carries
 * the chat session id, like every other entry in this plugin) plus the
 * framework's session standard kit, of which only `useSession` is read.
 *
 * `conversation.input.permission` declares an owner share (`locked`) but no
 * data face of its own; the ACP-mode gate's claim installs this component with
 * the same `chatFace(sessionId)` inject the model seat uses. The session id
 * deliberately rides the injected face rather than the standard kit: the kit's
 * top-level `sessionId` is a newer renderer addition, while the positional
 * inject argument (`binding.key`) is the contract every version in play
 * honors. `locked` stays unread on purpose — the host's composer lock is about
 * the DSH access mode's write gate, not about the agent's own mode switch,
 * whose writability is the plugin's `switching` flag.
 */
export interface ComposerModeProps {
  /** Injected face: the chat session id this control belongs to. */
  sessionId: string
  /** Framework-bound conversation snapshot hook (`SessionStandardProps.useSession`). */
  useSession: AcpSessionHook
  acp: AcpStore
}

function useUi(acp: AcpStore) {
  return useSyncExternalStore(cb => acp.subscribe(cb), () => acp.getSnapshot())
}

type PermissionGlyph = ComponentType<{ className?: string; size?: number }> | undefined

/**
 * Pick the native permission glyph that matches an agent mode.
 *
 * The host's permission selector maps its own preset values to four glyphs;
 * ACP modes are arbitrary agent-defined ids/names, so this maps the common
 * vocabulary onto the same design set. Unknown modes keep the workspace-write
 * glyph rather than inventing a fifth meaning; the label remains visible at
 * desktop width and in the menu rows, so the glyph is never the only clue
 * about which mode is selected (the narrow trigger says it in its title and
 * accessible name instead).
 */
export type ModeGlyphName = 'read-only' | 'workspace-write' | 'full-access' | 'auto-review'

/** The semantic glyph a mode's vocabulary maps onto; exported for its spec. */
export function modeGlyphName(modeId: string | undefined, modeName: string | undefined): ModeGlyphName {
  const text = `${modeId ?? ''} ${modeName ?? ''}`.toLowerCase()
  if (/(full|bypass|danger|yolo|unrestricted)/.test(text)) return 'full-access'
  if (/(auto.?review|review)/.test(text)) return 'auto-review'
  if (/(read.?only|readonly|plan|ask|dry.?run)/.test(text)) return 'read-only'
  return 'workspace-write'
}

const MODE_GLYPHS: Record<ModeGlyphName, PermissionGlyph> = {
  'read-only': PermissionIconReadOnlyRegular,
  'workspace-write': PermissionIconWorkspaceWriteRegular,
  'full-access': PermissionIconFullAccessRegular,
  'auto-review': PermissionIconAutoReviewRegular,
}

function modeGlyph(modeId: string | undefined, modeName: string | undefined): PermissionGlyph {
  return MODE_GLYPHS[modeGlyphName(modeId, modeName)]
}

/** Render a permission glyph when this host ships the design set. */
function ModeIcon(props: { modeId: string | undefined; modeName: string | undefined }): ReactNode {
  const Icon = modeGlyph(props.modeId, props.modeName)
  return Icon === undefined ? null : <Icon />
}

/**
 * The mode select's tooltip (audit finding F27). It must not call the host's
 * Access mode "complementary": the ACP-mode gate that puts this select on screen
 * also hides that control (`createPermissionSeatClaim` renders nothing in the
 * permission seat), so in the conversation where this appears the Access mode is
 * gone and this select is the mode switch the user actually has.
 */
export function agentModeTitle(agentId: string | undefined, acp: AcpStore): string {
  return acp.label(
    `智能体权限（${agentId ?? 'agent'}）：由 agent 自己定义。NTR 会话里 DSH 的 Access mode 不显示，权限就在此切换。`,
    `agent permissions (${agentId ?? 'agent'}): defined by the agent. In an NTR conversation the DSH access mode is not shown, so this is where permissions are switched.`,
  )
}

/**
 * Whether this conversation is one the agent-mode control may serve.
 *
 * An EXPLICIT non-ACP verdict outranks a lingering session row: switching a
 * conversation off the NTR preset does not close its ACP session, so "a row
 * exists" alone would keep this control on an ordinary conversation — the same
 * precedence the agent tag, the context ring and the released banner already
 * apply. Only while the host has not answered (`undefined`) does a bound
 * session count as proof, which is what keeps the control available before the
 * host's first `session/chat-list` answer lands.
 */
export function agentModeVisible(
  acpMode: boolean | undefined,
  hasBoundSession: boolean,
): boolean {
  if (acpMode === false) return false
  return acpMode === true || hasBoundSession
}

/**
 * The mode the select shows as in force.
 *
 * A LIVE session is the authority (it is what the agent runs right now). A
 * RELEASED row only describes the mode the agent was parked ON, so a newer
 * pick — which `applyChatChoice` will apply on the next resume — outranks it
 * (and the parked row still beats the catalog default). Same precedence as
 * the model and thought level in `describeRoute`: a pre-switch on a parked
 * session must be visible or the control reads as dead.
 */
export function modeInForce(
  target: { released?: boolean; modes?: { currentModeId?: string } } | undefined,
  persisted: string | undefined,
  fallback?: string,
  configuredDefault?: string,
): string {
  const live = target !== undefined && target.released !== true ? target.modes?.currentModeId : undefined
  // A configured default is newer intent than the mode a parked row was
  // captured on: the next resume will apply it (`applyAgentDefaultMode`), so
  // showing the parked value would promise something else for the next turn.
  return live ?? persisted ?? configuredDefault ?? target?.modes?.currentModeId ?? fallback ?? ''
}

export function AcpComposerMode({ acp, sessionId, useSession }: ComposerModeProps) {
  const ui = useUi(acp)
  const dshSessionId = String(sessionId)
  // A fresh chat session has no binding until its first turn creates one, so
  // re-read whenever the running flag settles.
  const running = useSession(snapshot => snapshot.running)
  const [switching, setSwitching] = useState(false)
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<HTMLElement>()

  useEffect(() => {
    void acp.loadChatSessions(dshSessionId)
  }, [acp, dshSessionId, running])

  const bound = ui.chatSessionsFor === dshSessionId ? ui.chatSessions : []
  // Prefer the live binding; a released one still describes the conversation.
  const target = bound.find(session => !session.released) ?? bound[0]
  // ISOLATION — this entry is not unconditionally registered any more (the ACP
  // gate now installs it in the host's permission seat), but the guard stays:
  // a lingering live session row survives a preset switch, and an explicit
  // non-ACP verdict must still win.
  const isAcp = agentModeVisible(ui.acpMode[dshSessionId], target !== undefined)
  const agentId = target?.agentId
    // A locked conversation belongs to this agent even when no session is live
    // (after a restart / agent stop). It must outrank the binding read and the
    // plugin default: reading another agent's catalog here would put THAT
    // agent's modes on a locked conversation.
    ?? ui.chatLockedAgent[dshSessionId]
    ?? ui.chatBoundAgent[dshSessionId]
    ?? ui.chatChoice[dshSessionId]?.agentId
    ?? (isAcp ? effectiveDefault(ui) : undefined)
  const catalog = agentId === undefined ? undefined : ui.seatCatalogs[agentId]
  useEffect(() => {
    // Nothing to read for a conversation that is not served by an agent, and
    // nothing to read while a live session is already answering (its
    // `session/new` modes outrank the catalog).
    if (!isAcp || agentId === undefined || target !== undefined) return
    void acp.loadAgentCatalog(agentId)
  }, [acp, agentId, isAcp, target])

  const live = target?.modes?.availableModes ?? []
  // TWO sources, one list. A live session's `session/new` answer is the
  // authority on which modes exist and which is in force; the probed catalog
  // carries the same list for the window before one exists. A live session
  // always wins.
  const modes = live.length > 0
    ? live
    : (catalog?.mode?.choices ?? []).map(choice => ({ id: choice.id, name: choice.name, description: choice.description }))
  // A menu that outlives its list (a preset switch, a reload that dropped the
  // session) must close rather than render an empty popup.
  useEffect(() => {
    if (modes.length === 0 || !isAcp) setOpen(false)
  }, [isAcp, modes.length])
  // The whole control is ACP-only: a lingering live session row survives a
  // preset switch, so its `availableModes` are NOT a licence to render here.
  if (!isAcp) return null
  if (modes.length === 0) return null
  // The mode IN FORCE: a live session is the authority, before one exists (or
  // while one is parked) the claims available are the pick this conversation
  // recorded and the agent's own reported current mode (a pick outranks the
  // agent's default, exactly like the model and thought level do in
  // `describeRoute`; the parked row yields to the pick — see `modeInForce`).
  const persisted = ui.chatChoice[dshSessionId]?.agentId === agentId
    ? ui.chatChoice[dshSessionId]?.mode
    : undefined
  // The agent's configured NEW-chat default outranks the catalog's volatile
  // observation; a recorded pick and a live/parked session still win (see
  // `modeInForce`). It is shown only when the list actually offers it — a
  // stale value stays a settings-page warning, never a select value with no
  // matching option.
  const configuredDefault = agentId === undefined
    ? undefined
    : ui.detectedAgents.find(info => info.id === agentId)?.currentConfig?.defaultMode
  const shownDefault = configuredDefault !== undefined && modes.some(mode => mode.id === configuredDefault)
    ? configuredDefault
    : undefined
  const current = modeInForce(
    target,
    persisted,
    catalog?.mode?.currentValue ?? modes[0]?.id,
    shownDefault,
  )
  const currentMode = modes.find(mode => mode.id === current)
  const program = programKeyForAgent(ui.agents, agentId)
  const rawLabel = currentMode?.name ?? currentMode?.id ?? current
  const label = currentMode === undefined
    ? rawLabel
    : configChoiceText(acp, program, 'mode', {
      id: currentMode.id,
      name: currentMode.name ?? currentMode.id,
    }).name
  const title = agentModeTitle(agentId, acp)

  return (
    <>
      <NativeSelectTrigger
        kind="permission"
        selector="mode"
        label={label}
        icon={<ModeIcon modeId={currentMode?.id ?? current} modeName={rawLabel} />}
        ariaLabel={acp.label(`智能体权限：${label}`, `agent permissions: ${label}`)}
        title={title}
        open={open}
        disabled={switching}
        onClick={(trigger) => {
          setAnchor(trigger)
          setOpen(value => !value)
        }}
      />
      {open && (
        <AcpMenu
          model={{
            title: acp.label('智能体权限', 'agent permissions'),
            sections: [{
              id: 'mode',
              items: modes.map(mode => {
                const text = configChoiceText(acp, program, 'mode', {
                  id: mode.id,
                  name: mode.name ?? mode.id,
                  ...(mode.description == null || mode.description === '' ? {} : { description: mode.description }),
                })
                return {
                  id: mode.id,
                  label: text.name,
                  ...(text.description === undefined ? {} : { detail: text.description }),
                  icon: <ModeIcon modeId={mode.id} modeName={mode.name} />,
                  active: mode.id === current,
                }
              }),
            }],
          }}
          anchor={anchor}
          onPick={(modeId) => {
            setOpen(false)
            setSwitching(true)
            void acp.setChatSessionMode(dshSessionId, modeId, agentId).finally(() => { setSwitching(false) })
          }}
          onClose={() => { setOpen(false) }}
        />
      )}
    </>
  )
}
