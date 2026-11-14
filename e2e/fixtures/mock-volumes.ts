/**
 * Playwright route interception for the Volumes (Cinder) section — list, detail,
 * create, and the shared action set. Mirrors `mock-vms.ts`, but the Volumes
 * screens read/write DIRECT against the OpenStack services through the proxy
 * (`/api/openstack/<region>/{cinder|nova|glance}/...` + X-Auth-Token), NOT
 * skyline `/extension/*`. So this fixture intercepts the OpenStack proxy and
 * leaves the skyline sidebar-count endpoints as quiet stubs.
 *
 * Services mocked:
 *   CINDER (volume 3.59)
 *     GET    /cinder/v3/volumes/detail[?status=available]     list page + Attach-
 *                                                              volume dialog picker
 *                                                              (unfiltered call also
 *                                                              backs the clone-source
 *                                                              picker, client-filtered
 *                                                              to available|in-use)
 *     GET    /cinder/v3/volumes/{id}                          detail + create poll
 *     GET    /cinder/v3/volumes/{id}/encryption               encryption section
 *     POST   /cinder/v3/volumes                               create
 *     PUT    /cinder/v3/volumes/{id}                          edit
 *     PUT    /cinder/v3/volumes/{id}/metadata                 edit metadata (replace)
 *     DELETE /cinder/v3/volumes/{id}[?cascade=true]           delete
 *     POST   /cinder/v3/volumes/{id}/action                   extend/retype/bootable/…
 *     GET    /cinder/v3/snapshots/detail[?volume_id=]         snapshots + picker
 *     POST   /cinder/v3/snapshots                             create snapshot
 *     GET    /cinder/v3/backups/detail[?volume_id=]           backups
 *     POST   /cinder/v3/backups                               create backup
 *     GET    /cinder/v3/types                                 volume types
 *     POST   /cinder/v3/volume-transfers                      create transfer (secret)
 *     GET    /cinder/v3/volume-transfers/detail               Pending-transfer read
 *     DELETE /cinder/v3/volume-transfers/{id}                 Cancel transfer
 *   NOVA (2.x)
 *     GET    /nova/v2.1/servers                               attachment NAME JOIN + attach picker
 *     POST   /nova/v2.1/servers/{id}/os-volume_attachments    attach (cross-service)
 *     DELETE /nova/v2.1/servers/{id}/os-volume_attachments/{volId}  detach
 *     GET    /nova/v2.1/os-availability-zone                  AZ picker
 *   GLANCE (v2)
 *     GET    /glance/v2/images                                from-image picker
 *
 * The handler records every write so specs can assert the exact fan-out and the
 * cross-service routing (attach/detach hit Nova, not Cinder). A per-id status
 * QUEUE drives transitions (creating→downloading→available, …) so the create
 * provisioning flow and action settles can be exercised deterministically.
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";

/* --------------------------------- types ---------------------------------- */

export interface MockAttachment {
  server_id: string;
  device: string;
  attachment_id?: string;
  attached_at?: string | null;
  host_name?: string | null;
}

export interface MockVolume {
  id: string;
  name: string;
  status: string;
  size: number;
  volume_type: string;
  bootable: string; // "true" / "false" (Cinder wire shape)
  encrypted: boolean;
  attachments: MockAttachment[];
  availability_zone: string;
  created_at: string;
  updated_at: string;
  snapshot_id: string | null;
  source_volid: string | null;
  description: string | null;
  metadata: Record<string, string>;
  volume_image_metadata?: Record<string, string> | null;
}

export interface MockSnapshot {
  id: string;
  name: string;
  status: string;
  size: number;
  volume_id: string;
  description: string | null;
  created_at: string;
  updated_at: string;
  metadata: Record<string, string>;
}

export interface MockBackup {
  id: string;
  name: string | null;
  status: string;
  size: number;
  volume_id: string;
  description: string | null;
  is_incremental: boolean;
  created_at: string;
  updated_at: string | null;
}

export interface MockServer {
  id: string;
  name: string;
  status: string;
}

/** A pending volume transfer — `GET /volume-transfers/detail`
 *  wire shape (mv 3.55+ `volume-transfers`, not the legacy `os-volume-transfer`). */
export interface MockTransfer {
  id: string;
  name: string | null;
  volume_id: string;
  created_at: string;
}

const NOW = Date.now();
function daysAgo(n: number): string {
  return new Date(NOW - n * 86_400_000).toISOString();
}

/* ----------------------------- Nova instances ----------------------------- */

/** The instances the "Attached to" join resolves against (+ the attach picker). */
export const SERVERS: MockServer[] = [
  { id: "s-web-0001", name: "web-prod-01", status: "ACTIVE" },
  { id: "s-db-0002", name: "db-primary", status: "ACTIVE" },
  { id: "s-cache-a", name: "cache-a", status: "ACTIVE" },
  { id: "s-staging", name: "staging-app", status: "ACTIVE" },
];

