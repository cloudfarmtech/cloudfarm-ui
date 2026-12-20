/**
 * Playwright route interception for the Managed Database (Trove) DETAIL
 * screen (`/databases/[id]`). The reads back the display-by-ID journey; the
 * writes (access, Create Replica) are recorded for the specs to assert.
 *
 * The default instance is a ready, ACTIVE primary named "db-primary-eu": MariaDB
 * 11.4 (11.4.10), db.medium (2 vCPU · 8 GB), volume 42/100 GB, two replicas
 * (db-replica-eu-1 ACTIVE, db-replica-eu-2 BUILD), schemas [app_prod,
 * app_reporting, sessions], users [app_rw/%/[app_prod, app_reporting],
 * reporting_ro/10.20.%/[app_reporting], migrator/10.20.4.%/[app_prod]], backups
 * [nightly-2026-08-04, nightly-2026-08-03, pre-upgrade-11-4] all COMPLETED,
 * configuration group mariadb-prod-tuning, private access with CIDRs
 * [10.20.0.0/16, 10.30.4.0/24], and locality "Anti-affinity".
 *
 * Two fixture properties worth knowing:
 *  - The detail view has no Hostname field. A hostname is set once at create and
 *    only when `trove_dns_support` is on, which is off by default
 *    (upstream: trove/common/cfg.py), and Trove emits `hostname` and `addresses`
 *    as alternatives, never together (upstream: trove/instance/views.py).
 *  - Trove returns `locality` lowercase ("anti-affinity") and the app renders it
 *    verbatim with no casing transform. The fixture capitalises it, which is a
 *    fixture-only value, not a claim about the real API.
 *
 * Endpoints (see `src/lib/openstack/trove.ts`):
 *   GET /trove/v1.0/{project}/instances/{id}            → primary read
 *   GET /trove/v1.0/{project}/flavors/{flavorId}         → flavor resolve
 *   GET /trove/v1.0/{project}/instances/{id}/databases   → schemas section
 *   GET /trove/v1.0/{project}/instances/{id}/users       → users section
 *   PUT /trove/v1.0/{project}/instances/{id}/users/{name@host}                 → edit user (recorded)
 *   GET|PUT /trove/v1.0/{project}/instances/{id}/users/{name@host}/databases    → access read / grant (recorded)
 *   DELETE /trove/v1.0/{project}/instances/{id}/users/{name@host}/databases/{db} → revoke (recorded)
 *   GET /trove/v1.0/{project}/instances/{id}/backups     → backups section
 *   GET /trove/v1.0/{project}/backups                    → project-wide list the
 *                                                          backup delete rules read
 *   GET /trove/v1.0/{project}/instances/{replicaId}      → replica fan-out (≤3)
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";
export const SESSION_PROJECT_ID = "proj-a-0001";
export const PRIMARY_ID = "7c2e19a4-6b03-4d18-91af-0e5c7b3d2a61";
export const REPLICA_1_ID = "b1f2a3c4-1111-4b1b-9c1a-111111111111";
export const REPLICA_2_ID = "b1f2a3c4-2222-4b1b-9c1a-222222222222";
/** The network the source instance's user port sits on — the Create Replica
 *  dialog's default. `UNROUTED_NETWORK_ID` exists so the picker's disabled
 *  branch ("No router attached") is exercised too. */
export const SOURCE_NETWORK_ID = "00000000-1111-4222-8333-444444444451";
export const UNROUTED_NETWORK_ID = "00000000-1111-4222-8333-444444444452";

/* ---------------------------------- types --------------------------------- */

export interface MockInstance {
  id: string;
  name: string;
  status: string;
  operating_status?: string;
  fault?: { message: string; details?: string };
  datastore: { type: string; version: string; version_number?: string };
  flavor: { id: string };
  volume?: { size: number; used?: number };
  /** `network` is the Neutron NETWORK ID, present only on `private` entries —
   *  the Create Replica dialog defaults its picker from it. */
  addresses?: { address: string; type: string; network?: string }[];
  hostname?: string;
  access?: { is_public?: boolean; allowed_cidrs?: string[] };
  replica_of?: { id: string };
  replicas?: { id: string }[];
  configuration?: { id: string; name: string };
  locality?: string;
  created: string;
  updated?: string;
  service_status_updated?: string;
}

/** One user write the page sent: the raw (still percent-encoded) path and the
 *  parsed JSON body, `null` for a request with none. */
export interface UserWrite { method: string; path: string; body: unknown }

