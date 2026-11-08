/**
 * Playwright route interception for the Load Balancer (Octavia) CREATE screen
 * (`/load-balancers/new` → `LoadBalancersCreateClient.tsx`). The VIP source is a
 * Network/Port SegmentedControl (Network mode: Network + dependent Subnet
 * selects; Port mode: a single Port select), Listener/Pool/Health-monitor are
 * each an independent "Add …"/"Skip for now" toggle, and Listener/Pool have
 * required Name fields. Self-contained (does not depend on
 * `mock-load-balancers.ts`) so the two fixtures can evolve independently; the
 * wire shapes are cross-checked against `src/lib/openstack/octavia.ts` /
 * `src/lib/openstack/neutron.ts` / `src/hooks/use-load-balancer-pickers.ts` /
 * `src/hooks/use-create-load-balancer.ts`.
 *
 * Endpoints mocked (all direct-to-service via the OpenStack proxy + X-Auth-Token):
 *
 *   GET  /neutron/v2.0/networks                       → { networks }        (VIP Network mode — scoping filter, only networks with ≥1 subnet render)
 *   GET  /neutron/v2.0/subnets                         → { subnets }        (VIP Network mode — the dependent Subnet select; carries network_id)
 *   GET  /neutron/v2.0/ports                           → { ports }          (VIP Port mode)
 *   GET  /octavia/v2/lbaas/providers                   → { providers }      (MASTER SWITCH — must include "ovn" to test the reshape matrix)
 *   GET  /octavia/v2/lbaas/flavors                     → { flavors }        (deployment-conditional Advanced field)
 *   GET  /octavia/v2/lbaas/availabilityzones            → { availability_zones } (deployment-conditional Advanced field)
 *   POST /octavia/v2/lbaas/loadbalancers                → { loadbalancer }   (the nested-graph create — captured verbatim in ctx.calls.create)
 *   GET  /octavia/v2/lbaas/loadbalancers/{id}           → { loadbalancer }   (the readiness poll — `pollUntilReady`)
 *   GET  /octavia/v2/lbaas/loadbalancers                 → { loadbalancers }  (the list screen the create client navigates to IMMEDIATELY on submit)
 *
 * The TLS certificate picker/import is wired to Barbican here, for
 * `load-balancers-tls.spec.ts`, rather than forked into a third fixture file
 * (the create wizard's own environment — catalog, project, region — must be
 * shared with whatever mocks Barbican, or the picker and the wizard would
 * disagree about scope):
 *
 *   GET  /barbican/v1/secrets                → { secrets }   (CertificatePicker's candidate list)
 *   POST /barbican/v1/secrets                → { secret_ref } (ImportCertificateDialog's write, payload inline)
 *   GET  /barbican/v1/secrets/{id}/payload   → raw bytes      (useCertificates' enrichment read, verbatim to `parsePkcs12`)
 *
 * Barbican is OFF by default (`includeBarbican: false`) to keep every
 * existing consumer of this fixture unchanged; only `load-balancers-tls.spec.ts`
 * opts in.
 *
 * ARCHITECTURE NOTE the whole suite is built around: submit is a DETACHED
 * background tracked op (`useLoadBalancerCreateLauncher`, mirrors
 * `use-create-volume.ts`). A valid submit calls `router.push("/load-balancers")`
 * synchronously — the POST, the poll, and both toasts all happen AFTER
 * navigation, on the list route. Every outcome assertion (POST body, fault,
 * success) must run against the list page's toast, never the create form.
 */
import type { Page, Route } from "@playwright/test";


const REGION = "eu1";

/* ---------------------------------- types --------------------------------- */

export interface MockNetwork {
  id: string;
  name: string;
}

export interface MockSubnet {
  id: string;
  name: string;
  cidr: string;
  /** Links the subnet to its network — required for the Network-mode VIP
   *  picker (`useLbVipNetworkPicker`), which only renders a network once it
   *  has ≥1 subnet grouped under it. */
  network_id: string;
}

export interface MockPort {
  id: string;
  name: string;
  fixed_ips?: Array<{ ip_address: string }>;
}

export interface MockOctaviaFlavor {
  id: string;
  name: string;
  enabled?: boolean;
}

export interface MockOctaviaAz {
  name: string;
  enabled?: boolean;
}

export interface MockLoadBalancerRow {
  id: string;
  name: string;
  operating_status: string;
  provisioning_status: string;
  vip_address: string;
  provider: string;
  created_at?: string;
  listeners: Array<{ id: string }>;
  pools: Array<{ id: string }>;
  availability_zone?: string | null;
}

