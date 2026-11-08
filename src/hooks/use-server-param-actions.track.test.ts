/**
 * @vitest-environment node
 */
/**
 * use-server-param-actions.track.test.ts — notification-lifecycle unit
 * tests for the PURE tracked-toast copy behind the parameter-collecting instance
 * actions. No React, no network — just the message descriptor.
 *
 * Resize settles at VERIFY_RESIZE, NOT done. The TITLE follows the uniform
 * "<Verb[state]> Instance <name>" pattern ("Resized Instance web-1"); the
 * free-form description line carries the truth — `successDesc` holds the
 * "confirm or revert" note.
 */

import { describe, it, expect } from "vitest";

import {
  PARAM_TRACK,
  paramActionMessages,
  type ParamActionKey,
} from "./use-server-param-actions";

const ALL: ParamActionKey[] = [
  "resize",
  "confirmResize",
  "revertResize",
  "rescue",
  "unrescue",
  "rebuild",
  "snapshot",
  "attachInterface",
  "attachVolume",
  "attachFloatingIp",
  "manageSecurityGroups",
  "setTags",
  "updateDescription",
  "detachVolume",
  "detachInterface",
  "disassociateFloatingIp",
  "deleteSnapshot",
];

describe("PARAM_TRACK — every parameter action carries a grammar spec", () => {
  it("has a spec for every action", () => {
    for (const k of ALL) {
      expect(PARAM_TRACK[k]).toBeTruthy();
      expect(typeof PARAM_TRACK[k].kind).toBe("string");
      expect(PARAM_TRACK[k].verb).toBeTruthy();
    }
  });
});

describe("paramActionMessages — grammar title across pending/success/error", () => {
  it("resize title is past-tense; 'confirm or revert' lives on the description", () => {
    const m = paramActionMessages("resize", "web-prod-01");
    expect(m.pending).toBe("Resizing Instance web-prod-01");
    expect(m.success).toBe("Resized Instance web-prod-01");
    expect(m.failure).toBe("Failed to resize Instance web-prod-01");
    expect(m.successDesc?.toLowerCase()).toContain("confirm");
  });

  it("confirm / revert resize are property edits on the instance", () => {
    expect(paramActionMessages("confirmResize", "web-prod-01").success).toBe(
      "Confirmed Resize on Instance web-prod-01",
    );
    expect(paramActionMessages("revertResize", "web-prod-01").success).toBe(
      "Reverted Resize on Instance web-prod-01",
    );
  });

  it("snapshot derives from the instance with the 'of' connector, ending ACCEPTED", () => {
    const m = paramActionMessages("snapshot", "web-prod-01");
    expect(m.pending).toBe("Creating Instance Snapshot of Instance web-prod-01");
    // Nova 202s while the Glance image is still queued, so the terminal title
    // reports acceptance and the op lands in the store's `accepted` state.
    expect(m.success).toBe("Instance Snapshot is being created of Instance web-prod-01");
    expect(m.accepted).toBe(true);
  });

  it("attach / detach name the instance as the target (to / from)", () => {
    expect(paramActionMessages("attachVolume", "web-prod-01").success).toBe(
      "Attached Volume to Instance web-prod-01",
    );
    expect(paramActionMessages("detachInterface", "web-prod-01").success).toBe(
      "Removed Interface from Instance web-prod-01",
    );
    expect(paramActionMessages("disassociateFloatingIp", "web-prod-01").pending).toBe(
      "Disassociating Floating IP from Instance web-prod-01",
    );
  });

  it("rebuild (single) / tags (property edit)", () => {
    expect(paramActionMessages("rebuild", "web-prod-01").success).toBe("Rebuilt Instance web-prod-01");
    expect(paramActionMessages("setTags", "web-prod-01").success).toBe(
      "Edited Tags on Instance web-prod-01",
    );
  });

  it("deleteSnapshot drops the target (no instance/snapshot name to show)", () => {
    const m = paramActionMessages("deleteSnapshot", "web-prod-01");
    expect(m.pending).toBe("Deleting Instance Snapshot");
    expect(m.success).toBe("Deleted Instance Snapshot");
    expect(m.failure).toBe("Failed to delete Instance Snapshot");
  });
});
