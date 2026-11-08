/**
 * Playwright route interception for the Key Manager screen (`/key-manager`).
 * Three endpoints, because the surface has exactly three calls:
 *
 *   GET    /barbican/v1/secrets       → the collection read, paged
 *   POST   /barbican/v1/secrets       → create, one call with the payload inline
 *   DELETE /barbican/v1/secrets/{id}  → delete, synchronous
 *
 * EVERY CREATE BODY IS CAPTURED (`ctx.calls.created`), and that is not a
 * convenience. The captured body is the only proof the create wire shape is
 * right, and the spec asserts it key by key.
 *
 * The fixture rows mirror the Barbican wire shape key-for-key, and that
 * matters more here than on most screens: the payload carries **no `id` field
 * at all**, only a `secret_ref` URL pointing at Barbican's own host and port.
 * Inventing an `id` in the fixture would let a broken `secretId()` parse pass
 * every E2E while the real list rendered rows that could not be selected or
 * deleted.
 *
 * `SECRET_REF_HOST` is deliberately NOT the app's origin, for the same reason.
 *
 * Barbican emits NAIVE datetimes (no `Z`) — `toUtcDate`, never `new Date`.
 * The fixture keeps that shape so the date cells exercise the real parse path.
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";
export const SESSION_PROJECT_ID = "proj-a-0001";

/** Barbican's own endpoint — a different host and port from the app's origin,
 *  exactly as the service reports it. */
const SECRET_REF_HOST = "https://kms-internal.example.net:9311";

export interface MockSecret {
  secret_ref: string;
  name: string | null;
  status: string;
  secret_type: string | null;
  algorithm: string | null;
  bit_length: number | null;
  mode: string | null;
  expiration: string | null;
  created: string;
  updated: string;
  creator_id: string | null;
  /** Present only once a payload has been stored — omitted (never `null`)
   *  on every fixture row unless a spec opts in, matching the wire shape. */
  content_types?: Record<string, string>;
}

/** A container reference, for the `/key-manager/[id]` "Used in containers"
 *  section. Deliberately minimal (not the full `mock-secret-containers.ts`
 *  shape) — this fixture only needs enough to prove the id-match works. */
export interface MockKmContainer {
  container_ref: string;
  name: string | null;
  status: string;
  type: string | null;
  created: string;
  updated: string;
  creator_id: string | null;
  secret_refs: { name: string | null; secret_ref: string }[];
  consumers: unknown[];
}

/** One entry from `GET /v1/secrets/{id}/consumers`. */
export interface MockConsumer {
  service: string;
  resource_type: string;
  resource_id: string;
  status: string;
  created: string;
  updated: string;
}

/** Named handles for the fixture rows, so specs never hardcode a string. */
export const SEC = {
  tls: "lb-prod-tls",
  passphrase: "db-backup-passphrase",
  signing: "app-signing-key",
  /** The nameless secret — its Name cell and its confirm gate both show the
   *  SHORT id, the first eight hex characters, unbroken. */
  namelessId: "3ad81f60-90cc-4f11-8e2b-77d4a1c6e005",
  namelessShort: "3ad81f60",
} as const;

export const SECRET_IDS = {
  tls: "00000000-1111-4222-8333-444444444441",
  passphrase: "1c9f2a44-6b31-4a2e-9d77-2f0c5b8e1a90",
  signing: "7e21c0b9-4d55-4c8a-b3f1-90ab12cd34ef",
  nameless: SEC.namelessId,
} as const;

const ref = (id: string) => `${SECRET_REF_HOST}/v1/secrets/${id}`;

