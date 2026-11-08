/**
 * Playwright route interception for the Kubernetes (Magnum) cluster DETAIL
 * screen (`/k8s/[id]`). Purpose-built — do NOT reuse `mock-k8s.ts`'s
 * `GET /clusters/{id}` stub (it is a 4-key readiness-poll shape for the CREATE
 * flow only: `uuid,name,status,status_reason` — `master_count`/`api_address`/
 * `health_status`/`labels`/nodegroups are all `undefined`, so the detail
 * mapper renders garbage). This fixture derives EVERY read from ONE mutable
 * `MockClusterDetail` object so ids and counts cannot drift between the
 * primary read and the writes that mutate it (see `mock-load-balancer-detail.ts`'s
 * header note for the same design).
 *
 * Wire shapes:
 *   GET    /magnum/v1/clusters/{id}                    → Cluster, NON-enveloped
 *   GET    /magnum/v1/clusters/{id}/nodegroups          → { nodegroups: [...] }, ENVELOPED
 *   GET    /magnum/v1/clustertemplates/{id}             → ClusterTemplate, FLAT (non-enveloped)
 *   GET    /magnum/v1/clustertemplates                  → { clustertemplates: [...] }, ENVELOPED
 *   GET    /nova/v2.1/flavors/detail                    → { flavors: [...] }
 *   GET    /nova/v2.1/os-keypairs/{name}                → { keypair } | 404
 *   POST   /magnum/v1/clusters/{id}/actions/resize      → { node_count[, nodegroup] } — 202
 *   POST   /magnum/v1/clusters/{id}/actions/upgrade     → { cluster_template } — 202
 *   POST   /magnum/v1/clusters/{id}/nodegroups          → CreateNodegroupPayload — 201
 *   DELETE /magnum/v1/clusters/{id}/nodegroups/{uuid}   → 202
 *   DELETE /magnum/v1/clusters/{id}                     → 202
 *   GET    /magnum/v1/certificates/{id}                 → { cluster_uuid, links, pem } — the cluster CA
 *   POST   /magnum/v1/certificates                      → { cluster_uuid, links, csr, pem } — 201
 *
 * Node groups are addressed by UUID throughout: resize sends
 * `{node_count, nodegroup:<uuid>}` and delete puts it in the path
 * (`DELETE .../nodegroups/{uuid}`). Magnum's `NodeGroup.get` resolves the
 * `nodegroup` string by SHAPE — integer-like → database id, uuid-like → uuid,
 * otherwise name — so an integer-like group NAME would silently address the
 * wrong group.
 *
 * There is one worker-resize path: both the header Resize and a node-group
 * row's Resize send an explicit `nodegroup`, the header through a picker that
 * opens on the default worker group. Master-row Resize opens the CP-resize
 * dialog instead (`nodegroup: "default-master"`) — never a node-count dialog.
 *
 * Pecan/WSME fault envelope reused verbatim from `mock-k8s.ts`'s
 * `MAGNUM_FAULTS` doc comment: `{ errors: [{ title, detail, status, code }] }`,
 * `errors.ts` prefers `detail`.
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";

/** Stand-in PEMs for the certificate endpoints. They only have to survive the
 *  base64 round-trip into the kubeconfig — the real CSR the browser generates is
 *  exercised for correctness in `src/lib/pkcs10.test.ts`. */
export const MOCK_CA_PEM = "-----BEGIN CERTIFICATE-----\nTU9DSy1DQQ==\n-----END CERTIFICATE-----\n";
export const MOCK_CLIENT_PEM = "-----BEGIN CERTIFICATE-----\nTU9DSy1DTElFTlQ=\n-----END CERTIFICATE-----\n";

/* ---------------------------------- types --------------------------------- */

export interface MockNodegroup {
  uuid: string;
  name: string;
  role: "master" | "worker";
  node_count: number;
  min_node_count?: number | null;
  max_node_count?: number | null;
  flavor_id?: string | null;
  status: string;
  status_reason?: string | null;
  is_default: boolean;
}

export interface MockClusterTemplate {
  uuid: string;
  name: string;
  hidden: boolean;
  network_driver?: string;
  labels?: Record<string, string>;
}

export interface MockFlavor {
  id: string;
  name: string;
  vcpus: number;
  ram: number;
}

