"use client";

/**
 * VolumeListView — data container for the Volumes list. Wires the Cinder
 * query (with the Nova attachment name-join) into the generic
 * `ResourceListClient` via `volumesConfig`. The bulk fan-out runner, the
 * single-action submit and the dialog option lists live INSIDE
 * `useVolumesListController` (`volumes-list-controller.tsx`, called through
 * `config.useController`) rather than being threaded down as props. No layout
 * lives here — visuals live in `ResourceListClient` /
 * `volumes-list-controller.tsx`.
 */

import { useState } from "react";
import { useVolumeList } from "@/hooks/use-volumes";
import { ResourceListClient } from "./ResourceListClient";
import { volumesConfig } from "./volume-config";

export function VolumeListView() {
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, refetch, dataUpdatedAt } = useVolumeList(autoRefreshMs);

  return (
    <ResourceListClient
      config={volumesConfig}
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
