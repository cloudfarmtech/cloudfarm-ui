/**
 * Playwright route interception for the Secret Containers LIST screen
 * (`/secret-containers`). The endpoints it answers, matching the surface:
 *
 *   GET    /barbican/v1/containers/{id}  → the detail read (byte-identical shape)
 *   POST   /barbican/v1/containers/{id}/secrets   → add one reference
 *   DELETE /barbican/v1/containers/{id}/secrets   → remove one reference
 *   GET    /barbican/v1/containers       → the collection read, paged
 *   POST   /barbican/v1/containers       → create, one synchronous call
 *   DELETE /barbican/v1/containers/{id}  → delete, synchronous
 *   GET    /barbican/v1/secrets          → the candidates the create dialog picks from
 *
 * EVERY CREATE BODY IS CAPTURED (`ctx.calls.created`). The `secret_ref` a
 * container points at must be echoed back EXACTLY as the secrets read returned
 * it — Barbican checks it against its own configured base URL, and `REF_HOST`
 * here is deliberately not the app's origin for that reason. A dialog that
 * rebuilt the ref from an id would pass every assertion about the visible form
 * and still be rejected by Barbican, so the captured body is what proves it.
 *
 * As with `mock-key-manager`, the rows carry NO `id` field — Barbican carries
 * none, and every identity is parsed out of `container_ref` — and the
 * ref host is deliberately not the app's origin.
 *
 * One fixture row is a `certificate` container holding a SINGLE secret. That is
 * not a typo: Barbican requires two at creation, then silently drops a
 * reference when its secret is deleted and leaves the container ACTIVE. It is
 * the state the Secrets column exists to make visible.
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";
export const SESSION_PROJECT_ID = "proj-a-0001";

const REF_HOST = "https://kms-internal.example.net:9311";

export interface MockSecretRef {
  name: string | null;
  secret_ref: string;
}

export interface MockContainer {
  container_ref: string;
  name: string | null;
  status: string;
  type: string | null;
  created: string;
  updated: string;
  creator_id: string | null;
  secret_refs: MockSecretRef[];
  consumers: unknown[];
}

export const CONT = {
  tls: "lb-prod-tls",
  rsa: "app-signing-pair",
  /** The certificate container that lost a secret — still ACTIVE, count 1. */
  gutted: "edge-tls-degraded",
  namelessShort: "a0000003",
} as const;

export const CONTAINER_IDS = {
  tls: "a0000001-1111-4222-8333-444444444441",
  rsa: "a0000002-1111-4222-8333-444444444442",
  gutted: "5c0a91e2-11bd-4c33-9a77-3e5b6d0f2a41",
  nameless: "a0000003-1111-4222-8333-444444444443",
} as const;

const cref = (id: string) => `${REF_HOST}/v1/containers/${id}`;
const sref = (n: string) => ({ name: n, secret_ref: `${REF_HOST}/v1/secrets/${n}-uuid` });

export function defaultContainers(): MockContainer[] {
  return [
    {
      container_ref: cref(CONTAINER_IDS.tls),
      name: CONT.tls,
      status: "ACTIVE",
      type: "certificate",
      created: "2025-04-15T09:30:00",
      updated: "2025-04-15T09:30:00",
      creator_id: "00000000111142228333444444444444",
      secret_refs: [sref("certificate"), sref("private_key")],
      consumers: [],
    },
    {
      container_ref: cref(CONTAINER_IDS.rsa),
      name: CONT.rsa,
      status: "ACTIVE",
      type: "rsa",
      created: "2025-03-15T09:30:00",
      updated: "2025-03-15T09:30:00",
      creator_id: "00000000111142228333444444444444",
      secret_refs: [sref("public_key"), sref("private_key")],
      consumers: [],
    },
    {
      container_ref: cref(CONTAINER_IDS.gutted),
      name: CONT.gutted,
      // ACTIVE despite being incomplete — the whole point of this row.
      status: "ACTIVE",
      type: "certificate",
      created: "2025-02-15T09:30:00",
      updated: "2025-02-15T09:30:00",
      creator_id: "00000000111142228333444444444444",
      secret_refs: [sref("private_key")],
      consumers: [],
    },
    {
      container_ref: cref(CONTAINER_IDS.nameless),
      name: null,
      status: "ACTIVE",
      type: "generic",
      created: "2025-01-15T09:30:00",
      updated: "2025-01-15T09:30:00",
      creator_id: "00000000111142228333444444444444",
      secret_refs: [],
      consumers: [],
    },
  ];
}

/** Ids for the detail-page fixtures below. */
export const DETAIL_IDS = {
  /** Generic: two references, both resolvable. Membership editable. */
  editable: "4c1a7f92-3d5e-4b08-9a71-2e6f8c0d41b7",
  /** Generic: one resolvable reference and one that is not — the EXPIRED case,
   *  which keeps its reference where a deletion would have removed it. */
  stale: "8b2e6f14-7a09-4c62-bd31-5f0a93c27e48",
  /** Generic with exactly one reference — the Remove floor. */
  lone: "d3f0a825-64c1-4e97-8a52-b109e7d43c60",
  /** Certificate: membership is not editable at all. */
  typed: "e91c4b73-2d68-4f05-9c14-6a37b8e05d92",
} as const;

