"use client";

/**
 * use-server-groups.ts — TanStack Query hook backing the Server Groups list
 * screen (`/server-groups`). Per `CONTRIBUTING.md, "API and transport"`, all server
 * state flows through TanStack Query; the component never calls `fetch` directly.
 *
 * Transport: there is NO skyline `/extension/*`
 * endpoint for server groups — the list goes DIRECT to Nova via the proxy +
 * X-Auth-Token (`GET /os-server-groups`) at the module's pinned microversion
 * 2.79 (the version where `policy` is a single string and `rules` carries the
 * anti-affinity tuning knob).
 *
 * Member name-join: a server group carries only member instance UUIDs. To render
 * names in the View dialog we fetch the Nova server list ONCE alongside the
 * groups (member quota is ~10, so the join is cheap) and build an id→name map.
 * The map is returned as `servers` and consumed by the View dialog; on a join
 * miss the dialog falls back to the raw UUID (never a fabricated name).
 *
 * Scoping: the query key includes the active project + region (shared `useScope`)
 * so switching project / region re-keys and re-fetches the rows.
 */

import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { listServerGroups, type ServerGroup } from "@/lib/openstack/nova";
import { useScope } from "@/hooks/use-overview";
import { fetchServerDirectory } from "@/lib/server-directory";
import { qk } from "@/lib/query-keys";
import type { ServerGroupRow } from "@/app/[type]/_components/server-group-config";
import type { ServerGroupPolicy } from "@/app/[type]/_components/server-group-cells";
import { autoRefetch } from "@/lib/transition-refetch";

/**
 * Project a Nova `ServerGroup` (MV 2.79) onto the list `ServerGroupRow`:
 *   - `max` = `rules.max_server_per_host` ?? null (anti-affinity tuning; null =
 *     Nova default — never fabricated)
 *   - `members` kept as raw instance UUIDs (the View dialog resolves names via
 *     the id→name map, falling back to the raw UUID on a miss)
 *   - `project` / `user` only meaningful in the admin / all-users context
 * Pure — exported for unit tests.
 */
export function toServerGroupRow(sg: ServerGroup): ServerGroupRow {
  return {
    id: sg.id,
    name: sg.name,
    policy: sg.policy as ServerGroupPolicy,
    max: sg.rules?.max_server_per_host ?? null,
    project: sg.project_id ?? "",
    user: sg.user_id ?? "",
    members: sg.members ?? [],
  };
}

export interface UseServerGroupListResult {
  rows: ServerGroupRow[];
  /** Instance id→name directory for the View dialog member name-join. A missing
   *  key is the unresolved case — the dialog renders the raw UUID. */
  servers: Record<string, string>;
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  dataUpdatedAt: number;
}

/**
 * Drives the Server Groups list. Fetches the Nova `os-server-groups` list and
 * the server list (for the member name-join) in parallel, maps each group onto
 * the row shape the config/client expects, and exposes loading / error flags
 * plus a `refetch` for the toolbar Refresh button and the error-state Retry.
 */
export function useServerGroupList(
  autoRefreshMs: number | null = null,
): UseServerGroupListResult {
  const { projectId, region } = useScope();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: qk.serverGroups.list(projectId, region),
    enabled: projectId != null,
    refetchOnMount: "always",
    refetchInterval: autoRefetch(autoRefreshMs),
    queryFn: async () => {
      const [sgRes, srvRes] = await Promise.all([
        listServerGroups(),
        fetchServerDirectory(queryClient, { projectId, region }),
      ]);
      const servers: Record<string, string> = {};
      for (const s of srvRes.servers ?? []) servers[s.id] = s.name;
      return { groups: sgRes.server_groups ?? [], servers };
    },
  });

  const rows = useMemo(
    () => (query.data?.groups ?? []).map(toServerGroupRow),
    [query.data],
  );
  const servers = useMemo(() => query.data?.servers ?? {}, [query.data]);

  return {
    rows,
    servers,
    isLoading:
      query.isLoading || (projectId != null && query.isPending && !query.data),
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
    dataUpdatedAt: query.dataUpdatedAt,
  };
}
