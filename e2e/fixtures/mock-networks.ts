/**
 * Playwright route interception for the Networks (Neutron) LIST section.
 *
 * Mirrors `mock-volumes.ts`: the Networks screen reads DIRECT from Neutron
 * through the OpenStack proxy (`/api/openstack/<region>/neutron/v2.0/networks` +
 * X-Auth-Token), NOT skyline `/extension/networks`. So this fixture intercepts
 * the proxy and leaves the skyline sidebar-count surfaces as quiet stubs.
 *
 * Services mocked by the list harness (list + the delete flow):
 *   NEUTRON (v2.0) — direct via the OpenStack proxy
 *     GET    /neutron/v2.0/networks       → { networks: [...] }  (every status)
 *     DELETE /neutron/v2.0/networks/{id}  → 204 (drops the row) | 409 NetworkInUse
 *   SKYLINE (/api/v1) — the ONE sanctioned read in the delete flow
 *     GET /extension/ports?network_id={id}→ { ports: [{ device_owner }] }  (the
 *                                            delete pre-flight in-use classifier)
 *
 * The fixture records list reads, pre-flight reads, and delete fan-out so a spec
 * can assert them. `fail.list` drives the error→Retry recovery; `fail.deleteIds`
 * drives a per-target 409 (PARTIAL outcome). The list harness leaves detail and
 * create routes to the catch-all; `installNetworkDetailMock` and
 * `installNetworkCreateMock` below cover those screens.
 */
import type { Page, Route } from "@playwright/test";

import { quietUnmodeledOpenstack } from "./mock-openstack-quiet";

const REGION = "eu1";

/* --------------------------------- types ---------------------------------- */

/** Neutron network wire shape (subset the list maps in use-networks.toNetworkRow). */
export interface MockNetwork {
  id: string;
  name: string;
  status: "ACTIVE" | "BUILD" | "DOWN" | "ERROR";
  admin_state_up: boolean;
  shared: boolean;
  "router:external": boolean;
  /** provider:network_type — admin-read-only; ABSENT for private/tenant nets. */
  "provider:network_type"?: string;
  /** provider:segmentation_id — admin-read-only; ABSENT for flat nets. */
  "provider:segmentation_id"?: number | string;
  /** subnet id list — the list uses its LENGTH only (no /subnets fetch). */
  subnets: string[];
  mtu?: number;
  port_security_enabled?: boolean;
  availability_zones?: string[];
  tags?: string[];
  project_id?: string;
}

/**
 * Skyline `/extension/ports` row shape — the delete pre-flight reads ONLY
 * `device_owner` off each port to classify a network as in-use (blocked) or
 * deletable. A port blocks when its owner startsWith `compute:` OR equals
 * `network:router_interface`; `network:dhcp` / `network:floatingip` do NOT block.
 */
export interface MockPort {
  device_owner: string;
}

/* ------------------------------ network fixtures -------------------------- */

/** N dummy subnet ids of the requested length (the list only counts them). */
function subnetIds(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `sn-${i}-${Math.random().toString(36).slice(2, 8)}`);
}

/**
 * Nine networks spanning the full presentation matrix:
 *  public            ACTIVE · admin Up · shared · external · 2 subnets · vlan/mtu/AZs/tags
 *  prod-internal     ACTIVE · admin Up · private · internal · 3 subnets · vxlan · seg 1042
 *  staging-net       ACTIVE · admin Up · private · internal · 1 subnet  · port-sec off
 *  db-backend        ACTIVE · admin DOWN· private · internal · 1 subnet  · jumbo mtu 9000
 *  edge-uplink       DOWN   · admin Up · private · external · 0 subnets · flat
 *  provisioning-net  BUILD  · admin Up · private · internal · 0 subnets · (transient)
 *  legacy-flat       ERROR  · admin DOWN· private · internal · 1 subnet  · flat
 *  tenant-shared     ACTIVE · admin Up · shared · internal · 2 subnets · NO provider type/mtu
 *  mgmt              ACTIVE · admin Up · private · internal · 1 subnet  · ALL optional fields ABSENT
 *
 * Covers every status (ACTIVE/BUILD/DOWN/ERROR), shared/external/admin booleans
 * both ways, subnet counts 0/1/2/3, and optional fields BOTH populated and
 * absent (so the "never fabricate → em-dash" blank path renders).
 */
