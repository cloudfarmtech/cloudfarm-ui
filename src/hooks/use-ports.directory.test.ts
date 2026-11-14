/**
 * use-ports.directory.test.ts — the two port surfaces name their instances from
 * the shared server directory, never with a `GET /servers/{id}` per instance.
 *
 *  - `usePortList` (`/ports`) and `useSecurityGroupPorts` (a security group's
 *    Associated Ports) resolve every instance port from ONE `GET /servers`;
 *  - only an id the directory does not hold (another project's instance) is
 *    read via `GET /servers/{id}`, once per id;
 *  - an unresolved id falls back to the id, exactly as before;
 *  - the directory is shared with the other join hooks: two surfaces mounted
 *    together cost one read.
 *
 * Neutron and Nova are MOCKED; `useScope` is stubbed so the queries run offline.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: "p1", region: "fra1" }),
}));
vi.mock("@/lib/openstack/neutron", () => ({
  listPorts: vi.fn(),
  listNetworks: vi.fn(),
  listRouters: vi.fn(),
  getRouter: vi.fn(),
}));
vi.mock("@/lib/openstack/nova", () => ({
  listServers: vi.fn(),
  getServer: vi.fn(),
}));

import * as neutron from "@/lib/openstack/neutron";
import * as nova from "@/lib/openstack/nova";
import { usePortList } from "./use-ports";
import { useSecurityGroupPorts } from "./use-security-group-ports";

function port(over: Partial<neutron.Port>): neutron.Port {
  return {
    id: "port",
    name: "",
    status: "ACTIVE",
    network_id: "net-1",
    fixed_ips: [],
    admin_state_up: true,
    mac_address: "fa:16:3e:00:00:01",
    device_owner: "",
    device_id: "",
    security_groups: ["sg-1"],
    ...over,
  } as neutron.Port;
}

const PORTS = [
  port({ id: "pa", device_owner: "compute:nova", device_id: "srv-a" }),
  // Nova stamps the AZ on some clouds — still an instance port.
  port({ id: "pb", device_owner: "compute:az-2", device_id: "srv-b" }),
  // Same instance twice: still one directory read, not two lookups.
  port({ id: "pa2", device_owner: "compute:nova", device_id: "srv-a" }),
  // Not in the directory → one per-id read; it 404s → the id fallback.
  port({ id: "pc", device_owner: "compute:nova", device_id: "srv-gone" }),
  port({ id: "pc2", device_owner: "compute:nova", device_id: "srv-gone" }),
  port({ id: "pr", device_owner: "network:router_interface", device_id: "rtr-1" }),
];

const DIRECTORY = {
  servers: [
    { id: "srv-a", name: "web-01" },
    { id: "srv-b", name: "  db-01  " },
  ],
};

function wrapper(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client }, children);
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(neutron.listPorts).mockResolvedValue({ ports: PORTS });
  vi.mocked(neutron.listNetworks).mockResolvedValue({ networks: [] });
  vi.mocked(neutron.listRouters).mockResolvedValue({ routers: [] });
  vi.mocked(neutron.getRouter).mockResolvedValue({
    router: { id: "rtr-1", name: "edge" } as neutron.Router,
  });
  vi.mocked(nova.listServers).mockResolvedValue(DIRECTORY);
  vi.mocked(nova.getServer).mockRejectedValue(new Error("404"));
});

/** Only the instance ports the directory holds. */
const PORTS_IN_DIRECTORY = PORTS.filter((p) => p.device_id !== "srv-gone");

