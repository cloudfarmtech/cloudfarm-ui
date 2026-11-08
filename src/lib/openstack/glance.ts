/**
 * glance.ts — thin typed client for the Glance (Image) v2 API.
 *
 * Only the methods needed by the create flow are implemented (YAGNI).
 * Glance v2 does not use per-service microversion headers — the API version
 * is encoded in the URL (/v2/images).
 */

import { apiFetch } from "@/lib/api";
import { serviceBase } from "@/lib/openstack/catalog";

// ---------------------------------------------------------------------------
// Response type shapes
// ---------------------------------------------------------------------------

/**
 * Glance image lifecycle. `importing`/`uploading` are interop-import in-flight
 * states (web-download / glance-direct), `pending_delete` is the soft-delete
 * window before a deferred purge. `deleted` rows are not surfaced in the list
 * (the list mapping drops them).
 */
export type GlanceImageStatus =
  | "active"
  | "queued"
  | "saving"
  | "uploading"
  | "importing"
  | "deactivated"
  | "pending_delete"
  | "deleted"
  | "killed";

export interface GlanceImage {
  id: string;
  name: string;
  status: GlanceImageStatus;
  visibility: "public" | "private" | "shared" | "community";
  /**
   * Glance's own schema types both as `enum (null)` — Nova POPS them on both
   * snapshot paths. They survive in practice because `nova/image/glance.py`'s
   * force-activate branch re-sets `raw`/`bare` on a zero-size image, so a
   * snapshot always comes back with them; the non-optional typing records that
   * observed behaviour, not an API guarantee. On a BFV snapshot the pair is a
   * Nova workaround artifact over a 0-byte manifest, never a fact about the
   * snapshot — the Instance-Snapshots View deliberately suppresses it there.
   */
  disk_format: string;
  container_format: string;
  size: number | null;
  /** Decompressed/virtual size in bytes (qcow2 etc.); null until known. */
  virtual_size?: number | null;
  min_disk: number;
  min_ram: number;
  owner: string;
  os_distro?: string;
  os_version?: string;
  created_at: string;
  updated_at: string;
  protected: boolean;
  /** Free-form user tags (Glance image tags). */
  tags?: string[];
  /** Optional human description (a Glance image property; editable on the
   *  Instance-Snapshots Edit dialog via a JSON-Patch on `/description`). */
  description?: string;
  /** MD5 checksum of the image data (legacy; null while data not yet stored). */
  checksum?: string | null;
  /** Multihash algorithm (e.g. "sha512") — preferred over `checksum`. */
  os_hash_algo?: string | null;
  /** Multihash value matching `os_hash_algo`. */
  os_hash_value?: string | null;
  /**
   * Import-failure detail. The interop-import flow records the failing store(s)
   * in `os_glance_failed_import`; some deployments also stamp a human `message`.
   * Surfaced on the `killed` chip (mapped to `ImageRow.failReason`).
   */
  os_glance_failed_import?: string;
  message?: string;
  /** Set to "snapshot" on instance snapshots (Nova createImage). NOT set on the
   *  boot-from-volume snapshot path (`snapshot_volume_backed`), which is why the
   *  Instance-Snapshots selection also keys on `block_device_mapping`. */
  image_type?: string;
  /** Source instance UUID — set by Nova on the image-backed snapshot path only
   *  (BFV snapshots never set it). */
  instance_uuid?: string;
  /**
   * JSON-encoded STRING (Nova sets `bdm_v2="True"` alongside it) describing the
   * boot-from-volume snapshot's block device mapping. Present ONLY on BFV
   * snapshots; `JSON.parse` yields an array of dicts, each `source_type ===
   * "snapshot"` entry carrying a backing Cinder `snapshot_id`.
   */
  block_device_mapping?: string;
  /**
   * The Glance image the SOURCE INSTANCE was booted from — the snapshot's
   * lineage. Nova records it at boot (`system_meta` `image_base_image_ref`) and
   * `initialize_instance_snapshot_metadata` inherits it onto every snapshot, so
   * it is present on BOTH snapshot paths. Empty string for an instance with no
   * image lineage (booted straight from a pre-existing volume).
   */
  base_image_ref?: string;
  /**
   * Keystone user / project NAME captured when the SOURCE INSTANCE was created
   * (`nova/compute/api.py` stamps them into system_metadata at boot), inherited
   * by the snapshot. Stale by construction — never refreshed, and not the user
   * who took the snapshot (that is `user_id`, and only on the image-backed
   * path).
   */
  owner_user_name?: string;
  owner_project_name?: string;
  /** The source instance's root device (`/dev/vda`). Nova writes it on the BFV
   *  path only, and only when the instance had one. */
  root_device_name?: string;
  /** Present as the string `"True"` alongside `block_device_mapping` on the BFV
   *  path — Glance coerces every custom property to a string. */
  bdm_v2?: string;
}

