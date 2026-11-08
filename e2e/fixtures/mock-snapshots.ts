/**
 * Playwright route interception for the Snapshots (Cinder) LIST + dialog flows
 * (`/volume-snapshots`). Mirrors `mock-volumes.ts`: the Snapshots screen reads /
 * writes DIRECT against Cinder through the app proxy
 * (`/api/openstack/<region>/cinder/v3/...` + X-Auth-Token), NOT skyline
 * `/extension/*`. So this fixture intercepts the OpenStack proxy and leaves the
 * skyline sidebar-count endpoints as quiet stubs.
 *
 * Cinder (volume 3.59) surfaces mocked:
 *   GET    /cinder/v3/snapshots/detail        list rows (per-id status QUEUE → poll)
 *   GET    /cinder/v3/snapshots/{id}          create-snapshot poll (creating→available)
 *   POST   /cinder/v3/snapshots               create snapshot (records force)
 *   PUT    /cinder/v3/snapshots/{id}          edit name/description
 *   DELETE /cinder/v3/snapshots/{id}          delete (dependent-volumes 400 keeps row)
 *   GET    /cinder/v3/volumes/detail          source-volume name JOIN + create picker
 *   POST   /cinder/v3/volumes                 create-volume-from-snapshot
 *   GET    /cinder/v3/volumes/{id}            create-volume poll (creating→available)
 *
 * The handler records every write so specs can assert the exact POST/PUT/DELETE
 * fan-out and bodies (force flag, snapshot_id+size+name, the per-id deletes).
 */
import type { Page, Route } from "@playwright/test";

import { quietUnmodeledOpenstack } from "./mock-openstack-quiet";

const REGION = "eu1";

/* ------------------------------ verbatim faults --------------------------- */

/**
 * The Cinder dependent-volumes 400 message — surfaced VERBATIM by the delete
 * flow (formatCinderError appends "(HTTP 400)"). Exported so the spec asserts the
 * exact wording without duplicating the literal.
 */
export const DEPENDENT_400_MESSAGE =
  "Cannot delete snapshot snap-dep-05 because it still has dependent volumes.";

/* --------------------------------- types ---------------------------------- */

export interface MockSnapAttachment {
  server_id: string;
  device: string;
  attachment_id?: string;
}

export interface MockSnapVolume {
  id: string;
  name: string;
  status: string;
  size: number;
  attachments: MockSnapAttachment[];
  /* the remaining Cinder fields the wire shape carries (unused by the join) */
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
  "os-extended-snapshot-attributes:progress"?: string;
}

const NOW = Date.now();
function daysAgo(n: number): string {
  return new Date(NOW - n * 86_400_000).toISOString();
}

/* ------------------------------ volume fixtures --------------------------- */

/**
 * Source volumes for the name-JOIN + the Create-snapshot picker. Two `in-use`
 * (Force-required), two `available`, and one `creating` (NOT a snapshot
 * candidate → must be excluded from the picker).
 */
export function makeSnapVolumes(): MockSnapVolume[] {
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
    {
      ...base, id: "v-web-0001", name: "web-data", status: "in-use", size: 200,
      attachments: [{ server_id: "web-prod-01", device: "/dev/vda", attachment_id: "att-1" }],
      created_at: daysAgo(9), updated_at: daysAgo(1),
    },
    {
      ...base, id: "v-db-0002", name: "db-primary", status: "in-use", size: 500,
      attachments: [{ server_id: "db-primary-01", device: "/dev/vdb", attachment_id: "att-2" }],
      created_at: daysAgo(8), updated_at: daysAgo(2),
    },
    {
      ...base, id: "v-backup-0003", name: "backup-store", status: "available", size: 100,
      attachments: [], created_at: daysAgo(20), updated_at: daysAgo(2),
    },
    {
      ...base, id: "v-scratch-0004", name: "scratch", status: "available", size: 50,
      attachments: [], created_at: daysAgo(5), updated_at: daysAgo(1),
    },
    {
      ...base, id: "v-prov-0005", name: "provisioning-vol", status: "creating", size: 40,
      attachments: [], created_at: daysAgo(0), updated_at: daysAgo(0),
    },
  ];
}

/** A volume_id deliberately ABSENT from the volume directory → the source JOIN
 *  misses and the cell must show the muted "—" + raw id (never fabricated). */
export const ORPHAN_VOLUME_ID = "v-deleted-9999";

/* ------------------------------ snapshot fixtures ------------------------- */

/**
 * Six snapshots spanning the presentation + eligibility matrix:
 *   web-data-snap   available, source HIT (web-data)         → view/edit/restore/delete
 *   db-nightly      creating  (progress 47, transition QUEUE)→ auto-refresh flip
 *   scratch-failed  error                                     → error chip; delete eligible
 *   legacy-orphan   available, source MISS (orphan id)        → muted "—" + raw id
 *   golden-base     available, source HIT (backup-store)      → dependent-volumes 400
 *   media-archive   available, source HIT (scratch)           → plain available
 */
