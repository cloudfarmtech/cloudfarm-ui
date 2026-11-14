/**
 * server-directory.ts — the short-lived instance id→name directory behind every
 * cross-resource NAME JOIN.
 *
 * Volumes, backups, snapshots, images, floating IPs, server groups, ports and
 * the instance pickers all carry only a server id and resolve its name from
 * `GET /servers` (`nova.listServers`). Each of those hooks keeps its own query
 * and its own polling timer, so reading the list inside every `queryFn` meant
 * one `GET /servers` per hook per poll. They read it through here instead: one
 * cached entry per project + region, fresh for `STALE.short`, so N callers
 * inside that window share ONE network read.
 *
 * The entry has its OWN key (`qk.serverDirectory.scoped`), never the Servers
 * list key. A failed directory read rejects only the callers that asked for it,
 * and each of them applies its own fallback exactly as before — the raw id, an
 * empty picker, or (server groups) its own error state. The Servers list keeps
 * its own query and its own error state; see `@/lib/openstack/coalesce`.
 *
 * `retry: false`: the caller's query owns retry. A directory failure is
 * swallowed by most callers, so an inner retry would only add latency to a
 * read the caller has already decided to degrade.
 *
 * The directory is invalidated where the set of instances changes: create
 * (`use-create-server`) and delete (`use-server-actions`,
 * `use-bulk-server-actions`). An invalidation also covers a read already in
 * flight: that read started before the change, so its answer is never cached —
 * the directory reads again before resolving (`READ_ATTEMPTS`). The in-flight
 * read is not cancelled, because cancelling would reject every caller waiting
 * on it and drop their names to the id fallback for that tick. Nothing in the product renames an instance: the
 * rebuild action never sends Nova's optional `name`.
 *
 * Callers share one response object and must not mutate it.
 */
import type { QueryClient } from "@tanstack/react-query";

import { getServer, listServers, type Server } from "@/lib/openstack/nova";
import { qk, STALE } from "@/lib/query-keys";

export type ServerDirectory = { servers: Array<Pick<Server, "id" | "name">> };

export interface ServerDirectoryScope {
  projectId: string | null;
  region: string | null;
}

/** How long one directory read serves every join caller. */
export const SERVER_DIRECTORY_STALE_MS = STALE.short;

/** Reads one directory fill may make when invalidations keep landing while it
 *  is in flight; the last answer is kept either way. */
const READ_ATTEMPTS = 3;

/** Invalidation count per client — a read compares it before and after. */
const epochs = new WeakMap<QueryClient, number>();
const epochOf = (qc: QueryClient) => epochs.get(qc) ?? 0;

/**
 * Every server in the project as `{ id, name }`, read once per
 * `SERVER_DIRECTORY_STALE_MS` per project + region and shared by every caller
 * in that window. Rejects when the read fails; the caller applies its own
 * fallback.
 */
export function fetchServerDirectory(
  queryClient: QueryClient,
  scope: ServerDirectoryScope,
): Promise<ServerDirectory> {
  return queryClient.fetchQuery({
    queryKey: qk.serverDirectory.scoped(scope.projectId, scope.region),
    queryFn: async () => {
      let directory: ServerDirectory | undefined;
      for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
        const started = epochOf(queryClient);
        directory = await listServers();
        if (epochOf(queryClient) === started) break;
      }
      return directory!;
    },
    staleTime: SERVER_DIRECTORY_STALE_MS,
    retry: false,
  });
}

/** id → display name (the trimmed name, or the id when Nova returned none). */
export function serverNameMap(directory: ServerDirectory): Map<string, string> {
  const map = new Map<string, string>();
  for (const s of directory.servers ?? []) {
    if (s.id) map.set(s.id, s.name?.trim() || s.id);
  }
  return map;
}

/**
 * Display names for a set of instance ids: every id the directory holds is
 * named from it, and only the ids it does not hold — an instance outside this
 * project's `GET /servers`, which an admin token still sees ports of — are read
 * one by one via `GET /servers/{id}`. Best-effort throughout: a failed
 * directory read sends every id down the per-id path, and a failed per-id read
 * leaves that id out, so the caller falls back to the id.
 */
export async function resolveServerNames(
  queryClient: QueryClient,
  scope: ServerDirectoryScope,
  ids: ReadonlySet<string>,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (ids.size === 0) return out;

  const names = await fetchServerDirectory(queryClient, scope).then(
    serverNameMap,
    () => new Map<string, string>(),
  );
  const missing: string[] = [];
  for (const id of ids) {
    const name = names.get(id);
    if (name) out[id] = name;
    else missing.push(id);
  }

  await Promise.all(
    missing.map((id) =>
      getServer(id).then(
        (r) => {
          out[id] = r.server.name?.trim() || id;
        },
        () => {},
      ),
    ),
  );
  return out;
}

/** Mark every scoped directory stale so the next join read refetches it, and
 *  make a read already in flight read again before it resolves. */
export function invalidateServerDirectory(queryClient: QueryClient): Promise<void> {
  epochs.set(queryClient, epochOf(queryClient) + 1);
  return queryClient.invalidateQueries({ queryKey: qk.serverDirectory.all });
}
