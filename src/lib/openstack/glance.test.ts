/**
 * @vitest-environment node
 */
/**
 * glance.test.ts — typed Glance (Image) v2 client.
 *
 * Mocks `apiFetch` and `serviceBase` so tests run without a real browser
 * environment or network. Asserts URL construction, HTTP method, and (for the
 * snapshot-delete wiring) that `deleteImage` issues a DELETE to
 * /v2/images/{id} and resolves on the 204 (apiFetch returns undefined).
 */

import { vi, test, expect, describe, beforeEach } from "vitest";

vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(async () => undefined),
}));
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: () => "/api/openstack/RegionOne/glance/v2",
}));

import { apiFetch } from "@/lib/api";
import {
  listImages,
  listImagesAny,
  getImage,
  deleteImage,
  stageImageFile,
  uploadImageFile,
  GLANCE_OCTET_STREAM_CONTENT_TYPE,
} from "./glance";

const mockApiFetch = vi.mocked(apiFetch);

describe("glance client endpoints", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    mockApiFetch.mockResolvedValue(undefined);
  });

  test("listImages forces status=active in the query", async () => {
    await listImages();
    const url = mockApiFetch.mock.calls[0][0] as string;
    expect(url).toContain("/api/openstack/RegionOne/glance/v2/images?");
    expect(url).toContain("status=active");
  });

  test("listImagesAny does NOT force status=active (sees queued/saving snapshots)", async () => {
    await listImagesAny({ instance_uuid: "srv-1" });
    const url = mockApiFetch.mock.calls[0][0] as string;
    expect(url).toContain("instance_uuid=srv-1");
    expect(url).not.toContain("status=active");
  });

  test("getImage GETs the flat /v2/images/{id} resource", async () => {
    await getImage("img-7");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/glance/v2/images/img-7",
    );
  });

  // ── deleteImage (snapshot delete) ──────────────────────────────────────────
  test("deleteImage DELETEs /v2/images/{id}", async () => {
    await deleteImage("img-del-9");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/glance/v2/images/img-del-9",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  test("deleteImage resolves (undefined) on a 204 No Content", async () => {
    // apiFetch returns undefined for a 204; deleteImage swallows the result.
    mockApiFetch.mockResolvedValueOnce(undefined);
    await expect(deleteImage("img-del-9")).resolves.toBeUndefined();
  });

  test("deleteImage url-encodes the image id", async () => {
    await deleteImage("a b/c");
    const url = mockApiFetch.mock.calls[0][0] as string;
    expect(url).toBe("/api/openstack/RegionOne/glance/v2/images/a%20b%2Fc");
  });
});

/**
 * The two DATA writes are the ONLY Glance calls that leave the
 * `/api/openstack/…` rewrite. The rewrite's proxy clones each body into a
 * 10 MiB-capped buffer and ends the stream at the cap, so an image of any real
 * size arrived at Glance truncated and the create toast quoted Next's own
 * `Internal Server Error` back to the user. `/api/image-data` is a route
 * handler, which the rewrite never sees — see `upload-proxy.ts`. The catalog path itself is carried through unchanged, so the
 * region and the service segment still come from the catalog and not from here.
 */
describe("image data writes travel the streaming mount, not the rewrite", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    mockApiFetch.mockResolvedValue(undefined);
  });

  test("stageImageFile PUTs the octet-stream body to the image-data mount", async () => {
    await stageImageFile("img-1", new Blob(["x"]));
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/image-data/RegionOne/glance/v2/images/img-1/stage",
      expect.objectContaining({
        method: "PUT",
        headers: { "Content-Type": GLANCE_OCTET_STREAM_CONTENT_TYPE },
      }),
    );
  });

  test("uploadImageFile PUTs the legacy /file leaf to the same mount", async () => {
    await uploadImageFile("img-2", new Blob(["x"]));
    const url = mockApiFetch.mock.calls[0][0] as string;
    expect(url).toBe("/api/image-data/RegionOne/glance/v2/images/img-2/file");
  });

  test("neither data write is left on the OpenStack mount", async () => {
    await stageImageFile("img-3", new Blob(["x"]));
    await uploadImageFile("img-3", new Blob(["x"]));
    for (const call of mockApiFetch.mock.calls) {
      expect(call[0] as string).not.toContain("/api/openstack/");
    }
  });

  test("the image id is url-encoded on the data path too", async () => {
    await stageImageFile("a b/c", new Blob(["x"]));
    const url = mockApiFetch.mock.calls[0][0] as string;
    expect(url).toBe("/api/image-data/RegionOne/glance/v2/images/a%20b%2Fc/stage");
  });
});
