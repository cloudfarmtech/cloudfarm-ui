"use client";

/**
 * ViewInstanceSnapshotDialog — the instance snapshot's read-only surface.
 *
 * Lives here, beside `ViewSnapshotDialog` (its volume-snapshot sibling),
 * because TWO screens open it: the Instance Snapshots list, and the Snapshots
 * section of an instance's own detail page. A closure inside the list
 * controller would leave the detail page with only inert text to print.
 */

import * as React from "react";

import { ViewDialog, type ViewDialogRow } from "@/components/patterns/ViewDialog";
import { StatusIndicator } from "@/components/patterns/status-indicator";
import { ValueLink } from "@/components/patterns/ValueCell";
import { FlGlyph, FL_PATH, InstanceSnapshotIcon } from "@/components/icons";
import { formatSize } from "@/lib/format";
import {
  backingDiskLabels,
  backingLabel,
  backingSizeGiB,
} from "@/lib/openstack/instance-snapshot";

import { type InstanceSnapshotRow, compoundStatusMeta } from "./instance-snapshot-config";
import viewStyles from "./instance-snapshot-view.module.css";

export interface ViewInstanceSnapshotDialogProps {
  open: boolean;
  onClose: () => void;
  /** The snapshot being read. `null` renders nothing. */
  snapshot: InstanceSnapshotRow | null;
  /** Launch an instance from this snapshot — the dialog's single act. Both
   *  callers route to the create form's IMAGE boot source. */
  onLaunch: (snapshot: InstanceSnapshotRow) => void;
}

/**
 * The View dialog IS the instance snapshot's detail surface — there is no
 * per-id route — so it carries the whole parameter list under the shared
 * ViewDialog layout: zone 2 is what an operator came to read, zone 3 the
 * machine-facing remainder behind the closed Details disclosure, the one act
 * sits in `primary` and a withdrawn act says why in `note`. Same treatment the
 * sibling Volume Backups dialog carries.
 *
 * The backing volume snapshots are ORDINARY Label/Value rows inside Details,
 * like the Server Groups members row — not a titled DialogSection block.
 *
 * The rows are tiered by Nova's TWO snapshot paths, because half of what
 * Glance returns is a fact on one path and an artifact on the other:
 * `snapshot_volume_backed()` bypasses `create_image()`, never writes
 * `instance_uuid` / `image_type` / `user_id`, sets `size: 0`, and the
 * force-activate branch in `nova/image/glance.py` re-stamps
 * `disk_format=raw` / `container_format=bare` on the 0-byte manifest — so on
 * the BFV path the image is `active` from the instant it appears and its
 * status, size and formats say nothing at all. Everything true there lives in
 * the backing Cinder snapshots.
 */
