/**
 * @vitest-environment node
 */
/**
 * use-image-detail-actions.test.ts — unit tests for the PURE json-patch
 * builders behind the Glance image detail mutations. No network, no React render:
 *
 *  - `buildMetadataPatch`  diff Edit-dialog values vs the current view → ONLY the
 *      changed fields as `replace` ops on name/visibility/min_disk/min_ram/
 *      protected. disk_format / container_format are IMMUTABLE → never emitted.
 *      No change → empty op list (the runner then resolves without a request).
 *  - `buildTagsPatch`      replace the whole /tags array.
 *  - `jsonPointer`         RFC-6901 escaping (~ → ~0, / → ~1) for a property key.
 *
 * Plus the Glance PATCH media-type constant the detail PATCH relies on, and the
 * add/replace/remove property-op shapes built off `jsonPointer`.
 *
 * Expectations are transcribed from the documented contracts, NOT derived from
 * the implementation.
 */

import { describe, it, expect } from "vitest";

import {
  GLANCE_JSON_PATCH_CONTENT_TYPE,
  type GlanceJsonPatchOp,
} from "@/lib/openstack/glance";
import type { ImageDetailView } from "@/app/[type]/[id]/_components/images-detail-view";
import {
  buildMetadataPatch,
  buildTagsPatch,
  jsonPointer,
  type EditImageValues,
} from "./use-image-detail-actions";

/* Current view + edit-values fixtures. */
function view(over: Partial<ImageDetailView> = {}): ImageDetailView {
  return {
    id: "img-1",
    name: "ubuntu-22.04",
    status: "active",
    visibility: "shared",
    diskFormat: "qcow2",
    containerFormat: "bare",
    size: 100,
    minDisk: 8,
    minRam: 1024,
    protected: false,
    owner: { name: "p", id: "p" },
    created: "—",
    updated: "—",
    checksum: "—",
    tags: ["a"],
    properties: [],
    ...over,
  };
}

function values(over: Partial<EditImageValues> = {}): EditImageValues {
  return {
    name: "ubuntu-22.04",
    visibility: "shared",
    minDisk: 8,
    minRam: 1024,
    protected: false,
    ...over,
  };
}

/* ===========================================================================
 * 1. buildMetadataPatch — diff only the changed editable fields.
 * ========================================================================= */

describe("buildMetadataPatch", () => {
  it("emits NO ops when nothing changed (untouched Save → no-op)", () => {
    expect(buildMetadataPatch(view(), values())).toEqual([]);
  });

  it("emits a single replace /name when only the name changed", () => {
    expect(buildMetadataPatch(view(), values({ name: "renamed" }))).toEqual([
      { op: "replace", path: "/name", value: "renamed" },
    ]);
  });

  it("trims the new name before comparing and emitting", () => {
    // trimmed value equals current → no op
    expect(buildMetadataPatch(view({ name: "ubuntu" }), values({ name: "  ubuntu  " }))).toEqual([]);
    // trimmed value differs → emits the trimmed value
    expect(buildMetadataPatch(view({ name: "ubuntu" }), values({ name: "  fedora  " }))).toEqual([
      { op: "replace", path: "/name", value: "fedora" },
    ]);
  });

  it("emits replace /visibility when visibility changed", () => {
    expect(buildMetadataPatch(view(), values({ visibility: "private" }))).toEqual([
      { op: "replace", path: "/visibility", value: "private" },
    ]);
  });

  it("emits replace /min_disk and /min_ram when those changed", () => {
    expect(buildMetadataPatch(view(), values({ minDisk: 16, minRam: 2048 }))).toEqual([
      { op: "replace", path: "/min_disk", value: 16 },
      { op: "replace", path: "/min_ram", value: 2048 },
    ]);
  });

  it("emits replace /protected (boolean) when protected toggled", () => {
    expect(buildMetadataPatch(view({ protected: false }), values({ protected: true }))).toEqual([
      { op: "replace", path: "/protected", value: true },
    ]);
    expect(buildMetadataPatch(view({ protected: true }), values({ protected: false }))).toEqual([
      { op: "replace", path: "/protected", value: false },
    ]);
  });

  it("emits ops for every changed field together, in field order", () => {
    const ops = buildMetadataPatch(
      view(),
      values({ name: "new", visibility: "private", minDisk: 16, minRam: 2048, protected: true }),
    );
    expect(ops).toEqual([
      { op: "replace", path: "/name", value: "new" },
      { op: "replace", path: "/visibility", value: "private" },
      { op: "replace", path: "/min_disk", value: 16 },
      { op: "replace", path: "/min_ram", value: 2048 },
      { op: "replace", path: "/protected", value: true },
    ]);
  });

  it("NEVER emits disk_format or container_format ops (read-only/immutable)", () => {
    // The builder has no disk/container input, but lock the guarantee on output.
    const ops = buildMetadataPatch(
      view(),
      values({ name: "new", visibility: "private", minDisk: 16, minRam: 2048, protected: true }),
    );
    const paths = ops.map((o) => o.path);
    expect(paths).not.toContain("/disk_format");
    expect(paths).not.toContain("/container_format");
  });

  it("min_disk = 0 (a real boundary edit from 8) emits a replace, not a no-op", () => {
    expect(buildMetadataPatch(view({ minDisk: 8 }), values({ minDisk: 0 }))).toEqual([
      { op: "replace", path: "/min_disk", value: 0 },
    ]);
  });
});

