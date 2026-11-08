/**
 * Playwright route interception for the Floating IPs (Neutron) section —
 * LIST + the five lifecycle dialogs (Allocate / Associate / Disassociate / Edit /
 * Release + Bulk Release) + the DETAIL page (`/floating-ips/[id]`).
 *
 * Same shape as `mock-routers.ts`. The Floating IPs screen reads/writes DIRECT to
 * Neutron through the OpenStack proxy (`/api/openstack/<region>/neutron/v2.0/...`
 * + X-Auth-Token) and reads Nova `/servers/detail` for the instance-name join.
 * There is NO skyline `/extension/*` surface for floating IPs, so this fixture
 * intercepts the proxy only and leaves the sidebar-count surfaces as quiet stubs.
 *
 * Transport mocked (matches use-floating-ips / use-floating-ip-actions /
 * FloatingIpListView and src/lib/openstack/{neutron,nova}.ts):
 *
 *   NEUTRON (direct, proxy `/api/openstack/<region>/neutron/v2.0`)
 *     GET    /floatingips                       → { floatingips }  (LIST primary)
 *     GET    /networks?router:external=true     → { networks }     (pool name map + Allocate picker)
 *     GET    /routers                           → { routers }      (router_id → name map)
 *     GET    /qos/policies                      → { policies }     (qos_policy_id → name + Edit picker)
 *     GET    /ports                             → { ports }        (associable picker + ports-join fallback)
 *     GET    /extensions                        → { extensions }   (qos-fip + fip-port-details capability)
 *     POST   /floatingips                       → { floatingip } 201 (Allocate)
 *     PUT    /floatingips/{id}                   → { floatingip }     (Associate / Disassociate / Edit)
 *     DELETE /floatingips/{id}                   → 204 | 404 | 409    (Release / Bulk Release)
 *     GET    /floatingips/{id}                   → { floatingip } | 404 (DETAIL primary)
 *     PUT    /floatingips/{id}/tags              → { tags }            (DETAIL Edit tags)
 *     GET    /floatingips/{id}/port_forwardings  → { port_forwardings }  (DETAIL section)
 *     POST   /floatingips/{id}/port_forwardings  → { port_forwarding } 201 | fault (Forward port)
 *     PUT    /floatingips/{id}/port_forwardings/{pfId} → { port_forwarding } | fault (Edit)
 *     DELETE /floatingips/{id}/port_forwardings/{pfId} → 204 | 404          (Delete)
 *     GET    /networks/{id} · /routers/{id} · /qos/policies/{id} · /ports/{id}
 *                                               → the DETAIL page's single-object name joins
 *   NOVA
 *     GET    /servers/{id}                      → { server }        (DETAIL attachment name)
 *   NOVA (direct, proxy `/api/openstack/<region>/nova/v2.1`)
 *     GET    /servers/detail                    → { servers }      (port.device_id → instance name)
 *
 * Neutron status is ASSOCIATION-DERIVED: a free FIP is
 * always DOWN; associate → ACTIVE and server-assigns router_id; disassociate
 * clears port_id + fixed_ip_address + router_id together and returns to DOWN.
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";

/* --------------------------------- types ---------------------------------- */

export interface MockFixedIp {
  ip_address: string;
  subnet_id?: string;
}

export interface MockFipPortDetails {
  name?: string | null;
  network_id?: string | null;
  device_id?: string | null;
  device_owner?: string | null;
  fixed_ips?: MockFixedIp[];
}

/** Neutron floating IP wire shape (subset the list/dialogs map). */
export interface MockFip {
  id: string;
  floating_ip_address: string;
  floating_network_id: string;
  port_id: string | null;
  fixed_ip_address: string | null;
  status: "ACTIVE" | "DOWN" | "ERROR";
  description?: string | null;
  qos_policy_id?: string | null;
  router_id?: string | null;
  created_at?: string;
  project_id?: string;
  port_details?: MockFipPortDetails | null;
  /** `expose-port-forwarding-in-fip` — inlined for EXISTENCE only. The detail
   *  page reads the sub-collection below for the actual rows. */
  port_forwardings?: MockPortForwarding[] | null;
  /** `standard-attr-tag` — written through /floatingips/{id}/tags. */
  tags?: string[];
}

/** One entry of `GET /floatingips/{id}/port_forwardings`. */
export interface MockPortForwarding {
  id: string;
  protocol: string;
  external_port?: number;
  internal_ip_address?: string;
  internal_port?: number;
  internal_port_id?: string;
  description?: string;
}

export interface MockExtNet {
  id: string;
  name: string;
}

