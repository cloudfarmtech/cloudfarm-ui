"use client";

/**
 * use-database-configurations.ts — TanStack Query hook backing the Trove
 * configuration-group list (`/database-configurations`).
 *
 * Transport: DIRECT to Trove via the proxy + X-Auth-Token, through
 * `troveBase()` (project id in the path — see `catalog.ts`).
 *
 * ONE read: `GET /configurations`, paged to exhaustion by
 * `trove.listConfigurations()`. No join and no second call — every field this
 * list renders is inline on the collection row.
 *
 * NO POLLING, deliberately. A configuration group has no status, no task state
 * and no fault: `ConfigurationView` serializes no lifecycle field of any kind.
 * There is nothing that can transition, so the 5s transitional poll
 * `useDatabaseList` runs has no counterpart here.
 *
 * Two fields the collection route does NOT carry: `values` (the parameter map)
 * and `instance_count`. Both exist only on `GET /configurations/{id}`. A column
 * built on `instance_count` would be permanently blank, which is why
 * "Applied to" is not read from it here; see `database-configuration-config`.
 *
 * The query key is `qk.databases.configurations`, shared with
 * the create form's group picker (`use-create-database.ts`). That sharing is
 * intentional and SHAPE-COMPATIBLE: both cache the bare `configurations` array,
 * so opening this list warms the picker and vice versa. The detail page's
 * attach-configuration dialog deliberately stays on its own key
 * (`["database-detail", "configuration-options", …]`) because it caches the
 * WRAPPER object — putting it on this key would make whichever mounted first
 * silently blank the other.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import * as trove from "@/lib/openstack/trove";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";
import { autoRefetch } from "@/lib/transition-refetch";

export interface DatabaseConfigurationRow {
  /** How many databases currently use this group, or `null` when the join has
   *  not settled or failed.
   *
   *  NEVER 0 for "unknown": Trove 400s a delete while a group is attached, so a
   *  fabricated zero would tell an operator the group is safe to remove when the
   *  API will refuse. `null` renders the miss dash; a real zero renders
   *  "Not in use". */
  appliedCount: number | null;
  id: string;
  name: string;
  /** `""` when the group carries no description — the cell renders the shared
   *  `—` fallback rather than an empty box. Trove allows null here. */
  description: string;
  /** `datastore_name` + `datastore_version_name` as ONE value ("MariaDB 11.4"),
   *  the same fusion `DatabaseRow.datastoreLabel` applies to an instance's
   *  `datastore.type`/`.version`. Two columns would be noise, and a field keeps
   *  the same slot across resources. */
  datastoreLabel: string;
  /** Kept split as well, because the two facets filter independently: the
   *  version string ("11.4") repeats across datastores, so a fused facet value
   *  cannot express "every PostgreSQL group". */
  datastoreName: string;
  datastoreVersion: string;
  /** NAIVE Trove datetimes, unparsed — `""` when absent. Every consumer must
   *  go through `toUtcDate` (`new Date` reads these as local time). */
  created: string;
  updated: string;
}

export function toDatabaseConfigurationRow(
  configuration: trove.TroveConfiguration,
  /** `configuration.id` -> attached-instance count, from the ONE shared
   *  `GET /instances` the databases list already makes. `null` while that read
   *  is unsettled or failed. */
  appliedCounts: Map<string, number> | null = null,
): DatabaseConfigurationRow {
  const datastoreName = configuration.datastore_name ?? "";
  const datastoreVersion = configuration.datastore_version_name ?? "";
  return {
    id: configuration.id,
    name: configuration.name,
    appliedCount: appliedCounts ? (appliedCounts.get(configuration.id) ?? 0) : null,
    description: configuration.description ?? "",
    datastoreLabel: `${datastoreName} ${datastoreVersion}`.trim(),
    datastoreName,
    datastoreVersion,
    created: configuration.created ?? "",
    updated: configuration.updated ?? "",
  };
}

export interface UseDatabaseConfigurationListResult {
  rows: DatabaseConfigurationRow[];
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
  /** Epoch ms of the last successful read — drives the toolbar's "Updated" stamp. */
  dataUpdatedAt: number;
}

export function useDatabaseConfigurationList(
  autoRefreshMs: number | null = null,
): UseDatabaseConfigurationListResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null;

  const query = useQuery({
    queryKey: qk.databases.configurations(projectId, region),
    enabled,
    refetchOnMount: "always",
    refetchInterval: autoRefetch(autoRefreshMs),
    queryFn: async () => (await trove.listConfigurations()).configurations,
  });

  /**
   * "Applied to" — ONE shared `GET /instances`, grouped client-side by
   * `configuration.id`. Not an N+1: this is the same read `/databases` makes,
   * on the same query key, so opening either list warms the other.
   *
   * The group side cannot answer this at all — `instance_count` exists only on
   * `GET /configurations/{id}`, so a column built on it would be permanently
   * blank. The join's semantics match Trove's own delete guard
   * (`configuration_id`, not deleted, project-scoped), so the number is honest,
   * with one known gap: `/instances` excludes clustered members while Trove's
   * guard counts them. Clusters are not surfaced by this product.
   *
   * A failure degrades to `null` — the miss dash — and never to 0.
   */
  const instancesQuery = useQuery({
    queryKey: qk.databases.list(projectId, region),
    enabled,
    queryFn: async () => (await trove.listInstances()).instances,
  });

  const appliedCounts = useMemo(() => {
    if (!instancesQuery.isSuccess || !instancesQuery.data) return null;
    const counts = new Map<string, number>();
    for (const instance of instancesQuery.data) {
      const id = instance.configuration?.id;
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [instancesQuery.isSuccess, instancesQuery.data]);

  const rows = useMemo(
    () => (query.data ?? []).map((c) => toDatabaseConfigurationRow(c, appliedCounts)),
    [query.data, appliedCounts],
  );

  return {
    rows,
    // Mirrors `useDatabaseList`: the `isPending` half keeps the skeleton up
    // while the project scope is still resolving (`enabled: false` leaves
    // `isLoading` false but `isPending` true), so a scope-less first paint
    // renders loading rather than briefly flashing the empty state.
    isLoading: query.isLoading || (enabled && query.isPending),
    isError: query.isError,
    error: query.error,
    refetch: () => void query.refetch(),
    dataUpdatedAt: query.dataUpdatedAt,
  };
}
