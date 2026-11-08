/**
 * @vitest-environment node
 */
/**
 * use-image-detail.test.ts — unit tests for the PURE view-assembly units
 * behind the Glance image detail screen (`/images/[id]`). No network, no React
 * render:
 *
 *  - `extractImageProperties`  project arbitrary top-level keys → the Properties
 *      table, EXCLUDING the reserved/known Glance schema keys, keeping only
 *      primitive (string/number/boolean) values, sorted by key.
 *  - `imageChecksum`           multihash (os_hash_algo:os_hash_value) preferred,
 *      legacy `checksum` fallback, em-dash when neither present.
 *  - `assembleImageView`       GlanceImage → flat ImageDetailView (owner
 *      id-only, formatted timestamps, fail-reason precedence).
 *  - `emptyImageView`          neutral fallback for the degraded error chrome.
 *
 * Expectations are transcribed from the documented contracts, NOT derived from
 * the implementation.
 */

import { describe, it, expect } from "vitest";

import { ApiError } from "@/lib/api";
import type {
  GlanceImage,
  GlanceImageTasksResponse,
  GlanceImageTask,
} from "@/lib/openstack/glance";
import {
  extractImageProperties,
  imageChecksum,
  assembleImageView,
  emptyImageView,
  curateImageFault,
  extractTaskSourceUrl,
} from "./use-image-detail";


/* A fully-populated Glance image to clone per-test. */
function baseImage(over: Partial<GlanceImage> = {}): GlanceImage {
  return {
    id: "img-1",
    name: "ubuntu-22.04",
    status: "active",
    visibility: "shared",
    disk_format: "qcow2",
    container_format: "bare",
    size: 2400000000,
    virtual_size: 10000000000,
    min_disk: 8,
    min_ram: 1024,
    owner: "proj-abc",
    created_at: "2026-05-12T09:14:00Z",
    updated_at: "2026-06-24T16:48:00Z",
    protected: true,
    tags: ["gold", "lts"],
    checksum: "abc123",
    os_hash_algo: "sha512",
    os_hash_value: "9f3a1c0e",
    ...over,
  };
}

/* ===========================================================================
 * 1. extractImageProperties — custom os_/hw_ properties, reserved keys excluded.
 * ========================================================================= */

