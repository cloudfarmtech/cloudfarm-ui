/**
 * trove.ts — OpenStack Trove (Managed Database) client.
 *
 * Transport: DIRECT to Trove via the proxy + X-Auth-Token, through
 * `troveBase()` (see `catalog.ts` — Trove is the one service whose base URL
 * needs the active project id appended; every other path helper here builds
 * on `troveBase()`, never `serviceBase("trove")` directly).
 *
 * Trove has no microversions (v1.0 is the only version) — no version header
 * is sent.
 *
 * Field-shape notes:
 * - `flavor.id` on an instance/flavor record is an INTEGER, and `null`
 *   whenever the underlying Nova flavor id isn't a plain integer (any
 *   UUID-style or named flavor). The real, always-present identifier is the
 *   separate `str_id` string. Resolve/compare flavors by `str_id`, never `id`.
 * - `operating_status` is `""` for the whole duration of any transition — an
 *   empty string, not absent. Render the second status chip only when it is
 *   non-empty (`docs/UI-CONVENTIONS.md`).
 * - `status` can be the literal string `"UNKNOWN"` — reachable, but not a
 *   member of Trove's own status enum. A status map keyed off that enum alone
 *   misses it; branch on it explicitly.
 * - AZ and volume type are never returned to a non-admin caller by any read
 *   (only resolvable via admin-only `server_id`/`volume_id`) — do not build a
 *   UI slot for them. This is an upstream gap, not something to work around.
 * - `addresses[0]` is never the connection address: per user port Trove lists
 *   every IPv4 fixed IP as `private` first, then that port's first floating IP
 *   as `public`. Select by `type`. IPv6 never appears, and management-network
 *   ports are excluded (upstream: trove/instance/models.py,
 *   `load_simple_instance_addresses`).
 * - `hostname` is set once at create, only when `trove_dns_support` is on
 *   (default off), and no call changes it. When it exists Trove emits it
 *   INSTEAD of `addresses` and `ip` (upstream: trove/instance/views.py).
 */

import { apiFetch } from "@/lib/api";
import { troveBase } from "@/lib/openstack/catalog";
import { toUtcDate } from "@/lib/format";

/* ---------------------------------- types --------------------------------- */

export interface TroveFlavor {
  id: number | null;
  str_id: string;
  name: string;
  ram: number;
  vcpus?: number;
  disk?: number;
  ephemeral?: number;
  links?: { rel: string; href: string }[];
}

export interface TroveDatastoreVersion {
  id: string;
  name: string;
  datastore?: string;
  active?: boolean;
  version?: string;
}

export interface TroveDatastore {
  type: string;
  version: string;
  version_number?: string;
}

export interface TroveVolume {
  size: number;
  used?: number | null;
}

export interface TroveAddress {
  address: string;
  type: string;
  network?: string;
}

/**
 * An instance's `access` block. `allowed_cidrs` is THREE-state, and the two
 * empty states mean opposite things:
 *
 * | State          | What the enforcing security group holds                  |
 * |---|---|
 * | non-empty list | ingress on the datastore ports from those ranges         |
 * | recorded `[]`  | no ingress rules at all — nothing can connect            |
 * | key absent     | Trove's `trove_security_group_rule_cidr`, default `0.0.0.0/0` |
 *
 * `access` comes back `{}` with no keys on every instance created without an
 * `access` block, and on any instance carrying a `hostname`. Never render the
 * absent state as an empty list — that states the opposite of what is in force.
 * The enforcing security group lives in Trove's own service project, so a
 * tenant can never read it; the value is echoed intent, not observed state
 * (upstream: trove/instance/views.py, trove/taskmanager/models.py).
 *
 * `is_public` moves the floating IP only and touches no security-group rule,
 * so "public" with an empty list is a routable address that accepts nothing.
 * See `updateInstance` for what a write does.
 */
export interface TroveAccess {
  is_public?: boolean;
  allowed_cidrs?: string[];
}

export interface TroveConfigurationRef {
  id: string;
  name: string;
}

export interface TroveConfiguration {
  id: string;
  name: string;
  description?: string | null;
  datastore_name?: string;
  datastore_version_name?: string;
  /** The ONLY reliable key for filtering a group to the selected version.
   *  `datastore_version_name` is a display string ("8.0") that repeats across
   *  datastores; this is the version's uuid. Without it the create form would
   *  offer a MariaDB group to a PostgreSQL instance. */
  datastore_version_id?: string;
  /** NAIVE datetimes, like every other Trove timestamp ("2024-01-15T08:49:38",
   *  no `Z`) — parse with `toUtcDate`, never `new Date`, which would read them
   *  as browser-local time.
   *  Optional only so existing fixtures keep compiling; both are present on
   *  every serialized group, list and get-one alike. */
  created?: string;
  updated?: string;
  /** GET-ONE ONLY — absent from the collection route. `ConfigurationsView`
   *  omits it, and `show()` masks secrets through `strutils.mask_dict_password`
   *  before serializing, so a masked value must never be written back. */
  values?: Record<string, unknown>;
  /** GET-ONE ONLY — computed inside `show()`. This is this resource's
   *  `volume.used`: a list column built on it would be permanently blank. */
  instance_count?: number;
  /** GET-ONE ONLY — the datastore version's point release ("8.0.36"), as
   *  opposed to `datastore_version_name`'s display string ("8.0"). */
  datastore_version_number?: string;
}

/**
 * One entry of `GET /datastores/versions/{version_id}/parameters` — the
 * catalogue of parameters a configuration group for that version may set.
 *
 * `min`/`max` are present only for the numeric types, and `restart_required`
 * is the flag the detail page warns on BEFORE a write: editing such a
 * parameter restarts every attached database, not just re-applies to it.
 */
export interface TroveVersionParameter {
  name: string;
  datastore_version_id?: string;
  /** EXACTLY four values — `integer` | `string` | `boolean` | `float`.
   *  `ConfigurationParameterView`'s mapper supports no others. */
  type: string;
  /** OMITTED when null, and only ever present for `integer`/`float`. `0` IS
   *  returned, so the test is `!= null`, never truthiness. */
  min?: number;
  max?: number;
  /** A real JSON boolean — the view coerces the stored 1/0. */
  restart_required?: boolean;
}

