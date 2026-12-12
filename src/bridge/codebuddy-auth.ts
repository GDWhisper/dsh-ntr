/**
 * The bridge-side half of CodeBuddy's login-state probe: send the agent's
 * private `_codebuddy.ai/getUserInfo` extension, bound it so a busy agent
 * cannot hang the login readout, and hand the raw answer to the pure parser
 * (`impl/codebuddy-auth.ts`). Only the parser's verdict leaves this module —
 * the response's account fields and tokens are never returned or logged.
 */

import {
  CODEBUDDY_USER_INFO_METHOD,
  CODEBUDDY_USER_INFO_TIMEOUT_MS,
  codebuddyAuthStateOf,
  type CodebuddyAuthState,
} from '../impl.ts'
import type { AgentRequest } from './codebuddy-ask.ts'

/**
 * Ask over an existing bridge extension channel. `undefined` means no
 * connection, an unsupported agent, a failed request, or a timeout — all "no
 * evidence", never "signed out".
 */
export async function codebuddyAuthStateFrom(
  request: AgentRequest | undefined,
): Promise<CodebuddyAuthState | undefined> {
  if (request === undefined) return undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      request(CODEBUDDY_USER_INFO_METHOD, {}),
      new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), CODEBUDDY_USER_INFO_TIMEOUT_MS)
        timer.unref?.()
      }),
    ])
    return codebuddyAuthStateOf(result)
  } catch {
    return undefined
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
