/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import {
  instanceCountError,
  validateCreate,
  validateCreateFields,
  MAX_INSTANCE_COUNT,
  type ValidateContext,
} from "./validate";
import type { ServerCreateForm } from "./server-payload";

/**
 * Client-side create validation unit tests.
 *
 * Checks covered:
 *  - required name (non-empty, ≤255) / flavor / boot-source ref
 *  - networks satisfied (≥1 entry, "auto", or "none")
 *  - image-not-active guard
 *  - flavor-vs-image floor (delegated to validateFlavorFloor)
 *  - volume_size floor (image→new-volume ≥ min_disk; snapshot ≥ snapshot.size)
 *  - batch + fixed_ip conflict (count > 1 with any fixedIp → error)
 *  - batch + port conflict (count > 1 with any port → error)
 */

// ─── fixtures ────────────────────────────────────────────────────────────────

/** Minimal valid image-boot form (ephemeral — no bootVolumeSize). */
const base: ServerCreateForm = {
  name: "web-01",
  flavorRef: "flavor-uuid-1",
  bootSource: "image",
  imageRef: "image-uuid-9",
  networks: [{ uuid: "net-abc" }],
};

/** Context that imposes no floor constraints and reports image as active. */
const ctx: ValidateContext = {
  image: { min_disk: 0, min_ram: 0, status: "active" },
  flavor: { disk: 40, ram: 2048 },
};

// ─── required name ───────────────────────────────────────────────────────────

describe("validateCreate — required name", () => {
  it("accepts a valid form and returns no errors", () => {
    expect(validateCreate(base, ctx)).toEqual([]);
  });

  it("rejects an empty name", () => {
    const errors = validateCreate({ ...base, name: "" }, ctx);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => /name/i.test(e))).toBe(true);
  });

  it("rejects a whitespace-only name", () => {
    const errors = validateCreate({ ...base, name: "   " }, ctx);
    expect(errors.some((e) => /name/i.test(e))).toBe(true);
  });

  it("rejects a name longer than 255 characters", () => {
    const errors = validateCreate({ ...base, name: "a".repeat(256) }, ctx);
    expect(errors.some((e) => e.includes("255"))).toBe(true);
  });

  it("accepts a name of exactly 255 characters", () => {
    expect(validateCreate({ ...base, name: "a".repeat(255) }, ctx)).toEqual([]);
  });
});

// ─── required flavor ─────────────────────────────────────────────────────────

describe("validateCreate — required flavor", () => {
  it("rejects an empty flavorRef", () => {
    const errors = validateCreate({ ...base, flavorRef: "" }, ctx);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => /flavor/i.test(e))).toBe(true);
  });

  it("rejects a whitespace flavorRef", () => {
    const errors = validateCreate({ ...base, flavorRef: "  " }, ctx);
    expect(errors.some((e) => /flavor/i.test(e))).toBe(true);
  });
});

// ─── required boot source refs ───────────────────────────────────────────────

describe("validateCreate — required boot source ref", () => {
  it("rejects image boot without imageRef", () => {
    const errors = validateCreate({ ...base, bootSource: "image", imageRef: "" }, ctx);
    expect(errors.some((e) => /image/i.test(e))).toBe(true);
  });

  it("rejects image boot with whitespace imageRef", () => {
    const errors = validateCreate({ ...base, bootSource: "image", imageRef: "  " }, ctx);
    expect(errors.some((e) => /image/i.test(e))).toBe(true);
  });

  it("rejects volume boot without bootVolumeId", () => {
    const form: ServerCreateForm = { ...base, bootSource: "volume", bootVolumeId: undefined };
    const errors = validateCreate(form, ctx);
    expect(errors.some((e) => /volume/i.test(e))).toBe(true);
  });

  it("accepts volume boot with a valid bootVolumeId", () => {
    const form: ServerCreateForm = { ...base, bootSource: "volume", bootVolumeId: "vol-1" };
    // Only boot-source checks; no image floor because ctx.image has 0 floors
    const errors = validateCreate(form, ctx);
    expect(errors.some((e) => /boot volume is required/i.test(e))).toBe(false);
  });

  it("rejects snapshot boot without snapshotId", () => {
    const form: ServerCreateForm = { ...base, bootSource: "snapshot", snapshotId: undefined };
    const errors = validateCreate(form, ctx);
    expect(errors.some((e) => /snapshot/i.test(e))).toBe(true);
  });

  it("accepts snapshot boot with a valid snapshotId", () => {
    const form: ServerCreateForm = { ...base, bootSource: "snapshot", snapshotId: "snap-1" };
    const errors = validateCreate(form, ctx);
    expect(errors.some((e) => /snapshot is required/i.test(e))).toBe(false);
  });
});