/** A reference pointing at a secret `defaultPickableSecrets()` really holds, so
 *  the detail page's join resolves it. The list fixtures above deliberately use
 *  synthetic ids and would all read as unresolved. */
const realRef = (name: string | null, secretId: string) => ({
  name,
  secret_ref: `${REF_HOST}/v1/secrets/${secretId}`,
});

const S = {
  passphrase: "2f41db01-0000-4000-8000-000000000001",
  rsaPrivate: "7a03aa02-0000-4000-8000-000000000002",
  cert: "c18bcc05-0000-4000-8000-000000000005",
  nameless: "5d92cc03-0000-4000-8000-000000000003",
  /** Held by no secret in the store — the unresolvable reference. */
  gone: "af41d7c9-3b28-4e60-9d15-7c0a2f6b84e3",
} as const;

export function detailContainers(): MockContainer[] {
  const base = {
    status: "ACTIVE",
    created: "2025-01-15T09:30:00",
    updated: "2025-02-15T09:30:00",
    creator_id: "00000000111142228333444444444444",
    consumers: [],
  };
  return [
    {
      ...base,
      container_ref: cref(DETAIL_IDS.editable),
      name: "app-prod-credentials",
      type: "generic",
      secret_refs: [
        realRef("passphrase", S.passphrase),
        realRef("signing-key", S.rsaPrivate),
      ],
    },
    {
      ...base,
      container_ref: cref(DETAIL_IDS.stale),
      name: "half-resolvable",
      type: "generic",
      secret_refs: [realRef("passphrase", S.passphrase), realRef("signing-key", S.gone)],
    },
    {
      ...base,
      container_ref: cref(DETAIL_IDS.lone),
      name: "one-and-only",
      type: "generic",
      // An unnamed reference, which Barbican allows on a lone member.
      secret_refs: [realRef(null, S.nameless)],
    },
    {
      ...base,
      container_ref: cref(DETAIL_IDS.typed),
      name: "shop-tls-bundle",
      type: "certificate",
      secret_refs: [realRef("certificate", S.cert), realRef("private_key", S.rsaPrivate)],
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

/** A secret the create dialog can point a reference at. Minimal — this fixture
 *  needs only what `SecretRefPicker` reads. */
export interface MockPickableSecret {
  secret_ref: string;
  name: string | null;
  status: string;
  secret_type: string | null;
  algorithm: null;
  bit_length: null;
  mode: null;
  expiration: null;
  created: string;
  updated: string;
  creator_id: string;
}

/** Named handles for the pickable secrets, so specs never hardcode a string. */
export const PICK = {
  passphrase: "db-passphrase",
  rsaPrivate: "edge-rsa-private",
  rsaPublic: "edge-rsa-public",
  cert: "shop.example.com",
  /** Nullable and non-unique: a nameless secret must still be pickable. */
  namelessId: "5d92cc03-0000-4000-8000-000000000003",
} as const;

export function defaultPickableSecrets(): MockPickableSecret[] {
  const mk = (id: string, name: string | null, type: string): MockPickableSecret => ({
    secret_ref: `${REF_HOST}/v1/secrets/${id}`,
    name,
    status: "ACTIVE",
    secret_type: type,
    algorithm: null,
    bit_length: null,
    mode: null,
    expiration: null,
    // Naive, exactly as Barbican emits them.
    created: "2025-01-15T09:30:00",
    updated: "2025-01-15T09:30:00",
    creator_id: "00000000111142228333444444444444",
  });
  return [
    mk("2f41db01-0000-4000-8000-000000000001", PICK.passphrase, "passphrase"),
    mk("7a03aa02-0000-4000-8000-000000000002", PICK.rsaPrivate, "private"),
    mk("9b57bb04-0000-4000-8000-000000000004", PICK.rsaPublic, "public"),
    mk("c18bcc05-0000-4000-8000-000000000005", PICK.cert, "certificate"),
    mk(PICK.namelessId, null, "opaque"),
  ];
}

export interface ContainersMockInit {
  containers?: MockContainer[];
  /** `[]` drives the dialog's no-secrets state. */
  secrets?: MockPickableSecret[];
  /** Fails the secrets read, so the pickers report their own load failure. */
  secretsFail?: { status: number; body: unknown };
  /** Fails `POST /v1/containers`. */
  createFails?: { status: number; body: unknown };
  /** Fails the detail read, per container id. */
  getFails?: Record<string, { status: number; body: unknown }>;
  /** Fails `POST`/`DELETE` on `{id}/secrets`. */
  membershipFails?: { status: number; body: unknown };
  region?: string;
  sessionProjectId?: string;
  delayMs?: number;
  fail?: { status: number; body: unknown };
  noBarbican?: boolean;
  deleteFails?: Record<string, { status: number; body: unknown }>;
}

async function seedListEnv(page: Page, opts: ContainersMockInit) {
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
    [region, projectId, drop] as const,
  );
}

async function installShellStubs(page: Page) {
  await page.route("**/api/v1/extension/servers**", (route) => json(route, { servers: [] }));
  await page.route("**/api/v1/extension/volumes", (route) => json(route, { count: 0, volumes: [] }));
  await page.route("**/api/v1/extension/volume_snapshots", (route) =>
    json(route, { count: 0, volume_snapshots: [] }),
  );
  await page.route("**/api/v1/contrib/regions", (route) => json(route, [REGION]));
  await page.route("**/api/v1/query**", (route) =>
    json(route, {
      status: "success",
      data: { resultType: "vector", result: [{ metric: {}, value: [1_718_900_000, "1"] as [number, string] }] },
    }),
  );
}

export interface ContainersMockCtx {
  containers: MockContainer[];
  secrets: MockPickableSecret[];
  calls: {
    list: number;
    deleted: string[];
    /** Every `POST /v1/containers` body, verbatim. */
    created: Record<string, unknown>[];
    /** Every `POST .../{id}/secrets` body — proves the ref goes out verbatim. */
    added: Record<string, unknown>[];
    /** Every `DELETE .../{id}/secrets` body. The route is addressed by BODY,
     *  not by a path segment. */
    removed: Record<string, unknown>[];
  };
  listQueries: string[];
}

/** The id the mock hands back from a successful create. */
export const CREATED_CONTAINER_ID = "e4d7a1b2-0000-4000-8000-0000000000ff";

export async function installSecretContainersMock(
  page: Page,
  init: ContainersMockInit = {},
): Promise<ContainersMockCtx> {
  const ctx: ContainersMockCtx = {
    containers: init.containers ?? defaultContainers(),
    secrets: init.secrets ?? defaultPickableSecrets(),
    calls: { list: 0, deleted: [], created: [], added: [], removed: [] },
    listQueries: [],
  };

  await seedListEnv(page, init);
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 200));
  await installShellStubs(page);

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;

    if (!/\/barbican\/v1\//.test(path)) return json(route, {}, 200);

    if (req.method() === "GET" && path.endsWith("/containers")) {
      ctx.calls.list++;
      ctx.listQueries.push(url.search);
      if (init.delayMs) await sleep(init.delayMs);
      if (init.fail) return json(route, init.fail.body, init.fail.status);
      return json(route, { containers: ctx.containers, total: ctx.containers.length });
    }

    if (req.method() === "GET" && path.endsWith("/secrets")) {
      if (init.delayMs) await sleep(init.delayMs);
      if (init.secretsFail) return json(route, init.secretsFail.body, init.secretsFail.status);
      return json(route, { secrets: ctx.secrets, total: ctx.secrets.length });
    }

    if (req.method() === "POST" && path.endsWith("/containers")) {
      ctx.calls.created.push(JSON.parse(req.postData() ?? "{}") as Record<string, unknown>);
      if (init.createFails) return json(route, init.createFails.body, init.createFails.status);
      // The 201 body carries `container_ref` and nothing else.
      return json(route, { container_ref: cref(CREATED_CONTAINER_ID) }, 201);
    }

    const member = /\/containers\/([^/]+)\/secrets$/.exec(path);
    if (member && (req.method() === "POST" || req.method() === "DELETE")) {
      const body = JSON.parse(req.postData() ?? "{}") as Record<string, unknown>;
      if (init.membershipFails) {
        return json(route, init.membershipFails.body, init.membershipFails.status);
      }
      const cid = decodeURIComponent(member[1]);
      const target = ctx.containers.find((c) => c.container_ref.endsWith(`/${cid}`));
      if (req.method() === "POST") {
        ctx.calls.added.push(body);
        target?.secret_refs.push({
          name: (body.name as string) ?? null,
          secret_ref: body.secret_ref as string,
        });
        return json(route, { container_ref: cref(cid) }, 201);
      }
      ctx.calls.removed.push(body);
      if (target) {
        target.secret_refs = target.secret_refs.filter(
          (r) => !(r.secret_ref === body.secret_ref && (r.name ?? null) === ((body.name as string) ?? null)),
        );
      }
      return route.fulfill({ status: 204, body: "" });
    }

    const one = /\/containers\/([^/]+)$/.exec(path);
    if (req.method() === "GET" && one) {
      const cid = decodeURIComponent(one[1]);
      const failure = init.getFails?.[cid];
      if (failure) return json(route, failure.body, failure.status);
      if (init.delayMs) await sleep(init.delayMs);
      const hit = ctx.containers.find((c) => c.container_ref.endsWith(`/${cid}`));
      if (!hit) {
        return json(route, { code: 404, title: "Not Found", description: "Secrets container not found." }, 404);
      }
      return json(route, hit);
    }

    const del = /\/containers\/([^/]+)$/.exec(path);
    if (req.method() === "DELETE" && del) {
      const id = decodeURIComponent(del[1]);
      const failure = init.deleteFails?.[id];
      if (failure) return json(route, failure.body, failure.status);
      ctx.calls.deleted.push(id);
      ctx.containers = ctx.containers.filter((c) => !c.container_ref.endsWith(`/${id}`));
      return route.fulfill({ status: 204, body: "" });
    }

    return json(route, {}, 200);
  });

  return ctx;
}