export function makeNetworks(): MockNetwork[] {
  return [
    {
      id: "a1b2c3d4-1e2f-4a3b-8c4d-0f1a2b3c4d50",
      name: "public",
      status: "ACTIVE",
      admin_state_up: true,
      shared: true,
      "router:external": true,
      "provider:network_type": "vlan",
      subnets: subnetIds(2),
      mtu: 1500,
      port_security_enabled: true,
      availability_zones: ["eu1-a", "eu1-b"],
      tags: ["external", "shared"],
      project_id: "proj-a-0001",
    },
    {
      id: "b2c3d4e5-2f3a-4b4c-9d5e-1a2b3c4d5e61",
      name: "prod-internal",
      status: "ACTIVE",
      admin_state_up: true,
      shared: false,
      "router:external": false,
      "provider:network_type": "vxlan",
      "provider:segmentation_id": 1042,
      subnets: subnetIds(3),
      mtu: 1450,
      port_security_enabled: true,
      availability_zones: ["eu1-a"],
      tags: ["prod"],
      project_id: "proj-a-0001",
    },
    {
      id: "c3d4e5f6-3a4b-4c5d-8e6f-2b3c4d5e6f72",
      name: "staging-net",
      status: "ACTIVE",
      admin_state_up: true,
      shared: false,
      "router:external": false,
      "provider:network_type": "vxlan",
      subnets: subnetIds(1),
      mtu: 1450,
      port_security_enabled: false,
      availability_zones: [],
      tags: [],
      project_id: "proj-a-0001",
    },
    {
      id: "d4e5f6a7-4b5c-4d6e-9f7a-3c4d5e6f7a83",
      name: "db-backend",
      status: "ACTIVE",
      admin_state_up: false,
      shared: false,
      "router:external": false,
      "provider:network_type": "vxlan",
      subnets: subnetIds(1),
      mtu: 9000,
      port_security_enabled: true,
      availability_zones: ["eu1-c"],
      tags: ["db", "jumbo"],
      project_id: "proj-a-0001",
    },
    {
      id: "e5f6a7b8-5c6d-4e7f-8a8b-4d5e6f7a8b94",
      name: "edge-uplink",
      status: "DOWN",
      admin_state_up: true,
      shared: false,
      "router:external": true,
      "provider:network_type": "flat",
      subnets: subnetIds(0),
      mtu: 1500,
      port_security_enabled: true,
      availability_zones: [],
      tags: [],
      project_id: "proj-a-0001",
    },
    {
      id: "a7b8c9d0-7e8f-4a9b-8c0d-6f7a8b9c0db6",
      name: "provisioning-net",
      status: "BUILD",
      admin_state_up: true,
      shared: false,
      "router:external": false,
      subnets: subnetIds(0),
      mtu: 1450,
      port_security_enabled: true,
      availability_zones: [],
      tags: ["new"],
      project_id: "proj-a-0001",
    },
    {
      id: "b8c9d0e1-8f9a-4b0c-9d1e-7a8b9c0d1ec7",
      name: "legacy-flat",
      status: "ERROR",
      admin_state_up: false,
      shared: false,
      "router:external": false,
      "provider:network_type": "flat",
      subnets: subnetIds(1),
      mtu: 1500,
      port_security_enabled: false,
      availability_zones: [],
      tags: ["legacy"],
      project_id: "proj-a-0001",
    },
    {
      id: "f6a7b8c9-6d7e-4f8a-9b9c-5e6f7a8b9ca5",
      name: "tenant-shared",
      status: "ACTIVE",
      admin_state_up: true,
      shared: true,
      "router:external": false,
      // NO provider:network_type, NO mtu → optional-blank path.
      subnets: subnetIds(2),
      port_security_enabled: true,
      availability_zones: ["eu1-a", "eu1-b"],
      tags: ["shared"],
      project_id: "proj-a-0001",
    },
    {
      id: "d0e1f2a3-0b1c-4d2e-9f3a-9c0d1e2f3ae9",
      name: "mgmt",
      status: "ACTIVE",
      admin_state_up: true,
      shared: false,
      "router:external": false,
      // ALL optional fields absent — every optional column renders the em-dash.
      subnets: subnetIds(1),
      project_id: "proj-a-0001",
    },
  ];
}

/**
 * The interaction-heavy specs (kebab, columns popover, filters) settle the BUILD
 * row to ACTIVE so the always-on 5s transition poll never re-renders mid-popover.
 * The render/status specs use the full {@link makeNetworks} set (BUILD present).
 */
export function stableNetworks(): MockNetwork[] {
  return makeNetworks().map((n) => (n.status === "BUILD" ? { ...n, status: "ACTIVE" } : { ...n }));
}

/** Network id lookup by name so specs never hardcode UUIDs. */
export const NET_IDS: Record<string, string> = Object.fromEntries(
  makeNetworks().map((n) => [n.name, n.id]),
);

/**
 * Default ports per network (keyed by id) used by the delete pre-flight
 * (`GET /extension/ports?network_id=`). Designed so the suite has, side by side,
 * BOTH blocked and deletable networks:
 *
 *   prod-internal   compute:nova            → BLOCKED (instance interface)
 *   db-backend      network:router_interface→ BLOCKED (router gateway)
 *   public          network:dhcp            → deletable (dhcp never blocks)
 *   staging-net     network:dhcp + distributed → deletable (Neutron cascades both)
 *   (any other)     no ports                → deletable
 *
 * A spec can override the whole map (or per-id) via `installNetworksMock({ ports })`.
 */
export function defaultPorts(): Record<string, MockPort[]> {
  return {
    [NET_IDS["prod-internal"]]: [{ device_owner: "compute:nova" }],
    [NET_IDS["db-backend"]]: [{ device_owner: "network:router_interface" }],
    [NET_IDS["public"]]: [{ device_owner: "network:dhcp" }],
    // The two owners Neutron cascades on its own, and the only two that leave a
    // network deletable. A floating-IP port is NOT auto-deleted, so it blocks.
    [NET_IDS["staging-net"]]: [
      { device_owner: "network:dhcp" },
      { device_owner: "network:distributed" },
    ],
  };
}

/* --------------------------------- context -------------------------------- */

export interface NetworksMockCtx {
  networks: MockNetwork[];
  /** Ports per network id — drives the delete pre-flight blocker classification. */
  ports: Record<string, MockPort[]>;
  /** Artificial latency (ms) applied to the list read (drives the loading state). */
  delayMs: number;
  /**
   * Failure switches. `list` → the Neutron list read 500s (flip then Retry to
   * assert recovery). `deleteIds` → a Set of network ids whose direct-Neutron
   * DELETE returns 409 (NetworkInUse) so a spec can drive a PARTIAL outcome even
   * after a clean pre-flight (the race Neutron stays the authority on).
   */
  fail: { list: boolean; deleteIds: Set<string> };
  /** Recorded calls so a spec can assert read/preflight/delete fan-out. */
  calls: { list: string[]; ports: string[]; deletes: string[] };
}

export interface NetworksMockInit {
  networks?: MockNetwork[];
  ports?: Record<string, MockPort[]>;
  delayMs?: number;
  fail?: { list?: boolean; deleteIds?: Set<string> };
}

/* --------------------------------- helpers -------------------------------- */

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

/**
 * Seed the service catalog in localStorage so `serviceBase()`
 * resolves the proxy base for neutron, and seed the non-secret session snapshot
 * in sessionStorage so the screens render (projectId resolves).
 */
