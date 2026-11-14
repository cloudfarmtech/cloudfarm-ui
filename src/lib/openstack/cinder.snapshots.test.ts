/**
 * @vitest-environment node
 */
/**
 * cinder.snapshots.test.ts — Gate 2 unit tests for the SNAPSHOT slice of the
 * typed Cinder (Block Storage v3) client.
 *
 * Mocks `apiFetch` and `serviceBase` so tests run without a browser or network.
 * Asserts URL construction, method, the `volume 3.59` microversion header, the
 * request-body shape (createSnapshot / updateSnapshot / createVolumeFromSnapshot),
 * and the VERBATIM Cinder-fault extraction (`serviceErrorMessage` / `formatServiceError`).
 *
 * The real `ApiError` is preserved (partial mock) — the error-extraction tests
 * need a genuine `ApiError` instance with a `body`.
 */

import { vi, test, expect, describe, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => ({})) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: () => "/api/openstack/RegionOne/cinder/v3",
}));

import { ApiError, apiFetch } from "@/lib/api";
import {
  createSnapshot,
  updateSnapshot,
  deleteSnapshot,
  createVolumeFromSnapshot,
} from "./cinder";
import { formatServiceError, serviceErrorMessage } from "@/lib/openstack/errors";

const mockApiFetch = vi.mocked(apiFetch);
const MV = "volume 3.59";
const BASE = "/api/openstack/RegionOne/cinder/v3";

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue({});
});

/* ===========================================================================
 * createSnapshot — POST /snapshots (body shaping passed verbatim)
 * ========================================================================= */

describe("createSnapshot — POST /snapshots", () => {
  test("POSTs to /snapshots with the cinder microversion", async () => {
    await createSnapshot({ snapshot: { volume_id: "v1" } });
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/snapshots`,
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "OpenStack-API-Version": MV }),
      }),
    );
  });

  test("sends `force:true` verbatim when the caller set it (in-use source)", async () => {
    await createSnapshot({
      snapshot: { volume_id: "v1", name: "snap-1", description: "d", force: true },
    });
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body).toEqual({
      snapshot: { volume_id: "v1", name: "snap-1", description: "d", force: true },
    });
  });

  test("omits `force` entirely when the caller left it undefined (available source)", async () => {
    await createSnapshot({ snapshot: { volume_id: "v1", name: "snap-1" } });
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body.snapshot).toEqual({ volume_id: "v1", name: "snap-1" });
    expect("force" in body.snapshot).toBe(false);
  });
});

/* ===========================================================================
 * updateSnapshot — PUT /snapshots/{id} (synchronous name/description edit)
 * ========================================================================= */

describe("updateSnapshot — PUT /snapshots/{id}", () => {
  test("PUTs { snapshot: patch } under the snapshot id with the microversion", async () => {
    await updateSnapshot("s1", { name: "renamed", description: "why" });
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/snapshots/s1`,
      expect.objectContaining({
        method: "PUT",
        headers: expect.objectContaining({ "OpenStack-API-Version": MV }),
      }),
    );
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body).toEqual({ snapshot: { name: "renamed", description: "why" } });
  });

  test("encodes the snapshot id in the path", async () => {
    await updateSnapshot("weird id/slash", { name: "x" });
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/snapshots/weird%20id%2Fslash`,
      expect.objectContaining({ method: "PUT" }),
    );
  });
});

/* ===========================================================================
 * deleteSnapshot — DELETE /snapshots/{id}
 * ========================================================================= */

describe("deleteSnapshot — DELETE /snapshots/{id}", () => {
  test("DELETEs the snapshot with the microversion", async () => {
    await deleteSnapshot("s1");
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/snapshots/s1`,
      expect.objectContaining({
        method: "DELETE",
        headers: expect.objectContaining({ "OpenStack-API-Version": MV }),
      }),
    );
  });

  test("encodes the snapshot id in the path", async () => {
    await deleteSnapshot("a/b c");
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/snapshots/a%2Fb%20c`,
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});

/* ===========================================================================
 * createVolumeFromSnapshot — thin wrapper over createVolume (POST /volumes)
 * ========================================================================= */

describe("createVolumeFromSnapshot — POST /volumes from a snapshot source", () => {
  test("POSTs { volume: { snapshot_id, size, name } } to /volumes", async () => {
    await createVolumeFromSnapshot({ snapshot_id: "s1", size: 200, name: "restored" });
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/volumes`,
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "OpenStack-API-Version": MV }),
      }),
    );
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body).toEqual({ volume: { snapshot_id: "s1", size: 200, name: "restored" } });
  });

  test("trims the name", async () => {
    await createVolumeFromSnapshot({ snapshot_id: "s1", size: 10, name: "  spaced  " });
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body.volume.name).toBe("spaced");
  });

  test("a blank name collapses to undefined (omitted from the body)", async () => {
    await createVolumeFromSnapshot({ snapshot_id: "s1", size: 10, name: "   " });
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect("name" in body.volume).toBe(false);
    expect(body.volume).toEqual({ snapshot_id: "s1", size: 10 });
  });
});

