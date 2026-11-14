/**
 * Playwright route interception for the Key Pairs (Nova) section — LIST + the
 * four dialogs (Create two-phase reveal / Import / View / Delete + bulk
 * partial-result).
 *
 * Mirrors `mock-floating-ips.ts`. The Key Pairs screen reads/writes DIRECT to
 * Nova through the OpenStack proxy (`/api/openstack/<region>/nova/v2.1/os-keypairs`
 * + X-Auth-Token + `X-OpenStack-Nova-API-Version: 2.79`). There is NO skyline
 * `/extension/*` surface for key pairs, so this fixture intercepts the Nova proxy
 * only and leaves the sidebar-count surfaces as quiet stubs.
 *
 * Nova wire shapes (microversion 2.79), mocked exactly:
 *
 *   GET    /os-keypairs            → 200 { keypairs: [ { keypair: { name,
 *                                     public_key, fingerprint, type } } ] }
 *                                     (ONLY those 4 fields on the list — no
 *                                     created_at, no user_id)
 *   POST   /os-keypairs  (generate, body { keypair: { name, type } }, NO
 *                          public_key)        → 201 { keypair: { name, type,
 *                          fingerprint, public_key, private_key, user_id } }
 *                          (private_key returned ONCE here only)
 *   POST   /os-keypairs  (import,   body { keypair: { name, public_key, type } })
 *                                            → 201 { keypair } WITHOUT private_key
 *   DELETE /os-keypairs/{name}     → 204 empty body (name is the path id;
 *                          URL-decode before matching; spaces URL-encoded)
 *
 *   Errors (wire `{ "<faultName>": { code, message } }`, surfaced VERBATIM):
 *     409 collision    { conflictingRequest: { code:409, message:"Key pair
 *                        'NAME' already exists." } }
 *     400 bad key      { badRequest: { code:400, message:"Keypair data is
 *                        invalid: failed to generate fingerprint" } }
 *     403 quota        { forbidden: { code:403, message:"Quota exceeded, too
 *                        many key pairs." } }
 *     404 delete miss  { itemNotFound: { code:404, message:"Keypair NAME not
 *                        found for user 6f70656e..." } }
 *
 *   No batch delete — bulk fans out one DELETE per name (mocked per-name so
 *   partial success is real). Create is 201 (not 200); delete is 204 (not 202)
 *   with no JSON body; private_key NEVER on import/list; keypairs are immutable
 *   (no PATCH route — none is mocked).
 */
import type { Page, Route } from "@playwright/test";

import { quietUnmodeledOpenstack } from "./mock-openstack-quiet";

const REGION = "eu1";

/* ---------------------------------- types --------------------------------- */

export type KpType = "ssh" | "x509";

/** Nova key-pair LIST wire shape — EXACTLY the 4 fields MV 2.79 returns. */
export interface MockKeypair {
  name: string;
  public_key: string;
  fingerprint: string;
  type: KpType;
}

/* --------------------------- one-time private key ------------------------- */
// The PEM Nova returns ONCE from server-side generation (POST without
// public_key). Carries a unique marker line so the reveal mono block + the
// downloaded .pem can be asserted byte-for-byte. NEVER appears on import/list.

export const GENERATED_PRIVATE_KEY = [
  "-----BEGIN RSA PRIVATE KEY-----",
  "MIIEowIBAAKCAQEAuKPm__E2E_KEYPAIR_REVEAL_MARKER__9z3kQ0bH5iL8mN3qT",
  "6wY1uC4vE7rA0jD2fG5hI8kB3lO6pS9xZaQ7wE2rT4yU6iO8pA1sD3fG5hJ7kL9zX",
  "0cV2bN4mQ6wE8rT0yU2iO4pA6sD8fG5hJ9kL1zX3cV5bN7mQ9wE1rT3yU5iO7pA9s",
  "D1fG3hJ5kL7zX9cV1bN3mAgMBAAECggEAB2pK9Vr5xQ8nW3yU0aJ6oRtZ1cM4dF7g",
  "P2eK9sX0bH5iL8mN3qT6wY1uC4vE7rA0jD2fG5hI8kB3lO6pS9xZaQ7wE2rT4yU6i",
  "-----END RSA PRIVATE KEY-----", // gitleaks:allow — embeds the literal "__E2E_KEYPAIR_REVEAL_MARKER__" marker, structurally not a real key
].join("\n");

