/**
 * Playwright route interception for the Trove configuration-group LIST screen
 * (`/database-configurations`). The list has no row actions and no selection
 * bar; the mock also serves the instances read behind the Applied To column and
 * the create dialog's datastore catalogue and POST.
 *
 * Endpoints (see `src/lib/openstack/trove.ts`):
 *   GET  /trove/v1.0/{project}/configurations     → the collection read
 *   GET  /trove/v1.0/{project}/instances/detail   → Applied To counts
 *   GET  /trove/v1.0/{project}/datastores         → create-dialog catalogue
 *   POST /trove/v1.0/{project}/configurations     → create
 *
 * Two fixture properties:
 *
 * 1. ROW ORDER. Every app list config applies its own `defaultSort` (here
 *    `created` descending). `created` is chosen to be DESCENDING in the array
 *    order, so the rendered order matches the array order. `Created` is an
 *    OPTIONAL column, hidden by default, so no visible cell shows these values.
 * 2. `description: ""` is a null description (renders the shared em dash) and
 *    `updated: ""` a group never edited since creation (also an em dash, never
 *    the created date). Row 3 carries a long description for the long-content
 *    case.
 *
 * Trove emits NAIVE datetimes (no `Z`) — parsed with `toUtcDate`, never
 * `new Date`. The fixture keeps that shape so the date cells exercise the real
 * parse path.
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";
export const SESSION_PROJECT_ID = "proj-a-0001";

export interface MockConfiguration {
  id: string;
  name: string;
  description?: string | null;
  datastore_name?: string;
  datastore_version_name?: string;
  datastore_version_id?: string;
  created?: string;
  updated?: string;
}

/* ------------------------------- fixture data ------------------------------ */

/** The default rows. `created` is descending across the array by construction —
 *  see the header, point 1. */
export function readyConfigurations(): MockConfiguration[] {
  return [
    {
      id: "cg1",
      name: "mariadb-prod-tuning",
      datastore_name: "MariaDB",
      datastore_version_name: "11.4",
      datastore_version_id: "dsv-mariadb-114",
      description: "Production tuning for the EU primaries",
      updated: "2026-07-28T14:10:00",
      created: "2026-07-07T09:05:00",
    },
    {
      id: "cg2",
      name: "mysql-8-baseline",
      datastore_name: "MySQL",
      datastore_version_name: "8.0",
      datastore_version_id: "dsv-mysql-80",
      description: "Baseline settings applied to every new MySQL instance",
      updated: "2026-06-02T11:32:00",
      created: "2026-07-06T08:40:00",
    },
    {
      id: "cg3",
      name: "pg-16-reporting",
      datastore_name: "PostgreSQL",
      datastore_version_name: "16.3",
      datastore_version_id: "dsv-pg-163",
      description:
        "Reporting workload profile — larger work_mem, longer statement timeout, parallel workers raised for the nightly aggregation window, and autovacuum tuned down so the batch load is not competing with it",
      updated: "2026-08-03T06:20:00",
      created: "2026-07-05T13:15:00",
    },
    {
      id: "cg4",
      name: "mariadb-low-mem",
      datastore_name: "MariaDB",
      datastore_version_name: "11.4",
      datastore_version_id: "dsv-mariadb-114",
      description: "",
      updated: "",
      created: "2026-07-04T15:50:00",
    },
    {
      id: "cg5",
      name: "pg-15-legacy",
      datastore_name: "PostgreSQL",
      datastore_version_name: "15.7",
      datastore_version_id: "dsv-pg-157",
      description: "Kept for the reporting replica pending upgrade",
      updated: "2026-04-19T10:00:00",
      created: "2026-07-03T07:25:00",
    },
    {
      id: "cg6",
      name: "mysql-8-slow-query-log",
      datastore_name: "MySQL",
      datastore_version_name: "8.0",
      datastore_version_id: "dsv-mysql-80",
      description: "Slow-query logging enabled for debugging",
      updated: "",
      created: "2026-07-02T16:05:00",
    },
    {
      id: "cg7",
      name: "mariadb-10-archive",
      datastore_name: "MariaDB",
      datastore_version_name: "10.11",
      datastore_version_id: "dsv-mariadb-1011",
      description: "",
      updated: "2026-02-11T12:45:00",
      created: "2026-07-01T09:30:00",
    },
  ];
}

/* ---------------------------------- wiring --------------------------------- */

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}
function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface ConfigurationsMockInit {
  configurations?: MockConfiguration[];
  /** Attached-instance counts per configuration id; defaults to `DEFAULT_APPLIED`. */
  appliedCounts?: Record<string, number>;
  region?: string;
  sessionProjectId?: string;
  /** Delay (ms) before the collection read resolves — drives the loading state. */
  delayMs?: number;
  /** Collection read fails — drives the list load-error state. */
  fail?: { status: number; body: unknown };
  /** Drop Trove from the catalog — drives the non-retryable `unavailable`
   *  state, which `hasService("trove")` (not the error shape) selects. */
  noTrove?: boolean;
  /**
   * `GET /datastores` catalogue for the "Create Configuration Group" dialog.
   * The read-only list spec never opens the dialog.
   */
  datastores?: { name: string; versions: { id: string; name: string }[] }[];
  /** Delay (ms) before `POST /configurations` resolves — drives `pending`. */
  createDelayMs?: number;
}

/** The create dialog's default datastore and version catalogue. */
export function readyDatastores(): { name: string; versions: { id: string; name: string }[] }[] {
  return [
    { name: "MariaDB", versions: [{ id: "v-1108", name: "11.8" }, { id: "v-1104", name: "11.4" }, { id: "v-1011", name: "10.11" }] },
    { name: "MySQL", versions: [{ id: "v-084", name: "8.4" }, { id: "v-080", name: "8.0" }, { id: "v-057", name: "5.7" }] },
    { name: "PostgreSQL", versions: [{ id: "v-016", name: "16" }, { id: "v-015", name: "15" }, { id: "v-014", name: "14" }, { id: "v-013", name: "13" }] },
  ];
}

