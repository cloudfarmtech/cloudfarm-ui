/**
 * use-router-detail.test.ts — unit tests for the Router detail view
 * assembler. Pure (no network):
 *  - `resolveConnectedHop` IP → connected-interface subnet/net containment match
 *  - `assembleRouterView`  live reads (router + ports + subnets + FIPs + ext-net
 *                          map) → RouterDetailView, tolerant of partial/empty reads;
 *                          static-route + FIP rows carry the DERIVED subnet/net
 *  - `useRouterDetail` sectionStates — each of the 4 independent sub-reads
 *                          (ports/subnets/floatingIps/extNets) attributes to its
 *                          OWN accordion section (interfaces/routes/fips/gateway)
 *                          so one failed Neutron call never blanks the others.
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// The sectionStates derivation is exercised end-to-end via renderHook with the
// sub-reads mocked to reject selectively. PARTIAL mocks (importOriginal): keep
// every real export, override only the reads the hook's queryFn issues + the
// scope source so the query is enabled without a real session.
vi.mock("@/hooks/use-overview", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-overview")>();
  return { ...actual, useScope: () => ({ projectId: "proj-1", region: "fra1" }) };
});
vi.mock("@/lib/openstack/neutron", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/neutron")>();
  return {
    ...actual,
    getRouter: vi.fn(),
    listSubnets: vi.fn(() => Promise.resolve({ subnets: [] })),
    listFloatingIps: vi.fn(() => Promise.resolve({ floatingips: [] })),
    listExternalNetworks: vi.fn(() => Promise.resolve({ networks: [] })),
  };
});
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(() => Promise.resolve({ ports: [] })) };
});

import * as neutron from "@/lib/openstack/neutron";
import { apiFetch } from "@/lib/api";
import { assembleRouterView, resolveConnectedHop, useRouterDetail } from "./use-router-detail";
import type { RouterInterface } from "@/app/[type]/[id]/_components/routers-detail-view";

function mkRouter(over: Partial<neutron.Router> = {}): neutron.Router {
  return {
    id: "a1f7c93e-2b04-4f51-9c2a-7e1f0a4b6d33",
    name: "prod-router",
    status: "ACTIVE",
    admin_state_up: true,
    external_gateway_info: { network_id: "ext-public", enable_snat: true },
    routes: [{ destination: "10.50.0.0/16", nexthop: "10.20.0.5" }],
    availability_zones: ["fra1-a"],
    tags: ["production"],
    description: "Primary router.",
    project_id: "proj-1",
    revision_number: 7,
    created_at: "2026-06-07T09:14:00Z",
    updated_at: "2026-06-26T11:32:00Z",
    distributed: false,
    ha: true,
    flavor_id: null,
    ...over,
  } as neutron.Router;
}

const ifacePort = {
  id: "if-1",
  network_name: "prod-net",
  network_id: "net-1",
  ipv4: ["10.20.0.1"],
  device_owner: "network:router_interface",
  status: "ACTIVE",
  admin_state_up: true,
  origin_data: { fixed_ips: [{ ip_address: "10.20.0.1", subnet_id: "sub-1" }] },
};

const gatewayPort = {
  id: "gw-1",
  device_owner: "network:router_gateway",
  status: "ACTIVE",
};

const subnet = (over: Partial<neutron.Subnet> = {}): neutron.Subnet =>
  ({ id: "sub-1", name: "prod-web", cidr: "10.20.0.0/24", network_id: "net-1", ip_version: 4, ...over }) as neutron.Subnet;

const fip = (over: Partial<neutron.FloatingIp> = {}): neutron.FloatingIp =>
  ({
    id: "fip-1",
    floating_ip_address: "203.0.113.30",
    floating_network_id: "ext-public",
    port_id: "port-1",
    fixed_ip_address: "10.20.0.21",
    status: "ACTIVE",
    ...over,
  }) as neutron.FloatingIp;

const fullReads = () => ({
  router: mkRouter(),
  ports: [ifacePort, gatewayPort],
  subnets: [subnet()],
  floatingIps: [fip()],
  extNetNameById: { "ext-public": "public-eu" },
});

/* ===========================================================================
 * resolveConnectedHop — IP → connected-interface subnet/net containment.
 * ========================================================================= */

