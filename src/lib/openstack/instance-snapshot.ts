/**
 * instance-snapshot.ts — the BFV instance-snapshot COMPOUND model + its safe
 * compound delete. One Nova instance snapshot is
 * ONE manageable artifact even when it is physically two resources: the Glance
 * image (identity) plus the Cinder volume snapshot(s) its `block_device_mapping`
 * references (backing). This module is the single home for:
 *
 *  - the ratified SELECTION predicate (`isInstanceSnapshotImage`),
 *  - the block_device_mapping parse (`parseBackingBdm` / `parseBackingSnapshotIds`),
 *  - the derived compound status + size (`deriveCompoundStatus`, `backingSizeGiB`),
 *  - the poll-gated compound delete (`deleteInstanceSnapshotCompound`).
 *
 * The pure functions are network-free (unit tested). The delete helper joins
 * Glance + Cinder and is shared by BOTH the Instance-Snapshots surface AND the
 * Server-detail snapshot delete so NO path can orphan a backing snapshot.
 *
 * Both mechanisms are deliberate:
 *  - selection = `image_type==="snapshot" OR block_device_mapping present`
 *    (BFV never sets image_type — keying on it alone over-excludes it);
 *  - delete = for each backing snapshot in order, DELETE then POLL to a terminal
 *    state (404 ⇒ gone; reverts to `available` ⇒ busy ⇒ ABORT the image delete;
 *    `error_deleting` ⇒ ABORT), image deleted only after ALL backing reach 404.
 */

import { ApiError } from "@/lib/api";
import * as cinder from "@/lib/openstack/cinder";
import * as glance from "@/lib/openstack/glance";

/* ------------------------------- types ------------------------------------ */

/** One backing Cinder volume snapshot resolved from the image's bdm. `missing`
 *  = the referenced id no longer resolves (deleted out-of-band) → the compound
 *  is degraded ("Backing missing") and can no longer launch instances. */
export interface BackingSnapshot {
  id: string;
  status?: string;
  /** GiB (Cinder snapshot size). */
  size?: number;
  volume_id?: string;
  name?: string;
  created_at?: string;
  missing?: boolean;
  /** The bdm entry's `boot_index`: 0 is the ROOT disk, anything else (commonly
   *  -1 or null) is a data disk. Nova copies it verbatim from the source
   *  instance's own bdm, so on a multi-volume instance it is the only way to
   *  tell the boot disk from a data disk — array order does not say it. */
  bootIndex?: number | null;
  /** The bdm entry's `delete_on_termination`: what an instance launched from
   *  this snapshot inherits for that disk. */
  deleteOnTermination?: boolean;
}

export type CompoundStatusKey =
  | "available"
  | "creating"
  | "deleting"
  | "error"
  | "backing-missing"
  | "deactivated"
  | "unknown";

/* --------------------------- selection + parsing -------------------------- */

interface BdmEntry {
  source_type?: string;
  snapshot_id?: string;
  boot_index?: number | null;
  delete_on_termination?: boolean | null;
  volume_size?: number | null;
  device_name?: string | null;
}

/**
 * One backing entry as Nova wrote it into `block_device_mapping`.
 *
 * Nova's `block_device.snapshot_from_bdm()` copies `boot_index`,
 * `delete_on_termination`, `volume_size` and `device_name` from the source
 * instance's own bdm and then fills every remaining key with `null`, so these
 * four are the only ones that ever carry information. `volume_size` CAN still
 * be null (`validate_and_default_volume_size` validates a truthy value but
 * never defaults one), which is why every field but the id is optional here.
 */
export interface BackingBdmEntry {
  snapshot_id: string;
  boot_index?: number | null;
  delete_on_termination?: boolean;
  volume_size?: number | null;
  device_name?: string | null;
}

/**
 * Parse the Glance image `block_device_mapping` (a JSON-encoded STRING) into
 * its backing entries — the ones with `source_type === "snapshot"` (root
 * boot_index 0 + any data volumes, so there can be several). Absent / empty /
 * malformed input → `[]`.
 */
export function parseBackingBdm(
  bdm: string | undefined | null,
): BackingBdmEntry[] {
  if (!bdm) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(bdm);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const entries: BackingBdmEntry[] = [];
  for (const entry of parsed as BdmEntry[]) {
    if (entry && entry.source_type === "snapshot" && entry.snapshot_id) {
      entries.push({
        snapshot_id: entry.snapshot_id,
        boot_index: entry.boot_index ?? null,
        delete_on_termination:
          typeof entry.delete_on_termination === "boolean"
            ? entry.delete_on_termination
            : undefined,
        volume_size: entry.volume_size ?? null,
        device_name: entry.device_name ?? null,
      });
    }
  }
  return entries;
}

