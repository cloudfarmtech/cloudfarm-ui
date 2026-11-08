/**
 * Playwright route interception for the User Settings surface (`/settings`) —
 * Profile / Password / Application Credentials / EC2 Credentials.
 *
 * Mirrors `mock-keypairs.ts`. Everything under `/settings` reads/writes DIRECT
 * to Keystone through the OpenStack proxy — there is NO skyline `/extension/*`
 * surface for identity self-service, so this fixture intercepts the Keystone
 * proxy only and leaves the sidebar-count surfaces as quiet stubs.
 *
 * Three details every test depends on (miss them and every test silently
 * fails):
 *
 *   1. The proxy segment is `keystone`, NOT `identity`. `serviceBase("keystone")`
 *      resolves to `/api/openstack/<region>/keystone/v3` (skyline maps catalog
 *      service_type "identity" → catalog key "keystone"). The router below is
 *      gated on `path.includes("/keystone/")`.
 *   2. OS-EC2 responses are TOP-LEVEL `{ access, secret, tenant_id, user_id,
 *      trust_id, links }` — no `blob`, no `type` (Keystone's
 *      `_convert_v3_to_ec2_credential` flattens the stored blob).
 *   3. `GET /credentials?type=ec2` is intentionally NOT mocked — it falls
 *      through to the 404 catch-all so a wrong (admin-gated) call fails loudly
 *      and proves the app used the OS-EC2 self-service path instead.
 *
 * Keystone wire shapes, under `/keystone/v3`:
 *
 *   GET    /users/{uid}                              → 200 { user: {...} }
 *   POST   /users/{uid}/password                      → 204 empty
 *          body { user: { original_password, password } }
 *   GET    /users/{uid}/application_credentials        → 200 { application_credentials: [...] } (NO secret)
 *   POST   /users/{uid}/application_credentials        → 201 { application_credential: {...+secret} }
 *   DELETE /users/{uid}/application_credentials/{id}   → 204 empty
 *   GET    /users/{uid}/credentials/OS-EC2              → 200 { credentials: [...] } (WITH secret, top-level)
 *   POST   /users/{uid}/credentials/OS-EC2              → 201 { credential: {...+secret, top-level} }
 *   DELETE /users/{uid}/credentials/OS-EC2/{access}    → 204 empty
 *
 * Errors — Keystone/generic single-key envelope `{ error: { code, message,
 * title? } }`, surfaced VERBATIM by `formatKeystoneError` / `formatFault`.
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";

/** Fixed session identity — `getSession().user.id` is the `{user_id}` path segment. */
export const USER_ID = "u-1001";
export const PROJECT_ID = "proj-a-0001";
export const PROJECT_NAME = "Platform Team";
export const USER_NAME = "john";

/* ---------------------------------- types --------------------------------- */

export interface MockKeystoneUser {
  id: string;
  name: string;
  email?: string | null;
  domain_id: string;
  default_project_id: string | null;
  enabled: boolean;
  links: { self: string };
}

export interface MockAppCredRole {
  id?: string;
  name: string;
}

/** Application credential as returned by LIST/GET — never carries `secret`. */
export interface MockAppCred {
  id: string;
  name: string;
  expires_at?: string | null;
  unrestricted: boolean;
  project_id: string;
  roles?: MockAppCredRole[];
  description?: string | null;
}

/** OS-EC2 credential — flat, top-level shape (no `blob`, no `type`). */
export interface MockEc2Cred {
  access: string;
  secret: string;
  user_id: string;
  tenant_id: string;
  trust_id?: string | null;
  access_token_id?: string | null;
  links?: { self: string };
}

/* -------------------------------- fault bodies ----------------------------- */
// Single-key `{ error: { code, message, title? } }` envelope — the generic /
// Keystone shape `parseOpenStackError` reads via `formatFault`.

export function keystoneError(code: number, message: string, title?: string) {
  return {
    status: code,
    body: { error: { code, message, ...(title ? { title } : {}) } },
  } as const;
}

