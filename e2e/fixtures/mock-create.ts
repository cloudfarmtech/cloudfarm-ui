/**
 * Playwright route interception for the Instance CREATE screen (`/servers/new`).
 *
 * The create page's pickers call OpenStack service APIs directly via the
 * `/api/openstack/<region>/<svc>/` proxy rewrite. The boot-source pickers
 * (volume / snapshot) go through the skyline extension endpoints
 * (`/api/v1/extension/...`).
 *
 * Before any page load, `installCreateMock` seeds localStorage with the
 * service catalog so `serviceBase()` in catalog.ts can resolve service URLs
 * without a real skyline backend.
 *
 * Endpoints mocked:
 *   OpenStack (via /api/openstack/<region>/<svc>/<version>/):
 *     nova  – flavors/detail, os-keypairs, os-availability-zone, os-server-groups
 *             POST /servers (create), GET /servers/{id} (poll)
 *     glance – GET /images (list), GET /images/{id} (submit validation)
 *     neutron – networks, security-groups, ports, POST /floatingips
 *   Skyline extension (via /api/v1/):
 *     extension/volumes, extension/volume_snapshots
 *   Shell queries: extension/servers, query (Prometheus), contrib/regions
 *
 * The server poll state is driven by a `pollScenario` on the context:
 *   "active"      – first poll immediately returns ACTIVE (happy path)
 *   "error"       – first poll immediately returns ERROR with a fault message
 *   "fip-fail"    – first poll → ACTIVE, then POST /floatingips → 500 (FIP kept-fail)
 *
 * For batch (count > 1), POST /servers returns { reservation_id } and the poll
 * is never called (batch skips polling — list page handles per-member status).
 */
import type { Page, Route } from "@playwright/test";

/* ─────────────────────────────── constants ─────────────────────────────── */

export const MOCK_REGION = "eu1";
export const MOCK_SERVER_ID = "srv-e2e-001";
export const MOCK_RESERVATION_ID = "r-e2etestabc";
export const MOCK_FIP_ADDRESS = "203.0.113.100";
export const MOCK_FIP_PORT_ID = "port-server-eth0";

// Service catalog shape mirrors auth.ts → getCatalog().
// Values are the proxy base paths WITHOUT the API version.
// serviceBase() appends "/v2.1", "/v2", etc.
export const MOCK_CATALOG: Record<string, string> = {
  nova: `/api/openstack/${MOCK_REGION}/nova`,
  glance: `/api/openstack/${MOCK_REGION}/glance`,
  neutron: `/api/openstack/${MOCK_REGION}/neutron`,
  cinder: `/api/openstack/${MOCK_REGION}/cinder`,
};

/* ─────────────────────────────── wire shapes ─────────────────────────────── */

/** Subset of Cinder volume the boot-volume picker consumes. */
export interface MockVolume {
  id: string;
  name?: string | null;
  size?: number | null;
  status?: string | null;
  bootable?: string | boolean | null;
}

/** Subset of Cinder volume snapshot the snapshot picker reads. */
export interface MockSnapshot {
  id: string;
  name?: string | null;
  size?: number | null;
  status?: string | null;
}

export interface MockFlavor {
  id: string;
  name: string;
  vcpus: number;
  ram: number;   // MB
  disk: number;  // GB
  /**
   * Nova extra_specs. The flavor Combobox groups by skyline flavor-family
   * category, derived from each flavor's `:category` / `:architecture`
   * extra_specs (see flavor-groups.ts). Absent → flat fallback.
   */
  extra_specs?: Record<string, string>;
}

/** One architecture entry in the skyline `flavor_families` setting value. */
export interface MockFlavorFamily {
  architecture: string;
  categories: Array<{
    name: string;
    properties?: Array<{ key: string; value: string }>;
  }>;
}

/** Subset of a Neutron subnet the port attach-mode rows resolve against. */
export interface MockSubnet {
  id: string;
  name: string;
  cidr: string;
  network_id: string;
  ip_version: 4 | 6;
}

