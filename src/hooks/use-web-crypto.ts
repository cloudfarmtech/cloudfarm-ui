"use client";

/**
 * use-web-crypto.ts — `isWebCryptoAvailable()` (`@/lib/secure-context`) as a
 * hook the render path can read safely.
 *
 * WHY NOT JUST CALL THE FUNCTION IN RENDER. Next server-renders client
 * components, and Node's `globalThis.crypto.subtle` is always defined — so a
 * bare call would answer `true` on the server and `false` when it hydrates on
 * an insecure origin, which is a hydration mismatch. `useSyncExternalStore`'s
 * third argument is the server snapshot, and pinning it to `true` makes the
 * server render the ordinary surface (scope does not resolve server-side
 * either) and lets the client correct it on the first commit.
 *
 * `subscribe` is a no-op that returns a no-op: WebCrypto cannot appear or
 * vanish without a page load, so there is no change to subscribe TO. The hook
 * exists for the server-snapshot seam, not for a live value.
 *
 * DELIBERATELY SESSION-INDEPENDENT. The store ratchet in
 * `session-lifecycle.test.ts` lists this file because it uses
 * `useSyncExternalStore`, but there is nothing here for `resetClientCache()` to
 * clear: it holds no state of its own and answers a property of the ORIGIN, not
 * of the signed-in operator. The answer is the same before and after sign-out.
 */

import * as React from "react";

import { isWebCryptoAvailable } from "@/lib/secure-context";

/** Never fires — see the file header. */
function subscribe(): () => void {
  return () => {};
}

/** The server always has WebCrypto; only a browser can be insecure. */
function serverSnapshot(): boolean {
  return true;
}

export function useWebCryptoAvailable(): boolean {
  return React.useSyncExternalStore(subscribe, isWebCryptoAvailable, serverSnapshot);
}
