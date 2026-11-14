/**
 * @vitest-environment node
 */
/**
 * cinder.backups.test.ts — Gate 2 unit tests for the BACKUP slice of the typed
 * Cinder (Block Storage v3) client.
 *
 * Mocks `apiFetch` and `serviceBase` so tests run without a browser or network.
 * Asserts URL construction, method, the `volume 3.59` microversion header, the
 * request-body shape (createBackup / restoreBackup / updateBackup / deleteBackup /
 * listBackups), and the VERBATIM Cinder-fault extraction (`serviceErrorMessage` /
 * `formatServiceError`) for the backup-specific 4xx faults (incremental-without-base,
 * restore-size-too-small, dependent-backups).
 *
 * The real `ApiError` is preserved (partial mock) — the error-extraction tests
 * need a genuine `ApiError` instance with a `body`. Mirrors
 * `cinder.snapshots.test.ts`.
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
  listBackups,
  createBackup,
  restoreBackup,
  updateBackup,
  deleteBackup,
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
 * listBackups — GET /backups/detail (optional volume_id scope)
 * ========================================================================= */

describe("listBackups — GET /backups/detail", () => {
  test("GETs /backups/detail with the cinder microversion (no scope)", async () => {
    await listBackups();
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/backups/detail`,
      expect.objectContaining({ headers: expect.objectContaining({ "OpenStack-API-Version": MV }) }),
    );
  });

  test("scopes to a single volume's backups via ?volume_id when passed", async () => {
    await listBackups("v1");
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/backups/detail?volume_id=v1`,
      expect.objectContaining({ headers: expect.objectContaining({ "OpenStack-API-Version": MV }) }),
    );
  });

  test("encodes the volume_id scope", async () => {
    await listBackups("weird id/slash");
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/backups/detail?volume_id=weird%20id%2Fslash`,
      expect.anything(),
    );
  });
});

/* ===========================================================================
 * createBackup — POST /backups (force / incremental ride verbatim)
 * ========================================================================= */

describe("createBackup — POST /backups", () => {
  test("POSTs to /backups with the cinder microversion", async () => {
    await createBackup({ backup: { volume_id: "v1" } });
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/backups`,
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "OpenStack-API-Version": MV }),
      }),
    );
  });

  test("sends `force:true` verbatim when set (in-use source)", async () => {
    await createBackup({
      backup: { volume_id: "v1", name: "bk-1", description: "d", force: true },
    });
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body).toEqual({
      backup: { volume_id: "v1", name: "bk-1", description: "d", force: true },
    });
  });

  test("sends `incremental:true` verbatim when the toggle is on", async () => {
    await createBackup({ backup: { volume_id: "v1", incremental: true } });
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body.backup.incremental).toBe(true);
  });

  test("omits force/incremental entirely when the caller left them undefined", async () => {
    await createBackup({ backup: { volume_id: "v1", name: "bk-1" } });
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body.backup).toEqual({ volume_id: "v1", name: "bk-1" });
    expect("force" in body.backup).toBe(false);
    expect("incremental" in body.backup).toBe(false);
  });
});

/* ===========================================================================
 * restoreBackup — POST /backups/{id}/restore (mutually exclusive inner body)
 * ========================================================================= */

describe("restoreBackup — POST /backups/{id}/restore", () => {
  test("POSTs to /backups/{id}/restore with the microversion", async () => {
    await restoreBackup("bk1", { name: "restored" });
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/backups/bk1/restore`,
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "OpenStack-API-Version": MV }),
      }),
    );
  });

  test("NEW mode → inner body is exactly { restore: { name } } (no volume_id)", async () => {
    await restoreBackup("bk1", { name: "restored-vol" });
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body).toEqual({ restore: { name: "restored-vol" } });
    expect("volume_id" in body.restore).toBe(false);
  });

  test("EXISTING mode → inner body is exactly { restore: { volume_id } } (no name)", async () => {
    await restoreBackup("bk1", { volume_id: "target-vol" });
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body).toEqual({ restore: { volume_id: "target-vol" } });
    expect("name" in body.restore).toBe(false);
  });

  test("the two modes are mutually exclusive — never both keys in one request", async () => {
    await restoreBackup("bk1", { name: "n" });
    await restoreBackup("bk1", { volume_id: "v" });
    const first = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    const second = JSON.parse(mockApiFetch.mock.calls[1][1]!.body as string);
    expect(Object.keys(first.restore)).toEqual(["name"]);
    expect(Object.keys(second.restore)).toEqual(["volume_id"]);
  });

  test("encodes the backup id in the path", async () => {
    await restoreBackup("a/b c", { name: "n" });
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/backups/a%2Fb%20c/restore`,
      expect.objectContaining({ method: "POST" }),
    );
  });
});

/* ===========================================================================
 * updateBackup — PUT /backups/{id} (synchronous name/description edit)
 * ========================================================================= */

