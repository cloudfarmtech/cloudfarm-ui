/**
 * cinder.ts — thin typed client for the Cinder (Block Storage) v3 API.
 *
 * All calls go through `apiFetch` (the proxy injects X-Auth-Token from the HttpOnly cookie) and
 * carry microversion `volume 3.59`: adds `attachment_ids`, improved multiattach
 * support, and online revert-to-snapshot (>= 3.40).
 *
 * Two distinct list reads, deliberately separate:
 *   - `listVolumes()`         — ALL volumes (the /volumes LIST page must show
 *     every status, not just attachable ones; also backs the clone-source
 *     picker, which client-filters to `available`/`in-use` — see
 *     `useVolumeClonePicker`).
 *   - `listAvailableVolumes()` — `status=available` only, for the server
 *     detail page's Attach-volume dialog (`usePickerAvailableVolumes` in
 *     `use-server-pickers.ts`). Nova requires the volume unattached to attach
 *     it to a server — narrower than Cinder's clone (`source_volid`)
 *     eligibility, so do NOT reuse this for the clone-volume picker. See its
 *     own doc comment below.
 */

import { ApiError, apiFetch } from "@/lib/api";
import { coalesce } from "./coalesce";
import { serviceBase } from "@/lib/openstack/catalog";
import { parseOpenStackError } from "@/lib/openstack/errors";

// ---------------------------------------------------------------------------
// Microversion header (constant for this entire module)
// ---------------------------------------------------------------------------

const CINDER_MV = { "OpenStack-API-Version": "volume 3.59" } as const;

// ---------------------------------------------------------------------------
// Response type shapes
// ---------------------------------------------------------------------------

/**
 * Full Cinder volume status set. The transitional members
 * drive the list/detail auto-refresh poll; the `error_*` members surface as the
 * error tone. Mirrors the buckets in `volume-actions.tsx`
 * (PROGRESS_STATUSES / ERROR_STATUSES).
 */
export type VolumeStatus =
  | "available"
  | "in-use"
  | "error"
  | "creating"
  | "deleting"
  | "attaching"
  | "detaching"
  | "backing-up"
  | "restoring-backup"
  | "downloading"
  | "uploading"
  | "retyping"
  | "extending"
  | "awaiting-transfer"
  | "maintenance"
  | "reserved"
  | "error_deleting"
  | "error_backing-up"
  | "error_restoring"
  | "error_extending";

export interface VolumeAttachment {
  id: string;
  server_id: string;
  volume_id: string;
  device: string;
  attachment_id: string;
  /** When the volume was attached (ISO-8601). Present at MV >= 3.51 / on most clouds. */
  attached_at?: string | null;
  /** Cinder host backing the attachment (admin-visible). */
  host_name?: string | null;
}

/**
 * Glance image metadata copied onto a bootable volume by Cinder
 * (`os-vol-image-meta`). Present only on volumes created from an image; drives
 * the detail page "Volume image" section. Free-form string map on the wire.
 */
export type VolumeImageMetadata = Record<string, string>;

export interface Volume {
  id: string;
  name: string;
  status: VolumeStatus;
  size: number;
  volume_type: string;
  bootable: string;
  encrypted: boolean;
  multiattach: boolean;
  attachments: VolumeAttachment[];
  availability_zone: string;
  created_at: string;
  updated_at: string;
  snapshot_id: string | null;
  source_volid: string | null;
  description: string | null;
  metadata: Record<string, string>;
  /** Only present on image-sourced (bootable) volumes. */
  volume_image_metadata?: VolumeImageMetadata | null;
  /** Cinder replication state, when the type enables replication. */
  replication_status?: string | null;
  /**
   * `os-vol-tenant-attr:tenant_id` — the owning project. Present on a
   * non-admin project token's `/volumes/detail` payload (value equals the
   * caller's own project id), as `OSVolume._attrs` in
   * `skyline_apiserver/api/wrapper/openstack.py` also lists. Cinder policy `volume_extension:volume_tenant_attribute`
   * defaults to project-reader-or-owner, so it is visible to a non-admin
   * owner, not admin-gated.
   */
  "os-vol-tenant-attr:tenant_id"?: string;
}

/**
 * Full Cinder snapshot status set (8 values). The transitional
 * members drive the list auto-refresh poll; the `error_*` members surface as the
 * error tone. `backing-up` / `unmanaging` appear transiently when a backup is
 * taken from the snapshot. Consumers treat any unknown/future status as the
 * PROGRESS tone (see snapshot-config `snapMeta`) so a new Cinder release never
 * renders an unhandled state.
 */