export interface MockVolumeType {
  id: string;
  name: string;
  is_public: boolean;
  description: string | null;
  extra_specs: Record<string, string>;
}

export interface MockImage {
  id: string;
  name: string;
  status: "active" | "queued" | "saving" | "deactivated" | "deleted" | "killed";
  disk_format: string;
  container_format: string;
  min_disk: number;
  min_ram: number;
  size: number | null;
  visibility: string;
  owner: string;
  protected: boolean;
  created_at: string;
  updated_at: string;
  os_distro?: string;
}

export interface MockNetwork {
  id: string;
  name: string;
  status: string;
  admin_state_up: boolean;
  shared: boolean;
  "router:external": boolean;
  subnets: string[];
}

export interface MockSecurityGroup {
  id: string;
  name: string;
  description: string;
  security_group_rules: unknown[];
}

export interface MockKeyPair {
  name: string;
  fingerprint: string;
  public_key: string;
  type: "ssh" | "x509";
}

export interface MockPort {
  id: string;
  name: string;
  status: string;
  network_id: string;
  mac_address: string;
  fixed_ips: Array<{ subnet_id: string; ip_address: string }>;
  device_id: string;
  device_owner: string;
  security_groups: string[];
  admin_state_up: boolean;
}

/* ────────────────────────────── default data ────────────────────────────── */

/** m1.large is first so the "footprint reflects default" test still matches
 *  "m1.large · 4 vCPU · 8 GB · 80 GB" in the Summary panel. */
export const READY_FLAVORS: MockFlavor[] = [
  { id: "m1.large", name: "m1.large", vcpus: 4, ram: 8192, disk: 80 },
  { id: "m1.small", name: "m1.small", vcpus: 1, ram: 2048, disk: 20 },
  { id: "m1.medium", name: "m1.medium", vcpus: 2, ram: 4096, disk: 40 },
  // disk=0 flavor: boot-from-volume shape — disk segment must be hidden everywhere.
  { id: "c1.bfv", name: "c1.bfv", vcpus: 8, ram: 16384, disk: 0 },
];

/** Cinder volume types. */
export const READY_VOLUME_TYPES: MockVolumeType[] = [
  { id: "00000000-1111-4222-8333-444444444441", name: "Max", is_public: true, description: null, extra_specs: {} },
  { id: "00000000-1111-4222-8333-444444444442", name: "Boost", is_public: true, description: null, extra_specs: {} },
  { id: "00000000-1111-4222-8333-444444444443", name: "General", is_public: true, description: null, extra_specs: {} },
];

export const READY_IMAGES: MockImage[] = [
  {
    id: "img-ubuntu-2204",
    name: "Ubuntu 22.04 LTS",
    status: "active",
    disk_format: "qcow2",
    container_format: "bare",
    min_disk: 0,
    min_ram: 0,
    size: 2_200_000_000,
    visibility: "public",
    owner: "admin",
    protected: false,
    created_at: "2024-01-01T00:00:00Z",
    updated_at: "2024-01-01T00:00:00Z",
    os_distro: "ubuntu",
  },
  {
    id: "img-debian-12",
    name: "Debian 12",
    status: "active",
    disk_format: "qcow2",
    container_format: "bare",
    min_disk: 0,
    min_ram: 0,
    size: 900_000_000,
    visibility: "public",
    owner: "admin",
    protected: false,
    created_at: "2024-02-01T00:00:00Z",
    updated_at: "2024-02-01T00:00:00Z",
    os_distro: "debian",
  },
  // ISO — must be filtered out by the image picker.
  {
    id: "img-winpe-iso",
    name: "WinPE Recovery ISO",
    status: "active",
    disk_format: "iso",
    container_format: "bare",
    min_disk: 0,
    min_ram: 0,
    size: 500_000_000,
    visibility: "private",
    owner: "admin",
    protected: false,
    created_at: "2024-03-01T00:00:00Z",
    updated_at: "2024-03-01T00:00:00Z",
  },
];

