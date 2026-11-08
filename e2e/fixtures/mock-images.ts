/**
 * Playwright route interception for the Images (Glance v2) LIST section
 * (route /images → ImageListView → the generic ResourceListClient) AND the
 * Instance Snapshots compound surface (route /instance-snapshots) — the two
 * screens share the same Glance images read (`partitionImages`), so one fixture
 * backs both.
 *
 * Same shape as `mock-security-groups.ts`. The Images screen reads + writes
 * DIRECT from Glance through the OpenStack proxy
 * (`/api/openstack/<region>/glance/v2/...` + X-Auth-Token); there is NO skyline
 * image endpoint and none is used. The Instance Snapshots surface additionally JOINS Cinder
 * `/snapshots/detail` (backing-id resolution) and runs the compound delete (backing
 * snapshot(s) first, then the image) — both mocked here against the SAME proxy dispatcher.
 *
 * Transport mocked (matches use-images / use-image-actions,
 * src/lib/openstack/glance.ts, src/lib/openstack/instance-snapshot.ts):
 *
 *   GLANCE (direct, proxy `/api/openstack/<region>/glance/v2`; the two DATA
 *   writes — PUT /stage and PUT /file — instead ride the streaming mount
 *   `/api/image-data/<region>/glance/v2`, which is the same path under a
 *   different prefix and is answered by the same dispatcher)
 *     GET    /images?limit=&marker=         → { images }           (LIST; single page)
 *     GET    /images/{id}                   → image (flat JSON)     (single fetch)
 *     PATCH  /images/{id}                   → image (flat JSON)     (protect/unprotect — json-patch)
 *            Content-Type application/openstack-images-v2.1-json-patch
 *     POST   /images/{id}/actions/deactivate→ 204                   (admin)
 *     POST   /images/{id}/actions/reactivate→ 204                   (admin)
 *     DELETE /images/{id}                   → 204 | 403 protected | 409 in use
 *
 *   CINDER (direct, proxy `/api/openstack/<region>/cinder/v3`) — instance-snapshots ONLY
 *     GET    /snapshots/detail              → { snapshots }         (backing-id JOIN)
 *     GET    /snapshots/{id}                → { snapshot }          (compound-delete poll)
 *     DELETE /snapshots/{id}                → 202 | 404             (compound delete, backing first)
 *     GET    /messages…                     → 404 (deliberately unstubbed — the
 *            compound-delete abort's `busyReason` best-effort read fails closed
 *            to the library's own default reason text)
 *
 * Stateful: PATCH/deactivate/reactivate/DELETE mutate `ctx.images` so the
 * post-invalidate refetch reflects the change. An optional `settleImportingAt`
 * flips the importing row → active on the Nth list GET, simulating the
 * transient → ready auto-refresh poll (use-images refetches ~4s while any image
 * is transient). A backing Cinder snapshot DELETE removes it from
 * `ctx.cinderSnapshots` immediately (so the compound delete's first poll GET
 * 404s — no wall-clock wait) UNLESS its id is in `abortRevert` (poll GET keeps
 * returning `available` — "busy") or `abortError` (poll GET returns
 * `error_deleting`) — both make the compound delete THROW before the image is
 * ever touched. `calls.deleteOrder` records every snapshot/image DELETE in the
 * order the mock receives them, so a test can assert the compound delete's
 * backing-first ordering (and that an abort never reaches the image DELETE).
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";
const PROJ = "proj-a-0001";

/* --------------------------------- types ---------------------------------- */

export type GlanceStatus =
  | "active"
  | "queued"
  | "saving"
  | "uploading"
  | "importing"
  | "deactivated"
  | "pending_delete"
  | "killed";

/**
 * Glance's `owner` is a project id, and it is the ONLY axis that decides whether
 * Protect / Delete / Edit-metadata are offered — `visibility` decides who can
 * SEE the image, never who may write it. So the owner here must be the id the
 * seeded session carries (`seedImagesSession` → project `PROJ`), not a
 * human-readable slug, or every row locks as "owned by another project".
 */
export const SESSION_PROJECT = PROJ;

/**
 * A foreign project. Only ever attached to `public`/`community` rows: Glance
 * never shows a non-admin another project's `private` image, so a foreign-owned
 * private row could not reach this list in the first place.
 */
const OTHER_PROJECT = "cloud-images";
const COMMUNITY_PROJECT = "community";

export interface MockImage {
  id: string;
  name: string;
  status: GlanceStatus;
  visibility: "public" | "private" | "shared" | "community";
  disk_format: string;
  container_format: string;
  size: number | null;
  virtual_size?: number | null;
  min_disk: number;
  min_ram: number;
  owner: string;
  protected: boolean;
  tags?: string[];
  checksum?: string | null;
  os_hash_algo?: string | null;
  os_hash_value?: string | null;
  os_distro?: string;
  os_version?: string;
  created_at: string;
  updated_at: string;
  os_glance_failed_import?: string;
  message?: string;
  /** Arbitrary custom properties (hw_*, architecture, …) ride ON the image. */
  [key: string]: unknown;
}

/**
 * A backing Cinder volume snapshot (instance-snapshots join + compound
 * delete) — only the fields `buildInstanceSnapshotRows` / the delete poll
 * read. `status` drives BOTH the derived compound chip and the compound
 * delete's poll outcome.
 */
export interface MockCinderSnapshot {
  id: string;
  name: string;
  status: string;
  size: number;
  volume_id: string;
  created_at: string;
}