export type SnapshotStatus =
  | "available"
  | "creating"
  | "deleting"
  | "error"
  | "error_deleting"
  | "restoring"
  | "backing-up"
  | "unmanaging";

export interface Snapshot {
  id: string;
  name: string;
  /** One of the 8 `SnapshotStatus` values on a current cloud; widened to
   *  `string` so an unknown/future status round-trips (handled as progress tone
   *  at the consumer) instead of breaking the type. */
  status: SnapshotStatus | (string & {});
  size: number;
  volume_id: string;
  description: string | null;
  created_at: string;
  /** `null` until the snapshot is modified after creation (renamed, metadata
   *  changed, …) — confirmed against Cinder's own api-ref sample response
   *  (`updated_at: null` on a freshly created snapshot). */
  updated_at: string | null;
  metadata: Record<string, string>;
  /**
   * Build progress "0%".."100%" — only meaningful while `status === "creating"`.
   * Cinder exposes it under the extended-attributes key; present on
   * `GET /snapshots/detail` and `GET /snapshots/{id}` on clouds that load the
   * os-extended-snapshot-attributes extension.
   */
  "os-extended-snapshot-attributes:progress"?: string;
  /**
   * `os-extended-snapshot-attributes:project_id` — the owning project. NOT
   * `os-vol-tenant-attr:tenant_id`, which is the VOLUME ownership key and
   * does not apply to snapshots. `OSVolumeSnapshot._attrs` in
   * `skyline_apiserver/api/wrapper/openstack.py` lists
   * `"os-extended-snapshot-attributes:project_id"` — a different extension
   * (`os-extended-snapshot-attributes`, not `os-vol-tenant-attr`) and a
   * different suffix (`project_id`, not `tenant_id`) — with no
   * `os-vol-tenant-attr` key present at all for snapshots. Cinder policy
   * `volume_extension:extended_snapshot_attributes` defaults to
   * project-reader-or-owner, so it is visible to a non-admin owner, not
   * admin-gated. (upstream source; not observed)
   */
  "os-extended-snapshot-attributes:project_id"?: string;
}

export interface Backup {
  id: string;
  name: string | null;
  status:
    | "available"
    | "creating"
    | "deleting"
    | "error"
    | "error_deleting"
    | "restoring";
  size: number;
  volume_id: string;
  description: string | null;
  /** "full" or "incremental". */
  is_incremental: boolean;
  has_dependent_backups?: boolean;
  created_at: string;
  updated_at: string | null;
  /** Backend AZ the backup ran in — drives the optional AZ column. */
  availability_zone?: string | null;
  /** Object-store container the backup chunks landed in (View, read-only). */
  container?: string | null;
  /** Point-in-time the data was captured (distinct from created_at). */
  data_timestamp?: string | null;
  /** Verbatim driver fault — populated only in the error / error_deleting state. */
  fail_reason?: string | null;
  /** Set when the backup was taken from a snapshot (vs. live volume). */
  snapshot_id?: string | null;
  /** Number of objects written to the object store. */
  object_count?: number | null;
  /** Free-form key/value map (View, read-only). */
  metadata?: Record<string, string> | null;
  /**
   * `os-backup-project-attr:project_id` — the owning project. NOT
   * `os-vol-tenant-attr:tenant_id` (the volume ownership key), which does not
   * apply to backups; skyline-apiserver has no Backups wrapper. Upstream:
   * the Cinder Block Storage v3 API ref (`ext-backups.inc`) and
   * `cinder/policies/backups.py`.
   *
   * IMPORTANT: unlike the volume/snapshot ownership attrs, this one defaults
   * to Cinder policy `backup:backup_project_attribute` = `RULE_ADMIN_API` —
   * admin-only. A non-admin project-scoped token (this app's only supported
   * auth mode) never receives this key at all: a non-admin
   * `GET /backups/detail` response carries no ownership field whatsoever (its
   * keys are id, name, status, size, volume_id, description, is_incremental,
   * has_dependent_backups, created_at, updated_at, availability_zone,
   * container, data_timestamp, fail_reason, snapshot_id, object_count,
   * links — no `os-backup-project-attr:project_id`, no plain `project_id`).
   * Ownership-based Delete-gating for Backups is therefore STRUCTURALLY
   * INERT under stock Cinder policy, not a mapper bug —
   * Fails open
   * (undefined never locks Delete), same as the other three resources.
   */
  "os-backup-project-attr:project_id"?: string;
}

