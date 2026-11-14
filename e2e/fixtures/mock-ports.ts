/**
 * Playwright route interception for the Ports (Neutron) section —
 * LIST + CREATE + DETAIL.
 *
 * Mirrors `mock-routers.ts`. The Ports screens read/write DIRECT to Neutron
 * through the OpenStack proxy (`/api/openstack/<region>/neutron/v2.0/...` +
 * X-Auth-Token); the ONE cross-service read is Nova `GET /servers/{id}` (the
 * compute:nova server-name join on list + the detach owner-name join on
 * detail) and Nova `DELETE /servers/{id}/os-interface/{portId}` (detach).
 * There is NO skyline `/extension/ports` read — `use-ports.ts` /
 * `use-port-detail.ts` both call `neutron.listPorts()` / `neutron.getPort()`
 * directly.
 *
 * Transport mocked (mirrors use-ports.ts / use-port-detail.ts /
 * use-create-port.ts / use-port-detail-actions.ts / use-port-actions.ts /
 * src/lib/openstack/neutron.ts / src/lib/openstack/nova.ts):
 *
 *   NEUTRON (direct, proxy `/api/openstack/<region>/neutron/v2.0`)
 *     GET    /ports                    → { ports }      (LIST primary)
 *     GET    /ports/{id}               → { port }       (DETAIL primary)
 *     GET    /networks                 → { networks }   (list name-join + create picker)
 *     GET    /networks/{id}            → { network }    (detail name-join)
 *     GET    /subnets[?network_id=]    → { subnets }    (create picker / detail Add-fixed-IP picker)
 *     GET    /security-groups          → { security_groups } (create picker / detail SG chips + Edit dialog)
 *     GET    /routers/{id}             → { router }     (detail router-owner name join)
 *     POST   /ports                    → { port } 201   (create)
 *     PUT    /ports/{id}               → { port }       (edit / fixed-IPs / pairs / admin-state)
 *     PUT    /ports/{id}/tags          → { tags }        (edit tags)
 *     DELETE /ports/{id}               → 204 | 409 PortInUse
 *   NOVA (direct, proxy `/api/openstack/<region>/nova/v2.1`)
 *     GET    /servers                            → { servers } (list name join + Attach picker)
 *     GET    /servers/{id}                       → { server }  (detail name join)
 *     DELETE /servers/{id}/os-interface/{portId} → 202/204     (detach)
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";

/* --------------------------------- types ---------------------------------- */

export interface MockFixedIp {
  ip_address: string;
  subnet_id: string;
}
export interface MockAddressPair {
  ip_address: string;
  mac_address?: string;
}

/** Neutron port wire shape (subset the list/detail map). */
export interface MockPort {
  id: string;
  name: string;
  network_id: string;
  fixed_ips: MockFixedIp[];
  status: "ACTIVE" | "DOWN" | "BUILD" | "ERROR" | "N/A";
  admin_state_up: boolean;
  mac_address: string;
  device_owner: string;
  device_id: string;
  security_groups: string[];
  port_security_enabled: boolean;
  "binding:vnic_type"?: string;
  project_id?: string;
  tags?: string[];
  description?: string | null;
  created_at?: string;
  updated_at?: string;
  allowed_address_pairs?: MockAddressPair[];
  dns_name?: string;
  dns_domain?: string;
}

export interface MockNetwork {
  id: string;
  name: string;
  status: "ACTIVE";
  admin_state_up: true;
  shared: boolean;
  "router:external": boolean;
  subnets: string[];
}

export interface MockSubnet {
  id: string;
  name: string;
  network_id: string;
  cidr: string;
  ip_version: 4 | 6;
  gateway_ip?: string | null;
}

export interface MockSecurityGroup {
  id: string;
  name: string;
  description: string;
  security_group_rules: unknown[];
}

export interface MockServer {
  id: string;
  name: string;
  status: string;
}

export interface MockRouter {
  id: string;
  name: string;
}

/* ------------------------------ list fixtures ----------------------------- */

const PROJ = "proj-a-0001";
const NET_PROD = "a1b2c3d4-1e2f-4a3b-8c4d-0f1a2b3c4d50";
const NET_SHARED = "c3d4e5f6-3a4b-4c5d-8e6f-2b3c4d5e6f72";

export function makeNetworks(): MockNetwork[] {
  return [
    { id: NET_PROD, name: "prod-vpc", status: "ACTIVE", admin_state_up: true, shared: false, "router:external": false, subnets: ["sub-1"] },
    { id: NET_SHARED, name: "shared-services", status: "ACTIVE", admin_state_up: true, shared: true, "router:external": false, subnets: ["sub-2"] },
  ];
}