async function seedListEnv(page: Page, opts: ConfigurationsMockInit) {
  const region = opts.region ?? REGION;
  const projectId = opts.sessionProjectId ?? SESSION_PROJECT_ID;
  const noTrove = !!opts.noTrove;
  await page.addInitScript(
    ([r, pid, drop]) => {
      const base = `/api/openstack/${r}`;
      window.localStorage.setItem("cloudfarm.region", r as string);
      const catalog: Record<string, string> = {
        nova: `${base}/nova`,
        glance: `${base}/glance`,
        neutron: `${base}/neutron`,
        cinder: `${base}/cinder`,
        keystone: `${base}/keystone`,
      };
      if (!drop) catalog.trove = `${base}/trove`;
      window.localStorage.setItem("cloudfarm.catalog", JSON.stringify(catalog));
      const session = {
        region: r,
        exp: Math.floor(Date.now() / 1000) + 60 * 60,
        user: { id: "u-1001", name: "john", domain: { id: "default", name: "Default" } },
        project: { id: pid, name: "Platform Team", domain: { id: "default", name: "Default" } },
        projects: [
          {
            id: pid,
            name: "Platform Team",
            enabled: true,
            domain_id: "default",
            description: "Primary",
          },
        ],
        defaultProjectId: pid,
        roles: ["member"],
      };
      window.sessionStorage.setItem("cloudfarm.session", JSON.stringify(session));
    },
    [region, projectId, noTrove] as const,
  );
}

async function installShellStubs(page: Page) {
  await page.route("**/api/v1/extension/servers**", (route) => json(route, { servers: [] }));
  await page.route("**/api/v1/extension/volumes", (route) =>
    json(route, { count: 0, volumes: [] }),
  );
  await page.route("**/api/v1/extension/volume_snapshots", (route) =>
    json(route, { count: 0, volume_snapshots: [] }),
  );
  await page.route("**/api/v1/contrib/regions", (route) => json(route, [REGION]));
  await page.route("**/api/v1/query**", (route) =>
    json(route, {
      status: "success",
      data: {
        resultType: "vector",
        result: [{ metric: {}, value: [1_718_900_000, "1"] as [number, string] }],
      },
    }),
  );
}

/** Attached-instance count per configuration id. */
const DEFAULT_APPLIED: Record<string, number> = {
  cg1: 3, cg2: 12, cg3: 1, cg4: 0, cg5: 1, cg6: 5, cg7: 0,
};

/** Minimal Trove instances carrying only what the Applied To join reads. */
function appliedInstances(counts: Record<string, number>) {
  const out: { id: string; name: string; configuration: { id: string } }[] = [];
  for (const [configId, n] of Object.entries(counts)) {
    for (let i = 0; i < n; i++) {
      out.push({ id: `${configId}-inst-${i}`, name: `${configId}-inst-${i}`, configuration: { id: configId } });
    }
  }
  return out;
}

export interface ConfigurationsMockCtx {
  configurations: MockConfiguration[];
  calls: { list: number };
}

export async function installDatabaseConfigurationsMock(
  page: Page,
  init: ConfigurationsMockInit = {},
): Promise<ConfigurationsMockCtx> {
  const configurations = init.configurations ?? readyConfigurations();
  const ctx: ConfigurationsMockCtx = { configurations, calls: { list: 0 } };

  await seedListEnv(page, init);

  // Quiet catch-alls first (later, more-specific routes win in Playwright).
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 200));
  await installShellStubs(page);

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;

    if (!/\/trove\/v1\.0\//.test(path)) return json(route, {}, 200);

    if (req.method() === "GET" && path.endsWith("/configurations")) {
      ctx.calls.list++;
      if (init.delayMs) await sleep(init.delayMs);
      if (init.fail) return json(route, init.fail.body, init.fail.status);
      // Single page: 7 rows is well under the 20-row cap, so no `links.next` is
      // emitted and `listConfigurations()` stops after one call. The marker loop
      // itself is unit-tested in trove.configurations.test.ts.
      return json(route, { configurations: ctx.configurations });
    }

    // `GET /instances` is what the Applied To column counts. `useDatabaseConfigurations`
    // groups this ONE shared read by `configuration.id` client-side — there is no
    // per-group count on the collection read — so the column is blank without it.
    // Default counts are cg1 3, cg2 12, cg3 1, cg4 0, cg5 1, cg6 5, cg7 0; a group
    // with no instances renders "Not in use".
    // `/instances/detail`, not `/instances` — `listInstances()` pages the DETAIL
    // collection. Matching the bare path would never fire and the column would
    // stay blank.
    if (req.method() === "GET" && /\/instances(\/detail)?$/.test(path)) {
      return json(route, { instances: appliedInstances(init.appliedCounts ?? DEFAULT_APPLIED) });
    }

    if (req.method() === "GET" && path.endsWith("/datastores")) {
      return json(route, { datastores: init.datastores ?? readyDatastores() });
    }

    if (req.method() === "POST" && path.endsWith("/configurations")) {
      if (init.createDelayMs) await sleep(init.createDelayMs);
      const body = req.postDataJSON() as { configuration?: { name?: string } };
      return json(route, {
        configuration: {
          id: "new-cfg-0001",
          name: body.configuration?.name ?? "new-group",
          datastore_name: "MariaDB",
          datastore_version_name: "11.4",
        },
      });
    }

    return json(route, {}, 200);
  });

  return ctx;
}
