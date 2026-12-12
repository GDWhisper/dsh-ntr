/**
 * The login panel's release half: the version selector and the fold that holds
 * the OTHER release's methods.
 *
 * Why this exists at all: one agent binary can serve two service releases whose
 * login methods both appear in `initialize.authMethods` — `codebuddy --acp`
 * answers with a hard-coded four on every build (`iOA` / `external` /
 * `internal` / `selfhosted`), and nothing in the protocol says which release
 * the machine is actually on. Clicking the other release's button is not a
 * harmless mistake: the agent's `authenticate` logs out FIRST, so it signs the
 * user out of the release that worked. The host classifies the methods
 * (`auth-facts.ts` · `authMethodRegionOf`) and this file does the presentation
 * half: keep the chosen release flat, fold the other one away — still
 * clickable, because picking the other release on purpose is the user's call,
 * but never the thing they stumble into.
 *
 * What is NOT here: no method row markup (the panel renders those, so the two
 * groups cannot drift into two different-looking lists) and no state beyond the
 * fold's own open/closed bit, which resets whenever the release changes.
 */

import { useId, useState, type ReactNode } from 'react'
import type { AcpAuthRegion, AgentAuthMethodView } from '../protocol.ts'
import type { AcpStore } from './store.ts'

/** `''` is the "follow" option's value: the host stores no key for it. */
export type LoginRegionChoice = AcpAuthRegion | ''

const REGION_ORDER: readonly AcpAuthRegion[] = ['cn', 'intl']

/**
 * How one release is named where the UI has to say WHICH one it means. The
 * parenthesised part names the methods the user will recognise, because the
 * release labels alone ("mainland" / "international") are not what the buttons
 * below them say.
 */
export function regionLabel(acp: AcpStore, region: AcpAuthRegion): string {
  return region === 'cn'
    ? acp.label('国内版（微信 · iOA）', 'Mainland (WeChat · iOA)')
    : acp.label('国际版（Google · GitHub）', 'International (Google · GitHub)')
}

interface CodebuddyMethodText {
  name: string
  description: string
  action: string
}

/**
 * CodeBuddy's four hard-coded methods, in the UI's own words. The ids are
 * protocol tokens (`internal` / `external` / `iOA` / `selfhosted`) and the
 * agent's own names are English sentences ("Login with WeChat"); neither
 * belongs raw in a Chinese panel.
 */
const CODEBUDDY_METHOD_TEXT: Record<string, { zh: CodebuddyMethodText; en: CodebuddyMethodText }> = {
  internal: {
    zh: { name: '国内版（微信）', description: '使用微信账号登录', action: '使用微信登录' },
    en: { name: 'Mainland (WeChat)', description: 'Sign in with WeChat', action: 'Sign in with WeChat' },
  },
  external: {
    zh: { name: '国际版（Google / GitHub）', description: '使用 Google 或 GitHub 账号登录', action: '使用 Google / GitHub 登录' },
    en: { name: 'International (Google / GitHub)', description: 'Sign in with Google or GitHub', action: 'Sign in with Google or GitHub' },
  },
  ioa: {
    zh: { name: 'iOA 企业版', description: '使用 iOA 企业账号登录', action: '使用 iOA 登录' },
    en: { name: 'iOA enterprise', description: 'Sign in with an iOA enterprise account', action: 'Sign in with iOA' },
  },
  selfhosted: {
    zh: { name: '自建部署', description: '连接企业自建服务', action: '登录自建部署' },
    en: { name: 'Self-hosted', description: 'Connect to a self-hosted service', action: 'Sign in to self-hosted' },
  },
}

/** One method row's user-facing words. */
export interface LoginMethodText {
  name: string
  description?: string
  action: string
}

/**
 * The method row's label. Only agents with measured release classifications
 * (`versioned`, i.e. CodeBuddy today) get the mapped words; every other agent
 * keeps the name it advertised — this is not a general translation layer.
 */
