/**
 * @vitest-environment node
 */
/**
 * magnum.request-shape.test.ts — the exact request each Magnum call sends.
 *
 * Characterization tests: every request-issuing function in `magnum.ts` gets
 * its full path (with encoding), HTTP method, JSON body and headers asserted
 * here, so a refactor cannot change a wire request without a test noticing.
 *
 * The header split is the part most worth pinning. Nodegroup calls and the
 * resize/upgrade actions carry `OpenStack-API-Version: container-infra 1.9`;
 * the plain cluster, template and certificate calls, and cluster create and
 * delete, carry no headers at all.
 *
 * Mocks `apiFetch` and `serviceBase`; no browser, no network.
 */

import { vi, expect, describe, it, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => ({})) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: vi.fn((svc: string) => `/api/openstack/RegionOne/${svc}/v1`),
}));

import { apiFetch } from "@/lib/api";
import { serviceBase } from "@/lib/openstack/catalog";
import {
  createCluster,
  createNodegroup,
  deleteCluster,
  deleteNodegroup,
  getCluster,
  getClusterCertificate,
  getClusterTemplate,
  getNodegroups,
  listClusters,
  listClusterTemplates,
  resizeCluster,
  resizeNodegroup,
  signClusterCertificate,
  upgradeCluster,
} from "./magnum";

const mockApiFetch = vi.mocked(apiFetch);
const mockServiceBase = vi.mocked(serviceBase);
const BASE = "/api/openstack/RegionOne/magnum/v1";
const V19 = { "OpenStack-API-Version": "container-infra 1.9" };

/** An id carrying a slash, a space and a `?` — each must be percent-encoded. */
const ODD_ID = "a/b c?d";
const ODD_ID_ENC = "a%2Fb%20c%3Fd";

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue({});
  mockServiceBase.mockClear();
});

/** The n-th request as path, method, parsed body and headers. */
function request(n = 0) {
  const [path, options] = mockApiFetch.mock.calls[n];
  const body = options?.body;
  return {
    path,
    method: options?.method,
    body: typeof body === "string" ? (JSON.parse(body) as unknown) : body,
    headers: options?.headers,
  };
}

/** Asserts one request was sent, resolved against the `magnum` catalog entry. */
function expectOneMagnumRequest() {
  expect(mockApiFetch).toHaveBeenCalledTimes(1);
  expect(mockServiceBase).toHaveBeenCalledWith("magnum");
  expect(mockServiceBase.mock.calls.every(([svc]) => svc === "magnum")).toBe(true);
}

/* --------------------------------- clusters --------------------------------- */

describe("listClusters", () => {
  it("GETs /clusters once with no body or headers", async () => {
    await listClusters();
    expectOneMagnumRequest();
    expect(request()).toEqual({
      path: `${BASE}/clusters`,
      method: undefined,
      body: undefined,
      headers: undefined,
    });
  });

  it("follows no next link", async () => {
    mockApiFetch.mockResolvedValueOnce({ clusters: [], next: `${BASE}/clusters?marker=x` });
    await listClusters();
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });
});

describe("getCluster", () => {
  it("GETs /clusters/{id} with no body or headers", async () => {
    await getCluster("c-1");
    expectOneMagnumRequest();
    expect(request()).toEqual({
      path: `${BASE}/clusters/c-1`,
      method: undefined,
      body: undefined,
      headers: undefined,
    });
  });

  it("percent-encodes the cluster id", async () => {
    await getCluster(ODD_ID);
    expect(request().path).toBe(`${BASE}/clusters/${ODD_ID_ENC}`);
  });
});