/** An entry of `GET /configurations/{id}/instances`. Name-bearing, unlike
 *  `TroveInstanceRef` (the ids-only shape the instance record uses for
 *  replicas), and carrying no status — the route serializes exactly these two
 *  fields, so a status chip here would need a per-row fan-out. */
export interface TroveConfigurationInstanceRef {
  id: string;
  name: string;
}

/** `GET /datastores` — every datastore AND its versions in one response, which
 *  is why the create form reads it rather than `GET /datastores/{id}/versions`
 *  per datastore. `default_version` is optional and may be absent on every
 *  datastore, so the form never relies on a server-provided default. */
export interface TroveDatastoreEntry {
  id: string;
  name: string;
  versions: TroveDatastoreVersion[];
  default_version?: string;
}

export interface TroveFault {
  message: string;
  details?: string;
  created?: string;
}

export interface TroveInstanceRef {
  id: string;
  links?: { rel: string; href: string }[];
}

/** `GET /instances/{id}` — the detail read. Every field is optional except
 *  `id`/`name`/`status`: the serializer omits absent branches rather than
 *  nulling them. */
export interface TroveInstance {
  id: string;
  name: string;
  status: string;
  operating_status?: string;
  datastore: TroveDatastore;
  flavor: TroveInstanceRef;
  volume?: TroveVolume;
  local_storage?: { used: number };
  addresses?: TroveAddress[];
  hostname?: string;
  ip?: string[];
  access?: TroveAccess;
  replica_of?: TroveInstanceRef;
  replicas?: TroveInstanceRef[];
  fault?: TroveFault;
  configuration?: TroveConfigurationRef;
  created: string;
  updated?: string;
  service_status_updated?: string;
  locality?: string;
  region?: string;
  /** Admin-only response fields — absent entirely for a non-admin caller. */
  tenant_id?: string;
  server_id?: string;
  volume_id?: string;
  /** Only present once, right after a root-enable call — never rendered. */
  password?: string;
}

export interface TroveDatabaseRef {
  name: string;
}

export interface TroveUser {
  name: string;
  host: string;
  databases: TroveDatabaseRef[];
}

/** One serializer for both `GET /backups` and `GET /backups/{id}` — the
 *  collection and the get-one carry the same fields (upstream:
 *  trove/backup/views.py). There is no failure reason, no backup type and no
 *  restore count anywhere; an incremental backup is one with a non-null
 *  `parent_id`.
 *
 *  `status`: `NEW`/`BUILDING` are running (poll — the source instance reports
 *  `BACKUP` meanwhile); `SAVING` is defined but never set, and is treated as
 *  running; `COMPLETED`/`RESTORED` are settled and restorable; `FAILED` is
 *  settled with no reason given (an instance `reset_status` also sets it);
 *  `DELETE_FAILED` is effectively never visible.
 *
 *  Restore is not a backup action: it is `POST /instances` with
 *  `"restorePoint": {"backupRef": "<id>"}`, refused unless the backup is
 *  `COMPLETED`/`RESTORED`, its `size` fits the new volume and the datastore
 *  TYPE matches (the version is not checked). */
export interface TroveBackup {
  id: string;
  name: string;
  description?: string | null;
  status: string;
  /** GB, float, the data volume's USED space when the backup started — not the
   *  size of the stored file. `null` while the backup is `NEW` (upstream:
   *  trove/guestagent/datastore/service.py). */
  size?: number | null;
  created: string;
  updated?: string;
  /** Non-null marks an incremental backup. */
  parent_id?: string | null;
  /** Kept after the source instance is deleted (no FK, and neither delete
   *  path touches backups), so it may not resolve — show it bare, never as a
   *  link. `null` on a `RESTORED` (imported) backup. */
  instance_id: string | null;
  locationRef?: string | null;
  project_id?: string;
  datastore?: TroveDatastore & { version_id?: string };
}

/* ---------------------------------- paging ---------------------------------- */

/** One page of a Trove collection under its envelope key. `links` is ABSENT
 *  entirely on the last page. */
type TrovePage<T> = Partial<Record<string, T[]>> & { links?: { rel: string; href: string }[] };

/** Safety bound on the marker loop. Deliberately generous: this is a runaway
 *  backstop for a malformed `next` link, NOT a cap on a legitimately large
 *  project. It bounds one read at 1000 pages — 20,000 rows at the upstream
 *  default page size of 20. The page size is a per-deployment setting, so the
 *  loop never assumes that number, only that `next` tells the truth. Reaching
 *  the bound throws rather than returning a short list. */
const MAX_PAGES = 1000;

/**
 * Pull the `marker` out of Trove's own `next` href.
 *
 * The href's ORIGIN and PATH are unusable (see `collectPages`), but its query
 * string is computed server-side from Trove's id-ordered collection, before
 * `InstancesView.data()` re-sorts the page by `created` DESC. That makes it
 * the only trustworthy marker — the last element of the serialized array is
 * the page's oldest-created row, which is an arbitrary point in id order and
 * would make `WHERE id > marker` both skip and duplicate rows.
 */
function markerFromHref(href: string): string | undefined {
  const q = href.indexOf("?");
  if (q < 0) return undefined;
  return new URLSearchParams(href.slice(q + 1)).get("marker") ?? undefined;
}

/** Fallback when a `next` link carries no `marker`: the page's maximum `id`,
 *  since Trove cuts pages on `id` ASC. Less reliable than the server's own
 *  marker — JS string comparison need not match the database's collation — so
 *  it is only ever used when the href gives us nothing.
 *
 *  Instances and configuration groups share this rule. Backups do NOT: their
 *  marker is an integer offset over `updated DESC`, so `listBackups` never
 *  falls back to an id. */
function maxId(batch: { id: string }[]): string | undefined {
  let max: string | undefined;
  for (const i of batch) if (max === undefined || i.id > max) max = i.id;
  return max;
}

