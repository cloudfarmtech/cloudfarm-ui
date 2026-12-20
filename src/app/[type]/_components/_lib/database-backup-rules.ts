/**
 * database-backup-rules.ts — the Trove backup rules the database surfaces
 * share: which backups run, which can be deleted and what a delete cascades
 * to, which can be restored from, and what a backup may be named.
 *
 * Pure and UI-free, so the backup list, the database detail page and the
 * create screen answer the same question the same way. API facts: see
 * `TroveBackup` in `src/lib/openstack/trove.ts`.
 */

import type { TroveBackup } from "@/lib/openstack/trove";
import { TROVE_MAX_VOLUME_GB } from "@/lib/openstack/trove-limits";
import { toUtcDate } from "@/lib/format";
import { astralCharError, maxLengthError } from "@/lib/validation/field-rules";

/* --------------------------------- status --------------------------------- */

const RUNNING = new Set(["NEW", "BUILDING", "SAVING"]);

/** Trove refuses a DELETE on a running backup younger than
 *  `running_backups_expires` (the upstream default is 3 days); an older stuck
 *  one is deletable. */
export const RUNNING_BACKUP_EXPIRY_MS = 3 * 24 * 60 * 60 * 1000;

/** The block on a backup whose delete Trove already accepted: its row stays
 *  until the next read, and a Restore or a second Delete would act on a backup
 *  that is going away. */
export const ALREADY_DELETING_BLOCK = "already being deleted";

export function isBackupRunning(status: string): boolean {
  return RUNNING.has(status);
}

/* ---------------------------------- rows ---------------------------------- */

export interface DatabaseBackupRow {
  id: string;
  name: string;
  /** `""` when absent. */
  description: string;
  status: string;
  /** GB of data on the source volume when the backup started; `null` while
   *  the backup is `NEW`. */
  sizeGb: number | null;
  /** Non-null marks an incremental backup. */
  parentId: string | null;
  incremental: boolean;
  /** `null` on a `RESTORED` (imported) backup — there is no source. */
  instanceId: string | null;
  /** The source database's name, or `null` when it cannot be resolved: the
   *  database was deleted (the id outlives it), or the instances read failed
   *  or has not settled. The cell then shows the bare id. */
  instanceName: string | null;
  datastoreName: string;
  datastoreVersion: string;
  /** `datastore.type` + `.version` fused, as `/databases` does. */
  datastoreLabel: string;
  locationRef: string;
  /** NAIVE Trove datetimes, unparsed — `""` when absent. Parse with `toUtcDate`. */
  created: string;
  updated: string;
  /** Every incremental backup built on this one, recursively. Deleting this
   *  row deletes all of them first. */
  descendantIds: string[];
  /** `created` of every running descendant. Trove applies the same 3-day
   *  running-delete refusal to each one mid-cascade, after already deleting
   *  part of the chain — so a young one blocks the delete, a stuck old one
   *  does not. */
  runningDescendantsCreated: string[];
  /** Why this backup cannot seed a new database, as a lowercase fragment, or
   *  `null` when it can. */
  restoreBlock: string | null;
}

function backupRow(b: TroveBackup, instanceNames: Map<string, string> | null): DatabaseBackupRow {
  const datastoreName = b.datastore?.type ?? "";
  const datastoreVersion = b.datastore?.version ?? "";
  const instanceId = b.instance_id ?? null;
  return {
    id: b.id,
    name: b.name,
    description: b.description ?? "",
    status: b.status,
    sizeGb: typeof b.size === "number" ? b.size : null,
    parentId: b.parent_id ?? null,
    incremental: !!b.parent_id,
    instanceId,
    instanceName: instanceId && instanceNames ? (instanceNames.get(instanceId) ?? null) : null,
    datastoreName,
    datastoreVersion,
    datastoreLabel: `${datastoreName} ${datastoreVersion}`.trim(),
    locationRef: b.locationRef ?? "",
    created: b.created ?? "",
    updated: b.updated ?? "",
    descendantIds: [],
    runningDescendantsCreated: [],
    restoreBlock: backupRestoreBlock(b),
  };
}

/**
 * Map the collection to rows and compute each row's incremental descendants
 * from `parent_id` over the WHOLE list — the one place the cascade a delete
 * will perform can be known before it happens.
 */
export function toDatabaseBackupRows(
  backups: TroveBackup[],
  instanceNames: Map<string, string> | null = null,
): DatabaseBackupRow[] {
  const rows = backups.map((b) => backupRow(b, instanceNames));
  const children = new Map<string, DatabaseBackupRow[]>();
  for (const r of rows) {
    if (!r.parentId) continue;
    const list = children.get(r.parentId) ?? [];
    list.push(r);
    children.set(r.parentId, list);
  }
  for (const r of rows) {
    const seen = new Set<string>([r.id]);
    const stack = [...(children.get(r.id) ?? [])];
    while (stack.length > 0) {
      const c = stack.pop()!;
      if (seen.has(c.id)) continue; // a malformed cycle must not loop forever
      seen.add(c.id);
      r.descendantIds.push(c.id);
      if (isBackupRunning(c.status)) r.runningDescendantsCreated.push(c.created);
      stack.push(...(children.get(c.id) ?? []));
    }
  }
  return rows;
}