export async function seedNetworksEnv(page: Page, region = REGION) {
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

export async function installNetworksMock(
  page: Page,
  init: NetworksMockInit = {},
): Promise<NetworksMockCtx> {
  const ctx: NetworksMockCtx = {
    networks: init.networks ?? makeNetworks(),
    ports: init.ports ?? defaultPorts(),
    delayMs: init.delayMs ?? 0,
    fail: {
      list: init.fail?.list ?? false,
      deleteIds: init.fail?.deleteIds ?? new Set<string>(),
    },
    calls: { list: [], ports: [], deletes: [] },
  };

  await seedNetworksEnv(page);

  // Catch-alls (lowest precedence): unmocked calls 404 instead of hanging.
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => quietUnmodeledOpenstack(route));

  // Skyline sidebar-count surfaces — succeed quietly so the shell has 0 errors.
  await page.route("**/api/v1/extension/servers**", (route) => json(route, { servers: [] }));
  await page.route("**/api/v1/extension/volumes", (route) => json(route, { count: 0, volumes: [] }));
  await page.route("**/api/v1/extension/volume_snapshots", (route) => json(route, { count: 0, volume_snapshots: [] }));
  await page.route("**/api/v1/contrib/regions", (route) => json(route, [REGION]));

  // Delete PRE-FLIGHT — skyline GET /extension/ports?network_id={id}. Returns the
  // fixture ports for that network so the dialog's blocker note shows real data.
  await page.route("**/api/v1/extension/ports**", (route) => {
    const url = new URL(route.request().url());
    const nid = url.searchParams.get("network_id") ?? "";
    ctx.calls.ports.push(route.request().url());
    return json(route, { ports: ctx.ports[nid] ?? [] });
  });
  await page.route("**/api/v1/query**", (route) =>
    json(route, { status: "success", data: { resultType: "vector", result: [{ metric: {}, value: [1_718_900_000, "1"] as [number, string] }] } }),
  );

  // The real Neutron read (highest precedence — registered last).
  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;

    if (path.includes("/neutron/") && method === "GET" && /\/networks$/.test(path)) {
      ctx.calls.list.push(req.url());
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.list) return json(route, { NeutronError: { message: "boom" } }, 500);
      return json(route, { networks: ctx.networks });
    }

    // DELETE — direct Neutron DELETE /v2.0/networks/{id}. Removes the network from
    // the current set (so the post-invalidate refetch drops the row) and returns 204.
    // A 409 is returned for any id in `fail.deleteIds` (NetworkInUse race), which
    // the runner surfaces as a per-target failure → PARTIAL outcome.
    if (path.includes("/neutron/") && method === "DELETE" && /\/networks\/[^/]+$/.test(path)) {
      const id = decodeURIComponent(path.split("/").pop() ?? "");
      ctx.calls.deletes.push(id);
      if (ctx.fail.deleteIds.has(id)) {
        return json(route, { NeutronError: { type: "NetworkInUse", message: "in use" } }, 409);
      }
      ctx.networks = ctx.networks.filter((n) => n.id !== id);
      return route.fulfill({ status: 204, body: "" });
    }

    // CreateNetworkDialog's AZ-hints probe (use-network-az-hints.ts) fires the
    // moment the dialog opens. Extension absent → the field degrades to
    // "unavailable" (hidden) with no visible error, but an unstubbed 404 still
    // logs a browser console error and fails this harness's console assertion.
    if (path.includes("/neutron/") && method === "GET" && /\/extensions$/.test(path)) {
      return json(route, { extensions: [] });
    }

    // Detail / create / other writes are out of scope for this LIST harness.
    return quietUnmodeledOpenstack(route);
  });

  return ctx;
}

/* ========================================================================== *
 *  DETAIL HARNESS — /networks/[id] (NetworksDetailClient)                     *
 *                                                                            *
 *  Adds the per-section reads + every write the detail screen issues, on top *
 *  of the same list read (so a spec can click a row Name through to detail). *
 *  Transport (verified against use-network-detail.ts / neutron.ts):          *
 *    NEUTRON (direct, proxy /api/openstack/<region>/neutron/v2.0)            *
 *      GET    /networks/{id}                 → { network }  (PRIMARY → page)  *
 *      GET    /subnets?network_id={id}       → { subnets }  (Subnets section) *
 *      GET    /networks/{id}/dhcp-agents     → { agents }   (admin only)      *
 *      PUT    /networks/{id}                 → { network }  (Edit network)    *
 *      PUT    /networks/{id}/tags            → { tags }     (Edit tags)       *
 *      POST   /subnets                       → { subnet }   (Add subnet)      *
 *      PUT    /subnets/{id}                  → { subnet }   (Edit subnet)     *
 *      DELETE /subnets/{id}                  → 204 | 409     (Delete subnet)   *
 *      DELETE /networks/{id}                 → 204 | 409     (Delete network)  *
 *    SKYLINE (/api/v1, read-only convenience)                                 *
 *      GET    /extension/ports?network_id={id} → { ports }                    *
 *        feeds BOTH the read-only Ports table AND the delete pre-flight       *
 *        (device_owner classifier) — one source so they never disagree.       *
 * ========================================================================== */

/** Enriched skyline `/extension/ports` row the detail Ports table consumes. */
export interface MockDetailPort {
  id: string;
  server_name?: string | null;
  ipv4?: string[] | null;
  ipv6?: string[] | null;
  mac_address?: string | null;
  device_owner: string;
  device_id?: string | null;
  status?: string | null;
  origin_data?: {
    security_groups?: string[] | null;
    fixed_ips?: Array<{ ip_address?: string; subnet_id?: string }> | null;
  } | null;
}

/** Neutron subnet wire shape (the Subnets section + Add/Edit subnet target). */
export interface MockSubnet {
  id: string;
  name: string;
  network_id: string;
  cidr: string;
  ip_version: 4 | 6;
  gateway_ip?: string | null;
  enable_dhcp?: boolean;
  dns_nameservers?: string[];
  /** The Edit dialog prefills its repeatable rows from these, so a subnet that
   *  HAS pools or routes is the only way to test that an unrelated save leaves
   *  them alone. */
  allocation_pools?: Array<{ start: string; end: string }>;
  host_routes?: Array<{ destination: string; nexthop: string }>;
}

/** Neutron DHCP-agent wire shape (admin-only section). */
export interface MockDhcpAgent {
  id: string;
  host: string;
  alive: boolean;
  admin_state_up: boolean;
}

/**
 * Minimal Neutron router wire shape — the detail screen batch-reads
 * `GET /v2.0/routers` ONLY to join `router_interface` ports' `device_id` to a
 * router display NAME for the Attached-device link (use-network-detail.ts →
 * routerNames). The join reads `id` + `name` off each router; nothing else.
 */
export interface MockRouterRef {
  id: string;
  name: string;
}

/** Full Neutron network (the PRIMARY GET /networks/{id} read). */
export interface MockNetworkDetail extends MockNetwork {
  description?: string | null;
  created_at?: string;
  updated_at?: string;
  "provider:segmentation_id"?: number | string;
}

