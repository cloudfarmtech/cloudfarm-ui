"use client";

/**
 * use-databases.ts — TanStack Query hook backing the Managed Database (Trove)
 * list screen (`/databases`).
 *
 * Transport: DIRECT to Trove via the proxy + X-Auth-Token, through
 * `troveBase()` (project id in the path — see `catalog.ts`).
 *
 * PRIMARY read is `GET /instances/detail`, not the bare index — see
 * `trove.listInstances()` for why. The one consequence for this hook: a list
 * row has `volume.size` but never `volume.used`, so there is no fill-level
 * column (the detail page owns that field).
 *
 * SECOND read is the flavor catalogue, joined client-side. The instance record
 * carries `flavor.id` and no name at all, so without this join
 * every row's size column would render a bare uuid. One shared
 * `GET /flavors` per project beats an N+1 `GET /flavors/{id}` fan-out, and the
 * catalogue is effectively static, so it sits under its own query key and is
 * not re-pulled by the 5s transitional poll.
 *
 * The join keys off `str_id`, NEVER `id`: `FlavorView` sets `id` to an integer
 * and to `null` whenever the Nova flavor id isn't a plain integer, which is
 * the case for every UUID-id flavor. Keying off `id` silently blanks those
 * rows.
 *
 * A failed flavor read degrades to the raw id label rather than failing the
 * list — same rule the detail hook applies to its own flavor sub-read.
 *
 * Polling: refetches every 5s while ANY visible instance is in a transitional
 * status (via `isTroveTransitional`) — mirrors the detail hook's
 * poll, widened from one instance to the collection.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import * as trove from "@/lib/openstack/trove";
import { isTroveTransitional } from "@/app/[type]/_components/database-config";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";
import { resolveRefetchInterval } from "@/lib/transition-refetch";

export type DatabaseRole = "standalone" | "primary" | "replica";

export interface DatabaseRow {
  id: string;
  name: string;
  status: string;
  /** `""` for the whole duration of every transition — render the second chip
   *  only when non-empty. */
  operatingStatus: string;
  /** `datastore.type` + `datastore.version` as ONE value (two fields would be
   *  noise). */
  datastoreLabel: string;
  /** The flavor's own name, or the raw id when the catalogue read failed or the
   *  id has no match. The whole of the list's Flavor cell, and what it sorts on.
   *
   *  A flavor reads the same on every list: its bare name. The specs are in the
   *  flavor dialog the cell opens, and `/databases/[id]` builds its own from its
   *  own single-flavor read (`databases-detail-view.ts`), never from this row. */
  flavorName: string;
  /** GB. `null` when the instance has no volume. */
  volumeSize: number | null;
  /** `hostname` supersedes `addresses` when DNS support is on; otherwise this
   *  is the first address. */
  address: string;
  isPublic: boolean;
  role: DatabaseRole;
  /** Attached configuration group. The detail serializer ships the group's
   *  NAME and ID inline on every collection row, so neither costs an extra
   *  call — the id is the Configuration column's cross-link target. */
  configurationName: string | null;
  configurationId: string | null;
  created: string;
}

/** What to CALL an instance's flavor: its catalogue name, or the raw id when the
 *  join found nothing — never a blank cell. The specs are not part of the row;
 *  `databases-detail-view.ts` builds its own, from its own read. */
function flavorNameOf(
  flavor: trove.TroveFlavor | undefined,
  fallbackId: string | null,
): string {
  return flavor ? flavor.name : (fallbackId ?? "—");
}

function role(instance: trove.TroveInstance): DatabaseRole {
  if (instance.replica_of) return "replica";
  if (instance.replicas && instance.replicas.length > 0) return "primary";
  return "standalone";
}

/** Build the `str_id` → flavor map the row mapper joins against. */
export function flavorMap(flavors: trove.TroveFlavor[]): Map<string, trove.TroveFlavor> {
  return new Map(flavors.map((f) => [f.str_id, f]));
}

export function toDatabaseRow(
  instance: trove.TroveInstance,
  flavors: Map<string, trove.TroveFlavor>,
): DatabaseRow {
  const flavorId = instance.flavor?.id ?? null;
  const flavor = flavorId ? flavors.get(flavorId) : undefined;
  const flavorName = flavorNameOf(flavor, flavorId);
  return {
    id: instance.id,
    name: instance.name,
    status: instance.status,
    operatingStatus: instance.operating_status ?? "",
    datastoreLabel: `${instance.datastore.type} ${instance.datastore.version}`.trim(),
    flavorName,
    volumeSize: instance.volume?.size ?? null,
    address: instance.hostname ?? instance.addresses?.[0]?.address ?? "",
    isPublic: instance.access?.is_public ?? false,
    role: role(instance),
    configurationName: instance.configuration?.name ?? null,
    configurationId: instance.configuration?.id ?? null,
    created: instance.created,
  };
}

export interface UseDatabaseListResult {
  rows: DatabaseRow[];
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
  /** Epoch ms of the last successful instances read — drives the toolbar's "Updated" stamp. */
  dataUpdatedAt: number;
}

export function useDatabaseList(
  autoRefreshMs: number | null = null,
): UseDatabaseListResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null;

  const instancesQuery = useQuery({
    queryKey: qk.databases.list(projectId, region),
    enabled,
    refetchOnMount: "always",
    refetchInterval: (q) => {
      const data = q.state.data as trove.TroveInstance[] | undefined;
      return resolveRefetchInterval(
        data?.some((i) => isTroveTransitional(i.status)) ?? false,
        5000,
        autoRefreshMs,
      );
    },
    queryFn: async () => (await trove.listInstances()).instances,
  });

  const flavorsQuery = useQuery({
    queryKey: qk.databases.flavors(projectId, region),
    enabled,
    queryFn: async () => {
      try {
        return (await trove.listFlavors()).flavors;
      } catch {
        // Degrade to raw-id labels; a flavor-catalogue outage must not blank
        // the whole list.
        return [] as trove.TroveFlavor[];
      }
    },
  });

  const flavors = useMemo(() => flavorMap(flavorsQuery.data ?? []), [flavorsQuery.data]);
  const rows = useMemo(
    () => (instancesQuery.data ?? []).map((i) => toDatabaseRow(i, flavors)),
    [instancesQuery.data, flavors],
  );

  return {
    rows,
    // Only the instances read gates the list. The flavor read is a label
    // enrichment that already degrades on its own, so waiting on it would
    // hold an otherwise-renderable list behind a non-essential call.
    isLoading: instancesQuery.isLoading || (enabled && instancesQuery.isPending),
    isError: instancesQuery.isError,
    error: instancesQuery.error,
    refetch: () => {
      void instancesQuery.refetch();
      void flavorsQuery.refetch();
    },
    dataUpdatedAt: instancesQuery.dataUpdatedAt,
  };
}
