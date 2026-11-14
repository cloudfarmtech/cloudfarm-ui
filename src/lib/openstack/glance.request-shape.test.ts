/**
 * @vitest-environment node
 */
/**
 * glance.request-shape.test.ts — characterization of the wire request each
 * Glance client function issues: the full path with its query string, the HTTP
 * method, the exact `init` keys, the headers and the parsed JSON body.
 * Functions already pinned by `glance.test.ts` are not repeated.
 *
 * Glance v2 carries no microversion header. Reads pass no `init` at all, and
 * the only Content-Type the metadata calls set is the JSON-Patch media type on
 * PATCH. `serviceBase` is mocked, so these assertions pin everything the module
 * appends to the base.
 */

import { vi, test, expect, describe, beforeEach } from "vitest";

const catalog = vi.hoisted(() => ({ base: "/api/openstack/RegionOne/glance/v2" }));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => undefined) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: () => catalog.base,
}));

import { apiFetch } from "@/lib/api";
import {
  createImage,
  deactivateImage,
  getImportInfo,
  GLANCE_JSON_PATCH_CONTENT_TYPE,
  imageDataUrl,
  importImage,
  listAllImages,
  listImageTasks,
  patchImage,
  reactivateImage,
  setImageProtected,
  type GlanceImage,
} from "./glance";

const mockApiFetch = vi.mocked(apiFetch);
const DEFAULT_BASE = "/api/openstack/RegionOne/glance/v2";
const BASE = DEFAULT_BASE;

beforeEach(() => {
  catalog.base = DEFAULT_BASE;
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue(undefined);
});

/** The `n`th apiFetch call as `{ url, init }`. */
function call(n = 0): { url: string; init: RequestInit | undefined } {
  const [url, init] = mockApiFetch.mock.calls[n];
  return { url: url as string, init: init as RequestInit | undefined };
}

/** Asserts a single GET issued with no `init` argument at all. */
function expectBareGet(url: string): void {
  expect(mockApiFetch).toHaveBeenCalledTimes(1);
  expect(mockApiFetch.mock.calls[0]).toEqual([url]);
}