// ─── networks ─────────────────────────────────────────────────────────────────

describe("validateCreate — networks", () => {
  it("accepts 'auto'", () => {
    expect(validateCreate({ ...base, networks: "auto" }, ctx)).toEqual([]);
  });

  it("accepts 'none'", () => {
    expect(validateCreate({ ...base, networks: "none" }, ctx)).toEqual([]);
  });

  it("accepts an array with a uuid network", () => {
    expect(validateCreate({ ...base, networks: [{ uuid: "net-1" }] }, ctx)).toEqual([]);
  });

  it("accepts an array with a port", () => {
    expect(validateCreate({ ...base, networks: [{ port: "port-1" }] }, ctx)).toEqual([]);
  });

  it("accepts multiple networks", () => {
    expect(
      validateCreate({ ...base, networks: [{ uuid: "net-1" }, { uuid: "net-2" }] }, ctx),
    ).toEqual([]);
  });

  it("rejects an empty array", () => {
    const errors = validateCreate({ ...base, networks: [] }, ctx);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => /network|port/i.test(e))).toBe(true);
  });
});

// ─── image not active ─────────────────────────────────────────────────────────

describe("validateCreate — image not active", () => {
  it("rejects when image status is 'queued'", () => {
    const errors = validateCreate(base, {
      ...ctx,
      image: { ...ctx.image, status: "queued" },
    });
    expect(errors.some((e) => /active|status/i.test(e))).toBe(true);
  });

  it("rejects when image status is 'saving'", () => {
    const errors = validateCreate(base, {
      ...ctx,
      image: { ...ctx.image, status: "saving" },
    });
    expect(errors.some((e) => /active|status/i.test(e))).toBe(true);
  });

  it("rejects when image status is 'error'", () => {
    const errors = validateCreate(base, {
      ...ctx,
      image: { ...ctx.image, status: "error" },
    });
    expect(errors.some((e) => /active|status/i.test(e))).toBe(true);
  });

  it("accepts when image status is 'active'", () => {
    expect(
      validateCreate(base, { ...ctx, image: { min_disk: 0, min_ram: 0, status: "active" } }),
    ).toEqual([]);
  });

  it("does not error when ctx.image has no status field", () => {
    const noStatus: ValidateContext = { ...ctx, image: { min_disk: 0, min_ram: 0 } };
    expect(validateCreate(base, noStatus)).toEqual([]);
  });

  it("does not error when ctx.image is null", () => {
    expect(validateCreate(base, { ...ctx, image: null })).toEqual([]);
  });

  it("does not fire for volume boot even when ctx.image.status is 'error'", () => {
    // Stale ctx.image from a previous image selection must not block a volume boot.
    const form: ServerCreateForm = { ...base, bootSource: "volume", bootVolumeId: "vol-1" };
    const errors = validateCreate(form, { ...ctx, image: { ...ctx.image, status: "error" } });
    expect(errors.some((e) => /active|status/i.test(e))).toBe(false);
  });
});

// ─── flavor floor (delegates to validateFlavorFloor) ─────────────────────────

