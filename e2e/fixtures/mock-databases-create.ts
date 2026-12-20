/**
 * Playwright route interception for the Managed Database create page
 * (`/databases/new`).
 *
 * Beyond the five picker reads, this fixture CAPTURES the `POST /instances`
 * body. The payload is the whole point of the screen — the `configuration` vs
 * dead `configuration_id` key, the `str_id` flavor ref and the required `nics`
 * are all invisible in the UI and only checkable on the wire.
 *
 * The network fixture has several ordinary-looking project networks, exactly one
 * of them router-attached. `routedNetworkIds` controls which — set it empty to
 * drive the `none-routed` precondition.
 */
import type { Page, Route } from "@playwright/test";

import type { MockTroveBackup } from "./mock-database-backups";

const REGION = "eu1";
export const SESSION_PROJECT_ID = "proj-a-0001";

export const NET_ROUTED = "00000000-1111-4222-8333-444444444451";
export const NET_UNROUTED = "d82f2f4d-1111-4c4c-9a9a-222222222222";
export const FLAVOR_MEDIUM = "6b4c2e18-0a4d-4a9c-9b1e-3f0d5c7a1b22";
export const CONFIG_GROUP = "00000000-1111-4222-8333-444444444453";

export interface DatabaseCreateMockInit {
  /** Which network ids have a router interface. Empty ⇒ `none-routed`. */
  routedNetworkIds?: string[];
  /** No networks at all ⇒ the `no-networks` precondition. */
  networks?: { id: string; name: string }[];
  /** Make the create fail with an error response body (in-dialog error render). */
  failCreate?: { status: number; body: unknown };
  /** Override the flavor catalogue. */
  flavors?: { strId: string; name: string; ram: number; vcpus: number }[];
  /** Override the configuration group's name. */
  configurationName?: string;
  /** The project's Trove backups, served at `GET …/backups` (the restore
   *  entry points read them). Default: none. */
  backups?: MockTroveBackup[];
  /** Delay the create response (in milliseconds) to test submitting state. */
  createDelayMs?: number;
  region?: string;
  sessionProjectId?: string;
}

export interface DatabaseCreateMockCtx {
  /** Bodies of every `POST /instances`, in order. Empty ⇒ nothing submitted. */
  posts: Record<string, unknown>[];
}

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

async function seedEnv(page: Page, opts: DatabaseCreateMockInit) {
  const region = opts.region ?? REGION;
  const projectId = opts.sessionProjectId ?? SESSION_PROJECT_ID;
  await page.addInitScript(
    ([r, pid]) => {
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
          trove: `${base}/trove`,
        }),
      );
      window.sessionStorage.setItem(
        "cloudfarm.session",
        JSON.stringify({
          region: r,
          exp: Math.floor(Date.now() / 1000) + 60 * 60,
          user: { id: "u-1001", name: "john", domain: { id: "default", name: "Default" } },
          project: { id: pid, name: "Platform Team", domain: { id: "default", name: "Default" } },
          projects: [{ id: pid, name: "Platform Team", enabled: true, domain_id: "default", description: "Primary" }],
          defaultProjectId: pid,
          roles: ["member"],
        }),
      );
    },
    [region, projectId] as const,
  );
}