export interface MockNamed {
  id: string;
  name: string;
  /**
   * Router only. The port-forwarding candidate picker (`buildPfCandidates`)
   * judges "does this router reach the address's external network" against
   * this field — every other `MockNamed` use (servers, qos policies) ignores
   * it. Optional so the list/lifecycle fixtures' bare `{ id, name }` routers
   * are unaffected.
   */
  external_gateway_info?: { network_id: string } | null;
}

export interface MockPort {
  id: string;
  name: string;
  status: "ACTIVE";
  network_id: string;
  mac_address: string;
  fixed_ips: MockFixedIp[];
  device_id: string;
  device_owner: string;
  security_groups: string[];
  admin_state_up: boolean;
}

export interface MockExtension {
  alias: string;
  name: string;
  description?: string;
}

/* -------------------------- Neutron error bodies -------------------------- */
// Neutron faults, shaped `{ "NeutronError": { type, message, detail } }`; the dialog
// surfaces `message`.

export const NEUTRON_ERRORS = {
  externalGatewayNotFound: {
    status: 400,
    body: {
      NeutronError: {
        type: "ExternalGatewayForFloatingIPNotFound",
        message:
          "External network ext-net-uuid is not reachable from subnet int-sub-2. Therefore, cannot associate Port port-compute-2 with a Floating IP.",
        detail: "",
      },
    },
  },
  portAlreadyAssociated: {
    status: 409,
    body: {
      NeutronError: {
        type: "FloatingIPPortAlreadyAssociated",
        message:
          "Cannot associate floating IP 203.0.113.10 (fip-1) with port port-compute-1 using fixed IP 10.0.0.5, as that fixed IP already has a floating IP on external network ext-net-uuid.",
        detail: "",
      },
    },
  },
  portNotFound: {
    status: 404,
    body: {
      NeutronError: {
        type: "PortNotFound",
        message: "Port port-deleted could not be found.",
        detail: "",
      },
    },
  },
  // A create/update that collides with a forwarding already on this address.
  // Neutron compares `external_port` and the message names `external_port_range`
  // even for a singular-port create, because a width-1 range is how a single
  // port is stored (upstream source; not observed). Routed to the External port
  // field by `pfFaultField`.
  pfExternalPortCollision: {
    status: 400,
    body: {
      NeutronError: {
        type: "PortForwardingRulesCollision",
        message:
          "There is a port collision with the external_port_range. The following ranges collide: 8080:8080 and 8080:8080",
        detail: "",
      },
    },
  },
  badRequestMultiIp: {
    status: 400,
    body: {
      NeutronError: {
        type: "FloatingIPBadRequest",
        message:
          "Port port-compute-2 has multiple fixed IP addresses. Must provide a specific IP address when assigning a floating IP.",
        detail: "",
      },
    },
  },
} as const;

/* ------------------------------ list fixtures ----------------------------- */

export const FIP_IDS = {
  free: "fip-free",
  attached: "fip-attached",
  error: "fip-error",
  forwarding: "fip-forwarding",
} as const;

export const FIP_IP = {
  free: "203.0.113.20",
  attached: "203.0.113.10",
  error: "203.0.113.30",
  forwarding: "203.0.113.40",
} as const;

/** The single external network (Allocate collapses the field — "only pool"). */
export function singleExternalNetwork(): MockExtNet[] {
  return [{ id: "ext-net-uuid", name: "ext-net" }];
}

/** Two external networks (Allocate renders the Select). */
export function multiExternalNetwork(): MockExtNet[] {
  return [
    { id: "ext-net-uuid", name: "ext-net" },
    { id: "ext-net-2", name: "ext-net-dmz" },
  ];
}

export function defaultRouters(): MockNamed[] {
  return [{ id: "router-1", name: "edge-router" }];
}

/**
 * The same router, carrying the `external_gateway_info` the port-forwarding
 * candidate picker resolves "reaches the external network" from. Neither the
 * list nor the other detail dialogs read this field, so `defaultRouters()`
 * above omits it.
 */
export function routersReachingExternalNet(): MockNamed[] {
  return [
    {
      id: "router-1",
      name: "edge-router",
      external_gateway_info: { network_id: "ext-net-uuid" },
    },
  ];
}

export function defaultQosPolicies(): MockNamed[] {
  return [
    { id: "qos-1", name: "bw-100mbit" },
    { id: "qos-2", name: "bw-1gbit" },
  ];
}

export function defaultServers(): MockNamed[] {
  return [
    { id: "server-1", name: "web-01" },
    { id: "server-2", name: "db-01" },
  ];
}