export interface VolumeType {
  id: string;
  name: string;
  description: string | null;
  is_public: boolean;
  /** Cinder marks exactly one type as the project/system default. */
  is_default?: boolean;
  extra_specs: Record<string, string>;
}

/**
 * Per-volume encryption metadata (`GET /volumes/{id}/encryption`). Returned only
 * for volumes whose type carries an encryption spec; drives the detail page's
 * read-only Encryption section. Cinder returns a flat object.
 */
export interface VolumeEncryption {
  encryption_id?: string | null;
  provider?: string | null;
  cipher?: string | null;
  key_size?: number | null;
  control_location?: string | null;
  volume_type_id?: string | null;
}

/**
 * `GET /limits` → `limits.absolute`. Cinder emits every counter as a number;
 * each `maxTotal*` is `-1` when the operator set no limit. Only the gigabyte
 * pair is typed here, because it is the only pair anything reads — add a
 * sibling when a screen actually needs it, rather than transcribing the whole
 * absolute block on spec.
 */
export interface CinderAbsoluteLimits {
  /** Ceiling in GiB across all volumes and snapshots. `-1` means no limit. */
  maxTotalVolumeGigabytes: number;
  /** GiB already consumed by this project's volumes and snapshots. */
  totalGigabytesUsed: number;
}

export interface CinderLimits {
  limits: { absolute: CinderAbsoluteLimits };
}

// ---------------------------------------------------------------------------
// Read functions
// ---------------------------------------------------------------------------

/**
 * List ALL volumes with detail (every status). Backing read for the `/volumes`
 * list page — it must show creating/in-use/error/etc., not just available.
 */
export async function listVolumes(): Promise<{ volumes: Volume[] }> {
  const base = serviceBase("cinder");
  const url = `${base}/volumes/detail`;
  // Coalesced — see `coalesce.ts`. Read as a JOIN source by use-backups,
  // use-snapshots and use-images as well as by its own list hook.
  return coalesce(url, () => apiFetch(url, { headers: CINDER_MV }));
}

/**
 * List volumes filtered to `status=available` — the only ATTACHABLE candidates.
 * Used by the server detail page's Attach-volume dialog ONLY
 * (`usePickerAvailableVolumes` in `src/hooks/use-server-pickers.ts` — Nova
 * requires the volume unattached to attach it to a server). The Create-server
 * boot-from-existing-volume picker is a SEPARATE read (`useBootVolumeOptions`
 * in `src/hooks/use-boot-sources.ts`, via skyline `/extension/volumes`) and
 * does not call this function.
 *
 * Do NOT use this for the clone-volume picker: Cinder's clone (`source_volid`)
 * eligibility is wider than "attachable". Cinder's create_volume API taskflow (`ExtractVolumeRequestTask`, gate
 * `SRC_VOL_PROCEED_STATUS = ('available', 'in-use')`) accepts a source volume
 * in EITHER `available` or `in-use` state, driver-independent — this is an
 * API-layer gate, not a driver capability. Ceph RBD's `create_cloned_volume`
 * clones via a COW snapshot of the live rbd image and needs no exclusive lock,
 * so it happily clones an attached (`in-use`) volume too (crash-consistent,
 * not quiesced — a caveat, not a blocker). See `useVolumeClonePicker` in
 * `src/hooks/use-volume-pickers.ts`, which reads `listVolumes()` (all statuses)
 * and filters client-side to `available` | `in-use`.
 */
export async function listAvailableVolumes(): Promise<{ volumes: Volume[] }> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/volumes/detail?status=available`, {
    headers: CINDER_MV,
  });
}

/**
 * List snapshots with detail (includes size, volume_id, status). Pass
 * `volumeId` to scope to a single volume's snapshot chain (detail page).
 */
export async function listSnapshots(
  volumeId?: string,
): Promise<{ snapshots: Snapshot[] }> {
  const base = serviceBase("cinder");
  const q = volumeId
    ? `?volume_id=${encodeURIComponent(volumeId)}`
    : "";
  const url = `${base}/snapshots/detail${q}`;
  // Coalesced — see `coalesce.ts`. The key is the resolved URL, so a
  // volume-scoped read never joins the unscoped one.
  return coalesce(url, () => apiFetch(url, { headers: CINDER_MV }));
}

/**
 * List backups with detail. Pass `volumeId` to scope to a single volume's
 * backups (detail page Backups section).
 */
export async function listBackups(
  volumeId?: string,
): Promise<{ backups: Backup[] }> {
  const base = serviceBase("cinder");
  const q = volumeId ? `?volume_id=${encodeURIComponent(volumeId)}` : "";
  return apiFetch(`${base}/backups/detail${q}`, { headers: CINDER_MV });
}

/** List volume types available in the current project. */
export async function listVolumeTypes(): Promise<{ volume_types: VolumeType[] }> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/types`, { headers: CINDER_MV });
}

