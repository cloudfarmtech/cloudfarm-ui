/**
 * @vitest-environment node
 */
/**
 * use-load-balancer-detail.enrichment.test.ts — which rejected enrichment read
 * is a degraded attribute, and which one is the Listeners section's error.
 *
 * `fetchEnrichment` settles every read on its own, so a rejection reaches the
 * screen as an empty array — and the tree renders an empty array as an ANSWER:
 * "No members yet.", "No L7 policies: all traffic on this listener goes to the
 * default pool.", "No health monitor". `treeReadFailed` is what separates
 * "Octavia says there are none" from "nobody asked successfully"; see
 * `listenersSectionState` for what the section does with it.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

import { ApiError } from "@/lib/api";
import * as octavia from "@/lib/openstack/octavia";
import * as neutron from "@/lib/openstack/neutron";

import {
  MEMBER_SOURCES_REFRESH_MS,
  POLL_SETTLED_MS,
  fetchEnrichment,
  fetchMemberSources,
  memberSourcesRefetch,
} from "./use-load-balancer-detail";

vi.mock("@/lib/openstack/octavia", () => ({
  listListeners: vi.fn(),
  listPools: vi.fn(),
  listMembers: vi.fn(),
  listL7Policies: vi.fn(),
  listL7Rules: vi.fn(),
  getHealthMonitor: vi.fn(),
}));

vi.mock("@/lib/openstack/neutron", () => ({
  listFloatingIps: vi.fn(),
  listSubnets: vi.fn(),
  listNetworks: vi.fn(),
  listPorts: vi.fn(),
}));

const LB = {
  id: "lb-1",
  vip_port_id: "port-1",
  vip_subnet_id: "subnet-1",
  vip_network_id: "net-1",
} as octavia.LoadBalancer;

const LISTENER = { id: "lis-1" } as octavia.Listener;
const POOL = { id: "pool-1", healthmonitor_id: "hm-1" } as octavia.Pool;

/** Every read answers; each test then makes exactly one of them reject. */
function allGreen() {
  vi.mocked(octavia.listListeners).mockResolvedValue({ listeners: [LISTENER] });
  vi.mocked(octavia.listPools).mockResolvedValue({ pools: [POOL] });
  vi.mocked(octavia.listMembers).mockResolvedValue({ members: [] });
  vi.mocked(octavia.listL7Policies).mockResolvedValue({ l7policies: [] });
  vi.mocked(octavia.listL7Rules).mockResolvedValue({ rules: [] });
  vi.mocked(octavia.getHealthMonitor).mockResolvedValue({
    healthmonitor: { id: "hm-1" } as octavia.HealthMonitor,
  });
  vi.mocked(neutron.listFloatingIps).mockResolvedValue({ floatingips: [] });
  vi.mocked(neutron.listSubnets).mockResolvedValue({ subnets: [] });
  vi.mocked(neutron.listNetworks).mockResolvedValue({ networks: [] });
  vi.mocked(neutron.listPorts).mockResolvedValue({ ports: [] });
}

const outage = () => new ApiError("The service is temporarily unavailable.", 503, "unavailable");
const gone = () => new ApiError("Request failed (404).", 404, "unknown");