/** Extensions WITH qos-fip + fip-port-details (the default cloud). */
export function extensionsFull(): MockExtension[] {
  return [
    { alias: "qos-fip", name: "QoS for Floating IP" },
    { alias: "fip-port-details", name: "Floating IP Port Details" },
    { alias: "floating-ip-port-forwarding", name: "Floating IP Port Forwarding" },
    // The one that INLINES `port_forwardings` on each floating IP. Distinct
    // from the line above, which only serves the sub-collection — the list
    // cell's claim of free-ness depends on THIS one, and
    // `extensionsPortForwardingNotInlined()` is the cloud that has the other
    // without it.
    { alias: "expose-port-forwarding-in-fip", name: "Expose Port Forwarding in Floating IP" },
    { alias: "router", name: "Neutron L3 Router" },
  ];
}

/** Extensions WITHOUT qos-fip and WITHOUT fip-port-details. */
export function extensionsBare(): MockExtension[] {
  return [{ alias: "router", name: "Neutron L3 Router" }];
}

function port(
  id: string,
  device_owner: string,
  device_id: string,
  ips: string[],
  name: string,
): MockPort {
  return {
    id,
    name,
    status: "ACTIVE",
    network_id: "int-net-1",
    mac_address: "fa:16:3e:00:00:01",
    fixed_ips: ips.map((ip) => ({ ip_address: ip, subnet_id: "int-sub-1" })),
    device_id,
    device_owner,
    security_groups: [],
    admin_state_up: true,
  };
}

/**
 * The full ports surface returned by `GET /v2.0/ports`. `compute:*` is NOT a real
 * Neutron filter — Neutron returns ALL ports and the client filters
 * `device_owner.startsWith("compute:")`, so a `network:dhcp` and a
 * `network:router_interface` port are present and MUST be excluded from the
 * Instance picker. Every compute port carries its owning `device_id` so the
 * Associate picker can label it by the instance name (web-01 / db-01) and so the
 * ports-join fallback can resolve the LIST cell.
 */
export function defaultPorts(): MockPort[] {
  return [
    port("port-compute-1", "compute:nova", "server-1", ["10.0.0.5"], "web-01-port"),
    port("port-compute-2", "compute:nova", "server-2", ["10.0.0.6", "192.168.5.6"], "db-01-port"),
    port("port-dhcp", "network:dhcp", "dhcp-agent-1", ["10.0.0.2"], "dhcp-port"),
    port("port-router", "network:router_interface", "router-1", ["10.0.0.1"], "gw-port"),
  ];
}

/**
 * The ports surface with the compute-1 join key REMOVED (device_id ""). Used by
 * the fip-port-details-PRESENT instance-name test so the attached FIP's instance
 * label can resolve ONLY from the embedded `port_details` (not the ports-join) —
 * proving the embedded path is genuinely exercised.
 */
export function portsNoComputeJoin(): MockPort[] {
  return [
    port("port-compute-1", "compute:nova", "", ["10.0.0.5"], "web-01-port"),
    port("port-compute-2", "compute:nova", "server-2", ["10.0.0.6", "192.168.5.6"], "db-01-port"),
    port("port-dhcp", "network:dhcp", "dhcp-agent-1", ["10.0.0.2"], "dhcp-port"),
    port("port-router", "network:router_interface", "router-1", ["10.0.0.1"], "gw-port"),
  ];
}

/**
 * Three floating IPs spanning the presentation + action matrix:
 *  fip-free      203.0.113.20  DOWN   · port_id null            → Associate / Release
 *  fip-attached  203.0.113.10  ACTIVE · port-compute-1 · qos-1  → Disassociate / Edit / Release
 *  fip-error     203.0.113.30  ERROR  · port-err (populated)    → Disassociate / Release
 *
 * `portDetails` toggles the `fip-port-details` path: when true the attached FIP
 * carries an embedded `port_details` (device_owner compute:nova, device_id
 * server-1); when false it is null and the instance name resolves via the
 * ports-join fallback.
 */
export function defaultFips(portDetails = true): MockFip[] {
  return [
    {
      id: FIP_IDS.free,
      floating_ip_address: FIP_IP.free,
      floating_network_id: "ext-net-uuid",
      port_id: null,
      fixed_ip_address: null,
      status: "DOWN",
      description: "Reserved for blue/green swap",
      qos_policy_id: null,
      router_id: null,
      created_at: "2026-06-20T10:00:00Z",
      project_id: "proj-a-0001",
      port_details: null,
    },
    {
      id: FIP_IDS.attached,
      floating_ip_address: FIP_IP.attached,
      floating_network_id: "ext-net-uuid",
      port_id: "port-compute-1",
      fixed_ip_address: "10.0.0.5",
      status: "ACTIVE",
      description: "Public ingress for web tier",
      qos_policy_id: "qos-1",
      router_id: "router-1",
      created_at: "2026-06-12T08:00:00Z",
      project_id: "proj-a-0001",
      tags: ["prod", "edge"],
      port_details: portDetails
        ? {
            name: "web-01-port",
            network_id: "int-net-1",
            device_id: "server-1",
            device_owner: "compute:nova",
            fixed_ips: [{ ip_address: "10.0.0.5", subnet_id: "int-sub-1" }],
          }
        : null,
    },
    {
      id: FIP_IDS.error,
      floating_ip_address: FIP_IP.error,
      floating_network_id: "ext-net-uuid",
      port_id: "port-err",
      fixed_ip_address: "10.0.0.9",
      status: "ERROR",
      description: "Allocation errored — release and retry",
      qos_policy_id: null,
      router_id: null,
      created_at: "2026-06-27T12:00:00Z",
      project_id: "proj-a-0001",
      port_details: null,
    },
  ];
}

