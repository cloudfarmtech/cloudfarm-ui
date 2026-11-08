import { describe, expect, it } from "vitest";

import { serverIdForSnapshot, snapshotsForServer } from "./snapshot-join";

const IMAGE_BACKED = { id: "img-1", name: "web-snap", instance_uuid: "srv-1" };
const BFV = {
  id: "img-2",
  name: "bfv-snap",
  block_device_mapping: JSON.stringify([
    { boot_index: 0, source_type: "snapshot", snapshot_id: "snap-1" },
  ]),
};
const SNAPSHOT_CREATED = "2025-06-01T00:00:00Z";
const SNAPSHOTS = [
  { id: "snap-1", volume_id: "vol-1", created_at: SNAPSHOT_CREATED },
];
/** Attached to the server well BEFORE the snapshot was taken — the only
 *  provable case: the volume was already there when the snapshot happened. */
const ATTACHED_BEFORE = "2025-05-01T00:00:00Z";
/** Attached (or reattached) AFTER the snapshot — cannot be the source of that
 *  snapshot no matter which server holds it now. */
const ATTACHED_AFTER = "2025-07-01T00:00:00Z";

describe("snapshotsForServer", () => {
  it("finds an image-backed snapshot by instance_uuid", () => {
    const rows = snapshotsForServer({
      images: [IMAGE_BACKED], cinderSnapshots: [], serverId: "srv-1", serverVolumes: [],
    });
    expect(rows.map((i) => i.id)).toEqual(["img-1"]);
  });

  it("finds a boot-from-volume snapshot through its backing snapshot, when the attachment predates it", () => {
    const rows = snapshotsForServer({
      images: [BFV], cinderSnapshots: SNAPSHOTS, serverId: "srv-1",
      serverVolumes: [{ id: "vol-1", attachedAt: ATTACHED_BEFORE }],
    });
    expect(rows.map((i) => i.id)).toEqual(["img-2"]);
  });

  it("does not claim a snapshot whose source volume belongs elsewhere", () => {
    const rows = snapshotsForServer({
      images: [BFV], cinderSnapshots: SNAPSHOTS, serverId: "srv-1",
      serverVolumes: [{ id: "vol-9", attachedAt: ATTACHED_BEFORE }],
    });
    expect(rows).toEqual([]);
  });

  it("misses honestly when the source volume is gone", () => {
    const rows = snapshotsForServer({
      images: [BFV], cinderSnapshots: [], serverId: "srv-1",
      serverVolumes: [{ id: "vol-1", attachedAt: ATTACHED_BEFORE }],
    });
    expect(rows).toEqual([]);
  });

  it("returns each image once when both paths match", () => {
    const both = { ...BFV, instance_uuid: "srv-1" };
    const rows = snapshotsForServer({
      images: [both], cinderSnapshots: SNAPSHOTS, serverId: "srv-1",
      serverVolumes: [{ id: "vol-1", attachedAt: ATTACHED_BEFORE }],
    });
    expect(rows).toHaveLength(1);
  });

  // vol-1 backed srv-1's snapshot, was later detached, and is now attached to
  // srv-2 — a first-class "boot a new instance from an existing volume"
  // workflow. srv-2's attachment POSTDATES the snapshot, so srv-2 must not
  // claim it.
  it("does not claim a snapshot through a volume reattached to it AFTER the snapshot was taken (volume moved to another server)", () => {
    const rows = snapshotsForServer({
      images: [BFV], cinderSnapshots: SNAPSHOTS, serverId: "srv-2",
      serverVolumes: [{ id: "vol-1", attachedAt: ATTACHED_AFTER }],
    });
    expect(rows).toEqual([]);
  });

  it("does not claim a snapshot when the SAME server's current attachment postdates it (detached and reattached since)", () => {
    const rows = snapshotsForServer({
      images: [BFV], cinderSnapshots: SNAPSHOTS, serverId: "srv-1",
      serverVolumes: [{ id: "vol-1", attachedAt: ATTACHED_AFTER }],
    });
    expect(rows).toEqual([]);
  });

  it("misses honestly when the attachment time is unknown (never fabricates without proof)", () => {
    const rows = snapshotsForServer({
      images: [BFV], cinderSnapshots: SNAPSHOTS, serverId: "srv-1",
      serverVolumes: [{ id: "vol-1" }],
    });
    expect(rows).toEqual([]);
  });
});

