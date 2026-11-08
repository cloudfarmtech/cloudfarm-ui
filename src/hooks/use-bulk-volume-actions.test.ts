/**
 * @vitest-environment node
 */
/**
 * use-bulk-volume-actions.test.ts — unit tests for the fan-out runner behind the
 * `/volumes` list selection bar (Detach · Change bootable · Delete).
 *
 * Scope: the runner's DECISIONS — per-volume done/skipped/failed classification,
 * the aggregate partial-result tally, that an ineligible (in-use/transitioning)
 * volume is SKIPPED not called, that cascade threads to the delete call, and that
 * a detach detaches every attachment on the volume. The Cinder/Nova clients are
 * MOCKED — no real network here.
 *
 * PARTIAL mock (importOriginal): keep every real export, override only the
 * mutation calls the fan-out makes.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

import { ApiError } from "@/lib/api";

vi.mock("@/lib/openstack/cinder", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/cinder")>();
  return {
    ...actual,
    deleteVolume: vi.fn(() => Promise.resolve()),
    setBootable: vi.fn(() => Promise.resolve()),
  };
});
vi.mock("@/lib/openstack/nova", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/nova")>();
  return { ...actual, detachVolume: vi.fn(() => Promise.resolve()) };
});

import * as cinder from "@/lib/openstack/cinder";
import * as nova from "@/lib/openstack/nova";
import {
  type VolumeActionResult,
  doneDetail,
  factsOf,
  failedDetail,
  runOne,
  skipReason,
} from "./use-bulk-volume-actions";
import type { VolumeRow } from "@/app/[type]/_components/volume-config";

const mockDelete = vi.mocked(cinder.deleteVolume);
const mockBootable = vi.mocked(cinder.setBootable);
const mockDetach = vi.mocked(nova.detachVolume);

function mkRow(over: Partial<VolumeRow> = {}): VolumeRow {
  return {
    id: "8c21a3f9-1d4b-4c8a-9f2e-0b7a1c3d5e60",
    uid: "8c21-a3f9",
    name: "data-prod-01",
    size: 100,
    voltype: "SSD · general",
    bootable: false,
    encrypted: false,
    az: "fra1-a",
    created: "12 Jun 2026",
    createdAt: "2026-06-12",
    status: "available",
    attachments: [],
    hasSnapshots: false,
    ...over,
  };
}

/** Recreate the component's aggregate tally from a result array. */
function summarize(items: VolumeActionResult[]) {
  return {
    nDone: items.filter((i) => i.outcome === "done").length,
    nSkip: items.filter((i) => i.outcome === "skipped").length,
    nFail: items.filter((i) => i.outcome === "failed").length,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

/* ===========================================================================
 * factsOf — projects a row onto the eligibility facts the gate reads.
 * ========================================================================= */

describe("factsOf", () => {
  it("derives `attached` from a non-empty attachments array", () => {
    expect(factsOf(mkRow({ attachments: [] })).attached).toBe(false);
    expect(
      factsOf(mkRow({ attachments: [{ server_id: "x", serverName: "n", device: "/dev/vdb" }] }))
        .attached,
    ).toBe(true);
  });

  it("passes through bootable / hasSnapshots / size / status", () => {
    const f = factsOf(
      mkRow({ bootable: true, hasSnapshots: true, size: 250, status: "in-use" }),
    );
    expect(f).toMatchObject({
      bootable: true,
      hasSnapshots: true,
      size: 250,
      status: "in-use",
    });
  });
});

/* ===========================================================================
 * runOne — done / skipped / failed classification.
 * ========================================================================= */

describe("runOne — done", () => {
  it("delete on an available volume → done, calls deleteVolume(id, cascade=false)", async () => {
    const row = mkRow({ status: "available" });
    const res = await runOne("delete", row);
    expect(res.outcome).toBe("done");
    expect(res.detail).toBe("delete requested (202)");
    expect(mockDelete).toHaveBeenCalledWith(row.id, false);
  });

  it("delete with cascade threads ?cascade=true and reflects it in the detail", async () => {
    const row = mkRow({ status: "available" });
    const res = await runOne("delete", row, { cascade: true });
    expect(res.outcome).toBe("done");
    expect(res.detail).toBe("delete + cascade snapshots (202)");
    expect(mockDelete).toHaveBeenCalledWith(row.id, true);
  });

  it("change-bootable flips the current flag and reports the right detail", async () => {
    const off = await runOne("bootable", mkRow({ status: "available", bootable: false }));
    expect(off.outcome).toBe("done");
    expect(off.detail).toBe("marked bootable (200)");
    expect(mockBootable).toHaveBeenLastCalledWith(expect.any(String), true);

    const on = await runOne("bootable", mkRow({ status: "available", bootable: true }));
    expect(on.detail).toBe("bootable cleared (200)");
    expect(mockBootable).toHaveBeenLastCalledWith(expect.any(String), false);
  });

  it("detach on an in-use volume → done, detaches via Nova", async () => {
    const row = mkRow({
      status: "in-use",
      attachments: [{ server_id: "srv-1", serverName: "web", device: "/dev/vdb" }],
    });
    const res = await runOne("detach", row);
    expect(res.outcome).toBe("done");
    expect(res.detail).toBe("detach requested (202)");
    expect(mockDetach).toHaveBeenCalledWith("srv-1", row.id);
  });

  it("detach detaches EVERY attachment on the volume", async () => {
    const row = mkRow({
      status: "in-use",
      attachments: [
        { server_id: "srv-a", serverName: "cache-a", device: "/dev/vdb" },
        { server_id: "srv-b", serverName: "cache-b", device: "/dev/vdb" },
      ],
    });
    const res = await runOne("detach", row);
    expect(res.outcome).toBe("done");
    expect(mockDetach).toHaveBeenCalledTimes(2);
    expect(mockDetach).toHaveBeenCalledWith("srv-a", row.id);
    expect(mockDetach).toHaveBeenCalledWith("srv-b", row.id);
  });
});

describe("runOne — skipped (ineligible, never calls the API)", () => {
  it("delete on an in-use volume is skipped with the gate's reason", async () => {
    const row = mkRow({
      status: "in-use",
      attachments: [{ server_id: "x", serverName: "n", device: "/dev/vdb" }],
    });
    const res = await runOne("delete", row);
    expect(res.outcome).toBe("skipped");
    expect(res.detail).toBe("skipped — in use, detach the volume first");
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("any action on a transitioning volume is skipped as 'operation in progress'", async () => {
    const res = await runOne("delete", mkRow({ status: "creating" }));
    expect(res.outcome).toBe("skipped");
    expect(res.detail).toBe("skipped — operation in progress");
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("detach on a detached volume is skipped 'not attached'", async () => {
    const res = await runOne("detach", mkRow({ status: "available", attachments: [] }));
    expect(res.outcome).toBe("skipped");
    expect(res.detail).toBe("skipped — not attached");
    expect(mockDetach).not.toHaveBeenCalled();
  });

  it("change-bootable on an attached volume is skipped 'in use, detach the volume first'", async () => {
    const res = await runOne(
      "bootable",
      mkRow({
        status: "in-use",
        attachments: [{ server_id: "x", serverName: "n", device: "/dev/vdb" }],
      }),
    );
    expect(res.outcome).toBe("skipped");
    expect(res.detail).toBe("skipped — in use, detach the volume first");
    expect(mockBootable).not.toHaveBeenCalled();
  });
});

describe("runOne — failed (eligible but the call rejects)", () => {
  it("surfaces an ApiError status (and message) in the detail", async () => {
    mockDelete.mockRejectedValueOnce(new ApiError("volume is busy", 409));
    const res = await runOne("delete", mkRow({ status: "available" }));
    expect(res.outcome).toBe("failed");
    expect(res.detail).toBe("failed — 409 volume is busy");
  });

  it("surfaces a plain Error message", async () => {
    mockBootable.mockRejectedValueOnce(new Error("network down"));
    const res = await runOne("bootable", mkRow({ status: "available" }));
    expect(res.outcome).toBe("failed");
    expect(res.detail).toBe("failed — network down");
  });

  it("one attachment's detach rejecting fails the whole row", async () => {
    mockDetach.mockRejectedValueOnce(new ApiError("conflict", 409));
    const row = mkRow({
      status: "in-use",
      attachments: [
        { server_id: "srv-a", serverName: "cache-a", device: "/dev/vdb" },
        { server_id: "srv-b", serverName: "cache-b", device: "/dev/vdb" },
      ],
    });
    const res = await runOne("detach", row);
    expect(res.outcome).toBe("failed");
    expect(res.detail).toBe("failed — 409 conflict");
  });
});

/* ===========================================================================
 * Aggregate partial-result tally over a mixed selection.
 * ========================================================================= */

describe("aggregate partial-result", () => {
  it("classifies a mixed batch into done / skipped / failed and tallies it", async () => {
    mockDelete.mockImplementation((id: string) =>
      id === "boom" ? Promise.reject(new ApiError("server error", 500)) : Promise.resolve(),
    );
    const targets: VolumeRow[] = [
      mkRow({ id: "ok-1", status: "available" }), // done
      mkRow({ id: "ok-2", status: "error" }), // done (error_* deletable)
      mkRow({
        id: "skip-1",
        status: "in-use",
        attachments: [{ server_id: "s", serverName: "n", device: "/dev/vdb" }],
      }), // skipped
      mkRow({ id: "skip-2", status: "creating" }), // skipped
      mkRow({ id: "boom", status: "available" }), // failed
    ];
    const results = await Promise.all(targets.map((r) => runOne("delete", r)));
    expect(summarize(results)).toEqual({ nDone: 2, nSkip: 2, nFail: 1 });

    const byId = Object.fromEntries(results.map((r) => [r.id, r.outcome]));
    expect(byId).toEqual({
      "ok-1": "done",
      "ok-2": "done",
      "skip-1": "skipped",
      "skip-2": "skipped",
      boom: "failed",
    });
  });
});

/* ===========================================================================
 * Detail / reason helpers (pure).
 * ========================================================================= */

describe("doneDetail / skipReason / failedDetail", () => {
  it("doneDetail covers bootable / delete / detach / default", () => {
    expect(doneDetail("bootable", mkRow({ bootable: false }))).toBe("marked bootable (200)");
    expect(doneDetail("bootable", mkRow({ bootable: true }))).toBe("bootable cleared (200)");
    expect(doneDetail("delete", mkRow())).toBe("delete requested (202)");
    expect(doneDetail("delete", mkRow(), { cascade: true })).toBe("delete + cascade snapshots (202)");
    expect(doneDetail("detach", mkRow())).toBe("detach requested (202)");
    expect(doneDetail("retype", mkRow())).toBe("requested (202)");
  });

  it("skipReason mirrors the gate's reason, with the progress short-circuit", () => {
    expect(skipReason("delete", mkRow({ status: "creating" }))).toBe("operation in progress");
    expect(
      skipReason(
        "delete",
        mkRow({
          status: "in-use",
          attachments: [{ server_id: "s", serverName: "n", device: "/dev/vdb" }],
        }),
      ),
    ).toBe("in use, detach the volume first");
  });

  it("failedDetail formats ApiError vs Error vs unknown", () => {
    expect(failedDetail(new ApiError("nope", 403))).toBe("failed — 403 nope");
    expect(failedDetail(new ApiError("", 500))).toBe("failed — 500");
    expect(failedDetail(new Error("kaboom"))).toBe("failed — kaboom");
    expect(failedDetail("weird")).toBe("failed — weird");
    expect(failedDetail(new Error(""))).toBe("failed — request failed");
  });
});
