/**
 * The login surface's mock doubles (split plan P5 叶子模块): the advertised
 * auth methods and the two prompt-refusal shapes the auth classification
 * reads. Everything here is env-gated DEFAULT OFF — `MOCK_AUTH=1` advertises
 * the methods, `MOCK_AUTH_FAIL=1` makes `authenticate` refuse; the prompt
 * markers (`AUTHREFUSE` / `AUTHREJECT`) only fire on their marker text, so
 * every other suite keeps byte-identical wire output.
 *
 * The logout surface is its own opt-in (`MOCK_AUTH_LOGOUT=1`): the ACP
 * capability bit plus a handler that refuses under `MOCK_AUTH_LOGOUT_FAIL=1`.
 */
import { RequestError } from '@agentclientprotocol/sdk'

/** The advertised methods, one of each real-world shape (see mock-agent.mjs). */
export function mockAuthMethods(enabled) {
  if (!enabled) return []
  return [
    { id: 'terminal-login', name: 'Terminal login', description: 'Run in a terminal', type: 'terminal', args: ['--terminal-login'] },
    { id: 'oauth', name: 'OAuth', description: 'Sign in with OAuth' },
    { id: 'api-key', name: 'API key', description: 'Requires setting the `MOCK_API_KEY` environment variable' },
  ]
}

/** `authenticate` handler body: refuse only under `MOCK_AUTH_FAIL=1`. */
export function mockAuthenticate(failEnabled) {
  if (failEnabled) throw new Error('mock: authentication refused')
  return {}
}

/**
 * The `agentCapabilities.auth` block, or `undefined` when logout is off. The
 * measured wire shape (agy 1.5.23) is `logout: {}`.
 */
export function mockAuthCapabilities(logoutEnabled) {
  return logoutEnabled ? { logout: {} } : undefined
}

/** `logout` handler body: refuse only under `MOCK_AUTH_LOGOUT_FAIL=1`. */
export function mockLogout(failEnabled) {
  if (failEnabled) throw new Error('mock: logout refused')
  return {}
}

/**
 * The two auth prompt shapes, or `undefined` when the text carries neither
 * marker: `AUTHREFUSE` resolves with a refusal whose detail classifies as
 * authentication (category `auth` + 401); `AUTHREJECT` rejects with the
 * canonical auth-required error (`RequestError.authRequired()` = -32000).
 */
export function mockAuthPromptRefusal(text) {
  if (text.includes('AUTHREFUSE')) {
    return {
      stopReason: 'refusal',
      _meta: {
        'codebuddy.ai/errorMessage': JSON.stringify({
          code: -32003,
          message: '401 not authenticated: please log in first',
          data: { statusCode: 401, code: 2001, category: 'auth' },
        }),
      },
    }
  }
  if (text.includes('AUTHREJECT')) {
    throw RequestError.authRequired('mock: authentication required')
  }
  return undefined
}