/** A server_id that is deliberately ABSENT from SERVERS → the join misses and
 *  the cell must show the raw id, never blank / never a fabricated name. */
export const ORPHAN_SERVER_ID = "s-deleted-since-9999";

/* ------------------------------ volume fixtures --------------------------- */

/**
 * Ten volumes spanning the full presentation + eligibility matrix:
 *  boot-web-prod-01  in-use, attached (hit), bootable, encrypted → delete blocked
 *  data-prod-01      in-use, attached (hit)                       → detach eligible
 *  shared-scratch    in-use, single attachment (hit)             → name+link + device
 *  orphan-attached   in-use, attached to a DELETED instance      → raw id (miss)
 *  backup-scratch    available, has snapshots                    → clone/delete ok
 *  golden-img-2406   available, bootable, has snapshots          → revert eligible
 *  logs-archive      available                                   → plain available
 *  restore-tmp       creating (spinner → transition poll)        → all blocked
 *  legacy-data       error                                       → delete eligible
 *  old-snapshot-vol  error_deleting                              → delete eligible
 */
export function makeVolumes(): MockVolume[] {
  return [
    {
      id: "v-boot-web-0001", name: "boot-web-prod-01", status: "in-use", size: 80,
      volume_type: "Encrypted-LUKS · SSD", bootable: "true", encrypted: true,
      attachments: [{ server_id: "s-web-0001", device: "/dev/vda", attachment_id: "att-1", attached_at: daysAgo(9), host_name: "cinder-rbd@ceph#eu1-a" }],
      availability_zone: "eu1-a", created_at: daysAgo(9), updated_at: daysAgo(1),
      snapshot_id: null, source_volid: null, description: "Root disk for web-prod-01",
      metadata: { role: "boot" },
      volume_image_metadata: { image_name: "Ubuntu 24.04 LTS", image_id: "img-ubuntu-2404", os_type: "linux", min_disk: "25", min_ram: "1024", disk_format: "qcow2", container_format: "bare", architecture: "x86_64" },
    },
    {
      id: "v-data-prod-0002", name: "data-prod-01", status: "in-use", size: 100,
      volume_type: "SSD · high-IOPS", bootable: "false", encrypted: false,
      attachments: [{ server_id: "s-web-0001", device: "/dev/vdb", attachment_id: "att-2", attached_at: daysAgo(8), host_name: "cinder-rbd@ceph#eu1-a" }],
      availability_zone: "eu1-a", created_at: daysAgo(8), updated_at: daysAgo(2),
      snapshot_id: null, source_volid: null, description: null, metadata: {},
    },
    {
      id: "v-shared-0003", name: "shared-scratch", status: "in-use", size: 200,
      volume_type: "NVMe · high-IOPS", bootable: "false", encrypted: false,
      attachments: [
        { server_id: "s-cache-a", device: "/dev/vdb", attachment_id: "att-3a", attached_at: daysAgo(5), host_name: "cinder-rbd@ceph#eu1-a" },
      ],
      availability_zone: "eu1-a", created_at: daysAgo(5), updated_at: daysAgo(1),
      snapshot_id: null, source_volid: null, description: null, metadata: {},
    },
    {
      id: "v-orphan-0004", name: "orphan-attached", status: "in-use", size: 60,
      volume_type: "SSD · general", bootable: "false", encrypted: false,
      attachments: [{ server_id: ORPHAN_SERVER_ID, device: "/dev/vdc", attachment_id: "att-4", attached_at: daysAgo(30), host_name: "cinder-rbd@ceph#eu1-b" }],
      availability_zone: "eu1-b", created_at: daysAgo(30), updated_at: daysAgo(3),
      snapshot_id: null, source_volid: null, description: null, metadata: {},
    },
    {
      id: "v-backup-scratch-0005", name: "backup-scratch", status: "available", size: 250,
      volume_type: "HDD · capacity", bootable: "false", encrypted: false,
      attachments: [], availability_zone: "eu1-b", created_at: daysAgo(20), updated_at: daysAgo(2),
      snapshot_id: null, source_volid: null, description: "Scratch space for nightly backups", metadata: {},
    },
    {
      id: "v-golden-0006", name: "golden-img-2406", status: "available", size: 120,
      volume_type: "SSD · general", bootable: "true", encrypted: false,
      attachments: [], availability_zone: "eu1-a", created_at: daysAgo(6), updated_at: daysAgo(1),
      snapshot_id: null, source_volid: null, description: "Golden base image",
      metadata: {}, volume_image_metadata: { image_name: "Rocky Linux 9.4", image_id: "img-rocky-94", os_type: "linux", min_disk: "20", disk_format: "qcow2", container_format: "bare", architecture: "x86_64" },
    },
    {
      id: "v-logs-0007", name: "logs-archive", status: "available", size: 1000,
      volume_type: "HDD · capacity", bootable: "false", encrypted: false,
      attachments: [], availability_zone: "eu1-c", created_at: daysAgo(43), updated_at: daysAgo(10),
      snapshot_id: null, source_volid: null, description: null, metadata: {},
    },
    {
      id: "v-restore-tmp-0008", name: "restore-tmp", status: "creating", size: 100,
      volume_type: "SSD · general", bootable: "false", encrypted: false,
      attachments: [], availability_zone: "eu1-b", created_at: daysAgo(0), updated_at: daysAgo(0),
      snapshot_id: null, source_volid: null, description: null, metadata: {},
    },
    {
      id: "v-legacy-0009", name: "legacy-data", status: "error", size: 40,
      volume_type: "HDD · capacity", bootable: "false", encrypted: false,
      attachments: [], availability_zone: "eu1-c", created_at: daysAgo(160), updated_at: daysAgo(120),
      snapshot_id: null, source_volid: null, description: null, metadata: {},
    },
    {
      id: "v-old-snap-0010", name: "old-snapshot-vol", status: "error_deleting", size: 60,
      volume_type: "SSD · general", bootable: "false", encrypted: false,
      attachments: [], availability_zone: "eu1-a", created_at: daysAgo(80), updated_at: daysAgo(40),
      snapshot_id: null, source_volid: null, description: null, metadata: {},
    },
    // A volume with a pending transfer. Cancel transfer is the
    // SOLE enabled action while `awaiting-transfer`; paired with
    // `PENDING_TRANSFER` below (its own record in `makeVolumeTransfers()`).
    {
      id: "v-pending-xfer-0011", name: "pending-transfer-vol", status: "awaiting-transfer", size: 150,
      volume_type: "SSD · general", bootable: "false", encrypted: false,
      attachments: [], availability_zone: "eu1-a", created_at: daysAgo(2), updated_at: daysAgo(0),
      snapshot_id: null, source_volid: null, description: null, metadata: {},
    },
  ];
}

