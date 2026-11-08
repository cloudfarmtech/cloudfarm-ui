/**
 * @vitest-environment node
 */
/**
 * neutron.test.ts — typed Neutron client reads.
 *
 * Mocks `apiFetch` + `serviceBase` (per nova.test.ts) so tests run without a
 * browser or network. Asserts URL construction and the client-side filter/dedupe
 * that backs the create-network AZ-hints chip-multi.
 */

import { vi, describe, it, expect, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => ({ availability_zones: [] })) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: () => "/api/openstack/RegionOne/neutron/v2.0",
}));

import { apiFetch } from "@/lib/api";
import { listNetworkAvailabilityZones } from "./neutron";

const mockApiFetch = vi.mocked(apiFetch);

describe("listNetworkAvailabilityZones", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    mockApiFetch.mockResolvedValue({ availability_zones: [] });
  });

  it("queries availability_zones UNFILTERED (query params some clouds reject with 400) and filters client-side", async () => {
    await listNetworkAvailabilityZones();
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/neutron/v2.0/availability_zones",
    );
  });

  it("returns the unique network-AZ names, filtering out other resources/states", async () => {
    mockApiFetch.mockResolvedValue({
      availability_zones: [
        { name: "fra1-a", resource: "network", state: "available" },
        { name: "fra1-b", resource: "network", state: "available" },
        // Same name under a different resource class — Neutron lists it once per
        // class; the network view must dedupe to a single "fra1-a".
        { name: "fra1-a", resource: "router", state: "available" },
        // Wrong resource / wrong state — filtered out defensively.
        { name: "fra1-c", resource: "router", state: "available" },
        { name: "fra1-d", resource: "network", state: "unavailable" },
      ],
    });
    const names = await listNetworkAvailabilityZones();
    expect(names).toEqual(["fra1-a", "fra1-b"]);
  });

  it("returns an empty array when the cloud lists no AZs (no crash)", async () => {
    mockApiFetch.mockResolvedValue({ availability_zones: [] });
    expect(await listNetworkAvailabilityZones()).toEqual([]);
  });
});