/** Project network + external (floating-IP) network. */
export const READY_NETWORKS: MockNetwork[] = [
  {
    id: "net-project-1",
    name: "private",
    status: "ACTIVE",
    admin_state_up: true,
    shared: false,
    "router:external": false,
    subnets: ["sub-1"],
  },
  {
    id: "net-external-1",
    name: "external",
    status: "ACTIVE",
    admin_state_up: true,
    shared: true,
    "router:external": true,
    subnets: ["sub-ext-1"],
  },
];

export const READY_SECURITY_GROUPS: MockSecurityGroup[] = [
  { id: "sg-default", name: "default", description: "Default security group", security_group_rules: [] },
  { id: "sg-web", name: "web-rules", description: "HTTP/HTTPS rules", security_group_rules: [] },
];

/** Nova wraps each keypair in { keypair: ... }. */
export const READY_KEY_PAIRS: Array<{ keypair: MockKeyPair }> = [
  {
    keypair: {
      name: "my-ssh-key",
      fingerprint: "ab:cd:ef:01:23:45:67:89:ab:cd:ef:01:23:45:67:89",
      public_key: "ssh-rsa AAAAB3NzaC1yc2EAAAA== user@host",
      type: "ssh",
    },
  },
  {
    keypair: {
      name: "work-laptop",
      fingerprint: "12:34:56:78:9a:bc:de:f0:12:34:56:78:9a:bc:de:f0",
      public_key: "ssh-rsa AAAAB3NzaC1yc2EBBB== work@host",
      type: "ssh",
    },
  },
];

export const READY_AZS = [
  { zoneName: "nova", zoneState: { available: true } },
];

export const READY_SERVER_GROUPS = [
  { id: "sg-aa-1", name: "web-anti-affinity", policy: "anti-affinity", members: [] },
];

/** Picker port (unbound, ready to be attached). */
export const READY_PORTS: MockPort[] = [
  {
    id: "port-picker-1",
    name: "my-port",
    status: "DOWN",
    network_id: "net-project-1",
    mac_address: "fa:16:3e:11:22:33",
    fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.0.0.42" }],
    device_id: "",
    device_owner: "",
    security_groups: ["sg-default"],
    admin_state_up: true,
  },
];

/** The port Nova attaches to the new instance — returned for FIP port lookup. */
export const SERVER_INSTANCE_PORT: MockPort = {
  id: MOCK_FIP_PORT_ID,
  name: "",
  status: "ACTIVE",
  network_id: "net-project-1",
  mac_address: "fa:16:3e:44:55:66",
  fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.0.0.50" }],
  device_id: MOCK_SERVER_ID,
  device_owner: "compute:nova",
  security_groups: ["sg-default"],
  admin_state_up: true,
};

/* ───────────────── flavor-family, network-split and port fixtures ───────────── */
/* The default READY_* sets above are the baseline. The CREATE_* sets below exercise flavor
 * families, the three-way network split, the port-row matrix and subnet resolution. */

/**
 * Flavor-family taxonomy + flavors that carry the matching
 * `:category` / `:architecture` extra_specs skyline-console groups on.
 * c1.bfv carries no category spec → lands in the trailing "Other" group.
 */
export const CREATE_FLAVOR_FAMILIES: MockFlavorFamily[] = [
  {
    architecture: "x86_architecture",
    categories: [
      { name: "general_purpose", properties: [] },
      { name: "compute_optimized", properties: [] },
      { name: "memory_optimized", properties: [] },
    ],
  },
];

export const CATEGORIZED_FLAVORS: MockFlavor[] = [
  {
    id: "m1.large",
    name: "m1.large",
    vcpus: 4,
    ram: 8192,
    disk: 80,
    extra_specs: { ":category": "general_purpose", ":architecture": "x86_architecture" },
  },
  {
    id: "c2.xlarge",
    name: "c2.xlarge",
    vcpus: 8,
    ram: 8192,
    disk: 40,
    extra_specs: { ":category": "compute_optimized", ":architecture": "x86_architecture" },
  },
  {
    id: "r2.xlarge",
    name: "r2.xlarge",
    vcpus: 4,
    ram: 32768,
    disk: 80,
    extra_specs: { ":category": "memory_optimized", ":architecture": "x86_architecture" },
  },
  // No category spec → falls into the trailing "Other" group.
  { id: "c1.bfv", name: "c1.bfv", vcpus: 8, ram: 16384, disk: 0 },
];