export function makeSubnets(): MockSubnet[] {
  return [
    { id: "sub-1", name: "prod-web", network_id: NET_PROD, cidr: "10.0.0.0/24", ip_version: 4, gateway_ip: "10.0.0.1" },
    { id: "sub-1b", name: "prod-app", network_id: NET_PROD, cidr: "10.0.1.0/24", ip_version: 4, gateway_ip: "10.0.1.1" },
    { id: "sub-2", name: "shared-a", network_id: NET_SHARED, cidr: "10.1.0.0/24", ip_version: 4, gateway_ip: "10.1.0.1" },
  ];
}

export function makeSecurityGroups(): MockSecurityGroup[] {
  return [
    {
      id: "sg-default",
      name: "default",
      description: "Default security group",
      security_group_rules: [
        // Intra-group ingress (self peer) + egress-any — the seeded default pair.
        { id: "sgr-def-in", direction: "ingress", protocol: null, port_range_min: null, port_range_max: null, remote_ip_prefix: null, remote_group_id: "sg-default", ethertype: "IPv4", description: "" },
        { id: "sgr-def-out", direction: "egress", protocol: null, port_range_min: null, port_range_max: null, remote_ip_prefix: null, remote_group_id: null, ethertype: "IPv4", description: "" },
      ],
    },
    {
      id: "sg-web",
      name: "web",
      description: "Web tier ingress",
      security_group_rules: [
        { id: "sgr-web-80", direction: "ingress", protocol: "tcp", port_range_min: 80, port_range_max: 80, remote_ip_prefix: "0.0.0.0/0", remote_group_id: null, ethertype: "IPv4", description: "HTTP" },
        { id: "sgr-web-443", direction: "ingress", protocol: "tcp", port_range_min: 443, port_range_max: 443, remote_ip_prefix: "0.0.0.0/0", remote_group_id: null, ethertype: "IPv4", description: "HTTPS" },
        { id: "sgr-web-out", direction: "egress", protocol: null, port_range_min: null, port_range_max: null, remote_ip_prefix: null, remote_group_id: null, ethertype: "IPv4", description: "" },
      ],
    },
  ];
}

export function makeServers(): MockServer[] {
  return [
    { id: "srv-web-01", name: "web-01", status: "ACTIVE" },
    { id: "srv-app-02", name: "app-02", status: "ACTIVE" },
  ];
}

export function makeRouters(): MockRouter[] {
  return [{ id: "rtr-edge-01", name: "edge-router" }];
}

/**
 * Ten ports spanning every status + attachment class that
 * `attachmentOf`/`portStatusMeta` distinguish:
 *   reserved-db-vip   DOWN    · unattached          · editable, portSecurity ON, 1 SG, 1 fixed IP
 *   web-01-eth0       ACTIVE  · compute:nova         · attached to web-01, editable=false (instance-managed)
 *   (unnamed)         ACTIVE  · router_interface     · attached to edge-router → short-id fallback
 *   (unnamed)         ACTIVE  · router_gateway       · attached to edge-router
 *   (unnamed)         ACTIVE  · router_centralized_snat · SYSTEM facet, NOT router facet
 *   (unnamed)         ACTIVE  · dhcp                 · system, unnamed → short-id fallback
 *   fip-agent-port    ACTIVE  · floatingip           · system
 *   staging-reserved  BUILD   · unattached           · transitioning
 *   broken-port       ERROR   · unattached           · error bucket
 *   noaddr-port       DOWN    · unattached           · portSecurity OFF, no SGs, no fixed IPs
 */
