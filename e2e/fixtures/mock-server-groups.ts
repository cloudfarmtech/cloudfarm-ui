/**
 * Playwright route interception for the Server Groups (Nova) section — LIST + the
 * three dialogs (Create conditional-reveal / View members / Delete + bulk
 * partial-result).
 *
 * Mirrors `mock-keypairs.ts`. The Server Groups screen reads/writes DIRECT to
 * Nova through the OpenStack proxy
 * (`/api/openstack/<region>/nova/v2.1/os-server-groups` + X-Auth-Token +
 * `X-OpenStack-Nova-API-Version: 2.79`). There is NO skyline `/extension/*`
 * surface for server groups, so this fixture intercepts the Nova proxy only and
 * leaves the sidebar-count surfaces as quiet stubs.
 *
 * Nova wire shapes at microversion 2.79, reproduced exactly:
 *
 *   GET    /os-server-groups        → 200 { server_groups: [ { id, name, policy,
 *                                     rules?: { max_server_per_host }, members:
 *                                     string[], project_id, user_id } ] }
 *                                     (single `policy` STRING + optional `rules`
 *                                     object — the legacy `policies` array +
 *                                     `metadata` are GONE at 2.79)
 *   GET    /os-server-groups/{id}   → 200 { server_group } (rarely used — the
 *                                     View dialog reads from the list row)
 *   POST   /os-server-groups  (body { server_group: { name, policy, rules? } })
 *                                            → 201 { server_group } (created EMPTY
 *                                     — members: []). `rules` MUST be absent for
 *                                     any non-anti-affinity policy (Nova 400s
 *                                     otherwise — the omit is the caller's job).
 *   DELETE /os-server-groups/{id}   → 202/204 empty body (id is the path id —
 *                                     delete is BY ID, not name)
 *
 *   The member name-join source:
 *   GET    /servers/detail          → 200 { servers: [ { id, name } ] }
 *                                     (listServers() — the id→name directory; a
 *                                     member UUID absent here drives the View
 *                                     dialog's raw-UUID "unresolved" fallback)
 *
 *   Errors (wire `{ "<faultName>": { code, message } }`, surfaced VERBATIM in the
 *   Create dialog via formatNovaError):
 *     400 anti-only rule { badRequest: { code:400, message:"Conflicting policies
 *                          configured!" } }
 *     404 delete miss    { itemNotFound: { code:404, message:"Server group NAME
 *                          could not be found." } }
 *
 *   No batch delete — bulk fans out one DELETE per id (mocked per-id so partial
 *   success is real). Create is 201; delete is 204 with no JSON body. Server
 *   groups are IMMUTABLE — no PATCH/PUT route is mocked.
 */
import type { Page, Route } from "@playwright/test";

import { quietUnmodeledOpenstack } from "./mock-openstack-quiet";

const REGION = "eu1";

/* ---------------------------------- types --------------------------------- */

export type SgPolicy =
  | "anti-affinity"
  | "affinity"
  | "soft-anti-affinity"
  | "soft-affinity";

/** Nova server-group LIST wire shape (MV 2.79). */
export interface MockServerGroup {
  id: string;
  name: string;
  policy: SgPolicy;
  rules?: { max_server_per_host?: number };
  members: string[];
  project_id?: string;
  user_id?: string;
}

/* ------------------------------ Nova fault bodies ------------------------- */

export const ANTI_ONLY_400 = {
  status: 400,
  body: {
    badRequest: {
      code: 400,
      message: "Conflicting policies configured!",
    },
  },
} as const;

export function notFound404(name: string) {
  return {
    status: 404,
    body: {
      itemNotFound: {
        code: 404,
        message: `Server group ${name} could not be found.`,
      },
    },
  } as const;
}

/* ----------------------- instance directory (name-join) ------------------- */
// The id→name directory GET /servers/detail returns. Member UUIDs present here
// resolve to a name + link; a member UUID ABSENT here is the unresolved case.

export const SRV = {
  web1: "6f1c2a4e-12ab-4c3d-9e10-aa01bb02cc03",
  web2: "7a2d3b5f-23bc-4d4e-8f21-bb12cc13dd14",
  web3: "8b3e4c60-34cd-4e5f-9032-cc23dd24ee25",
  db1: "9c4f5d71-45de-4f60-a143-dd34ee35ff36",
  redis1: "a0506e82-56ef-4071-b254-ee45ff46aa47",
  redis2: "b1617f93-67f0-4182-c365-ff56aa57bb58",
  worker1: "c2728004-7801-4293-d476-aa67bb68cc69",
  worker2: "d3839115-8912-43a4-e587-bb78cc79dd70",
  worker3: "e4940226-9023-44b5-f698-cc89dd80ee81",
  gpu1: "f5051337-a134-45c6-0709-dd90ee91ff92",
  gpu2: "06162448-b245-46d7-181a-ee01ff02aa03",
} as const;