/** A verbatim `security_compliance` rejection body. */
export const PASSWORD_400 = keystoneError(
  400,
  "The password does not meet the requirements: the password must be at least 8 characters long and contain letters and numbers.",
  "Bad Request",
);

/** Wrong current password — Keystone 401; the app maps this to its own inline copy. */
export const PASSWORD_401 = keystoneError(401, "The request you have made requires authentication.");

export function appCredConflict409(name: string) {
  return keystoneError(409, `Duplicate entry found with name ${name}.`);
}

export function notFound404(what: string) {
  return keystoneError(404, `Could not find ${what}.`);
}

/* ------------------------------ default fixtures ---------------------------- */

/** Three application credentials spanning restricted/unrestricted + never-expires. */
export function defaultAppCreds(): MockAppCred[] {
  return [
    {
      id: "acred-aaaa-1111",
      name: "ci-deploy",
      expires_at: "2026-12-01T00:00:00.000000Z",
      unrestricted: false,
      project_id: PROJECT_ID,
      roles: [{ id: "role-member", name: "member" }],
      description: "CI deploy pipeline",
    },
    {
      id: "acred-bbbb-2222",
      name: "terraform-prod",
      expires_at: null,
      unrestricted: false,
      project_id: PROJECT_ID,
      roles: [{ id: "role-member", name: "member" }],
      description: null,
    },
    {
      id: "acred-cccc-3333",
      name: "legacy-admin-script",
      expires_at: "2026-08-15T12:00:00.000000Z",
      unrestricted: true,
      project_id: PROJECT_ID,
      roles: [{ id: "role-member", name: "member" }],
      description: null,
    },
  ];
}

/** Two EC2 (S3-compatible) credentials — the secret is present on every fixture row. */
export function defaultEc2Creds(): MockEc2Cred[] {
  return [
    {
      access: "AKIAEXISTINGALPHA0001",
      secret: "SECRET_EC2_EXISTING_ALPHA_0001",
      user_id: USER_ID,
      tenant_id: PROJECT_ID,
      trust_id: null,
      access_token_id: null,
      links: { self: "" },
    },
    {
      access: "AKIAEXISTINGBETA00002",
      secret: "SECRET_EC2_EXISTING_BETA_00002",
      user_id: USER_ID,
      tenant_id: PROJECT_ID,
      trust_id: null,
      access_token_id: null,
      links: { self: "" },
    },
  ];
}

export function defaultUser(): MockKeystoneUser {
  return {
    id: USER_ID,
    name: USER_NAME,
    email: "john@cloudfarm.example",
    domain_id: "default",
    default_project_id: PROJECT_ID,
    enabled: true,
    links: { self: "" },
  };
}

