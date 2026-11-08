"use client";

/**
 * KeyManagerListView — data container for the Barbican secrets list
 * (`/key-manager`). Calls `useSecretList` (the fully-paged
 * `GET /v1/secrets` read) and feeds the generic `ResourceListClient` the rows
 * plus the loading / empty / error wiring.
 *
 * Follows the `DatabaseConfigurationListView` shape — a dedicated wrapper
 * owning its own query, deliberately NOT registered in `RESOURCE_CONFIGS`
 * so a future edit here can never silently fall through to the placeholder
 * landing pad.
 *
 * CREATE IS A DIALOG, mounted here as a sibling of `ResourceListClient` rather
 * than inside the controller — the `DatabaseConfigurationListView` shape. Both
 * CTAs, the header button and the empty-state one, read `createLabel` from the
 * config so they cannot drift apart, and both call the same opener.
 *
 * The header CTA stays drawn even when Barbican is absent from the catalog,
 * as `DatabaseConfigurationListView` does for Trove: the unavailable state
 * already says what is wrong, and the header stays the same as the loaded list.
 *
 * Barbican absent from the service catalog renders the non-retryable
 * `unavailable` state instead of the retryable load error, behind
 * the explicit `hasService("barbican")` catalog probe. That probe is required
 * rather than decorative: `serviceBase()` throws the SAME code-less Error for a
 * missing catalog entry AND for a session with no active project, so keying the
 * copy off the error's shape would mislabel one of them. Barbican is a genuinely
 * optional service — the same footing as Swift — so this branch is a real state,
 * not a defensive one.
 */

import { useState } from "react";
import * as React from "react";

import { hasService } from "@/lib/openstack/catalog";
import { KeyManagerIcon, PlusIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import type { ConfirmTarget } from "@/components/patterns/ConfirmDialog";

import { useSecretList } from "@/hooks/use-secrets";
import { useSecretActions } from "@/hooks/use-secret-actions";
import { CreateSecretDialog } from "./CreateSecretDialog";
import { ResourceListClient } from "./ResourceListClient";
import { ListEmpty, ListUnavailable } from "./states";
import {
  KEY_MANAGER_CATALOG_MISSING_MESSAGE,
  KEY_MANAGER_CATALOG_MISSING_TITLE,
  keyManagerConfig,
} from "./key-manager-config";
import { buildKeyManagerConfig } from "./key-manager-list-controller";

export function KeyManagerListView() {
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, refetch, dataUpdatedAt } = useSecretList(autoRefreshMs);
  const { removeSecrets } = useSecretActions();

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
      ...buildKeyManagerConfig({ byId, del, setDel, removeSecrets }),
      headerActions: () => (
        <Button
          variant="primary"
          iconLeft={<PlusIcon size={16} strokeWidth={1.9} />}
          onClick={openCreate}
        >
          {keyManagerConfig.createLabel}
        </Button>
      ),
      renderEmpty: () => (
        <ListEmpty
          icon={<KeyManagerIcon size={34} strokeWidth={1.6} aria-hidden="true" />}
          title={keyManagerConfig.emptyTitle}
          message={keyManagerConfig.emptyMessage}
          onClick={openCreate}
          createLabel={keyManagerConfig.createLabel}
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
  }, [available, byId, del, openCreate, removeSecrets]);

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
      {/* The create hook invalidates the list itself, so nothing is passed back
          here — a secret has no detail route to navigate to either. */}
      <CreateSecretDialog open={createOpen} onClose={() => setCreateOpen(false)} />
    </>
  );
}
