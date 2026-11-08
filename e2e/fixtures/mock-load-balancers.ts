/**
 * Playwright route interception for the Load Balancers (Octavia) LIST screen
 * (`/load-balancers`) — list reads plus cascade DELETE only; the detail and
 * create screens have their own fixtures (`mock-load-balancer-detail.ts`,
 * `mock-load-balancers-create.ts`).
 *
 * Mirrors `mock-flavors.ts`'s direct-service shape, and adds one write:
 * cascade DELETE. The screen reads/writes
 * DIRECT to Octavia through the OpenStack proxy
 * (`/api/openstack/<region>/octavia/v2/lbaas/loadbalancers` + X-Auth-Token) —
 * there is NO skyline `/extension/*` surface for load balancers, and the
 * catalog key is `"octavia"` (skyline's service_mapping: raw Keystone
 * service_type "load-balancer" → catalog key "octavia" — see
 * `src/lib/openstack/catalog.ts`).
 *
 * Wire shapes mocked (verified against `src/lib/openstack/octavia.ts` /
 * `src/hooks/use-load-balancers.ts` / `src/hooks/use-load-balancer-actions.ts` /
 * `LoadBalancerListView.tsx`):
 *
 *   GET    /v2/lbaas/loadbalancers                    → { loadbalancers }
 *   DELETE /v2/lbaas/loadbalancers/{id}?cascade=true   → 202 | 404 | 409
 *
 * Octavia (WSME) error envelope: `{ faultstring, faultcode, debuginfo }` —
 * `src/lib/openstack/errors.ts` renders it verbatim as
 * "<faultstring> (HTTP <status>)".
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";

/* ---------------------------------- types --------------------------------- */

export interface MockLoadBalancer {
  id: string;
  name: string;
  operating_status: string;
  provisioning_status: string;
  vip_address: string;
  provider: string;
  created_at?: string;
  updated_at?: string;
  listeners: Array<{ id: string }>;
  pools: Array<{ id: string }>;
  availability_zone?: string | null;
}

export interface OctaviaFault {
  status: number;
  body: { faultstring: string; faultcode: "Client" | "Server"; debuginfo?: string | null };
}

/* ------------------------------ id directory ------------------------------- */
// Stable ids spanning the FULL dual-status matrix — one row per
// operating/provisioning combination worth asserting, plus the three PENDING_*
// verbs and a second provider for the Provider facet.

export const LB_IDS = {
  online: "lb-001-online",       // ONLINE / ACTIVE — the "everything healthy" baseline
  degraded: "lb-002-degraded",   // DEGRADED / ACTIVE — warning, not error
  draining: "lb-003-draining",   // DRAINING / ACTIVE — neutral, not warning/error
  noMonitor: "lb-004-nomon",     // NO_MONITOR / ACTIVE — neutral, never error
  offline: "lb-005-offline",     // OFFLINE / ACTIVE — neutral
  errorBoth: "lb-006-error",     // ERROR / ERROR — red on BOTH columns
  pendingCreate: "lb-007-pcreate", // */ PENDING_CREATE — verb "Creating"
  pendingUpdate: "lb-008-pupdate", // PENDING_UPDATE — verb "Updating"
  pendingDelete: "lb-009-pdelete", // PENDING_DELETE — verb "Deleting"
  ovn: "lb-010-ovn",             // ONLINE / ACTIVE, provider "ovn" (Provider facet)
} as const;

export const LB_NAME: Record<string, string> = {
  [LB_IDS.online]: "lb-prod-web",
  [LB_IDS.degraded]: "lb-api-degraded",
  [LB_IDS.draining]: "lb-batch-drain",
  [LB_IDS.noMonitor]: "lb-cache-nomon",
  [LB_IDS.offline]: "lb-idle-offline",
  [LB_IDS.errorBoth]: "lb-legacy-broken",
  [LB_IDS.pendingCreate]: "lb-new-edge",
  [LB_IDS.pendingUpdate]: "lb-checkout",
  [LB_IDS.pendingDelete]: "lb-old-dmz",
  [LB_IDS.ovn]: "lb-internal-ovn",
};

