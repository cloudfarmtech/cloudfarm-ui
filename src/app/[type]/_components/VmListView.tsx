"use client";

/**
 * VmListView — thin data container for the Instances list. Calls the
 * `useVmList` TanStack Query hook (the only place server state is read for this
 * screen) and feeds the presentational `ResourceListClient` its rows +
 * loading/empty/error wiring. No layout lives here — visuals are owned by
 * `ResourceListClient`.
 *
 * It also owns the Flavor / Key Pair cross-link state. Neither resource has a
 * detail route anywhere in the product, so both open the shared View dialog —
 * which means ONE dialog instance and ONE catalogue read per screen, closed over
 * by every row's cell. That state cannot live in a `cell:` renderer (a hook per
 * row) and it cannot live in the static config, so it lives here and the config
 * is rebuilt around it — the same shape `FlavorListView` uses, and for the same
 * reason. Image needs none of this: it has a real route.
 */

import { useMemo, useState } from "react";

import { useVmList } from "@/hooks/use-vms";
import { useBulkServerActions } from "@/hooks/use-bulk-server-actions";
import { ResourceListClient } from "./ResourceListClient";
import { useFlavorCellLink, useKeyPairCellLink } from "./cross-link-dialogs";
import { buildVmColumns, type ResourceConfig } from "./resource-config";

export function VmListView({ config }: { config: ResourceConfig }) {
  // The Auto control's chosen cadence, lifted here from ResourceListClient
  // so it feeds the query's refetchInterval (single timer source, no local
  // setInterval). null = Off (transition-poll only).
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, refetch, dataUpdatedAt } =
    useVmList(autoRefreshMs);
  // Per-instance Nova fan-out (Nova has no batch endpoint). Shared by the
  // selection bar AND the per-row ⋯ menu via ResourceListClient.runBulk.
  const runBulkAction = useBulkServerActions();

  const { flavorFor, openFlavor, flavorDialog } = useFlavorCellLink();
  const { hasKeyPair, openKeyPair, keyPairDialog } = useKeyPairCellLink();

  // Only the columns change; the controller is untouched. Every lookup here is
  // stable (a `useCallback` or a setState), so the config is rebuilt when the
  // catalogue arrives and not on every render.
  const wired = useMemo<ResourceConfig>(
    () => ({
      ...config,
      columns: buildVmColumns({ flavorFor, openFlavor, hasKeyPair, openKeyPair }),
    }),
    [config, flavorFor, openFlavor, hasKeyPair, openKeyPair],
  );

  return (
    <>
      <ResourceListClient
        config={wired}
        rows={rows}
        isLoading={isLoading}
        isError={isError}
        onRetry={refetch}
        onRefresh={refetch}
        onBulkAction={runBulkAction}
        onAutoRefreshChange={setAutoRefreshMs}
        lastUpdatedAt={dataUpdatedAt}
      />
      {/* Both dialogs portal out of the DOM anyway, so they sit beside the list
          rather than inside the controller's dialog slot — which keeps the
          config identity independent of which row is currently open. */}
      {flavorDialog}
      {keyPairDialog}
    </>
  );
}
