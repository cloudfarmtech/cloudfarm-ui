"use client";

/**
 * use-secret-container-detail.ts — the reads behind `/secret-containers/[id]`.
 *
 * Transport: DIRECT to Barbican via the proxy + X-Auth-Token.
 *
 * The mirror of `use-secret-detail`, and it follows that hook's shape: a
 * catalog probe before any query fires, a primary read folded into `pageState`,
 * and each sub-read settled independently so one failure never blanks the page.
 *
 * PRIMARY read is `GET /v1/containers/{id}`, byte-identical in shape to a
 * collection row — there is not even a conditional field here, unlike a
 * secret's `content_types`. `getContainer` is a bandwidth optimisation over
 * the list and nothing more.
 *
 * A 404 HERE MEANS DELETED, full stop — and that is the one place this hook
 * deliberately differs from its sibling. A SECRET's 404 is ambiguous, because
 * Barbican's expiration filter hides an expired secret from its own get-one
 * route; a container has no expiration and no such filter. The client's
 * not-found copy must NOT reuse the secret page's dual-cause wording.
 *
 * ONE sub-read: `GET /v1/secrets`, the full collection, joined client-side
 * against this container's `secret_refs`. Barbican offers no way to ask a
 * secret about the containers holding it, nor a container for its members'
 * metadata — the references carry `{name, secret_ref}` and nothing else. This
 * is the exact mirror of what `/key-manager/[id]` does in the other direction.
 *
 * WHY NOT N× `getSecret`: an EXPIRED secret 404s on its own route, and that
 * 404 is indistinguishable from a deleted one — so a per-reference read would
 * force the client to guess a cause it cannot know. The collection join reports
 * the same fact once. See `BarbicanSecret.expiration` in
 * src/lib/openstack/barbican.ts.
 *
 * A FAILED SECRETS READ IS THE SECTION'S OWN ERROR, never a table of unresolved
 * rows: every row would be unresolved for a different reason, and a dozen
 * markers read as a dozen permanent facts where one section error reads as the
 * one retryable fault it is. `joinReferences` is handed `null` in that case and
 * the client branches on `sectionStates.secrets`.
 *
 * NO POLLING. A container is ACTIVE from creation and nothing moves it — the
 * same reason the list does not poll. Membership changes only when this page
 * itself changes it, and those invalidate.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import * as barbican from "@/lib/openstack/barbican";
import { ApiError } from "@/lib/api";
import { hasService } from "@/lib/openstack/catalog";
import { useScope } from "@/hooks/use-overview";
import { toSecretRow, type SecretRow } from "@/hooks/use-secrets";
import { qk } from "@/lib/query-keys";
import type { PageState, SectionState, SectionStateMap } from "@/lib/async-state";
import {
  assembleContainerDetailView,
  type ContainerDetailView,
} from "@/app/[type]/[id]/_components/secret-container-detail-view";

function subSectionState(q: {
  isError: boolean;
  isLoading: boolean;
  isFetching: boolean;
}): SectionState {
  if (q.isError) return "error";
  if (q.isLoading && q.isFetching) return "loading";
  return "ready";
}

export interface UseSecretContainerDetailResult {
  view: ContainerDetailView | null;
  /**
   * The project's secrets, as the join already mapped them — handed back so
   * the Add dialog's picker reads the SAME query rather than mounting
   * `useSecretList`, which lives under a different key and would fire a second
   * identical paged read on every load. Two reads would also be able to
   * DISAGREE: resolved rows above a picker reporting "Couldn't load secrets."
   */
  secrets: SecretRow[];
  /** The secrets read's own states, for the picker. */
  secretsLoading: boolean;
  secretsError: boolean;
  /** Barbican absent from the service catalog — checked BEFORE any query
   *  fires. The client renders the catalog-missing state instead of
   *  `pageState` when this is false. */
  available: boolean;
  pageState: PageState;
  sectionStates: SectionStateMap;
  refetch: () => void;
}

export function useSecretContainerDetail(id: string): UseSecretContainerDetailResult {
  const { projectId, region } = useScope();
  const available = hasService("barbican");
  const enabled = available && projectId != null && Boolean(id);

  const containerQuery = useQuery({
    queryKey: qk.secretContainerDetail.detail(projectId, region, id),
    enabled,
    queryFn: async (): Promise<{
      notFound?: true;
      container?: barbican.BarbicanContainer;
    }> => {
      try {
        return { container: await barbican.getContainer(id) };
      } catch (err) {
        // Both of Barbican's container 404s land here — the invalid-id one and
        // the no-such-row one. Neither is an expiry, so the state is honest.
        if (err instanceof ApiError && err.status === 404) return { notFound: true };
        throw err;
      }
    },
  });

  const container = containerQuery.data?.container;

  const secretsQuery = useQuery({
    queryKey: qk.secretContainerDetail.secrets(projectId, region),
    enabled: enabled && containerQuery.isSuccess && container != null,
    queryFn: async () => (await barbican.listSecrets()).secrets.map(toSecretRow),
  });

  // `null` while the secrets read is pending OR failed — `joinReferences`
  // treats that as "not yet known" and marks nothing unresolved, so the
  // section's own state is the only thing that speaks.
  const secrets = secretsQuery.isSuccess ? (secretsQuery.data ?? null) : null;

  const view = useMemo(
    () => (container ? assembleContainerDetailView(id, container, secrets) : null),
    [id, container, secrets],
  );

  const isNotFound = containerQuery.isSuccess && containerQuery.data?.notFound === true;
  const pageState: PageState = !enabled
    ? "loading"
    : containerQuery.isLoading || containerQuery.isPending
      ? "loading"
      : isNotFound
        ? "not-found"
        : containerQuery.isError
          ? "error"
          : "ready";

  const sectionStates = useMemo<SectionStateMap>(
    () => ({ secrets: subSectionState(secretsQuery) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberate: the memo reads only these query FIELDS, and depending on the query OBJECT would rebuild it on every render
    [secretsQuery.isError, secretsQuery.isLoading, secretsQuery.isFetching],
  );

  return {
    view,
    secrets: secretsQuery.data ?? [],
    secretsLoading: secretsQuery.isLoading && secretsQuery.isFetching,
    secretsError: secretsQuery.isError,
    available,
    pageState,
    sectionStates,
    refetch: () => {
      void containerQuery.refetch();
      void secretsQuery.refetch();
    },
  };
}
