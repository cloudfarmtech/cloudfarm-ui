"use client";

/**
 * K8sListView — data container for the read-only Kubernetes (Magnum) cluster
 * list. Calls the `useClusterList` TanStack Query hook (the live Magnum
 * `clusters` list, joined through `toClusterRow`) and feeds the generic
 * `ResourceListClient` the rows + loading / empty / error wiring. The list has
 * a checkbox column with a bulk-delete selection bar (`useK8sListController`)
 * but no row menu and no dialogs of its own beyond the delete confirmation;
 * create is the `/k8s/new` page and single-cluster actions live on the detail
 * page.
 * Mirrors `LoadBalancerListView.tsx`'s `renderError` — including the SERVICE
 * outage vs CATALOG-missing-precondition split. The split is decided by
 * `hasService("magnum")`, an explicit catalog probe, and rendered by the
 * shared `ListUnavailable` state: Magnum absent from the service catalog is
 * the non-retryable `unavailable` tone (no Retry — it cannot succeed), while
 * every other failure is a live outage and keeps the friendly retry line
 * (infrastructure, not the operator's input). A `parseOpenStackError(...).code`
 * check cannot make the split: the same code-less Error is thrown for a
 * project-less session.
 */

import { useState } from "react";
import { hasService } from "@/lib/openstack/catalog";

import { useClusterList } from "@/hooks/use-k8s";
import { useK8sListActions } from "@/hooks/use-k8s-list-actions";
import { useK8sListController } from "./k8s-list-controller";
import { ResourceListClient } from "./ResourceListClient";
import { ListError, ListUnavailable } from "./states";
import {
  K8S_CATALOG_MISSING_MESSAGE,
  K8S_CATALOG_MISSING_TITLE,
  k8sConfig,
} from "./k8s-config";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import type { ClusterRow } from "@/hooks/use-k8s";

export function K8sListView() {
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, refetch, dataUpdatedAt } = useClusterList(autoRefreshMs);
  const { removeClusters } = useK8sListActions();

  const config: GenericResourceConfig<ClusterRow> = {
    ...k8sConfig,
    renderError: () =>
      hasService("magnum") ? (
        // The shared error tone (CONTRIBUTING.md, "Required states"): a list
        // error carries no server input, so the body is a friendly retry line
        // — never Magnum's verbatim faultstring + HTTP code. `ListError`
        // composes exactly that from `serviceLabel`.
        <ListError onRetry={refetch} resourceLabel="clusters" serviceLabel="Kubernetes" />
      ) : (
        <ListUnavailable
          title={K8S_CATALOG_MISSING_TITLE}
          message={K8S_CATALOG_MISSING_MESSAGE}
        />
      ),
    useController: (deps) => useK8sListController(deps, { onDelete: removeClusters }),
  };

  return (
    <ResourceListClient
      config={config}
      rows={rows}
      isLoading={isLoading}
      isError={isError}
      onRetry={refetch}
      onRefresh={refetch}
      onAutoRefreshChange={setAutoRefreshMs}
      lastUpdatedAt={dataUpdatedAt}
    />
  );
}