export async function installDatabaseCreateMock(
  page: Page,
  init: DatabaseCreateMockInit = {},
): Promise<DatabaseCreateMockCtx> {
  const ctx: DatabaseCreateMockCtx = { posts: [] };
  const networks = init.networks ?? [
    { id: NET_ROUTED, name: "app-net" },
    { id: NET_UNROUTED, name: "isolated-net" },
  ];
  const routed = new Set(init.routedNetworkIds ?? [NET_ROUTED]);

  await seedEnv(page, init);

  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/v1/contrib/regions", (route) => json(route, [REGION]));
  await page.route("**/api/v1/extension/servers**", (route) => json(route, { servers: [] }));
  await page.route("**/api/v1/extension/volumes", (route) => json(route, { count: 0, volumes: [] }));
  await page.route("**/api/v1/extension/volume_snapshots", (route) =>
    json(route, { count: 0, volume_snapshots: [] }),
  );
  await page.route("**/api/v1/query**", (route) =>
    json(route, {
      status: "success",
      data: { resultType: "vector", result: [{ metric: {}, value: [1_718_900_000, "1"] as [number, string] }] },
    }),
  );

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const path = decodeURIComponent(new URL(req.url()).pathname);
    const query = decodeURIComponent(new URL(req.url()).search);

    /* ---------------------------- Trove ---------------------------- */
    if (/\/trove\/v1\.0\//.test(path)) {
      if (method === "POST" && path.endsWith("/instances")) {
        const body = JSON.parse(req.postData() || "{}");
        ctx.posts.push(body.instance ?? body);
        if (init.createDelayMs) {
          await new Promise((resolve) => setTimeout(resolve, init.createDelayMs));
        }
        if (init.failCreate) return json(route, init.failCreate.body, init.failCreate.status);
        return json(route, {
          instance: {
            id: "new-db-0001",
            name: body.instance?.name ?? "db",
            status: "BUILD",
            operating_status: "",
            datastore: { type: "MariaDB", version: "11.4" },
            flavor: { id: FLAVOR_MEDIUM },
            volume: { size: 20 },
            created: "2026-08-05T09:00:00",
          },
        });
      }
      if (method === "GET" && path.endsWith("/backups")) return json(route, { backups: init.backups ?? [] });
      if (path.endsWith("/instances/detail")) return json(route, { instances: [] });
      if (path.endsWith("/datastores"))
        return json(route, {
          datastores: [
            { id: "ds-maria", name: "MariaDB", versions: [{ id: "v-114", name: "11.4" }, { id: "v-106", name: "10.6" }, { id: "v-118", name: "11.8" }] },
            { id: "ds-mysql", name: "MySQL", versions: [{ id: "v-84", name: "8.4" }, { id: "v-80", name: "8.0" }] },
            { id: "ds-pg", name: "PostgreSQL", versions: [{ id: "v-17", name: "17" }, { id: "v-16", name: "16" }] },
          ],
        });
      if (path.endsWith("/flavors"))
        return json(route, {
          flavors: (init.flavors ?? [
            { strId: FLAVOR_MEDIUM, name: "db.medium", ram: 8192, vcpus: 2 },
            { strId: "9f1a7c33-58be-4d02-8e77-1c4b6a0d9e55", name: "db.small", ram: 4096, vcpus: 1 },
          ]).map((f) => ({ id: null, str_id: f.strId, name: f.name, ram: f.ram, vcpus: f.vcpus })),
        });
      if (path.endsWith("/configurations"))
        return json(route, {
          configurations: [
            { id: CONFIG_GROUP, name: init.configurationName ?? "mariadb-prod-tuning", datastore_version_id: "v-114" },
          ],
        });
      return json(route, {}, 200);
    }

    /* --------------------------- Neutron --------------------------- */
    if (/\/neutron\//.test(path)) {
      if (path.endsWith("/networks"))
        return json(route, {
          networks: networks.map((n) => ({
            ...n,
            status: "ACTIVE",
            admin_state_up: true,
            shared: false,
            "router:external": false,
            project_id: init.sessionProjectId ?? SESSION_PROJECT_ID,
          })),
        });
      if (path.endsWith("/ports")) {
        // Only the plain router_interface owner carries the fixture's ports;
        // the distributed/HA variants legitimately return none here.
        const plain = query.includes("device_owner=network:router_interface&") ||
          query.endsWith("device_owner=network:router_interface");
        return json(route, {
          ports: plain
            ? [...routed].map((id) => ({ device_owner: "network:router_interface", network_id: id }))
            : [],
        });
      }
      return json(route, {}, 200);
    }

    /* ----------------------------- Nova ---------------------------- */
    if (/\/nova\//.test(path) && path.endsWith("/os-availability-zone")) {
      return json(route, {
        availabilityZoneInfo: [
          { zoneName: "eu1-a", zoneState: { available: true } },
          { zoneName: "eu1-b", zoneState: { available: true } },
        ],
      });
    }

    return json(route, {}, 200);
  });

  return ctx;
}