/* ----------------------------- detail fixtures ---------------------------- */

function sn(
  network_id: string,
  id: string,
  name: string,
  cidr: string,
  ip_version: 4 | 6,
  gateway_ip: string | null,
  enable_dhcp: boolean,
  dns_nameservers: string[],
  extra: Pick<MockSubnet, "allocation_pools" | "host_routes"> = {},
): MockSubnet {
  return {
    id,
    name,
    network_id,
    cidr,
    ip_version,
    gateway_ip,
    enable_dhcp,
    dns_nameservers,
    ...extra,
  };
}

/**
 * Full detail records keyed by the SAME ids the list uses (so a row Name click
 * lands on a populated page). Designed to give the suite, side by side:
 *   prod-internal  ACTIVE · private · 2 subnets · ports incl. compute + router
 *                  → blockerPorts NON-empty → Delete opens the BLOCKER dialog
 *   staging-net    ACTIVE · private · 1 subnet · ports dhcp + distributed only
 *                  → blockerPorts empty → Delete proceeds (confirm → DELETE)
 *   edge-uplink    DOWN   · external · 0 subnets → Subnets EMPTY state
 *   legacy-flat    ERROR  · private · 1 subnet → fault panel
 */
export function detailNetworks(): Record<string, MockNetworkDetail> {
  const base = Object.fromEntries(makeNetworks().map((n) => [n.id, n]));
  const pick = (name: string): MockNetwork => base[NET_IDS[name]];
  return {
    [NET_IDS["prod-internal"]]: {
      ...pick("prod-internal"),
      description: "Primary production tenant network for the EU web tier.",
      created_at: "2026-06-08T10:02:00Z",
      updated_at: "2026-06-24T16:48:00Z",
      "provider:segmentation_id": 1042,
    },
    [NET_IDS["staging-net"]]: {
      ...pick("staging-net"),
      description: "Staging environment network.",
      created_at: "2026-06-10T09:00:00Z",
      updated_at: "2026-06-20T11:30:00Z",
      "provider:segmentation_id": 1190,
    },
    [NET_IDS["edge-uplink"]]: {
      ...pick("edge-uplink"),
      description: "",
      created_at: "2026-05-30T08:00:00Z",
      updated_at: "2026-06-01T08:00:00Z",
    },
    [NET_IDS["legacy-flat"]]: {
      ...pick("legacy-flat"),
      description: "Legacy flat segment pending decommission.",
      created_at: "2026-04-01T00:00:00Z",
      updated_at: "2026-06-02T00:00:00Z",
    },
  };
}

export function detailSubnets(): Record<string, MockSubnet[]> {
  const P = NET_IDS["prod-internal"];
  const S = NET_IDS["staging-net"];
  const L = NET_IDS["legacy-flat"];
  return {
    [P]: [
      // Carries a pool and a route so the Edit dialog has something real to
      // prefill, and losing them is observable.
      sn(P, "sn-prod-v4", "prod-internal-v4", "10.20.0.0/24", 4, "10.20.0.1", true, ["1.1.1.1", "9.9.9.9"], {
        allocation_pools: [{ start: "10.20.0.10", end: "10.20.0.20" }],
        host_routes: [{ destination: "10.99.0.0/16", nexthop: "10.20.0.1" }],
      }),
      sn(P, "sn-prod-v6", "prod-internal-v6", "fd00:20:20::/64", 6, "fd00:20:20::1", true, ["2606:4700:4700::1111"]),
    ],
    [S]: [
      sn(S, "sn-stg-v4", "staging-net-v4", "10.30.0.0/24", 4, "10.30.0.1", true, []),
    ],
    [NET_IDS["edge-uplink"]]: [],
    [L]: [
      sn(L, "sn-legacy-v4", "legacy-flat-v4", "192.168.50.0/24", 4, "192.168.50.1", false, []),
    ],
  };
}

/**
 * Ports per network — keyed by id, feeds the Ports table AND the delete
 * pre-flight. prod-internal carries a compute + a router_interface port (both
 * BLOCK the delete); staging-net carries only dhcp + distributed ports, which
 * Neutron cascades (never block).
 */
export function detailPorts(): Record<string, MockDetailPort[]> {
  const P = NET_IDS["prod-internal"];
  const S = NET_IDS["staging-net"];
  const L = NET_IDS["legacy-flat"];
  return {
    [P]: [
      {
        id: "p-prod-1",
        server_name: "web-prod-01",
        ipv4: ["10.20.0.21"],
        mac_address: "fa:16:3e:aa:11:22",
        device_owner: "compute:nova",
        device_id: "a3f9c21e-7b04-4f10-9c2a-1111aaaa2222",
        status: "ACTIVE",
        origin_data: { security_groups: ["default", "web"] },
      },
      {
        id: "p-prod-2",
        ipv4: ["10.20.0.1"],
        mac_address: "fa:16:3e:bb:33:44",
        device_owner: "network:router_interface",
        device_id: "router-prod-01",
        status: "ACTIVE",
        origin_data: { security_groups: [] },
      },
      {
        id: "p-prod-3",
        ipv4: ["10.20.0.10"],
        mac_address: "fa:16:3e:cc:55:66",
        device_owner: "network:dhcp",
        status: "ACTIVE",
        origin_data: { security_groups: [] },
      },
      {
        id: "p-prod-4",
        ipv4: ["203.0.113.7"],
        mac_address: "fa:16:3e:dd:77:88",
        device_owner: "network:floatingip",
        status: "ACTIVE",
        origin_data: { security_groups: [] },
      },
    ],
    [S]: [
      {
        id: "p-stg-1",
        ipv4: ["10.30.0.10"],
        mac_address: "fa:16:3e:01:02:03",
        device_owner: "network:dhcp",
        status: "ACTIVE",
        origin_data: { security_groups: [] },
      },
      {
        // staging-net is the suite's DELETABLE fixture, so both its ports must be
        // ones Neutron cascades. A floating-IP port is not auto-deleted and would
        // block; the OVN metadata port is auto-deleted.
        id: "p-stg-2",
        ipv4: ["10.30.0.2"],
        mac_address: "fa:16:3e:04:05:06",
        device_owner: "network:distributed",
        status: "ACTIVE",
        origin_data: { security_groups: [] },
      },
    ],
    [NET_IDS["edge-uplink"]]: [],
    [L]: [
      {
        id: "p-legacy-1",
        ipv4: ["192.168.50.10"],
        mac_address: "fa:16:3e:07:08:09",
        device_owner: "network:dhcp",
        status: "DOWN",
        origin_data: { security_groups: [] },
      },
    ],
  };
}

