/**
 * Browser half of Doubao's two authorization surfaces:
 * - the web-quota gestures behind the usage card's 「网页授权」/「粘贴 Cookie」
 *   controls (`doubao/quota-auth-*`; the flow lives on the host), and
 * - the login panel's QR sign-in (`doubao/login-*`): the host runs
 *   `doubao login --qr=png` and returns the PNG as a data URL, the panel shows
 *   it and polls `status` until the flow settles.
 */

import type { DoubaoCheckinActionResult, DoubaoLoginStatus, DoubaoQuotaAuthStatus } from '../../protocol.ts'

export interface DoubaoQuotaAuthHost {
  call<T>(endpoint: string, payload?: unknown): Promise<T>
}

export class DoubaoQuotaAuthClient {
  constructor(private readonly host: DoubaoQuotaAuthHost) {}

  start(): Promise<DoubaoQuotaAuthStatus> {
    return this.host.call<DoubaoQuotaAuthStatus>('doubao/quota-auth-start', {})
  }

  status(): Promise<DoubaoQuotaAuthStatus> {
    return this.host.call<DoubaoQuotaAuthStatus>('doubao/quota-auth-status', {})
  }

  cancel(): Promise<DoubaoQuotaAuthStatus> {
    return this.host.call<DoubaoQuotaAuthStatus>('doubao/quota-auth-cancel', {})
  }

  paste(cookie: string): Promise<DoubaoQuotaAuthStatus> {
    return this.host.call<DoubaoQuotaAuthStatus>('doubao/quota-auth-paste', { cookie })
  }

  checkin(): Promise<DoubaoCheckinActionResult> {
    return this.host.call<DoubaoCheckinActionResult>('doubao/checkin', {})
  }
}

/** Browser half of the login panel's Doubao QR sign-in (`doubao/login-*`). */
export class DoubaoLoginClient {
  constructor(private readonly host: DoubaoQuotaAuthHost) {}

  start(agentId: string): Promise<DoubaoLoginStatus> {
    return this.host.call<DoubaoLoginStatus>('doubao/login-start', { agentId })
  }

  status(): Promise<DoubaoLoginStatus> {
    return this.host.call<DoubaoLoginStatus>('doubao/login-status', {})
  }

  cancel(): Promise<DoubaoLoginStatus> {
    return this.host.call<DoubaoLoginStatus>('doubao/login-cancel', {})
  }
}