/**
 * Read a Trove collection to exhaustion, in wire order.
 *
 * WHY THE LOOP: every page is capped by a per-collection `*_page_size`, and the
 * cap cannot be raised by a query param (`pagination_limit` is `min(limit,
 * default)`). A single request would silently truncate any project larger than
 * one page — a wrong list that looks complete. Never send `?limit=0` — it is a
 * hard HTTP 500.
 *
 * The presence of a `next` link is the ONLY termination signal besides an empty
 * page. The loop never infers the end from a page's length: the page size is a
 * per-deployment setting, and hard-coding the upstream default would silently
 * truncate any cluster configured lower.
 *
 * We never FETCH `links[].href`. Trove builds those hrefs from `request.host`
 * plus a hardcoded `/v1.0/{project}` path, dropping the
 * `/api/openstack/<region>/trove` proxy prefix, so every one of them 404s on
 * the browser origin. We read only the `marker` out of its query string and
 * rebuild the URL against `path`. `fallbackMarker` supplies one when the href
 * carries none; without it the loop stops there.
 *
 * A marker that does not advance, or reaching `MAX_PAGES` with `next` still
 * present, throws an error naming `noun`: a list cut short or duplicated there
 * would look complete.
 */
async function collectPages<T>(
  path: string,
  key: string,
  noun: string,
  fallbackMarker?: (batch: T[]) => string | undefined,
): Promise<T[]> {
  const rows: T[] = [];
  let marker: string | undefined;

  for (let page = 0; page < MAX_PAGES; page++) {
    const url = marker ? `${path}?marker=${encodeURIComponent(marker)}` : path;
    const body = await apiFetch<TrovePage<T>>(url);
    const batch = body[key] ?? [];
    rows.push(...batch);

    const next = body.links?.find((l) => l.rel === "next");
    if (!next || batch.length === 0) return rows;

    const nextMarker = markerFromHref(next.href) ?? fallbackMarker?.(batch);
    if (!nextMarker) return rows;
    // A marker that doesn't advance would re-request the same page forever.
    if (nextMarker === marker) {
      throw new Error(`Couldn’t list every ${noun}: the next page repeated the previous one.`);
    }
    marker = nextMarker;
  }

  throw new Error(`Couldn’t list every ${noun}: stopped after ${MAX_PAGES} pages.`);
}

/** Rows de-duplicated by id and ordered by `created` DESC. Offset-paged
 *  backup reads can shift a row across a page boundary while a running
 *  backup's `updated` moves, so wire order is not trusted. */
function newestBackupsFirst(rows: TroveBackup[]): TroveBackup[] {
  const byId = new Map(rows.map((b) => [b.id, b]));
  // An absent `created` would make the comparator NaN and destabilise the
  // whole sort, so it orders as the epoch instead.
  const at = (b: TroveBackup) => (b.created ? toUtcDate(b.created).getTime() : 0);
  return Array.from(byId.values()).sort((a, b) => at(b) - at(a));
}

/** `{troveBase}/instances/{id}{suffix}`. */
function instancePath(id: string, suffix = ""): string {
  return `${troveBase()}/instances/${encodeURIComponent(id)}${suffix}`;
}

/** `{troveBase}/configurations/{id}{suffix}`. */
function configurationPath(id: string, suffix = ""): string {
  return `${troveBase()}/configurations/${encodeURIComponent(id)}${suffix}`;
}

/* ------------------------------- instance read ----------------------------- */

/**
 * `GET /instances/detail` — the collection read backing `/databases`, paged to
 * exhaustion by `collectPages` (capped by `instances_page_size`).
 *
 * `detail`, NOT the bare `/instances` index: the index serializes through
 * `InstanceView` (identity + status + datastore + flavor + volume.size only),
 * while `detail` serializes through `InstanceDetailView`, so `created`,
 * `updated`, `fault` and `configuration` are present on every collection
 * member (upstream: trove/instance/views.py).
 *
 * Two fields `detail` still cannot give us, both because `Instances.load`
 * builds `SimpleInstance` objects for BOTH collection routes:
 * - `volume.used` — the view gates it on `isinstance(instance, DetailInstance)`,
 *   which only the single-instance `show()` satisfies. A list row carries
 *   volume *size* but never fill level; do not build a capacity column.
 * - `locality` — `load_simple_instance` drops the `locality` kwarg and nothing
 *   assigns it afterwards, so the view's `if` never fires on a collection read.
 *
 * Ordering caveat: pages are cut on `id` ASC while each page is serialized
 * `created` DESC, so the concatenation is not globally sorted. Callers must
 * sort client-side (`databasesConfig.defaultSort` does).
 */
export async function listInstances(): Promise<{ instances: TroveInstance[] }> {
  const instances = await collectPages<TroveInstance>(
    `${troveBase()}/instances/detail`,
    "instances",
    "database instance",
    maxId,
  );
  return { instances };
}

export async function getInstance(id: string): Promise<{ instance: TroveInstance }> {
  return apiFetch(instancePath(id));
}

/**
 * `POST /instances` — create an instance.
 *
 * Deliberately untyped in the same way as `updateInstance`: the body shape is
 * `apischema.instance.create`, and the subset this product sends is owned by
 * the create form's body builder, not by this transport.
 *
 * A RESTORE is this same call with `restorePoint: { backupRef: "<backup uuid>" }`
 * (upstream: trove/instance/models.py): the new volume is seeded from the
 * backup, which Trove refuses unless it is `COMPLETED`/`RESTORED`, its `size`
 * fits `volume.size` and its datastore type equals `datastore.type`.
 *
 * A REPLICA is this same call with `replica_of` set to the source's id — not
 * an instance action. Trove refuses a source that is itself a replica and runs
 * the action gate (see `instanceAction`) against the source. Five keys a normal
 * create requires are REJECTED for a replica, because Trove derives each from
 * the source: `flavorRef`, `datastore`, `volume`, `locality`, and
 * `users`/`databases`; `nics[0].ip_address` is rejected too. The network is
 * NOT inherited, so `nics[].network_id` is required — without it the replica
 * sits on the management network alone and `addresses` comes back empty.
 * `access` and `configuration` are not inherited either: with no `access` the
 * view derives `is_public` from whether a floating IP is present, so a public
 * source silently yields a private replica. `replica_count` above 1 renames
 * every new row `name-1` … `name-N` and the response describes only the last
 * one, so this product never sends it. Whether a datastore supports
 * replication is not readable from any response; an unsupported one surfaces
 * as `ReplicationNotSupported` on submit (upstream:
 * trove/instance/service.py, trove/instance/models.py).
 *
 * NOT a fire-and-forget: unlike the 202-with-empty-body instance ACTIONS, a
 * successful create returns the new instance record, so the caller can route
 * straight to its detail page without a follow-up read.
 */