/** Volume id lookup by name so specs never hardcode UUIDs. */
export const VOL_IDS: Record<string, string> = Object.fromEntries(
  makeVolumes().map((v) => [v.name, v.id]),
);

/* ------------------------------ volume transfers --------------------------- */

/** The pending transfer paired with `pending-transfer-vol`. */
export const PENDING_TRANSFER_ID = "xfer-a1b2c3d4";

export function makeVolumeTransfers(): MockTransfer[] {
  return [
    {
      id: PENDING_TRANSFER_ID,
      name: "handoff-to-ops",
      volume_id: VOL_IDS["pending-transfer-vol"],
      created_at: daysAgo(1),
    },
  ];
}

/* ------------------------------- snapshots -------------------------------- */

export function makeSnapshots(): MockSnapshot[] {
  return [
    { id: "snap-data", name: "data-snap", status: "available", size: 50, volume_id: "v-backup-scratch-0005", description: null, created_at: daysAgo(3), updated_at: daysAgo(3), metadata: {} },
    { id: "snap-golden-1", name: "golden-weekly", status: "available", size: 120, volume_id: "v-golden-0006", description: null, created_at: daysAgo(7), updated_at: daysAgo(7), metadata: {} },
    { id: "snap-golden-2", name: "golden-monthly", status: "available", size: 120, volume_id: "v-golden-0006", description: null, created_at: daysAgo(30), updated_at: daysAgo(30), metadata: {} },
    { id: "snap-db-big", name: "db-snap-big", status: "available", size: 200, volume_id: "v-backup-scratch-0005", description: null, created_at: daysAgo(1), updated_at: daysAgo(1), metadata: {} },
  ];
}

/* -------------------------------- backups --------------------------------- */

export function makeBackups(): MockBackup[] {
  return [
    { id: "bk-1", name: "golden-backup-full", status: "available", size: 120, volume_id: "v-golden-0006", description: null, is_incremental: false, created_at: daysAgo(4), updated_at: daysAgo(4) },
    { id: "bk-2", name: "golden-backup-inc", status: "available", size: 5, volume_id: "v-golden-0006", description: null, is_incremental: true, created_at: daysAgo(1), updated_at: daysAgo(1) },
  ];
}

/* ------------------------------ volume types ------------------------------ */

// The operator `is_default` is the high-performance NVMe tier, but a type named
// exactly "General" exists — the create form must preselect General over both
// is_default and the first entry. Ids are kept distinct from the display names
// so a name is never sent where an id belongs.
export const VOLUME_TYPES = [
  { id: "vt-ssd-gen", name: "SSD · general", description: "General SSD", is_public: true, extra_specs: { "volume_backend_name": "ssd" } },
  { id: "vt-ssd-hi", name: "SSD · high-IOPS", description: "High IOPS SSD", is_public: true, extra_specs: { "volume_backend_name": "ssd" } },
  { id: "vt-nvme-hi", name: "NVMe · high-IOPS", description: "NVMe", is_public: true, is_default: true, extra_specs: { "volume_backend_name": "nvme" } },
  { id: "vt-general", name: "General", description: "General purpose", is_public: true, extra_specs: { "volume_backend_name": "ssd" } },
  { id: "vt-hdd", name: "HDD · capacity", description: "Capacity HDD", is_public: true, extra_specs: { "volume_backend_name": "hdd" } },
  { id: "vt-luks", name: "Encrypted-LUKS · SSD", description: "Encrypted", is_public: true, extra_specs: { "encryption:provider": "luks", "encryption:cipher": "aes-xts-plain64" } },
];

