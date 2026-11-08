/**
 * Playwright route interception for the read-only Flavors (Nova) section —
 * the list (`/flavors`) + the View dialog + the single member action (Launch
 * deep-link into `/servers/new?flavor=<id>`).
 *
 * Same stateless envelope as `mock-server-groups.ts`. The Flavors screen reads
 * DIRECT from Nova through the OpenStack proxy
 * (`/api/openstack/<region>/nova/v2.1/flavors/detail` + X-Auth-Token +
 * `X-OpenStack-Nova-API-Version: 2.79`) — there is NO skyline `/extension/*`
 * surface for flavors. The derived Category column joins each flavor against the
 * skyline `flavor_families` taxonomy read (`GET /api/v1/setting/flavor_families`),
 * which degrades to `[]` (taxonomyAbsent) without ever blocking the list.
 *
 * READ-ONLY — there is NO create / edit / delete / detail-route endpoint here.
 * The only write-shaped affordance, "Launch instance with this flavor", merely
 * navigates to the instance-create flow with `?flavor=<id>`; the create flow's
 * own pickers (images / networks / keypairs / …) are stubbed empty so the page
 * mounts and the seeded flavor preselect is reachable.
 *
 * Nova wire shapes (MV 2.79 `GET /flavors/detail`), reproduced exactly:
 *
 *   GET /flavors/detail → 200 { flavors: [ {
 *       id, name, vcpus, ram (MiB), disk (GiB),
 *       "OS-FLV-EXT-DATA:ephemeral"? (GiB),
 *       swap? ("" when unset, MiB integer otherwise),
 *       "os-flavor-access:is_public"? (absent ⇒ public),
 *       "OS-FLV-DISABLED:disabled"? (absent ⇒ enabled),
 *       description? (null when unset),
 *       extra_specs? (PRESENT-and-{} ⇒ "No extra specs";
 *                     ABSENT ⇒ "Extra specs not available")
 *   } ] }
 *
 *   GET /api/v1/setting/flavor_families → 200 { key, value: FlavorFamily[] }
 *     where FlavorFamily = { architecture, categories: [{ name, properties? }] }.
 *     The category is DERIVED from each flavor's extra_specs against these
 *     property matchers (the same `matchesCategory` the create-flow grouping
 *     runs on) — a Nova flavor carries no inherent category field.
 *
 *   Error (list): the LIST GET returns a non-200 (503) → the list error card +
 *     the FIXED config copy ("The compute service is unavailable — retry in a
 *     moment.") + Retry. No fault body is surfaced verbatim for the
 *     list (unlike the create dialogs of the stateful siblings).
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";

/* ---------------------------------- types --------------------------------- */

/** Nova flavor LIST wire shape (MV 2.79 `GET /flavors/detail`). */
export interface MockFlavor {
  id: string;
  name: string;
  vcpus: number;
  ram: number; // MiB
  disk: number; // GiB
  "OS-FLV-EXT-DATA:ephemeral"?: number;
  swap?: string | number;
  "os-flavor-access:is_public"?: boolean;
  "OS-FLV-DISABLED:disabled"?: boolean;
  description?: string | null;
  /** Receive/transmit weighting; Nova returns 1.0 by default. */
  rxtx_factor?: number;
  /** ABSENT key ⇒ "Extra specs not available"; `{}` ⇒ "No extra specs". */
  extra_specs?: Record<string, string>;
}

/** One architecture entry of the skyline `flavor_families` taxonomy. */
export interface MockFlavorFamily {
  architecture: string;
  categories: Array<{ name: string; properties?: Array<{ key: string; value: string }> }>;
}

/* --------------------------- flavor id directory -------------------------- */
// Stable ids the Launch deep-link param (`?flavor=<id>`) is keyed by; the specs
// reference these by name through FL.
export const FL = {
  t1nano: "fl-001-t1nano", // vcpus1 · empty extra_specs ⇒ "No extra specs" · category null
  m1small: "fl-002-m1small", // general · description set
  m1medium: "fl-003-m1med", // general
  c1medium: "fl-004-c1med", // compute · description
  z1large: "fl-005-z1lg", // highclock · description
  m1large: "fl-006-m1lg", // general · vcpus4 tie group
  r1large: "fl-007-r1lg", // memory · vcpus4 / 32 GiB (tie-break: AFTER s1.private)
  s1private: "fl-008-s1priv", // memory · PRIVATE · vcpus4 / 16 GiB · ephemeral+swap
  x1custom: "fl-009-x1cust", // category null (no matching family)
  m1xlarge: "fl-010-m1xl", // extra_specs ABSENT ⇒ "Extra specs not available"
  p1large: "fl-011-p1lg", // gpu · DISABLED (Launch suppressed)
  r1xlarge: "fl-012-r1xl", // memory
  g1xlarge: "fl-013-g1xl", // gpu (VGPU wins over cpu_policy)
  c1xlarge: "fl-014-c1xl", // compute · multi-namespace extra_specs (spec-ordering test)
} as const;