export const IMG_IDS = {
  ubuntu22: "c1f4a8e2-9b30-4a1c-8d2e-0f1a2b3c4d50",
  ubuntu24: "7a02d4f5-1c61-4b2d-9e3f-1a2b3c4d5e61",
  debian12: "4be19c2a-0a72-4c3e-8f4a-2b3c4d5e6f72",
  windows22: "d9e37a10-8d59-4d4f-9a5b-3c4d5e6f7a83",
  rocky9: "e2b61c77-3e8a-4e5a-8b6c-4d5e6f7a8b94",
  webGolden: "f4c08d59-7c20-4f6b-9c7d-5e6f7a8b9ca5",
  appSnap: "0b513e8a-9b34-4a7c-8d8e-6f7a8b9c0db6",
  centos9: "b3f17c20-1c77-4b8d-9e9f-7a8b9c0d1ec7",
  fedoraImporting: "a134d5c6-7b21-4c9e-8f0a-8b9c0d1e2fd8",
  ciSaving: "23bc4d4e-8f21-4d0a-9a1b-9c0d1e2f3ae9",
  legacyDeactivated: "56ef4071-b254-4e1b-8b2c-0d1e2f3a4bfa",
  brokenKilled: "67f04182-c365-4f2c-9c3d-1e2f3a4b5c0b",
  oldUbuntuPending: "7801429d-d476-4a3d-8d4e-2f3a4b5c6d1c",
} as const;

const BASE = "2026-06-01T08:00:00Z";

/**
 * Thirteen Glance images spanning the full presentation + action matrix:
 *  - statuses: active · importing · saving · deactivated · killed · pending_delete
 *  - visibility: public · private · shared · community  (all four)
 *  - protected true/false; null sizes (importing/saving/killed → "—")
 *  - a `killed` row carrying os_glance_failed_import (failure reason on the chip)
 *  - rocky-9 is unprotected but marked deleteInUse → 409 verbatim on DELETE
 */
export function makeImages(): MockImage[] {
  return [
    { id: IMG_IDS.ubuntu22, name: "ubuntu-22.04-server", status: "active", visibility: "public", disk_format: "qcow2", container_format: "bare", size: 2576980378, protected: true, os_distro: "ubuntu", os_version: "22.04", min_disk: 8, min_ram: 1024, owner: SESSION_PROJECT, created_at: BASE, updated_at: BASE },
    { id: IMG_IDS.ubuntu24, name: "ubuntu-24.04-server", status: "active", visibility: "public", disk_format: "qcow2", container_format: "bare", size: 2899102925, protected: true, os_distro: "ubuntu", os_version: "24.04", min_disk: 10, min_ram: 1024, owner: OTHER_PROJECT, created_at: BASE, updated_at: BASE },
    { id: IMG_IDS.debian12, name: "debian-12-genericcloud", status: "active", visibility: "public", disk_format: "qcow2", container_format: "bare", size: 2254857830, protected: false, os_distro: "debian", os_version: "12", min_disk: 8, min_ram: 512, owner: SESSION_PROJECT, created_at: BASE, updated_at: BASE },
    { id: IMG_IDS.windows22, name: "windows-server-2022", status: "active", visibility: "private", disk_format: "vhd", container_format: "bare", size: 9985229783, protected: true, os_distro: "windows", os_version: "2022", min_disk: 40, min_ram: 4096, owner: SESSION_PROJECT, created_at: BASE, updated_at: BASE },
    { id: IMG_IDS.rocky9, name: "rocky-9-cloud", status: "active", visibility: "shared", disk_format: "qcow2", container_format: "bare", size: 2040109465, protected: false, os_distro: "rocky", os_version: "9", min_disk: 10, min_ram: 1024, owner: SESSION_PROJECT, created_at: BASE, updated_at: BASE },
    { id: IMG_IDS.webGolden, name: "web-golden-2026-06", status: "active", visibility: "shared", disk_format: "qcow2", container_format: "bare", size: 3650722201, protected: false, os_distro: "ubuntu", os_version: "22.04", min_disk: 20, min_ram: 2048, owner: SESSION_PROJECT, created_at: BASE, updated_at: BASE },
    { id: IMG_IDS.appSnap, name: "app-base-snapshot", status: "active", visibility: "private", disk_format: "raw", container_format: "bare", size: 15268510924, protected: false, os_distro: "ubuntu", os_version: "24.04", min_disk: 30, min_ram: 2048, owner: SESSION_PROJECT, created_at: BASE, updated_at: BASE },
    { id: IMG_IDS.centos9, name: "centos-stream-9", status: "active", visibility: "community", disk_format: "qcow2", container_format: "bare", size: 1932735283, protected: false, os_distro: "centos", os_version: "9-stream", min_disk: 10, min_ram: 1024, owner: COMMUNITY_PROJECT, created_at: BASE, updated_at: BASE },
    { id: IMG_IDS.fedoraImporting, name: "fedora-40-importing", status: "importing", visibility: "private", disk_format: "qcow2", container_format: "bare", size: null, protected: false, os_distro: "fedora", os_version: "40", min_disk: 0, min_ram: 0, owner: SESSION_PROJECT, created_at: BASE, updated_at: BASE },
    { id: IMG_IDS.ciSaving, name: "ci-runner-build", status: "saving", visibility: "private", disk_format: "qcow2", container_format: "bare", size: null, protected: false, os_distro: "ubuntu", os_version: "22.04", min_disk: 0, min_ram: 0, owner: SESSION_PROJECT, created_at: BASE, updated_at: BASE },
    { id: IMG_IDS.legacyDeactivated, name: "legacy-appliance-v3", status: "deactivated", visibility: "private", disk_format: "qcow2", container_format: "bare", size: 6549825126, protected: false, os_distro: "centos", os_version: "7", min_disk: 20, min_ram: 2048, owner: SESSION_PROJECT, created_at: BASE, updated_at: BASE },
    { id: IMG_IDS.brokenKilled, name: "broken-import-test", status: "killed", visibility: "private", disk_format: "qcow2", container_format: "bare", size: null, protected: false, min_disk: 0, min_ram: 0, owner: SESSION_PROJECT, created_at: BASE, updated_at: BASE, os_glance_failed_import: "web-download failed: 404 fetching source URI." },
    { id: IMG_IDS.oldUbuntuPending, name: "old-ubuntu-20.04", status: "pending_delete", visibility: "private", disk_format: "qcow2", container_format: "bare", size: 2362232012, protected: false, os_distro: "ubuntu", os_version: "20.04", min_disk: 8, min_ram: 1024, owner: SESSION_PROJECT, created_at: BASE, updated_at: BASE },
  ];
}

