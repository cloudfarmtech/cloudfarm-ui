/**
 * instance-snapshot-config.test.tsx — unit tests for the Instance Snapshots
 * list config's PURE compound-row build (no render, no network).
 *
 * A row is ONE Glance image (the snapshot identity); a boot-from-volume row
 * carries `backing[]` resolved from the image's `block_device_mapping` against
 * the project's Cinder snapshots. A referenced id that resolves to nothing is
 * `missing:true` ("Backing missing"). Size (volume-backed) = SUM of backing GiB
 * — never Glance's 0 B — and status is the derived compound chip.
 */

import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import type * as glance from "@/lib/openstack/glance";
import type * as cinder from "@/lib/openstack/cinder";
import {
  buildInstanceSnapshotRows,
  compoundStatusMeta,
  isCompoundDeleteEligible,
  instanceSnapshotsConfig,
  type InstanceSnapshotRow,
} from "./instance-snapshot-config";

function mkImage(over: Partial<glance.GlanceImage> = {}): glance.GlanceImage {
  return {
    id: "img-1",
    name: "web-01-snap",
    status: "active",
    visibility: "private",
    disk_format: "qcow2",
    container_format: "bare",
    size: 2147483648,
    min_disk: 0,
    min_ram: 0,
    owner: "proj-1",
    created_at: "2026-07-01T00:00:00Z",
    updated_at: "2026-07-01T00:00:00Z",
    protected: false,
    ...over,
  } as glance.GlanceImage;
}

function mkSnap(over: Partial<cinder.Snapshot> = {}): cinder.Snapshot {
  return {
    id: "snap-1",
    name: "backing",
    status: "available",
    size: 20,
    volume_id: "vol-1",
    description: null,
    created_at: "2026-07-01T00:00:00Z",
    updated_at: "2026-07-01T00:00:00Z",
    metadata: {},
    ...over,
  } as cinder.Snapshot;
}

const bdm = (...ids: string[]) =>
  JSON.stringify(
    ids.map((snapshot_id, i) => ({
      boot_index: i === 0 ? 0 : -1,
      source_type: "snapshot",
      snapshot_id,
    })),
  );

