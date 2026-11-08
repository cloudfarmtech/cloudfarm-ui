/**
 * Playwright route interception for the Instances list screen (`/servers`). Two backends are
 * mocked here:
 *
 *   1. READ — skyline `GET /extension/servers` (same-origin `/api/v1/...`, see
 *      `src/lib/api.ts`). Drives the table (`useVmList` → `?limit=100`) AND the
 *      sidebar count (`useServersQuery`, no query). One regex handler serves both.
 *      The availability zone is NOT a promoted top-level field — it lives in the
 *      pass-through Nova dict as origin_data["OS-EXT-AZ:availability_zone"], so
 *      the fixtures put it there (the column reads it back via `toVmRow`). Idle
 *      rows carry task_state "" (empty string), not null.
 *
 *   2. WRITE — lifecycle actions go DIRECT to Nova via the OpenStack proxy
 *      (`/api/openstack/<region>/nova/v2.1/servers/{id}/action` and DELETE
 *      `/servers/{id}` — `src/lib/openstack/nova.ts`), NOT through skyline. Nova
 *      has NO batch endpoint: a "bulk" action is a client-side fan-out, one POST
 *      per eligible row. The mock records every action/delete it sees and lets a
 *      spec mark ids as `conflictIds` → those return 409 so the real
 *      partial-failure path (failed → danger tone) is exercised. INELIGIBLE rows
 *      are skipped by the UI and must NEVER reach this mock (asserted in specs).
 *
 * `serviceBase("nova")` resolves the proxy base from the Keystone catalog in
 * localStorage, so the installer ALSO seeds a minimal catalog/token/region via an
 * init script (`seedListCatalog`).
 */
import type { Page, Route } from "@playwright/test";

/** Shape mirrors the subset of `SkylineServerListItem` the list columns read. */
export interface MockServer {
  id: string;
  name: string;
  status: string; // raw Nova status (ACTIVE / BUILD / SHUTOFF / ERROR / VERIFY_RESIZE / SHELVED_OFFLOADED / …)
  image_name?: string | null; // null → volume-backed ("Boot volume")
  flavor?: string | null;
  /** Availability zone — the installer folds this into
   *  origin_data["OS-EXT-AZ:availability_zone"], where the API puts it. */
  az?: string | null;
  fixed_addresses?: string[] | null;
  floating_addresses?: string[] | null;
  /** OS-EXT-STS:task_state — "" (empty string) when idle, a
   *  non-empty sub-phase (e.g. "spawning") while Nova is mid-operation. */
  task_state?: string | null;
  locked?: boolean | null;
  created_at?: string | null;
  /**
   * Existing Nova server tags (Nova ≥2.26). The installer folds this into
   * origin_data.tags, where the API puts it — `toVmRow` reads it back as
   * `VmRow.tags`, which drives the single-target 50-cap pre-flight AND the bulk
   * at-limit pre-check. IMPORTANT distinction the cap tests rely on:
   *   - an ARRAY (incl. []) → tags are KNOWN → client pre-check is authoritative
   *   - `undefined` (omit the field) → tags are UNKNOWN → pre-check stays dormant
   *     and a Nova per-tag PUT 4xx becomes the sole cap authority (catch path).
   * So NEVER default this to []; leave it undefined to model "tags unknown".
   */
  tags?: string[] | null;
  origin_data?: Record<string, unknown> | null;
}

const NOW = Date.now();
function daysAgo(n: number): string {
  return new Date(NOW - n * 86_400_000).toISOString();
}

const REGION = "eu1";

