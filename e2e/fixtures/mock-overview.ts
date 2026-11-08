/**
 * Playwright route interception for the post-login Overview's data layer.
 *
 * Two transports, both intercepted with `page.route` — no separate server is
 * stood up and no real backend is contacted. This composes with
 * `installSkylineMock` (login / switch_project) from `mock-skyline.ts`.
 *
 *  1. skyline (`/api/v1/...`) — the servers and volumes reads behind the
 *     Action Required list.
 *  2. the OpenStack proxy (`/api/openstack/<region>/<service>/...`) — every
 *     Resources row (each calls its resource's OWN list hook) and the three
 *     quota sets behind Usage and Limits.
 *
 * A catch-all on the proxy answers every unlisted collection with an empty
 * body carrying every collection key, so a row whose fixture data nobody
 * asserts on still renders "0 <Type>" instead of erroring. Specific routes are
 * registered AFTER it and therefore win.
 *
 * No Prometheus is involved: quota figures come from
 * `openstack quota list --compute/--volume/--network` and the load-balancer
 * count from the load-balancer list itself.
 */
import type { Page, Route } from "@playwright/test";

import { EMPTY_OPENSTACK_COLLECTIONS } from "./mock-openstack-quiet";
import { PROJECTS } from "./profiles";

/** Region every Overview fixture session/profile is scoped to (mirrors `mock-networks.ts`). */
const REGION = "eu1";

/** Non-secret session snapshot — mirrors `src/lib/auth.ts` `StoredSession`. */
export interface StoredSession {
  region: string;
  exp: number;
  user: { id: string; name: string; domain: { id: string; name: string } };
  project: { id: string; name: string; domain: { id: string; name: string } };
  projects: Array<{
    id: string;
    name: string;
    enabled: boolean;
    domain_id: string;
    description: string;
  }>;
  defaultProjectId: string;
}

/* --------------------------------- shapes --------------------------------- */

export interface MockServer {
  id: string;
  name: string;
  status: string;
}

export interface MockVolume {
  id: string;
  name: string;
  status: string;
  attachments: Array<Record<string, unknown>>;
}

/** Minimal Neutron network wire shape — the Overview count only reads `.length`. */
export interface MockNetwork {
  id: string;
  name: string;
  status: string;
  admin_state_up: boolean;
  shared: boolean;
  "router:external": boolean;
  subnets: string[];
  project_id: string;
}

export interface OverviewData {
  servers: MockServer[];
  volumes: MockVolume[];
  volumesCount: number;
  snapshotsCount: number;
  regions: string[];
  /**
   * Every network visible to the active project (owned + shared + external) —
   * the SAME set the Networks list renders. The Overview count is this
   * array's length, read via `GET /v2.0/networks` (direct Neutron, see
   * `installOverviewMock`'s network route below).
   */
  networks: MockNetwork[];
  /** Octavia load balancers — the Resources row counts this list directly. */
  loadBalancers: Array<{ id: string; name: string; operating_status: string; provisioning_status: string }>;
  /** `openstack quota list --compute` → nova `os-quota-sets/{p}/detail`. */
  computeQuota: Record<string, { in_use: number; limit: number; reserved: number }>;
  /** `openstack quota list --volume` → cinder `os-quota-sets/{p}?usage=True`. */
  volumeQuota: Record<string, { in_use: number; limit: number; reserved: number }>;
  /** `openstack quota list --network` → neutron `quotas/{p}/details.json`. */
  networkQuota: Record<string, { used: number; limit: number; reserved: number }>;
}

/* ------------------------------ fixture data ------------------------------ */

/**
 * Populated project: 5 VMs (2 running, 1 creating, 2 error), 5 volumes
 * (3 attached, 2 unattached), 3 networks (only ONE owned by the active project,
 * the other two a shared tenant network and the external `public` network owned
 * by a DIFFERENT project — proving the count reads the list's full RBAC-visible
 * set, not a project-owned-only filter), two load balancers and a full set of
 * usage/limit quotas. Names avoid OpenStack jargon so the no-jargon assertion
 * is meaningful. Counts are internally consistent with the quota sets.
 */
