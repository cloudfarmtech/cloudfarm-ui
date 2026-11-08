/**
 * Playwright route interception for the Load Balancer (Octavia) DETAIL screen
 * (`/load-balancers/[id]`). Purpose-built — do NOT reuse `mock-load-balancers.ts`
 * (the list-only fixture): its list route is `$`-anchored (`.../loadbalancers$`),
 * so `GET .../loadbalancers/{id}` falls through to its empty-200 catch-all,
 * `.loadbalancer` is `undefined`, and the client throws reading `lb.vip_port_id`.
 *
 * Design: ONE canonical tree object per load balancer (`MockLb`). Every wire
 * shape the detail page reads — the primary `GET .../loadbalancers/{id}`, the
 * nested `GET .../status` tree, and the flat `listeners|pools|members|
 * healthmonitors|l7policies` enrichment reads — is DERIVED from that single
 * object, so ids cannot drift between the status skeleton and the flat
 * attribute reads (a hand-written pair of parallel structures would).
 *
 * Mocked routes:
 *   GET    /v2/lbaas/loadbalancers/{id}                        → primary read
 *   GET    /v2/lbaas/loadbalancers/{id}/status                 → nested tree (poll target)
 *   GET    /v2/lbaas/loadbalancers/{id}/stats                  → stats panel
 *   GET    /v2/lbaas/listeners?loadbalancer_id=                → flat enrichment
 *   GET    /v2/lbaas/pools?loadbalancer_id=                    → flat enrichment
 *   GET    /v2/lbaas/pools/{poolId}/members                    → flat enrichment
 *   GET    /v2/lbaas/healthmonitors?loadbalancer_id=           → flat enrichment
 *   GET    /v2/lbaas/l7policies?listener_id=                   → flat enrichment
 *   PUT    /v2/lbaas/loadbalancers/{id}                        → edit LB / tags
 *   DELETE /v2/lbaas/loadbalancers/{id}?cascade=true            → cascade delete
 *   PUT    /v2/lbaas/loadbalancers/{id}/failover                → admin-only, async 202
 *   POST/PUT/DELETE listeners|pools|pools/{id}/members|healthmonitors|l7policies
 *   Neutron GET /v2.0/floatingips?port_id= , GET /v2.0/subnets?id=  (best-effort)
 *
 * health-monitor and l7policy nodes carry `provisioning_status` ONLY (no
 * `operating_status`) — the fixture never fabricates one for them, matching
 * the Octavia wire shape.
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";

/* ---------------------------------- types --------------------------------- */

export interface MockMember {
  id: string;
  name: string;
  address: string;
  protocol_port: number;
  weight: number;
  backup: boolean;
  operating_status: string;
  provisioning_status: string;
  /** Defaults to `true` (Octavia members are admin-up unless a test says
   *  otherwise). The flat member read always carries this field because
   *  `assembleMember` reads a missing one as `Boolean(undefined)` === false,
   *  which would render every member row with a " · Down" suffix. */
  admin_state_up?: boolean;
}

export interface MockHealthMonitor {
  id: string;
  type: string;
  delay: number;
  timeout: number;
  max_retries: number;
  http_method?: string;
  url_path?: string;
  expected_codes?: string;
  provisioning_status: string;
}

export interface MockPool {
  id: string;
  name: string;
  protocol: string;
  lb_algorithm: string;
  session_persistence: { type: string } | null;
  operating_status: string;
  provisioning_status: string;
  members: MockMember[];
  healthMonitor: MockHealthMonitor | null;
}

export interface MockL7Rule {
  id: string;
  type: string;
  compare_type: string;
  value: string;
  key: string | null;
  invert: boolean;
  admin_state_up: boolean;
  provisioning_status: string;
  operating_status: string;
}

export interface MockL7Policy {
  id: string;
  name: string;
  action: string;
  position: number;
  redirect_pool_id?: string | null;
  redirect_url?: string | null;
  rules: MockL7Rule[];
  provisioning_status: string;
}

export interface MockListener {
  id: string;
  name: string;
  protocol: string;
  protocol_port: number;
  connection_limit: number | null;
  operating_status: string;
  provisioning_status: string;
  pools: MockPool[];
  l7policies: MockL7Policy[];
}

export interface MockLb {
  id: string;
  name: string;
  description: string;
  admin_state_up: boolean;
  provider: string;
  flavor_id: string | null;
  availability_zone: string | null;
  vip_address: string;
  vip_subnet_id: string;
  vip_network_id: string;
  vip_port_id: string;
  /** Octavia 2.29 `vip_sg_ids` — amphora only; OVN answers without the key. */
  vip_sg_ids?: string[];
  tags: string[];
  project_id: string;
  created_at: string;
  updated_at: string;
  operating_status: string;
  provisioning_status: string;
  listeners: MockListener[];
}

/** The two groups on the rich amphora LB's VIP port, rules embedded exactly as
 *  `GET /v2.0/security-groups/{id}` returns them. */
const SG_FIXTURES: Record<
  string,
  { id: string; name: string; description: string; security_group_rules: unknown[] }
> = {
  "sg-lb-ingress": {
    id: "sg-lb-ingress",
    name: "lb-web-ingress",
    description: "80, 443 ingress",
    security_group_rules: [
      { id: "r-in-80", direction: "ingress", ethertype: "IPv4", protocol: "tcp", port_range_min: 80, port_range_max: 80, remote_ip_prefix: "0.0.0.0/0", remote_group_id: null, security_group_id: "sg-lb-ingress" },
      { id: "r-in-443", direction: "ingress", ethertype: "IPv4", protocol: "tcp", port_range_min: 443, port_range_max: 443, remote_ip_prefix: "0.0.0.0/0", remote_group_id: null, security_group_id: "sg-lb-ingress" },
      { id: "r-eg-any", direction: "egress", ethertype: "IPv4", protocol: null, port_range_min: null, port_range_max: null, remote_ip_prefix: null, remote_group_id: null, security_group_id: "sg-lb-ingress" },
    ],
  },
  "sg-lb-health": {
    id: "sg-lb-health",
    name: "lb-health-checks",
    description: "8080 from monitoring",
    security_group_rules: [
      { id: "r-in-8080", direction: "ingress", ethertype: "IPv4", protocol: "tcp", port_range_min: 8080, port_range_max: 8080, remote_ip_prefix: "10.0.9.0/24", remote_group_id: null, security_group_id: "sg-lb-health" },
    ],
  },
};

