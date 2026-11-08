/**
 * use-create-port.pickers.test.ts — unit tests for `useCreatePortPickers`, the
 * hook holding CreatePortDialog's three picker `useQuery` calls.
 *
 * Scope:
 *  - wires the right create-picker query keys + queryFns and resolves the
 *    mocked Neutron data for networks / subnets / security groups;
 *  - the `open`-gating: with `open=false` none of the three queries fetch —
 *    the correctness guard against a timing regression, since the dialog is
 *    persistently mounted and gating avoids over-fetching on every Ports page
 *    load. Mirrors the wrapper pattern in `use-backups.test.ts`.
 *
 * Neutron is MOCKED — no real network. `useScope` is stubbed
 * so the queries are enabled offline.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/openstack/neutron", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/neutron")>();
  return {
    ...actual,
    listNetworks: vi.fn(),
    listSubnets: vi.fn(),
    listSecurityGroups: vi.fn(),
  };
});

let scope: { projectId: string | null; region: string | null } = {
  projectId: "p1",
  region: "fra1",
};
vi.mock("@/hooks/use-overview", () => ({
  useScope: () => scope,
}));

import * as neutron from "@/lib/openstack/neutron";
import { useCreatePortPickers } from "./use-create-port";

const mockListNetworks = vi.mocked(neutron.listNetworks);
const mockListSubnets = vi.mocked(neutron.listSubnets);
const mockListSecurityGroups = vi.mocked(neutron.listSecurityGroups);

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client }, children);
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  scope = { projectId: "p1", region: "fra1" };
});

describe("useCreatePortPickers — open=true resolves the three picker reads", () => {
  it("resolves networks / subnets / security groups from the mocked Neutron reads", async () => {
    mockListNetworks.mockResolvedValue({
      networks: [{ id: "net-1", name: "public", shared: true } as neutron.Network],
    });
    mockListSubnets.mockResolvedValue({
      subnets: [{ id: "sub-1", name: "public-sub", network_id: "net-1", cidr: "10.0.0.0/24" } as neutron.Subnet],
    });
    mockListSecurityGroups.mockResolvedValue({
      security_groups: [{ id: "sg-1", name: "default", description: "" } as neutron.SecurityGroup],
    });

    const { result } = renderHook(() => useCreatePortPickers(true), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.networksQ.isPending).toBe(false));
    await waitFor(() => expect(result.current.subnetsQ.isPending).toBe(false));
    await waitFor(() => expect(result.current.sgQ.isPending).toBe(false));

    expect(result.current.networksQ.data?.networks.map((n) => n.id)).toEqual(["net-1"]);
    expect(result.current.subnetsQ.data?.subnets.map((s) => s.id)).toEqual(["sub-1"]);
    expect(result.current.sgQ.data?.security_groups.map((g) => g.id)).toEqual(["sg-1"]);

    expect(mockListNetworks).toHaveBeenCalledTimes(1);
    expect(mockListSubnets).toHaveBeenCalledTimes(1);
    expect(mockListSecurityGroups).toHaveBeenCalledTimes(1);
  });
});

describe("useCreatePortPickers — open=false gates all three queries (no fetch)", () => {
  it("does not call any of the three Neutron reads while closed", async () => {
    const { result } = renderHook(() => useCreatePortPickers(false), { wrapper: wrapper() });

    // Disabled queries never leave "pending" — they stay idle, and no fetch fires.
    expect(result.current.networksQ.fetchStatus).toBe("idle");
    expect(result.current.subnetsQ.fetchStatus).toBe("idle");
    expect(result.current.sgQ.fetchStatus).toBe("idle");

    expect(mockListNetworks).not.toHaveBeenCalled();
    expect(mockListSubnets).not.toHaveBeenCalled();
    expect(mockListSecurityGroups).not.toHaveBeenCalled();
  });
});

describe("useCreatePortPickers — open=false also gates on a null projectId", () => {
  it("does not fetch when open=true but projectId is null (scope not yet resolved)", () => {
    scope = { projectId: null, region: "fra1" };
    const { result } = renderHook(() => useCreatePortPickers(true), { wrapper: wrapper() });

    expect(result.current.networksQ.fetchStatus).toBe("idle");
    expect(result.current.subnetsQ.fetchStatus).toBe("idle");
    expect(result.current.sgQ.fetchStatus).toBe("idle");
    expect(mockListNetworks).not.toHaveBeenCalled();
  });
});