export const populatedOverview: OverviewData = {
  servers: [
    { id: "vm-1", name: "web-frontend", status: "ACTIVE" },
    { id: "vm-2", name: "api-gateway", status: "ACTIVE" },
    { id: "vm-3", name: "batch-runner", status: "BUILD" },
    { id: "vm-4", name: "legacy-db", status: "ERROR" },
    // No name — the row must fall back to the console's short-ID form.
    { id: "a3f9c21e-0000-4000-8000-000000000005", name: "", status: "ERROR" },
  ],
  volumes: [
    { id: "vol-1", name: "data-store-1", status: "in-use", attachments: [{ server_id: "vm-1" }] },
    { id: "vol-2", name: "data-store-2", status: "in-use", attachments: [{ server_id: "vm-2" }] },
    { id: "vol-3", name: "cache-vol", status: "in-use", attachments: [{ server_id: "vm-2" }] },
    { id: "vol-4", name: "scratch-disk-1", status: "available", attachments: [] },
    { id: "vol-5", name: "scratch-disk-2", status: "available", attachments: [] },
  ],
  volumesCount: 5,
  snapshotsCount: 4,
  regions: ["eu1", "nyc1", "sgp1"],
  networks: [
    {
      id: "net-1",
      name: "app-net",
      status: "ACTIVE",
      admin_state_up: true,
      shared: false,
      "router:external": false,
      subnets: ["sub-1"],
      project_id: PROJECTS.A.id,
    },
    {
      id: "net-2",
      name: "tenant-shared",
      status: "ACTIVE",
      admin_state_up: true,
      shared: true,
      "router:external": false,
      subnets: ["sub-2"],
      project_id: "proj-other-9999",
    },
    {
      id: "net-3",
      name: "public",
      status: "ACTIVE",
      admin_state_up: true,
      shared: true,
      "router:external": true,
      subnets: ["sub-3", "sub-4"],
      project_id: "proj-admin-0000",
    },
  ],
  loadBalancers: [
    { id: "lb-1", name: "edge", operating_status: "ONLINE", provisioning_status: "ACTIVE" },
    { id: "lb-2", name: "internal", operating_status: "ONLINE", provisioning_status: "ACTIVE" },
  ],
  // Counts stay internally consistent with the lists above: 5 instances,
  // 5 volumes, 3 networks. Floating IPs sits AT its ceiling so the pressure
  // sort has a deterministic first row.
  computeQuota: {
    instances: { in_use: 5, limit: 10, reserved: 0 },
    cores: { in_use: 8, limit: 40, reserved: 0 },
    ram: { in_use: 16_384, limit: 65_536, reserved: 0 },
    key_pairs: { in_use: 2, limit: 10, reserved: 0 },
    server_groups: { in_use: 1, limit: 10, reserved: 0 },
  },
  volumeQuota: {
    volumes: { in_use: 5, limit: 20, reserved: 0 },
    snapshots: { in_use: 4, limit: 20, reserved: 0 },
    gigabytes: { in_use: 250, limit: 1000, reserved: 0 },
    backups: { in_use: 1, limit: 10, reserved: 0 },
    backup_gigabytes: { in_use: 40, limit: 500, reserved: 0 },
  },
  networkQuota: {
    network: { used: 3, limit: 15, reserved: 0 },
    subnet: { used: 4, limit: 15, reserved: 0 },
    port: { used: 9, limit: 50, reserved: 0 },
    router: { used: 1, limit: 10, reserved: 0 },
    floatingip: { used: 3, limit: 3, reserved: 0 },
    security_group: { used: 2, limit: 15, reserved: 0 },
    security_group_rule: { used: 12, limit: 100, reserved: 0 },
  },
};

/**
 * Empty project: every list is empty and every quota set is absent, so no rail
 * has a ceiling to draw against and Usage and Limits shows its empty copy.
 */
export const emptyOverview: OverviewData = {
  servers: [],
  volumes: [],
  volumesCount: 0,
  snapshotsCount: 0,
  regions: ["eu1", "nyc1", "sgp1"],
  networks: [],
  loadBalancers: [],
  computeQuota: {},
  volumeQuota: {},
  networkQuota: {},
};

/* --------------------------------- session -------------------------------- */

const DOMAIN = { id: "default", name: "Default" };
const USER = { id: "u-1001", name: "john", domain: DOMAIN };

/** A non-secret session snapshot (shape mirrors `auth.ts` `StoredSession`). */
export function storedSession(
  active: { id: string; name: string },
  projects: Array<{ id: string; name: string }>,
): StoredSession {
  return {
    region: "eu1",
    exp: Math.floor(Date.now() / 1000) + 60 * 60,
    user: USER,
    project: { id: active.id, name: active.name, domain: DOMAIN },
    projects: projects.map((p) => ({
      id: p.id,
      name: p.name,
      enabled: true,
      domain_id: DOMAIN.id,
      description: "Project",
    })),
    defaultProjectId: active.id,
  };
}

export const singleProjectSession = storedSession(PROJECTS.A, [PROJECTS.A]);
export const multiProjectSession = storedSession(PROJECTS.A, [PROJECTS.A, PROJECTS.B]);

