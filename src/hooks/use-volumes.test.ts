/**
 * @vitest-environment node
 */
/**
 * use-volumes.test.ts — unit tests for the Volumes list mapping (`toVolumeRow`):
 * the attachment name-join (server_id → instance name), the field projection,
 * the date/bootable formatters, and the transition predicate that drives the
 * always-on poll. Pure functions — no network.
 */

import { describe, it, expect } from "vitest";

import type * as cinder from "@/lib/openstack/cinder";
import {
  anyVolumeTransitioning,
  bootableOf,
  formatVolumeDate,
  toVolumeRow,
} from "./use-volumes";

function mkVolume(over: Partial<cinder.Volume> = {}): cinder.Volume {
  return {
    id: "8c21a3f9-1d4b-4c8a-9f2e-0b7a1c3d5e60",
    name: "data-disk",
    status: "available",
    size: 100,
    volume_type: "SSD · general",
    bootable: "false",
    encrypted: false,
    attachments: [],
    availability_zone: "fra1-a",
    created_at: "2026-06-12T14:24:00Z",
    updated_at: "2026-06-24T09:41:00Z",
    snapshot_id: null,
    source_volid: null,
    description: null,
    metadata: {},
    ...over,
  } as cinder.Volume;
}

const names = (entries: Array<[string, string]>) => new Map<string, string>(entries);
const snaps = (ids: string[]) => new Set<string>(ids);

/* ===========================================================================
 * Attachment name-join — server_id → instance name resolution.
 * ========================================================================= */

describe("toVolumeRow — attachment name-join", () => {
  it("HIT: resolves the server_id to the instance name", () => {
    const v = mkVolume({
      status: "in-use",
      attachments: [
        { id: "att1", server_id: "srv-1", volume_id: "v", device: "/dev/vdb", attachment_id: "a" },
      ],
    });
    const row = toVolumeRow(v, names([["srv-1", "web-server-01"]]), snaps([]));
    expect(row.attachments).toEqual([
      { server_id: "srv-1", serverName: "web-server-01", device: "/dev/vdb" },
    ]);
  });

  it("MISS: falls back to the raw server_id, never a fabricated name", () => {
    const v = mkVolume({
      status: "in-use",
      attachments: [
        { id: "att1", server_id: "srv-unknown", volume_id: "v", device: "/dev/vdb", attachment_id: "a" },
      ],
    });
    const row = toVolumeRow(v, names([]), snaps([]));
    expect(row.attachments[0].serverName).toBe("srv-unknown");
  });

  it("keeps EVERY attachment in order (name-join hit + miss)", () => {
    const v = mkVolume({
      status: "in-use",
      attachments: [
        { id: "a1", server_id: "srv-a", volume_id: "v", device: "/dev/vdb", attachment_id: "x" },
        { id: "a2", server_id: "srv-b", volume_id: "v", device: "/dev/vdc", attachment_id: "y" },
      ],
    });
    const row = toVolumeRow(v, names([["srv-a", "cache-a"]]), snaps([]));
    expect(row.attachments).toHaveLength(2);
    expect(row.attachments[0].serverName).toBe("cache-a"); // hit
    expect(row.attachments[1].serverName).toBe("srv-b"); // miss → raw id
  });

  it("EMPTY: no attachments → empty array (the cell shows its em-dash affordance)", () => {
    const row = toVolumeRow(mkVolume({ attachments: [] }), names([]), snaps([]));
    expect(row.attachments).toEqual([]);
  });

  it("tolerates a volume with a null/absent attachments field", () => {
    const v = mkVolume();
    delete (v as { attachments?: unknown }).attachments;
    const row = toVolumeRow(v, names([]), snaps([]));
    expect(row.attachments).toEqual([]);
  });
});

describe("toVolumeRow — field projection", () => {
  it("flags hasSnapshots from the with-snaps set (drives revert / delete reason)", () => {
    const v = mkVolume();
    expect(toVolumeRow(v, names([]), snaps([v.id])).hasSnapshots).toBe(true);
    expect(toVolumeRow(v, names([]), snaps([])).hasSnapshots).toBe(false);
  });

  it("falls back to the id for a blank name and dashes for blank type/AZ", () => {
    const row = toVolumeRow(
      mkVolume({ name: "  ", volume_type: "", availability_zone: "" }),
      names([]),
      snaps([]),
    );
    expect(row.name).toBe(row.id);
    expect(row.voltype).toBe("—");
    expect(row.az).toBe("—");
  });

  it("carries the raw status through unchanged", () => {
    expect(toVolumeRow(mkVolume({ status: "error_extending" }), names([]), snaps([])).status).toBe(
      "error_extending",
    );
  });
});

/* ===========================================================================
 * Formatters.
 * ========================================================================= */

describe("formatVolumeDate", () => {
  // 'DD Mon YYYY, HH:MM'. The clock is the runner's local zone, so it is
  // matched by shape and the day literally.
  it("formats an ISO timestamp as 'DD Mon YYYY, HH:MM'", () => {
    expect(formatVolumeDate("2026-06-12T14:24:00Z")).toMatch(
      /^12 Jun 2026, \d{2}:\d{2}$/,
    );
  });
  it("returns empty for null / undefined / unparseable input", () => {
    expect(formatVolumeDate(null)).toBe("");
    expect(formatVolumeDate(undefined)).toBe("");
    expect(formatVolumeDate("not-a-date")).toBe("");
  });
});

describe("bootableOf", () => {
  it("parses the wire string 'true'/'false' (case-insensitive)", () => {
    expect(bootableOf({ bootable: "true" })).toBe(true);
    expect(bootableOf({ bootable: "TRUE" })).toBe(true);
    expect(bootableOf({ bootable: "false" })).toBe(false);
  });
  it("accepts a real boolean too", () => {
    expect(bootableOf({ bootable: true as unknown as string })).toBe(true);
    expect(bootableOf({ bootable: false as unknown as string })).toBe(false);
  });
  it("treats anything else as not bootable", () => {
    expect(bootableOf({ bootable: "" })).toBe(false);
    expect(bootableOf({ bootable: undefined as unknown as string })).toBe(false);
  });
});

/* ===========================================================================
 * Transition predicate driving the always-on poll.
 * ========================================================================= */

describe("anyVolumeTransitioning", () => {
  it("true when any volume is in a spinner status", () => {
    expect(
      anyVolumeTransitioning([mkVolume({ status: "available" }), mkVolume({ status: "creating" })]),
    ).toBe(true);
  });
  it("false when all volumes are settled (good/error)", () => {
    expect(
      anyVolumeTransitioning([mkVolume({ status: "available" }), mkVolume({ status: "error" })]),
    ).toBe(false);
  });
  it("false for undefined / empty list", () => {
    expect(anyVolumeTransitioning(undefined)).toBe(false);
    expect(anyVolumeTransitioning([])).toBe(false);
  });
});