/** A single RFC-6902 JSON-Patch op (Glance accepts a subset: add/replace/remove). */
export interface GlanceJsonPatchOp {
  op: "add" | "replace" | "remove";
  path: string;
  value?: unknown;
}

/**
 * Glance's PATCH media type. `PATCH /v2/images/{id}` requires this exact
 * Content-Type; the generic `application/json` is rejected with 415.
 */
export const GLANCE_JSON_PATCH_CONTENT_TYPE =
  "application/openstack-images-v2.1-json-patch";

export interface GlanceImagesResponse {
  images: GlanceImage[];
  first?: string;
  next?: string;
  schema?: string;
}

// ---------------------------------------------------------------------------
// Glance client functions
// ---------------------------------------------------------------------------

/**
 * List images with status=active (only bootable images are useful in the
 * create flow). Supports optional extra query params for filtering/pagination.
 */
export async function listImages(
  params?: Record<string, string>,
): Promise<GlanceImagesResponse> {
  const base = serviceBase("glance");
  const query = new URLSearchParams({ status: "active", ...params }).toString();
  return apiFetch(`${base}/images?${query}`);
}

/**
 * List images WITHOUT forcing `status=active`.
 *
 * The instance-detail Snapshots section needs images that may still be
 * `queued` / `saving` (a snapshot just taken is not yet active), so the
 * default `status=active` filter of `listImages` would hide them. Callers pass
 * `{ instance_uuid }` to scope to one instance and filter `image_type` client
 * side (Nova tags snapshots with `image_type=snapshot`).
 */
export async function listImagesAny(
  params?: Record<string, string>,
): Promise<GlanceImagesResponse> {
  const base = serviceBase("glance");
  const query = params ? `?${new URLSearchParams(params).toString()}` : "";
  return apiFetch(`${base}/images${query}`);
}

/**
 * Fetch a single image by ID.
 *
 * Glance v2 `GET /v2/images/{image_id}` returns the image object directly
 * (flat JSON, not wrapped in `{ image: ... }`). Used for submit-time
 * re-validation of image status in the create flow.
 */
export async function getImage(id: string): Promise<GlanceImage> {
  const base = serviceBase("glance");
  return apiFetch(`${base}/images/${encodeURIComponent(id)}`);
}

/**
 * Delete an image. `DELETE /v2/images/{id}` → 204 No Content. Used by the
 * instance-detail Snapshots section to delete an instance snapshot image.
 *
 * A 403 here means the image is `protected` (Glance refuses to delete protected
 * images); the caller maps it to "This snapshot is protected and can't be
 * deleted." The UI also disables the delete control when `protected === true`,
 * so the 403 is the belt-and-braces backstop.
 */
