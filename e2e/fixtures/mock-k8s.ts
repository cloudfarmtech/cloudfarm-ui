/**
 * Playwright route interception for the Kubernetes (Magnum) surfaces:
 * the read-only LIST (`/k8s` → `K8sListView.tsx`) and the full-page CREATE
 * (`/k8s/new` → `K8sCreateClient.tsx`). ONE fixture file (unlike the two-file
 * Load-Balancers fixtures) — both screens share the same lookups (cluster
 * templates, flavors, keypairs, networks/subnets, volume types) and the same
 * "redirect to /k8s + tracked toast" post-submit landing, so a single mutable
 * harness serves both spec files.
 *
 * Driver: magnum-capi-helm. Transport: direct to Magnum via
 * the OpenStack proxy + X-Auth-Token — catalog key "magnum", proxied base
 * `/api/openstack/<region>/magnum/v1` (see `src/lib/openstack/catalog.ts`).
 * Nothing routes through skyline `/extension/*` (there is none for clusters).
 *
 * Wire shapes mocked (verified against `src/lib/openstack/magnum.ts` /
 * `src/lib/openstack/nova.ts` / `src/lib/openstack/neutron.ts` /
 * `src/lib/openstack/cinder.ts` / `src/hooks/use-k8s.ts` /
 * `src/hooks/use-k8s-pickers.ts` / `src/hooks/use-create-k8s.ts`):
 *
 *   GET    /magnum/v1/clusters                  → { clusters }
 *   GET    /magnum/v1/clusters/{id}              → Cluster            (poll)
 *   GET    /magnum/v1/clustertemplates           → { clustertemplates }
 *   POST   /magnum/v1/clusters                   → { uuid }            (201/202)
 *   GET    /nova/v2.1/flavors/detail              → { flavors }
 *   GET    /nova/v2.1/os-keypairs                 → { keypairs: [{ keypair }] }
 *   GET    /neutron/v2.0/networks                 → { networks }
 *   GET    /neutron/v2.0/subnets                  → { subnets }
 *   GET    /neutron/v2.0/routers                  → { routers }   (external-gateway reachability)
 *   GET    /neutron/v2.0/ports                    → { ports }     (router-interface ports)
 *   GET    /cinder/v3/types                        → { volume_types }
 *
 * Magnum's synchronous-fault envelope is a Pecan/WSME `{ errors: [{ title, detail,
 * status, code, request_id, links }] }` array — NOT the Octavia-style top-level
 * `{ faultstring, faultcode }` shape. `src/lib/openstack/errors.ts`
 * `parseBody()` parses this envelope verbatim (preferring `detail`, falling
 * back to `title`); the `MAGNUM_FAULTS` fixtures below use the real shape.
 * The async CREATE_FAILED path carries no such ambiguity: `status_reason` is a plain string
 * field on the Cluster resource, read verbatim by `clusterCreateFault()`.
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";

/* ---------------------------------- types --------------------------------- */

export interface MockCluster {
  uuid: string;
  name: string;
  status: string;
  status_reason?: string | null;
  health_status?: string | null;
  cluster_template_id: string;
  coe_version?: string | null;
  master_count: number;
  node_count: number;
  keypair?: string | null;
  flavor_id?: string | null;
  master_flavor_id?: string | null;
  labels?: Record<string, string>;
  created_at?: string;
}

export interface MockClusterTemplate {
  uuid: string;
  name: string;
  hidden: boolean;
  flavor_id?: string | null;
  master_flavor_id?: string | null;
  keypair_id?: string | null;
  labels?: Record<string, string>;
}

export interface MockFlavor {
  id: string;
  name: string;
  vcpus: number;
  ram: number; // MB
  disk?: number;
}

export interface MockKeypair {
  name: string;
  public_key?: string;
  fingerprint?: string;
}

export interface MockNetwork {
  id: string;
  name: string;
  "router:external"?: boolean;
}

export interface MockSubnet {
  id: string;
  name: string;
  cidr: string;
  network_id: string;
}

/** A project router. `gatewayNetworkId: null` = attached to nothing external. */
export interface MockRouter {
  id: string;
  name: string;
  gatewayNetworkId: string | null;
}