/* ------------------------------ glance images ----------------------------- */

export const IMAGES = [
  { id: "img-ubuntu-2404", name: "Ubuntu 24.04 LTS", status: "active", visibility: "public", disk_format: "qcow2", container_format: "bare", size: 600000000, min_disk: 10, min_ram: 1024, owner: "proj", created_at: daysAgo(40), updated_at: daysAgo(40), protected: false },
  { id: "img-rocky-94", name: "Rocky Linux 9.4", status: "active", visibility: "public", disk_format: "qcow2", container_format: "bare", size: 700000000, min_disk: 20, min_ram: 2048, owner: "proj", created_at: daysAgo(60), updated_at: daysAgo(60), protected: false },
  { id: "img-iso", name: "Some Installer ISO", status: "active", visibility: "private", disk_format: "iso", container_format: "bare", size: 900000000, min_disk: 0, min_ram: 0, owner: "proj", created_at: daysAgo(5), updated_at: daysAgo(5), protected: false },
];

/* ----------------------------- availability zones ------------------------- */

export const AVAILABILITY_ZONES = {
  availabilityZoneInfo: [
    { zoneName: "eu1-a", zoneState: { available: true }, hosts: null },
    { zoneName: "eu1-b", zoneState: { available: true }, hosts: null },
    { zoneName: "eu1-c", zoneState: { available: true }, hosts: null },
    { zoneName: "internal", zoneState: { available: true }, hosts: null },
  ],
};

/* --------------------------------- context -------------------------------- */

export interface RecordedAction {
  id: string;
  /** First key of the Cinder action body, e.g. "os-extend", "os-set_bootable". */
  action: string;
  body: Record<string, unknown> | null;
}
export interface RecordedAttach {
  serverId: string;
  volumeId: string;
  device?: string;
}
export interface RecordedDetach {
  serverId: string;
  volumeId: string;
}

export interface VolumesMockCtx {
  volumes: MockVolume[];
  snapshots: MockSnapshot[];
  backups: MockBackup[];
  servers: MockServer[];
  /** Pending volume transfers (Pending-transfer section). */
  volumeTransfers: MockTransfer[];
  /** Transfer ids whose Cancel DELETE 404s (already accepted elsewhere) —
   *  drives the verbatim-fault mutation-error test. */
  transferCancel404Ids: Set<string>;
  /** server_id → per-server status queue used for create-poll / action settle. */
  statusQueues: Map<string, string[]>;
  /** Volume id whose Cinder action/delete returns 409 (failed/danger path). */
  conflictIds: Set<string>;
  /** Outcome the create-poll drives the new volume toward. */
  createOutcome: "available" | "error";
  /** Artificial latency (ms) applied to the primary list/detail reads. */
  delayMs: number;
  /** Per-surface failure switches (flip then retry to assert recovery). */
  fail: {
    list: boolean;
    detailVolume: boolean;
    snapshots: boolean;
    backups: boolean;
    encryption: boolean;
    servers: boolean;
    /** GET /volume-transfers/detail → 500 (Pending-transfer section's own
     *  friendly retry slot — never a raw service name or code). */
    volumeTransfers: boolean;
  };
  /** notFound switch: GET /volumes/{id} → 404 for these ids. */
  notFoundIds: Set<string>;
  /** Recorded reads + writes. */
  calls: {
    list: string[];
    volumeGet: string[];
    /** One counter per independent detail sub-read, so a scoped Retry
     *  can be proven to refetch only the section that failed. */
    snapshotsGet: number;
    backupsGet: number;
    serversGet: number;
    encryptionGet: number;
    /** GET /volume-transfers/detail reads. */
    transferList: number;
    /** DELETE /volume-transfers/{id} ids (Cancel transfer). */
    transferCancel: string[];
  };
  actions: RecordedAction[];
  deletes: Array<{ id: string; cascade: boolean }>;
  attaches: RecordedAttach[];
  detaches: RecordedDetach[];
  snapshotCreates: Array<Record<string, unknown>>;
  backupCreates: Array<Record<string, unknown>>;
  edits: Array<{ id: string; patch: Record<string, unknown> }>;
  /** Recorded PUT /volumes/{id}/metadata writes (replace-semantics body — the
   *  bulk path; the per-row model below is the one the UI uses). */
  metadataUpdates: Array<{ id: string; metadata: Record<string, string> }>;
  /** Recorded POST /volumes/{id}/metadata (per-row Add — MERGE one pair). */
  metadataItemAdds: Array<{ id: string; metadata: Record<string, string> }>;
  /** Recorded PUT /volumes/{id}/metadata/{key} (per-row Edit — { meta: {k:v} }). */
  metadataItemUpdates: Array<{ id: string; key: string; meta: Record<string, string> }>;
  /** Recorded DELETE /volumes/{id}/metadata/{key} (per-row Remove). */
  metadataItemDeletes: Array<{ id: string; key: string }>;
  creates: Array<Record<string, unknown>>;
  transfers: Array<Record<string, unknown>>;
  imageUploads: RecordedAction[];
}