/** Only steady-state rows (no transient) — no background poll, deterministic for
 *  interaction-heavy tests (kebab, bulk, filters, auto-refresh cadence). */
export function steadyImages(): MockImage[] {
  const transient = new Set<GlanceStatus>([
    "importing",
    "saving",
    "uploading",
    "queued",
    "pending_delete",
  ]);
  return makeImages().filter((i) => !transient.has(i.status));
}

/** A small set with ONE importing row among active rows — for the transient
 *  auto-refresh settle test (importing → active on the Nth list GET). */
export function settlingImages(): MockImage[] {
  return [
    { id: IMG_IDS.ubuntu22, name: "ubuntu-22.04-server", status: "active", visibility: "public", disk_format: "qcow2", container_format: "bare", size: 2576980378, protected: false, os_distro: "ubuntu", os_version: "22.04", min_disk: 8, min_ram: 1024, owner: SESSION_PROJECT, created_at: BASE, updated_at: BASE },
    { id: IMG_IDS.debian12, name: "debian-12-genericcloud", status: "active", visibility: "public", disk_format: "qcow2", container_format: "bare", size: 2254857830, protected: false, os_distro: "debian", os_version: "12", min_disk: 8, min_ram: 512, owner: SESSION_PROJECT, created_at: BASE, updated_at: BASE },
    { id: IMG_IDS.fedoraImporting, name: "fedora-40-importing", status: "importing", visibility: "private", disk_format: "qcow2", container_format: "bare", size: null, protected: false, os_distro: "fedora", os_version: "40", min_disk: 0, min_ram: 0, owner: SESSION_PROJECT, created_at: BASE, updated_at: BASE },
  ];
}

/** A ≤10-row set (fits page 1) covering EVERY status chip bucket: active ·
 *  importing · saving · deactivated · killed (w/ reason) · pending_delete. */
export function chipImages(): MockImage[] {
  const by = (id: string) => makeImages().find((i) => i.id === id)!;
  return [
    by(IMG_IDS.ubuntu22),
    by(IMG_IDS.debian12),
    by(IMG_IDS.fedoraImporting),
    by(IMG_IDS.ciSaving),
    by(IMG_IDS.legacyDeactivated),
    by(IMG_IDS.brokenKilled),
    by(IMG_IDS.oldUbuntuPending),
  ];
}

export function emptyImages(): MockImage[] {
  return [];
}

/* ----------------------------- detail seeds ------------------------------- */
// The DETAIL surface reads a single image (GET /images/{id}). These helpers
// enrich the makeImages() rows with the detail-only fields (virtual_size,
// checksum, tags, custom props) so the overview grid + Properties table
// render with real values.

const GiB = 1024 ** 3;

/** A fully-populated ACTIVE, SHARED image for the happy-path detail flow:
 *  protected=false (so Delete/Download are exercisable), 5 custom properties
 *  — including a UUID-shaped `kernel_id`, which proves the KeyValueSection
 *  copy-affordance contract — 3 tags, a multihash
 *  checksum, a virtual size. */
export function detailShared(): MockImage {
  return {
    id: IMG_IDS.webGolden,
    name: "web-golden-2026-06",
    status: "active",
    visibility: "shared",
    disk_format: "qcow2",
    container_format: "bare",
    size: 3650722201,
    virtual_size: 20 * GiB,
    min_disk: 20,
    min_ram: 2048,
    owner: SESSION_PROJECT,
    protected: false,
    tags: ["gold", "eu-web", "lts"],
    checksum: "9f3a1c0e7b4d2e8a",
    os_hash_algo: "sha512",
    os_hash_value: "9f3a1c0e7b4d2e8a1c0e7b4d2e8a9f3a",
    os_distro: "ubuntu",
    os_version: "22.04",
    architecture: "x86_64",
    hw_disk_bus: "virtio",
    kernel_id: "8f14e45f-ceea-467a-9c1b-6f1a4dc0f2e3",
    created_at: BASE,
    updated_at: BASE,
  };
}

/** A PROTECTED, PRIVATE, active image — drives the protect/unprotect + the
 *  delete-blocker (unprotect-first) paths. */
export function detailProtectedPrivate(): MockImage {
  return {
    id: IMG_IDS.windows22,
    name: "windows-server-2022",
    status: "active",
    visibility: "private",
    disk_format: "vhd",
    container_format: "bare",
    size: 9985229783,
    virtual_size: 40 * GiB,
    min_disk: 40,
    min_ram: 4096,
    owner: SESSION_PROJECT,
    protected: true,
    tags: [],
    checksum: "aa11bb22cc33",
    os_distro: "windows",
    os_version: "2022",
    created_at: BASE,
    updated_at: BASE,
  };
}

/** A KILLED image carrying the import-failure reason — drives the fault panel
 *  + the honestly-DISABLED "Retry import" control. No custom properties (so the
 *  Properties empty state shows too). */
export function detailKilled(): MockImage {
  return {
    id: IMG_IDS.brokenKilled,
    name: "broken-import-test",
    status: "killed",
    visibility: "private",
    disk_format: "qcow2",
    container_format: "bare",
    size: null,
    min_disk: 0,
    min_ram: 0,
    owner: SESSION_PROJECT,
    protected: false,
    created_at: BASE,
    updated_at: BASE,
    os_glance_failed_import: "web-download failed: 404 fetching source URI.",
  };
}