/**
 * Three independent network classes for the attach split:
 *  - private    : project network  (!shared && !external) → "Project networks"
 *  - shared-pool: shared net        (shared)              → "Public networks (shared)"
 *  - external   : pure-external     (external && !shared) → FIP step only, NOT in attach
 */
export const CREATE_NETWORKS: MockNetwork[] = [
  {
    id: "net-project-1",
    name: "private",
    status: "ACTIVE",
    admin_state_up: true,
    shared: false,
    "router:external": false,
    subnets: ["sub-1"],
  },
  {
    id: "net-shared-1",
    name: "shared-pool",
    status: "ACTIVE",
    admin_state_up: true,
    shared: true,
    "router:external": false,
    subnets: ["sub-shared"],
  },
  {
    id: "net-external-1",
    name: "public-ext",
    status: "ACTIVE",
    admin_state_up: true,
    shared: false,
    "router:external": true,
    subnets: ["sub-ext-1"],
  },
];

/** Subnets the port rows resolve `fixed_ips[].subnet_id` against. */
export const READY_SUBNETS: MockSubnet[] = [
  { id: "sub-1", name: "private-subnet", cidr: "10.0.0.0/24", network_id: "net-project-1", ip_version: 4 },
  { id: "sub-1b", name: "private-subnet-b", cidr: "10.0.1.0/24", network_id: "net-project-1", ip_version: 4 },
  { id: "sub-shared", name: "shared-subnet", cidr: "192.168.5.0/24", network_id: "net-shared-1", ip_version: 4 },
];

/**
 * Port matrix:
 *  - port-single : unbound, 1 fixed IP                → "private-subnet (10.0.0.0/24) · 10.0.0.42"
 *  - port-multi  : unbound, 2 fixed IPs              → "... · 10.0.0.7 +1 more"
 *  - port-noip   : unbound, 0 fixed IPs              → "no fixed IP"
 *  - port-bound  : BOUND (device_id set)            → filtered OUT of the picker
 */
export const CREATE_PORTS: MockPort[] = [
  {
    id: "port-single",
    name: "port-single",
    status: "DOWN",
    network_id: "net-project-1",
    mac_address: "fa:16:3e:11:22:33",
    fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.0.0.42" }],
    device_id: "",
    device_owner: "",
    security_groups: ["sg-default"],
    admin_state_up: true,
  },
  {
    id: "port-multi",
    name: "port-multi",
    status: "DOWN",
    network_id: "net-project-1",
    mac_address: "fa:16:3e:aa:bb:cc",
    fixed_ips: [
      { subnet_id: "sub-1", ip_address: "10.0.0.7" },
      { subnet_id: "sub-1b", ip_address: "10.0.1.9" },
    ],
    device_id: "",
    device_owner: "",
    security_groups: ["sg-default", "sg-web"],
    admin_state_up: true,
  },
  {
    id: "port-noip",
    name: "port-noip",
    status: "DOWN",
    network_id: "net-project-1",
    mac_address: "fa:16:3e:dd:ee:ff",
    fixed_ips: [],
    device_id: "",
    device_owner: "",
    security_groups: ["sg-default"],
    admin_state_up: true,
  },
  {
    id: "port-bound",
    name: "port-bound",
    status: "ACTIVE",
    network_id: "net-project-1",
    mac_address: "fa:16:3e:99:88:77",
    fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.0.0.99" }],
    device_id: "srv-existing-123",
    device_owner: "compute:nova",
    security_groups: ["sg-default"],
    admin_state_up: true,
  },
];

/* ──────────────────────── skyline / boot-source data ────────────────────── */

