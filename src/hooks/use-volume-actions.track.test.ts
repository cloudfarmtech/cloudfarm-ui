/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import type { Volume } from "@/lib/openstack/cinder";
import {
  isTracked,
  volumeActionMessages,
  pollSpecFor,
  isVolumeReady,
  specFault,
  volumeFault,
  isChildReady,
  childFault,
  type VolumeActionInput,
} from "./use-volume-actions";

const vol = (patch: Partial<Volume>): Volume =>
  ({
    id: "v1",
    name: "vol-014",
    status: "available",
    size: 100,
    attachments: [],
    ...patch,
  } as Volume);

const input = (key: VolumeActionInput["key"], extra?: Partial<VolumeActionInput>): VolumeActionInput => ({
  key,
  volumeId: "v1",
  facts: { name: "vol-014", size: 100, status: "available", attached: false, bootable: false, hasSnapshots: false, attachments: [] },
  values: {},
  ...extra,
});

describe("volume action tracking — which actions are tracked", () => {
  it("tracks the async/transitioning actions", () => {
    for (const k of ["detach", "attach", "extend", "retype", "revert", "backup", "image", "snapshot", "migrate", "delete", "forcedelete"] as const) {
      expect(isTracked(k)).toBe(true);
    }
  });

  it("does NOT track the instant / special actions", () => {
    for (const k of ["edit", "bootable", "resetstatus", "transfer", "clone"] as const) {
      expect(isTracked(k)).toBe(false);
    }
  });
});

describe("volumeActionMessages — lifecycle copy (centralised grammar)", () => {
  it("builds pending (gerund) + success (past) + failure titles with the grammar", () => {
    expect(volumeActionMessages("detach", "vol-014")).toEqual({
      pending: "Detaching Volume vol-014",
      success: "Detached Volume vol-014",
      failure: "Failed to detach Volume vol-014",
    });
  });

  it("attach → Attaching/Attached Volume {n}", () => {
    expect(volumeActionMessages("attach", "vol-014")).toEqual({
      pending: "Attaching Volume vol-014",
      success: "Attached Volume vol-014",
      failure: "Failed to attach Volume vol-014",
    });
  });

  it("extend → Extending/Extended Volume {n}", () => {
    expect(volumeActionMessages("extend", "vol-014")).toEqual({
      pending: "Extending Volume vol-014",
      success: "Extended Volume vol-014",
      failure: "Failed to extend Volume vol-014",
    });
  });

  it("retype → property edit on Type ('Changing Type on Volume {n}')", () => {
    expect(volumeActionMessages("retype", "vol-014")).toEqual({
      pending: "Changing Type on Volume vol-014",
      success: "Changed Type on Volume vol-014",
      failure: "Failed to change Type on Volume vol-014",
    });
  });

  it("revert → Reverting/Reverted Volume {n}", () => {
    expect(volumeActionMessages("revert", "vol-014")).toEqual({
      pending: "Reverting Volume vol-014",
      success: "Reverted Volume vol-014",
      failure: "Failed to revert Volume vol-014",
    });
  });

  it("backup → derives a Volume Backup OF the Volume", () => {
    expect(volumeActionMessages("backup", "vol-014")).toEqual({
      pending: "Creating Volume Backup of Volume vol-014",
      success: "Created Volume Backup of Volume vol-014",
      failure: "Failed to create Volume Backup of Volume vol-014",
    });
  });

  it("image → derives an Image OF the Volume", () => {
    expect(volumeActionMessages("image", "vol-014")).toEqual({
      pending: "Creating Image of Volume vol-014",
      success: "Created Image of Volume vol-014",
      failure: "Failed to create Image of Volume vol-014",
    });
  });

  it("snapshot → derives a Volume Snapshot OF the Volume", () => {
    expect(volumeActionMessages("snapshot", "vol-014")).toEqual({
      pending: "Creating Volume Snapshot of Volume vol-014",
      success: "Created Volume Snapshot of Volume vol-014",
      failure: "Failed to create Volume Snapshot of Volume vol-014",
    });
  });

  it("migrate → Migrating/Migrated Volume {n}", () => {
    expect(volumeActionMessages("migrate", "vol-014")).toEqual({
      pending: "Migrating Volume vol-014",
      success: "Migrated Volume vol-014",
      failure: "Failed to migrate Volume vol-014",
    });
  });

  it("delete → Deleting/Deleted Volume {n}", () => {
    expect(volumeActionMessages("delete", "vol-014")).toEqual({
      pending: "Deleting Volume vol-014",
      success: "Deleted Volume vol-014",
      failure: "Failed to delete Volume vol-014",
    });
  });

  it("forcedelete → Force deleting/Force deleted Volume {n}", () => {
    expect(volumeActionMessages("forcedelete", "vol-014")).toEqual({
      pending: "Force deleting Volume vol-014",
      success: "Force deleted Volume vol-014",
      failure: "Failed to force delete Volume vol-014",
    });
  });

  it("returns null for an untracked action", () => {
    expect(volumeActionMessages("edit", "vol-014")).toBeNull();
  });
});