describe("validateCreate — flavor floor", () => {
  /**
   * Fixture:
   *   base (image boot, no bootVolumeSize) → bootModeFor("image") → "image-new-volume"
   *   validateFlavorFloor checks: volume_size(=0) >= min_disk(=80) → violation disk-volume
   *   error message must contain "disk"
   */
  it("image→new-volume: bootVolumeSize below image min_disk is rejected (disk-volume check)", () => {
    expect(
      validateCreate(base, { image: { min_disk: 80, min_ram: 0 }, flavor: { disk: 40, ram: 2048 } }),
    ).toEqual(expect.arrayContaining([expect.stringContaining("disk")]));
  });

  it("flavor below image min_ram is rejected", () => {
    const errors = validateCreate(base, {
      image: { min_disk: 0, min_ram: 4096 },
      flavor: { disk: 40, ram: 2048 },
    });
    expect(errors.some((e) => /ram|memory/i.test(e))).toBe(true);
  });

  it("flavor meeting all floors passes", () => {
    const goodCtx: ValidateContext = {
      image: { min_disk: 20, min_ram: 2048, status: "active" },
      flavor: { disk: 40, ram: 4096 },
    };
    // bootVolumeSize undefined → volume_size=0 for image-new-volume → triggers disk-volume
    // So we need to provide a bootVolumeSize to pass the disk floor
    const form: ServerCreateForm = { ...base, bootVolumeSize: 40 };
    expect(validateCreate(form, goodCtx)).toEqual([]);
  });

  it("no floor errors when ctx has no flavor", () => {
    const noFlavor: ValidateContext = { ...ctx, flavor: undefined };
    expect(validateCreate(base, noFlavor)).toEqual([]);
  });

  it("no floor errors when ctx has no image", () => {
    const noImage: ValidateContext = { ...ctx, image: undefined };
    expect(validateCreate(base, noImage)).toEqual([]);
  });

  it("existing-volume boot: no disk floor even when flavor.disk < image.min_disk", () => {
    // bootModeFor("volume") → "existing-volume"; validateFlavorFloor imposes no
    // disk gate in this mode (the volume is already sized). Neither disk-flavor
    // nor disk-volume violations should appear regardless of image.min_disk.
    const form: ServerCreateForm = { ...base, bootSource: "volume", bootVolumeId: "vol-1" };
    const restrictiveCtx: ValidateContext = {
      image: { min_disk: 100, min_ram: 0, status: "active" },
      flavor: { disk: 10, ram: 2048 },
    };
    const errors = validateCreate(form, restrictiveCtx);
    expect(errors.some((e) => /disk/i.test(e) && /volume|flavor/i.test(e))).toBe(false);
  });
});

// ─── volume size floor ────────────────────────────────────────────────────────