/* --------------------------------- helpers -------------------------------- */

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}
function parseBody(route: Route): Record<string, unknown> {
  try {
    return JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * Additive session-shape override for `seedSettingsEnv`. Every field is
 * optional and defaults to the standard values (user "john", project
 * "Platform Team", one reachable project) — only a caller that opts in (a spec
 * that needs the Profile tab's session-sourced fields — Name / Default
 * project / Projects / Roles all come straight from the session per
 * `ProfilePanel`'s own doc comment, NOT from the `user` fixture below, which
 * only feeds the Email enrich read) sees a different session shape.
 */
export interface SettingsSessionOverrides {
  userName?: string;
  domainName?: string;
  project?: { id: string; name: string };
  projects?: Array<{ id: string; name: string; enabled?: boolean; domain_id?: string; description?: string }>;
  defaultProjectId?: string;
}

/** Seed the service catalog + session snapshot. Mirrors
 *  `seedKeypairsEnv` — `serviceBase("keystone")` resolves the identity proxy
 *  base and `useScope()`/`getSession()` resolve the active project + region.
 *  `roles` overrides the session's current-scope role list (default `["member"]`)
 *  — used by the CreateApplicationCredentialDialog reachability test, whose
 *  Roles checkbox group is role-count dependent, to drive a realistic tall
 *  dialog without inventing a synthetic content block. `session` is the
 *  additive override above — see its own doc comment. */
export async function seedSettingsEnv(
  page: Page,
  region = REGION,
  roles: string[] = ["member"],
  session: SettingsSessionOverrides = {},
) {
  await page.addInitScript(
    ([r, rolesArg, sessionArg]) => {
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
      const so = sessionArg as {
        userName?: string;
        domainName?: string;
        project?: { id: string; name: string };
        projects?: Array<{ id: string; name: string; enabled?: boolean; domain_id?: string; description?: string }>;
        defaultProjectId?: string;
      };
      const domainName = so.domainName ?? "Default";
      const project = so.project ?? { id: "proj-a-0001", name: "Platform Team" };
      const projects = so.projects ?? [{ id: "proj-a-0001", name: "Platform Team" }];
      const sessionObj = {
        region: r,
        exp: Math.floor(Date.now() / 1000) + 60 * 60,
        user: { id: "u-1001", name: so.userName ?? "john", domain: { id: "default", name: domainName } },
        project: { id: project.id, name: project.name, domain: { id: "default", name: domainName } },
        projects: projects.map((p) => ({
          id: p.id,
          name: p.name,
          enabled: p.enabled ?? true,
          domain_id: p.domain_id ?? "default",
          description: p.description ?? "Primary",
        })),
        defaultProjectId: so.defaultProjectId ?? project.id,
        roles: rolesArg,
      };
      window.sessionStorage.setItem("cloudfarm.session", JSON.stringify(sessionObj));
    },
    [region, roles, session] as const,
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

export interface SettingsMockCtx {
  user: MockKeystoneUser;
  appCreds: MockAppCred[];
  ec2Creds: MockEc2Cred[];
  delayMs: number;
  fail: {
    /** When set, `GET /users/{uid}` returns this HTTP status (Profile email-row error state). */
    userStatus: number | null;
    /** Fixed status for the NEXT `POST /users/{uid}/password` (204 happy is the default absence). */
    passwordStatus: 204 | 400 | 401 | null;
    /** When set, the LIST GET for app-creds returns this HTTP status (error-state test). */
    appCredListStatus: number | null;
    /** Names whose app-cred CREATE POST returns 409 collision. */
    appCredCollide: Set<string>;
    /** Ids whose app-cred DELETE returns 404 (bulk partial / single miss). */
    appCredDeleteMiss: Set<string>;
    /** When set, the LIST GET for EC2 creds returns this HTTP status (error-state test). */
    ec2ListStatus: number | null;
    /** Access keys whose EC2 DELETE returns 404 (bulk partial / single miss). */
    ec2DeleteMiss: Set<string>;
  };
  calls: {
    userGet: number;
    passwordPosts: Array<Record<string, unknown>>;
    appCredList: number;
    appCredCreatePosts: Array<Record<string, unknown>>;
    appCredDeletes: string[];
    ec2List: number;
    ec2CreatePosts: number;
    ec2Deletes: string[];
    /** Any request whose path matched `/credentials?type=ec2` (should stay 0 — see note 3 in the
     *  file header). */
    genericEc2Path: number;
  };
}

export interface SettingsMockInit {
  user?: MockKeystoneUser;
  appCreds?: MockAppCred[];
  ec2Creds?: MockEc2Cred[];
  delayMs?: number;
  /** Overrides the session's current-scope role list — see `seedSettingsEnv`. */
  roles?: string[];
  /** Additive session-shape override — see `SettingsSessionOverrides`. */
  session?: SettingsSessionOverrides;
  fail?: {
    userStatus?: number | null;
    passwordStatus?: 204 | 400 | 401 | null;
    appCredListStatus?: number | null;
    appCredCollide?: Set<string>;
    appCredDeleteMiss?: Set<string>;
    ec2ListStatus?: number | null;
    ec2DeleteMiss?: Set<string>;
  };
}

let acSeq = 0;
function nextAppCredId(): string {
  acSeq += 1;
  return `acred-created-${String(acSeq).padStart(4, "0")}`;
}
let ec2Seq = 0;
function nextAccessKey(): string {
  ec2Seq += 1;
  return `AKIACREATED${String(ec2Seq).padStart(10, "0")}`;
}

export async function installSettingsMock(
  page: Page,
  init: SettingsMockInit = {},
): Promise<SettingsMockCtx> {
  acSeq = 0;
  ec2Seq = 0;
  const ctx: SettingsMockCtx = {
    user: init.user ?? defaultUser(),
    appCreds: init.appCreds ?? defaultAppCreds(),
    ec2Creds: init.ec2Creds ?? defaultEc2Creds(),
    delayMs: init.delayMs ?? 0,
    fail: {
      userStatus: init.fail?.userStatus ?? null,
      passwordStatus: init.fail?.passwordStatus ?? null,
      appCredListStatus: init.fail?.appCredListStatus ?? null,
      appCredCollide: init.fail?.appCredCollide ?? new Set<string>(),
      appCredDeleteMiss: init.fail?.appCredDeleteMiss ?? new Set<string>(),
      ec2ListStatus: init.fail?.ec2ListStatus ?? null,
      ec2DeleteMiss: init.fail?.ec2DeleteMiss ?? new Set<string>(),
    },
    calls: {
      userGet: 0,
      passwordPosts: [],
      appCredList: 0,
      appCredCreatePosts: [],
      appCredDeletes: [],
      ec2List: 0,
      ec2CreatePosts: 0,
      ec2Deletes: [],
      genericEc2Path: 0,
    },
  };

  await seedSettingsEnv(page, REGION, init.roles ?? ["member"], init.session ?? {});

  // Quiet catch-alls first (later, more-specific routes win in Playwright).
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 404));
  await installShellStubs(page);

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;

    // Only the Keystone identity surface is modeled here.
    if (!path.includes("/keystone/")) return json(route, {}, 404);

    if (ctx.delayMs) await sleep(ctx.delayMs);

    // Deliberately NOT mocked: the admin-gated generic `/credentials?type=ec2`
    // path. Track it so a test can assert it was never hit, then fall through
    // to the 404 catch-all.
    if (/\/credentials$/.test(path) && url.searchParams.get("type") === "ec2") {
      ctx.calls.genericEc2Path += 1;
      return json(route, {}, 404);
    }

    /* ------------------------------ Show user -------------------------- */
    if (method === "GET" && new RegExp(`/users/${USER_ID}$`).test(path)) {
      ctx.calls.userGet += 1;
      if (ctx.fail.userStatus != null) {
        return json(route, { error: { code: ctx.fail.userStatus, message: "Service Unavailable" } }, ctx.fail.userStatus);
      }
      return json(route, { user: ctx.user });
    }

    /* ------------------------------ Password ---------------------------- */
    if (method === "POST" && new RegExp(`/users/${USER_ID}/password$`).test(path)) {
      const body = parseBody(route);
      ctx.calls.passwordPosts.push(body);
      const status = ctx.fail.passwordStatus ?? 204;
      if (status === 400) return json(route, PASSWORD_400.body, PASSWORD_400.status);
      if (status === 401) return json(route, PASSWORD_401.body, PASSWORD_401.status);
      return route.fulfill({ status: 204, body: "" });
    }

    /* ------------------------ Application credentials -------------------- */
    if (method === "GET" && new RegExp(`/users/${USER_ID}/application_credentials$`).test(path)) {
      ctx.calls.appCredList += 1;
      if (ctx.fail.appCredListStatus != null) {
        return json(route, { error: { code: ctx.fail.appCredListStatus, message: "Service Unavailable" } }, ctx.fail.appCredListStatus);
      }
      // LIST never carries `secret` — the discriminating one-time-vs-re-fetchable assertion.
      return json(route, { application_credentials: ctx.appCreds });
    }

    if (method === "POST" && new RegExp(`/users/${USER_ID}/application_credentials$`).test(path)) {
      const body = parseBody(route);
      const inner = (body.application_credential ?? {}) as Record<string, unknown>;
      ctx.calls.appCredCreatePosts.push(inner);
      const name = String(inner.name ?? "");
      if (ctx.fail.appCredCollide.has(name) || ctx.appCreds.some((c) => c.name === name)) {
        const e = appCredConflict409(name);
        return json(route, e.body, e.status);
      }
      const created: MockAppCred = {
        id: nextAppCredId(),
        name,
        expires_at: (inner.expires_at as string | undefined) ?? null,
        unrestricted: false,
        project_id: PROJECT_ID,
        roles: (inner.roles as MockAppCredRole[] | undefined) ?? [],
        description: (inner.description as string | undefined) ?? null,
      };
      ctx.appCreds = [created, ...ctx.appCreds];
      // Create response: the ONLY place `secret` is returned (one-time).
      return json(
        route,
        { application_credential: { ...created, secret: "SECRET_ONETIME_MARKER_xyz" } },
        201,
      );
    }

    {
      const m = new RegExp(`/users/${USER_ID}/application_credentials/([^/]+)$`).exec(path);
      if (method === "DELETE" && m) {
        const id = decodeURIComponent(m[1]);
        ctx.calls.appCredDeletes.push(id);
        if (ctx.fail.appCredDeleteMiss.has(id) || !ctx.appCreds.some((c) => c.id === id)) {
          const e = notFound404(`application credential ${id}`);
          return json(route, e.body, e.status);
        }
        ctx.appCreds = ctx.appCreds.filter((c) => c.id !== id);
        return route.fulfill({ status: 204, body: "" });
      }
    }

    /* ------------------------------ EC2 credentials ----------------------- */
    if (method === "GET" && new RegExp(`/users/${USER_ID}/credentials/OS-EC2$`).test(path)) {
      ctx.calls.ec2List += 1;
      if (ctx.fail.ec2ListStatus != null) {
        return json(route, { error: { code: ctx.fail.ec2ListStatus, message: "Service Unavailable" } }, ctx.fail.ec2ListStatus);
      }
      // LIST re-returns `secret` on every read — the discriminating re-fetchable assertion.
      return json(route, { credentials: ctx.ec2Creds });
    }

    if (method === "POST" && new RegExp(`/users/${USER_ID}/credentials/OS-EC2$`).test(path)) {
      ctx.calls.ec2CreatePosts += 1;
      const access = nextAccessKey();
      const created: MockEc2Cred = {
        access,
        secret: `SECRET_EC2_MARKER_${access}`,
        user_id: USER_ID,
        tenant_id: PROJECT_ID,
        trust_id: null,
        access_token_id: null,
        links: { self: "" },
      };
      ctx.ec2Creds = [...ctx.ec2Creds, created];
      // 201, TOP-LEVEL shape — no `blob`, no `type`.
      return json(route, { credential: created }, 201);
    }

    {
      const m = new RegExp(`/users/${USER_ID}/credentials/OS-EC2/([^/]+)$`).exec(path);
      if (method === "DELETE" && m) {
        const access = decodeURIComponent(m[1]);
        ctx.calls.ec2Deletes.push(access);
        if (ctx.fail.ec2DeleteMiss.has(access) || !ctx.ec2Creds.some((c) => c.access === access)) {
          const e = notFound404(`credential ${access}`);
          return json(route, e.body, e.status);
        }
        ctx.ec2Creds = ctx.ec2Creds.filter((c) => c.access !== access);
        return route.fulfill({ status: 204, body: "" });
      }
    }

    /* ------------------------------ Auth projects (unused by the build, kept
       quiet in case a future read wires it up) --------------------------- */
    if (method === "GET" && /\/auth\/projects$/.test(path)) {
      return json(route, {
        projects: [
          { id: PROJECT_ID, name: PROJECT_NAME, domain_id: "default", enabled: true },
        ],
        links: {},
      });
    }

    return json(route, {}, 404);
  });

  return ctx;
}