const iface = (over: Partial<RouterInterface> = {}): RouterInterface => ({
  portId: "if-1",
  subnetName: "prod-web",
  cidr: "10.20.0.0/24",
  networkName: "prod-net",
  networkId: "net-1",
  fixedIp: "10.20.0.1",
  portStatus: "ACTIVE",
  adminStateUp: true,
  ...over,
});

describe("resolveConnectedHop", () => {
  it("HIT — resolves the subnet + net when the IP is inside a connected CIDR", () => {
    expect(resolveConnectedHop("10.20.0.5", [iface()])).toEqual({
      subnet: "prod-web",
      net: { name: "prod-net", id: "net-1" },
    });
  });

  it("MISS — returns {} when the IP is outside every connected CIDR", () => {
    expect(resolveConnectedHop("192.168.99.1", [iface()])).toEqual({});
  });

  it("MULTIPLE — matches the correct interface among several", () => {
    const ifaces = [
      iface({ portId: "if-1", subnetName: "prod-web", cidr: "10.20.0.0/24", networkId: "net-1" }),
      iface({ portId: "if-2", subnetName: "prod-app", cidr: "10.20.10.0/24", networkId: "net-2", networkName: "app-net" }),
      iface({ portId: "if-3", subnetName: "prod-db", cidr: "10.20.20.0/24", networkId: "net-3", networkName: "db-net" }),
    ];
    expect(resolveConnectedHop("10.20.10.7", ifaces)).toEqual({
      subnet: "prod-app",
      net: { name: "app-net", id: "net-2" },
    });
  });

  it("IPv4-only — an IPv6 input degrades to {} (never throws)", () => {
    expect(() => resolveConnectedHop("2001:db8::1", [iface()])).not.toThrow();
    expect(resolveConnectedHop("2001:db8::1", [iface()])).toEqual({});
  });

  it("returns {} for an empty / dash / nullish IP", () => {
    expect(resolveConnectedHop("", [iface()])).toEqual({});
    expect(resolveConnectedHop("   ", [iface()])).toEqual({});
    expect(resolveConnectedHop("—", [iface()])).toEqual({});
    expect(resolveConnectedHop(null, [iface()])).toEqual({});
    expect(resolveConnectedHop(undefined, [iface()])).toEqual({});
  });

  it("omits `net` when the matched interface carries no network id (avoids a dead link)", () => {
    const hop = resolveConnectedHop("10.20.0.5", [iface({ networkId: "" })]);
    expect(hop.subnet).toBe("prod-web");
    expect(hop.net).toBeUndefined();
  });

  it("skips interfaces with no usable CIDR ('—' or blank)", () => {
    const ifaces = [
      iface({ portId: "if-x", cidr: "—", subnetName: "no-cidr" }),
      iface({ portId: "if-1", cidr: "10.20.0.0/24", subnetName: "prod-web", networkId: "net-1" }),
    ];
    expect(resolveConnectedHop("10.20.0.5", ifaces)).toEqual({
      subnet: "prod-web",
      net: { name: "prod-net", id: "net-1" },
    });
  });
});