export function makeSnapshots(): MockSnapshot[] {
  return [
    {
      id: "snap-web-01", name: "web-data-snap", status: "available", size: 200,
      volume_id: "v-web-0001", description: "Pre-deploy checkpoint before the 4.2 rollout.",
      created_at: daysAgo(2), updated_at: daysAgo(2),
      metadata: { app: "web", tier: "prod", taken_by: "ops@example.test" },
    },
    {
      id: "snap-creating-02", name: "db-nightly", status: "creating", size: 500,
      volume_id: "v-db-0002", description: "Automated nightly snapshot.",
      created_at: daysAgo(0), updated_at: daysAgo(0),
      metadata: { schedule: "nightly" },
      "os-extended-snapshot-attributes:progress": "47%",
    },
    {
      id: "snap-error-03", name: "scratch-failed", status: "error", size: 50,
      volume_id: "v-scratch-0004", description: "Failed — Ceph reported no space on the snapshot pool.",
      created_at: daysAgo(4), updated_at: daysAgo(4), metadata: {},
    },
    {
      id: "snap-orphan-04", name: "legacy-orphan", status: "available", size: 80,
      volume_id: ORPHAN_VOLUME_ID, description: "Source volume was deleted.",
      created_at: daysAgo(11), updated_at: daysAgo(11), metadata: {},
    },
    {
      id: "snap-dep-05", name: "golden-base", status: "available", size: 100,
      volume_id: "v-backup-0003", description: "Golden base image checkpoint.",
      created_at: daysAgo(7), updated_at: daysAgo(7), metadata: { role: "golden" },
    },
    {
      id: "snap-archive-06", name: "media-archive", status: "available", size: 300,
      volume_id: "v-scratch-0004", description: "",
      created_at: daysAgo(18), updated_at: daysAgo(20), metadata: { quarter: "2026Q2" },
    },
  ];
}

/** Snapshot id lookup by name so specs never hardcode the synthetic ids. */
export const SNAP = {
  web: "web-data-snap",
  creating: "db-nightly",
  error: "scratch-failed",
  orphan: "legacy-orphan",
  dependent: "golden-base",
  archive: "media-archive",
} as const;

export const SNAP_IDS: Record<string, string> = Object.fromEntries(
  makeSnapshots().map((s) => [s.name, s.id]),
);
export const VOL_IDS: Record<string, string> = Object.fromEntries(
  makeSnapVolumes().map((v) => [v.name, v.id]),
);

/* --------------------------------- context -------------------------------- */

export interface SnapshotsMockCtx {
  snapshots: MockSnapshot[];
  volumes: MockSnapVolume[];
  /** snapshot-id → status queue advanced on each detail/poll read (transition). */
  statusQueues: Map<string, string[]>;
  /** volume-id → status queue for the create-volume-from-snapshot poll. */
  volumeQueues: Map<string, string[]>;
  /** Snapshot ids whose DELETE returns the dependent-volumes 400 (keep-the-row). */
  dependentIds: Set<string>;
  /** Artificial latency (ms) on the primary snapshots list read (loading state). */
  delayMs: number;
  /** Per-surface failure switches (flip then retry to assert recovery). */
  fail: { list: boolean };
  /** Recorded reads + writes. */
  calls: { snapshotList: number; volumeList: number };
  snapshotCreates: Array<Record<string, unknown>>;
  edits: Array<{ id: string; patch: Record<string, unknown> }>;
  deletes: string[];
  volumeCreates: Array<Record<string, unknown>>;
  /** id of the most recent volume created from a snapshot (deep-link target). */
  lastVolumeId: string | null;
}