export interface OctaviaFault {
  status: number;
  body: { faultstring: string; faultcode: "Client" | "Server"; debuginfo?: string | null };
}

/* ------------------------------- fixture data ------------------------------ */

export const SESSION_PROJECT_ID = "proj-a-0001";
export const OTHER_PROJECT_ID = "proj-b-9999";

/** The rich "everything" tree — 2 listeners, 2 pools on listener 1 (one with a
 *  full member+HM set, one empty), an L7 policy redirecting to the second
 *  pool, and a second listener with empty pools/L7 (empty-state coverage). */
export function richAmphoraLb(overrides: Partial<MockLb> = {}): MockLb {
  return {
    id: "lb-detail-amphora",
    name: "lb-prod-checkout",
    description: "Checkout service load balancer",
    admin_state_up: true,
    provider: "amphora",
    flavor_id: "flavor-lb-1",
    availability_zone: "eu1-a",
    vip_address: "10.0.4.40",
    vip_subnet_id: "subnet-vip-1",
    vip_network_id: "net-vip-1",
    vip_port_id: "port-vip-1",
    vip_sg_ids: ["sg-lb-ingress", "sg-lb-health"],
    tags: ["prod", "checkout"],
    project_id: SESSION_PROJECT_ID,
    created_at: "2025-11-12T09:20:00Z",
    updated_at: "2026-06-30T08:00:00Z",
    operating_status: "ONLINE",
    provisioning_status: "ACTIVE",
    listeners: [
      {
        id: "li-web",
        name: "web-https",
        protocol: "HTTPS",
        protocol_port: 443,
        connection_limit: 2000,
        operating_status: "ONLINE",
        provisioning_status: "ACTIVE",
        pools: [
          {
            id: "po-web",
            name: "web-pool",
            protocol: "HTTPS",
            lb_algorithm: "ROUND_ROBIN",
            session_persistence: null,
            operating_status: "ONLINE",
            provisioning_status: "ACTIVE",
            members: [
              {
                id: "me-web-1",
                name: "web-1",
                address: "10.0.1.10",
                protocol_port: 443,
                weight: 10,
                backup: false,
                operating_status: "ONLINE",
                provisioning_status: "ACTIVE",
              },
              {
                id: "me-web-2",
                name: "web-2",
                address: "10.0.1.11",
                protocol_port: 443,
                weight: 10,
                backup: true,
                operating_status: "ONLINE",
                provisioning_status: "ACTIVE",
              },
            ],
            healthMonitor: {
              id: "hm-web",
              type: "HTTPS",
              delay: 5,
              timeout: 3,
              max_retries: 3,
              http_method: "GET",
              url_path: "/healthz",
              expected_codes: "200",
              provisioning_status: "ACTIVE",
            },
          },
          {
            id: "po-beta",
            name: "beta-pool",
            protocol: "HTTPS",
            lb_algorithm: "LEAST_CONNECTIONS",
            session_persistence: null,
            operating_status: "NO_MONITOR",
            provisioning_status: "ACTIVE",
            members: [],
            healthMonitor: null,
          },
        ],
        l7policies: [
          {
            id: "l7-api",
            name: "redirect-api",
            action: "REDIRECT_TO_POOL",
            position: 1,
            redirect_pool_id: "po-beta",
            rules: [
              {
                id: "rule-1",
                type: "PATH",
                compare_type: "STARTS_WITH",
                value: "/api",
                key: null,
                invert: false,
                admin_state_up: true,
                provisioning_status: "ACTIVE",
                operating_status: "ONLINE",
              },
            ],
            provisioning_status: "ACTIVE",
          },
          {
            id: "l7-inert",
            name: "block-admin",
            action: "REJECT",
            position: 2,
            rules: [
              {
                id: "rule-2",
                type: "HEADER",
                compare_type: "EQUAL_TO",
                value: "internal",
                key: "X-Role",
                invert: false,
                admin_state_up: false,
                provisioning_status: "ACTIVE",
                operating_status: "OFFLINE",
              },
            ],
            provisioning_status: "ACTIVE",
          },
        ],
      },
      {
        id: "li-db",
        name: "db-tcp",
        protocol: "TCP",
        protocol_port: 5432,
        connection_limit: null,
        operating_status: "ONLINE",
        provisioning_status: "ACTIVE",
        pools: [],
        l7policies: [],
      },
    ],
    ...overrides,
  };
}

/** A load balancer with no listeners at all — the whole-tree empty state. */
export function emptyTreeLb(overrides: Partial<MockLb> = {}): MockLb {
  return {
    ...richAmphoraLb(),
    id: "lb-detail-empty",
    name: "lb-empty-shell",
    listeners: [],
    ...overrides,
  };
}

/** OVN provider — L4-only: no L7 anywhere, TCP/UDP/SCTP protocols only,
 *  SOURCE_IP_PORT-only algorithm, no member weight semantics, no failover. */
