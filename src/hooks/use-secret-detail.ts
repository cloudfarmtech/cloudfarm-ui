"use client";

/**
 * use-secret-detail.ts — TanStack Query hook backing the Key Manager detail
 * screen (`/key-manager/[id]`).
 *
 * Transport: DIRECT to Barbican via the proxy + X-Auth-Token, through
 * `serviceBase("barbican")`. No project id in the path — the token's scope
 * selects the project (see `catalog.ts`).
 *
 * GATED ON `hasService("barbican")` first, before any query fires — the same
 * probe `KeyManagerListView` uses, and for the same reason: `serviceBase()`
 * throws the SAME code-less Error for a missing catalog entry as it does for
 * a session with no active project, so keying the copy off the error's shape
 * would mislabel one of them. `available` is returned separately from
 * `pageState` so the client can render the non-retryable
 * `KEY_MANAGER_CATALOG_MISSING_*` copy instead of the generic load error.
 *
 * PRIMARY read is `GET /v1/secrets/{id}`, byte-identical in shape to a
 * collection row. A 404 here is NOT necessarily a deletion — it is also what
 * an EXPIRED secret returns, since Barbican's own query filter hides it from
 * both routes the instant it passes `expiration` (see `BarbicanSecret.expiration`
 * in src/lib/openstack/barbican.ts).
 * `pageState` folds both into the one `"not-found"` state; the client's copy
 * must name both causes.
 *
 * TWO sub-reads, each settled independently so a failure never blanks the
 * page:
 *   - `GET /v1/containers`, the full collection, cross-referenced
 *     client-side against this secret's id for the "Used in containers"
 *     section — Barbican has no `?secret_ref=` filter, only exact
 *     `name`/`type`. A failure here must read as UNKNOWN usage, never as
 *     "not referenced" — the same rule `useDatabaseConfigurationDetail`'s
 *     "Applied to" section follows, and for the same reason: this section can
 *     inform an operator's decision to delete.
 *   - `GET /v1/secrets/{id}/consumers`, for the Consumers section. NOT
 *     microversion-gated (see `listSecretConsumers` in
 *     src/lib/openstack/barbican.ts) — a plain read. A failure
 *     here degrades to simply not showing the section, the same as an empty
 *     result: neither state may be read as "nothing consumes this secret".
 *
 * NO POLLING. A secret's only lifecycle field (`status`) never moves on this
 * console — see `use-secrets.ts` for why the list doesn't poll either.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as barbican from "@/lib/openstack/barbican";
import { hasService } from "@/lib/openstack/catalog";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";
import {
  assembleSecretDetailView,
  type PageState,
  type SecretDetailView,
} from "@/app/[type]/[id]/_components/key-manager-detail-view";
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

export interface UseSecretDetailResult {
  view: SecretDetailView | null;
  /** Barbican absent from the service catalog — checked BEFORE any
   *  query fires. The client renders the catalog-missing state instead of
   *  `pageState` when this is false. */
  available: boolean;
  pageState: PageState;
  sectionStates: SectionStateMap;
  refetch: () => void;
}

export function useSecretDetail(id: string): UseSecretDetailResult {
  const { projectId, region } = useScope();
  const available = hasService("barbican");
  const enabled = available && projectId != null && Boolean(id);

  const secretQuery = useQuery({
    queryKey: qk.keyManagerDetail.detail(projectId, region, id),
    enabled,
    queryFn: async (): Promise<{
      notFound?: true;
      secret?: barbican.BarbicanSecret;
    }> => {
      try {
        return { secret: await barbican.getSecret(id) };
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return { notFound: true };
        throw err;
      }
    },
  });

  const secret = secretQuery.data?.secret;

  const containersQuery = useQuery({
    queryKey: qk.keyManagerDetail.containers(projectId, region),
    enabled: enabled && secretQuery.isSuccess && secret != null,
    queryFn: async () => (await barbican.listContainers()).containers,
  });

  const consumersQuery = useQuery({
    queryKey: qk.keyManagerDetail.consumers(projectId, region, id),
    enabled: enabled && secretQuery.isSuccess && secret != null,
    queryFn: () => barbican.listSecretConsumers(id),
  });

  const view = useMemo(() => {
    if (!secret) return null;
    return assembleSecretDetailView(
      id,
      secret,
      containersQuery.data ?? null,
      consumersQuery.data ?? null,
    );
  }, [id, secret, containersQuery.data, consumersQuery.data]);

  const isNotFound = secretQuery.isSuccess && secretQuery.data?.notFound === true;
  const pageState: PageState = !enabled
    ? "loading"
    : secretQuery.isLoading || secretQuery.isPending
      ? "loading"
      : isNotFound
        ? "not-found"
        : secretQuery.isError
          ? "error"
          : "ready";

  const sectionStates = useMemo<SectionStateMap>(
    () => ({
      containers: subSectionState(containersQuery),
      consumers: subSectionState(consumersQuery),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberate: the memo reads only these query FIELDS, and depending on the query OBJECT would rebuild it on every render
    [
      containersQuery.isError,
      containersQuery.isLoading,
      containersQuery.isFetching,
      consumersQuery.isError,
      consumersQuery.isLoading,
      consumersQuery.isFetching,
    ],
  );

  return {
    view,
    available,
    pageState,
    sectionStates,
    refetch: () => {
      void secretQuery.refetch();
      void containersQuery.refetch();
      void consumersQuery.refetch();
    },
  };
}
