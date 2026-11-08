/**
 * sign-out-state.ts — "a sign-out is in progress in this tab" as one bit.
 *
 * WHY THIS EXISTS. `endSession()` ends the SERVER session, so between the
 * moment the server destroys it and the moment the tab actually leaves for
 * /login, anything still talking to `/api/v1/*` comes back 401 — and an
 * authenticated 401 is exactly what `handleSessionExpired()` reads as an
 * expired token. The operator would be told "Your session expired. Please sign
 * in again." one step after pressing Sign out.
 *
 * Cancelling queries does NOT prevent this. No `queryFn` under `src/` consumes
 * the `signal` TanStack hands it (see `use-server-param-actions.ts`), so
 * `cancelQueries()` stops retries and cache writes but never the HTTP request
 * already on the wire. And the reliable trigger is not a query at all:
 * `use-session-renewal.ts` is a raw `setTimeout` calling `renewSession()`
 * directly, and its timer lives until `ConsoleShell` unmounts — which happens
 * only after `endSession()` has resolved. So the suppression has to be
 * explicit, on the 401 handler's side.
 *
 * WHY ITS OWN MODULE. `session-expiry.ts` is the reader and
 * `session-lifecycle.ts` is the writer, and `session-lifecycle` already reaches
 * `session-expiry` transitively (`session-lifecycle` → `auth` → `api` →
 * `session-expiry`). Having `session-expiry` import `session-lifecycle` back
 * would close that loop, so the bit lives here instead, in a module that
 * imports nothing.
 *
 * WHY NOT `session-expiry`'s EXISTING `handling` LATCH. That latch is never
 * reset, because the only thing that follows it is a hard navigation. Sign-out
 * is a soft `router.push` in the same JS context, so arming `handling` from
 * sign-out would leave it armed for the life of the tab and swallow a genuine
 * expiry after the user signed back in. A separate bit, cleared by
 * `establishSession()`, is the shape that works.
 */

let signingOut = false;

/**
 * Requests that must not be allowed to COMPLETE once sign-out begins.
 *
 * Checking `isSigningOut()` after an `await` is not enough for anything that
 * carries a `Set-Cookie`. The browser applies a response's cookies when the
 * response arrives, whatever the JS that awaited it then decides — so a
 * renewal already on the wire at sign-out lands a fresh `cloudfarm.token`
 * AFTER logout's `Max-Age=0` one. Same name, same path, and the browser keeps
 * the last: the UI sits on /login while a live token cookie remains. The only
 * thing that prevents it is not receiving the response at all.
 */
const abortables = new Set<AbortController>();

/** Register a controller to be aborted if sign-out starts. Returns the undo. */
export function abortOnSignOut(controller: AbortController): () => void {
  if (signingOut) {
    controller.abort();
    return () => {};
  }
  abortables.add(controller);
  return () => abortables.delete(controller);
}

/** Called by `endSession()` before it touches the server. */
export function markSigningOut(): void {
  signingOut = true;
  for (const controller of abortables) controller.abort();
  abortables.clear();
}

/**
 * Called by `establishSession()`: a new identity in this tab must get genuine
 * expiry handling again.
 */
export function clearSigningOut(): void {
  signingOut = false;
}

/** True from the start of `endSession()` until a new session is established. */
export function isSigningOut(): boolean {
  return signingOut;
}
