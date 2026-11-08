/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  SNAPSHOT_STATUS,
  snapMeta,
  isSnapProgress,
  isSnapError,
  isSnapUnknown,
} from "./snapshot-config";

/**
 * Snapshots (Cinder) status bucketing.
 *
 * The expected buckets are transcribed from the 8-member Cinder snapshot status
 * set (see the snapshot-config doc comment), NOT derived from the implementation
 * — so these assertions validate the code against the contract rather than
 * restating it. Any unknown/future status maps to the PROGRESS tone so a new
 * Cinder release never renders an unhandled state.
 */

// The full 8-member Cinder snapshot status union.
const ALL_STATUSES = [
  "available",
  "creating",
  "deleting",
  "error",
  "error_deleting",
  "restoring",
  "backing-up",
  "unmanaging",
] as const;

// Expected buckets (transcribed, independent of the implementation).
const SPEC_GOOD = ["available"];
const SPEC_PROGRESS = ["creating", "deleting", "restoring", "backing-up", "unmanaging"];
const SPEC_ERROR = ["error", "error_deleting"];

describe("snapshot status buckets — 8 members partitioned 1 + 5 + 2", () => {
  it("the union is exactly 8 members, partitioned 1 + 5 + 2", () => {
    expect(ALL_STATUSES).toHaveLength(8);
    expect(SPEC_GOOD).toHaveLength(1);
    expect(SPEC_PROGRESS).toHaveLength(5);
    expect(SPEC_ERROR).toHaveLength(2);
    expect(SPEC_GOOD.length + SPEC_PROGRESS.length + SPEC_ERROR.length).toBe(8);
  });

  it("the SNAPSHOT_STATUS map covers exactly the 8 known statuses", () => {
    expect(Object.keys(SNAPSHOT_STATUS).sort()).toEqual([...ALL_STATUSES].sort());
  });

  it("every known status falls in exactly one bucket (no overlap, no gap)", () => {
    for (const s of ALL_STATUSES) {
      const inProgress = isSnapProgress(s);
      const inError = isSnapError(s);
      const inGood = !inProgress && !inError;
      expect([inProgress, inError, inGood].filter(Boolean)).toHaveLength(1);
    }
  });

  it("'available' is the lone terminal/good status (neither progress nor error)", () => {
    for (const s of SPEC_GOOD) {
      expect(snapMeta(s).bucket).toBe("good");
      expect(isSnapProgress(s)).toBe(false);
      expect(isSnapError(s)).toBe(false);
    }
  });

  it("creating/deleting/restoring/backing-up/unmanaging are the 5 progress statuses", () => {
    for (const s of SPEC_PROGRESS) {
      expect(snapMeta(s).bucket).toBe("progress");
      expect(isSnapProgress(s)).toBe(true);
      expect(isSnapError(s)).toBe(false);
    }
  });

  it("error / error_deleting are the 2 error statuses (and terminal for polling)", () => {
    for (const s of SPEC_ERROR) {
      expect(snapMeta(s).bucket).toBe("error");
      expect(isSnapError(s)).toBe(true);
      // error_* are NOT progress → the transition poll stops on them.
      expect(isSnapProgress(s)).toBe(false);
    }
  });

  it("maps each status to its human label", () => {
    expect(snapMeta("available").label).toBe("Available");
    expect(snapMeta("creating").label).toBe("Creating");
    expect(snapMeta("backing-up").label).toBe("Backing up");
    expect(snapMeta("unmanaging").label).toBe("Unmanaging");
    expect(snapMeta("error_deleting").label).toBe("Error deleting");
  });
});

// An unrecognized status falls into the dedicated `unknown` bucket → the CHIP
// renders a neutral grey dot (never a spinner), per docs/UI-CONVENTIONS.md,
// "Status, chips and values". It is still treated as in-flight for the
// polling/gating gate (isSnapProgress stays true → `anySnapshotTransitioning`
// keeps polling until it resolves to a known terminal state); the neutral CHIP
// is routed via `isSnapUnknown`, which the cell checks first.
describe("unknown / future status → neutral chip bucket (never a spinner)", () => {
  it("snapMeta falls back to the `unknown` bucket for an unrecognized status", () => {
    const meta = snapMeta("frobnicating");
    expect(meta.bucket).toBe("unknown");
    // The label echoes the raw status verbatim (never blank, never Title-cased).
    expect(meta.label).toBe("frobnicating");
  });

  it("isSnapUnknown is true only for an unmapped status", () => {
    expect(isSnapUnknown("frobnicating")).toBe(true);
    expect(isSnapUnknown("")).toBe(true);
    for (const s of ALL_STATUSES) expect(isSnapUnknown(s)).toBe(false);
  });

  it("isSnapError is false for an unknown status (poll is not an error stop)", () => {
    expect(isSnapError("frobnicating")).toBe(false);
    expect(isSnapError("")).toBe(false);
  });

  it("an unknown status still counts as in-flight for the poll gate (isSnapProgress true)", () => {
    // Decoupled: the CHIP is neutral, but the poll keeps running because we
    // don't recognize the state — it may still be transitioning.
    expect(isSnapProgress("frobnicating")).toBe(true);
    expect(isSnapProgress("")).toBe(true);
  });
});