export async function deleteImage(id: string): Promise<void> {
  const base = serviceBase("glance");
  await apiFetch<void>(`${base}/images/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/**
 * List ALL images visible to the project, following Glance's marker pagination
 * to exhaustion. Does NOT force `status=active` (the list shows every lifecycle
 * state — queued/saving/importing/deactivated/killed/pending_delete — so a
 * snapshot or import in flight is visible). Glance hides `deleted` images by
 * default; the list mapping drops any that slip through anyway.
 *
 * Pagination: Glance returns a page of `images` plus a `next` link when more
 * exist. We page with `?limit=&marker=` using the last image id as the marker
 * (the default sort is created_at desc, id) and stop when `next` is absent or a
 * short page comes back. A page cap bounds the loop so a pathological catalog
 * can never spin forever.
 */
const IMAGE_PAGE_LIMIT = 100;
const IMAGE_PAGE_CAP = 50; // ≤ 5000 images — generous for a project view

export async function listAllImages(
  params?: Record<string, string>,
): Promise<GlanceImage[]> {
  const all: GlanceImage[] = [];
  let marker: string | undefined;
  for (let page = 0; page < IMAGE_PAGE_CAP; page++) {
    const query: Record<string, string> = {
      limit: String(IMAGE_PAGE_LIMIT),
      ...(marker ? { marker } : {}),
      ...params,
    };
    const res = await listImagesAny(query);
    const batch = res.images ?? [];
    all.push(...batch);
    if (!res.next || batch.length < IMAGE_PAGE_LIMIT) break;
    marker = batch[batch.length - 1]?.id;
    if (!marker) break;
  }
  return all;
}

/**
 * Per-tag character ceiling Glance enforces on `/tags`.
 *
 * Read from the image schema (`GET /v2/schemas/image`):
 * `properties.tags = { type: "array", items: { type: "string",
 * maxLength: 255 } }`. A service fact, not a guess — and Glance's
 * alone: Neutron's tag APIs publish their own limit, so nothing outside the
 * image surfaces should reach for this.
 *
 * Tags are written as one whole-array replace (see `buildTagsPatch`), so Glance
 * rejects the ENTIRE save over a single over-long tag. The Edit-tags dialog
 * refuses such a chip up front, which is the only point at which the operator's
 * other tags can still be rescued.
 */
export const GLANCE_TAG_MAX = 255;

/**
 * PATCH an image with a JSON-Patch document (RFC 6902). Used by the list for
 * protect/unprotect:
 *   patchImage(id, [{ op: "replace", path: "/protected", value: true }])
 *
 * Sends Glance's required media type (`application/openstack-images-v2.1-json-patch`);
 * the generic `application/json` is rejected with 415. Returns the updated image.
 */
export async function patchImage(
  id: string,
  ops: GlanceJsonPatchOp[],
): Promise<GlanceImage> {
  const base = serviceBase("glance");
  return apiFetch<GlanceImage>(`${base}/images/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": GLANCE_JSON_PATCH_CONTENT_TYPE },
    body: JSON.stringify(ops),
  });
}

/** Convenience: set/clear the `protected` flag on an image. */
export async function setImageProtected(
  id: string,
  value: boolean,
): Promise<GlanceImage> {
  return patchImage(id, [{ op: "replace", path: "/protected", value }]);
}

/**
 * Deactivate an image (admin-only): `POST /v2/images/{id}/actions/deactivate`
 * → 204. A deactivated image stays listed but is not bootable/downloadable.
 */
export async function deactivateImage(id: string): Promise<void> {
  const base = serviceBase("glance");
  await apiFetch<void>(
    `${base}/images/${encodeURIComponent(id)}/actions/deactivate`,
    { method: "POST" },
  );
}

/**
 * Reactivate a deactivated image (admin-only):
 * `POST /v2/images/{id}/actions/reactivate` → 204.
 */
export async function reactivateImage(id: string): Promise<void> {
  const base = serviceBase("glance");
  await apiFetch<void>(
    `${base}/images/${encodeURIComponent(id)}/actions/reactivate`,
    { method: "POST" },
  );
}

// ---------------------------------------------------------------------------
// Create / interop-import (the Images CREATE flow)
// ---------------------------------------------------------------------------