export const READY_VOLUMES: MockVolume[] = [
  { id: "vol-web-base", name: "vol-web-base", size: 80, status: "available", bootable: "true" },
  { id: "vol-golden", name: "vol-golden-img", size: 120, status: "available", bootable: "true" },
];

export const READY_SNAPSHOTS: MockSnapshot[] = [
  { id: "snap-web", name: "snap-web-prod-daily", size: 40, status: "available" },
  { id: "snap-golden", name: "snap-golden-2026-06", size: 60, status: "available" },
];

/** A bootable but in-use volume — must be filtered out by the boot picker. */
export const IN_USE_VOLUME: MockVolume[] = [
  { id: "vol-busy", name: "vol-busy", size: 80, status: "in-use", bootable: "true" },
];

/* ──────────────────────────── mock context ──────────────────────────────── */

export type PollScenario = "active" | "error" | "fip-fail";

export interface CreateMockCtx {
  /* boot-source pickers (skyline extension) */
  volumes: MockVolume[];
  snapshots: MockSnapshot[];
  /* OpenStack pickers */
  flavors: MockFlavor[];
  images: MockImage[];
  networks: MockNetwork[];
  securityGroups: MockSecurityGroup[];
  keyPairs: Array<{ keypair: MockKeyPair }>;
  azs: typeof READY_AZS;
  serverGroups: typeof READY_SERVER_GROUPS;
  ports: MockPort[];
  subnets: MockSubnet[];
  /** skyline flavor_families taxonomy. Empty → flat flavor fallback. */
  flavorFamilies: MockFlavorFamily[];
  volumeTypes: MockVolumeType[];
  /** Controls what GET /servers/{id} returns on the first poll. */
  pollScenario: PollScenario;
  /** Whether the batch response path is used (return_reservation_id). */
  batchMode: boolean;
  /**
   * Per-endpoint failure switches. Flip true then interact (Retry, resubmit)
   * to exercise error recovery.
   */
  fail: {
    volumes: boolean;
    snapshots: boolean;
    flavors: boolean;
    images: boolean;
    networks: boolean;
    securityGroups: boolean;
    keyPairs: boolean;
    azs: boolean;
    serverGroups: boolean;
    ports: boolean;
    subnets: boolean;
    volumeTypes: boolean;
    create: boolean; // POST /servers
    fip: boolean;    // POST /floatingips
  };
  delayMs: number;
  calls: {
    volumes: string[];
    snapshots: string[];
    flavors: string[];
    images: string[];
    create: string[];
    poll: string[];
    fip: string[];
  };
}

export interface CreateMockInit {
  /* boot-source overrides */
  volumes?: MockVolume[];
  snapshots?: MockSnapshot[];
  /* OpenStack overrides */
  flavors?: MockFlavor[];
  images?: MockImage[];
  networks?: MockNetwork[];
  securityGroups?: MockSecurityGroup[];
  keyPairs?: Array<{ keypair: MockKeyPair }>;
  azs?: typeof READY_AZS;
  serverGroups?: typeof READY_SERVER_GROUPS;
  ports?: MockPort[];
  subnets?: MockSubnet[];
  flavorFamilies?: MockFlavorFamily[];
  volumeTypes?: MockVolumeType[];
  pollScenario?: PollScenario;
  fail?: Partial<CreateMockCtx["fail"]>;
  delayMs?: number;
}

/* ────────────────────────────── helpers ─────────────────────────────────── */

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

function emptyPromVector() {
  return { status: "success", data: { resultType: "vector", result: [] } };
}

function serverActiveBody(): object {
  return {
    server: {
      id: MOCK_SERVER_ID,
      name: "web-prod-08",
      status: "ACTIVE",
      "OS-EXT-STS:task_state": null,
      "OS-EXT-STS:vm_state": "active",
      fault: null,
      addresses: {
        private: [{ addr: "10.0.0.50", version: 4, "OS-EXT-IPS:type": "fixed" }],
      },
    },
  };
}