/** The MariaDB versions `GET /datastores` serves: 11.9 is inactive, so it is
 *  never an upgrade target. */
export const UPGRADE_VERSION_IDS = {
  v106: "5f0d7c1e-3b2a-4e6d-8a10-1c2b3d4e5f01",
  v114: "5f0d7c1e-3b2a-4e6d-8a10-1c2b3d4e5f02",
  v118: "5f0d7c1e-3b2a-4e6d-8a10-1c2b3d4e5f03",
  v119: "5f0d7c1e-3b2a-4e6d-8a10-1c2b3d4e5f04",
} as const;

export interface MockDatabase { name: string }
export interface MockUser { name: string; host: string; databases: { name: string }[] }
export interface MockBackup {
  id: string; name: string; status: string; size?: number; created: string; instance_id: string;
  /** Set on an incremental backup: the backup it is built on. */
  parent_id?: string;
}
export interface MockFlavor { str_id: string; id: null; name: string; ram: number; vcpus: number }

/* ------------------------------- fixture data ------------------------------ */

/** The default "ready" instance. */
export function readyInstance(overrides: Partial<MockInstance> = {}): MockInstance {
  return {
    id: PRIMARY_ID,
    name: "db-primary-eu",
    status: "ACTIVE",
    operating_status: "HEALTHY",
    datastore: { type: "MariaDB", version: "11.4", version_number: "11.4.10" },
    flavor: { id: "flavor-db-medium" },
    volume: { size: 100, used: 42 },
    // Private fixed IP FIRST, then the port's floating IP — the order Trove
    // itself builds (`trove/instance/models.py:165-178`), which is why the
    // connection address may never be read off index 0.
    addresses: [
      { address: "10.20.4.31", type: "private", network: SOURCE_NETWORK_ID },
      { address: "203.0.113.40", type: "public" },
    ],
    access: { is_public: false, allowed_cidrs: ["10.20.0.0/16", "10.30.4.0/24"] },
    replicas: [{ id: REPLICA_1_ID }, { id: REPLICA_2_ID }],
    configuration: { id: "cfg-mariadb-prod-tuning", name: "mariadb-prod-tuning" },
    locality: "Anti-affinity",
    created: "2026-06-14T09:12:00Z",
    updated: "2026-07-28T16:41:00Z",
    service_status_updated: "2026-08-04T07:55:00Z",
    ...overrides,
  };
}

export const REPLICA_1: MockInstance = readyInstance({
  id: REPLICA_1_ID, name: "db-replica-eu-1", status: "ACTIVE", replicas: undefined,
});
export const REPLICA_2: MockInstance = readyInstance({
  id: REPLICA_2_ID, name: "db-replica-eu-2", status: "BUILD", operating_status: "", replicas: undefined,
});

export const READY_FLAVOR: MockFlavor = { str_id: "flavor-db-medium", id: null, name: "db.medium", ram: 8192, vcpus: 2 };
/** The SAME flavor as Nova serves it — `str_id` above is this `id`. Carries the
 *  fields the Trove view never sees, which is the point of opening the dialog. */
export const NOVA_FLAVOR = {
  id: "flavor-db-medium",
  name: "db.medium",
  vcpus: 2,
  ram: 8192,
  disk: 40,
  "OS-FLV-EXT-DATA:ephemeral": 0,
  swap: 0,
  "os-flavor-access:is_public": true,
  extra_specs: { "hw:cpu_policy": "dedicated" },
};

export function readyDatabases(): MockDatabase[] {
  return [{ name: "app_prod" }, { name: "app_reporting" }, { name: "sessions" }];
}

export function readyUsers(): MockUser[] {
  return [
    { name: "app_rw", host: "%", databases: [{ name: "app_prod" }, { name: "app_reporting" }] },
    { name: "reporting_ro", host: "10.20.%", databases: [{ name: "app_reporting" }] },
    { name: "migrator", host: "10.20.4.%", databases: [{ name: "app_prod" }] },
  ];
}

/**
 * The app renders instants in the machine's local zone, and Playwright pins no
 * `timezoneId`, so the rendered wall-clock text of these timestamps depends on
 * the runner's zone.
 */
