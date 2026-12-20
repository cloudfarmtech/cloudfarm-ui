/**
 * databases-detail-view.ts — view-model + pure assembler for `/databases/[id]`
 * (Trove). Mirrors `load-balancers-detail-view.ts`'s shape: the screen never
 * touches `trove.*` raw API types directly, only this file and
 * `use-database-detail.ts` know the wire shape.
 *
 * Fields that can NEVER be filled for a non-admin caller (no AZ, no volume
 * type) are documented in the header of
 * `src/lib/openstack/trove.ts`.
 */

import type * as trove from "@/lib/openstack/trove";
import type { PageState } from "@/lib/async-state";
import { isTroveTransitional } from "@/app/[type]/_components/database-config";
import { isPostgres } from "@/app/[type]/new/_lib/databases-create-form";
import { ALREADY_DELETING_BLOCK, backupDeleteBlock, backupRestoreBlock, toDatabaseBackupRows, type DatabaseBackupRow as RuledBackupRow } from "@/app/[type]/_components/_lib/database-backup-rules";

export type { PageState };

export type DatabaseRole = "standalone" | "primary" | "replica";

export interface DatabaseReplicaRow {
  id: string;
  name: string;
  status: string;
  /** The version name the replica runs ("11.4"); "" when none came back. */
  version: string;
  /** Its version number ("11.4.10") when Trove reports one. */
  versionNumber: string | null;
}

export interface DatabaseSchemaRow {
  name: string;
}

export interface DatabaseUserRow {
  name: string;
  host: string;
  databases: string[];
}

export interface DatabaseBackupRow {
  id: string;
  name: string;
  status: string;
  size?: number;
  created: string;
  /** Why Trove would refuse the delete right now, as a lowercase fragment, or
   *  `null` when it can go ahead. */
  deleteBlock: string | null;
  /** How many incremental backups Trove also deletes with this one. */
  cascadeCount: number;
  /** Why this backup cannot seed a new database, as a lowercase fragment, or
   *  `null` when it can. Reads the backup alone, so it never waits on the
   *  incremental-backup check that holds Delete back. */
  restoreBlock: string | null;
}

export interface DatabaseDetailView {
  id: string;
  name: string;
  status: string;
  /** "" means omit the second header chip entirely. */
  operatingStatus: string;
  fault: { message: string; details?: string } | null;

  datastoreLabel: string;
  /** The datastore's own two parts, kept apart from the display label because
   *  compatibility checks (configuration groups, flavors) match on them and
   *  splitting the label back on a space is a guess about the label's shape. */
  datastoreType: string;
  datastoreVersion: string;
  versionNumber: string | null;
  /** Raw flavor ref off the instance — `str_id` is the join key (never `id`). */
  flavorStrId: string | null;
  /** The flavor's NAME alone — the label the Flavor slot shows. Falls back to
   *  the raw flavor ref when the catalogue read has not resolved it. */
  flavorName: string;
  /** "2 vCPU · 8 GB" — never shown inline; it rides the Flavor link's title,
   *  the same way ServerDetailClient's Flavor slot does. "" when the flavor did
   *  not resolve. */
  flavorSpecs: string;
  volumeSize: number | null;
  volumeUsed: number | null;
  /**
   * The instance's FLOATING IP — the address a client outside the project
   * connects to, and the only one that is routable.
   *
   * `load_simple_instance_addresses` appends, per user port, every IPv4 fixed
   * IP as a `private` entry FIRST and only then the port's first floating IP
   * as a `public` one (trove/instance/models.py:165-178). So `addresses[0]` is
   * always a private address, including on a public instance — reading the
   * connection address off index 0 showed the unroutable one.
   *
   * `null` on a private instance, and while one is still BUILDING.
   */
  publicAddress: string | null;
  /**
   * The instance's fixed IPs, reachable from inside the project. Several when
   * the instance has more than one user port; IPv6 never appears — Trove
   * filters it out of `addresses` entirely (`netutils.is_valid_ipv4`, with the
   * upstream `TODO(lxkong): IPv6 is not supported` beside it).
   */
  privateAddresses: string[];
  /**
   * The Neutron network id the instance's user port sits on — NOT a name.
   * `load_simple_instance_addresses` builds each `private` entry as
   * `{address, type, network: port['network_id']}`, so this is the only place
   * a caller can learn which network a database lives on.
   *
   * `null` whenever no private address is serialized yet: the instance is
   * still BUILDING (`addresses` is `[]` until the server settles), the port
   * was filtered by a configured `ip_regex`, or only a floating IP is
   * present (a `public` entry carries no `network`). Consumers treat that as
   * "no default", never as an error.
   */
  networkId: string | null;
  /** The network's NAME, once Neutron resolved it. Null while the read is in
   *  flight or if it failed; the field degrades to the id, which is still a
   *  legal link target. */
  networkName: string | null;
  isPublic: boolean;
  allowedCidrs: string[];
  /**
   * Whether the instance record actually CARRIES an `allowed_cidrs` list, as
   * opposed to us defaulting it to `[]` above.
   *
   * This is the difference between a safe access write and a destructive one.
   * `update_access` clears the instance's security-group ingress rules
   * whenever the stored list differs from the submitted one, and only re-adds
   * rules when the submitted list is non-empty
   * (trove/taskmanager/models.py:1531-1553). On an instance whose `access`
   * column has never been written the stored value is `None`, every submit
   * necessarily sends `[]`, and `None != []` — so the rules are cleared and
   * nothing replaces them. The instance stops accepting connections, with no
   * error and no fault.
   *
   * That is upstream behaviour (upstream source; not observed).
   */
  allowedCidrsRecorded: boolean;
  role: DatabaseRole;
  replicaOfId: string | null;
  replicaOfName: string | null;
  configuration: { id: string; name: string } | null;
  locality: string | null;
  createdAt: string;
  updatedAt: string | null;
  serviceStatusUpdatedAt: string | null;

