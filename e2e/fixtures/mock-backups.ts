/**
 * Playwright route interception for the Volume Backups (Cinder) LIST + dialog
 * flows (`/backups`). Structural twin of `mock-snapshots.ts`: the Backups screen
 * reads / writes DIRECT against Cinder through the app proxy
 * (`/api/openstack/<region>/cinder/v3/...` + X-Auth-Token), NOT skyline
 * `/extension/*`. So this fixture intercepts the OpenStack proxy and leaves the
 * skyline sidebar-count endpoints as quiet stubs.
 *
 * Cinder (volume 3.x) surfaces mocked:
 *   GET    /cinder/v3/backups/detail          list rows (per-id status QUEUE → poll)
 *   GET    /cinder/v3/backups/{id}            create-backup poll (creating→available)
 *   POST   /cinder/v3/backups                 create backup (records force/incremental)
 *   PUT    /cinder/v3/backups/{id}            edit name/description
 *   DELETE /cinder/v3/backups/{id}            delete (dependent-backups 400 keeps row)
 *   POST   /cinder/v3/backups/{id}/restore    restore → new {name} | existing {volume_id}
 *   GET    /cinder/v3/volumes/detail          source-volume name JOIN + Create/Restore pickers
 *   GET    /cinder/v3/volumes/{id}            restore-target poll (restoring→available)
 *   GET    /nova/v2.1/servers (+detail)       in-use volume's attached-server name
 *
 * The handler records every write so specs can assert the exact POST/PUT/DELETE
 * fan-out and bodies (force/incremental flags, the restore inner body, per-id
 * deletes). `hasFull` is NOT seeded directly — the hook derives it from the
 * backups (a volume has a base full when it has an available, non-incremental
 * backup), so the fixtures are arranged to produce the intended base-full map.
 */
import type { Page, Route } from "@playwright/test";

import { quietUnmodeledOpenstack } from "./mock-openstack-quiet";

const REGION = "eu1";

/* ------------------------------ verbatim faults --------------------------- */

/**
 * The Cinder dependent-backups 400 message — surfaced VERBATIM by the delete flow
 * (formatCinderError appends "(HTTP 400)"). Exported so the spec asserts the exact
 * wording without duplicating the literal.
 */
export const DEPENDENT_400_MESSAGE =
  "Invalid backup: Incremental backups exist for this backup. Delete those incremental backups first.";

/**
 * The Cinder restore-size / non-available-target 400 message — surfaced VERBATIM
 * by the restore flow when a restore POST is rejected (e.g. a target that raced
 * out of `available`, or a size mismatch).
 */
export const RESTORE_400_MESSAGE =
  "Invalid volume: The target volume must be available and at least the backup's size.";

/* --------------------------------- types ---------------------------------- */

export interface MockBkAttachment {
  server_id: string;
  device: string;
  attachment_id?: string;
}

export interface MockBkVolume {
  id: string;
  name: string;
  status: string;
  size: number;
  attachments: MockBkAttachment[];
  volume_type: string;
  bootable: string;
  encrypted: boolean;
  multiattach: boolean;
  availability_zone: string;
  created_at: string;
  updated_at: string;
  snapshot_id: string | null;
  source_volid: string | null;
  description: string | null;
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
  has_dependent_backups: boolean;
  created_at: string;
  updated_at: string;
  availability_zone: string;
  container: string;
  data_timestamp: string;
  fail_reason: string | null;
  snapshot_id: string | null;
  object_count: number;
  metadata: Record<string, string>;
}

const NOW = Date.now();
function daysAgo(n: number): string {
  return new Date(NOW - n * 86_400_000).toISOString();
}

/* ------------------------------ volume fixtures --------------------------- */

/**
 * Source / target volumes for the name-JOIN, the Create source picker, and the
 * Restore existing-target picker:
 *   web-data        in-use (Force), 200, base-full present     → create force + legal incremental
 *   db-primary      in-use (Force), 500, NO base-full          → incremental-no-base via in-use
 *   backup-store    available, 1000, base-full present         → eligible restore target
 *   scratch         available, 50, NO base-full                → incremental-no-base (available)
 *   media-assets    available, 300, base-full present          → eligible restore target
 *   restore-target  available, 600                             → eligible restore target
 *   small-target    available, 10                              → TOO SMALL → excluded from restore picker
 *   provisioning    creating                                   → NOT a create/restore candidate
 */