/** A router-interface port — what makes a subnet routed by `routerId`. */
export interface MockRouterPort {
  id: string;
  routerId: string | null;
  subnetIds: string[];
  /** Defaults to "network:router_interface"; override to test other owners. */
  deviceOwner?: string;
}

export interface MockVolumeType {
  id: string;
  name: string;
  isDefault?: boolean;
}

export interface MagnumFault {
  status: number;
  body: Record<string, unknown>;
}

/* ------------------------------ id directory ------------------------------- */
// Stable ids spanning the full cluster lifecycle-status matrix — one row per
// status worth asserting on the list chip.

export const CLUSTER_IDS = {
  active: "c-001-active", // CREATE_COMPLETE / HEALTHY — the healthy baseline
  unhealthy: "c-002-unhealthy", // CREATE_COMPLETE but health_status != HEALTHY — warning note
  creating: "c-003-creating", // CREATE_IN_PROGRESS — progress spinner
  createFailed: "c-004-createfailed", // CREATE_FAILED — error, status_reason carried
  updating: "c-005-updating", // UPDATE_IN_PROGRESS — progress spinner, different verb
  updateFailed: "c-006-updatefailed", // UPDATE_FAILED — error
  deleting: "c-007-deleting", // DELETE_IN_PROGRESS — progress spinner
  rolledBack: "c-008-rolledback", // ROLLBACK_COMPLETE — warning, not success/error
  ha: "c-009-ha", // CREATE_COMPLETE, master_count 3 — HA control-plane row
} as const;

export const CLUSTER_NAME: Record<string, string> = {
  [CLUSTER_IDS.active]: "cluster-prod-web",
  [CLUSTER_IDS.unhealthy]: "cluster-prod-batch",
  [CLUSTER_IDS.creating]: "cluster-staging-new",
  [CLUSTER_IDS.createFailed]: "cluster-dev-broken",
  [CLUSTER_IDS.updating]: "cluster-prod-upgrading",
  [CLUSTER_IDS.updateFailed]: "cluster-qa-stuck",
  [CLUSTER_IDS.deleting]: "cluster-old-teardown",
  [CLUSTER_IDS.rolledBack]: "cluster-canary-rb",
  [CLUSTER_IDS.ha]: "cluster-prod-ha",
};

/* ------------------------------ list fixtures ----------------------------- */