export function loginMethodText(acp: AcpStore, method: AgentAuthMethodView, versioned: boolean): LoginMethodText {
  const entry = versioned ? CODEBUDDY_METHOD_TEXT[method.id.toLowerCase()] : undefined
  if (entry !== undefined) {
    return {
      name: acp.label(entry.zh.name, entry.en.name),
      description: acp.label(entry.zh.description, entry.en.description),
      action: acp.label(entry.zh.action, entry.en.action),
    }
  }
  return {
    name: method.name,
    ...(method.description === undefined ? {} : { description: method.description }),
    action: acp.label(`使用${method.name}登录`, `Log in with ${method.name}`),
  }
}

/**
 * The version selector: one labelled row above the method list. Rendered only
 * for agents whose methods really carry a release (`versioned`), and only in
 * the settings strip — the conversation card keeps the grouping but not the
 * control, because a card that appears after an auth refusal is answering "log
 * me in", not "configure this agent".
 *
 * 「跟随」 is not a placeholder: it follows the release the host detected from
 * the agent's own configuration (`detectedRegion`). The option names that
 * release so the user can see which method group the panel is actually
 * showing without having to open the fold.
 */
export function LoginVersionSelect({ acp, region, detectedRegion, disabled, onChange }: {
  acp: AcpStore
  /** The agent's stored preference; `undefined` = follow (detected release). */
  region?: AcpAuthRegion
  /** What the host detected for 「跟随」; absent = no evidence, so a flat list. */
  detectedRegion?: AcpAuthRegion
  /** True while a login runs: switching releases mid-flight would be a guess. */
  disabled?: boolean
  onChange: (region: AcpAuthRegion | undefined) => void
}) {
  const label = acp.label('版本', 'Version')
  const followLabel = detectedRegion === undefined
    ? acp.label('跟随', 'Follow')
    : detectedRegion === 'cn'
      ? acp.label('跟随（国内版）', 'Follow (mainland)')
      : acp.label('跟随（国际版）', 'Follow (international)')
  // One panel per agent can be open at a time, but the id must still be unique
  // in the document — two settings rows mounted for a moment (a re-render
  // race, a second tab of the same card) would otherwise collide, and the
  // label's click would focus the other row's select.
  const selectId = useId()
  return (
    <div className="dwa-login-version">
      <label className="dwa-login-version-label" htmlFor={selectId}>{label}</label>
      <select
        id={selectId}
        className="dwa-select"
        aria-label={label}
        value={region ?? ''}
        disabled={disabled}
        onChange={event => {
          const value = event.target.value
          onChange(REGION_ORDER.find(entry => entry === value))
        }}
      >
        <option value="">{followLabel}</option>
        {REGION_ORDER.map(entry => (
          <option key={entry} value={entry}>{regionLabel(acp, entry)}</option>
        ))}
      </select>
    </div>
  )
}

/**
 * The fold around the other release's methods. Collapsed by default — the
 * chosen release is what the user is here for — and the buttons inside stay
 * usable, because "I am actually on the other release" is a legitimate answer.
 * The warning line is the consequence, not a decoration: the agent logs out
 * before it logs in, so a wrong click costs the working login.
 */
export function LoginOtherVersions({ acp, region, children }: {
  acp: AcpStore
  /** The release the folded methods belong to. */
  region: AcpAuthRegion
  /** The method rows, rendered by the panel so both groups look identical. */
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="dwa-login-other">
      <div className="dwa-login-other-head">
        <button type="button" className="dwa-btn" aria-expanded={open} onClick={() => { setOpen(prev => !prev) }}>
          {acp.label(`其他版本（${region === 'cn' ? '国内版' : '国际版'}）`, `Other version (${region === 'cn' ? 'mainland' : 'international'})`)}
        </button>
        <span className="dwa-hint">
          {acp.label('这些是另一个版本的登录方式：点错会先退出当前登录。', 'These sign in to the other release; using one signs you out of this one first.')}
        </span>
      </div>
      {open && <div className="dwa-login-other-body">{children}</div>}
    </div>
  )
}
