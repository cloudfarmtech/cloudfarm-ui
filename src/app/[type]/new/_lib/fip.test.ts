/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Tests for assignFloatingIp.
 *
 * Sequence:
 *  1. listPorts({ device_id }) → skip ports with empty fixed_ips; multiple eligible → error
 *  2. externalNetworkId from opts, else listNetworks({ "router:external": "true" }) → one → use, many → error
 *  3. createFloatingIp({ floating_network_id, port_id, fixed_ip_address }) → always pass fixed_ip_address
 *  4. FloatingIPPortAlreadyAssociated → message naming the fixed IP
 *  5. Any failure → {ok: false, error}; NEVER throw; NEVER delete/rollback the server
 */

// ---------------------------------------------------------------------------
// Module mock — must come before the import under test
// ---------------------------------------------------------------------------

vi.mock("@/lib/openstack/neutron", () => ({
  listPorts: vi.fn(),
  listNetworks: vi.fn(),
  createFloatingIp: vi.fn(),
  associateFloatingIp: vi.fn(),
}));

 
import * as neutron from "@/lib/openstack/neutron";
 
import { assignFloatingIp, fipEnabledFor } from "./fip";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SERVER_ID = "server-uuid-1";
const PORT_ID = "port-uuid-1";
const NETWORK_ID = "ext-net-uuid-1";
const FIP_ADDRESS = "203.0.113.10";
const FIXED_IP = "10.0.0.4";

const singlePort: neutron.Port = {
  id: PORT_ID,
  name: "",
  status: "ACTIVE",
  network_id: "net-uuid-1",
  mac_address: "fa:16:3e:00:00:01",
  fixed_ips: [{ subnet_id: "subnet-1", ip_address: FIXED_IP }],
  device_id: SERVER_ID,
  device_owner: "compute:nova",
  security_groups: [],
  admin_state_up: true,
};

const singleExternalNetwork: neutron.Network = {
  id: NETWORK_ID,
  name: "public",
  status: "ACTIVE",
  admin_state_up: true,
  shared: false,
  "router:external": true,
  subnets: [],
};

const fipResponse: { floatingip: neutron.FloatingIp } = {
  floatingip: {
    id: "fip-uuid-1",
    floating_ip_address: FIP_ADDRESS,
    floating_network_id: NETWORK_ID,
    port_id: PORT_ID,
    fixed_ip_address: FIXED_IP,
    status: "ACTIVE",
  },
};

// ---------------------------------------------------------------------------
// Success path
// ---------------------------------------------------------------------------

