"use client";

/**
 * SecretContainerListView — data container for the Barbican containers list
 * (`/secret-containers`). Calls `useSecretContainerList` (the fully-paged
 * `GET /v1/containers` read) and feeds `ResourceListClient` the rows plus the
 * loading / empty / error wiring.
 *
 * The `KeyManagerListView` shape exactly, including the `hasService("barbican")`
 * probe for the non-retryable `unavailable` state — same optional service, same
 * absence, so the copy is IMPORTED from `key-manager-config` rather than
 * reworded. Two screens saying different things about one missing service would
 * be a drift, not a nuance.
 *
 * CREATE IS A DIALOG, mounted here as a sibling of `ResourceListClient` rather
 * than inside the controller — the `KeyManagerListView` shape. Both CTAs, the
 * header button and the empty-state one, read `createLabel` from the config so
 * they cannot drift apart, and both call the same opener.
 *
 * The header CTA stays drawn even when Barbican is absent from the catalog,
 * the same call `KeyManagerListView` makes: withholding it is an app-side
 * invention, and the unavailable state already says what is wrong.
 */

import { useState } from "react";
import * as React from "react";

import { hasService } from "@/lib/openstack/catalog";
import { PlusIcon, SecretContainerIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import type { ConfirmTarget } from "@/components/patterns/ConfirmDialog";

import { useSecretContainerList } from "@/hooks/use-secret-containers";
import { useSecretContainerActions } from "@/hooks/use-secret-container-actions";
import { CreateSecretContainerDialog } from "./CreateSecretContainerDialog";
import { ResourceListClient } from "./ResourceListClient";
import { ListEmpty, ListUnavailable } from "./states";
import {
  KEY_MANAGER_CATALOG_MISSING_MESSAGE,
  KEY_MANAGER_CATALOG_MISSING_TITLE,
} from "./key-manager-config";
import { secretContainersConfig } from "./secret-container-config";
import { buildSecretContainersConfig } from "./secret-container-list-controller";

export function SecretContainerListView() {
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, refetch, dataUpdatedAt } = useSecretContainerList(autoRefreshMs);
  const { removeContainers } = useSecretContainerActions();

  const [del, setDel] = React.useState<ConfirmTarget[] | null>(null);
  const [createOpen, setCreateOpen] = React.useState(false);
  const openCreate = React.useCallback(() => setCreateOpen(true), []);

  const available = hasService("barbican");

  const byId = React.useMemo(
    () => Object.fromEntries(rows.map((r) => [r.id, r])),
    [rows],
  );

  const config = React.useMemo(() => {
    const base = {
      ...buildSecretContainersConfig({ byId, del, setDel, removeContainers }),
      headerActions: () => (
        <Button
          variant="primary"
          iconLeft={<PlusIcon size={16} strokeWidth={1.9} />}
          onClick={openCreate}
        >
          {secretContainersConfig.createLabel}
        </Button>
      ),
      renderEmpty: () => (
        <ListEmpty
          icon={<SecretContainerIcon size={34} strokeWidth={1.6} aria-hidden="true" />}
          title={secretContainersConfig.emptyTitle}
          message={secretContainersConfig.emptyMessage}
          onClick={openCreate}
          createLabel={secretContainersConfig.createLabel}
        />
      ),
    };
    if (available) return base;
    return {
      ...base,
      renderError: () => (
        <ListUnavailable
          title={KEY_MANAGER_CATALOG_MISSING_TITLE}
          message={KEY_MANAGER_CATALOG_MISSING_MESSAGE}
        />
      ),
    };
  }, [available, byId, del, openCreate, removeContainers]);

  return (
    <>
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
      {/* The create hook invalidates the list itself, so nothing is passed
          back here — and a container has no detail route to navigate to. */}
      <CreateSecretContainerDialog open={createOpen} onClose={() => setCreateOpen(false)} />
    </>
  );
}
