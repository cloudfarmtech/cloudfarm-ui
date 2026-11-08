/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  type ActionKey,
  type ActionResult,
  eligible,
  simulateBulkAction,
  skipReason,
  summarize,
  addTagDetail,
} from "./vm-actions";
import type { VmRow } from "./resource-config";
import { type StatusBucket, STATUS_LABEL } from "./server-status";

/**
 * Bulk-action eligibility gating + partial-result tallies for the `/servers`
 * (Instances) resource-list.
 *
 * The expected matrix below is transcribed from the intended per-action
 * source-state rules, NOT derived from the implementation — so these assertions
 * validate the code against the contract, rather than restating the code. The
 * `action-required` status maps onto the `attention` bucket; both behave
 * identically.
 */

const ALL_BUCKETS: StatusBucket[] = [
  "running",
  "off",
  "paused",
  "suspended",
  "shelved",
  "transitioning",
  "attention",
  "error",
];

function mkRow(over: Partial<VmRow> = {}): VmRow {
  return {
    id: "a3f9c21e-1d4b-4c8a-9f2e-0b7a1c3d5e60",
    name: "test-vm",
    image_name: "Ubuntu 24.04 LTS",
    image_id: null,
    az: "fra1-a",
    flavor: "m1.small",
    status: "running",
    taskState: null,
    fixedIps: ["10.0.0.1"],
    floatingIps: [],
    locked: false,
    createdAt: new Date().toISOString(),
    keypair: null,
    ...over,
  };
}

const unlocked = (status: StatusBucket) => mkRow({ status, locked: false });
const locked = (status: StatusBucket) => mkRow({ status, locked: true });

/**
 * Which buckets each action is eligible for on an UNLOCKED instance.
 * (lock excludes `transitioning`; delete excludes `transitioning`; addtag is
 * always true; unlock is never true while unlocked.) Buckets not listed → false.
 */
const ELIGIBLE_UNLOCKED: Record<ActionKey, StatusBucket[]> = {
  start: ["off"],
  stop: ["running", "error"],
  softreboot: ["running"],
  hardreboot: ["running", "error"],
  shelve: ["running", "off", "paused", "suspended"],
  unshelve: ["shelved"],
  pause: ["running"],
  unpause: ["paused"],
  suspend: ["running"],
  resume: ["suspended"],
  confirmresize: ["attention"],
  revertresize: ["attention"],
  // `delete` and `lock` apply to every stable bucket but NOT while transitioning.
  delete: ["running", "off", "paused", "suspended", "shelved", "attention", "error"],
  lock: ["running", "off", "paused", "suspended", "shelved", "attention", "error"],
  // `unlock` requires a locked row, so on an unlocked row it is never eligible.
  unlock: [],
  // `addtag` is always eligible — tagging is state-independent, so it applies to
  // every row (locked/transitioning included): it opens the Add-tag dialog and
  // fans `nova.addServerTag` over the selection. No row is ever skipped for state.
  addtag: ALL_BUCKETS,
};

const ALL_KEYS = Object.keys(ELIGIBLE_UNLOCKED) as ActionKey[];

describe("eligible — unlocked rows, full status × action matrix", () => {
  for (const key of ALL_KEYS) {
    describe(`action "${key}"`, () => {
      for (const bucket of ALL_BUCKETS) {
        const want = ELIGIBLE_UNLOCKED[key].indexOf(bucket) >= 0;
        it(`${want ? "ALLOWS" : "blocks"} ${bucket}`, () => {
          expect(eligible(key, unlocked(bucket))).toBe(want);
        });
      }
    });
  }
});

