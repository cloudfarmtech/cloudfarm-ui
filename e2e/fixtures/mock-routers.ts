/**
 * Playwright route interception for the Routers (Neutron L3) section —
 * LIST + create-modal + DETAIL (manage / teardown).
 *
 * Mirrors `mock-networks.ts`. The Routers screens read DIRECT from Neutron
 * through the OpenStack proxy (`/api/openstack/<region>/neutron/v2.0/...` +
 * X-Auth-Token), with the ONE sanctioned skyline read for the interface ports
 * (`GET /extension/ports?device_id={id}`). So this fixture intercepts the proxy
 * and the single skyline ports surface, and leaves the sidebar-count surfaces as
 * quiet stubs.
 *
 * Transport mocked (mirrors use-routers / use-router-actions /
 * use-router-detail / use-router-detail-actions / use-create-router and
 * src/lib/openstack/neutron.ts):
 *
 *   NEUTRON (direct, proxy `/api/openstack/<region>/neutron/v2.0`)
 *     GET    /routers                         → { routers }     (LIST primary)
 *     GET    /routers/{id}                    → { router }      (DETAIL primary)
 *     GET    /networks?router:external=true   → { networks }    (gw name map + picker)
 *     GET    /floatingips?router_id={id}      → { floatingips } (FIP blockers / cross-link)
 *     GET    /subnets                         → { subnets }     (interface picker + join)
 *     POST   /routers                         → { router } 201  (create modal)
 *     PUT    /routers/{id}                    → { router }      (edit / gateway / SNAT / clear)
 *     PUT    /routers/{id}/tags               → { tags }        (edit tags)
 *     PUT    /routers/{id}/add_router_interface     → 200       (add interface)
 *     PUT    /routers/{id}/remove_router_interface  → 200       (remove interface)
 *     PUT    /routers/{id}/add_extraroutes     → { router }     (add static route)
 *     PUT    /routers/{id}/remove_extraroutes  → { router }     (remove static route)
 *     DELETE /routers/{id}                     → 204 | 409 RouterInUse
 *   SKYLINE (/api/v1) — the ONE sanctioned read in the delete pre-flight + the
 *     detail Interfaces table
 *     GET    /extension/ports?device_id={id}  → { ports }       (router_interface owners)
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";

/* --------------------------------- types ---------------------------------- */

export interface MockExtFixedIp {
  ip_address: string;
  subnet_id?: string;
}
export interface MockExternalGatewayInfo {
  network_id: string;
  enable_snat: boolean;
  external_fixed_ips?: MockExtFixedIp[];
}
export interface MockRouterRoute {
  destination: string;
  nexthop: string;
}

/** Neutron router wire shape (subset the list/detail map). */
export interface MockRouter {
  id: string;
  name: string;
  status: "ACTIVE" | "BUILD" | "DOWN" | "ERROR";
  admin_state_up: boolean;
  external_gateway_info: MockExternalGatewayInfo | null;
  routes?: MockRouterRoute[];
  availability_zones?: string[];
  description?: string | null;
  tags?: string[];
  project_id?: string;
  distributed?: boolean;
  ha?: boolean;
  flavor_id?: string | null;
  created_at?: string;
  updated_at?: string;
  revision_number?: number;
}

/** Neutron external network wire shape (gateway name map + create/gateway picker). */
export interface MockExternalNetwork {
  id: string;
  name: string;
  status: "ACTIVE";
  admin_state_up: true;
  shared: boolean;
  "router:external": true;
  subnets: string[];
}

/** Neutron subnet wire shape (interface picker + subnet name/CIDR join). */
export interface MockSubnet {
  id: string;
  name: string;
  network_id: string;
  cidr: string;
  ip_version: 4 | 6;
  gateway_ip?: string | null;
  enable_dhcp?: boolean;
}

/** Neutron floating IP wire shape (FIP blockers / cross-link). */
export interface MockFip {
  id: string;
  floating_ip_address: string;
  floating_network_id: string;
  port_id: string | null;
  fixed_ip_address: string | null;
  status: "ACTIVE" | "DOWN" | "ERROR";
}