export const SERVER_NAMES: Record<string, string> = {
  [SRV.web1]: "web-01",
  [SRV.web2]: "web-02",
  [SRV.web3]: "web-03",
  [SRV.db1]: "db-primary",
  [SRV.redis1]: "redis-01",
  [SRV.redis2]: "redis-02",
  [SRV.worker1]: "worker-01",
  [SRV.worker2]: "worker-02",
  [SRV.worker3]: "worker-03",
  [SRV.gpu1]: "gpu-01",
  [SRV.gpu2]: "gpu-02",
};

/** A member UUID deliberately NOT in SERVER_NAMES → drives the raw-UUID
 *  "unresolved" fallback in the View dialog (never a fabricated name). */
export const UNRESOLVED_UUID = "11223344-aaaa-4bbb-8ccc-557788990011";

/* ------------------------------ list fixtures ----------------------------- */

/** Names used across the lifecycle / bulk specs. */
export const SG = {
  webFrontend: "web-frontend", // anti-affinity, max 1, 3 resolvable members
  dbPair: "db-pair", // anti-affinity, NO max (Default), 1 member unresolved
  cacheRing: "cache-ring", // affinity
  batchPool: "batch-pool", // soft-anti-affinity
  mlTrain: "ml-train", // soft-affinity
  edgeSpare: "edge-spare", // anti-affinity, max 2, EMPTY group
} as const;

/**
 * The project id every group carries. `GET /os-server-groups` is project-scoped
 * for a non-admin (`all_projects` is admin-only), so Nova never hands this list
 * a group from another project — every visible row is deletable. It must equal
 * the seeded session's project (`seedServerGroupsSession`) or `serverGroupDeleteGate`
 * locks the whole list as "owned by another project". Distinct `user_id`s below still model
 * several users inside the one project (server groups are project-, not user-scoped).
 */
const PROJ = "proj-a-0001";

/**
 * Six groups spanning the full presentation matrix:
 *   - all FOUR policies present,
 *   - an anti-affinity group WITH a max rule (web-frontend) and one WITHOUT
 *     (db-pair → "Default"),
 *   - db-pair carries a member UUID NOT in the directory (unresolved fallback),
 *   - edge-spare is an EMPTY group (members: []).
 */