  databases: DatabaseSchemaRow[];
  users: DatabaseUserRow[];
  backups: DatabaseBackupRow[];
  /** True when at least one backup row is blocked because the incremental-backups
   *  check failed, so the section can offer a Retry for it. */
  backupsCheckFailed: boolean;
  replicas: DatabaseReplicaRow[];
  /** How many replicas the instance record lists. `replicas` can hold fewer
   *  while their reads are unresolved, failed or past the fan-out bound. */
  replicaCount: number;
}

export interface DetailReads {
  instance: trove.TroveInstance;
  flavor: trove.TroveFlavor | null;
  databases: trove.TroveDatabaseRef[];
  users: trove.TroveUser[];
  backups: trove.TroveBackup[];
  /** The PROJECT's backups, which Trove cascades a delete across by
   *  `parent_id` regardless of the source instance: an incremental of another
   *  database can hang off a backup shown here. `"loading"` / `"error"` while
   *  that read has not settled or failed; the Delete is blocked until it has. */
  projectBackups: trove.TroveBackup[] | "loading" | "error";
  /** What a refetch of the project list, made for exactly the ids it was
   *  missing, settled to. `"absent"`: the list still lacks them, so their rules
   *  come from this instance's own backups. `"error"`: that read failed.
   *  Undefined while no such refetch has settled — the rows stay blocked. */
  missingFromProject?: "absent" | "error";
  /** Backups whose delete Trove accepted and whose row has not disappeared:
   *  their Restore and Delete are blocked as already being deleted. */
  pendingBackupDeletes?: ReadonlySet<string>;
  /** Fan-out reads for `replicas[]` (ids-only on the instance record) and, for
   *  a replica instance, its single primary — both resolved to name/status. */
  replicaInstances: trove.TroveInstance[];
  replicaOfInstance: trove.TroveInstance | null;
  /** Neutron-resolved name for `networkId`. Null when the read failed or has
   *  not landed — the field then shows the id rather than nothing. */
  networkName?: string | null;
}

/** "2 vCPU · 8 GB" from a Trove flavor; "" when it did not resolve. */
function flavorSpecs(flavor: trove.TroveFlavor | null): string {
  if (!flavor) return "";
  return [
    flavor.vcpus != null ? `${flavor.vcpus} vCPU` : null,
    flavor.ram != null ? `${Math.round(flavor.ram / 1024)} GB` : null,
  ]
    .filter((v): v is string => !!v)
    .join(" · ");
}

function role(instance: trove.TroveInstance): DatabaseRole {
  if (instance.replica_of) return "replica";
  if (instance.replicas && instance.replicas.length > 0) return "primary";
  return "standalone";
}

const CHECKING_BLOCK = "checking incremental backups…";
const CHECK_FAILED_BLOCK = "couldn’t check incremental backups";

/** The Backups section's notice when that check failed: the row reason above,
 *  plus what it costs the operator. */
export const BACKUPS_CHECK_FAILED_NOTICE = "Couldn’t check incremental backups, so Delete stays unavailable.";

/** This instance's backups, with the delete rules read off the project-wide
 *  list merged with this instance's own rows (an incremental can reach this
 *  instance's list before the project list's next read). Without the project
 *  list the cascade is unknown, so Delete stays blocked; a backup that list
 *  still lacks after a refetch for it takes its rules from the merged rows. */