describe("extractImageProperties", () => {
  it("surfaces arbitrary os_/hw_/conventional custom string keys", () => {
    const props = extractImageProperties({
      os_distro: "ubuntu",
      os_version: "22.04",
      hw_disk_bus: "virtio",
      architecture: "x86_64",
    });
    expect(props).toEqual([
      { key: "architecture", value: "x86_64" },
      { key: "hw_disk_bus", value: "virtio" },
      { key: "os_distro", value: "ubuntu" },
      { key: "os_version", value: "22.04" },
    ]);
  });

  it("EXCLUDES every reserved/known Glance schema key", () => {
    const raw: Record<string, unknown> = {
      id: "x",
      name: "x",
      status: "active",
      visibility: "shared",
      disk_format: "qcow2",
      container_format: "bare",
      size: 1,
      virtual_size: 2,
      min_disk: 8,
      min_ram: 1024,
      owner: "p",
      created_at: "t",
      updated_at: "t",
      protected: true,
      tags: ["a"],
      checksum: "c",
      os_hash_algo: "sha512",
      os_hash_value: "v",
      os_hidden: false,
      os_glance_failed_import: "x",
      os_glance_importing_to_stores: "x",
      os_glance_import_task: "x",
      message: "x",
      image_type: "snapshot",
      instance_uuid: "u",
      file: "/v2/images/x/file",
      schema: "/v2/schemas/image",
      self: "/v2/images/x",
      direct_url: "rbd://x",
      locations: [],
      stores: "ceph",
      backend: "ceph",
      "owner_specified.openstack.md5": "x",
      "owner_specified.openstack.sha256": "x",
      "owner_specified.openstack.object": "x",
      // one genuine custom property survives:
      os_distro: "ubuntu",
    };
    expect(extractImageProperties(raw)).toEqual([{ key: "os_distro", value: "ubuntu" }]);
  });

  it("returns an empty array when there are no custom properties", () => {
    expect(extractImageProperties({ id: "x", name: "y", status: "active" })).toEqual([]);
  });

  it("stringifies number and boolean primitive values", () => {
    const props = extractImageProperties({ hw_rng_model: 42, custom_flag: true });
    expect(props).toEqual([
      { key: "custom_flag", value: "true" },
      { key: "hw_rng_model", value: "42" },
    ]);
  });

  it("drops null/undefined values", () => {
    const props = extractImageProperties({ a: null, b: undefined, c: "keep" });
    expect(props).toEqual([{ key: "c", value: "keep" }]);
  });

  it("drops object/array (non-primitive) values", () => {
    const props = extractImageProperties({
      nested: { k: "v" },
      list: [1, 2],
      ok: "yes",
    });
    expect(props).toEqual([{ key: "ok", value: "yes" }]);
  });

  it("sorts the surviving keys ascending (locale compare)", () => {
    const props = extractImageProperties({ zeta: "1", alpha: "2", mid_key: "3" });
    expect(props.map((p) => p.key)).toEqual(["alpha", "mid_key", "zeta"]);
  });

  it("handles an empty object", () => {
    expect(extractImageProperties({})).toEqual([]);
  });

  it("flags a UUID-shaped value for the inline copy affordance, and nothing else", () => {
    const props = extractImageProperties({
      kernel_id: "8f14e45f-ceea-467a-9c1b-6f1a4dc0f2e3",
      os_distro: "ubuntu",
    });
    expect(props).toEqual([
      { key: "kernel_id", value: "8f14e45f-ceea-467a-9c1b-6f1a4dc0f2e3", copy: true },
      { key: "os_distro", value: "ubuntu" },
    ]);
  });
});

/* ===========================================================================
 * 2. imageChecksum — multihash preferred, legacy fallback, em-dash default.
 * ========================================================================= */

describe("imageChecksum", () => {
  it("prefers the multihash os_hash_algo:os_hash_value", () => {
    const img = baseImage({ os_hash_algo: "sha512", os_hash_value: "deadbeef", checksum: "md5x" });
    expect(imageChecksum(img)).toBe("sha512:deadbeef");
  });

  it("falls back to the legacy checksum when no multihash algo", () => {
    const img = baseImage({ os_hash_algo: null, os_hash_value: null, checksum: "md5legacy" });
    expect(imageChecksum(img)).toBe("md5legacy");
  });

  it("falls back to legacy checksum when only one multihash half is present", () => {
    const img = baseImage({ os_hash_algo: "sha512", os_hash_value: null, checksum: "md5legacy" });
    expect(imageChecksum(img)).toBe("md5legacy");
  });

  it("returns \"\" when neither multihash nor legacy checksum exists (Overview renders MissDash)", () => {
    const img = baseImage({ os_hash_algo: null, os_hash_value: null, checksum: null });
    expect(imageChecksum(img)).toBe("");
  });
});

/* ===========================================================================
 * 3. assembleImageView — GlanceImage → flat presentation view model.
 * ========================================================================= */