/** Display names keyed by id (used by the specs to locate rows). */
export const FL_NAME: Record<string, string> = {
  [FL.t1nano]: "t1.nano",
  [FL.m1small]: "m1.small",
  [FL.m1medium]: "m1.medium",
  [FL.c1medium]: "c1.medium",
  [FL.z1large]: "z1.large",
  [FL.m1large]: "m1.large",
  [FL.r1large]: "r1.large",
  [FL.s1private]: "s1.private",
  [FL.x1custom]: "x1.custom",
  [FL.m1xlarge]: "m1.xlarge",
  [FL.p1large]: "p1.large",
  [FL.r1xlarge]: "r1.xlarge",
  [FL.g1xlarge]: "g1.xlarge",
  [FL.c1xlarge]: "c1.xlarge",
};

/* ------------------------------ list fixtures ----------------------------- */

/**
 * Fourteen flavors spanning the full presentation matrix the View + filter +
 * sort flows exercise. Order here is INTENTIONALLY shuffled away from the
 * default size-ascending order so the client's `defaultFlavorSort` is genuinely
 * proven (a raw, unsorted Nova response is what the UI must order).
 */
export function defaultFlavors(): MockFlavor[] {
  return [
    // --- vCPUs = 8 (deliberately first to defeat any accidental "already
    //     sorted" pass) ---
    {
      id: FL.m1xlarge, name: "m1.xlarge", vcpus: 8, ram: 16384, disk: 160,
      // extra_specs ABSENT ⇒ specsUnavailable ⇒ "Extra specs not available".
    },
    {
      id: FL.p1large, name: "p1.large", vcpus: 8, ram: 16384, disk: 120,
      "OS-FLV-DISABLED:disabled": true,
      description: "Legacy V100 profile — retired, kept for existing instances.",
      extra_specs: { "pci_passthrough:alias": "v100:1", "resources:VGPU": "1" },
    },
    {
      id: FL.g1xlarge, name: "g1.xlarge", vcpus: 8, ram: 32768, disk: 200,
      description: "Accelerated profile with a dedicated NVIDIA A100 partition.",
      extra_specs: {
        "hw:cpu_policy": "dedicated",
        "pci_passthrough:alias": "a100:1",
        "resources:VGPU": "1",
        "trait:CUSTOM_HW_GPU_NVIDIA_A100_80GB": "required",
      },
    },
    {
      id: FL.r1xlarge, name: "r1.xlarge", vcpus: 8, ram: 65536, disk: 160,
      extra_specs: {
        "hw:mem_page_size": "large",
        "hw:numa_mempolicy": "strict",
        "hw:numa_nodes": "1",
      },
    },
    // --- vCPUs = 16 ---
    {
      id: FL.c1xlarge, name: "c1.xlarge", vcpus: 16, ram: 16384, disk: 80,
      description: "Maximum pinned-core density, NUMA-isolated.",
      extra_specs: {
        "aggregate_instance_extra_specs:pinned": "true",
        "hw:cpu_policy": "dedicated",
        "hw:cpu_thread_policy": "isolate",
        "hw:numa_mempolicy": "strict",
        "hw:numa_nodes": "2",
      },
    },
    // --- vCPUs = 6 ---
    {
      id: FL.x1custom, name: "x1.custom", vcpus: 6, ram: 12288, disk: 64,
      // matches no configured family ⇒ category null.
      extra_specs: { "capabilities:cpu_info:vendor": "Intel" },
    },
    // --- vCPUs = 4 (the tie group the default-sort assertion inspects) ---
    {
      id: FL.r1large, name: "r1.large", vcpus: 4, ram: 32768, disk: 80,
      description: "Memory-dense profile for in-memory caches and databases.",
      extra_specs: {
        "aggregate_instance_extra_specs:class": "memory_optimized",
        "hw:mem_page_size": "large",
      },
    },
    {
      id: FL.s1private, name: "s1.private", vcpus: 4, ram: 16384, disk: 100,
      "OS-FLV-EXT-DATA:ephemeral": 50, swap: 2048,
      "os-flavor-access:is_public": false,
      description: "Reserved profile for the data-platform tenant.",
      extra_specs: { "hw:mem_page_size": "large", "hw:numa_nodes": "1" },
    },
    {
      id: FL.c1medium, name: "c1.medium", vcpus: 4, ram: 4096, disk: 40,
      description: "Pinned vCPUs for latency-sensitive, CPU-bound workloads.",
      extra_specs: {
        "aggregate_instance_extra_specs:pinned": "true",
        "hw:cpu_policy": "dedicated",
        "hw:cpu_thread_policy": "prefer",
      },
    },
    {
      id: FL.z1large, name: "z1.large", vcpus: 4, ram: 8192, disk: 60,
      description: "High base clock for single-thread-bound workloads.",
      extra_specs: {
        "aggregate_instance_extra_specs:cpu_class": "highfreq",
        "hw:cpu_max_freq": "3.8GHz",
      },
    },
    {
      id: FL.m1large, name: "m1.large", vcpus: 4, ram: 8192, disk: 80,
      extra_specs: { "hw_rng:allowed": "true" },
    },
    // --- vCPUs = 2 / 1 ---
    {
      id: FL.m1medium, name: "m1.medium", vcpus: 2, ram: 4096, disk: 40,
      extra_specs: { "hw:watchdog_action": "reset", "hw_rng:allowed": "true" },
    },
    {
      id: FL.m1small, name: "m1.small", vcpus: 1, ram: 2048, disk: 20,
      description: "Balanced entry-level profile for light services.",
      extra_specs: { "hw_rng:allowed": "true" },
    },
    {
      id: FL.t1nano, name: "t1.nano", vcpus: 1, ram: 512, disk: 8,
      extra_specs: {}, // PRESENT-and-empty ⇒ "No extra specs".
    },
  ];
}

