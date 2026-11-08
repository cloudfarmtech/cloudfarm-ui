"use client";

/**
 * use-secret-containers.ts — TanStack Query hook backing the Secret Containers
 * list (`/secret-containers`).
 *
 * Transport: DIRECT to Barbican via the proxy + X-Auth-Token, through
 * `serviceBase("barbican")` — no project id in the path.
 *
 * ONE read: `GET /v1/containers`, paged to exhaustion by
 * `barbican.listContainers()`. Everything this list renders is inline on the
 * collection row, including the secret references, so there is no fan-out to
 * the secrets collection and no N+1.
 *
 * NO POLLING, for the same reason as the secrets list: a container's `status`
 * is ACTIVE from creation and nothing moves it. Notably it stays ACTIVE even
 * when a referenced secret is deleted out from under it — see `secretCount`.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import * as barbican from "@/lib/openstack/barbican";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";
import { secretStatusBucket, type SecretStatusBucket } from "@/hooks/use-secrets";
import { autoRefetch } from "@/lib/transition-refetch";

export interface SecretContainerRow {
  /** Parsed out of `container_ref` — Barbican returns no bare `id`. */
  id: string;
  /** `""` when the container is nameless. Barbican allows it and enforces no
   *  uniqueness, so this is never an identifier. */
  name: string;
  status: string;
  statusBucket: SecretStatusBucket;
  /** `generic` | `rsa` | `certificate`, or `""` when absent. */
  type: string;
  /**
   * How many secrets this container currently references.
   *
   * A real, load-bearing number rather than a formality: Barbican silently
   * drops a reference when its secret is deleted, and leaves the container
   * ACTIVE. A `certificate` container holding one secret instead of two is
   * broken in a way no status field reports.
   */
  secretCount: number;
  /** NAIVE Barbican datetimes, unparsed — `""` when absent. Consumers must go
   *  through `toUtcDate` (`new Date` reads these as local time). */
  created: string;
  updated: string;
  creatorId: string;
}

export function toSecretContainerRow(
  container: barbican.BarbicanContainer,
): SecretContainerRow {
  const status = container.status ?? "";
  return {
    id: barbican.containerId(container.container_ref),
    name: container.name ?? "",
    status,
    // Containers share the secrets state machine (`models.States`), so they
    // share its mapping rather than growing a parallel one.
    statusBucket: secretStatusBucket(status),
    type: container.type ?? "",
    secretCount: container.secret_refs?.length ?? 0,
    created: container.created ?? "",
    updated: container.updated ?? "",
    creatorId: container.creator_id ?? "",
  };
}

export interface UseSecretContainerListResult {
  rows: SecretContainerRow[];
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
  /** Epoch ms of the last successful read — drives the toolbar's "Updated" stamp. */
  dataUpdatedAt: number;
}

export function useSecretContainerList(
  autoRefreshMs: number | null = null,
): UseSecretContainerListResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null;

  const query = useQuery({
    queryKey: qk.secretContainers.list(projectId, region),
    enabled,
    refetchOnMount: "always",
    refetchInterval: autoRefetch(autoRefreshMs),
    queryFn: async () => (await barbican.listContainers()).containers,
  });

  const rows = useMemo(
    () =>
      (query.data ?? [])
        .map(toSecretContainerRow)
        // Same guard as the secrets list: an unparseable ref yields `id: ""`,
        // and such a row cannot be selected, keyed or deleted.
        .filter((r) => r.id !== ""),
    [query.data],
  );

  return {
    rows,
    isLoading: query.isLoading || (enabled && query.isPending),
    isError: query.isError,
    error: query.error,
    refetch: () => void query.refetch(),
    dataUpdatedAt: query.dataUpdatedAt,
  };
}