export function ViewInstanceSnapshotDialog({
  open,
  onClose,
  snapshot,
  onLaunch,
}: ViewInstanceSnapshotDialogProps) {
  const row = snapshot;
  if (!row) return null;
  const meta = compoundStatusMeta(row);
  const bfv = row.backing.length > 0;
  const isError =
    row.compoundStatus === "error" ||
    row.compoundStatus === "backing-missing";
  const canLaunch = row.compoundStatus === "available";

  const rows: ViewDialogRow[] = [
    { label: "Status", value: <StatusIndicator kind={meta.kind} label={meta.label} /> },
    // Which of the two paths this snapshot came from. It is the row that
    // makes every number under it readable — without it `Size 0 B` and
    // `Status Active` on a BFV snapshot read as facts.
    { label: "Backing", value: backingLabel(row.backing) },
    {
      label: "Size",
      value: bfv ? backingSizeGiB(row.backing) : row.imageSize,
      type: "size",
      from: bfv ? "GiB" : "B",
    },
    // Same shape as the sibling's Source Volume row: a resolved name is a
    // `link`, a join miss falls back to the raw id as a `mono` identifier.
    // `sourceInstanceId` itself comes from `serverIdForSnapshot`
    // (`_lib/snapshot-join.ts`): Glance `instance_uuid` on the image-backed
    // path, or the backing Cinder-snapshot → source-volume → attached-server
    // chain on the boot-from-volume path (which never sets `instance_uuid` —
    // Nova's `snapshot_volume_backed()` bypasses `create_image()` entirely).
    // Neither hop resolving (the source volume was deleted or reattached
    // elsewhere) leaves both null and the row honestly shows nothing — never a
    // fabricated link.
    row.sourceInstanceName && row.sourceInstanceId
      ? {
          label: "Source Instance",
          value: row.sourceInstanceName,
          type: "link" as const,
          href: `/servers/${row.sourceInstanceId}`,
          title: `Open instance ${row.sourceInstanceName}`,
        }
      : {
          label: "Source Instance",
          value: row.sourceInstanceId,
          type: "mono" as const,
          clip: "middle" as const,
        },
    // min_disk / min_ram are a real floor Nova enforces at launch
    // (FlavorDiskSmallerThanMinDisk / FlavorMemoryTooSmall), and on the
    // image-backed path min_disk is max(source image min_disk, the source
    // flavor's root_gb) — genuinely useful when picking a flavor. On the BFV
    // path they are inherited from the volume's thin image metadata and are
    // unrelated to the actual disks, so they are suppressed rather than shown
    // as a misleading 0 beside a 40 GiB backing snapshot.
    ...(!bfv
      ? [
          { label: "Minimum Disk", value: row.minDisk, type: "size" as const, from: "GiB" as const },
          { label: "Minimum RAM", value: row.minRam, type: "size" as const, from: "MiB" as const },
        ]
      : []),
    // Glance refuses to delete a protected image (403) — the direct answer to
    // "can I remove this", stated as a plain word, not a chip.
    {
      label: "Protected",
      value: row.protected,
      type: "boolean",
      labels: { on: "Yes", off: "No" },
    },
    { label: "Created", value: row.created_at, type: "datetime" },
    { label: "Updated", value: row.updated_at, type: "datetime" },
  ];

  // Each backing snapshot as its own row, labelled by the role its bdm entry
  // gives it. A resolved snapshot links to the collection — there is no
  // per-id volume-snapshot ROUTE in this UI — and is shown BY NAME, never by
  // its raw id (asserted in e2e/instance-snapshots.spec.ts).
  const diskLabels = backingDiskLabels(row.backing);
  const backingRows: ViewDialogRow[] = row.backing.map((b, i) => ({
    label: diskLabels[i],
    value: b.missing ? (
      <span className={viewStyles.disk}>
        <span className={viewStyles.missingId}>{b.id}</span>{" "}
        <span className={viewStyles.missingReason}>
          — missing, deleted outside this snapshot
        </span>
      </span>
    ) : (
      <span className={viewStyles.disk}>
        <ValueLink
          href="/volume-snapshots"
          value={b.name || b.id}
          title="Open volume snapshots"
        />
        {/* Size only — no per-disk status. The compound's Status row already
            carries state for the whole artifact (`deriveCompoundStatus`
            resolves to `available` only when every backing snapshot is), so
            repeating it per disk would say the same thing twice. */}
        <span className={viewStyles.diskMeta}>
          {` · ${formatSize(b.size, "GiB") ?? "—"}`}
        </span>
      </span>
    ),
  }));

  const technical: ViewDialogRow[] = [
    ...backingRows,
    { label: "Description", value: row.description },
    { label: "Visibility", value: row.visibility, type: "mono" },
    // The image the SOURCE INSTANCE was booted from — the snapshot's lineage.
    // There is no name join for it, so the id itself is the link text.
    row.baseImageRef
      ? {
          label: "Source Image",
          value: row.baseImageRef,
          type: "link" as const,
          href: `/images/${row.baseImageRef}`,
          title: `Open image ${row.baseImageRef}`,
        }
      : { label: "Source Image", value: null },
    // Captured when the source INSTANCE was created and never refreshed — not
    // the user who took the snapshot, which is why the label does not claim
    // authorship of the snapshot itself.
    { label: "Instance Created By", value: row.createdByUser },
    {
      label: "Operating System",
      value: [row.osDistro, row.osVersion].filter(Boolean).join(" ") || null,
    },
    ...(bfv
      ? [{ label: "Root Device", value: row.rootDeviceName, type: "mono" as const }]
      : []),
    // Suppressed on the BFV path: `raw` / `bare` there are Nova's
    // force-activate workaround over a 0-byte manifest, not a fact about the
    // snapshot.
    ...(!bfv
      ? [
          {
            label: "Format",
            value: [row.diskFormat, row.containerFormat].filter(Boolean).join(" · ") || null,
            type: "mono" as const,
          },
        ]
      : []),
    { label: "Tags", value: row.tags, type: "tags" },
    {
      label: "Snapshot ID",
      value: row.id,
      type: "id",
      clip: "middle",
      copyLabel: "Copy snapshot ID",
    },
  ];

  return (
    <ViewDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      resourceType="instance-snapshots"
      subject={row.name || row.id}
      icon={<InstanceSnapshotIcon size={20} strokeWidth={1.6} aria-hidden="true" />}
      size="standard"
      // The compound fault is prose, not a label/value pair. `failReason`
      // is a backstop that a Nova snapshot never actually carries (see the
      // row builder), so the sentence below is what an error compound shows.
      notice={
        isError
          ? row.compoundStatus === "backing-missing"
            ? "A backing volume snapshot no longer exists, so this snapshot can’t launch or rebuild instances."
            : row.failReason || "The snapshot is in an error state."
          : undefined
      }
      noticeTone="warning"
      rows={rows}
      technical={technical}
      // The dialog's single act, right-most in the actions cluster, under the
      // same name the row kebab uses.
      primary={
        canLaunch
          ? {
              label: "Launch instance",
              icon: <FlGlyph d={FL_PATH.rocket} size={15} sw={1.7} />,
              onClick: () => onLaunch(row),
            }
          : undefined
      }
      // When the act is withdrawn the footer says why instead of leaving an
      // unexplained gap.
      note={
        !canLaunch
          ? `Launch is unavailable while the snapshot is ${meta.label.toLowerCase()}.`
          : undefined
      }
      noteTone="unavailable"
    />
  );
}
