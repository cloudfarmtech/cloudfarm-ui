/**
 * Playwright route interception for the Managed Database (Trove) LIST screen
 * (`/databases`). Read-paths only — the two GETs `useDatabaseList` issues.
 *
 * Endpoints (see `src/lib/openstack/trove.ts`):
 *   GET /trove/v1.0/{project}/instances/detail  → the collection read
 *   GET /trove/v1.0/{project}/flavors           → the shared flavor catalogue
 *
 * `/instances/detail` MUST be matched before any `/instances/{id}` pattern —
 * "detail" is a legal id shape, so a naive `\/instances\/([^/]+)$` swallows it.
 *
 * The default flavor fixture has the shape that breaks a naive join: a
 * UUID-keyed flavor whose integer `id` is `null` and whose real identifier is
 * `str_id`. A join on `id` would render raw uuids in the Flavor column instead
 * of names.
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";
export const SESSION_PROJECT_ID = "proj-a-0001";

export const PRIMARY_ID = "7c2e19a4-6b03-4d18-91af-0e5c7b3d2a61";
export const REPLICA_ID = "b1f2a3c4-1111-4b1b-9c1a-111111111111";
export const STANDALONE_ID = "3d9e5f21-4c7a-4e88-b210-9a6f2c1d4e73";

export interface MockListInstance {
  id: string;
  name: string;
  status: string;
  operating_status?: string;
  datastore: { type: string; version: string; version_number?: string };
  flavor: { id: string };
  volume?: { size: number };
  addresses?: { address: string; type: string }[];
  hostname?: string;
  access?: { is_public?: boolean; allowed_cidrs?: string[] };
  replica_of?: { id: string };
  replicas?: { id: string }[];
  configuration?: { id: string; name: string };
  created: string;
}

export interface MockListFlavor {
  str_id: string;
  id: number | null;
  name: string;
  ram: number;
  vcpus: number;
}

/* ------------------------------- fixture data ------------------------------ */

export const FLAVOR_MEDIUM_STR_ID = "6b4c2e18-0a4d-4a9c-9b1e-3f0d5c7a1b22";
export const FLAVOR_SMALL_STR_ID = "9f1a7c33-58be-4d02-8e77-1c4b6a0d9e55";

export const READY_FLAVORS: MockListFlavor[] = [
  { str_id: FLAVOR_MEDIUM_STR_ID, id: null, name: "db.medium", ram: 8192, vcpus: 2 },
  { str_id: FLAVOR_SMALL_STR_ID, id: null, name: "db.small", ram: 4096, vcpus: 1 },
];

/** A settled primary: both status chips populated. */
export function primaryInstance(over: Partial<MockListInstance> = {}): MockListInstance {
  return {
    id: PRIMARY_ID,
    name: "db-primary-eu",
    status: "ACTIVE",
    operating_status: "HEALTHY",
    datastore: { type: "MariaDB", version: "11.4" },
    flavor: { id: FLAVOR_MEDIUM_STR_ID },
    volume: { size: 100 },
    addresses: [{ address: "10.20.4.31", type: "private" }],
    access: { is_public: false, allowed_cidrs: ["10.20.0.0/16"] },
    replicas: [{ id: REPLICA_ID }],
    configuration: { id: "cfg-mariadb-prod-tuning", name: "mariadb-prod-tuning" },
    created: "2026-06-14T09:12:00Z",
    ...over,
  };
}

/** Mid-transition: `operating_status` is blank for the WHOLE transition, so
 *  this row must render ONE chip, never a placeholder second one. */
export function buildingReplica(over: Partial<MockListInstance> = {}): MockListInstance {
  return {
    id: REPLICA_ID,
    name: "db-replica-eu-1",
    status: "BUILD",
    operating_status: "",
    datastore: { type: "MariaDB", version: "11.4" },
    flavor: { id: FLAVOR_MEDIUM_STR_ID },
    volume: { size: 100 },
    addresses: [{ address: "10.20.4.32", type: "private" }],
    replica_of: { id: PRIMARY_ID },
    created: "2026-06-14T10:03:00Z",
    ...over,
  };
}

/** Public, standalone, on the smaller flavor. */
export function publicStandalone(over: Partial<MockListInstance> = {}): MockListInstance {
  return {
    id: STANDALONE_ID,
    name: "analytics-eu",
    status: "ERROR",
    operating_status: "ERROR",
    datastore: { type: "MariaDB", version: "10.6" },
    flavor: { id: FLAVOR_SMALL_STR_ID },
    volume: { size: 20 },
    addresses: [{ address: "10.20.4.44", type: "public" }],
    access: { is_public: true },
    created: "2026-04-14T13:00:00Z",
    ...over,
  };
}

export function readyInstances(): MockListInstance[] {
  return [primaryInstance(), buildingReplica(), publicStandalone()];
}