/** `n` images with ids `<prefix>-0` … `<prefix>-(n-1)`. */
function images(n: number, prefix = "img"): GlanceImage[] {
  return Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${i}` }) as GlanceImage);
}

/** A Glance list page; `next` present means Glance says more exist. */
function page(batch: GlanceImage[], next?: string) {
  return next ? { images: batch, next } : { images: batch };
}

/* ===========================================================================
 * listAllImages — marker paging
 * ========================================================================= */

describe("listAllImages", () => {
  test("GETs /images?limit=100 once when the first page carries no `next`", async () => {
    mockApiFetch.mockResolvedValueOnce(page(images(3)));
    const all = await listAllImages();
    expectBareGet(`${BASE}/images?limit=100`);
    expect(all.map((i) => i.id)).toEqual(["img-0", "img-1", "img-2"]);
  });

  test("never adds status=active to the query", async () => {
    mockApiFetch.mockResolvedValueOnce(page([]));
    await listAllImages();
    expect(call().url).not.toContain("status=");
  });

  test("follows `next` with ?limit=100&marker=<last id of the previous page>", async () => {
    mockApiFetch
      .mockResolvedValueOnce(page(images(100, "a"), "/v2/images?marker=a-99"))
      .mockResolvedValueOnce(page(images(100, "b"), "/v2/images?marker=b-99"))
      .mockResolvedValueOnce(page(images(1, "c")));
    const all = await listAllImages();
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
    expect(mockApiFetch.mock.calls[0]).toEqual([`${BASE}/images?limit=100`]);
    expect(mockApiFetch.mock.calls[1]).toEqual([`${BASE}/images?limit=100&marker=a-99`]);
    expect(mockApiFetch.mock.calls[2]).toEqual([`${BASE}/images?limit=100&marker=b-99`]);
    expect(all).toHaveLength(201);
  });

  test("does not use Glance's own `next` href as the request path", async () => {
    mockApiFetch
      .mockResolvedValueOnce(page(images(100), "/v2/images?marker=elsewhere&limit=7"))
      .mockResolvedValueOnce(page([]));
    await listAllImages();
    expect(call(1).url).toBe(`${BASE}/images?limit=100&marker=img-99`);
  });

  test("stops after a full page that carries no `next`", async () => {
    mockApiFetch.mockResolvedValueOnce(page(images(100)));
    await listAllImages();
    expectBareGet(`${BASE}/images?limit=100`);
  });

  test("keeps paging after a SHORT page that still carries `next` (api_limit_max below 100)", async () => {
    mockApiFetch
      .mockResolvedValueOnce(page(images(20, "a"), "/v2/images?marker=a-19"))
      .mockResolvedValueOnce(page(images(20, "b"), "/v2/images?marker=b-19"))
      .mockResolvedValueOnce(page(images(5, "c")));
    const all = await listAllImages();
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
    expect(call(1).url).toBe(`${BASE}/images?limit=100&marker=a-19`);
    expect(call(2).url).toBe(`${BASE}/images?limit=100&marker=b-19`);
    expect(all).toHaveLength(45);
  });

  test("ends on an empty page even when `next` is present", async () => {
    mockApiFetch
      .mockResolvedValueOnce(page(images(100), "/v2/images?marker=img-99"))
      .mockResolvedValueOnce(page([], "/v2/images?marker=img-99"));
    await expect(listAllImages()).resolves.toHaveLength(100);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });

  test("ends after one call when the response carries no `images` key", async () => {
    mockApiFetch.mockResolvedValueOnce({ next: "/v2/images?marker=x" });
    const all = await listAllImages();
    expectBareGet(`${BASE}/images?limit=100`);
    expect(all).toEqual([]);
  });

  test("throws when the last image of a page with `next` has no id", async () => {
    const batch = images(100);
    batch[99] = {} as GlanceImage;
    mockApiFetch.mockResolvedValueOnce(page(batch, "/v2/images?marker=?"));
    await expect(listAllImages()).rejects.toThrow(/^Couldn’t list every image: /);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });

  test("throws when the next marker equals the previous one, instead of a duplicated list", async () => {
    mockApiFetch.mockResolvedValue(page(images(100), "/v2/images?marker=img-99"));
    await expect(listAllImages()).rejects.toThrow(
      "Couldn’t list every image: the next page repeated the previous one.",
    );
    // Page 2 ends on the same id as page 1; no third request is made.
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });

  test("throws instead of returning a short list when page 1000 still carries `next`", async () => {
    let n = 0;
    mockApiFetch.mockImplementation(async () => page(images(1, `p${n++}`), "/v2/images?marker=x"));
    await expect(listAllImages()).rejects.toThrow(
      "Couldn’t list every image: stopped after 1000 pages.",
    );
    expect(mockApiFetch).toHaveBeenCalledTimes(1000);
  });

  test("does not throw when the 1000th page is the last one", async () => {
    let n = 0;
    mockApiFetch.mockImplementation(async () =>
      n < 999 ? page(images(1, `p${n++}`), "/v2/images?marker=x") : page(images(1, "last")),
    );
    await expect(listAllImages()).resolves.toHaveLength(1000);
    expect(mockApiFetch).toHaveBeenCalledTimes(1000);
  });

  test("puts caller filters first, then the loop's limit and marker", async () => {
    mockApiFetch
      .mockResolvedValueOnce(page(images(100), "/v2/images?marker=img-99"))
      .mockResolvedValueOnce(page([]));
    await listAllImages({ owner: "proj-1", visibility: "private" });
    expect(call(0).url).toBe(`${BASE}/images?owner=proj-1&visibility=private&limit=100`);
    expect(call(1).url).toBe(
      `${BASE}/images?owner=proj-1&visibility=private&limit=100&marker=img-99`,
    );
  });

  test("drops a caller `limit` and `marker`, so neither reaches any request", async () => {
    mockApiFetch
      .mockResolvedValueOnce(page(images(100), "/v2/images?marker=img-99"))
      .mockResolvedValueOnce(page([]));
    await listAllImages({ status: "active", limit: "5", marker: "stale" });
    expect(call(0).url).toBe(`${BASE}/images?status=active&limit=100`);
    expect(call(1).url).toBe(`${BASE}/images?status=active&limit=100&marker=img-99`);
  });
});

/* ===========================================================================
 * patchImage / setImageProtected — JSON-Patch
 * ========================================================================= */

describe("patchImage", () => {
  test("PATCHes /images/<encoded id> with the ops array and the JSON-Patch media type", async () => {
    await patchImage("img 1/a", [
      { op: "replace", path: "/name", value: "renamed" },
      { op: "add", path: "/os_distro", value: "ubuntu" },
      { op: "remove", path: "/hw_disk_bus" },
    ]);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    const { url, init } = call();
    expect(url).toBe(`${BASE}/images/img%201%2Fa`);
    expect(Object.keys(init!).sort()).toEqual(["body", "headers", "method"]);
    expect(init!.method).toBe("PATCH");
    expect(init!.headers).toEqual({
      "Content-Type": "application/openstack-images-v2.1-json-patch",
    });
    expect(JSON.parse(init!.body as string)).toEqual([
      { op: "replace", path: "/name", value: "renamed" },
      { op: "add", path: "/os_distro", value: "ubuntu" },
      { op: "remove", path: "/hw_disk_bus" },
    ]);
  });

  test("the exported media-type constant is the Glance v2.1 JSON-Patch type", () => {
    expect(GLANCE_JSON_PATCH_CONTENT_TYPE).toBe("application/openstack-images-v2.1-json-patch");
  });

  test("a remove op carries no value key", async () => {
    await patchImage("img-1", [{ op: "remove", path: "/x" }]);
    const ops = JSON.parse(call().init!.body as string);
    expect(ops).toEqual([{ op: "remove", path: "/x" }]);
    expect("value" in ops[0]).toBe(false);
  });

  test("an empty ops array is still sent as []", async () => {
    await patchImage("img-1", []);
    expect(call().init!.body).toBe("[]");
  });
});

describe("setImageProtected", () => {
  test("PATCHes one replace /protected=true op", async () => {
    await setImageProtected("img 1/a", true);
    const { url, init } = call();
    expect(url).toBe(`${BASE}/images/img%201%2Fa`);
    expect(init!.method).toBe("PATCH");
    expect(init!.headers).toEqual({ "Content-Type": GLANCE_JSON_PATCH_CONTENT_TYPE });
    expect(JSON.parse(init!.body as string)).toEqual([
      { op: "replace", path: "/protected", value: true },
    ]);
  });

  test("PATCHes one replace /protected=false op to unprotect", async () => {
    await setImageProtected("img-1", false);
    expect(JSON.parse(call().init!.body as string)).toEqual([
      { op: "replace", path: "/protected", value: false },
    ]);
  });
});

/* ===========================================================================
 * Image actions
 * ========================================================================= */

describe("deactivateImage", () => {
  test("POSTs /images/<encoded id>/actions/deactivate with no body and no headers", async () => {
    await deactivateImage("img 1/a");
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch.mock.calls[0]).toEqual([
      `${BASE}/images/img%201%2Fa/actions/deactivate`,
      { method: "POST" },
    ]);
  });
});

describe("reactivateImage", () => {
  test("POSTs /images/<encoded id>/actions/reactivate with no body and no headers", async () => {
    await reactivateImage("img 1/a");
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch.mock.calls[0]).toEqual([
      `${BASE}/images/img%201%2Fa/actions/reactivate`,
      { method: "POST" },
    ]);
  });
});

/* ===========================================================================
 * Create / interop-import
 * ========================================================================= */

describe("getImportInfo", () => {
  test("GETs /info/import with no init", async () => {
    await getImportInfo();
    expectBareGet(`${BASE}/info/import`);
  });
});

describe("createImage", () => {
  test("POSTs the flat body to /images with no headers", async () => {
    await createImage({
      name: "ubuntu",
      disk_format: "qcow2",
      container_format: "bare",
      visibility: "private",
      min_disk: 10,
      min_ram: 512,
      protected: false,
      tags: ["a", "b"],
      os_distro: "ubuntu",
      hw_disk_bus: "scsi",
    });
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    const { url, init } = call();
    expect(url).toBe(`${BASE}/images`);
    expect(Object.keys(init!).sort()).toEqual(["body", "method"]);
    expect(init!.method).toBe("POST");
    expect(JSON.parse(init!.body as string)).toEqual({
      name: "ubuntu",
      disk_format: "qcow2",
      container_format: "bare",
      visibility: "private",
      min_disk: 10,
      min_ram: 512,
      protected: false,
      tags: ["a", "b"],
      os_distro: "ubuntu",
      hw_disk_bus: "scsi",
    });
  });

  test("sends only the required keys when no optional field is given", async () => {
    await createImage({ name: "n", disk_format: "raw", container_format: "bare" });
    expect(JSON.parse(call().init!.body as string)).toEqual({
      name: "n",
      disk_format: "raw",
      container_format: "bare",
    });
  });
});

describe("importImage", () => {
  test("POSTs web-download with its uri wrapped in `method` to /images/<encoded id>/import", async () => {
    await importImage("img 1/a", { name: "web-download", uri: "https://example.org/x.qcow2" });
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    const { url, init } = call();
    expect(url).toBe(`${BASE}/images/img%201%2Fa/import`);
    expect(Object.keys(init!).sort()).toEqual(["body", "method"]);
    expect(init!.method).toBe("POST");
    expect(JSON.parse(init!.body as string)).toEqual({
      method: { name: "web-download", uri: "https://example.org/x.qcow2" },
    });
  });

  test("POSTs glance-direct with no uri key", async () => {
    await importImage("img-1", { name: "glance-direct" });
    const body = JSON.parse(call().init!.body as string);
    expect(body).toEqual({ method: { name: "glance-direct" } });
    expect("uri" in body.method).toBe(false);
  });

  test("sends no Glance import headers (no X-Image-Meta-Store or similar)", async () => {
    await importImage("img-1", { name: "glance-direct" });
    expect(call().init!.headers).toBeUndefined();
  });
});

describe("listImageTasks", () => {
  test("GETs /images/<encoded id>/tasks with no init", async () => {
    await listImageTasks("img 1/a");
    expectBareGet(`${BASE}/images/img%201%2Fa/tasks`);
  });
});

/* ===========================================================================
 * imageDataUrl — the path the data writes use
 * ========================================================================= */

describe("imageDataUrl", () => {
  test("re-hangs a catalog base under /api/openstack/ onto /api/image-data/", () => {
    expect(imageDataUrl("img 1/a", "stage")).toBe(
      "/api/image-data/RegionOne/glance/v2/images/img%201%2Fa/stage",
    );
    expect(imageDataUrl("img-1", "file")).toBe(
      "/api/image-data/RegionOne/glance/v2/images/img-1/file",
    );
  });

  test("leaves an absolute catalog endpoint unchanged", () => {
    catalog.base = "https://glance.example.org:9292/v2";
    expect(imageDataUrl("img-1", "file")).toBe("https://glance.example.org:9292/v2/images/img-1/file");
  });

  test("leaves a base that is exactly /api/openstack (no trailing segment) unchanged", () => {
    catalog.base = "/api/openstack";
    expect(imageDataUrl("img-1", "stage")).toBe("/api/openstack/images/img-1/stage");
  });

  test("leaves a base that merely starts with the mount's letters unchanged", () => {
    catalog.base = "/api/openstackish/glance/v2";
    expect(imageDataUrl("img-1", "stage")).toBe("/api/openstackish/glance/v2/images/img-1/stage");
  });
});
