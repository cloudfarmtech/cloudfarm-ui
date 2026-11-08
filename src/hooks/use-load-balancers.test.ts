/**
 * @vitest-environment node
 */
/**
 * use-load-balancers.test.ts — unit tests for the Load Balancers list
 * hook's pure logic (row mapping + count derivations). No React render, no
 * network — the TanStack Query wiring is exercised by the e2e specs.
 */

import { describe, it, expect } from "vitest";

import type { LoadBalancer } from "@/lib/openstack/octavia";
import { listenerCountOf, poolCountOf, toLoadBalancerRow } from "./use-load-balancers";

function lb(overrides: Partial<LoadBalancer> = {}): LoadBalancer {
  return {
    id: "b1d9c47e-3a02-4f51-9c2a-7e1f0a4b6d33",
    name: "lb-prod-web",
    operating_status: "ONLINE",
    provisioning_status: "ACTIVE",
    vip_address: "10.0.4.40",
    provider: "amphora",
    created_at: "2025-11-12T09:20:00Z",
    listeners: [{ id: "l1" }, { id: "l2" }],
    pools: [{ id: "p1" }],
    availability_zone: "fra1-a",
    ...overrides,
  };
}

describe("listenerCountOf / poolCountOf", () => {
  it("counts the ref-array lengths, not the resolved objects", () => {
    expect(listenerCountOf(lb())).toBe(2);
    expect(poolCountOf(lb())).toBe(1);
  });

  it("is 0 for an empty or missing ref-array — never throws", () => {
    expect(listenerCountOf(lb({ listeners: [] }))).toBe(0);
    expect(poolCountOf(lb({ pools: [] }))).toBe(0);
    expect(listenerCountOf({} as LoadBalancer)).toBe(0);
  });
});

describe("toLoadBalancerRow", () => {
  it("maps every field 1:1 off the raw Octavia object", () => {
    const row = toLoadBalancerRow(lb());
    expect(row).toEqual({
      id: "b1d9c47e-3a02-4f51-9c2a-7e1f0a4b6d33",
      name: "lb-prod-web",
      operatingStatus: "ONLINE",
      provisioningStatus: "ACTIVE",
      vip: "10.0.4.40",
      provider: "amphora",
      createdAt: "2025-11-12T09:20:00Z",
      listenerCount: 2,
      poolCount: 1,
      az: "fra1-a",
      ownerProjectId: undefined,
    });
  });

  it("falls back the name to the id when Octavia returns a blank name", () => {
    const row = toLoadBalancerRow(lb({ name: "  " }));
    expect(row.name).toBe("b1d9c47e-3a02-4f51-9c2a-7e1f0a4b6d33");
  });

  it("az is null when the deployment has no Octavia AZ set", () => {
    const row = toLoadBalancerRow(lb({ availability_zone: null }));
    expect(row.az).toBeNull();
  });
});
