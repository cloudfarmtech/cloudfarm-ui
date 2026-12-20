"use client";

/**
 * DatabaseBackupListView — data container for `/database-backups`, the
 * project-wide Trove backup list. Wires `useDatabaseBackupList` (the paged
 * `GET /backups` joined to the shared `GET /instances`) and
 * `useDatabaseBackupActions` into the controller, then hands the generic
 * `ResourceListClient` a config that closes over it.
 *
 * Create is a dialog that stays open until Trove accepts the write: success
 * closes it and reports the backup as being created (202 — accepted, not
 * done); a rejection lands on the form. A delete is accepted the same way:
 * the row stays until Trove's background delete finishes, so the list keeps
 * polling for it (`pendingDeletes`). Trove absent from the catalog renders
 * the non-retryable `unavailable` state, as `/databases` does.
 */

import { useCallback, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { BackupIcon, PlusIcon } from "@/components/icons";
import { hasService } from "@/lib/openstack/catalog";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { stateReportTitle, VERBS } from "@/lib/notifications";
import type { CreateBackupInput } from "@/lib/openstack/trove";
import { useDatabaseBackupList } from "@/hooks/use-database-backups";
import type { DatabaseBackupRow } from "./_lib/database-backup-rules";
import { useDatabaseBackupActions } from "@/hooks/use-database-backup-actions";

import { ResourceListClient } from "./ResourceListClient";
import { ListEmpty, ListUnavailable } from "./states";
import { DATABASES_CATALOG_MISSING_MESSAGE, DATABASES_CATALOG_MISSING_TITLE } from "./database-config";
import { databaseBackupsConfig } from "./database-backup-config";
import { useDatabaseBackupListController } from "./database-backup-list-controller";
import { deriveEditGateSession, type GenericResourceConfig } from "./_lib/list-adapter";
import { useSessionSnapshot } from "@/hooks/use-session-snapshot";

export function DatabaseBackupListView() {
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);
  // Accepted deletes, kept until the row disappears: they keep the list
  // polling and block a second delete of the same backup.
  const [pendingDeletes, setPendingDeletes] = useState<ReadonlySet<string>>(() => new Set());
  const list = useDatabaseBackupList(autoRefreshMs, pendingDeletes);
  const { rows, isLoading, isError, refetch, dataUpdatedAt } = list;
  const { createBackup, removeBackups } = useDatabaseBackupActions();

  const [createOpen, setCreateOpenState] = useState(false);
  const [createPending, setCreatePending] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const setCreateOpen = useCallback((open: boolean) => {
    setCreateError(null);
    setCreateOpenState(open);
  }, []);

  const byId = useMemo(() => {
    const map: Record<string, DatabaseBackupRow> = {};
    for (const r of rows) map[r.id] = r;
    return map;
  }, [rows]);

  const markDeleting = useCallback((id: string) => {
    setPendingDeletes((prev) => new Set(prev).add(id));
  }, []);

  const handleCreate = useCallback(
    async (input: CreateBackupInput) => {
      setCreateError(null);
      setCreatePending(true);
      try {
        await createBackup(input);
        setCreateOpenState(false);
        toast.success(stateReportTitle(VERBS.create, { type: "database-backups", name: input.name }));
      } catch (err) {
        setCreateError(`We couldn’t create the backup. ${parseOpenStackError(err).message}`);
      } finally {
        setCreatePending(false);
      }
    },
    [createBackup],
  );

  const { session } = useSessionSnapshot();
  const ctrl = useDatabaseBackupListController(
    { rows, byId, onRefresh: refetch, session: deriveEditGateSession(session) },
    {
      instances: list.instances,
      instancesLoading: list.instancesLoading,
      instancesError: list.instancesError,
      createOpen,
      setCreateOpen,
      createPending,
      createError,
      onCreate: (input) => void handleCreate(input),
      onDelete: (targets) => void removeBackups(targets, byId, markDeleting),
      pendingDeletes,
    },
  );

  const available = hasService("trove");
  const openCreate = () => setCreateOpen(true);
  const createButton = (
    <Button variant="primary" iconLeft={<PlusIcon size={16} strokeWidth={1.9} />} onClick={openCreate}>
      {databaseBackupsConfig.createLabel}
    </Button>
  );

  const config: GenericResourceConfig<DatabaseBackupRow> = {
    ...databaseBackupsConfig,
    columns: [ctrl.nameColumn, ...databaseBackupsConfig.columns],
    headerActions: () => createButton,
    renderEmpty: () => (
      <ListEmpty
        icon={<BackupIcon size={34} strokeWidth={1.6} aria-hidden="true" />}
        title={databaseBackupsConfig.emptyTitle}
        message={databaseBackupsConfig.emptyMessage}
        onClick={openCreate}
        createLabel={databaseBackupsConfig.createLabel}
      />
    ),
    // `ctrl` was built by a real hook call above; this closure calls no hooks.
    useController: () => ctrl,
    ...(available
      ? {}
      : {
          renderError: () => (
            <ListUnavailable title={DATABASES_CATALOG_MISSING_TITLE} message={DATABASES_CATALOG_MISSING_MESSAGE} />
          ),
        }),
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
