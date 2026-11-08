/**
 * @vitest-environment node
 */
/**
 * section-state-skeleton-cols-retired.test.ts — `SectionState` has no
 * hand-passed `skeletonCols` prop. The bar count for a table-backed section is
 * DERIVED from the same `columns` array the paired SubResourceTable renders —
 * never a per-call-site number that can drift out of sync with the real table.
 *
 * A source-wide grep, not a render test: the prop's absence is a repo-wide
 * fact, cheaper and more exhaustive to check at the text level than by
 * rendering every call site.
 */
import { execSync } from "node:child_process";
import { describe, it, expect } from "vitest";

describe("skeletonCols is retired repo-wide", () => {
  it("no src/ file passes the JSX prop `skeletonCols=` (a prose mention of the name in a comment is fine)", () => {
    let out = "";
    try {
      // grep exits 1 (no match) on success here — that's the wanted outcome.
      // Excludes this guard file, which documents the retired name in prose.
      out = execSync(
        "grep -rln 'skeletonCols=' src/ | grep -v 'section-state-skeleton-cols-retired.test.ts' || true",
        { encoding: "utf8" },
      );
    } catch {
      out = "";
    }
    expect(out.trim()).toBe("");
  });
});