export interface OctaviaFault {
  status: number;
  body: { faultstring: string; faultcode: "Client" | "Server"; debuginfo?: string | null };
}

/** A Barbican fault — a plain `{ code, title, description }` envelope, the
 *  same shape `mock-key-manager.ts`'s `createFails` uses. */
export interface BarbicanFault {
  status: number;
  body: { code: number; title: string; description: string };
}

/** A Barbican secret's metadata (`GET /v1/secrets` row shape) — mirrors
 *  `BarbicanSecret` in `src/lib/openstack/barbican.ts`. `content_types` is
 *  what `classifySecret()` reads to route a row into the "server" (pkcs12) or
 *  "ca" (pem-certificate) role — omit it and `useCertificates` silently drops
 *  the row from every picker. */
export interface MockBarbicanSecret {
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
  content_types?: Record<string, string>;
}

/** Barbican's own endpoint — a different host and port from the app's origin,
 *  same convention `mock-key-manager.ts` uses. */
const SECRET_REF_HOST = "https://kms-internal.example.net:9311";
const barbicanRef = (id: string) => `${SECRET_REF_HOST}/v1/secrets/${id}`;

/* ------------------------------ default fixtures --------------------------- */

export function defaultNetworks(): MockNetwork[] {
  return [
    { id: "net-web-01", name: "web-net" },
    { id: "net-app-01", name: "app-net" },
  ];
}

export function defaultSubnets(): MockSubnet[] {
  return [
    { id: "sub-web-01", name: "web-tier", cidr: "10.0.4.0/24", network_id: "net-web-01" },
    { id: "sub-app-01", name: "app-tier", cidr: "10.0.6.0/24", network_id: "net-app-01" },
  ];
}

export function defaultPorts(): MockPort[] {
  return [
    { id: "port-vip-01", name: "existing-vip-port", fixed_ips: [{ ip_address: "10.0.4.77" }] },
  ];
}

export const CREATE_FAULTS = {
  quotaExceeded: {
    status: 400,
    body: {
      faultstring: "Quota has been met for resource 'load_balancer': Requested 1, but available 0",
      faultcode: "Client" as const,
    },
  },
  providerRejected: {
    status: 400,
    body: {
      faultstring: "Provider 'ovn' does not support a resource of type: healthmonitor",
      faultcode: "Client" as const,
    },
  },
} satisfies Record<string, OctaviaFault>;

/* --------------------------------- helpers -------------------------------- */

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}
let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

/** Seed the service catalog (neutron + octavia) + session —
 *  mirrors `seedLoadBalancersEnv` in `mock-load-balancers.ts`. */
async function seedEnv(
  page: Page,
  opts: { region?: string; includeOctavia?: boolean; includeBarbican?: boolean },
) {
  const region = opts.region ?? REGION;
  const includeOctavia = opts.includeOctavia ?? true;
  const includeBarbican = opts.includeBarbican ?? false;
  await page.addInitScript(
    ([r, incl, inclBarbican]) => {
      const base = `/api/openstack/${r}`;
      window.localStorage.setItem("cloudfarm.region", r as string);
      const catalog: Record<string, string> = {
        nova: `${base}/nova`,
        glance: `${base}/glance`,
        neutron: `${base}/neutron`,
        cinder: `${base}/cinder`,
        keystone: `${base}/keystone`,
      };
      if (incl) catalog.octavia = `${base}/octavia`;
      if (inclBarbican) catalog.barbican = `${base}/barbican`;
      window.localStorage.setItem("cloudfarm.catalog", JSON.stringify(catalog));
      const session = {
        region: r,
        exp: Math.floor(Date.now() / 1000) + 60 * 60,
        user: { id: "u-1001", name: "john", domain: { id: "default", name: "Default" } },
        project: { id: "proj-a-0001", name: "Platform Team", domain: { id: "default", name: "Default" } },
        projects: [{ id: "proj-a-0001", name: "Platform Team", enabled: true, domain_id: "default", description: "Primary" }],
        defaultProjectId: "proj-a-0001",
        roles: ["member"],
      };
      window.sessionStorage.setItem("cloudfarm.session", JSON.stringify(session));
    },
    [region, includeOctavia, includeBarbican] as const,
  );
}

/** Quiet stubs for the console-shell sidebar count surfaces + the list-screen's
 *  own shell chrome (the create client navigates to /load-balancers on submit). */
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

