import { describe, expect, it } from 'vitest'

import { loginMethodText } from '../../src/client/login-other-versions.tsx'
import type { AcpStore } from '../../src/client/store.ts'
import type { AgentAuthMethodView } from '../../src/protocol.ts'

const EN = { label: (_zh: string, en: string) => en } as unknown as AcpStore
const method = (id: string, name: string): AgentAuthMethodView => ({ id, name, kind: 'agent' })

describe('loginMethodText', () => {
  it('maps CodeBuddy ids case-insensitively in the English locale', () => {
    expect(loginMethodText(EN, method('iOA', 'Login with iOA'), true)).toEqual({
      name: 'iOA enterprise',
      description: 'Sign in with an iOA enterprise account',
      action: 'Sign in with iOA',
    })
  })

  it('keeps the advertised name when the host has not measured the agent', () => {
    expect(loginMethodText(EN, method('internal', 'Login with WeChat'), false)).toEqual({
      name: 'Login with WeChat',
      action: 'Log in with Login with WeChat',
    })
  })
})