/**
 * The skyline `flavor_families` taxonomy. Category membership is derived from
 * each flavor's `extra_specs` via these property matchers (first match wins, in
 * declared family/category order). `heterogeneous_computing` is checked BEFORE
 * `compute_optimized` so a GPU flavor that also pins its vCPUs (g1.xlarge) lands
 * in GPU, not Compute.
 */
export function defaultFamilies(): MockFlavorFamily[] {
  return [
    {
      architecture: "x86_64",
      categories: [
        { name: "heterogeneous_computing", properties: [{ key: "resources:VGPU", value: "1" }] },
        { name: "compute_optimized", properties: [{ key: "hw:cpu_policy", value: "dedicated" }] },
        { name: "memory_optimized", properties: [{ key: "hw:mem_page_size", value: "large" }] },
        { name: "high_clock_speed", properties: [{ key: "aggregate_instance_extra_specs:cpu_class", value: "highfreq" }] },
        { name: "general_purpose", properties: [{ key: "hw_rng:allowed", value: "true" }] },
      ],
    },
  ];
}

/* --------------------------------- helpers -------------------------------- */

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

/**
 * Seed the service catalog + session snapshot so
 * `serviceBase("nova")` resolves the Nova proxy base and `useScope()` resolves
 * the active project + region. Same seed as `seedServerGroupsEnv`.
 */
export async function seedFlavorsEnv(page: Page, region = REGION) {
  await page.addInitScript(
    ([r]) => {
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
        roles: ["member"],
      };
      window.sessionStorage.setItem("cloudfarm.session", JSON.stringify(session));
    },
    [region] as const,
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

export interface FlavorsMockCtx {
  flavors: MockFlavor[];
  families: MockFlavorFamily[];
  delayMs: number;
  fail: {
    /** When set, the LIST GET returns this HTTP status (error-state test). */
    listStatus: number | null;
    /** When true, the `flavor_families` setting GET returns 503 (taxonomy read
     *  fails → degrades to absent). */
    familiesFail: boolean;
  };
  calls: {
    list: number;
    families: number;
  };
}

export interface FlavorsMockInit {
  flavors?: MockFlavor[];
  /** Pass `[]` to drive the taxonomy-absent path (Category column/facet dropped). */
  families?: MockFlavorFamily[];
  delayMs?: number;
  fail?: {
    listStatus?: number | null;
    familiesFail?: boolean;
  };
}

export async function installFlavorsMock(
  page: Page,
  init: FlavorsMockInit = {},
): Promise<FlavorsMockCtx> {
  const ctx: FlavorsMockCtx = {
    flavors: init.flavors ?? defaultFlavors(),
    families: init.families ?? defaultFamilies(),
    delayMs: init.delayMs ?? 0,
    fail: {
      listStatus: init.fail?.listStatus ?? null,
      familiesFail: init.fail?.familiesFail ?? false,
    },
    calls: { list: 0, families: 0 },
  };

  await seedFlavorsEnv(page);

  // Quiet catch-alls first (later, more-specific routes win in Playwright).
  // Skyline `/api/v1/**` 404s by default (the families read CATCHES this and
  // degrades to []); the OpenStack proxy returns an EMPTY 200 by default so the
  // instance-create flow's pickers (images / networks / keypairs / …) mount and
  // resolve to honest empty rather than crashing the deep-link landing page.
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 200));
  await installShellStubs(page);

  // skyline flavor_families taxonomy (drives the derived Category).
  await page.route("**/api/v1/setting/flavor_families", async (route) => {
    ctx.calls.families += 1;
    if (ctx.delayMs) await sleep(ctx.delayMs);
    if (ctx.fail.familiesFail) {
      return json(route, { error: { message: "Service Unavailable" } }, 503);
    }
    return json(route, { key: "flavor_families", value: ctx.families });
  });

  // Nova flavors/detail (used by BOTH the list and the create-flow flavor picker).
  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const path = new URL(req.url()).pathname;

    if (method === "GET" && /\/nova\/.*\/flavors\/detail$/.test(path)) {
      ctx.calls.list += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.listStatus != null) {
        return json(route, { error: { code: ctx.fail.listStatus, message: "Service Unavailable" } }, ctx.fail.listStatus);
      }
      return json(route, { flavors: ctx.flavors });
    }

    // Everything else on the OpenStack proxy (create-flow pickers, etc.) → an
    // empty 200 so each picker degrades to its honest empty state. READ-ONLY:
    // there are no flavor mutations to model.
    return json(route, {}, 200);
  });

  return ctx;
}
