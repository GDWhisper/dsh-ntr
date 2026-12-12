/**
 * The login facts as pure functions: method classification (terminal vs
 * agent vs api-key-class), env-var extraction from the agent's own words,
 * command composition, the auth-required code, the refusal-detail reader,
 * and the terminal result-file parser. The shapes here are the MEASURED
 * wire shapes from real agents (gemini / qwen / grok / opencode / omp,
 * probed 2026-12-11), not inventions.
 */

import { describe, expect, it } from 'vitest'
import {
  apiKeyEnvVarOf,
  authMethodRegionOf,
  authMethodRegionsVersioned,
  authMethodViewOf,
  authMethodViewsOf,
  authRefusalDetailOf,
  displayLoginCommand,
  isApiKeyClass,
  isAuthRequiredError,
  loginCommandParts,
  regionOfServiceRelease,
} from '../../src/bridge/auth-facts.ts'
import { parseLoginResultFile } from '../../src/bridge/login-terminal.ts'
import { terminalFailureReason, toWireMethod } from '../../src/bridge/auth-service.ts'

describe('authMethodViewOf classification', () => {
  it('keeps a standard terminal method terminal, with args and env names only', () => {
    const view = authMethodViewOf({
      id: 'terminal-login', name: 'Terminal', type: 'terminal',
      args: ['--login'], env: { FOO: 'bar' },
    })
    expect(view).toMatchObject({ kind: 'terminal', args: ['--login'], envKeys: ['FOO'] })
    expect(view?.envValues).toEqual({ FOO: 'bar' })
    // The wire copy drops values.
    expect(toWireMethod(view!)?.envValues).toBeUndefined()
    expect(toWireMethod(view!)?.envKeys).toEqual(['FOO'])
  })

  it('treats a missing `type` as agent (SDK default) — qwen\'s _meta marker is NOT terminal', () => {
    const view = authMethodViewOf({
      id: 'openai', name: 'Use OpenAI API key',
      description: 'Requires setting the `OPENAI_API_KEY` environment variable',
      _meta: { type: 'terminal', args: ['--auth-type=openai'] },
    })
    expect(view?.kind).toBe('agent')
    expect(view?.args).toBeUndefined()
  })

  it('classifies gemini\'s keyed method as api-key-class via the _meta hint', () => {
    const method = { id: 'gemini-api-key', name: 'Gemini API key', _meta: { 'api-key': { provider: 'google' } } }
    expect(isApiKeyClass(method)).toBe(true)
    const view = authMethodViewOf(method)
    expect(view?.kind).toBe('agent')
    expect(view?.apiKeyClass).toBe(true)
  })

  it('classifies grok\'s env-named method as api-key-class and extracts the var', () => {
    const method = { id: 'xai.api_key', name: 'xai.api_key', description: 'XAI_API_KEY or api_key/env_key in config.toml' }
    const view = authMethodViewOf(method)
    expect(view?.apiKeyClass).toBe(true)
    expect(view?.envVar).toBe('XAI_API_KEY')
  })

  it('does NOT demote an interactive method over bare all-caps prose (TODO/NOTE/HTTPS)', () => {
    // S5: an underscore is required for the env-var evidence — a sentence
    // mentioning TODO or HTTPS must not mint a variable and hide the button.
    const view = authMethodViewOf({
      id: 'oauth', name: 'OAuth',
      description: 'NOTE: TODO over HTTPS — sign in with your account',
    })
    expect(view?.kind).toBe('agent')
    expect(view?.apiKeyClass).toBeUndefined()
    expect(view?.envVar).toBeUndefined()
  })

  it('leaves interactive agent methods (OAuth) alone', () => {
    const view = authMethodViewOf({ id: 'oauth', name: 'Log in with Google', description: 'Log in with your Google account' })
    expect(view?.kind).toBe('agent')
    expect(view?.apiKeyClass).toBeUndefined()
    expect(view?.envVar).toBeUndefined()
  })

  it('drops malformed entries (no id) and non-terminal junk', () => {
    expect(authMethodViewsOf([{ name: 'no id' }, null, 42, { id: 'ok', name: 'Ok' }])).toHaveLength(1)
    expect(authMethodViewsOf(undefined)).toEqual([])
  })
})