/** A DEACTIVATED image — drives the admin Deactivation section + the
 *  download-disabled gate. */
export function detailDeactivated(): MockImage {
  return {
    id: IMG_IDS.legacyDeactivated,
    name: "legacy-appliance-v3",
    status: "deactivated",
    visibility: "private",
    disk_format: "qcow2",
    container_format: "bare",
    size: 6549825126,
    min_disk: 20,
    min_ram: 2048,
    owner: SESSION_PROJECT,
    protected: false,
    tags: [],
    checksum: "dd44ee55ff66",
    created_at: BASE,
    updated_at: BASE,
  };
}

/** The default detail catalogue — one of each shape, addressable by id. */
export function detailImages(): MockImage[] {
  return [detailShared(), detailProtectedPrivate(), detailKilled(), detailDeactivated()];
}

/* -------------------------- import-task seeds ----------------------------- */
// GET /v2/images/{id}/tasks is the ONLY place a killed `web-download` image's
// original SOURCE URI survives (the image record never carries it). The detail
// hook fires this best-effort, killed-only, to enrich the "Create replacement
// image" deep-link with `source_url`. A plain MockImage has NO task → the
// deep-link omits source_url (the realistic killed default). Seed a web-download
// task here to drive the WITH-source_url variant.

/** A single Glance import-task record (only the fields the source-URI lookup reads). */
export interface MockImageTask {
  id: string;
  type: string;
  status: string;
  input?: { image_id?: string; import_req?: { method?: { name?: string; uri?: string } } };
}

/** A completed `web-download` import task carrying the original source URI. */
export function seedWebDownloadTask(imageId: string, uri: string): MockImageTask[] {
  return [
    {
      id: `task-${imageId.slice(0, 8)}`,
      type: "api_image_import",
      status: "failure",
      input: { image_id: imageId, import_req: { method: { name: "web-download", uri } } },
    },
  ];
}

/* --------------------------------- helpers -------------------------------- */

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}
function bodyOf(route: Route): unknown {
  try {
    return JSON.parse(route.request().postData() ?? "null");
  } catch {
    return null;
  }
}

/**
 * Seed the service catalog (so `serviceBase("glance")` resolves
 * the proxy base) and the session snapshot (so projectId resolves and the query
 * is enabled). `admin` adds the Owner column + Deactivate/Reactivate actions.
 */
export async function seedImageEnv(page: Page, admin = false, region = REGION) {
  await page.addInitScript(
    ([r, isAdmin]) => {
      const base = `/api/openstack/${r}`;
      window.localStorage.setItem("cloudfarm.region", r as string);
      window.localStorage.setItem(
        "cloudfarm.catalog",
        JSON.stringify({
          nova: `${base}/nova`,
          glance: `${base}/glance`,
          neutron: `${base}/neutron`,
          cinder: `${base}/cinder`,
          keystone: `${base}/keystone`,
        }),
      );
      const session = {
        region: r,
        exp: Math.floor(Date.now() / 1000) + 60 * 60,
        user: { id: "u-1001", name: "john", domain: { id: "default", name: "Default" } },
        project: { id: "proj-a-0001", name: "Platform Team", domain: { id: "default", name: "Default" } },
        projects: [{ id: "proj-a-0001", name: "Platform Team", enabled: true, domain_id: "default", description: "Primary" }],
        defaultProjectId: "proj-a-0001",
        roles: isAdmin ? ["member", "admin"] : ["member"],
      };
      window.sessionStorage.setItem("cloudfarm.session", JSON.stringify(session));
    },
    [region, admin] as const,
  );
}

/** The quiet shell stubs every harness installs (sidebar counts + prometheus). */
async function installShellStubs(page: Page) {
  await page.route("**/api/v1/extension/servers**", (route) => json(route, { servers: [] }));
  await page.route("**/api/v1/extension/volumes", (route) => json(route, { count: 0, volumes: [] }));
  await page.route("**/api/v1/extension/volume_snapshots", (route) => json(route, { count: 0, volume_snapshots: [] }));
  await page.route("**/api/v1/contrib/regions", (route) => json(route, [REGION]));
  await page.route("**/api/v1/query**", (route) =>
    json(route, { status: "success", data: { resultType: "vector", result: [{ metric: {}, value: [1_718_900_000, "1"] as [number, string] }] } }),
  );
}

/* --------------------------------- context -------------------------------- */