/** The public key Nova echoes back on a generated key pair. */
export const GENERATED_PUBLIC_KEY =
  "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC4o+Z_GEN_PUB_KEY_b2pK9Vr5xQ8nW3yU0aJ6oRtZ1cM4dF7gP2eK9sX0bH generated@example.test";

/* -------------------------- Nova fault bodies ----------------------------- */
// Single-key envelope keyed by the fault class — `serviceErrorMessage` reads
// `{ message, code }` from it and the dialogs surface `message` (+ "(HTTP n)").

export function conflict409(name: string) {
  return {
    status: 409,
    body: { conflictingRequest: { code: 409, message: `Key pair '${name}' already exists.` } },
  } as const;
}
export const BAD_KEY_400 = {
  status: 400,
  body: {
    badRequest: { code: 400, message: "Keypair data is invalid: failed to generate fingerprint" },
  },
} as const;
export const QUOTA_403 = {
  status: 403,
  body: { forbidden: { code: 403, message: "Quota exceeded, too many key pairs." } },
} as const;
export function notFound404(name: string) {
  return {
    status: 404,
    body: {
      itemNotFound: {
        code: 404,
        message: `Keypair ${name} not found for user 6f70656e737461636b2d75736572.`,
      },
    },
  } as const;
}

/* ------------------------------ list fixtures ----------------------------- */

const PUB_RSA =
  "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQDb2pK9Vr5xQ8nW3yU0aJ6oRtZ1cM4dF7gP2eK9sX0bH5iL8mN3qT6wY1uC4vE7rA0jD2fG5hI8kB3lO6pS9xZ ci@example.test";
const PUB_ED =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIH7Qm0r2vL9pXcWb3y8eK0sQn4tZ1aRjUo6mC2dF5gP deploy@example.test";
const PUB_CERT = [
  "-----BEGIN CERTIFICATE-----",
  "MIIDXTCCAkWgAwIBAgIJAKL0UG+0a1B2MA0GCSqGSIb3DQEBCwUAMEUxCzAJBgNV",
  "BAYTAlVTMRMwEQYDVQQIDApDYWxpZm9ybmlhMSEwHwYDVQQKDBhJbnRlcm5ldCBX",
  "-----END CERTIFICATE-----",
].join("\n");

/** Names used across the lifecycle / bulk specs. */
export const KP = {
  alpha: "alpha-key", // ssh
  beta: "beta-key", // ssh — the bulk 404 target
  gamma: "gamma-cert", // x509
} as const;

/**
 * Three key pairs spanning the presentation matrix: two SSH + one X.509. Only
 * the 4 list fields are present (no created_at, no user_id), exactly as MV 2.79
 * returns on the LIST.
 */