describe("usePortList — instance names", () => {
  it("names every instance port from ONE directory read, with no per-id GET", async () => {
    vi.mocked(neutron.listPorts).mockResolvedValue({ ports: PORTS_IN_DIRECTORY });
    const { result } = renderHook(() => usePortList(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const byId = Object.fromEntries(result.current.rows.map((r) => [r.id, r.serverName]));
    expect(byId).toEqual({ pa: "web-01", pb: "db-01", pa2: "web-01", pr: undefined });
    expect(nova.listServers).toHaveBeenCalledTimes(1);
    expect(nova.getServer).not.toHaveBeenCalled();
  });

  it("reads exactly one GET /servers/{id} for an instance the directory does not hold", async () => {
    const { result } = renderHook(() => usePortList(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(nova.getServer).toHaveBeenCalledTimes(1);
    expect(nova.getServer).toHaveBeenCalledWith("srv-gone");
    // It 404'd → the id fallback.
    const pc = result.current.rows.find((r) => r.id === "pc");
    expect(pc?.serverName).toBeUndefined();
  });

  it("names an instance from another project via its per-id read", async () => {
    vi.mocked(nova.getServer).mockResolvedValue({
      server: { id: "srv-gone", name: "other-project-vm" } as nova.Server,
    });
    const { result } = renderHook(() => usePortList(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const byId = Object.fromEntries(result.current.rows.map((r) => [r.id, r.serverName]));
    expect(byId.pc).toBe("other-project-vm");
    expect(byId.pc2).toBe("other-project-vm");
    expect(byId.pa).toBe("web-01");
  });

  it("falls back to per-id reads, then the id, when the directory read fails", async () => {
    vi.mocked(nova.listServers).mockRejectedValue(new Error("nova down"));
    const { result } = renderHook(() => usePortList(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.isError).toBe(false);
    expect(result.current.rows).toHaveLength(PORTS.length);
    expect(result.current.rows.every((r) => r.serverName === undefined)).toBe(true);
    // One per distinct instance id, as before the directory existed.
    expect(nova.getServer).toHaveBeenCalledTimes(3);
  });

  it("does not read the directory when no port belongs to an instance", async () => {
    vi.mocked(neutron.listPorts).mockResolvedValue({
      ports: [port({ id: "pr", device_owner: "network:dhcp", device_id: "dhcp-1" })],
    });
    const { result } = renderHook(() => usePortList(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(nova.listServers).not.toHaveBeenCalled();
  });
});

describe("useSecurityGroupPorts — instance names", () => {
  it("names every instance from ONE directory read; routers keep their own lookup", async () => {
    vi.mocked(neutron.listPorts).mockResolvedValue({ ports: PORTS_IN_DIRECTORY });
    const { result } = renderHook(() => useSecurityGroupPorts("sg-1"), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.phase).toBe("ready"));

    const byId = Object.fromEntries(result.current.ports.map((p) => [p.id, p.source.name]));
    expect(byId).toEqual({ pa: "web-01", pb: "db-01", pa2: "web-01", pr: "edge" });
    expect(nova.listServers).toHaveBeenCalledTimes(1);
    expect(nova.getServer).not.toHaveBeenCalled();
    expect(neutron.getRouter).toHaveBeenCalledTimes(1);
  });

  it("reads exactly one GET /servers/{id} for a missing instance, falling back to its id", async () => {
    const { result } = renderHook(() => useSecurityGroupPorts("sg-1"), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.phase).toBe("ready"));

    expect(nova.getServer).toHaveBeenCalledTimes(1);
    expect(nova.getServer).toHaveBeenCalledWith("srv-gone");
    const pc = result.current.ports.find((p) => p.id === "pc");
    expect(pc?.source).toMatchObject({ name: "srv-gone", href: "/servers/srv-gone" });
  });

  it("falls back to the id and keeps the deep-link when the directory read fails", async () => {
    vi.mocked(nova.listServers).mockRejectedValue(new Error("nova down"));
    const { result } = renderHook(() => useSecurityGroupPorts("sg-1"), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.phase).toBe("ready"));

    const a = result.current.ports.find((p) => p.id === "pa");
    expect(a?.source).toMatchObject({ name: "srv-a", href: "/servers/srv-a" });
  });
});

describe("the directory is shared across surfaces", () => {
  it("costs one GET /servers for two surfaces mounted together", async () => {
    const shared = wrapper();
    const list = renderHook(() => usePortList(), { wrapper: shared });
    const group = renderHook(() => useSecurityGroupPorts("sg-1"), { wrapper: shared });
    await waitFor(() => expect(list.result.current.isLoading).toBe(false));
    await waitFor(() => expect(group.result.current.phase).toBe("ready"));
    expect(nova.listServers).toHaveBeenCalledTimes(1);
  });
});