describe("eligible — lifecycle source-state contracts", () => {
  it("start requires off", () => {
    expect(eligible("start", unlocked("off"))).toBe(true);
    for (const b of ALL_BUCKETS.filter((b) => b !== "off"))
      expect(eligible("start", unlocked(b))).toBe(false);
  });
  it("stop requires running or error", () => {
    expect(eligible("stop", unlocked("running"))).toBe(true);
    expect(eligible("stop", unlocked("error"))).toBe(true);
    expect(eligible("stop", unlocked("off"))).toBe(false);
  });
  it("softreboot requires running", () => {
    expect(eligible("softreboot", unlocked("running"))).toBe(true);
    expect(eligible("softreboot", unlocked("error"))).toBe(false);
  });
  it("hardreboot requires running or error", () => {
    expect(eligible("hardreboot", unlocked("running"))).toBe(true);
    expect(eligible("hardreboot", unlocked("error"))).toBe(true);
    expect(eligible("hardreboot", unlocked("off"))).toBe(false);
  });
  it("shelve requires running|off|paused|suspended", () => {
    for (const b of ["running", "off", "paused", "suspended"] as StatusBucket[])
      expect(eligible("shelve", unlocked(b))).toBe(true);
    for (const b of ["shelved", "attention", "error", "transitioning"] as StatusBucket[])
      expect(eligible("shelve", unlocked(b))).toBe(false);
  });
  it("unshelve requires shelved", () => {
    expect(eligible("unshelve", unlocked("shelved"))).toBe(true);
    expect(eligible("unshelve", unlocked("off"))).toBe(false);
  });
  it("pause requires running; unpause requires paused", () => {
    expect(eligible("pause", unlocked("running"))).toBe(true);
    expect(eligible("pause", unlocked("paused"))).toBe(false);
    expect(eligible("unpause", unlocked("paused"))).toBe(true);
    expect(eligible("unpause", unlocked("running"))).toBe(false);
  });
  it("suspend requires running; resume requires suspended", () => {
    expect(eligible("suspend", unlocked("running"))).toBe(true);
    expect(eligible("suspend", unlocked("suspended"))).toBe(false);
    expect(eligible("resume", unlocked("suspended"))).toBe(true);
    expect(eligible("resume", unlocked("running"))).toBe(false);
  });
  it("confirmresize / revertresize require attention (action-required)", () => {
    expect(eligible("confirmresize", unlocked("attention"))).toBe(true);
    expect(eligible("revertresize", unlocked("attention"))).toBe(true);
    expect(eligible("confirmresize", unlocked("running"))).toBe(false);
    expect(eligible("revertresize", unlocked("off"))).toBe(false);
  });
});

describe("eligible — locked rows", () => {
  it("locked → only unlock and addtag are eligible; everything else blocked", () => {
    for (const bucket of ALL_BUCKETS) {
      const r = locked(bucket);
      for (const key of ALL_KEYS) {
        const want = key === "unlock" || key === "addtag";
        expect(eligible(key, r)).toBe(want);
      }
    }
  });
  it("unlock requires locked (false on an unlocked row, any status)", () => {
    for (const bucket of ALL_BUCKETS)
      expect(eligible("unlock", unlocked(bucket))).toBe(false);
    for (const bucket of ALL_BUCKETS)
      expect(eligible("unlock", locked(bucket))).toBe(true);
  });
  it("lock requires !locked && !transitioning", () => {
    expect(eligible("lock", unlocked("running"))).toBe(true);
    expect(eligible("lock", unlocked("transitioning"))).toBe(false);
    expect(eligible("lock", locked("running"))).toBe(false);
  });
  it("delete is blocked while locked even though the unlocked predicate is permissive", () => {
    expect(eligible("delete", unlocked("running"))).toBe(true);
    expect(eligible("delete", locked("running"))).toBe(false);
  });
});

describe("eligible — transitioning blocks all mutating actions", () => {
  it("transitioning → every action blocked except addtag", () => {
    const r = unlocked("transitioning");
    for (const key of ALL_KEYS) {
      const want = key === "addtag";
      expect(eligible(key, r)).toBe(want);
    }
  });
  it("delete is blocked while transitioning (matches the row-Delete gate)", () => {
    expect(eligible("delete", unlocked("transitioning"))).toBe(false);
  });
});

describe("eligible — addtag is unconditionally true", () => {
  it("true for every bucket, locked and unlocked, including transitioning", () => {
    for (const bucket of ALL_BUCKETS) {
      expect(eligible("addtag", unlocked(bucket))).toBe(true);
      expect(eligible("addtag", locked(bucket))).toBe(true);
    }
  });
});