export function makeBkVolumes(): MockBkVolume[] {
  const base = {
    volume_type: "SSD · general",
    bootable: "false",
    encrypted: false,
    multiattach: false,
    availability_zone: "eu1-a",
    snapshot_id: null,
    source_volid: null,
    description: null,
    metadata: {},
  };
  return [
    { ...base, id: "v-web-0001", name: "web-data", status: "in-use", size: 200,
      attachments: [{ server_id: "srv-web-01", device: "/dev/vda", attachment_id: "att-1" }],
      created_at: daysAgo(9), updated_at: daysAgo(1) },
    { ...base, id: "v-db-0002", name: "db-primary", status: "in-use", size: 500,
      attachments: [{ server_id: "srv-db-01", device: "/dev/vdb", attachment_id: "att-2" }],
      created_at: daysAgo(8), updated_at: daysAgo(2) },
    { ...base, id: "v-bk-0003", name: "backup-store", status: "available", size: 1000,
      attachments: [], created_at: daysAgo(20), updated_at: daysAgo(2) },
    { ...base, id: "v-scr-0004", name: "scratch", status: "available", size: 50,
      attachments: [], created_at: daysAgo(5), updated_at: daysAgo(1) },
    { ...base, id: "v-med-0005", name: "media-assets", status: "available", size: 300,
      attachments: [], created_at: daysAgo(14), updated_at: daysAgo(3) },
    { ...base, id: "v-rt-0006", name: "restore-target-lg", status: "available", size: 600,
      attachments: [], created_at: daysAgo(6), updated_at: daysAgo(1) },
    { ...base, id: "v-sm-0007", name: "small-target", status: "available", size: 10,
      attachments: [], created_at: daysAgo(3), updated_at: daysAgo(1) },
    { ...base, id: "v-prov-0008", name: "provisioning-vol", status: "creating", size: 40,
      attachments: [], created_at: daysAgo(0), updated_at: daysAgo(0) },
    // Grew from 20 GiB (its latest available backup) to 40 GiB → incremental must
    // be BLOCKED (Cinder would reject the size-mismatched chain).
    { ...base, id: "v-grown-0009", name: "grown-vol", status: "available", size: 40,
      attachments: [], created_at: daysAgo(7), updated_at: daysAgo(1) },
  ];
}

/** Attached servers for the in-use volumes' "In use · <server>" picker meta. */
export function makeBkServers(): Array<{ id: string; name: string }> {
  return [
    { id: "srv-web-01", name: "web-prod-01" },
    { id: "srv-db-01", name: "db-primary-01" },
  ];
}

/** A volume_id deliberately ABSENT from the volume directory → the source JOIN
 *  misses and the cell must show the muted "—" + raw id (never fabricated). */
export const ORPHAN_VOLUME_ID = "v-deleted-9999";

/* ------------------------------ backup fixtures --------------------------- */

/**
 * Seven backups spanning the presentation + eligibility matrix:
 *   web-data-full-0628   available, full, source web-data, HAS DEPENDENTS  → restore ok; delete BLOCKED
 *   web-data-incr-0629   available, incremental, source web-data           → edit/delete eligible
 *   db-primary-weekly    creating (transition QUEUE)                       → auto-refresh flip
 *   backup-store-full    available, full, source backup-store, DEPENDENTS  → restore-400 carrier
 *   scratch-adhoc        error + fail_reason, source scratch               → error chip + verbatim fault
 *   media-from-snap      available, full, taken from a snapshot            → snapshot-source row
 *   legacy-orphan-backup available, full, source MISS (orphan id)          → muted "—" + raw id
 */