describe("serverIdForSnapshot", () => {
  it("resolves an image-backed snapshot via instance_uuid", () => {
    const id = serverIdForSnapshot({
      image: IMAGE_BACKED,
      cinderSnapshots: [],
      volumeServerIds: new Map(),
    });
    expect(id).toBe("srv-1");
  });

  it("resolves a boot-from-volume snapshot via its backing volume's server, when the attachment predates it", () => {
    const id = serverIdForSnapshot({
      image: BFV,
      cinderSnapshots: SNAPSHOTS,
      volumeServerIds: new Map([["vol-1", [{ serverId: "srv-1", attachedAt: ATTACHED_BEFORE }]]]),
    });
    expect(id).toBe("srv-1");
  });

  it("returns null when the source volume isn't attached to any known server", () => {
    const id = serverIdForSnapshot({
      image: BFV,
      cinderSnapshots: SNAPSHOTS,
      volumeServerIds: new Map([["vol-9", [{ serverId: "srv-9", attachedAt: ATTACHED_BEFORE }]]]),
    });
    expect(id).toBeNull();
  });

  it("returns null when the source volume is gone (never fabricates a link)", () => {
    const id = serverIdForSnapshot({
      image: BFV,
      cinderSnapshots: [],
      volumeServerIds: new Map([["vol-1", [{ serverId: "srv-1", attachedAt: ATTACHED_BEFORE }]]]),
    });
    expect(id).toBeNull();
  });

  it("prefers instance_uuid over the backing chain when both are present", () => {
    const both = { ...BFV, instance_uuid: "srv-direct" };
    const id = serverIdForSnapshot({
      image: both,
      cinderSnapshots: SNAPSHOTS,
      volumeServerIds: new Map([["vol-1", [{ serverId: "srv-other", attachedAt: ATTACHED_BEFORE }]]]),
    });
    expect(id).toBe("srv-direct");
  });

  // vol-1 backed srv-1's snapshot, then moved to srv-2 — srv-2's attachment
  // postdates the snapshot, so srv-2 must not be returned as the source.
  it("returns null when the volume was reattached to a different server after the snapshot (volume moved)", () => {
    const id = serverIdForSnapshot({
      image: BFV,
      cinderSnapshots: SNAPSHOTS,
      volumeServerIds: new Map([["vol-1", [{ serverId: "srv-2", attachedAt: ATTACHED_AFTER }]]]),
    });
    expect(id).toBeNull();
  });

  it("returns null when the SAME server's current attachment postdates the snapshot (detached and reattached since)", () => {
    const id = serverIdForSnapshot({
      image: BFV,
      cinderSnapshots: SNAPSHOTS,
      volumeServerIds: new Map([["vol-1", [{ serverId: "srv-1", attachedAt: ATTACHED_AFTER }]]]),
    });
    expect(id).toBeNull();
  });

  it("returns null when the attachment time is unknown (never fabricates without proof)", () => {
    const id = serverIdForSnapshot({
      image: BFV,
      cinderSnapshots: SNAPSHOTS,
      volumeServerIds: new Map([["vol-1", [{ serverId: "srv-1" }]]]),
    });
    expect(id).toBeNull();
  });

  // Multiattach: the volume is bound to srv-1 AND srv-2 at once, both since
  // before the snapshot. Naming whichever attachment came first would
  // disagree with the instance detail page's Snapshots section, which lists
  // the snapshot under BOTH. There is no basis here for choosing between them,
  // so this column says nothing.
  it("returns null when a multiattach volume has SEVERAL servers attached since before the snapshot", () => {
    const id = serverIdForSnapshot({
      image: BFV,
      cinderSnapshots: SNAPSHOTS,
      volumeServerIds: new Map([
        [
          "vol-1",
          [
            { serverId: "srv-1", attachedAt: ATTACHED_BEFORE },
            { serverId: "srv-2", attachedAt: ATTACHED_BEFORE },
          ],
        ],
      ]),
    });
    expect(id).toBeNull();
  });

  // Still resolves when only one of the several attachments passes the time
  // gate — the second server picked the volume up after the fact, which is
  // exactly what the gate exists to reject, not an ambiguity.
  it("resolves the one attachment that predates the snapshot, ignoring a later multiattach peer", () => {
    const id = serverIdForSnapshot({
      image: BFV,
      cinderSnapshots: SNAPSHOTS,
      volumeServerIds: new Map([
        [
          "vol-1",
          [
            { serverId: "srv-2", attachedAt: ATTACHED_AFTER },
            { serverId: "srv-1", attachedAt: ATTACHED_BEFORE },
          ],
        ],
      ]),
    });
    expect(id).toBe("srv-1");
  });

  // The first attachment in Cinder's list is not privileged: the same fixture
  // in the other order resolves the same way.
  it("does not privilege attachments[0] — the gate decides, whatever the order", () => {
    const id = serverIdForSnapshot({
      image: BFV,
      cinderSnapshots: SNAPSHOTS,
      volumeServerIds: new Map([
        [
          "vol-1",
          [
            { serverId: "srv-1", attachedAt: ATTACHED_BEFORE },
            { serverId: "srv-2", attachedAt: ATTACHED_AFTER },
          ],
        ],
      ]),
    });
    expect(id).toBe("srv-1");
  });
});