describe("buildInstanceSnapshotRows", () => {
  it("maps an image-backed snapshot (no bdm) with Glance size and no backing", () => {
    const [row] = buildInstanceSnapshotRows(
      [mkImage({ id: "i", size: 2147483648 })],
      [],
      "proj-1",
    );
    expect(row.backing).toEqual([]);
    expect(row.imageSize).toBe(2147483648);
    expect(row.compoundStatus).toBe("available");
    expect(row.sourceInstanceId).toBeNull();
  });

  it("resolves each bdm backing id against the project's Cinder snapshots", () => {
    const img = mkImage({ id: "i", block_device_mapping: bdm("root", "data") });
    const [row] = buildInstanceSnapshotRows(
      [img],
      [
        mkSnap({ id: "root", size: 50, name: "root-snap" }),
        mkSnap({ id: "data", size: 500, name: "data-snap" }),
      ],
      "proj-1",
    );
    expect(row.backing.map((b) => b.id)).toEqual(["root", "data"]);
    expect(row.backing.map((b) => b.missing)).toEqual([undefined, undefined]);
  });

  // The View dialog's Details rows are labelled by the disk role, which only
  // the bdm entry knows — Cinder never says which snapshot boots.
  it("carries boot_index and delete_on_termination off the bdm entry", () => {
    const img = mkImage({
      id: "i",
      block_device_mapping: JSON.stringify([
        {
          boot_index: 0,
          source_type: "snapshot",
          snapshot_id: "root",
          delete_on_termination: true,
        },
        { boot_index: -1, source_type: "snapshot", snapshot_id: "data" },
      ]),
    });
    const [row] = buildInstanceSnapshotRows(
      [img],
      [mkSnap({ id: "root" }), mkSnap({ id: "data" })],
      "proj-1",
    );
    expect(row.backing.map((b) => b.bootIndex)).toEqual([0, -1]);
    expect(row.backing[0].deleteOnTermination).toBe(true);
  });

  // A record that no longer resolves keeps its bdm-side detail: the entry is
  // still in the image, only the Cinder snapshot is gone.
  it("keeps the bdm detail on a missing backing record", () => {
    const img = mkImage({ id: "i", block_device_mapping: bdm("gone") });
    const [row] = buildInstanceSnapshotRows([img], [], "proj-1");
    expect(row.backing[0]).toMatchObject({ missing: true, bootIndex: 0 });
  });

  // Every field the View dialog states comes off the SAME Glance list read —
  // no second request — so the builder must carry them onto the row.
  it("carries the Glance fields the View dialog states", () => {
    const img = mkImage({
      id: "i",
      updated_at: "2026-07-09T10:00:00Z",
      visibility: "shared",
      min_disk: 20,
      min_ram: 2048,
      disk_format: "qcow2",
      container_format: "bare",
      base_image_ref: "base-img-1",
      owner_user_name: "ops-admin",
      os_distro: "ubuntu",
      os_version: "24.04",
      root_device_name: "/dev/vda",
      tags: ["golden"],
    });
    const [row] = buildInstanceSnapshotRows([img], [], "proj-1");
    expect(row).toMatchObject({
      updated_at: "2026-07-09T10:00:00Z",
      visibility: "shared",
      minDisk: 20,
      minRam: 2048,
      diskFormat: "qcow2",
      containerFormat: "bare",
      baseImageRef: "base-img-1",
      createdByUser: "ops-admin",
      osDistro: "ubuntu",
      osVersion: "24.04",
      rootDeviceName: "/dev/vda",
      tags: ["golden"],
    });
  });

  it("flags a bdm id absent from Cinder as backing-missing", () => {
    const img = mkImage({ id: "i", block_device_mapping: bdm("gone") });
    const [row] = buildInstanceSnapshotRows([img], [], "proj-1");
    expect(row.backing[0].missing).toBe(true);
    expect(row.compoundStatus).toBe("backing-missing");
  });

  it("derives a volume-backed size as the SUM of backing GiB (never Glance 0)", () => {
    const img = mkImage({
      id: "i",
      size: 0,
      block_device_mapping: bdm("root", "data"),
    });
    const rows = buildInstanceSnapshotRows(
      [img],
      [mkSnap({ id: "root", size: 50 }), mkSnap({ id: "data", size: 500 })],
      "proj-1",
    );
    // representation stores raw imageSize (0) + backing; the size CELL sums
    expect(rows[0].backing.reduce((a, b) => a + (b.size ?? 0), 0)).toBe(550);
    expect(rows[0].imageSize).toBe(0);
  });

  it("restricts to project-owned images (owner === projectId)", () => {
    const rows = buildInstanceSnapshotRows(
      [mkImage({ id: "mine", owner: "proj-1" }), mkImage({ id: "theirs", owner: "proj-2" })],
      [],
      "proj-1",
    );
    expect(rows.map((r) => r.id)).toEqual(["mine"]);
  });

  describe("source instance name-join (best-effort Nova directory)", () => {
    it("resolves an image-backed snapshot's instance_uuid to its name", () => {
      const img = mkImage({ id: "i", instance_uuid: "srv-9" });
      const [row] = buildInstanceSnapshotRows(
        [img],
        [],
        "proj-1",
        new Map([["srv-9", "web-prod-01"]]),
      );
      expect(row.sourceInstanceId).toBe("srv-9");
      expect(row.sourceInstanceName).toBe("web-prod-01");
    });

    it("leaves the name null when the instance is absent from the directory (deleted)", () => {
      const img = mkImage({ id: "i", instance_uuid: "srv-gone" });
      const [row] = buildInstanceSnapshotRows([img], [], "proj-1", new Map());
      expect(row.sourceInstanceId).toBe("srv-gone");
      expect(row.sourceInstanceName).toBeNull();
    });

    it("leaves the name null when no directory is supplied (Nova unreachable)", () => {
      const img = mkImage({ id: "i", instance_uuid: "srv-9" });
      const [row] = buildInstanceSnapshotRows([img], [], "proj-1");
      expect(row.sourceInstanceName).toBeNull();
    });

    it("keeps the name null for a BFV snapshot (no instance_uuid) even if the directory has entries", () => {
      const img = mkImage({ id: "i", block_device_mapping: bdm("root") });
      const [row] = buildInstanceSnapshotRows(
        [img],
        [mkSnap({ id: "root", size: 20 })],
        "proj-1",
        new Map([["srv-9", "web-prod-01"]]),
      );
      expect(row.sourceInstanceId).toBeNull();
      expect(row.sourceInstanceName).toBeNull();
    });

    // Every mkSnap() below defaults created_at to 2026-07-01; these two
    // straddle it to drive `serverIdForSnapshot`'s time gate.
    const ATTACHED_BEFORE_SNAPSHOT = "2026-06-01T00:00:00Z";
    const ATTACHED_AFTER_SNAPSHOT = "2026-08-01T00:00:00Z";

    // Nova's boot-from-volume snapshot path never writes `instance_uuid`, so a
    // BFV row's Source Instance is resolved through its backing volume
    // snapshot's source volume instead (`serverIdForSnapshot`,
    // `_lib/snapshot-join.ts`) — provided the volume's current attachment
    // PREDATES the snapshot.
    it("resolves a BFV snapshot's source instance through its backing volume, when the attachment predates the snapshot", () => {
      const img = mkImage({ id: "i", block_device_mapping: bdm("root") });
      const [row] = buildInstanceSnapshotRows(
        [img],
        [mkSnap({ id: "root", size: 20, volume_id: "vol-1" })],
        "proj-1",
        new Map([["srv-9", "web-prod-01"]]),
        new Map([["vol-1", [{ serverId: "srv-9", attachedAt: ATTACHED_BEFORE_SNAPSHOT }]]]),
      );
      expect(row.sourceInstanceId).toBe("srv-9");
      expect(row.sourceInstanceName).toBe("web-prod-01");
    });

    it("leaves a BFV row's source instance null when the backing volume isn't attached to any known server", () => {
      const img = mkImage({ id: "i", block_device_mapping: bdm("root") });
      const [row] = buildInstanceSnapshotRows(
        [img],
        [mkSnap({ id: "root", size: 20, volume_id: "vol-1" })],
        "proj-1",
        new Map(),
        new Map([["vol-9", [{ serverId: "srv-9", attachedAt: ATTACHED_BEFORE_SNAPSHOT }]]]),
      );
      expect(row.sourceInstanceId).toBeNull();
      expect(row.sourceInstanceName).toBeNull();
    });

    // A volume that backed one server's snapshot is later detached and attached
    // to a DIFFERENT server (booting a new instance from an existing volume is a
    // first-class workflow). The new holder's attachment POSTDATES the snapshot,
    // so it must not claim it — never fabricate a Source Instance from whoever
    // holds the volume today.
    it("leaves a BFV row's source instance null when its backing volume was reattached to a different server AFTER the snapshot (volume moved)", () => {
      const img = mkImage({ id: "i", block_device_mapping: bdm("root") });
      const [row] = buildInstanceSnapshotRows(
        [img],
        [mkSnap({ id: "root", size: 20, volume_id: "vol-1" })],
        "proj-1",
        new Map([["srv-9", "web-prod-01"]]),
        new Map([["vol-1", [{ serverId: "srv-9", attachedAt: ATTACHED_AFTER_SNAPSHOT }]]]),
      );
      expect(row.sourceInstanceId).toBeNull();
      expect(row.sourceInstanceName).toBeNull();
    });

    it("leaves a BFV row's source instance null when the SAME server's current attachment postdates the snapshot (detached and reattached since)", () => {
      const img = mkImage({ id: "i", block_device_mapping: bdm("root") });
      const [row] = buildInstanceSnapshotRows(
        [img],
        [mkSnap({ id: "root", size: 20, volume_id: "vol-1" })],
        "proj-1",
        new Map([["srv-9", "web-prod-01"]]),
        new Map([["vol-1", [{ serverId: "srv-9", attachedAt: ATTACHED_AFTER_SNAPSHOT }]]]),
      );
      expect(row.sourceInstanceId).toBeNull();
    });

    // Multiattach: taking `attachments[0]` would name one of the two holders
    // while the instance detail page's Snapshots section lists the snapshot
    // under both. Nothing here can choose between them, so the cell stays the
    // honest blank.
    it("leaves a BFV row's source instance null when its backing volume is multiattached to two servers, both since before the snapshot", () => {
      const img = mkImage({ id: "i", block_device_mapping: bdm("root") });
      const [row] = buildInstanceSnapshotRows(
        [img],
        [mkSnap({ id: "root", size: 20, volume_id: "vol-1" })],
        "proj-1",
        new Map([
          ["srv-9", "web-prod-01"],
          ["srv-8", "web-prod-02"],
        ]),
        new Map([
          [
            "vol-1",
            [
              { serverId: "srv-9", attachedAt: ATTACHED_BEFORE_SNAPSHOT },
              { serverId: "srv-8", attachedAt: ATTACHED_BEFORE_SNAPSHOT },
            ],
          ],
        ]),
      );
      expect(row.sourceInstanceId).toBeNull();
      expect(row.sourceInstanceName).toBeNull();
    });
  });
});

