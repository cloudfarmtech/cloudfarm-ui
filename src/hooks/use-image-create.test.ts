/**
 * @vitest-environment node
 */
/**
 * use-image-create.test.ts — unit tests for the Image (Glance v2) CREATE
 * pure logic: import-method gating (`deriveEnabledMethods`), the FLAT create
 * body builder (`buildCreateImageBody`), and the ready/terminal detectors
 * (`isImageActive`, `imageImportFault`). No network, no React render, no polling.
 *
 * NOTE: the form validators (name/source-URL/file/
 * disk_format) and the non-admin `public`-visibility guard live INLINE in
 * `ImagesCreateClient.tsx` (the `URL_RE` regex + `nameBad/urlBad/fileBad/fmtBad`
 * predicates, and the `visOptions` admin filter) — they are NOT exported pure
 * functions like the `_lib/network-create-validate.ts` / `router-create-
 * validate.ts` reference modules, so they cannot be imported/unit-tested here.
 * `buildCreateImageBody` itself does NOT coerce visibility (the public guard is
 * UI-only).
 */

import { describe, it, expect, vi } from "vitest";

// Only the create POST is driven here (the duplicate-status-code store test); every other
// suite in this file is pure and touches no transport.
vi.mock("@/lib/openstack/glance", () => ({
  createImage: vi.fn(),
  importImage: vi.fn(),
  stageImageFile: vi.fn(),
  uploadImageFile: vi.fn(),
  getImportInfo: vi.fn(),
}));

import { ApiError } from "@/lib/api";
import * as glance from "@/lib/openstack/glance";
import type { Operation } from "@/lib/notifications";
import {
  type ImageCreatePayload,
  type ImageCreateSource,
  deriveEnabledMethods,
  buildCreateImageBody,
  imageCreateErrorMessage,
  imageCreateErrorBody,
  startImageCreate,
} from "./use-image-create";

function payload(over: Partial<ImageCreatePayload> = {}): ImageCreatePayload {
  return {
    name: "ubuntu-22.04",
    diskFormat: "qcow2",
    containerFormat: "bare",
    visibility: "private",
    protectedFlag: false,
    tags: [],
    props: [],
    source: { kind: "web-download", uri: "https://img.example/u.img" },
    ...over,
  };
}

/* --------------------------- deriveEnabledMethods ------------------------- */

describe("deriveEnabledMethods — import-method gating", () => {
  it("both web-download + glance-direct → 'both' (order-independent)", () => {
    expect(deriveEnabledMethods(["glance-direct", "web-download", "copy-image"])).toBe("both");
    expect(deriveEnabledMethods(["web-download", "glance-direct"])).toBe("both");
  });

  it("only web-download → 'web-download'", () => {
    expect(deriveEnabledMethods(["web-download"])).toBe("web-download");
  });

  it("only glance-direct → 'glance-direct'", () => {
    expect(deriveEnabledMethods(["glance-direct"])).toBe("glance-direct");
  });

  it("web-download present alongside unrelated methods → 'web-download'", () => {
    expect(deriveEnabledMethods(["web-download", "copy-image"])).toBe("web-download");
  });

  it("glance-direct present alongside unknown future method → 'glance-direct'", () => {
    expect(deriveEnabledMethods(["glance-direct", "some-new-method"])).toBe("glance-direct");
  });

  it("only unrelated method (copy-image) → 'none'", () => {
    expect(deriveEnabledMethods(["copy-image"])).toBe("none");
  });

  it("only unknown/future methods → 'none'", () => {
    expect(deriveEnabledMethods(["copy-image", "whatever"])).toBe("none");
  });

  it("empty array → 'none' (legacy PUT /file only)", () => {
    expect(deriveEnabledMethods([])).toBe("none");
  });

  it("missing key / undefined value → 'none'", () => {
    expect(deriveEnabledMethods(undefined)).toBe("none");
  });
});

/* --------------------------- buildCreateImageBody ------------------------- */

describe("buildCreateImageBody — flat Glance body, core fields", () => {
  it("always includes name/disk_format/container_format/visibility/protected", () => {
    const body = buildCreateImageBody(payload());
    expect(body).toMatchObject({
      name: "ubuntu-22.04",
      disk_format: "qcow2",
      container_format: "bare",
      visibility: "private",
      protected: false,
    });
  });

  it("trims the name", () => {
    expect(buildCreateImageBody(payload({ name: "  spaced  " })).name).toBe("spaced");
  });

  it("disk_format and container_format are set verbatim (set-at-create only)", () => {
    const body = buildCreateImageBody(payload({ diskFormat: "raw", containerFormat: "ovf" }));
    expect(body.disk_format).toBe("raw");
    expect(body.container_format).toBe("ovf");
  });

  it("carries the protected flag when true", () => {
    expect(buildCreateImageBody(payload({ protectedFlag: true })).protected).toBe(true);
  });
});

