/**
 * Playwright route interception for the Trove backup list (`/database-backups`).
 * STATEFUL: a create adds a row at `NEW`, a delete removes the backup and its
 * incremental descendants (Trove's cascade), so a journey reads back what it
 * wrote.
 *
 * Endpoints (see `src/lib/openstack/trove.ts`):
 *   GET    /trove/v1.0/{p}/backups            collection (single page here)
 *   POST   /trove/v1.0/{p}/backups            create → 202
 *   DELETE /trove/v1.0/{p}/backups/{id}       delete → 202, cascades
 *   GET    /trove/v1.0/{p}/instances/detail   database names + create picker
 *
 * Trove emits NAIVE datetimes (no `Z`); the fixture keeps that shape.
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";
const PROJECT_ID = "proj-a-0001";

export interface MockTroveBackup {
  id: string;
  name: string;
  description?: string | null;
  status: string;
  size?: number | null;
  created: string;
  updated?: string;
  parent_id?: string | null;
  instance_id: string | null;
  locationRef?: string | null;
  datastore?: { type: string; version: string; version_id?: string };
}

export const DB_BACKUPS_APPDB = "db-0000-appdb";
export const DB_BUSY = "db-0000-reports";
export const DB_GONE = "db-0000-deleted";

const MARIADB = { type: "MariaDB", version: "11.4", version_id: "dsv-114" };
const PG = { type: "PostgreSQL", version: "17", version_id: "dsv-pg17" };

export function readyBackups(): MockTroveBackup[] {
  return [
    {
      id: "bk-0001-appdb-full",
      name: "appdb-nightly",
      description: "Nightly full backup",
      status: "COMPLETED",
      size: 1.42,
      created: "2025-01-15T03:00:00",
      updated: "2025-01-15T03:02:00",
      parent_id: null,
      instance_id: DB_BACKUPS_APPDB,
      locationRef: "https://swift.example/v1/AUTH_p/database_backups/bk-0001.xbstream.gz.enc",
      datastore: MARIADB,
    },
    {
      id: "bk-0002-appdb-incr",
      name: "appdb-hourly",
      status: "COMPLETED",
      size: 1.44,
      created: "2025-01-15T04:00:00",
      updated: "2025-01-15T04:00:40",
      parent_id: "bk-0001-appdb-full",
      instance_id: DB_BACKUPS_APPDB,
      datastore: MARIADB,
    },
    {
      id: "bk-0003-reports-running",
      name: "reports-now",
      status: "BUILDING",
      size: null,
      // Recent, so the running-delete refusal applies.
      created: new Date(Date.now() - 5 * 60_000).toISOString().replace(/\.\d+Z$/, ""),
      instance_id: DB_BUSY,
      datastore: PG,
    },
    {
      id: "bk-0004-legacy",
      name: "legacy-before-decommission",
      status: "COMPLETED",
      size: 0.35,
      created: "2025-01-01T12:00:00",
      instance_id: DB_GONE,
      datastore: PG,
    },
  ];
}

function readyInstances() {
  return [
    { id: DB_BACKUPS_APPDB, name: "appdb", status: "ACTIVE", datastore: { type: "mariadb", version: "11.4" } },
    { id: DB_BUSY, name: "reports", status: "BACKUP", datastore: { type: "postgresql", version: "17" } },
  ];
}

export interface DatabaseBackupsMockInit {
  backups?: MockTroveBackup[];
  delayMs?: number;
  /** Collection read fails — drives the list load-error state. */
  fail?: { status: number; body: unknown };
  /** `POST /backups` is refused with this status and body. */
  createFail?: { status: number; body: unknown };
  /** Collection reads a deleted backup survives after its 202 — Trove deletes
   *  in the background, with no status change. */
  deleteLagReads?: number;
}

export interface DatabaseBackupsMockCtx {
  backups: MockTroveBackup[];
  posts: unknown[];
  deletes: string[];
}

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

async function seedEnv(page: Page) {
  await page.addInitScript(
    ([r, pid]) => {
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
          trove: `${base}/trove`,
        }),
      );
      const session = {
        region: r,
        exp: Math.floor(Date.now() / 1000) + 60 * 60,
        user: { id: "u-1001", name: "john", domain: { id: "default", name: "Default" } },
        project: { id: pid, name: "Platform Team", domain: { id: "default", name: "Default" } },
        projects: [{ id: pid, name: "Platform Team", enabled: true, domain_id: "default", description: "Primary" }],
        defaultProjectId: pid,
        roles: ["member"],
      };
      window.sessionStorage.setItem("cloudfarm.session", JSON.stringify(session));
    },
    [REGION, PROJECT_ID] as const,
  );
}

/** Trove's cascade: the backup and every incremental descendant, recursively. */
function withDescendants(all: MockTroveBackup[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const b of all) {
      if (b.parent_id && out.has(b.parent_id) && !out.has(b.id)) {
        out.add(b.id);
        grew = true;
      }
    }
  }
  return out;
}

export async function installDatabaseBackupsMock(
  page: Page,
  init: DatabaseBackupsMockInit = {},
): Promise<DatabaseBackupsMockCtx> {
  const ctx: DatabaseBackupsMockCtx = { backups: init.backups ?? readyBackups(), posts: [], deletes: [] };

  await seedEnv(page);
  let lagging: { backup: MockTroveBackup; reads: number }[] = [];

  // Quiet catch-alls first (later, more-specific routes win in Playwright).
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 200));
  await page.route("**/api/v1/contrib/regions", (route) => json(route, [REGION]));

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (!/\/trove\/v1\.0\//.test(path)) return json(route, {}, 200);
    const method = req.method();

    if (method === "GET" && path.endsWith("/backups")) {
      if (init.delayMs) await new Promise((r) => setTimeout(r, init.delayMs));
      if (init.fail) return json(route, init.fail.body, init.fail.status);
      const listed = [...ctx.backups, ...lagging.map((l) => l.backup)];
      for (const l of lagging) l.reads--;
      lagging = lagging.filter((l) => l.reads > 0);
      return json(route, { backups: listed });
    }

    if (method === "POST" && path.endsWith("/backups")) {
      const body = req.postDataJSON() as { backup: { name: string; instance: string; description?: string } };
      ctx.posts.push(body);
      if (init.createFail) return json(route, init.createFail.body, init.createFail.status);
      const created: MockTroveBackup = {
        id: `bk-new-${ctx.posts.length}`,
        name: body.backup.name,
        description: body.backup.description ?? null,
        status: "NEW",
        size: null,
        created: new Date().toISOString().replace(/\.\d+Z$/, ""),
        instance_id: body.backup.instance,
        datastore: MARIADB,
      };
      ctx.backups = [created, ...ctx.backups];
      return json(route, { backup: created }, 202);
    }

    const del = path.match(/\/backups\/([^/]+)$/);
    if (method === "DELETE" && del) {
      const id = decodeURIComponent(del[1]);
      ctx.deletes.push(id);
      const gone = withDescendants(ctx.backups, id);
      if (init.deleteLagReads) {
        for (const b of ctx.backups) if (gone.has(b.id)) lagging.push({ backup: b, reads: init.deleteLagReads });
      }
      ctx.backups = ctx.backups.filter((b) => !gone.has(b.id));
      return route.fulfill({ status: 202, body: "" });
    }

    if (method === "GET" && /\/instances(\/detail)?$/.test(path)) {
      return json(route, { instances: readyInstances() });
    }

    return json(route, {}, 200);
  });

  return ctx;
}