describe("isCompoundDeleteEligible — bulk-delete skip gate", () => {
  const row = (over: Partial<InstanceSnapshotRow>): InstanceSnapshotRow => ({
    id: "i",
    name: "s",
    imageStatus: "active",
    imageSize: 1024,
    protected: false,
    created_at: "2026-07-01T00:00:00Z",
    sourceInstanceId: null,
    sourceInstanceName: null,
    backing: [],
    compoundStatus: "available",
    ...over,
  });

  it("is eligible for an available, unprotected compound", () => {
    expect(isCompoundDeleteEligible(row({ compoundStatus: "available" }))).toBe(
      true,
    );
  });

  it("SKIPS a protected compound (Glance 403s the delete)", () => {
    expect(isCompoundDeleteEligible(row({ protected: true }))).toBe(false);
  });

  it("SKIPS a mid-flight compound (creating / deleting)", () => {
    expect(isCompoundDeleteEligible(row({ compoundStatus: "creating" }))).toBe(
      false,
    );
    expect(isCompoundDeleteEligible(row({ compoundStatus: "deleting" }))).toBe(
      false,
    );
  });
});

/**
 * The `unknown` bucket shows the raw Glance status VERBATIM, never the
 * synthesized word "Unknown"; only a genuinely empty status falls back to it.
 */
