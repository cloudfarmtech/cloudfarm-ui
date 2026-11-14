/**
 * @vitest-environment node
 */
/**
 * swift.request-shape.test.ts — characterization of the exact request
 * `getObjectStoreEndpoint` sends.
 *
 * `apiFetch`, `serviceBase` and `swiftBase` are mocked; responses are minimal
 * because only the outgoing request is under test.
 */

import { vi, it, expect, describe, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    apiFetch: vi.fn(async () => ({ catalog: [] })),
    apiRequest: vi.fn(async () => new Response(null, { status: 204 })),
  };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: vi.fn((service: string) => `/api/openstack/RegionOne/${service}/v3`),
  swiftBase: () => "/api/openstack/RegionOne/swift/v1/AUTH_proj-a-0001",
}));

import { apiFetch, apiRequest } from "@/lib/api";
import { serviceBase } from "@/lib/openstack/catalog";
import { getObjectStoreEndpoint } from "./swift";

const mockApiFetch = vi.mocked(apiFetch);

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue({ catalog: [] });
  vi.mocked(apiRequest).mockClear();
  vi.mocked(serviceBase).mockClear();
});

describe("getObjectStoreEndpoint", () => {
  const catalog = {
    catalog: [
      {
        type: "object-store",
        endpoints: [
          { interface: "public", region_id: "RegionOne", url: "https://s3.example.com:8080/swift/v1/AUTH_x" },
        ],
      },
    ],
  };

  it("GETs the Keystone /auth/catalog with no options argument", async () => {
    mockApiFetch.mockResolvedValueOnce(catalog);

    await expect(getObjectStoreEndpoint("RegionOne")).resolves.toBe("https://s3.example.com:8080");

    expect(serviceBase).toHaveBeenCalledWith("keystone");
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch.mock.calls[0]).toEqual(["/api/openstack/RegionOne/keystone/v3/auth/catalog"]);
  });

  it("sends the same single request when no region is given", async () => {
    mockApiFetch.mockResolvedValueOnce(catalog);

    await getObjectStoreEndpoint(null);

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch.mock.calls[0]).toEqual(["/api/openstack/RegionOne/keystone/v3/auth/catalog"]);
  });

  it("sends exactly one request even when the catalog yields no usable endpoint", async () => {
    await expect(getObjectStoreEndpoint("RegionOne")).resolves.toBeNull();

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(apiRequest).not.toHaveBeenCalled();
  });
});