export function makePorts(): MockPort[] {
  return [
    {
      id: "b1c2d3e4-1a2b-4c3d-8e4f-0a1b2c3d4e50",
      name: "reserved-db-vip",
      network_id: NET_PROD,
      fixed_ips: [{ ip_address: "10.0.0.42", subnet_id: "sub-1" }],
      status: "DOWN",
      admin_state_up: true,
      mac_address: "fa:16:3e:11:22:33",
      device_owner: "",
      device_id: "",
      security_groups: ["sg-default"],
      port_security_enabled: true,
      project_id: PROJ,
      tags: ["reserved"],
      description: "Reserved IP for the DB VIP.",
      created_at: "2026-06-01T10:00:00Z",
      updated_at: "2026-06-01T10:00:00Z",
      allowed_address_pairs: [],
    },
    {
      id: "c2d3e4f5-2b3c-4d4e-9f5a-1b2c3d4e5f61",
      name: "web-01-eth0",
      network_id: NET_PROD,
      fixed_ips: [{ ip_address: "10.0.0.11", subnet_id: "sub-1" }],
      status: "ACTIVE",
      admin_state_up: true,
      mac_address: "fa:16:3e:44:55:66",
      device_owner: "compute:nova",
      device_id: "srv-web-01",
      security_groups: ["sg-default", "sg-web"],
      port_security_enabled: true,
      project_id: PROJ,
      tags: [],
      description: "",
      created_at: "2026-06-02T09:00:00Z",
      updated_at: "2026-06-20T12:00:00Z",
      allowed_address_pairs: [],
    },
    {
      id: "d3e4f5a6-3c4d-4e5f-8a6b-2c3d4e5f6a72",
      name: "",
      network_id: NET_SHARED,
      fixed_ips: [{ ip_address: "10.1.0.1", subnet_id: "sub-2" }],
      status: "ACTIVE",
      admin_state_up: true,
      mac_address: "fa:16:3e:77:88:99",
      device_owner: "network:router_interface",
      device_id: "rtr-edge-01",
      security_groups: [],
      port_security_enabled: false,
      project_id: PROJ,
      tags: [],
      description: "",
      allowed_address_pairs: [],
    },
    {
      id: "e0a1b2c3-4d5e-4f6a-9b7c-1a2b3c4d5e60",
      name: "",
      network_id: NET_SHARED,
      fixed_ips: [{ ip_address: "203.0.113.9", subnet_id: "sub-2" }],
      status: "ACTIVE",
      admin_state_up: true,
      mac_address: "fa:16:3e:aa:aa:aa",
      device_owner: "network:router_gateway",
      device_id: "rtr-edge-01",
      security_groups: [],
      port_security_enabled: false,
      project_id: PROJ,
      tags: [],
      description: "",
      allowed_address_pairs: [],
    },
    {
      id: "f1b2c3d4-5e6f-4a7b-8c9d-2b3c4d5e6f71",
      name: "",
      network_id: NET_SHARED,
      fixed_ips: [{ ip_address: "10.1.0.5", subnet_id: "sub-2" }],
      status: "ACTIVE",
      admin_state_up: true,
      mac_address: "fa:16:3e:bb:bb:bb",
      device_owner: "network:router_centralized_snat",
      device_id: "rtr-edge-01",
      security_groups: [],
      port_security_enabled: false,
      project_id: PROJ,
      tags: [],
      description: "",
      allowed_address_pairs: [],
    },
    {
      id: "e4f5a6b7-4d5e-4f6a-9b7c-3d4e5f6a7b83",
      name: "",
      network_id: NET_PROD,
      fixed_ips: [{ ip_address: "10.0.0.2", subnet_id: "sub-1" }],
      status: "ACTIVE",
      admin_state_up: true,
      mac_address: "fa:16:3e:cc:cc:cc",
      device_owner: "network:dhcp",
      device_id: "dhcp-agent-1",
      security_groups: [],
      port_security_enabled: false,
      project_id: PROJ,
      tags: [],
      description: "",
      allowed_address_pairs: [],
    },
    {
      id: "a9b8c7d6-5e4f-4a3b-8c2d-1e0f9a8b7c65",
      name: "fip-agent-port",
      network_id: NET_SHARED,
      fixed_ips: [{ ip_address: "203.0.113.20", subnet_id: "sub-2" }],
      status: "ACTIVE",
      admin_state_up: true,
      mac_address: "fa:16:3e:dd:dd:dd",
      device_owner: "network:floatingip",
      device_id: "",
      security_groups: [],
      port_security_enabled: false,
      project_id: PROJ,
      tags: [],
      description: "",
      allowed_address_pairs: [],
    },
    {
      id: "f5a6b7c8-5e6f-4a7b-8c8d-4e5f6a7b8c94",
      name: "staging-reserved",
      network_id: NET_PROD,
      fixed_ips: [],
      status: "BUILD",
      admin_state_up: true,
      mac_address: "fa:16:3e:ee:ee:ee",
      device_owner: "",
      device_id: "",
      security_groups: [],
      port_security_enabled: true,
      project_id: PROJ,
      tags: [],
      description: "",
      allowed_address_pairs: [],
    },
    {
      id: "0c1d2e3f-6a7b-4c8d-9e0f-5a6b7c8d9e15",
      name: "broken-port",
      network_id: NET_PROD,
      fixed_ips: [{ ip_address: "10.0.0.99", subnet_id: "sub-1" }],
      status: "ERROR",
      admin_state_up: true,
      mac_address: "fa:16:3e:ff:ff:ff",
      device_owner: "",
      device_id: "",
      security_groups: ["sg-default"],
      port_security_enabled: true,
      project_id: PROJ,
      tags: [],
      description: "",
      allowed_address_pairs: [],
    },
    {
      id: "1d2e3f40-7b8c-4d9e-8f10-6b7c8d9e0f26",
      name: "noaddr-port",
      network_id: NET_PROD,
      fixed_ips: [],
      status: "DOWN",
      admin_state_up: true,
      mac_address: "fa:16:3e:12:34:56",
      device_owner: "",
      device_id: "",
      security_groups: [],
      port_security_enabled: false,
      project_id: PROJ,
      tags: [],
      description: "",
      allowed_address_pairs: [],
    },
  ];
}