/* --------------------------------- delete --------------------------------- */

/**
 * Why Trove would refuse to delete this backup right now, as a lowercase
 * fragment — or `null` when the delete can go ahead.
 */
export function backupDeleteBlock(row: DatabaseBackupRow, now: number = Date.now()): string | null {
  if (isBackupRunning(row.status) && refusedWhileRunning(row.created, now)) return "still running";
  if (row.runningDescendantsCreated.some((c) => refusedWhileRunning(c, now))) {
    return "an incremental backup of it is still running";
  }
  return null;
}

/** Trove's `(now - created).days < running_backups_expires`. An unknown
 *  `created` counts as young — refusing is the safe reading. */
function refusedWhileRunning(created: string, now: number): boolean {
  const age = created ? now - toUtcDate(created).getTime() : 0;
  return !(age >= RUNNING_BACKUP_EXPIRY_MS);
}

/**
 * Drop every selected backup that another selected backup's cascade already
 * deletes. The parent's cascade runs in the background after its 202, so the
 * child's own DELETE may be accepted too — queueing the delete twice and
 * counting it against the quota twice — or 404 and read as a failure.
 */
export function pruneCascaded<T extends { id: string }>(
  targets: T[],
  byId: Record<string, DatabaseBackupRow>,
): T[] {
  const covered = new Set<string>();
  for (const t of targets) for (const d of byId[t.id]?.descendantIds ?? []) covered.add(d);
  return targets.filter((t) => !covered.has(t.id));
}

const CONSEQUENCE =
  "Deleting a backup doesn’t affect its source database or any database already restored from it. This action cannot be undone.";

/** How many backups beyond `targets` the cascade removes. */
export function cascadeCount<T extends { id: string }>(targets: T[], byId: Record<string, DatabaseBackupRow>): number {
  const selected = new Set(targets.map((t) => t.id));
  const extra = new Set<string>();
  for (const t of targets) for (const d of byId[t.id]?.descendantIds ?? []) if (!selected.has(d)) extra.add(d);
  return extra.size;
}

export function deleteConsequence(extra: number): string {
  if (extra === 0) return CONSEQUENCE;
  const noun = extra === 1 ? "incremental backup" : "incremental backups";
  return `Also deletes ${extra} ${noun} built on it. ${CONSEQUENCE}`;
}

/* --------------------------------- restore -------------------------------- */

/** The smallest volume that holds a backup of `sizeGb` of data: Trove refuses
 *  a restore into a volume smaller than the backup's `size`, and volumes are
 *  whole gigabytes. */
export function restoreMinVolumeGb(sizeGb: number | null | undefined): number {
  return Math.max(1, Math.ceil(sizeGb ?? 0));
}

/**
 * Why this backup cannot seed a new database, as a lowercase fragment — or
 * `null` when it can. Trove restores only from a `COMPLETED`/`RESTORED` backup
 * whose datastore TYPE matches the new database and whose `size` fits the new
 * volume. A backup with no datastore on the wire has no type to match, so it
 * is refused rather than guessed at.
 */
export function backupRestoreBlock(b: Pick<TroveBackup, "status" | "size" | "datastore">): string | null {
  if (isBackupRunning(b.status)) return "still running";
  if (b.status === "FAILED") return "the backup failed";
  if (b.status !== "COMPLETED" && b.status !== "RESTORED") return "not completed";
  if (!b.datastore?.type) return "its datastore is unknown";
  if (restoreMinVolumeGb(b.size) > TROVE_MAX_VOLUME_GB) {
    return `too large for the ${TROVE_MAX_VOLUME_GB} GB volume limit`;
  }
  return null;
}

/* --------------------------------- naming --------------------------------- */

/** Trove's `non_empty_string`: 1–255 characters. */
export const BACKUP_NAME_MAX = 255;
export const BACKUP_DESCRIPTION_MAX = 255;
const HAS_ALNUM = /[0-9a-zA-Z]/;

/** Trove's `non_empty_string` for a name or description: at most 255
 *  characters, at least one letter or digit. Empty is left to the required
 *  rule (name) or omitted from the body (description). */
function troveStringError(value: string, max: number, label: string): string | undefined {
  return (
    maxLengthError(value, max, label) ??
    astralCharError(value, label) ??
    (value.trim() && !HAS_ALNUM.test(value) ? `${label} must contain a letter or a number` : undefined)
  );
}

export function backupNameError(name: string): string | undefined {
  return troveStringError(name, BACKUP_NAME_MAX, "Name");
}

export function backupDescriptionError(description: string): string | undefined {
  return troveStringError(description, BACKUP_DESCRIPTION_MAX, "Description");
}
