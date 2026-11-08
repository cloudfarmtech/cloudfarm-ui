"use client";

import * as React from "react";

import { getSession, renewSession } from "@/lib/auth";
import { msUntilRenewal, retryDelayMs } from "@/lib/session-renewal";
import { abortOnSignOut, isSigningOut } from "@/lib/sign-out-state";

/**
 * Keep the skyline session alive for as long as the console is open.
 *
 * The `session` cookie every authenticated `/api/v1/*` route is checked against
 * expires sixty minutes after sign-in, while the keystone token behind it lasts
 * twelve hours. Without a renewal the shorter clock wins and the operator is
 * signed out mid-task an hour in. This re-fetches the profile a few minutes before
 * `exp`, which re-issues the cookie — the same mechanism skyline's own console
 * uses.
 *
 * Mounted ONCE, in `ConsoleShell`. Renewal is unconditional while the console is
 * open: an idle tab therefore stays authenticated up to the keystone token's
 * twelve-hour ceiling rather than lapsing at sixty minutes.
 *
 * Two things the timer alone would get wrong:
 *
 *  - **A hidden tab's timer is throttled.** Browsers clamp timers in background
 *    tabs, which is exactly the case this exists for. So the schedule is also
 *    re-evaluated whenever the tab becomes visible or regains focus, reading the
 *    clock rather than trusting that the timeout fired on time.
 *  - **Renewals must not stack.** A visibility flip during an in-flight renewal
 *    would otherwise fire a second one, so a single in-flight guard holds.
 *  - **A renewal must not outlive a sign-out.** The token lives in a cookie
 *    the server mints, so a renewal that lands after logout cleared it re-mints
 *    it — see `run()`. Every entry point here is gated on `isSigningOut()`.
 *  - **A renewal that did not advance `exp` must not re-fire.** `msUntilRenewal`
 *    returns 0 once the lead window is open, so a successful renewal that came
 *    back without a strictly later, usable `exp` would otherwise re-arm at
 *    0ms, run again, succeed again, and repeat for the rest of the session —
 *    a request storm, not a retry loop, because these calls succeed. `run()`
 *    latches `inert` (see below) instead of rescheduling, and `schedule()`
 *    refuses to re-arm while it is set. The latch cannot outlive a session
 *    that has genuinely moved on: `ProjectSwitcher` follows its
 *    `persistSession(profile)` call with `window.location.assign("/")` — a
 *    full reload (`src/components/console/ProjectSwitcher.tsx`) that
 *    re-mounts this hook and discards the latch along with the rest of the
 *    closure. Standing down does not change when the operator is signed out:
 *    the session simply lapses into the existing expiry path — an
 *    authenticated request eventually answers 401, `apiFetch` calls
 *    `handleSessionExpired()`, and the operator lands on `/login?expired=1`.
 *    This only removes the request storm that would otherwise run in front of that.
 *
 * A failed renewal retries on the `session-renewal` backoff and then stops. It
 * never signs anyone out itself: a 401 means the session is already gone and
 * `apiFetch` has handled it through `handleSessionExpired()`, and if the retries
 * run out the session simply lapses into that same existing path.
 */