/* ------------------------------ list fixtures ----------------------------- */

export function defaultLoadBalancers(): MockLoadBalancer[] {
  return [
    {
      id: LB_IDS.online, name: LB_NAME[LB_IDS.online],
      operating_status: "ONLINE", provisioning_status: "ACTIVE",
      vip_address: "10.0.4.40", provider: "amphora",
      created_at: "2025-11-12T09:20:00Z",
      listeners: [{ id: "li-1" }, { id: "li-2" }], pools: [{ id: "po-1" }, { id: "po-2" }],
      availability_zone: "eu1-a",
    },
    {
      id: LB_IDS.degraded, name: LB_NAME[LB_IDS.degraded],
      operating_status: "DEGRADED", provisioning_status: "ACTIVE",
      vip_address: "10.0.6.18", provider: "amphora",
      created_at: "2026-01-18T11:40:00Z",
      listeners: [{ id: "li-3" }], pools: [{ id: "po-3" }, { id: "po-4" }, { id: "po-5" }],
      availability_zone: "eu1-b",
    },
    {
      id: LB_IDS.draining, name: LB_NAME[LB_IDS.draining],
      operating_status: "DRAINING", provisioning_status: "ACTIVE",
      vip_address: "10.0.7.21", provider: "amphora",
      created_at: "2026-04-14T13:00:00Z",
      listeners: [{ id: "li-4" }], pools: [{ id: "po-6" }],
      availability_zone: "eu1-c",
    },
    {
      id: LB_IDS.noMonitor, name: LB_NAME[LB_IDS.noMonitor],
      operating_status: "NO_MONITOR", provisioning_status: "ACTIVE",
      vip_address: "10.0.9.6", provider: "amphora",
      created_at: "2026-05-01T10:15:00Z",
      listeners: [{ id: "li-5" }], pools: [{ id: "po-7" }],
      availability_zone: "eu1-b",
    },
    {
      id: LB_IDS.offline, name: LB_NAME[LB_IDS.offline],
      operating_status: "OFFLINE", provisioning_status: "ACTIVE",
      vip_address: "10.0.3.99", provider: "amphora",
      created_at: "2025-07-02T08:00:00Z",
      listeners: [], pools: [],
      availability_zone: null,
    },
    {
      id: LB_IDS.errorBoth, name: LB_NAME[LB_IDS.errorBoth],
      operating_status: "ERROR", provisioning_status: "ERROR",
      vip_address: "10.0.3.5", provider: "amphora",
      created_at: "2025-08-21T19:45:00Z",
      listeners: [{ id: "li-6" }], pools: [],
      availability_zone: "eu1-c",
    },
    {
      id: LB_IDS.pendingCreate, name: LB_NAME[LB_IDS.pendingCreate],
      operating_status: "OFFLINE", provisioning_status: "PENDING_CREATE",
      vip_address: "10.0.4.52", provider: "amphora",
      created_at: "2026-06-30T07:55:00Z",
      updated_at: "2026-06-30T07:57:00Z",
      listeners: [], pools: [],
      availability_zone: "eu1-c",
    },
    {
      id: LB_IDS.pendingUpdate, name: LB_NAME[LB_IDS.pendingUpdate],
      operating_status: "ONLINE", provisioning_status: "PENDING_UPDATE",
      vip_address: "10.0.4.44", provider: "amphora",
      created_at: "2026-03-09T16:30:00Z",
      updated_at: "2026-03-09T16:32:00Z",
      listeners: [{ id: "li-7" }, { id: "li-8" }, { id: "li-9" }], pools: [{ id: "po-8" }, { id: "po-9" }],
      availability_zone: "eu1-a",
    },
    {
      id: LB_IDS.pendingDelete, name: LB_NAME[LB_IDS.pendingDelete],
      operating_status: "OFFLINE", provisioning_status: "PENDING_DELETE",
      vip_address: "10.0.3.8", provider: "amphora",
      created_at: "2025-09-30T12:00:00Z",
      updated_at: "2025-09-30T12:02:00Z",
      listeners: [{ id: "li-10" }], pools: [{ id: "po-10" }],
      availability_zone: "eu1-c",
    },
    {
      id: LB_IDS.ovn, name: LB_NAME[LB_IDS.ovn],
      operating_status: "ONLINE", provisioning_status: "ACTIVE",
      vip_address: "10.0.8.9", provider: "ovn",
      created_at: "2026-02-22T08:10:00Z",
      listeners: [{ id: "li-11" }], pools: [{ id: "po-11" }],
      availability_zone: "eu1-a",
    },
  ];
}

