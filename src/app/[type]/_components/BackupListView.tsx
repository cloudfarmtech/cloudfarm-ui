"use client";

/**
 * BackupListView — data container for the Volume Backups list on the generic
 * `ResourceListClient`. Wires the Cinder reads
 * (`GET /backups/detail` joined to `GET /volumes/detail` for source-volume
 * names + the Create source / Restore target candidate set + the base-full
 * map) into `useBackupsListController`, then hands the generic a config that
 * closes over that controller instance — the header Create button, the
 * bespoke empty/loading/error states (`keypair.module.css`), and
 * the Name column all read the SAME controller state as the row menu /
 * selection bar / dialogs. The create / restore / edit / delete mutations
 * come from `useBackupActions`. No layout lives here — visuals are locked in
 * the config's render slots + the generic chrome.
 */

import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { BK_PATH, BkGlyph } from "@/components/icons";

import { ResourceListClient } from "./ResourceListClient";
import { backupsConfig, type BackupResourceConfig, type BackupRow } from "./backup-config";
import { useBackupsListController } from "./backups-list-controller";
import { deriveEditGateSession } from "./_lib/list-adapter";
import { useBackupList } from "@/hooks/use-backups";
import { useBackupActions } from "@/hooks/use-backup-actions";
import { useSessionSnapshot } from "@/hooks/use-session-snapshot";
import kp from "./keypair.module.css";
import { ListEmpty, ListLoading } from "./states";
import { VOLUME_BACKUPS_LOADING } from "./list-loading-columns";

export function BackupListView() {
  const config = backupsConfig;
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, volumes, hasFull, fullBackupSize, isLoading, isError, refetch, dataUpdatedAt } = useBackupList(autoRefreshMs);
  const { createBackup, restoreBackup, editBackup, removeBackups } = useBackupActions();

  // Falls back to the seed candidate set while the volumes read is empty.
  const liveVolumes = volumes.length > 0 ? volumes : config.volumes;

  const byId = useMemo(() => {
    const map: Record<string, BackupRow> = {};
    for (const r of rows) map[r.id] = r;
    return map;
  }, [rows]);

  // Ownership/policy session facts for `resourceEditGate`. Read here so the required
  // `ListControllerDeps.session` field can be supplied below; `useBackupsListController` feeds it
  // to `backupEditGate` (lock reasons, disabled row actions, bulk-delete skips).
  const { session } = useSessionSnapshot();
  const gateSession = deriveEditGateSession(session);

  const ctrl = useBackupsListController(
    { rows, byId, onRefresh: refetch, session: gateSession },
    {
      volumes: liveVolumes,
      hasFull,
      fullBackupSize,
      onCreate: createBackup,
      onRestore: restoreBackup,
      onEdit: editBackup,
      onDelete: (targets) => void removeBackups(targets),
    },
  );

  const mergedConfig: BackupResourceConfig = {
    ...config,
    volumes: liveVolumes,
    hasFull,
    fullBackupSize,
    // Name (locked, opens View) prepended — assembled by the controller since
    // it needs `setView`.
    columns: [ctrl.nameColumn, ...config.columns],
    headerActions: () => (
      <div className={kp.headerActions}>
        {/* 17/1.7 — one archive glyph size feeds both the header CTA and the
            empty-state CTA. Backups uses 17, not the 18 the snapshots list uses. */}
        <Button
          variant="primary"
          iconLeft={<BkGlyph d={BK_PATH.archive} size={17} sw={1.7} />}
          onClick={ctrl.openCreate}
        >
          {config.createLabel}
        </Button>
      </div>
    ),
    // The shared `ListLoading`; column 0 is the wide one.
    renderLoading: () => <ListLoading {...VOLUME_BACKUPS_LOADING} />,
    errorLabel: "backups",
    errorServiceLabel: "block-storage",
    renderEmpty: () => (
      <ListEmpty
        icon={<BkGlyph d={BK_PATH.archive} size={34} sw={1.6} />}
        title={config.emptyTitle}
        message={config.emptyMessage}
        action={
          <Button
            variant="primary"
            iconLeft={<BkGlyph d={BK_PATH.archive} size={17} sw={1.7} />}
            onClick={ctrl.openCreate}
          >
            {config.createLabel}
          </Button>
        }
      />
    ),
    // Trivial passthrough — `ctrl` is built above via a real hook
    // call in THIS component; the closure the generic calls (`config.
    // useController?.(deps)`) itself calls no hooks, so it carries no
    // Rules-of-Hooks weight no matter how/when `ResourceListClient` invokes it.
    useController: () => ctrl,
  };

  return (
    <ResourceListClient
      config={mergedConfig}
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