describe("createCluster", () => {
  it("POSTs the payload unwrapped to /clusters with no headers", async () => {
    await createCluster({
      name: "k8s-a",
      cluster_template_id: "tpl-1",
      master_count: 1,
      node_count: 2,
    });
    expectOneMagnumRequest();
    expect(request()).toEqual({
      path: `${BASE}/clusters`,
      method: "POST",
      body: { name: "k8s-a", cluster_template_id: "tpl-1", master_count: 1, node_count: 2 },
      headers: undefined,
    });
  });

  it("sends every optional field as given", async () => {
    await createCluster({
      name: "k8s-a",
      cluster_template_id: "tpl-1",
      master_count: 3,
      node_count: 5,
      keypair: "kp-1",
      flavor_id: "m1.large",
      master_flavor_id: "m1.medium",
      fixed_network: "net-1",
      fixed_subnet: "sub-1",
      labels: { kube_tag: "v1.31.2", auto_healing_enabled: "true" },
      merge_labels: true,
    });
    expect(request().body).toEqual({
      name: "k8s-a",
      cluster_template_id: "tpl-1",
      master_count: 3,
      node_count: 5,
      keypair: "kp-1",
      flavor_id: "m1.large",
      master_flavor_id: "m1.medium",
      fixed_network: "net-1",
      fixed_subnet: "sub-1",
      labels: { kube_tag: "v1.31.2", auto_healing_enabled: "true" },
      merge_labels: true,
    });
  });

  it("drops optional keys whose value is undefined", async () => {
    await createCluster({
      name: "k8s-a",
      cluster_template_id: "tpl-1",
      master_count: 1,
      node_count: 1,
      keypair: undefined,
      labels: undefined,
    });
    expect(request().body).toEqual({
      name: "k8s-a",
      cluster_template_id: "tpl-1",
      master_count: 1,
      node_count: 1,
    });
  });
});

describe("deleteCluster", () => {
  it("DELETEs /clusters/{id} with no body or headers", async () => {
    await deleteCluster("c-1");
    expectOneMagnumRequest();
    expect(request()).toEqual({
      path: `${BASE}/clusters/c-1`,
      method: "DELETE",
      body: undefined,
      headers: undefined,
    });
  });

  it("percent-encodes the cluster id", async () => {
    await deleteCluster(ODD_ID);
    expect(request().path).toBe(`${BASE}/clusters/${ODD_ID_ENC}`);
  });
});

/* -------------------------------- templates -------------------------------- */

describe("listClusterTemplates", () => {
  it("GETs /clustertemplates once with no body or headers", async () => {
    await listClusterTemplates();
    expectOneMagnumRequest();
    expect(request()).toEqual({
      path: `${BASE}/clustertemplates`,
      method: undefined,
      body: undefined,
      headers: undefined,
    });
  });
});

describe("getClusterTemplate", () => {
  it("GETs /clustertemplates/{id} with no body or headers", async () => {
    await getClusterTemplate("tpl-1");
    expectOneMagnumRequest();
    expect(request()).toEqual({
      path: `${BASE}/clustertemplates/tpl-1`,
      method: undefined,
      body: undefined,
      headers: undefined,
    });
  });

  it("percent-encodes the template id", async () => {
    await getClusterTemplate(ODD_ID);
    expect(request().path).toBe(`${BASE}/clustertemplates/${ODD_ID_ENC}`);
  });
});

/* ------------------------------- certificates ------------------------------- */

describe("getClusterCertificate", () => {
  it("GETs /certificates/{cluster} with no body or headers", async () => {
    await getClusterCertificate("c-1");
    expectOneMagnumRequest();
    expect(request()).toEqual({
      path: `${BASE}/certificates/c-1`,
      method: undefined,
      body: undefined,
      headers: undefined,
    });
  });

  it("percent-encodes the cluster id", async () => {
    await getClusterCertificate(ODD_ID);
    expect(request().path).toBe(`${BASE}/certificates/${ODD_ID_ENC}`);
  });
});

