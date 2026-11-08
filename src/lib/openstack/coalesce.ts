/**
 * coalesce.ts — collapse identical reads that are already in flight.
 *
 * The Overview mounts every resource row at once, and several list hooks build
 * an id→name JOIN map by calling another service's list function directly
 * inside their own `queryFn` — `use-backups`, `use-snapshots`, `use-images`,
 * `use-floating-ips` and `use-server-groups` all reach for `listServers()`,
 * for instance. Those calls sit under different query keys, so TanStack Query
 * cannot see that they are the same read: without this, one visit to `/`
 * issues `GET /servers/detail` several times over, and `volumes/detail` and
 * `snapshots/detail` more than once, all inside one short burst.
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
 */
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

/** Test-only: drop any remembered in-flight read. */
export function resetCoalesceForTests(): void {
  inFlight.clear();
}