describe("pollSpecFor — what 'ready' means per action", () => {
  // detach fully detaches → volume returns to `available` (safer single signal
  // than attachments==[], which can be momentarily empty mid-`detaching`).
  it("detach → available", () => expect(pollSpecFor(input("detach"))).toEqual({ kind: "available" }));
  it("attach → in-use", () => expect(pollSpecFor(input("attach"))).toEqual({ kind: "inUse" }));
  // retype/revert/backup/image/migrate return to the PRIOR status (available OR
  // in-use for an attached volume) → `settled`.
  // Retype settles back to available/in-use even when the requested type was
  // never applied, so its spec carries the type the poll must actually observe.
  it("retype → settled ON THE REQUESTED TYPE, carrying both rollback gates", () =>
    expect(
      pollSpecFor(input("retype", { values: { vtype: "Boost", policy: "never" } })),
    ).toEqual({
      kind: "settledType",
      volumeType: "Boost",
      policy: "never",
      hasSnapshots: false,
    }));
  it("migrate → settled", () => expect(pollSpecFor(input("migrate"))).toEqual({ kind: "settled" }));
  it("delete → gone", () => expect(pollSpecFor(input("delete"))).toEqual({ kind: "gone" }));
  // extend of an ATTACHED volume settles to in-use, not available.
  it("extend → settled with the requested min size", () =>
    expect(pollSpecFor(input("extend", { values: { size: 200 } }))).toEqual({ kind: "settledSize", minSize: 200 }));
  // snapshot / backup / image do not poll the SOURCE volume — they poll the
  // CHILD resource to a real terminal state (the childPoll path in submit). Their
  // volume-side spec is therefore null.
  it("snapshot → no volume poll (polls the child snapshot)", () => expect(pollSpecFor(input("snapshot"))).toBeNull());
  it("backup → no volume poll (polls the child backup)", () => expect(pollSpecFor(input("backup"))).toBeNull());
  it("image → no volume poll (polls the child Glance image)", () => expect(pollSpecFor(input("image"))).toBeNull());
  it("untracked → no poll", () => expect(pollSpecFor(input("edit"))).toBeNull());
});

describe("settledType — a retype is only done when the TYPE changed", () => {
  const spec = { kind: "settledType", volumeType: "Boost" } as const;

  it("is ready once the volume settles on the requested type", () => {
    expect(isVolumeReady(spec, vol({ status: "available", volume_type: "Boost" }))).toBe(true);
    expect(isVolumeReady(spec, vol({ status: "in-use", volume_type: "Boost" }))).toBe(true);
  });

  it("is NOT ready while still retyping, even on the requested type", () => {
    expect(isVolumeReady(spec, vol({ status: "retyping", volume_type: "Boost" }))).toBe(false);
  });

  // The silent no-op this spec exists for: Cinder returns 202, runs the volume
  // through `retyping` → `available`, and leaves the ORIGINAL type in place.
  it("is NOT ready when the volume settles on the original type", () => {
    expect(isVolumeReady(spec, vol({ status: "available", volume_type: "Max" }))).toBe(false);
  });

  it("reports the settled-but-unchanged retype as a terminal failure", () => {
    const fault = specFault(spec, vol({ status: "available", volume_type: "Max" }), true);
    expect(fault).toBeTruthy();
    expect(String(fault)).toContain("Max");
  });

  // Cinder has TWO independent silent-rollback gates. The failure has to name
  // the one that actually applied — sending an operator to delete snapshots
  // when the policy was the blocker is work that changes nothing.
  describe("names the gate that rejected it", () => {
    const settledOnOldType = vol({ status: "available", volume_type: "Max" });

    // `never` is checked FIRST and does not consult snapshots at all.
    it("blames the migration policy when it was set to Never", () => {
      const fault = specFault(
        { kind: "settledType", volumeType: "Boost", policy: "never", hasSnapshots: false },
        settledOnOldType,
        true,
      );
      expect(String(fault)).toContain("Never");
      expect(String(fault)).toContain("On demand");
      expect(String(fault)).not.toContain("snapshot");
    });

    it("still blames the policy when Never AND snapshots both apply", () => {
      const fault = specFault(
        { kind: "settledType", volumeType: "Boost", policy: "never", hasSnapshots: true },
        settledOnOldType,
        true,
      );
      expect(String(fault)).toContain("Never");
      expect(String(fault)).not.toContain("snapshot");
    });

    it("blames the snapshots on the on-demand path", () => {
      const fault = specFault(
        { kind: "settledType", volumeType: "Boost", policy: "on-demand", hasSnapshots: true },
        settledOnOldType,
        true,
      );
      expect(String(fault)).toContain("snapshots");
      expect(String(fault)).not.toContain("Never");
    });

    // Rolled back for a reason the client cannot see — claim nothing.
    it("claims no cause when neither gate explains it", () => {
      const fault = specFault(
        { kind: "settledType", volumeType: "Boost", policy: "on-demand", hasSnapshots: false },
        settledOnOldType,
        true,
      );
      expect(String(fault)).toContain("rolled back");
      expect(String(fault)).not.toContain("snapshot");
      expect(String(fault)).not.toContain("Never");
    });
  });

  // Cinder has not necessarily flipped the volume to `retyping` by the first
  // read; an unchanged type there means "not started", not "failed".
  it("does NOT fault before the volume has been seen mid-operation", () => {
    expect(specFault(spec, vol({ status: "available", volume_type: "Max" }), false)).toBe(false);
  });

  it("does not fault while the retype is still running, or once it succeeded", () => {
    expect(specFault(spec, vol({ status: "retyping", volume_type: "Max" }), true)).toBe(false);
    expect(specFault(spec, vol({ status: "available", volume_type: "Boost" }), true)).toBe(false);
  });

  it("never fires for other specs", () => {
    expect(specFault({ kind: "settled" }, vol({ status: "available" }), true)).toBe(false);
    expect(specFault({ kind: "available" }, vol({ status: "available" }), true)).toBe(false);
  });
});

