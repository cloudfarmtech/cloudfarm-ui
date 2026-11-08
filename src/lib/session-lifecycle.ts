/**
 * session-lifecycle.ts — the two things signing out has to do beyond emptying
 * localStorage, plus the one thing signing IN has to do so the outgoing
 * identity's rows cannot answer the incoming one's queries.
 *
 * WHY THIS EXISTS. `clearSession()` plus a soft navigation to /login leaves two
 * things behind:
 *
 *   1. The skyline session cookie, which is httpOnly — JavaScript cannot delete
 *      it, so only the server can end that session. `logout()` does this.
 *   2. The browser QueryClient, which is a module-level singleton and therefore
 *      survives a soft navigation. Its mutation cache holds the login
 *      mutation's `variables` (the password the user typed) and its `data`
 *      (the scoped profile — no keystone token in it; that lives only in the
 *      HttpOnly cookie the server set), and its query cache holds whatever the
 *      previous identity had loaded.
 *
 * The expiry path (session-expiry.ts) does a HARD navigation, which discards
 * the whole JS context — the cache cannot survive it, so it does not call
 * `resetClientCache()`. Its own gap is the server session, handled there.
 */

import { logout, persistSession, type Profile } from "./auth";
import { getQueryClient } from "./query-client";
import { useOperationsStore } from "./notifications/operations-store";
import { clearAllReconciling } from "./k8s-reconcile";
import { clearSigningOut, markSigningOut } from "./sign-out-state";
import { transfersStore } from "@/lib/transfers-store";

/**
 * Cancel every in-flight query.
 *
 * Split out of `resetClientCache()` so `endSession()` can call this alone,
 * before the server round-trip, instead of only after it. What that buys is
 * narrower than it looks, and worth being exact about:
 *
 *  - It DOES stop retries and prevent a response that is already on its way
 *    from being written back into a cache that is about to be emptied.
 *  - It does NOT stop the HTTP request. TanStack's `AbortController` reaches
 *    the wire only through the `signal` it hands `queryFn`, and no `queryFn`
 *    under `src/` consumes it (`grep -rn 'queryFn: ({ signal' src/` is empty;
 *    the same limitation is noted in `use-server-param-actions.ts`).
 *
 * So cancellation is NOT what keeps a post-logout 401 from becoming "your
 * session expired". The sign-out flag in `sign-out-state.ts` is — read by
 * `handleSessionExpired()`, and covering the renewal timer too, which is a
 * plain `setTimeout`, not a query.
 */
export function cancelClientQueries(): void {
  if (typeof window === "undefined") return;
  void getQueryClient().cancelQueries();
}

/**
 * Cancel anything in flight and empty both caches.
 *
 * `clear()` empties the query cache AND the mutation cache in one call — the
 * mutation cache is the half that holds credentials, so clearing only queries
 * would miss the point of this function.
 *
 * Cancellation comes first: an in-flight query that resolves after the clear
 * would write the previous identity's response back into a fresh cache. This
 * is the cancel-then-clear order that is correct for this function's other
 * caller (identity change) — `endSession()` additionally calls
 * `cancelClientQueries()` on its own, earlier, for the reason documented there.
 *
 * WHAT IS ACTUALLY ENFORCED. The store ratchet test in
 * `session-lifecycle.test.ts` ("accounts for every module-level store under
 * src/") covers exactly two shapes: a file importing a store-creating export
 * from `zustand`, and a file using `useSyncExternalStore`. A new store of
 * either shape fails that test until someone decides about it — clear it here,
 * or record at its definition that it is deliberately session-independent. It
 * is a ratchet over two known shapes, not a proof that nothing else survives a
 * soft navigation: a bare module-level `let` read through a custom hook would
 * still slip past it.
 */
export function resetClientCache(): void {
  if (typeof window === "undefined") return;
  cancelClientQueries();
  getQueryClient().clear();

  // The transfer tray is module-level state read through `useSyncExternalStore`
  // — not Zustand — and `TransferTrayHost` is mounted in the ROOT layout
  // (`app/providers.tsx`), so it renders on /login too. Left alone, the login
  // page would show the outgoing operator's file names and `bucket/prefix`, and
  // their uploads would keep running under credentials already sent.
  // `clearAll()` aborts and empties both.
  transfersStore.clearAll();

  // The Zustand stores outlive a soft navigation exactly as the QueryClient
  // does, so they are cleared here too. `operations` holds resource names and
  // verbatim backend fault messages; the k8s reconcile window holds cluster ids
  // AND mirrors itself into sessionStorage, so it must be cleared through the
  // module that owns that key rather than by removing a key from here.
  useOperationsStore.getState().clear();
  clearAllReconciling();
}

/**
 * End the session everywhere: server first, then every local trace.
 *
 * Never rejects. A failed server call still has to leave the browser signed
 * out — but the caller must not read a resolved promise as proof that the
 * server session is gone. It is not.
 */
export async function endSession(): Promise<void> {
  // FIRST, before anything can 401. Once the server destroys the session, every
  // request still on the wire comes back 401 with no `suppressAuthRedirect`,
  // and so does the session-renewal timer's `GET /profile` — which is a raw
  // `setTimeout` (`use-session-renewal.ts`), not a query, and whose timer lives
  // until `ConsoleShell` unmounts, i.e. after this function resolves. Any of
  // those would trip `handleSessionExpired()` (src/lib/api.ts) into a hard
  // navigation to /login?expired=1, telling the operator their session
  // "expired" one step after they pressed Sign out. This flag is what stops it.
  markSigningOut();
  // Then cancel: this stops retries and keeps a late response out of the cache,
  // but it does not abort the requests themselves — see `cancelClientQueries`.
  cancelClientQueries();
  try {
    await logout();
  } catch {
    // Swallowed on purpose: the local teardown below must happen either way.
    // `logout()` clears the stored session in its own `finally`.
  } finally {
    resetClientCache();
  }
}

/**
 * Land a fresh identity in the tab: reset first, then persist.
 *
 * This is the entry-side counterpart to `resetClientCache()`. Sign-out cannot
 * cover a tab that was never signed out — browser closed and reopened, a
 * shared machine, a session that lapsed into a soft state — and now has a
 * DIFFERENT user in it. Query keys (`src/lib/query-keys.ts`) carry project and
 * region but not user, so two people in the same project produce identical
 * keys, and the second can be shown the first one's rows until each refetch
 * lands. Clearing on every identity change makes that stale read impossible
 * instead of unlikely, at the cost of one refetch — re-keying every entry by
 * user is the deeper fix and is deliberately not this one.
 *
 * ORDER IS THE WHOLE POINT: `resetClientCache()` must run before
 * `persistSession()`. `LoginClient.tsx` calls this immediately before
 * `router.push("/")`, which is the point scoped queries start landing in the
 * cache — reset after that would wipe rows the NEW identity just fetched, and
 * a screen would flash an empty state right after sign-in. (`auth.ts`'s own
 * `login()`/`switchProject()` persist once already, before this runs; nothing
 * on `/login` reads a scoped query in between — `useRegions()` is the only
 * query mounted there and it is pre-auth — so there is no stale-read window
 * from that earlier persist. This call's ordering guarantee is about what
 * happens next, at the navigation this component controls.)
 */
export function establishSession(profile: Profile): void {
  // A new identity in this tab must get genuine expiry handling again. Sign-out
  // is a soft navigation, so the flag `endSession()` set is still in memory on
  // /login; leaving it set would silently swallow this identity's first real
  // session expiry.
  clearSigningOut();
  resetClientCache();
  persistSession(profile);
}
