"use client";

import * as React from "react";

import { ViewDialog, type ViewDialogRow } from "@/components/patterns/ViewDialog";

import { BackupStatusCell } from "./backup-cells";
import { backupMeta, isBackupError, type BackupRow } from "./backup-config";
import { BK_PATH, BkGlyph, BackupIcon } from "@/components/icons";
import styles from "./backup.module.css";

interface ViewBackupDialogProps {
  open: boolean;
  onClose: () => void;
  backup: BackupRow | null;
  /** Footer launches Restore (available backups only). */
  onRestore: (backup: BackupRow) => void;
}

// The "detail" surface — there is no detail page for backups, so this dialog IS
// the detail surface, at the standard dialog size. Read-only, no edit
// affordance inside.
//
// The zone split: zone 2 is what an operator came to read (state, shape, where
// it came from, when), zone 3 is the machine-facing remainder — the
// object-store bookkeeping, the ids, and the free-form text a reader opens only
// when they have a reason to.
export function ViewBackupDialog({ open, onClose, backup, onRestore }: ViewBackupDialogProps) {
  const r = backup;
  const metaKeys = r ? Object.keys(r.meta) : [];

  const rows: ViewDialogRow[] = r
    ? [
        {
          label: "Status",
          // The fault is the dialog's notice below, so the chip carries no
          // tooltip of its own: focus lands on the first body control, and a
          // tooltip trigger there opens on that focus and takes the first
          // Escape, leaving the dialog open.
          value: <BackupStatusCell status={r.status} />,
        },
        {
          label: "Type",
          value: (
            <span className={styles.typeNode}>
              <span className={styles.typeNodeIcon}>
                <BkGlyph d={r.incremental ? BK_PATH.incr : BK_PATH.archive} size={14} sw={1.8} />
              </span>
              <span className={styles.typeNodeText}>{r.incremental ? "Incremental" : "Full"}</span>
            </span>
          ),
        },
        { label: "Size", value: r.size, type: "size", from: "GiB" },
        // ValueCell carries both halves: a resolved name is a `link`
        // (body 14 / --fw-link / --text-link), a JOIN miss falls back to the raw
        // id as a `mono` identifier. Neither needs a bespoke class.
        r.sourceName
          ? {
              label: "Source Volume",
              value: r.sourceName,
              type: "link",
              href: `/volumes/${r.volume_id}`,
              title: `Open volume ${r.sourceName}`,
            }
          : { label: "Source Volume", value: r.volume_id, type: "mono" },
        { label: "Availability Zone", value: r.az, type: "az" },
        { label: "Created", value: r.createdAt, type: "datetime" },
        { label: "Updated", value: r.updatedAt, type: "datetime" },
      ]
    : [];

  const technical: ViewDialogRow[] = r
    ? [
        { label: "Description", value: r.desc },
        // Cinder's own distinction: `data_timestamp` is the point in time the
        // DATA was captured, which for an incremental is not when the backup
        // record was created.
        { label: "Data Timestamp", value: r.dataTsAt, type: "datetime" },
        // The Swift container the backup chunks landed in IS an object-store
        // bucket, so it cross-links to that bucket's detail page.
        r.container
          ? {
              label: "Container",
              value: r.container,
              type: "link",
              href: `/buckets/${encodeURIComponent(r.container)}`,
              title: `Open bucket ${r.container}`,
            }
          : { label: "Container", value: null },
        { label: "Object Count", value: r.object_count, type: "numeric" },
        // ValueCell's `boolean` type — a plain Yes/No, no hand-written
        // explanation and no warning ink. WHY a dependency blocks the delete is
        // the row menu's disabled-Delete reason, which is where an operator
        // meets the constraint; restating it here would make one fact read as
        // two.
        {
          label: "Dependent Backups",
          value: r.has_dependent,
          type: "boolean",
          labels: { on: "Yes", off: "No" },
        },
        // The snapshot this backup was taken from cross-links to it. There is
        // no per-id snapshot ROUTE in this UI (a snapshot's detail surface is a
        // dialog opened from its list), so the link lands on the collection —
        // the same honest fallback the key-pair toasts use.
        r.snapshot_id
          ? {
              label: "Snapshot Source",
              value: r.snapshot_id,
              type: "link",
              href: "/volume-snapshots",
              title: "Open volume snapshots",
            }
          : { label: "Snapshot Source", value: null },
        {
          label: "Metadata",
          value: metaKeys.length ? (
            <span className={styles.metaList}>
              {metaKeys.map((k) => (
                <span key={k} className={styles.metaRow}>
                  <span className={styles.metaKey}>{k}</span>
                  <span className={styles.metaEq}>=</span>
                  <span className={styles.metaVal}>{r.meta[k]}</span>
                </span>
              ))}
            </span>
          ) : undefined,
        },
        { label: "Backup ID", value: r.id, type: "id", clip: "middle", copyLabel: "Copy backup ID" },
      ]
    : [];

  const restorable = r != null && r.status === "available";

  return (
    <ViewDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      resourceType="backups"
      subject={r ? (r.name || r.id) : undefined}
      icon={<BackupIcon size={20} strokeWidth={1.6} aria-hidden="true" />}
      size="standard"
      // The Cinder fault is prose, not a label/value pair. It reads first, and
      // the status chip is bare here, so this notice is the one place it appears.
      notice={r && isBackupError(r.status) && r.fail_reason ? `The service reported: ${r.fail_reason}` : undefined}
      noticeTone="warning"
      rows={rows}
      technical={technical}
      primary={
        restorable
          ? {
              label: "Restore…",
              onClick: () => { onRestore(r); },
              icon: <BkGlyph d={BK_PATH.restore} size={15} sw={1.7} />,
            }
          : undefined
      }
      // When the action is withdrawn, the footer says why instead of leaving
      // an unexplained gap.
      note={
        r && !restorable
          ? `Restore is unavailable while the backup is ${backupMeta(r.status).label}`
          : undefined
      }
      noteTone="unavailable"
    />
  );
}
