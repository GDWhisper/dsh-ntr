/**
 * Doubao CLI QR sign-in driven from the NTR login panel (`doubao/login-*`).
 *
 * Doubao advertises no ACP login methods, so the panel has no terminal method
 * to offer; its `doubao login --qr=png` flow is the one verified path. The
 * host runs it in the background and hands the panel the PNG it wrote as a
 * `data:` URL (`qrDataUrl`), so the user scans a real raster QR instead of a
 * console-drawn one (console fonts mangle the block characters and the
 * default console clips the QR).
 *
 * `start` is single-flight: while a flow is pending it returns the pending
 * snapshot instead of starting another. `state: 'done'` means the CLI itself
 * reported a successful sign-in; `failed` carries the CLI's own message.
 */
export type DoubaoLoginState = 'idle' | 'pending' | 'done' | 'failed'

export interface DoubaoLoginStatus {
  state: DoubaoLoginState
  /** The agent the current (or last) flow was started for, when there is one. */
  agentId?: string
  /** `data:image/png;base64,…` while state is `pending` (the scannable QR). */
  qrDataUrl?: string
  /** Short failure reason (a line of the CLI's own output); no token/QR data is included. */
  error?: string
}

/**
 * The three `/acp` gestures behind the panel's 「扫码登录」 block. `status` is
 * a synchronous read of the host-side flow.
 */
export interface DoubaoLoginSurface {
  start(agentId: string): Promise<DoubaoLoginStatus>
  status(): DoubaoLoginStatus
  cancel(): DoubaoLoginStatus
}