/** A single ACTIVE row — the minimal "one healthy LB" fixture used by the
 *  single-delete lifecycle test. */
export function oneActiveLoadBalancer(): MockLoadBalancer[] {
  return [defaultLoadBalancers()[0]];
}

/** Octavia (WSME) fault bodies. */
export const OCTAVIA_FAULTS = {
  serviceUnavailable: {
    status: 503,
    body: { faultstring: "The load balancer service is currently unavailable. Please try again later.", faultcode: "Server" as const },
  },
  notFound: {
    status: 404,
    body: { faultstring: "Load Balancer collection could not be found.", faultcode: "Client" as const },
  },
  stillProvisioning: {
    status: 409,
    body: { faultstring: "Load Balancer lb-old-dmz is immutable and cannot be updated.", faultcode: "Client" as const },
  },
  deleteNotFound: {
    status: 404,
    body: { faultstring: "Load Balancer lb-legacy-broken could not be found.", faultcode: "Client" as const },
  },
} satisfies Record<string, OctaviaFault>;

/* --------------------------------- helpers -------------------------------- */

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

/**
 * Seed the service catalog + session snapshot so
 * `serviceBase("octavia")` resolves the Octavia proxy base and `useScope()`
 * resolves the active project + region. Mirrors `seedFlavorsEnv`/`seedFipsEnv`.
 *
 * `includeOctavia: false` drives the catalog-missing precondition —
 * `serviceBase("octavia")` throws synchronously inside the query, which is the
 * ONLY way to reach that branch (Octavia absent from the service catalog).
 */
export async function seedLoadBalancersEnv(
  page: Page,
  opts: { region?: string; includeOctavia?: boolean } = {},
) {
  const region = opts.region ?? REGION;
  const includeOctavia = opts.includeOctavia ?? true;
  await page.addInitScript(
    ([r, incl]) => {
      const base = `/api/openstack/${r}`;
      window.localStorage.setItem("cloudfarm.region", r as string);
      const catalog: Record<string, string> = {
        nova: `${base}/nova`,
        glance: `${base}/glance`,
        neutron: `${base}/neutron`,
        cinder: `${base}/cinder`,
        keystone: `${base}/keystone`,
      };
      if (incl) catalog.octavia = `${base}/octavia`;
      window.localStorage.setItem("cloudfarm.catalog", JSON.stringify(catalog));
      const session = {
        region: r,
        exp: Math.floor(Date.now() / 1000) + 60 * 60,
        user: { id: "u-1001", name: "john", domain: { id: "default", name: "Default" } },
        project: { id: "proj-a-0001", name: "Platform Team", domain: { id: "default", name: "Default" } },
        projects: [{ id: "proj-a-0001", name: "Platform Team", enabled: true, domain_id: "default", description: "Primary" }],
        defaultProjectId: "proj-a-0001",
        roles: ["member"],
      };
      window.sessionStorage.setItem("cloudfarm.session", JSON.stringify(session));
    },
    [region, includeOctavia] as const,
  );
}