describe("assembleImageView", () => {
  it("maps the core fields onto the flat view", () => {
    const view = assembleImageView(baseImage());
    expect(view).toMatchObject({
      id: "img-1",
      name: "ubuntu-22.04",
      status: "active",
      visibility: "shared",
      diskFormat: "qcow2",
      containerFormat: "bare",
      size: 2400000000,
      minDisk: 8,
      minRam: 1024,
      protected: true,
      checksum: "sha512:9f3a1c0e",
      tags: ["gold", "lts"],
    });
  });

  it("surfaces the owner id in BOTH slots (no fabricated name)", () => {
    const view = assembleImageView(baseImage({ owner: "proj-xyz" }));
    expect(view.owner).toEqual({ name: "proj-xyz", id: "proj-xyz" });
  });

  it("uses the image id as the name when name is blank/whitespace", () => {
    expect(assembleImageView(baseImage({ id: "the-id", name: "   " })).name).toBe("the-id");
  });

  it("extracts custom properties via extractImageProperties", () => {
    const img = baseImage();
    (img as unknown as Record<string, unknown>).os_distro = "ubuntu";
    (img as unknown as Record<string, unknown>).hw_disk_bus = "virtio";
    expect(assembleImageView(img).properties).toEqual([
      { key: "hw_disk_bus", value: "virtio" },
      { key: "os_distro", value: "ubuntu" },
    ]);
  });

  it("defaults missing size to null", () => {
    const view = assembleImageView(baseImage({ size: null }));
    expect(view.size).toBeNull();
  });

  it("defaults missing min_disk / min_ram to 0 and protected to false", () => {
    const img = baseImage();
    delete (img as Partial<GlanceImage>).protected;
    (img as { min_disk?: number }).min_disk = undefined as unknown as number;
    (img as { min_ram?: number }).min_ram = undefined as unknown as number;
    const view = assembleImageView(img);
    expect(view.minDisk).toBe(0);
    expect(view.minRam).toBe(0);
    expect(view.protected).toBe(false);
  });

  it("leaves a blank disk/container format empty (the value cell renders MissDash)", () => {
    const view = assembleImageView(baseImage({ disk_format: "", container_format: "" }));
    expect(view.diskFormat).toBe("");
    expect(view.containerFormat).toBe("");
  });

  it("defaults missing tags to an empty array", () => {
    expect(assembleImageView(baseImage({ tags: undefined })).tags).toEqual([]);
  });

  it("prefers os_glance_failed_import for failReason, then message", () => {
    expect(
      assembleImageView(baseImage({ os_glance_failed_import: "import boom", message: "other" }))
        .failReason,
    ).toBe("import boom");
    expect(
      assembleImageView(baseImage({ os_glance_failed_import: "  ", message: "msg boom" }))
        .failReason,
    ).toBe("msg boom");
  });

  it("leaves failReason undefined when neither failure field is set", () => {
    expect(
      assembleImageView(baseImage({ os_glance_failed_import: undefined, message: undefined }))
        .failReason,
    ).toBeUndefined();
  });

  it("carries created/updated as RAW ISO — formatting belongs to ValueCell type=\"datetime\"", () => {
    const view = assembleImageView(baseImage({ created_at: "2026-06-24T16:40:00Z" }));
    expect(view.created).toBe("2026-06-24T16:40:00Z");
    expect(view.updated).toBe("2026-06-24T16:48:00Z");
    // Absent timestamps stay empty, so the value cell renders MissDash.
    expect(assembleImageView(baseImage({ created_at: undefined })).created).toBe("");
  });
});

/* ===========================================================================
 * 4. emptyImageView — neutral fallback for the degraded error surface.
 * ========================================================================= */

describe("emptyImageView", () => {
  it("returns a neutral shell carrying only the id (no fabricated data)", () => {
    expect(emptyImageView("img-9")).toEqual({
      id: "img-9",
      name: "",
      status: "",
      visibility: "private",
      diskFormat: "",
      containerFormat: "",
      size: null,
      minDisk: 0,
      minRam: 0,
      protected: false,
      owner: { name: "", id: "" },
      created: "",
      updated: "",
      checksum: "",
      tags: [],
      properties: [],
    });
  });
});

/* ===========================================================================
 * 5. curateImageFault — calm, NON-LEAKY fault sentence keyed off error KIND.
 *
 * HARD CONSTRAINT: the returned sentence must NEVER
 * contain the proxy/endpoint path, a raw HTTP status token, or stack text.
 * ========================================================================= */

