/**
 * @vitest-environment node
 */
/**
 * use-networks.test.ts — unit tests for the Networks list data layer.
 *
 * Pure functions only (no network):
 *  - `toNetworkRow`         raw neutron.Network → NetworkRow projection
 *  - `anyNetworkTransitioning` the BUILD predicate driving the transition poll
 *  - `NETWORK_POLL_INTERVAL_MS` the documented poll cadence
 *
 * Mapping expectations are transcribed from the mapping contract documented on
 * `toNetworkRow` (provider:network_type → networkType, blank when absent;
 * router:external → external; subnets.length → subnetCount), NOT derived from
 * the implementation.
 */

import { describe, it, expect } from "vitest";

import type * as neutron from "@/lib/openstack/neutron";
import {
  NETWORK_POLL_INTERVAL_MS,
  anyNetworkTransitioning,
  toNetworkRow,
} from "./use-networks";

function mkNetwork(over: Partial<neutron.Network> = {}): neutron.Network {
  return {
    id: "a1b2c3d4-1e2f-4a3b-8c4d-0f1a2b3c4d50",
    name: "public",
    status: "ACTIVE",
    admin_state_up: true,
    shared: true,
    "router:external": true,
    "provider:network_type": "vlan",
    subnets: ["sub-1", "sub-2"],
    mtu: 1500,
    port_security_enabled: true,
    availability_zones: ["fra1-a", "fra1-b"],
    tags: ["external", "shared"],
    ...over,
  } as neutron.Network;
}

/* ===========================================================================
 * 5. toNetworkRow — mapping fidelity.
 * ========================================================================= */

describe("toNetworkRow — mapping fidelity", () => {
  it("projects every field of a fully-populated network", () => {
    const row = toNetworkRow(mkNetwork());
    expect(row).toEqual({
      id: "a1b2c3d4-1e2f-4a3b-8c4d-0f1a2b3c4d50",
      name: "public",
      status: "ACTIVE",
      admin_state_up: true,
      subnetCount: 2,
      shared: true,
      external: true,
      networkType: "vlan",
      mtu: 1500,
      portSecurity: true,
      availabilityZones: ["fra1-a", "fra1-b"],
      tags: ["external", "shared"],
    });
  });

  it("external comes from the `router:external` wire key", () => {
    expect(toNetworkRow(mkNetwork({ "router:external": false })).external).toBe(false);
    expect(toNetworkRow(mkNetwork({ "router:external": true })).external).toBe(true);
  });

  it("networkType comes from `provider:network_type`", () => {
    expect(toNetworkRow(mkNetwork({ "provider:network_type": "vxlan" })).networkType).toBe(
      "vxlan",
    );
  });

  it("networkType falls back to legacy `provider_network_type` when the colon key is absent", () => {
    const n = mkNetwork({ provider_network_type: "flat" });
    delete (n as unknown as Record<string, unknown>)["provider:network_type"];
    expect(toNetworkRow(n).networkType).toBe("flat");
  });

  it("networkType is BLANK (undefined) for the non-admin case — never a fabricated placeholder", () => {
    const n = mkNetwork();
    delete (n as unknown as Record<string, unknown>)["provider:network_type"];
    delete (n as unknown as Record<string, unknown>).provider_network_type;
    const row = toNetworkRow(n);
    expect(row.networkType).toBeUndefined();
    // not coerced to a placeholder string
    expect(row.networkType).not.toBe("—");
    expect(row.networkType).not.toBe("");
  });

  it("carries shared / mtu / portSecurity through unchanged", () => {
    const row = toNetworkRow(
      mkNetwork({ shared: false, mtu: 9000, port_security_enabled: false }),
    );
    expect(row.shared).toBe(false);
    expect(row.mtu).toBe(9000);
    expect(row.portSecurity).toBe(false);
  });

  it("name falls back to the id when blank/whitespace, and is trimmed otherwise", () => {
    expect(toNetworkRow(mkNetwork({ name: "  " })).name).toBe(
      "a1b2c3d4-1e2f-4a3b-8c4d-0f1a2b3c4d50",
    );
    expect(toNetworkRow(mkNetwork({ name: "  prod-internal  " })).name).toBe("prod-internal");
  });

  it("passes availabilityZones / tags through when present", () => {
    const row = toNetworkRow(mkNetwork({ availability_zones: ["fra1-c"], tags: ["db"] }));
    expect(row.availabilityZones).toEqual(["fra1-c"]);
    expect(row.tags).toEqual(["db"]);
  });

  it("leaves availabilityZones / tags / mtu / portSecurity undefined when the wire omits them (optional pass-through; consumers null-coalesce)", () => {
    const n = mkNetwork();
    delete (n as unknown as Record<string, unknown>).availability_zones;
    delete (n as unknown as Record<string, unknown>).tags;
    delete (n as unknown as Record<string, unknown>).mtu;
    delete (n as unknown as Record<string, unknown>).port_security_enabled;
    const row = toNetworkRow(n);
    expect(row.availabilityZones).toBeUndefined();
    expect(row.tags).toBeUndefined();
    expect(row.mtu).toBeUndefined();
    expect(row.portSecurity).toBeUndefined();
  });
});

