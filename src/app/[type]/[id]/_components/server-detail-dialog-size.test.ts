/**
 * @vitest-environment node
 */
/**
 * server-detail-dialog-size.test.ts — which of the instance's parameter dialogs
 * are `narrow` (480), which are `standard` (520), and which take the full
 * `wide` (660) form default.
 *
 * Every dialog that is a single short column is `narrow`. The ones that need
 * more room than `narrow` — but not the full 660 form default — are
 * `standard`. Manage security groups is `wide`, because its transfer list is
 * two columns of operator-named values side by side, and a Magnum cluster
 * group's name alone is wider than half of 520. All three groups are pinned
 * here so the split is explicit.
 */
import { describe, it, expect } from "vitest";

import { PARAM_DIALOG_SIZE } from "./server-detail-dialogs";

/** One or two short text / password / select fields — nothing to fill 660px. */
const NARROW = [
  "snapshot",
  "resize",
  "rescue",
  "attach-interface",
  "attach-detach-volume",
];

/** `standard` (520) because of what is INSIDE them, not because nobody looked —
 *  more than a single short column, but not enough to need the full 660 form
 *  default either. */
const STANDARD_WITH_REASON: Array<[kind: string, why: string]> = [
  ["attach-detach-floating-ip", "a segment plus dependent network / subnet / port pickers"],
  ["desc", "a textarea"],
];

/** `wide` (660) — two columns of operator-named values that must both stay
 *  readable, so this one takes the full form default. */
const WIDE_WITH_REASON: Array<[kind: string, why: string]> = [
  ["manage-security-groups", "a two-column transfer list of operator-named groups"],
];

const ROLE_SIZES = ["narrow", "standard", "wide"];

describe("instance parameter dialogs — panel width", () => {
  it.each(NARROW)("%s is narrow — a single short column", (kind) => {
    expect(PARAM_DIALOG_SIZE[kind]).toBe("narrow");
  });

  it.each(STANDARD_WITH_REASON)("%s is standard (%s)", (kind) => {
    expect(PARAM_DIALOG_SIZE[kind]).toBe("standard");
  });

  it.each(WIDE_WITH_REASON)("%s is wide (%s)", (kind) => {
    expect(PARAM_DIALOG_SIZE[kind]).toBe("wide");
  });

  it("lists ONLY known role sizes — an entry that isn't one of those is a mistake, not a width", () => {
    expect(Object.values(PARAM_DIALOG_SIZE).every((v) => ROLE_SIZES.includes(v as string))).toBe(true);
    expect(Object.keys(PARAM_DIALOG_SIZE).sort()).toEqual(
      [
        ...NARROW,
        ...STANDARD_WITH_REASON.map(([kind]) => kind),
        ...WIDE_WITH_REASON.map(([kind]) => kind),
      ].sort(),
    );
  });
});
