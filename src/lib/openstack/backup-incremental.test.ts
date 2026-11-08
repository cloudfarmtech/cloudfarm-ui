/**
 * @vitest-environment node
 */
/**
 * backup-incremental.test.ts — the shared incremental-backup gate.
 *
 * These primitives back EVERY create-backup surface (Backups-list dialog data +
 * gate, and the volume-scoped Create backup action), so the base selection
 * (latest `available` by `created_at`, ANY incrementalness) and the size gate are
 * pinned here once.
 */

import { describe, it, expect } from "vitest";

import {
  incrementalBase,
  incrementalSizeMismatch,
  canIncremental,
  type BackupLike,
} from "./backup-incremental";

function bk(over: Partial<BackupLike> = {}): BackupLike {
  return { status: "available", size: 100, created_at: "2026-06-01T00:00:00Z", ...over };
}

describe("incrementalBase — latest available backup by created_at", () => {
  it("no backups → no base", () => {
    expect(incrementalBase([])).toEqual({ hasBase: false, baseSize: undefined });
  });

  it("only non-available backups → no base (creating/error are not chainable)", () => {
    const base = incrementalBase([bk({ status: "creating", size: 200 }), bk({ status: "error", size: 300 })]);
    expect(base.hasBase).toBe(false);
    expect(base.baseSize).toBeUndefined();
  });

  it("a single available backup → its size is the base", () => {
    expect(incrementalBase([bk({ size: 100 })])).toEqual({ hasBase: true, baseSize: 100 });
  });

  it("picks the LATEST available by created_at — ANY incrementalness, not array order", () => {
    // Newest available is a 200 GiB incremental placed FIRST; the older 100 GiB
    // full sits LAST; a newer-timestamped ERROR row must be ignored.
    const base = incrementalBase([
      bk({ size: 200, created_at: "2026-06-28T10:00:00Z" }),
      bk({ size: 100, created_at: "2026-06-01T00:00:00Z" }),
      bk({ status: "error", size: 999, created_at: "2026-06-30T00:00:00Z" }),
    ]);
    expect(base).toEqual({ hasBase: true, baseSize: 200 });
  });

  it("NaN/blank created_at sorts last (never wins over a real timestamp)", () => {
    const base = incrementalBase([
      bk({ size: 777, created_at: "not-a-date" }),
      bk({ size: 300, created_at: "2026-06-10T00:00:00Z" }),
    ]);
    expect(base.baseSize).toBe(300);
  });
});

describe("canIncremental — the size gate", () => {
  it("blocks when there is no base at all (must take a full first)", () => {
    expect(canIncremental({ hasBase: false }, 100)).toBe(false);
  });

  it("allows when the volume size still matches the base size", () => {
    expect(canIncremental({ hasBase: true, baseSize: 100 }, 100)).toBe(true);
  });

  it("blocks when the volume has grown past the base (Cinder would reject)", () => {
    expect(canIncremental({ hasBase: true, baseSize: 100 }, 150)).toBe(false);
    expect(incrementalSizeMismatch({ hasBase: true, baseSize: 100 }, 150)).toBe(true);
  });

  it("fails open when a base exists but its size is unknown (no NEW block)", () => {
    expect(canIncremental({ hasBase: true, baseSize: undefined }, 150)).toBe(true);
    expect(incrementalSizeMismatch({ hasBase: true, baseSize: undefined }, 150)).toBe(false);
  });
});
