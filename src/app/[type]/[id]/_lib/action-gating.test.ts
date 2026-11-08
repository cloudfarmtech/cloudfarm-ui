/**
 * @vitest-environment node
 */
/**
 * action-gating.test.ts — unit tests for the action-gating matrix behind the
 * Instance detail action bar.
 *
 * The availability table below is asserted column-by-column.
 *
 * `actionGate` is pure: `{ status, locked } -> Record<ActionName, {enabled, reason}>`.
 * No React, no fetch.
 */

import { describe, it, expect } from "vitest";

import { actionGate, vncConsoleGate, type ActionName } from "./action-gating";
import type { ServerStatusKey } from "../_components/server-detail-view";

const LOCK_REASON = "Unlock the instance before continuing";

function gate(status: ServerStatusKey, locked = false) {
  const m = actionGate({ status, locked });
  return {
    on: (a: ActionName) => m[a].enabled === true,
    reasonOf: (a: ActionName) => m[a].reason,
    raw: m,
  };
}

/* ----------------------------------------------------------------------- *
 * The availability matrix — one row per status bucket (locked:false). `true` =
 * enabled control. Stop is enabled in Running AND Error; Shelve is enabled in
 * Running/Off/Shelved/Paused/Suspended; Delete is disabled only while
 * transitioning.
 * ----------------------------------------------------------------------- */

type Row = Partial<Record<ActionName, boolean>>;

const DESIGN_MATRIX: Record<ServerStatusKey, Row> = {
  running: {
    stop: true, start: false, rebootSoft: true, rebootHard: true,
    pause: true, unpause: false, suspend: true, resume: false,
    shelve: true, unshelve: false, lock: true, unlock: true,
    delete: true, manageSecurityGroups: true, modifyTags: true,
  },
  off: {
    stop: false, start: true, rebootSoft: false, rebootHard: false,
    pause: false, unpause: false, suspend: false, resume: false,
    shelve: true, unshelve: false, lock: true, unlock: true,
    delete: true, manageSecurityGroups: true, modifyTags: true,
  },
  paused: {
    stop: false, start: false, rebootSoft: false, rebootHard: false,
    pause: false, unpause: true, suspend: false, resume: false,
    shelve: true, unshelve: false, lock: true, unlock: true,
    delete: true, manageSecurityGroups: true, modifyTags: true,
  },
  suspended: {
    stop: false, start: false, rebootSoft: false, rebootHard: false,
    pause: false, unpause: false, suspend: false, resume: true,
    shelve: true, unshelve: false, lock: true, unlock: true,
    delete: true, manageSecurityGroups: true, modifyTags: true,
  },
  shelved: {
    stop: false, start: false, rebootSoft: false, rebootHard: false,
    pause: false, unpause: false, suspend: false, resume: false,
    shelve: true, unshelve: true, lock: true, unlock: true,
    delete: true, manageSecurityGroups: true, modifyTags: true,
  },
  transitioning: {
    stop: false, start: false, rebootSoft: false, rebootHard: false,
    pause: false, unpause: false, suspend: false, resume: false,
    shelve: false, unshelve: false, lock: true, unlock: true,
    delete: false, manageSecurityGroups: true, modifyTags: true,
  },
  "action-required": {
    stop: false, start: false, rebootSoft: false, rebootHard: false,
    pause: false, unpause: false, suspend: false, resume: false,
    shelve: false, unshelve: false, lock: true, unlock: true,
    delete: true, manageSecurityGroups: true, modifyTags: true,
  },
  error: {
    stop: true, start: false, rebootSoft: false, rebootHard: false,
    pause: false, unpause: false, suspend: false, resume: false,
    shelve: false, unshelve: false, lock: true, unlock: true,
    delete: true, manageSecurityGroups: true, modifyTags: true,
  },
};

const ALL_STATUSES = Object.keys(DESIGN_MATRIX) as ServerStatusKey[];

