import type { Query } from "@tanstack/react-query";

/**
 * Compose a query's `refetchInterval` from the two independent mechanisms every
 * resource list runs:
 *
 *   1. transition-poll (always-on SAFETY NET): while a row is mid-operation,
 *      poll at `transitionMs`. This WINS regardless of the Auto setting — it is
 *      always <= the 10/30/60 s choices — so "Off" never disables it.
 *   2. fixed Auto interval (user opt-in via the toolbar's Auto control): poll at
 *      `autoRefreshMs` (10000/30000/60000), or `false` (no fixed refetch) when Off.
 *
 * Pure function of (anyTransitioning, transitionMs, autoRefreshMs).
 */
export function resolveRefetchInterval(
  anyTransitioning: boolean,
  transitionMs: number,
  autoRefreshMs: number | null,
): number | false {
  if (anyTransitioning) return transitionMs;
  return autoRefreshMs ?? false;
}

/**
 * Build a TanStack `refetchInterval` that polls at `intervalMs` while `predicate`
 * (a pure fn of the query's current data) is true, and otherwise falls back to the
 * toolbar's chosen Auto cadence (`autoRefreshMs`; null/omitted = Off = no polling).
 *
 * Passing the cadence through the QUERY — rather than a component-side
 * `setInterval` — is what keeps a single timer per list: TanStack owns it, swaps
 * it when the cadence changes, and clears it on unmount. See `ResourceListClient`.
 */
export function transitionRefetch<T>(
  predicate: (data: T | undefined) => boolean,
  intervalMs: number,
  autoRefreshMs: number | null = null,
): (query: Query<T, unknown, T>) => number | false {
  return (query) =>
    resolveRefetchInterval(predicate(query.state.data), intervalMs, autoRefreshMs);
}

/**
 * The `refetchInterval` for a list driven ONLY by the toolbar's Auto cadence:
 * poll at the chosen interval, and not at all when it is Off.
 *
 * This is the whole story for a resource whose rows have no in-flight lifecycle state (buckets, key
 * pairs, flavors, secrets, containers, security groups, server groups, configuration groups). It is
 * ALSO what floating IPs, load balancers and Magnum clusters use — those DO have lifecycle state
 * (DOWN→ACTIVE, PENDING_*, CREATE_IN_PROGRESS→CREATE_COMPLETE) but do not run an always-on
 * transition poll. A resource that should also poll itself regardless of the Auto setting uses
 * `transitionRefetch` instead.
 *
 * A disabled query (`enabled: false`) schedules no interval at all — see
 * `QueryObserver#shouldScheduleTimer` — so offering the control on a list whose
 * query is gated off (Certificates on an insecure origin) issues no requests.
 */
export function autoRefetch(autoRefreshMs: number | null): number | false {
  return autoRefreshMs ?? false;
}
