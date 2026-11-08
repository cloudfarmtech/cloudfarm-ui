"use client";

/**
 * NetworkListView — data container for the Networks list. Wires the live
 * Neutron query + delete actions into the generic `ResourceListClient`.
 *
 * `ResourceListClient` reads three bespoke pieces off `config` that a static
 * module-level object can never supply (they close over component state):
 *  - `headerActions` — the "Create Network" header button, opens the dialog;
 *  - `renderEmpty`   — the empty state (same Create Network CTA) for the
 *                       zero-networks case;
 *  - `useController` — the selection-bar/row-menu/delete-dialog controller
 *                       (`useNetworksListController`), which needs the LIVE
 *                       `preflight`/`runDelete` from `useNetworkDelete()`.
 * This component owns `createOpen`/`admin` (the only two pieces of state
 * beyond what the generic chrome owns) and assembles the final config by
 * spreading the static `networksConfig` with those three closures — no layout
 * lives here; visuals live in `ResourceListClient` +
 * `networks-list-controller.tsx`.
 */

import { useEffect, useMemo, useState } from "react";

import { getIsAdmin } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { PlusIcon } from "@/components/icons";

import { useNetworkList } from "@/hooks/use-networks";
import { useNetworkDelete } from "@/hooks/use-network-actions";
import { ResourceListClient } from "./ResourceListClient";
import { networksConfig } from "./network-config";
import { useNetworksListController } from "./networks-list-controller";
import { CreateNetworkDialog } from "./CreateNetworkDialog";
import { ListEmpty } from "./states";

export function NetworkListView() {
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, refetch, dataUpdatedAt } = useNetworkList(autoRefreshMs);
  // Live delete: ports pre-flight (skyline) + direct-Neutron fan-out delete,
  // driving a tracked sonner toast. Wires the list's only data write.
  const { preflight, runDelete } = useNetworkDelete();

  const [createOpen, setCreateOpen] = useState(false);
  const [admin, setAdmin] = useState(false);
  useEffect(() => {
    // Role signal is read client-side (localStorage); project users (default)
    // hide the create dialog's admin-only block, which 403s on create.
    setAdmin(getIsAdmin());
  }, []);

  const config = useMemo(
    () => ({
      ...networksConfig,
      // The Create CTA draws a plus, not the entity glyph: `states.tsx` ListEmpty
      // hardcodes PlusIcon on the empty-state CTA and exposes no prop for it, so
      // moving only this button would put TWO glyph forms for one action on one
      // screen. Uniformly-plus keeps one glyph per action.
      headerActions: () => (
        <Button
          variant="primary"
          iconLeft={<PlusIcon size={18} strokeWidth={1.8} />}
          onClick={() => setCreateOpen(true)}
        >
          {networksConfig.createLabel}
        </Button>
      ),
      renderEmpty: () => (
        <ListEmpty
          icon={<networksConfig.icon size={34} strokeWidth={1.6} aria-hidden="true" />}
          title={networksConfig.emptyTitle}
          message={networksConfig.emptyMessage}
          onClick={() => setCreateOpen(true)}
          createLabel={networksConfig.createLabel}
        />
      ),
      useController: (deps: Parameters<typeof useNetworksListController>[0]) =>
        useNetworksListController(deps, {
          onPreflightDelete: preflight,
          onDelete: runDelete,
        }),
    }),
    [preflight, runDelete],
  );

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
      <CreateNetworkDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        admin={admin}
      />
    </>
  );
}