/** skyline `/extension/ports` router_interface row (Interfaces table + pre-flight). */
export interface MockExtPort {
  id: string;
  network_name?: string | null;
  network_id?: string | null;
  ipv4?: string[] | null;
  ipv6?: string[] | null;
  device_owner: string;
  device_id?: string | null;
  status?: string | null;
  admin_state_up?: boolean | null;
  origin_data?: {
    network_id?: string | null;
    admin_state_up?: boolean | null;
    fixed_ips?: Array<{ ip_address?: string; subnet_id?: string }> | null;
  } | null;
}

/* ------------------------------ list fixtures ----------------------------- */

/** External networks for the gateway name-map + the create/gateway pickers. */
export function makeExternalNetworks(): MockExternalNetwork[] {
  return [
    { id: "ext-public", name: "ext-public", status: "ACTIVE", admin_state_up: true, shared: true, "router:external": true, subnets: ["ext-public-sn"] },
    { id: "ext-staging", name: "ext-staging", status: "ACTIVE", admin_state_up: true, shared: false, "router:external": true, subnets: ["ext-staging-sn"] },
    { id: "ext-dmz", name: "ext-dmz", status: "ACTIVE", admin_state_up: true, shared: false, "router:external": true, subnets: ["ext-dmz-sn"] },
  ];
}

function gw(network_id: string, enable_snat: boolean, ip: string): MockExternalGatewayInfo {
  return { network_id, enable_snat, external_fixed_ips: [{ ip_address: ip }] };
}

/**
 * Eight routers spanning the full presentation + delete-blocker matrix:
 *  prod-router    ACTIVE · admin Up   · gw ext-public(snat on)  · interfaces + FIPs → BLOCKED
 *  edge-router    ACTIVE · admin Up   · gw ext-public(snat on)  · interfaces, no FIP → BLOCKED (ifaces)
 *  staging-router ACTIVE · admin Up   · gw ext-staging(snat off)· 1 interface       → BLOCKED (ifaces)
 *  dev-router     DOWN   · admin Down · NO gateway              · clear             → DELETABLE
 *  mgmt-router    ACTIVE · admin Up   · gw ext-public(snat on)  · NO iface/FIP      → DELETABLE (gw informational)
 *  dmz-router     ACTIVE · admin Up   · gw ext-dmz(snat on)     · interfaces        → BLOCKED (ifaces)
 *  legacy-router  ERROR  · admin Down · NO gateway              · clear             → DELETABLE
 *  new-router     BUILD  · admin Up   · NO gateway              · (transient)       → blocked (building)
 *
 * Covers every status (ACTIVE/BUILD/DOWN/ERROR), admin Up/Down both ways,
 * Has-gateway vs No-gateway, SNAT on/off, and every delete-eligibility verdict
 * (interface-blocked, FIP-blocked, build-blocked, clear-with-gw, clear-no-gw).
 */
