/**
 * @vitest-environment node
 */
/**
 * cinder.test.ts — typed Cinder (Block Storage v3) client.
 *
 * Mocks `apiFetch` and `serviceBase` so tests run without a real browser or
 * network. Asserts URL construction, method, the `volume 3.59` microversion
 * header, and the request body shape.
 *
 * Metadata scope: the per-row merge surface (`addMetadataItem` POST,
 * `updateMetadataItem` PUT one key, `removeMetadataItem` DELETE one key) behind
 * the per-row inline Metadata section. The wider Cinder mutation surface
 * (volumeAction/extend/retype) is exercised here too, mirroring the nova.test.ts
 * pattern, so the metadata writes are asserted the same way as their siblings.
 */

import { vi, test, expect, describe, beforeEach } from "vitest";

vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(async () => ({})),
}));
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: () => "/api/openstack/RegionOne/cinder/v3",
}));

import { apiFetch } from "@/lib/api";
import {
  addMetadataItem,
  updateMetadataItem,
  removeMetadataItem,
  volumeAction,
  extend,
  retype,
  getLimits,
} from "./cinder";

const mockApiFetch = vi.mocked(apiFetch);
const MV = "volume 3.59";

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue({});
});

describe("addMetadataItem — POST /volumes/{id}/metadata (MERGE one pair)", () => {
  test("POSTs { metadata: { key: value } } (merge — leaves other keys intact)", async () => {
    await addMetadataItem("vol-1", "env", "prod");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/cinder/v3/volumes/vol-1/metadata",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "OpenStack-API-Version": MV }),
      }),
    );
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body).toEqual({ metadata: { env: "prod" } });
  });

  test("encodes the volume id in the path", async () => {
    await addMetadataItem("vol id/weird", "k", "v");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/cinder/v3/volumes/vol%20id%2Fweird/metadata",
      expect.objectContaining({ method: "POST" }),
    );
  });
});

describe("updateMetadataItem — PUT /volumes/{id}/metadata/{key} (merge-one)", () => {
  test("PUTs { meta: { key: value } } with the single key equal to the URL key", async () => {
    await updateMetadataItem("vol-1", "tier", "db");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/cinder/v3/volumes/vol-1/metadata/tier",
      expect.objectContaining({
        method: "PUT",
        headers: expect.objectContaining({ "OpenStack-API-Version": MV }),
      }),
    );
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    // Cinder requires exactly one pair whose key equals the URL {key}.
    expect(body).toEqual({ meta: { tier: "db" } });
  });

  test("encodes the key in the path", async () => {
    await updateMetadataItem("vol-1", "a/b c", "v");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/cinder/v3/volumes/vol-1/metadata/a%2Fb%20c",
      expect.objectContaining({ method: "PUT" }),
    );
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    // The body key stays the raw (un-encoded) key so it matches the decoded URL key.
    expect(body).toEqual({ meta: { "a/b c": "v" } });
  });
});

describe("removeMetadataItem — DELETE /volumes/{id}/metadata/{key}", () => {
  test("DELETEs the single-key path (no body)", async () => {
    await removeMetadataItem("vol-1", "env");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/cinder/v3/volumes/vol-1/metadata/env",
      expect.objectContaining({
        method: "DELETE",
        headers: expect.objectContaining({ "OpenStack-API-Version": MV }),
      }),
    );
    const opts = mockApiFetch.mock.calls[0][1]!;
    expect(opts.body).toBeUndefined();
  });

  test("encodes the key in the path", async () => {
    await removeMetadataItem("vol-1", "a/b c");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/cinder/v3/volumes/vol-1/metadata/a%2Fb%20c",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  test("swallows a 404 as benign already-removed (resolves, does not throw)", async () => {
    // api.ts throws `new ApiError(..., status, ...)`; duck-type on `.status`.
    mockApiFetch.mockRejectedValueOnce(Object.assign(new Error("gone"), { status: 404 }));
    await expect(removeMetadataItem("vol-1", "env")).resolves.toBeUndefined();
  });

  test("re-throws a non-404 error", async () => {
    mockApiFetch.mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 409 }));
    await expect(removeMetadataItem("vol-1", "env")).rejects.toThrow("boom");
  });
});

describe("volume action endpoints (sibling mutation coverage)", () => {
  test("volumeAction POSTs a raw body to /volumes/{id}/action", async () => {
    await volumeAction("vol-1", { "os-foo": { x: 1 } });
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/cinder/v3/volumes/vol-1/action",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "OpenStack-API-Version": MV }),
        body: JSON.stringify({ "os-foo": { x: 1 } }),
      }),
    );
  });

  test("extend wraps os-extend with the new size", async () => {
    await extend("vol-1", 200);
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body).toEqual({ "os-extend": { new_size: 200 } });
  });

  test("retype wraps os-retype with the type and migration policy", async () => {
    await retype("vol-1", "gold", "on-demand");
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body).toEqual({ "os-retype": { new_type: "gold", migration_policy: "on-demand" } });
  });

  test("retype defaults the migration policy to 'never'", async () => {
    await retype("vol-1", "silver");
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body).toEqual({ "os-retype": { new_type: "silver", migration_policy: "never" } });
  });
});

/* -------------------------------------------------------------------------- *
 * The one read whose wrong URL would be INVISIBLE. `getLimits` feeds an        *
 * advisory that fails open by design: a mistyped path returns a quiet empty    *
 * body, the advisory stays silent, and nothing anywhere goes red. The path is  *
 * therefore locked here. NOTE what this actually pins: `serviceBase` is mocked  *
 * to a literal at the top of this file, so these assertions lock the SUFFIX     *
 * (`/limits`, not `/limit`, not `os-quota-sets`) and the microversion header —  *
 * NOT the base. A wrong version or catalog key is mocked away and would still   *
 * pass. The response-shape test below is the one that covers the rest of the    *
 * fail-open surface — it lives in `use-volume-pickers.test.ts`, beside the      *
 * function that does the extracting.                                            *
 * -------------------------------------------------------------------------- */
describe("getLimits — GET /limits (the project's OWN quota view)", () => {
  test("reads /limits, not os-quota-sets, and carries the microversion", async () => {
    await getLimits();
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/cinder/v3/limits",
      expect.objectContaining({
        headers: expect.objectContaining({ "OpenStack-API-Version": MV }),
      }),
    );
    // `os-quota-sets` is NOT admin-only (it defaults to
    // SYSTEM_READER_OR_PROJECT_READER), so this is not a permission guard — it
    // pins the endpoint CHOICE, which is about response shape: `/limits` returns
    // the ceiling and the usage together.
    expect(mockApiFetch.mock.calls[0][0]).not.toContain("quota");
  });

});