export function ovnLb(overrides: Partial<MockLb> = {}): MockLb {
  return {
    ...richAmphoraLb(),
    id: "lb-detail-ovn",
    name: "lb-internal-ovn",
    provider: "ovn",
    // The OVN provider driver implements no VIP security groups, so Octavia
    // answers without the key at all — not with an empty list.
    vip_sg_ids: undefined,
    flavor_id: null,
    availability_zone: "eu1-b",
    listeners: [
      {
        id: "li-ovn-tcp",
        name: "ovn-tcp",
        protocol: "TCP",
        protocol_port: 6379,
        connection_limit: null,
        operating_status: "ONLINE",
        provisioning_status: "ACTIVE",
        pools: [
          {
            id: "po-ovn",
            name: "ovn-pool",
            protocol: "TCP",
            lb_algorithm: "SOURCE_IP_PORT",
            session_persistence: null,
            operating_status: "ONLINE",
            provisioning_status: "ACTIVE",
            members: [
              {
                id: "me-ovn-1",
                name: "ovn-1",
                address: "10.0.2.10",
                protocol_port: 6379,
                weight: 1,
                backup: false,
                operating_status: "ONLINE",
                provisioning_status: "ACTIVE",
              },
            ],
            healthMonitor: {
              id: "hm-ovn",
              type: "TCP",
              delay: 5,
              timeout: 3,
              max_retries: 3,
              provisioning_status: "ACTIVE",
            },
          },
        ],
        l7policies: [],
      },
    ],
    ...overrides,
  };
}

/** Octavia (WSME) fault bodies. */
export const OCTAVIA_FAULTS = {
  notFound: {
    status: 404,
    body: { faultstring: "Load Balancer could not be found.", faultcode: "Client" as const },
  },
  serviceUnavailable: {
    status: 503,
    body: { faultstring: "The load balancer service is currently unavailable. Please try again later.", faultcode: "Server" as const },
  },
  conflict: {
    status: 409,
    body: { faultstring: "Load Balancer lb-prod-checkout is immutable while it has a PENDING_UPDATE provisioning status.", faultcode: "Client" as const },
  },
} satisfies Record<string, OctaviaFault>;

/* --------------------------------- helpers -------------------------------- */

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}
function id36() {
  return Math.random().toString(36).slice(2, 10);
}

/* ------------------------------ derivations -------------------------------- */

function lbResponse(lb: MockLb) {
  const allPools = lb.listeners.flatMap((l) => l.pools);
  return {
    loadbalancer: {
      id: lb.id,
      name: lb.name,
      description: lb.description,
      operating_status: lb.operating_status,
      provisioning_status: lb.provisioning_status,
      vip_address: lb.vip_address,
      vip_subnet_id: lb.vip_subnet_id,
      vip_network_id: lb.vip_network_id,
      vip_port_id: lb.vip_port_id,
      // Absent (not []) for OVN, exactly as Octavia answers — that is the shape
      // the view's `?? []` guard has to survive.
      ...(lb.vip_sg_ids ? { vip_sg_ids: lb.vip_sg_ids } : {}),
      provider: lb.provider,
      admin_state_up: lb.admin_state_up,
      availability_zone: lb.availability_zone,
      flavor_id: lb.flavor_id,
      tags: lb.tags,
      project_id: lb.project_id,
      created_at: lb.created_at,
      updated_at: lb.updated_at,
      listeners: lb.listeners.map((l) => ({ id: l.id })),
      pools: allPools.map((p) => ({ id: p.id })),
    },
  };
}

/**
 * `omitEmptyChildKeys` — Octavia's `GET /loadbalancers/{id}/status` OMITS a
 * child-array key entirely (no `l7policies` key at all — not `l7policies: []`)
 * when that child collection is empty. The default (`false`) shape below always
 * includes the key as an array; setting the flag reproduces the omitting shape,
 * which `load-balancers-detail.spec.ts` uses to prove the client survives it
 * (see its "Octavia omits empty child-array keys" describe block).
 */
function statusResponse(lb: MockLb, omitEmptyChildKeys = false): Record<string, unknown> {
  const maybeArray = <T>(arr: T[]): T[] | undefined =>
    omitEmptyChildKeys && arr.length === 0 ? undefined : arr;
  const dropUndefined = (obj: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
    return out;
  };
  return {
    statuses: {
      loadbalancer: {
        id: lb.id,
        name: lb.name,
        operating_status: lb.operating_status,
        provisioning_status: lb.provisioning_status,
        listeners: lb.listeners.map((l) =>
          dropUndefined({
            id: l.id,
            name: l.name,
            operating_status: l.operating_status,
            provisioning_status: l.provisioning_status,
            pools: maybeArray(
              l.pools.map((p) =>
                dropUndefined({
                  id: p.id,
                  name: p.name,
                  operating_status: p.operating_status,
                  provisioning_status: p.provisioning_status,
                  members: maybeArray(
                    p.members.map((m) => ({
                      id: m.id,
                      name: m.name,
                      operating_status: m.operating_status,
                      provisioning_status: m.provisioning_status,
                    })),
                  ),
                  health_monitor: p.healthMonitor
                    ? {
                        id: p.healthMonitor.id,
                        type: p.healthMonitor.type,
                        provisioning_status: p.healthMonitor.provisioning_status,
                      }
                    : undefined,
                }),
              ),
            ),
            l7policies: maybeArray(
              l.l7policies.map((pol) => ({
                id: pol.id,
                name: pol.name,
                provisioning_status: pol.provisioning_status,
              })),
            ),
          }),
        ),
      },
    },
  };
}

function statsResponse(lb: MockLb, overrides?: LbStatsOverride) {
  return {
    stats: {
      bytes_in: 8_450_000,
      bytes_out: 152_300_000,
      active_connections: 42,
      total_connections: 918_204,
      request_errors: 3,
      ...overrides,
      id: lb.id,
    },
  };
}

function listenersFlat(lb: MockLb) {
  return {
    listeners: lb.listeners.map((l) => ({
      id: l.id,
      name: l.name,
      protocol: l.protocol,
      protocol_port: l.protocol_port,
      connection_limit: l.connection_limit,
      default_pool_id: l.pools[0]?.id ?? null,
      loadbalancer_id: lb.id,
    })),
  };
}

/**
 * The flat pool read, `GET /v2/lbaas/pools?loadbalancer_id=`.
 *
 * `listeners` is the load-bearing field. Octavia gives every pool the listeners
 * it is attached to, and empties that array when a listener is deleted and its
 * default pool is detached — see `Pool.listeners` and `deleteListener` in
 * `src/lib/openstack/octavia.ts`. The detail view reads exactly that to decide
 * which pools have no listener.
 *
 * Omitting it makes EVERY pool read as detached, so every load balancer would
 * render a spurious "Pools with no listener" group holding all of them, and
 * every pool name, empty-state row and per-pool action button would appear on
 * the page twice.
 */