describe("assembleRouterView", () => {
  it("composes the core router fields", () => {
    const view = assembleRouterView(fullReads());
    expect(view.uid).toBe("a1f7c93e-2b04-4f51-9c2a-7e1f0a4b6d33");
    expect(view.name).toBe("prod-router");
    expect(view.status).toBe("ACTIVE");
    expect(view.adminStateUp).toBe(true);
    expect(view.revision).toBe(7);
    expect(view.az).toBe("fra1-a");
    expect(view.tags).toEqual(["production"]);
    expect(view.adminAttrs).toEqual({ distributed: false, ha: true, flavor: "" });
  });

  it("includes ONLY router_interface ports (the gateway port is excluded)", () => {
    const view = assembleRouterView(fullReads());
    expect(view.interfaces).toHaveLength(1);
    expect(view.interfaces[0].portId).toBe("if-1");
    expect(view.interfaces[0].subnetName).toBe("prod-web");
    expect(view.interfaces[0].cidr).toBe("10.20.0.0/24");
  });

  it("resolves the gateway network name from the ext-net map", () => {
    expect(assembleRouterView(fullReads()).gateway?.networkName).toBe("public-eu");
  });

  it("maps the floating IPs into cross-link rows", () => {
    const view = assembleRouterView(fullReads());
    expect(view.floatingIps).toHaveLength(1);
    expect(view.floatingIps[0].floatingIp).toBe("203.0.113.30");
  });

  it("maps static routes and DERIVES the hop subnet/net from the connected interface", () => {
    // nexthop 10.20.0.5 sits inside the connected prod-web CIDR 10.20.0.0/24 →
    // the Subnet + Network columns resolve to that interface (net id = net-1).
    expect(assembleRouterView(fullReads()).routes).toEqual([
      {
        destination: "10.50.0.0/16",
        nextHop: "10.20.0.5",
        subnet: "prod-web",
        net: { name: "prod-net", id: "net-1" },
      },
    ]);
  });

  it("DERIVES the FIP destination subnet/net from its fixed IP on a connected prefix", () => {
    // fixed_ip 10.20.0.21 sits inside the connected prod-web CIDR 10.20.0.0/24.
    const view = assembleRouterView(fullReads());
    expect(view.floatingIps[0].subnet).toBe("prod-web");
    expect(view.floatingIps[0].net).toEqual({ name: "prod-net", id: "net-1" });
  });

  it("leaves route + FIP subnet/net UNRESOLVED when the IP is outside every connected prefix", () => {
    const view = assembleRouterView({
      router: mkRouter({ routes: [{ destination: "10.50.0.0/16", nexthop: "192.168.99.1" }] }),
      ports: [ifacePort, gatewayPort],
      subnets: [subnet()],
      floatingIps: [fip({ fixed_ip_address: "172.31.5.5" })],
      extNetNameById: { "ext-public": "public-eu" },
    });
    // Off-prefix next hop / fixed IP → no cross-link (the table renders "—").
    expect(view.routes[0].subnet).toBeUndefined();
    expect(view.routes[0].net).toBeUndefined();
    expect(view.floatingIps[0].subnet).toBeUndefined();
    expect(view.floatingIps[0].net).toBeUndefined();
  });

  it("tolerates empty sub-resource reads (no interfaces / FIPs / gateway)", () => {
    const view = assembleRouterView({
      router: mkRouter({ external_gateway_info: null, routes: undefined, availability_zones: [] }),
      ports: [],
      subnets: [],
      floatingIps: [],
      extNetNameById: {},
    });
    expect(view.interfaces).toEqual([]);
    expect(view.floatingIps).toEqual([]);
    expect(view.routes).toEqual([]);
    expect(view.gateway).toBeNull();
    // No AZ → "" on the view; `ValueAZ` draws the dash at render time.
    expect(view.az).toBe("");
  });

  it("name falls back to the id, description blanks, and project name stays empty (id only)", () => {
    const view = assembleRouterView({
      router: mkRouter({ name: "   ", description: "  ", project_id: "proj-9" }),
      ports: [],
      subnets: [],
      floatingIps: [],
      extNetNameById: {},
    });
    expect(view.name).toBe("a1f7c93e-2b04-4f51-9c2a-7e1f0a4b6d33");
    expect(view.description).toBe("");
    expect(view.project).toEqual({ name: "", id: "proj-9" });
  });

  it("leaves interface subnet name/CIDR as id/dash when the subnets read is empty", () => {
    const view = assembleRouterView({
      router: mkRouter(),
      ports: [ifacePort],
      subnets: [],
      floatingIps: [],
      extNetNameById: {},
    });
    expect(view.interfaces[0].subnetName).toBe("sub-1");
    expect(view.interfaces[0].cidr).toBe("—");
  });
});