/* ===========================================================================
 * 2. buildTagsPatch — replace the whole /tags array.
 * ========================================================================= */

describe("buildTagsPatch", () => {
  it("replaces /tags with the given array", () => {
    expect(buildTagsPatch(["gold", "lts"])).toEqual([
      { op: "replace", path: "/tags", value: ["gold", "lts"] },
    ]);
  });

  it("replaces /tags with an empty array (clear all tags)", () => {
    expect(buildTagsPatch([])).toEqual([{ op: "replace", path: "/tags", value: [] }]);
  });
});

/* ===========================================================================
 * 3. jsonPointer — RFC-6901 escaping for a property key used as a /key path.
 * ========================================================================= */

describe("jsonPointer", () => {
  it("prefixes a plain key with a slash", () => {
    expect(jsonPointer("os_distro")).toBe("/os_distro");
  });

  it("escapes '/' as ~1", () => {
    expect(jsonPointer("a/b")).toBe("/a~1b");
  });

  it("escapes '~' as ~0", () => {
    expect(jsonPointer("a~b")).toBe("/a~0b");
  });

  it("escapes '~' BEFORE '/' so a literal ~1 is not mis-unescaped (RFC-6901 order)", () => {
    // "~1" as a literal key must become "~01", not collide with the / escape.
    expect(jsonPointer("~1")).toBe("/~01");
  });

  it("escapes a key containing both characters", () => {
    expect(jsonPointer("a~/b")).toBe("/a~0~1b");
  });

  it("escapes multiple occurrences", () => {
    expect(jsonPointer("/a/b/")).toBe("/~1a~1b~1");
    expect(jsonPointer("~~")).toBe("/~0~0");
  });
});

/* ===========================================================================
 * 4. property add/replace/remove op shapes + PATCH media type contract.
 *
 * The detail runner sends each property mutation as a single json-patch op on
 * the escaped path. Lock the op shapes built off jsonPointer.
 * ========================================================================= */

describe("property json-patch op shapes", () => {
  it("add op targets the escaped /key with the new value", () => {
    const op: GlanceJsonPatchOp = { op: "add", path: jsonPointer("os_distro"), value: "ubuntu" };
    expect(op).toEqual({ op: "add", path: "/os_distro", value: "ubuntu" });
  });

  it("replace op targets the escaped /key with the updated value", () => {
    const op: GlanceJsonPatchOp = { op: "replace", path: jsonPointer("os_distro"), value: "fedora" };
    expect(op).toEqual({ op: "replace", path: "/os_distro", value: "fedora" });
  });

  it("remove op targets the escaped /key with no value", () => {
    const op: GlanceJsonPatchOp = { op: "remove", path: jsonPointer("os_distro") };
    expect(op).toEqual({ op: "remove", path: "/os_distro" });
  });

  it("uses the escaped path for a key needing RFC-6901 escaping", () => {
    expect(jsonPointer("owner_specified.openstack.md5")).toBe("/owner_specified.openstack.md5");
    expect(jsonPointer("ns/sub~key")).toBe("/ns~1sub~0key");
  });

  it("uses Glance's exact PATCH media type (generic application/json is 415)", () => {
    expect(GLANCE_JSON_PATCH_CONTENT_TYPE).toBe(
      "application/openstack-images-v2.1-json-patch",
    );
  });
});