/** A single free FIP — the Associate-picker + lifecycle starting fixture (no
 *  already-associated ports, so every compute port is selectable). */
export function freeOnlyFips(): MockFip[] {
  return [defaultFips()[0]];
}

export const FIP_PORT_FORWARDINGS: MockPortForwarding[] = [
  {
    id: "pf-1",
    protocol: "tcp",
    external_port: 8080,
    internal_ip_address: "10.0.0.5",
    internal_port: 80,
    internal_port_id: "port-compute-1",
    description: "Web ingress",
  },
];

/**
 * The INLINED copy of a forwarding, as Neutron's `_extend_floatingip_dict` builds
 * it: a whitelist of six keys (upstream source; not observed). `description` and
 * both range attributes are popped by Neutron and must not appear here either —
 * a fixture richer than the real response invites a feature built on a field the
 * cloud never sends.
 */
export function inlinedForwardings(pfs: MockPortForwarding[]): MockPortForwarding[] {
  return pfs.map((pf) => ({
    id: pf.id,
    protocol: pf.protocol,
    internal_ip_address: pf.internal_ip_address,
    internal_port: pf.internal_port,
    external_port: pf.external_port,
    internal_port_id: pf.internal_port_id,
  }));
}

/**
 * The case Neutron reports in a way that reads backwards: an address with NO
 * `port_id`, `status: ACTIVE`, and port forwardings. Anything keyed on
 * `port_id` alone calls this floating IP free — and then offers an Associate
 * and a Release that Neutron answers with a 409.
 */
export function forwardingOnlyFips(): MockFip[] {
  return [
    {
      id: FIP_IDS.forwarding,
      floating_ip_address: FIP_IP.forwarding,
      floating_network_id: "ext-net-uuid",
      port_id: null,
      fixed_ip_address: null,
      status: "ACTIVE",
      description: "Port-forwarded ingress",
      qos_policy_id: null,
      router_id: "router-1",
      created_at: "2026-06-22T09:30:00Z",
      project_id: "proj-a-0001",
      port_details: null,
      port_forwardings: inlinedForwardings(FIP_PORT_FORWARDINGS),
    },
  ];
}

/**
 * The SAME address on a cloud that serves port forwardings but does not inline
 * them — `expose-port-forwarding-in-fip` absent while
 * `floating-ip-port-forwarding` is present, which the dependency between the
 * two extensions allows. The floating IP itself then looks completely free,
 * and only the sub-collection knows otherwise.
 */
export function forwardingOnlyFipsNotInlined(): MockFip[] {
  return forwardingOnlyFips().map((f) => ({ ...f, port_forwardings: null }));
}

/** Extensions serving port forwardings WITHOUT inlining them on the FIP. */
export function extensionsPortForwardingNotInlined(): MockExtension[] {
  return [
    { alias: "qos-fip", name: "QoS for Floating IP" },
    { alias: "fip-port-details", name: "Floating IP Port Details" },
    { alias: "floating-ip-port-forwarding", name: "Floating IP Port Forwarding" },
    { alias: "router", name: "Neutron L3 Router" },
  ];
}

/* --------------------------------- helpers -------------------------------- */

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}
function innerBody(route: Route): Record<string, unknown> {
  try {
    const parsed = JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>;
    return (parsed.floatingip as Record<string, unknown>) ?? {};
  } catch {
    return {};
  }
}
function pfInnerBody(route: Route): Record<string, unknown> {
  try {
    const parsed = JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>;
    return (parsed.port_forwarding as Record<string, unknown>) ?? {};
  } catch {
    return {};
  }
}

/**
 * Seed the service catalog + session snapshot (same as `seedRoutersEnv`) so
 * `serviceBase()` resolves the neutron/nova proxy bases and `useScope()`
 * resolves the active project + region.
 */