describe("skipReason — human reasons for the ineligible cases", () => {
  it("locked takes precedence for every mutating key", () => {
    for (const key of ALL_KEYS.filter((k) => k !== "unlock" && k !== "addtag")) {
      expect(skipReason(key, locked("running"))).toBe("locked");
    }
  });
  it("locked is NOT reported for unlock or addtag (they fall through to status)", () => {
    expect(skipReason("unlock", locked("running"))).toBe("running");
    expect(skipReason("addtag", locked("off"))).toBe("off");
  });
  it("transitioning → 'operation in progress' (when not locked)", () => {
    expect(skipReason("stop", unlocked("transitioning"))).toBe("operation in progress");
  });
  it("otherwise → the lowercased status label", () => {
    for (const bucket of ALL_BUCKETS) {
      if (bucket === "transitioning") continue;
      expect(skipReason("stop", unlocked(bucket))).toBe(
        STATUS_LABEL[bucket].toLowerCase(),
      );
    }
  });
  it("attention reports 'confirm resize'; error reports 'error'", () => {
    expect(skipReason("stop", unlocked("attention"))).toBe("confirm resize");
    expect(skipReason("stop", unlocked("error"))).toBe("error");
  });
  it("locked + transitioning → 'locked' wins over 'operation in progress'", () => {
    expect(skipReason("stop", locked("transitioning"))).toBe("locked");
  });
});

/* ----------------------------- partial tallies ---------------------------- */

function res(outcome: ActionResult["outcome"], id = "x"): ActionResult {
  return { id, name: id, outcome, detail: outcome };
}

describe("summarize — ActionResult[] → { nDone, nSkip, nFail }", () => {
  it("all done", () => {
    const r = summarize("Start", [res("done", "a"), res("done", "b")]);
    expect(r).toMatchObject({ nDone: 2, nSkip: 0, nFail: 0, label: "Start" });
    expect(r.items).toHaveLength(2);
  });
  it("all skipped", () => {
    expect(summarize("Stop", [res("skipped"), res("skipped")])).toMatchObject({
      nDone: 0,
      nSkip: 2,
      nFail: 0,
    });
  });
  it("all failed", () => {
    expect(summarize("Delete", [res("failed"), res("failed")])).toMatchObject({
      nDone: 0,
      nSkip: 0,
      nFail: 2,
    });
  });
  it("mixed", () => {
    expect(
      summarize("Reboot", [
        res("done", "a"),
        res("skipped", "b"),
        res("failed", "c"),
        res("done", "d"),
      ]),
    ).toMatchObject({ nDone: 2, nSkip: 1, nFail: 1 });
  });
  it("empty input → all zero, no crash", () => {
    expect(summarize("Start", [])).toMatchObject({
      nDone: 0,
      nSkip: 0,
      nFail: 0,
      items: [],
    });
  });
  it("preserves the label and the items array reference contents", () => {
    const items = [res("done")];
    const r = summarize("Lock", items);
    expect(r.label).toBe("Lock");
    expect(r.items).toBe(items);
  });
});

/**
 * The WORST-OUTCOME tone (failed→danger, else skipped→warning, else success)
 * and the toast-kind choice are derived inline in the list controller and are
 * not exported. `summarize` (the data those branches read) is covered above.
 */

/* ------------------ simulateBulkAction (pure placeholder) ------------------ */

describe("simulateBulkAction — pure placeholder fan-out (no network)", () => {
  it("eligible non-flaky targets report done with a past-tense 202 detail", () => {
    const out = simulateBulkAction("start", [unlocked("off")]);
    expect(out[0].outcome).toBe("done");
    expect(out[0].detail).toBe("start requested (202)");
  });
  it("delete uses the 'delete requested (202)' detail", () => {
    const out = simulateBulkAction("delete", [unlocked("running")]);
    expect(out[0]).toMatchObject({ outcome: "done", detail: "delete requested (202)" });
  });
  it("ineligible targets are skipped with the skipReason, never failed", () => {
    const out = simulateBulkAction("start", [unlocked("running")]);
    expect(out[0].outcome).toBe("skipped");
    expect(out[0].detail).toBe("skipped — running");
  });
  it("a flaky instance fails a DESTRUCTIVE op (409)", () => {
    const out = simulateBulkAction("delete", [mkRow({ status: "running", flaky: true })]);
    expect(out[0].outcome).toBe("failed");
    expect(out[0].detail).toContain("409");
  });
  it("a flaky instance still succeeds a NON-destructive op", () => {
    const out = simulateBulkAction("lock", [mkRow({ status: "running", flaky: true })]);
    expect(out[0].outcome).toBe("done");
  });
  it("an ineligible flaky instance is skipped, not failed (eligibility checked first)", () => {
    const out = simulateBulkAction("delete", [
      mkRow({ status: "running", flaky: true, locked: true }),
    ]);
    expect(out[0].outcome).toBe("skipped");
    expect(out[0].detail).toBe("skipped — locked");
  });
  it("preserves input order and length across a mixed selection", () => {
    const out = simulateBulkAction("stop", [
      unlocked("running"), // done
      unlocked("off"), // skipped (stop needs running|error)
      mkRow({ status: "running", flaky: true }), // failed (destructive)
    ]);
    expect(out.map((r) => r.outcome)).toEqual(["done", "skipped", "failed"]);
  });
});

