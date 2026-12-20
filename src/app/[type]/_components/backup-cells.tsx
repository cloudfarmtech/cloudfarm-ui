"use client";

import * as React from "react";

import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { StatusIndicator } from "@/components/patterns/status-indicator";
import { Badge } from "@/components/ui/badge";
import { BK_PATH, BkGlyph } from "@/components/icons";

import { backupMeta, isBackupError, isBackupProgress, isBackupUnknown, type BackupRow } from "./backup-config";
import { SourceRefCell } from "./cells";
import kp from "./keypair.module.css";
import { ClipTooltip, useClipped } from "@/components/patterns/clip-tooltip";

/* --------------------------------- status --------------------------------- */

// Backup status chip — reuses the shared StatusIndicator treatment (spinner for
// progress, dot for terminal, the 6-bucket vocabulary). On an error bucket the
// chip carries the verbatim `fail_reason` as its tooltip. A caller that already
// prints the fault in prose beside the chip leaves `failReason` out and gets the
// bare chip.
export function BackupStatusCell({ status, failReason }: { status: string; failReason?: string }) {
  // Unknown routes FIRST → neutral grey dot (never a spinner). Only then the
  // mapped progress/error/good treatment.
  const kind = isBackupUnknown(status)
    ? "neutral"
    : isBackupProgress(status)
      ? "progress"
      : isBackupError(status)
        ? "error"
        : "success";
  const chip = <StatusIndicator kind={kind} label={backupMeta(status).label} />;
  if (isBackupError(status) && failReason) {
    return (
      <ReasonTooltip reason={`The service reported: ${failReason}`}>
        <span className="inline-flex">
          {chip}
        </span>
      </ReasonTooltip>
    );
  }
  return chip;
}

/* ---------------------------------- name ---------------------------------- */

/** Row identity for both backup lists (Volume and Database): a link-coloured
 *  button opening the View dialog, which is the detail surface — there is no
 *  per-id route. Falls back to the id when the name is empty. */
export function BackupNameCell({ row, onView }: { row: { id: string; name?: string | null }; onView: () => void }) {
  const label = row.name || row.id;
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

// The defining relationship of a backup — the shared source-reference cell: the
// volume's NAME when it resolved, its id when it did not, never both.
export function BackupSourceCell({ row }: { row: BackupRow }) {
  return (
    <SourceRefCell
      id={row.volume_id}
      name={row.sourceName}
      href={`/volumes/${row.volume_id}`}
      kind="volume"
    />
  );
}

/* ------------------------------ Full / Incremental ------------------------ */

// The Backup Type cell. A backup's type must read as GLYPH + TEXT (never colour
// alone — an incremental depends on a base, which is a storage fact a reader
// acts on), and a bespoke bordered chip hand-rolled per screen is not a
// contract. So: the shared Badge's `icon` slot, one cell used by BOTH the
// /backups list and the Volumes-detail Backups sub-table.
//
// `size` is the one deliberate per-surface axis: it tracks container nesting,
// not role — the Volumes-detail nested sub-table passes `size="sm"`, `/backups`
// (a top-level list) keeps the component default `md`.
//
// `neutral` for both values: Full and Incremental are peers, not a good state
// and a worse one. The glyph SHAPE alone carries the distinction, and both
// glyphs take the badge's own muted foreground — an information colour on the
// incremental glyph would make one of two peers look like a state the other was
// not in, which is the exact reading the neutral tone avoids. Nothing rests on
// colour: the label says "Incremental" or "Full" in words and the glyphs differ
// in shape. Full draws the Backup entity mark (`BK_PATH.archive`) — the one
// archive geometry the nav item, list H1, Create button and empty state all
// read from, so the chip can never drift from the entity.
export function IncrementalCell({ incremental, size }: { incremental: boolean; size?: "sm" | "md" }) {
  return (
    <ReasonTooltip
      reason={
        incremental
          ? "Incremental: stores only the delta since the last backup"
          : "Full: a complete copy of the volume"
      }
    >
      <Badge
        tone="neutral"
        mono
        size={size}
        icon={<BkGlyph d={incremental ? BK_PATH.incr : BK_PATH.archive} size={13} sw={1.7} />}
        iconColor="var(--text-muted)"
      >
        {incremental ? "Incremental" : "Full"}
      </Badge>
    </ReasonTooltip>
  );
}