export function makeRouters(): MockRouter[] {
  const proj = "proj-a-0001";
  return [
    {
      id: "a1f7c93e-2b04-4f51-9c2a-7e1f0a4b6d33",
      name: "prod-router",
      status: "ACTIVE",
      admin_state_up: true,
      external_gateway_info: gw("ext-public", true, "203.0.113.4"),
      routes: [{ destination: "10.50.0.0/16", nexthop: "10.20.0.5" }],
      availability_zones: ["eu1-a"],
      description: "Primary L3 router for the EU production tier.",
      tags: ["production", "eu"],
      project_id: proj,
      created_at: "2026-06-08T10:02:00Z",
      updated_at: "2026-06-24T16:48:00Z",
      revision_number: 12,
    },
    {
      id: "5c220a31-7d18-4b4c-9d5e-1a2b3c4d5e61",
      name: "edge-router",
      status: "ACTIVE",
      admin_state_up: true,
      external_gateway_info: gw("ext-public", true, "203.0.113.7"),
      routes: [],
      availability_zones: ["eu1-a"],
      description: "Edge ingress router.",
      tags: ["edge"],
      project_id: proj,
    },
    {
      id: "b8e10a92-3a4b-4c5d-8e6f-2b3c4d5e6f72",
      name: "staging-router",
      status: "ACTIVE",
      admin_state_up: true,
      external_gateway_info: gw("ext-staging", false, "198.51.100.9"),
      routes: [{ destination: "10.60.0.0/16", nexthop: "10.40.0.5" }],
      availability_zones: ["eu1-b"],
      description: "Staging tier router.",
      tags: ["staging"],
      project_id: proj,
    },
    {
      id: "d4a03f57-4b5c-4d6e-9f7a-3c4d5e6f7a83",
      name: "dev-router",
      status: "DOWN",
      admin_state_up: false,
      external_gateway_info: null,
      routes: [],
      availability_zones: ["eu1-b"],
      description: "Developer sandbox router.",
      tags: ["dev"],
      project_id: proj,
    },
    {
      id: "e9b31c44-5c6d-4e7f-8a8b-4d5e6f7a8b94",
      name: "mgmt-router",
      status: "ACTIVE",
      admin_state_up: true,
      external_gateway_info: gw("ext-public", true, "203.0.113.11"),
      routes: [],
      availability_zones: ["eu1-a"],
      description: "Management-plane router.",
      tags: ["mgmt"],
      project_id: proj,
    },
    {
      id: "f2c88e61-6d7e-4f8a-9b9c-5e6f7a8b9ca5",
      name: "dmz-router",
      status: "ACTIVE",
      admin_state_up: true,
      external_gateway_info: gw("ext-dmz", true, "203.0.113.20"),
      routes: [],
      availability_zones: ["eu1-c"],
      description: "DMZ perimeter router.",
      tags: ["dmz"],
      project_id: proj,
    },
    {
      id: "0b513e8a-7c1d-4a90-9e2f-6d4f3a5b9c47",
      name: "legacy-router",
      status: "ERROR",
      admin_state_up: false,
      external_gateway_info: null,
      routes: [],
      availability_zones: ["eu1-c"],
      description: "Legacy router pending decommission.",
      tags: ["legacy"],
      project_id: proj,
    },
    {
      id: "c3f17c20-8e2a-4b71-9c3d-7e5a4b6c0d58",
      name: "new-router",
      status: "BUILD",
      admin_state_up: true,
      external_gateway_info: null,
      routes: [],
      availability_zones: ["eu1-a"],
      description: "",
      tags: [],
      project_id: proj,
    },
  ];
}

/** Interaction-heavy specs settle the BUILD row to ACTIVE so the always-on 5s
 *  transition poll never re-renders mid-popover/dialog. */
export function stableRouters(): MockRouter[] {
  return makeRouters().map((r) => (r.status === "BUILD" ? { ...r, status: "ACTIVE" } : { ...r }));
}

/** Router id lookup by name so specs never hardcode UUIDs. */
export const ROUTER_IDS: Record<string, string> = Object.fromEntries(
  makeRouters().map((r) => [r.name, r.id]),
);

/** A router_interface ext-port on a router (device_id = router id). */
function ifacePort(
  id: string,
  routerId: string,
  subnetId: string,
  ip: string,
  networkName: string,
): MockExtPort {
  return {
    id,
    network_name: networkName,
    network_id: `${networkName}-id`,
    ipv4: [ip],
    device_owner: "network:router_interface",
    device_id: routerId,
    status: "ACTIVE",
    admin_state_up: true,
    origin_data: { network_id: `${networkName}-id`, admin_state_up: true, fixed_ips: [{ ip_address: ip, subnet_id: subnetId }] },
  };
}

/**
 * router_interface ports keyed by router id — feeds the delete pre-flight (LIST)
 * AND the Interfaces table (DETAIL). Designed so the suite has, side by side,
 * interface-blocked routers and clear ones.
 */
export function defaultRouterPorts(): Record<string, MockExtPort[]> {
  return {
    [ROUTER_IDS["prod-router"]]: [
      ifacePort("if-prod-1", ROUTER_IDS["prod-router"], "sn-prod-web", "10.20.0.1", "prod-net"),
      ifacePort("if-prod-2", ROUTER_IDS["prod-router"], "sn-prod-app", "10.20.10.1", "prod-net"),
    ],
    [ROUTER_IDS["edge-router"]]: [
      ifacePort("if-edge-1", ROUTER_IDS["edge-router"], "sn-edge-a", "10.30.0.1", "edge-net"),
    ],
    [ROUTER_IDS["staging-router"]]: [
      ifacePort("if-stg-1", ROUTER_IDS["staging-router"], "sn-stg-a", "10.40.0.1", "staging-net"),
    ],
    [ROUTER_IDS["dmz-router"]]: [
      ifacePort("if-dmz-1", ROUTER_IDS["dmz-router"], "sn-dmz-a", "10.80.0.1", "dmz-net"),
    ],
    // dev-router / mgmt-router / legacy-router / new-router → no interfaces.
  };
}