/** Port id lookup by name (unnamed rows fall back to name-less filtering by index). */
export const PORT_IDS: Record<string, string> = Object.fromEntries(
  makePorts()
    .filter((p) => p.name)
    .map((p) => [p.name, p.id]),
);

/* --------------------------------- helpers -------------------------------- */

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}
function bodyOf(route: Route): Record<string, unknown> {
  try {
    return JSON.parse(route.request().postData() ?? "{}");
  } catch {
    return {};
  }
}

/** Seed the service catalog + session — mirrors `seedRoutersEnv`. */
export async function seedPortsEnv(page: Page, admin = false, region = REGION) {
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
  await page.route("**/api/v1/extension/ports", (route) => json(route, { ports: [] }));
  await page.route("**/api/v1/contrib/regions", (route) => json(route, [REGION]));
  await page.route("**/api/v1/query**", (route) =>
    json(route, { status: "success", data: { resultType: "vector", result: [{ metric: {}, value: [1_718_900_000, "1"] as [number, string] }] } }),
  );
}

/* ============================================================================ *
 *  LIST + CREATE HARNESS — /ports and /ports/new                               *
 * ============================================================================ */

export interface PortsMockCtx {
  ports: MockPort[];
  networks: MockNetwork[];
  subnets: MockSubnet[];
  securityGroups: MockSecurityGroup[];
  servers: MockServer[];
  routers: MockRouter[];
  delayMs: number;
  admin: boolean;
  /** When true, every BUILD port flips to ACTIVE on the SECOND list read —
   *  exercises `use-ports.ts`'s always-on transition poll (mirrors routers'
   *  `settleBuildAfterFirstRead`). */
  settleBuildAfterFirstRead: boolean;
  fail: { list: boolean; deleteIds: Set<string>; createPost: boolean; createPostMessage: string | null; attach: boolean };
  calls: {
    list: string[];
    networks: string[];
    subnets: string[];
    securityGroups: string[];
    servers: string[];
    deletes: string[];
    createPost: Array<Record<string, unknown>>;
    /** Nova os-interface attaches — { serverId, portId }. */
    attachInterface: Array<{ serverId: string; portId: string }>;
    /** Neutron add_router_interface attaches — { routerId, portId }. */
    addRouterInterface: Array<{ routerId: string; portId: string }>;
  };
}

export interface PortsMockInit {
  ports?: MockPort[];
  networks?: MockNetwork[];
  subnets?: MockSubnet[];
  securityGroups?: MockSecurityGroup[];
  servers?: MockServer[];
  routers?: MockRouter[];
  delayMs?: number;
  admin?: boolean;
  settleBuildAfterFirstRead?: boolean;
  fail?: { list?: boolean; deleteIds?: Set<string>; createPost?: boolean; createPostMessage?: string; attach?: boolean };
  /** 401 on the ports read — auth-fail edge case. */
  authFail?: boolean;
}

let createIdSeq = 0;
function nextCreatedPortId(): string {
  createIdSeq += 1;
  return `port-new-${createIdSeq}-0000-0000-0000-000000000000`;
}

/** Build a port record from a POST /ports inner body. */
function portFromPost(id: string, b: Record<string, unknown>): MockPort {
  const fixedIpsIn = (b.fixed_ips as Array<{ subnet_id?: string; ip_address?: string }> | undefined) ?? [];
  return {
    id,
    name: String(b.name ?? ""),
    network_id: String(b.network_id ?? ""),
    fixed_ips: fixedIpsIn.map((f) => ({ ip_address: f.ip_address ?? "10.0.0.100", subnet_id: f.subnet_id ?? "sub-1" })),
    status: "DOWN",
    admin_state_up: b.admin_state_up !== false,
    mac_address: "fa:16:3e:00:11:22",
    device_owner: "",
    device_id: "",
    security_groups: (b.security_groups as string[] | undefined) ?? [],
    port_security_enabled: b.port_security_enabled !== false,
    "binding:vnic_type": (b["binding:vnic_type"] as string | undefined) ?? "normal",
    project_id: PROJ,
    tags: [],
    description: (b.description as string) ?? "",
    created_at: "2026-06-28T12:00:00Z",
    updated_at: "2026-06-28T12:00:00Z",
    allowed_address_pairs: [],
  };
}

