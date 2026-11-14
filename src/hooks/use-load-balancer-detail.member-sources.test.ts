/**
 * use-load-balancer-detail.member-sources.test.ts — the project-wide Neutron
 * reads (ports, floating IPs, subnets) behind member → instance resolution and
 * the Add Member subnet fallback are their own query, and do not poll.
 *
 *  - the Octavia reads keep their poll cadence;
 *  - `GET /ports`, `GET /floatingips` and `GET /subnets` (unfiltered) are read
 *    off the load-balancer poll: on their own slow refresh, on
 *    `refreshMemberSources`, and on the settled cadence only while one failed;
 *  - they wait for the primary read, like the enrichment;
 *  - their data still reaches the view, and the Listeners section waits for it.
 *
 * Octavia and Neutron are MOCKED; the view assembler is replaced by a pass-
 * through so the test reads exactly what the hook hands it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: "p1", region: "fra1" }),
}));
vi.mock("@/lib/openstack/octavia", () => ({
  getLoadBalancer: vi.fn(),
  getLoadBalancerStatus: vi.fn(),
  getLoadBalancerStats: vi.fn(),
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
vi.mock("@/app/[type]/[id]/_components/load-balancers-detail-view", () => ({
  assembleLoadBalancerDetailView: (reads: unknown) => reads,
}));

import { ApiError } from "@/lib/api";
import * as octavia from "@/lib/openstack/octavia";
import * as neutron from "@/lib/openstack/neutron";
import {
  MEMBER_SOURCES_REFRESH_MS,
  POLL_SETTLED_MS,
  useLoadBalancerDetail,
} from "./use-load-balancer-detail";

const LB = {
  id: "lb-1",
  name: "web",
  provisioning_status: "ACTIVE",
  operating_status: "ONLINE",
  vip_port_id: "vip-port",
  vip_subnet_id: "vip-subnet",
} as octavia.LoadBalancer;

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client }, children);
  };
}

/** Calls to a Neutron list read made WITHOUT a filter — the project-wide ones. */
const unfiltered = (fn: (...args: never[]) => unknown) =>
  vi.mocked(fn).mock.calls.filter((c) => c.length === 0 || c[0] === undefined).length;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(octavia.getLoadBalancer).mockResolvedValue({ loadbalancer: LB });
  vi.mocked(octavia.getLoadBalancerStatus).mockResolvedValue({
    statuses: {
      loadbalancer: {
        id: "lb-1",
        name: "web",
        provisioning_status: "ACTIVE",
        operating_status: "ONLINE",
        listeners: [],
      },
    },
  } as Awaited<ReturnType<typeof octavia.getLoadBalancerStatus>>);
  vi.mocked(octavia.getLoadBalancerStats).mockResolvedValue({
    stats: {} as octavia.LoadBalancerStats,
  } as Awaited<ReturnType<typeof octavia.getLoadBalancerStats>>);
  vi.mocked(octavia.listListeners).mockResolvedValue({ listeners: [] });
  vi.mocked(octavia.listPools).mockResolvedValue({ pools: [] });
  vi.mocked(neutron.listFloatingIps).mockResolvedValue({ floatingips: [] });
  vi.mocked(neutron.listSubnets).mockResolvedValue({ subnets: [] });
  vi.mocked(neutron.listNetworks).mockResolvedValue({ networks: [] });
  vi.mocked(neutron.listPorts).mockResolvedValue({
    ports: [{ id: "member-port" } as neutron.Port],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useLoadBalancerDetail — member sources", () => {
  it("polls the Octavia reads but reads the project-wide Neutron lists once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result } = renderHook(() => useLoadBalancerDetail("lb-1"), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.sectionStates.listeners).toBe("ready"));

    expect(neutron.listPorts).toHaveBeenCalledTimes(1);
    expect(unfiltered(neutron.listFloatingIps)).toBe(1);
    expect(unfiltered(neutron.listSubnets)).toBe(1);
    const statusReads = vi.mocked(octavia.getLoadBalancerStatus).mock.calls.length;
    const poolReads = vi.mocked(octavia.listPools).mock.calls.length;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_SETTLED_MS * 2 + 1_000);
    });

    // The Octavia tree and its enrichment keep polling …
    expect(vi.mocked(octavia.getLoadBalancerStatus).mock.calls.length).toBeGreaterThan(statusReads);
    expect(vi.mocked(octavia.listPools).mock.calls.length).toBeGreaterThan(poolReads);
    // … and so do the VIP-scoped Neutron reads riding with it …
    expect(neutron.listFloatingIps).toHaveBeenCalledWith({ port_id: "vip-port" });
    // … while the project-wide ones are not re-read.
    expect(neutron.listPorts).toHaveBeenCalledTimes(1);
    expect(unfiltered(neutron.listFloatingIps)).toBe(1);
    expect(unfiltered(neutron.listSubnets)).toBe(1);
  });

  it("refreshes the member sources on the slow cadence, so a new instance resolves without a reload", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result } = renderHook(() => useLoadBalancerDetail("lb-1"), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.sectionStates.listeners).toBe("ready"));
    expect(neutron.listPorts).toHaveBeenCalledTimes(1);

    vi.mocked(neutron.listPorts).mockResolvedValue({
      ports: [{ id: "member-port" } as neutron.Port, { id: "new-port" } as neutron.Port],
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MEMBER_SOURCES_REFRESH_MS + 500);
    });
    await waitFor(() =>
      expect(
        (result.current.view as unknown as { ports: neutron.Port[] }).ports.map((p) => p.id),
      ).toEqual(["member-port", "new-port"]),
    );
    expect(neutron.listPorts).toHaveBeenCalledTimes(2);
  });

  it("re-reads the member sources on refreshMemberSources (a member dialog opening)", async () => {
    const { result } = renderHook(() => useLoadBalancerDetail("lb-1"), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.sectionStates.listeners).toBe("ready"));
    expect(neutron.listPorts).toHaveBeenCalledTimes(1);

    await act(async () => {
      result.current.refreshMemberSources();
    });
    await waitFor(() => expect(neutron.listPorts).toHaveBeenCalledTimes(2));
    expect(unfiltered(neutron.listSubnets)).toBe(2);
  });

  it("does not read the member sources for a load balancer that is gone", async () => {
    vi.mocked(octavia.getLoadBalancer).mockRejectedValue(new ApiError("gone", 404, "unknown"));
    const { result } = renderHook(() => useLoadBalancerDetail("lb-1"), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.pageState).toBe("not-found"));
    expect(neutron.listPorts).not.toHaveBeenCalled();
  });

  it("hands the member sources to the view", async () => {
    const { result } = renderHook(() => useLoadBalancerDetail("lb-1"), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.sectionStates.listeners).toBe("ready"));
    const reads = result.current.view as unknown as { ports: neutron.Port[] };
    expect(reads.ports.map((p) => p.id)).toEqual(["member-port"]);
  });

  it("keeps the Listeners section loading until the member sources land", async () => {
    let release: (v: { ports: neutron.Port[] }) => void = () => {};
    vi.mocked(neutron.listPorts).mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const { result } = renderHook(() => useLoadBalancerDetail("lb-1"), { wrapper: wrapper() });
    await waitFor(() => expect(octavia.listPools).toHaveBeenCalled());
    await waitFor(() => expect(octavia.getLoadBalancerStatus).toHaveBeenCalled());
    expect(result.current.sectionStates.listeners).toBe("loading");

    await act(async () => {
      release({ ports: [] });
    });
    await waitFor(() => expect(result.current.sectionStates.listeners).toBe("ready"));
  });

  it("re-reads a failed project-wide read on the settled cadence until it recovers, then stops", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(neutron.listPorts)
      .mockRejectedValueOnce(new Error("neutron down"))
      .mockResolvedValue({ ports: [{ id: "member-port" } as neutron.Port] });
    const { result } = renderHook(() => useLoadBalancerDetail("lb-1"), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.sectionStates.listeners).toBe("ready"));
    expect(neutron.listPorts).toHaveBeenCalledTimes(1);
    expect((result.current.view as unknown as { ports: neutron.Port[] }).ports).toEqual([]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_SETTLED_MS + 500);
    });
    await waitFor(() =>
      expect(
        (result.current.view as unknown as { ports: neutron.Port[] }).ports.map((p) => p.id),
      ).toEqual(["member-port"]),
    );
    expect(neutron.listPorts).toHaveBeenCalledTimes(2);

    // Recovered: no further polling.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_SETTLED_MS * 2 + 500);
    });
    expect(neutron.listPorts).toHaveBeenCalledTimes(2);
  });

  it("degrades to unresolved members when the project-wide reads fail — the section stays up", async () => {
    vi.mocked(neutron.listPorts).mockRejectedValue(new Error("neutron down"));
    const { result } = renderHook(() => useLoadBalancerDetail("lb-1"), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.sectionStates.listeners).toBe("ready"));
    const reads = result.current.view as unknown as { ports: neutron.Port[] };
    expect(reads.ports).toEqual([]);
  });
});