/** Floating IPs keyed by router id — the FIP delete-blocker / cross-link. */
export function defaultRouterFips(): Record<string, MockFip[]> {
  return {
    [ROUTER_IDS["prod-router"]]: [
      { id: "fip-1", floating_ip_address: "203.0.113.30", floating_network_id: "ext-public", port_id: "p-x1", fixed_ip_address: "10.20.0.21", status: "ACTIVE" },
      { id: "fip-2", floating_ip_address: "203.0.113.31", floating_network_id: "ext-public", port_id: "p-x2", fixed_ip_address: "10.20.10.22", status: "ACTIVE" },
    ],
    // every other router → no floating IPs.
  };
}

/** The project subnets (interface picker + subnet name/CIDR join). */
export function defaultSubnets(): MockSubnet[] {
  return [
    { id: "sn-prod-web", name: "prod-web", network_id: "prod-net-id", cidr: "10.20.0.0/24", ip_version: 4, gateway_ip: "10.20.0.1" },
    { id: "sn-prod-app", name: "prod-app", network_id: "prod-net-id", cidr: "10.20.10.0/24", ip_version: 4, gateway_ip: "10.20.10.1" },
    { id: "sn-prod-db", name: "prod-db", network_id: "prod-net-id", cidr: "10.20.20.0/24", ip_version: 4, gateway_ip: "10.20.20.1" },
    { id: "sn-edge-a", name: "edge-a", network_id: "edge-net-id", cidr: "10.30.0.0/24", ip_version: 4, gateway_ip: "10.30.0.1" },
    { id: "sn-stg-a", name: "staging-a", network_id: "staging-net-id", cidr: "10.40.0.0/24", ip_version: 4, gateway_ip: "10.40.0.1" },
    { id: "sn-dmz-a", name: "dmz-a", network_id: "dmz-net-id", cidr: "10.80.0.0/24", ip_version: 4, gateway_ip: "10.80.0.1" },
  ];
}

/* --------------------------------- helpers -------------------------------- */

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}
function bodyOf(route: Route): Record<string, unknown> {
  try { return JSON.parse(route.request().postData() ?? "{}"); } catch { return {}; }
}

/**
 * Seed the service catalog in localStorage so `serviceBase()`
 * resolves the proxy base for neutron, and seed the session snapshot in
 * sessionStorage so the screens render (projectId resolves). `admin` toggles the
 * admin-only surfaces (Project column / DVR·HA·Flavor).
 */