export async function installPortsMock(page: Page, init: PortsMockInit = {}): Promise<PortsMockCtx> {
  createIdSeq = 0;
  const ctx: PortsMockCtx = {
    ports: init.ports ?? makePorts(),
    networks: init.networks ?? makeNetworks(),
    subnets: init.subnets ?? makeSubnets(),
    securityGroups: init.securityGroups ?? makeSecurityGroups(),
    servers: init.servers ?? makeServers(),
    routers: init.routers ?? makeRouters(),
    delayMs: init.delayMs ?? 0,
    admin: init.admin ?? false,
    settleBuildAfterFirstRead: init.settleBuildAfterFirstRead ?? false,
    fail: {
      list: init.fail?.list ?? false,
      deleteIds: init.fail?.deleteIds ?? new Set<string>(),
      createPost: init.fail?.createPost ?? false,
      createPostMessage: init.fail?.createPostMessage ?? null,
      attach: init.fail?.attach ?? false,
    },
    calls: {
      list: [], networks: [], subnets: [], securityGroups: [], servers: [], deletes: [], createPost: [],
      attachInterface: [], addRouterInterface: [],
    },
  };

  await seedPortsEnv(page, ctx.admin);

  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 404));
  await installShellStubs(page);

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;

    if (path.includes("/nova/")) {
      // The server directory — the list's instance names and the Attach
      // dialog's instance picker, both `listServers()` = GET /servers.
      // Checked before the /servers/{id} matches below.
      if (method === "GET" && /\/servers$/.test(path)) {
        return json(route, { servers: ctx.servers });
      }
      // Attach an existing port to an instance — POST /servers/{id}/os-interface.
      const att = /\/servers\/([^/]+)\/os-interface$/.exec(path);
      if (method === "POST" && att) {
        const serverId = decodeURIComponent(att[1]);
        const inner = (bodyOf(route).interfaceAttachment as Record<string, unknown>) ?? {};
        const portId = String(inner.port_id ?? "");
        ctx.calls.attachInterface.push({ serverId, portId });
        if (ctx.fail.attach) {
          return json(
            route,
            { conflictingRequest: { message: "Instance web-01 is not ready to accept a network interface." } },
            409,
          );
        }
        // The port is now bound to the instance → flips to system-managed on refetch.
        ctx.ports = ctx.ports.map((p) =>
          p.id === portId ? { ...p, device_owner: "compute:nova", device_id: serverId } : p,
        );
        return json(route, { interfaceAttachment: { port_id: portId, net_id: "", fixed_ips: [] } });
      }
      const m = /\/servers\/([^/]+)$/.exec(path);
      if (method === "GET" && m) {
        ctx.calls.servers.push(req.url());
        const s = ctx.servers.find((x) => x.id === decodeURIComponent(m[1]));
        if (!s) return json(route, { itemNotFound: { message: "not found" } }, 404);
        return json(route, { server: s });
      }
      return json(route, {}, 404);
    }
    if (!path.includes("/neutron/")) return json(route, {}, 404);

    // Routers list (Attach dialog's router picker — useRouterList).
    if (method === "GET" && /\/routers$/.test(path)) {
      return json(route, { routers: ctx.routers });
    }
    // Attach an existing port to a router — PUT /routers/{id}/add_router_interface.
    const rif = /\/routers\/([^/]+)\/add_router_interface$/.exec(path);
    if (method === "PUT" && rif) {
      const routerId = decodeURIComponent(rif[1]);
      const portId = String(bodyOf(route).port_id ?? "");
      ctx.calls.addRouterInterface.push({ routerId, portId });
      if (ctx.fail.attach) {
        return json(
          route,
          { NeutronError: { type: "BadRequest", message: "Router already has a port on that subnet." } },
          400,
        );
      }
      ctx.ports = ctx.ports.map((p) =>
        p.id === portId ? { ...p, device_owner: "network:router_interface", device_id: routerId } : p,
      );
      return json(route, { id: routerId, port_id: portId });
    }

    // Networks (list name-join + create picker).
    if (method === "GET" && /\/networks$/.test(path)) {
      ctx.calls.networks.push(req.url());
      return json(route, { networks: ctx.networks });
    }
    // Subnets (create picker, filtered client-side by network_id when given).
    if (method === "GET" && /\/subnets$/.test(path)) {
      ctx.calls.subnets.push(req.url());
      return json(route, { subnets: ctx.subnets });
    }
    // Security groups (create picker).
    if (method === "GET" && /\/security-groups$/.test(path)) {
      ctx.calls.securityGroups.push(req.url());
      return json(route, { security_groups: ctx.securityGroups });
    }

    // Ports list.
    if (method === "GET" && /\/ports$/.test(path)) {
      ctx.calls.list.push(req.url());
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (init.authFail) return json(route, { NeutronError: { message: "unauthorized" } }, 401);
      if (ctx.fail.list) return json(route, { NeutronError: { message: "boom" } }, 500);
      // On the SECOND read onward, settle any BUILD port to ACTIVE so the
      // always-on transition poll (use-ports.ts) observes BUILD → ACTIVE.
      if (ctx.settleBuildAfterFirstRead && ctx.calls.list.length >= 2) {
        ctx.ports = ctx.ports.map((p) => (p.status === "BUILD" ? { ...p, status: "ACTIVE" } : p));
      }
      return json(route, { ports: ctx.ports });
    }

    // Port create (POST).
    if (method === "POST" && /\/ports$/.test(path)) {
      const b = (bodyOf(route).port as Record<string, unknown>) ?? {};
      ctx.calls.createPost.push(b);
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.createPost) {
        return json(
          route,
          {
            NeutronError: {
              type: "IpAddressGenerationFailure",
              message:
                ctx.fail.createPostMessage ??
                "Fixed IP allocation on a shared network requires network-owner privileges.",
            },
          },
          403,
        );
      }
      const id = nextCreatedPortId();
      const created = portFromPost(id, b);
      ctx.ports = [created, ...ctx.ports];
      return json(route, { port: created }, 201);
    }

    // Port delete.
    if (method === "DELETE" && /\/ports\/([^/]+)$/.test(path)) {
      const id = decodeURIComponent(/\/ports\/([^/]+)$/.exec(path)?.[1] ?? "");
      ctx.calls.deletes.push(id);
      if (ctx.fail.deleteIds.has(id)) {
        return json(route, { NeutronError: { type: "PortInUse", message: "Unable to complete operation on port: the port is in use." } }, 409);
      }
      ctx.ports = ctx.ports.filter((p) => p.id !== id);
      return route.fulfill({ status: 204, body: "" });
    }

    return json(route, {}, 404);
  });

  return ctx;
}