describe('apiKeyEnvVarOf extraction order', () => {
  it('prefers the backticked var, then the _meta hint, then prose candidates', () => {
    expect(apiKeyEnvVarOf({ description: 'Requires setting the `OPENAI_API_KEY` env var' })).toBe('OPENAI_API_KEY')
    expect(apiKeyEnvVarOf({ description: 'anything', _meta: { 'api-key': { envVar: 'GEMINI_API_KEY' } } })).toBe('GEMINI_API_KEY')
    expect(apiKeyEnvVarOf({ description: 'set XAI_API_KEY and go' })).toBe('XAI_API_KEY')
    expect(apiKeyEnvVarOf({ description: 'no variables here' })).toBeUndefined()
  })
})

describe('loginCommandParts composition (the ACP terminal-auth contract)', () => {
  it('appends method args to the configured invocation, method env last', () => {
    const method = authMethodViewOf({ id: 't', name: 'T', type: 'terminal', args: ['--login'], env: { MODE: 'method' } })!
    const parts = loginCommandParts(
      { command: 'opencode', args: ['acp'], env: { MODE: 'def', KEEP: '1' } },
      method,
      { MODE: 'base', PATH: '/usr/bin' },
    )
    expect(parts.program).toBe('opencode')
    expect(parts.args).toEqual(['acp', '--login'])
    expect(parts.env.MODE).toBe('method')
    expect(parts.env.KEEP).toBe('1')
    expect(parts.env.PATH).toBe('/usr/bin')
    expect(displayLoginCommand(parts)).toBe('opencode acp --login')
  })

  it('quotes tokens with spaces for display', () => {
    const method = authMethodViewOf({ id: 't', name: 'T', type: 'terminal', args: ['--flag', 'a b'] })!
    const parts = loginCommandParts({ command: 'my agent', args: [] }, method, {})
    expect(displayLoginCommand(parts)).toBe('"my agent" --flag "a b"')
  })

  it('client and host quoters agree over adversarial tokens (S3 parity)', async () => {
    const { loginCommandLine } = await import('../../src/client/login-panel.tsx')
    const tokens = ['foo(bar)', '--x=a&b', "it's", 'a"b', 'plain', 'a b', '']
    for (const token of tokens) {
      const method = authMethodViewOf({ id: 't', name: 'T', type: 'terminal', args: [token] })!
      const parts = loginCommandParts({ command: 'prog', args: ['acp'] }, method, {})
      expect(loginCommandLine(method, 'prog', ['acp']), `token ${JSON.stringify(token)}`).toBe(displayLoginCommand(parts))
    }
  })
})

describe('auth failure classification', () => {
  it('recognizes only the -32000 code', () => {
    expect(isAuthRequiredError({ code: -32000 })).toBe(true)
    expect(isAuthRequiredError({ code: -32603 })).toBe(false)
    expect(isAuthRequiredError(new Error('x'))).toBe(false)
    expect(isAuthRequiredError(null)).toBe(false)
  })

  it('reads the auth detail off the CodeBuddy refusal meta, and nothing else', () => {
    const meta = {
      'codebuddy.ai/errorMessage': JSON.stringify({
        message: '401 login required',
        data: { statusCode: 401, category: 'auth' },
      }),
    }
    expect(authRefusalDetailOf(meta)).toBe('401 login required')
    const quota = {
      'codebuddy.ai/errorMessage': JSON.stringify({
        message: '429 slow down',
        data: { statusCode: 429, category: 'quota' },
      }),
    }
    expect(authRefusalDetailOf(quota)).toBeUndefined()
    expect(authRefusalDetailOf(undefined)).toBeUndefined()
    expect(authRefusalDetailOf({ other: 1 })).toBeUndefined()
  })
})

describe('terminalFailureReason (a login that ran and did not succeed)', () => {
  it('separates the host timeout from a window that ended without a status', () => {
    // `-1` alone would call a window the user closed themselves a timeout —
    // and the panel tells them closing it is how to end the wait.
    expect(terminalFailureReason({ exitCode: -1, resultFile: 'r', timedOut: true })).toBe('timeout')
    expect(terminalFailureReason({ exitCode: -1, resultFile: 'r', timedOut: false })).toBe('window-closed')
  })

  it('reads any other non-zero code as the login\'s own verdict', () => {
    expect(terminalFailureReason({ exitCode: 7, resultFile: 'r', timedOut: false })).toBe('exit-code')
    expect(terminalFailureReason({ exitCode: 1, resultFile: 'r', timedOut: false })).toBe('exit-code')
  })
})

describe('parseLoginResultFile', () => {
  it('reads the last marker line and ignores the login\'s own output', () => {
    const content = ['some login output', '__DNTR_LOGIN_EXIT__:2', 'more', '__DNTR_LOGIN_EXIT__:0', ''].join('\n')
    expect(parseLoginResultFile(content)).toBe(0)
    expect(parseLoginResultFile('no markers here')).toBeUndefined()
    expect(parseLoginResultFile('__DNTR_LOGIN_EXIT__:-1')).toBe(-1)
  })
})