export function readyBackups(instanceId: string): MockBackup[] {
  return [
    { id: "bk-1", name: "nightly-2026-08-04", status: "COMPLETED", size: 3.1, created: "2026-08-04T00:00:00Z", instance_id: instanceId },
    { id: "bk-2", name: "nightly-2026-08-03", status: "COMPLETED", size: 3.0, created: "2026-08-03T00:00:00Z", instance_id: instanceId },
    { id: "bk-3", name: "pre-upgrade-11-4", status: "COMPLETED", size: 2.8, created: "2026-07-28T14:38:00Z", instance_id: instanceId },
  ];
}

/* -------------------------------- transport -------------------------------- */

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}
function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface DatabaseDetailMockInit {
  instance?: MockInstance;
  flavor?: MockFlavor | null;
  /** Fail the per-network read, so the Network field degrades to the raw id —
   *  which is still a legal link target. */
  networkNameMissing?: boolean;
  /** Serve an empty Nova catalogue, so the instance's flavor does not resolve
   *  and the Overview Flavor slot stays plain text — a flavor is deletable
   *  while instances built from it keep running. */
  novaFlavorMissing?: boolean;
  databases?: MockDatabase[];
  users?: MockUser[];
  backups?: MockBackup[];
  /** Answer this many leading reads of the project-wide backups list with a 500
   *  before serving it normally. The app retries a failed read once on its own, so
   *  `2` leaves the incremental-backups check failed until the user presses Retry. */
  projectBackupsFailures?: number;
  /** Extra instances resolvable via the replica fan-out GET, keyed by id. */
  replicaInstances?: MockInstance[];
  region?: string;
  sessionProjectId?: string;
  /** Delay (ms) before the primary instance read resolves — drives the
   *  loading state. */
  delayMs?: number;
  /** Primary read returns 404 — drives the "not-found" state. */
  notFound?: boolean;
  /** Primary read returns this fault instead of the instance — drives the
   *  "load-error" state. */
  fail?: { status: number; body: unknown };
}