/* ============================================================================ *
 *  DETAIL HARNESS — /ports/[id]                                                *
 *                                                                              *
 *  Stateful: every write mutates the stored port so the post-invalidate        *
 *  refetch reflects the change (edit, tags, add/remove fixed IP, add/remove    *
 *  address pair, detach, delete).                                              *
 * ============================================================================ */

export interface PortDetailMockCtx {
  port: MockPort;
  networks: MockNetwork[];
  subnets: MockSubnet[];
  securityGroups: MockSecurityGroup[];
  servers: MockServer[];
  routers: MockRouter[];
  deleted: boolean;
  delayMs: number;
  admin: boolean;
  fail: { get: boolean; notFound: boolean; delete409: boolean };
  calls: {
    portGet: number;
    put: Array<Record<string, unknown>>;
    tags: Array<string[]>;
    delete: number;
    detach: number;
  };
}

export interface PortDetailMockInit {
  port?: MockPort;
  networks?: MockNetwork[];
  subnets?: MockSubnet[];
  securityGroups?: MockSecurityGroup[];
  servers?: MockServer[];
  routers?: MockRouter[];
  delayMs?: number;
  admin?: boolean;
  fail?: { get?: boolean; notFound?: boolean; delete409?: boolean };
}

/** A populated, editable, unattached detail port — the create→manage→delete flow target. */
export function detailPort(): MockPort {
  return {
    id: "b1c2d3e4-1a2b-4c3d-8e4f-0a1b2c3d4e50",
    name: "reserved-db-vip",
    network_id: NET_PROD,
    fixed_ips: [{ ip_address: "10.0.0.42", subnet_id: "sub-1" }],
    status: "DOWN",
    admin_state_up: true,
    mac_address: "fa:16:3e:11:22:33",
    device_owner: "",
    device_id: "",
    security_groups: ["sg-default"],
    port_security_enabled: true,
    project_id: PROJ,
    tags: ["reserved"],
    description: "Reserved IP for the DB VIP.",
    created_at: "2026-06-01T10:00:00Z",
    updated_at: "2026-06-01T10:00:00Z",
    allowed_address_pairs: [],
  };
}