describe("buildCreateImageBody — omit-empty optionals", () => {
  it("omits min_disk / min_ram when unset", () => {
    const body = buildCreateImageBody(payload());
    expect("min_disk" in body).toBe(false);
    expect("min_ram" in body).toBe(false);
  });

  it("includes min_disk / min_ram when provided", () => {
    const body = buildCreateImageBody(payload({ minDisk: 8, minRam: 1024 }));
    expect(body.min_disk).toBe(8);
    expect(body.min_ram).toBe(1024);
  });

  it("boundary: min_disk=0 is included (explicit zero, not 'unset')", () => {
    const body = buildCreateImageBody(payload({ minDisk: 0, minRam: 0 }));
    expect(body.min_disk).toBe(0);
    expect(body.min_ram).toBe(0);
  });

  it("omits min_disk / min_ram when NaN (blank-field coercion)", () => {
    const body = buildCreateImageBody(payload({ minDisk: NaN, minRam: NaN }));
    expect("min_disk" in body).toBe(false);
    expect("min_ram" in body).toBe(false);
  });

  it("omits tags when empty, includes when non-empty", () => {
    expect("tags" in buildCreateImageBody(payload({ tags: [] }))).toBe(false);
    expect(buildCreateImageBody(payload({ tags: ["prod", "base"] })).tags).toEqual([
      "prod",
      "base",
    ]);
  });

  it("omits os_distro / os_version when undefined", () => {
    const body = buildCreateImageBody(payload());
    expect("os_distro" in body).toBe(false);
    expect("os_version" in body).toBe(false);
  });

  it("omits os_distro / os_version when blank / whitespace-only", () => {
    const body = buildCreateImageBody(payload({ osDistro: "   ", osVersion: "" }));
    expect("os_distro" in body).toBe(false);
    expect("os_version" in body).toBe(false);
  });

  it("includes os_distro / os_version trimmed when present", () => {
    const body = buildCreateImageBody(payload({ osDistro: "  ubuntu ", osVersion: "22.04" }));
    expect(body.os_distro).toBe("ubuntu");
    expect(body.os_version).toBe("22.04");
  });
});

describe("buildCreateImageBody — Advanced custom os_*/hw_* properties", () => {
  it("folds custom k/v rows into the flat body as top-level members", () => {
    const body = buildCreateImageBody(
      payload({
        props: [
          ["hw_disk_bus", "virtio"],
          ["os_secure_boot", "required"],
        ],
      }),
    );
    expect(body.hw_disk_bus).toBe("virtio");
    expect(body.os_secure_boot).toBe("required");
  });

  it("trims property keys", () => {
    const body = buildCreateImageBody(payload({ props: [["  hw_video_model  ", "virtio"]] }));
    expect(body.hw_video_model).toBe("virtio");
    expect("  hw_video_model  " in body).toBe(false);
  });

  it("drops rows with an empty key", () => {
    const body = buildCreateImageBody(payload({ props: [["", "orphan"], ["   ", "blank"]] }));
    expect(Object.values(body)).not.toContain("orphan");
    expect(Object.values(body)).not.toContain("blank");
  });

  it("keeps a row whose value is empty but key is present", () => {
    const body = buildCreateImageBody(payload({ props: [["hw_rng_model", ""]] }));
    expect(body.hw_rng_model).toBe("");
    expect("hw_rng_model" in body).toBe(true);
  });

  it("never clobbers a reserved field (e.g. a custom 'name' / 'visibility' key)", () => {
    const body = buildCreateImageBody(
      payload({
        name: "real-name",
        visibility: "private",
        props: [
          ["name", "hijack"],
          ["visibility", "public"],
        ],
      }),
    );
    expect(body.name).toBe("real-name");
    expect(body.visibility).toBe("private");
  });
});

describe("buildCreateImageBody — visibility (admin public guard is UI-only)", () => {
  it("passes private/shared/community through verbatim", () => {
    expect(buildCreateImageBody(payload({ visibility: "shared" })).visibility).toBe("shared");
    expect(buildCreateImageBody(payload({ visibility: "community" })).visibility).toBe("community");
  });

  it("does NOT coerce/reject a 'public' payload — the builder trusts the form (admin gate is the visOptions filter in the client component)", () => {
    // buildCreateImageBody has no admin check; the only non-admin
    // 'public' guard is the inline visOptions filter in ImagesCreateClient.tsx.
    expect(buildCreateImageBody(payload({ visibility: "public" })).visibility).toBe("public");
  });
});

/* ------------------------- imageCreateErrorMessage ------------------------ */