export function defaultClusters(): MockCluster[] {
  return [
    {
      uuid: CLUSTER_IDS.active, name: CLUSTER_NAME[CLUSTER_IDS.active],
      status: "CREATE_COMPLETE", health_status: "HEALTHY",
      cluster_template_id: TEMPLATE_IDS.v1364, coe_version: "v1.34.4",
      master_count: 1, node_count: 3, created_at: "2026-05-12T09:20:00Z",
    },
    {
      uuid: CLUSTER_IDS.unhealthy, name: CLUSTER_NAME[CLUSTER_IDS.unhealthy],
      status: "CREATE_COMPLETE", health_status: "UNHEALTHY",
      cluster_template_id: TEMPLATE_IDS.v1358, coe_version: "v1.33.8",
      master_count: 1, node_count: 2, created_at: "2026-04-02T11:00:00Z",
    },
    {
      uuid: CLUSTER_IDS.creating, name: CLUSTER_NAME[CLUSTER_IDS.creating],
      status: "CREATE_IN_PROGRESS", health_status: null,
      cluster_template_id: TEMPLATE_IDS.v1362, coe_version: null,
      master_count: 1, node_count: 2, created_at: "2026-06-30T07:55:00Z",
    },
    {
      uuid: CLUSTER_IDS.createFailed, name: CLUSTER_NAME[CLUSTER_IDS.createFailed],
      status: "CREATE_FAILED", health_status: null,
      status_reason: "Resource CREATE failed: ResourceInError: resources.master.resources[0]: boom: no capacity",
      cluster_template_id: TEMPLATE_IDS.v1356, coe_version: null,
      master_count: 1, node_count: 1, created_at: "2026-06-14T13:00:00Z",
    },
    {
      uuid: CLUSTER_IDS.updating, name: CLUSTER_NAME[CLUSTER_IDS.updating],
      status: "UPDATE_IN_PROGRESS", health_status: "HEALTHY",
      cluster_template_id: TEMPLATE_IDS.v1364, coe_version: "v1.34.4",
      master_count: 3, node_count: 6, created_at: "2026-03-09T16:30:00Z",
    },
    {
      uuid: CLUSTER_IDS.updateFailed, name: CLUSTER_NAME[CLUSTER_IDS.updateFailed],
      status: "UPDATE_FAILED", health_status: "UNHEALTHY",
      status_reason: "Resource UPDATE failed: node pool resize timed out",
      cluster_template_id: TEMPLATE_IDS.v1358, coe_version: "v1.33.8",
      master_count: 1, node_count: 4, created_at: "2026-02-22T08:10:00Z",
    },
    {
      uuid: CLUSTER_IDS.deleting, name: CLUSTER_NAME[CLUSTER_IDS.deleting],
      status: "DELETE_IN_PROGRESS", health_status: null,
      cluster_template_id: TEMPLATE_IDS.v1356, coe_version: "v1.35.6",
      master_count: 1, node_count: 2, created_at: "2025-09-30T12:00:00Z",
    },
    {
      uuid: CLUSTER_IDS.rolledBack, name: CLUSTER_NAME[CLUSTER_IDS.rolledBack],
      status: "ROLLBACK_COMPLETE", health_status: "HEALTHY",
      cluster_template_id: TEMPLATE_IDS.v1362, coe_version: "v1.36.2",
      master_count: 1, node_count: 2, created_at: "2026-01-18T11:40:00Z",
    },
    {
      uuid: CLUSTER_IDS.ha, name: CLUSTER_NAME[CLUSTER_IDS.ha],
      status: "CREATE_COMPLETE", health_status: "HEALTHY",
      cluster_template_id: TEMPLATE_IDS.v1364, coe_version: "v1.34.4",
      master_count: 3, node_count: 8, created_at: "2025-11-12T09:20:00Z",
    },
  ];
}

/* --------------------------- cluster templates ----------------------------- */
// Four public templates, newest by kube version = v1.36.2, plus one hidden
// template that must never surface in the picker.

export const TEMPLATE_IDS = {
  v1358: "tmpl-k8s-1-33-8",
  v1364: "tmpl-k8s-1-34-4",
  v1356: "tmpl-k8s-1-35-6",
  v1362: "tmpl-k8s-1-36-2", // newest — auto-preselected
  hidden: "tmpl-k8s-hidden-legacy",
} as const;

export const FLAVOR_IDS = {
  control: "flavor-g4-16", // mem.4vcpu.16gb — control-plane default
  worker: "flavor-p2-4", // std.2vcpu.4gb — worker default
  extra: "flavor-p4-8", // std.4vcpu.8gb — an unrelated third option
  tooSmall: "flavor-g1-4", // mem.1vcpu.4gb — under Magnum's 2-vCPU Kubernetes
  // floor, so no flavor picker may ever offer it.
} as const;

// Cluster templates store their default flavor by NAME (not UUID) — the CAPI/Helm
// Magnum driver forwards the value verbatim to CAPO, which resolves flavors by
// name. The create form submits the flavor NAME for the same reason.
export const FLAVOR_NAMES = {
  control: "mem.4vcpu.16gb",
  worker: "std.2vcpu.4gb",
  extra: "std.4vcpu.8gb",
  tooSmall: "mem.1vcpu.4gb",
} as const;

export const KEYPAIR_NAME = "cf-ops-key";