describe("curateImageFault", () => {
  /** Construct an ApiError carrying a deliberately leaky message/body so the
   *  leak-guard proves curateImageFault does NOT echo it. */
  function leakyApiError(status: number): ApiError {
    return new ApiError(
      `Request failed (${status}). GET /api/openstack/RegionOne/glance/v2/images/abc`,
      status,
      "unknown",
      "Traceback (most recent call last): glance.exc at /v2/images",
    );
  }

  it("maps status 0 (network/unreachable) to the unavailable sentence", () => {
    expect(curateImageFault(leakyApiError(0))).toBe("The image service is unavailable.");
  });

  it("maps 401 to the permission sentence (belt-and-braces backstop)", () => {
    expect(curateImageFault(leakyApiError(401))).toBe(
      "You do not have permission to view this image.",
    );
  });

  it("maps 403 to the permission sentence", () => {
    expect(curateImageFault(leakyApiError(403))).toBe(
      "You do not have permission to view this image.",
    );
  });

  it("maps 500 to the service-error sentence", () => {
    expect(curateImageFault(leakyApiError(500))).toBe(
      "The image service returned an error while loading this image.",
    );
  });

  it("maps 503 (>=500) to the service-error sentence", () => {
    expect(curateImageFault(leakyApiError(503))).toBe(
      "The image service returned an error while loading this image.",
    );
  });

  it("returns undefined for an opaque 4xx (418) — screen keeps its fallback", () => {
    expect(curateImageFault(leakyApiError(418))).toBeUndefined();
  });

  it("returns undefined for an opaque 4xx (429)", () => {
    expect(curateImageFault(leakyApiError(429))).toBeUndefined();
  });

  it("returns undefined for a 404 (handled by the not-found surface, not error)", () => {
    expect(curateImageFault(leakyApiError(404))).toBeUndefined();
  });

  it("returns undefined for a non-ApiError input (plain Error)", () => {
    expect(curateImageFault(new Error("boom /api/openstack /v2/ 500"))).toBeUndefined();
  });

  it("returns undefined for non-error garbage (string / null / undefined / object)", () => {
    expect(curateImageFault("a string")).toBeUndefined();
    expect(curateImageFault(null)).toBeUndefined();
    expect(curateImageFault(undefined)).toBeUndefined();
    expect(curateImageFault({ status: 500 })).toBeUndefined();
  });

  it("LEAK GUARD: no curated sentence leaks a path / raw status token / stack text", () => {
    // Every status that yields a sentence, fed a maximally-leaky ApiError.
    const sentences = [0, 401, 403, 500, 502, 503]
      .map((s) => curateImageFault(leakyApiError(s)))
      .filter((x): x is string => typeof x === "string");
    expect(sentences.length).toBe(6);
    for (const sentence of sentences) {
      expect(sentence).not.toMatch(/\/api\/openstack/);
      expect(sentence).not.toMatch(/\/v2\//);
      expect(sentence).not.toMatch(/Traceback|at glance|\.exc/i);
      // No raw HTTP status token (e.g. "500", "(403)") in the user-facing line.
      expect(sentence).not.toMatch(/\b\d{3}\b/);
      expect(sentence).not.toMatch(/\(\d+\)/);
    }
  });
});

/* ===========================================================================
 * 6. extractTaskSourceUrl — pull the web-download SOURCE URI out of the import
 * task list. Returns the trimmed uri ONLY on a full match; else undefined.
 * Never throws on malformed payloads.
 * ========================================================================= */

describe("extractTaskSourceUrl", () => {
  /** A web-download api_image_import task carrying `uri`. */
  function webDownloadTask(uri: unknown): GlanceImageTask {
    return {
      id: "task-1",
      type: "api_image_import",
      status: "success",
      input: { import_req: { method: { name: "web-download", uri: uri as string } } },
    };
  }
  function resp(tasks: unknown): GlanceImageTasksResponse {
    return { tasks: tasks as GlanceImageTask[] };
  }

  it("returns the uri for a matching web-download api_image_import task", () => {
    expect(extractTaskSourceUrl(resp([webDownloadTask("https://host/img.qcow2")]))).toBe(
      "https://host/img.qcow2",
    );
  });

  it("trims surrounding whitespace from the uri", () => {
    expect(extractTaskSourceUrl(resp([webDownloadTask("  https://host/img.qcow2  ")]))).toBe(
      "https://host/img.qcow2",
    );
  });

  it("returns the FIRST matching task's uri when several exist", () => {
    expect(
      extractTaskSourceUrl(
        resp([webDownloadTask("https://a/1.img"), webDownloadTask("https://b/2.img")]),
      ),
    ).toBe("https://a/1.img");
  });

  it("skips a non-matching task and returns a later matching one", () => {
    const wrong: GlanceImageTask = { id: "t0", type: "something_else", status: "ok" };
    expect(extractTaskSourceUrl(resp([wrong, webDownloadTask("https://c/3.img")]))).toBe(
      "https://c/3.img",
    );
  });

  it("returns undefined for an empty tasks array", () => {
    expect(extractTaskSourceUrl(resp([]))).toBeUndefined();
  });

  it("returns undefined when res is undefined", () => {
    expect(extractTaskSourceUrl(undefined)).toBeUndefined();
  });

  it("returns undefined when tasks is not an array", () => {
    expect(extractTaskSourceUrl(resp(undefined))).toBeUndefined();
    expect(extractTaskSourceUrl(resp("nope"))).toBeUndefined();
    expect(extractTaskSourceUrl(resp({ length: 1 }))).toBeUndefined();
  });

  it("returns undefined for the wrong task type (not api_image_import)", () => {
    const t: GlanceImageTask = {
      id: "t",
      type: "api_image_export",
      status: "ok",
      input: { import_req: { method: { name: "web-download", uri: "https://x/y" } } },
    };
    expect(extractTaskSourceUrl(resp([t]))).toBeUndefined();
  });

  it("returns undefined for the glance-direct method (no source uri to recover)", () => {
    const t: GlanceImageTask = {
      id: "t",
      type: "api_image_import",
      status: "ok",
      input: { import_req: { method: { name: "glance-direct", uri: "https://x/y" } } },
    };
    expect(extractTaskSourceUrl(resp([t]))).toBeUndefined();
  });

  it("returns undefined for a missing / empty / whitespace uri", () => {
    expect(extractTaskSourceUrl(resp([webDownloadTask(undefined)]))).toBeUndefined();
    expect(extractTaskSourceUrl(resp([webDownloadTask("")]))).toBeUndefined();
    expect(extractTaskSourceUrl(resp([webDownloadTask("   ")]))).toBeUndefined();
  });

  it("returns undefined for a non-string uri", () => {
    expect(extractTaskSourceUrl(resp([webDownloadTask(123)]))).toBeUndefined();
    expect(extractTaskSourceUrl(resp([webDownloadTask({ url: "x" })]))).toBeUndefined();
  });

  it("returns undefined when import_req / method are missing", () => {
    const noReq: GlanceImageTask = { id: "t", type: "api_image_import", status: "ok", input: {} };
    const noMethod: GlanceImageTask = {
      id: "t",
      type: "api_image_import",
      status: "ok",
      input: { import_req: {} },
    };
    expect(extractTaskSourceUrl(resp([noReq]))).toBeUndefined();
    expect(extractTaskSourceUrl(resp([noMethod]))).toBeUndefined();
  });

  it("never throws on malformed task payloads (null entries, missing keys)", () => {
    expect(() => extractTaskSourceUrl(resp([null]))).not.toThrow();
    expect(() => extractTaskSourceUrl(resp([undefined, {}]))).not.toThrow();
    expect(extractTaskSourceUrl(resp([null, undefined, {}]))).toBeUndefined();
  });
});