/**
 * The caller's OWN block-storage limits and current consumption.
 *
 * Sends `GET /v3/limits` — **without** a project segment. The catalog value the
 * proxy hands us is only `/api/openstack/<region>/cinder` (three segments, no
 * project, no version) and `serviceBase()` appends `/v3`. That is valid because
 * Cinder microversion 3.67 made the project id optional in the URL
 * ("/volume/v3/$(project_id)s/volumes is equivalent to /volume/v3/volumes"), and
 * because `cinder/api/v3/router.py` registers `limits` through the same
 * `mapper.resource(...)` call as `volumes` — so whatever `/v3/volumes/detail`
 * does about the project segment, `/v3/limits` does too — and that sibling
 * read works without a project segment.
 *
 * `/limits` is deliberate and not interchangeable with `os-quota-sets`, but NOT
 * for the reason first written here: `volume_extension:quotas:show` defaults to
 * `SYSTEM_READER_OR_PROJECT_READER` (`cinder/policies/quotas.py`), so a project
 * reader CAN call it. The real reason is shape — `/limits` returns the ceiling
 * and current usage in one response, which is exactly what a "will this fit"
 * check needs, whereas `os-quota-sets` needs `?usage=True` and a project id.
 *
 * A limit of `-1` means "no limit". That is Cinder's quota CONVENTION, visible in
 * `cinder/quota.py`, and is deliberately not called "documented" — it appears in
 * neither `limits.inc` nor `parameters.yaml`. Never let it reach arithmetic:
 * treat it as infinite, not as a ceiling of minus one.
 */
export async function getLimits(): Promise<CinderLimits> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/limits`, { headers: CINDER_MV });
}

/**
 * One row of a detailed quota set: ceiling, current consumption, and what is
 * held by in-flight requests. `limit` is `-1` for "no limit" (`cinder/quota.py`)
 * — treat it as unlimited, never as a ceiling of minus one.
 */
export interface CinderQuotaSetRow {
  in_use: number;
  limit: number;
  reserved: number;
  allocated?: number;
}

/**
 * `GET /os-quota-sets/{project}?usage=True` → `{ quota_set }`. Only the five
 * project-wide counters the Overview prints are typed. Cinder also emits
 * per-volume-type rows (`volumes_<type>`, `gigabytes_<type>`, …); those are a
 * breakdown of the same totals, not extra quotas, so the Overview ignores them
 * and they are deliberately not transcribed here.
 */
export interface CinderQuotaSet {
  id?: string;
  volumes: CinderQuotaSetRow;
  snapshots: CinderQuotaSetRow;
  gigabytes: CinderQuotaSetRow;
  backups: CinderQuotaSetRow;
  backup_gigabytes: CinderQuotaSetRow;
}

/**
 * The project's block-storage quotas WITH usage — the `--volume` half of
 * `openstack quota list`, the only source this console takes quota figures
 * from.
 *
 * This is NOT a replacement for `getLimits()` above, and the two are not
 * interchangeable. `getLimits()` answers "will this volume fit" for the create
 * flow from a project-segment-free URL; this answers "what does the project
 * consume against every storage ceiling" and needs `?usage=True` plus a project
 * id to do it. Both stay.
 *
 * `volume_extension:quotas:show` defaults to `SYSTEM_READER_OR_PROJECT_READER`
 * (`cinder/policies/quotas.py`), so a project reader may call this for its own
 * project — which is the only id this client ever passes.
 */
export async function getQuotaSetUsage(
  projectId: string,
): Promise<{ quota_set: CinderQuotaSet }> {
  const base = serviceBase("cinder");
  return apiFetch(
    `${base}/os-quota-sets/${encodeURIComponent(projectId)}?usage=True`,
    { headers: CINDER_MV },
  );
}

/** Fetch a single volume by id. */
export async function getVolume(id: string): Promise<{ volume: Volume }> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/volumes/${encodeURIComponent(id)}`, {
    headers: CINDER_MV,
  });
}