export function defaultClusterTemplates(): MockClusterTemplate[] {
  const commonLabels = { boot_volume_size: "30", octavia_provider: "amphora" };
  return [
    {
      uuid: TEMPLATE_IDS.v1358, name: "Kubernetes v1.33.8", hidden: false,
      flavor_id: FLAVOR_NAMES.worker, master_flavor_id: FLAVOR_NAMES.control, keypair_id: KEYPAIR_NAME,
      labels: { ...commonLabels, kube_tag: "v1.33.8" },
    },
    {
      uuid: TEMPLATE_IDS.v1364, name: "Kubernetes v1.34.4", hidden: false,
      flavor_id: FLAVOR_NAMES.worker, master_flavor_id: FLAVOR_NAMES.control, keypair_id: KEYPAIR_NAME,
      labels: { ...commonLabels, kube_tag: "v1.34.4" },
    },
    {
      uuid: TEMPLATE_IDS.v1356, name: "Kubernetes v1.35.6", hidden: false,
      flavor_id: FLAVOR_NAMES.worker, master_flavor_id: FLAVOR_NAMES.control, keypair_id: KEYPAIR_NAME,
      labels: { ...commonLabels, kube_tag: "v1.35.6" },
    },
    {
      uuid: TEMPLATE_IDS.v1362, name: "Kubernetes v1.36.2", hidden: false,
      flavor_id: FLAVOR_NAMES.worker, master_flavor_id: FLAVOR_NAMES.control, keypair_id: KEYPAIR_NAME,
      labels: { ...commonLabels, kube_tag: "v1.36.2" },
    },
    // Hidden — must be filtered out of the picker entirely (never a selectable option).
    {
      uuid: TEMPLATE_IDS.hidden, name: "Kubernetes v1.30.0 (legacy)", hidden: true,
      flavor_id: FLAVOR_NAMES.worker, master_flavor_id: FLAVOR_NAMES.control, keypair_id: KEYPAIR_NAME,
      labels: { ...commonLabels, kube_tag: "v1.30.0" },
    },
  ];
}

export function defaultFlavors(): MockFlavor[] {
  return [
    { id: FLAVOR_IDS.control, name: "mem.4vcpu.16gb", vcpus: 4, ram: 16384 },
    { id: FLAVOR_IDS.worker, name: "std.2vcpu.4gb", vcpus: 2, ram: 4096 },
    { id: FLAVOR_IDS.extra, name: "std.4vcpu.8gb", vcpus: 4, ram: 8192 },
    { id: FLAVOR_IDS.tooSmall, name: "mem.1vcpu.4gb", vcpus: 1, ram: 4096 },
  ];
}

export function defaultKeypairs(): MockKeypair[] {
  return [
    { name: KEYPAIR_NAME, fingerprint: "aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99" },
    { name: "cf-dev-key", fingerprint: "11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff:00" },
  ];
}

export function defaultNetworks(): MockNetwork[] {
  return [
    { id: "net-tenant-01", name: "tenant-net" },
    { id: "net-tenant-02", name: "apps-net" },
    // External network — must be filtered out of BOTH the existing-network
    // Network select AND the Extra network select (a cluster's fixed/extra
    // network must be internal).
    { id: "net-ext-01", name: "public-ext", "router:external": true },
  ];
}

export function defaultSubnets(): MockSubnet[] {
  return [
    { id: "sub-tenant-01", name: "tenant-subnet", cidr: "10.20.0.0/24", network_id: "net-tenant-01" },
    { id: "sub-ext-01", name: "public-subnet", cidr: "203.0.113.0/24", network_id: "net-ext-01" },
    // "apps-net" (net-tenant-02) intentionally has NO subnet — exercises the
    // existing-network Network select's "only networks with >=1 subnet" filter.
  ];
}

/** A project router; `gatewayNetworkId` null means no external gateway. */
export function defaultRouters(): MockRouter[] {
  return [{ id: "rtr-01", name: "edge-router", gatewayNetworkId: "net-ext-01" }];
}

/** Router-interface ports. By default "tenant-net"'s subnet is wired to the
 *  gateway router, so the existing-network selects have something to offer. */
export function defaultRouterPorts(): MockRouterPort[] {
  return [
    { id: "port-rtr-01", routerId: "rtr-01", subnetIds: ["sub-tenant-01"] },
  ];
}

export function defaultVolumeTypes(): MockVolumeType[] {
  return [
    { id: "vt-ceph-rbd", name: "ceph-rbd" },
    { id: "vt-ceph-rbd-fast", name: "ceph-rbd-fast" },
  ];
}

/** Top-level Pecan/WSME `{ errors: [{ title, detail, status, code }] }`
 *  envelope (see `src/lib/openstack/errors.test.ts` for the parsed wire
 *  bodies). `parseBody()` prefers `detail`, falling back to `title`. */
