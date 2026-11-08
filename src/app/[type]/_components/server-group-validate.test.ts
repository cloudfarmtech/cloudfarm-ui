/**
 * @vitest-environment node
 */
/**
 * server-group-validate.test.ts — unit tests for the pure validation predicate
 * behind the Create Server Group dialog. No render.
 *
 * Imports the REAL implementation from `_lib/server-group-validate.ts` — the
 * same module `CreateServerGroupDialog.tsx` consumes — so the assertions track
 * the shipping code and cannot silently drift.
 *
 * Contract covered:
 *  - Name required (empty / whitespace-only → cannot submit) and trimmed.
 *  - Name ≤ 255 chars (255 ok, 256 invalid). Length is measured on the RAW input.
 *  - Duplicate name is a WARN, NOT a submit gate: dup === true must NEVER make
 *    canSubmit false (Nova allows duplicate server-group names).
 *  - maxBad gating: anti-affinity only; a blank max is valid (Nova default), a
 *    non-positive / non-integer max blocks submit.
 */

import { describe, it, expect } from "vitest";

import { sgValidity } from "./_lib/server-group-validate";

/* ------------------------------ name: required ---------------------------- */

describe("name — required (after trim)", () => {
  it("rejects an empty name", () => {
    expect(sgValidity("", "anti-affinity", "", []).canSubmit).toBe(false);
  });

  it("rejects a whitespace-only name (trimmed to empty)", () => {
    const v = sgValidity("   ", "anti-affinity", "", []);
    expect(v.trimmed).toBe("");
    expect(v.canSubmit).toBe(false);
  });

  it("accepts a non-empty trimmed name", () => {
    expect(sgValidity("web-frontend", "anti-affinity", "", []).canSubmit).toBe(true);
  });

  it("trims surrounding whitespace before submit", () => {
    const v = sgValidity("  web-frontend  ", "anti-affinity", "", []);
    expect(v.trimmed).toBe("web-frontend");
    expect(v.canSubmit).toBe(true);
  });
});

/* ------------------------------- name: length ----------------------------- */

describe("name — max 255 boundary", () => {
  it("accepts exactly 255 characters", () => {
    const v = sgValidity("a".repeat(255), "anti-affinity", "", []);
    expect(v.tooLong).toBe(false);
    expect(v.canSubmit).toBe(true);
  });

  it("rejects 256 characters", () => {
    const v = sgValidity("a".repeat(256), "anti-affinity", "", []);
    expect(v.tooLong).toBe(true);
    expect(v.canSubmit).toBe(false);
  });
});

/* -------------------------- name: duplicate = WARN ------------------------ */

describe("name — duplicate is a WARN, never a submit gate", () => {
  it("flags a duplicate name (dup === true) when it matches an existing group", () => {
    expect(sgValidity("web-frontend", "anti-affinity", "", ["web-frontend"]).dup).toBe(true);
  });

  it("a duplicate name STILL submits (Nova allows duplicate names)", () => {
    const v = sgValidity("web-frontend", "anti-affinity", "", ["web-frontend"]);
    expect(v.dup).toBe(true);
    expect(v.canSubmit).toBe(true);
  });

  it("compares against the TRIMMED name (surrounding spaces still warn)", () => {
    expect(sgValidity("  web-frontend  ", "anti-affinity", "", ["web-frontend"]).dup).toBe(true);
  });

  it("does not flag a unique name", () => {
    expect(sgValidity("new-group", "anti-affinity", "", ["web-frontend"]).dup).toBe(false);
  });
});

/* ------------------------------ max gating -------------------------------- */

describe("max — anti-affinity gating (blank = default, invalid = blocked)", () => {
  it("blank max is valid (Nova default) for anti-affinity", () => {
    const v = sgValidity("g", "anti-affinity", "", []);
    expect(v.maxBad).toBe(false);
    expect(v.canSubmit).toBe(true);
  });

  it("accepts a positive integer max", () => {
    expect(sgValidity("g", "anti-affinity", "2", []).maxBad).toBe(false);
  });

  it("rejects max === 0", () => {
    const v = sgValidity("g", "anti-affinity", "0", []);
    expect(v.maxBad).toBe(true);
    expect(v.canSubmit).toBe(false);
  });

  it("rejects a negative max", () => {
    expect(sgValidity("g", "anti-affinity", "-1", []).maxBad).toBe(true);
  });

  it("rejects a non-integer max", () => {
    expect(sgValidity("g", "anti-affinity", "1.5", []).maxBad).toBe(true);
  });

  it("ignores max entirely for a non-anti-affinity policy (never blocks)", () => {
    // A stale max value left in the field must NOT block a non-anti policy.
    const v = sgValidity("g", "affinity", "0", []);
    expect(v.maxBad).toBe(false);
    expect(v.canSubmit).toBe(true);
  });
});

/* --------------- character class + the shared numeric rule ----------------- */

describe("name — astral characters only", () => {
  it("refuses an emoji name, which Nova answers with a 400", () => {
    const v = sgValidity("vt-🚀-emoji", "anti-affinity", "", []);
    expect(v.nameError).toMatch(/can.t contain emoji/i);
    expect(v.canSubmit).toBe(false);
  });

  // Nova accepts these (202); a charset allow-list here would refuse names the
  // service accepts.
  it.each(["тест-ру", "日本語", "café", "<script>alert(1)</script>", "'; DROP TABLE x;--"])(
    "still accepts %j",
    (value) => {
      const v = sgValidity(value, "anti-affinity", "", []);
      expect(v.nameError).toBeUndefined();
      expect(v.canSubmit).toBe(true);
    },
  );
});

describe("max instances per host — the shared range rule", () => {
  it("keeps refusing 0, -1 and 1.5", () => {
    for (const bad of ["0", "-1", "1.5"]) {
      const v = sgValidity("web", "anti-affinity", bad, []);
      expect(v.maxBad).toBe(true);
      expect(v.maxError).toBeDefined();
      expect(v.canSubmit).toBe(false);
    }
  });

  it("leaves blank valid — blank means Nova's default", () => {
    const v = sgValidity("web", "anti-affinity", "", []);
    expect(v.maxError).toBeUndefined();
    expect(v.canSubmit).toBe(true);
  });

  it("does not apply the rule to a policy that has no rules field", () => {
    expect(sgValidity("web", "affinity", "0", []).maxError).toBeUndefined();
  });
});

describe("blockedReason — the reason is on screen at the button", () => {
  it("names the empty name", () => {
    expect(sgValidity("   ", "anti-affinity", "", []).blockedReason).toBe("Name is required");
  });

  it("names the failing rule once a name is typed", () => {
    expect(sgValidity("a".repeat(256), "anti-affinity", "", []).blockedReason).toMatch(
      /255 characters or fewer/i,
    );
  });

  it("is undefined when the form is submittable", () => {
    expect(sgValidity("web", "anti-affinity", "2", []).blockedReason).toBeUndefined();
  });
});
