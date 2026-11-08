/**
 * Playwright route interception for the configuration-group CREATE dialog and
 * DETAIL page. Seeds the same session and service catalog as
 * `mock-database-configurations` so both surfaces boot the same shell.
 *
 * Endpoints (see `src/lib/openstack/trove.ts`):
 *   GET    /trove/v1.0/{p}/configurations                       list + picker warm
 *   GET    /trove/v1.0/{p}/configurations/{id}                  primary detail read
 *   GET    /trove/v1.0/{p}/configurations/{id}/instances        "Applied To"
 *   GET    /trove/v1.0/{p}/datastores                           create-dialog picker
 *   GET    /trove/v1.0/{p}/datastores/versions/{v}/parameters   parameter catalogue
 *   POST   /trove/v1.0/{p}/configurations                       create
 *   PUT    /trove/v1.0/{p}/configurations/{id}                  rename / remove param
 *   PATCH  /trove/v1.0/{p}/configurations/{id}                  set param
 *   DELETE /trove/v1.0/{p}/configurations/{id}                  delete
 *
 * Two wire shapes are reproduced EXACTLY because the app would silently break
 * on either if it guessed:
 *  - the parameter catalogue's envelope key is `configuration-parameters`,
 *    HYPHENATED, not `parameters`;
 *  - `values` is present ONLY on the get-one read, never on the collection.
 *
 * Writes are recorded rather than applied, so a spec can assert the exact body
 * the app sent — the verb split (PATCH to set, PUT to remove/rename) and the
 * omit-blank-description rule are the things worth pinning.
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";
const PROJECT_ID = "proj-a-0001";

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

export interface MockGroupDetail {
  id: string;
  name: string;
  description?: string | null;
  datastore_name?: string;
  datastore_version_name?: string;
  datastore_version_id?: string;
  datastore_version_number?: string;
  created?: string;
  updated?: string;
  instance_count?: number;
  values?: Record<string, unknown>;
}

export interface MockParameter {
  name: string;
  type: string;
  min?: number;
  max?: number;
  restart_required?: boolean;
}

/** A MariaDB 11.4 slice of a parameter catalogue, including restart-required
 *  parameters and one whose name trips oslo's mask predicate. */
export function readyParameters(): MockParameter[] {
  return [
    { name: "max_connections", type: "integer", min: 1, max: 100000, restart_required: false },
    { name: "innodb_open_files", type: "integer", min: 10, max: 9223372036854775807, restart_required: true },
    { name: "auto_increment_offset", type: "integer", min: 1, max: 65535, restart_required: false },
    { name: "innodb_flush_log_at_trx_commit", type: "integer", min: 0, max: 2, restart_required: false },
    { name: "slow_query_log", type: "boolean", restart_required: false },
    { name: "character_set_server", type: "string", restart_required: true },
    { name: "optimizer_disk_read_ratio", type: "float", min: 0, max: 1, restart_required: false },
    { name: "innodb_ft_min_token_size", type: "integer", min: 0, max: 16, restart_required: true },
  ];
}

export function readyGroup(over: Partial<MockGroupDetail> = {}): MockGroupDetail {
  return {
    id: "cg1",
    name: "mariadb-prod-tuning",
    description: "Production tuning for the EU primaries",
    datastore_name: "MariaDB",
    datastore_version_name: "11.4",
    datastore_version_id: "dsv-mariadb-114",
    datastore_version_number: "11.4.10",
    created: "2026-07-07T09:05:00",
    updated: "2026-07-28T14:10:00",
    instance_count: 2,
    values: {
      max_connections: 500,
      innodb_open_files: 5000,
      slow_query_log: true,
      character_set_server: "utf8mb4",
    },
    ...over,
  };
}

export interface DetailMockInit {
  group?: MockGroupDetail;
  parameters?: MockParameter[];
  instances?: { id: string; name: string }[];
  region?: string;
  projectId?: string;
  /** Primary read 404s — drives the not-found page state. */
  notFound?: boolean;
  /** Primary read fails — drives the full-page load error. */
  fail?: { status: number; body: unknown };
  /** Primary read hangs — drives the loading skeleton. */
  delayMs?: number;
  /** The "Applied To" section read fails, independently of the page. */
  instancesFail?: boolean;
  /** The parameter catalogue read fails — rows degrade to name+value. */
  parametersFail?: boolean;
  /** Publish a `default_version` on the MariaDB datastore, which Trove normally
   *  omits. The picker does not consult it — this exists so a test can prove it
   *  is IGNORED in favour of the group's own bound version. */
  mariadbDefaultVersion?: string;
  /** Catalogue served for `dsv-mariadb-118`, so a test can prove WHICH
   *  version's parameters the picker resolved to. */
  parameters118?: MockParameter[];
  /** Every WRITE is rejected with this. Lets a test drive the rejection path a
   *  real backend reaches through a bad value — a 422 on a parameter, or the
   *  attached-group 400 on a delete — and check what happens to the dialog. */
  writeFail?: { status: number; body: unknown };
}