export async function seedFipsEnv(page: Page, admin = false, region = REGION) {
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

export interface FipsMockCtx {
  fips: MockFip[];
  externalNetworks: MockExtNet[];
  routers: MockNamed[];
  qosPolicies: MockNamed[];
  servers: MockNamed[];
  ports: MockPort[];
  extensions: MockExtension[];
  portDetails: boolean;
  delayMs: number;
  admin: boolean;
  /** Server-assigned router on associate (read-only; clears on disassociate). */
  routerOnAssociate: string;
  /** Associate returns 200 status DOWN; a later list GET settles to ACTIVE. */
  asyncLag: boolean;
  /** `GET /floatingips/{id}/port_forwardings` — keyed by FIP id. */
  portForwardings: Record<string, MockPortForwarding[]>;
  fail: {
    list: boolean;
    /** The DETAIL page's own primary read fails (500) — distinct from `list`. */
    detail: boolean;
    /** The port-forwardings SUB-collection fails; the page itself must survive. */
    portForwardings: boolean;
    /** Inject a verbatim Neutron fault on the NEXT associate PUT. */
    associate: { status: number; body: unknown } | null;
    /** FIP ids whose DELETE returns 404 (already-released / not found). */
    deleteIds: Set<string>;
    /** Inject a verbatim Neutron fault on the NEXT port-forwarding create. */
    pfCreate: { status: number; body: unknown } | null;
  };
  calls: {
    list: string[];
    allocatePost: Array<Record<string, unknown>>;
    put: Array<{ id: string; body: Record<string, unknown> }>;
    deletes: string[];
    /** Tags are their OWN sub-resource — never part of a floating-IP PUT. */
    tagPuts: Array<{ id: string; tags: string[] }>;
    /** `POST .../port_forwardings` — the exact body sent, per FIP. */
    pfPost: Array<{ fipId: string; body: Record<string, unknown> }>;
    /** `PUT .../port_forwardings/{pfId}`. */
    pfPut: Array<{ fipId: string; pfId: string; body: Record<string, unknown> }>;
    /** `DELETE .../port_forwardings/{pfId}`. */
    pfDelete: Array<{ fipId: string; pfId: string }>;
  };
  /** internal: lag bookkeeping. */
  _lag: { pendingId: string | null; reads: number };
}

export interface FipsMockInit {
  fips?: MockFip[];
  externalNetworks?: MockExtNet[];
  routers?: MockNamed[];
  qosPolicies?: MockNamed[];
  servers?: MockNamed[];
  ports?: MockPort[];
  extensions?: MockExtension[];
  /** Embed `port_details` on the attached FIP (also flips the ports device_id
   *  join off so the embedded path is the only resolver). Default true. */
  portDetails?: boolean;
  delayMs?: number;
  admin?: boolean;
  asyncLag?: boolean;
  portForwardings?: Record<string, MockPortForwarding[]>;
  fail?: {
    list?: boolean;
    detail?: boolean;
    portForwardings?: boolean;
    associate?: { status: number; body: unknown } | null;
    deleteIds?: Set<string>;
    pfCreate?: { status: number; body: unknown } | null;
  };
}

let allocSeq = 0;
let pfSeq = 0;
function nextAllocated(networkId: string): MockFip {
  allocSeq += 1;
  return {
    id: `fip-new-${allocSeq}`,
    floating_ip_address: `203.0.113.${50 + allocSeq}`,
    floating_network_id: networkId,
    port_id: null,
    fixed_ip_address: null,
    status: "DOWN",
    description: "",
    qos_policy_id: null,
    router_id: null,
    created_at: "2026-06-29T12:00:00Z",
    project_id: "proj-a-0001",
    port_details: null,
  };
}

export async function installFloatingIpsMock(
  page: Page,
  init: FipsMockInit = {},
): Promise<FipsMockCtx> {
  allocSeq = 0;
  pfSeq = 0;
  const portDetails = init.portDetails ?? true;
  const ctx: FipsMockCtx = {
    fips: init.fips ?? defaultFips(portDetails),
    externalNetworks: init.externalNetworks ?? singleExternalNetwork(),
    routers: init.routers ?? defaultRouters(),
    qosPolicies: init.qosPolicies ?? defaultQosPolicies(),
    servers: init.servers ?? defaultServers(),
    ports: init.ports ?? defaultPorts(),
    extensions: init.extensions ?? extensionsFull(),
    portDetails,
    delayMs: init.delayMs ?? 0,
    admin: init.admin ?? false,
    routerOnAssociate: "router-1",
    asyncLag: init.asyncLag ?? false,
    portForwardings: init.portForwardings ?? {},
    fail: {
      list: init.fail?.list ?? false,
      detail: init.fail?.detail ?? false,
      portForwardings: init.fail?.portForwardings ?? false,
      associate: init.fail?.associate ?? null,
      deleteIds: init.fail?.deleteIds ?? new Set<string>(),
      pfCreate: init.fail?.pfCreate ?? null,
    },
    calls: {
      list: [],
      allocatePost: [],
      put: [],
      deletes: [],
      tagPuts: [],
      pfPost: [],
      pfPut: [],
      pfDelete: [],
    },
    _lag: { pendingId: null, reads: 0 },
  };

  await seedFipsEnv(page, ctx.admin);

  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 404));
  await installShellStubs(page);

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;
    const idOf = (re: RegExp): string => decodeURIComponent(re.exec(path)?.[1] ?? "");

    /* ------------------------------ Nova ------------------------------ */
    if (path.includes("/nova/")) {
      if (method === "GET" && /\/servers\/detail$/.test(path)) {
        return json(route, { servers: ctx.servers });
      }
      // The DETAIL page names the attachment from ONE server read, not the
      // collection — `port_details` gives it a device_id, never a name.
      if (method === "GET" && /\/servers\/([^/]+)$/.test(path)) {
        const id = idOf(/\/servers\/([^/]+)$/);
        const server = ctx.servers.find((s) => s.id === id);
        if (!server) return json(route, {}, 404);
        return json(route, { server });
      }
      return json(route, {}, 404);
    }

    if (!path.includes("/neutron/")) return json(route, {}, 404);

    /* ---------------------------- Neutron ----------------------------- */
    // External networks (pool name map + Allocate picker).
    if (method === "GET" && /\/networks$/.test(path)) {
      return json(route, { networks: ctx.externalNetworks });
    }
    if (method === "GET" && /\/routers$/.test(path)) {
      return json(route, { routers: ctx.routers });
    }
    if (method === "GET" && /\/qos\/policies$/.test(path)) {
      return json(route, { policies: ctx.qosPolicies });
    }
    if (method === "GET" && /\/ports$/.test(path)) {
      return json(route, { ports: ctx.ports });
    }
    if (method === "GET" && /\/extensions$/.test(path)) {
      return json(route, { extensions: ctx.extensions });
    }

    /* ------------------- DETAIL page: single-object reads ------------------ */
    // Ordered BEFORE the collection handlers below only for readability — the
    // collection regexes are all `$`-anchored, so they never match an id path.
    if (method === "GET" && /\/floatingips\/([^/]+)\/port_forwardings$/.test(path)) {
      const id = idOf(/\/floatingips\/([^/]+)\/port_forwardings$/);
      if (ctx.fail.portForwardings) {
        return json(route, { NeutronError: { message: "boom" } }, 500);
      }
      // `portForwardings` is the explicit override a test uses to model a cloud
      // that serves forwardings WITHOUT inlining them; otherwise the inlined
      // array stands in as the sub-collection's content.
      const inlined = ctx.fips.find((f) => f.id === id)?.port_forwardings ?? [];
      return json(route, { port_forwardings: ctx.portForwardings[id] ?? inlined });
    }

    // Forward port (POST the sub-collection). Kept beside its own GET, above the
    // generic PUT/DELETE handlers, since those two are `$`-anchored on the bare
    // FIP id and would never match this longer path anyway.
    if (method === "POST" && /\/floatingips\/([^/]+)\/port_forwardings$/.test(path)) {
      const fipId = idOf(/\/floatingips\/([^/]+)\/port_forwardings$/);
      const body = pfInnerBody(route);
      ctx.calls.pfPost.push({ fipId, body });
      if (ctx.fail.pfCreate) {
        const e = ctx.fail.pfCreate;
        ctx.fail.pfCreate = null;
        return json(route, e.body, e.status);
      }
      pfSeq += 1;
      const created: MockPortForwarding = {
        id: `pf-new-${pfSeq}`,
        protocol: typeof body.protocol === "string" ? body.protocol : "tcp",
        external_port: typeof body.external_port === "number" ? body.external_port : undefined,
        internal_port: typeof body.internal_port === "number" ? body.internal_port : undefined,
        internal_ip_address:
          typeof body.internal_ip_address === "string" ? body.internal_ip_address : undefined,
        internal_port_id: typeof body.internal_port_id === "string" ? body.internal_port_id : undefined,
        description: typeof body.description === "string" ? body.description : undefined,
      };
      const list = [
        ...(ctx.portForwardings[fipId] ?? ctx.fips.find((f) => f.id === fipId)?.port_forwardings ?? []),
        created,
      ];
      ctx.portForwardings[fipId] = list;
      ctx.fips = ctx.fips.map((f) => (f.id === fipId ? { ...f, port_forwardings: list } : f));
      return json(route, { port_forwarding: created }, 201);
    }
    // Edit port forwarding (PUT one row of the sub-collection).
    if (method === "PUT" && /\/floatingips\/([^/]+)\/port_forwardings\/([^/]+)$/.test(path)) {
      const m = /\/floatingips\/([^/]+)\/port_forwardings\/([^/]+)$/.exec(path)!;
      const fipId = decodeURIComponent(m[1]);
      const pfId = decodeURIComponent(m[2]);
      const body = pfInnerBody(route);
      ctx.calls.pfPut.push({ fipId, pfId, body });
      const list = ctx.portForwardings[fipId] ?? ctx.fips.find((f) => f.id === fipId)?.port_forwardings ?? [];
      const idx = list.findIndex((p) => p.id === pfId);
      if (idx < 0) return json(route, NEUTRON_ERRORS.portNotFound.body, 404);
      const updated: MockPortForwarding = {
        ...list[idx],
        protocol: typeof body.protocol === "string" ? body.protocol : list[idx].protocol,
        external_port: typeof body.external_port === "number" ? body.external_port : undefined,
        internal_port: typeof body.internal_port === "number" ? body.internal_port : undefined,
        internal_ip_address:
          typeof body.internal_ip_address === "string"
            ? body.internal_ip_address
            : list[idx].internal_ip_address,
        internal_port_id:
          typeof body.internal_port_id === "string" ? body.internal_port_id : list[idx].internal_port_id,
        description: typeof body.description === "string" ? body.description : list[idx].description,
      };
      const next = list.map((p, i) => (i === idx ? updated : p));
      ctx.portForwardings[fipId] = next;
      ctx.fips = ctx.fips.map((f) => (f.id === fipId ? { ...f, port_forwardings: next } : f));
      return json(route, { port_forwarding: updated });
    }
    // Delete port forwarding.
    if (method === "DELETE" && /\/floatingips\/([^/]+)\/port_forwardings\/([^/]+)$/.test(path)) {
      const m = /\/floatingips\/([^/]+)\/port_forwardings\/([^/]+)$/.exec(path)!;
      const fipId = decodeURIComponent(m[1]);
      const pfId = decodeURIComponent(m[2]);
      ctx.calls.pfDelete.push({ fipId, pfId });
      const list = ctx.portForwardings[fipId] ?? ctx.fips.find((f) => f.id === fipId)?.port_forwardings ?? [];
      const next = list.filter((p) => p.id !== pfId);
      ctx.portForwardings[fipId] = next;
      ctx.fips = ctx.fips.map((f) => (f.id === fipId ? { ...f, port_forwardings: next } : f));
      return route.fulfill({ status: 204, body: "" });
    }
    if (method === "GET" && /\/floatingips\/([^/]+)$/.test(path)) {
      const id = idOf(/\/floatingips\/([^/]+)$/);
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.detail) return json(route, { NeutronError: { message: "boom" } }, 500);
      const found = ctx.fips.find((f) => f.id === id);
      if (!found) return json(route, NEUTRON_ERRORS.portNotFound.body, 404);
      return json(route, { floatingip: found });
    }
    if (method === "GET" && /\/networks\/([^/]+)$/.test(path)) {
      const id = idOf(/\/networks\/([^/]+)$/);
      const network = ctx.externalNetworks.find((n) => n.id === id);
      if (!network) return json(route, {}, 404);
      return json(route, { network });
    }
    if (method === "GET" && /\/routers\/([^/]+)$/.test(path)) {
      const id = idOf(/\/routers\/([^/]+)$/);
      const router = ctx.routers.find((r) => r.id === id);
      if (!router) return json(route, {}, 404);
      return json(route, { router });
    }
    if (method === "GET" && /\/qos\/policies\/([^/]+)$/.test(path)) {
      const id = idOf(/\/qos\/policies\/([^/]+)$/);
      const policy = ctx.qosPolicies.find((q) => q.id === id);
      if (!policy) return json(route, {}, 404);
      return json(route, { policy });
    }
    if (method === "GET" && /\/ports\/([^/]+)$/.test(path)) {
      const id = idOf(/\/ports\/([^/]+)$/);
      const found = ctx.ports.find((p) => p.id === id);
      if (!found) return json(route, {}, 404);
      return json(route, { port: found });
    }

    // Floating IPs list (PRIMARY).
    if (method === "GET" && /\/floatingips$/.test(path)) {
      ctx.calls.list.push(req.url());
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.list) return json(route, { NeutronError: { message: "boom" } }, 500);
      // Async-lag: settle the pending associate to ACTIVE on the SECOND list read
      // after the associate (GET #1 = invalidate refetch → still DOWN; GET #2 =
      // explicit Refresh → ACTIVE).
      if (ctx._lag.pendingId) {
        ctx._lag.reads += 1;
        if (ctx._lag.reads >= 2) {
          ctx.fips = ctx.fips.map((f) =>
            f.id === ctx._lag.pendingId ? { ...f, status: "ACTIVE" } : f,
          );
          ctx._lag.pendingId = null;
        }
      }
      return json(route, { floatingips: ctx.fips });
    }

    // Allocate (POST).
    if (method === "POST" && /\/floatingips$/.test(path)) {
      const b = innerBody(route);
      ctx.calls.allocatePost.push(b);
      if (ctx.delayMs) await sleep(ctx.delayMs);
      const created = nextAllocated(String(b.floating_network_id ?? "ext-net-uuid"));
      if (typeof b.description === "string" && b.description) created.description = b.description;
      ctx.fips = [created, ...ctx.fips];
      return json(route, { floatingip: created }, 201);
    }

    // Edit tags (PUT the tags SUB-RESOURCE). Ordered before the floating-IP
    // PUT below, whose `$`-anchored pattern would not match this path anyway.
    if (method === "PUT" && /\/floatingips\/([^/]+)\/tags$/.test(path)) {
      const id = idOf(/\/floatingips\/([^/]+)\/tags$/);
      let tags: string[] = [];
      try {
        tags = (JSON.parse(req.postData() ?? "{}") as { tags?: string[] }).tags ?? [];
      } catch {
        tags = [];
      }
      ctx.calls.tagPuts.push({ id, tags });
      ctx.fips = ctx.fips.map((f) => (f.id === id ? { ...f, tags } : f));
      return json(route, { tags });
    }

    // Associate / Disassociate / Edit (PUT).
    if (method === "PUT" && /\/floatingips\/([^/]+)$/.test(path)) {
      const id = idOf(/\/floatingips\/([^/]+)$/);
      const patch = innerBody(route);
      ctx.calls.put.push({ id, body: patch });
      const idx = ctx.fips.findIndex((f) => f.id === id);
      if (idx < 0) return json(route, NEUTRON_ERRORS.portNotFound.body, 404);

      const hasPortId = Object.prototype.hasOwnProperty.call(patch, "port_id");
      if (hasPortId && patch.port_id === null) {
        // Disassociate — clears port_id + fixed_ip_address + router_id together.
        const next: MockFip = {
          ...ctx.fips[idx],
          port_id: null,
          fixed_ip_address: null,
          router_id: null,
          status: "DOWN",
          port_details: null,
        };
        ctx.fips = ctx.fips.map((f, i) => (i === idx ? next : f));
        return json(route, { floatingip: next });
      }
      if (hasPortId && typeof patch.port_id === "string") {
        // Associate — inject a verbatim Neutron fault when configured (no mutate).
        if (ctx.fail.associate) {
          const e = ctx.fail.associate;
          ctx.fail.associate = null;
          return json(route, e.body, e.status);
        }
        const portId = patch.port_id as string;
        const fixedIp =
          (typeof patch.fixed_ip_address === "string" && patch.fixed_ip_address) ||
          ctx.ports.find((p) => p.id === portId)?.fixed_ips[0]?.ip_address ||
          null;
        const settled: MockFip = {
          ...ctx.fips[idx],
          port_id: portId,
          fixed_ip_address: fixedIp,
          router_id: ctx.routerOnAssociate,
          status: ctx.asyncLag ? "DOWN" : "ACTIVE",
        };
        ctx.fips = ctx.fips.map((f, i) => (i === idx ? settled : f));
        if (ctx.asyncLag) {
          ctx._lag.pendingId = id;
          ctx._lag.reads = 0;
        }
        // The PUT response echoes the (possibly still-DOWN) record.
        return json(route, { floatingip: settled });
      }
      // Edit — description / qos_policy_id only; association untouched.
      const next: MockFip = { ...ctx.fips[idx] };
      if (Object.prototype.hasOwnProperty.call(patch, "description")) {
        next.description = (patch.description as string) ?? "";
      }
      if (Object.prototype.hasOwnProperty.call(patch, "qos_policy_id")) {
        next.qos_policy_id = (patch.qos_policy_id as string | null) ?? null;
      }
      ctx.fips = ctx.fips.map((f, i) => (i === idx ? next : f));
      return json(route, { floatingip: next });
    }

    // Release (DELETE).
    if (method === "DELETE" && /\/floatingips\/([^/]+)$/.test(path)) {
      const id = idOf(/\/floatingips\/([^/]+)$/);
      ctx.calls.deletes.push(id);
      if (ctx.fail.deleteIds.has(id)) {
        return json(route, NEUTRON_ERRORS.portNotFound.body, 404);
      }
      const existed = ctx.fips.some((f) => f.id === id);
      if (!existed) return json(route, NEUTRON_ERRORS.portNotFound.body, 404);
      ctx.fips = ctx.fips.filter((f) => f.id !== id);
      return route.fulfill({ status: 204, body: "" });
    }

    return json(route, {}, 404);
  });

  return ctx;
}