export interface VolumesMockInit {
  volumes?: MockVolume[];
  snapshots?: MockSnapshot[];
  backups?: MockBackup[];
  servers?: MockServer[];
  volumeTransfers?: MockTransfer[];
  /** Transfer ids whose Cancel DELETE 404s (verbatim-fault test). */
  transferCancel404Ids?: string[];
  conflictIds?: string[];
  createOutcome?: "available" | "error";
  delayMs?: number;
  fail?: Partial<VolumesMockCtx["fail"]>;
  notFoundIds?: string[];
}

/* --------------------------------- helpers -------------------------------- */

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}
function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Seed the service catalog in localStorage so `serviceBase()`
 * resolves the proxy base for cinder/nova/glance, and seed the non-secret
 * session snapshot in sessionStorage so the screens render (projectId resolves).
 */
export async function seedVolumesEnv(page: Page, region = REGION) {
  await page.addInitScript(
    ([r]) => {
      const base = `/api/openstack/${r}`;
      window.localStorage.setItem("cloudfarm.region", r);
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
      };
      if (!window.sessionStorage.getItem("cloudfarm.session")) {
        window.sessionStorage.setItem("cloudfarm.session", JSON.stringify(session));
      }
    },
    [region] as const,
  );
}

/* -------------------------------- installer ------------------------------- */

