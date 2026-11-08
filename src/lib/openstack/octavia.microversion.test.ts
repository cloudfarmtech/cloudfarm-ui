/**
 * @vitest-environment node
 */
/**
 * octavia.microversion.test.ts — the ONE transport fact this client depends on.
 *
 * `getLoadBalancer` pins `OpenStack-API-Version: load-balancer 2.29` because
 * that is the version which introduced `vip_sg_ids`, the field the detail
 * screen's Security Groups section is built on (pin only when a specific new
 * field is needed — see the `octavia.ts` file header).
 *
 * Nothing else can notice if the pin is dropped. The e2e mock matches on
 * path/method and answers with `vip_sg_ids` whatever the headers say, and the
 * view tests construct `DetailReads` directly, bypassing transport. An
 * unpinned read that came back at a lower microversion would simply omit the
 * key, and the section would then state "None: the VIP port has no security
 * groups applied" — the precise wrong sentence the provider gate exists to
 * avoid making. So it is asserted here, at the only place it is observable.
 *
 * `api.test.ts` covers the other half: that `apiRequest` MERGES a caller's
 * headers with the injected token rather than replacing them.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => ({ loadbalancer: {} })) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: () => "/api/openstack/RegionOne/octavia/v2",
}));

import { apiFetch } from "@/lib/api";
import { getLoadBalancer, getLoadBalancerStats } from "./octavia";

const mockApiFetch = vi.mocked(apiFetch);

describe("getLoadBalancer — microversion pin", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    mockApiFetch.mockResolvedValue({ loadbalancer: {} });
  });

  it("sends OpenStack-API-Version: load-balancer 2.29 — the version that carries vip_sg_ids", async () => {
    await getLoadBalancer("lb-1");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/octavia/v2/lbaas/loadbalancers/lb-1",
      { headers: { "OpenStack-API-Version": "load-balancer 2.29" } },
    );
  });

  it("still URL-encodes the id", async () => {
    await getLoadBalancer("weird id/slash");
    expect(mockApiFetch.mock.calls[0]![0]).toBe(
      "/api/openstack/RegionOne/octavia/v2/lbaas/loadbalancers/weird%20id%2Fslash",
    );
  });

  it("does NOT pin anything else — only the read that needs the new field", async () => {
    await getLoadBalancerStats("lb-1");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/octavia/v2/lbaas/loadbalancers/lb-1/stats",
    );
  });
});
