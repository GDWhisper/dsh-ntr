import { describe, expect, it } from 'vitest'

import { loginMethodText } from '../../src/client/login-method-text.ts'
import type { AcpStore } from '../../src/client/store.ts'
import type { AgentAuthMethodView } from '../../src/protocol.ts'

/** The two locales the panel can render in. */
const ZH = { label: (zh: string, _en: string) => zh } as unknown as AcpStore
const EN = { label: (_zh: string, en: string) => en } as unknown as AcpStore
const method = (id: string, name: string, description?: string): AgentAuthMethodView => ({
  id,
  name,
  kind: 'agent',
  ...(description === undefined ? {} : { description }),
})

describe('loginMethodText', () => {
  it('names a measured program\'s methods in our own words, in both locales', () => {
    expect(loginMethodText(ZH, method('oauth-personal', 'Log in with Google', 'Log in with your Google account'), 'agy')).toEqual({
      name: 'Google 账号',
      description: '使用你的 Google 账号登录',
      action: '使用 Google 登录',
    })
    expect(loginMethodText(EN, method('oauth-personal', 'Log in with Google', 'Log in with your Google account'), 'agy')).toEqual({
      name: 'Google account',
      description: 'Sign in with your Google account',
      action: 'Sign in with Google',
    })
  })

  it('matches the method id case-insensitively', () => {
    expect(loginMethodText(ZH, method('iOA', 'Login with iOA'), 'codebuddy').name).toBe('iOA 企业版')
  })

  it('keys on the configured program, so an alias shares the table and a look-alike id does not', () => {
    // `cbc` is the same binary as `codebuddy`.
    expect(loginMethodText(ZH, method('external', 'Login with Google/Github'), 'cbc').name).toBe('国际版（Google / GitHub）')
    // CodeBuddy's `internal` means nothing on another program: that agent keeps
    // its own words even though the id is one we translate elsewhere.
    expect(loginMethodText(ZH, method('internal', 'Login with WeChat'), 'gemini')).toEqual({
      name: 'Login with WeChat',
      action: 'Login with WeChat',
    })
  })

  it('gives a row with no action of its own the mapped name, never a glued sentence', () => {
    // Terminal methods render their own button (在终端中运行登录) — the action
    // field is only what the row could say instead, and it stays in one language.
    expect(loginMethodText(ZH, method('terminal-login', 'Log in from the terminal'), 'agy')).toEqual({
      name: '在终端中登录',
      description: '在终端里粘贴代码完成 Google 账号登录，适用于 SSH 环境',
      action: '在终端中登录',
    })
  })

  it('keeps an unmeasured agent\'s words verbatim and uses its name as the button', () => {
    const described = method('oauth', 'OAuth', 'Sign in with the provider')
    expect(loginMethodText(ZH, described, 'some-cli')).toEqual({
      name: 'OAuth',
      description: 'Sign in with the provider',
      action: 'OAuth',
    })
    // No configured command at all (an id that resolved to itself) is
    // unmeasured too — never a reason to fall back to a Chinese template.
    expect(loginMethodText(ZH, method('oauth-personal', 'Log in with Google'), '')).toEqual({
      name: 'Log in with Google',
      action: 'Log in with Google',
    })
  })

  it('treats inherited object keys as unmapped instead of crashing or blanking', () => {
    // Both keys come from outside the plugin (the configured command, the
    // agent's initialize), so a plain lookup would answer `__proto__` /
    // `constructor` with something inherited: one crashes, the other blanks
    // the label. A miss must always mean the verbatim fallback.
    for (const id of ['__proto__', 'constructor', 'toString']) {
      expect(loginMethodText(ZH, method(id, 'OAuth'), 'agy'), id).toEqual({ name: 'OAuth', action: 'OAuth' })
    }
    expect(loginMethodText(ZH, method('oauth-personal', 'Log in with Google'), '__proto__')).toEqual({
      name: 'Log in with Google',
      action: 'Log in with Google',
    })
  })
})

describe('the wording table covers every method id it claims', () => {
  /** Every measured id from `docs/plan/login-redesign.md` §7.3. */
  const MEASURED: Array<[program: string, id: string]> = [
    ['agy', 'oauth-personal'],
    ['agy', 'oauth-business'],
    ['agy', 'gemini-api-key'],
    ['agy', 'agent-platform'],
    ['agy', 'terminal-login'],
    ['codebuddy', 'iOA'],
    ['codebuddy', 'external'],
    ['codebuddy', 'internal'],
    ['codebuddy', 'selfhosted'],
    ['cbc', 'iOA'],
    ['opencode', 'opencode-login'],
    ['qodercli', 'qodercli-login-terminal'],
    ['qoderclicn', 'qoderclicn-login-terminal'],
  ]

  it('resolves every measured id to our own words, not the vendor\'s', () => {
    for (const [program, id] of MEASURED) {
      const vendorName = `Vendor name of ${id}`
      const text = loginMethodText(ZH, method(id, vendorName, 'Vendor description'), program)
      expect(text.name, `${program}/${id}`).not.toBe(vendorName)
      expect(text.description, `${program}/${id}`).not.toBe('Vendor description')
    }
  })

  it('pins the rows a regression would silently degrade to English', () => {
    expect(loginMethodText(ZH, method('oauth-business', 'Log in with Gemini Enterprise'), 'agy')).toEqual({
      name: 'Gemini 企业版账号',
      description: '使用你的 Gemini 企业版账号登录',
      action: '使用 Gemini 企业版登录',
    })
    expect(loginMethodText(ZH, method('agent-platform', 'Gemini Enterprise Agent Platform'), 'agy')).toEqual({
      name: 'Gemini 企业版智能体平台（原 Vertex AI）',
      description: '使用应用默认凭据（ADC）登录',
      action: '使用企业版平台登录',
    })
    // An entry without an action borrows its own mapped name.
    expect(loginMethodText(ZH, method('gemini-api-key', 'Gemini API key'), 'agy')).toEqual({
      name: 'Gemini API 密钥',
      description: '使用 Gemini 开发者 API 的 API 密钥',
      action: 'Gemini API 密钥',
    })
    expect(loginMethodText(ZH, method('selfhosted', 'Login with Enterprise Domain'), 'codebuddy')).toEqual({
      name: '自建部署',
      description: '连接企业自建服务',
      action: '登录自建部署',
    })
    // Terminal rows keep their name only: their vendor description names a
    // command the panel does not show (the composed invocation is different).
    expect(loginMethodText(ZH, method('qodercli-login-terminal', 'Login with qodercli', 'Run qodercli login in a client terminal'), 'qodercli')).toEqual({
      name: '使用 qodercli 登录',
      action: '使用 qodercli 登录',
    })
  })
})
