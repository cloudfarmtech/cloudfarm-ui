/**
 * Playwright route interception for the Security Groups (Neutron) section —
 * LIST + create/edit/delete dialogs AND DETAIL (rules table, add/delete rule,
 * associated ports, edit, delete group).
 *
 * Mirrors `mock-routers.ts`. The Security Group screens read + write DIRECT from
 * Neutron through the OpenStack proxy (`/api/openstack/<region>/neutron/v2.0/...`
 * + X-Auth-Token); there is NO skyline security-group endpoint and none is used.
 * The Associated-ports surface additionally resolves each port's source name from
 * Nova (`GET /servers`, the shared server directory, plus `GET /servers/{id}` for an
 * instance it does not hold) / Neutron (`GET /routers/{id}`).
 *
 * Transport mocked (mirrors use-security-groups / use-security-group-detail /
 * use-security-group-ports / use-security-group-actions / use-security-group-detail-actions
 * and src/lib/openstack/neutron.ts + nova.ts):
 *
 *   NEUTRON (direct, proxy `/api/openstack/<region>/neutron/v2.0`)
 *     GET    /security-groups                 → { security_groups }  (LIST primary + name map)
 *     GET    /security-groups/{id}            → { security_group }   (DETAIL primary; 404→not-found)
 *     POST   /security-groups                 → { security_group } 201 (create — seeded w/ 4 defaults)
 *     PUT    /security-groups/{id}            → { security_group }   (edit name/description)
 *     DELETE /security-groups/{id}            → 204 | 409 SecurityGroupInUse
 *     POST   /security-group-rules            → { security_group_rule } 201 | 400 invalid | 409 dup
 *     DELETE /security-group-rules/{id}       → 204
 *     GET    /ports?security_groups={id}      → { ports }            (associated ports — lazy)
 *     GET    /routers/{id}                    → { router }           (router-port source name)
 *   NOVA (direct, proxy `/api/openstack/<region>/nova/v2.1`)
 *     GET    /servers                         → { servers }          (instance-port source names)
 *     GET    /servers/{id}                    → { server } | 404     (an instance the list lacks)
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";

/* --------------------------------- types ---------------------------------- */

export interface MockSgRule {
  id: string;
  direction: "ingress" | "egress";
  protocol: string | null;
  port_range_min: number | null;
  port_range_max: number | null;
  remote_ip_prefix: string | null;
  remote_group_id?: string | null;
  ethertype: "IPv4" | "IPv6";
  description?: string | null;
  security_group_id?: string;
}

export interface MockSg {
  id: string;
  name: string;
  description: string;
  shared?: boolean;
  project_id?: string;
  security_group_rules: MockSgRule[];
  created_at?: string;
  updated_at?: string;
}

export interface MockSgPort {
  id: string;
  name: string;
  status?: string;
  network_id?: string;
  mac_address?: string;
  fixed_ips?: Array<{ subnet_id: string; ip_address: string }>;
  device_id: string;
  device_owner: string;
  security_groups?: string[];
  admin_state_up?: boolean;
}

/* ------------------------------ rule builders ----------------------------- */

let ruleSeq = 0;
function rid(): string {
  ruleSeq += 1;
  return `rule-${String(ruleSeq).padStart(4, "0")}-0000-0000-0000-000000000000`;
}