/**
 * Fetch a single snapshot by id. Used to poll a just-created snapshot to its
 * real terminal state (`available` / `error`) after a Create-snapshot action,
 * rather than resolving on the 202 accept. Cinder wraps it in `{ snapshot }`.
 */
export async function getSnapshot(id: string): Promise<{ snapshot: Snapshot }> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/snapshots/${encodeURIComponent(id)}`, {
    headers: CINDER_MV,
  });
}

/** A Cinder user message (`GET /messages`) — the human-readable reason Cinder
 *  records for an ASYNC failure (e.g. a snapshot delete that reverted because a
 *  volume was created from it). Only the fields the compound-delete abort copy
 *  reads are modeled. */
export interface CinderMessage {
  id: string;
  resource_uuid: string | null;
  /** Rendered, human-readable text (Cinder resolves the action/detail ids). */
  user_message: string;
  event_id: string;
  created_at: string;
}

/**
 * List Cinder user messages, optionally scoped to one resource. Best-effort
 * source for the verbatim reason behind an async snapshot-delete failure
 * (`SnapshotIsBusy` etc.) surfaced by the compound-delete flow. Cinder policy
 * defaults this to project-reader, so a non-admin owner can read it.
 */
export async function listMessages(
  resourceUuid?: string,
): Promise<{ messages: CinderMessage[] }> {
  const base = serviceBase("cinder");
  const q = resourceUuid
    ? `?resource_uuid=${encodeURIComponent(resourceUuid)}`
    : "";
  return apiFetch(`${base}/messages${q}`, { headers: CINDER_MV });
}

/**
 * Fetch a single backup by id. Used to poll a just-created backup to its real
 * terminal state (`available` / `error`) after a Create-backup action, rather
 * than resolving on the source volume's release. Cinder wraps it in `{ backup }`.
 */
export async function getBackup(id: string): Promise<{ backup: Backup }> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/backups/${encodeURIComponent(id)}`, {
    headers: CINDER_MV,
  });
}

/**
 * Fetch per-volume encryption metadata. Cinder returns `{}` (no encryption_id)
 * for an unencrypted volume; the detail page only calls this when the volume's
 * `encrypted` flag is set.
 */
export async function getEncryption(id: string): Promise<VolumeEncryption> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/volumes/${encodeURIComponent(id)}/encryption`, {
    headers: CINDER_MV,
  });
}

// ---------------------------------------------------------------------------
// Write functions
// ---------------------------------------------------------------------------

/** Shape of the POST /volumes create body (the fields the create flow sends). */
export interface CreateVolumeBody {
  volume: {
    size: number;
    name?: string;
    description?: string | null;
    volume_type?: string;
    availability_zone?: string;
    /** Boot-from-image / from-image source. */
    imageRef?: string;
    /** Restore-from-snapshot source. */
    snapshot_id?: string;
    /** Clone-from-volume source. */
    source_volid?: string;
    metadata?: Record<string, string>;
  };
}

/** Create a volume. 202 Accepted; poll GET /volumes/{id} until available/error. */
export async function createVolume(
  body: CreateVolumeBody,
): Promise<{ volume: Volume }> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/volumes`, {
    method: "POST",
    headers: CINDER_MV,
    body: JSON.stringify(body),
  });
}

/**
 * Update mutable volume properties (name / description). PUT /volumes/{id} with
 * `{ volume: {...} }`; synchronous 200 returns the updated volume.
 */
export async function updateVolume(
  id: string,
  patch: { name?: string; description?: string | null },
): Promise<{ volume: Volume }> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/volumes/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: CINDER_MV,
    body: JSON.stringify({ volume: patch }),
  });
}

/**
 * Add ONE metadata pair — `POST /volumes/{id}/metadata` with `{ metadata: {k:v} }`.
 * Unlike the REPLACE-all PUT above, POST MERGES: keys absent from the body are
 * left intact. Use this for the per-row "Add metadata" action so other pairs are
 * never wiped. Synchronous 200 returns the (full) merged map.
 */