export const MAGNUM_FAULTS = {
  serviceUnavailable: {
    status: 503,
    body: {
      errors: [
        {
          request_id: "",
          code: "server",
          status: 503,
          title: "The Kubernetes service is currently unavailable. Please try again later.",
          links: [],
        },
      ],
    },
  },
  flavorTooSmall: {
    status: 400,
    body: {
      errors: [
        {
          request_id: "",
          code: "client",
          status: 400,
          title: "master_flavor_id's memory is too small for the selected image",
          detail: "master_flavor_id's memory is too small for the selected image (minimum 4096 MB).",
          links: [],
        },
      ],
    },
  },
} satisfies Record<string, MagnumFault>;

/* --------------------------------- helpers -------------------------------- */

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}
let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

/** Seed the service catalog + session snapshot so
 *  `serviceBase("magnum")` resolves the Magnum proxy base and `useScope()`
 *  resolves the active project + region. Mirrors `seedLoadBalancersEnv`.
 *
 *  `includeMagnum: false` drives the catalog-missing precondition — Magnum
 *  absent from the service catalog, distinct from an outage
 *  (see `K8S_CATALOG_MISSING_MESSAGE` in `k8s-config.tsx`). */
export async function seedK8sEnv(
  page: Page,
  opts: { region?: string; includeMagnum?: boolean } = {},
) {
  const region = opts.region ?? REGION;
  const includeMagnum = opts.includeMagnum ?? true;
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
      if (incl) catalog.magnum = `${base}/magnum`;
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
    [region, includeMagnum] as const,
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
  // skyline `flavor_families` taxonomy — `useFlavorList` (shared with the
  // create screen's flavor pickers) reads this and degrades to `[]` on
  // failure, but an unstubbed 404 still logs a browser-level "Failed to load
  // resource" console error that a strict `errors.toHaveLength(0)` assertion
  // would catch. Empty taxonomy is fine here — k8s never renders the derived
  // flavor Category chip, only the raw flavor list.
  await page.route("**/api/v1/setting/flavor_families", (route) =>
    json(route, { key: "flavor_families", value: [] }),
  );
}

/* --------------------------------- harness -------------------------------- */

export interface K8sMockCtx {
  /** Mutable — the currently seeded cluster list (list screen + post-create redirect target). */
  clusters: MockCluster[];
  templates: MockClusterTemplate[];
  flavors: MockFlavor[];
  keypairs: MockKeypair[];
  networks: MockNetwork[];
  subnets: MockSubnet[];
  routers: MockRouter[];
  routerPorts: MockRouterPort[];
  volumeTypes: MockVolumeType[];
  delayMs: number;
  fail: {
    /** When set, EVERY clusters-list GET returns this fault. */
    list: MagnumFault | null;
    /** Plain 401 — session-expiry path, never a list error card. */
    listUnauthorized: boolean;
    /** When set, the create POST returns this fault instead of 202. */
    create: MagnumFault | null;
    /** When true, GET /clustertemplates returns a 500 — drives the version
     *  PickerSurface `state:"error"` + Retry branch. */
    templates: boolean;
  };
  calls: {
    list: number;
    templates: number;
    flavors: number;
    keypairs: number;
    networks: number;
    subnets: number;
    routers: number;
    ports: number;
    volumeTypes: number;
    /** Every POST body, captured verbatim. */
    create: Array<Record<string, unknown>>;
    /** id → number of poll GETs served for that id. */
    poll: Map<string, number>;
  };
  /** Per-id queue of `status` values served in order to the poll GET; the
   *  last entry repeats once exhausted. Defaults to `["CREATE_COMPLETE"]`
   *  (settles on the immediate first poll read — `pollUntilReady` fetches
   *  immediately before any sleep). Pass `defaultPollQueue: ["CREATE_IN_PROGRESS",
   *  "CREATE_COMPLETE"]` at install time to observe the pending→success toast
   *  transition — the SECOND read arrives ~3s later (`fastIntervalMs` default,
   *  not overridden by the k8s launcher), so assert the success toast with a
   *  `{ timeout: 15_000 }` window, never the default 5s. */
  pollQueues: Map<string, string[]>;
  /** status_reason attached to the create just made, whenever its poll queue
   *  reaches a `CREATE_FAILED` entry. One test creates one cluster, so a
   *  single mutable slot (set at install time) is enough — no per-id map. */
  createFailStatusReason: string | null;
  /** The id assigned to the NEXT created cluster (deterministic for assertions). */
  lastCreatedId: string | null;
}

