/**
 * databases-restore.ts — what Create database knows about the backup it was
 * opened to restore (`/databases/new?backup=<id>`), and the one place that
 * turns that into "may this form be submitted, and if not, why".
 *
 * Pure and UI-free. The banner and the form's validation both read
 * `restoreBlockMessage`, so the sentence the operator sees and the rule that
 * refuses submit cannot differ. Restore fails closed: anything short of a
 * `ready` source whose datastore type is offered blocks the form.
 */

import type { RestoreConstraint } from "./databases-create-form";

export type RestoreSource =
  | { state: "loading" }
  | { state: "error"; retry: () => void }
  | { state: "missing" }
  | { state: "blocked"; name: string; reason: string }
  | {
      state: "ready";
      id: string;
      name: string;
      /** The backup's datastore type — the only type the new database may use. */
      datastoreType: string;
      /** The backup's datastore version uuid, when Trove reports one. */
      versionId?: string;
      /** The backup's datastore version name, e.g. "11.4". */
      versionName: string;
      /** The smallest volume, in GB, that holds the backup's data. */
      minVolumeGb: number;
    };

/** The volume a restore starts at: the form's usual default, raised when the
 *  backup needs more. */
export function restoreDefaultVolumeGb(minVolumeGb: number): number {
  return Math.max(20, minVolumeGb);
}

/**
 * Why the form cannot be submitted for this restore, as one clause with no
 * full stop — or `null` when it can.
 *
 * `offeredTypes` is `null` until the datastore picker has settled: a `ready`
 * backup is not judged "not offered" against a list that has not arrived.
 */
export function restoreBlockMessage(
  restore: RestoreSource | undefined,
  offeredTypes: readonly string[] | null,
): string | null {
  if (!restore) return null;
  switch (restore.state) {
    case "loading":
      return "The backup is still loading";
    case "error":
      return "Couldn’t load the backup";
    case "missing":
      return "This backup no longer exists";
    case "blocked":
      return `This backup can’t be restored: ${restore.reason}`;
    case "ready":
      if (offeredTypes === null) return "The backup is still loading";
      return offeredTypes.includes(restore.datastoreType)
        ? null
        : `${restore.datastoreType} isn’t offered for new databases`;
  }
}

/** The restore's share of `validateDatabaseCreate`'s input. */
export function restoreConstraint(
  restore: RestoreSource | undefined,
  offeredTypes: readonly string[] | null,
): RestoreConstraint | undefined {
  if (!restore) return undefined;
  return {
    block: restoreBlockMessage(restore, offeredTypes),
    minVolumeGb: restore.state === "ready" ? restore.minVolumeGb : 1,
  };
}
