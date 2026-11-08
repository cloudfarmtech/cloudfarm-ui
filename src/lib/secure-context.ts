/**
 * secure-context.ts — one answer to "can this browser do the cryptography
 * certificates need?"
 *
 * WHY THIS EXISTS. `crypto.subtle` is defined ONLY in a secure context: HTTPS,
 * or `localhost`. Serve the console over plain HTTP on a LAN address — the
 * ordinary way an operator reaches a dev or lab deployment
 * (`http://192.168.1.10:3000`) — and `window.crypto.subtle` is `undefined`
 * while `window.crypto` itself still exists. Every certificate operation in
 * this product then fails at its first digest, and without a guard each one
 * would fail with copy that blames the operator: a PKCS12 bundle exported with
 * an empty password would read "password-protected", a complete PEM "will not
 * parse", and every stored certificate in the list "Unreadable".
 *
 * WHY WE DO NOT WORK AROUND IT. Only ONE call on the read path actually needs WebCrypto —
 * `getThumbprint` in `certificates/pem.ts` — so the list could technically be made to render by
 * dropping the fingerprint. That would be the wrong fix. Reading a certificate means fetching its
 * Barbican payload, and for a `pkcs12` secret that payload CONTAINS THE PRIVATE KEY. Over plain
 * HTTP it crosses the network in the clear. The browser's refusal is not an obstacle to route
 * around; it is the same judgement this product should be making itself. So the guard fires BEFORE
 * the payload is requested, not after parsing it fails.
 *
 * FEATURE, NOT FLAG. The check reads `crypto.subtle` — the capability — rather
 * than `window.isSecureContext`, which is only its usual cause. The two agree
 * in every browser we target, but the capability is what the code needs, is
 * what a test can stub, and stays true if a browser ever gates WebCrypto on
 * something else. The COPY names the cause, because an insecure origin is what
 * the operator can act on.
 */

/**
 * Whether WebCrypto is usable here. `false` in an insecure context, and in any
 * environment that has no `crypto` global at all.
 */
export function isWebCryptoAvailable(): boolean {
  return typeof globalThis.crypto?.subtle !== "undefined";
}