/**
 * Routers the batched `GET /v2.0/routers` read returns. The id MUST match the
 * `device_id` of the prod-internal `network:router_interface` port (p-prod-2 →
 * "router-prod-01") so the Attached-device cell resolves that id to the router
 * NAME ("prod-router") and links to /routers/router-prod-01. A second unrelated
 * router is included to prove the join picks the right one by id.
 */
export function detailRouters(): MockRouterRef[] {
  return [
    { id: "router-prod-01", name: "prod-router" },
    { id: "router-other-99", name: "edge-router" },
  ];
}

/**
 * Security groups the batched `GET /v2.0/security-groups` read returns.
 *
 * The Ports table joins a port's `security_groups` ids against this to print
 * NAMES; Neutron returns ids there. An id with no entry falls back to itself,
 * which is what the `p-prod-1` fixture (groups "default"/"web") exercises.
 */
export function detailSecurityGroups(): MockRouterRef[] {
  return [
    { id: "sg-default-01", name: "default" },
    { id: "sg-web-02", name: "web-tier" },
  ];
}

export function detailDhcpAgents(): Record<string, MockDhcpAgent[]> {
  return {
    [NET_IDS["prod-internal"]]: [
      { id: "agent-1", host: "net-agent-eu1-01", alive: true, admin_state_up: true },
      { id: "agent-2", host: "net-agent-eu1-02", alive: true, admin_state_up: true },
    ],
    [NET_IDS["staging-net"]]: [
      { id: "agent-3", host: "net-agent-eu1-03", alive: true, admin_state_up: true },
    ],
  };
}

/* ------------------------------ detail context ---------------------------- */

export interface NetworkDetailMockCtx {
  networks: MockNetwork[];
  detail: Record<string, MockNetworkDetail>;
  subnets: Record<string, MockSubnet[]>;
  ports: Record<string, MockDetailPort[]>;
  agents: Record<string, MockDhcpAgent[]>;
  /** Routers the batched join read returns (id→name for router-interface ports). */
  routers: MockRouterRef[];
  /** Security groups the batched join read returns (id→name for the Ports table). */
  securityGroups: MockRouterRef[];
  delayMs: number;
  admin: boolean;
  /**
   * Mutable failure switches read at REQUEST time, so a spec can flip one off
   * and click Retry to assert recovery. `networkGet` 500s the PRIMARY read
   * (→ page error / Retry); `notFound` makes the PRIMARY read 404 (→ not-found);
   * the section flags reject a single sub-read (→ that section's error slot);
   * `subnetDelete409` / `networkDelete409` drive honest 409 outcomes.
   */
  fail: {
    networkGet: boolean;
    notFound: boolean;
    subnets: boolean;
    ports: boolean;
    dhcp: boolean;
    /** 500 the batched routers read → name join falls back to the router id. */
    routers: boolean;
    subnetDelete409: Set<string>;
    networkDelete409: Set<string>;
  };
  /** Recorded calls (+ bodies) so a spec can assert the write fan-out. */
  calls: {
    networkGet: string[];
    subnetsGet: string[];
    dhcpGet: string[];
    portsGet: string[];
    routersGet: string[];
    networkPut: Array<{ id: string; body: Record<string, unknown> }>;
    tagsPut: Array<{ id: string; tags: string[] }>;
    subnetPost: Array<Record<string, unknown>>;
    subnetPut: Array<{ id: string; body: Record<string, unknown> }>;
    subnetDelete: string[];
    networkDelete: string[];
  };
}

export interface NetworkDetailMockInit {
  admin?: boolean;
  detail?: Record<string, MockNetworkDetail>;
  subnets?: Record<string, MockSubnet[]>;
  ports?: Record<string, MockDetailPort[]>;
  agents?: Record<string, MockDhcpAgent[]>;
  routers?: MockRouterRef[];
  securityGroups?: MockRouterRef[];
  delayMs?: number;
  fail?: Partial<NetworkDetailMockCtx["fail"]>;
}

/** Seed token + catalog + a session snapshot (admin → roles:["admin"]). */
async function seedNetworkDetailEnv(page: Page, admin: boolean, region = REGION) {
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
      // Always (over)write so the admin/project-user role is deterministic.
      window.sessionStorage.setItem("cloudfarm.session", JSON.stringify(session));
    },
    [region, admin] as const,
  );
}

/** Apply a PUT /networks/{id} patch onto the stored detail so a refetch reflects it. */
function applyNetworkPatch(net: MockNetworkDetail, patch: Record<string, unknown>): MockNetworkDetail {
  const next: MockNetworkDetail = { ...net };
  if (typeof patch.name === "string") next.name = patch.name;
  if ("description" in patch) next.description = (patch.description as string) ?? "";
  if (typeof patch.admin_state_up === "boolean") next.admin_state_up = patch.admin_state_up;
  if (typeof patch.mtu === "number") next.mtu = patch.mtu;
  if (typeof patch.port_security_enabled === "boolean") next.port_security_enabled = patch.port_security_enabled;
  if (typeof patch.shared === "boolean") next.shared = patch.shared;
  if (typeof patch["router:external"] === "boolean") next["router:external"] = patch["router:external"] as boolean;
  return next;
}

/* ----------------------------- detail installer --------------------------- */