describe("actionGate — action-availability matrix (unlocked)", () => {
  for (const status of ALL_STATUSES) {
    describe(`status: ${status}`, () => {
      const row = DESIGN_MATRIX[status];
      for (const [action, expected] of Object.entries(row) as [ActionName, boolean][]) {
        it(`${action} is ${expected ? "enabled" : "disabled"}`, () => {
          expect(gate(status).on(action)).toBe(expected);
        });
      }

      it("every disabled control carries a reason; every enabled one carries none", () => {
        const m = actionGate({ status, locked: false });
        for (const action of Object.keys(row) as ActionName[]) {
          const g = m[action];
          if (g.enabled) {
            expect(g.reason).toBeUndefined();
          } else {
            expect(typeof g.reason).toBe("string");
            expect((g.reason as string).length).toBeGreaterThan(0);
          }
        }
      });
    });
  }
});

/* ----------------------------------------------------------------------- *
 * Stop is enabled in Running AND Error (force a stuck instance off).
 * ----------------------------------------------------------------------- */

describe("actionGate — Stop is enabled in Running and Error", () => {
  it("stop enabled iff running || error", () => {
    for (const status of ALL_STATUSES) {
      expect(gate(status).on("stop")).toBe(status === "running" || status === "error");
    }
  });
});

/* ----------------------------------------------------------------------- *
 * Shelve is enabled in Running/Off/Shelved/Paused/Suspended.
 * ----------------------------------------------------------------------- */

describe("actionGate — Shelve covers Running/Off/Shelved/Paused/Suspended", () => {
  it("shelve enabled across that set, disabled otherwise", () => {
    const set: ServerStatusKey[] = ["running", "off", "shelved", "paused", "suspended"];
    for (const status of ALL_STATUSES) {
      expect(gate(status).on("shelve")).toBe(set.includes(status));
    }
  });
});

/* ----------------------------------------------------------------------- *
 * Confirm / Revert resize + Unrescue — enabled ONLY in action-required.
 * ----------------------------------------------------------------------- */

describe("actionGate — resize/rescue resolution gated on action-required", () => {
  for (const action of ["confirmResize", "revertResize", "unrescue"] as ActionName[]) {
    it(`${action} is enabled ONLY when status is action-required`, () => {
      for (const status of ALL_STATUSES) {
        expect(gate(status).on(action)).toBe(status === "action-required");
      }
    });
  }
});

/* ----------------------------------------------------------------------- *
 * Console (read) follows the Running gate.
 * ----------------------------------------------------------------------- */

describe("actionGate — console follows the running gate", () => {
  it("console enabled only when running", () => {
    for (const status of ALL_STATUSES) {
      expect(gate(status).on("console")).toBe(status === "running");
    }
  });
});

/* ----------------------------------------------------------------------- *
 * vncConsoleGate — the graphical (noVNC) console gate. Enabled when Running,
 * OR when action-required AND specifically RESCUE (never VERIFY_RESIZE);
 * frozen when locked, mirroring the text `console` gate's lock behavior.
 * ----------------------------------------------------------------------- */

describe("vncConsoleGate — Running or Rescue only, frozen when locked", () => {
  it("enabled when running (unlocked)", () => {
    const g = vncConsoleGate({ status: "running", locked: false });
    expect(g.enabled).toBe(true);
    expect(g.reason).toBeUndefined();
  });

  it("enabled when action-required AND actionRequiredKind is rescue (unlocked)", () => {
    const g = vncConsoleGate({
      status: "action-required",
      locked: false,
      actionRequiredKind: "rescue",
    });
    expect(g.enabled).toBe(true);
    expect(g.reason).toBeUndefined();
  });

  it("disabled when action-required AND actionRequiredKind is resize (VERIFY_RESIZE)", () => {
    const g = vncConsoleGate({
      status: "action-required",
      locked: false,
      actionRequiredKind: "resize",
    });
    expect(g.enabled).toBe(false);
  });

  it("disabled when action-required and actionRequiredKind is absent", () => {
    const g = vncConsoleGate({ status: "action-required", locked: false });
    expect(g.enabled).toBe(false);
  });

  for (const status of [
    "off",
    "paused",
    "suspended",
    "shelved",
    "transitioning",
    "error",
  ] as ServerStatusKey[]) {
    it(`disabled when ${status} (unlocked)`, () => {
      expect(vncConsoleGate({ status, locked: false }).enabled).toBe(false);
    });
  }

  it("frozen with the lock reason when locked, even while Running", () => {
    const g = vncConsoleGate({ status: "running", locked: true });
    expect(g.enabled).toBe(false);
    expect(g.reason).toBe(LOCK_REASON);
  });

  it("frozen with the lock reason when locked, even while in Rescue", () => {
    const g = vncConsoleGate({
      status: "action-required",
      locked: true,
      actionRequiredKind: "rescue",
    });
    expect(g.enabled).toBe(false);
    expect(g.reason).toBe(LOCK_REASON);
  });
});