/** A compute:nova-attached port (Detach + Go-to-instance flow). */
export function detailInstancePort(): MockPort {
  return {
    id: "c2d3e4f5-2b3c-4d4e-9f5a-1b2c3d4e5f61",
    name: "web-01-eth0",
    network_id: NET_PROD,
    fixed_ips: [{ ip_address: "10.0.0.11", subnet_id: "sub-1" }],
    status: "ACTIVE",
    admin_state_up: true,
    mac_address: "fa:16:3e:44:55:66",
    device_owner: "compute:nova",
    device_id: "srv-web-01",
    security_groups: ["sg-default", "sg-web"],
    port_security_enabled: true,
    project_id: PROJ,
    tags: [],
    description: "",
    created_at: "2026-06-02T09:00:00Z",
    updated_at: "2026-06-20T12:00:00Z",
    allowed_address_pairs: [],
  };
}

/** A router_interface-owned port (Go-to-router + blocked Delete). */
export function detailRouterPort(): MockPort {
  return {
    id: "d3e4f5a6-3c4d-4e5f-8a6b-2c3d4e5f6a72",
    name: "",
    network_id: NET_SHARED,
    fixed_ips: [{ ip_address: "10.1.0.1", subnet_id: "sub-2" }],
    status: "ACTIVE",
    admin_state_up: true,
    mac_address: "fa:16:3e:77:88:99",
    device_owner: "network:router_interface",
    device_id: "rtr-edge-01",
    security_groups: [],
    port_security_enabled: false,
    project_id: PROJ,
    tags: [],
    description: "",
    allowed_address_pairs: [],
  };
}

/** A DHCP system port (fully read-only, no navigable owner). */
export function detailDhcpPort(): MockPort {
  return {
    id: "e4f5a6b7-4d5e-4f6a-9b7c-3d4e5f6a7b83",
    name: "",
    network_id: NET_PROD,
    fixed_ips: [{ ip_address: "10.0.0.2", subnet_id: "sub-1" }],
    status: "ACTIVE",
    admin_state_up: true,
    mac_address: "fa:16:3e:cc:cc:cc",
    device_owner: "network:dhcp",
    device_id: "dhcp-agent-1",
    security_groups: [],
    port_security_enabled: false,
    project_id: PROJ,
    tags: [],
    description: "",
    allowed_address_pairs: [],
  };
}

/** An editable, unattached port with port security OFF (Add-pair gate). */
export function detailPortSecurityOffPort(): MockPort {
  return {
    id: "1d2e3f40-7b8c-4d9e-8f10-6b7c8d9e0f26",
    name: "noaddr-port",
    network_id: NET_PROD,
    fixed_ips: [],
    status: "DOWN",
    admin_state_up: true,
    mac_address: "fa:16:3e:12:34:56",
    device_owner: "",
    device_id: "",
    security_groups: [],
    port_security_enabled: false,
    project_id: PROJ,
    tags: [],
    description: "",
    allowed_address_pairs: [],
  };
}

