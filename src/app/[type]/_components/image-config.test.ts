/**
 * @vitest-environment node
 */
/**
 * image-config.test.ts — unit tests for the Images list config's PURE logic.
 * No render, no network.
 *
 * Covered:
 *  - imageStatusMeta / imageStatusLabel / imageStatusKind — the Glance v2
 *    lifecycle taxonomy (active→ready/success, queued·saving·uploading·importing
 *    →transitioning/progress, deactivated→disabled/neutral, killed→error,
 *    pending_delete→deleting/neutral; unknown/blank → safe default).
 *  - isTransientImageStatus — true EXACTLY for the transient set
 *    (queued·saving·uploading·importing·pending_delete).
 *  (Image sizes render through the shared `formatSize()`, covered by
 *   ValueCell.test.tsx.)
 *  - IMAGE_STATUS_OPTIONS / IMAGE_VISIBILITY_OPTIONS — the value→label lists.
 *
 * Expectations are transcribed from the documented contract in image-config.tsx,
 * NOT derived from the implementation.
 */

import { describe, it, expect } from "vitest";

import {
  imageStatusKind,
  imageStatusLabel,
  imageStatusMeta,
  isTransientImageStatus,
  IMAGE_STATUS_OPTIONS,
  IMAGE_VISIBILITY_OPTIONS,
} from "./image-config";

/* ===========================================================================
 * 1. Status bucketing — raw Glance status → { label, bucket }.
 * ========================================================================= */

describe("imageStatusMeta — bucket + label per raw status", () => {
  it("active → ready", () => {
    expect(imageStatusMeta("active")).toEqual({ label: "Active", bucket: "ready" });
  });

  it("maps every transient (in-flight) status to the transitioning bucket", () => {
    expect(imageStatusMeta("queued")).toEqual({ label: "Queued", bucket: "transitioning" });
    expect(imageStatusMeta("saving")).toEqual({ label: "Saving", bucket: "transitioning" });
    expect(imageStatusMeta("uploading")).toEqual({ label: "Uploading", bucket: "transitioning" });
    expect(imageStatusMeta("importing")).toEqual({ label: "Importing", bucket: "transitioning" });
  });

  it("deactivated → disabled", () => {
    expect(imageStatusMeta("deactivated")).toEqual({ label: "Deactivated", bucket: "disabled" });
  });

  it("killed → error (chip surfaces the reason)", () => {
    expect(imageStatusMeta("killed")).toEqual({ label: "Failed", bucket: "error" });
  });

  it("pending_delete → deleting", () => {
    expect(imageStatusMeta("pending_delete")).toEqual({
      label: "Pending delete",
      bucket: "deleting",
    });
  });

  it("unknown status → safe default (raw label, disabled bucket)", () => {
    expect(imageStatusMeta("weird")).toEqual({ label: "weird", bucket: "disabled" });
  });

  it("blank status → safe default (blank label, disabled bucket)", () => {
    expect(imageStatusMeta("")).toEqual({ label: "", bucket: "disabled" });
  });

  it("does NOT list `deleted` (those rows are filtered before render)", () => {
    // deleted is not a known status here → falls through to the safe default.
    expect(imageStatusMeta("deleted")).toEqual({ label: "deleted", bucket: "disabled" });
  });
});

describe("imageStatusLabel", () => {
  it("returns the display label for known statuses", () => {
    expect(imageStatusLabel("active")).toBe("Active");
    expect(imageStatusLabel("pending_delete")).toBe("Pending delete");
    expect(imageStatusLabel("killed")).toBe("Failed");
  });

  it("falls back to the raw string for an unknown status", () => {
    expect(imageStatusLabel("mystery")).toBe("mystery");
    expect(imageStatusLabel("")).toBe("");
  });
});

describe("imageStatusKind — bucket → StatusIndicator kind (chip color)", () => {
  it("active → success", () => {
    expect(imageStatusKind("active")).toBe("success");
  });

  it("in-flight statuses → progress (blue spinner)", () => {
    expect(imageStatusKind("queued")).toBe("progress");
    expect(imageStatusKind("saving")).toBe("progress");
    expect(imageStatusKind("uploading")).toBe("progress");
    expect(imageStatusKind("importing")).toBe("progress");
  });

  it("deactivated → neutral", () => {
    expect(imageStatusKind("deactivated")).toBe("neutral");
  });

  it("killed → error (red)", () => {
    expect(imageStatusKind("killed")).toBe("error");
  });

  it("pending_delete → neutral", () => {
    expect(imageStatusKind("pending_delete")).toBe("neutral");
  });

  it("unknown/blank → neutral (disabled bucket)", () => {
    expect(imageStatusKind("unknown")).toBe("neutral");
    expect(imageStatusKind("")).toBe("neutral");
  });
});

/* ===========================================================================
 * 2. isTransientImageStatus — true EXACTLY for the transient set.
 * ========================================================================= */

describe("isTransientImageStatus", () => {
  it("is TRUE for every in-flight / deleting status", () => {
    for (const s of ["queued", "saving", "uploading", "importing", "pending_delete"]) {
      expect(isTransientImageStatus(s)).toBe(true);
    }
  });

  it("is FALSE for terminal / steady statuses", () => {
    for (const s of ["active", "deactivated", "killed"]) {
      expect(isTransientImageStatus(s)).toBe(false);
    }
  });

  it("is FALSE for unknown / blank / deleted (not in the known map)", () => {
    expect(isTransientImageStatus("unknown")).toBe(false);
    expect(isTransientImageStatus("")).toBe(false);
    expect(isTransientImageStatus("deleted")).toBe(false);
  });
});

/* ===========================================================================
 * 3. Option lists — value → label (filter facets / visibility helper).
 * ========================================================================= */

describe("IMAGE_STATUS_OPTIONS", () => {
  it("lists exactly the known (listable) statuses with their labels", () => {
    expect(IMAGE_STATUS_OPTIONS).toEqual([
      { value: "active", label: "Active" },
      { value: "queued", label: "Queued" },
      { value: "saving", label: "Saving" },
      { value: "uploading", label: "Uploading" },
      { value: "importing", label: "Importing" },
      { value: "deactivated", label: "Deactivated" },
      { value: "killed", label: "Failed" },
      { value: "pending_delete", label: "Pending delete" },
    ]);
  });

  it("does NOT include `deleted` (filtered out of the list)", () => {
    expect(IMAGE_STATUS_OPTIONS.some((o) => o.value === "deleted")).toBe(false);
  });
});

describe("IMAGE_VISIBILITY_OPTIONS — 4-value visibility → label", () => {
  it("maps each visibility value to its display label", () => {
    expect(IMAGE_VISIBILITY_OPTIONS).toEqual([
      { value: "private", label: "Private" },
      { value: "shared", label: "Shared" },
      { value: "public", label: "Public" },
      { value: "community", label: "Community" },
    ]);
  });
});