export function defaultGroups(): MockServerGroup[] {
  return [
    {
      id: "sg-7f3a",
      name: SG.webFrontend,
      policy: "anti-affinity",
      rules: { max_server_per_host: 1 },
      members: [SRV.web1, SRV.web2, SRV.web3],
      project_id: PROJ,
      user_id: "ops@example.test",
    },
    {
      id: "sg-2c91",
      name: SG.dbPair,
      policy: "anti-affinity",
      // No `rules` → max renders as "Default" in the View dialog.
      members: [SRV.db1, UNRESOLVED_UUID],
      project_id: PROJ,
      user_id: "ops@example.test",
    },
    {
      id: "sg-9b04",
      name: SG.cacheRing,
      policy: "affinity",
      members: [SRV.redis1, SRV.redis2],
      project_id: PROJ,
      user_id: "deploy@example.test",
    },
    {
      id: "sg-4e18",
      name: SG.batchPool,
      policy: "soft-anti-affinity",
      members: [SRV.worker1, SRV.worker2, SRV.worker3],
      project_id: PROJ,
      user_id: "svc-batch",
    },
    {
      id: "sg-6a55",
      name: SG.mlTrain,
      policy: "soft-affinity",
      members: [SRV.gpu1, SRV.gpu2],
      project_id: PROJ,
      user_id: "dev@example.test",
    },
    {
      id: "sg-0d72",
      name: SG.edgeSpare,
      policy: "anti-affinity",
      rules: { max_server_per_host: 2 },
      members: [],
      project_id: PROJ,
      user_id: "ops@example.test",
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
/** Parse the inner `server_group` object from a POST body. */
function innerGroup(route: Route): Record<string, unknown> {
  try {
    const parsed = JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>;
    return (parsed.server_group as Record<string, unknown>) ?? {};
  } catch {
    return {};
  }
}

/**
 * Seed the service catalog + session snapshot (mirrors
 * `seedKeypairsEnv`) so `serviceBase("nova")` resolves the Nova proxy base and
 * `useScope()` resolves the active project + region.
 */
export async function seedServerGroupsEnv(page: Page, admin = false, region = REGION) {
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

export interface ServerGroupsMockCtx {
  groups: MockServerGroup[];
  delayMs: number;
  admin: boolean;
  fail: {
    /** When set, the LIST GET returns this HTTP status (error-state test). */
    listStatus: number | null;
    /** When set, every CREATE POST returns this Nova fault. */
    createFault: { status: number; body: unknown } | null;
    /** Group IDs whose DELETE returns 404 (bulk partial / single miss). */
    deleteMiss: Set<string>;
  };
  calls: {
    list: number;
    serversList: number;
    /** Inner `server_group` objects of each CREATE POST (to assert rules omit). */
    createPost: Array<Record<string, unknown>>;
    /** Group IDs (URL-decoded) hit by DELETE, in order. */
    deletes: string[];
  };
}

export interface ServerGroupsMockInit {
  groups?: MockServerGroup[];
  delayMs?: number;
  admin?: boolean;
  fail?: {
    listStatus?: number | null;
    createFault?: { status: number; body: unknown } | null;
    deleteMiss?: Set<string>;
  };
}

let createSeq = 0;
function nextId(): string {
  createSeq += 1;
  return `sg-new-${createSeq.toString(16).padStart(4, "0")}`;
}

export async function installServerGroupsMock(
  page: Page,
  init: ServerGroupsMockInit = {},
): Promise<ServerGroupsMockCtx> {
  createSeq = 0;
  const ctx: ServerGroupsMockCtx = {
    groups: init.groups ?? defaultGroups(),
    delayMs: init.delayMs ?? 0,
    admin: init.admin ?? false,
    fail: {
      listStatus: init.fail?.listStatus ?? null,
      createFault: init.fail?.createFault ?? null,
      deleteMiss: init.fail?.deleteMiss ?? new Set<string>(),
    },
    calls: { list: 0, serversList: 0, createPost: [], deletes: [] },
  };

  await seedServerGroupsEnv(page, ctx.admin);

  // Quiet catch-alls first (later, more-specific routes win in Playwright).
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => quietUnmodeledOpenstack(route));
  await installShellStubs(page);

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;

    // Only the Nova surface is modeled here.
    if (!path.includes("/nova/")) return quietUnmodeledOpenstack(route);

    /* --------------------- SERVERS (member name-join) ----------------- */
    if (method === "GET" && /\/servers\/detail$/.test(path)) {
      ctx.calls.serversList += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      return json(route, {
        servers: Object.entries(SERVER_NAMES).map(([id, name]) => ({ id, name })),
      });
    }

    /* ------------------------------ LIST ------------------------------ */
    if (method === "GET" && /\/os-server-groups$/.test(path)) {
      ctx.calls.list += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.listStatus != null) {
        return json(
          route,
          { error: { code: ctx.fail.listStatus, message: "Service Unavailable" } },
          ctx.fail.listStatus,
        );
      }
      return json(route, { server_groups: ctx.groups });
    }

    /* --------------------------- GET single --------------------------- */
    if (method === "GET" && /\/os-server-groups\/([^/]+)$/.test(path)) {
      const id = decodeURIComponent(/\/os-server-groups\/([^/]+)$/.exec(path)?.[1] ?? "");
      const hit = ctx.groups.find((g) => g.id === id);
      if (!hit) {
        const e = notFound404(id);
        return json(route, e.body, e.status);
      }
      return json(route, { server_group: hit });
    }

    /* ------------------------------ CREATE ---------------------------- */
    if (method === "POST" && /\/os-server-groups$/.test(path)) {
      const body = innerGroup(route);
      ctx.calls.createPost.push(body);
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.createFault) {
        return json(route, ctx.fail.createFault.body, ctx.fail.createFault.status);
      }
      const name = String(body.name ?? "");
      const policy = String(body.policy ?? "anti-affinity") as SgPolicy;
      const rules = body.rules as { max_server_per_host?: number } | undefined;
      const created: MockServerGroup = {
        id: nextId(),
        name,
        policy,
        ...(rules ? { rules } : {}),
        members: [], // groups are created EMPTY
        project_id: PROJ,
        user_id: "ops@example.test",
      };
      ctx.groups = [created, ...ctx.groups];
      return json(route, { server_group: created }, 201);
    }

    /* ------------------------------ DELETE ---------------------------- */
    if (method === "DELETE" && /\/os-server-groups\/([^/]+)$/.test(path)) {
      const id = decodeURIComponent(/\/os-server-groups\/([^/]+)$/.exec(path)?.[1] ?? "");
      ctx.calls.deletes.push(id);
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.deleteMiss.has(id)) {
        const e = notFound404(id);
        return json(route, e.body, e.status);
      }
      const existed = ctx.groups.some((g) => g.id === id);
      if (!existed) {
        const e = notFound404(id);
        return json(route, e.body, e.status);
      }
      ctx.groups = ctx.groups.filter((g) => g.id !== id);
      // 204 No Content, empty body.
      return route.fulfill({ status: 204, body: "" });
    }

    return quietUnmodeledOpenstack(route);
  });

  // The Overview Networks count reads direct Neutron. This harness only
  // exercises Server Groups; transiting through "/" (sidebar nav) needs a
  // quiet response so the shell has 0 console errors. Registered LAST —
  // Playwright tries the most-recently-registered route first, so this must
  // win over the broader `**/api/openstack/**` dispatcher above.
  await page.route("**/api/openstack/*/neutron/v2.0/networks", (route) =>
    json(route, { networks: [] }),
  );

  return ctx;
}