describe("compoundStatusMeta", () => {
  it("shows the raw imageStatus verbatim for an unrecognized (unknown-bucket) status", () => {
    const meta = compoundStatusMeta({ compoundStatus: "unknown", imageStatus: "frobnicated" });
    expect(meta.label).toBe("frobnicated");
    expect(meta.kind).toBe("neutral");
  });

  it("falls back to the word 'Unknown' only when the image status is genuinely empty", () => {
    expect(compoundStatusMeta({ compoundStatus: "unknown", imageStatus: "" }).label).toBe("Unknown");
    expect(compoundStatusMeta({ compoundStatus: "unknown" }).label).toBe("Unknown");
  });

  it("keeps the mapped bucket labels untouched (available/creating/error/…)", () => {
    expect(compoundStatusMeta({ compoundStatus: "available", imageStatus: "active" }).label).toBe("Available");
    expect(compoundStatusMeta({ compoundStatus: "error", imageStatus: "killed" }).label).toBe("Error");
  });
});

/* ========================================================================= *
 * The row opens a View dialog, so the Name cell must be a real interactive
 * element (a focusable, keyboard-activatable button) — never link-coloured
 * text with only the row's invisible onClick behind it.
 * ========================================================================= */
describe("Instance Snapshots list — Name cell is a real interactive element", () => {
  const row = (over: Partial<InstanceSnapshotRow> = {}): InstanceSnapshotRow => ({
    id: "i",
    name: "web-01-snap",
    imageStatus: "active",
    imageSize: 1024,
    protected: false,
    created_at: "2026-07-01T00:00:00Z",
    sourceInstanceId: null,
    sourceInstanceName: null,
    backing: [],
    compoundStatus: "available",
    ...over,
  });

  function nameCell() {
    const col = instanceSnapshotsConfig.columns.find((c) => c.key === "name");
    if (!col?.cell) throw new Error("name column has no cell renderer");
    return col.cell;
  }

  it("renders a focusable <button> on the shared link treatment — never a plain span", () => {
    render(<table><tbody><tr>{nameCell()(row())}</tr></tbody></table>);
    const btn = screen.getByRole("button", { name: "web-01-snap" });
    expect(btn.tagName).toBe("BUTTON");
    // The button is the hover HOST; the name inside it is what gets underlined,
    // so the trailing protected-lock glyph never picks up a line of its own.
    expect(btn.className).toContain("cf-resource-link-host");
    // No native title: `View <name>` only repeated the label already on screen.
    expect(btn).not.toHaveAttribute("title");
  });

  it("keeps the protected-file-lock marker as a sibling inside the button", () => {
    render(<table><tbody><tr>{nameCell()(row({ protected: true }))}</tr></tbody></table>);
    const btn = screen.getByRole("button", { name: "web-01-snap" });
    expect(btn.querySelector("svg")).not.toBeNull();
  });
});