describe("signClusterCertificate", () => {
  it("POSTs the cluster id and CSR to /certificates with no headers", async () => {
    const csr = "-----BEGIN CERTIFICATE REQUEST-----\nMIIB\n-----END CERTIFICATE REQUEST-----\n";
    await signClusterCertificate("c-1", csr);
    expectOneMagnumRequest();
    expect(request()).toEqual({
      path: `${BASE}/certificates`,
      method: "POST",
      body: { cluster_uuid: "c-1", csr },
      headers: undefined,
    });
  });

  it("puts the cluster id in the body verbatim, not in the path", async () => {
    await signClusterCertificate(ODD_ID, "csr");
    expect(request().path).toBe(`${BASE}/certificates`);
    expect(request().body).toEqual({ cluster_uuid: ODD_ID, csr: "csr" });
  });
});

/* --------------------------------- actions ---------------------------------- */

describe("resizeCluster", () => {
  it("POSTs node_count to /clusters/{id}/actions/resize with the 1.9 header", async () => {
    await resizeCluster("c-1", { node_count: 4 });
    expectOneMagnumRequest();
    expect(request()).toEqual({
      path: `${BASE}/clusters/c-1/actions/resize`,
      method: "POST",
      body: { node_count: 4 },
      headers: V19,
    });
  });

  it("adds the nodegroup key when one is given", async () => {
    await resizeCluster("c-1", { node_count: 3, nodegroup: "ng-1" });
    expect(request().body).toEqual({ node_count: 3, nodegroup: "ng-1" });
  });

  it("drops a nodegroup key whose value is undefined", async () => {
    await resizeCluster("c-1", { node_count: 3, nodegroup: undefined });
    expect(request().body).toEqual({ node_count: 3 });
  });

  it("sends node_count 0 as a number", async () => {
    await resizeCluster("c-1", { node_count: 0 });
    expect(request().body).toEqual({ node_count: 0 });
  });

  it("percent-encodes the cluster id", async () => {
    await resizeCluster(ODD_ID, { node_count: 1 });
    expect(request().path).toBe(`${BASE}/clusters/${ODD_ID_ENC}/actions/resize`);
  });
});

describe("upgradeCluster", () => {
  it("POSTs cluster_template to /clusters/{id}/actions/upgrade with the 1.9 header", async () => {
    await upgradeCluster("c-1", { cluster_template: "tpl-2" });
    expectOneMagnumRequest();
    expect(request()).toEqual({
      path: `${BASE}/clusters/c-1/actions/upgrade`,
      method: "POST",
      body: { cluster_template: "tpl-2" },
      headers: V19,
    });
  });

  it("adds the nodegroup key when one is given", async () => {
    await upgradeCluster("c-1", { cluster_template: "tpl-2", nodegroup: "ng-1" });
    expect(request().body).toEqual({ cluster_template: "tpl-2", nodegroup: "ng-1" });
  });

  it("percent-encodes the cluster id", async () => {
    await upgradeCluster(ODD_ID, { cluster_template: "tpl-2" });
    expect(request().path).toBe(`${BASE}/clusters/${ODD_ID_ENC}/actions/upgrade`);
  });
});

/* -------------------------------- nodegroups -------------------------------- */

describe("getNodegroups", () => {
  it("GETs /clusters/{id}/nodegroups with the 1.9 header and no body", async () => {
    await getNodegroups("c-1");
    expectOneMagnumRequest();
    expect(request()).toEqual({
      path: `${BASE}/clusters/c-1/nodegroups`,
      method: undefined,
      body: undefined,
      headers: V19,
    });
  });

  it("percent-encodes the cluster id", async () => {
    await getNodegroups(ODD_ID);
    expect(request().path).toBe(`${BASE}/clusters/${ODD_ID_ENC}/nodegroups`);
  });

  it("unwraps the envelope, and returns [] when it is missing", async () => {
    mockApiFetch.mockResolvedValueOnce({ nodegroups: [{ uuid: "ng-1" }] });
    await expect(getNodegroups("c-1")).resolves.toEqual([{ uuid: "ng-1" }]);
    mockApiFetch.mockResolvedValueOnce({});
    await expect(getNodegroups("c-1")).resolves.toEqual([]);
  });
});

