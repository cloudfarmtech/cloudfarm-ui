"use client";

import * as React from "react";

import { StatusIndicator } from "@/components/patterns/status-indicator";

import { isSnapError, isSnapProgress, isSnapUnknown, snapMeta, type SnapshotRow } from "./snapshot-config";
import { SourceRefCell } from "./cells";
import kp from "./keypair.module.css";
import styles from "./snapshot.module.css";
import { ClipTooltip, useClipped } from "@/components/patterns/clip-tooltip";

/* --------------------------------- status --------------------------------- */

// Snapshot status chip — reuses the shared StatusIndicator treatment (spinner for
// progress, dot for terminal, the 8-bucket vocabulary). While `creating` the
// chip carries a "Creating — N%" tooltip (progress folds into the chip rather
// than a standing column).
export function SnapshotStatusCell({ status, progress }: { status: string; progress: number | null }) {
  // Unknown routes FIRST → neutral grey dot (never a spinner). Only then the
  // mapped progress/error/good treatment.
  const kind = isSnapUnknown(status)
    ? "neutral"
    : isSnapProgress(status)
      ? "progress"
      : isSnapError(status)
        ? "error"
        : "success";
  const chip = <StatusIndicator kind={kind} label={snapMeta(status).label} size="sm" />;
  if (status === "creating" && progress != null) {
    return (
      <span className="inline-flex" title={`Creating: ${progress}%`}>
        {chip}
      </span>
    );
  }
  return chip;
}

/* ---------------------------------- name ---------------------------------- */

// Row identity — a link-colored button that opens the View-details dialog (there
// is no detail route for snapshots). Falls back to `id` when name is null.
export function SnapshotNameCell({ row, onView }: { row: SnapshotRow; onView: () => void }) {
  const label = row.name ?? row.id;
  const [ref, clipped] = useClipped<HTMLButtonElement>(label);
  return (
    <ClipTooltip text={label} clipped={clipped}>
      <button
        ref={ref}
        type="button"
        className={`cf-resource-link ${kp.nameButton}`}
        onClick={(e) => {
          e.stopPropagation();
          onView();
        }}
      >
        {label}
      </button>
    </ClipTooltip>
  );
}

/* ---------------------------------- size ---------------------------------- */

export function SizeCell({ size }: { size: number }) {
  return (
    <span className="whitespace-nowrap font-mono text-[length:var(--fs-sm)] text-foreground">
      {size}
      <span className="text-[var(--text-muted)]"> GiB</span>
    </span>
  );
}

/* ------------------------------ source volume ----------------------------- */

// The defining relationship of a snapshot — the shared source-reference cell:
// the volume's NAME when it resolved, its id when it did not, never both.
export function SnapshotSourceCell({ row }: { row: SnapshotRow }) {
  return (
    <SourceRefCell
      id={row.volume_id}
      name={row.sourceName}
      href={`/volumes/${row.volume_id}`}
      kind="volume"
    />
  );
}

/* -------------------------------- progress -------------------------------- */

// Optional column (hidden by default) — only meaningful while `creating`, and
// only when Cinder actually reported a figure. A snapshot in any other status,
// or one from a cloud that does not serve the progress extension, reads the muted
// em-dash rather than a bar at a number nobody sent.
export function ProgressCell({ row }: { row: SnapshotRow }) {
  if (row.status !== "creating" || row.progress == null) {
    return <span className="text-[var(--text-muted)]">—</span>;
  }
  return (
    <span className="inline-flex items-center gap-[var(--space-2)] whitespace-nowrap">
      <span className={styles.progressTrack}>
        <span className={styles.progressFill} style={{ width: `${row.progress}%` }} />
      </span>
      <span className="font-mono text-[length:var(--fs-xs)] text-[var(--text-muted)]">
        {row.progress}%
      </span>
    </span>
  );
}