export function defaultSecrets(): MockSecret[] {
  return [
    {
      secret_ref: ref(SECRET_IDS.tls),
      name: SEC.tls,
      status: "ACTIVE",
      secret_type: "certificate",
      algorithm: null,
      bit_length: null,
      mode: null,
      // Barbican only ever returns a FUTURE expiration — an expired secret is
      // filtered out of every query.
      expiration: "2030-01-01T00:00:00",
      created: "2025-01-15T09:30:00",
      updated: "2025-01-15T09:30:00",
      creator_id: "00000000-1111-4222-8333-444444444444",
    },
    {
      secret_ref: ref(SECRET_IDS.passphrase),
      name: SEC.passphrase,
      status: "ACTIVE",
      secret_type: "passphrase",
      algorithm: "aes",
      bit_length: 256,
      mode: "cbc",
      expiration: null,
      created: "2025-01-10T11:00:00",
      updated: "2025-01-10T11:00:00",
      creator_id: "00000000-1111-4222-8333-444444444444",
    },
    {
      secret_ref: ref(SECRET_IDS.signing),
      name: SEC.signing,
      status: "ACTIVE",
      secret_type: "private",
      algorithm: "rsa",
      // 4096 next to 256 above is the pair that catches a string sort on the
      // Bit Length column ("256" > "4096" lexicographically).
      bit_length: 4096,
      mode: null,
      expiration: null,
      created: "2025-01-05T09:00:00",
      updated: "2025-01-05T09:00:00",
      creator_id: "00000000-1111-4222-8333-444444444444",
    },
    {
      secret_ref: ref(SECRET_IDS.nameless),
      // Barbican requires no name. This row is the reason the Name cell and
      // the delete gate both need an id fallback.
      name: null,
      status: "ACTIVE",
      secret_type: "opaque",
      algorithm: null,
      bit_length: null,
      mode: null,
      expiration: null,
      created: "2025-01-02T08:00:00",
      updated: "2025-01-02T08:00:00",
      creator_id: "00000000-1111-4222-8333-444444444444",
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

export interface KeyManagerMockInit {
  secrets?: MockSecret[];
  region?: string;
  sessionProjectId?: string;
  /** Delay (ms) before the collection read resolves — drives the loading state. */
  delayMs?: number;
  /** Collection read fails — drives the list load-error state. */
  fail?: { status: number; body: unknown };
  /** Drop Barbican from the catalog — drives the non-retryable `unavailable`
   *  state, which `hasService("barbican")` (not the error shape) selects. */
  noBarbican?: boolean;
  /** Per-id delete failures, keyed by secret id → the Barbican fault body.
   *  Drives the bulk partial-success path and the verbatim-fault assertion. */
  deleteFails?: Record<string, { status: number; body: unknown }>;
  /** Create fails with this fault instead of storing the secret. */
  createFails?: { status: number; body: unknown };
  /** `/key-manager/[id]` — the get-one read fails instead of returning the
   *  matched secret. Drives the detail page's load-error state (distinct
   *  from a 404, which is driven by requesting an id absent from `secrets`). */
  getSecretFails?: { status: number; body: unknown };
  /** `/key-manager/[id]` — the containers collection behind "Used in
   *  containers". Defaults to none, so every secret reads as unreferenced. */
  containers?: MockKmContainer[];
  /** `/key-manager/[id]` — the containers read fails. Drives the section's
   *  own independent error state. */
  containersFail?: { status: number; body: unknown };
  /** `/key-manager/[id]` — per-secret consumers, keyed by secret id. Absent
   *  or empty for an id → the Consumers section stays hidden. */
  consumersById?: Record<string, MockConsumer[]>;
  /** `/key-manager/[id]` — the consumers read fails for every secret. */
  consumersFail?: { status: number; body: unknown };
}

/** The id a created secret is given, so a spec can assert the row that
 *  appears. Fixed rather than random: a mock must be reproducible. */
export const CREATED_SECRET_ID = "5f0e8c31-77aa-4b19-9c02-6de4a1b2c3d4"; // gitleaks:allow — fixed mock Barbican secret id (a UUID), not a payload

async function seedListEnv(page: Page, opts: KeyManagerMockInit) {
  const region = opts.region ?? REGION;
  const projectId = opts.sessionProjectId ?? SESSION_PROJECT_ID;
  const drop = !!opts.noBarbican;
  await page.addInitScript(
    ([r, pid, dropBarbican]) => {
      const base = `/api/openstack/${r}`;
      window.localStorage.setItem("cloudfarm.region", r as string);
      const catalog: Record<string, string> = {
        nova: `${base}/nova`,
        glance: `${base}/glance`,
        neutron: `${base}/neutron`,
        cinder: `${base}/cinder`,
        keystone: `${base}/keystone`,
      };
      if (!dropBarbican) catalog.barbican = `${base}/barbican`;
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
    [region, projectId, drop] as const,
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

export interface KeyManagerMockCtx {
  secrets: MockSecret[];
  calls: {
    list: number;
    deleted: string[];
    /** Every `POST /v1/secrets` body, verbatim. The create path is not exercised
     *  against a live service, so this is the wire-shape evidence. */
    created: Array<Record<string, unknown>>;
  };
  /** The raw query string of every collection read, so a spec can assert that
   *  we asked for a real page size and an explicit sort. */
  listQueries: string[];
}

export async function installKeyManagerMock(
  page: Page,
  init: KeyManagerMockInit = {},
): Promise<KeyManagerMockCtx> {
  const ctx: KeyManagerMockCtx = {
    secrets: init.secrets ?? defaultSecrets(),
    calls: { list: 0, deleted: [], created: [] },
    listQueries: [],
  };

  await seedListEnv(page, init);

  // Quiet catch-alls first (later, more-specific routes win in Playwright).
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 200));
  await installShellStubs(page);

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;

    if (!/\/barbican\/v1\//.test(path)) return json(route, {}, 200);

    if (req.method() === "GET" && path.endsWith("/secrets")) {
      ctx.calls.list++;
      ctx.listQueries.push(url.search);
      if (init.delayMs) await sleep(init.delayMs);
      if (init.fail) return json(route, init.fail.body, init.fail.status);
      // Single page: four rows is far under the 100 we request, so no `next` is
      // emitted and `listSecrets()` stops after one call. The paging loop
      // itself is unit-tested in `barbican.test.ts`.
      return json(route, { secrets: ctx.secrets, total: ctx.secrets.length });
    }

    if (req.method() === "POST" && path.endsWith("/secrets")) {
      ctx.calls.created.push((req.postDataJSON() ?? {}) as Record<string, unknown>);
      if (init.createFails) return json(route, init.createFails.body, init.createFails.status);
      const body = (req.postDataJSON() ?? {}) as Record<string, unknown>;
      // The 201 carries `secret_ref` and NOTHING else — no id, no name,
      // no status. A fixture that returned more would let a broken parse pass.
      ctx.secrets = [
        {
          secret_ref: ref(CREATED_SECRET_ID),
          name: typeof body.name === "string" ? body.name : null,
          // Barbican sets ACTIVE unconditionally at construction, even for a
          // secret whose payload has not been stored.
          status: "ACTIVE",
          secret_type: typeof body.secret_type === "string" ? body.secret_type : "opaque",
          algorithm: typeof body.algorithm === "string" ? body.algorithm : null,
          bit_length: typeof body.bit_length === "number" ? body.bit_length : null,
          mode: typeof body.mode === "string" ? body.mode : null,
          // Read back NAIVE, with the trailing `Z` dropped — the shape that
          // makes `toUtcDate` load-bearing on every date cell.
          expiration:
            typeof body.expiration === "string" ? body.expiration.replace(/Z$/, "") : null,
          created: "2025-01-20T10:00:00",
          updated: "2025-01-20T10:00:00",
          creator_id: "00000000-1111-4222-8333-444444444444",
        },
        ...ctx.secrets,
      ];
      return json(route, { secret_ref: ref(CREATED_SECRET_ID) }, 201);
    }

    if (req.method() === "GET" && path.endsWith("/containers")) {
      if (init.containersFail) return json(route, init.containersFail.body, init.containersFail.status);
      const containers = init.containers ?? [];
      return json(route, { containers, total: containers.length });
    }

    const consumersMatch = /\/secrets\/([^/]+)\/consumers$/.exec(path);
    if (req.method() === "GET" && consumersMatch) {
      if (init.consumersFail) return json(route, init.consumersFail.body, init.consumersFail.status);
      const id = decodeURIComponent(consumersMatch[1]);
      const consumers = init.consumersById?.[id] ?? [];
      return json(route, { consumers, total: consumers.length });
    }

    const getOne = /\/secrets\/([^/]+)$/.exec(path);
    if (req.method() === "GET" && getOne) {
      if (init.getSecretFails) return json(route, init.getSecretFails.body, init.getSecretFails.status);
      const id = decodeURIComponent(getOne[1]);
      const found = ctx.secrets.find((s) => s.secret_ref.endsWith(`/${id}`));
      if (!found) {
        return json(
          route,
          { code: 404, title: "Not Found", description: "Not Found. Provided secret id is invalid." },
          404,
        );
      }
      return json(route, found);
    }

    const del = /\/secrets\/([^/]+)$/.exec(path);
    if (req.method() === "DELETE" && del) {
      const id = decodeURIComponent(del[1]);
      const failure = init.deleteFails?.[id];
      if (failure) return json(route, failure.body, failure.status);
      ctx.calls.deleted.push(id);
      // Barbican's delete is SYNCHRONOUS — the row is gone from the very next
      // read, with no intermediate state. The fixture mutates in place so the
      // post-mutation refetch reflects it.
      ctx.secrets = ctx.secrets.filter((s) => !s.secret_ref.endsWith(`/${id}`));
      return route.fulfill({ status: 204, body: "" });
    }

    return json(route, {}, 200);
  });

  return ctx;
}
