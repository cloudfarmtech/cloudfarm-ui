/**
 * databases-create-body.ts — turns the create form's state into the exact
 * `POST /instances` body, and nothing else.
 *
 * Pure and UI-free so the payload rules can be unit-tested without mounting a
 * form. Ground truth: see `createInstance` in src/lib/openstack/trove.ts.
 *
 * The three payload rules that are NOT guessable from the schema:
 *
 * 1. **`configuration`, never `configuration_id`.** `apischema` advertises
 *    `configuration_id`, but `InstanceController.create` only ever reads
 *    `configuration`. Sending the advertised key attaches nothing AND returns
 *    200 — a silent no-op that looks like success.
 * 2. **`flavorRef` is the flavor's `str_id`,** not its integer `id`, which can
 *    be `null`.
 * 3. **`nics` is required in practice.** Omitting it yields an instance with
 *    only a management port, and management ports are filtered out of every
 *    read — so `addresses` comes back empty and nothing can connect. The array
 *    is capped at ONE entry by the schema.
 *
 * A RESTORE is this same body plus `restorePoint: { backupRef }`, where
 * `backupRef` is the backup's uuid (not an href). Trove then seeds the new
 * volume from that backup; the datastore `type` must match the backup's and
 * `volume.size` must hold its data.
 *
 * Omission is meaningful throughout: `volume.type` omitted takes the default
 * volume type, and an empty `allowed_cidrs` is NOT sent at all (an
 * empty array would be a different, explicit statement).
 */

export interface DatabaseCreateInput {
  name: string;
  datastoreType: string;
  datastoreVersion: string;
  /** The flavor's `str_id`. */
  flavorStrId: string;
  volumeSizeGb: number;
  networkId: string;
  /** Initial user — the only credential path, since no root account exists. */
  user: string;
  password: string;
  /** Trove rejects `host` for PostgreSQL users; the form hides it there. */
  host?: string;
  /** Initial schema. */
  schema: string;
  /** Advanced, all optional except `availabilityZone`, which is an explicit
   *  required choice (there is no "let the scheduler pick"). */
  availabilityZone: string;
  allowedCidrs?: string[];
  configurationId?: string;
  /** The backup to restore into the new database. Omitted for a plain create. */
  restoreBackupId?: string;
}

export interface TroveCreateBody {
  name: string;
  datastore: { type: string; version: string };
  flavorRef: string;
  volume: { size: number };
  nics: { network_id: string }[];
  users: { name: string; password: string; host?: string; databases: { name: string }[] }[];
  databases: { name: string }[];
  availability_zone: string;
  access?: { allowed_cidrs: string[] };
  configuration?: string;
  restorePoint?: { backupRef: string };
}

export function buildDatabaseCreateBody(input: DatabaseCreateInput): TroveCreateBody {
  const schema = input.schema.trim();
  const user: TroveCreateBody["users"][number] = {
    name: input.user.trim(),
    password: input.password,
    // Granted on the schema created in the same request — Trove 400s if a
    // user references a database not declared in `databases[]`.
    databases: [{ name: schema }],
  };
  // PostgreSQL users have no host concept; sending one is rejected.
  const host = input.host?.trim();
  if (host) user.host = host;

  const body: TroveCreateBody = {
    name: input.name.trim(),
    datastore: { type: input.datastoreType, version: input.datastoreVersion },
    flavorRef: input.flavorStrId,
    volume: { size: input.volumeSizeGb },
    nics: [{ network_id: input.networkId }],
    users: [user],
    databases: [{ name: schema }],
    availability_zone: input.availabilityZone,
  };

  const cidrs = (input.allowedCidrs ?? []).map((c) => c.trim()).filter(Boolean);
  // Omitted entirely when empty: `allowed_cidrs: []` would be an explicit
  // "no ranges", which is not what an untouched Advanced section means.
  if (cidrs.length) body.access = { allowed_cidrs: cidrs };

  // `configuration`, NOT `configuration_id` — see rule 1 above.
  if (input.configurationId) body.configuration = input.configurationId;

  // The raw uuid: `apischema` takes `backupRef` as a uuid, not a backup href.
  if (input.restoreBackupId) body.restorePoint = { backupRef: input.restoreBackupId };

  return body;
}