/** egress allow-all (one of the seeded defaults). */
function egressAll(ether: "IPv4" | "IPv6", sgId: string): MockSgRule {
  return { id: rid(), direction: "egress", protocol: null, port_range_min: null, port_range_max: null, remote_ip_prefix: null, remote_group_id: null, ethertype: ether, description: "", security_group_id: sgId };
}
/** ingress from this group's own members (seeded default; remote_group_id = self). */
function ingressSelf(ether: "IPv4" | "IPv6", sgId: string): MockSgRule {
  return { id: rid(), direction: "ingress", protocol: null, port_range_min: null, port_range_max: null, remote_ip_prefix: null, remote_group_id: sgId, ethertype: ether, description: "", security_group_id: sgId };
}
function tcp(min: number, max: number, cidr: string, sgId: string, desc = ""): MockSgRule {
  return { id: rid(), direction: "ingress", protocol: "tcp", port_range_min: min, port_range_max: max, remote_ip_prefix: cidr, remote_group_id: null, ethertype: "IPv4", description: desc, security_group_id: sgId };
}
function tcpPeer(min: number, max: number, peer: string, sgId: string, desc = ""): MockSgRule {
  return { id: rid(), direction: "ingress", protocol: "tcp", port_range_min: min, port_range_max: max, remote_ip_prefix: null, remote_group_id: peer, ethertype: "IPv4", description: desc, security_group_id: sgId };
}
function icmp(cidr: string, sgId: string, desc = ""): MockSgRule {
  return { id: rid(), direction: "ingress", protocol: "icmp", port_range_min: null, port_range_max: null, remote_ip_prefix: cidr, remote_group_id: null, ethertype: "IPv4", description: desc, security_group_id: sgId };
}

/** The 4–5 seeded default rules every fresh Neutron group carries. */
export function seededDefaultRules(sgId: string): MockSgRule[] {
  return [
    egressAll("IPv4", sgId),
    egressAll("IPv6", sgId),
    ingressSelf("IPv4", sgId),
    ingressSelf("IPv6", sgId),
  ];
}

/* ------------------------------ list fixtures ----------------------------- */

export const SG_IDS = {
  default: "d1e9c47e-7a40-4b21-9c0f-2ad7e1b35a90",
  webTier: "a1f7c93e-2b04-4f51-8d6a-9c1e44b0e2f7",
  dbTier: "5c220a31-7d18-4b4c-9d5e-1a2b3c4d5e61",
  bastion: "b8e10a92-3a4b-4c5d-8e6f-2b3c4d5e6f72",
  cache: "d4a03f57-4b5c-4d6e-9f7a-3c4d5e6f7a83",
  monitoring: "f2c88e61-6d7e-4f8a-9b9c-5e6f7a8b9ca5",
} as const;

const PROJ = "proj-a-0001";

/**
 * Six security groups spanning the full presentation + delete matrix:
 *  default      seeded 4 default rules · un-deletable · IN USE
 *  web-tier     rich (TCP 80/443, SSH CIDR, ICMP, peer-group) · IN USE  → 409 on delete
 *  db-tier      Postgres-from-peer · IN USE                             → 409 on delete
 *  bastion-ssh  single SSH rule · NOT in use                            → DELETABLE
 *  cache-tier   peer-group rules · shared · NOT in use                  → DELETABLE
 *  monitoring   metrics scrape · NOT in use                            → DELETABLE
 */