function assembleBackupRows(reads: DetailReads): DatabaseBackupRow[] {
  const { projectBackups, missingFromProject, pendingBackupDeletes } = reads;
  const listed = Array.isArray(projectBackups) ? new Set(projectBackups.map((b) => b.id)) : null;
  let ruled: Map<string, RuledBackupRow> | null = null;
  if (Array.isArray(projectBackups)) {
    const byId = new Map<string, trove.TroveBackup>();
    for (const b of projectBackups) byId.set(b.id, b);
    for (const b of reads.backups) byId.set(b.id, b);
    ruled = new Map(toDatabaseBackupRows(Array.from(byId.values())).map((r) => [r.id, r] as const));
  }
  return reads.backups.map((b) => {
    const missing = !listed?.has(b.id);
    const row = !missing || missingFromProject === "absent" ? ruled?.get(b.id) : undefined;
    const failed = projectBackups === "error" || (missing && missingFromProject === "error");
    const deleting = pendingBackupDeletes?.has(b.id) ?? false;
    return {
      id: b.id,
      name: b.name,
      status: b.status,
      size: b.size ?? undefined,
      created: b.created,
      deleteBlock: deleting ? ALREADY_DELETING_BLOCK : row ? backupDeleteBlock(row) : failed ? CHECK_FAILED_BLOCK : CHECKING_BLOCK,
      cascadeCount: row?.descendantIds.length ?? 0,
      restoreBlock: deleting ? ALREADY_DELETING_BLOCK : backupRestoreBlock(b),
    };
  });
}

export function assembleDatabaseDetailView(reads: DetailReads): DatabaseDetailView {
  const { instance } = reads;
  // `addresses` is absent entirely when Trove has a `hostname` for the instance
  // — the view emits one or the other, never both (trove/instance/views.py:54-62)
  // — so no hostname guard is needed here: there is simply nothing to read.
  const addresses = instance.addresses ?? [];
  const backups = assembleBackupRows(reads);

  return {
    id: instance.id,
    name: instance.name,
    status: instance.status,
    operatingStatus: instance.operating_status ?? "",
    fault: instance.fault ? { message: instance.fault.message, details: instance.fault.details } : null,

    datastoreLabel: `${instance.datastore.type} ${instance.datastore.version}`.trim(),
    datastoreType: instance.datastore.type,
    datastoreVersion: instance.datastore.version,
    versionNumber: instance.datastore.version_number ?? null,
    flavorStrId: instance.flavor?.id ?? null,
    // The NAME alone. The specs ("db.medium · 2 vCPU · 8 GB") ride the link's
    // title and are one click away in the flavor dialog.
    flavorName: reads.flavor?.name ?? instance.flavor?.id ?? "",
    flavorSpecs: flavorSpecs(reads.flavor),
    volumeSize: instance.volume?.size ?? null,
    volumeUsed: instance.volume?.used ?? null,
    publicAddress: addresses.find((a) => a.type === "public")?.address ?? null,
    privateAddresses: addresses.filter((a) => a.type === "private").map((a) => a.address),
    networkId: addresses.find((a) => a.type === "private" && a.network)?.network ?? null,
    networkName: reads.networkName ?? null,
    isPublic: instance.access?.is_public ?? false,
    allowedCidrs: instance.access?.allowed_cidrs ?? [],
    allowedCidrsRecorded: instance.access?.allowed_cidrs !== undefined,
    role: role(instance),
    replicaOfId: instance.replica_of?.id ?? null,
    replicaOfName: reads.replicaOfInstance?.name ?? instance.replica_of?.id ?? null,
    configuration: instance.configuration ? { id: instance.configuration.id, name: instance.configuration.name } : null,
    locality: instance.locality ?? null,
    createdAt: instance.created,
    updatedAt: instance.updated ?? null,
    serviceStatusUpdatedAt: instance.service_status_updated ?? null,

    databases: reads.databases.map((d) => ({ name: d.name })),
    users: reads.users.map((u) => ({ name: u.name, host: u.host, databases: u.databases.map((d) => d.name) })),
    backups,
    backupsCheckFailed: backups.some((b) => b.deleteBlock === CHECK_FAILED_BLOCK),
    replicas: reads.replicaInstances.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      version: r.datastore?.version ?? "",
      versionNumber: r.datastore?.version_number ?? null,
    })),
    replicaCount: instance.replicas?.length ?? 0,
  };
}

