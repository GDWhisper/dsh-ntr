import type { Context } from '@deepseek-ai/cordis'
import { useState } from 'react'
import { ensureAcpStyle, useUi } from './acp-ui.tsx'
import type { AcpStore } from './store.ts'

export function installPluginReloadGuard(ctx: Context, acp: AcpStore): void {
  acp.pluginReload.setPageGuard(() => {
    const sessions = ctx.get('sessions') as {
      list?: { getSnapshot(): { byId: Record<string, unknown> } }
      retainInfo?(id: string): { getSnapshot(): { retainedBy: Record<string, number> } }
    } | undefined
    const risks: string[] = []
    if (sessions?.list === undefined || sessions.retainInfo === undefined) risks.push('unknown')
    else if (Object.keys(sessions.list.getSnapshot().byId).some(id => (sessions.retainInfo!(id).getSnapshot().retainedBy.draft ?? 0) > 0)) risks.push('attachments')
    if (Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([type=checkbox]):not([type=radio]), textarea')).some(node => node.value.trim() !== '')) risks.push('editing')
    if (Array.from(document.querySelectorAll<HTMLElement>('[contenteditable=true]')).some(node => node.textContent?.trim())) risks.push('editing')
    if (document.querySelector('[role=dialog], [role=alertdialog]') !== null) risks.push('dialog')
    if (document.activeElement?.closest('.ntr-plugin-reload')) risks.push('focus')
    return [...new Set(risks)]
  })
}

export function PluginReloadPrompt({ acp }: { acp: AcpStore }) {
  ensureAcpStyle()
  const ui = useUi(acp)
  const state = ui.pluginReload
  const [confirm, setConfirm] = useState(false)
  if (state === undefined) return null
  const reloading = state.phase === 'reloading'
  const title = state.verified
    ? acp.label(`插件已更新${state.version ? ` v${state.version}` : ''}`, `Plugin updated${state.version ? ` v${state.version}` : ''}`)
    : acp.label('升级结果待确认', 'Update outcome unconfirmed')
  const body = reloading
    ? acp.label('正在刷新页面…', 'Reloading the page…')
    : state.phase === 'checking'
      ? acp.label('正在检查宿主任务和页面状态…', 'Checking host tasks and page state…')
      : state.phase === 'countdown'
        ? acp.label(`将在 ${state.seconds} 秒后刷新页面，使新版本完整生效`, `Reloading in ${state.seconds}s to finish applying the update`)
        : state.phase === 'paused'
          ? acp.label('自动刷新已暂停，可重新检查后刷新', 'Automatic reload paused. Check again when ready')
          : !state.complete
            ? acp.label('无法确认任务占用，已暂停自动刷新；请重试或确认风险后强制刷新', 'Task activity could not be verified. Retry or confirm a forced reload')
            : !state.verified
              ? acp.label('尚未确认目标版本已运行，不会自动刷新；可刷新页面确认升级结果', 'The target version is not confirmed running. Automatic reload is paused')
              : acp.label('有任务占用或未完成编辑，等待安全时机后刷新', 'Waiting for running tasks or unfinished edits before reloading')
  const kinds: Record<string, string> = {
    acp: acp.label('ACP 回合', 'ACP turn'), turn: acp.label('会话回合', 'Conversation turn'),
    job: acp.label('后台任务', 'Background job'), subagent: acp.label('子智能体', 'Subagent'), schedule: acp.label('自动化任务', 'Scheduled task'),
  }
  const riskText: Record<string, string> = {
    unknown: acp.label('无法确认页面草稿与附件状态', 'Draft and attachment state could not be verified'),
    focus: acp.label('正在操作刷新提示，自动刷新已延后', 'Automatic reload is deferred while this prompt has focus'),
    attachments: acp.label('草稿包含附件，刷新后附件会丢失', 'Draft attachments will be lost on reload'),
    editing: acp.label('页面有输入内容，请先保存未完成编辑', 'The page contains input. Save unfinished edits first'),
    dialog: acp.label('仍有打开的对话框，请先完成或关闭', 'Finish or close the open dialog first'),
  }
  return (
    <section className="ntr-plugin-reload ntr-save-guard-toast" role="region" aria-label={acp.label('升级后页面刷新', 'Post-update page reload')}>
      <div className="ntr-save-guard-title">{title}</div>
      <div className="ntr-save-guard-body" role="status" aria-live="polite">{body}</div>
      {state.activities.length > 0 && (
        <ul className="ntr-plugin-reload-tasks" aria-label={acp.label('任务占用', 'Running tasks')}>
          {state.activities.map(task => <li key={`${task.sessionId}:${task.kind}`}>
            {`${kinds[task.kind] ?? task.kind} · ${task.label || task.sessionId}${task.count > 1 ? ` ×${task.count}` : ''}`}
          </li>)}
        </ul>
      )}
      {state.risks.map(risk => <div className="ntr-save-guard-body" key={risk}>{riskText[risk] ?? risk}</div>)}
      <div className="ntr-save-guard-body">{acp.label('刷新会短暂断开界面，可能影响进行中的回合；附件及未保存编辑可能丢失', 'Reloading disconnects the UI and may affect running turns. Attachments and unsaved edits may be lost')}</div>
      {confirm ? (
        <div className="ntr-save-guard-confirm">
          <div className="ntr-save-guard-body" role="alert">{acp.label('仍要立即刷新？不会主动停止任务，但无法保证任务不受影响', 'Reload now anyway? Tasks will not be explicitly stopped, but uninterrupted execution is not guaranteed')}</div>
          {!state.complete && <div className="ntr-save-guard-body">{acp.label('当前任务占用无法确认', 'Current task activity could not be verified')}</div>}
          <div className="ntr-save-guard-actions">
            <button type="button" className="ntr-acp-more" onClick={() => setConfirm(false)}>{acp.label('返回', 'Back')}</button>
            <button type="button" className="ntr-acp-more is-primary" disabled={reloading} onClick={() => acp.pluginReload.force()}>{acp.label('确认强制刷新', 'Confirm forced reload')}</button>
          </div>
        </div>
      ) : (
        <div className="ntr-save-guard-actions">
          <button type="button" className="ntr-acp-more" disabled={reloading} onClick={() => acp.pluginReload.pause()}>{acp.label('稍后刷新', 'Later')}</button>
          <button type="button" className="ntr-acp-more" disabled={reloading || state.phase === 'checking'} onClick={() => { void acp.pluginReload.check() }}>{acp.label('重新检查', 'Check again')}</button>
          <button type="button" className="ntr-acp-more is-primary" disabled={reloading} onClick={() => { acp.pluginReload.pause(); setConfirm(true) }}>{acp.label('强制刷新', 'Force reload')}</button>
        </div>
      )}
    </section>
  )
}