/** The backing snapshot ids alone — `parseBackingBdm` without the per-disk
 *  detail, for the selection predicate and the compound delete. */
export function parseBackingSnapshotIds(
  bdm: string | undefined | null,
): string[] {
  return parseBackingBdm(bdm).map((e) => e.snapshot_id);
}

/**
 * The ratified Instance-Snapshots selection predicate: a Glance image belongs
 * on the surface when Nova tagged it `image_type=snapshot` (image-backed path)
 * OR it carries a `block_device_mapping` (the boot-from-volume path, which never
 * sets image_type). Deliberately does NOT gate on disk_format / container_format
 * / size / status — a BFV snapshot has none of a normal image's disk fields.
 */
export function isInstanceSnapshotImage(
  img: Pick<glance.GlanceImage, "image_type" | "block_device_mapping">,
): boolean {
  return (
    img.image_type === "snapshot" ||
    parseBackingSnapshotIds(img.block_device_mapping).length > 0
  );
}

/* ------------------------------ derived state ----------------------------- */

const IMAGE_CREATING = new Set([
  "queued",
  "saving",
  "uploading",
  "importing",
]);
const BACKING_ERROR = new Set(["error", "error_deleting"]);

/**
 * Derive the ONE compound status chip from the image status + every backing
 * snapshot status. Precedence (most-severe first): error → backing-missing →
 * deleting → deactivated → creating → available → unknown.
 */
export function deriveCompoundStatus(args: {
  imageStatus: string;
  backing: BackingSnapshot[];
}): CompoundStatusKey {
  const { imageStatus, backing } = args;
  if (
    imageStatus === "killed" ||
    imageStatus === "error" ||
    backing.some((b) => b.status != null && BACKING_ERROR.has(b.status))
  )
    return "error";
  if (backing.some((b) => b.missing)) return "backing-missing";
  if (
    imageStatus === "pending_delete" ||
    imageStatus === "deleted" ||
    backing.some((b) => b.status === "deleting")
  )
    return "deleting";
  if (imageStatus === "deactivated") return "deactivated";
  if (
    IMAGE_CREATING.has(imageStatus) ||
    backing.some((b) => b.status === "creating")
  )
    return "creating";
  if (
    imageStatus === "active" &&
    backing.every((b) => b.status === "available")
  )
    return "available";
  return "unknown";
}

/** Volume-backed compound size = SUM of every backing snapshot's GiB (NEVER
 *  Glance's 0 B). A missing/absent size counts as 0. */
export function backingSizeGiB(backing: BackingSnapshot[]): number {
  return backing.reduce((sum, b) => sum + (b.size ?? 0), 0);
}

/**
 * What a snapshot is BACKED BY, as one display string — the Backing column on
 * both the Instance-Snapshots list and the Instance-detail Snapshots section.
 * A non-BFV snapshot is a plain Glance image; a BFV one references one or more
 * Cinder volume snapshots.
 */
export function backingLabel(backing: BackingSnapshot[]): string {
  if (backing.length === 0) return "Image";
  return backing.length === 1
    ? "Volume snapshot"
    : `${backing.length} volume snapshots`;
}

/**
 * Label each backing snapshot by the ROLE its bdm entry gives it: `boot_index`
 * 0 is the root disk, every other entry is a data disk numbered in bdm order.
 * Nova copies `boot_index` verbatim from the source instance's own bdm, so on a
 * multi-volume instance this is the only thing that says which snapshot is the
 * boot disk — array order does not say it. When NO entry claims boot_index 0
 * the role is genuinely unknown, and the labels fall back to neutral wording
 * rather than promoting the first entry to "root".
 */
export function backingDiskLabels(backing: BackingSnapshot[]): string[] {
  const hasRoot = backing.some((b) => b.bootIndex === 0);
  if (!hasRoot) {
    return backing.length === 1
      ? ["Backing Volume Snapshot"]
      : backing.map((_, i) => `Backing Volume Snapshot ${i + 1}`);
  }
  let data = 0;
  return backing.map((b) => {
    if (b.bootIndex === 0) return "Root Disk";
    data += 1;
    return `Data Disk ${data}`;
  });
}