export interface DetailMockCtx {
  writes: { method: string; path: string; body: unknown }[];
}

async function seedEnv(page: Page, region: string, projectId: string) {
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
          projects: [
            { id: pid, name: "Platform Team", enabled: true, domain_id: "default", description: "Primary" },
          ],
          defaultProjectId: pid,
          roles: ["member"],
        }),
      );
    },
    [region, projectId] as const,
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function installConfigurationDetailMock(
  page: Page,
  init: DetailMockInit = {},
): Promise<DetailMockCtx> {
  const region = init.region ?? REGION;
  const projectId = init.projectId ?? PROJECT_ID;
  const group = init.group ?? readyGroup();
  const parameters = init.parameters ?? readyParameters();
  const instances = init.instances ?? [
    { id: "db-1", name: "buzz" },
    { id: "db-2", name: "woody" },
  ];
  const ctx: DetailMockCtx = { writes: [] };

  await seedEnv(page, region, projectId);

  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/v1/contrib/regions", (route) => json(route, [region]));
  await page.route("**/api/v1/extension/servers**", (route) => json(route, { servers: [] }));
  await page.route("**/api/v1/extension/volumes", (route) => json(route, { count: 0, volumes: [] }));
  await page.route("**/api/v1/extension/volume_snapshots", (route) =>
    json(route, { count: 0, volume_snapshots: [] }),
  );

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();

    if (!/\/trove\/v1\.0\//.test(path)) return json(route, {}, 200);

    if (method !== "GET") {
      let body: unknown = null;
      try {
        body = JSON.parse(req.postData() ?? "null");
      } catch {
        body = req.postData();
      }
      ctx.writes.push({ method, path, body });
      if (init.writeFail) return json(route, init.writeFail.body, init.writeFail.status);
      if (method === "POST") return json(route, { configuration: { ...group, id: "cg-new" } });
      // PUT is 202-empty, PATCH 200-empty, DELETE 202 — none carries a body.
      return route.fulfill({ status: method === "PATCH" ? 200 : 202, body: "" });
    }

    // Parameter catalogue — note the HYPHENATED envelope key.
    if (/\/datastores\/versions\/[^/]+\/parameters$/.test(path)) {
      if (init.parametersFail) return json(route, { badRequest: { code: 400, message: "nope" } }, 400);
      const version = path.split("/").slice(-2)[0];
      if (version === "dsv-mariadb-118" && init.parameters118) {
        return json(route, { "configuration-parameters": init.parameters118 });
      }
      return json(route, { "configuration-parameters": parameters });
    }

    if (path.endsWith("/datastores")) {
      return json(route, {
        datastores: [
          {
            id: "ds-mariadb",
            name: "MariaDB",
            ...(init.mariadbDefaultVersion
              ? { default_version: init.mariadbDefaultVersion }
              : {}),
            versions: [
              { id: "dsv-mariadb-114", name: "11.4" },
              { id: "dsv-mariadb-118", name: "11.8" },
            ],
          },
          {
            id: "ds-pg",
            name: "PostgreSQL",
            versions: [{ id: "dsv-pg-17", name: "17" }],
          },
        ],
      });
    }

    if (/\/configurations\/[^/]+\/instances$/.test(path)) {
      if (init.instancesFail) return json(route, { itemNotFound: { code: 500 } }, 500);
      return json(route, { instances });
    }

    if (/\/configurations\/[^/]+$/.test(path)) {
      if (init.delayMs) await sleep(init.delayMs);
      if (init.notFound) {
        return json(
          route,
          { itemNotFound: { code: 404, message: "Configuration group with ID cg1 could not be found." } },
          404,
        );
      }
      if (init.fail) return json(route, init.fail.body, init.fail.status);
      return json(route, { configuration: group });
    }

    if (path.endsWith("/configurations")) {
      // The COLLECTION carries no `values` and no `instance_count`.
      const { values: _v, instance_count: _c, ...row } = group;
      return json(route, { configurations: [row] });
    }

    return json(route, {}, 200);
  });

  return ctx;
}
