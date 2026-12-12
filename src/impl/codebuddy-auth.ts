/**
 * CodeBuddy's private ACP login-state extension.
 *
 * The standard ACP handshake has no login-state query, and `codebuddy --acp`
 * has no `status` / `auth status` CLI command. The one read-only answer is the
 * agent's own private extension `_codebuddy.ai/getUserInfo` (measured with
 * 2.190.0): a signed-in process answers `{ userInfo: { ... } }`, a process
 * with no account answers `{ userInfo: undefined }` (on the wire: `{}`).
 *
 * The response also carries access tokens and account fields. This module
 * reads ONLY whether `userInfo` is present; the payload is never returned,
 * logged, persisted, or forwarded. A malformed answer, an unsupported agent,
 * or a failed request is "no evidence" (`undefined`), never "signed out" —
 * only a well-formed answer with no `userInfo` may mark the user signed out.
 */

export const CODEBUDDY_USER_INFO_METHOD = '_codebuddy.ai/getUserInfo'

/**
 * Bound for the probe. A busy agent may take a while to answer an extension
 * request; the login readout must not hang on it. A timeout is no evidence,
 * so the existing badge stays as it was.
 */
export const CODEBUDDY_USER_INFO_TIMEOUT_MS = 3_000

export type CodebuddyAuthState = 'authenticated' | 'unauthenticated'

/**
 * The verdict from one `getUserInfo` result.
 *
 * `undefined` is reserved for "this is not the answer shape the extension is
 * known to produce" (a non-object result, or a non-object `userInfo`). That
 * lets the caller distinguish a missing answer from a real signed-out answer.
 */
export function codebuddyAuthStateOf(result: unknown): CodebuddyAuthState | undefined {
  if (typeof result !== 'object' || result === null || Array.isArray(result)) return undefined
  const userInfo = (result as { userInfo?: unknown }).userInfo
  if (userInfo === undefined || userInfo === null) return 'unauthenticated'
  return typeof userInfo === 'object' && !Array.isArray(userInfo) ? 'authenticated' : undefined
}