/* ----------------------------------------------------------------------- *
 * LOCK FREEZE — a locked instance disables every action except the allow-list
 * (Lock/Unlock, Manage security groups, Edit tags) with the Unlock reason.
 * ----------------------------------------------------------------------- */

const ALL_ACTIONS: ActionName[] = [
  "start", "stop", "rebootSoft", "rebootHard",
  "pause", "unpause", "suspend", "resume", "shelve", "unshelve",
  "resize", "confirmResize", "revertResize", "rescue", "unrescue",
  "rebuild", "snapshot",
  "attachInterface", "attachVolume", "attachFloatingIp",
  "manageSecurityGroups", "modifyTags", "lock", "unlock", "delete", "console",
];

const ALLOW_WHEN_LOCKED: ActionName[] = [
  "lock",
  "unlock",
  "manageSecurityGroups",
  "modifyTags",
];

describe("actionGate — locked freezes every action except the allow-list", () => {
  it("locked:true disables every non-allow action with the Unlock reason", () => {
    for (const status of ALL_STATUSES) {
      const m = actionGate({ status, locked: true });
      for (const action of ALL_ACTIONS) {
        if (ALLOW_WHEN_LOCKED.includes(action)) {
          expect(m[action].enabled).toBe(true);
          expect(m[action].reason).toBeUndefined();
        } else {
          expect(m[action].enabled).toBe(false);
          expect(m[action].reason).toBe(LOCK_REASON);
        }
      }
    }
  });

  it("Lock, Unlock, Manage security groups and Edit tags stay enabled when locked", () => {
    for (const status of ALL_STATUSES) {
      const m = actionGate({ status, locked: true });
      for (const action of ALLOW_WHEN_LOCKED) {
        expect(m[action].enabled).toBe(true);
      }
    }
  });
});

/* ----------------------------------------------------------------------- *
 * attach* + delete gated by transitioning (unlocked).
 * ----------------------------------------------------------------------- */

describe("actionGate — attach*/delete disabled only while transitioning (unlocked)", () => {
  for (const action of ["attachInterface", "attachVolume", "attachFloatingIp", "delete"] as ActionName[]) {
    it(`${action} is disabled ONLY when transitioning`, () => {
      for (const status of ALL_STATUSES) {
        expect(gate(status).on(action)).toBe(status !== "transitioning");
      }
    });
  }
});

/* ----------------------------------------------------------------------- *
 * Admin-only actions are absent from ActionName (never offered project-side).
 * ----------------------------------------------------------------------- */

describe("actionGate — admin-only actions are absent from the matrix", () => {
  it("does not expose any admin-only operation key", () => {
    const keys = Object.keys(actionGate({ status: "running", locked: false }));
    const adminOnly = [
      "migrate", "liveMigrate", "live-migrate", "evacuate",
      "resetState", "reset-state", "shelveOffload", "shelve-offload",
      "forceDelete", "force-delete",
    ];
    for (const k of adminOnly) {
      expect(keys).not.toContain(k);
    }
  });

  it("returns a gate for every declared ActionName and nothing extra", () => {
    const m = actionGate({ status: "running", locked: false });
    expect(Object.keys(m).sort()).toEqual([...ALL_ACTIONS].sort());
  });
});