export interface ImageMockCtx {
  images: MockImage[];
  /** Backing Cinder volume snapshots (instance-snapshots BFV join + compound
   *  delete). A DELETE removes the id from this array immediately UNLESS it is
   *  in `abortRevert` / `abortError` (kept, status flipped — simulates a
   *  Cinder-side abort so the compound delete's poll GET sees it and throws). */
  cinderSnapshots: MockCinderSnapshot[];
  /** Nova servers (`GET /nova/servers/detail`) — the best-effort source-instance
   *  name-join arm for the Instance-Snapshots list. Absent → each source
   *  instance degrades to its muted raw-uuid fallback. */
  servers: Array<{ id: string; name: string }>;
  /** Backing snapshot ids whose DELETE "succeeds" but the poll GET keeps
   *  reporting `available` (busy/SnapshotIsBusy) — the compound delete must
   *  ABORT before the image DELETE ever fires. */
  abortRevert: Set<string>;
  abortRevertPolled: Set<string>;
  /** Backing snapshot ids whose poll GET reports `error_deleting` — same
   *  abort-before-image contract as `abortRevert`. */
  abortError: Set<string>;
  /** Per-image import-task lists (source-URI recovery) — keyed by image id.
   *  Absent id → GET /tasks returns an empty list (no source_url recovered). */
  imageTasks: Record<string, MockImageTask[]>;
  delayMs: number;
  admin: boolean;
  /** When set, the importing row flips → active+size on/after this list-GET count. */
  settleImportingAt: number | null;
  fail: {
    list: boolean;
    listAuth: boolean;
    /** image ids whose GET /{id} returns 503 (drives the detail page-error). */
    getOne: Set<string>;
    /** image ids whose GET /{id} returns 401 (drives detail auth → /login). */
    getOneAuth: Set<string>;
    /** image ids whose DELETE returns 409 in use (verbatim message). */
    deleteInUse: Set<string>;
    /** image ids whose DELETE returns 403 protected (verbatim message). */
    deleteProtected: Set<string>;
    /** When set, POST /v2/images (create record) fails with this status+message;
     *  the record is NOT created so the launcher throws before the redirect and
     *  the user stays on the form with the verbatim Glance fault. */
    create: { status: number; message: string } | null;
  };
  /** The `import-methods.value` array GET /v2/info/import reports (source gating). */
  importMethodsValue: string[];
  /** GET /v2/info/import → 500. */
  importInfoFail: boolean;
  /** Freshly-created image lifecycle: id + how/when its import settles. */
  created: {
    id: string;
    settleTo: GlanceStatus;
    killedReason: string;
    /** True once the data step (import/stage/file) has been triggered. */
    triggered: boolean;
    /** When true, the next GET of the created image flips it to its terminal.
     *  "manual" gating starts this false; the test opens it to settle. */
    settleGate: boolean;
  };
  msg: {
    deleteInUse: (img: MockImage) => string;
    deleteProtected: (img: MockImage) => string;
  };
  calls: {
    list: number;
    getOne: string[];
    patch: Array<{ id: string; ops: unknown; contentType: string }>;
    deactivate: string[];
    reactivate: string[];
    deleteAttempt: string[];
    deleteOk: string[];
    /** GET /v2/images/{id}/tasks reads (killed source-URI recovery). */
    getTasks: string[];
    /** GET /v2/info/import reads. */
    importInfo: number;
    /** POST /v2/images create bodies (flat). */
    create: Array<{ body: Record<string, unknown> }>;
    /** POST /v2/images/{id}/import bodies — `{ method: { name, uri? } }`. */
    import: Array<{ id: string; method: { name?: string; uri?: string } }>;
    /** PUT /v2/images/{id}/stage — captured content-type + raw-body size/text. */
    stage: Array<{ id: string; contentType: string; byteLength: number; bodyText: string }>;
    /** PUT /v2/images/{id}/file (legacy) — captured content-type + raw-body size/text. */
    fileUpload: Array<{ id: string; contentType: string; byteLength: number; bodyText: string }>;
    /** Cinder GET /snapshots/detail reads (instance-snapshots backing JOIN). */
    snapshotList: number;
    /** Cinder DELETE /snapshots/{id} ids (compound delete, backing step). */
    snapshotDelete: string[];
    /** Every snapshot/image DELETE in RECEIPT order — `snapshot:<id>` /
     *  `image:<id>` — so a test can assert the compound delete's backing-first
     *  ordering, and that an aborted delete never reaches the image entry. */
    deleteOrder: string[];
  };
}

/** The default created-image id the create POST assigns when none is configured. */
export const NEW_IMAGE_ID = "9c0ffee0-1111-4222-8333-444455556666";

export interface ImageMockInit {
  images?: MockImage[];
  /** Backing Cinder volume snapshots seeded for the instance-snapshots join. */
  cinderSnapshots?: MockCinderSnapshot[];
  /** Nova servers for the source-instance name-join (`GET /nova/servers/detail`). */
  servers?: Array<{ id: string; name: string }>;
  /** Backing snapshot ids that ABORT the compound delete (busy/revert case). */
  abortRevert?: string[];
  /** Backing snapshot ids that ABORT the compound delete (error_deleting case). */
  abortError?: string[];
  /** Per-image import-task lists keyed by image id (killed source-URI recovery). */
  imageTasks?: Record<string, MockImageTask[]>;
  delayMs?: number;
  admin?: boolean;
  settleImportingAt?: number | null;
  fail?: Partial<ImageMockCtx["fail"]>;
  /**
   * The `import-methods.value` array `GET /v2/info/import` returns — drives the
   * source-tab gating. Default both (`["web-download","glance-direct"]`). Pass
   * `["web-download"]` (URL-only), `["glance-direct"]` (upload-only direct), or
   * `[]` (none → legacy `PUT /file`).
   */
  importMethods?: string[];
  /** GET /v2/info/import → 500 (drives the optimistic "both" fallback). */
  importInfoFail?: boolean;
  /** The id the create POST assigns the new image (so the redirect URL is known). */
  createdId?: string;
  /** How the freshly-created image settles after its import/upload is triggered. */
  createSettle?: {
    /** Terminal status the created image reaches (default "active"; "killed" tests the fault path). */
    settleTo?: GlanceStatus;
    /**
     * Settle gating. "auto" (default) settles the moment the data step is
     * triggered (the next GET returns the terminal). "manual" keeps the image in
     * its transient (importing/saving) state INDEFINITELY until the test opens
     * `ctx.created.settleGate = true` — deterministic for asserting the transient
     * chip on the redirect-target detail before it settles (no wall-clock race).
     */
    settle?: "auto" | "manual";
    /** Failure reason stamped on `os_glance_failed_import` when settleTo === "killed". */
    killedReason?: string;
  };
}

