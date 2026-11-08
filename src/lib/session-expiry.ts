/**
 * session-expiry.ts — global "the keystone token expired" handler.
 *
 * When an AUTHENTICATED request comes back 401 mid-session, the scoped keystone
 * token has expired or been revoked. The admin UI does not surface that as an
 * error — the user is simply signed out and sent back to the login page.
 *
 * `apiFetch` (api.ts) calls `handleSessionExpired()` on any authenticated 401.
 * It clears all local auth material and redirects to /login exactly once (a burst
 * of concurrent 401s from parallel queries collapses to a single redirect). A
 * 403 (forbidden — a real permission error) is NOT treated as expiry; only 401
 * triggers sign-out.
 *
 * The redirect is a hard navigation (`window.location.assign`) rather than the
 * Next router so it works from any context (detached tracked operations, plain
 * async runners) and guarantees a clean app state on the way to /login.
 */

import { clearSession, logout } from "./auth";
import { isSigningOut } from "./sign-out-state";

/** Query flag the login page reads to show a gentle "session expired" notice. */
export const EXPIRED_PARAM = "expired";

let handling = false;

/** Default browser redirect to the login page (skips if already there). */
function defaultRedirect(): void {
  if (typeof window === "undefined") return;
  if (window.location.pathname === "/login") return;
  // The hard navigation is the point (see the module header): this runs from plain
  // async contexts outside React, where `useRouter()` is unavailable and `redirect()`
  // is a render-phase API, and it must guarantee a clean app state on the way to /login.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- deliberate hard navigation, see above
  window.location.assign(`/login?${EXPIRED_PARAM}=1`);
}

/**
 * Sign the user out because the session expired: clear all auth material and
 * redirect to /login. Idempotent within a single page lifetime — repeated calls
 * (parallel 401s) clear once and redirect once.
 */
export function handleSessionExpired(): void {
  // A deliberate sign-out ends the server session, so every request still on
  // the wire — and the session-renewal timer, which is not a query and cannot
  // be cancelled — comes back 401 right afterwards. Those are not an expiry,
  // and treating them as one would hard-navigate the operator to
  // /login?expired=1 with "Your session expired" one step after they pressed
  // Sign out. See `sign-out-state.ts` for why cancellation cannot cover this.
  //
  // BEFORE `handling`, not after: arming the one-shot latch from a suppressed
  // call would swallow the next GENUINE expiry in this tab.
  if (isSigningOut()) return;
  if (handling) return;
  handling = true;
  // Best effort, deliberately not awaited: this function is synchronous and the
  // redirect below is a hard navigation, so there is nothing to await into. An
  // expired keystone token is not the same credential as the skyline session
  // cookie — the cookie may still be live, and only the server can end it.
  //
  // Whether skyline's cookie actually outlives the token depends on the
  // deployment. The call is cheap and correct either way.
  //
  // No `resetClientCache()` here: `defaultRedirect` is a hard navigation, which
  // discards the JS context and the singleton QueryClient with it.
  void logout().catch(() => {
    // Nothing to do. The page is already on its way to /login.
  });
  clearSession();
  defaultRedirect();
}