export interface MockClusterDetail {
  uuid: string;
  name: string;
  status: string;
  status_reason?: string | null;
  health_status?: string | null;
  health_status_reason?: Record<string, string> | null;
  cluster_template_id: string;
  coe_version?: string | null;
  master_count: number;
  node_count: number;
  keypair?: string | null;
  flavor_id?: string | null;
  master_flavor_id?: string | null;
  labels?: Record<string, string>;
  api_address?: string | null;
  master_addresses?: string[] | null;
  node_addresses?: string[] | null;
  fixed_network?: string | null;
  fixed_subnet?: string | null;
  /** The Helm release / CAPI cluster name — the anchor the Cluster Network
   *  derivation matches on. Not a Heat stack id under this driver. */
  stack_id?: string | null;
  created_at?: string;
  updated_at?: string;
  nodegroups: MockNodegroup[];
}

export interface MagnumDetailFault {
  status: number;
  body: { errors: Array<{ title: string; detail?: string; status?: number; code?: string }> };
}

/* ------------------------------- fixture ids -------------------------------- */

export const CLUSTER_ID = "k8s-detail-001";
/** The Helm release name the driver saves onto the cluster: a sanitized cluster
 *  name plus twelve random characters. The CAPI network's name ends in it. */
export const STACK_ID = "cluster-prod-checkout-a1b2c3d4e5f6";
/** What CAPO actually names the network it creates:
 *  `k8s-clusterapi-cluster-<namespace>-<release>`. ~100 characters on a real
 *  cluster, which is why the field middle-clips. */
export const CAPI_NETWORK = {
  id: "net-capi-0001",
  name: `k8s-clusterapi-cluster-magnum-9f8e7d6c5b4a39281706f5e4d3c2b1a0-${STACK_ID}`,
};


export const TEMPLATE_IDS = {
  v1338: "tmpl-detail-1-33-8",
  v1344: "tmpl-detail-1-34-4", // the cluster's current template
  v1356: "tmpl-detail-1-35-6",
  v1362: "tmpl-detail-1-36-2", // newest
  hiddenOld: "tmpl-detail-hidden-1-30-0",
  hiddenNewer: "tmpl-detail-hidden-1-35-0", // newer than the cluster, but hidden — must never rank
} as const;

export const FLAVOR_IDS = {
  control: "flavor-detail-ctrl-4-16",
  worker: "flavor-detail-work-2-4",
  gpu: "flavor-detail-gpu-8-32",
  // Under Magnum's 2-vCPU Kubernetes floor — a real Nova flavor no k8s picker
  // may offer.
  tooSmall: "flavor-detail-tiny-1-4",
} as const;

/** Every Magnum write carries the flavor NAME, not the UUID — the capi-helm
 *  driver forwards it verbatim to CAPO, which resolves flavors by name. */
export const FLAVOR_NAMES = {
  control: "mem.4vcpu.16gb",
  worker: "std.2vcpu.4gb",
  gpu: "acc.8vcpu.32gb",
  tooSmall: "mem.1vcpu.4gb",
} as const;

export const NODEGROUP_IDS = {
  master: "ng-detail-master-001",
  worker: "ng-detail-worker-001",
  extra: "ng-detail-extra-gpu-001",
} as const;

/* ------------------------------ fixture data -------------------------------- */

export function defaultTemplates(): MockClusterTemplate[] {
  return [
    { uuid: TEMPLATE_IDS.v1338, name: "Kubernetes v1.33.8", hidden: false, network_driver: "calico", labels: { kube_tag: "v1.33.8" } },
    { uuid: TEMPLATE_IDS.v1344, name: "Kubernetes v1.34.4", hidden: false, network_driver: "calico", labels: { kube_tag: "v1.34.4" } },
    { uuid: TEMPLATE_IDS.v1356, name: "Kubernetes v1.35.6", hidden: false, network_driver: "calico", labels: { kube_tag: "v1.35.6" } },
    { uuid: TEMPLATE_IDS.v1362, name: "Kubernetes v1.36.2", hidden: false, network_driver: "calico", labels: { kube_tag: "v1.36.2" } },
    { uuid: TEMPLATE_IDS.hiddenOld, name: "Kubernetes v1.30.0 (legacy)", hidden: true, network_driver: "calico", labels: { kube_tag: "v1.30.0" } },
  ];
}