/* ===========================================================================
 * serviceErrorMessage / formatServiceError — verbatim fault extraction
 * ========================================================================= */

const apiErr = (body: string, status = 400) =>
  new ApiError("generic message", status, "unknown", body);

describe("serviceErrorMessage — verbatim fault extraction from the Cinder envelope", () => {
  test("badRequest: pulls the message + code verbatim (dependent-volumes 400)", () => {
    const err = apiErr(
      JSON.stringify({
        badRequest: { message: "Snapshot has dependent volumes.", code: 400 },
      }),
    );
    expect(serviceErrorMessage(err)).toEqual({
      message: "Snapshot has dependent volumes.",
      code: 400,
    });
  });

  test("itemNotFound envelope", () => {
    const err = apiErr(
      JSON.stringify({ itemNotFound: { message: "Snapshot could not be found.", code: 404 } }),
      404,
    );
    expect(serviceErrorMessage(err)).toEqual({
      message: "Snapshot could not be found.",
      code: 404,
    });
  });

  test("overLimit envelope", () => {
    const err = apiErr(
      JSON.stringify({ overLimit: { message: "Snapshot quota exceeded.", code: 413 } }),
      413,
    );
    expect(serviceErrorMessage(err)).toEqual({ message: "Snapshot quota exceeded.", code: 413 });
  });

  test("forbidden envelope", () => {
    const err = apiErr(
      JSON.stringify({ forbidden: { message: "Policy does not allow this.", code: 403 } }),
      403,
    );
    expect(serviceErrorMessage(err)).toEqual({ message: "Policy does not allow this.", code: 403 });
  });

  test("conflictingRequest envelope", () => {
    const err = apiErr(
      JSON.stringify({ conflictingRequest: { message: "Invalid snapshot status.", code: 409 } }),
      409,
    );
    expect(serviceErrorMessage(err)).toEqual({ message: "Invalid snapshot status.", code: 409 });
  });

  test("generic `error` envelope", () => {
    const err = apiErr(
      JSON.stringify({ error: { message: "Service is unavailable.", code: 503 } }),
      503,
    );
    expect(serviceErrorMessage(err)).toEqual({ message: "Service is unavailable.", code: 503 });
  });

  test("falls back to the HTTP status when the fault carries no code", () => {
    const err = apiErr(JSON.stringify({ badRequest: { message: "No code field here." } }), 400);
    expect(serviceErrorMessage(err)).toEqual({ message: "No code field here.", code: 400 });
  });

  test("trims surrounding whitespace from the message", () => {
    const err = apiErr(JSON.stringify({ badRequest: { message: "  padded.  ", code: 400 } }));
    expect(serviceErrorMessage(err).message).toBe("padded.");
  });

  test("ignores a blank/whitespace-only fault message and falls through", () => {
    const err = apiErr(JSON.stringify({ badRequest: { message: "   ", code: 400 } }));
    // No usable fault message → falls back to the ApiError's own message.
    expect(serviceErrorMessage(err).message).toBe("generic message");
  });

  test("a non-JSON body surfaces the raw body verbatim (no throw)", () => {
    const err = apiErr("Gateway timeout — upstream Cinder did not respond", 504);
    expect(serviceErrorMessage(err)).toEqual({
      message: "Gateway timeout — upstream Cinder did not respond",
      code: 504,
    });
  });

  test("an odd JSON envelope (no known fault key) falls back to the ApiError message", () => {
    const err = apiErr(JSON.stringify({ somethingElse: { detail: "weird" } }), 400);
    expect(serviceErrorMessage(err)).toEqual({ message: "generic message", code: 400 });
  });

  test("an ApiError with no body returns its own message + status (no throw)", () => {
    const err = new ApiError("plain failure", 500);
    expect(serviceErrorMessage(err)).toEqual({ message: "plain failure", code: 500 });
  });

  test("a plain Error is passed through with no code", () => {
    expect(serviceErrorMessage(new Error("boom"))).toEqual({ message: "boom" });
  });

  test("a non-Error value gets the generic sentence", () => {
    expect(serviceErrorMessage("just a string")).toEqual({
      message: "We couldn't complete that request. Please try again.",
    });
  });
});

describe("formatServiceError — verbatim message + (HTTP <code>) suffix", () => {
  test("appends the HTTP code in the design's '(HTTP 400)' shape", () => {
    const err = apiErr(
      JSON.stringify({ badRequest: { message: "Snapshot has dependent volumes.", code: 400 } }),
    );
    expect(formatServiceError(err)).toBe("Snapshot has dependent volumes. (HTTP 400)");
  });

  test("uses the HTTP status when the fault has no code", () => {
    const err = apiErr(JSON.stringify({ itemNotFound: { message: "Not found." } }), 404);
    expect(formatServiceError(err)).toBe("Not found. (HTTP 404)");
  });

  test("omits the suffix when there is no code at all (plain Error)", () => {
    expect(formatServiceError(new Error("network down"))).toBe("network down");
  });
});
