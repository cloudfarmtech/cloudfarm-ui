"use client";

/**
 * InstanceSnapshotListView — data container for the Instance Snapshots list.
 * Wires the live compound read (`useInstanceSnapshotList` — Glance instance
 * snapshots JOINED to their backing Cinder volume snapshots) into the generic
 * `ResourceListClient`. Row actions, the compound View/Edit dialogs, and the
 * safe compound delete live in the config's `useController`
 * (`instance-snapshot-list-controller.tsx`) — no create flow (snapshots are
 * created from the Server detail's Create-snapshot action).
 */

import { useState } from "react";
import { useInstanceSnapshotList } from "@/hooks/use-images";
import { ResourceListClient } from "./ResourceListClient";
import { instanceSnapshotsConfig } from "./instance-snapshot-config";

export function InstanceSnapshotListView() {
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, refetch, dataUpdatedAt } = useInstanceSnapshotList(autoRefreshMs);

  return (
    <ResourceListClient
      config={instanceSnapshotsConfig}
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