async function seedDetailEnv(page: Page, opts: DatabaseDetailMockInit) {
  const region = opts.region ?? REGION;
  const projectId = opts.sessionProjectId ?? SESSION_PROJECT_ID;
  await page.addInitScript(
    ([r, pid]) => {
      const base = `/api/openstack/${r}`;
      window.localStorage.setItem("cloudfarm.region", r as string);
      const catalog: Record<string, string> = {
        nova: `${base}/nova`,
        glance: `${base}/glance`,
        neutron: `${base}/neutron`,
        cinder: `${base}/cinder`,
        keystone: `${base}/keystone`,
        trove: `${base}/trove`,
      };
      window.localStorage.setItem("cloudfarm.catalog", JSON.stringify(catalog));
      const session = {
        region: r,
        exp: Math.floor(Date.now() / 1000) + 60 * 60,
        user: { id: "u-1001", name: "john", domain: { id: "default", name: "Default" } },
        project: { id: pid, name: "Platform Team", domain: { id: "default", name: "Default" } },
        projects: [{ id: pid, name: "Platform Team", enabled: true, domain_id: "default", description: "Primary" }],
        defaultProjectId: pid,
        roles: ["member"],
      };
      window.sessionStorage.setItem("cloudfarm.session", JSON.stringify(session));
    },
    [region, projectId] as const,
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

export async function installDatabaseDetailMock(
  page: Page,
  init: DatabaseDetailMockInit = {},
): Promise<{
  instance: MockInstance;
  createdInstances: Record<string, unknown>[];
  accessWrites: Record<string, unknown>[];
  userWrites: UserWrite[];
  upgradeWrites: Record<string, unknown>[];
}> {
  const instance = init.instance ?? readyInstance();
  /** Every `POST /instances` body the page sent, in order — the Create Replica
   *  journey asserts against this rather than against a toast string. */
  const createdInstances: Record<string, unknown>[] = [];
  /** Every `PUT /instances/{id}` body carrying `access`, in order. The access
   *  journey asserts against this rather than a toast: what matters is that a
   *  request was sent at all, and that it carried the instance's CURRENT ranges
   *  unchanged — a different list clears every ingress rule on the group. */
  // Recorded for specs that assert the access write, which the screen sends only
  // when `PUBLIC_ACCESS_SUPPORTED` (DatabasesDetailClient.tsx) is on.
  const accessWrites: Record<string, unknown>[] = [];
  /** Every write under `/users/{name@host}` — edit, grant, revoke — in order.
   *  The path is the raw pathname, so the percent-encoded `name@host` segment
   *  is asserted exactly as it went on the wire. */
  const userWrites: UserWrite[] = [];
  /** Every `PUT /instances/{id}` body carrying `datastore_version`, in order. */
  const upgradeWrites: Record<string, unknown>[] = [];
  const flavor = init.flavor === undefined ? READY_FLAVOR : init.flavor;
  const databases = init.databases ?? readyDatabases();
  const users = init.users ?? readyUsers();
  const backups = init.backups ?? readyBackups(instance.id);
  const replicaInstances = init.replicaInstances ?? [REPLICA_1, REPLICA_2];
  let projectBackupsFailuresLeft = init.projectBackupsFailures ?? 0;
  const instancesById = new Map<string, MockInstance>([[instance.id, instance], ...replicaInstances.map((r) => [r.id, r] as const)]);

  await seedDetailEnv(page, init);

  // Quiet catch-alls first (later, more-specific routes win in Playwright).
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 200));
  // The flavor-category taxonomy the shared dialog reads. Served empty rather
  // than 404'd: `useFlavorFamilies` degrades to `[]` either way, but a 404 puts
  // a console error on a page the happy path asserts is clean.
  await page.route("**/api/v1/setting/flavor_families", (route) => json(route, { key: "flavor_families", value: [] }));
  await installShellStubs(page);

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const path = new URL(req.url()).pathname;

    /* ---- the instance's own network, by id: the Overview Network link. The
       instance read carries only `addresses[].network`, so the NAME is this
       read. Matched before the list route below, whose pattern ends at
       `/networks`. ---- */
    if (method === "GET" && /\/neutron\/v2\.0\/networks\/[^/]+$/.test(path)) {
      const id = path.split("/").pop()!;
      if (init.networkNameMissing) return json(route, { NeutronError: {} }, 404);
      const name = id === SOURCE_NETWORK_ID ? "internal" : id === UNROUTED_NETWORK_ID ? "isolated" : "unknown";
      return json(route, { network: { id, name, subnets: [], status: "ACTIVE" } });
    }

    /* ---- Create Replica pickers: Neutron networks + router-interface ports ---- */
    if (method === "GET" && /\/neutron\/v2\.0\/networks$/.test(path)) {
      return json(route, {
        networks: [
          { id: SOURCE_NETWORK_ID, name: "internal", shared: false, project_id: SESSION_PROJECT_ID, "router:external": false, subnets: [], status: "ACTIVE", admin_state_up: true },
          { id: UNROUTED_NETWORK_ID, name: "isolated", shared: false, project_id: SESSION_PROJECT_ID, "router:external": false, subnets: [], status: "ACTIVE", admin_state_up: true },
        ],
      });
    }
    if (method === "GET" && /\/neutron\/v2\.0\/ports$/.test(path)) {
      const owner = new URL(req.url()).searchParams.get("device_owner");
      // Only `internal` has a router interface — `isolated` must render
      // disabled with its reason, never silently missing.
      return json(route, {
        ports: owner === "network:router_interface"
          ? [{ id: "port-router-1", network_id: SOURCE_NETWORK_ID, device_owner: owner, fixed_ips: [] }]
          : [],
      });
    }

    /* ---- Nova's own flavor catalogue. A Trove flavor IS a Nova flavor
       (`trove/flavor/models.py` fetches it through the Nova client and
       serializes the Nova id as `str_id`), so the Overview Flavor link resolves
       the instance's flavor here and opens the shared dialog.
       ABOVE the Trove-only guard below, which answers every non-Trove path with
       an empty 200 — and BELOW which the Trove `/flavors/{id}` pattern would
       also have swallowed `/flavors/detail`. ---- */
    if (method === "GET" && /\/nova\/v2\.1\/flavors\/detail$/.test(path)) {
      if (init.novaFlavorMissing) return json(route, { flavors: [] });
      return json(route, { flavors: [NOVA_FLAVOR] });
    }

    if (!/\/trove\/v1\.0\//.test(path)) return json(route, {}, 200);

    /* ---- one user: edit, access read, grant, revoke. `{seg}` is the
       percent-encoded `name@host`; the access read is served from the same
       fixture the Users table is, so the two agree. ---- */
    const userMatch = new RegExp(`/instances/${instance.id}/users/([^/]+)(/databases(?:/([^/]+))?)?$`).exec(path);
    if (userMatch) {
      const [, seg, databasesPath] = userMatch;
      if (method === "GET" && databasesPath === "/databases") {
        const [name, host] = decodeURIComponent(seg).split("@");
        const found = users.find((u) => u.name === name && u.host === host);
        if (!found) return json(route, { itemNotFound: { message: `User ${name} cannot be found on the instance.`, code: 404 } }, 404);
        return json(route, { databases: found.databases });
      }
      if (method === "PUT" || method === "DELETE") {
        const raw = req.postData();
        userWrites.push({ method, path, body: raw ? JSON.parse(raw) : null });
        return json(route, {}, 202);
      }
    }

    /* ---- access / name / configuration writes ---- */
    if (method === "PUT" && new RegExp(`/instances/${instance.id}$`).test(path)) {
      const body = JSON.parse(req.postData() ?? "{}") as { instance?: Record<string, unknown> };
      const patch = body.instance ?? {};
      if (patch.access) accessWrites.push(patch.access as Record<string, unknown>);
      if (patch.datastore_version !== undefined) upgradeWrites.push(patch);
      return json(route, {}, 202);
    }

    /* ---- Create Replica: POST /instances with replica_of ---- */
    if (method === "POST" && /\/instances$/.test(path)) {
      const body = JSON.parse(req.postData() ?? "{}") as { instance?: Record<string, unknown> };
      createdInstances.push(body.instance ?? {});
      return json(route, {
        instance: { ...instance, id: "new-replica-0001", name: String(body.instance?.name ?? ""), status: "BUILD", operating_status: "", replicas: undefined, replica_of: { id: instance.id } },
      });
    }

    /* ---- the Upgrade dialog's version list ---- */
    if (method === "GET" && /\/datastores$/.test(path)) {
      return json(route, {
        datastores: [{
          id: "ds-mariadb",
          name: "MariaDB",
          versions: [
            { id: UPGRADE_VERSION_IDS.v118, name: "11.8", version: "11.8.2", active: true },
            { id: UPGRADE_VERSION_IDS.v106, name: "10.6", version: "10.6.21", active: true },
            { id: UPGRADE_VERSION_IDS.v119, name: "11.9", version: "11.9.0", active: false },
            { id: UPGRADE_VERSION_IDS.v114, name: "11.4", version: "11.4.10", active: true },
          ],
        }],
      });
    }

    /* ---- Create Replica: configuration-group picker ---- */
    if (method === "GET" && /\/configurations$/.test(path)) {
      return json(route, {
        configurations: [
          { id: "cfg-mariadb-prod-tuning", name: "mariadb-prod-tuning", description: "9 parameters" },
          { id: "cfg-mariadb-analytics", name: "mariadb-analytics" },
        ],
      });
    }

    /* ---- primary + replica fan-out read: /instances/{id} ---- */
    const instanceMatch = /\/instances\/([^/]+)$/.exec(path);
    if (method === "GET" && instanceMatch) {
      const id = decodeURIComponent(instanceMatch[1]);
      if (id === instance.id) {
        if (init.delayMs) await sleep(init.delayMs);
        if (init.notFound) return json(route, { itemNotFound: { message: `Instance ${id} could not be found.`, code: 404 } }, 404);
        if (init.fail) return json(route, init.fail.body, init.fail.status);
        return json(route, { instance });
      }
      const found = instancesById.get(id);
      if (found) return json(route, { instance: found });
      return json(route, { itemNotFound: { message: `Instance ${id} could not be found.`, code: 404 } }, 404);
    }

    /* ---- flavor resolve ---- */
    if (method === "GET" && /\/flavors\/[^/]+$/.test(path)) {
      if (!flavor) return json(route, { itemNotFound: { message: "Flavor not found.", code: 404 } }, 404);
      return json(route, { flavor });
    }

    /* ---- sub-resource reads ---- */
    if (method === "GET" && path.endsWith(`/instances/${instance.id}/databases`)) return json(route, { databases });
    if (method === "GET" && path.endsWith(`/instances/${instance.id}/users`)) return json(route, { users });
    if (method === "GET" && path.endsWith(`/instances/${instance.id}/backups`)) return json(route, { backups });
    /* ---- the project-wide backup list the delete rules are read off ---- */
    if (method === "GET" && /\/v1\.0\/[^/]+\/backups$/.test(path)) {
      if (projectBackupsFailuresLeft > 0) {
        projectBackupsFailuresLeft -= 1;
        return json(route, { computeFault: { message: "Trove is unavailable.", code: 500 } }, 500);
      }
      return json(route, { backups });
    }

    return json(route, {}, 200);
  });

  return { instance, createdInstances, accessWrites, userWrites, upgradeWrites };
}