export async function createInstance(
  body: object,
): Promise<{ instance: TroveInstance }> {
  return apiFetch(`${troveBase()}/instances`, {
    method: "POST",
    body: JSON.stringify({ instance: body }),
  });
}

/**
 * `PUT /instances/{id}` — 202 with no body. Takes ONE attribute per call
 * (`name`, `configuration`, `replica_of`, `access`, …), and the 202 means
 * "requested", never "applied" (upstream: trove/instance/service.py).
 *
 * Attaching or detaching a configuration group (`configuration`) does NOT go
 * through the action gate on `instanceAction`, and it is refused in
 * `RESTART_REQUIRED` with `400 "The operation you have requested cannot be
 * executed because the instance status is currently: RESTART_REQUIRED."` —
 * exactly the state a detach leaves behind. Attach and detach are therefore the
 * one pair of actions to grey out for `RESTART_REQUIRED`. The attach is also
 * refused when the group's datastore version differs from the instance's; an
 * instance can carry a group whose version no longer matches, and detaching
 * such a group cannot be undone by any call.
 *
 * "Detach replica" is this call with `{"replica_of": null}`, not an action.
 *
 * `access` (see `TroveAccess`) is destructive in a way no request shape
 * avoids: `update_access` clears EVERY ingress rule whenever the stored list
 * differs from the submitted one and re-adds only when the submitted list is
 * non-empty, so `[]` against an absent record strips the group and adds
 * nothing back. `is_public` defaults to `false` server-side when the key is
 * absent, so a body carrying only `allowed_cidrs` silently detaches the
 * floating IP — always send both keys. A failed access update records no fault
 * and no terminal status, and can leave the instance at task status `UPDATING`
 * (reporting `ACTIVE`) while refusing every other action with 422. Validation
 * of `allowed_cidrs` is IPv4-only and does not range-check octets, so a bad
 * value passes the schema and fails later, after the 202 (upstream:
 * trove/taskmanager/models.py, trove/common/apischema.py).
 */
export async function updateInstance(
  id: string,
  body: Record<string, unknown>,
): Promise<void> {
  await apiFetch<void>(instancePath(id), {
    method: "PUT",
    body: JSON.stringify({ instance: body }),
  });
}

/**
 * `PUT /instances/{id}` with `{instance: {datastore_version}}` — 202 with no
 * body. The upgrade call; `PATCH` is a deprecated alias of the same handler.
 *
 * Always pass the version's UUID, never its name: a name can match several
 * versions and answers `DatastoreVersionsNoUniqueMatch`. The version is
 * resolved within the instance's own datastore, and a target of the same name
 * is accepted and does nothing.
 *
 * Trove runs NO check before it acts: not the instance status, not the
 * direction, not the replicas, and not the target's `active` flag. The record's
 * `datastore_version_id` is written before the taskmanager starts, so a failed
 * upgrade leaves the instance in ERROR with the new version still recorded and
 * no rollback. Every gate is therefore the caller's (upstream:
 * trove/instance/service.py, trove/instance/models.py,
 * trove/taskmanager/models.py).
 *
 * MySQL and MariaDB swap the container image and convert the data files, which
 * is why a downgrade does not start. PostgreSQL has no upgrade: the guest's
 * `upgrade` is a no-op, so the recorded version changes and the engine does
 * not (upstream: trove/guestagent/datastore/manager.py).
 */
export async function upgradeDatastoreVersion(id: string, datastoreVersionId: string): Promise<void> {
  await updateInstance(id, { datastore_version: datastoreVersionId });
}

export async function deleteInstance(id: string): Promise<void> {
  await apiFetch<void>(instancePath(id), { method: "DELETE" });
}

/**
 * `POST /instances/{id}/action` — restart, resize (flavor/volume), promote,
 * eject, reset_status. Always 202 with an empty body.
 *
 * THE ACTION GATE. `restart`, both `resize` forms, `promote_to_replica_source`,
 * `eject_replica_source` and the `replica_of: null` detach run one server-side
 * check and answer 422 unless every condition holds:
 *  1. the Nova server status is `ACTIVE` or `HEALTHY`;
 *  2. the task status is `NONE` or `RESTART_REQUIRED`;
 *  3. the datastore service status is one of `RUNNING`, `SHUTDOWN`, `CRASHED`,
 *     `BLOCKED`, `HEALTHY`, `RESTART_REQUIRED`;
 *  4. no backup is running for the instance.
 * A backup create and a replica create run the same check against their source.
 *
 * So `RESTART_REQUIRED` is NOT a lock — never grey actions out for it (the one
 * exception is the configuration write, see `updateInstance`). A running
 * backup locks the whole instance, and the instance's `status` already reports
 * it as `BACKUP`, so gating on the transitional status set covers it.
 *
 * Resize: a volume resize is grow-only (strictly greater than the current
 * size, and capped by the operator's `max_accepted_volume_size`); a
 * `volume.type` in the body is ignored; a flavor resize sends `str_id`, never
 * `id`; every replica of the instance must also pass the gate.
 *
 * `reset_status` is the one admin-only action (`instance:reset_status` is
 * `rule:admin` by default). It forces the row to a settled state and marks every
 * running backup for the instance as failed. Its `{"force_delete": …}` variant
 * authorizes against `instance:force_delete` (`rule:admin_or_owner`) instead,
 * so only the plain form is exposed (upstream: trove/instance/service.py).
 */
