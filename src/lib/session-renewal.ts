/**
 * session-renewal.ts — when to re-fetch the skyline profile, as arithmetic.
 *
 * Skyline's login answers with two clocks: the keystone token is good for twelve
 * hours (`keystone_token_exp`), while the `session` cookie every authenticated
 * `/api/v1/*` route is checked against carries `exp` at sixty minutes. Without a
 * renewal the shorter clock wins and signs the operator out mid-task.
 *
 * Skyline runs a rolling session with a threshold: `GET /profile` re-issues the
 * `session` cookie only when it is already close to expiry, not on every call.
 *
 *   read seconds after login    -> no `Set-Cookie: session`, `exp` unchanged
 *   read inside the lead window -> `Set-Cookie: session`, and `exp` moves to a
 *   (where renewal runs)           fresh sixty minutes measured from the read;
 *                                  `keystone_token_exp` is untouched
 *
 * So a probe outside the threshold reads as "renewal is inert", which is wrong.
 *
 * This module owns only the scheduling decision — no timers, no React, no fetch
 * — so the arithmetic that decides "renew now / renew in N ms / stop retrying"
 * is testable on its own. `use-session-renewal.ts` owns the timer and the call.
 */

/**
 * How far ahead of `exp` a renewal fires.
 *
 * Wide enough that a slow round trip, a retry, and a briefly throttled timer all
 * still land inside the window; small enough that a renewal is not effectively a
 * second session. Five minutes of a sixty-minute cookie.
 */
export const RENEWAL_LEAD_MS = 5 * 60 * 1000;

/** Retry backoff for a renewal that failed for a reason other than 401. */
const RETRY_DELAYS_MS = [10 * 1000, 60 * 1000];

/**
 * Milliseconds until the renewal for a session expiring at `exp`.
 *
 * `exp` is the JWT claim: seconds since the epoch, not milliseconds. `now` is
 * `Date.now()`, in ms.
 *
 * Returns 0 — "renew now" — when the lead window is already open, when `exp` has
 * passed, and when `exp` is missing or unusable. That last case matters: a
 * session snapshot persisted before `exp` was stored would otherwise schedule
 * nothing and quietly restore the sign-out this module exists to prevent. A
 * renewal costs one request and repairs the snapshot, so erring toward "now" is
 * both safe and self-correcting.
 */
export function msUntilRenewal(exp: number | undefined, now: number): number {
  if (exp == null || !Number.isFinite(exp)) return 0;
  return Math.max(0, exp * 1000 - RENEWAL_LEAD_MS - now);
}

/**
 * Delay before retry number `attempt` (1-based), or `null` when the attempts are
 * spent.
 *
 * Only non-401 failures reach here — a 401 means the session is already gone and
 * `apiFetch` has signed out through `handleSessionExpired()`. So this covers a
 * network blip or a 5xx, where a couple of tries inside the lead window is worth
 * it. Past them the caller stops: the session lapses into the existing expiry
 * handling rather than spinning against a service that is not answering.
 */
export function retryDelayMs(attempt: number): number | null {
  return RETRY_DELAYS_MS[attempt - 1] ?? null;
}