describe("createNodegroup", () => {
  it("POSTs the payload unwrapped to /clusters/{id}/nodegroups with the 1.9 header", async () => {
    await createNodegroup("c-1", { name: "workers-b", node_count: 2 });
    expectOneMagnumRequest();
    expect(request()).toEqual({
      path: `${BASE}/clusters/c-1/nodegroups`,
      method: "POST",
      body: { name: "workers-b", node_count: 2 },
      headers: V19,
    });
  });

  it("sends every optional field as given", async () => {
    await createNodegroup("c-1", {
      name: "workers-b",
      role: "worker",
      flavor_id: "m1.large",
      node_count: 2,
      min_node_count: 1,
      max_node_count: 5,
      labels: { boot_volume_size: "40" },
      merge_labels: true,
    });
    expect(request().body).toEqual({
      name: "workers-b",
      role: "worker",
      flavor_id: "m1.large",
      node_count: 2,
      min_node_count: 1,
      max_node_count: 5,
      labels: { boot_volume_size: "40" },
      merge_labels: true,
    });
  });

  it("omits keys whose value is undefined and keeps falsy defined values", async () => {
    await createNodegroup("c-1", {
      name: "workers-b",
      role: undefined,
      flavor_id: undefined,
      node_count: 0,
      min_node_count: 0,
      max_node_count: undefined,
      merge_labels: false,
    });
    expect(request().body).toEqual({
      name: "workers-b",
      node_count: 0,
      min_node_count: 0,
      merge_labels: false,
    });
  });

  it("percent-encodes the cluster id", async () => {
    await createNodegroup(ODD_ID, { name: "n", node_count: 1 });
    expect(request().path).toBe(`${BASE}/clusters/${ODD_ID_ENC}/nodegroups`);
  });
});

describe("resizeNodegroup", () => {
  it("POSTs to the CLUSTER resize action with the nodegroup id in the body and the 1.9 header", async () => {
    await resizeNodegroup("c-1", "ng-uuid-1", { node_count: 6 });
    expectOneMagnumRequest();
    expect(request()).toEqual({
      path: `${BASE}/clusters/c-1/actions/resize`,
      method: "POST",
      body: { node_count: 6, nodegroup: "ng-uuid-1" },
      headers: V19,
    });
  });

  it("sends only node_count and nodegroup, whatever else the body object carries", async () => {
    const body = { node_count: 2, min_node_count: 1 } as { node_count: number };
    await resizeNodegroup("c-1", "ng-uuid-1", body);
    expect(request().body).toEqual({ node_count: 2, nodegroup: "ng-uuid-1" });
  });

  it("encodes the cluster id in the path and keeps the nodegroup id verbatim in the body", async () => {
    await resizeNodegroup(ODD_ID, ODD_ID, { node_count: 1 });
    expect(request().path).toBe(`${BASE}/clusters/${ODD_ID_ENC}/actions/resize`);
    expect(request().body).toEqual({ node_count: 1, nodegroup: ODD_ID });
  });
});

describe("deleteNodegroup", () => {
  it("DELETEs /clusters/{id}/nodegroups/{ng} with the 1.9 header and no body", async () => {
    await deleteNodegroup("c-1", "ng-1");
    expectOneMagnumRequest();
    expect(request()).toEqual({
      path: `${BASE}/clusters/c-1/nodegroups/ng-1`,
      method: "DELETE",
      body: undefined,
      headers: V19,
    });
  });

  it("percent-encodes both the cluster id and the nodegroup id", async () => {
    await deleteNodegroup(ODD_ID, "ng 2/x");
    expect(request().path).toBe(`${BASE}/clusters/${ODD_ID_ENC}/nodegroups/ng%202%2Fx`);
  });
});