// The MEASURED codebuddy 2.190.0 surface: `initialize.authMethods` is a
// hard-coded four (`iOA` / `external` / `internal` / `selfhosted`) identical on
// both builds, and the agent's `authenticate` logs out first — so the wrong
// release's button costs the working login. Hence the classification.
describe('release classification (cn vs intl)', () => {
  const codebuddy = { command: 'codebuddy' }

  it('classifies each measured method of the mainland/international pair', () => {
    expect(authMethodRegionOf(codebuddy, 'external')).toBe('intl')
    expect(authMethodRegionOf(codebuddy, 'internal')).toBe('cn')
    expect(authMethodRegionOf(codebuddy, 'iOA')).toBe('cn')
    // Mixed case in the agent's own id must not fall through the table.
    expect(authMethodRegionOf(codebuddy, 'IOA')).toBe('cn')
  })

  it('leaves `selfhosted` unclassified (an enterprise domain serves both releases)', () => {
    expect(authMethodRegionOf(codebuddy, 'selfhosted')).toBeUndefined()
    // Nor may an unknown id be guessed into a bucket.
    expect(authMethodRegionOf(codebuddy, 'externally-hosted')).toBeUndefined()
  })

  it('matches on the CONFIGURED program, including the `cbc` alias and a path', () => {
    expect(authMethodRegionOf({ command: 'cbc' }, 'external')).toBe('intl')
    expect(authMethodRegionOf({ command: '/usr/local/bin/codebuddy.exe' }, 'internal')).toBe('cn')
    // An unrelated binary never inherits the table.
    expect(authMethodRegionOf({ command: 'node' }, 'external')).toBeUndefined()
    expect(authMethodRegionOf(undefined, 'external')).toBeUndefined()
  })

  it('reports `versioned` exactly for programs it has a table for', () => {
    expect(authMethodRegionsVersioned({ command: 'codebuddy' })).toBe(true)
    expect(authMethodRegionsVersioned({ command: 'cbc' })).toBe(true)
    expect(authMethodRegionsVersioned({ command: 'node' })).toBe(false)
    expect(authMethodRegionsVersioned(undefined)).toBe(false)
  })

  it('stamps `region` on views only when the def is known', () => {
    const raw = [
      { id: 'external', name: 'Login with Google/Github' },
      { id: 'internal', name: 'Login with WeChat' },
      { id: 'selfhosted', name: 'Login with Enterprise Domain' },
    ]
    expect(authMethodViewsOf(raw, codebuddy)).toMatchObject([
      { id: 'external', region: 'intl' },
      { id: 'internal', region: 'cn' },
      // Absent, not `undefined`: the unclassified method keeps a flat row.
      { id: 'selfhosted' },
    ])
    expect(authMethodViewsOf(raw, codebuddy)[2]).not.toHaveProperty('region')
    // No def (or an unknown program) = the pre-existing unclassified view.
    expect(authMethodViewsOf(raw)[0]).not.toHaveProperty('region')
    expect(authMethodViewsOf(raw, { command: 'node' })[0]).not.toHaveProperty('region')
    expect(authMethodViewOf(raw[0], codebuddy)).toMatchObject({ region: 'intl' })
  })
})

describe('regionOfServiceRelease', () => {
  it('maps CodeBuddy\'s product environments to the release they mean', () => {
    // The values the CLI writes to `CodeBuddy-Environment-Cache` and reads
    // from `CODEBUDDY_INTERNET_ENVIRONMENT` (vendor enum: internal / iOA /
    // external / selfhosted / cloudhosted).
    expect(regionOfServiceRelease('internal')).toBe('cn')
    expect(regionOfServiceRelease('iOA')).toBe('cn')
    expect(regionOfServiceRelease('external')).toBe('intl')
    // The cache is a plain string; whitespace must not change the answer.
    expect(regionOfServiceRelease('  internal  ')).toBe('cn')
  })

  it('leaves enterprise deployments and unknown values unclassified', () => {
    // An enterprise domain serves either release, so it is never evidence of
    // one (the same rule as the `selfhosted` auth method).
    expect(regionOfServiceRelease('selfhosted')).toBeUndefined()
    expect(regionOfServiceRelease('cloudhosted')).toBeUndefined()
    expect(regionOfServiceRelease('production')).toBeUndefined()
    expect(regionOfServiceRelease('')).toBeUndefined()
    expect(regionOfServiceRelease(undefined)).toBeUndefined()
  })
})