/**
 * Eleven instances spanning the FULL set of presentation buckets AND the full
 * lifecycle-eligibility matrix the list exercises:
 *
 *   web-frontend   ACTIVE  locked   → Running (lock glyph; mutators blocked)
 *   api-gateway    ACTIVE           → Running (stop/reboot/delete eligible)
 *   cache-node     ACTIVE           → Running — CONFLICT id (Nova 409 on action)
 *   staging-app    SHUTOFF          → Off (start eligible)
 *   legacy-db      ERROR            → Error (stop/hardreboot/delete eligible)
 *   batch-runner   BUILD+spawning   → Transitioning (everything skipped)
 *   data-cruncher  ACTIVE image null→ Running (Boot volume)
 *   resize-pending VERIFY_RESIZE    → Confirm resize (confirm/revert)
 *   cache-replica  SHELVED_OFFLOADED→ Shelved (unshelve eligible)
 *   db-primary     ACTIVE  locked   → Running (second locked row)
 *   worker-07      ACTIVE           → Running (stop/delete eligible)
 *
 * 11 rows → the default page size of 10 yields two pages (pagination coverage).
 * Image names repeat (Ubuntu ×3 dedups to one facet value) and one is null
 * (adds a "Boot volume" facet) so the FilterBar option sets are realistic.
 */
export const populatedServers: MockServer[] = [
  {
    id: "11111111-aaaa-4c8a-9f2e-0b7a1c3d5e60",
    name: "web-frontend",
    status: "ACTIVE",
    image_name: "Ubuntu 24.04 LTS",
    flavor: "m1.large",
    az: "eu1-a",
    fixed_addresses: ["10.0.4.21"],
    floating_addresses: ["203.0.113.21"],
    task_state: "",
    locked: true,
    created_at: daysAgo(9),
  },
  {
    id: "22222222-bbbb-4a1b-8c3d-1f6b2a4e7d80",
    name: "api-gateway",
    status: "ACTIVE",
    image_name: "Ubuntu 24.04 LTS",
    flavor: "m1.xlarge",
    az: "eu1-a",
    fixed_addresses: ["10.0.4.22"],
    floating_addresses: ["203.0.113.22"],
    task_state: "",
    locked: false,
    created_at: daysAgo(9),
  },
  {
    id: "33333333-cccc-4b2c-9d4e-2a7c3b5f8e90",
    name: "cache-node",
    status: "ACTIVE",
    image_name: "Debian 12",
    flavor: "m1.medium",
    az: "eu1-b",
    fixed_addresses: ["10.0.5.10"],
    floating_addresses: [],
    task_state: "",
    locked: false,
    created_at: daysAgo(14),
  },
  {
    id: "44444444-dddd-4c3d-8e5f-3b8d4c6a9f01",
    name: "staging-app",
    status: "SHUTOFF",
    image_name: "Debian 12",
    flavor: "m1.small",
    az: "eu1-b",
    fixed_addresses: ["10.2.1.9"],
    floating_addresses: [],
    task_state: "",
    locked: false,
    created_at: daysAgo(53),
  },
  {
    id: "55555555-eeee-4d4e-9f6a-4c9e5d7b0a12",
    name: "legacy-db",
    status: "ERROR",
    image_name: "CentOS 7",
    flavor: "m1.medium",
    az: "iad1-a",
    fixed_addresses: ["10.2.1.4"],
    floating_addresses: [],
    task_state: "",
    locked: false,
    created_at: daysAgo(158),
    origin_data: {
      fault: {
        code: 500,
        message: "No valid host was found. There are not enough hosts available.",
        created: daysAgo(2),
      },
    },
  },
  {
    id: "66666666-ffff-4e5f-8a7b-5d0f6e8c1b23",
    name: "batch-runner",
    status: "BUILD",
    image_name: "CentOS Stream 10",
    flavor: "c2.2xlarge",
    az: "iad1-b",
    fixed_addresses: [],
    floating_addresses: [],
    task_state: "spawning",
    locked: false,
    created_at: daysAgo(0),
  },
  {
    id: "77777777-1111-4a6a-9b8c-6e1f7a9d2c34",
    name: "data-cruncher",
    status: "ACTIVE",
    image_name: null, // boot-from-volume → "Boot volume"
    flavor: "m1.xlarge",
    az: "sgp1-a",
    fixed_addresses: ["10.0.9.3"],
    floating_addresses: [],
    task_state: "",
    locked: false,
    created_at: daysAgo(21),
  },
  {
    id: "88888888-2222-4b7b-8c9d-7f2a8b0e3d45",
    name: "resize-pending",
    status: "VERIFY_RESIZE",
    image_name: "Ubuntu 24.04 LTS",
    flavor: "m1.large",
    az: "iad1-b",
    fixed_addresses: ["10.0.4.55"],
    floating_addresses: ["203.0.113.55"],
    task_state: "",
    locked: false,
    created_at: daysAgo(3),
  },
  {
    id: "99999999-3333-4c8c-9d0e-8a3b9c1f4e56",
    name: "cache-replica",
    status: "SHELVED_OFFLOADED",
    image_name: "Alpine 3.20",
    flavor: "m1.small",
    az: "sgp1-b",
    fixed_addresses: ["10.0.4.8"],
    floating_addresses: [],
    task_state: "",
    locked: false,
    created_at: daysAgo(120),
  },
  {
    id: "aaaaaaaa-4444-4d9d-8e1f-9b4c0d2a5f67",
    name: "db-primary",
    status: "ACTIVE",
    image_name: "Rocky Linux 9.4",
    flavor: "m1.xlarge",
    az: "eu1-a",
    fixed_addresses: ["10.0.4.2"],
    floating_addresses: [],
    task_state: "",
    locked: true,
    created_at: daysAgo(80),
  },
  {
    id: "bbbbbbbb-5555-4e0e-9f2a-0c5d1e3b6a78",
    name: "worker-07",
    status: "ACTIVE",
    image_name: "Debian 12",
    flavor: "m1.medium",
    az: "iad1-a",
    fixed_addresses: ["10.0.7.7"],
    floating_addresses: [],
    task_state: "",
    locked: false,
    created_at: daysAgo(33),
  },
];