export function defaultKeypairs(): MockKeypair[] {
  return [
    {
      name: KP.alpha,
      public_key: PUB_ED,
      fingerprint: "3a:bf:9c:7e:1d:42:08:b5:6c:e9:af:30:71:2c:84:dd",
      type: "ssh",
    },
    {
      name: KP.beta,
      public_key: PUB_RSA,
      fingerprint: "7e:11:a0:3d:5f:82:c4:96:0b:dd:21:48:6a:9c:e3:07",
      type: "ssh",
    },
    {
      name: KP.gamma,
      public_key: PUB_CERT,
      fingerprint: "b1:77:0c:42:9d:3e:56:a8:14:f0:2b:6d:88:31:c9:55",
      type: "x509",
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
function innerKeypair(route: Route): Record<string, unknown> {
  try {
    const parsed = JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>;
    return (parsed.keypair as Record<string, unknown>) ?? {};
  } catch {
    return {};
  }
}

/**
 * Seed the service catalog + session snapshot (mirrors
 * `seedFipsEnv`) so `serviceBase("nova")` resolves the Nova proxy base and
 * `useScope()` resolves the active project + region.
 */
export async function seedKeypairsEnv(page: Page, admin = false, region = REGION) {
  await page.addInitScript(
    ([r, isAdmin]) => {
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
        roles: isAdmin ? ["member", "admin"] : ["member"],
      };
      window.sessionStorage.setItem("cloudfarm.session", JSON.stringify(session));
    },
    [region, admin] as const,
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

/* --------------------------------- harness -------------------------------- */

export interface KeypairsMockCtx {
  keypairs: MockKeypair[];
  delayMs: number;
  admin: boolean;
  fail: {
    /** When set, the LIST GET returns this HTTP status (error-state test). */
    listStatus: number | null;
    /** Names whose CREATE (generate) POST returns 409 collision. */
    collide: Set<string>;
    /** Names whose IMPORT POST returns 400 bad-key. */
    badImport: Set<string>;
    /** Names whose CREATE/IMPORT POST returns 403 quota. */
    quota: Set<string>;
    /** Names whose DELETE returns 404 itemNotFound (bulk partial / single miss). */
    deleteMiss: Set<string>;
  };
  calls: {
    list: number;
    /** Bodies of generate POSTs (no public_key). */
    createPost: Array<Record<string, unknown>>;
    /** Bodies of import POSTs (with public_key). */
    importPost: Array<Record<string, unknown>>;
    /** Names (URL-decoded) hit by DELETE, in order. */
    deletes: string[];
  };
}

export interface KeypairsMockInit {
  keypairs?: MockKeypair[];
  delayMs?: number;
  admin?: boolean;
  fail?: {
    listStatus?: number | null;
    collide?: Set<string>;
    badImport?: Set<string>;
    quota?: Set<string>;
    deleteMiss?: Set<string>;
  };
}

let genSeq = 0;
function nextFingerprint(): string {
  genSeq += 1;
  const h = (genSeq * 17).toString(16).padStart(2, "0");
  return `aa:bb:cc:${h}:11:22:33:44:55:66:77:88:99:00:${h}:ff`;
}

export async function installKeypairsMock(
  page: Page,
  init: KeypairsMockInit = {},
): Promise<KeypairsMockCtx> {
  genSeq = 0;
  const ctx: KeypairsMockCtx = {
    keypairs: init.keypairs ?? defaultKeypairs(),
    delayMs: init.delayMs ?? 0,
    admin: init.admin ?? false,
    fail: {
      listStatus: init.fail?.listStatus ?? null,
      collide: init.fail?.collide ?? new Set<string>(),
      badImport: init.fail?.badImport ?? new Set<string>(),
      quota: init.fail?.quota ?? new Set<string>(),
      deleteMiss: init.fail?.deleteMiss ?? new Set<string>(),
    },
    calls: { list: 0, createPost: [], importPost: [], deletes: [] },
  };

  await seedKeypairsEnv(page, ctx.admin);

  // Quiet catch-alls first (later, more-specific routes win in Playwright).
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => quietUnmodeledOpenstack(route));
  await installShellStubs(page);

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;

    // Only the Nova os-keypairs surface is modeled here.
    if (!path.includes("/nova/")) return quietUnmodeledOpenstack(route);

    /* ------------------------------ LIST ------------------------------ */
    if (method === "GET" && /\/os-keypairs$/.test(path)) {
      ctx.calls.list += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.listStatus != null) {
        return json(
          route,
          { error: { code: ctx.fail.listStatus, message: "Service Unavailable" } },
          ctx.fail.listStatus,
        );
      }
      // Envelope wraps each keypair AND only carries the 4 list fields.
      return json(route, {
        keypairs: ctx.keypairs.map((k) => ({
          keypair: {
            name: k.name,
            public_key: k.public_key,
            fingerprint: k.fingerprint,
            type: k.type,
          },
        })),
      });
    }

    /* ----------------------- CREATE / IMPORT -------------------------- */
    if (method === "POST" && /\/os-keypairs$/.test(path)) {
      const body = innerKeypair(route);
      const name = String(body.name ?? "");
      const type = (body.type === "x509" ? "x509" : "ssh") as KpType;
      const isImport = Object.prototype.hasOwnProperty.call(body, "public_key");
      if (ctx.delayMs) await sleep(ctx.delayMs);

      if (ctx.fail.quota.has(name)) return json(route, QUOTA_403.body, QUOTA_403.status);

      if (isImport) {
        ctx.calls.importPost.push(body);
        if (ctx.fail.badImport.has(name)) return json(route, BAD_KEY_400.body, BAD_KEY_400.status);
        if (ctx.fail.collide.has(name) || ctx.keypairs.some((k) => k.name === name)) {
          const e = conflict409(name);
          return json(route, e.body, e.status);
        }
        const created: MockKeypair = {
          name,
          public_key: String(body.public_key ?? ""),
          fingerprint: nextFingerprint(),
          type,
        };
        ctx.keypairs = [created, ...ctx.keypairs];
        // Import response: envelope WITHOUT private_key.
        return json(route, { keypair: { ...created, user_id: "u-1001" } }, 201);
      }

      // Generate (server-side): body has NO public_key.
      ctx.calls.createPost.push(body);
      if (ctx.fail.collide.has(name) || ctx.keypairs.some((k) => k.name === name)) {
        const e = conflict409(name);
        return json(route, e.body, e.status);
      }
      const created: MockKeypair = {
        name,
        public_key: GENERATED_PUBLIC_KEY,
        fingerprint: nextFingerprint(),
        type,
      };
      ctx.keypairs = [created, ...ctx.keypairs];
      // Generate response: the ONLY place private_key is returned.
      return json(
        route,
        {
          keypair: {
            name,
            type,
            fingerprint: created.fingerprint,
            public_key: GENERATED_PUBLIC_KEY,
            private_key: GENERATED_PRIVATE_KEY,
            user_id: "u-1001",
          },
        },
        201,
      );
    }

    /* ------------------------------ DELETE ---------------------------- */
    if (method === "DELETE" && /\/os-keypairs\/([^/]+)$/.test(path)) {
      const raw = /\/os-keypairs\/([^/]+)$/.exec(path)?.[1] ?? "";
      const name = decodeURIComponent(raw);
      ctx.calls.deletes.push(name);
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.deleteMiss.has(name)) {
        const e = notFound404(name);
        return json(route, e.body, e.status);
      }
      const existed = ctx.keypairs.some((k) => k.name === name);
      if (!existed) {
        const e = notFound404(name);
        return json(route, e.body, e.status);
      }
      ctx.keypairs = ctx.keypairs.filter((k) => k.name !== name);
      // 204 No Content, empty body (NOT 202, NO JSON).
      return route.fulfill({ status: 204, body: "" });
    }

    return quietUnmodeledOpenstack(route);
  });

  // Overview Networks count: reads direct Neutron, not Prometheus. This
  // harness only exercises Key Pairs; transiting through "/" (sidebar nav)
  // needs a quiet response so the shell has 0 console errors.
  // Registered LAST — Playwright tries the most-recently-registered route
  // first, so this must win over the broader `**/api/openstack/**` dispatcher
  // above (which 404s anything outside Nova os-keypairs).
  await page.route("**/api/openstack/*/neutron/v2.0/networks", (route) =>
    json(route, { networks: [] }),
  );

  return ctx;
}
