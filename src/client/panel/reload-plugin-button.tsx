/**
 * The settings footer's "reload plugin" gesture: the host half deselects and
 * reselects its own bundle, which under HMR unloads and re-imports dsh-ntr
 * without restarting DSH (see `src/bundle-reload.ts` for why a toggle is the
 * only surface a plugin has). Two-step on purpose: every ACP agent process is
 * torn down with the old instance, and the replacement discards whatever the
 * page had not saved, so the click opens a popconfirm first — a popover
 * anchored above the trigger, not an inline swap of the footer row, so the
 * warning and its red confirm button belong to the button that opened them.
 */

import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { PluginBundleReloadState, PluginBundleReloadStatus } from '../../protocol.ts'
import { acpSettingsDialogFromHost, acpSettingsDialogIsOpen, acpSettingsDialogPage } from '../acp-ui.tsx'
import type { AcpStore } from '../store.ts'

/**
 * The answers the footer has something to say about: a confirmed reload
 * (`applied`) is not one — the page itself reloads and shows the result, so
 * no status line is drawn for it.
 */
export type ReloadOutcome = PluginBundleReloadState & { status: Exclude<PluginBundleReloadStatus, 'applied'> }

/** Narrow a host answer to the ones the footer prints a line for. */
function isReloadOutcome(state: PluginBundleReloadState): state is ReloadOutcome {
  return state.status !== 'applied'
}

/**
 * One line of copy per host answer. The bundle being left disabled outranks
 * every other fact: a `busy` or `restart-required` answer carries it too when
 * the host could not put the selection back, and a user who restarts DSH on
 * the generic advice would find NTR gone.
 */
export function reloadOutcomeText(state: ReloadOutcome, acp: AcpStore): string {
  if (state.disabled === true) {
    return acp.label('插件已停用：请到宿主「插件」面板重新启用 dsh-ntr。', 'The plugin is now disabled: re-enable dsh-ntr in the host Plugins panel.')
  }
  switch (state.status) {
    case 'busy':
      return acp.label('有对话正在运行，结束后再重载。', 'A conversation is running. Reload after it finishes.')
    case 'restart-required':
      return state.restartReason === 'no-hmr'
        ? acp.label('当前环境未启用热重载，重载不会生效；请重启 DSH。', 'Hot reload is off in this profile; restart DSH instead.')
        : acp.label('宿主要求重启后才能生效，请重启 DSH。', 'The host needs a restart before this applies; restart DSH.')
    case 'unsupported':
      return acp.label('当前宿主不支持重载插件。', 'This host cannot reload the plugin.')
    case 'failed':
      return acp.label('重载失败。', 'Reload failed.')
  }
}

export function ReloadPluginButton({ acp }: { acp: AcpStore }): ReactElement {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<ReloadOutcome | undefined>()
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)

  // The popconfirm takes focus on open and hands it back on every way out —
  // after the re-render, hence the flag rather than a direct call.
  const returnFocus = useRef(false)
  useEffect(() => {
    if (confirming) { confirmRef.current?.focus(); return }
    if (returnFocus.current && !busy) {
      returnFocus.current = false
      triggerRef.current?.focus()
    }
  }, [confirming, busy])

  // Outside click or Escape closes like every other popover in the panel; the
  // trigger's own click is inside the wrapper and must not double-toggle.
  // Escape is consumed in the capture phase (the same contract as the panel's
  // menus): the host settings dialog listens on `document` in the bubble phase
  // and would close itself behind this popconfirm.
  useEffect(() => {
    if (!confirming) return
    const onPointer = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return
      if (wrapRef.current?.contains(event.target) === true) return
      setConfirming(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      returnFocus.current = true
      setConfirming(false)
    }
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [confirming])

  const confirm = (): void => {
    returnFocus.current = true
    setConfirming(false)
    setBusy(true)
    setOutcome(undefined)
    // Inside the conversation's settings dialog, the replacement must reopen
    // it: the dialog's open state is module-level and does not survive the
    // page reload.
    const resume = acpSettingsDialogIsOpen()
      ? { page: acpSettingsDialogPage(), fromHost: acpSettingsDialogFromHost() }
      : undefined
    // `undefined` is the service's own re-entry refusal: nothing to say.
    void acp.updateService.reloadPlugin(resume === undefined ? {} : { resume }).then(state => {
      setBusy(false)
      // A confirmed reload reloads the page: nothing to print in the footer.
      if (state !== undefined && isReloadOutcome(state)) setOutcome(state)
    })
  }

  const cancel = (): void => {
    returnFocus.current = true
    setConfirming(false)
  }

  // A plain failure shows its diagnostic inline; the disabled line stays one
  // sentence and keeps the diagnostic on the status' tooltip — whatever the
  // status, since the host's reason (a re-enable that failed, or a selection
  // it only saved) is the only account of what happened.
  const diagnostic = outcome?.message
  return (
    <div className="dwa-row-actions">
      <div className="dwa-popconfirm-wrap" ref={wrapRef}>
        <button
          ref={triggerRef}
          type="button"
          className="dwa-btn dwa-btn-quiet"
          disabled={busy}
          aria-busy={busy || undefined}
          aria-haspopup="dialog"
          aria-expanded={confirming}
          title={acp.label('在不重启 DSH 的情况下重载 dsh-ntr', 'Reload dsh-ntr without restarting DSH')}
          onClick={() => { if (confirming) cancel(); else setConfirming(true) }}
        >
          {busy ? acp.label('重载中…', 'Reloading…') : acp.label('重载插件', 'Reload plugin')}
        </button>
        {confirming && (
          <div className="dwa-popconfirm" role="dialog" aria-label={acp.label('确认重载插件', 'Confirm plugin reload')}>
            <p className="dwa-popconfirm-text">
              {acp.label(
                '将重新加载页面并断开所有 NTR 智能体进程，本页未保存的修改会丢失，空闲对话下次发消息时自动恢复。',
                'The page reloads and every NTR agent process is disconnected; unsaved edits on this page are lost, and idle conversations resume on their next message.',
              )}
            </p>
            <div className="dwa-popconfirm-actions">
              <button type="button" className="dwa-btn" onClick={cancel}>{acp.label('取消', 'Cancel')}</button>
              <button
                ref={confirmRef}
                type="button"
                className="dwa-btn dwa-btn-danger-solid"
                title={acp.label('重载后若本页没有回来，请到宿主「插件」面板重新启用 dsh-ntr。', 'If this page does not come back after the reload, re-enable dsh-ntr in the host Plugins panel.')}
                onClick={confirm}
              >
                {acp.label('确认重载', 'Reload now')}
              </button>
            </div>
          </div>
        )}
      </div>
      {outcome !== undefined && (
        <span
          className="dwa-hint"
          role="status"
          title={outcome.disabled === true && diagnostic !== undefined ? diagnostic : undefined}
        >
          {reloadOutcomeText(outcome, acp)}
          {outcome.status === 'failed' && outcome.disabled !== true && diagnostic !== undefined && <>{' '}{diagnostic}</>}
        </span>
      )}
    </div>
  )
}