/* ===========================================================================
 * useRouterDetail — per-section state derivation.
 *
 * Each of the 4 independent sub-reads attributes to exactly ONE accordion
 * section: ports → interfaces, subnets → routes (hop Subnet/Network
 * derivation), floatingIps → fips, extNets → gateway (network NAME
 * resolution). A rejected PRIMARY router read never reaches sectionStates —
 * it is pageState "error" and the whole page renders the full-page error.
 * ========================================================================= */

describe("useRouterDetail — sectionStates derivation", () => {
  function makeWrapper() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return function Wrapper({ children }: { children: React.ReactNode }) {
      return React.createElement(QueryClientProvider, { client: qc }, children);
    };
  }

  async function renderDetail(router: neutron.Router) {
    vi.mocked(neutron.getRouter).mockResolvedValue({ router });
    const r = renderHook(() => useRouterDetail(router.id), { wrapper: makeWrapper() });
    await waitFor(() => expect(r.result.current.pageState).toBe("ready"));
    return r;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiFetch).mockResolvedValue({ ports: [] });
    vi.mocked(neutron.listSubnets).mockResolvedValue({ subnets: [] });
    vi.mocked(neutron.listFloatingIps).mockResolvedValue({ floatingips: [] });
    vi.mocked(neutron.listExternalNetworks).mockResolvedValue({ networks: [] });
  });

  it("all sub-reads OK → every section 'ready'", async () => {
    const { result } = await renderDetail(mkRouter());
    expect(result.current.sectionStates).toEqual({
      interfaces: "ready",
      routes: "ready",
      fips: "ready",
      gateway: "ready",
    });
  });

  it("a rejected ports read → interfaces 'error' only", async () => {
    vi.mocked(apiFetch).mockRejectedValue(new Error("ports down"));
    const { result } = await renderDetail(mkRouter());
    expect(result.current.sectionStates.interfaces).toBe("error");
    expect(result.current.sectionStates.routes).toBe("ready");
    expect(result.current.sectionStates.fips).toBe("ready");
    expect(result.current.sectionStates.gateway).toBe("ready");
  });

  it("a rejected subnets read → routes 'error' only", async () => {
    vi.mocked(neutron.listSubnets).mockRejectedValue(new Error("subnets down"));
    const { result } = await renderDetail(mkRouter());
    expect(result.current.sectionStates.routes).toBe("error");
    expect(result.current.sectionStates.interfaces).toBe("ready");
  });

  it("a rejected floating-IPs read → fips 'error' only", async () => {
    vi.mocked(neutron.listFloatingIps).mockRejectedValue(new Error("fips down"));
    const { result } = await renderDetail(mkRouter());
    expect(result.current.sectionStates.fips).toBe("error");
    expect(result.current.sectionStates.interfaces).toBe("ready");
  });

  it("a rejected external-networks read → gateway 'error' only", async () => {
    vi.mocked(neutron.listExternalNetworks).mockRejectedValue(new Error("ext-nets down"));
    const { result } = await renderDetail(mkRouter());
    expect(result.current.sectionStates.gateway).toBe("error");
    expect(result.current.sectionStates.interfaces).toBe("ready");
  });

  it("sub-reads fail independently (ports + fips error, routes/gateway ready)", async () => {
    vi.mocked(apiFetch).mockRejectedValue(new Error("ports down"));
    vi.mocked(neutron.listFloatingIps).mockRejectedValue(new Error("fips down"));
    const { result } = await renderDetail(mkRouter());
    expect(result.current.sectionStates).toEqual({
      interfaces: "error",
      routes: "ready",
      fips: "error",
      gateway: "ready",
    });
  });
});
