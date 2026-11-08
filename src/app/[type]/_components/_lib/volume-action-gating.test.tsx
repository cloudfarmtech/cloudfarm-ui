/**
 * volume-action-gating.test.tsx — unit tests for the pure Volume action gate,
 * focused on Cancel transfer while `awaiting-transfer`.
 *
 * The invariant: `cancel-transfer` is the SOLE enabled action while a transfer
 * is pending. `awaiting-transfer` is itself a Cinder progress status — every
 * other action is disabled there — so `eligible()` must special-case
 * `cancel-transfer` BEFORE its progress early-return, and disable it everywhere
 * else. Pure function, no React, no network.
 */

import { describe, it, expect } from "vitest";

import {
  eligible,
  isProgress,
  menuReason,
  reason,
  type VolumeActionKey,
  type VolumeFacts,
} from "./volume-action-gating";

function facts(over: Partial<VolumeFacts> = {}): VolumeFacts {
  return {
    name: "data-prod-01",
    size: 100,
    status: "available",
    attached: false,
    bootable: false,
    hasSnapshots: false,
    attachments: [],
    ...over,
  };
}

// Every action key except the one under test, so we can assert "sole enabled".
const ALL_KEYS: VolumeActionKey[] = [
  "edit", "snapshot", "backup", "image", "clone", "revert", "attach", "detach",
  "extend", "retype", "bootable", "transfer", "cancel-transfer", "delete",
  "resetstatus", "migrate", "forcedelete",
];

describe("eligible — cancel-transfer", () => {
  it("awaiting-transfer is a progress status (which disables every ordinary action)", () => {
    expect(isProgress("awaiting-transfer")).toBe(true);
  });

  it("cancel-transfer is eligible ONLY while awaiting-transfer", () => {
    expect(eligible("cancel-transfer", facts({ status: "awaiting-transfer" }))).toBe(true);
    for (const st of ["available", "in-use", "creating", "error", "detaching"]) {
      expect(eligible("cancel-transfer", facts({ status: st }))).toBe(false);
    }
  });

  it("cancel-transfer is the SOLE enabled action while awaiting-transfer — every other action is disabled", () => {
    const v = facts({ status: "awaiting-transfer" });
    const enabled = ALL_KEYS.filter((k) => eligible(k, v));
    expect(enabled).toEqual(["cancel-transfer"]);
  });

  it("does not leak into a normal status — Cancel transfer is disabled on an available volume, where the ordinary actions are enabled", () => {
    const v = facts({ status: "available" });
    expect(eligible("cancel-transfer", v)).toBe(false);
    // sanity: the ordinary happy-path actions ARE enabled on `available`
    expect(eligible("attach", v)).toBe(true);
    expect(eligible("delete", v)).toBe(true);
  });
});

describe("eligible/reason — detach guards the boot (root device) volume", () => {
  it("a bootable+attached volume (the instance's root device) is NOT eligible for detach — Nova 400s 'Cannot detach a root device volume'", () => {
    const v = facts({ status: "in-use", attached: true, bootable: true });
    expect(eligible("detach", v)).toBe(false);
    expect(reason("detach", v)).toBe("boot volume");
  });

  it("the row-menu hint surfaces the boot-volume reason (MENU_KEEP_REASONS allowlist)", () => {
    const v = facts({ status: "in-use", attached: true, bootable: true });
    expect(menuReason("detach", v)).toBe("boot volume");
  });

  it("a non-bootable attached volume is still eligible for detach — the guard is scoped to bootable+attached only", () => {
    const v = facts({ status: "in-use", attached: true, bootable: false });
    expect(eligible("detach", v)).toBe(true);
  });
});
