/**
 * Browser half of the Doubao web-quota authorization gestures: the four `/acp`
 * RPCs behind the usage card's 「网页授权」/「粘贴 Cookie」 controls. The flow
 * itself lives on the host (throwaway browser profile + cookie verification);
 * the card polls `status` while the flow is pending.
 */

import type { DoubaoCheckinActionResult, DoubaoQuotaAuthStatus } from '../../protocol.ts'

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