export interface SnapshotsMockInit {
  snapshots?: MockSnapshot[];
  volumes?: MockSnapVolume[];
  dependentIds?: string[];
  delayMs?: number;
  fail?: Partial<SnapshotsMockCtx["fail"]>;
  /**
   * Flip every `creating` row to `available` on a LATER list read, for the
   * auto-refresh transition test. Opt-in: the queue advances on every read of
   * `/snapshots/detail`, and the Overview counts each resource type with that
   * resource's own list hook, so a spec that enters through `/` spends the
   * queue's first entry before the list page renders and the row it expects as
   * "Creating" is already "Available". Defaulting this off keeps the progress
   * chip stable; a test that wants the flip asks for it.
   */
  transitionCreating?: boolean;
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
 * resolves the cinder proxy base, and seed the non-secret session snapshot in
 * sessionStorage so `useScope()` resolves a projectId and the screen renders.
 */
export async function seedSnapshotsEnv(page: Page, region = REGION) {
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

export async function installSnapshotsMock(
  page: Page,
  init: SnapshotsMockInit = {},
): Promise<SnapshotsMockCtx> {
  const ctx: SnapshotsMockCtx = {
    snapshots: init.snapshots ?? makeSnapshots(),
    volumes: init.volumes ?? makeSnapVolumes(),
    statusQueues: new Map(),
    volumeQueues: new Map(),
    dependentIds: new Set(init.dependentIds ?? ["snap-dep-05"]),
    delayMs: init.delayMs ?? 0,
    fail: { list: false, ...init.fail },
    calls: { snapshotList: 0, volumeList: 0 },
    snapshotCreates: [],
    edits: [],
    deletes: [],
    volumeCreates: [],
    lastVolumeId: null,
  };

  // Seed the per-id transition queue for the `creating` row so it flips to
  // `available` on a later list read (drives the auto-refresh transition test).
  // Opt-in — see `SnapshotsMockInit.transitionCreating`.
  if (init.transitionCreating) {
    for (const s of ctx.snapshots) {
      if (s.status === "creating") ctx.statusQueues.set(s.id, ["creating", "available"]);
    }
  }

  await seedSnapshotsEnv(page);

  // Catch-alls (lowest precedence): unmocked calls 404 instead of hanging.
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  // A GET this fixture does not model answers with an empty collection rather
  // than 404: a spec entering through `/` transits the Overview, which counts
  // every resource type with that resource's own list hook, and each 404 there
  // becomes a console error that `expect(errors).toHaveLength(0)` catches. Same
  // fallback the backups, keypairs, networks and server-groups fixtures already
  // use; writes keep their 404.
  await page.route("**/api/openstack/**", (route) => quietUnmodeledOpenstack(route));

  // Skyline sidebar-count surfaces — succeed quietly so the shell has 0 errors.
  await page.route("**/api/v1/extension/servers**", (route) => json(route, { servers: [] }));
  await page.route("**/api/v1/extension/volumes", (route) => json(route, { count: ctx.volumes.length, volumes: [] }));
  await page.route("**/api/v1/extension/volume_snapshots", (route) => json(route, { count: ctx.snapshots.length, volume_snapshots: [] }));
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

    // GET .../nova/.../servers/detail — the Create-picker's best-effort
    // attached-SERVER-NAME join (`listServers()` in use-snapshots.ts, direct to
    // Nova, independent of the Cinder reads below). No fixture scenario asserts
    // a resolved server name today (the picker labels by VOLUME name), so an
    // empty list is a faithful, side-effect-free stand-in — this only needs to
    // succeed instead of 404ing (which otherwise logs a console error on every
    // list read and makes "no console errors" specs flaky/false-negative).
    if (path.includes("/nova/") && method === "GET" && /\/servers\/detail$/.test(path)) {
      return json(route, { servers: [] });
    }

    // Anything outside Cinder is a service this harness does not model. A READ
    // answers quietly rather than 404 — see the fallthrough at the end of this
    // dispatcher for why — while a write keeps its 404.
    if (!path.includes("/cinder/")) return quietUnmodeledOpenstack(route);

    /* ----------------------------- SNAPSHOTS ------------------------------ */

    // GET /snapshots/detail  (list — advances every transition queue)
    if (method === "GET" && /\/snapshots\/detail$/.test(path)) {
      ctx.calls.snapshotList += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.list) return json(route, { computeFault: { message: "boom" } }, 503);
      const volId = url.searchParams.get("volume_id");
      const rows = ctx.snapshots
        .filter((s) => !volId || s.volume_id === volId)
        .map((s) => {
          const next = advance(ctx.statusQueues, s.id, s.status);
          s.status = next;
          return s;
        });
      return json(route, { snapshots: rows });
    }

    // POST /snapshots  (create — records force; settles to available on poll)
    if (method === "POST" && /\/snapshots$/.test(path)) {
      let body: Record<string, unknown> | null = null;
      try { body = req.postDataJSON() as Record<string, unknown>; } catch { /* ignore */ }
      const snap = (body?.snapshot ?? {}) as Record<string, unknown>;
      ctx.snapshotCreates.push(snap);
      const id = uid("snap-new");
      const created: MockSnapshot = {
        id,
        name: (snap.name as string) || id,
        status: "creating",
        size: 1,
        volume_id: (snap.volume_id as string) ?? "",
        description: (snap.description as string) ?? null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        metadata: {},
      };
      ctx.snapshots.push(created);
      // First create-poll read settles to available (fast, deterministic).
      ctx.statusQueues.set(id, ["available"]);
      return json(route, { snapshot: created }, 202);
    }

    // GET /snapshots/{id}  (create poll — advances this id's queue)
    const snapIdMatch = path.match(/\/snapshots\/([^/]+)$/);
    if (snapIdMatch && method === "GET") {
      const id = decodeURIComponent(snapIdMatch[1]);
      const s = ctx.snapshots.find((x) => x.id === id);
      if (!s) return json(route, { itemNotFound: { message: "not found" } }, 404);
      s.status = advance(ctx.statusQueues, id, s.status);
      return json(route, { snapshot: s });
    }

    // PUT /snapshots/{id}  (edit name/description — synchronous 200)
    if (snapIdMatch && method === "PUT") {
      const id = decodeURIComponent(snapIdMatch[1]);
      let body: Record<string, unknown> | null = null;
      try { body = req.postDataJSON() as Record<string, unknown>; } catch { /* ignore */ }
      const patch = (body?.snapshot ?? {}) as Record<string, unknown>;
      ctx.edits.push({ id, patch });
      const s = ctx.snapshots.find((x) => x.id === id);
      if (s) {
        if (typeof patch.name === "string") s.name = patch.name;
        if (typeof patch.description === "string") s.description = patch.description;
      }
      return json(route, { snapshot: s ?? {} });
    }

    // DELETE /snapshots/{id}  (dependent-volumes 400 keeps the row)
    if (snapIdMatch && method === "DELETE") {
      const id = decodeURIComponent(snapIdMatch[1]);
      ctx.deletes.push(id);
      if (ctx.dependentIds.has(id)) {
        return json(route, { badRequest: { message: DEPENDENT_400_MESSAGE, code: 400 } }, 400);
      }
      const i = ctx.snapshots.findIndex((x) => x.id === id);
      if (i >= 0) ctx.snapshots.splice(i, 1);
      return route.fulfill({ status: 202, body: "" });
    }

    /* ------------------------------ VOLUMES ------------------------------- */

    // GET /volumes/detail  (source-volume name JOIN + create picker candidates)
    if (method === "GET" && /\/volumes\/detail$/.test(path)) {
      ctx.calls.volumeList += 1;
      const wantAvailable = url.searchParams.get("status") === "available";
      const vols = wantAvailable ? ctx.volumes.filter((v) => v.status === "available") : ctx.volumes;
      return json(route, { volumes: vols });
    }

    // POST /volumes  (create-volume-from-snapshot — records snapshot_id+size+name)
    if (method === "POST" && /\/volumes$/.test(path)) {
      let body: Record<string, unknown> | null = null;
      try { body = req.postDataJSON() as Record<string, unknown>; } catch { /* ignore */ }
      const vol = (body?.volume ?? {}) as Record<string, unknown>;
      ctx.volumeCreates.push(vol);
      const id = uid("v-new");
      ctx.lastVolumeId = id;
      const created: MockSnapVolume = {
        id,
        name: (vol.name as string) || id,
        status: "creating",
        size: Number(vol.size) || 1,
        attachments: [],
        volume_type: "SSD · general",
        bootable: "false",
        encrypted: false,
        multiattach: false,
        availability_zone: "eu1-a",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        snapshot_id: (vol.snapshot_id as string) ?? null,
        source_volid: null,
        description: null,
        metadata: {},
      };
      ctx.volumes.push(created);
      ctx.volumeQueues.set(id, ["available"]); // settle on the first poll read
      return json(route, { volume: created });
    }

    // GET /volumes/{id}  (create-volume poll + the deep-link target detail read)
    const volIdMatch = path.match(/\/volumes\/([^/]+)$/);
    if (volIdMatch && method === "GET") {
      const id = decodeURIComponent(volIdMatch[1]);
      const v = ctx.volumes.find((x) => x.id === id);
      if (!v) return json(route, { itemNotFound: { message: "not found" } }, 404);
      v.status = advance(ctx.volumeQueues, id, v.status);
      return json(route, { volume: v });
    }

    // Anything this harness does not model. A READ answers quietly rather than
    // 404 — a spec entering through `/` transits the Overview, which counts
    // every resource type with that resource's own list hook, and each 404
    // there becomes a console error `expect(errors).toHaveLength(0)` catches.
    // Writes keep their 404: a fixture that does not model a write must not
    // pretend it succeeded.
    return quietUnmodeledOpenstack(route);
  });

  // Overview Networks count: reads direct Neutron, not Prometheus. This harness
  // only exercises Snapshots; transiting through "/" (sidebar nav) needs a quiet
  // response so the shell has 0 console errors.
  // Registered LAST — Playwright tries the most-recently-registered route
  // first, so this must win over the broader `**/api/openstack/**`
  // dispatcher above.
  await page.route("**/api/openstack/*/neutron/v2.0/networks", (route) =>
    json(route, { networks: [] }),
  );

  return ctx;
}