/* ---------------------------------- wiring --------------------------------- */

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}
function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface DatabaseListMockInit {
  instances?: MockListInstance[];
  flavors?: MockListFlavor[];
  region?: string;
  sessionProjectId?: string;
  /** Delay (ms) before the collection read resolves — drives the loading state. */
  delayMs?: number;
  /** Collection read fails — drives the list load-error state. */
  fail?: { status: number; body: unknown };
  /** Flavor catalogue read fails — the list must still render, with raw ids
   *  in the Flavor column (the hook's deliberate degrade). */
  failFlavors?: boolean;
}

async function seedListEnv(page: Page, opts: DatabaseListMockInit) {
  const region = opts.region ?? REGION;
  const projectId = opts.sessionProjectId ?? SESSION_PROJECT_ID;
  await page.addInitScript(
    ([r, pid]) => {
      const base = `/api/openstack/${r}`;
      window.localStorage.setItem("cloudfarm.region", r as string);
      const catalog: Record<string, string> = {
        nova: `${base}/nova`,
        glance: `${base}/glance`,
        neutron: `${base}/neutron`,
        cinder: `${base}/cinder`,
        keystone: `${base}/keystone`,
        trove: `${base}/trove`,
      };
      window.localStorage.setItem("cloudfarm.catalog", JSON.stringify(catalog));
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
    [region, projectId] as const,
  );
}

async function installShellStubs(page: Page) {
  await page.route("**/api/v1/extension/servers**", (route) => json(route, { servers: [] }));
  await page.route("**/api/v1/extension/volumes", (route) => json(route, { count: 0, volumes: [] }));
  await page.route("**/api/v1/extension/volume_snapshots", (route) => json(route, { count: 0, volume_snapshots: [] }));
  await page.route("**/api/v1/contrib/regions", (route) => json(route, [REGION]));
  // The Databases list resolves its Flavor column against the NOVA catalogue (a
  // Trove flavor is a Nova flavor), which reads the family taxonomy beside it.
  // Empty rather than 404: the cell then stays plain text and the console stays
  // clean.
  await page.route("**/api/v1/setting/flavor_families", (route) => json(route, { key: "flavor_families", value: [] }));
  await page.route("**/api/v1/query**", (route) =>
    json(route, {
      status: "success",
      data: { resultType: "vector", result: [{ metric: {}, value: [1_718_900_000, "1"] as [number, string] }] },
    }),
  );
}

/**
 * Handle returned by `installDatabaseListMock`. `fail` is MUTABLE so a
 * test can recover the backend mid-run and assert that Retry re-requests —
 * a one-shot failure would be silently absorbed by the query client's
 * `retry: 1`, which is exactly the trap this shape avoids (same pattern as
 * `mock-backups.ts`).
 */
export interface DatabaseListMockCtx {
  instances: MockListInstance[];
  fail: { list: boolean; flavors: boolean };
  calls: { list: number; flavors: number };
}

export async function installDatabaseListMock(
  page: Page,
  init: DatabaseListMockInit = {},
): Promise<DatabaseListMockCtx> {
  const instances = init.instances ?? readyInstances();
  const flavors = init.flavors ?? READY_FLAVORS;
  const ctx: DatabaseListMockCtx = {
    instances,
    fail: { list: !!init.fail, flavors: !!init.failFlavors },
    calls: { list: 0, flavors: 0 },
  };

  await seedListEnv(page, init);

  // Quiet catch-alls first (later, more-specific routes win in Playwright).
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 200));
  await installShellStubs(page);

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const path = new URL(req.url()).pathname;

    if (!/\/trove\/v1\.0\//.test(path)) return json(route, {}, 200);

    /* ---- the collection read — MUST precede any /instances/{id} match ---- */
    if (method === "GET" && path.endsWith("/instances/detail")) {
      ctx.calls.list++;
      if (init.delayMs) await sleep(init.delayMs);
      if (ctx.fail.list) {
        const f = init.fail ?? {
          status: 503,
          body: { badRequest: { message: "Service unavailable.", code: 503 } },
        };
        return json(route, f.body, f.status);
      }
      // Single page: the fixtures are all well under the 20-row cap, so no
      // `links.next` is emitted and `listInstances()` stops after one call.
      // The marker loop itself is unit-tested in trove.instances.test.ts.
      return json(route, { instances: ctx.instances });
    }

    /* ---- the shared flavor catalogue ---- */
    if (method === "GET" && path.endsWith("/flavors")) {
      ctx.calls.flavors++;
      if (ctx.fail.flavors) {
        return json(route, { badRequest: { message: "Flavor list unavailable.", code: 500 } }, 500);
      }
      return json(route, { flavors });
    }

    return json(route, {}, 200);
  });

  return ctx;
}
