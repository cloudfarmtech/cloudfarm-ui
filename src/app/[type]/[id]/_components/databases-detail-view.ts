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

export type { PageState };

export type DatabaseRole = "standalone" | "primary" | "replica";

export interface DatabaseReplicaRow {
  id: string;
  name: string;
  status: string;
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
  replicas: DatabaseReplicaRow[];
}

export interface DetailReads {
  instance: trove.TroveInstance;
  flavor: trove.TroveFlavor | null;
  databases: trove.TroveDatabaseRef[];
  users: trove.TroveUser[];
  backups: trove.TroveBackup[];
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

export function assembleDatabaseDetailView(reads: DetailReads): DatabaseDetailView {
  const { instance } = reads;
  // `addresses` is absent entirely when Trove has a `hostname` for the instance
  // — the view emits one or the other, never both (trove/instance/views.py:54-62)
  // — so no hostname guard is needed here: there is simply nothing to read.
  const addresses = instance.addresses ?? [];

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
    backups: reads.backups.map((b) => ({
      id: b.id,
      name: b.name,
      status: b.status,
      size: b.size ?? undefined,
      created: b.created,
    })),
    replicas: reads.replicaInstances.map((r) => ({ id: r.id, name: r.name, status: r.status })),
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
    replicas: [],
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