export function emptyDatabaseDetailView(id: string): DatabaseDetailView {
  return {
    id,
    name: "",
    status: "",
    operatingStatus: "",
    fault: null,
    datastoreLabel: "",
    datastoreType: "",
    datastoreVersion: "",
    versionNumber: null,
    flavorStrId: null,
    flavorName: "",
    flavorSpecs: "",
    volumeSize: null,
    volumeUsed: null,
    publicAddress: null,
    privateAddresses: [],
    networkId: null,
    networkName: null,
    isPublic: false,
    allowedCidrs: [],
    allowedCidrsRecorded: false,
    role: "standalone",
    replicaOfId: null,
    replicaOfName: null,
    configuration: null,
    locality: null,
    createdAt: "",
    updatedAt: null,
    serviceStatusUpdatedAt: null,
    databases: [],
    users: [],
    backups: [],
    backupsCheckFailed: false,
    replicas: [],
    replicaCount: 0,
  };
}

/**
 * Whether a configuration group can be attached to this instance.
 *
 * Trove refuses the attach outright when the group's datastore version is not
 * the instance's — `400 "Datastore Version on Configuration <id> does not
 * match the Datastore Version on the instance <id>"`. Offering every group in
 * the project would let the operator discover that only after submitting;
 * worse, the group already attached to an instance can drift out of
 * compatibility (a group registered for MariaDB 11.4 sitting on an 11.8
 * instance), so detaching it is a one-way door with no way back through the
 * product.
 *
 * Matched on the datastore NAME and the version's display name together.
 * `datastore_version_id` is the exact key, but the instance record carries
 * only its datastore's type and version name, and resolving the uuid would
 * cost a second read to say the same thing — the pair is unambiguous because
 * a version name only repeats ACROSS datastores, which the name pins down.
 */
export function configurationFitsInstance(
  group: { datastore_name?: string; datastore_version_name?: string },
  view: Pick<DatabaseDetailView, "datastoreType" | "datastoreVersion">,
): { fits: boolean; reason?: string } {
  const groupDatastore = group.datastore_name ?? "";
  const groupVersion = group.datastore_version_name ?? "";
  // A group that declares neither is not evidence of a mismatch — Trove is
  // the authority, and refusing to offer it would hide a usable group.
  if (!groupDatastore && !groupVersion) return { fits: true };
  if (groupDatastore === view.datastoreType && groupVersion === view.datastoreVersion) {
    return { fits: true };
  }
  return {
    fits: false,
    reason: `For ${`${groupDatastore} ${groupVersion}`.trim()} — this database runs ${view.datastoreType} ${view.datastoreVersion}`,
  };
}

/**
 * The name "Back up now" prefills. It carries a timestamp because a plain
 * `<instance>-backup` default would collide with a backup already taken under
 * that exact name — Trove accepts the duplicate, leaving two rows
 * distinguishable only by their Created column.
 *
 * Local time at minute resolution: the operator reads this name beside a
 * Created column rendered in their own timezone, and two backups inside one
 * minute is not something anyone does by accident.
 */
export function defaultBackupName(instanceName: string, now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `${instanceName}-${stamp}`;
}

/* -------------------------------- upgrade ---------------------------------- */

/** A version as Trove names it and, when it reports one, numbers it. */
interface VersionRef {
  name: string;
  number: string | null;
}

const hasDigits = (v: string) => /\d/.test(v);

/**
 * Numeric order of two version strings, comparing their digit runs left to
 * right with a missing part as 0, so "11.8" sorts above "11.4" and "10.6" (a
 * string sort puts "10.6" above "9.9"). `null` when either side has no digits:
 * "latest" or "stable" has no place in the order, and guessing one is how a
 * downgrade gets offered.
 */
