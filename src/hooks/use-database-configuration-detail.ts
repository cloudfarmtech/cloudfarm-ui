"use client";

/**
 * use-database-configuration-detail.ts — TanStack Query hook backing the Trove
 * configuration-group detail screen (`/database-configurations/[id]`).
 *
 * Transport: DIRECT to Trove via the proxy + X-Auth-Token, through
 * `troveBase()` (project id in the path — see `catalog.ts`).
 *
 * PRIMARY read is `GET /configurations/{id}` — it drives pageState
 * (loading/not-found/error/ready), so that a primary-read failure renders the
 * full-page error rather than an identity header over a non-existent object. It is
 * also the ONLY read that carries `values` and `instance_count`; the collection route
 * behind `qk.databases.configurations` carries neither, which is why this hook does
 * not seed itself from the list cache.
 *
 * Two SUB-reads, each settled independently so one failure never blanks the
 * page:
 *   - `GET /configurations/{id}/instances` — the "Applied to" section. It is
 *     also the section a user consults before deleting, so its error state
 *     matters: an unknown attachment set is NOT an empty one.
 *   - `GET /datastores/versions/{version_id}/parameters` — the allowed-parameter
 *     catalogue, which ENRICHES the Parameters section with type/range/restart
 *     hints. A failure degrades those rows to bare name+value instead of
 *     hiding them, so it is deliberately not a section error.
 *
 * NO POLLING. A configuration group has no status, no task state and no fault
 * — there is nothing that can transition. The 5s transitional
 * poll `useDatabaseDetail` runs has no counterpart here.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as trove from "@/lib/openstack/trove";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";
import {
  assembleDatabaseConfigurationDetailView,
  type ConfigurationDetailReads,
  type DatabaseConfigurationDetailView,
  type PageState,
} from "@/app/[type]/[id]/_components/database-configuration-detail-view";
import type { SectionState, SectionStateMap } from "@/lib/async-state";

function subSectionState(q: {
  isError: boolean;
  isLoading: boolean;
  isFetching: boolean;
}): SectionState {
  if (q.isError) return "error";
  if (q.isLoading && q.isFetching) return "loading";
  return "ready";
}

export interface UseDatabaseConfigurationDetailResult {
  view: DatabaseConfigurationDetailView | null;
  /** The datastore version's full parameter catalogue — what the group MAY set,
   *  as opposed to `view.parameters`, which is what it DOES set. The add/edit
   *  dialog picks from this, so it is returned alongside the view rather than
   *  folded into it. Empty when the read failed or has not settled. */
  catalogue: trove.TroveVersionParameter[];
  /** The catalogue read is still in flight. Distinct from an empty catalogue:
   *  the picker must show its loading state, not "nothing to select" — a
   *  catalogue read is slow enough that the empty message would be on screen
   *  long enough to be read and believed. */
  catalogueLoading: boolean;
  /**
   * How many databases use this group, or `null` when that is not yet known.
   *
   * Gated on the instances read's own `isSuccess`, NOT on its section state.
   * `subSectionState` reports `"ready"` for a query that is merely `pending`
   * with `fetchStatus: "idle"` — which is exactly what `instancesQuery` looks
   * like for the frame after the primary read resolves and flips it to
   * `enabled`. Deriving the count from the section state therefore renders
   * "0 databases" for one frame before flipping to the real number, and a
   * fabricated `0` is the one value this screen must never show: it implies the
   * group is safe to delete when Trove will 400.
   *
   * Falls back to the primary read's `instance_count` while the sub-read is in
   * flight or has failed, and to `null` when neither is available.
   */
  appliedCount: number | null;
  pageState: PageState;
  sectionStates: SectionStateMap;
  refetch: () => void;
  retry: {
    instances: () => void;
  };
}

export function useDatabaseConfigurationDetail(
  id: string,
): UseDatabaseConfigurationDetailResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null && Boolean(id);

  const groupQuery = useQuery({
    queryKey: qk.databaseConfigurationDetail.detail(projectId, region, id),
    enabled,
    queryFn: async (): Promise<{
      notFound?: true;
      configuration?: trove.TroveConfiguration;
    }> => {
      try {
        return { configuration: (await trove.getConfiguration(id)).configuration };
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return { notFound: true };
        throw err;
      }
    },
  });

  const group = groupQuery.data?.configuration;

  /**
   * Which datastore version's parameter catalogue the Set-parameter picker
   * offers: **the group's OWN bound version**, always.
   *
   * A configuration group is bound to ONE datastore version at creation and the
   * binding is immutable; Trove validates every parameter write against THAT
   * version's catalogue, and catalogues differ per version. Offering any other
   * version's list means offering choices Trove answers with 422. The datastore's
   * `default_version_id` is not used: it is an unconstrained column on the
   * `datastores` table — nothing makes it reference a version OF that
   * datastore — so a misconfigured default would let one datastore's parameters
   * reach another datastore's group.
   */
  const versionId = group?.datastore_version_id ?? null;

  const instancesQuery = useQuery({
    queryKey: qk.databaseConfigurationDetail.instances(projectId, region, id),
    enabled: enabled && groupQuery.isSuccess && group != null,
    queryFn: () => trove.listConfigurationInstances(id),
  });

  const parametersQuery = useQuery({
    queryKey: qk.databaseConfigurationDetail.parameters(projectId, region, versionId),
    enabled: enabled && !!versionId,
    queryFn: async () => {
      try {
        return (await trove.listVersionParameters(versionId!)).parameters;
      } catch {
        // The catalogue only enriches — a failure leaves the stored values
        // rendered without type/range hints, and must never surface as a
        // section error over data that read fine.
        return [];
      }
    },
  });

  const catalogue = useMemo(
    () => new Map((parametersQuery.data ?? []).map((p) => [p.name, p])),
    [parametersQuery.data],
  );

  const view = useMemo(() => {
    if (!group) return null;
    const reads: ConfigurationDetailReads = {
      configuration: group,
      instances: instancesQuery.data?.instances ?? [],
      catalogue,
    };
    return assembleDatabaseConfigurationDetailView(reads);
  }, [group, instancesQuery.data, catalogue]);

  const isNotFound = groupQuery.isSuccess && groupQuery.data?.notFound === true;
  const pageState: PageState = !enabled
    ? "loading"
    : groupQuery.isLoading || groupQuery.isPending
      ? "loading"
      : isNotFound
        ? "not-found"
        : groupQuery.isError
          ? "error"
          : "ready";

  const sectionStates = useMemo<SectionStateMap>(
    () => ({ instances: subSectionState(instancesQuery) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberate: the memo reads only these query FIELDS, and depending on the query OBJECT would rebuild it on every render
    [instancesQuery.isError, instancesQuery.isLoading, instancesQuery.isFetching],
  );

  return {
    view,
    catalogue: parametersQuery.data ?? [],
    catalogueLoading: !!versionId && parametersQuery.isPending,
    appliedCount: instancesQuery.isSuccess
      ? (instancesQuery.data?.instances.length ?? null)
      : (group?.instance_count ?? null),
    pageState,
    sectionStates,
    refetch: () => {
      void groupQuery.refetch();
      void instancesQuery.refetch();
      void parametersQuery.refetch();
    },
    retry: {
      instances: () => void instancesQuery.refetch(),
    },
  };
}
