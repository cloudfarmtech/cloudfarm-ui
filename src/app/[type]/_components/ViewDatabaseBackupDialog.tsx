"use client";

/**
 * ViewDatabaseBackupDialog — the detail surface for one Trove backup. There is
 * no per-id route; `GET /backups/{id}` returns exactly the collection row's
 * fields, so the dialog renders the row it was opened from and the list's own
 * poll keeps it current.
 */

import * as React from "react";

import { ViewDialog, type ViewDialogRow } from "@/components/patterns/ViewDialog";
import { BackupIcon } from "@/components/icons";
import type { DatabaseBackupRow } from "@/hooks/use-database-backups";

import { BackupStatusCell } from "./database-config";
import { backupTypeLabel } from "./database-backup-config";

interface ViewDatabaseBackupDialogProps {
  open: boolean;
  onClose: () => void;
  backup: DatabaseBackupRow | null;
  /** Resolves the parent backup's name for the Parent Backup row. */
  byId: Record<string, DatabaseBackupRow>;
}

export function ViewDatabaseBackupDialog({ open, onClose, backup: r, byId }: ViewDatabaseBackupDialogProps) {
  const parent = r?.parentId ? byId[r.parentId] : undefined;

  const rows: ViewDialogRow[] = r
    ? [
        { label: "Status", value: <BackupStatusCell status={r.status} /> },
        { label: "Type", value: backupTypeLabel(r) },
        r.instanceId && r.instanceName
          ? {
              label: "Database",
              value: r.instanceName,
              type: "link",
              href: `/databases/${r.instanceId}`,
              title: `Open database ${r.instanceName}`,
            }
          : { label: "Database", value: r.instanceId, type: "mono" },
        { label: "Datastore", value: r.datastoreLabel || null },
        { label: "Size", value: r.sizeGb, type: "size", from: "GiB" },
        { label: "Created", value: r.created || null, type: "datetime" },
        { label: "Updated", value: r.updated || null, type: "datetime" },
      ]
    : [];

  const technical: ViewDialogRow[] = r
    ? [
        { label: "Description", value: r.description || null },
        r.parentId
          ? { label: "Parent Backup", value: parent?.name || r.parentId, type: parent ? undefined : "mono" }
          : { label: "Parent Backup", value: null },
        { label: "Incremental Backups", value: r.descendantIds.length, type: "numeric" },
        { label: "Location", value: r.locationRef || null, type: "mono" },
        { label: "Backup ID", value: r.id, type: "id", clip: "middle", copyLabel: "Copy backup ID" },
      ]
    : [];

  return (
    <ViewDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      resourceType="database-backups"
      subject={r ? r.name || r.id : undefined}
      icon={<BackupIcon size={20} strokeWidth={1.6} aria-hidden="true" />}
      size="standard"
      notice={r?.status === "FAILED" ? "The backup failed, and no reason was reported." : undefined}
      rows={rows}
      technical={technical}
    />
  );
}