export async function seedRoutersEnv(page: Page, admin = false, region = REGION) {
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

/* ============================================================================ *
 *  LIST + CREATE HARNESS — /routers (RouterListView → RouterListClient)         *
 * ============================================================================ */

export interface RoutersMockCtx {
  routers: MockRouter[];
  externalNetworks: MockExternalNetwork[];
  ports: Record<string, MockExtPort[]>;
  fips: Record<string, MockFip[]>;
  subnets: MockSubnet[];
  delayMs: number;
  admin: boolean;
  /** When set, every BUILD router flips to ACTIVE on the SECOND list read,
   *  exercising the always-on transition poll (BUILD → ACTIVE). */
  settleBuildAfterFirstRead: boolean;
  fail: {
    list: boolean;
    deleteIds: Set<string>;
    /** Neutron fault POST /routers answers with, or null to succeed. */
    createPost: string | null;
  };
  calls: {
    list: string[];
    ports: string[];
    fips: string[];
    subnets: string[];
    externalNetworks: string[];
    deletes: string[];
    createPost: Array<Record<string, unknown>>;
  };
}

export interface RoutersMockInit {
  routers?: MockRouter[];
  externalNetworks?: MockExternalNetwork[];
  ports?: Record<string, MockExtPort[]>;
  fips?: Record<string, MockFip[]>;
  subnets?: MockSubnet[];
  delayMs?: number;
  admin?: boolean;
  settleBuildAfterFirstRead?: boolean;
  fail?: { list?: boolean; deleteIds?: Set<string>; createPost?: string };
}

let createIdSeq = 0;
function nextCreatedRouterId(): string {
  createIdSeq += 1;
  return `rtr-new-${createIdSeq}-0000-0000-0000-000000000000`;
}

/** Build a router record from a POST /routers inner body. */
function routerFromPost(id: string, b: Record<string, unknown>): MockRouter {
  const gwInfo = (b.external_gateway_info as MockExternalGatewayInfo | undefined) ?? null;
  return {
    id,
    name: String(b.name ?? ""),
    status: "ACTIVE",
    admin_state_up: b.admin_state_up !== false,
    external_gateway_info: gwInfo,
    routes: [],
    availability_zones: ["eu1-a"],
    description: (b.description as string) ?? "",
    tags: [],
    project_id: "proj-a-0001",
    distributed: Boolean(b.distributed),
    ha: b.ha !== false,
    flavor_id: (b.flavor_id as string) ?? null,
    created_at: "2026-06-28T12:00:00Z",
    updated_at: "2026-06-28T12:00:00Z",
    revision_number: 1,
  };
}

export async function installRoutersMock(
  page: Page,
  init: RoutersMockInit = {},
): Promise<RoutersMockCtx> {
  createIdSeq = 0;
  const ctx: RoutersMockCtx = {
    routers: init.routers ?? makeRouters(),
    externalNetworks: init.externalNetworks ?? makeExternalNetworks(),
    ports: init.ports ?? defaultRouterPorts(),
    fips: init.fips ?? defaultRouterFips(),
    subnets: init.subnets ?? defaultSubnets(),
    delayMs: init.delayMs ?? 0,
    admin: init.admin ?? false,
    settleBuildAfterFirstRead: init.settleBuildAfterFirstRead ?? false,
    fail: {
      list: init.fail?.list ?? false,
      deleteIds: init.fail?.deleteIds ?? new Set<string>(),
      createPost: init.fail?.createPost ?? null,
    },
    calls: { list: [], ports: [], fips: [], subnets: [], externalNetworks: [], deletes: [], createPost: [] },
  };

  await seedRoutersEnv(page, ctx.admin);

  // Catch-alls (lowest precedence): unmocked calls 404 instead of hanging.
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 404));
  await installShellStubs(page);

  // Delete pre-flight + interfaces — skyline GET /extension/ports?device_id={id}.
  await page.route("**/api/v1/extension/ports**", (route) => {
    const url = new URL(route.request().url());
    const did = url.searchParams.get("device_id") ?? "";
    ctx.calls.ports.push(route.request().url());
    return json(route, { ports: ctx.ports[did] ?? [] });
  });

  // Neutron (direct) — registered LAST (highest precedence). Dispatch by path.
  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;
    if (!path.includes("/neutron/")) return json(route, {}, 404);
    const idOf = (re: RegExp): string => decodeURIComponent(re.exec(path)?.[1] ?? "");

    // External networks (gateway name map + create/gateway picker).
    if (method === "GET" && /\/networks$/.test(path)) {
      ctx.calls.externalNetworks.push(req.url());
      return json(route, { networks: ctx.externalNetworks });
    }

    // Routers list.
    if (method === "GET" && /\/routers$/.test(path)) {
      ctx.calls.list.push(req.url());
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.list) return json(route, { NeutronError: { message: "boom" } }, 500);
      // On the SECOND read onward, settle any BUILD router to ACTIVE so the
      // always-on transition poll observes BUILD → ACTIVE.
      if (ctx.settleBuildAfterFirstRead && ctx.calls.list.length >= 2) {
        ctx.routers = ctx.routers.map((r) => (r.status === "BUILD" ? { ...r, status: "ACTIVE" } : r));
      }
      return json(route, { routers: ctx.routers });
    }

    // Floating IPs (FIP blockers / cross-link).
    if (method === "GET" && /\/floatingips$/.test(path)) {
      const rid = url.searchParams.get("router_id") ?? "";
      ctx.calls.fips.push(req.url());
      return json(route, { floatingips: ctx.fips[rid] ?? [] });
    }

    // Subnets (interface picker + join).
    if (method === "GET" && /\/subnets$/.test(path)) {
      ctx.calls.subnets.push(req.url());
      return json(route, { subnets: ctx.subnets });
    }
    // Neutron ports — see the detail mock: the Add-interface picker excludes
    // subnets already carrying a router interface. Empty here; the list screen
    // never opens that picker, but the route must answer rather than hang.
    if (method === "GET" && /\/ports$/.test(path)) {
      return json(route, { ports: [] });
    }

    // Router create (POST).
    if (method === "POST" && /\/routers$/.test(path)) {
      const b = (bodyOf(route).router as Record<string, unknown>) ?? {};
      ctx.calls.createPost.push(b);
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.createPost) {
        return json(route, { NeutronError: { type: "BadRequest", message: ctx.fail.createPost } }, 400);
      }
      const id = nextCreatedRouterId();
      const created = routerFromPost(id, b);
      ctx.routers = [created, ...ctx.routers];
      return json(route, { router: created }, 201);
    }

    // Router detail (GET) — present for completeness.
    if (method === "GET" && /\/routers\/([^/]+)$/.test(path)) {
      const id = idOf(/\/routers\/([^/]+)$/);
      const r = ctx.routers.find((x) => x.id === id);
      if (!r) return json(route, { NeutronError: { type: "RouterNotFound" } }, 404);
      return json(route, { router: r });
    }

    // Router delete (DELETE).
    if (method === "DELETE" && /\/routers\/([^/]+)$/.test(path)) {
      const id = idOf(/\/routers\/([^/]+)$/);
      ctx.calls.deletes.push(id);
      if (ctx.fail.deleteIds.has(id)) {
        return json(route, { NeutronError: { type: "RouterInUse", message: "in use" } }, 409);
      }
      ctx.routers = ctx.routers.filter((r) => r.id !== id);
      return route.fulfill({ status: 204, body: "" });
    }

    return json(route, {}, 404);
  });

  return ctx;
}