export interface LbCreateMockCtx {
  /** The list the post-submit /load-balancers route reads — the newly created
   *  LB is pushed here by the POST handler and its provisioning_status is
   *  advanced by the poll handler, exactly like the real async lifecycle. */
  lbs: MockLoadBalancerRow[];
  calls: {
    networks: number;
    subnets: number;
    ports: number;
    providers: number;
    flavors: number;
    azs: number;
    /** Every POST body, captured verbatim (the `{loadbalancer:{...}}` envelope). */
    create: Array<{ loadbalancer: Record<string, unknown> }>;
    /** id → number of poll GETs served for that id. */
    poll: Map<string, number>;
    list: number;
    /** GET /v1/secrets reads. */
    secretsList: number;
    /** Every POST /v1/secrets body, verbatim (the import write). */
    secretsCreate: Array<Record<string, unknown>>;
    /** ids whose payload was read back (`useCertificates`' enrichment). */
    secretsPayloadRead: string[];
  };
  fail: {
    /** When set, the create POST returns this fault instead of 201. */
    create: OctaviaFault | null;
    /** When set, `POST /v1/secrets` (the certificate import) returns this
     *  fault instead of 201 — Barbican's own rejection. */
    importCertificate: BarbicanFault | null;
  };
  /** Per-id queue of `provisioning_status` values served in order to the poll
   *  GET; the last entry repeats once exhausted. Defaults to `["ACTIVE"]`
   *  (settles on the very first poll read — matches `pollUntilReady`'s
   *  immediate-first-fetch behavior, keeping the happy path fast). */
  pollQueues: Map<string, string[]>;
  /** The id assigned to the NEXT created load balancer (deterministic for
   *  assertions); regenerated after each create. */
  lastCreatedId: string | null;
  /** Barbican secrets, mutated in place by the import POST so the
   *  very next `GET /v1/secrets` (which `onImported`'s cache invalidation
   *  triggers) already carries the freshly stored certificate. */
  secrets: MockBarbicanSecret[];
  /** id → raw payload bytes, so `GET .../payload` can serve back the
   *  EXACT bytes an import wrote, letting `parsePkcs12` read a real bundle
   *  rather than a stubbed shortcut. */
  secretPayloads: Map<string, Uint8Array>;
}

export interface LbCreateMockInit {
  networks?: MockNetwork[];
  subnets?: MockSubnet[];
  ports?: MockPort[];
  /** Octavia provider driver names. MUST include "ovn" to render the second
   *  provider card and exercise the Amphora↔OVN reshape matrix. */
  providers?: string[];
  flavors?: MockOctaviaFlavor[];
  azs?: MockOctaviaAz[];
  /** Seed rows for the /load-balancers list the client navigates to. */
  lbs?: MockLoadBalancerRow[];
  region?: string;
  includeOctavia?: boolean;
  /** Off by default; only `load-balancers-tls.spec.ts` opts in. */
  includeBarbican?: boolean;
  /** Seed rows for the certificate pickers. */
  secrets?: MockBarbicanSecret[];
  /** Real payload bytes for a SEEDED secret (keyed by the id in its
   *  `secret_ref`), so `useCertificates`' enrichment can parse a genuine
   *  common name instead of leaving the row `unreadable`. Optional: a seeded
   *  row with no entry here still selects and submits correctly — it just
   *  shows the fallback description. */
  secretPayloads?: Record<string, Uint8Array>;
  delayMs?: number;
  /**
   * Delay applied to the CREATE POST only, so a test can force the ordering the
   * real network produces: the client navigates, the list mounts and reads
   * BEFORE the backend has the new row. `delayMs` cannot express this — it
   * slows every route equally and so preserves the ordering instead.
   */
  createDelayMs?: number;
  fail?: { create?: OctaviaFault | null; importCertificate?: BarbicanFault | null };
  /** Default poll-queue applied to every newly created id unless overridden
   *  per-test via `ctx.pollQueues.set(id, [...])` before submit. */
  defaultPollQueue?: string[];
}