describe("imageCreateErrorMessage — backend output + upload hint", () => {
  const upload: ImageCreateSource = { kind: "glance-direct", file: {} as File };
  const legacy: ImageCreateSource = { kind: "legacy-file", file: {} as File };
  const url: ImageCreateSource = { kind: "web-download", uri: "https://img/x.img" };
  const HINT = "A large upload can fail if it exceeds the image service’s upload size or time limit.";

  it("adds the upload hint for a FILE UPLOAD that hits an opaque 500", () => {
    const err = new ApiError("Request failed (500).", 500, "unavailable", "Internal Server Error");
    const msg = imageCreateErrorMessage(err, upload);
    // The service's own words lead — even these useless ones. The hint is
    // appended to them, not instead of them.
    expect(msg).toContain("Internal Server Error");
    expect(msg).toContain(HINT);
  });

  it("adds the hint for a legacy file upload on a dropped connection (status 0)", () => {
    const err = new ApiError("unavailable", 0, "unavailable");
    expect(imageCreateErrorMessage(err, legacy)).toContain(HINT);
  });

  it("does NOT add the upload hint for a From-URL (web-download) 500", () => {
    const err = new ApiError("Request failed (500).", 500, "unavailable", "Internal Server Error");
    const msg = imageCreateErrorMessage(err, url);
    expect(msg).toBe("Internal Server Error");
    expect(msg).not.toContain(HINT);
  });

  it("does NOT add the hint for a 4xx upload error (not server-side) and shows the Glance reason", () => {
    const err = new ApiError("Request failed (409).", 409, "unknown", '{"message": "Image already exists."}');
    const msg = imageCreateErrorMessage(err, upload);
    expect(msg).toBe("Image already exists.");
    expect(msg).not.toContain(HINT);
  });

  it("keeps a structured Glance 5xx message AND appends the upload hint", () => {
    const err = new ApiError("Request failed (500).", 500, "unavailable", '{"message": "Store is full."}');
    const msg = imageCreateErrorMessage(err, upload);
    expect(msg).toContain("Store is full.");
    expect(msg).toContain(HINT);
  });
});

/* --------------------------- imageCreateErrorBody ------------------------- */

describe("imageCreateErrorBody — canonical create-error framing", () => {
  const url: ImageCreateSource = { kind: "web-download", uri: "https://img/x.img" };

  it("wraps the verbatim backend fault in the 'We couldn’t create the image.' framing", () => {
    const err = new ApiError("Request failed (409).", 409, "unknown", '{"message": "Quota exceeded."}');
    expect(imageCreateErrorBody(err, url)).toBe("We couldn’t create the image. Quota exceeded.");
  });

  /* =======================================================================
   * A Glance 400 webob page names the exact field (emoji in the name,
   * min_disk = -1, min_disk = 1.5). That text is the fault; it must not be
   * replaced with a sentence that names no cause, nor carry the status twice:
   *
   *   "We couldn’t create the image. The image service rejected the request
   *    (HTTP 400). (HTTP 400)"
   * ===================================================================== */
  it("passes Glance's own 400 through instead of the invented sentence", () => {
    const glance400 = new ApiError(
      "Request failed (400).",
      400,
      "unknown",
      "<html><head><title>400 Bad Request</title></head><body><h1>400 Bad Request</h1>" +
        "Invalid input for field/attribute min_disk. Value: -1. -1 is less than the minimum of 0" +
        "<br /><br /></body></html>",
    );
    const body = imageCreateErrorBody(glance400, url);

    expect(body).toContain("Invalid input for field/attribute min_disk");
    // No substitution...
    expect(body).not.toContain("The image service rejected the request");
    // ...and the status is not printed twice. The toaster appends its own
    // "(HTTP N)" from the parsed code, which `dropCodeOnOverride` on the create
    // op suppresses, so the only "(HTTP" that could appear is one Glance
    // wrote itself — never two.
    expect(body.match(/\(HTTP /g)).toBeNull();
  });
});

/* ------------------------ the doubled status code ------------------------- */

/**
 * The toaster renders `${op.error} (HTTP ${op.errorCode})`
 * (operation-toaster.tsx), so a create runner that left `errorCode` set alongside
 * its own message override would print the status twice; every create hook drops
 * it. Asserted at the store, which is exactly what the toaster reads.
 */
describe("startImageCreate — the create toast carries no duplicate status code", () => {
  function fakeStore() {
    const failed: Array<{ message: string; patch?: Partial<Operation> }> = [];
    return {
      failed,
      store: {
        start: () => "op-1",
        setProcessing: () => {},
        setProgress: () => {},
        succeed: () => {},
        accept: () => {},
        warn: () => {},
        fail: (_id: string, message: string, patch?: Partial<Operation>) => {
          failed.push({ message, patch });
        },
      },
    };
  }

  it("fails with Glance's own words and no errorCode for the toaster to append", async () => {
    const glance400 = new ApiError(
      "Request failed (400).",
      400,
      "unknown",
      "<html><body><h1>400 Bad Request</h1>Invalid input for field/attribute min_disk. " +
        "Value: -1. -1 is less than the minimum of 0<br /><br /></body></html>",
    );
    vi.mocked(glance.createImage).mockRejectedValueOnce(glance400);

    const { failed, store } = fakeStore();
    startImageCreate(payload(), { onCreated: () => {}, onOpen: () => {} }, store);
    await vi.waitFor(() => expect(failed).toHaveLength(1));

    expect(failed[0].message).toContain("Invalid input for field/attribute min_disk");
    expect(failed[0].message).not.toContain("The image service rejected the request");
    expect(failed[0].patch?.errorCode).toBeUndefined();
  });
});