export function defaultFlavors(): MockFlavor[] {
  return [
    { id: FLAVOR_IDS.control, name: "mem.4vcpu.16gb", vcpus: 4, ram: 16384 },
    { id: FLAVOR_IDS.worker, name: "std.2vcpu.4gb", vcpus: 2, ram: 4096 },
    { id: FLAVOR_IDS.gpu, name: "acc.8vcpu.32gb", vcpus: 8, ram: 32768 },
    { id: FLAVOR_IDS.tooSmall, name: "mem.1vcpu.4gb", vcpus: 1, ram: 4096 },
  ];
}

function defaultNodegroups(): MockNodegroup[] {
  return [
    {
      uuid: NODEGROUP_IDS.master, name: "default-master", role: "master",
      node_count: 1, min_node_count: null, max_node_count: null,
      flavor_id: FLAVOR_IDS.control, status: "CREATE_COMPLETE", is_default: true,
    },
    {
      uuid: NODEGROUP_IDS.worker, name: "default-worker", role: "worker",
      node_count: 3, min_node_count: null, max_node_count: null,
      flavor_id: FLAVOR_IDS.worker, status: "CREATE_COMPLETE", is_default: true,
    },
    {
      uuid: NODEGROUP_IDS.extra, name: "gpu-pool", role: "worker",
      node_count: 2, min_node_count: 1, max_node_count: 5,
      flavor_id: FLAVOR_IDS.gpu, status: "CREATE_COMPLETE", is_default: false,
    },
  ];
}

/** The healthy baseline — CREATE_COMPLETE/HEALTHY, all health components
 *  Ready, 1 control-plane node (no HA badge — a separate resize step in the
 *  happy path flips it to 3), 3 workers, an extra `gpu-pool` worker group. */
export function readyCluster(overrides: Partial<MockClusterDetail> = {}): MockClusterDetail {
  return {
    uuid: CLUSTER_ID,
    name: "cluster-prod-checkout",
    status: "CREATE_COMPLETE",
    status_reason: null,
    health_status: "HEALTHY",
    health_status_reason: { cluster: "Ready", controlplane: "Ready", infrastructure: "Ready", nodegroup: "Ready" },
    cluster_template_id: TEMPLATE_IDS.v1344,
    coe_version: "v1.34.4",
    master_count: 1,
    node_count: 3,
    keypair: "cf-ops-key",
    flavor_id: FLAVOR_IDS.worker,
    master_flavor_id: FLAVOR_IDS.control,
    labels: { octavia_provider: "amphora", kube_tag: "v1.34.4" },
    api_address: "https://198.51.100.20:6443",
    master_addresses: ["10.0.0.10"],
    node_addresses: ["10.0.1.10", "10.0.1.11", "10.0.1.12"],
    // capi-helm auto-creates the cluster network, so `fixed_network` is null.
    // Its identity is therefore DERIVED from `stack_id`, which under this driver
    // is the Helm release / CAPI cluster name rather than a Heat stack.
    fixed_network: null,
    fixed_subnet: null,
    stack_id: STACK_ID,
    created_at: "2026-05-12T09:20:00Z",
    updated_at: "2026-06-30T08:00:00Z",
    nodegroups: defaultNodegroups(),
    ...overrides,
  };
}

/** A cluster with `fixed_network` set — exercises the Networking section's
 *  `/networks/{id}` link (the non-null branch; `readyCluster` leaves it null). */
export function clusterWithFixedNetwork(overrides: Partial<MockClusterDetail> = {}): MockClusterDetail {
  return readyCluster({
    fixed_network: "net-cluster-0001",
    fixed_subnet: "sub-cluster-0001",
    ...overrides,
  });
}