/**
 * `GET /v2/info/import` discovery payload. `import-methods.value` is the array
 * of interop-import methods the cloud enables (e.g. `web-download`,
 * `glance-direct`, `copy-image`). The create screen reads this to gate its
 * source tabs: From-URL needs `web-download`; Upload-file needs `glance-direct`
 * (else it falls back to the always-present legacy `PUT /v2/images/{id}/file`).
 */
export interface GlanceImportInfo {
  "import-methods": {
    description?: string;
    type?: string;
    value: string[];
  };
}

/**
 * Discover the cloud's enabled interop-import methods.
 * `GET /v2/info/import` → `{ "import-methods": { value: [...] } }`, e.g.
 * `{ value: ["glance-direct","web-download","copy-image"] }`.
 */
export async function getImportInfo(): Promise<GlanceImportInfo> {
  const base = serviceBase("glance");
  return apiFetch(`${base}/info/import`);
}

/**
 * `POST /v2/images` create body. Glance v2 takes a FLAT object (not wrapped in
 * `{ image: ... }`); custom `os_*`/`hw_*` properties are additional top-level
 * members, hence the index signature. `disk_format`/`container_format` are
 * settable ONLY at create (immutable once data lands — that is why the detail
 * edit hides them).
 */
export interface CreateImageBody {
  name: string;
  /**
   * Glance's own schema types both as `enum (null)` — Nova POPS them on both
   * snapshot paths. They survive in practice because `nova/image/glance.py`'s
   * force-activate branch re-sets `raw`/`bare` on a zero-size image, so a
   * snapshot always comes back with them; the non-optional typing records that
   * observed behaviour, not an API guarantee. On a BFV snapshot the pair is a
   * Nova workaround artifact over a 0-byte manifest, never a fact about the
   * snapshot — the Instance-Snapshots View deliberately suppresses it there.
   */
  disk_format: string;
  container_format: string;
  visibility?: "public" | "private" | "shared" | "community";
  min_disk?: number;
  min_ram?: number;
  protected?: boolean;
  tags?: string[];
  /** Custom/known properties (os_distro, os_version, hw_disk_bus, …). */
  [key: string]: unknown;
}

/**
 * Create the image RECORD: `POST /v2/images` → the new image (status `queued`,
 * no data yet). The subsequent import/upload step attaches the data. Returns the
 * created image so the caller can read its `id`.
 */