export async function addMetadataItem(
  id: string,
  key: string,
  value: string,
): Promise<{ metadata: Record<string, string> }> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/volumes/${encodeURIComponent(id)}/metadata`, {
    method: "POST",
    headers: CINDER_MV,
    body: JSON.stringify({ metadata: { [key]: value } }),
  });
}

/**
 * Update ONE metadata key's value — `PUT /volumes/{id}/metadata/{key}` with
 * `{ meta: {k:v} }`. CRITICAL: the single key inside `meta` MUST equal the URL
 * `{key}` and there must be exactly one pair, or Cinder returns 400 "Request body
 * and URI mismatch". This is why the Edit dialog is value-only (the key can't be
 * renamed through this endpoint). The URL key is percent-encoded; the BODY key
 * stays raw so it matches the decoded URL key. Merge-one: other pairs untouched.
 */
export async function updateMetadataItem(
  id: string,
  key: string,
  value: string,
): Promise<{ meta: Record<string, string> }> {
  const base = serviceBase("cinder");
  return apiFetch(
    `${base}/volumes/${encodeURIComponent(id)}/metadata/${encodeURIComponent(key)}`,
    {
      method: "PUT",
      headers: CINDER_MV,
      body: JSON.stringify({ meta: { [key]: value } }),
    },
  );
}

/**
 * Remove ONE metadata key — `DELETE /volumes/{id}/metadata/{key}` (no body).
 * A 404 is treated as benign "already removed" (the key is gone — the desired
 * end state) and swallowed; every other fault propagates for verbatim surfacing.
 */
export async function removeMetadataItem(id: string, key: string): Promise<void> {
  const base = serviceBase("cinder");
  try {
    await apiFetch<void>(
      `${base}/volumes/${encodeURIComponent(id)}/metadata/${encodeURIComponent(key)}`,
      { method: "DELETE", headers: CINDER_MV },
    );
  } catch (err) {
    // Duck-type on `.status` (ApiError carries it) so the swallow works even
    // where the test mock doesn't re-export the ApiError class.
    if ((err as { status?: number } | null)?.status === 404) return;
    throw err;
  }
}

/**
 * Delete a volume. `?cascade=true` also removes the volume's snapshots (without
 * it, Cinder rejects deletion of a volume that has snapshots). DELETE → 202;
 * poll until the volume 404s.
 */
export async function deleteVolume(
  id: string,
  cascade = false,
): Promise<void> {
  const base = serviceBase("cinder");
  const q = cascade ? "?cascade=true" : "";
  await apiFetch<void>(`${base}/volumes/${encodeURIComponent(id)}${q}`, {
    method: "DELETE",
    headers: CINDER_MV,
  });
}

/** POST a raw action body to `/volumes/{id}/action`. Returns 202 (no body). */
export async function volumeAction(id: string, body: unknown): Promise<void> {
  const base = serviceBase("cinder");
  await apiFetch<void>(`${base}/volumes/${encodeURIComponent(id)}/action`, {
    method: "POST",
    headers: CINDER_MV,
    body: JSON.stringify(body),
  });
}

/** Extend (grow-only) a volume to `newSize` GiB. */
export const extend = (id: string, newSize: number) =>
  volumeAction(id, { "os-extend": { new_size: newSize } });

/** Change a volume's type, with a migration policy (`never` | `on-demand`). */
export const retype = (
  id: string,
  newType: string,
  migrationPolicy: "never" | "on-demand" = "never",
) => volumeAction(id, { "os-retype": { new_type: newType, migration_policy: migrationPolicy } });

/** Set / clear the bootable flag (volume must be detached + available). */
export const setBootable = (id: string, bootable: boolean) =>
  volumeAction(id, { "os-set_bootable": { bootable } });

/** Revert a volume to a snapshot (volume must be detached). MV >= 3.40. */
export const revertToSnapshot = (id: string, snapshotId: string) =>
  volumeAction(id, { revert: { snapshot_id: snapshotId } });

/** Upload-to-image body (Create-image-from-volume dialog). */
export interface UploadToImageBody {
  image_name: string;
  disk_format?: string;
  container_format?: string;
  /** Required to image an in-use volume. */
  force?: boolean;
  visibility?: "private" | "public" | "shared" | "community";
}

/**
 * Upload a volume's contents to a new Glance image. Returns the
 * `os-volume_upload_image` envelope (carries the new `image_id`); the volume
 * goes `uploading` until done. NEVER log the response.
 */
export async function uploadToImage(
  id: string,
  body: UploadToImageBody,
): Promise<{ "os-volume_upload_image": { image_id: string; status: string } }> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/volumes/${encodeURIComponent(id)}/action`, {
    method: "POST",
    headers: CINDER_MV,
    body: JSON.stringify({ "os-volume_upload_image": body }),
  });
}

/** Create-snapshot body. `force` is required to snapshot an in-use volume. */
export interface CreateSnapshotBody {
  snapshot: {
    volume_id: string;
    name?: string;
    description?: string | null;
    force?: boolean;
    metadata?: Record<string, string>;
  };
}