export async function installNetworkDetailMock(
  page: Page,
  init: NetworkDetailMockInit = {},
): Promise<NetworkDetailMockCtx> {
  const ctx: NetworkDetailMockCtx = {
    networks: makeNetworks(),
    detail: init.detail ?? detailNetworks(),
    subnets: init.subnets ?? detailSubnets(),
    ports: init.ports ?? detailPorts(),
    agents: init.agents ?? detailDhcpAgents(),
    routers: init.routers ?? detailRouters(),
    securityGroups: init.securityGroups ?? detailSecurityGroups(),
    delayMs: init.delayMs ?? 0,
    admin: init.admin ?? false,
    fail: {
      networkGet: init.fail?.networkGet ?? false,
      notFound: init.fail?.notFound ?? false,
      subnets: init.fail?.subnets ?? false,
      ports: init.fail?.ports ?? false,
      dhcp: init.fail?.dhcp ?? false,
      routers: init.fail?.routers ?? false,
      subnetDelete409: init.fail?.subnetDelete409 ?? new Set<string>(),
      networkDelete409: init.fail?.networkDelete409 ?? new Set<string>(),
    },
    calls: {
      networkGet: [], subnetsGet: [], dhcpGet: [], portsGet: [], routersGet: [],
      networkPut: [], tagsPut: [], subnetPost: [], subnetPut: [],
      subnetDelete: [], networkDelete: [],
    },
  };

  await seedNetworkDetailEnv(page, ctx.admin);

  // Catch-alls (lowest precedence): unmocked calls 404 instead of hanging.
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => quietUnmodeledOpenstack(route));

  // Sidebar-count surfaces (shell) — succeed quietly so the console has 0 errors.
  await page.route("**/api/v1/extension/servers**", (route) => json(route, { servers: [] }));
  await page.route("**/api/v1/extension/volumes", (route) => json(route, { count: 0, volumes: [] }));
  await page.route("**/api/v1/extension/volume_snapshots", (route) => json(route, { count: 0, volume_snapshots: [] }));
  await page.route("**/api/v1/contrib/regions", (route) => json(route, [REGION]));
  await page.route("**/api/v1/query**", (route) =>
    json(route, { status: "success", data: { resultType: "vector", result: [{ metric: {}, value: [1_718_900_000, "1"] as [number, string] }] } }),
  );

  // Ports — skyline GET /extension/ports?network_id={id} (table + pre-flight).
  await page.route("**/api/v1/extension/ports**", async (route) => {
    const url = new URL(route.request().url());
    const nid = url.searchParams.get("network_id") ?? "";
    ctx.calls.portsGet.push(route.request().url());
    if (ctx.delayMs) await sleep(ctx.delayMs);
    if (ctx.fail.ports) return json(route, { NeutronError: { message: "ports boom" } }, 500);
    return json(route, { ports: ctx.ports[nid] ?? [] });
  });

  // Neutron (direct) — registered LAST (highest precedence). Dispatch by path.
  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const path = new URL(req.url()).pathname;
    if (!path.includes("/neutron/")) return quietUnmodeledOpenstack(route);

    const body = (): Record<string, unknown> => {
      try { return JSON.parse(req.postData() ?? "{}"); } catch { return {}; }
    };
    const idOf = (re: RegExp): string => decodeURIComponent(re.exec(path)?.[1] ?? "");

    /* ---- tags PUT (before bare /networks/{id}) ---- */
    if (method === "PUT" && /\/networks\/([^/]+)\/tags$/.test(path)) {
      const id = idOf(/\/networks\/([^/]+)\/tags$/);
      const tags = (body().tags as string[]) ?? [];
      ctx.calls.tagsPut.push({ id, tags });
      return json(route, { tags });
    }

    /* ---- dhcp-agents GET (admin only; before bare /networks/{id}) ---- */
    if (method === "GET" && /\/networks\/([^/]+)\/dhcp-agents$/.test(path)) {
      const id = idOf(/\/networks\/([^/]+)\/dhcp-agents$/);
      ctx.calls.dhcpGet.push(req.url());
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.dhcp) return json(route, { NeutronError: { message: "dhcp boom" } }, 500);
      return json(route, { agents: ctx.agents[id] ?? [] });
    }

    /* ---- routers list GET (batched id→name join for router-interface ports) ---- */
    if (method === "GET" && /\/routers$/.test(path)) {
      ctx.calls.routersGet.push(req.url());
      if (ctx.delayMs) await sleep(ctx.delayMs);
      // Best-effort read: a failure just falls the Attached-device link text
      // back to the router id (the page never breaks).
      if (ctx.fail.routers) return json(route, { NeutronError: { message: "routers boom" } }, 500);
      return json(route, { routers: ctx.routers });
    }

    /* ---- security-groups list GET (batched id→name join for the Ports table) ---- */
    // Best-effort, like the routers read: a failure just leaves the raw group
    // ids in the Security groups cell and never breaks the page.
    if (method === "GET" && /\/security-groups$/.test(path)) {
      return json(route, { security_groups: ctx.securityGroups });
    }

    /* ---- networks list GET ---- */
    if (method === "GET" && /\/networks$/.test(path)) {
      ctx.calls.networkGet.push(req.url());
      return json(route, { networks: ctx.networks });
    }

    /* ---- network detail GET (PRIMARY → page state) ---- */
    if (method === "GET" && /\/networks\/([^/]+)$/.test(path)) {
      const id = idOf(/\/networks\/([^/]+)$/);
      ctx.calls.networkGet.push(req.url());
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.networkGet) return json(route, { NeutronError: { message: "boom" } }, 500);
      const net = ctx.detail[id];
      if (ctx.fail.notFound || !net) return json(route, { NeutronError: { type: "NetworkNotFound" } }, 404);
      return json(route, { network: net });
    }

    /* ---- network PUT (Edit) — mutate stored detail so the refetch reflects ---- */
    if (method === "PUT" && /\/networks\/([^/]+)$/.test(path)) {
      const id = idOf(/\/networks\/([^/]+)$/);
      const patch = (body().network as Record<string, unknown>) ?? {};
      ctx.calls.networkPut.push({ id, body: patch });
      if (ctx.detail[id]) ctx.detail[id] = applyNetworkPatch(ctx.detail[id], patch);
      return json(route, { network: ctx.detail[id] });
    }

    /* ---- network DELETE ---- */
    if (method === "DELETE" && /\/networks\/([^/]+)$/.test(path)) {
      const id = idOf(/\/networks\/([^/]+)$/);
      ctx.calls.networkDelete.push(id);
      if (ctx.fail.networkDelete409.has(id)) {
        return json(route, { NeutronError: { type: "NetworkInUse", message: "in use" } }, 409);
      }
      ctx.networks = ctx.networks.filter((n) => n.id !== id);
      delete ctx.detail[id];
      return route.fulfill({ status: 204, body: "" });
    }

    /* ---- subnets list GET ---- */
    if (method === "GET" && /\/subnets$/.test(path)) {
      const nid = new URL(req.url()).searchParams.get("network_id") ?? "";
      ctx.calls.subnetsGet.push(req.url());
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.subnets) return json(route, { NeutronError: { message: "subnets boom" } }, 500);
      return json(route, { subnets: ctx.subnets[nid] ?? [] });
    }

    /* ---- subnet POST (Add) ---- */
    if (method === "POST" && /\/subnets$/.test(path)) {
      const sub = (body().subnet as Record<string, unknown>) ?? {};
      ctx.calls.subnetPost.push(sub);
      const nid = String(sub.network_id ?? "");
      const created: MockSubnet = {
        id: `sn-new-${Math.random().toString(36).slice(2, 8)}`,
        name: String(sub.name ?? ""),
        network_id: nid,
        cidr: String(sub.cidr ?? ""),
        ip_version: (sub.ip_version as 4 | 6) ?? 4,
        gateway_ip: (sub.gateway_ip as string) ?? null,
        enable_dhcp: (sub.enable_dhcp as boolean) ?? true,
        dns_nameservers: (sub.dns_nameservers as string[]) ?? [],
      };
      (ctx.subnets[nid] ??= []).push(created);
      return json(route, { subnet: created });
    }

    /* ---- subnet PUT (Edit) ---- */
    if (method === "PUT" && /\/subnets\/([^/]+)$/.test(path)) {
      const id = idOf(/\/subnets\/([^/]+)$/);
      const patch = (body().subnet as Record<string, unknown>) ?? {};
      ctx.calls.subnetPut.push({ id, body: patch });
      return json(route, { subnet: { id, ...patch } });
    }

    /* ---- subnet DELETE ---- */
    if (method === "DELETE" && /\/subnets\/([^/]+)$/.test(path)) {
      const id = idOf(/\/subnets\/([^/]+)$/);
      ctx.calls.subnetDelete.push(id);
      if (ctx.fail.subnetDelete409.has(id)) {
        return json(route, { NeutronError: { type: "SubnetInUse", message: "ports hold IPs" } }, 409);
      }
      for (const nid of Object.keys(ctx.subnets)) {
        ctx.subnets[nid] = ctx.subnets[nid].filter((s) => s.id !== id);
      }
      return route.fulfill({ status: 204, body: "" });
    }

    return quietUnmodeledOpenstack(route);
  });

  return ctx;
}