export async function createImage(body: CreateImageBody): Promise<GlanceImage> {
  const base = serviceBase("glance");
  return apiFetch<GlanceImage>(`${base}/images`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** The `method` block of a `POST /v2/images/{id}/import` body. */
export interface GlanceImportMethod {
  /** `web-download` (pull from `uri`) or `glance-direct` (data already staged). */
  name: "web-download" | "glance-direct";
  /** Source URI — required for `web-download`, omitted for `glance-direct`. */
  uri?: string;
}

/**
 * Trigger interop-import on a queued image:
 * `POST /v2/images/{id}/import` body `{ "method": { ... } }` → 202 Accepted.
 *  - web-download: `{ name: "web-download", uri: "<source>" }` — Glance fetches
 *    the URI server-side (asynchronous; poll the image to `active`).
 *  - glance-direct: `{ name: "glance-direct" }` — used AFTER `PUT /stage` has
 *    placed the bytes in the staging store.
 */
export async function importImage(
  id: string,
  method: GlanceImportMethod,
): Promise<void> {
  const base = serviceBase("glance");
  await apiFetch<void>(`${base}/images/${encodeURIComponent(id)}/import`, {
    method: "POST",
    body: JSON.stringify({ method }),
  });
}

/**
 * The binary content-type every Glance data-write demands. `PUT /file` and
 * `PUT /stage` stream raw octets; the generic `application/json` is rejected.
 */
export const GLANCE_OCTET_STREAM_CONTENT_TYPE = "application/octet-stream";

/** The OpenStack proxy mount every catalog value already carries. */
const OPENSTACK_MOUNT = "/api/openstack";

/** The image-data proxy's mount — `src/app/api/image-data/upload-proxy.ts`. */
const IMAGE_DATA_MOUNT = "/api/image-data";

/**
 * The URL for one of Glance's two DATA writes — the same path every other
 * Glance call uses, re-hung under the image-data mount.
 *
 * The bytes do not go through `/api/openstack/…` like the metadata calls do:
 * that mount relays through `fetch`, which buffers a large request body in
 * memory. The mount below is a route handler that pipes the body straight to
 * Glance over `node:http`. See `src/app/api/image-data/upload-proxy.ts`.
 *
 * A catalog value that is NOT under the OpenStack mount (an explicitly
 * configured absolute endpoint) is left exactly as it is: there is no proxy hop
 * to avoid in that case. Pure — exported for unit tests.
 */
export function imageDataUrl(id: string, leaf: "stage" | "file"): string {
  const base = serviceBase("glance");
  const path = `/images/${encodeURIComponent(id)}/${leaf}`;
  return base.startsWith(`${OPENSTACK_MOUNT}/`)
    ? `${IMAGE_DATA_MOUNT}${base.slice(OPENSTACK_MOUNT.length)}${path}`
    : `${base}${path}`;
}

/**
 * Legacy direct data upload: `PUT /v2/images/{id}/file` with the File as the RAW
 * octet-stream body → 204. Honest no-resume: a dropped connection restarts the
 * upload from zero (the File streams whole; `apiFetch` passes it straight to
 * `fetch`). Used when `glance-direct` is NOT an enabled import method.
 */
export async function uploadImageFile(id: string, file: Blob): Promise<void> {
  await apiFetch<void>(imageDataUrl(id, "file"), {
    method: "PUT",
    headers: { "Content-Type": GLANCE_OCTET_STREAM_CONTENT_TYPE },
    body: file,
  });
}

/**
 * Stage data for the `glance-direct` import method:
 * `PUT /v2/images/{id}/stage` with the File as the RAW octet-stream body → 204.
 * Must be followed by `importImage(id, { name: "glance-direct" })` to commit the
 * staged data into the image store. Same no-resume caveat as `uploadImageFile`.
 */
export async function stageImageFile(id: string, file: Blob): Promise<void> {
  await apiFetch<void>(imageDataUrl(id, "stage"), {
    method: "PUT",
    headers: { "Content-Type": GLANCE_OCTET_STREAM_CONTENT_TYPE },
    body: file,
  });
}

// ---------------------------------------------------------------------------
// Image import tasks (web-download source-URI lookup)
// ---------------------------------------------------------------------------

/**
 * A single Glance image import-task record (`GET /v2/images/{id}/tasks`).
 *
 * This is the ONLY place the original `web-download` SOURCE URI survives — the
 * image record itself never carries it (not in `os_glance_*`, `direct_url`, or
 * `locations`). The task store is owner-readable but UNRELIABLE:
 * tasks expire (~48h TTL), only the `web-download` method records a `uri`, and
 * the endpoint is version-gated. Hence it is a best-effort bonus, never relied on.
 *
 * Only the fields the source-URI lookup needs are typed; the rest of the task
 * payload is intentionally left untyped.
 */
export interface GlanceImageTask {
  id: string;
  /** `api_image_import` for an interop-import task. */
  type: string;
  status: string;
  input?: {
    image_id?: string;
    import_req?: {
      method?: {
        /** `web-download` (carries a `uri`) or `glance-direct` (no uri). */
        name?: string;
        uri?: string;
      };
    };
  };
}

export interface GlanceImageTasksResponse {
  tasks: GlanceImageTask[];
  schema?: string;
}

/**
 * List an image's import tasks: `GET /v2/images/{id}/tasks` → `{ tasks: [...] }`.
 * Owner-only; may 404/403/empty when no task exists or it has expired. Callers
 * treat any failure as "no source URI known" — this is never a guaranteed read.
 */
export async function listImageTasks(
  id: string,
): Promise<GlanceImageTasksResponse> {
  const base = serviceBase("glance");
  return apiFetch(`${base}/images/${encodeURIComponent(id)}/tasks`);
}
