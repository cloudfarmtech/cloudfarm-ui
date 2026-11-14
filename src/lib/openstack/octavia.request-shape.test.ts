/**
 * @vitest-environment node
 */
/**
 * octavia.request-shape.test.ts — pins the exact request every Octavia client
 * function sends: path and query string, HTTP method, headers (none outside
 * `getLoadBalancer`, which `octavia.microversion.test.ts` covers) and the JSON
 * body, wrapped in its singular resource key and passed through verbatim.
 *
 * Mocks `apiFetch` and `serviceBase` so tests run without a browser or network.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => ({})) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: vi.fn(() => "/api/openstack/RegionOne/octavia/v2"),
}));

import { apiFetch } from "@/lib/api";
import { serviceBase } from "@/lib/openstack/catalog";
import {
  createHealthMonitor,
  createL7Policy,
  createL7Rule,
  createListener,
  createLoadBalancer,
  createMember,
  createPool,
  deleteHealthMonitor,
  deleteL7Policy,
  deleteL7Rule,
  deleteListener,
  deleteLoadBalancer,
  deleteMember,
  deletePool,
  failoverLoadBalancer,
  getHealthMonitor,
  getLoadBalancerStatus,
  listL7Policies,
  listL7Rules,
  listListeners,
  listLoadBalancers,
  listMembers,
  listOctaviaAvailabilityZones,
  listOctaviaFlavors,
  listPools,
  listProviders,
  updateHealthMonitor,
  updateL7Policy,
  updateL7Rule,
  updateListener,
  updateLoadBalancer,
  updateMember,
  updatePool,
} from "./octavia";

const mockApiFetch = vi.mocked(apiFetch);
const mockServiceBase = vi.mocked(serviceBase);
const BASE = "/api/openstack/RegionOne/octavia/v2";
const ODD = "weird id/slash";
const ODD_ENC = "weird%20id%2Fslash";

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue({});
  mockServiceBase.mockClear();
});

/** The single apiFetch call the function made, and that it resolved the
 *  Octavia base exactly once. */
function onlyCall() {
  expect(mockApiFetch).toHaveBeenCalledTimes(1);
  expect(mockServiceBase).toHaveBeenCalledTimes(1);
  expect(mockServiceBase).toHaveBeenCalledWith("octavia");
  return mockApiFetch.mock.calls[0]!;
}

/** A GET: the path is the only argument — no options, so no method and no headers. */
function expectGet(url: string) {
  expect(onlyCall()).toStrictEqual([url]);
}

/** A DELETE or a bodiless PUT: exactly `{ method }`, nothing else. */
function expectBodiless(url: string, method: string) {
  expect(onlyCall()).toStrictEqual([url, { method }]);
}