function serverErrorBody(): object {
  return {
    server: {
      id: MOCK_SERVER_ID,
      name: "web-prod-08",
      status: "ERROR",
      "OS-EXT-STS:task_state": null,
      "OS-EXT-STS:vm_state": "error",
      fault: {
        code: 500,
        created: "2024-01-01T00:00:00Z",
        message: "No valid host was found. There are not enough hosts available.",
        details: "Traceback (most recent call last): ...nova stack trace...",
      },
    },
  };
}

/* ─────────────────── catalog + token localStorage seed ──────────────────── */

/**
 * Seed the OpenStack service catalog into localStorage before the page loads.
 * Must be called before `page.goto`. `installCreateMock` calls this
 * automatically so individual tests need not.
 */
export async function seedCatalog(page: Page): Promise<void> {
  await page.addInitScript(
    ([catKey, catVal]) => {
      window.localStorage.setItem(catKey, catVal);
    },
    ["cloudfarm.catalog", JSON.stringify(MOCK_CATALOG)] as const,
  );
}

/* ─────────────────────── route registration ─────────────────────────────── */

/**
 * Install all route interceptors for the Instance CREATE page and return a
 * mutable context so specs can flip failure switches and assert re-fetches.
 *
 * Call BEFORE `page.goto("/servers/new")`. The function also calls
 * `seedCatalog` so callers don't need to do so separately.
 */