/* ========================================================================== *
 *  CREATE HARNESS — /networks/new (NetworksCreateClient)                      *
 *                                                                            *
 *  The create screen creates a network and (unless skipped) its first subnet *
 *  SEQUENTIALLY and DIRECT to Neutron via the proxy + X-Auth-Token           *
 *  (use-create-network.ts — skyline /extension/* is read-only):              *
 *    1. POST /v2.0/networks                 (network FIRST → 201 { network }) *
 *    2. POST /v2.0/subnets                  (subnet SECOND, carries the new   *
 *                                            network_id → 201 { subnet })     *
 *                                                                            *
 *  This harness records the MUTATING calls in chronological `order` so a spec *
 *  can assert the POST ORDER (network before subnet) and inspect each POST    *
 *  body (the subnet body must carry the new network_id and OMIT the IPv6      *
 *  "(none)" sentinel). It also serves:                                        *
 *    - GET /v2.0/networks           → the LIST nav target (success navigates  *
 *                                     to /networks; the new network appears)  *
 *    - GET /v2.0/networks/{id}      → the SUBNET-ERROR nav target (the network*
 *                                     exists with no subnet → detail page)    *
 *    - GET /v2.0/subnets?network_id → that detail page's Subnets section      *
 *    - GET /extension/ports         → that detail page's Ports section ([])   *
 *                                                                            *
 *  `fail.networkPost` 500s step 1 (→ "Network creation failed", NO subnet     *
 *  POST, STAY on the form). `fail.subnetPost` 500s step 2 (→ "Subnet creation *
 *  failed", the network EXISTS → navigate to its detail page).               *
 *  `admin` seeds an admin-roled session so the create screen exposes the      *
 *  admin-only block (shared / external / provider) — those keys then appear   *
 *  in the network POST body; for a project user they are absent.             *
 * ========================================================================== */

export interface NetworkCreateMockCtx {
  /** Grows as network POSTs succeed — the LIST read returns this set. */
  networks: MockNetworkDetail[];
  /** Subnets per created network id — the detail Subnets section reads this. */
  subnets: Record<string, MockSubnet[]>;
  admin: boolean;
  delayMs: number;
  fail: { networkPost: boolean; subnetPost: boolean; networkPostMessage: string };
  /** The id Neutron assigned to the most recent successful network POST. */
  lastCreatedId: string | null;
  calls: {
    /** Chronological MUTATING-call log, e.g. ["POST:network","POST:subnet"]. */
    order: string[];
    /** Each POST /networks inner `network` body, in order. */
    networkPost: Array<Record<string, unknown>>;
    /** Each POST /subnets inner `subnet` body, in order. */
    subnetPost: Array<Record<string, unknown>>;
    /** Each GET /networks (list) request URL. */
    list: string[];
  };
}

export interface NetworkCreateMockInit {
  admin?: boolean;
  /** Seed networks already present on the list before any create. */
  networks?: MockNetworkDetail[];
  delayMs?: number;
  /** `networkPostMessage` overrides the mock's default `"quota"` NeutronError
   *  message text. */
  fail?: { networkPost?: boolean; subnetPost?: boolean; networkPostMessage?: string };
}

/** Deterministic created-network id sequence so specs can assert on it. */
let createIdSeq = 0;
function nextCreatedId(): string {
  createIdSeq += 1;
  return `net-new-${createIdSeq}-0000-0000-0000-000000000000`;
}

/** Seed token + catalog + a session snapshot (admin → roles include "admin"). */
async function seedNetworkCreateEnv(page: Page, admin: boolean, region = REGION) {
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
      // Always (over)write so the admin/project-user role is deterministic.
      window.sessionStorage.setItem("cloudfarm.session", JSON.stringify(session));
    },
    [region, admin] as const,
  );
}