function poolsFlat(lb: MockLb) {
  return {
    pools: lb.listeners.flatMap((l) =>
      l.pools.map((p) => ({
        id: p.id,
        name: p.name,
        protocol: p.protocol,
        lb_algorithm: p.lb_algorithm,
        session_persistence: p.session_persistence,
        healthmonitor_id: p.healthMonitor?.id ?? null,
        loadbalancer_id: lb.id,
        listeners: [{ id: l.id }],
      })),
    ),
  };
}

function findPool(lb: MockLb, poolId: string): MockPool | undefined {
  for (const l of lb.listeners) {
    const p = l.pools.find((pp) => pp.id === poolId);
    if (p) return p;
  }
  return undefined;
}
function findListener(lb: MockLb, listenerId: string): MockListener | undefined {
  return lb.listeners.find((l) => l.id === listenerId);
}

function membersFlat(lb: MockLb, poolId: string) {
  const pool = findPool(lb, poolId);
  return {
    members: (pool?.members ?? []).map((m) => ({
      id: m.id,
      name: m.name,
      address: m.address,
      protocol_port: m.protocol_port,
      weight: m.weight,
      backup: m.backup,
      admin_state_up: m.admin_state_up ?? true,
    })),
  };
}

function l7PoliciesFlat(lb: MockLb, listenerId: string) {
  const listener = findListener(lb, listenerId);
  return {
    l7policies: (listener?.l7policies ?? []).map((pol) => ({
      id: pol.id,
      name: pol.name,
      action: pol.action,
      position: pol.position,
      redirect_pool_id: pol.redirect_pool_id,
      redirect_url: pol.redirect_url,
      rules: pol.rules.map((r) => ({ id: r.id })),
      listener_id: listenerId,
    })),
  };
}

/* --------------------------------- harness -------------------------------- */

export interface DetailMockCtx {
  lb: MockLb;
  delayMs: number;
  fail: {
    getLb: OctaviaFault | null;
    getLbUnauthorized: boolean;
    status: OctaviaFault | null;
    stats: OctaviaFault | null;
    /** The flat `GET /lbaas/listeners?loadbalancer_id=` enrichment read — one
     *  of the reads the Listeners section answers from, so failing it is the
     *  section's error, not a silent degradation. */
    listeners: OctaviaFault | null;
    /** `GET /lbaas/pools/{id}/members`, the same way. */
    members: OctaviaFault | null;
    /** Next write to the given synthetic op key returns this fault instead of succeeding. */
    writeFaults: Map<string, OctaviaFault>;
  };
  calls: {
    getLb: number;
    status: number;
    /** The "stats" section's own read counter, so a scoped Retry can be
     *  proven to leave it untouched. */
    stats: number;
    /** The flat listener enrichment read — proves a section Retry refetches it
     *  alongside `/status`. */
    listeners: number;
    puts: Array<{ path: string; body: unknown }>;
    posts: Array<{ path: string; body: unknown }>;
    deletes: Array<{ path: string }>;
    failovers: number;
  };
}

export interface LbStatsOverride {
  bytes_in?: number;
  bytes_out?: number;
  active_connections?: number;
  total_connections?: number;
  request_errors?: number;
}

export interface DetailMockInit {
  lb?: MockLb;
  /** Overrides the mock's default GET /stats numbers. */
  stats?: LbStatsOverride;
  region?: string;
  includeOctavia?: boolean;
  /** Session project id — defaults to the LB's own project (edit/delete enabled
   *  for a non-admin session). Set to a different id to exercise the ownership lock. */
  sessionProjectId?: string;
  roles?: string[];
  delayMs?: number;
  fail?: Partial<DetailMockCtx["fail"]>;
  fips?: Array<{ port_id: string; floating_ip_address: string }>;
  subnetName?: string | null;
  /** Neutron ports enrichment read — backs pool-member → owning-instance
   *  resolution (resolveMemberInstanceId). Defaults to none (every member
   *  renders unresolved/plain-text), since most tests do not exercise this
   *  cross-link. */
  ports?: Array<{
    id: string;
    device_id: string;
    device_owner: string;
    fixed_ips: Array<{ subnet_id: string; ip_address: string }>;
  }>;
  /** Reproduce Octavia's `/status` shape for empty child collections —
   *  see `statusResponse`'s doc comment. */
  omitEmptyChildKeys?: boolean;
}