/** Quiet stubs for the console-shell sidebar count surfaces. */
async function installShellStubs(page: Page) {
  await page.route("**/api/v1/extension/servers**", (route) => json(route, { servers: [] }));
  await page.route("**/api/v1/extension/volumes", (route) => json(route, { count: 0, volumes: [] }));
  await page.route("**/api/v1/extension/volume_snapshots", (route) => json(route, { count: 0, volume_snapshots: [] }));
  await page.route("**/api/v1/contrib/regions", (route) => json(route, [REGION]));
  await page.route("**/api/v1/query**", (route) =>
    json(route, { status: "success", data: { resultType: "vector", result: [{ metric: {}, value: [1_718_900_000, "1"] as [number, string] }] } }),
  );
}

/* --------------------------------- harness -------------------------------- */

export interface LbMockCtx {
  /** Mutable — the currently seeded list. A test can mutate this in place
   *  between actions to script sequential list reads (e.g. the delete
   *  lifecycle: ACTIVE → PENDING_DELETE → gone). */
  lbs: MockLoadBalancer[];
  delayMs: number;
  fail: {
    /** When set, EVERY list GET returns this Octavia fault. */
    list: OctaviaFault | null;
    /** When true, the list GET returns a plain 401 (session-expiry path —
     *  never surfaced as an error card, see api.ts `handleSessionExpired`). */
    listUnauthorized: boolean;
    /** id → fault the next DELETE of that id returns (instead of 202). */
    deleteFaults: Map<string, OctaviaFault>;
  };
  calls: {
    list: number;
    /** Each DELETE call: the id + whether `?cascade=true` was present. */
    deletes: Array<{ id: string; cascade: boolean }>;
  };
}

export interface LbMockInit {
  lbs?: MockLoadBalancer[];
  delayMs?: number;
  region?: string;
  /** Drives the catalog-missing precondition (see `seedLoadBalancersEnv`). */
  includeOctavia?: boolean;
  fail?: {
    list?: OctaviaFault | null;
    listUnauthorized?: boolean;
    deleteFaults?: Map<string, OctaviaFault>;
  };
}

export async function installLoadBalancersMock(
  page: Page,
  init: LbMockInit = {},
): Promise<LbMockCtx> {
  const ctx: LbMockCtx = {
    lbs: init.lbs ?? defaultLoadBalancers(),
    delayMs: init.delayMs ?? 0,
    fail: {
      list: init.fail?.list ?? null,
      listUnauthorized: init.fail?.listUnauthorized ?? false,
      deleteFaults: init.fail?.deleteFaults ?? new Map(),
    },
    calls: { list: 0, deletes: [] },
  };

  await seedLoadBalancersEnv(page, { region: init.region, includeOctavia: init.includeOctavia });

  // Quiet catch-alls first (later, more-specific routes win in Playwright).
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 200));
  await installShellStubs(page);

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;

    // GET /v2/lbaas/loadbalancers — the list read.
    if (method === "GET" && /\/octavia\/v2\/lbaas\/loadbalancers$/.test(path)) {
      ctx.calls.list += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.listUnauthorized) {
        return json(route, { faultstring: "The request you have made requires authentication.", faultcode: "Client" }, 401);
      }
      if (ctx.fail.list) {
        return json(route, ctx.fail.list.body, ctx.fail.list.status);
      }
      return json(route, { loadbalancers: ctx.lbs });
    }

    // DELETE /v2/lbaas/loadbalancers/{id}?cascade=true — cascade delete.
    const deleteMatch = /\/octavia\/v2\/lbaas\/loadbalancers\/([^/?]+)$/.exec(path);
    if (method === "DELETE" && deleteMatch) {
      const id = deleteMatch[1];
      const cascade = url.searchParams.get("cascade") === "true";
      ctx.calls.deletes.push({ id, cascade });
      const fault = ctx.fail.deleteFaults.get(id);
      if (fault) {
        return json(route, fault.body, fault.status);
      }
      // 202 Accepted, empty body (Octavia tears the tree down async).
      return route.fulfill({ status: 202, contentType: "application/json", body: "{}" });
    }

    // Everything else on the OpenStack proxy → a quiet empty 200.
    return json(route, {}, 200);
  });

  return ctx;
}