export function makeSecurityGroups(): MockSg[] {
  ruleSeq = 0;
  const d = SG_IDS;
  return [
    {
      id: d.default,
      name: "default",
      description: "Default security group",
      shared: false,
      project_id: PROJ,
      created_at: "2026-06-01T08:00:00Z",
      updated_at: "2026-06-01T08:00:00Z",
      security_group_rules: seededDefaultRules(d.default),
    },
    {
      id: d.webTier,
      name: "web-tier",
      description: "Public ingress for the web tier (80/443) + intra-group",
      shared: false,
      project_id: PROJ,
      created_at: "2026-06-07T09:14:00Z",
      updated_at: "2026-06-26T11:32:00Z",
      security_group_rules: [
        ...seededDefaultRules(d.webTier),
        tcp(80, 80, "0.0.0.0/0", d.webTier, "HTTP from anywhere"),
        tcp(443, 443, "0.0.0.0/0", d.webTier, "HTTPS from anywhere"),
        tcp(22, 22, "10.8.0.0/16", d.webTier, "SSH from VPN"),
        icmp("0.0.0.0/0", d.webTier, "ping"),
        tcpPeer(6379, 6379, d.cache, d.webTier, "Redis from cache-tier"),
      ],
    },
    {
      id: d.dbTier,
      name: "db-tier",
      description: "Postgres from app tier only",
      shared: false,
      project_id: PROJ,
      created_at: "2026-06-07T09:20:00Z",
      updated_at: "2026-06-07T09:20:00Z",
      security_group_rules: [
        ...seededDefaultRules(d.dbTier),
        tcpPeer(5432, 5432, d.webTier, d.dbTier, "Postgres from web-tier"),
      ],
    },
    {
      id: d.bastion,
      name: "bastion-ssh",
      description: "SSH from the corporate VPN range",
      shared: false,
      project_id: PROJ,
      created_at: "2026-06-11T10:00:00Z",
      updated_at: "2026-06-11T10:00:00Z",
      security_group_rules: [
        ...seededDefaultRules(d.bastion),
        tcp(22, 22, "10.8.0.0/16", d.bastion, "SSH from VPN"),
      ],
    },
    {
      id: d.cache,
      name: "cache-tier",
      description: "Redis between cache members",
      shared: true,
      project_id: PROJ,
      created_at: "2026-06-14T12:00:00Z",
      updated_at: "2026-06-14T12:00:00Z",
      security_group_rules: [
        ...seededDefaultRules(d.cache),
        tcpPeer(6379, 6379, d.cache, d.cache, "Redis intra-group"),
      ],
    },
    {
      id: d.monitoring,
      name: "monitoring",
      description: "Metrics scrape (9100/9090)",
      shared: false,
      project_id: PROJ,
      created_at: "2026-06-21T07:00:00Z",
      updated_at: "2026-06-21T07:00:00Z",
      security_group_rules: [
        ...seededDefaultRules(d.monitoring),
        tcp(9100, 9100, "10.0.0.0/8", d.monitoring, "node-exporter"),
        tcp(9090, 9090, "10.0.0.0/8", d.monitoring, "prometheus"),
      ],
    },
  ];
}

/** Associated ports keyed by group id — mix of instance / router / LB sources. */
export function defaultSgPorts(): Record<string, MockSgPort[]> {
  return {
    [SG_IDS.webTier]: [
      { id: "p-7a1c8e00-0000-0000-0000-000000000001", name: "web-prod-01-eth0", device_id: "srv-web-01", device_owner: "compute:az1", security_groups: [SG_IDS.webTier] },
      { id: "p-9b22ce00-0000-0000-0000-000000000002", name: "web-prod-02-eth0", device_id: "srv-web-02", device_owner: "compute:az1", security_groups: [SG_IDS.webTier] },
      { id: "p-rtr00000-0000-0000-0000-000000000003", name: "", device_id: "rtr-edge-01", device_owner: "network:router_interface", security_groups: [SG_IDS.webTier] },
      { id: "p-lb000000-0000-0000-0000-000000000004", name: "web-lb-vip", device_id: "lb-web-01", device_owner: "neutron:LOADBALANCERV2", security_groups: [SG_IDS.webTier] },
    ],
    // db-tier / bastion-ssh / cache-tier / monitoring → no ports (empty surface)
  };
}

/** Resolved source names (Nova servers + Neutron routers) for the ports above. */
export const SERVER_NAMES: Record<string, string> = {
  "srv-web-01": "web-prod-01",
  "srv-web-02": "web-prod-02",
};
export const ROUTER_NAMES: Record<string, string> = {
  "rtr-edge-01": "edge-router",
};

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
 * resolves the proxy base for neutron + nova, and seed the session snapshot in
 * sessionStorage so the screens render (projectId resolves). `admin` toggles the
 * admin-only Project surfaces.
 */