/**
 * A poll-free variant: the BUILD (transitioning) row is settled to ACTIVE so
 * `useVmList`'s 5s auto-refresh stays OFF (it only polls while a row is
 * transitioning). Interaction-heavy specs (drag-resize, bulk fan-out, row menus)
 * use this so a mid-flight refetch never re-renders the table out from under an
 * open menu / in-progress drag. All other fields (names, AZ, images, lock,
 * conflict id) are identical, so the eligibility matrix is unchanged.
 */
export const stableServers: MockServer[] = populatedServers.map((s) =>
  s.name === "batch-runner" ? { ...s, status: "ACTIVE", task_state: "" } : { ...s },
);

/** Stable id lookup so specs reference rows by name without hardcoding UUIDs. */
export const SERVER_IDS: Record<string, string> = Object.fromEntries(
  populatedServers.map((s) => [s.name, s.id]),
);

/** The id whose Nova action/delete the mock rejects with a 409 (partial path). */
export const CONFLICT_ID = SERVER_IDS["cache-node"];

export const emptyServers: MockServer[] = [];

/* ------------------------------ tag-cap fixtures --------------------------- */

/** Build N distinct, valid existing tags (`svc-1`…`svc-N`). */
export function makeTags(n: number, prefix = "svc-"): string[] {
  return Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
}

/**
 * A `stableServers` clone with `tags` overridden on named rows — for the 50-cap
 * flows. Pass a map of instance-name → existing tag list. Rows NOT named are left
 * with `tags` undefined (UNKNOWN), so their cap pre-check stays dormant and a
 * Nova PUT 4xx remains the authority for them (matches the 4xx-fallback test).
 */
export function serversWithTags(
  tagsByName: Record<string, string[]>,
): MockServer[] {
  return stableServers.map((s) =>
    tagsByName[s.name] ? { ...s, tags: tagsByName[s.name] } : { ...s },
  );
}

/**
 * Terminal / indeterminate fixture: all rows are AT REST — no non-empty
 * `task_state` and no status in the `transitioning` bucket. Spans ACTIVE plus the
 * two `error`-bucket statuses (ERROR and UNKNOWN), whose task_state is "" (idle).
 * Per `anyServerTransitioning`, NONE of these should arm the 5s transition-poll,
 * so a spec can assert the poll never fires over a bounded window with Auto=Off.
 */