async function seedDetailEnv(page: Page, opts: DetailMockInit) {
  const region = opts.region ?? REGION;
  const includeOctavia = opts.includeOctavia ?? true;
  const projectId = opts.sessionProjectId ?? opts.lb?.project_id ?? SESSION_PROJECT_ID;
  const roles = opts.roles ?? ["member"];
  await page.addInitScript(
    ([r, incl, pid, rolesArg]) => {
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
        project: { id: pid, name: "Platform Team", domain: { id: "default", name: "Default" } },
        projects: [{ id: pid, name: "Platform Team", enabled: true, domain_id: "default", description: "Primary" }],
        defaultProjectId: pid,
        roles: rolesArg,
      };
      window.sessionStorage.setItem("cloudfarm.session", JSON.stringify(session));
    },
    [region, includeOctavia, projectId, roles] as const,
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

export async function installLoadBalancerDetailMock(
  page: Page,
  init: DetailMockInit = {},
): Promise<DetailMockCtx> {
  const ctx: DetailMockCtx = {
    lb: init.lb ?? richAmphoraLb(),
    delayMs: init.delayMs ?? 0,
    fail: {
      getLb: init.fail?.getLb ?? null,
      getLbUnauthorized: init.fail?.getLbUnauthorized ?? false,
      status: init.fail?.status ?? null,
      stats: init.fail?.stats ?? null,
      listeners: init.fail?.listeners ?? null,
      members: init.fail?.members ?? null,
      writeFaults: init.fail?.writeFaults ?? new Map(),
    },
    calls: { getLb: 0, status: 0, stats: 0, listeners: 0, puts: [], posts: [], deletes: [], failovers: 0 },
  };

  await seedDetailEnv(page, init);

  // Quiet catch-alls first (later, more-specific routes win in Playwright).
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 200));
  await installShellStubs(page);

  const fips = init.fips ?? [{ port_id: ctx.lb.vip_port_id, floating_ip_address: "203.0.113.40" }];
  const subnetName = init.subnetName === undefined ? "vip-subnet" : init.subnetName;
  const omitEmptyChildKeys = init.omitEmptyChildKeys ?? false;
  const ports = init.ports ?? [];

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;
    const lb = ctx.lb;

    /* ---- Neutron reads (best-effort) ---- */
    if (method === "GET" && /\/neutron\/v2\.0\/floatingips$/.test(path)) {
      const portId = url.searchParams.get("port_id");
      // Unfiltered (member → instance resolution's "all FIPs" read) vs the
      // VIP-FIP read's `port_id`-scoped form.
      const filtered = portId === null ? fips : fips.filter((f) => f.port_id === portId);
      return json(route, {
        floatingips: filtered.map((f, i) => ({
          id: `fip-${i}`,
          floating_ip_address: f.floating_ip_address,
          floating_network_id: "net-ext",
          port_id: f.port_id,
          fixed_ip_address: null,
          status: "ACTIVE",
        })),
      });
    }
    if (method === "GET" && /\/neutron\/v2\.0\/ports$/.test(path)) {
      return json(route, {
        ports: [
          // The VIP port itself — backs the Overview's VIP Port link label.
          {
            id: ctx.lb.vip_port_id,
            name: "octavia-lb-" + ctx.lb.id,
            status: "ACTIVE",
            network_id: ctx.lb.vip_network_id,
            mac_address: "fa:16:3e:00:00:ff",
            fixed_ips: [{ subnet_id: ctx.lb.vip_subnet_id, ip_address: ctx.lb.vip_address }],
            device_id: "",
            device_owner: "Octavia",
            security_groups: ctx.lb.vip_sg_ids ?? [],
            admin_state_up: true,
          },
          ...ports.map((p) => ({
          id: p.id,
          name: "",
          status: "ACTIVE",
          network_id: "net-1",
          mac_address: "fa:16:3e:00:00:00",
          fixed_ips: p.fixed_ips,
          device_id: p.device_id,
          device_owner: p.device_owner,
          security_groups: [],
          admin_state_up: true,
        })),
        ],
      });
    }
    // The VIP network's name — the Overview's VIP Network link label.
    if (method === "GET" && /\/neutron\/v2\.0\/networks$/.test(path)) {
      const netId = url.searchParams.get("id");
      return json(route, {
        networks: netId ? [{ id: netId, name: "vip-net", status: "ACTIVE" }] : [],
      });
    }
    // One read per attached group, rules embedded — the Security Groups section.
    const sgMatch = /\/neutron\/v2\.0\/security-groups\/([^/]+)$/.exec(path);
    if (method === "GET" && sgMatch) {
      const sgId = sgMatch[1]!;
      const g = SG_FIXTURES[sgId];
      if (!g) return json(route, { security_group: { id: sgId, name: sgId, description: "", security_group_rules: [] } });
      return json(route, { security_group: g });
    }
    if (method === "GET" && /\/neutron\/v2\.0\/subnets$/.test(path)) {
      const subId = url.searchParams.get("id");
      if (subnetName === null) return json(route, { subnets: [] });
      return json(route, { subnets: subId ? [{ id: subId, name: subnetName }] : [] });
    }

    if (!/\/octavia\/v2\/lbaas\//.test(path)) {
      return json(route, {}, 200);
    }

    /* ---- bare list collection — supports "list Name link → detail" nav
       tests without a second fixture; a single-row summary of the current
       canonical LB, matching the shape `installLoadBalancersMock` uses. ---- */
    if (method === "GET" && path.endsWith("/lbaas/loadbalancers")) {
      const allPools = lb.listeners.flatMap((l) => l.pools);
      return json(route, {
        loadbalancers: [
          {
            id: lb.id,
            name: lb.name,
            operating_status: lb.operating_status,
            provisioning_status: lb.provisioning_status,
            vip_address: lb.vip_address,
            provider: lb.provider,
            created_at: lb.created_at,
            listeners: lb.listeners.map((l) => ({ id: l.id })),
            pools: allPools.map((p) => ({ id: p.id })),
          },
        ],
      });
    }

    /* ---- primary read ---- */
    if (method === "GET" && path.endsWith(`/lbaas/loadbalancers/${lb.id}`)) {
      ctx.calls.getLb += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.getLbUnauthorized) {
        return json(route, { faultstring: "The request you have made requires authentication.", faultcode: "Client" }, 401);
      }
      if (ctx.fail.getLb) return json(route, ctx.fail.getLb.body, ctx.fail.getLb.status);
      return json(route, lbResponse(lb));
    }

    /* ---- status tree (poll target) ---- */
    if (method === "GET" && path.endsWith(`/loadbalancers/${lb.id}/status`)) {
      ctx.calls.status += 1;
      if (ctx.fail.status) return json(route, ctx.fail.status.body, ctx.fail.status.status);
      return json(route, statusResponse(lb, omitEmptyChildKeys));
    }

    /* ---- stats ---- */
    if (method === "GET" && path.endsWith(`/loadbalancers/${lb.id}/stats`)) {
      ctx.calls.stats += 1;
      if (ctx.fail.stats) return json(route, ctx.fail.stats.body, ctx.fail.stats.status);
      return json(route, statsResponse(lb, init.stats));
    }

    /* ---- failover (admin-only, async 202 — flips provisioning_status) ---- */
    if (method === "PUT" && path.endsWith(`/loadbalancers/${lb.id}/failover`)) {
      ctx.calls.failovers += 1;
      const fault = ctx.fail.writeFaults.get("failover");
      if (fault) return json(route, fault.body, fault.status);
      lb.provisioning_status = "PENDING_UPDATE";
      return route.fulfill({ status: 202, contentType: "application/json", body: "{}" });
    }

    /* ---- edit LB / tags (PUT /loadbalancers/{id}) ---- */
    if (method === "PUT" && path.endsWith(`/lbaas/loadbalancers/${lb.id}`)) {
      const body = req.postDataJSON() as { loadbalancer: Record<string, unknown> };
      ctx.calls.puts.push({ path, body });
      const fault = ctx.fail.writeFaults.get("editlb");
      if (fault) return json(route, fault.body, fault.status);
      const patch = body.loadbalancer;
      if (typeof patch.name === "string") lb.name = patch.name;
      if (typeof patch.description === "string") lb.description = patch.description;
      if (typeof patch.admin_state_up === "boolean") lb.admin_state_up = patch.admin_state_up;
      if (Array.isArray(patch.tags)) lb.tags = patch.tags as string[];
      return json(route, lbResponse(lb).loadbalancer);
    }

    /* ---- delete LB (cascade) ---- */
    if (method === "DELETE" && path.endsWith(`/lbaas/loadbalancers/${lb.id}`)) {
      ctx.calls.deletes.push({ path });
      const fault = ctx.fail.writeFaults.get("deletelb");
      if (fault) return json(route, fault.body, fault.status);
      return route.fulfill({ status: 202, contentType: "application/json", body: "{}" });
    }

    /* ---- listeners collection ---- */
    if (method === "GET" && path.endsWith("/lbaas/listeners") && url.searchParams.get("loadbalancer_id") === lb.id) {
      ctx.calls.listeners += 1;
      if (ctx.fail.listeners) return json(route, ctx.fail.listeners.body, ctx.fail.listeners.status);
      return json(route, listenersFlat(lb));
    }
    if (method === "POST" && path.endsWith("/lbaas/listeners")) {
      const body = req.postDataJSON() as { listener: Record<string, unknown> };
      ctx.calls.posts.push({ path, body });
      const fault = ctx.fail.writeFaults.get("addlistener");
      if (fault) return json(route, fault.body, fault.status);
      const newId = `li-${id36()}`;
      lb.listeners.push({
        id: newId,
        name: String(body.listener.name),
        protocol: String(body.listener.protocol),
        protocol_port: Number(body.listener.protocol_port),
        connection_limit: (body.listener.connection_limit as number | undefined) ?? null,
        operating_status: "OFFLINE",
        provisioning_status: "ACTIVE",
        pools: [],
        l7policies: [],
      });
      lb.provisioning_status = "ACTIVE";
      return json(route, { listener: { id: newId, ...body.listener } }, 201);
    }
    const listenerMatch = /\/lbaas\/listeners\/([^/?]+)$/.exec(path);
    if (listenerMatch) {
      const lid = listenerMatch[1];
      if (method === "PUT") {
        const body = req.postDataJSON() as { listener: Record<string, unknown> };
        ctx.calls.puts.push({ path, body });
        const fault = ctx.fail.writeFaults.get("editlistener");
        if (fault) return json(route, fault.body, fault.status);
        const l = findListener(lb, lid);
        if (l && typeof body.listener.name === "string") l.name = body.listener.name;
        if (l && "connection_limit" in body.listener) l.connection_limit = body.listener.connection_limit as number | null;
        return json(route, { listener: { id: lid, ...body.listener } });
      }
      if (method === "DELETE") {
        ctx.calls.deletes.push({ path });
        const fault = ctx.fail.writeFaults.get("deletelistener");
        if (fault) return json(route, fault.body, fault.status);
        lb.listeners = lb.listeners.filter((l) => l.id !== lid);
        return route.fulfill({ status: 204, body: "" });
      }
    }

    /* ---- pools collection ---- */
    if (method === "GET" && path.endsWith("/lbaas/pools") && url.searchParams.get("loadbalancer_id") === lb.id) {
      return json(route, poolsFlat(lb));
    }
    if (method === "POST" && path.endsWith("/lbaas/pools")) {
      const body = req.postDataJSON() as { pool: Record<string, unknown> };
      ctx.calls.posts.push({ path, body });
      const fault = ctx.fail.writeFaults.get("addpool");
      if (fault) return json(route, fault.body, fault.status);
      const listenerId = body.pool.listener_id as string | undefined;
      const listener = listenerId ? findListener(lb, listenerId) : lb.listeners[0];
      const newId = `po-${id36()}`;
      listener?.pools.push({
        id: newId,
        name: String(body.pool.name),
        protocol: String(body.pool.protocol),
        lb_algorithm: String(body.pool.lb_algorithm),
        session_persistence: (body.pool.session_persistence as { type: string } | null) ?? null,
        operating_status: "NO_MONITOR",
        provisioning_status: "ACTIVE",
        members: [],
        healthMonitor: null,
      });
      return json(route, { pool: { id: newId, ...body.pool } }, 201);
    }
    const poolMatch = /\/lbaas\/pools\/([^/?]+)$/.exec(path);
    if (poolMatch) {
      const pid = poolMatch[1];
      if (method === "PUT") {
        const body = req.postDataJSON() as { pool: Record<string, unknown> };
        ctx.calls.puts.push({ path, body });
        const fault = ctx.fail.writeFaults.get("editpool");
        if (fault) return json(route, fault.body, fault.status);
        const p = findPool(lb, pid);
        if (p && typeof body.pool.name === "string") p.name = body.pool.name;
        if (p && "session_persistence" in body.pool) p.session_persistence = body.pool.session_persistence as { type: string } | null;
        return json(route, { pool: { id: pid, ...body.pool } });
      }
      if (method === "DELETE") {
        ctx.calls.deletes.push({ path });
        const fault = ctx.fail.writeFaults.get("deletepool");
        if (fault) return json(route, fault.body, fault.status);
        for (const l of lb.listeners) l.pools = l.pools.filter((p) => p.id !== pid);
        return route.fulfill({ status: 204, body: "" });
      }
    }

    /* ---- members (pool-scoped) ---- */
    const membersCollectionMatch = /\/lbaas\/pools\/([^/?]+)\/members$/.exec(path);
    if (method === "GET" && membersCollectionMatch) {
      if (ctx.fail.members) return json(route, ctx.fail.members.body, ctx.fail.members.status);
      return json(route, membersFlat(lb, membersCollectionMatch[1]));
    }
    if (method === "POST" && membersCollectionMatch) {
      const poolId = membersCollectionMatch[1];
      const body = req.postDataJSON() as { member: Record<string, unknown> };
      ctx.calls.posts.push({ path, body });
      const fault = ctx.fail.writeFaults.get("addmember");
      if (fault) return json(route, fault.body, fault.status);
      const pool = findPool(lb, poolId);
      const newId = `me-${id36()}`;
      pool?.members.push({
        id: newId,
        name: String(body.member.name ?? ""),
        address: String(body.member.address),
        protocol_port: Number(body.member.protocol_port),
        weight: Number(body.member.weight ?? 1),
        backup: Boolean(body.member.backup),
        operating_status: "OFFLINE",
        provisioning_status: "ACTIVE",
      });
      return json(route, { member: { id: newId, ...body.member } }, 201);
    }
    const memberItemMatch = /\/lbaas\/pools\/([^/?]+)\/members\/([^/?]+)$/.exec(path);
    if (memberItemMatch) {
      const [, poolId, mid] = memberItemMatch;
      if (method === "PUT") {
        const body = req.postDataJSON() as { member: Record<string, unknown> };
        ctx.calls.puts.push({ path, body });
        const fault = ctx.fail.writeFaults.get("editmember");
        if (fault) return json(route, fault.body, fault.status);
        const pool = findPool(lb, poolId);
        const m = pool?.members.find((mm) => mm.id === mid);
        if (m && typeof body.member.name === "string") m.name = body.member.name;
        if (m && typeof body.member.weight === "number") m.weight = body.member.weight;
        if (m && typeof body.member.backup === "boolean") m.backup = body.member.backup;
        return json(route, { member: { id: mid, ...body.member } });
      }
      if (method === "DELETE") {
        ctx.calls.deletes.push({ path });
        const fault = ctx.fail.writeFaults.get("deletemember");
        if (fault) return json(route, fault.body, fault.status);
        const pool = findPool(lb, poolId);
        if (pool) pool.members = pool.members.filter((mm) => mm.id !== mid);
        return route.fulfill({ status: 204, body: "" });
      }
    }

    /* ---- health monitors ---- */
    // GET /lbaas/healthmonitors?loadbalancer_id= answers 400 on Octavia — the
    // collection isn't filterable by loadbalancer_id. The mock returns the same
    // 400 so a call to the filtered list fails here too. The client fetches
    // each pool's health monitor individually by id instead (below).
    if (method === "GET" && path.endsWith("/lbaas/healthmonitors") && url.searchParams.get("loadbalancer_id")) {
      return json(route, { faultstring: "Unknown filter loadbalancer_id" }, 400);
    }
    if (method === "POST" && path.endsWith("/lbaas/healthmonitors")) {
      const body = req.postDataJSON() as { healthmonitor: Record<string, unknown> };
      ctx.calls.posts.push({ path, body });
      const fault = ctx.fail.writeFaults.get("addhm");
      if (fault) return json(route, fault.body, fault.status);
      const poolId = body.healthmonitor.pool_id as string;
      const pool = findPool(lb, poolId);
      const newId = `hm-${id36()}`;
      if (pool) {
        pool.healthMonitor = {
          id: newId,
          type: String(body.healthmonitor.type),
          delay: Number(body.healthmonitor.delay),
          timeout: Number(body.healthmonitor.timeout),
          max_retries: Number(body.healthmonitor.max_retries),
          http_method: body.healthmonitor.http_method as string | undefined,
          url_path: body.healthmonitor.url_path as string | undefined,
          expected_codes: body.healthmonitor.expected_codes as string | undefined,
          provisioning_status: "ACTIVE",
        };
      }
      return json(route, { healthmonitor: { id: newId, ...body.healthmonitor } }, 201);
    }
    const hmItemMatch = /\/lbaas\/healthmonitors\/([^/?]+)$/.exec(path);
    if (hmItemMatch) {
      const hmId = hmItemMatch[1];
      if (method === "GET") {
        const allPools = lb.listeners.flatMap((l) => l.pools);
        const pool = allPools.find((p) => p.healthMonitor?.id === hmId);
        const hm = pool?.healthMonitor;
        if (!hm) return json(route, { faultstring: "Health Monitor not found" }, 404);
        return json(route, {
          healthmonitor: {
            id: hm.id,
            type: hm.type,
            delay: hm.delay,
            timeout: hm.timeout,
            max_retries: hm.max_retries,
            http_method: hm.http_method,
            url_path: hm.url_path,
            expected_codes: hm.expected_codes,
            pool_id: pool?.id,
          },
        });
      }
      if (method === "PUT") {
        const body = req.postDataJSON() as { healthmonitor: Record<string, unknown> };
        ctx.calls.puts.push({ path, body });
        const fault = ctx.fail.writeFaults.get("edithm");
        if (fault) return json(route, fault.body, fault.status);
        const allPools = lb.listeners.flatMap((l) => l.pools);
        const pool = allPools.find((p) => p.healthMonitor?.id === hmId);
        const hm = pool?.healthMonitor;
        if (hm) {
          if (typeof body.healthmonitor.delay === "number") hm.delay = body.healthmonitor.delay;
          if (typeof body.healthmonitor.timeout === "number") hm.timeout = body.healthmonitor.timeout;
          if (typeof body.healthmonitor.max_retries === "number") hm.max_retries = body.healthmonitor.max_retries;
        }
        return json(route, { healthmonitor: { id: hmId, ...body.healthmonitor } });
      }
      if (method === "DELETE") {
        ctx.calls.deletes.push({ path });
        const fault = ctx.fail.writeFaults.get("deletehm");
        if (fault) return json(route, fault.body, fault.status);
        const allPools = lb.listeners.flatMap((l) => l.pools);
        const pool = allPools.find((p) => p.healthMonitor?.id === hmId);
        if (pool) pool.healthMonitor = null;
        return route.fulfill({ status: 204, body: "" });
      }
    }

    /* ---- L7 policies ---- */
    if (method === "GET" && path.endsWith("/lbaas/l7policies") && url.searchParams.has("listener_id")) {
      return json(route, l7PoliciesFlat(lb, url.searchParams.get("listener_id")!));
    }
    if (method === "POST" && path.endsWith("/lbaas/l7policies")) {
      const body = req.postDataJSON() as { l7policy: Record<string, unknown> };
      ctx.calls.posts.push({ path, body });
      const fault = ctx.fail.writeFaults.get("addl7");
      if (fault) return json(route, fault.body, fault.status);
      const listenerId = body.l7policy.listener_id as string;
      const listener = findListener(lb, listenerId);
      const newId = `l7-${id36()}`;
      listener?.l7policies.push({
        id: newId,
        name: String(body.l7policy.name),
        action: String(body.l7policy.action),
        position: Number(body.l7policy.position),
        redirect_pool_id: body.l7policy.redirect_pool_id as string | undefined,
        redirect_url: body.l7policy.redirect_url as string | undefined,
        rules: [],
        provisioning_status: "ACTIVE",
      });
      return json(route, { l7policy: { id: newId, ...body.l7policy } }, 201);
    }
    const l7ItemMatch = /\/lbaas\/l7policies\/([^/?]+)$/.exec(path);
    if (l7ItemMatch) {
      const polId = l7ItemMatch[1];
      if (method === "PUT") {
        const body = req.postDataJSON() as { l7policy: Record<string, unknown> };
        ctx.calls.puts.push({ path, body });
        const fault = ctx.fail.writeFaults.get("editl7");
        if (fault) return json(route, fault.body, fault.status);
        for (const l of lb.listeners) {
          const pol = l.l7policies.find((pp) => pp.id === polId);
          if (pol) {
            if (typeof body.l7policy.name === "string") pol.name = body.l7policy.name;
            if (typeof body.l7policy.action === "string") pol.action = body.l7policy.action;
          }
        }
        return json(route, { l7policy: { id: polId, ...body.l7policy } });
      }
      if (method === "DELETE") {
        ctx.calls.deletes.push({ path });
        const fault = ctx.fail.writeFaults.get("deletel7");
        if (fault) return json(route, fault.body, fault.status);
        for (const l of lb.listeners) l.l7policies = l.l7policies.filter((pp) => pp.id !== polId);
        return route.fulfill({ status: 204, body: "" });
      }
    }

    /* ---- L7 rules ---- */
    const findPolicy = (polId: string): MockL7Policy | undefined => {
      for (const l of lb.listeners) {
        const pol = l.l7policies.find((pp) => pp.id === polId);
        if (pol) return pol;
      }
      return undefined;
    };
    const l7RulesListMatch = /\/lbaas\/l7policies\/([^/?]+)\/rules$/.exec(path);
    if (l7RulesListMatch && method === "GET") {
      const pol = findPolicy(l7RulesListMatch[1]);
      return json(route, { rules: pol?.rules ?? [] });
    }
    if (l7RulesListMatch && method === "POST") {
      const polId = l7RulesListMatch[1];
      const body = req.postDataJSON() as { rule: Record<string, unknown> };
      ctx.calls.posts.push({ path, body });
      const fault = ctx.fail.writeFaults.get("addrule");
      if (fault) return json(route, fault.body, fault.status);
      const pol = findPolicy(polId);
      const newId = `rule-${id36()}`;
      const newRule: MockL7Rule = {
        id: newId,
        type: String(body.rule.type),
        compare_type: String(body.rule.compare_type),
        value: String(body.rule.value),
        key: (body.rule.key as string | undefined) ?? null,
        invert: Boolean(body.rule.invert),
        admin_state_up: body.rule.admin_state_up !== false,
        provisioning_status: "ACTIVE",
        operating_status: "ONLINE",
      };
      pol?.rules.push(newRule);
      return json(route, { rule: newRule }, 201);
    }
    const l7RuleItemMatch = /\/lbaas\/l7policies\/([^/?]+)\/rules\/([^/?]+)$/.exec(path);
    if (l7RuleItemMatch) {
      const [, polId, ruleId] = l7RuleItemMatch;
      if (method === "PUT") {
        const body = req.postDataJSON() as { rule: Record<string, unknown> };
        ctx.calls.puts.push({ path, body });
        const fault = ctx.fail.writeFaults.get("editrule");
        if (fault) return json(route, fault.body, fault.status);
        const pol = findPolicy(polId);
        const r = pol?.rules.find((rr) => rr.id === ruleId);
        if (r) {
          if (typeof body.rule.type === "string") r.type = body.rule.type;
          if (typeof body.rule.compare_type === "string") r.compare_type = body.rule.compare_type;
          if (typeof body.rule.value === "string") r.value = body.rule.value;
          if ("key" in body.rule) r.key = (body.rule.key as string | undefined) ?? null;
          if (typeof body.rule.invert === "boolean") r.invert = body.rule.invert;
          if (typeof body.rule.admin_state_up === "boolean") {
            r.admin_state_up = body.rule.admin_state_up;
            r.operating_status = body.rule.admin_state_up ? "ONLINE" : "OFFLINE";
          }
        }
        return json(route, { rule: r ?? {} });
      }
      if (method === "DELETE") {
        ctx.calls.deletes.push({ path });
        const fault = ctx.fail.writeFaults.get("deleterule");
        if (fault) return json(route, fault.body, fault.status);
        const pol = findPolicy(polId);
        if (pol) pol.rules = pol.rules.filter((rr) => rr.id !== ruleId);
        return route.fulfill({ status: 204, body: "" });
      }
    }

    return json(route, {}, 200);
  });

  return ctx;
}