export async function installVolumesMock(
  page: Page,
  init: VolumesMockInit = {},
): Promise<VolumesMockCtx> {
  const ctx: VolumesMockCtx = {
    volumes: init.volumes ?? makeVolumes(),
    snapshots: init.snapshots ?? makeSnapshots(),
    backups: init.backups ?? makeBackups(),
    servers: init.servers ?? SERVERS,
    volumeTransfers: init.volumeTransfers ?? makeVolumeTransfers(),
    transferCancel404Ids: new Set(init.transferCancel404Ids ?? []),
    statusQueues: new Map(),
    conflictIds: new Set(init.conflictIds ?? []),
    createOutcome: init.createOutcome ?? "available",
    delayMs: init.delayMs ?? 0,
    fail: { list: false, detailVolume: false, snapshots: false, backups: false, encryption: false, servers: false, volumeTransfers: false, ...init.fail },
    notFoundIds: new Set(init.notFoundIds ?? []),
    calls: {
      list: [], volumeGet: [],
      snapshotsGet: 0, backupsGet: 0, serversGet: 0, encryptionGet: 0,
      transferList: 0, transferCancel: [],
    },
    actions: [],
    deletes: [],
    attaches: [],
    detaches: [],
    snapshotCreates: [],
    backupCreates: [],
    edits: [],
    metadataUpdates: [],
    metadataItemAdds: [],
    metadataItemUpdates: [],
    metadataItemDeletes: [],
    creates: [],
    transfers: [],
    imageUploads: [],
  };

  await seedVolumesEnv(page);

  // Catch-alls (lowest precedence): unmocked calls 404 instead of hanging.
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 404));

  // Skyline sidebar-count surfaces — succeed quietly so the shell has 0 errors.
  await page.route("**/api/v1/extension/servers**", (route) => json(route, { servers: ctx.servers }));
  await page.route("**/api/v1/extension/volumes", (route) => json(route, { count: ctx.volumes.length, volumes: [] }));
  await page.route("**/api/v1/extension/volume_snapshots", (route) => json(route, { count: ctx.snapshots.length, volume_snapshots: [] }));
  await page.route("**/api/v1/contrib/regions", (route) => json(route, [REGION]));
  await page.route("**/api/v1/query**", (route) =>
    json(route, { status: "success", data: { resultType: "vector", result: [{ metric: {}, value: [1_718_900_000, "1"] as [number, string] }] } }),
  );

  /** Resolve the volume returned by a detail/poll GET, advancing its status queue. */
  function readVolume(id: string): MockVolume | null {
    const v = ctx.volumes.find((x) => x.id === id);
    if (!v) return null;
    const q = ctx.statusQueues.get(id);
    if (q && q.length) {
      v.status = q.length > 1 ? (q.shift() as string) : q[0];
    }
    return v;
  }

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;

    /* ------------------------------- CINDER ------------------------------- */
    if (path.includes("/cinder/")) {
      // GET /volumes/detail
      if (method === "GET" && /\/volumes\/detail$/.test(path)) {
        ctx.calls.list.push(req.url());
        if (ctx.delayMs) await sleep(ctx.delayMs);
        if (ctx.fail.list) return json(route, { detail: "boom" }, 500);
        const wantAvailable = url.searchParams.get("status") === "available";
        const vols = wantAvailable ? ctx.volumes.filter((v) => v.status === "available") : ctx.volumes;
        return json(route, { volumes: vols });
      }
      // GET/PUT/DELETE /volumes/{id}/encryption
      const encMatch = path.match(/\/volumes\/([^/]+)\/encryption$/);
      if (encMatch && method === "GET") {
        ctx.calls.encryptionGet += 1;
        if (ctx.fail.encryption) return json(route, { detail: "boom" }, 500);
        const v = ctx.volumes.find((x) => x.id === decodeURIComponent(encMatch[1]));
        if (v?.encrypted) {
          return json(route, { encryption_id: "enc-1", provider: "luks", cipher: "aes-xts-plain64", key_size: 256, control_location: "front-end" });
        }
        return json(route, {});
      }
      // PUT /volumes/{id}/metadata/{key}  (per-row Edit — merge-one { meta:{k:v} })
      // DELETE /volumes/{id}/metadata/{key}  (per-row Remove)
      // NB: this single-key match must precede the collection `/metadata$` match.
      const metaKeyMatch = path.match(/\/volumes\/([^/]+)\/metadata\/([^/]+)$/);
      if (metaKeyMatch && method === "PUT") {
        const id = decodeURIComponent(metaKeyMatch[1]);
        const key = decodeURIComponent(metaKeyMatch[2]);
        let body: Record<string, unknown> | null = null;
        try { body = req.postDataJSON() as Record<string, unknown>; } catch { /* ignore */ }
        const meta = ((body?.meta ?? {}) as Record<string, string>);
        ctx.metadataItemUpdates.push({ id, key, meta });
        if (ctx.conflictIds.has(id)) return json(route, { conflictingRequest: { message: "cannot update metadata" } }, 409);
        const v = ctx.volumes.find((x) => x.id === id);
        if (v) v.metadata = { ...v.metadata, ...meta }; // merge-one (other keys kept)
        return json(route, { meta });
      }
      if (metaKeyMatch && method === "DELETE") {
        const id = decodeURIComponent(metaKeyMatch[1]);
        const key = decodeURIComponent(metaKeyMatch[2]);
        ctx.metadataItemDeletes.push({ id, key });
        const v = ctx.volumes.find((x) => x.id === id);
        if (v) { const m = { ...v.metadata }; delete m[key]; v.metadata = m; }
        return json(route, {});
      }

      // POST /volumes/{id}/metadata  (per-row Add — MERGE one pair, keys kept)
      // PUT  /volumes/{id}/metadata  (bulk edit — REPLACE semantics)
      const metaMatch = path.match(/\/volumes\/([^/]+)\/metadata$/);
      if (metaMatch && method === "POST") {
        const id = decodeURIComponent(metaMatch[1]);
        let body: Record<string, unknown> | null = null;
        try { body = req.postDataJSON() as Record<string, unknown>; } catch { /* ignore */ }
        const metadata = ((body?.metadata ?? {}) as Record<string, string>);
        ctx.metadataItemAdds.push({ id, metadata });
        if (ctx.conflictIds.has(id)) return json(route, { conflictingRequest: { message: "cannot update metadata" } }, 409);
        const v = ctx.volumes.find((x) => x.id === id);
        if (v) v.metadata = { ...v.metadata, ...metadata }; // MERGE (other keys kept)
        return json(route, { metadata: v?.metadata ?? metadata });
      }
      if (metaMatch && method === "PUT") {
        const id = decodeURIComponent(metaMatch[1]);
        let body: Record<string, unknown> | null = null;
        try { body = req.postDataJSON() as Record<string, unknown>; } catch { /* ignore */ }
        const metadata = ((body?.metadata ?? {}) as Record<string, string>);
        ctx.metadataUpdates.push({ id, metadata });
        if (ctx.conflictIds.has(id)) return json(route, { conflictingRequest: { message: "cannot update metadata" } }, 409);
        const v = ctx.volumes.find((x) => x.id === id);
        if (v) v.metadata = { ...metadata }; // Cinder replaces the whole map
        return json(route, { metadata });
      }

      // POST /volumes/{id}/action
      const actMatch = path.match(/\/volumes\/([^/]+)\/action$/);
      if (actMatch && method === "POST") {
        const id = decodeURIComponent(actMatch[1]);
        let body: Record<string, unknown> | null = null;
        try { body = req.postDataJSON() as Record<string, unknown>; } catch { /* ignore */ }
        const action = body ? Object.keys(body)[0] ?? "unknown" : "unknown";
        const rec: RecordedAction = { id, action, body };
        if (action === "os-volume_upload_image") {
          ctx.imageUploads.push(rec);
          return json(route, { "os-volume_upload_image": { image_id: uid("img"), status: "uploading" } });
        }
        ctx.actions.push(rec);
        if (ctx.conflictIds.has(id)) return json(route, { conflictingRequest: { message: "conflicting state" } }, 409);
        return route.fulfill({ status: 202, body: "" });
      }
      // POST /volumes  (create)
      if (method === "POST" && /\/volumes$/.test(path)) {
        let body: Record<string, unknown> | null = null;
        try { body = req.postDataJSON() as Record<string, unknown>; } catch { /* ignore */ }
        const vol = (body?.volume ?? {}) as Record<string, unknown>;
        ctx.creates.push(vol);
        const id = uid("v-new");
        const fromImage = !!vol.imageRef;
        const newVol: MockVolume = {
          id,
          name: (vol.name as string) || id,
          status: "creating",
          size: Number(vol.size) || 1,
          volume_type: (vol.volume_type as string) || "SSD · general",
          bootable: fromImage ? "true" : "false",
          encrypted: false,
          attachments: [],
          availability_zone: (vol.availability_zone as string) || "eu1-a",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          snapshot_id: (vol.snapshot_id as string) ?? null,
          source_volid: (vol.source_volid as string) ?? null,
          description: (vol.description as string) ?? null,
          metadata: (vol.metadata as Record<string, string>) ?? {},
        };
        ctx.volumes.push(newVol);
        const queue =
          ctx.createOutcome === "error"
            ? ["error"]
            : fromImage
              ? ["downloading", "available"]
              : ["available"];
        ctx.statusQueues.set(id, queue);
        return json(route, { volume: newVol });
      }
      // GET /volumes/{id}  (detail + create poll)  — must be after /detail + sub-paths
      const volMatch = path.match(/\/volumes\/([^/]+)$/);
      if (volMatch && method === "GET") {
        const id = decodeURIComponent(volMatch[1]);
        ctx.calls.volumeGet.push(id);
        if (ctx.delayMs) await sleep(ctx.delayMs);
        if (ctx.notFoundIds.has(id)) return json(route, { itemNotFound: { message: "not found" } }, 404);
        if (ctx.fail.detailVolume) return json(route, { detail: "boom" }, 500);
        const v = readVolume(id);
        if (!v) return json(route, { itemNotFound: { message: "not found" } }, 404);
        return json(route, { volume: v });
      }
      // PUT /volumes/{id}  (edit)
      if (volMatch && method === "PUT") {
        const id = decodeURIComponent(volMatch[1]);
        let body: Record<string, unknown> | null = null;
        try { body = req.postDataJSON() as Record<string, unknown>; } catch { /* ignore */ }
        const patch = (body?.volume ?? {}) as Record<string, unknown>;
        ctx.edits.push({ id, patch });
        const v = ctx.volumes.find((x) => x.id === id);
        if (v) {
          if (typeof patch.name === "string") v.name = patch.name;
          if (typeof patch.description === "string") v.description = patch.description;
        }
        return json(route, { volume: v ?? {} });
      }
      // DELETE /volumes/{id}
      if (volMatch && method === "DELETE") {
        const id = decodeURIComponent(volMatch[1]);
        const cascade = url.searchParams.get("cascade") === "true";
        ctx.deletes.push({ id, cascade });
        if (ctx.conflictIds.has(id)) return json(route, { conflictingRequest: { message: "cannot delete" } }, 409);
        return route.fulfill({ status: 202, body: "" });
      }
      // GET /snapshots/detail
      if (method === "GET" && /\/snapshots\/detail$/.test(path)) {
        ctx.calls.snapshotsGet += 1;
        if (ctx.fail.snapshots) return json(route, { detail: "boom" }, 500);
        const volId = url.searchParams.get("volume_id");
        const snaps = volId ? ctx.snapshots.filter((s) => s.volume_id === volId) : ctx.snapshots;
        return json(route, { snapshots: snaps });
      }
      // POST /snapshots
      if (method === "POST" && /\/snapshots$/.test(path)) {
        let body: Record<string, unknown> | null = null;
        try { body = req.postDataJSON() as Record<string, unknown>; } catch { /* ignore */ }
        const snap = (body?.snapshot ?? {}) as Record<string, unknown>;
        ctx.snapshotCreates.push(snap);
        return json(route, { snapshot: { id: uid("snap"), name: snap.name ?? "snap", status: "creating", size: 1, volume_id: snap.volume_id, description: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), metadata: {} } }, 202);
      }
      // GET /backups/detail
      if (method === "GET" && /\/backups\/detail$/.test(path)) {
        ctx.calls.backupsGet += 1;
        if (ctx.fail.backups) return json(route, { detail: "boom" }, 500);
        const volId = url.searchParams.get("volume_id");
        const bks = volId ? ctx.backups.filter((b) => b.volume_id === volId) : ctx.backups;
        return json(route, { backups: bks });
      }
      // POST /backups
      if (method === "POST" && /\/backups$/.test(path)) {
        let body: Record<string, unknown> | null = null;
        try { body = req.postDataJSON() as Record<string, unknown>; } catch { /* ignore */ }
        const bk = (body?.backup ?? {}) as Record<string, unknown>;
        ctx.backupCreates.push(bk);
        return json(route, { backup: { id: uid("bk"), name: bk.name ?? "bk", status: "creating", size: 1, volume_id: bk.volume_id, description: null, is_incremental: !!bk.incremental, created_at: new Date().toISOString(), updated_at: null } }, 202);
      }
      // GET /types
      if (method === "GET" && /\/types$/.test(path)) {
        return json(route, { volume_types: VOLUME_TYPES });
      }
      // POST /volume-transfers — create (mv 3.55+)
      if (method === "POST" && /\/volume-transfers$/.test(path)) {
        let body: Record<string, unknown> | null = null;
        try { body = req.postDataJSON() as Record<string, unknown>; } catch { /* ignore */ }
        const t = (body?.transfer ?? {}) as Record<string, unknown>;
        ctx.transfers.push(t);
        return json(route, { transfer: { id: uid("transfer"), auth_key: "K3Y-" + uid("auth").toUpperCase(), name: t.name ?? "transfer", volume_id: t.volume_id } });
      }
      // GET /volume-transfers/detail — Pending-transfer section read (mv 3.55+). No server-side
      // volume_id filter — the hook matches client-side, so this always returns every pending
      // transfer.
      if (method === "GET" && /\/volume-transfers\/detail$/.test(path)) {
        ctx.calls.transferList += 1;
        if (ctx.delayMs) await sleep(ctx.delayMs);
        if (ctx.fail.volumeTransfers) return json(route, { detail: "boom" }, 500);
        return json(route, { transfers: ctx.volumeTransfers });
      }
      // DELETE /volume-transfers/{id} — Cancel transfer. Success removes the
      // transfer AND flips its volume back to `available` (mirrors real Cinder:
      // the volume leaves `awaiting-transfer` the moment the transfer is
      // cancelled) so the tracked action's poll settles without a wait.
      const xferMatch = path.match(/\/volume-transfers\/([^/]+)$/);
      if (xferMatch && method === "DELETE") {
        const id = decodeURIComponent(xferMatch[1]);
        ctx.calls.transferCancel.push(id);
        if (ctx.transferCancel404Ids.has(id)) {
          return json(route, { itemNotFound: { message: `Transfer ${id} could not be found.` } }, 404);
        }
        const t = ctx.volumeTransfers.find((x) => x.id === id);
        ctx.volumeTransfers = ctx.volumeTransfers.filter((x) => x.id !== id);
        if (t) {
          const v = ctx.volumes.find((x) => x.id === t.volume_id);
          if (v) v.status = "available";
        }
        return route.fulfill({ status: 202, body: "" });
      }
      return json(route, {}, 404);
    }

    /* -------------------------------- NOVA -------------------------------- */
    if (path.includes("/nova/")) {
      if (method === "GET" && /\/servers$/.test(path)) {
        ctx.calls.serversGet += 1;
        if (ctx.fail.servers) return json(route, { detail: "boom" }, 500);
        return json(route, { servers: ctx.servers });
      }
      if (method === "GET" && /\/os-availability-zone$/.test(path)) {
        return json(route, AVAILABILITY_ZONES);
      }
      const detachMatch = path.match(/\/servers\/([^/]+)\/os-volume_attachments\/([^/]+)$/);
      if (detachMatch && method === "DELETE") {
        const serverId = decodeURIComponent(detachMatch[1]);
        const volumeId = decodeURIComponent(detachMatch[2]);
        ctx.detaches.push({ serverId, volumeId });
        if (ctx.conflictIds.has(volumeId)) return json(route, { conflictingRequest: { message: "cannot detach" } }, 409);
        return route.fulfill({ status: 202, body: "" });
      }
      const attachMatch = path.match(/\/servers\/([^/]+)\/os-volume_attachments$/);
      if (attachMatch && method === "POST") {
        const serverId = decodeURIComponent(attachMatch[1]);
        let body: Record<string, unknown> | null = null;
        try { body = req.postDataJSON() as Record<string, unknown>; } catch { /* ignore */ }
        const va = (body?.volumeAttachment ?? {}) as Record<string, unknown>;
        ctx.attaches.push({ serverId, volumeId: String(va.volumeId ?? ""), device: va.device as string | undefined });
        if (ctx.conflictIds.has(String(va.volumeId ?? ""))) return json(route, { conflictingRequest: { message: "cannot attach" } }, 409);
        return json(route, { volumeAttachment: { id: uid("att"), serverId, volumeId: va.volumeId, device: va.device ?? "/dev/vdb" } });
      }
      return json(route, {}, 404);
    }

    /* ------------------------------- GLANCE ------------------------------- */
    if (path.includes("/glance/")) {
      if (method === "GET" && /\/images/.test(path)) {
        return json(route, { images: IMAGES });
      }
      return json(route, {}, 404);
    }

    return json(route, {}, 404);
  });

  return ctx;
}