describe("fetchEnrichment — treeReadFailed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    allGreen();
  });

  it("is false when every read answered", async () => {
    const out = await fetchEnrichment("lb-1", LB);
    expect(out.treeReadFailed).toBe(false);
  });

  it.each([
    ["the pool read", () => vi.mocked(octavia.listPools).mockRejectedValue(outage())],
    ["the member read", () => vi.mocked(octavia.listMembers).mockRejectedValue(outage())],
    ["the L7 policy read", () => vi.mocked(octavia.listL7Policies).mockRejectedValue(outage())],
    ["the health monitor read", () => vi.mocked(octavia.getHealthMonitor).mockRejectedValue(outage())],
  ])("is true when %s failed — the tree would answer for it", async (_label, fail) => {
    fail();
    const out = await fetchEnrichment("lb-1", LB);
    expect(out.treeReadFailed).toBe(true);
  });

  it("is true when the flat listener read failed — it is what the L7 reads fan out over", async () => {
    // Its own attributes (protocol, port) degrade harmlessly, but every
    // listener also loses its L7 policies, and the tree states that as a fact.
    vi.mocked(octavia.listListeners).mockRejectedValue(outage());
    const out = await fetchEnrichment("lb-1", LB);
    expect(out.treeReadFailed).toBe(true);
    expect(octavia.listL7Policies).not.toHaveBeenCalled();
  });

  it("is true when an L7 policy's rule read failed", async () => {
    vi.mocked(octavia.listL7Policies).mockResolvedValue({
      l7policies: [{ id: "pol-1" } as octavia.L7Policy],
    });
    vi.mocked(octavia.listL7Rules).mockRejectedValue(outage());
    const out = await fetchEnrichment("lb-1", LB);
    expect(out.treeReadFailed).toBe(true);
  });

  it("is false on a 404 — the object is gone, so the empty answer is true", async () => {
    // A pool deleted between the status read and its member read, or a stale
    // `healthmonitor_id` on a monitor that has been removed.
    vi.mocked(octavia.listMembers).mockRejectedValue(gone());
    vi.mocked(octavia.getHealthMonitor).mockRejectedValue(gone());
    const out = await fetchEnrichment("lb-1", LB);
    expect(out.treeReadFailed).toBe(false);
    expect(out.membersByPool["pool-1"]).toEqual([]);
    expect(out.healthMonitors).toEqual([]);
  });

  it("stays false for a Neutron read — those degrade an attribute, never a claim", async () => {
    // The VIP names and the bound floating IP are the Overview's labels.
    // Losing them costs a link, not an answer about what the load balancer
    // contains.
    vi.mocked(neutron.listSubnets).mockRejectedValue(outage());
    vi.mocked(neutron.listNetworks).mockRejectedValue(outage());
    vi.mocked(neutron.listFloatingIps).mockRejectedValue(outage());
    const out = await fetchEnrichment("lb-1", LB);
    expect(out.treeReadFailed).toBe(false);
    expect(out.vipSubnetName).toBeNull();
    expect(out.floatingIp).toBeNull();
  });

  it("issues only VIP-scoped Neutron reads — the project-wide ones are the member sources", async () => {
    await fetchEnrichment("lb-1", LB);
    expect(neutron.listPorts).not.toHaveBeenCalled();
    expect(neutron.listFloatingIps).toHaveBeenCalledTimes(1);
    expect(neutron.listFloatingIps).toHaveBeenCalledWith({ port_id: "port-1" });
    expect(neutron.listSubnets).toHaveBeenCalledTimes(1);
    expect(neutron.listSubnets).toHaveBeenCalledWith({ id: "subnet-1" });
  });
});

describe("fetchMemberSources", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    allGreen();
  });

  it("reads ports, floating IPs and subnets project-wide, unfiltered", async () => {
    vi.mocked(neutron.listPorts).mockResolvedValue({ ports: [{ id: "p1" } as neutron.Port] });
    const out = await fetchMemberSources();
    expect(neutron.listPorts).toHaveBeenCalledWith();
    expect(neutron.listFloatingIps).toHaveBeenCalledWith();
    expect(neutron.listSubnets).toHaveBeenCalledWith();
    expect(out.ports.map((p) => p.id)).toEqual(["p1"]);
  });

  it("degrades each rejected read to an empty list, as the members' fallback expects", async () => {
    vi.mocked(neutron.listPorts).mockRejectedValue(outage());
    vi.mocked(neutron.listFloatingIps).mockRejectedValue(outage());
    vi.mocked(neutron.listSubnets).mockRejectedValue(outage());
    await expect(fetchMemberSources()).resolves.toEqual({
      readFailed: true,
      ports: [],
      allFloatingIps: [],
      subnets: [],
    });
  });

  it("reports readFailed for any one rejected read, and not when all answer", async () => {
    expect((await fetchMemberSources()).readFailed).toBe(false);
    vi.mocked(neutron.listSubnets).mockRejectedValue(outage());
    const out = await fetchMemberSources();
    expect(out.readFailed).toBe(true);
    expect(out.ports).toEqual([]);
  });
});

describe("memberSourcesRefetch", () => {
  it("refreshes slowly while every read answered", () => {
    expect(memberSourcesRefetch({ state: { status: "success", data: { readFailed: false } } })).toBe(
      MEMBER_SOURCES_REFRESH_MS,
    );
    expect(memberSourcesRefetch({ state: { status: "pending" } })).toBe(MEMBER_SOURCES_REFRESH_MS);
    expect(MEMBER_SOURCES_REFRESH_MS).toBeGreaterThan(POLL_SETTLED_MS);
  });

  it("polls at the settled cadence while a read failed or the query errored", () => {
    expect(memberSourcesRefetch({ state: { status: "success", data: { readFailed: true } } })).toBe(
      POLL_SETTLED_MS,
    );
    expect(memberSourcesRefetch({ state: { status: "error" } })).toBe(POLL_SETTLED_MS);
  });
});
