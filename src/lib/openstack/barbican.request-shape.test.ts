/**
 * @vitest-environment node
 */
/**
 * barbican.request-shape.test.ts — characterization of the exact request
 * `removeContainerSecret` sends.
 *
 * `apiFetch` and `serviceBase` are mocked; the response is minimal because only
 * the outgoing request is under test.
 */

import { vi, it, expect, describe, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    apiFetch: vi.fn(async () => undefined),
    apiRequest: vi.fn(async () => new Response("")),
  };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: vi.fn(() => "/api/openstack/RegionOne/barbican/v1"),
}));

import { apiFetch } from "@/lib/api";
import { serviceBase } from "@/lib/openstack/catalog";
import { removeContainerSecret } from "./barbican";

const mockApiFetch = vi.mocked(apiFetch);
const BASE = "/api/openstack/RegionOne/barbican/v1";

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue(undefined);
  vi.mocked(serviceBase).mockClear();
});

describe("removeContainerSecret", () => {
  it("DELETEs /containers/{id}/secrets with the secret ref as a JSON body and no headers", async () => {
    await removeContainerSecret("b1c2d3e4-0000-1111-2222-333344445555", {
      name: "certificate",
      secret_ref: "https://openstack.example.com:9311/v1/secrets/cert-1",
    });

    expect(serviceBase).toHaveBeenCalledWith("barbican");
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockApiFetch.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toBe(`${BASE}/containers/b1c2d3e4-0000-1111-2222-333344445555/secrets`);
    expect(Object.keys(init)).toEqual(["method", "body"]);
    expect(init.method).toBe("DELETE");
    expect(JSON.parse(init.body as string)).toEqual({
      name: "certificate",
      secret_ref: "https://openstack.example.com:9311/v1/secrets/cert-1",
    });
  });

  it("sends a null name as null rather than dropping the key", async () => {
    await removeContainerSecret("c1", { name: null, secret_ref: "https://h/v1/secrets/s1" });

    expect(JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string)).toEqual({
      name: null,
      secret_ref: "https://h/v1/secrets/s1",
    });
  });

  it("forwards the ref object as-is, including any extra keys", async () => {
    await removeContainerSecret("c1", {
      name: "n",
      secret_ref: "https://h/v1/secrets/s1",
      extra: 1,
    } as unknown as Parameters<typeof removeContainerSecret>[1]);

    expect(JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string)).toEqual({
      name: "n",
      secret_ref: "https://h/v1/secrets/s1",
      extra: 1,
    });
  });

  it("percent-encodes the container id", async () => {
    await removeContainerSecret("a/b c", { name: "n", secret_ref: "r" });

    expect(mockApiFetch.mock.calls[0][0]).toBe(`${BASE}/containers/a%2Fb%20c/secrets`);
  });
});