export async function createSnapshot(
  body: CreateSnapshotBody,
): Promise<{ snapshot: Snapshot }> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/snapshots`, {
    method: "POST",
    headers: CINDER_MV,
    body: JSON.stringify(body),
  });
}

/**
 * Update a snapshot's mutable properties (name / description). `PUT /snapshots/{id}`
 * with `{ snapshot: {...} }` — SYNCHRONOUS 200 returning the updated snapshot (no
 * poll needed). Mirrors `updateVolume`. Metadata is NOT edited here (the View
 * dialog keeps it read-only).
 */
export async function updateSnapshot(
  id: string,
  patch: { name?: string; description?: string | null },
): Promise<{ snapshot: Snapshot }> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/snapshots/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: CINDER_MV,
    body: JSON.stringify({ snapshot: patch }),
  });
}

/**
 * Delete a snapshot. `DELETE /snapshots/{id}` → 202 Accepted; the snapshot goes
 * `deleting` then 404s. Cinder rejects (400) a snapshot that has dependent
 * volumes/snapshots — the caller surfaces that message verbatim and keeps the
 * row. Bulk delete is a client-side fan-out over ids (no Cinder batch endpoint),
 * with partial success first-class.
 */
export async function deleteSnapshot(id: string): Promise<void> {
  const base = serviceBase("cinder");
  await apiFetch<void>(`${base}/snapshots/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: CINDER_MV,
  });
}

/** Args for the cross-resource restore (Create-volume-from-snapshot dialog). */
export interface CreateVolumeFromSnapshotArgs {
  snapshot_id: string;
  /** New volume size (GiB) — floored at the snapshot's own size by the dialog. */
  size: number;
  name: string;
}

/**
 * Provision a new, independent volume FROM a snapshot — a thin wrapper over
 * `createVolume` with the `snapshot_id` source. Cinder returns 202; the caller
 * polls `getVolume` to `available`/`error`. The source snapshot is unchanged.
 */
export async function createVolumeFromSnapshot(
  args: CreateVolumeFromSnapshotArgs,
): Promise<{ volume: Volume }> {
  return createVolume({
    volume: {
      snapshot_id: args.snapshot_id,
      size: args.size,
      name: args.name.trim() || undefined,
    },
  });
}

/** Create-backup body. `force` images an in-use volume; `incremental` chains. */
export interface CreateBackupBody {
  backup: {
    volume_id: string;
    name?: string;
    description?: string | null;
    force?: boolean;
    incremental?: boolean;
  };
}

export async function createBackup(
  body: CreateBackupBody,
): Promise<{ backup: Backup }> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/backups`, {
    method: "POST",
    headers: CINDER_MV,
    body: JSON.stringify(body),
  });
}

/**
 * Restore a backup. `POST /backups/{id}/restore` with a MUTUALLY EXCLUSIVE inner
 * body — `{ name }` provisions a NEW volume from the backup, `{ volume_id }`
 * overwrites an EXISTING (available, size >= backup) volume. Cinder returns the
 * `restore` envelope carrying the `volume_id` of the created/target volume; the
 * caller polls both the backup (restoring → available) and that volume
 * (restoring-backup → available). 4xx (restore-size, etc.) surfaces verbatim.
 */
export async function restoreBackup(
  id: string,
  body: { name: string } | { volume_id: string },
): Promise<{ restore: { backup_id: string; volume_id: string; volume_name?: string } }> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/backups/${encodeURIComponent(id)}/restore`, {
    method: "POST",
    headers: CINDER_MV,
    body: JSON.stringify({ restore: body }),
  });
}

/**
 * Update a backup's mutable properties (name / description). `PUT /backups/{id}`
 * with `{ backup: {...} }` — SYNCHRONOUS 200 returning the updated backup (no poll
 * needed). Mirrors `updateSnapshot`. Metadata stays read-only in the View dialog.
 */
export async function updateBackup(
  id: string,
  patch: { name?: string; description?: string | null },
): Promise<{ backup: Backup }> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/backups/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: CINDER_MV,
    body: JSON.stringify({ backup: patch }),
  });
}

/**
 * Delete a backup. `DELETE /backups/{id}` → 202 Accepted; the backup goes
 * `deleting` then 404s. Cinder rejects (400) a backup that has dependent
 * (incremental) backups — the caller surfaces that message verbatim and keeps the
 * row. Bulk delete is a client-side fan-out over ids (no Cinder batch endpoint),
 * with partial success first-class.
 */