const SESSION_KEY = "cloudfarm.session";

/**
 * Seed the non-secret session snapshot BEFORE any app script runs so `/` renders
 * the Overview instead of bouncing to `/login`. Conditional so a re-scope's
 * `persistSession` (which writes the new project) survives the full reload that
 * `ProjectSwitcher` triggers — the init script must not clobber it.
 */
export async function seedSession(page: Page, session: StoredSession) {
  await page.addInitScript(
    ([key, value]) => {
      if (!window.sessionStorage.getItem(key)) {
        window.sessionStorage.setItem(key, value);
      }
    },
    [SESSION_KEY, JSON.stringify(session)] as const,
  );
}

/**
 * Seed the OpenStack service catalog in localStorage so
 * `serviceBase("neutron")` resolves the proxy base the Overview's networks
 * count reads through (the same transport the Networks list uses; mirrors
 * `mock-networks.ts`'s `seedNetworksEnv`). A real login response
 * has no `endpoints` field in these e2e profile fixtures (`profiles.ts`), so
 * `persistSession` never overwrites this — it survives the login flow too.
 */
async function seedOpenstackCatalog(page: Page, region = REGION) {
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
          octavia: `${base}/octavia`,
          // The Resources panel has a row per resource type, so every service
          // behind one must resolve a base — an absent catalog entry makes
          // `serviceBase()` throw and that row read "Couldn't load".
          magnum: `${base}/magnum`,
          trove: `${base}/trove`,
          swift: `${base}/swift`,
          barbican: `${base}/barbican`,
        }),
      );
    },
    [region] as const,
  );
}

/* ------------------------------- mock context ----------------------------- */

export interface OverviewMockCtx {
  data: OverviewData;
  /** Project id stamped into every quota set's `id`. */
  projectId: string;
  /** Per-surface failure switches — flip live between actions to test retry. */
  fail: {
    servers: boolean;
    volumes: boolean;
    snapshots: boolean;
    regions: boolean;
    networks: boolean;
    loadBalancers: boolean;
    quota: boolean;
    /** One Resources row's list read — proves a row degrades on its own. */
    buckets: boolean;
  };
  /** Artificial latency (ms) applied to every handler — drives loading states. */
  delayMs: number;
  /** Recorded request URLs, for re-scope + refetch-on-retry assertions. */
  calls: {
    servers: string[];
    volumes: string[];
    snapshots: string[];
    regions: string[];
    quota: string[];
    networks: string[];
  };
}