/* The Add-tag draft rules are `TagField`'s and are proved once, for all six tag
   surfaces, in src/components/ui/tag-field.test.tsx: the 1-60 length window and
   its boundaries, the slash refusal, trimming, duplicate detection, and the cap
   with `reserved` standing in for the existing-tag count. Under rules="tag" a
   comma is a COMMIT key, so `web, prod, eu` is three chips and only the slash
   is refused.

   The simulateBulkAction cap suite below covers a different rule at a different
   layer: the fan-out's per-instance cap. */

/* ---------- simulateBulkAction addtag at-limit + wording ---------- */

/**
 * Per row of the placeholder fan-out: `existing = r.tags ?? []`,
 * `added = submitted.filter(t => !existing.includes(t))`. If
 * `existing.length + added.length > TAG_MAX` → outcome `failed`, detail
 * `failed — tag limit reached (50 max)` (NO change applied). Otherwise `done`
 * with the placeholder's HTTP-suffixed copy via `addTagDetail`:
 * 0 new → "already tagged — no change (200)", 1 → `tag “<x>” added (202)`,
 * many → "<n> tags added (202)".
 */
describe("simulateBulkAction addtag — 50-tag cap + per-row wording", () => {
  it("a row with 49 existing + 2 new → failed / 'failed — tag limit reached (50 max)'", () => {
    const existing49 = Array.from({ length: 49 }, (_, i) => `svc-${i + 1}`);
    const out = simulateBulkAction(
      "addtag",
      [mkRow({ id: "a", name: "web-a", tags: existing49 })],
      { tags: ["new-1", "new-2"] },
    );
    expect(out[0]).toEqual({
      id: "a",
      name: "web-a",
      outcome: "failed",
      detail: "failed — tag limit reached (50 max)",
    });
  });

  it("a row with 49 existing + EXACTLY 1 new → done (50 is allowed, not over)", () => {
    const existing49 = Array.from({ length: 49 }, (_, i) => `svc-${i + 1}`);
    const out = simulateBulkAction(
      "addtag",
      [mkRow({ id: "a", name: "web-a", tags: existing49 })],
      { tags: ["new-1"] },
    );
    expect(out[0]).toMatchObject({
      outcome: "done",
      detail: "tag “new-1” added (202)",
    });
  });

  it("all submitted already present → done / 'already tagged — no change (200)'", () => {
    const out = simulateBulkAction(
      "addtag",
      [mkRow({ id: "a", name: "web-a", tags: ["prod", "eu"] })],
      { tags: ["prod", "eu"] },
    );
    expect(out[0]).toMatchObject({
      outcome: "done",
      detail: "already tagged — no change (200)",
    });
  });

  it("1 new tag → 202 wording echoes the value", () => {
    const out = simulateBulkAction(
      "addtag",
      [mkRow({ id: "a", name: "web-a", tags: ["prod"] })],
      { tags: ["prod", "release"] },
    );
    expect(out[0].detail).toBe("tag “release” added (202)");
  });

  it("many new tags → count wording (202)", () => {
    const out = simulateBulkAction(
      "addtag",
      [mkRow({ id: "a", name: "web-a", tags: [] })],
      { tags: ["x", "y", "z"] },
    );
    expect(out[0].detail).toBe("3 tags added (202)");
  });

  it("a row with no existing tags (undefined) treats existing as [] and counts all submitted as new", () => {
    const out = simulateBulkAction(
      "addtag",
      [mkRow({ id: "a", name: "web-a" })], // r.tags undefined
      { tags: ["only"] },
    );
    expect(out[0]).toMatchObject({ outcome: "done", detail: "tag “only” added (202)" });
  });
});

/* ------------------------- addTagDetail (placeholder) ---------------------- */

describe("addTagDetail — placeholder copy keyed off NEW tags (HTTP-suffixed)", () => {
  it("0 new → 'already tagged — no change (200)'", () => {
    expect(addTagDetail([])).toBe("already tagged — no change (200)");
  });
  it("1 new → curly-quoted value with (202)", () => {
    expect(addTagDetail(["prod"])).toBe("tag “prod” added (202)");
  });
  it("many new → count with (202)", () => {
    expect(addTagDetail(["a", "b"])).toBe("2 tags added (202)");
  });
});