/* ============================================================================ *
 *  DETAIL HARNESS — /routers/[id] (RoutersDetailClient)                         *
 *                                                                              *
 *  Stateful: every write mutates the stored router / ports / routes so the     *
 *  post-invalidate refetch reflects the change (add/remove interface, add/     *
 *  remove route, set/change/clear gateway, toggle SNAT, edit, tags, delete).   *
 * ============================================================================ */

export interface RouterDetailMockCtx {
  router: MockRouter;
  ports: MockExtPort[];
  subnets: MockSubnet[];
  fips: MockFip[];
  externalNetworks: MockExternalNetwork[];
  deleted: boolean;
  delayMs: number;
  admin: boolean;
  /** One flag per independent sub-read, so a section's error slot (and
   *  its scoped Retry) can be exercised without touching the primary read. */
  fail: {
    routerGet: boolean;
    notFound: boolean;
    delete409: boolean;
    ports: boolean;
    subnets: boolean;
    fips: boolean;
    extNets: boolean;
  };
  calls: {
    routerGet: number;
    portsGet: number;
    subnetsGet: number;
    fipsGet: number;
    extNetsGet: number;
    put: Array<{ path: string; body: Record<string, unknown> }>;
    addIface: Array<Record<string, unknown>>;
    removeIface: Array<Record<string, unknown>>;
    addRoutes: Array<unknown>;
    removeRoutes: Array<unknown>;
    tags: Array<string[]>;
    delete: number;
  };
}

export interface RouterDetailMockInit {
  router?: MockRouter;
  ports?: MockExtPort[];
  subnets?: MockSubnet[];
  fips?: MockFip[];
  externalNetworks?: MockExternalNetwork[];
  delayMs?: number;
  admin?: boolean;
  fail?: {
    routerGet?: boolean;
    notFound?: boolean;
    delete409?: boolean;
    ports?: boolean;
    subnets?: boolean;
    fips?: boolean;
    extNets?: boolean;
  };
}

/** A populated detail router: gateway set, 2 interfaces, 1 static route, no FIPs. */
export function detailRouter(): MockRouter {
  return {
    id: "a1f7c93e-2b04-4f51-9c2a-7e1f0a4b6d33",
    name: "prod-router",
    status: "ACTIVE",
    admin_state_up: true,
    external_gateway_info: gw("ext-public", true, "203.0.113.4"),
    routes: [{ destination: "10.50.0.0/16", nexthop: "10.20.0.5" }],
    availability_zones: ["eu1-a"],
    description: "Primary L3 router for the EU production tier.",
    tags: ["production", "eu"],
    project_id: "proj-a-0001",
    distributed: false,
    ha: true,
    flavor_id: null,
    created_at: "2026-06-08T10:02:00Z",
    updated_at: "2026-06-24T16:48:00Z",
    revision_number: 12,
  };
}