export function makeBackups(): MockBackup[] {
  return [
    {
      id: "bk-web-full", name: "web-data-full-0628", status: "available", size: 200,
      volume_id: "v-web-0001", is_incremental: false, has_dependent_backups: true,
      created_at: daysAgo(2), updated_at: daysAgo(2), availability_zone: "az-1",
      container: "cf-backups", data_timestamp: daysAgo(2), fail_reason: null,
      snapshot_id: null, object_count: 412, description: "Weekly full — base of the web-data chain.",
      metadata: { schedule: "weekly", tier: "prod" },
    },
    {
      id: "bk-web-incr", name: "web-data-incr-0629", status: "available", size: 200,
      volume_id: "v-web-0001", is_incremental: true, has_dependent_backups: false,
      created_at: daysAgo(1), updated_at: daysAgo(1), availability_zone: "az-1",
      container: "cf-backups", data_timestamp: daysAgo(1), fail_reason: null,
      snapshot_id: null, object_count: 38, description: "Nightly incremental on top of the 0628 full.",
      metadata: { schedule: "nightly" },
    },
    {
      id: "bk-db-creating", name: "db-primary-weekly", status: "creating", size: 500,
      volume_id: "v-db-0002", is_incremental: false, has_dependent_backups: false,
      created_at: daysAgo(0), updated_at: daysAgo(0), availability_zone: "az-1",
      container: "cf-backups", data_timestamp: daysAgo(0), fail_reason: null,
      snapshot_id: null, object_count: 0, description: "Automated weekly full.",
      metadata: { schedule: "weekly" },
    },
    {
      id: "bk-store-full", name: "backup-store-full", status: "available", size: 1000,
      volume_id: "v-bk-0003", is_incremental: false, has_dependent_backups: true,
      created_at: daysAgo(8), updated_at: daysAgo(8), availability_zone: "az-2",
      container: "cf-backups", data_timestamp: daysAgo(8), fail_reason: null,
      snapshot_id: null, object_count: 1980, description: "", metadata: { retain: "1y" },
    },
    {
      id: "bk-scratch-err", name: "scratch-adhoc", status: "error", size: 50,
      volume_id: "v-scr-0004", is_incremental: false, has_dependent_backups: false,
      created_at: daysAgo(4), updated_at: daysAgo(4), availability_zone: "az-1",
      container: "cf-backups", data_timestamp: daysAgo(4),
      fail_reason: "Backup driver reported: object store (Swift) returned 503 mid-transfer; backup aborted.",
      snapshot_id: null, object_count: 0, description: "Ad-hoc backup before a risky migration.",
      metadata: {},
    },
    {
      id: "bk-media-snap", name: "media-from-snap", status: "available", size: 300,
      volume_id: "v-med-0005", is_incremental: false, has_dependent_backups: false,
      created_at: daysAgo(18), updated_at: daysAgo(20), availability_zone: "az-2",
      container: "cf-backups", data_timestamp: daysAgo(18), fail_reason: null,
      snapshot_id: "snap-2026q2-0c12", object_count: 740, description: "Backup taken from the 2026Q2 snapshot.",
      metadata: { quarter: "2026Q2" },
    },
    {
      id: "bk-grown-full", name: "grown-vol-full", status: "available", size: 20,
      volume_id: "v-grown-0009", is_incremental: false, has_dependent_backups: false,
      created_at: daysAgo(6), updated_at: daysAgo(6), availability_zone: "az-1",
      container: "cf-backups", data_timestamp: daysAgo(6), fail_reason: null,
      snapshot_id: null, object_count: 100,
      description: "Full taken before the volume was extended (size-preflight fixture).",
      metadata: {},
    },
    {
      id: "bk-orphan", name: "legacy-orphan-backup", status: "available", size: 80,
      volume_id: ORPHAN_VOLUME_ID, is_incremental: false, has_dependent_backups: false,
      created_at: daysAgo(11), updated_at: daysAgo(11), availability_zone: "az-1",
      container: "cf-backups", data_timestamp: daysAgo(11), fail_reason: null,
      snapshot_id: null, object_count: 120, description: "Source volume was deleted.",
      metadata: {},
    },
  ];
}

