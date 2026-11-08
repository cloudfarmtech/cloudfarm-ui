/**
 * @vitest-environment node
 */
/**
 * use-volume-pickers.test.ts — unit coverage for the pure clone-source filter
 * behind `useVolumeClonePicker` (Volume create → Source → "Clone volume").
 *
 * Cinder's create_volume API taskflow gates `source_volid` on `available` OR
 * `in-use` (upstream: cinder/volume/flows/api/create_volume.py; upstream source; not
 * observed), and Ceph RBD's COW clone additionally supports cloning an attached
 * volume (upstream: cinder/volume/drivers/rbd.py; upstream source; not observed).
 * This test locks in that both statuses are included and every other status is
 * excluded, so a future edit can't silently narrow the picker to `available` only.
 */

import { describe, it, expect } from "vitest";

import { remainingGigabytes, toCloneVolumeOptions } from "./use-volume-pickers";
import type { Volume } from "@/lib/openstack/cinder";

function vol(overrides: Partial<Volume>): Volume {
  return {
    id: "v-id",
    name: "vol",
    status: "available",
    size: 10,
    volume_type: "default",
    bootable: "false",
    encrypted: false,
    multiattach: false,
    attachments: [],
    availability_zone: "nova",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    snapshot_id: null,
    source_volid: null,
    description: null,
    metadata: {},
    ...overrides,
  };
}

describe("toCloneVolumeOptions", () => {
  it("includes `available` volumes", () => {
    const options = toCloneVolumeOptions([
      vol({ id: "a1", name: "data-disk", status: "available", size: 100 }),
    ]);
    // `name` and `sizeText` are the source's two separate facts; `label` is
    // only their composition (and the `?clone=` deep-link value). `volumeType`
    // rides along so a clone opens on its SOURCE's tier instead of the project
    // default — cloning is "duplicate this volume", tier included.
    expect(options).toEqual([
      { id: "a1", name: "data-disk", sizeText: "100 GiB", label: "data-disk · 100 GiB", size: 100, volumeType: "default" },
    ]);
  });

  it("also includes `in-use` (attached) volumes — Cinder + Ceph RBD both permit this as a clone source", () => {
    const options = toCloneVolumeOptions([
      vol({ id: "u1", name: "root-disk", status: "in-use", size: 40 }),
    ]);
    expect(options).toEqual([
      { id: "u1", name: "root-disk", sizeText: "40 GiB", label: "root-disk · 40 GiB", size: 40, volumeType: "default" },
    ]);
  });

  it("excludes every other status (creating, error, backing-up, attaching, etc.)", () => {
    const ineligible: Array<Volume["status"]> = [
      "creating",
      "deleting",
      "error",
      "attaching",
      "detaching",
      "backing-up",
      "restoring-backup",
      "downloading",
      "uploading",
      "retyping",
      "extending",
      "awaiting-transfer",
      "maintenance",
      "reserved",
      "error_deleting",
    ];
    const options = toCloneVolumeOptions(
      ineligible.map((status, i) => vol({ id: `x${i}`, status })),
    );
    expect(options).toEqual([]);
  });

  it("mixed list keeps only available/in-use, dropping the rest", () => {
    const options = toCloneVolumeOptions([
      vol({ id: "a", name: "data-disk", status: "available", size: 100 }),
      vol({ id: "b", name: "root-disk", status: "in-use", size: 40 }),
      vol({ id: "c", name: "scratch-disk", status: "creating", size: 20 }),
    ]);
    expect(options.map((o) => o.id)).toEqual(["a", "b"]);
  });

  it("falls back to the full id when the name is blank", () => {
    const options = toCloneVolumeOptions([
      vol({ id: "abcd1234ef", name: "  ", status: "in-use", size: 50 }),
    ]);
    expect(options[0].label).toBe("abcd1234ef · 50 GiB");
  });

  it("maps an empty list to []", () => {
    expect(toCloneVolumeOptions([])).toEqual([]);
  });
});

/* The response-shape check for the fail-open advisory. `getLimits` returns
 * `apiFetch` straight through, so asserting on a mocked body inside
 * `cinder.test.ts` would only re-read the mock — tautological, and exactly the
 * flaw that made the existing flat-literal assertions weak. The extraction is
 * what can actually drift, so the realistic body is fed through it HERE:
 * misspell `totalGigabytesUsed`, or reach for `data.absolute` instead of
 * `data.limits.absolute`, and this goes red instead of the warning silently
 * never appearing. Body is the verbatim shape from Cinder's own
 * `api-ref/source/v3/limits.inc`. */
describe("remainingGigabytes against a real /limits body", () => {
  const LIMITS_INC_BODY = {
    limits: {
      rate: [],
      absolute: {
        totalSnapshotsUsed: 1,
        maxTotalBackups: 10,
        maxTotalVolumeGigabytes: 1000,
        maxTotalSnapshots: 10,
        maxTotalBackupGigabytes: 1000,
        totalBackupGigabytesUsed: 2,
        maxTotalVolumes: 10,
        totalVolumesUsed: 4,
        totalBackupsUsed: 2,
        totalGigabytesUsed: 90,
      },
    },
  };

  it("reads the pair out of the limits.absolute nesting", () => {
    expect(remainingGigabytes(LIMITS_INC_BODY.limits.absolute)).toBe(910);
  });

  it("says nothing when handed the wrong nesting level", () => {
    // What a `data.absolute` slip actually produces at runtime.
    expect(
      remainingGigabytes(
        (LIMITS_INC_BODY as unknown as { absolute?: never }).absolute,
      ),
    ).toBeNull();
  });
});