export function detailRouterPorts(routerId: string): MockExtPort[] {
  return [
    ifacePort("if-prod-1", routerId, "sn-prod-web", "10.20.0.1", "prod-net"),
    ifacePort("if-prod-2", routerId, "sn-prod-app", "10.20.10.1", "prod-net"),
  ];
}

export async function installRouterDetailMock(
  page: Page,
  init: RouterDetailMockInit = {},
): Promise<RouterDetailMockCtx> {
  const router = init.router ?? detailRouter();
  const ctx: RouterDetailMockCtx = {
    router,
    ports: init.ports ?? detailRouterPorts(router.id),
    subnets: init.subnets ?? defaultSubnets(),
    fips: init.fips ?? [],
    externalNetworks: init.externalNetworks ?? makeExternalNetworks(),
    deleted: false,
    delayMs: init.delayMs ?? 0,
    admin: init.admin ?? false,
    fail: {
      routerGet: init.fail?.routerGet ?? false,
      notFound: init.fail?.notFound ?? false,
      delete409: init.fail?.delete409 ?? false,
      ports: init.fail?.ports ?? false,
      subnets: init.fail?.subnets ?? false,
      fips: init.fail?.fips ?? false,
      extNets: init.fail?.extNets ?? false,
    },
    calls: {
      routerGet: 0, portsGet: 0, subnetsGet: 0, fipsGet: 0, extNetsGet: 0,
      put: [], addIface: [], removeIface: [], addRoutes: [], removeRoutes: [], tags: [], delete: 0,
    },
  };

  await seedRoutersEnv(page, ctx.admin);

  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 404));
  await installShellStubs(page);

  // Interfaces table — skyline GET /extension/ports?device_id={id}.
  await page.route("**/api/v1/extension/ports**", async (route) => {
    ctx.calls.portsGet += 1;
    if (ctx.delayMs) await sleep(ctx.delayMs);
    if (ctx.fail.ports) return json(route, { NeutronError: { message: "ports boom" } }, 500);
    return json(route, { ports: ctx.ports });
  });

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;
    if (!path.includes("/neutron/")) return json(route, {}, 404);
    const idOf = (re: RegExp): string => decodeURIComponent(re.exec(path)?.[1] ?? "");

    // External networks (gateway picker + name map).
    if (method === "GET" && /\/networks$/.test(path)) {
      ctx.calls.extNetsGet += 1;
      if (ctx.fail.extNets) return json(route, { NeutronError: { message: "ext-nets boom" } }, 500);
      return json(route, { networks: ctx.externalNetworks });
    }
    // Subnets (interface picker + join).
    if (method === "GET" && /\/subnets$/.test(path)) {
      ctx.calls.subnetsGet += 1;
      if (ctx.fail.subnets) return json(route, { NeutronError: { message: "subnets boom" } }, 500);
      return json(route, { subnets: ctx.subnets });
    }
    // Floating IPs.
    if (method === "GET" && /\/floatingips$/.test(path)) {
      ctx.calls.fipsGet += 1;
      if (ctx.fail.fips) return json(route, { NeutronError: { message: "fips boom" } }, 500);
      return json(route, { floatingips: ctx.fips });
    }
    // Neutron ports — the Add-interface picker's exclusion source (a subnet
    // already carrying a router interface cannot take another one). Distinct
    // from the skyline `/extension/ports` read above, which drives the
    // Interfaces TABLE; this one is project-wide and unfiltered. Projected from
    // the same fixture ports so both reads describe one world.
    if (method === "GET" && /\/ports$/.test(path)) {
      return json(route, {
        ports: ctx.ports.map((p) => ({
          id: p.id,
          device_owner: p.device_owner,
          device_id: p.device_id ?? "",
          network_id: p.origin_data?.network_id ?? p.network_id ?? "",
          fixed_ips: p.origin_data?.fixed_ips ?? [],
        })),
      });
    }

    // add_router_interface (PUT).
    if (method === "PUT" && /\/routers\/([^/]+)\/add_router_interface$/.test(path)) {
      const b = bodyOf(route);
      ctx.calls.addIface.push(b);
      const subnetId = String(b.subnet_id ?? "");
      const sub = ctx.subnets.find((s) => s.id === subnetId);
      ctx.ports = [
        ...ctx.ports,
        ifacePort(`if-new-${ctx.calls.addIface.length}`, ctx.router.id, subnetId, sub?.gateway_ip ?? "10.0.0.1", (sub?.network_id ?? "net").replace("-id", "")),
      ];
      return json(route, { id: ctx.router.id, subnet_id: subnetId, port_id: `if-new-${ctx.calls.addIface.length}` });
    }
    // remove_router_interface (PUT).
    if (method === "PUT" && /\/routers\/([^/]+)\/remove_router_interface$/.test(path)) {
      const b = bodyOf(route);
      ctx.calls.removeIface.push(b);
      const portId = String(b.port_id ?? "");
      ctx.ports = ctx.ports.filter((p) => p.id !== portId);
      return json(route, { id: ctx.router.id, port_id: portId });
    }
    // add_extraroutes (PUT).
    if (method === "PUT" && /\/routers\/([^/]+)\/add_extraroutes$/.test(path)) {
      const routes = ((bodyOf(route).router as Record<string, unknown>)?.routes as MockRouterRoute[]) ?? [];
      ctx.calls.addRoutes.push(routes);
      ctx.router = { ...ctx.router, routes: [...(ctx.router.routes ?? []), ...routes] };
      return json(route, { router: ctx.router });
    }
    // remove_extraroutes (PUT).
    if (method === "PUT" && /\/routers\/([^/]+)\/remove_extraroutes$/.test(path)) {
      const routes = ((bodyOf(route).router as Record<string, unknown>)?.routes as MockRouterRoute[]) ?? [];
      ctx.calls.removeRoutes.push(routes);
      const drop = new Set(routes.map((r) => `${r.destination}>${r.nexthop}`));
      ctx.router = { ...ctx.router, routes: (ctx.router.routes ?? []).filter((r) => !drop.has(`${r.destination}>${r.nexthop}`)) };
      return json(route, { router: ctx.router });
    }
    // tags (PUT).
    if (method === "PUT" && /\/routers\/([^/]+)\/tags$/.test(path)) {
      const tags = (bodyOf(route).tags as string[]) ?? [];
      ctx.calls.tags.push(tags);
      ctx.router = { ...ctx.router, tags };
      return json(route, { tags });
    }
    // router PUT (edit / gateway / snat / clear).
    if (method === "PUT" && /\/routers\/([^/]+)$/.test(path)) {
      const patch = (bodyOf(route).router as Record<string, unknown>) ?? {};
      ctx.calls.put.push({ path, body: patch });
      const next: MockRouter = { ...ctx.router };
      if (typeof patch.name === "string") next.name = patch.name;
      if ("description" in patch) next.description = (patch.description as string) ?? "";
      if (typeof patch.admin_state_up === "boolean") next.admin_state_up = patch.admin_state_up;
      if ("external_gateway_info" in patch) {
        next.external_gateway_info = (patch.external_gateway_info as MockExternalGatewayInfo | null) ?? null;
      }
      ctx.router = next;
      return json(route, { router: ctx.router });
    }

    // router detail GET (PRIMARY → page state).
    if (method === "GET" && /\/routers\/([^/]+)$/.test(path)) {
      ctx.calls.routerGet += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.routerGet) return json(route, { NeutronError: { message: "boom" } }, 500);
      if (ctx.fail.notFound || ctx.deleted) return json(route, { NeutronError: { type: "RouterNotFound" } }, 404);
      return json(route, { router: ctx.router });
    }
    // router list GET (back-nav target after delete).
    if (method === "GET" && /\/routers$/.test(path)) {
      return json(route, { routers: ctx.deleted ? [] : [ctx.router] });
    }
    // router DELETE.
    if (method === "DELETE" && /\/routers\/([^/]+)$/.test(path)) {
      ctx.calls.delete += 1;
      const _id = idOf(/\/routers\/([^/]+)$/);
      void _id;
      if (ctx.fail.delete409) return json(route, { NeutronError: { type: "RouterInUse", message: "in use" } }, 409);
      ctx.deleted = true;
      return route.fulfill({ status: 204, body: "" });
    }

    return json(route, {}, 404);
  });

  return ctx;
}