export interface K8sMockInit {
  clusters?: MockCluster[];
  templates?: MockClusterTemplate[];
  flavors?: MockFlavor[];
  keypairs?: MockKeypair[];
  networks?: MockNetwork[];
  subnets?: MockSubnet[];
  routers?: MockRouter[];
  routerPorts?: MockRouterPort[];
  volumeTypes?: MockVolumeType[];
  region?: string;
  /** Drives the catalog-missing precondition (see `seedK8sEnv`). */
  includeMagnum?: boolean;
  delayMs?: number;
  fail?: {
    list?: MagnumFault | null;
    listUnauthorized?: boolean;
    create?: MagnumFault | null;
    templates?: boolean;
  };
  /** Poll-queue applied to every newly created id. Defaults to
   *  `["CREATE_COMPLETE"]` (fast-settling, for tests that only care about the
   *  POST body). See the `pollQueues` field doc for the 2-entry transition form. */
  defaultPollQueue?: string[];
  /** `status_reason` surfaced verbatim once the poll queue reaches `CREATE_FAILED`. */
  createFailStatusReason?: string | null;
}

export async function installK8sMock(page: Page, init: K8sMockInit = {}): Promise<K8sMockCtx> {
  const ctx: K8sMockCtx = {
    clusters: init.clusters ?? defaultClusters(),
    templates: init.templates ?? defaultClusterTemplates(),
    flavors: init.flavors ?? defaultFlavors(),
    keypairs: init.keypairs ?? defaultKeypairs(),
    networks: init.networks ?? defaultNetworks(),
    subnets: init.subnets ?? defaultSubnets(),
    routers: init.routers ?? defaultRouters(),
    routerPorts: init.routerPorts ?? defaultRouterPorts(),
    volumeTypes: init.volumeTypes ?? defaultVolumeTypes(),
    delayMs: init.delayMs ?? 0,
    fail: {
      list: init.fail?.list ?? null,
      listUnauthorized: init.fail?.listUnauthorized ?? false,
      create: init.fail?.create ?? null,
      templates: init.fail?.templates ?? false,
    },
    calls: { list: 0, templates: 0, flavors: 0, keypairs: 0, networks: 0, subnets: 0, routers: 0, ports: 0, volumeTypes: 0, create: [], poll: new Map() },
    pollQueues: new Map(),
    createFailStatusReason: init.createFailStatusReason ?? null,
    lastCreatedId: null,
  };

  const defaultPollQueue = init.defaultPollQueue ?? ["CREATE_COMPLETE"];

  await seedK8sEnv(page, { region: init.region, includeMagnum: init.includeMagnum });

  // Quiet catch-alls first (later, more-specific routes win in Playwright).
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 200));
  await installShellStubs(page);

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;

    // GET /clustertemplates
    if (method === "GET" && /\/magnum\/v1\/clustertemplates$/.test(path)) {
      ctx.calls.templates += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.templates) {
        return json(route, MAGNUM_FAULTS.serviceUnavailable.body, 500);
      }
      return json(route, { clustertemplates: ctx.templates });
    }

    // POST /clusters — the single create.
    if (method === "POST" && /\/magnum\/v1\/clusters$/.test(path)) {
      const body = req.postDataJSON() as Record<string, unknown>;
      ctx.calls.create.push(body);
      if (ctx.fail.create) return json(route, ctx.fail.create.body, ctx.fail.create.status);

      const id = nextId("cluster-new");
      ctx.lastCreatedId = id;
      if (!ctx.pollQueues.has(id)) ctx.pollQueues.set(id, [...defaultPollQueue]);

      const template = ctx.templates.find((t) => t.uuid === body.cluster_template_id);
      const row: MockCluster = {
        uuid: id,
        name: (body.name as string) ?? "",
        status: "CREATE_IN_PROGRESS",
        health_status: null,
        cluster_template_id: (body.cluster_template_id as string) ?? "",
        coe_version: template?.labels?.kube_tag ?? null,
        master_count: (body.master_count as number) ?? 1,
        node_count: (body.node_count as number) ?? 1,
        created_at: new Date().toISOString(),
      };
      ctx.clusters.push(row);

      return json(route, { uuid: id }, 202);
    }

    // GET /clusters/{id} — the readiness poll (single resource).
    const singleMatch = /\/magnum\/v1\/clusters\/([^/?]+)$/.exec(path);
    if (method === "GET" && singleMatch) {
      const id = singleMatch[1];
      const n = (ctx.calls.poll.get(id) ?? 0) + 1;
      ctx.calls.poll.set(id, n);

      const queue = ctx.pollQueues.get(id) ?? defaultPollQueue;
      const status = queue[Math.min(n - 1, queue.length - 1)];
      const row = ctx.clusters.find((r) => r.uuid === id);
      if (row) {
        row.status = status;
        if (status === "CREATE_FAILED") row.status_reason = ctx.createFailStatusReason;
      }
      return json(route, {
        uuid: id,
        name: row?.name ?? "",
        status,
        status_reason: status === "CREATE_FAILED" ? ctx.createFailStatusReason : null,
      });
    }

    // GET /clusters — the list read (both the list screen and the post-create redirect target).
    if (method === "GET" && /\/magnum\/v1\/clusters$/.test(path)) {
      ctx.calls.list += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.listUnauthorized) {
        return json(route, { unauthorized: { code: 401, message: "The request you have made requires authentication." } }, 401);
      }
      if (ctx.fail.list) {
        return json(route, ctx.fail.list.body, ctx.fail.list.status);
      }
      return json(route, { clusters: ctx.clusters });
    }

    // GET /flavors/detail (Nova)
    if (method === "GET" && /\/nova\/v2\.1\/flavors\/detail$/.test(path)) {
      ctx.calls.flavors += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      return json(route, { flavors: ctx.flavors });
    }

    // GET /os-keypairs (Nova)
    if (method === "GET" && /\/nova\/v2\.1\/os-keypairs$/.test(path)) {
      ctx.calls.keypairs += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      return json(route, { keypairs: ctx.keypairs.map((k) => ({ keypair: k })) });
    }

    // GET /v2.0/networks (Neutron)
    if (method === "GET" && /\/neutron\/v2\.0\/networks$/.test(path)) {
      ctx.calls.networks += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      return json(route, { networks: ctx.networks });
    }

    // GET /v2.0/subnets (Neutron)
    if (method === "GET" && /\/neutron\/v2\.0\/subnets$/.test(path)) {
      ctx.calls.subnets += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      return json(route, { subnets: ctx.subnets });
    }

    // GET /v2.0/routers (Neutron) — external-gateway reachability
    if (method === "GET" && /\/neutron\/v2\.0\/routers$/.test(path)) {
      ctx.calls.routers += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      return json(route, {
        routers: ctx.routers.map((r) => ({
          id: r.id,
          name: r.name,
          external_gateway_info: r.gatewayNetworkId ? { network_id: r.gatewayNetworkId } : null,
        })),
      });
    }

    // GET /v2.0/ports (Neutron) — router-interface ports name the routed subnets
    if (method === "GET" && /\/neutron\/v2\.0\/ports$/.test(path)) {
      ctx.calls.ports += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      return json(route, {
        ports: ctx.routerPorts.map((p) => ({
          id: p.id,
          device_id: p.routerId,
          device_owner: p.deviceOwner ?? "network:router_interface",
          fixed_ips: p.subnetIds.map((subnet_id) => ({ subnet_id, ip_address: "10.20.0.1" })),
        })),
      });
    }

    // GET /types (Cinder volume types)
    if (method === "GET" && /\/cinder\/v3\/types$/.test(path)) {
      ctx.calls.volumeTypes += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      return json(route, {
        volume_types: ctx.volumeTypes.map((t) => ({ id: t.id, name: t.name, is_default: t.isDefault ?? false })),
      });
    }

    // Everything else on the OpenStack proxy → a quiet empty 200.
    return json(route, {}, 200);
  });

  return ctx;
}