/** True when any referenced backing snapshot no longer exists — the Backing
 *  cell warns rather than reporting a reference it can't resolve. */
export function backingHasMissing(backing: BackingSnapshot[]): boolean {
  return backing.some((b) => b.missing);
}

/* --------------------------- compound delete ------------------------------ */

const DEFAULT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_MAX_ATTEMPTS = 30;

export interface DeleteCompoundArgs {
  imageId: string;
  /** Backing Cinder snapshot ids (from `parseBackingSnapshotIds`). Empty for an
   *  image-backed (non-BFV) snapshot → the image is deleted directly. */
  backingSnapshotIds: string[];
  /** Poll cadence + bound (tests inject 0 / small values). */
  pollIntervalMs?: number;
  maxAttempts?: number;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Best-effort verbatim reason from Cinder's user messages; undefined if the
 *  read fails or nothing is recorded (the caller supplies a default). */
async function busyReason(id: string): Promise<string | undefined> {
  try {
    const { messages } = await cinder.listMessages(id);
    const msg = messages.find((m) => m.resource_uuid === id) ?? messages[0];
    return msg?.user_message?.trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Delete the whole compound without orphaning: backing volume snapshot(s) FIRST
 * (in order), then the Glance image — the image is deleted ONLY after every
 * backing snapshot has reached 404. Throws (aborting before the image is
 * touched) with a verbatim message when a backing snapshot can't be removed.
 */
export async function deleteInstanceSnapshotCompound({
  imageId,
  backingSnapshotIds,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
}: DeleteCompoundArgs): Promise<void> {
  for (const id of backingSnapshotIds) {
    // 1. Issue the delete. A 404 means the backing snapshot is already gone
    //    (deleted out-of-band) — skip it and proceed. Any OTHER synchronous 4xx
    //    (400 InvalidSnapshot / 403) means nothing was removed — abort before the
    //    image so the pair never orphans.
    try {
      await cinder.deleteSnapshot(id);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        continue;
      }
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        throw new Error(cinder.formatCinderError(err));
      }
      throw err;
    }

    // 2. Poll to a terminal signal. 404 ⇒ deleted, proceed; reverts to
    //    `available` ⇒ busy/dependent (SnapshotIsBusy) ⇒ abort; error_deleting
    //    ⇒ abort. Bounded.
    let deleted = false;
    // `available` is ambiguous — it is BOTH the initial pre-delete state and the
    // state Cinder reverts to when RBD can't remove a busy/dependent snapshot
    // (SnapshotIsBusy). DELETE is async (202): the first poll frequently still
    // reads `available` before the manager flips the status to `deleting`. So a
    // revert only counts once we've actually observed `deleting` — otherwise a
    // normal delete would false-abort on its first poll and orphan nothing but
    // never delete the image (a false abort on the happy path).
    let sawDeleting = false;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      let snap: cinder.Snapshot;
      try {
        snap = (await cinder.getSnapshot(id)).snapshot;
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          deleted = true;
          break;
        }
        throw err;
      }
      if (snap.status === "error" || snap.status === "error_deleting") {
        const reason = await busyReason(id);
        throw new Error(
          reason ??
            `Backing volume snapshot ${snap.name || id} could not be deleted (${
              snap.status
            }).`,
        );
      }
      if (snap.status === "available" && sawDeleting) {
        // Reverted to `available` after we saw it `deleting` → RBD gave up
        // (busy/dependent) → abort before the image so the pair never orphans.
        const reason = await busyReason(id);
        throw new Error(
          reason ??
            `Backing volume snapshot ${
              snap.name || id
            } has volumes created from it; delete those volumes first. Nothing was removed.`,
        );
      }
      if (snap.status === "deleting") {
        sawDeleting = true;
      }
      // `deleting` (RBD flatten in progress), the initial `available` (delete not
      // yet started), or any other transient — keep polling until 404 / revert /
      // the bound elapses. A snapshot that never transitions hits the bounded
      // abort below, which is safe (the image is left untouched).
      await sleep(pollIntervalMs);
    }
    if (!deleted) {
      throw new Error(
        `Timed out waiting for the backing volume snapshot ${id} to delete. Nothing else was removed.`,
      );
    }
  }

  // 3. Every backing snapshot is gone — safe to remove the image.
  await glance.deleteImage(imageId);
}