export function useSessionRenewal(): void {
  React.useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    /** 0 while the last renewal succeeded; counts the consecutive failures. */
    let failures = 0;
    /**
     * True once a renewal has proven inert (see `run()`). A plain latch, not
     * a value comparison: within one mount, `renewSession` is the only thing
     * that can write a later `exp` into the snapshot after mount time — the
     * other `persistSession` call sites either precede this mount (`login`,
     * and `establishSession` in `session-lifecycle.ts`) or immediately reload
     * the page (`switchProject`, through `ProjectSwitcher`) — so a value
     * comparison has nothing to buy here. A genuinely new session does
     * not need the latch to clear itself either: `ProjectSwitcher` reloads
     * the page after persisting the new snapshot, which re-mounts this hook
     * and discards this closure, latch included.
     */
    let inert = false;

    /**
     * Whether `exp` is something `msUntilRenewal` can actually schedule
     * against. `getSession()` is a blind `JSON.parse` with no validation, and
     * `persistSession` writes `exp: profile.exp` — `JSON.stringify` drops the
     * key entirely when that is `undefined`, and a `Profile` that comes back
     * with `exp: null` round-trips as `null`. So `exp` can be absent or null
     * at runtime despite `StoredSession`'s `exp: number` type. `Number.isFinite`
     * alone would answer this — it rejects `undefined`, `null` and `NaN`
     * without coercion, and its lib signature takes `unknown`. The `typeof`
     * is kept as defensive narrowing for a snapshot hand-edited into a
     * non-number, not because anything requires it.
     */
    const isUsableExp = (value: number | undefined): value is number =>
      typeof value === "number" && Number.isFinite(value);

    const clear = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };

    /** Re-arm from whatever the stored snapshot now says, or stand down. */
    const schedule = () => {
      if (cancelled || inFlight || isSigningOut() || inert) return;
      clear();
      const session = getSession();
      if (!session) return;
      timer = setTimeout(run, msUntilRenewal(session.exp, Date.now()));
    };

    const run = async () => {
      // `isSigningOut()`, not just `cancelled`: this timer is a bare
      // `setTimeout` that lives until `ConsoleShell` unmounts, which happens
      // only AFTER `endSession()` has resolved — so `cancelled` is still false
      // throughout sign-out, and `cancelClientQueries()` never reached this
      // (`session-lifecycle.ts` records exactly that). A renewal fired in that
      // window answers 200 with a fresh `Set-Cookie` that lands after logout's
      // `Max-Age=0` one — same name, same path, and the browser keeps the last:
      // the UI sits on /login while the browser holds a live token cookie.
      if (cancelled || inFlight || isSigningOut()) return;
      inFlight = true;
      // Registered so `markSigningOut()` can abort it. The post-await check
      // below cannot help with the cookie: the browser applies `Set-Cookie` on
      // arrival regardless of what this function then decides, so the response
      // has to not arrive.
      const controller = new AbortController();
      const unregister = abortOnSignOut(controller);
      // Captured BEFORE the await: `renewSession` calls `persistSession`
      // internally, so by the time it resolves the stored snapshot already
      // holds the new value, and reading it only afterwards would compare a
      // number to itself.
      const priorExp = getSession()?.exp;
      try {
        await renewSession(controller.signal);
        // Checked AGAIN on the way out: sign-out can begin while this request
        // is in flight, and rescheduling then re-arms the timer that was just
        // stood down.
        if (isSigningOut()) {
          inFlight = false;
          return;
        }
        failures = 0;
        const nextExp = getSession()?.exp;
        // Inert unless this renewal produced a usable `exp` that is strictly
        // later than a usable prior one. Two things that are NOT inert:
        // `nextExp` usable but `priorExp` was not (the renewal just repaired
        // an unset/null snapshot — real progress), and of course a genuine
        // advance. What IS inert: a usable `nextExp` that failed to beat a
        // usable `priorExp`, AND a renewal that came back with `nextExp`
        // still unusable — the latter matters so the loop still stops after
        // exactly one attempt instead of spinning forever on a snapshot that
        // never becomes schedulable.
        inert = !isUsableExp(nextExp) || (isUsableExp(priorExp) && nextExp <= priorExp);
      } catch {
        // Deliberately silent. See the header: a 401 has already signed out, and
        // anything else is a blip this retries without telling the operator
        // about a clock they never knew was running.
        failures += 1;
        const delay = retryDelayMs(failures);
        inFlight = false;
        if (cancelled || isSigningOut() || delay === null) return;
        clear();
        timer = setTimeout(run, delay);
        return;
      } finally {
        unregister();
        if (failures === 0) inFlight = false;
      }
      if (!inert) schedule();
    };

    /** A tab returning to the foreground checks the clock itself. */
    const recheck = () => {
      if (cancelled || inFlight || isSigningOut()) return;
      if (document.visibilityState === "hidden") return;
      schedule();
    };

    schedule();
    document.addEventListener("visibilitychange", recheck);
    window.addEventListener("focus", recheck);

    return () => {
      cancelled = true;
      clear();
      document.removeEventListener("visibilitychange", recheck);
      window.removeEventListener("focus", recheck);
    };
  }, []);
}