/** Pecan/WSME fault bodies (see `mock-k8s.ts`'s `MAGNUM_FAULTS` doc comment). */
export const K8S_DETAIL_FAULTS = {
  notFound: {
    status: 404,
    body: { errors: [{ title: "Cluster could not be found", status: 404, code: "client" }] },
  } satisfies MagnumDetailFault,
  serviceUnavailable: {
    status: 503,
    body: { errors: [{ title: "The Kubernetes service is currently unavailable. Please try again later.", status: 503, code: "server" }] },
  } satisfies MagnumDetailFault,
  resizeConflict: {
    status: 409,
    body: {
      errors: [{
        title: "Cluster is not in a state to resize",
        detail: "Cluster cluster-prod-checkout is in UPDATE_IN_PROGRESS state; resize is not permitted until it settles.",
        status: 409, code: "client",
      }],
    },
  } satisfies MagnumDetailFault,
  upgradeBadRequest: {
    status: 400,
    body: {
      errors: [{
        title: "Invalid upgrade target",
        detail: "cluster_template tmpl-detail-1-36-2 belongs to a different COE (kubernetes) network driver mismatch: cannot upgrade across network drivers.",
        status: 400, code: "client",
      }],
    },
  } satisfies MagnumDetailFault,
  /** The realistic Download-kubeconfig refusal: `certificate:create` denied for
   *  the role, as on a deployment with a tightened policy. */
  certificateForbidden: {
    status: 403,
    body: {
      errors: [{
        title: "Forbidden",
        detail: "Policy doesn't allow certificate:create to be performed.",
        status: 403, code: "client",
      }],
    },
  } satisfies MagnumDetailFault,
  addNodegroupBadRequest: {
    status: 400,
    body: {
      errors: [{
        title: "Quota exceeded",
        detail: "Quota exceeded for cores: Requested 8, but already used 56 of 60 cores.",
        status: 400, code: "client",
      }],
    },
  } satisfies MagnumDetailFault,
  deleteNodegroupConflict: {
    status: 409,
    body: {
      errors: [{
        title: "Node group cannot be deleted",
        detail: "Node group gpu-pool is in CREATE_IN_PROGRESS state; delete is not permitted until it settles.",
        status: 409, code: "client",
      }],
    },
  } satisfies MagnumDetailFault,
  deleteClusterConflict: {
    status: 409,
    body: {
      errors: [{
        title: "Cluster cannot be deleted",
        detail: "Cluster cluster-prod-checkout already has an operation (update) in progress.",
        status: 409, code: "client",
      }],
    },
  } satisfies MagnumDetailFault,
};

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

/* ------------------------------ derivations -------------------------------- */

function clusterResponse(c: MockClusterDetail): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...c };
  delete rest.nodegroups;
  return rest;
}

function nodegroupsResponse(c: MockClusterDetail) {
  return { nodegroups: c.nodegroups };
}

function findNgByName(c: MockClusterDetail, name: string): MockNodegroup | undefined {
  return c.nodegroups.find((n) => n.name === name);
}
function findNgByUuid(c: MockClusterDetail, uuid: string): MockNodegroup | undefined {
  return c.nodegroups.find((n) => n.uuid === uuid);
}

/* --------------------------------- harness -------------------------------- */

export interface K8sDetailMockCtx {
  cluster: MockClusterDetail;
  templates: MockClusterTemplate[];
  flavors: MockFlavor[];
  delayMs: number;
  fail: {
    getCluster: MagnumDetailFault | null;
    getClusterUnauthorized: boolean;
    nodegroups: MagnumDetailFault | null;
    template: MagnumDetailFault | null;
    templatesList: MagnumDetailFault | null;
    /** Next write of the given op key returns this fault instead of succeeding. */
    writeFaults: Map<string, MagnumDetailFault>;
  };
  calls: {
    getCluster: number;
    nodegroups: number;
    template: number;
    templatesList: number;
    resizes: Array<{ node_count: number; nodegroup?: string }>;
    upgrades: Array<{ cluster_template: string }>;
    addNodegroups: Array<Record<string, unknown>>;
    deleteNodegroups: string[];
    deleteCluster: number;
    /** `GET /certificates/{cluster}` — the CA read behind Download kubeconfig. */
    getCertificate: number;
    /** Each `POST /certificates` body: one signed admin client certificate. */
    signCertificates: Array<{ cluster_uuid: string; csr: string }>;
  };
}

export interface K8sDetailMockInit {
  cluster?: MockClusterDetail;
  templates?: MockClusterTemplate[];
  flavors?: MockFlavor[];
  region?: string;
  delayMs?: number;
  /** 404 the cluster's key pair — deleted out from under a running cluster,
   *  which Nova permits. The ORDINARY absent case for Overview's Key Pair link. */
  keypairMissing?: boolean;
  /** Serve no CAPI network, so the Cluster Network derivation finds nothing and
   *  the field stays the em dash — the defined failure mode. */
  capiNetworkMissing?: boolean;
  /** Fail the network list outright: the field degrades, the page does not. */
  networksFault?: boolean;
  fail?: Partial<K8sDetailMockCtx["fail"]>;
}