export async function installLoadBalancersCreateMock(
  page: Page,
  init: LbCreateMockInit = {},
): Promise<LbCreateMockCtx> {
  const ctx: LbCreateMockCtx = {
    lbs: init.lbs ?? [],
    calls: {
      networks: 0,
      subnets: 0,
      ports: 0,
      providers: 0,
      flavors: 0,
      azs: 0,
      create: [],
      poll: new Map(),
      list: 0,
      secretsList: 0,
      secretsCreate: [],
      secretsPayloadRead: [],
    },
    fail: { create: init.fail?.create ?? null, importCertificate: init.fail?.importCertificate ?? null },
    pollQueues: new Map(),
    lastCreatedId: null,
    secrets: init.secrets ?? [],
    secretPayloads: new Map(Object.entries(init.secretPayloads ?? {})),
  };

  const networks = init.networks ?? defaultNetworks();
  const subnets = init.subnets ?? defaultSubnets();
  const ports = init.ports ?? defaultPorts();
  const providers = init.providers ?? ["amphora", "ovn"];
  const flavors = init.flavors ?? [];
  const azs = init.azs ?? [];
  const defaultPollQueue = init.defaultPollQueue ?? ["ACTIVE"];
  let nextSecretSuffix = 0;

  await seedEnv(page, {
    region: init.region,
    includeOctavia: init.includeOctavia,
    includeBarbican: init.includeBarbican,
  });

  // Quiet catch-alls first (later, more-specific routes win in Playwright).
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 200));
  await installShellStubs(page);

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;
    if (init.delayMs) await sleep(init.delayMs);

    // GET /v2.0/networks (Neutron) — VIP Network mode's scoping filter.
    if (method === "GET" && /\/neutron\/v2\.0\/networks$/.test(path)) {
      ctx.calls.networks += 1;
      return json(route, { networks });
    }

    // GET /v2.0/subnets (Neutron) — VIP Network mode's dependent Subnet select.
    if (method === "GET" && /\/neutron\/v2\.0\/subnets$/.test(path)) {
      ctx.calls.subnets += 1;
      return json(route, { subnets });
    }

    // GET /v2.0/ports (Neutron) — VIP Port mode.
    if (method === "GET" && /\/neutron\/v2\.0\/ports$/.test(path)) {
      ctx.calls.ports += 1;
      return json(route, { ports });
    }

    // GET /v2/lbaas/providers — the MASTER SWITCH.
    if (method === "GET" && /\/octavia\/v2\/lbaas\/providers$/.test(path)) {
      ctx.calls.providers += 1;
      return json(route, { providers: providers.map((name) => ({ name })) });
    }

    // GET /v2/lbaas/flavors — deployment-conditional, non-blocking.
    if (method === "GET" && /\/octavia\/v2\/lbaas\/flavors$/.test(path)) {
      ctx.calls.flavors += 1;
      return json(route, { flavors });
    }

    // GET /v2/lbaas/availabilityzones — deployment-conditional, non-blocking.
    if (method === "GET" && /\/octavia\/v2\/lbaas\/availabilityzones$/.test(path)) {
      ctx.calls.azs += 1;
      return json(route, { availability_zones: azs });
    }

    // POST /v2/lbaas/loadbalancers — the single nested-graph create.
    if (method === "POST" && /\/octavia\/v2\/lbaas\/loadbalancers$/.test(path)) {
      if (init.createDelayMs) await sleep(init.createDelayMs);
      const body = req.postDataJSON() as { loadbalancer: Record<string, unknown> };
      ctx.calls.create.push(body);
      if (ctx.fail.create) return json(route, ctx.fail.create.body, ctx.fail.create.status);

      const id = nextId("lb-new");
      ctx.lastCreatedId = id;
      if (!ctx.pollQueues.has(id)) ctx.pollQueues.set(id, [...defaultPollQueue]);

      const lb = body.loadbalancer;
      const row: MockLoadBalancerRow = {
        id,
        name: (lb.name as string) ?? "",
        operating_status: "OFFLINE",
        provisioning_status: "PENDING_CREATE",
        vip_address: "10.0.4.99",
        provider: (lb.provider as string) ?? "amphora",
        created_at: new Date().toISOString(),
        listeners: Array.isArray(lb.listeners) ? lb.listeners.map(() => ({ id: nextId("li") })) : [],
        pools: Array.isArray(lb.listeners) && (lb.listeners as unknown[]).length > 0 ? [{ id: nextId("po") }] : [],
        availability_zone: (lb.availability_zone as string) ?? null,
      };
      ctx.lbs.push(row);

      return json(
        route,
        { loadbalancer: { id, name: row.name, provisioning_status: "PENDING_CREATE" } },
        201,
      );
    }

    // GET /v2/lbaas/loadbalancers/{id} — the readiness poll (single resource).
    const singleMatch = /\/octavia\/v2\/lbaas\/loadbalancers\/([^/?]+)$/.exec(path);
    if (method === "GET" && singleMatch) {
      const id = singleMatch[1];
      const n = (ctx.calls.poll.get(id) ?? 0) + 1;
      ctx.calls.poll.set(id, n);

      const queue = ctx.pollQueues.get(id) ?? defaultPollQueue;
      const status = queue[Math.min(n - 1, queue.length - 1)];
      const row = ctx.lbs.find((r) => r.id === id);
      if (row) {
        row.provisioning_status = status;
        if (status === "ACTIVE") row.operating_status = "ONLINE";
        if (status === "ERROR") row.operating_status = "ERROR";
      }
      return json(route, {
        loadbalancer: { id, name: row?.name ?? "", provisioning_status: status },
      });
    }

    // GET /v2/lbaas/loadbalancers — the LIST the client navigates to on submit.
    if (method === "GET" && /\/octavia\/v2\/lbaas\/loadbalancers$/.test(path)) {
      ctx.calls.list += 1;
      return json(route, { loadbalancers: ctx.lbs });
    }

    /* -------------------------------- Barbican -------------------------------- */

    // GET /v1/secrets — CertificatePicker's candidate list, and re-read by
    // `onImported`'s cache invalidation right after a successful import.
    if (method === "GET" && /\/barbican\/v1\/secrets$/.test(path)) {
      ctx.calls.secretsList += 1;
      return json(route, { secrets: ctx.secrets, total: ctx.secrets.length });
    }

    // GET /v1/secrets/{id}/payload — `useCertificates`' enrichment read, which
    // `CertificatePicker` needs to show a real common name / expiry rather
    // than the unreadable fallback. Served as raw bytes — never JSON — same
    // as the real route (`getSecretPayloadBytes`/`getSecretPayloadText`).
    const payloadMatch = /\/barbican\/v1\/secrets\/([^/]+)\/payload$/.exec(path);
    if (method === "GET" && payloadMatch) {
      const id = decodeURIComponent(payloadMatch[1]);
      ctx.calls.secretsPayloadRead.push(id);
      const bytes = ctx.secretPayloads.get(id);
      if (!bytes) return route.fulfill({ status: 404, body: "" });
      const secret = ctx.secrets.find((s) => s.secret_ref.endsWith(`/${id}`));
      const mime = secret?.content_types?.default ?? "application/octet-stream";
      return route.fulfill({ status: 200, contentType: mime, body: Buffer.from(bytes) });
    }

    // POST /v1/secrets — ImportCertificateDialog's write, ONE call with the
    // payload inline (same shape `mock-key-manager.ts` uses).
    if (method === "POST" && /\/barbican\/v1\/secrets$/.test(path)) {
      const body = (req.postDataJSON() ?? {}) as Record<string, unknown>;
      ctx.calls.secretsCreate.push(body);
      if (ctx.fail.importCertificate) {
        return json(route, ctx.fail.importCertificate.body, ctx.fail.importCertificate.status);
      }

      nextSecretSuffix += 1;
      const id = `imported-secret-${nextSecretSuffix}`;
      const payloadB64 = typeof body.payload === "string" ? body.payload : "";
      const bytes = payloadB64 ? new Uint8Array(Buffer.from(payloadB64, "base64")) : new Uint8Array();
      ctx.secretPayloads.set(id, bytes);

      const newSecret: MockBarbicanSecret = {
        secret_ref: barbicanRef(id),
        name: typeof body.name === "string" && body.name ? body.name : null,
        status: "ACTIVE",
        secret_type: typeof body.secret_type === "string" ? body.secret_type : "opaque",
        algorithm: null,
        bit_length: null,
        mode: null,
        expiration: null,
        created: "2025-01-20T10:00:00",
        updated: "2025-01-20T10:00:00",
        creator_id: "00000000-1111-4222-8333-444444444444",
        content_types:
          typeof body.payload_content_type === "string"
            ? { default: body.payload_content_type }
            : undefined,
      };
      // Unshift, mirroring `mock-key-manager.ts` — a freshly imported
      // certificate is the newest row.
      ctx.secrets = [newSecret, ...ctx.secrets];
      return json(route, { secret_ref: newSecret.secret_ref }, 201);
    }

    // Everything else on the OpenStack proxy → a quiet empty 200.
    return json(route, {}, 200);
  });

  return ctx;
}