export async function installCreateMock(
  page: Page,
  init: CreateMockInit = {},
): Promise<CreateMockCtx> {
  const ctx: CreateMockCtx = {
    volumes: init.volumes ?? READY_VOLUMES,
    snapshots: init.snapshots ?? READY_SNAPSHOTS,
    flavors: init.flavors ?? READY_FLAVORS,
    images: init.images ?? READY_IMAGES,
    networks: init.networks ?? READY_NETWORKS,
    securityGroups: init.securityGroups ?? READY_SECURITY_GROUPS,
    keyPairs: init.keyPairs ?? READY_KEY_PAIRS,
    azs: init.azs ?? READY_AZS,
    serverGroups: init.serverGroups ?? READY_SERVER_GROUPS,
    ports: init.ports ?? READY_PORTS,
    subnets: init.subnets ?? READY_SUBNETS,
    flavorFamilies: init.flavorFamilies ?? [],
    volumeTypes: init.volumeTypes ?? READY_VOLUME_TYPES,
    pollScenario: init.pollScenario ?? "active",
    batchMode: false,
    fail: {
      volumes: false,
      snapshots: false,
      flavors: false,
      images: false,
      networks: false,
      securityGroups: false,
      keyPairs: false,
      azs: false,
      serverGroups: false,
      ports: false,
      subnets: false,
      volumeTypes: false,
      create: false,
      fip: false,
      ...init.fail,
    },
    delayMs: init.delayMs ?? 0,
    calls: { volumes: [], snapshots: [], flavors: [], images: [], create: [], poll: [], fip: [] },
  };

  // ── seed localStorage before any page script runs ──────────────────────
  await seedCatalog(page);

  // ── catch-alls (registered FIRST = lowest priority) ────────────────────
  // Any unmocked OpenStack call returns 404 instead of hanging.
  await page.route("**/api/openstack/**", (route) =>
    route.fulfill({ status: 404, contentType: "application/json", body: "{}" }),
  );
  // Any unmocked skyline call.
  await page.route("**/api/v1/**", (route) =>
    route.fulfill({ status: 404, contentType: "application/json", body: "{}" }),
  );

  // ── skyline shell queries (always quiet) ──────────────────────────────
  await page.route("**/api/v1/contrib/regions", (route) =>
    fulfillJson(route, [MOCK_REGION]),
  );
  await page.route("**/api/v1/query**", (route) =>
    fulfillJson(route, emptyPromVector()),
  );
  await page.route("**/api/v1/extension/servers**", (route) =>
    fulfillJson(route, { servers: [] }),
  );

  // ── skyline setting: flavor_families ──────────────────────────────────────
  // SKYLINE /api/v1 read (NOT the OpenStack proxy). useFlavorFamilies wraps the
  // value in `{ key, value }`; empty value → flat flavor fallback.
  await page.route("**/api/v1/setting/flavor_families**", async (route) => {
    await sleep(ctx.delayMs);
    return fulfillJson(route, {
      key: "flavor_families",
      value: ctx.flavorFamilies,
    });
  });

  // ── skyline boot-source pickers ───────────────────────────────────────
  await page.route("**/api/v1/extension/volumes**", async (route) => {
    ctx.calls.volumes.push(route.request().url());
    await sleep(ctx.delayMs);
    if (ctx.fail.volumes) return fulfillJson(route, {}, 500);
    return fulfillJson(route, { count: ctx.volumes.length, volumes: ctx.volumes });
  });

  await page.route("**/api/v1/extension/volume_snapshots**", async (route) => {
    ctx.calls.snapshots.push(route.request().url());
    await sleep(ctx.delayMs);
    if (ctx.fail.snapshots) return fulfillJson(route, {}, 500);
    return fulfillJson(route, {
      count: ctx.snapshots.length,
      volume_snapshots: ctx.snapshots,
    });
  });

  // ── OpenStack — Nova pickers ──────────────────────────────────────────
  await page.route("**/nova/v2.1/flavors/detail**", async (route) => {
    ctx.calls.flavors.push(route.request().url());
    await sleep(ctx.delayMs);
    if (ctx.fail.flavors) return fulfillJson(route, {}, 500);
    return fulfillJson(route, { flavors: ctx.flavors });
  });

  await page.route("**/nova/v2.1/os-keypairs**", async (route) => {
    await sleep(ctx.delayMs);
    if (ctx.fail.keyPairs) return fulfillJson(route, {}, 500);
    return fulfillJson(route, { keypairs: ctx.keyPairs });
  });

  await page.route("**/nova/v2.1/os-availability-zone**", async (route) => {
    await sleep(ctx.delayMs);
    if (ctx.fail.azs) return fulfillJson(route, {}, 500);
    return fulfillJson(route, { availabilityZoneInfo: ctx.azs });
  });

  await page.route("**/nova/v2.1/os-server-groups**", async (route) => {
    await sleep(ctx.delayMs);
    if (ctx.fail.serverGroups) return fulfillJson(route, {}, 500);
    return fulfillJson(route, { server_groups: ctx.serverGroups });
  });

  // ── OpenStack — Cinder volume types ──────────────────────────────────
  await page.route("**/cinder/v3/types**", async (route) => {
    await sleep(ctx.delayMs);
    if (ctx.fail.volumeTypes) return fulfillJson(route, {}, 500);
    return fulfillJson(route, { volume_types: ctx.volumeTypes });
  });

  // ── OpenStack — Glance images ─────────────────────────────────────────
  // Registration order matters: in Playwright, the LAST-registered route has the
  // HIGHEST priority (checked first). To ensure the single-image GET handler
  // (submit-time validation: GET /images/<id>) wins over the broader list
  // pattern, the single-image route is registered AFTER (last = highest priority).
  //
  // Image list: GET /images?status=active (query params, no slash after "images").
  // Pattern **/glance/v2/images** matches both list and detail URLs.
  await page.route("**/glance/v2/images**", async (route) => {
    await sleep(ctx.delayMs);
    if (ctx.fail.images) return fulfillJson(route, {}, 500);
    return fulfillJson(route, { images: ctx.images });
  });

  // Single-image GET: GET /images/<id> (submit-time re-validation).
  // Pattern **/glance/v2/images/** requires a "/" after "images", so it only
  // matches .../images/<id> and NOT .../images?status=active (no slash there).
  // Registered AFTER list handler → higher priority → wins for detail URLs.
  await page.route("**/glance/v2/images/**", async (route) => {
    const url = new URL(route.request().url());
    const segments = url.pathname.split("/");
    const id = segments[segments.length - 1];
    // Return the image matching the requested ID (or the first one as a fallback).
    const img = ctx.images.find((i) => i.id === id) ?? ctx.images[0];
    if (!img) return fulfillJson(route, {}, 404);
    return fulfillJson(route, img);
  });

  // ── OpenStack — Neutron ───────────────────────────────────────────────
  await page.route("**/neutron/v2.0/networks**", async (route) => {
    await sleep(ctx.delayMs);
    if (ctx.fail.networks) return fulfillJson(route, {}, 500);
    return fulfillJson(route, { networks: ctx.networks });
  });

  await page.route("**/neutron/v2.0/security-groups**", async (route) => {
    await sleep(ctx.delayMs);
    if (ctx.fail.securityGroups) return fulfillJson(route, {}, 500);
    return fulfillJson(route, { security_groups: ctx.securityGroups });
  });

  // Neutron subnets — port rows resolve fixed_ips[].subnet_id → name + cidr.
  await page.route("**/neutron/v2.0/subnets**", async (route) => {
    await sleep(ctx.delayMs);
    if (ctx.fail.subnets) return fulfillJson(route, {}, 500);
    return fulfillJson(route, { subnets: ctx.subnets });
  });

  // Ports handler also serves the FIP port-lookup (device_id query param).
  await page.route("**/neutron/v2.0/ports**", async (route) => {
    await sleep(ctx.delayMs);
    if (ctx.fail.ports) return fulfillJson(route, {}, 500);
    const url = new URL(route.request().url());
    const deviceId = url.searchParams.get("device_id");
    if (deviceId) {
      // FIP step: return the instance's attached port.
      const serverPort = { ...SERVER_INSTANCE_PORT, device_id: deviceId };
      return fulfillJson(route, { ports: [serverPort] });
    }
    // Picker: return all unbound ports.
    return fulfillJson(route, { ports: ctx.ports });
  });

  // FIP creation (POST /floatingips).
  await page.route("**/neutron/v2.0/floatingips**", async (route) => {
    ctx.calls.fip.push(route.request().url());
    if (ctx.fail.fip) return fulfillJson(route, {}, 500);
    return fulfillJson(route, {
      floatingip: {
        id: "fip-e2e-001",
        floating_ip_address: MOCK_FIP_ADDRESS,
        floating_network_id: "net-external-1",
        port_id: MOCK_FIP_PORT_ID,
        fixed_ip_address: "10.0.0.50",
        status: "ACTIVE",
      },
    });
  });

  // ── OpenStack — Nova create + poll ─────────────────────────────────────
  // GET /servers/{id} — poll. Must be registered before the broader /servers
  // handler so it has higher priority (checked first).
  await page.route("**/nova/v2.1/servers/*", async (route) => {
    const url = new URL(route.request().url());
    const segments = url.pathname.split("/").filter(Boolean);
    const serverId = segments[segments.length - 1];
    ctx.calls.poll.push(serverId);

    switch (ctx.pollScenario) {
      case "error":
        return fulfillJson(route, serverErrorBody());
      case "fip-fail":
        // Return ACTIVE; the FIP step will fail when POST /floatingips fires.
        return fulfillJson(route, serverActiveBody());
      case "active":
      default:
        return fulfillJson(route, serverActiveBody());
    }
  });

  // POST /servers — create. Registered LAST → checked FIRST for this path.
  // Any other method (a GET /servers list read) is not a create.
  await page.route("**/nova/v2.1/servers", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    ctx.calls.create.push(route.request().url());
    if (ctx.fail.create) return fulfillJson(route, {}, 403);

    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>;
    } catch {
      // ignore parse error
    }

    const server = body.server as Record<string, unknown> | undefined;
    const wantsReservation = server?.["return_reservation_id"] === true;

    if (wantsReservation) {
      ctx.batchMode = true;
      return fulfillJson(route, { reservation_id: MOCK_RESERVATION_ID }, 202);
    }
    return fulfillJson(route, { server: { id: MOCK_SERVER_ID } }, 202);
  });

  return ctx;
}