/* ----------------------------------------------------------------------- *
 * The PARAMETER-collecting actions (resize / rescue / rebuild / snapshot).
 * The per-status "every disabled control carries a reason" sweep does not pin
 * their availability set, so it is asserted exactly here.
 * ----------------------------------------------------------------------- */

describe("actionGate — parameter-collecting action availability (unlocked)", () => {
  // [action, the EXACT status set in which it is enabled]
  const PARAM_AVAILABILITY: Array<[ActionName, ServerStatusKey[]]> = [
    ["resize", ["running", "off"]],
    ["rebuild", ["running", "off"]],
    ["snapshot", ["running", "off"]],
    ["rescue", ["running"]],
  ];

  for (const [action, enabledIn] of PARAM_AVAILABILITY) {
    it(`${action} is enabled in exactly {${enabledIn.join(", ")}}`, () => {
      for (const status of ALL_STATUSES) {
        expect(gate(status).on(action)).toBe(enabledIn.includes(status));
      }
    });
  }

  it("snapshot / resize / rebuild require a STABLE instance (never enabled while transitioning or action-required)", () => {
    for (const action of ["snapshot", "resize", "rebuild"] as ActionName[]) {
      expect(gate("transitioning").on(action)).toBe(false);
      expect(gate("action-required").on(action)).toBe(false);
    }
  });
});

/* ----------------------------------------------------------------------- *
 * Reboot: both soft and hard reboot are gated Running-only. The predicate is
 * identical for both — pinned here so a future divergence is caught.
 * ----------------------------------------------------------------------- */

describe("actionGate — reboot (soft vs hard) both gated Running-only", () => {
  it("rebootSoft and rebootHard are enabled iff running", () => {
    for (const status of ALL_STATUSES) {
      const running = status === "running";
      expect(gate(status).on("rebootSoft")).toBe(running);
      expect(gate(status).on("rebootHard")).toBe(running);
    }
  });
});

/* ----------------------------------------------------------------------- *
 * VERIFY_RESIZE / RESCUE collapse to `action-required`. This pins the EXACT
 * enabled set the code produces for that bucket.
 *
 * NOTE: VERIFY_RESIZE is not a strict state where "only confirm/revert" are
 * valid. attach-* and Delete gate ONLY on `transitioning`, and `action-required`
 * is not `transitioning`, so those stay ENABLED here — alongside the always-on
 * lock/unlock + SG/tags. confirm/revert/unrescue are the only status-SPECIFIC
 * actions enabled. This test documents that behavior; a stricter bucket needs
 * the predicates in `action-gating.ts` to change first.
 * ----------------------------------------------------------------------- */

describe("actionGate — action-required enabled set", () => {
  it("enables confirm/revert/unrescue + attach-* + delete + the always-on set", () => {
    const m = actionGate({ status: "action-required", locked: false });
    const enabled = (Object.keys(m) as ActionName[]).filter((a) => m[a].enabled).sort();
    expect(enabled).toEqual(
      [
        "confirmResize",
        "revertResize",
        "unrescue",
        "attachInterface",
        "attachVolume",
        "attachFloatingIp",
        "delete",
        "lock",
        "unlock",
        "manageSecurityGroups",
        "modifyTags",
      ].sort(),
    );
  });

  it("power / reboot / resize / rescue / snapshot are all FROZEN in action-required", () => {
    for (const a of [
      "start", "stop", "rebootSoft", "rebootHard",
      "resize", "rescue", "rebuild", "snapshot",
      "pause", "unpause", "suspend", "resume", "shelve", "unshelve", "console",
    ] as ActionName[]) {
      expect(gate("action-required").on(a)).toBe(false);
    }
  });

  it("confirm/revert/unrescue are the ONLY status-specific actions enabled here", () => {
    // (i.e. excluding attach-*/delete which gate on transitioning, and the
    // always-on lock/unlock + SG/tags.)
    expect(gate("action-required").on("confirmResize")).toBe(true);
    expect(gate("action-required").on("revertResize")).toBe(true);
    expect(gate("action-required").on("unrescue")).toBe(true);
  });
});