export async function installPortDetailMock(
  page: Page,
  init: PortDetailMockInit = {},
): Promise<PortDetailMockCtx> {
  const port = init.port ?? detailPort();
  const ctx: PortDetailMockCtx = {
    port,
    networks: init.networks ?? makeNetworks(),
    subnets: init.subnets ?? makeSubnets(),
    securityGroups: init.securityGroups ?? makeSecurityGroups(),
    servers: init.servers ?? makeServers(),
    routers: init.routers ?? makeRouters(),
    deleted: false,
    delayMs: init.delayMs ?? 0,
    admin: init.admin ?? false,
    fail: {
      get: init.fail?.get ?? false,
      notFound: init.fail?.notFound ?? false,
      delete409: init.fail?.delete409 ?? false,
    },
    calls: { portGet: 0, put: [], tags: [], delete: 0, detach: 0 },
  };

  await seedPortsEnv(page, ctx.admin);

  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 404));
  await installShellStubs(page);

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;

    if (path.includes("/nova/")) {
      const srvMatch = /\/servers\/([^/]+)$/.exec(path);
      if (method === "GET" && srvMatch) {
        const s = ctx.servers.find((x) => x.id === decodeURIComponent(srvMatch[1]));
        if (!s) return json(route, { itemNotFound: { message: "not found" } }, 404);
        return json(route, { server: s });
      }
      const detachMatch = /\/servers\/([^/]+)\/os-interface\/([^/]+)$/.exec(path);
      if (method === "DELETE" && detachMatch) {
        ctx.calls.detach += 1;
        const portId = decodeURIComponent(detachMatch[2]);
        if (ctx.port.id === portId) {
          ctx.port = { ...ctx.port, device_owner: "", device_id: "", status: "DOWN" };
        }
        return route.fulfill({ status: 202, body: "" });
      }
      return json(route, {}, 404);
    }
    if (!path.includes("/neutron/")) return json(route, {}, 404);
    const idOf = (re: RegExp): string => decodeURIComponent(re.exec(path)?.[1] ?? "");

    // Network name-join.
    if (method === "GET" && /\/networks\/([^/]+)$/.test(path)) {
      const id = idOf(/\/networks\/([^/]+)$/);
      const n = ctx.networks.find((x) => x.id === id);
      if (!n) return json(route, { NeutronError: { type: "NetworkNotFound" } }, 404);
      return json(route, { network: n });
    }
    // Subnets (Add-fixed-IP picker + join) — filtered client-side by network_id.
    if (method === "GET" && /\/subnets$/.test(path)) {
      const netId = url.searchParams.get("network_id");
      const subs = netId ? ctx.subnets.filter((s) => s.network_id === netId) : ctx.subnets;
      return json(route, { subnets: subs });
    }
    // Security groups list (Edit dialog picker).
    if (method === "GET" && /\/security-groups$/.test(path)) {
      return json(route, { security_groups: ctx.securityGroups });
    }
    // Single security group + embedded rules (Security Groups section — one read
    // per attached group via use-sg-rules).
    if (method === "GET" && /\/security-groups\/([^/]+)$/.test(path)) {
      const sgId = idOf(/\/security-groups\/([^/]+)$/);
      const g = ctx.securityGroups.find((x) => x.id === sgId);
      if (!g) return json(route, { NeutronError: { type: "SecurityGroupNotFound" } }, 404);
      return json(route, { security_group: g });
    }
    // Router owner-name join.
    if (method === "GET" && /\/routers\/([^/]+)$/.test(path)) {
      const id = idOf(/\/routers\/([^/]+)$/);
      const r = ctx.routers.find((x) => x.id === id);
      if (!r) return json(route, { NeutronError: { type: "RouterNotFound" } }, 404);
      return json(route, { router: r });
    }

    // tags (PUT).
    if (method === "PUT" && /\/ports\/([^/]+)\/tags$/.test(path)) {
      const tags = (bodyOf(route).tags as string[]) ?? [];
      ctx.calls.tags.push(tags);
      ctx.port = { ...ctx.port, tags };
      return json(route, { tags });
    }
    // port PUT (edit / fixed_ips / allowed_address_pairs / admin_state / SGs).
    if (method === "PUT" && /\/ports\/([^/]+)$/.test(path)) {
      const patch = (bodyOf(route).port as Record<string, unknown>) ?? {};
      ctx.calls.put.push(patch);
      const next: MockPort = { ...ctx.port };
      if (typeof patch.name === "string") next.name = patch.name;
      if ("description" in patch) next.description = (patch.description as string) ?? "";
      if (typeof patch.admin_state_up === "boolean") next.admin_state_up = patch.admin_state_up;
      if ("security_groups" in patch) next.security_groups = (patch.security_groups as string[]) ?? [];
      if ("fixed_ips" in patch) {
        const raw = (patch.fixed_ips as Array<{ subnet_id?: string; ip_address?: string }>) ?? [];
        next.fixed_ips = raw.map((f, i) => ({
          ip_address: f.ip_address ?? `10.0.0.${200 + i}`,
          subnet_id: f.subnet_id ?? "sub-1",
        }));
      }
      if ("allowed_address_pairs" in patch) {
        next.allowed_address_pairs = (patch.allowed_address_pairs as MockAddressPair[]) ?? [];
      }
      ctx.port = next;
      return json(route, { port: ctx.port });
    }

    // port GET (PRIMARY → page state).
    if (method === "GET" && /\/ports\/([^/]+)$/.test(path)) {
      ctx.calls.portGet += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.get) return json(route, { NeutronError: { message: "boom" } }, 500);
      if (ctx.fail.notFound || ctx.deleted) return json(route, { NeutronError: { type: "PortNotFound" } }, 404);
      return json(route, { port: ctx.port });
    }
    // ports LIST (back-nav target after delete).
    if (method === "GET" && /\/ports$/.test(path)) {
      return json(route, { ports: ctx.deleted ? [] : [ctx.port] });
    }
    // port DELETE.
    if (method === "DELETE" && /\/ports\/([^/]+)$/.test(path)) {
      ctx.calls.delete += 1;
      if (ctx.fail.delete409) {
        return json(route, { NeutronError: { type: "PortInUse", message: "Unable to complete operation on port: the port is in use." } }, 409);
      }
      ctx.deleted = true;
      return route.fulfill({ status: 204, body: "" });
    }

    return json(route, {}, 404);
  });

  return ctx;
}
