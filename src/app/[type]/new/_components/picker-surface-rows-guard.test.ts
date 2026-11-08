/**
 * @vitest-environment node
 */
/**
 * picker-surface-rows-guard.test.ts — no create screen may stack more than one
 * placeholder bar over a single control.
 *
 * `PickerSurface` draws one bar by default (`PickerSurface.test.tsx` pins it),
 * so a plain Select waits as one field and resolves to one. What a render test
 * cannot see is a call site reaching past the default with `rows={2}` on a
 * control. Only a `cards` list — whose length genuinely cannot be known while
 * it is loading — has a reason to ask for more than one.
 *
 * A source scan, not a render test: the rule is a repo-wide fact about every
 * call site, cheaper and more exhaustive to check at the text level than by
 * rendering each one (same shape as the detail tier's
 * section-state-skeleton-cols-retired.test.ts).
 */
import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** Every `<PickerSurface …>` opening tag in a file, flattened onto one line.
 *  The tag ends at the first `>` that is NOT inside a prop expression — an
 *  `onRetry={() => …}` arrow carries a `>` of its own, which a lazy regex
 *  would mistake for the end of the tag and read the prop list short. */
function pickerSurfaceTags(src: string): string[] {
  const tags: string[] = [];
  for (let i = src.indexOf("<PickerSurface"); i !== -1; i = src.indexOf("<PickerSurface", i + 1)) {
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      const c = src[j];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) {
        tags.push(src.slice(i, j + 1).replace(/\s+/g, " "));
        break;
      }
    }
  }
  return tags;
}

describe("no create screen stacks bars over a single control", () => {
  it('asks for more than one bar only alongside shape="cards"', () => {
    const files = execSync('git ls-files "src/**/*.tsx"', { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    const offenders: string[] = [];
    for (const f of files) {
      for (const tag of pickerSurfaceTags(readFileSync(f, "utf8"))) {
        const rows = /\brows=\{(\d+)\}/.exec(tag);
        // A non-literal `rows={n}` is a computed count — it can only come from
        // the data, which is the derived case this rule is asking for.
        if (rows && Number(rows[1]) > 1 && !/shape="cards"/.test(tag)) {
          offenders.push(`${f} :: ${tag}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("finds the call sites it claims to scan (the scan itself is not vacuous)", () => {
    const files = execSync('git ls-files "src/**/*.tsx"', { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    const tags = files.flatMap((f) => pickerSurfaceTags(readFileSync(f, "utf8")));
    // Servers create alone holds a dozen; a scan that suddenly matches nothing
    // has stopped guarding rather than started passing.
    expect(tags.length).toBeGreaterThan(10);
  });
});
