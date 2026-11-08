"use client";

/**
 * SnapshotListView — data container for the Snapshots list, built on the
 * generic `ResourceListClient`. Wires the Cinder reads
 * (`GET /snapshots/detail` joined to `GET /volumes/detail` for source-volume
 * names + the Create picker candidate set) AND owns every piece of interactive
 * state (createOpen/view/edit/createVolume/del) — lifted here because two of
 * the five dialog triggers (the Name-cell click, and the header/empty "Create
 * Snapshot" buttons) sit OUTSIDE `config.useController`'s reach (they're
 * evaluated via `config.columns`/`config.headerActions`/`config.renderEmpty`,
 * not through the controller), so a single source of truth one level up is the
 * only way every trigger stays wired to the SAME dialog instance — see the
 * doc comment on `buildSnapshotListController` (`snapshot-list-controller.tsx`)
 * for the full rationale. No layout lives here — visuals are owned by
 * `ResourceListClient`.
 */

import { useMemo, useRef, useState } from "react";

import type { ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { useSnapshotList } from "@/hooks/use-snapshots";
import { useSnapshotActions } from "@/hooks/use-snapshot-actions";

import { ResourceListClient } from "./ResourceListClient";
import type { ListControllerDeps } from "./_lib/list-adapter";
import {
  buildNameColumn,
  buildSnapshotEmpty,
  buildSnapshotHeaderActions,
  snapshotBodyColumns,
  snapshotsConfig,
  SNAPSHOT_VOLUMES,
  type SnapshotRow,
} from "./snapshot-config";
import { buildSnapshotListController } from "./snapshot-list-controller";

export function SnapshotListView() {
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, volumes, isLoading, isError, refetch, dataUpdatedAt } = useSnapshotList(autoRefreshMs);
  const { createSnapshot, editSnapshot, createVolumeFromSnapshot, removeSnapshots } =
    useSnapshotActions();

  // Dialog state lifted to this level (see the file doc comment for why).
  const [createOpen, setCreateOpen] = useState(false);
  const [view, setView] = useState<SnapshotRow | null>(null);
  const [edit, setEdit] = useState<SnapshotRow | null>(null);
  const [createVolume, setCreateVolume] = useState<SnapshotRow | null>(null);
  const [del, setDel] = useState<ConfirmTarget[] | null>(null);
  // The generic's selection `clear` callback, captured by the controller's
  // `renderSelectionBar` each time it renders — see the doc comment on
  // `SnapshotListControllerState.clearSelRef`.
  const clearSelRef = useRef<() => void>(() => {});

  // Source-volume candidate set — falls back to the seed set while empty.
  const liveVolumes = volumes.length > 0 ? volumes : SNAPSHOT_VOLUMES;

  // Source-volume NAME: prefer the value resolved in the data hook (joined over
  // ALL volumes, any status), falling back to the candidate map; null on a miss
  // → muted "—" + raw id (never fabricated).
  const volMap = useMemo(() => {
    const m: Record<string, string> = {};
    for (const v of liveVolumes) m[v.id] = v.name;
    return m;
  }, [liveVolumes]);
  const data = useMemo(
    () => rows.map((r) => ({ ...r, sourceName: r.sourceName ?? volMap[r.volume_id] ?? null })),
    [rows, volMap],
  );

  const config = useMemo(
    () => ({
      ...snapshotsConfig,
      columns: [buildNameColumn(setView), ...snapshotBodyColumns],
      headerActions: buildSnapshotHeaderActions(() => setCreateOpen(true)),
      renderEmpty: buildSnapshotEmpty(() => setCreateOpen(true)),
      useController: (deps: ListControllerDeps<SnapshotRow>) =>
        buildSnapshotListController(
          deps,
          { createOpen, setCreateOpen, view, setView, edit, setEdit, createVolume, setCreateVolume, del, setDel, clearSelRef },
          { volumes: liveVolumes, createSnapshot, editSnapshot, createVolumeFromSnapshot, removeSnapshots },
        ),
    }),
    [
      createOpen, view, edit, createVolume, del, liveVolumes,
      createSnapshot, editSnapshot, createVolumeFromSnapshot, removeSnapshots,
    ],
  );

  return (
    <ResourceListClient
      config={config}
      rows={data}
      isLoading={isLoading}
      isError={isError}
      onRetry={refetch}
      onRefresh={refetch}
      onAutoRefreshChange={setAutoRefreshMs}
      lastUpdatedAt={dataUpdatedAt}
    />
  );
}