export const terminalServers: MockServer[] = [
  {
    id: "e0000000-0000-4000-8000-000000000001",
    name: "calm-active",
    status: "ACTIVE",
    image_name: "Ubuntu 24.04 LTS",
    flavor: "m1.small",
    az: "eu1-a",
    fixed_addresses: ["10.0.0.20"],
    floating_addresses: [],
    task_state: "", // idle (empty string, never null)
    locked: false,
    created_at: daysAgo(4),
  },
  {
    id: "e0000000-0000-4000-8000-000000000002",
    name: "errored-vm",
    status: "ERROR", // → "error" bucket (NOT transitioning)
    image_name: "Debian 12",
    flavor: "m1.medium",
    az: "eu1-b",
    fixed_addresses: ["10.0.0.21"],
    floating_addresses: [],
    task_state: "", // terminal, no operation in flight → must NOT spin the poll
    locked: false,
    created_at: daysAgo(6),
  },
  {
    id: "e0000000-0000-4000-8000-000000000003",
    name: "unknown-vm",
    status: "UNKNOWN", // → "error" bucket; indeterminate, NOT transitioning
    image_name: "CentOS 7",
    flavor: "m1.small",
    az: "iad1-a",
    fixed_addresses: ["10.0.0.22"],
    floating_addresses: [],
    task_state: "", // indeterminate ≠ in-flight → must NOT spin the poll
    locked: false,
    created_at: daysAgo(40),
  },
];

/* --------------------------------- context -------------------------------- */

export interface RecordedAction {
  id: string;
  /** First key of the Nova action body, e.g. "os-start", "os-stop", "reboot". */
  action: string;
}

/** A single `PUT /servers/{id}/tags/{tag}` the mock saw (Add-tag fan-out). */
export interface RecordedTag {
  id: string;
  /** The URL-decoded tag value the client added. */
  tag: string;
}

export interface VmListMockCtx {
  servers: MockServer[];
  /** Flip then click "Retry" to assert the refetch recovers the table. */
  failServers: boolean;
  /** Artificial latency (ms) applied to the servers handler — drives loading. */
  delayMs: number;
  /** Ids whose Nova action/delete returns 409 (drives the failed/danger path). */
  conflictIds: Set<string>;
  /**
   * Per-id forced HTTP status for the Add-tag fan-out PUT. Maps
   * an instance id → a non-2xx status (403 policy denied, 404 deleted-since-list,
   * 409 conflict, …) so a spec can prove the partial-result path is GENERIC across
   * ANY non-2xx, not 409-specific. Takes precedence over `conflictIds` for tags.
   * An id absent from the map (or mapped to a 2xx) succeeds (201).
   */
  tagStatusById: Map<string, number>;
  /** Recorded request URLs (asserts a retry actually re-fired). */
  calls: { servers: string[] };
  /** Every Nova POST /servers/{id}/action seen (skipped rows must NOT appear). */
  actions: RecordedAction[];
  /** Every Nova DELETE /servers/{id} seen. */
  deletes: string[];
  /**
   * Every Nova `PUT /servers/{id}/tags/{tag}` seen (the Add-tag fan-out). A
   * conflict id (`conflictIds`) makes that id's tag PUT return 409 → the
   * per-instance "failed" partial-result path; everything else returns 201.
   */
  tags: RecordedTag[];
}

export interface VmListMockInit {
  servers?: MockServer[];
  failServers?: boolean;
  delayMs?: number;
  conflictIds?: string[];
  /** Per-id forced non-2xx for the Add-tag PUT fan-out (see ctx.tagStatusById). */
  tagStatusById?: Record<string, number>;
}

/**
 * A faithful-ish OpenStack error envelope for a forced non-2xx tag PUT. The
 * app's `ApiError.message` is generic (`Request failed (N).`) regardless of body
 * (see `src/lib/api.ts`), so the body shape is for realism only — the partial-result
 * panel surfaces the STATUS code, which is what the specs assert.
 */
