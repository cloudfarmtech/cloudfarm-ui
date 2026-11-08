/**
 * @vitest-environment node
 */
/**
 * key-value-section-actions-reveal.test.ts — the row-action track's
 * hover/focus reveal must stay opacity-only. The buttons stay
 * in the tab order at `opacity: 0` and `:focus-within` raises them to
 * `opacity: 1` — never `display: none`, never `visibility: hidden`, either of
 * which would drop them from the tab order and make a gated action's reason
 * unreachable to a keyboard user even though the DOM still has a button.
 *
 * jsdom does not apply CSS Module pseudo-classes (`:hover`, `:focus-within`),
 * so no render test can see this regress — a row's `.actions` span always
 * renders with the same `className` regardless of what the stylesheet does
 * with it. Asserted at the source level instead, same class of check as
 * section-state-skeleton-cols-retired.test.ts.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

function actionsSection(): string {
  const css = readFileSync(resolve(__dirname, "./KeyValueSection.module.css"), "utf8");
  // Everything from the `.actions` base rule through its hover/focus-within
  // reveal rule, up to the blank line before the next rule (`.empty`).
  const m = css.match(/(\.actions\s*\{[\s\S]*?)\n\n\.empty/);
  if (!m) throw new Error(".actions rule not found in KeyValueSection.module.css");
  return m[1];
}

describe("KeyValueSection's .actions track reveals via opacity only", () => {
  it("sits at opacity: 0 at rest", () => {
    expect(actionsSection()).toMatch(/opacity:\s*0\s*;/);
  });

  it("is raised to opacity: 1 on :hover and :focus-within (never a different mechanism)", () => {
    expect(actionsSection()).toMatch(/\.row:hover \.actions,\s*\n\.row:focus-within \.actions \{ opacity: 1; \}/);
  });

  it("never uses display: none to hide it — that would drop the buttons from the tab order", () => {
    expect(actionsSection()).not.toMatch(/display:\s*none/);
  });

  it("never uses visibility: hidden to hide it — that would drop the buttons from the tab order too", () => {
    expect(actionsSection()).not.toMatch(/visibility:\s*hidden/);
  });
});