export interface OverviewMockInit {
  data?: OverviewData;
  projectId?: string;
  fail?: Partial<OverviewMockCtx["fail"]>;
  delayMs?: number;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fulfillJson(route: Route, body: unknown, status = 200) {
  await route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

/**
 * Install all Overview data handlers on `page`. Returns a mutable context so a
 * spec can flip a `fail` switch (then click "Retry") and assert the refetch.
 */
export async function installOverviewMock(
  page: Page,
  init: OverviewMockInit = {},
): Promise<OverviewMockCtx> {
  const ctx: OverviewMockCtx = {
    data: init.data ?? populatedOverview,
    projectId: init.projectId ?? PROJECTS.A.id,
    fail: {
      servers: false,
      volumes: false,
      snapshots: false,
      regions: false,
      networks: false,
      loadBalancers: false,
      quota: false,
      buckets: false,
      ...init.fail,
    },
    delayMs: init.delayMs ?? 0,
    calls: { servers: [], volumes: [], snapshots: [], regions: [], quota: [], networks: [] },
  };

  await seedOpenstackCatalog(page);

  // Catch-all registered FIRST (lowest precedence): any unmocked /api/v1 call
  // 404s instead of hanging against the dev server's nonexistent backend.
  await page.route("**/api/v1/**", (route) =>
    route.fulfill({ status: 404, contentType: "application/json", body: "{}" }),
  );

  /* ---------------------- the OpenStack proxy catch-all -------------------
   * Registered here so the specific routes BELOW take precedence (Playwright
   * gives priority to the most recently registered match). Every Resources
   * row calls its resource's own list hook, and this answers all eighteen
   * with an empty collection unless a route below says otherwise — a row
   * nobody asserts on still renders "0 <Type>" rather than an error.
   *
   * The body is shared with every per-resource fixture that transits `/`
   * (fixtures/mock-openstack-quiet.ts), which explains its shape. */
  await page.route("**/api/openstack/**", async (route) => {
    await sleep(ctx.delayMs);
    await fulfillJson(route, EMPTY_OPENSTACK_COLLECTIONS);
  });

  // Direct Neutron read through the OpenStack proxy — the SAME query the
  // Networks list issues. No project/shared filter: every
  // network the fixture project can see (owned + shared + external).
  await page.route("**/api/openstack/*/neutron/v2.0/networks", async (route) => {
    ctx.calls.networks.push(route.request().url());
    await sleep(ctx.delayMs);
    if (ctx.fail.networks) return fulfillJson(route, {}, 500);
    await fulfillJson(route, { networks: ctx.data.networks });
  });

  await page.route("**/api/v1/extension/servers**", async (route) => {
    ctx.calls.servers.push(route.request().url());
    await sleep(ctx.delayMs);
    if (ctx.fail.servers) return fulfillJson(route, {}, 500);
    await fulfillJson(route, { servers: ctx.data.servers });
  });

  await page.route("**/api/v1/extension/volumes**", async (route) => {
    ctx.calls.volumes.push(route.request().url());
    await sleep(ctx.delayMs);
    if (ctx.fail.volumes) return fulfillJson(route, {}, 500);
    await fulfillJson(route, {
      count: ctx.data.volumesCount,
      volumes: ctx.data.volumes,
    });
  });

  await page.route("**/api/v1/extension/volume_snapshots", async (route) => {
    ctx.calls.snapshots.push(route.request().url());
    await sleep(ctx.delayMs);
    if (ctx.fail.snapshots) return fulfillJson(route, {}, 500);
    await fulfillJson(route, {
      count: ctx.data.snapshotsCount,
      volume_snapshots: Array.from({ length: ctx.data.snapshotsCount }, (_, i) => ({
        id: `snap-${i + 1}`,
      })),
    });
  });

  // The skyline flavor-family taxonomy. Any screen showing a Flavor column reads
  // it beside the Nova catalogue; empty is the honest answer for this fixture's
  // project (no families → no Category), and it keeps the catch-all's 404 out of
  // the console for the no-console-error smoke.
  await page.route("**/api/v1/setting/flavor_families", async (route) => {
    await fulfillJson(route, { key: "flavor_families", value: [] });
  });

  await page.route("**/api/v1/contrib/regions", async (route) => {
    ctx.calls.regions.push(route.request().url());
    await sleep(ctx.delayMs);
    if (ctx.fail.regions) return fulfillJson(route, {}, 500);
    await fulfillJson(route, ctx.data.regions);
  });

  /* ------------------------------- quota sets ----------------------------- *
   * `openstack quota list --compute / --volume / --network`. An EMPTY quota
   * set (the empty fixture) yields no rail with a ceiling, which is the
   * panel's empty state — not an error. */
  await page.route("**/api/openstack/*/nova/*/os-quota-sets/**", async (route) => {
    ctx.calls.quota.push(route.request().url());
    await sleep(ctx.delayMs);
    if (ctx.fail.quota) return fulfillJson(route, {}, 500);
    await fulfillJson(route, { quota_set: { id: ctx.projectId, ...ctx.data.computeQuota } });
  });

  await page.route("**/api/openstack/*/cinder/*/os-quota-sets/**", async (route) => {
    ctx.calls.quota.push(route.request().url());
    await sleep(ctx.delayMs);
    if (ctx.fail.quota) return fulfillJson(route, {}, 500);
    await fulfillJson(route, { quota_set: { id: ctx.projectId, ...ctx.data.volumeQuota } });
  });

  await page.route("**/api/openstack/*/neutron/*/quotas/*/details.json", async (route) => {
    ctx.calls.quota.push(route.request().url());
    await sleep(ctx.delayMs);
    if (ctx.fail.quota) return fulfillJson(route, {}, 500);
    await fulfillJson(route, { quota: ctx.data.networkQuota });
  });

  /* --------------------- lists the Resources rows assert on --------------- */
  await page.route("**/api/openstack/*/cinder/*/volumes/detail**", async (route) => {
    await sleep(ctx.delayMs);
    await fulfillJson(route, { volumes: ctx.data.volumes });
  });

  // Swift answers its container listing with a bare JSON ARRAY, so it cannot
  // be served by the all-keys object the catch-all returns.
  await page.route("**/api/openstack/*/swift/**", async (route) => {
    await sleep(ctx.delayMs);
    if (ctx.fail.buckets) return fulfillJson(route, {}, 500);
    await fulfillJson(route, []);
  });

  await page.route("**/api/openstack/*/octavia/*/lbaas/loadbalancers**", async (route) => {
    await sleep(ctx.delayMs);
    if (ctx.fail.loadBalancers) return fulfillJson(route, {}, 500);
    await fulfillJson(route, { loadbalancers: ctx.data.loadBalancers });
  });

  return ctx;
}