export async function installImagesMock(
  page: Page,
  init: ImageMockInit = {},
): Promise<ImageMockCtx> {
  const ctx: ImageMockCtx = {
    images: init.images ?? makeImages(),
    cinderSnapshots: init.cinderSnapshots ?? [],
    servers: init.servers ?? [],
    abortRevert: new Set(init.abortRevert ?? []),
    abortRevertPolled: new Set<string>(),
    abortError: new Set(init.abortError ?? []),
    imageTasks: init.imageTasks ?? {},
    delayMs: init.delayMs ?? 0,
    admin: init.admin ?? false,
    settleImportingAt: init.settleImportingAt ?? null,
    fail: {
      list: init.fail?.list ?? false,
      listAuth: init.fail?.listAuth ?? false,
      getOne: init.fail?.getOne ?? new Set<string>(),
      getOneAuth: init.fail?.getOneAuth ?? new Set<string>(),
      deleteInUse: init.fail?.deleteInUse ?? new Set<string>(),
      deleteProtected: init.fail?.deleteProtected ?? new Set<string>(),
      create: init.fail?.create ?? null,
    },
    importMethodsValue: init.importMethods ?? ["web-download", "glance-direct", "copy-image"],
    importInfoFail: init.importInfoFail ?? false,
    created: {
      id: init.createdId ?? NEW_IMAGE_ID,
      settleTo: init.createSettle?.settleTo ?? "active",
      killedReason:
        init.createSettle?.killedReason ?? "web-download failed: 404 fetching source URI.",
      triggered: false,
      // "manual" → stay transient until the test opens the gate; else auto-settle.
      settleGate: (init.createSettle?.settle ?? "auto") === "auto",
    },
    msg: {
      deleteInUse: (img) =>
        `Image ${img.id} could not be deleted because it is in use by one or more instances (ImageInUse).`,
      deleteProtected: (img) =>
        `Image ${img.name} is protected and cannot be deleted. Unprotect it first.`,
    },
    calls: {
      list: 0,
      getOne: [],
      patch: [],
      deactivate: [],
      reactivate: [],
      deleteAttempt: [],
      deleteOk: [],
      getTasks: [],
      importInfo: 0,
      create: [],
      import: [],
      stage: [],
      fileUpload: [],
      snapshotList: 0,
      snapshotDelete: [],
      deleteOrder: [],
    },
  };

  await seedImageEnv(page, ctx.admin);

  // Catch-alls (lowest precedence): unmocked calls 404 instead of hanging.
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 404));
  await page.route("**/api/image-data/**", (route) => json(route, {}, 404));
  await installShellStubs(page);

  const dispatch = async (route: Route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;
    const idOf = (re: RegExp): string => decodeURIComponent(re.exec(path)?.[1] ?? "");

    /* --------------------------- CINDER (instance-snapshots) ---------------- */
    // Backing volume-snapshot JOIN + the compound delete's Cinder half. Only
    // reachable when the instance-snapshots screen is under test (mock-images
    // is shared with plain Images, which never calls Cinder).
    if (path.includes("/cinder/")) {
      // GET /snapshots/detail — the backing-id JOIN read.
      if (method === "GET" && /\/snapshots\/detail$/.test(path)) {
        ctx.calls.snapshotList += 1;
        if (ctx.delayMs) await sleep(ctx.delayMs);
        return json(route, { snapshots: ctx.cinderSnapshots });
      }
      // DELETE /snapshots/{id} — compound delete, backing step. Succeeds
      // (202) whether or not the id is a configured abort — the ABORT is
      // signalled on the FOLLOWING poll GET (as in Cinder: the delete
      // accepts, then the async revert/failure surfaces on a later read).
      const snapDelMatch = path.match(/\/snapshots\/([^/]+)$/);
      if (snapDelMatch && method === "DELETE") {
        const id = decodeURIComponent(snapDelMatch[1]);
        ctx.calls.snapshotDelete.push(id);
        ctx.calls.deleteOrder.push(`snapshot:${id}`);
        if (!ctx.abortRevert.has(id) && !ctx.abortError.has(id)) {
          ctx.cinderSnapshots = ctx.cinderSnapshots.filter((s) => s.id !== id);
        }
        return route.fulfill({ status: 202, body: "" });
      }
      // GET /snapshots/{id} — the compound delete's poll. A removed id 404s
      // (happy path, first poll — no wall-clock wait); an abort id keeps
      // reporting its abort status so the poll throws on its first read.
      const snapGetMatch = path.match(/\/snapshots\/([^/]+)$/);
      if (snapGetMatch && method === "GET") {
        const id = decodeURIComponent(snapGetMatch[1]);
        if (ctx.abortRevert.has(id)) {
          // Busy sequence: DELETE accepts (202) → status flips to `deleting`
          // (RBD flatten) → reverts to `available` (SnapshotIsBusy; upstream
          // source; not observed). The poll only treats `available` as a revert
          // AFTER it has observed `deleting`, so the first read must be
          // `deleting`, then `available` triggers the abort.
          if (!ctx.abortRevertPolled.has(id)) {
            ctx.abortRevertPolled.add(id);
            return json(route, { snapshot: { id, status: "deleting" } });
          }
          return json(route, { snapshot: { id, status: "available" } });
        }
        if (ctx.abortError.has(id)) {
          return json(route, { snapshot: { id, status: "error_deleting" } });
        }
        const snap = ctx.cinderSnapshots.find((s) => s.id === id);
        if (!snap) return json(route, { message: "not found" }, 404);
        return json(route, { snapshot: snap });
      }
      // GET /messages — deliberately unstubbed (falls through to 404 below):
      // the compound delete's `busyReason` best-effort read fails closed to
      // the library's own default reason text.
      return json(route, {}, 404);
    }

    /* --------------------------- NOVA (name-join) -------------------------- */
    // GET /nova/servers/detail — the source-instance name-join directory.
    if (path.includes("/nova/")) {
      if (method === "GET" && /\/servers\/detail$/.test(path)) {
        return json(route, { servers: ctx.servers });
      }
      return json(route, {}, 404);
    }

    if (!path.includes("/glance/")) return json(route, {}, 404);

    /* --------------------------- IMPORT INFO ------------------------------- */
    // GET /v2/info/import → { "import-methods": { value: [...] } }. Drives the
    // create screen's source-tab gating (web-download / glance-direct / none).
    if (method === "GET" && /\/info\/import$/.test(path)) {
      ctx.calls.importInfo += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.importInfoFail) return json(route, { message: "boom" }, 500);
      return json(route, {
        "import-methods": {
          description: "Import methods available.",
          type: "array",
          value: ctx.importMethodsValue,
        },
      });
    }

    /* ----------------------------- CREATE ---------------------------------- */
    // POST /v2/images — create the RECORD (flat body, status queued). On a
    // configured create failure the record is NOT made (launcher throws before
    // the redirect; the form stays). Otherwise the new image is seeded queued so
    // the redirect-target detail read resolves, then the data step flips it.
    if (method === "POST" && /\/images$/.test(path)) {
      const body = (bodyOf(route) as Record<string, unknown> | null) ?? {};
      ctx.calls.create.push({ body });
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.create) {
        return json(route, { message: ctx.fail.create.message }, ctx.fail.create.status);
      }
      const created: MockImage = {
        id: ctx.created.id,
        name: String(body.name ?? "new-image"),
        status: "queued",
        visibility: (body.visibility as MockImage["visibility"]) ?? "private",
        disk_format: String(body.disk_format ?? "qcow2"),
        container_format: String(body.container_format ?? "bare"),
        size: null,
        min_disk: Number(body.min_disk ?? 0),
        min_ram: Number(body.min_ram ?? 0),
        owner: PROJ,
        protected: !!body.protected,
        tags: (body.tags as string[]) ?? [],
        created_at: BASE,
        updated_at: BASE,
        // custom props (os_distro/os_version/hw_*) ride on the flat body.
        ...Object.fromEntries(
          Object.entries(body).filter(
            ([k]) =>
              ![
                "name",
                "disk_format",
                "container_format",
                "visibility",
                "min_disk",
                "min_ram",
                "protected",
                "tags",
              ].includes(k),
          ),
        ),
      };
      ctx.images = [created, ...ctx.images];
      return json(route, created, 201);
    }

    /* ----------------------------- IMPORT ---------------------------------- */
    // POST /v2/images/{id}/import { method: { name, uri? } } → 202. Records the
    // body, flips the record to a transient state (web-download → importing;
    // glance-direct → saving), and stamps `importedAt` so the GET-one settle
    // timer starts. Returns 202 Accepted (async server-side fetch/commit).
    if (method === "POST" && /\/images\/([^/]+)\/import$/.test(path)) {
      const id = idOf(/\/images\/([^/]+)\/import$/);
      const raw = (bodyOf(route) as { method?: { name?: string; uri?: string } } | null) ?? {};
      const m = raw.method ?? {};
      ctx.calls.import.push({ id, method: m });
      if (ctx.delayMs) await sleep(ctx.delayMs);
      const transient: GlanceStatus = m.name === "web-download" ? "importing" : "saving";
      ctx.images = ctx.images.map((i) => (i.id === id ? { ...i, status: transient } : i));
      if (id === ctx.created.id) ctx.created.triggered = true;
      return route.fulfill({ status: 202, body: "" });
    }

    /* --------------------------- STAGE / FILE ------------------------------ */
    // PUT /v2/images/{id}/stage (glance-direct) — raw octet-stream body → 204.
    if (method === "PUT" && /\/images\/([^/]+)\/stage$/.test(path)) {
      const id = idOf(/\/images\/([^/]+)\/stage$/);
      const buf = route.request().postDataBuffer();
      ctx.calls.stage.push({
        id,
        contentType: req.headers()["content-type"] ?? "",
        byteLength: buf ? buf.length : 0,
        bodyText: buf ? buf.toString("utf8") : "",
      });
      if (ctx.delayMs) await sleep(ctx.delayMs);
      ctx.images = ctx.images.map((i) => (i.id === id ? { ...i, status: "saving" } : i));
      return route.fulfill({ status: 204, body: "" });
    }
    // PUT /v2/images/{id}/file (legacy direct upload) — raw octet-stream → 204.
    if (method === "PUT" && /\/images\/([^/]+)\/file$/.test(path)) {
      const id = idOf(/\/images\/([^/]+)\/file$/);
      const buf = route.request().postDataBuffer();
      ctx.calls.fileUpload.push({
        id,
        contentType: req.headers()["content-type"] ?? "",
        byteLength: buf ? buf.length : 0,
        bodyText: buf ? buf.toString("utf8") : "",
      });
      if (ctx.delayMs) await sleep(ctx.delayMs);
      ctx.images = ctx.images.map((i) => (i.id === id ? { ...i, status: "saving" } : i));
      // Legacy upload has no import POST — the data step ends here, so mark the
      // record as triggered now (web/glance-direct mark it on the import POST).
      if (id === ctx.created.id) ctx.created.triggered = true;
      return route.fulfill({ status: 204, body: "" });
    }

    /* ------------------------------- TASKS --------------------------------- */
    // GET /images/{id}/tasks → { tasks } — the killed-state source-URI recovery
    // read (best-effort, killed-only). An unseeded id returns an empty list so
    // the deep-link omits source_url (the realistic killed default).
    if (method === "GET" && /\/images\/([^/]+)\/tasks$/.test(path)) {
      const id = idOf(/\/images\/([^/]+)\/tasks$/);
      ctx.calls.getTasks.push(id);
      if (ctx.delayMs) await sleep(ctx.delayMs);
      return json(route, { tasks: ctx.imageTasks[id] ?? [] });
    }

    /* ------------------------------ ACTIONS -------------------------------- */
    // POST /images/{id}/actions/{deactivate|reactivate}
    if (method === "POST" && /\/images\/([^/]+)\/actions\/(deactivate|reactivate)$/.test(path)) {
      const m = /\/images\/([^/]+)\/actions\/(deactivate|reactivate)$/.exec(path)!;
      const id = decodeURIComponent(m[1]);
      const action = m[2];
      if (ctx.delayMs) await sleep(ctx.delayMs);
      ctx.images = ctx.images.map((i) =>
        i.id === id ? { ...i, status: action === "deactivate" ? "deactivated" : "active" } : i,
      );
      if (action === "deactivate") ctx.calls.deactivate.push(id);
      else ctx.calls.reactivate.push(id);
      return route.fulfill({ status: 204, body: "" });
    }

    /* ------------------------------- PATCH --------------------------------- */
    // PATCH /images/{id} — JSON-Patch (protect, edit metadata, add/replace/remove
    // property). Returns the flat image. Captures the EXACT Content-Type header so
    // the suite can assert Glance's required json-patch media type, and applies
    // every op so the post-invalidate refetch reflects the change.
    if (method === "PATCH" && /\/images\/([^/]+)$/.test(path)) {
      const id = idOf(/\/images\/([^/]+)$/);
      const ops = bodyOf(route);
      const contentType = req.headers()["content-type"] ?? "";
      ctx.calls.patch.push({ id, ops, contentType });
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (Array.isArray(ops)) {
        ctx.images = ctx.images.map((i) => {
          if (i.id !== id) return i;
          const next: Record<string, unknown> = { ...i };
          for (const op of ops as Array<{ op: string; path: string; value: unknown }>) {
            const p = op.path;
            if (p === "/protected") next.protected = !!op.value;
            else if (p === "/name") next.name = String(op.value);
            else if (p === "/visibility") next.visibility = op.value;
            else if (p === "/min_disk") next.min_disk = Number(op.value);
            else if (p === "/min_ram") next.min_ram = Number(op.value);
            else if (p === "/tags") next.tags = op.value;
            else {
              // Arbitrary custom-property path "/<key>" (RFC-6901 unescaped).
              const key = p.replace(/^\//, "").replace(/~1/g, "/").replace(/~0/g, "~");
              if (op.op === "remove") delete next[key];
              else next[key] = op.value; // add | replace
            }
          }
          return next as MockImage;
        });
      }
      const updated = ctx.images.find((i) => i.id === id);
      if (!updated) return json(route, { message: "Image not found." }, 404);
      return json(route, updated); // Glance returns the flat image object
    }

    /* ------------------------------- DELETE -------------------------------- */
    // DELETE /images/{id} → 204 | 403 protected | 409 in use (verbatim message).
    if (method === "DELETE" && /\/images\/([^/]+)$/.test(path)) {
      const id = idOf(/\/images\/([^/]+)$/);
      ctx.calls.deleteAttempt.push(id);
      ctx.calls.deleteOrder.push(`image:${id}`);
      const img = ctx.images.find((i) => i.id === id);
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.deleteProtected.has(id) && img) {
        return json(route, { message: ctx.msg.deleteProtected(img) }, 403);
      }
      if (ctx.fail.deleteInUse.has(id) && img) {
        return json(route, { message: ctx.msg.deleteInUse(img) }, 409);
      }
      ctx.images = ctx.images.filter((i) => i.id !== id);
      ctx.calls.deleteOk.push(id);
      return route.fulfill({ status: 204, body: "" });
    }

    /* ------------------------------- GET one ------------------------------- */
    if (method === "GET" && /\/images\/([^/]+)$/.test(path)) {
      const id = idOf(/\/images\/([^/]+)$/);
      ctx.calls.getOne.push(id);
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.getOneAuth.has(id)) return json(route, { message: "unauthorized" }, 401);
      if (ctx.fail.getOne.has(id)) return json(route, { message: "boom" }, 503);
      // Created-image settle: once the data step has been triggered AND the
      // settle gate is open, flip the transient record to its terminal
      // (active+size, or killed+reason). Drives the redirect→detail poll. With
      // "manual" gating the record stays transient until the test opens the gate.
      if (id === ctx.created.id && ctx.created.triggered && ctx.created.settleGate) {
        ctx.images = ctx.images.map((i) => {
          if (i.id !== id) return i;
          if (ctx.created.settleTo === "killed") {
            return {
              ...i,
              status: "killed",
              size: null,
              os_glance_failed_import: ctx.created.killedReason,
            };
          }
          return { ...i, status: ctx.created.settleTo, size: 3221225472, updated_at: BASE };
        });
      }
      const img = ctx.images.find((i) => i.id === id);
      if (!img) return json(route, { message: "Image not found." }, 404);
      return json(route, img);
    }

    /* ------------------------------- GET list ------------------------------ */
    if (method === "GET" && /\/images$/.test(path)) {
      ctx.calls.list += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.listAuth) return json(route, { message: "unauthorized" }, 401);
      if (ctx.fail.list) return json(route, { message: "boom" }, 503);
      // Transient settle: on/after the Nth list GET, flip importing → active.
      if (ctx.settleImportingAt != null && ctx.calls.list >= ctx.settleImportingAt) {
        ctx.images = ctx.images.map((i) =>
          i.status === "importing"
            ? { ...i, status: "active", size: 3221225472, updated_at: BASE }
            : i,
        );
      }
      // Single page (< limit) — listAllImages stops without a `next` link.
      return json(route, { images: ctx.images });
    }

    return json(route, {}, 404);
  };

  // Registered LAST (highest precedence). TWO mounts, one dispatcher: every
  // Glance call rides the `/api/openstack/**` rewrite EXCEPT the two data
  // writes, which the app sends to the streaming `/api/image-data/**` route
  // handler instead (src/app/api/image-data/upload-proxy.ts — the rewrite
  // truncates any body past 10 MiB). The path below the mount is identical, so
  // the same dispatcher answers both.
  await page.route("**/api/openstack/**", dispatch);
  await page.route("**/api/image-data/**", dispatch);

  return ctx;
}