export async function instanceAction(
  id: string,
  body: Record<string, unknown>,
): Promise<void> {
  await apiFetch<void>(instancePath(id, "/action"), {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/* ---------------------------------- flavors --------------------------------- */

export async function listFlavors(): Promise<{ flavors: TroveFlavor[] }> {
  return apiFetch(`${troveBase()}/flavors`);
}

export async function getFlavor(id: string): Promise<{ flavor: TroveFlavor }> {
  return apiFetch(`${troveBase()}/flavors/${encodeURIComponent(id)}`);
}

/** The datastore-version-associated flavor list — the correct source for a
 *  resize picker: it matches the flat list until an operator associates
 *  flavors per datastore version, and stays correct after. */
export async function listAssociatedFlavors(
  datastore: string,
  versionId: string,
): Promise<{ flavors: TroveFlavor[] }> {
  return apiFetch(
    `${troveBase()}/datastores/${encodeURIComponent(datastore)}/versions/${encodeURIComponent(versionId)}/flavors`,
  );
}

/** `GET /datastores` — the create form's engine picker. One call fills BOTH the
 *  datastore and version selects.
 *
 *  A non-admin sees only `active` versions, which is the correct set to offer.
 *  Versions arrive UNSORTED — sort before rendering. */
export async function listDatastores(): Promise<{ datastores: TroveDatastoreEntry[] }> {
  return apiFetch(`${troveBase()}/datastores`);
}

/* ------------------------------ configuration groups ------------------------ */

/**
 * `GET /configurations` — the collection read backing `/database-configurations`
 * and the create form's / detail dialog's group pickers, paged to exhaustion by
 * `collectPages` (capped by `configurations_page_size`, 20 upstream default).
 *
 * Unlike the instance collection there is no serializer-side re-sort, so page
 * order is plain `id` ASC; callers still sort client-side for display.
 */
export async function listConfigurations(): Promise<{ configurations: TroveConfiguration[] }> {
  const configurations = await collectPages<TroveConfiguration>(
    `${troveBase()}/configurations`,
    "configurations",
    "configuration group",
    maxId,
  );
  return { configurations };
}

/**
 * `GET /configurations/{id}` — the get-one read behind
 * `/database-configurations/[id]`. A DIFFERENT serializer from the collection
 * (`show()`, not `ConfigurationsView`), which is why three fields exist only
 * here: `values`, `instance_count` and `datastore_version_number`.
 *
 * `values` is masked through `strutils.mask_dict_password` before serializing.
 * A masked value must NEVER be written back — see `replaceConfiguration`. There
 * is no unmasked read anywhere, so once written a masked parameter's value is
 * unrecoverable through the API.
 */
export async function getConfiguration(id: string): Promise<{ configuration: TroveConfiguration }> {
  return apiFetch(configurationPath(id));
}

/**
 * `GET /configurations/{id}/instances` — the databases this group is attached
 * to, PAGED TO EXHAUSTION.
 *
 * This is the AUTHORITATIVE attachment set for the detail page, not a
 * convenience: its query is `configuration_id` + `deleted=False` + tenant,
 * character-for-character the same one `delete()` guards on, and unlike
 * `/instances` it applies no `include_clustered` exclusion. So this read is
 * exactly the population that will 400 a delete. It informs the user; it does
 * NOT gate the button (the API stays the authority).
 *
 * Returns `{id, name}` per instance and nothing else — no status, no links — so
 * the section renders a name and a link and cannot show status without a
 * fan-out.
 *
 * Paged by `collectPages`, capped at `instances_page_size`. When the `next`
 * link carries no marker this route falls back to the page's LAST id: the
 * route serialises rows in id order and does not re-sort the page (unlike
 * `InstancesView` on `/instances/detail`), so the last id is the page's
 * maximum — the same point `WHERE id > marker` resumes from (upstream:
 * trove/configuration/service.py; upstream source; not observed).
 */
export async function listConfigurationInstances(
  id: string,
): Promise<{ instances: TroveConfigurationInstanceRef[] }> {
  const instances = await collectPages<TroveConfigurationInstanceRef>(
    configurationPath(id, "/instances"),
    "instances",
    "database instance using this configuration group",
    (batch) => batch[batch.length - 1].id,
  );
  return { instances };
}

/**
 * A configuration group's parameter map, ready for the wire.
 *
 * Parameter NAMES must reach the wire verbatim from the catalogue: validation
 * lowercases the key but storage does not, and the re-apply matches rules with
 * `==`, so one mis-cased key makes every later write to an attached group raise
 * `NotFound`. Offer a picker, never free text.
 *
 * The JSON type Trove receives must match the catalogue exactly:
 * `_validate_configuration` uses Python `isinstance`, so a `boolean` parameter
 * takes real `true`/`false` (`1` is REJECTED) and a `float` rejects an integer
 * literal. A `boolean` is therefore a real boolean here.
 *
 * An `integer` is the exception: it is carried as the STRING of its digits and
 * emitted unquoted by `valuesJson`, because no JS number can hold one this wide
 * without rounding it. See `ParameterSerializeHints`.
 */
export type TroveConfigurationValues = Record<string, string | number | boolean>;

/**
 * Which parameters need a hand-built literal rather than `JSON.stringify`.
 *
 * Both sets come from the CATALOGUE, never from the runtime value: `2.5` needs
 * no help and `2` does, and only the catalogue knows which parameter is which.
 */
export interface ParameterSerializeHints {
  /** Names declared `float`. */
  float?: ReadonlySet<string>;
  /** Names declared `integer`. */
  integer?: ReadonlySet<string>;
}

/** A JSON integer literal, and nothing else. The integer path writes its value
 *  into the body UNQUOTED, so this is what keeps that from being an injection
 *  point: anything failing it falls back to `JSON.stringify`. */
const INTEGER_LITERAL = /^-?\d+$/;

/**
 * `JSON.stringify` cannot express either end of Trove's numeric contract.
 *
 * An integral float: `1.0` serializes as `1`, which Trove rejects for a
 * `float`-typed parameter because `isinstance(1, float)` is False in Python. So
 * a float-typed key gets a forced decimal point.
 *
 * A wide integer: JS has no integer type that can hold one. `9007199254740993`
 * becomes `9007199254740992` and `9223372036854775807` — the declared maximum of
 * `innodb_open_files` — becomes `9223372036854776000`, which the server then
 * refuses as above its own maximum. An integer-typed key therefore arrives here
 * as the STRING of digits the user typed (see `coerceParameterValue`) and is
 * emitted unquoted, so the wire carries a JSON integer with every digit intact.
 */
function valuesJson(values: TroveConfigurationValues, hints?: ParameterSerializeHints): string {
  const encode = (key: string, value: string | number | boolean): string => {
    if (hints?.integer?.has(key) && typeof value === "string" && INTEGER_LITERAL.test(value)) {
      return value;
    }
    if (hints?.float?.has(key) && typeof value === "number" && Number.isInteger(value)) {
      return `${value}.0`;
    }
    return JSON.stringify(value);
  };
  const parts = Object.entries(values).map(
    ([key, value]) => `${JSON.stringify(key)}:${encode(key, value)}`,
  );
  return `{${parts.join(",")}}`;
}

/**
 * Build the `{"configuration": {…}}` request body as TEXT, so `values` can go
 * through `valuesJson` while every other field is serialized normally.
 *
 * Entries whose value is `undefined` are OMITTED, which is load-bearing for
 * `description`: the schema rejects both `""` and `null`, and omitting the key
 * leaves the stored description unchanged on a PUT.
 */
function configurationBodyJson(
  fields: Record<string, unknown>,
  values?: TroveConfigurationValues,
  hints?: ParameterSerializeHints,
): string {
  const parts = Object.entries(fields)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`);
  if (values) parts.push(`"values":${valuesJson(values, hints)}`);
  return `{"configuration":{${parts.join(",")}}}`;
}

export interface TroveConfigurationCreateBody {
  /** 1–64 chars and must contain an ASCII alphanumeric. The JSON schema allows
   *  255, but the column is `String(64)` — 65–255 passes the schema and the
   *  DB then fails, so 64 is the real limit. */
  name: string;
  /** OMIT the key when blank. `""` and `null` are both REJECTED (400) by the
   *  `non_empty_string` schema — there is no way to clear a description through
   *  this API. */
  description?: string;
  /** `version` takes the datastore VERSION ID, not the display string: "8.0"
   *  repeats across datastores, and a name collision within one datastore
   *  raises `DatastoreVersionsNoUniqueMatch`. `type` takes the datastore name. */
  datastore: { type: string; version: string };
  values: TroveConfigurationValues;
}

/**
 * `POST /configurations` — create a configuration group. Returns **200**, not
 * 201, and carries no `Location` header. There is no quota for configuration
 * groups. The body is a COMPLETE detail payload
 * (the same view `getConfiguration` uses), not a stub.
 *
 * The group is bound to one datastore version at creation and that binding is
 * immutable: no route moves a group to another datastore or version.
 *
 * `values: {}` is legal and skips parameter validation entirely — which is why
 * a group on a datastore with no configurable parameters is created
 * successfully and only fails on the first parameter write.
 */
export async function createConfiguration(
  body: TroveConfigurationCreateBody,
  hints?: ParameterSerializeHints,
): Promise<{ configuration: TroveConfiguration }> {
  return apiFetch(`${troveBase()}/configurations`, {
    method: "POST",
    body: configurationBodyJson(
      { name: body.name, description: body.description, datastore: body.datastore },
      body.values,
      hints,
    ),
  });
}

/**
 * `PUT /configurations/{id}` — **FULL REPLACE**, 202 with an empty body.
 *
 * `update()` calls `remove_all_items()` and then re-saves from the request
 * body, and `_configuration_items_list` yields `[]` when the body omits
 * `values`. **A call that does not carry the complete intended values map
 * WIPES every parameter in the group.** Callers must always pass the full map,
 * never a delta — for a delta, use `patchConfiguration`.
 *
 * `description` must be OMITTED when blank — `""` and `null` are both rejected
 * (400), and omitting the key leaves the stored value unchanged. There is
 * therefore no way to CLEAR a description through this API, and no reason to
 * substitute the name for it — that would silently rewrite the user's
 * description on an unrelated operation.
 *
 * Three consequences the caller owns, not this function:
 *  - a value that `getConfiguration` returned MASKED is not the stored value,
 *    so replacing with it would persist the mask literal;
 *  - this re-applies the group to every attached database
 *    (`_refresh_on_all_instances`). Restart-required is computed over the
 *    WHOLE resulting parameter set, not the edited key: once a group holds one
 *    restart-required parameter, every later write leaves each attached
 *    instance at `RESTART_REQUIRED`. The signal is the instance's `status`,
 *    not its `operating_status` and nothing on the group;
 *  - the group is committed BEFORE the re-apply runs, so a failure here leaves
 *    the group already changed. Always refetch after an error; never assume a
 *    rollback.
 *
 * Not atomic and not fast: the re-apply is a synchronous guest RPC with a 180s
 * agent timeout PER attached instance, so the proxy may time out first.
 * Callers must tolerate a multi-minute pending write — no optimistic UI, no
 * short client timeout.
 */
export async function replaceConfiguration(
  id: string,
  body: { name?: string; description?: string; values: TroveConfigurationValues },
  hints?: ParameterSerializeHints,
): Promise<void> {
  await apiFetch(configurationPath(id), {
    method: "PUT",
    body: configurationBodyJson(
      { name: body.name, description: body.description || undefined },
      body.values,
      hints,
    ),
  });
}

/**
 * `PATCH /configurations/{id}` — MERGE the given values into the group.
 *
 * The underlying save is an upsert on `(configuration_id, parameter_name)`, so
 * this is the safe write for BOTH setting and changing a parameter — "add" and
 * "edit" are one API operation. Keys absent from the body are left untouched,
 * so no unfetched and no masked value is ever at risk.
 *
 * It cannot DELETE a key: `edit()` has no delete path and `merge()` only
 * upserts. Removing a parameter needs a full `replaceConfiguration` with the
 * remaining map.
 *
 * `name` and `description` in a PATCH body are SILENTLY IGNORED — `edit()`
 * never reads them and the schema lets them through — so this signature takes
 * values only, rather than accepting fields that would quietly do nothing.
 *
 * Re-applies to every attached database, with the same timing and atomicity
 * caveats as `replaceConfiguration`.
 */
export async function patchConfiguration(
  id: string,
  values: TroveConfigurationValues,
  hints?: ParameterSerializeHints,
): Promise<void> {
  await apiFetch(configurationPath(id), {
    method: "PATCH",
    body: configurationBodyJson({}, values, hints),
  });
}

/**
 * `DELETE /configurations/{id}` — 202. Soft delete with NO `DELETING` state to
 * poll, so the operation ends at acceptance.
 *
 * **400s while the group is attached** to any non-terminated instance
 * (`InstanceAssignedToConfiguration`). The message already names the remedy, so
 * callers surface it verbatim and must never pre-gate the action on a
 * client-side attachment count — that count is get-one only and can be stale.
 */
export async function deleteConfiguration(id: string): Promise<void> {
  await apiFetch(configurationPath(id), { method: "DELETE" });
}

/**
 * `GET /datastores/versions/{version_id}/parameters` — every parameter a
 * configuration group for this datastore version is allowed to set, with its
 * type, range and restart flag.
 *
 * Keyed by VERSION ID, never by the display version string ("8.0" repeats
 * across datastores) — this route resolves by UUID only. Unpaged. This read
 * enriches the Parameters section; a failure degrades it to name+value rather
 * than blanking it, so callers settle it independently of the primary read.
 *
 * The envelope key is `configuration-parameters`, HYPHENATED — not
 * `parameters`. It is normalised here so no caller has to know that.
 *
 * Rows come back in DB order, not alphabetical, so callers sort. An unknown
 * version id is a **400**, not a 404 (`DatastoreVersionNotFound` is not in this
 * controller's not-found list) — do not branch on 404 here.
 */
export async function listVersionParameters(
  versionId: string,
): Promise<{ parameters: TroveVersionParameter[] }> {
  const body = await apiFetch<{ "configuration-parameters"?: TroveVersionParameter[] }>(
    `${troveBase()}/datastores/versions/${encodeURIComponent(versionId)}/parameters`,
  );
  return { parameters: body["configuration-parameters"] ?? [] };
}

/* --------------------------------- databases -------------------------------- */

/**
 * `GET /instances/{id}/databases` — the instance's databases, paged to
 * exhaustion by `collectPages`. Pages are cut at `databases_page_size` and the
 * `next` link carries the server's marker (upstream:
 * trove/extensions/mysql/service.py, `Schemas.load`; upstream source; not
 * observed). No fallback marker: a `next` link without one ends the read.
 */
export async function listDatabases(
  instanceId: string,
): Promise<{ databases: TroveDatabaseRef[] }> {
  const databases = await collectPages<TroveDatabaseRef>(
    instancePath(instanceId, "/databases"),
    "databases",
    "database",
  );
  return { databases };
}

export async function createDatabase(instanceId: string, name: string): Promise<void> {
  await apiFetch<void>(instancePath(instanceId, "/databases"), {
    method: "POST",
    body: JSON.stringify({ databases: [{ name }] }),
  });
}

export async function deleteDatabase(instanceId: string, name: string): Promise<void> {
  await apiFetch<void>(instancePath(instanceId, `/databases/${encodeURIComponent(name)}`), {
    method: "DELETE",
  });
}

/* ----------------------------------- users ---------------------------------- */

/**
 * `GET /instances/{id}/users` — the instance's users, paged to exhaustion by
 * `collectPages`. Pages are cut at `users_page_size` and the `next` link
 * carries the server's marker (upstream: trove/extensions/mysql/service.py,
 * `Users.load`; upstream source; not observed). No fallback marker: a `next`
 * link without one ends the read.
 */
export async function listUsers(instanceId: string): Promise<{ users: TroveUser[] }> {
  const users = await collectPages<TroveUser>(
    instancePath(instanceId, "/users"),
    "users",
    "database user",
  );
  return { users };
}

export async function createUser(
  instanceId: string,
  body: { name: string; password: string; host?: string; databases?: TroveDatabaseRef[] },
): Promise<void> {
  await apiFetch<void>(instancePath(instanceId, "/users"), {
    method: "POST",
    body: JSON.stringify({ users: [body] }),
  });
}

/**
 * A user's identity is the pair (name, host), and the path segment that names
 * one is `name@host`. The bare name resolves only when it happens to be
 * unique: a user created with a non-default host 404s as "cannot be found on
 * the instance" when addressed by name alone, and two users sharing a name on
 * different hosts cannot be told apart that way.
 *
 * `name@%` is accepted for the default host too, so this is one rule rather
 * than a special case. `host` stays optional only for a caller that genuinely
 * does not know it; every caller in this product reads it off the user row.
 */
function userPath(instanceId: string, name: string, host?: string): string {
  const addressed = host ? `${name}@${host}` : name;
  return instancePath(instanceId, `/users/${encodeURIComponent(addressed)}`);
}

export async function deleteUser(instanceId: string, name: string, host?: string): Promise<void> {
  await apiFetch<void>(userPath(instanceId, name, host), { method: "DELETE" });
}

/** The attributes `PUT …/users/{name@host}` can change. Every key is optional
 *  and at least one must be present (`minProperties: 1`). */
export interface TroveUserUpdate {
  name?: string;
  host?: string;
  password?: string;
}

/**
 * `PUT /instances/{id}/users/{name@host}` with `{user: changes}` — rename a
 * user, move it to another host, or set a new password. Answers 202.
 *
 * `host` is required: there is no bare-name fallback, because a user with a
 * non-default host 404s when addressed by name alone.
 *
 * Send only what changed. Any `name` or `host` present in the body counts as a
 * change, so a body that re-sends both unchanged is refused with
 * `UserAlreadyExists` against the user itself. A rename keeps the user's
 * grants: MySQL `RENAME USER` and PostgreSQL `ALTER ROLE … RENAME` both move
 * privileges.
 *
 * 202 means "requested", not "applied". The edit is a guest-agent cast, so a
 * guest failure is silent and the row catches up on the next read. Every user
 * operation answers 422 unless the datastore is running. On PostgreSQL the
 * guest ignores `host`.
 *
 * Upstream source; not observed.
 */
export async function updateUser(
  instanceId: string,
  user: { name: string; host: string },
  changes: TroveUserUpdate,
): Promise<void> {
  await apiFetch<void>(userPath(instanceId, user.name, user.host), {
    method: "PUT",
    body: JSON.stringify({ user: changes }),
  });
}

/**
 * `GET /instances/{id}/users/{name@host}/databases` — the databases one user
 * may access. Unpaged. A guest-agent call, so a failure comes back as the
 * response; 422 unless the datastore is running.
 *
 * Upstream source; not observed.
 */
export async function listUserAccess(
  instanceId: string,
  name: string,
  host: string,
): Promise<{ databases: TroveDatabaseRef[] }> {
  const res = await apiFetch<{ databases?: TroveDatabaseRef[] }>(
    `${userPath(instanceId, name, host)}/databases`,
  );
  return { databases: res?.databases ?? [] };
}

/**
 * `PUT /instances/{id}/users/{name@host}/databases` with
 * `{databases: [{name}, …]}` — grant the user access to every listed database
 * in one request. Existing grants stay. A guest-agent call, so a failure comes
 * back as the response; 422 unless the datastore is running.
 *
 * Upstream source; not observed.
 */
export async function grantUserAccess(
  instanceId: string,
  name: string,
  host: string,
  databases: string[],
): Promise<void> {
  await apiFetch<void>(`${userPath(instanceId, name, host)}/databases`, {
    method: "PUT",
    body: JSON.stringify({ databases: databases.map((d) => ({ name: d })) }),
  });
}

/**
 * `DELETE /instances/{id}/users/{name@host}/databases/{db}` — revoke the
 * user's access to one database. A database the user has no grant on answers
 * 404 `DatabaseNotFound`. A guest-agent call, so a failure comes back as the
 * response; 422 unless the datastore is running. On PostgreSQL the guest also
 * runs `REVOKE CONNECT … FROM PUBLIC` on that database, which removes the
 * default connect access other users have to it.
 *
 * Upstream source; not observed.
 */
export async function revokeUserAccess(
  instanceId: string,
  name: string,
  host: string,
  database: string,
): Promise<void> {
  await apiFetch<void>(
    `${userPath(instanceId, name, host)}/databases/${encodeURIComponent(database)}`,
    { method: "DELETE" },
  );
}

/* ---------------------------------- backups --------------------------------- */

/**
 * `GET /instances/{id}/backups` — one instance's backups, paged to exhaustion,
 * newest first. A list, never a create.
 *
 * Pages exactly like `/backups` (see `listBackups`): an integer offset marker
 * over `updated DESC`, so only the server's own marker is followed and rows
 * are de-duplicated and re-sorted here (upstream: trove/backup/models.py;
 * upstream source; not observed).
 */
export async function listInstanceBackups(
  instanceId: string,
): Promise<{ backups: TroveBackup[] }> {
  const rows = await collectPages<TroveBackup>(
    instancePath(instanceId, "/backups"),
    "backups",
    "database backup",
  );
  return { backups: newestBackupsFirst(rows) };
}

/**
 * `GET /backups` — the project's backups, paged to exhaustion, newest first.
 *
 * Paged by `collectPages`, but NOT by the instances/configurations marker
 * rule. Backups page by an integer OFFSET `marker` over `updated DESC`
 * (upstream: trove/backup/models.py), so:
 * - only the server's own `marker` is followed — an id fallback would be
 *   meaningless as an offset;
 * - a full last page still carries `next` and leads to an empty page, so an
 *   empty page also ends the loop;
 * - a running backup's `updated` moves while we page, which can shift a row
 *   across a page boundary — rows are de-duplicated by id and re-sorted by
 *   `created` DESC here rather than trusted in wire order.
 *
 * Never sends `all_projects` / `project_id`: either one trips the admin-only
 * `backup:index:all_projects` rule. Everything else on backups is
 * `admin_or_owner`.
 */
export async function listBackups(): Promise<{ backups: TroveBackup[] }> {
  const rows = await collectPages<TroveBackup>(
    `${troveBase()}/backups`,
    "backups",
    "database backup",
  );
  return { backups: newestBackupsFirst(rows) };
}

export interface CreateBackupInput {
  name: string;
  instance: string;
  description?: string;
  /** Incremental against the instance's latest COMPLETED backup. Trove
   *  silently makes a full backup instead when none exists. */
  incremental?: boolean;
}

/** The `POST /backups` body. Pure, so the wire shape is unit-tested:
 *  - `name` and `description` are `non_empty_string` (1–255,
 *    `^.*[0-9a-zA-Z]+.*$`, no line break), so a blank `description` is
 *    OMITTED — `""` is refused (upstream: trove/common/apischema.py);
 *  - `incremental` is the schema's INTEGER `1`, never JSON `true`, and absent
 *    for a full backup. */
export function createBackupBody(input: CreateBackupInput): Record<string, unknown> {
  const body: Record<string, unknown> = { name: input.name, instance: input.instance };
  const description = input.description?.trim();
  if (description) body.description = description;
  if (input.incremental) body.incremental = 1;
  return body;
}

/** `POST /backups` — NOT an instance action ("Back up now" is a create on the
 *  backups collection with the instance id in the body). Answers 202 with the
 *  new row at `NEW`: accepted, not done. The source instance runs the action
 *  gate (see `instanceAction`), so it 422s otherwise. There is no edit route:
 *  name and description are fixed at create (upstream: trove/common/api.py). */
export async function createBackup(input: CreateBackupInput): Promise<{ backup: TroveBackup }> {
  return apiFetch(`${troveBase()}/backups`, {
    method: "POST",
    body: JSON.stringify({ backup: createBackupBody(input) }),
  });
}

/** `DELETE /backups/{id}` — 202, then deleted in the background. There is no
 *  DELETING status: the row keeps its status until it disappears. Deletes every
 *  incremental descendant FIRST, recursively, and 422s while the backup (or a
 *  descendant) is still running and younger than `running_backups_expires`
 *  (3 days upstream). Because descendants go first, a running descendant aborts
 *  the request with part of the chain already gone. The cascade runs after the
 *  parent's 202, so a child DELETE sent alongside may be accepted too or 404 —
 *  callers drop any target another target's cascade already covers. */
export async function deleteBackup(id: string): Promise<void> {
  await apiFetch<void>(`${troveBase()}/backups/${encodeURIComponent(id)}`, { method: "DELETE" });
}
