/**
 * Desktop-notification preferences mounted inside `AssistantSettingsTab`.
 * Shows the enable switch, the timing mode (every reply / unfocused / hidden),
 * and the live browser notification permission with a one-click grant button.
 */
import { useEffect, useState } from 'react'
import type { AssistantSettings, AssistantSettingsPatch } from '../protocol/assistant.ts'
import {
  resolveAssistantNotificationSettings,
  type AssistantNotificationMode,
} from '../protocol/assistant-notify.ts'
import {
  readAssistantNotificationPermission,
  requestAssistantNotificationPermission,
  type AssistantNotificationPermission,
} from './assistant-desktop-notify.ts'
import type { AcpStore } from './store.ts'

export interface AssistantNotifySettingsProps {
  acp: AcpStore
  settings: AssistantSettings
  saving: boolean
  patch: (next: AssistantSettingsPatch) => Promise<boolean>
}

const MODE_ORDER: readonly AssistantNotificationMode[] = ['always', 'blur', 'hidden']

const MODE_COPY: Record<AssistantNotificationMode, { label: [string, string]; copy: [string, string] }> = {
  always: {
    label: ['每次完成', 'Every reply'],
    copy: ['每次助理回答完成都弹出系统通知', 'Raise a system notification on every completed assistant reply'],
  },
  blur: {
    label: ['失焦时', 'When unfocused'],
    copy: ['窗口失焦或页面在后台时弹出系统通知，正在查看页面时不打扰', 'Notify when the window loses focus or the page is hidden'],
  },
  hidden: {
    label: ['后台时', 'When hidden'],
    copy: ['仅当页面在后台标签页或最小化时弹出系统通知', 'Notify only while the page is in a background tab or minimized'],
  },
}

export function AssistantNotifySettings({ acp, settings, saving, patch }: AssistantNotifySettingsProps) {
  const notify = resolveAssistantNotificationSettings(settings.notifications)
  const [permission, setPermission] = useState<AssistantNotificationPermission>(() => readAssistantNotificationPermission())
  const [requesting, setRequesting] = useState(false)

  useEffect(() => {
    const refresh = (): void => { setPermission(readAssistantNotificationPermission()) }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])

  const requestPermission = (): void => {
    setRequesting(true)
    void requestAssistantNotificationPermission().then(next => {
      setPermission(next)
      setRequesting(false)
    })
  }

  const setEnabled = (enabled: boolean): void => {
    if (enabled && permission === 'default') requestPermission()
    void patch({ notifications: { enabled } })
  }

  const modeCopy = MODE_COPY[notify.mode]
  const permissionCopy = permission === 'granted'
    ? acp.label('已授权，助理完成回答后会按设定时机弹出系统通知', 'Granted; completed replies raise system notifications under the timing above')
    : permission === 'denied'
      ? acp.label('权限已被浏览器拒绝，请在浏览器的站点设置中重新允许系统通知', 'Blocked by the browser; re-allow notifications in the browser site settings')
      : permission === 'unsupported'
        ? acp.label('当前环境不支持系统桌面通知', 'Desktop notifications are not supported in this environment')
        : acp.label('尚未授权，点击「授权通知」允许浏览器发送系统通知', 'Not granted yet; click “Allow notifications” to enable system notifications')

  return (
    <div>
      <div className="ntr-asst-group-head">
        <h4 className="dwa-group-label">{acp.label('桌面通知', 'Desktop notifications')}</h4>
        <p className="ntr-asst-group-copy">
          {acp.label('助理完成回答后通过系统通知提醒，点击通知可聚焦窗口并打开助理面板', 'Raise a system notification when the assistant finishes a reply; clicking it focuses the window and opens the assistant panel')}
        </p>
      </div>

      <div className="dwa-preferences">
        <div className="dwa-preference-row">
          <div>
            <div className="dwa-preference-label">{acp.label('完成回答通知', 'Reply notifications')}</div>
            <div className="dwa-preference-copy">
              {acp.label('默认开启，仅对助理自己的回答回合生效', 'Enabled by default; applies only to completed assistant replies')}
            </div>
          </div>
          <div className="dwa-seg" role="group" aria-label={acp.label('完成回答通知', 'Reply notifications')}>
            <button
              type="button"
              className={notify.enabled ? 'is-on' : ''}
              aria-pressed={notify.enabled}
              disabled={saving}
              onClick={() => { setEnabled(true) }}
            >
              {acp.label('开启', 'On')}
            </button>
            <button
              type="button"
              className={!notify.enabled ? 'is-on' : ''}
              aria-pressed={!notify.enabled}
              disabled={saving}
              onClick={() => { setEnabled(false) }}
            >
              {acp.label('关闭', 'Off')}
            </button>
          </div>
        </div>

        <div className="dwa-preference-row">
          <div>
            <div className="dwa-preference-label">{acp.label('通知时机', 'When to notify')}</div>
            <div className="dwa-preference-copy">{acp.label(modeCopy.copy[0], modeCopy.copy[1])}</div>
          </div>
          <div className="dwa-seg" role="group" aria-label={acp.label('通知时机', 'When to notify')}>
            {MODE_ORDER.map(mode => (
              <button
                key={mode}
                type="button"
                className={notify.mode === mode ? 'is-on' : ''}
                aria-pressed={notify.mode === mode}
                disabled={saving}
                onClick={() => {
                  if (notify.mode !== mode) void patch({ notifications: { mode } })
                }}
              >
                {acp.label(MODE_COPY[mode].label[0], MODE_COPY[mode].label[1])}
              </button>
            ))}
          </div>
        </div>

        <div className="dwa-preference-row">
          <div>
            <div className="dwa-preference-label">{acp.label('系统通知权限', 'System notification permission')}</div>
            <div className="dwa-preference-copy">{permissionCopy}</div>
          </div>
          {permission === 'default' && (
            <button
              type="button"
              className="dwa-btn"
              disabled={requesting}
              onClick={requestPermission}
            >
              {requesting ? acp.label('等待授权…', 'Waiting…') : acp.label('授权通知', 'Allow notifications')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
