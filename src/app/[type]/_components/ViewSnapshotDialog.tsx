"use client";

import * as React from "react";

import { ViewDialog, type ViewDialogRow } from "@/components/patterns/ViewDialog";

import { SnapshotStatusCell } from "./snapshot-cells";
import { type SnapshotRow } from "./snapshot-config";
import { SNAP_PATH, SnapGlyph, SnapshotIcon } from "@/components/icons";
import styles from "./snapshot.module.css";

interface ViewSnapshotDialogProps {
  open: boolean;
  onClose: () => void;
  snapshot: SnapshotRow | null;
  /** Footer launches Create-volume-from-snapshot (available snapshots only). */
  onCreateVolume: (snapshot: SnapshotRow) => void;
}

// The "detail" surface — there is no detail page for snapshots. Read-only KV, no
// edit affordance inside.
export function ViewSnapshotDialog({ open, onClose, snapshot, onCreateVolume }: ViewSnapshotDialogProps) {
  const r = snapshot;
  const metaKeys = r ? Object.keys(r.meta) : [];

  const rows: ViewDialogRow[] = r
    ? [
        { label: "Status", value: <SnapshotStatusCell status={r.status} progress={r.progress} /> },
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
        { label: "Created", value: r.createdAt, type: "datetime" },
        { label: "Updated", value: r.updatedAt, type: "datetime" },
      ]
    : [];

  const technical: ViewDialogRow[] = r
    ? [
        { label: "Description", value: r.desc },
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
        { label: "ID", value: r.id, type: "id", clip: "middle" },
      ]
    : [];

  return (
    <ViewDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      resourceType="volume-snapshots"
      subject={r ? (r.name || r.id) : undefined}
      icon={<SnapshotIcon size={20} strokeWidth={1.6} aria-hidden="true" />}
      size="standard"
      rows={rows}
      technical={technical}
      primary={
        r && r.status === "available"
          ? {
              label: "Create volume",
              onClick: () => { onCreateVolume(r); },
              icon: <SnapGlyph d={SNAP_PATH.restore} size={15} sw={1.7} />,
            }
          : undefined
      }
    />
  );
}