function novaErrorBody(status: number): unknown {
  switch (status) {
    case 403:
      return {
        forbidden: {
          code: 403,
          message:
            "Policy doesn't allow os_compute_api:os-server-tags:update to be performed.",
        },
      };
    case 404:
      return { itemNotFound: { code: 404, message: "Instance could not be found." } };
    case 409:
      return {
        conflictingRequest: { code: 409, message: "Instance is in a conflicting state." },
      };
    default:
      return { error: { code: status, message: `Request failed (${status}).` } };
  }
}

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

/** Matches `/api/v1/extension/servers` with or WITHOUT a trailing query. */
const SERVERS_RE = /\/api\/v1\/extension\/servers(\?.*)?$/;

/**
 * Seed the catalog/region in localStorage so `serviceBase("nova")`
 * resolves the OpenStack proxy base for the action fan-out. Must run before any
 * app script. Region-agnostic on the read side; the action handler matches the
 * proxy path with a region wildcard.
 */
export async function seedListCatalog(page: Page, region = REGION) {
  await page.addInitScript(
    ([r]) => {
      const base = `/api/openstack/${r}`;
      window.localStorage.setItem("cloudfarm.region", r);
      window.localStorage.setItem(
        "cloudfarm.catalog",
        JSON.stringify({
          nova: `${base}/nova`,
          glance: `${base}/glance`,
          neutron: `${base}/neutron`,
          cinder: `${base}/cinder`,
        }),
      );
    },
    [region] as const,
  );
}

/**
 * Fold a fixture's `az` AND `tags` into the pass-through Nova dict, mirroring the
 * wire (`toVmRow` reads both back from origin_data). `tags` is folded ONLY when
 * it is an array — an omitted (`undefined`) `tags` leaves origin_data.tags absent
 * so the row's tags read as UNKNOWN (cap pre-check dormant), which the per-tag
 * PUT 4xx-at-cap fallback test depends on.
 */
function withAz(s: MockServer): MockServer {
  const origin = { ...(s.origin_data ?? {}) };
  if (s.az != null) origin["OS-EXT-AZ:availability_zone"] = s.az;
  if (Array.isArray(s.tags)) origin["tags"] = s.tags;
  return { ...s, origin_data: origin };
}

/**
 * Install the VM-list data + action handlers on `page`. Returns a mutable
 * context so a spec can flip `failServers`, mark `conflictIds`, and assert the
 * recorded action/delete fan-out.
 */