/** A write with a body: exactly `{ method, body }` (no headers), body parsed back. */
function expectWrite(url: string, method: string, body: unknown) {
  const [path, init] = onlyCall();
  expect(path).toBe(url);
  expect(Object.keys(init ?? {}).sort()).toEqual(["body", "method"]);
  expect(init!.method).toBe(method);
  expect(typeof init!.body).toBe("string");
  expect(JSON.parse(init!.body as string)).toStrictEqual(body);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

describe("listLoadBalancers", () => {
  it("GETs the load balancer collection with no query string when called without params", async () => {
    await listLoadBalancers();
    expectGet(`${BASE}/lbaas/loadbalancers`);
  });

  it("appends params as a URLSearchParams query in insertion order", async () => {
    await listLoadBalancers({ project_id: "p1", name: "a b&c" });
    expectGet(`${BASE}/lbaas/loadbalancers?project_id=p1&name=a+b%26c`);
  });

  it("appends a bare '?' when params is an empty object", async () => {
    await listLoadBalancers({});
    expectGet(`${BASE}/lbaas/loadbalancers?`);
  });
});

describe("getLoadBalancerStatus", () => {
  it("GETs the status tree of the encoded load balancer id", async () => {
    await getLoadBalancerStatus(ODD);
    expectGet(`${BASE}/lbaas/loadbalancers/${ODD_ENC}/status`);
  });
});

describe("listListeners", () => {
  it("GETs listeners filtered by the encoded loadbalancer_id", async () => {
    await listListeners(ODD);
    expectGet(`${BASE}/lbaas/listeners?loadbalancer_id=${ODD_ENC}`);
  });
});

describe("listPools", () => {
  it("GETs pools filtered by the encoded loadbalancer_id", async () => {
    await listPools(ODD);
    expectGet(`${BASE}/lbaas/pools?loadbalancer_id=${ODD_ENC}`);
  });
});

describe("listMembers", () => {
  it("GETs the members sub-collection of the encoded pool id", async () => {
    await listMembers(ODD);
    expectGet(`${BASE}/lbaas/pools/${ODD_ENC}/members`);
  });
});

describe("getHealthMonitor", () => {
  it("GETs one health monitor by encoded id, never the unfilterable collection", async () => {
    await getHealthMonitor(ODD);
    expectGet(`${BASE}/lbaas/healthmonitors/${ODD_ENC}`);
  });
});

describe("listL7Policies", () => {
  it("GETs L7 policies filtered by the encoded listener_id", async () => {
    await listL7Policies(ODD);
    expectGet(`${BASE}/lbaas/l7policies?listener_id=${ODD_ENC}`);
  });
});

describe("listL7Rules", () => {
  it("GETs the 'rules' sub-collection of the encoded policy id", async () => {
    await listL7Rules(ODD);
    expectGet(`${BASE}/lbaas/l7policies/${ODD_ENC}/rules`);
  });
});

describe("listProviders", () => {
  it("GETs the provider list", async () => {
    await listProviders();
    expectGet(`${BASE}/lbaas/providers`);
  });
});

describe("listOctaviaFlavors", () => {
  it("GETs the Octavia flavor list", async () => {
    await listOctaviaFlavors();
    expectGet(`${BASE}/lbaas/flavors`);
  });
});

describe("listOctaviaAvailabilityZones", () => {
  it("GETs the Octavia availability zone list", async () => {
    await listOctaviaAvailabilityZones();
    expectGet(`${BASE}/lbaas/availabilityzones`);
  });
});

// ---------------------------------------------------------------------------
// Load balancer root
// ---------------------------------------------------------------------------

describe("deleteLoadBalancer", () => {
  it("DELETEs the encoded id with cascade=true and no body", async () => {
    await deleteLoadBalancer(ODD);
    expectBodiless(`${BASE}/lbaas/loadbalancers/${ODD_ENC}?cascade=true`, "DELETE");
  });
});

describe("failoverLoadBalancer", () => {
  it("PUTs the failover action of the encoded id with no body", async () => {
    await failoverLoadBalancer(ODD);
    expectBodiless(`${BASE}/lbaas/loadbalancers/${ODD_ENC}/failover`, "PUT");
  });
});

describe("createLoadBalancer", () => {
  it("POSTs a minimal payload wrapped in 'loadbalancer'", async () => {
    await createLoadBalancer({ vip_subnet_id: "sub-1" });
    expectWrite(`${BASE}/lbaas/loadbalancers`, "POST", {
      loadbalancer: { vip_subnet_id: "sub-1" },
    });
  });

  it("POSTs the whole nested tree verbatim, TLS fields included, in one call", async () => {
    const payload = {
      name: "lb",
      description: "d",
      vip_network_id: "net-1",
      vip_address: "10.0.0.5",
      provider: "amphora" as const,
      flavor_id: "fl-1",
      availability_zone: "az1",
      admin_state_up: true,
      tags: ["a", "b"],
      listeners: [
        {
          protocol: "TERMINATED_HTTPS" as const,
          protocol_port: 443,
          name: "l1",
          connection_limit: 100,
          timeout_client_data: 50000,
          timeout_member_connect: 5000,
          timeout_member_data: 50000,
          timeout_tcp_inspect: 0,
          allowed_cidrs: ["10.0.0.0/8"],
          insert_headers: { "X-Forwarded-For": "true" },
          default_tls_container_ref: "https://kms/v1/secrets/s1",
          sni_container_refs: ["https://kms/v1/secrets/s2"],
          client_ca_tls_container_ref: "https://kms/v1/secrets/ca",
          client_crl_container_ref: "https://kms/v1/secrets/crl",
          client_authentication: "MANDATORY" as const,
          tls_ciphers: "ECDHE-RSA-AES256-GCM-SHA384",
          tls_versions: ["TLSv1.2" as const, "TLSv1.3" as const],
          alpn_protocols: ["h2", "http/1.1"],
          default_pool: {
            protocol: "HTTPS" as const,
            lb_algorithm: "ROUND_ROBIN" as const,
            name: "p1",
            session_persistence: { type: "APP_COOKIE", cookie_name: "sid" },
            tls_enabled: true,
            tls_container_ref: "https://kms/v1/secrets/cl",
            ca_tls_container_ref: "https://kms/v1/secrets/pca",
            crl_container_ref: "https://kms/v1/secrets/pcrl",
            tls_ciphers: "ECDHE",
            tls_versions: ["TLSv1.3" as const],
            alpn_protocols: ["h2"],
            members: [
              {
                address: "10.0.0.10",
                protocol_port: 8443,
                name: "m1",
                weight: 2,
                subnet_id: "sub-2",
                backup: false,
                monitor_address: "10.0.0.11",
                monitor_port: 9000,
              },
            ],
            healthmonitor: {
              type: "HTTPS" as const,
              delay: 5,
              timeout: 3,
              max_retries: 3,
              max_retries_down: 2,
              http_method: "GET",
              url_path: "/healthz",
              expected_codes: "200-204",
              http_version: 1.1,
              domain_name: "example.org",
            },
          },
        },
      ],
    };
    await createLoadBalancer(payload);
    expectWrite(`${BASE}/lbaas/loadbalancers`, "POST", { loadbalancer: payload });
  });

  it("drops keys whose value is undefined and keeps null ones", async () => {
    await createLoadBalancer({
      vip_subnet_id: "sub-1",
      name: undefined,
      listeners: [
        {
          protocol: "HTTP",
          protocol_port: 80,
          default_tls_container_ref: null,
          tls_versions: undefined,
        },
      ],
    });
    expectWrite(`${BASE}/lbaas/loadbalancers`, "POST", {
      loadbalancer: {
        vip_subnet_id: "sub-1",
        listeners: [{ protocol: "HTTP", protocol_port: 80, default_tls_container_ref: null }],
      },
    });
  });
});

describe("updateLoadBalancer", () => {
  it("PUTs the patch wrapped in 'loadbalancer' to the encoded id, tags included", async () => {
    await updateLoadBalancer(ODD, {
      name: "n",
      description: "",
      admin_state_up: false,
      tags: [],
    });
    expectWrite(`${BASE}/lbaas/loadbalancers/${ODD_ENC}`, "PUT", {
      loadbalancer: { name: "n", description: "", admin_state_up: false, tags: [] },
    });
  });

  it("PUTs an empty 'loadbalancer' object for an empty patch", async () => {
    await updateLoadBalancer("lb-1", {});
    expectWrite(`${BASE}/lbaas/loadbalancers/lb-1`, "PUT", { loadbalancer: {} });
  });
});

// ---------------------------------------------------------------------------
// Listener
// ---------------------------------------------------------------------------

describe("createListener", () => {
  it("POSTs a plain TCP listener wrapped in 'listener' with no TLS keys", async () => {
    await createListener({
      name: "l",
      protocol: "TCP",
      protocol_port: 22,
      loadbalancer_id: "lb-1",
    });
    expectWrite(`${BASE}/lbaas/listeners`, "POST", {
      listener: { name: "l", protocol: "TCP", protocol_port: 22, loadbalancer_id: "lb-1" },
    });
  });

  it("POSTs a TERMINATED_HTTPS listener with every TLS and tuning field verbatim", async () => {
    const payload = {
      name: "l",
      protocol: "TERMINATED_HTTPS" as const,
      protocol_port: 443,
      loadbalancer_id: "lb-1",
      connection_limit: -1,
      allowed_cidrs: ["0.0.0.0/0"],
      timeout_client_data: 1,
      timeout_tcp_inspect: 2,
      timeout_member_connect: 3,
      timeout_member_data: 4,
      default_tls_container_ref: "https://kms/v1/secrets/s1",
      sni_container_refs: ["https://kms/v1/secrets/s2", "https://kms/v1/secrets/s3"],
      client_ca_tls_container_ref: "https://kms/v1/secrets/ca",
      client_crl_container_ref: "https://kms/v1/secrets/crl",
      client_authentication: "OPTIONAL" as const,
      tls_ciphers: "ECDHE",
      tls_versions: ["TLSv1.2" as const],
      alpn_protocols: ["http/1.1"],
    };
    await createListener(payload);
    expectWrite(`${BASE}/lbaas/listeners`, "POST", { listener: payload });
  });
});

describe("updateListener", () => {
  it("PUTs the patch wrapped in 'listener' to the encoded id", async () => {
    await updateListener(ODD, { name: "n", admin_state_up: true, allowed_cidrs: [] });
    expectWrite(`${BASE}/lbaas/listeners/${ODD_ENC}`, "PUT", {
      listener: { name: "n", admin_state_up: true, allowed_cidrs: [] },
    });
  });

  it("sends null resets verbatim, so a timeout or TLS ref is cleared rather than omitted", async () => {
    await updateListener("l-1", {
      connection_limit: null,
      timeout_client_data: null,
      timeout_tcp_inspect: null,
      timeout_member_connect: null,
      timeout_member_data: null,
      default_tls_container_ref: null,
      sni_container_refs: null,
      client_ca_tls_container_ref: null,
      client_crl_container_ref: null,
      client_authentication: null,
      tls_ciphers: null,
      tls_versions: null,
      alpn_protocols: null,
    });
    expectWrite(`${BASE}/lbaas/listeners/l-1`, "PUT", {
      listener: {
        connection_limit: null,
        timeout_client_data: null,
        timeout_tcp_inspect: null,
        timeout_member_connect: null,
        timeout_member_data: null,
        default_tls_container_ref: null,
        sni_container_refs: null,
        client_ca_tls_container_ref: null,
        client_crl_container_ref: null,
        client_authentication: null,
        tls_ciphers: null,
        tls_versions: null,
        alpn_protocols: null,
      },
    });
  });

  it("omits keys set to undefined", async () => {
    await updateListener("l-1", { name: "n", tls_versions: undefined });
    expectWrite(`${BASE}/lbaas/listeners/l-1`, "PUT", { listener: { name: "n" } });
  });
});

describe("deleteListener", () => {
  it("DELETEs the encoded listener id with no body", async () => {
    await deleteListener(ODD);
    expectBodiless(`${BASE}/lbaas/listeners/${ODD_ENC}`, "DELETE");
  });
});

// ---------------------------------------------------------------------------
// Pool
// ---------------------------------------------------------------------------

describe("createPool", () => {
  it("POSTs a detached pool wrapped in 'pool' with no listener_id", async () => {
    await createPool({
      name: "p",
      protocol: "HTTP",
      lb_algorithm: "LEAST_CONNECTIONS",
      loadbalancer_id: "lb-1",
    });
    expectWrite(`${BASE}/lbaas/pools`, "POST", {
      pool: {
        name: "p",
        protocol: "HTTP",
        lb_algorithm: "LEAST_CONNECTIONS",
        loadbalancer_id: "lb-1",
      },
    });
  });

  it("POSTs listener_id, session persistence and re-encryption fields verbatim", async () => {
    const payload = {
      name: "p",
      protocol: "HTTPS" as const,
      lb_algorithm: "SOURCE_IP" as const,
      loadbalancer_id: "lb-1",
      listener_id: "l-1",
      session_persistence: { type: "HTTP_COOKIE" },
      tls_enabled: true,
      tls_container_ref: "https://kms/v1/secrets/cl",
      ca_tls_container_ref: "https://kms/v1/secrets/ca",
      crl_container_ref: "https://kms/v1/secrets/crl",
      tls_ciphers: "ECDHE",
      tls_versions: ["TLSv1.3" as const],
      alpn_protocols: ["h2", "http/1.1"],
    };
    await createPool(payload);
    expectWrite(`${BASE}/lbaas/pools`, "POST", { pool: payload });
  });

  it("sends session_persistence: null verbatim", async () => {
    await createPool({
      name: "p",
      protocol: "TCP",
      lb_algorithm: "ROUND_ROBIN",
      loadbalancer_id: "lb-1",
      session_persistence: null,
    });
    expectWrite(`${BASE}/lbaas/pools`, "POST", {
      pool: {
        name: "p",
        protocol: "TCP",
        lb_algorithm: "ROUND_ROBIN",
        loadbalancer_id: "lb-1",
        session_persistence: null,
      },
    });
  });
});

describe("updatePool", () => {
  it("PUTs the patch wrapped in 'pool' to the encoded id, lb_algorithm included", async () => {
    await updatePool(ODD, {
      name: "n",
      lb_algorithm: "SOURCE_IP_PORT",
      session_persistence: { type: "APP_COOKIE", cookie_name: "c" },
      admin_state_up: false,
    });
    expectWrite(`${BASE}/lbaas/pools/${ODD_ENC}`, "PUT", {
      pool: {
        name: "n",
        lb_algorithm: "SOURCE_IP_PORT",
        session_persistence: { type: "APP_COOKIE", cookie_name: "c" },
        admin_state_up: false,
      },
    });
  });

  it("sends null resets for session persistence and TLS fields verbatim", async () => {
    await updatePool("p-1", {
      session_persistence: null,
      tls_enabled: false,
      tls_container_ref: null,
      ca_tls_container_ref: null,
      crl_container_ref: null,
      tls_ciphers: null,
      tls_versions: null,
      alpn_protocols: null,
    });
    expectWrite(`${BASE}/lbaas/pools/p-1`, "PUT", {
      pool: {
        session_persistence: null,
        tls_enabled: false,
        tls_container_ref: null,
        ca_tls_container_ref: null,
        crl_container_ref: null,
        tls_ciphers: null,
        tls_versions: null,
        alpn_protocols: null,
      },
    });
  });
});

describe("deletePool", () => {
  it("DELETEs the encoded pool id with no body", async () => {
    await deletePool(ODD);
    expectBodiless(`${BASE}/lbaas/pools/${ODD_ENC}`, "DELETE");
  });
});

// ---------------------------------------------------------------------------
// Member
// ---------------------------------------------------------------------------

describe("createMember", () => {
  it("POSTs a member wrapped in 'member' under the encoded pool, subnet_id included", async () => {
    await createMember(ODD, {
      name: "m",
      address: "10.0.0.10",
      protocol_port: 80,
      weight: 0,
      backup: true,
      subnet_id: "sub-1",
    });
    expectWrite(`${BASE}/lbaas/pools/${ODD_ENC}/members`, "POST", {
      member: {
        name: "m",
        address: "10.0.0.10",
        protocol_port: 80,
        weight: 0,
        backup: true,
        subnet_id: "sub-1",
      },
    });
  });

  it("POSTs no subnet_id key when the caller leaves it out", async () => {
    await createMember("p-1", { address: "10.0.0.10", protocol_port: 80 });
    expectWrite(`${BASE}/lbaas/pools/p-1/members`, "POST", {
      member: { address: "10.0.0.10", protocol_port: 80 },
    });
  });
});

describe("updateMember", () => {
  it("PUTs the patch wrapped in 'member' to the encoded pool and member ids", async () => {
    await updateMember(ODD, "m/1", { name: "n", weight: 5, backup: false, admin_state_up: true });
    expectWrite(`${BASE}/lbaas/pools/${ODD_ENC}/members/m%2F1`, "PUT", {
      member: { name: "n", weight: 5, backup: false, admin_state_up: true },
    });
  });
});

describe("deleteMember", () => {
  it("DELETEs the encoded member under the encoded pool with no body", async () => {
    await deleteMember(ODD, "m/1");
    expectBodiless(`${BASE}/lbaas/pools/${ODD_ENC}/members/m%2F1`, "DELETE");
  });
});

// ---------------------------------------------------------------------------
// Health monitor
// ---------------------------------------------------------------------------

describe("createHealthMonitor", () => {
  it("POSTs a TCP monitor wrapped in 'healthmonitor' with no HTTP keys", async () => {
    await createHealthMonitor({
      type: "TCP",
      delay: 5,
      timeout: 3,
      max_retries: 3,
      pool_id: "p-1",
    });
    expectWrite(`${BASE}/lbaas/healthmonitors`, "POST", {
      healthmonitor: { type: "TCP", delay: 5, timeout: 3, max_retries: 3, pool_id: "p-1" },
    });
  });

  it("POSTs an HTTP monitor with its name, retries-down and HTTP fields verbatim", async () => {
    const payload = {
      name: "hm",
      type: "HTTP" as const,
      delay: 10,
      timeout: 5,
      max_retries: 4,
      max_retries_down: 2,
      pool_id: "p-1",
      http_method: "HEAD",
      url_path: "/ping",
      expected_codes: "200,202",
    };
    await createHealthMonitor(payload);
    expectWrite(`${BASE}/lbaas/healthmonitors`, "POST", { healthmonitor: payload });
  });
});

describe("updateHealthMonitor", () => {
  it("PUTs the patch wrapped in 'healthmonitor' to the encoded id", async () => {
    await updateHealthMonitor(ODD, {
      name: "n",
      delay: 7,
      timeout: 4,
      max_retries: 2,
      max_retries_down: 1,
      http_method: "GET",
      url_path: "/",
      expected_codes: "200",
    });
    expectWrite(`${BASE}/lbaas/healthmonitors/${ODD_ENC}`, "PUT", {
      healthmonitor: {
        name: "n",
        delay: 7,
        timeout: 4,
        max_retries: 2,
        max_retries_down: 1,
        http_method: "GET",
        url_path: "/",
        expected_codes: "200",
      },
    });
  });
});

describe("deleteHealthMonitor", () => {
  it("DELETEs the encoded health monitor id with no body", async () => {
    await deleteHealthMonitor(ODD);
    expectBodiless(`${BASE}/lbaas/healthmonitors/${ODD_ENC}`, "DELETE");
  });
});

// ---------------------------------------------------------------------------
// L7 policy
// ---------------------------------------------------------------------------

describe("createL7Policy", () => {
  it("POSTs a REDIRECT_TO_POOL policy wrapped in 'l7policy' with no URL keys", async () => {
    await createL7Policy({
      name: "pol",
      action: "REDIRECT_TO_POOL",
      position: 1,
      listener_id: "l-1",
      redirect_pool_id: "p-1",
    });
    expectWrite(`${BASE}/lbaas/l7policies`, "POST", {
      l7policy: {
        name: "pol",
        action: "REDIRECT_TO_POOL",
        position: 1,
        listener_id: "l-1",
        redirect_pool_id: "p-1",
      },
    });
  });

  it("POSTs a REDIRECT_TO_URL policy with its URL and HTTP code", async () => {
    await createL7Policy({
      name: "pol",
      action: "REDIRECT_TO_URL",
      position: 2,
      listener_id: "l-1",
      redirect_url: "https://example.org/",
      redirect_http_code: 301,
    });
    expectWrite(`${BASE}/lbaas/l7policies`, "POST", {
      l7policy: {
        name: "pol",
        action: "REDIRECT_TO_URL",
        position: 2,
        listener_id: "l-1",
        redirect_url: "https://example.org/",
        redirect_http_code: 301,
      },
    });
  });

  it("POSTs a REJECT policy with no redirect keys", async () => {
    await createL7Policy({ name: "pol", action: "REJECT", position: 1, listener_id: "l-1" });
    expectWrite(`${BASE}/lbaas/l7policies`, "POST", {
      l7policy: { name: "pol", action: "REJECT", position: 1, listener_id: "l-1" },
    });
  });
});

describe("updateL7Policy", () => {
  it("PUTs the patch wrapped in 'l7policy' to the encoded id", async () => {
    await updateL7Policy(ODD, {
      name: "n",
      action: "REDIRECT_PREFIX",
      position: 3,
      redirect_url: "https://example.org",
      redirect_http_code: 308,
    });
    expectWrite(`${BASE}/lbaas/l7policies/${ODD_ENC}`, "PUT", {
      l7policy: {
        name: "n",
        action: "REDIRECT_PREFIX",
        position: 3,
        redirect_url: "https://example.org",
        redirect_http_code: 308,
      },
    });
  });
});

describe("deleteL7Policy", () => {
  it("DELETEs the encoded L7 policy id with no body", async () => {
    await deleteL7Policy(ODD);
    expectBodiless(`${BASE}/lbaas/l7policies/${ODD_ENC}`, "DELETE");
  });
});

// ---------------------------------------------------------------------------
// L7 rule
// ---------------------------------------------------------------------------

describe("createL7Rule", () => {
  it("POSTs a PATH rule wrapped in 'rule' under the encoded policy, with no key", async () => {
    await createL7Rule(ODD, { type: "PATH", compare_type: "STARTS_WITH", value: "/api" });
    expectWrite(`${BASE}/lbaas/l7policies/${ODD_ENC}/rules`, "POST", {
      rule: { type: "PATH", compare_type: "STARTS_WITH", value: "/api" },
    });
  });

  it("POSTs a HEADER rule with its key, invert and admin_state_up", async () => {
    await createL7Rule("pol-1", {
      type: "HEADER",
      compare_type: "EQUAL_TO",
      value: "v",
      key: "X-Env",
      invert: true,
      admin_state_up: false,
    });
    expectWrite(`${BASE}/lbaas/l7policies/pol-1/rules`, "POST", {
      rule: {
        type: "HEADER",
        compare_type: "EQUAL_TO",
        value: "v",
        key: "X-Env",
        invert: true,
        admin_state_up: false,
      },
    });
  });
});

describe("updateL7Rule", () => {
  it("PUTs the patch wrapped in 'rule' to the encoded policy and rule ids", async () => {
    await updateL7Rule(ODD, "r/1", {
      type: "COOKIE",
      compare_type: "REGEX",
      value: "^a",
      key: "sid",
    });
    expectWrite(`${BASE}/lbaas/l7policies/${ODD_ENC}/rules/r%2F1`, "PUT", {
      rule: { type: "COOKIE", compare_type: "REGEX", value: "^a", key: "sid" },
    });
  });

  it("PUTs only the keys the patch carries", async () => {
    await updateL7Rule("pol-1", "r-1", { invert: false });
    expectWrite(`${BASE}/lbaas/l7policies/pol-1/rules/r-1`, "PUT", {
      rule: { invert: false },
    });
  });
});

describe("deleteL7Rule", () => {
  it("DELETEs the encoded rule under the encoded policy with no body", async () => {
    await deleteL7Rule(ODD, "r/1");
    expectBodiless(`${BASE}/lbaas/l7policies/${ODD_ENC}/rules/r%2F1`, "DELETE");
  });
});
