/**
 * backup-incremental.ts — the SINGLE source of truth for the incremental-backup
 * gate, shared by every create-backup surface so the rule can
 * never drift into a second (wrong) copy:
 *   - the Backups-list Create dialog data layer (`use-backups.ts` builds the
 *     per-volume `hasFull` / `fullBackupSize` maps from these primitives);
 *   - the Backups-list Create dialog gate (`CreateBackupDialog`);
 *   - the volume-scoped Create backup action (`volume-actions.tsx` +
 *     `use-volume-detail.ts` / `volumes-list-controller.tsx`).
 *
 * Cinder auto-bases a new incremental on the volume's
 * LATEST `available` backup — which may itself be an incremental, NOT necessarily
 * a full. It then rejects (async 400 → a stuck `Error` backup) an incremental
 * taken after the source volume grew past that base's size. So the gate keys on
 * the newest `available` backup of ANY incrementalness, selected by max
 * `created_at` (Cinder's list has no guaranteed order — never trust array
 * position), and requires `volume.size === that base's size`.
 */

import { toUtcDate } from "@/lib/format";

/** The minimal Cinder-backup shape the gate reads. */
export interface BackupLike {
  status: string;
  size: number;
  created_at?: string | null;
}

/** The volume's incremental-base facts, derived from its backups. */
export interface BackupBaseInfo {
  /** ≥1 `available` backup exists → a base to chain the next incremental off. */
  hasBase: boolean;
  /**
   * SIZE (GiB) of the latest `available` backup (max `created_at`, ANY
   * incrementalness). Undefined only when `hasBase` is false — whenever a base
   * exists this is always set (the same loop records both), so the strict
   * `canIncremental` size check is real on every path that computes a base here.
   */
  baseSize?: number;
}

/**
 * Compute the incremental base from a volume's backups: the newest `available`
 * backup by `created_at` (NaN timestamps sort last; ties resolve to the later
 * array element — matches the original `use-backups` loop byte-for-byte so its
 * pinned `hasFull` / `fullBackupSize` outputs never shift).
 */
export function incrementalBase(backups: readonly BackupLike[]): BackupBaseInfo {
  let hasBase = false;
  let baseSize: number | undefined;
  let bestTs = -Infinity;
  for (const b of backups) {
    if (b.status !== "available") continue;
    hasBase = true;
    const ts = toUtcDate(b.created_at ?? "").getTime();
    const effTs = Number.isNaN(ts) ? -Infinity : ts;
    if (effTs >= bestTs) {
      bestTs = effTs;
      baseSize = b.size;
    }
  }
  return { hasBase, baseSize };
}

/**
 * True when an incremental would be rejected because the volume has grown past
 * its base. Fails OPEN when a base exists but its size is unknown (never a NEW
 * block beyond "no base at all") — the base-existence-only behavior for callers
 * that carry base existence but not size.
 */
export function incrementalSizeMismatch(base: BackupBaseInfo, volumeSize: number): boolean {
  return base.hasBase && base.baseSize !== undefined && base.baseSize !== volumeSize;
}

/**
 * The gate: an incremental backup is allowed only when the volume has ≥1
 * `available` base backup AND has not grown past it. No base → blocked (a full
 * must be taken first), which is also the safe default when base facts are
 * unavailable ({ hasBase: false }).
 */
export function canIncremental(base: BackupBaseInfo, volumeSize: number): boolean {
  return base.hasBase && !incrementalSizeMismatch(base, volumeSize);
}
