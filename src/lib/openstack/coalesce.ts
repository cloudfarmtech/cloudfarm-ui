/**
 * coalesce.ts — collapse identical reads that are already in flight.
 *
 * The Overview mounts every resource row at once, and several list hooks build
 * an id→name JOIN map by calling another service's list function inside their
 * own `queryFn` — `use-backups` and `use-snapshots` both reach for
 * `listVolumes()`, and `use-volumes` and `use-images` for `listSnapshots()`,
 * for instance. Those calls sit under different query keys, so TanStack Query
 * cannot see that they are the same read: without this, one visit to `/`
 * issues `volumes/detail` and `snapshots/detail` more than once, all inside
 * one short burst.
 *
 * This collapses that burst and nothing else. The promise is remembered only
 * while it is in flight and dropped the moment it settles, so:
 *
 *  - a later call always issues a fresh request — no cache, no staleness, and
 *    the always-on transition polls keep their own cadence;
 *  - each caller keeps its OWN query entry, error state and fallback. That
 *    matters: `ResourcesPanel` requires eighteen independent queries to fail
 *    independently, and sharing one TanStack cache entry between them (via
 *    `queryClient.fetchQuery`) would have made a failed JOIN in the backups row
 *    flip the SERVERS row to an error it never had.
 *
 * Callers share one response OBJECT, so a consumer must not mutate what it gets
 * back. Every join site today reads it into a `Map` and leaves it alone.
 *
 * Which reads are coalesced: a read is coalesced when two or more hooks use it
 * as a JOIN SOURCE in the same burst — the Overview mount is the burst that
 * matters. Being some surface's primary read as well does not exclude it:
 * `listVolumes`, `listSnapshots`, `listPorts`, `listNetworks` and
 * `listRouters` are each both. A read that only one hook joins against is not
 * coalesced, and no read joins the coalesced set outside this rule.
 *
 * The instance name joins add a short-lived cache on top: they read
 * `GET /servers` through the server directory (`@/lib/server-directory`), one
 * TanStack entry under its own key with a 30-second `staleTime`, so repeat
 * polls inside that window cost no request at all. That entry is shared only
 * by the join callers, never by the Servers list, so the independence above
 * holds: a failed directory read rejects the callers that asked for it, each
 * applies its own fallback, and the SERVERS row never sees it. `listServers`
 * itself stays coalesced.
 */
import { apiFetch, type ApiRequestOptions } from "@/lib/api";

const inFlight = new Map<string, Promise<unknown>>();

/**
 * Run `read`, or join the identical read already running under `key`.
 *
 * `key` must identify the request completely — the resolved URL is what every
 * caller here passes, since it already carries the service base and the query
 * string.
 */
export function coalesce<T>(key: string, read: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(key) as Promise<T> | undefined;
  if (existing) return existing;

  const started = read();
  inFlight.set(key, started);
  // `then(clear, clear)` rather than `finally`: it handles the rejection on
  // THIS derived promise, so a failed read cannot surface as an unhandled
  // rejection. The promise handed to callers is still `started`, so each of
  // them sees the failure and applies its own fallback.
  const clear = () => {
    if (inFlight.get(key) === started) inFlight.delete(key);
  };
  void started.then(clear, clear);
  return started;
}

/**
 * `apiFetch(url, options)`, coalesced under `url`. The resolved URL carries the
 * service base and the query string, so it identifies the request completely;
 * the options must not vary for one URL. The arguments reach `apiFetch` exactly
 * as given.
 */
export function coalescedFetch<T>(
  url: string,
  ...options: [ApiRequestOptions?]
): Promise<T> {
  return coalesce(url, () => apiFetch<T>(url, ...options));
}

/** Test-only: drop any remembered in-flight read. */
export function resetCoalesceForTests(): void {
  inFlight.clear();
}