describe("isChildReady — child-resource readiness per kind", () => {
  it("snapshot ready at `available` only", () => {
    expect(isChildReady("snapshot", { status: "available" })).toBe(true);
    expect(isChildReady("snapshot", { status: "creating" })).toBe(false);
    expect(isChildReady("snapshot", { status: "error" })).toBe(false);
  });
  it("backup ready at `available` only", () => {
    expect(isChildReady("backup", { status: "available" })).toBe(true);
    expect(isChildReady("backup", { status: "creating" })).toBe(false);
    expect(isChildReady("backup", { status: "error" })).toBe(false);
  });
  it("image (Glance) ready at `active` only", () => {
    expect(isChildReady("image", { status: "active" })).toBe(true);
    expect(isChildReady("image", { status: "saving" })).toBe(false);
    expect(isChildReady("image", { status: "queued" })).toBe(false);
    expect(isChildReady("image", { status: "killed" })).toBe(false);
  });
});

describe("childFault — child-resource terminal failure per kind", () => {
  it("snapshot → error / error_deleting are terminal", () => {
    expect(childFault("snapshot", { status: "error" })).toBeTruthy();
    expect(childFault("snapshot", { status: "error_deleting" })).toBeTruthy();
    expect(childFault("snapshot", { status: "available" })).toBe(false);
    expect(childFault("snapshot", { status: "creating" })).toBe(false);
  });
  it("backup → error is terminal", () => {
    expect(childFault("backup", { status: "error" })).toBeTruthy();
    expect(childFault("backup", { status: "available" })).toBe(false);
    expect(childFault("backup", { status: "creating" })).toBe(false);
  });
  it("image → killed / deleted are terminal", () => {
    expect(childFault("image", { status: "killed" })).toBeTruthy();
    expect(childFault("image", { status: "deleted" })).toBeTruthy();
    expect(childFault("image", { status: "active" })).toBe(false);
    expect(childFault("image", { status: "saving" })).toBe(false);
  });
});

describe("isVolumeReady — readiness predicate against a Cinder read", () => {
  it("available", () => {
    expect(isVolumeReady({ kind: "available" }, vol({ status: "available" }))).toBe(true);
    expect(isVolumeReady({ kind: "available" }, vol({ status: "detaching" }))).toBe(false);
  });
  it("inUse", () => {
    expect(isVolumeReady({ kind: "inUse" }, vol({ status: "in-use" }))).toBe(true);
    expect(isVolumeReady({ kind: "inUse" }, vol({ status: "attaching" }))).toBe(false);
  });
  it("settled = available OR in-use (attached resource returns to in-use)", () => {
    expect(isVolumeReady({ kind: "settled" }, vol({ status: "available" }))).toBe(true);
    expect(isVolumeReady({ kind: "settled" }, vol({ status: "in-use" }))).toBe(true);
    expect(isVolumeReady({ kind: "settled" }, vol({ status: "retyping" }))).toBe(false);
  });
  it("settledSize — settles for an ATTACHED (in-use) volume too", () => {
    expect(isVolumeReady({ kind: "settledSize", minSize: 200 }, vol({ status: "available", size: 200 }))).toBe(true);
    expect(isVolumeReady({ kind: "settledSize", minSize: 200 }, vol({ status: "in-use", size: 200 }))).toBe(true);
    expect(isVolumeReady({ kind: "settledSize", minSize: 200 }, vol({ status: "available", size: 100 }))).toBe(false);
    expect(isVolumeReady({ kind: "settledSize", minSize: 200 }, vol({ status: "extending", size: 200 }))).toBe(false);
  });
  it("gone is never ready on a successful read", () => {
    expect(isVolumeReady({ kind: "gone" }, vol({ status: "deleting" }))).toBe(false);
  });
});

describe("volumeFault — terminal-failure detection", () => {
  it("flags error / error_* statuses with a message", () => {
    expect(volumeFault(vol({ status: "error" }))).toBeTruthy();
    expect(volumeFault(vol({ status: "error_extending" }))).toBeTruthy();
    expect(volumeFault(vol({ status: "error_deleting" }))).toBeTruthy();
  });
  it("returns false for healthy statuses", () => {
    expect(volumeFault(vol({ status: "available" }))).toBe(false);
    expect(volumeFault(vol({ status: "creating" }))).toBe(false);
  });
});