/** Backup lookup by name so specs never hardcode the synthetic ids. */
export const BK = {
  webFull: "web-data-full-0628",
  webIncr: "web-data-incr-0629",
  creating: "db-primary-weekly",
  storeFull: "backup-store-full",
  error: "scratch-adhoc",
  fromSnap: "media-from-snap",
  orphan: "legacy-orphan-backup",
} as const;

export const BK_IDS: Record<string, string> = Object.fromEntries(
  makeBackups().map((b) => [b.name as string, b.id]),
);
export const VOL_IDS: Record<string, string> = Object.fromEntries(
  makeBkVolumes().map((v) => [v.name, v.id]),
);

/* --------------------------------- context -------------------------------- */

export interface BackupsMockCtx {
  backups: MockBackup[];
  volumes: MockBkVolume[];
  servers: Array<{ id: string; name: string }>;
  /** backup-id → status queue advanced on each detail/poll read (transition). */
  statusQueues: Map<string, string[]>;
  /** volume-id → status queue for the restore-target poll. */
  volumeQueues: Map<string, string[]>;
  /** Backup ids whose DELETE returns the dependent-backups 400 (keep-the-row). */
  dependentIds: Set<string>;
  /** Backup ids whose restore POST returns the restore-size 400 (verbatim). */
  restore400Ids: Set<string>;
  /** Artificial latency (ms) on the primary backups list read (loading state). */
  delayMs: number;
  /** Per-surface failure switches (flip then retry to assert recovery). */
  fail: { list: boolean };
  /** Recorded reads + writes. */
  calls: { backupList: number; volumeList: number };
  backupCreates: Array<Record<string, unknown>>;
  edits: Array<{ id: string; patch: Record<string, unknown> }>;
  deletes: string[];
  restores: Array<{ id: string; body: Record<string, unknown> }>;
  /** id of the most recent volume produced/targeted by a restore (deep-link). */
  lastVolumeId: string | null;
}

export interface BackupsMockInit {
  backups?: MockBackup[];
  volumes?: MockBkVolume[];
  servers?: Array<{ id: string; name: string }>;
  dependentIds?: string[];
  restore400Ids?: string[];
  delayMs?: number;
  fail?: Partial<BackupsMockCtx["fail"]>;
  /** Hold every `creating` row in place (skip the transition queue) so the
   *  transient-action-gate test can assert Restore/Edit/Delete stay disabled. */
  freeze?: boolean;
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
 * resolves the cinder/nova proxy bases, and seed the non-secret session snapshot
 * in sessionStorage so `useScope()` resolves a projectId and the screen renders.
 */
export async function seedBackupsEnv(page: Page, region = REGION) {
  await page.addInitScript(
    ([r]) => {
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
      };
      if (!window.sessionStorage.getItem("cloudfarm.session")) {
        window.sessionStorage.setItem("cloudfarm.session", JSON.stringify(session));
      }
    },
    [region] as const,
  );
}

/* -------------------------------- installer ------------------------------- */