async function seedK8sDetailEnv(page: Page, opts: { region?: string }) {
  const region = opts.region ?? REGION;
  await page.addInitScript(
    ([r]) => {
      const base = `/api/openstack/${r}`;
      window.localStorage.setItem("cloudfarm.region", r as string);
      const catalog: Record<string, string> = {
        nova: `${base}/nova`,
        glance: `${base}/glance`,
        neutron: `${base}/neutron`,
        cinder: `${base}/cinder`,
        keystone: `${base}/keystone`,
        magnum: `${base}/magnum`,
      };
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
    [region] as const,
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
  await page.route("**/api/v1/setting/flavor_families", (route) => json(route, { key: "flavor_families", value: [] }));
}

export async function installK8sDetailMock(
  page: Page,
  init: K8sDetailMockInit = {},
): Promise<K8sDetailMockCtx> {
  const ctx: K8sDetailMockCtx = {
    cluster: init.cluster ?? readyCluster(),
    templates: init.templates ?? defaultTemplates(),
    flavors: init.flavors ?? defaultFlavors(),
    delayMs: init.delayMs ?? 0,
    fail: {
      getCluster: init.fail?.getCluster ?? null,
      getClusterUnauthorized: init.fail?.getClusterUnauthorized ?? false,
      nodegroups: init.fail?.nodegroups ?? null,
      template: init.fail?.template ?? null,
      templatesList: init.fail?.templatesList ?? null,
      writeFaults: init.fail?.writeFaults ?? new Map(),
    },
    calls: {
      getCluster: 0, nodegroups: 0, template: 0, templatesList: 0,
      resizes: [], upgrades: [], addNodegroups: [], deleteNodegroups: [], deleteCluster: 0,
      getCertificate: 0, signCertificates: [],
    },
  };

  await seedK8sDetailEnv(page, init);

  // Quiet catch-alls first (later, more-specific routes win in Playwright).
  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await page.route("**/api/openstack/**", (route) => json(route, {}, 200));
  await installShellStubs(page);

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;
    const c = ctx.cluster;

    if (
      !/\/magnum\/v1\//.test(path) &&
      !/\/nova\/v2\.1\/flavors\/detail$/.test(path) &&
      !/\/nova\/v2\.1\/os-keypairs\//.test(path) &&
      !/\/neutron\/v2\.0\/networks$/.test(path)
    ) {
      return json(route, {}, 200);
    }

    /* ---- bare list collection — supports "list Name link → detail" nav
       without a second fixture (single-row summary). ---- */
    if (method === "GET" && path.endsWith("/magnum/v1/clusters")) {
      return json(route, { clusters: [{ uuid: c.uuid, name: c.name, status: c.status, health_status: c.health_status, cluster_template_id: c.cluster_template_id, coe_version: c.coe_version, master_count: c.master_count, node_count: c.node_count, created_at: c.created_at }] });
    }

    /* ---- primary read ---- */
    if (method === "GET" && path.endsWith(`/magnum/v1/clusters/${c.uuid}`)) {
      ctx.calls.getCluster += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.getClusterUnauthorized) {
        return json(route, { unauthorized: { code: 401, message: "The request you have made requires authentication." } }, 401);
      }
      if (ctx.fail.getCluster) return json(route, ctx.fail.getCluster.body, ctx.fail.getCluster.status);
      return json(route, clusterResponse(c));
    }

    /* ---- nodegroups (parallel section read) ---- */
    if (method === "GET" && path.endsWith(`/magnum/v1/clusters/${c.uuid}/nodegroups`)) {
      ctx.calls.nodegroups += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.nodegroups) return json(route, ctx.fail.nodegroups.body, ctx.fail.nodegroups.status);
      return json(route, nodegroupsResponse(c));
    }

    /* ---- resize action (worker / control plane / named nodegroup) ---- */
    if (method === "POST" && path.endsWith(`/magnum/v1/clusters/${c.uuid}/actions/resize`)) {
      const body = req.postDataJSON() as { node_count: number; nodegroup?: string };
      ctx.calls.resizes.push(body);
      const fault = ctx.fail.writeFaults.get("resize");
      if (fault) return json(route, fault.body, fault.status);
      // The TARGET nodegroup's own `status` flips to UPDATE_IN_PROGRESS — the
      // real Magnum conductor writes this synchronously before the (async)
      // driver call, and it is what the client's tracked-mutation poll
      // watches for UPDATE_COMPLETE (never the cluster's own status — see
      // `use-k8s-detail-actions.ts`'s file header for why). Tests simulate the
      // eventual Magnum settle by flipping `ctx.cluster.nodegroups[…].status`
      // directly, mirroring the existing `ctx.cluster.status = …` idiom used
      // for the control-plane HA-badge settle test.
      // Magnum resolves `nodegroup` by the string's SHAPE — uuid-like by uuid,
      // otherwise by name (`NodeGroup.get`). Omitting the key resolves
      // `default_ng_worker`. The client always sends a uuid for worker resizes;
      // the control-plane resize still sends the "default-master" NAME.
      const ng = body.nodegroup
        ? (findNgByUuid(c, body.nodegroup) ?? findNgByName(c, body.nodegroup))
        : c.nodegroups.find((n) => n.is_default && n.role !== "master");
      if (ng) {
        ng.node_count = body.node_count;
        ng.status = "UPDATE_IN_PROGRESS";
        // The cluster mirrors its default groups' counts.
        if (ng.role === "master") c.master_count = body.node_count;
        else if (ng.is_default) c.node_count = body.node_count;
      }
      c.status = "UPDATE_IN_PROGRESS";
      return route.fulfill({ status: 202, contentType: "application/json", body: "{}" });
    }

    /* ---- upgrade action ---- */
    if (method === "POST" && path.endsWith(`/magnum/v1/clusters/${c.uuid}/actions/upgrade`)) {
      const body = req.postDataJSON() as { cluster_template: string };
      ctx.calls.upgrades.push(body);
      const fault = ctx.fail.writeFaults.get("upgrade");
      if (fault) return json(route, fault.body, fault.status);
      const template = ctx.templates.find((t) => t.uuid === body.cluster_template);
      c.cluster_template_id = body.cluster_template;
      if (template?.labels?.kube_tag) c.coe_version = template.labels.kube_tag;
      c.status = "UPDATE_IN_PROGRESS";
      return route.fulfill({ status: 202, contentType: "application/json", body: "{}" });
    }

    /* ---- add node group ---- */
    if (method === "POST" && path.endsWith(`/magnum/v1/clusters/${c.uuid}/nodegroups`)) {
      const body = req.postDataJSON() as Record<string, unknown>;
      ctx.calls.addNodegroups.push(body);
      const fault = ctx.fail.writeFaults.get("addng");
      if (fault) return json(route, fault.body, fault.status);
      const uuid = nextId("ng-new");
      const ng: MockNodegroup = {
        uuid,
        name: String(body.name ?? ""),
        role: "worker",
        node_count: Number(body.node_count ?? 1),
        min_node_count: (body.min_node_count as number | undefined) ?? null,
        max_node_count: (body.max_node_count as number | undefined) ?? null,
        flavor_id: (body.flavor_id as string | undefined) ?? null,
        status: "CREATE_IN_PROGRESS",
        is_default: false,
      };
      c.nodegroups.push(ng);
      return json(route, { uuid, ...body }, 201);
    }

    /* ---- delete a node group ---- */
    const ngDeleteMatch = new RegExp(`/magnum/v1/clusters/${c.uuid}/nodegroups/([^/?]+)$`).exec(path);
    if (method === "DELETE" && ngDeleteMatch) {
      const uuid = ngDeleteMatch[1];
      ctx.calls.deleteNodegroups.push(uuid);
      const fault = ctx.fail.writeFaults.get("delng");
      if (fault) return json(route, fault.body, fault.status);
      const before = c.nodegroups.length;
      c.nodegroups = c.nodegroups.filter((n) => n.uuid !== uuid);
      if (c.nodegroups.length === before) return json(route, { errors: [{ title: "Node group not found", status: 404 }] }, 404);
      return route.fulfill({ status: 202, contentType: "application/json", body: "{}" });
    }

    /* ---- certificates: the CA read + the client-CSR signing (Download
       kubeconfig). Under the capi-helm driver the GET carries only `pem`, never a
       ready-made `files.kubeconfig`, which is why the signing round-trip exists. ---- */
    if (method === "GET" && path.endsWith(`/magnum/v1/certificates/${c.uuid}`)) {
      ctx.calls.getCertificate += 1;
      const fault = ctx.fail.writeFaults.get("getcert");
      if (fault) return json(route, fault.body, fault.status);
      return json(route, { cluster_uuid: c.uuid, links: [], pem: MOCK_CA_PEM });
    }

    if (method === "POST" && path.endsWith("/magnum/v1/certificates")) {
      const body = req.postDataJSON() as { cluster_uuid: string; csr: string };
      ctx.calls.signCertificates.push(body);
      const fault = ctx.fail.writeFaults.get("signcert");
      if (fault) return json(route, fault.body, fault.status);
      return json(route, { cluster_uuid: body.cluster_uuid, links: [], csr: body.csr, pem: MOCK_CLIENT_PEM }, 201);
    }

    /* ---- cluster template resolution (dependent read) ---- */
    const templateMatch = /\/magnum\/v1\/clustertemplates\/([^/?]+)$/.exec(path);
    if (method === "GET" && templateMatch) {
      ctx.calls.template += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.template) return json(route, ctx.fail.template.body, ctx.fail.template.status);
      const id = templateMatch[1];
      const template = ctx.templates.find((t) => t.uuid === id);
      if (!template) return json(route, { errors: [{ title: "Cluster Template not found", status: 404 }] }, 404);
      return json(route, template);
    }

    /* ---- cluster template list (upgrade picker) ---- */
    if (method === "GET" && path.endsWith("/magnum/v1/clustertemplates")) {
      ctx.calls.templatesList += 1;
      if (ctx.delayMs) await sleep(ctx.delayMs);
      if (ctx.fail.templatesList) return json(route, ctx.fail.templatesList.body, ctx.fail.templatesList.status);
      return json(route, { clustertemplates: ctx.templates });
    }

    /* ---- delete cluster ---- */
    if (method === "DELETE" && path.endsWith(`/magnum/v1/clusters/${c.uuid}`)) {
      ctx.calls.deleteCluster += 1;
      const fault = ctx.fail.writeFaults.get("delcluster");
      if (fault) return json(route, fault.body, fault.status);
      return route.fulfill({ status: 202, contentType: "application/json", body: "{}" });
    }

    /* ---- flavors (Add node group picker + the Node Groups Flavor link) ---- */
    if (method === "GET" && path.endsWith("/nova/v2.1/flavors/detail")) {
      if (ctx.delayMs) await sleep(ctx.delayMs);
      return json(route, { flavors: ctx.flavors });
    }

    /* ---- Neutron: the network CAPI created for this cluster, found by the name
       suffix on `stack_id`. The list deliberately also carries decoys — another
       cluster's CAPI network and an ordinary tenant network — so the suffix
       match is proven to discriminate rather than to pick the only row. ---- */
    if (method === "GET" && /\/neutron\/v2\.0\/networks$/.test(path)) {
      if (init.networksFault) return json(route, { NeutronError: {} }, 503);
      const networks = init.capiNetworkMissing
        ? [{ id: "net-public", name: "public" }]
        : [
            { id: "net-public", name: "public" },
            { id: "net-other", name: "k8s-clusterapi-cluster-magnum-9f8e-other-999999999999" },
            CAPI_NETWORK,
          ];
      return json(route, { networks });
    }

    /* ---- the cluster's key pair (Overview's Key Pair link → ViewKeyPairDialog).
       `GET /os-keypairs/{name}` is the only read carrying `created_at`, which the
       dialog's Created row shows. A name other than the cluster's own 404s, which
       is the ORDINARY absent case — the field falls back to plain text. ---- */
    if (method === "GET" && /\/nova\/v2\.1\/os-keypairs\//.test(path)) {
      const name = decodeURIComponent(path.split("/os-keypairs/")[1] ?? "");
      if (init.keypairMissing || !c.keypair || name !== c.keypair) {
        return json(route, { itemNotFound: {} }, 404);
      }
      return json(route, {
        keypair: {
          name: c.keypair,
          type: "ssh",
          fingerprint: "a1:b2:c3:d4:e5:f6:07:18:29:3a:4b:5c:6d:7e:8f:90",
          public_key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIK8kF0mockkeypairfixture0000000000000 ops@example.test",
          created_at: "2026-05-01T08:00:00Z",
        },
      });
    }

    return json(route, {}, 200);
  });

  return ctx;
}

/** Node-group reference for tests that key off a nodegroup UUID/name pair. */
export function ngRef(c: MockClusterDetail, name: string): { uuid: string; name: string } {
  const ng = findNgByName(c, name);
  if (!ng) throw new Error(`fixture: no nodegroup named ${name}`);
  return { uuid: ng.uuid, name: ng.name };
}
export { findNgByUuid };