describe("validateCreate — volume size floor", () => {
  it("image→new-volume: bootVolumeSize below min_disk is rejected", () => {
    const form: ServerCreateForm = {
      ...base,
      bootSource: "image",
      imageRef: "img-1",
      bootVolumeSize: 10,
    };
    const errors = validateCreate(form, {
      image: { min_disk: 20, min_ram: 0, status: "active" },
      flavor: { disk: 40, ram: 2048 },
    });
    expect(errors.some((e) => /disk/i.test(e))).toBe(true);
  });

  it("image→new-volume: bootVolumeSize exactly at min_disk passes", () => {
    const form: ServerCreateForm = {
      ...base,
      bootSource: "image",
      imageRef: "img-1",
      bootVolumeSize: 20,
    };
    const errors = validateCreate(form, {
      image: { min_disk: 20, min_ram: 0, status: "active" },
      flavor: { disk: 40, ram: 2048 },
    });
    expect(errors.some((e) => /disk/i.test(e))).toBe(false);
  });

  it("snapshot: bootVolumeSize below snapshot.size is rejected", () => {
    const form: ServerCreateForm = {
      ...base,
      bootSource: "snapshot",
      snapshotId: "snap-1",
      bootVolumeSize: 15,
    };
    const errors = validateCreate(form, { ...ctx, snapshot: { size: 20 } });
    expect(errors.some((e) => /snapshot|size|disk/i.test(e))).toBe(true);
  });

  it("snapshot: bootVolumeSize exactly at snapshot.size passes", () => {
    const form: ServerCreateForm = {
      ...base,
      bootSource: "snapshot",
      snapshotId: "snap-1",
      bootVolumeSize: 20,
    };
    const errors = validateCreate(form, { ...ctx, snapshot: { size: 20 } });
    expect(errors.some((e) => /snapshot.*size|disk.*volume/i.test(e))).toBe(false);
  });

  it("snapshot: no size floor when snapshot ctx is absent", () => {
    const form: ServerCreateForm = {
      ...base,
      bootSource: "snapshot",
      snapshotId: "snap-1",
      bootVolumeSize: 5,
    };
    // No snapshot in ctx → no snapshot-size floor error
    const errors = validateCreate(form, ctx);
    expect(errors.some((e) => /snapshot size/i.test(e))).toBe(false);
  });

  it("existing-volume: no disk floor error regardless of image min_disk", () => {
    const form: ServerCreateForm = {
      ...base,
      bootSource: "volume",
      bootVolumeId: "vol-1",
    };
    const errors = validateCreate(form, {
      image: { min_disk: 100, min_ram: 0, status: "active" },
      flavor: { disk: 40, ram: 2048 },
    });
    expect(errors.some((e) => /disk-volume|volume size/i.test(e))).toBe(false);
  });
});

// ─── batch conflicts ──────────────────────────────────────────────────────────

describe("validateCreate — batch conflicts", () => {
  /** The exact error message must match. */
  it("batch with fixed_ip is rejected", () => {
    expect(
      validateCreate(
        { ...base, count: 2, networks: [{ uuid: "n", fixedIp: "10.0.0.5" }] },
        ctx,
      ),
    ).toContain("You can’t assign a fixed IP when creating more than one instance");
  });

  it("single instance with fixed_ip is allowed", () => {
    expect(
      validateCreate(
        { ...base, count: 1, networks: [{ uuid: "n", fixedIp: "10.0.0.5" }] },
        ctx,
      ),
    ).not.toContain("You can’t assign a fixed IP when creating more than one instance");
  });

  it("count defaulting to 1 (undefined) with fixed_ip is allowed", () => {
    expect(
      validateCreate({ ...base, networks: [{ uuid: "n", fixedIp: "10.0.0.5" }] }, ctx),
    ).not.toContain("You can’t assign a fixed IP when creating more than one instance");
  });

  it("batch with a pre-created port is rejected", () => {
    const errors = validateCreate(
      { ...base, count: 2, networks: [{ port: "port-xyz" }] },
      ctx,
    );
    expect(errors.some((e) => /port/i.test(e))).toBe(true);
  });

  it("single instance with a port is allowed (no batch-port error)", () => {
    const errors = validateCreate({ ...base, count: 1, networks: [{ port: "port-xyz" }] }, ctx);
    // Only batch-related port errors are disallowed; no such error for count=1
    expect(
      errors.some((e) => /port/i.test(e) && (/more than one|batch|multiple/i).test(e)),
    ).toBe(false);
  });

  it("batch without fixed_ip or port (plain uuid networks) is allowed", () => {
    expect(validateCreate({ ...base, count: 3, networks: [{ uuid: "net-1" }] }, ctx)).toEqual(
      [],
    );
  });

  it("batch with 'auto' network assignment is allowed", () => {
    expect(validateCreate({ ...base, count: 5, networks: "auto" }, ctx)).toEqual([]);
  });

  it("batch with 'none' network assignment is allowed", () => {
    expect(validateCreate({ ...base, count: 5, networks: "none" }, ctx)).toEqual([]);
  });
});

// ─── empty ctx (no context required for basic validation) ────────────────────

describe("validateCreate — empty or minimal ctx", () => {
  it("returns no errors for a fully valid form with empty ctx {}", () => {
    expect(validateCreate(base, {})).toEqual([]);
  });

  it("returns no errors with undefined ctx (default)", () => {
    expect(validateCreate(base)).toEqual([]);
  });
});

