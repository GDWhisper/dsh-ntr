/**
 * Styles for the login panel's Doubao QR sign-in block (`DoubaoLoginPanel`).
 * Split out like `agent-icon-field-style.ts` so `styles.ts` stays below its
 * size ceiling. Constraint 34: host alias tokens first, literals only inside
 * `var()` fallbacks.
 */
export const DOUBAO_LOGIN_STYLE = [
  '.dwa-doubao-login { display: flex; flex-direction: column; gap: 8px; }',
  '.dwa-doubao-login-qr { display: flex; justify-content: center; padding: 10px; border: var(--ntr-line); border-radius: var(--ntr-radius-sm); background: var(--dsw-alias-bg-layer-1, #fff); }',
  '.dwa-doubao-login-img { display: block; max-width: 100%; height: auto; margin: 0 auto; }',
  '.dwa-doubao-login .dwa-login-actions { justify-content: flex-start; }',
].join('\n')