export async function installVmListMock(
  page: Page,
  init: VmListMockInit = {},
): Promise<VmListMockCtx> {
  const ctx: VmListMockCtx = {
    servers: init.servers ?? populatedServers,
    failServers: init.failServers ?? false,
    delayMs: init.delayMs ?? 0,
    conflictIds: new Set(init.conflictIds ?? []),
    tagStatusById: new Map(
      Object.entries(init.tagStatusById ?? {}).map(([k, v]) => [k, Number(v)]),
    ),
    calls: { servers: [] },
    actions: [],
    deletes: [],
    tags: [],
  };

  await seedListCatalog(page);

  // Catch-alls registered FIRST (lowest precedence): any unmocked call 404s
  // instead of hanging against the dev server's nonexistent backend.
  await page.route("**/api/v1/**", (route) => fulfillJson(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => fulfillJson(route, {}, 404));

  // Sidebar count surfaces — succeed quietly so the shell has zero console errors.
  await page.route("**/api/v1/extension/volumes", (route) =>
    fulfillJson(route, { count: 0, volumes: [] }),
  );
  await page.route("**/api/v1/extension/volume_snapshots", (route) =>
    fulfillJson(route, { count: 0, volume_snapshots: [] }),
  );
  // The Instances list resolves its Flavor and Key Pair columns against the two
  // Nova catalogues (see `cross-link-dialogs.tsx`) and the skyline flavor-family
  // taxonomy. This fixture's project holds neither catalogue, so both answer
  // EMPTY rather than 404: an empty catalogue is the honest reading (the cells
  // stay plain text, without cross-links) and it keeps the console clean for
  // every `expect(errors).toHaveLength(0)` in the suite.
  await page.route("**/api/v1/setting/flavor_families", (route) =>
    fulfillJson(route, { key: "flavor_families", value: [] }),
  );
  await page.route("**/api/v1/query**", (route) =>
    fulfillJson(route, {
      status: "success",
      data: {
        resultType: "vector",
        result: [{ metric: {}, value: [1_718_900_000, "1"] as [number, string] }],
      },
    }),
  );

  // Servers READ — serves BOTH the table (`?limit=100`) and the sidebar count.
  await page.route(SERVERS_RE, async (route) => {
    ctx.calls.servers.push(route.request().url());
    if (ctx.delayMs) await sleep(ctx.delayMs);
    if (ctx.failServers) return fulfillJson(route, {}, 500);
    await fulfillJson(route, { servers: ctx.servers.map(withAz) });
  });

  // Nova WRITE proxy — POST /servers/{id}/action and DELETE /servers/{id}.
  // Region-agnostic. A conflict id → 409 (failed/danger). Everything else 202.
  await page.route("**/api/openstack/**/nova/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const path = new URL(req.url()).pathname;
    if (ctx.delayMs) await sleep(ctx.delayMs);

    // Single-tag add — PUT /servers/{id}/tags/{tag}. The tag is URL-encoded in
    // the path (Nova allows `/`, spaces, unicode). Idempotent: 201 (newly added)
    // / 204 (already present) with NO body. A conflict id → 409 (failed path).
    const tagMatch = path.match(/\/servers\/([^/]+)\/tags\/([^/]+)$/);
    if (method === "PUT" && tagMatch) {
      const id = decodeURIComponent(tagMatch[1]);
      const tag = decodeURIComponent(tagMatch[2]);
      ctx.tags.push({ id, tag });
      // Per-id failure: any non-2xx the spec assigns to this id
      // (403/404/409/…). Proves the partial-result path is GENERIC across any
      // non-2xx, not 409-specific. Wins over the legacy conflictIds shortcut.
      const forced = ctx.tagStatusById.get(id);
      if (forced && forced >= 400)
        return fulfillJson(route, novaErrorBody(forced), forced);
      if (ctx.conflictIds.has(id))
        return fulfillJson(
          route,
          { conflictingRequest: { message: "Instance is in a conflicting state." } },
          409,
        );
      return route.fulfill({ status: 201, body: "" });
    }

    const actionMatch = path.match(/\/servers\/([^/]+)\/action$/);
    if (method === "POST" && actionMatch) {
      const id = decodeURIComponent(actionMatch[1]);
      let action = "unknown";
      try {
        const body = req.postDataJSON() as Record<string, unknown> | null;
        if (body) action = Object.keys(body)[0] ?? "unknown";
      } catch {
        /* ignore */
      }
      ctx.actions.push({ id, action });
      if (ctx.conflictIds.has(id))
        return fulfillJson(
          route,
          { conflictingRequest: { message: "Instance is in a conflicting state." } },
          409,
        );
      return route.fulfill({ status: 202, body: "" });
    }

    const deleteMatch = path.match(/\/servers\/([^/]+)$/);
    if (method === "DELETE" && deleteMatch) {
      const id = decodeURIComponent(deleteMatch[1]);
      ctx.deletes.push(id);
      if (ctx.conflictIds.has(id))
        return fulfillJson(
          route,
          { conflictingRequest: { message: "Instance cannot be deleted now." } },
          409,
        );
      return route.fulfill({ status: 204, body: "" });
    }

    // The two catalogue reads the Flavor / Key Pair columns make — empty, per
    // the note above. `os-keypairs/{name}` is the per-name read the View dialog
    // fires, and it can only run for a name the (empty) list never offered.
    if (method === "GET" && path.endsWith("/flavors/detail")) {
      return fulfillJson(route, { flavors: [] });
    }
    if (method === "GET" && path.endsWith("/os-keypairs")) {
      return fulfillJson(route, { keypairs: [] });
    }

    // Any other Nova GET the row actions might trigger after invalidation.
    return fulfillJson(route, {}, 404);
  });

  return ctx;
}
