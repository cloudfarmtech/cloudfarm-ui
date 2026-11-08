// View-model for the Volume (Cinder) detail screen. The presentational client
// renders purely from this shape, so the Cinder reads (+ Nova attachment-name
// resolution) can change without touching the UI.

import type { BackupBaseInfo } from "@/lib/openstack/backup-incremental";
import type { SnapshotRow } from "@/app/[type]/_components/snapshot-config";

export interface VolumeAttachmentRow {
  serverId: string;
  serverName: string;
  device: string;
  attachedAt: string;
  host: string;
}

/**
 * A snapshot of THIS volume — the SAME row the /volume-snapshots list and its
 * View dialog read (`SnapshotRow`), assembled by the one `toSnapshotRow`
 * mapper rather than a reduced local shape.
 *
 * It carries the whole row because `ViewSnapshotDialog` needs the description,
 * the metadata map and the raw timestamps to open a snapshot. Nothing extra is
 * fetched for them — the section's own `GET /snapshots/detail?volume_id`
 * already returns the whole snapshot.
 */
export interface VolumeSnapshotRow extends SnapshotRow {
  /** Never null on this screen — the assembler falls back to the id, so the
   *  row trash and its confirm can always name a target. */
  name: string;
}

export interface VolumeBackupRow {
  /** Cinder backup id — the row trash deletes THIS resource (not the volume). */
  id: string;
  name: string;
  kind: "Full" | "Incremental";
  status: string;
  size: number;
  created: string;
  /** `backup.fail_reason` — shown only in the error bucket (verbatim), same as
   *  the /backups list (BackupStatusCell). */
  failReason: string;
}

export interface VolumeMetaPair {
  key: string;
  value: string;
}

export interface VolumeDetailView {
  id: string;
  /** Owning project id, from Cinder's `os-vol-tenant-attr:tenant_id` extended
   *  attribute (see `use-volume-detail.ts`/`use-volumes.ts`). Undefined when
   *  the extension is unavailable/absent; `Delete` gating fails open (never locks) on an
   *  unresolved owner. */
  ownerProjectId?: string;
  uid: string;
  name: string;
  status: string;
  size: number;
  voltype: string;
  bootable: boolean;
  encrypted: boolean;
  az: string;
  source: string;
  sourceImage?: { name: string; href?: string };
  /** Raw ISO timestamp — formatted by `ValueCell`'s `ValueDateTime`, same as
   *  every other detail screen. */
  created: string;
  /** Raw ISO timestamp — formatted by `ValueCell`'s `ValueDateTime`. */
  updated: string;
  description: string;
  attachments: VolumeAttachmentRow[];
  snapshots: VolumeSnapshotRow[];
  /**
   * Size (GiB) of the volume's LATEST `available` snapshot — the one Cinder's
   * revert-to-snapshot actually targets. Undefined when there is none yet.
   * Feeds the Revert preflight gate (`VolumeFacts.latestSnapshotSize`).
   */
  latestSnapshotSize?: number;
  /** Name (or id) of that same latest `available` snapshot, and its formatted
   *  timestamp — so the Revert confirm can name the restore point instead of
   *  saying only "its most recent snapshot". Undefined when there is none. */
  latestSnapshotName?: string;
  latestSnapshotCreated?: string;
  backups: VolumeBackupRow[];
  /**
   * Incremental-backup base facts for THIS volume — ≥1 `available` backup exists
   * and, if so, the size of the latest one (max `created_at`, any incrementalness).
   * Feeds the volume-scoped Create backup gate (`VolumeFacts.backupBase`).
   * Always present ({ hasBase: false } when there are no backups).
   */
  backupBase: BackupBaseInfo;
  metadata: VolumeMetaPair[];
  /**
   * Live "Encryption" spec rows (encrypted volumes) — assembled from Cinder
   * `GET /volumes/{id}/encryption`. Optional: when absent the component falls
   * back to its static placeholder rows.
   */
  encryption?: VolumeMetaPair[];
}

import type { PageState } from "@/lib/async-state";
export type { PageState };