/* ===========================================================================
 * 2. Admin-state derivation — admin_state_up carried independently of status.
 * ========================================================================= */

describe("toNetworkRow — admin_state_up is independent of lifecycle status", () => {
  it("true is preserved even on a non-ACTIVE (ERROR) network", () => {
    expect(toNetworkRow(mkNetwork({ admin_state_up: true, status: "ERROR" })).admin_state_up).toBe(
      true,
    );
  });
  it("false is preserved even on an ACTIVE network", () => {
    expect(toNetworkRow(mkNetwork({ admin_state_up: false, status: "ACTIVE" })).admin_state_up).toBe(
      false,
    );
  });
});

/* ===========================================================================
 * 3. Subnet-count derivation — subnets[].length, no extra fetch.
 * ========================================================================= */

describe("toNetworkRow — subnetCount = subnets.length", () => {
  it("empty subnet list → 0", () => {
    expect(toNetworkRow(mkNetwork({ subnets: [] })).subnetCount).toBe(0);
  });
  it("single subnet → 1", () => {
    expect(toNetworkRow(mkNetwork({ subnets: ["s1"] })).subnetCount).toBe(1);
  });
  it("many subnets → length", () => {
    expect(toNetworkRow(mkNetwork({ subnets: ["s1", "s2", "s3", "s4"] })).subnetCount).toBe(4);
  });
  it("missing/undefined subnets field → 0 (no throw)", () => {
    const n = mkNetwork();
    delete (n as unknown as Record<string, unknown>).subnets;
    expect(() => toNetworkRow(n)).not.toThrow();
    expect(toNetworkRow(n).subnetCount).toBe(0);
  });
});

/* ===========================================================================
 * 4. anyNetworkTransitioning — BUILD drives the always-on transition poll.
 * ========================================================================= */

describe("anyNetworkTransitioning", () => {
  it("true when ANY network is BUILD (provisioning)", () => {
    expect(
      anyNetworkTransitioning([mkNetwork({ status: "ACTIVE" }), mkNetwork({ status: "BUILD" })]),
    ).toBe(true);
  });
  it("false when every network is settled (ACTIVE / DOWN / ERROR)", () => {
    expect(
      anyNetworkTransitioning([
        mkNetwork({ status: "ACTIVE" }),
        mkNetwork({ status: "DOWN" }),
        mkNetwork({ status: "ERROR" }),
      ]),
    ).toBe(false);
  });
  it("false for an empty list", () => {
    expect(anyNetworkTransitioning([])).toBe(false);
  });
  it("false for undefined input", () => {
    expect(anyNetworkTransitioning(undefined)).toBe(false);
  });
});

describe("NETWORK_POLL_INTERVAL_MS", () => {
  it("is the documented 5s transition cadence the hook returns while building", () => {
    expect(NETWORK_POLL_INTERVAL_MS).toBe(5000);
  });
});