// ─── multiple errors at once ──────────────────────────────────────────────────

describe("validateCreate — accumulates multiple errors", () => {
  it("reports both name and flavor errors simultaneously", () => {
    const errors = validateCreate({ ...base, name: "", flavorRef: "" }, ctx);
    expect(errors.some((e) => /name/i.test(e))).toBe(true);
    expect(errors.some((e) => /flavor/i.test(e))).toBe(true);
  });

  it("reports both required-field error and batch conflict simultaneously", () => {
    const errors = validateCreate(
      { ...base, name: "", count: 2, networks: [{ uuid: "n", fixedIp: "10.0.0.5" }] },
      ctx,
    );
    expect(errors.some((e) => /name/i.test(e))).toBe(true);
    expect(errors).toContain("You can’t assign a fixed IP when creating more than one instance");
  });
});

// ─── Count ────────────────────────────────────────────────────────────────────
//
// None of these values may be rewritten to the number 1: the request would say
// `min_count: 1, max_count: 1` while the field still displayed what the user
// typed, so the backend never had a chance to refuse it. The rule runs on the
// RAW STRING for exactly that reason: `1.5` and `abc` cannot survive a trip
// through `number`.

describe("instanceCountError", () => {
  it.each(["1", "2", "10", "100", " 3 ", "1.0"])("accepts %s", (v) => {
    expect(instanceCountError(v)).toBeUndefined();
  });

  it("requires a value", () => {
    expect(instanceCountError("")).toBe("Count is required");
    expect(instanceCountError("   ")).toBe("Count is required");
  });

  it.each(["0", "-1", "101", "999999999"])("refuses out-of-range %s", (v) => {
    expect(instanceCountError(v)).toBe(`Count must be between 1 and ${MAX_INSTANCE_COUNT}`);
  });

  it.each(["1.5", "abc", "0x10", "1e3", "٣"])("refuses non-whole %s", (v) => {
    expect(instanceCountError(v)).toBe("Count must be a whole number");
  });

  it("names the ceiling it actually enforces", () => {
    expect(MAX_INSTANCE_COUNT).toBe(100);
    expect(instanceCountError(String(MAX_INSTANCE_COUNT))).toBeUndefined();
    expect(instanceCountError(String(MAX_INSTANCE_COUNT + 1))).toBeDefined();
  });
});

describe("validateCreate — count guard on the value that would be sent", () => {
  it("accepts a whole count inside the range", () => {
    expect(validateCreate({ ...base, count: 4, networks: "auto" }, ctx)).toEqual([]);
  });

  it.each([0, -1, MAX_INSTANCE_COUNT + 1, 999999999])("refuses %s", (n) => {
    expect(validateCreate({ ...base, count: n }, ctx)).toContain(
      `Count must be between 1 and ${MAX_INSTANCE_COUNT}`,
    );
  });

  it("refuses a fractional count that reached the form shape anyway", () => {
    expect(validateCreate({ ...base, count: 1.5 }, ctx)).toContain("Count must be a whole number");
  });

  it("leaves an omitted count alone — the payload defaults it to 1", () => {
    expect(validateCreate({ ...base, count: undefined }, ctx)).toEqual([]);
  });
});

// ─── field attribution ────────────────────────────────────────────────────────
//
// Every message names the field it belongs to and the kind of problem it is, so
// the screen can put it on that control through `FormField`'s `error` prop
// instead of sniffing the message text for substrings.