/** Build a full network detail record from a POST /networks inner body. */
function networkFromPost(id: string, nb: Record<string, unknown>): MockNetworkDetail {
  return {
    id,
    name: String(nb.name ?? ""),
    status: "ACTIVE",
    admin_state_up: nb.admin_state_up !== false,
    shared: Boolean(nb.shared),
    "router:external": Boolean(nb["router:external"]),
    "provider:network_type": nb["provider:network_type"] as string | undefined,
    subnets: [],
    mtu: nb.mtu as number | undefined,
    port_security_enabled: nb.port_security_enabled as boolean | undefined,
    availability_zones: nb.availability_zone_hints as string[] | undefined,
    tags: [],
    project_id: "proj-a-0001",
    description: (nb.description as string) ?? "",
    created_at: "2026-06-28T12:00:00Z",
    updated_at: "2026-06-28T12:00:00Z",
  };
}

export async function installNetworkCreateMock(
  page: Page,
  init: NetworkCreateMockInit = {},
): Promise<NetworkCreateMockCtx> {
  createIdSeq = 0;
  const ctx: NetworkCreateMockCtx = {
    networks: init.networks ?? [],
    subnets: {},
    admin: init.admin ?? false,
    delayMs: init.delayMs ?? 0,
    fail: {
      networkPost: init.fail?.networkPost ?? false,
      subnetPost: init.fail?.subnetPost ?? false,
      networkPostMessage: init.fail?.networkPostMessage ?? "quota",
    },
    lastCreatedId: null,
    calls: { order: [], networkPost: [], subnetPost: [], list: [] },
  };

  await seedNetworkCreateEnv(page, ctx.admin);

  // Catch-alls (lowest precedence): unmocked calls 404 instead of hanging.
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => quietUnmodeledOpenstack(route));

  // Sidebar-count surfaces (shell) — succeed quietly so the console has 0 errors.
  await page.route("**/api/v1/extension/servers**", (route) => json(route, { servers: [] }));
  await page.route("**/api/v1/extension/volumes", (route) => json(route, { count: 0, volumes: [] }));
  await page.route("**/api/v1/extension/volume_snapshots", (route) => json(route, { count: 0, volume_snapshots: [] }));
  await page.route("**/api/v1/contrib/regions", (route) => json(route, [REGION]));
  await page.route("**/api/v1/query**", (route) =>
    json(route, { status: "success", data: { resultType: "vector", result: [{ metric: {}, value: [1_718_900_000, "1"] as [number, string] }] } }),
  );

  // Subnet-error nav target's Ports section — empty (the subnet never landed).
  await page.route("**/api/v1/extension/ports**", (route) => json(route, { ports: [] }));

  // Neutron (direct) — registered LAST (highest precedence). Dispatch by path.
  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const path = new URL(req.url()).pathname;
    if (!path.includes("/neutron/")) return quietUnmodeledOpenstack(route);

    const body = (): Record<string, unknown> => {
      try { return JSON.parse(req.postData() ?? "{}"); } catch { return {}; }
    };
    const idOf = (re: RegExp): string => decodeURIComponent(re.exec(path)?.[1] ?? "");

    /* ---- network POST (step 1 — FIRST) ---- */
    if (method === "POST" && /\/networks$/.test(path)) {
      const nb = (body().network as Record<string, unknown>) ?? {};
      ctx.calls.networkPost.push(nb);
      ctx.calls.order.push("POST:network");
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.networkPost) {
        return json(route, { NeutronError: { type: "OverQuota", message: ctx.fail.networkPostMessage } }, 409);
      }
      const id = nextCreatedId();
      const net = networkFromPost(id, nb);
      ctx.networks.push(net);
      ctx.lastCreatedId = id;
      return json(route, { network: net }, 201);
    }

    /* ---- subnet POST (step 2 — SECOND, carries the new network_id) ---- */
    if (method === "POST" && /\/subnets$/.test(path)) {
      const sb = (body().subnet as Record<string, unknown>) ?? {};
      ctx.calls.subnetPost.push(sb);
      ctx.calls.order.push("POST:subnet");
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.subnetPost) {
        return json(route, { NeutronError: { type: "BadRequest", message: "cidr overlap" } }, 400);
      }
      const nid = String(sb.network_id ?? "");
      const created: MockSubnet = {
        id: `sn-created-${ctx.calls.subnetPost.length}`,
        name: String(sb.name ?? ""),
        network_id: nid,
        cidr: String(sb.cidr ?? ""),
        ip_version: (sb.ip_version as 4 | 6) ?? 4,
        gateway_ip: (sb.gateway_ip as string) ?? null,
        enable_dhcp: (sb.enable_dhcp as boolean) ?? true,
        dns_nameservers: (sb.dns_nameservers as string[]) ?? [],
      };
      (ctx.subnets[nid] ??= []).push(created);
      const owner = ctx.networks.find((n) => n.id === nid);
      if (owner) owner.subnets = [...owner.subnets, created.id];
      return json(route, { subnet: created }, 201);
    }

    /* ---- networks list GET (the success nav target) ---- */
    if (method === "GET" && /\/networks$/.test(path)) {
      ctx.calls.list.push(req.url());
      if (ctx.delayMs) await sleep(ctx.delayMs);
      return json(route, { networks: ctx.networks });
    }

    /* ---- network detail GET (the subnet-error nav target) ---- */
    if (method === "GET" && /\/networks\/([^/]+)$/.test(path)) {
      const id = idOf(/\/networks\/([^/]+)$/);
      const net = ctx.networks.find((n) => n.id === id);
      if (!net) return json(route, { NeutronError: { type: "NetworkNotFound" } }, 404);
      return json(route, { network: net });
    }

    /* ---- subnets list GET (the detail page's Subnets section) ---- */
    if (method === "GET" && /\/subnets$/.test(path)) {
      const nid = new URL(req.url()).searchParams.get("network_id") ?? "";
      return json(route, { subnets: ctx.subnets[nid] ?? [] });
    }

    // CreateNetworkDialog's AZ-hints probe (use-network-az-hints.ts) fires the
    // moment the dialog opens. Extension absent → the field degrades to
    // "unavailable" (hidden) with no visible error, but an unstubbed 404 still
    // logs a browser console error and fails this harness's console assertion.
    if (method === "GET" && /\/extensions$/.test(path)) {
      return json(route, { extensions: [] });
    }

    return quietUnmodeledOpenstack(route);
  });

  return ctx;
}