function compareVersions(a: string, b: string): number | null {
  if (!hasDigits(a) || !hasDigits(b)) return null;
  const pa = a.match(/\d+/g)!.map(Number);
  const pb = b.match(/\d+/g)!.map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** Orders two versions like with like: by number when both carry one, else by
 *  name. A number against a bare name would read "11.8.2" above "11.8". */
function compareRefs(a: VersionRef, b: VersionRef): number | null {
  return a.number !== null && b.number !== null ? compareVersions(a.number, b.number) : compareVersions(a.name, b.name);
}

const targetRef = (v: trove.TroveDatastoreVersion): VersionRef => ({ name: v.name, number: v.version ?? null });
const currentRef = (view: Pick<DatabaseDetailView, "versionNumber" | "datastoreVersion">): VersionRef => ({
  name: view.datastoreVersion,
  number: view.versionNumber,
});
const replicaRef = (r: DatabaseReplicaRow): VersionRef => ({ name: r.version, number: r.versionNumber });

type UpgradeView = Pick<DatabaseDetailView, "datastoreVersion" | "versionNumber" | "role" | "replicas">;

/** The database's own datastore among the listed ones, matched on its name. */
export function datastoreFor(
  datastores: readonly trove.TroveDatastoreEntry[] | undefined,
  view: Pick<DatabaseDetailView, "datastoreType">,
): trove.TroveDatastoreEntry | undefined {
  return datastores?.find((d) => d.name === view.datastoreType);
}

/** Active versions of the datastore that are provably newer than the one the
 *  database runs, oldest first. The same version is excluded by name, and so is
 *  any version whose order against the current one cannot be told.
 *
 *  Only newer: MySQL and MariaDB convert their data files on the way up and do
 *  not start on files written by a newer major version, so an older target ends
 *  in ERROR with no rollback. */
function newerVersions(
  entry: trove.TroveDatastoreEntry | undefined,
  view: UpgradeView,
): trove.TroveDatastoreVersion[] {
  if (!entry) return [];
  const current = currentRef(view);
  return (entry.versions ?? [])
    .filter((v) => v.active !== false && v.name !== view.datastoreVersion)
    .filter((v) => (compareRefs(targetRef(v), current) ?? 0) > 0)
    .sort((a, b) => compareVersions(a.version ?? a.name, b.version ?? b.name) ?? 0);
}

/**
 * The versions this database can be upgraded to, oldest first: the newer active
 * versions of its own datastore (see `newerVersions`).
 *
 * On a primary the target is also no newer than any replica. A replica must run
 * the source's version or newer, and Trove checks none of it. A replica whose
 * version cannot be ordered against the target rules the target out.
 */
export function upgradeTargets(
  entry: trove.TroveDatastoreEntry | undefined,
  view: UpgradeView,
): trove.TroveDatastoreVersion[] {
  const newer = newerVersions(entry, view);
  if (view.role !== "primary") return newer;
  return newer.filter((v) => view.replicas.every((r) => (compareRefs(targetRef(v), replicaRef(r)) ?? 1) <= 0));
}

/**
 * Why Upgrade is unavailable right now, as a lowercase fragment, or `null` when
 * it can go ahead. Trove checks nothing before it starts an upgrade, so this is
 * the only gate, and it is read again wherever the write could go out.
 *
 * `datastores` is the datastore list once it has loaded and `undefined` before.
 * A primary is blocked when newer versions exist but none is at or below its
 * oldest replica. Without the list that is judged from the replicas alone: one
 * runs nothing newer than the primary, so no newer target can satisfy it.
 */
export function upgradeBlock(
  view: Pick<DatabaseDetailView, "status" | "datastoreType" | "datastoreVersion" | "versionNumber" | "role" | "replicas" | "replicaCount">,
  datastores?: readonly trove.TroveDatastoreEntry[],
): string | null {
  if (isPostgres(view.datastoreType)) return "not supported for PostgreSQL";
  if (isTroveTransitional(view.status)) return "locked";
  if (view.status === "RESTART_REQUIRED") return "restart first";
  if (view.status !== "ACTIVE") return "not active";
  const current = currentRef(view);
  if (!hasDigits(current.number ?? current.name)) return "version order unknown";
  if (view.role === "primary") {
    if (view.replicas.length < view.replicaCount) return "replica versions unknown";
    if (view.replicas.some((r) => compareRefs(replicaRef(r), current) === null)) return "replica versions unknown";
    if (datastores) {
      const entry = datastoreFor(datastores, view);
      if (newerVersions(entry, view).length > 0 && upgradeTargets(entry, view).length === 0) return "upgrade replicas first";
    } else if (view.replicas.some((r) => (compareRefs(replicaRef(r), current) ?? 0) <= 0)) {
      return "upgrade replicas first";
    }
  }
  return null;
}

/**
 * The refusal for upgrading to `versionId` right now, as a lowercase fragment,
 * or `null` when the write may go out: the database's own block, or the chosen
 * version no longer being one of its targets. Read live at the picker's submit,
 * at the confirm and again, on fresh reads, immediately before the write.
 */
export function upgradeRefusal(
  view: Parameters<typeof upgradeBlock>[0],
  datastores: readonly trove.TroveDatastoreEntry[] | undefined,
  versionId: string,
): string | null {
  const block = upgradeBlock(view, datastores);
  if (block) return block;
  if (!datastores) return "version list not loaded";
  return upgradeTargets(datastoreFor(datastores, view), view).some((v) => v.id === versionId)
    ? null
    : "version no longer available";
}