export async function installBackupsMock(
  page: Page,
  init: BackupsMockInit = {},
): Promise<BackupsMockCtx> {
  const ctx: BackupsMockCtx = {
    backups: init.backups ?? makeBackups(),
    volumes: init.volumes ?? makeBkVolumes(),
    servers: init.servers ?? makeBkServers(),
    statusQueues: new Map(),
    volumeQueues: new Map(),
    dependentIds: new Set(init.dependentIds ?? ["bk-web-full", "bk-store-full"]),
    restore400Ids: new Set(init.restore400Ids ?? ["bk-store-full"]),
    delayMs: init.delayMs ?? 0,
    fail: { list: false, ...init.fail },
    calls: { backupList: 0, volumeList: 0 },
    backupCreates: [],
    edits: [],
    deletes: [],
    restores: [],
    lastVolumeId: null,
  };

  // Seed the per-id transition queue for any `creating` row so it flips to
  // `available` on a later list read (drives the auto-refresh transition test).
  // `freeze` holds the row in place for the transient-action-gate test.
  if (!init.freeze) {
    for (const b of ctx.backups) {
      if (b.status === "creating") ctx.statusQueues.set(b.id, ["creating", "available"]);
    }
  }

  await seedBackupsEnv(page);

  // Catch-alls (lowest precedence): unmocked calls 404 instead of hanging.
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => quietUnmodeledOpenstack(route));

  // Skyline sidebar-count surfaces — succeed quietly so the shell has 0 errors.
  await page.route("**/api/v1/extension/servers**", (route) => json(route, { servers: [] }));
  await page.route("**/api/v1/extension/volumes", (route) => json(route, { count: ctx.volumes.length, volumes: [] }));
  await page.route("**/api/v1/extension/volume_snapshots", (route) => json(route, { count: 0, volume_snapshots: [] }));
  await page.route("**/api/v1/contrib/regions", (route) => json(route, [REGION]));
  await page.route("**/api/v1/query**", (route) =>
    json(route, { status: "success", data: { resultType: "vector", result: [{ metric: {}, value: [1_718_900_000, "1"] as [number, string] }] } }),
  );

  /** Advance a status queue (mirrors the volumes mock — settles on the tail). */
  function advance(queue: Map<string, string[]>, id: string, current: string): string {
    const q = queue.get(id);
    if (q && q.length) return q.length > 1 ? (q.shift() as string) : q[0];
    return current;
  }

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;

    /* -------------------------------- NOVA -------------------------------- */
    // Attached-server name resolution (best-effort) — return the seeded servers.
    if (path.includes("/nova/") && method === "GET" && /\/servers(\/detail)?$/.test(path)) {
      return json(route, { servers: ctx.servers });
    }

    if (!path.includes("/cinder/")) return quietUnmodeledOpenstack(route);

    /* ------------------------------- BACKUPS ------------------------------ */

    // POST /backups/{id}/restore  (restore → new {name} | existing {volume_id})
    const restoreMatch = path.match(/\/backups\/([^/]+)\/restore$/);
    if (restoreMatch && method === "POST") {
      const id = decodeURIComponent(restoreMatch[1]);
      let body: Record<string, unknown> | null = null;
      try { body = req.postDataJSON() as Record<string, unknown>; } catch { /* ignore */ }
      const inner = (body?.restore ?? {}) as Record<string, unknown>;
      ctx.restores.push({ id, body: inner });
      if (ctx.restore400Ids.has(id)) {
        return json(route, { badRequest: { message: RESTORE_400_MESSAGE, code: 400 } }, 400);
      }
      // Existing mode targets the chosen volume; new mode provisions a fresh one.
      let volumeId = (inner.volume_id as string) ?? "";
      if (!volumeId) {
        volumeId = uid("v-new");
        const created: MockBkVolume = {
          id: volumeId, name: (inner.name as string) || volumeId, status: "restoring-backup",
          size: 1, attachments: [], volume_type: "SSD · general", bootable: "false",
          encrypted: false, multiattach: false, availability_zone: "eu1-a",
          created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
          snapshot_id: null, source_volid: null, description: null, metadata: {},
        };
        ctx.volumes.push(created);
      }
      ctx.lastVolumeId = volumeId;
      ctx.volumeQueues.set(volumeId, ["available"]); // settle on the first poll read
      return json(route, { restore: { backup_id: id, volume_id: volumeId } }, 202);
    }

    // GET /backups/detail  (list — advances every transition queue)
    if (method === "GET" && /\/backups\/detail$/.test(path)) {
      ctx.calls.backupList += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.list) return json(route, { computeFault: { message: "boom" } }, 503);
      const volId = url.searchParams.get("volume_id");
      const rows = ctx.backups
        .filter((b) => !volId || b.volume_id === volId)
        .map((b) => {
          b.status = advance(ctx.statusQueues, b.id, b.status);
          return b;
        });
      return json(route, { backups: rows });
    }

    // POST /backups  (create — records force/incremental; settles to available)
    if (method === "POST" && /\/backups$/.test(path)) {
      let body: Record<string, unknown> | null = null;
      try { body = req.postDataJSON() as Record<string, unknown>; } catch { /* ignore */ }
      const bk = (body?.backup ?? {}) as Record<string, unknown>;
      ctx.backupCreates.push(bk);
      const id = uid("bk-new");
      const created: MockBackup = {
        id,
        name: (bk.name as string) || id,
        status: "creating",
        size: 1,
        volume_id: (bk.volume_id as string) ?? "",
        is_incremental: !!bk.incremental,
        has_dependent_backups: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        availability_zone: "az-1",
        container: "cf-backups",
        data_timestamp: new Date().toISOString(),
        fail_reason: null,
        snapshot_id: null,
        object_count: 0,
        description: (bk.description as string) ?? null,
        metadata: {},
      };
      ctx.backups.push(created);
      ctx.statusQueues.set(id, ["available"]); // first create-poll settles
      return json(route, { backup: created }, 202);
    }

    // GET /backups/{id}  (create poll — advances this id's queue)
    const bkIdMatch = path.match(/\/backups\/([^/]+)$/);
    if (bkIdMatch && method === "GET") {
      const id = decodeURIComponent(bkIdMatch[1]);
      const b = ctx.backups.find((x) => x.id === id);
      if (!b) return json(route, { itemNotFound: { message: "not found" } }, 404);
      b.status = advance(ctx.statusQueues, id, b.status);
      return json(route, { backup: b });
    }

    // PUT /backups/{id}  (edit name/description — synchronous 200)
    if (bkIdMatch && method === "PUT") {
      const id = decodeURIComponent(bkIdMatch[1]);
      let body: Record<string, unknown> | null = null;
      try { body = req.postDataJSON() as Record<string, unknown>; } catch { /* ignore */ }
      const patch = (body?.backup ?? {}) as Record<string, unknown>;
      ctx.edits.push({ id, patch });
      const b = ctx.backups.find((x) => x.id === id);
      if (b) {
        if (typeof patch.name === "string") b.name = patch.name;
        if (typeof patch.description === "string") b.description = patch.description;
      }
      return json(route, { backup: b ?? {} });
    }

    // DELETE /backups/{id}  (dependent-backups 400 keeps the row)
    if (bkIdMatch && method === "DELETE") {
      const id = decodeURIComponent(bkIdMatch[1]);
      ctx.deletes.push(id);
      if (ctx.dependentIds.has(id)) {
        return json(route, { badRequest: { message: DEPENDENT_400_MESSAGE, code: 400 } }, 400);
      }
      const i = ctx.backups.findIndex((x) => x.id === id);
      if (i >= 0) ctx.backups.splice(i, 1);
      return route.fulfill({ status: 202, body: "" });
    }

    /* ------------------------------- VOLUMES ------------------------------ */

    // GET /volumes/detail  (source-volume name JOIN + Create/Restore candidates)
    if (method === "GET" && /\/volumes\/detail$/.test(path)) {
      ctx.calls.volumeList += 1;
      const wantAvailable = url.searchParams.get("status") === "available";
      const vols = wantAvailable ? ctx.volumes.filter((v) => v.status === "available") : ctx.volumes;
      return json(route, { volumes: vols });
    }

    // GET /volumes/{id}  (restore-target poll + the deep-link target detail read)
    const volIdMatch = path.match(/\/volumes\/([^/]+)$/);
    if (volIdMatch && method === "GET") {
      const id = decodeURIComponent(volIdMatch[1]);
      const v = ctx.volumes.find((x) => x.id === id);
      if (!v) return json(route, { itemNotFound: { message: "not found" } }, 404);
      v.status = advance(ctx.volumeQueues, id, v.status);
      return json(route, { volume: v });
    }

    return quietUnmodeledOpenstack(route);
  });

  // Overview Networks count: reads Neutron directly, not Prometheus. This harness
  // only exercises Backups; transiting through "/" (sidebar nav) needs a quiet
  // response so the shell has 0 console errors.
  // Registered LAST — Playwright tries the most-recently-registered route
  // first, so this must win over the broader `**/api/openstack/**` dispatcher
  // above (which 404s anything outside its own service).
  await page.route("**/api/openstack/*/neutron/v2.0/networks", (route) =>
    json(route, { networks: [] }),
  );

  return ctx;
}