export async function deleteBackup(id: string): Promise<void> {
  const base = serviceBase("cinder");
  await apiFetch<void>(`${base}/backups/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: CINDER_MV,
  });
}

/**
 * Create a volume transfer (hand-off to another project). Returns the transfer
 * `id` + one-time `auth_key` — shown ONCE, never persisted/logged.
 */
export async function createVolumeTransfer(body: {
  transfer: { volume_id: string; name?: string };
}): Promise<{ transfer: { id: string; auth_key: string; name: string; volume_id: string } }> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/os-volume-transfer`, {
    method: "POST",
    headers: CINDER_MV,
    body: JSON.stringify(body),
  });
}

/**
 * A pending volume transfer (`GET /volume-transfers/detail`). While a transfer
 * is outstanding, the source volume sits in `awaiting-transfer` until it is
 * accepted by the recipient project or cancelled by the owner.
 */
export interface Transfer {
  id: string;
  name: string | null;
  volume_id: string;
  created_at: string;
  links?: Array<{ href: string; rel: string }>;
}

/**
 * List the project's pending volume transfers WITH detail, via the NEW
 * `volume-transfers` API (mv 3.55+; `os-volume-transfer` is the legacy path).
 * The endpoint carries NO server-side `volume_id` filter, so the caller matches
 * `volume_id === <this volume's id>` client-side (expect at most one). Drives the
 * detail page's Pending-transfer section.
 */
export async function listVolumeTransfers(): Promise<{ transfers: Transfer[] }> {
  const base = serviceBase("cinder");
  return apiFetch(`${base}/volume-transfers/detail`, { headers: CINDER_MV });
}

/**
 * Cancel a pending volume transfer — `DELETE /volume-transfers/{id}` → 202. The
 * source volume returns from `awaiting-transfer` to `available`. A 404 means the
 * transfer was already accepted or otherwise gone (surfaced verbatim by the
 * caller; the volume's transition poll then settles the section away).
 */
export async function deleteVolumeTransfer(id: string): Promise<void> {
  const base = serviceBase("cinder");
  await apiFetch<void>(`${base}/volume-transfers/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: CINDER_MV,
  });
}

// ---------------------------------------------------------------------------
// Admin actions (policy-gated — only surfaced in the detail page's admin mode)
// ---------------------------------------------------------------------------

/** Reset a volume's status field WITHOUT performing the underlying operation. */
export const resetStatus = (id: string, status: string) =>
  volumeAction(id, { "os-reset_status": { status } });

/** Migrate a volume to another Cinder host. */
export const migrateVolume = (id: string, host: string) =>
  volumeAction(id, { "os-migrate_volume": { host } });

/** Force-delete a volume regardless of state. */
export const forceDelete = (id: string) =>
  volumeAction(id, { "os-force_delete": {} });

// ---------------------------------------------------------------------------
// Error extraction (verbatim Cinder fault → user-facing message)
// ---------------------------------------------------------------------------

/**
 * Extract Cinder's fault message VERBATIM (plus the HTTP code) from a thrown
 * `ApiError`. Cinder wraps faults the same way Nova does — a single-key envelope
 * keyed by the fault class — `{ badRequest | itemNotFound | overLimit |
 * forbidden | computeFault: { message, code } }` — and some paths use the generic
 * `{ error: { message, code } }`. The exact wording is preserved so the Delete
 * dialog / tracked toast can surface the dependent-volumes 400 inline. Falls back
 * to the raw body, then the generic ApiError message. Pure — exported for tests.
 * Mirrors `formatNovaError`.
 */
export function cinderErrorMessage(err: unknown): { message: string; code?: number } {
  // Same contract as `novaErrorMessage`: ApiError → message + code (HTTP status
  // fallback); plain Error → message, no code; any other value is stringified.
  if (err instanceof ApiError) {
    const fault = parseOpenStackError(err);
    return { message: fault.message, code: fault.code ?? err.status };
  }
  if (err instanceof Error) return { message: err.message };
  return { message: String(err) };
}

/**
 * Format `cinderErrorMessage` for verbatim inline display, appending the HTTP
 * code — e.g. "Snapshot has dependent volumes. (HTTP 400)". Cinder's message text
 * never includes the code, so we append it. Mirrors `formatNovaError`.
 */
export function formatCinderError(err: unknown): string {
  const { message, code } = cinderErrorMessage(err);
  return code ? `${message} (HTTP ${code})` : message;
}