export async function seedSgEnv(page: Page, admin = false, region = REGION) {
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
 *  UNIFIED HARNESS — LIST (/security-groups) + DETAIL (/security-groups/[id])   *
 *                                                                              *
 *  Stateful: writes mutate the stored groups/rules so the post-invalidate      *
 *  refetch reflects the change (create, edit, delete group, add/delete rule).  *
 * ============================================================================ */

export interface SgMockCtx {
  groups: MockSg[];
  ports: Record<string, MockSgPort[]>;
  serverNames: Record<string, string>;
  routerNames: Record<string, string>;
  delayMs: number;
  portsDelayMs: number;
  admin: boolean;
  fail: {
    list: boolean;
    listAuth: boolean;
    detailNotFound: boolean;
    /** Primary GET /security-groups/{id} returns 500 (non-404 failure — distinct
     *  from detailNotFound, which is Neutron 404). Drives the full-page
     *  DetailLoadError path, not the not-found path. */
    detail500: boolean;
    ports: boolean;
    /** group ids that return 409 SecurityGroupInUse on DELETE. */
    deleteInUse: Set<string>;
    /** next POST /security-group-rules returns 400 invalid combo. */
    addRule400: boolean;
    /** next POST /security-group-rules returns 409 duplicate. */
    addRuleDup: boolean;
    /**
     * Per-port fan-out failure: a POST whose `port_range_min` is in this set is
     * rejected (409) while the OTHER fanned-out POSTs still succeed. Drives the
     * partial-success branch ("Created 1 of 2…; 443 failed: …"), which a unit
     * test cannot reach (module-private toast/Promise.all).
     */
    failRulePorts: Set<number>;
  };
  msg: {
    deleteInUse: string;
    addRule400: string;
    addRuleDup: string;
    /** Reason fragment surfaced for a per-port fan-out failure. */
    addRulePartial: string;
  };
  calls: {
    list: number;
    detail: number;
    ports: number;
    createPost: Array<Record<string, unknown>>;
    editPut: Array<{ id: string; body: Record<string, unknown> }>;
    deleteGroup: string[];
    addRulePost: Array<Record<string, unknown>>;
    deleteRule: string[];
    /** `GET /servers` — the server directory the instance names come from. */
    serverList: string[];
    /** `GET /servers/{id}` — only for an instance the directory does not hold. */
    serverGet: string[];
    routerGet: string[];
  };
}

export interface SgMockInit {
  groups?: MockSg[];
  ports?: Record<string, MockSgPort[]>;
  delayMs?: number;
  portsDelayMs?: number;
  admin?: boolean;
  fail?: Partial<SgMockCtx["fail"]>;
}

let createSeq = 0;
function nextCreatedId(): string {
  createSeq += 1;
  return `sg-new-${createSeq}-0000-0000-0000-00000000abcd`;
}

/** Build a fresh group from a POST /security-groups inner body (4 default rules). */
function groupFromPost(id: string, b: Record<string, unknown>): MockSg {
  return {
    id,
    name: String(b.name ?? ""),
    description: (b.description as string) ?? "",
    shared: false,
    project_id: PROJ,
    created_at: "2026-06-29T12:00:00Z",
    updated_at: "2026-06-29T12:00:00Z",
    security_group_rules: seededDefaultRules(id),
  };
}

export async function installSecurityGroupsMock(
  page: Page,
  init: SgMockInit = {},
): Promise<SgMockCtx> {
  createSeq = 0;
  const ctx: SgMockCtx = {
    groups: init.groups ?? makeSecurityGroups(),
    ports: init.ports ?? defaultSgPorts(),
    serverNames: { ...SERVER_NAMES },
    routerNames: { ...ROUTER_NAMES },
    delayMs: init.delayMs ?? 0,
    portsDelayMs: init.portsDelayMs ?? 0,
    admin: init.admin ?? false,
    fail: {
      list: init.fail?.list ?? false,
      listAuth: init.fail?.listAuth ?? false,
      detailNotFound: init.fail?.detailNotFound ?? false,
      detail500: init.fail?.detail500 ?? false,
      ports: init.fail?.ports ?? false,
      deleteInUse: init.fail?.deleteInUse ?? new Set<string>(),
      addRule400: init.fail?.addRule400 ?? false,
      addRuleDup: init.fail?.addRuleDup ?? false,
      failRulePorts: init.fail?.failRulePorts ?? new Set<number>(),
    },
    msg: {
      deleteInUse: "Security Group is in use by one or more ports (SecurityGroupInUse).",
      addRule400: "Invalid input for operation: Cannot create security group rule with invalid protocol and port combination.",
      addRuleDup: "Security group rule already exists. Rule id is e5f6a7b8-1111-2222-3333-444455556666.",
      addRulePartial: "conflicts with an existing rule (SecurityGroupRuleExists).",
    },
    calls: {
      list: 0, detail: 0, ports: 0, createPost: [], editPut: [],
      deleteGroup: [], addRulePost: [], deleteRule: [], serverList: [], serverGet: [], routerGet: [],
    },
  };

  await seedSgEnv(page, ctx.admin);

  // Catch-alls (lowest precedence): unmocked calls 404 instead of hanging.
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 404));
  await installShellStubs(page);

  // OpenStack proxy (direct) — registered LAST (highest precedence).
  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;
    const idOf = (re: RegExp): string => decodeURIComponent(re.exec(path)?.[1] ?? "");

    /* ----------------------------- NOVA ------------------------------------ */
    if (path.includes("/nova/")) {
      // The server directory — every instance-port source name from one read;
      // an id absent from `serverNames` is absent here, so it falls back to the id.
      if (method === "GET" && /\/servers$/.test(path)) {
        ctx.calls.serverList.push(req.url());
        return json(route, {
          servers: Object.entries(ctx.serverNames).map(([id, name]) => ({ id, name })),
        });
      }
      if (method === "GET" && /\/servers\/([^/]+)$/.test(path)) {
        const id = idOf(/\/servers\/([^/]+)$/);
        ctx.calls.serverGet.push(id);
        const name = ctx.serverNames[id];
        if (!name) return json(route, { itemNotFound: { code: 404 } }, 404);
        return json(route, { server: { id, name, status: "ACTIVE" } });
      }
      return json(route, {}, 404);
    }

    if (!path.includes("/neutron/")) return json(route, {}, 404);

    /* ---------------------------- NEUTRON ---------------------------------- */

    // Associated ports — GET /ports?security_groups={id}
    if (method === "GET" && /\/ports$/.test(path)) {
      ctx.calls.ports += 1;
      if (ctx.portsDelayMs) await sleep(ctx.portsDelayMs);
      if (ctx.fail.ports) return json(route, { NeutronError: { message: "ports boom" } }, 500);
      const sgId = url.searchParams.get("security_groups") ?? "";
      return json(route, { ports: ctx.ports[sgId] ?? [] });
    }

    // Router-port source name — GET /routers/{id}
    if (method === "GET" && /\/routers\/([^/]+)$/.test(path)) {
      const id = idOf(/\/routers\/([^/]+)$/);
      ctx.calls.routerGet.push(id);
      const name = ctx.routerNames[id];
      if (!name) return json(route, { NeutronError: { type: "RouterNotFound" } }, 404);
      return json(route, { router: { id, name, status: "ACTIVE", admin_state_up: true, external_gateway_info: null, subnets: [] } });
    }

    // Create rule — POST /security-group-rules
    if (method === "POST" && /\/security-group-rules$/.test(path)) {
      const b = (bodyOf(route).security_group_rule as Record<string, unknown>) ?? {};
      ctx.calls.addRulePost.push(b);
      if (ctx.fail.addRule400) return json(route, { NeutronError: { type: "SecurityGroupRuleInvalidProtocol", message: ctx.msg.addRule400 } }, 400);
      if (ctx.fail.addRuleDup) return json(route, { NeutronError: { type: "SecurityGroupRuleExists", message: ctx.msg.addRuleDup } }, 409);
      // Per-port fan-out failure: reject only the matching port; siblings succeed.
      const pmin = Number(b.port_range_min);
      if (Number.isFinite(pmin) && ctx.fail.failRulePorts.has(pmin)) {
        return json(
          route,
          { NeutronError: { type: "SecurityGroupRuleExists", message: `Port ${pmin} ${ctx.msg.addRulePartial}` } },
          409,
        );
      }
      const sgId = String(b.security_group_id ?? "");
      const created: MockSgRule = {
        id: rid(),
        direction: (b.direction as MockSgRule["direction"]) ?? "ingress",
        protocol: (b.protocol as string) ?? null,
        port_range_min: (b.port_range_min as number) ?? null,
        port_range_max: (b.port_range_max as number) ?? null,
        remote_ip_prefix: (b.remote_ip_prefix as string) ?? null,
        remote_group_id: (b.remote_group_id as string) ?? null,
        ethertype: (b.ethertype as MockSgRule["ethertype"]) ?? "IPv4",
        description: (b.description as string) ?? "",
        security_group_id: sgId,
      };
      ctx.groups = ctx.groups.map((g) => (g.id === sgId ? { ...g, security_group_rules: [...g.security_group_rules, created] } : g));
      return json(route, { security_group_rule: created }, 201);
    }

    // Delete rule — DELETE /security-group-rules/{id}
    if (method === "DELETE" && /\/security-group-rules\/([^/]+)$/.test(path)) {
      const id = idOf(/\/security-group-rules\/([^/]+)$/);
      ctx.calls.deleteRule.push(id);
      ctx.groups = ctx.groups.map((g) => ({ ...g, security_group_rules: g.security_group_rules.filter((r) => r.id !== id) }));
      return route.fulfill({ status: 204, body: "" });
    }

    // Create group — POST /security-groups
    if (method === "POST" && /\/security-groups$/.test(path)) {
      const b = (bodyOf(route).security_group as Record<string, unknown>) ?? {};
      ctx.calls.createPost.push(b);
      if (ctx.delayMs) await sleep(ctx.delayMs);
      const id = nextCreatedId();
      const created = groupFromPost(id, b);
      ctx.groups = [...ctx.groups, created];
      return json(route, { security_group: created }, 201);
    }

    // Edit group — PUT /security-groups/{id}
    if (method === "PUT" && /\/security-groups\/([^/]+)$/.test(path)) {
      const id = idOf(/\/security-groups\/([^/]+)$/);
      const patch = (bodyOf(route).security_group as Record<string, unknown>) ?? {};
      ctx.calls.editPut.push({ id, body: patch });
      ctx.groups = ctx.groups.map((g) => (g.id === id ? { ...g, name: typeof patch.name === "string" ? patch.name : g.name, description: typeof patch.description === "string" ? patch.description : g.description } : g));
      const updated = ctx.groups.find((g) => g.id === id)!;
      return json(route, { security_group: updated });
    }

    // Delete group — DELETE /security-groups/{id}
    if (method === "DELETE" && /\/security-groups\/([^/]+)$/.test(path)) {
      const id = idOf(/\/security-groups\/([^/]+)$/);
      ctx.calls.deleteGroup.push(id);
      if (ctx.fail.deleteInUse.has(id)) {
        return json(route, { NeutronError: { type: "SecurityGroupInUse", message: ctx.msg.deleteInUse } }, 409);
      }
      ctx.groups = ctx.groups.filter((g) => g.id !== id);
      return route.fulfill({ status: 204, body: "" });
    }

    // Detail — GET /security-groups/{id}
    if (method === "GET" && /\/security-groups\/([^/]+)$/.test(path)) {
      const id = idOf(/\/security-groups\/([^/]+)$/);
      ctx.calls.detail += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.detail500) {
        return json(route, { NeutronError: { message: "boom" } }, 500);
      }
      const g = ctx.groups.find((x) => x.id === id);
      if (!g || ctx.fail.detailNotFound) {
        return json(route, { NeutronError: { type: "SecurityGroupNotFound", message: "Security group not found." } }, 404);
      }
      return json(route, { security_group: g });
    }

    // List — GET /security-groups
    if (method === "GET" && /\/security-groups$/.test(path)) {
      ctx.calls.list += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.listAuth) return json(route, { NeutronError: { message: "unauthorized" } }, 401);
      if (ctx.fail.list) return json(route, { NeutronError: { message: "boom" } }, 500);
      return json(route, { security_groups: ctx.groups });
    }

    return json(route, {}, 404);
  });

  return ctx;
}

/** A single empty-list init (no groups) for the empty-state assertion. */
export function emptySecurityGroups(): MockSg[] {
  return [];
}