describe("assignFloatingIp — success path", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(neutron.listPorts).mockResolvedValue({ ports: [singlePort] });
    vi.mocked(neutron.listNetworks).mockResolvedValue({ networks: [singleExternalNetwork] });
    vi.mocked(neutron.createFloatingIp).mockResolvedValue(fipResponse);
  });

  it("returns {ok: true, ip} on the happy path", async () => {
    const result = await assignFloatingIp(SERVER_ID);
    expect(result).toEqual({ ok: true, ip: FIP_ADDRESS });
  });

  it("always passes fixed_ip_address to createFloatingIp", async () => {
    await assignFloatingIp(SERVER_ID);
    expect(neutron.createFloatingIp).toHaveBeenCalledWith({
      floatingip: {
        floating_network_id: NETWORK_ID,
        port_id: PORT_ID,
        fixed_ip_address: FIXED_IP,
      },
    });
  });

  it("uses opts.externalNetworkId and skips listNetworks when provided", async () => {
    const result = await assignFloatingIp(SERVER_ID, { externalNetworkId: "custom-ext-net" });
    expect(neutron.listNetworks).not.toHaveBeenCalled();
    expect(neutron.createFloatingIp).toHaveBeenCalledWith(
      expect.objectContaining({
        floatingip: expect.objectContaining({ floating_network_id: "custom-ext-net" }),
      }),
    );
    expect(result).toEqual({ ok: true, ip: FIP_ADDRESS });
  });

  it("skips ports with empty fixed_ips and uses the eligible port", async () => {
    const emptyPort: neutron.Port = {
      ...singlePort,
      id: "port-no-ips",
      fixed_ips: [],
    };
    vi.mocked(neutron.listPorts).mockResolvedValue({ ports: [emptyPort, singlePort] });
    const result = await assignFloatingIp(SERVER_ID);
    expect(result).toEqual({ ok: true, ip: FIP_ADDRESS });
    expect(neutron.createFloatingIp).toHaveBeenCalledWith(
      expect.objectContaining({
        floatingip: expect.objectContaining({ port_id: PORT_ID }),
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// Allocate failure — must return {ok: false}, must NOT call any delete/rollback
// ---------------------------------------------------------------------------

describe("assignFloatingIp — allocate failure", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(neutron.listPorts).mockResolvedValue({ ports: [singlePort] });
    vi.mocked(neutron.listNetworks).mockResolvedValue({ networks: [singleExternalNetwork] });
  });

  it("returns {ok: false, error} when createFloatingIp rejects — never throws", async () => {
    vi.mocked(neutron.createFloatingIp).mockRejectedValue(new Error("quota exceeded"));
    const result = await assignFloatingIp(SERVER_ID);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(typeof result.error).toBe("string");
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("does NOT call associateFloatingIp on allocate failure (no extra cleanup calls)", async () => {
    vi.mocked(neutron.createFloatingIp).mockRejectedValue(new Error("allocation failed"));
    await assignFloatingIp(SERVER_ID);
    expect(neutron.associateFloatingIp).not.toHaveBeenCalled();
  });

  it("names the FIXED IP on FloatingIPPortAlreadyAssociated, not the address being allocated", async () => {
    // The fault fires because the port's fixed IP already carries a floating
    // IP. The address this call allocates is brand new and cannot itself be
    // "already associated" with anything, so blaming it tells the operator the
    // wrong thing about their own instance. The instance detail page's Assign
    // floating IP dialog words this same Neutron fault the same way
    // (`use-server-param-actions.ts`'s friendly409), and so does the Create
    // Instance path.
    vi.mocked(neutron.createFloatingIp).mockRejectedValue(
      new Error("FloatingIPPortAlreadyAssociated: port already has an associated floating IP"),
    );
    const result = await assignFloatingIp(SERVER_ID);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe(
        "That fixed IP already has a floating IP. Detach it first, or attach another interface.",
      );
    }
  });

  it("returns {ok: false} when listNetworks rejects — never throws", async () => {
    vi.mocked(neutron.listNetworks).mockRejectedValue(new Error("network service unavailable"));
    const result = await assignFloatingIp(SERVER_ID);
    expect(result.ok).toBe(false);
  });

  it("returns {ok: false} when listPorts rejects — never throws", async () => {
    vi.mocked(neutron.listPorts).mockRejectedValue(new Error("neutron unreachable"));
    const result = await assignFloatingIp(SERVER_ID);
    expect(result.ok).toBe(false);
    expect(neutron.createFloatingIp).not.toHaveBeenCalled();
  });

  it("returns {ok: false} when no external network exists", async () => {
    vi.mocked(neutron.listNetworks).mockResolvedValue({ networks: [] });
    vi.mocked(neutron.createFloatingIp).mockResolvedValue(fipResponse);
    const result = await assignFloatingIp(SERVER_ID);
    expect(result.ok).toBe(false);
    expect(neutron.createFloatingIp).not.toHaveBeenCalled();
  });

  it("returns {ok: false} when multiple external networks exist and no preference given", async () => {
    vi.mocked(neutron.listNetworks).mockResolvedValue({
      networks: [
        singleExternalNetwork,
        { ...singleExternalNetwork, id: "ext-net-2", name: "public2" },
      ],
    });
    vi.mocked(neutron.createFloatingIp).mockResolvedValue(fipResponse);
    const result = await assignFloatingIp(SERVER_ID);
    expect(result.ok).toBe(false);
    expect(neutron.createFloatingIp).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Multiple ports — do NOT pick arbitrarily
// ---------------------------------------------------------------------------

describe("assignFloatingIp — multiple eligible ports", () => {
  const secondPort: neutron.Port = {
    ...singlePort,
    id: "port-uuid-2",
    fixed_ips: [{ subnet_id: "subnet-2", ip_address: "10.0.0.5" }],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(neutron.listNetworks).mockResolvedValue({ networks: [singleExternalNetwork] });
    vi.mocked(neutron.createFloatingIp).mockResolvedValue(fipResponse);
  });

  it("returns {ok: false} containing 'multiple ports' when no explicit port chosen", async () => {
    vi.mocked(neutron.listPorts).mockResolvedValue({ ports: [singlePort, secondPort] });
    const result = await assignFloatingIp(SERVER_ID);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/multiple ports/i);
    }
  });

  it("does NOT call createFloatingIp when multiple ports exist and none chosen", async () => {
    vi.mocked(neutron.listPorts).mockResolvedValue({ ports: [singlePort, secondPort] });
    await assignFloatingIp(SERVER_ID);
    expect(neutron.createFloatingIp).not.toHaveBeenCalled();
  });

  it("resolves correctly when opts.portId disambiguates multiple eligible ports", async () => {
    vi.mocked(neutron.listPorts).mockResolvedValue({ ports: [singlePort, secondPort] });
    const result = await assignFloatingIp(SERVER_ID, { portId: PORT_ID });
    expect(result.ok).toBe(true);
    expect(neutron.createFloatingIp).toHaveBeenCalledWith(
      expect.objectContaining({
        floatingip: expect.objectContaining({ port_id: PORT_ID }),
      }),
    );
  });

  it("ports with empty fixed_ips are not counted as eligible (single real port → succeeds)", async () => {
    const emptyPort: neutron.Port = { ...singlePort, id: "port-empty", fixed_ips: [] };
    vi.mocked(neutron.listPorts).mockResolvedValue({ ports: [singlePort, emptyPort] });
    const result = await assignFloatingIp(SERVER_ID);
    // Only singlePort is eligible → no ambiguity → should succeed
    expect(result.ok).toBe(true);
  });

  it("returns {ok: false} when no ports exist at all", async () => {
    vi.mocked(neutron.listPorts).mockResolvedValue({ ports: [] });
    const result = await assignFloatingIp(SERVER_ID);
    expect(result.ok).toBe(false);
    expect(neutron.createFloatingIp).not.toHaveBeenCalled();
  });

  it("returns {ok: false} when all ports have empty fixed_ips", async () => {
    const emptyPort1: neutron.Port = { ...singlePort, id: "port-e1", fixed_ips: [] };
    const emptyPort2: neutron.Port = { ...singlePort, id: "port-e2", fixed_ips: [] };
    vi.mocked(neutron.listPorts).mockResolvedValue({ ports: [emptyPort1, emptyPort2] });
    const result = await assignFloatingIp(SERVER_ID);
    expect(result.ok).toBe(false);
    expect(neutron.createFloatingIp).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// fipEnabledFor — pure FIP gating. Truth table:
//   network + 0 nets → disabled
//   network + ≥1 net → enabled
//   port            → enabled (any net count)
//   none            → disabled (hard-false)
// ---------------------------------------------------------------------------

describe("fipEnabledFor", () => {
  it("network attach with 0 selected networks → disabled", () => {
    expect(fipEnabledFor("network", 0)).toBe(false);
  });

  it("network attach with 1 selected network → enabled", () => {
    expect(fipEnabledFor("network", 1)).toBe(true);
  });

  it("network attach with several selected networks → enabled", () => {
    expect(fipEnabledFor("network", 3)).toBe(true);
  });

  it("port attach → enabled regardless of network count", () => {
    expect(fipEnabledFor("port", 0)).toBe(true);
    expect(fipEnabledFor("port", 5)).toBe(true);
  });

  it("none attach → hard-disabled even if a stale network count lingers", () => {
    expect(fipEnabledFor("none", 0)).toBe(false);
    expect(fipEnabledFor("none", 3)).toBe(false);
  });

  it("count defaults to 1 when omitted — unaffected by the batch gate", () => {
    expect(fipEnabledFor("network", 1)).toBe(true);
    expect(fipEnabledFor("port", 0)).toBe(true);
  });

  it("count === 1 → gate unaffected (still governed by attach mode)", () => {
    expect(fipEnabledFor("network", 1, 1)).toBe(true);
    expect(fipEnabledFor("port", 0, 1)).toBe(true);
    expect(fipEnabledFor("none", 0, 1)).toBe(false);
  });

  it("count > 1 (batch create) → hard-disabled regardless of attach mode", () => {
    expect(fipEnabledFor("network", 1, 2)).toBe(false);
    expect(fipEnabledFor("port", 5, 3)).toBe(false);
    expect(fipEnabledFor("none", 0, 2)).toBe(false);
  });
});