describe("updateBackup — PUT /backups/{id}", () => {
  test("PUTs { backup: patch } under the backup id with the microversion", async () => {
    await updateBackup("bk1", { name: "renamed", description: "why" });
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/backups/bk1`,
      expect.objectContaining({
        method: "PUT",
        headers: expect.objectContaining({ "OpenStack-API-Version": MV }),
      }),
    );
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body).toEqual({ backup: { name: "renamed", description: "why" } });
  });

  test("encodes the backup id in the path", async () => {
    await updateBackup("weird id/slash", { name: "x" });
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/backups/weird%20id%2Fslash`,
      expect.objectContaining({ method: "PUT" }),
    );
  });
});

/* ===========================================================================
 * deleteBackup — DELETE /backups/{id}
 * ========================================================================= */

describe("deleteBackup — DELETE /backups/{id}", () => {
  test("DELETEs the backup with the microversion", async () => {
    await deleteBackup("bk1");
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/backups/bk1`,
      expect.objectContaining({
        method: "DELETE",
        headers: expect.objectContaining({ "OpenStack-API-Version": MV }),
      }),
    );
  });

  test("encodes the backup id in the path", async () => {
    await deleteBackup("a/b c");
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/backups/a%2Fb%20c`,
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});

/* ===========================================================================
 * serviceErrorMessage / formatServiceError — VERBATIM backup-fault extraction
 * ========================================================================= */

const apiErr = (body: string, status = 400) =>
  new ApiError("generic message", status, "unknown", body);

describe("serviceErrorMessage — verbatim backup faults preserved (not reworded)", () => {
  test("dependent-backups 400 — exact backend string + code preserved", () => {
    const err = apiErr(
      JSON.stringify({
        badRequest: {
          message:
            "Invalid backup: Incremental backups exist for this backup.",
          code: 400,
        },
      }),
    );
    expect(serviceErrorMessage(err)).toEqual({
      message: "Invalid backup: Incremental backups exist for this backup.",
      code: 400,
    });
  });

  test("incremental-without-base 400 — exact backend string preserved", () => {
    const raw =
      "Invalid backup: No backups available to do an incremental backup.";
    const err = apiErr(JSON.stringify({ badRequest: { message: raw, code: 400 } }));
    expect(serviceErrorMessage(err).message).toBe(raw);
  });

  test("restore-size-too-small 400 — exact backend string preserved", () => {
    const raw =
      "Invalid volume: volume size 100 is too small to restore backup of size 200.";
    const err = apiErr(JSON.stringify({ badRequest: { message: raw, code: 400 } }));
    expect(serviceErrorMessage(err)).toEqual({ message: raw, code: 400 });
  });

  test("itemNotFound 404 envelope (backup gone)", () => {
    const err = apiErr(
      JSON.stringify({ itemNotFound: { message: "Backup could not be found.", code: 404 } }),
      404,
    );
    expect(serviceErrorMessage(err)).toEqual({ message: "Backup could not be found.", code: 404 });
  });

  test("falls back to the HTTP status when the fault carries no code", () => {
    const err = apiErr(JSON.stringify({ badRequest: { message: "No code field here." } }), 400);
    expect(serviceErrorMessage(err)).toEqual({ message: "No code field here.", code: 400 });
  });

  test("a non-JSON body surfaces the raw body verbatim (no throw)", () => {
    const err = apiErr("Gateway timeout — upstream Cinder did not respond", 504);
    expect(serviceErrorMessage(err)).toEqual({
      message: "Gateway timeout — upstream Cinder did not respond",
      code: 504,
    });
  });

  test("an ApiError with no body returns its own message + status (no throw)", () => {
    const err = new ApiError("plain failure", 500);
    expect(serviceErrorMessage(err)).toEqual({ message: "plain failure", code: 500 });
  });
});

describe("formatServiceError — verbatim message + (HTTP <code>) suffix", () => {
  test("dependent-backups 400 renders in the design's '(HTTP 400)' shape, NOT reworded", () => {
    const err = apiErr(
      JSON.stringify({
        badRequest: { message: "Invalid backup: Incremental backups exist for this backup.", code: 400 },
      }),
    );
    expect(formatServiceError(err)).toBe(
      "Invalid backup: Incremental backups exist for this backup. (HTTP 400)",
    );
  });

  test("restore-size 400 verbatim + suffix", () => {
    const err = apiErr(
      JSON.stringify({
        badRequest: {
          message: "Invalid volume: volume size 100 is too small to restore backup of size 200.",
          code: 400,
        },
      }),
    );
    expect(formatServiceError(err)).toBe(
      "Invalid volume: volume size 100 is too small to restore backup of size 200. (HTTP 400)",
    );
  });

  test("omits the suffix for a plain Error (no code)", () => {
    expect(formatServiceError(new Error("network down"))).toBe("network down");
  });
});