describe("validateCreateFields", () => {
  it("is the same messages, in the same order, as validateCreate", () => {
    const form = { ...base, name: "", flavorRef: "", networks: [] as never[] };
    expect(validateCreateFields(form, ctx).map((e) => e.msg)).toEqual(validateCreate(form, ctx));
  });

  it.each([
    [{ name: "" }, "name", "incomplete"],
    [{ name: "a".repeat(256) }, "name", "refused"],
    [{ flavorRef: "" }, "flavor", "incomplete"],
    [{ imageRef: "" }, "image", "incomplete"],
    [{ networks: [] as never[] }, "networks", "incomplete"],
    [{ count: 0 }, "count", "refused"],
  ])("attributes %o to the right field and kind", (patch, field, kind) => {
    const found = validateCreateFields({ ...base, ...patch }, ctx);
    expect(found.some((e) => e.field === field && e.kind === kind)).toBe(true);
  });

  it("files the boot-volume floor on the size field, not on the image", () => {
    const form = { ...base, bootVolumeSize: 10 };
    const found = validateCreateFields(form, {
      ...ctx,
      image: { min_disk: 80, min_ram: 0, status: "active" },
    });
    expect(found).toContainEqual({
      field: "bootVolumeSize",
      kind: "refused",
      msg: "Boot volume size must be at least 80 GB to meet the image minimum disk requirement",
    });
  });

  it("files the RAM floor on the flavor field as a refusal", () => {
    const found = validateCreateFields(base, {
      image: { min_disk: 0, min_ram: 512, status: "active" },
      flavor: { ram: 256, disk: 40 },
    });
    expect(found).toContainEqual({
      field: "flavor",
      kind: "refused",
      msg: "Flavor RAM (256 MiB) is below the image minimum RAM (512 MiB)",
    });
  });

  it("marks a batch conflict as a conflict, not as a refused field", () => {
    const found = validateCreateFields(
      { ...base, count: 2, networks: [{ uuid: "n", fixedIp: "10.0.0.5" }] },
      ctx,
    );
    expect(found).toContainEqual({
      field: "networks",
      kind: "conflict",
      msg: "You can’t assign a fixed IP when creating more than one instance",
    });
  });

  // Nova answers `400 An invalid 'name' value was provided…` to an emoji name,
  // and the other name fields state the rule locally, so this one does too. See
  // the note in validate.ts.
  it("refuses an emoji instance name as a `name` refusal", () => {
    expect(validateCreateFields({ ...base, name: "🚀 rocket" }, ctx)).toContainEqual({
      field: "name",
      kind: "refused",
      msg: "Instance name can’t contain emoji or other 4-byte characters",
    });
  });

  // A 4-byte-character name, verbatim. A `refused` record is what stops the
  // request: `ServersCreateClient` turns every record into a `FormError`, the
  // CTA is disabled while any error stands, so no Nova call is made.
  it("refuses a `vt-🚀-emoji` name and blocks the submit", () => {
    const found = validateCreateFields({ ...base, name: "vt-🚀-emoji" }, ctx);
    expect(found).toHaveLength(1);
    expect(found[0]).toEqual({
      field: "name",
      kind: "refused",
      msg: "Instance name can’t contain emoji or other 4-byte characters",
    });
  });

  // NEGATIVE test, and the load-bearing one: Nova accepts Cyrillic and CJK
  // instance names, so refusing them would be a defect. No allow-list.
  it("does not refuse a Cyrillic or CJK instance name", () => {
    expect(validateCreateFields({ ...base, name: "тест-ру" }, ctx)).toEqual([]);
    expect(validateCreateFields({ ...base, name: "日本語" }, ctx)).toEqual([]);
  });

  // A BMP emoji encodes in 3 bytes and is accepted by the backend, so the rule
  // must not reach for it — the boundary is U+10000, not "looks like an emoji".
  it("does not refuse a BMP emoji such as ❤", () => {
    expect(validateCreateFields({ ...base, name: "love ❤️" }, ctx)).toEqual([]);
  });

  // Length wins when both rules fire, so the existing 255 message and its
  // assertions keep their exact wording rather than being shadowed.
  it("reports the length message, not the emoji one, when a name is both", () => {
    expect(validateCreate({ ...base, name: "🚀".repeat(300) }, ctx)).toEqual([
      "Instance name must be 255 characters or fewer",
    ]);
  });
});
