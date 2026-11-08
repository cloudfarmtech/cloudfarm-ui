/**
 * @vitest-environment node
 */
/**
 * field-hover.test.ts — the field hover is ONE rule, it is the QUIETEST state a
 * field has, and every field renders it.
 *
 * Why this is checked at the stylesheet's source rather than by rendering:
 * jsdom applies no stylesheet and has no pointer, so `:hover` and its
 * precedence against `:focus` are simply unobservable in a unit render. The
 * thing that can actually regress here is the RULE — someone adding a state to
 * a field and not adding it to the guard, or reaching for a transform — so the
 * rule is what gets pinned. Real hover behaviour is a browser check, not this.
 *
 * The priority contract, in one sentence: hover lifts the border only when the
 * field is editable and nothing louder is already speaking. Every state in
 * GUARDED_STATES outranks it.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");

const CSS = read("../../styles/field-hover.css");
const FILE_FIELD_CSS = read("./file-field.module.css");

/** The border-lift rule, from `:is(` to its closing brace. */
const HOVER_RULE = (() => {
  const at = CSS.indexOf(":is(.cf-field:hover");
  expect(at, "the shared border-lift rule is present").toBeGreaterThan(-1);
  return CSS.slice(at, CSS.indexOf("}", CSS.indexOf("border-color", at)));
})();

/**
 * Every state that must WIN against hover.
 *
 * Three of them say "not editable" and three say "something louder is already
 * on screen". Dropping any one is a real regression with a visible symptom,
 * named here so a future reader knows what they are deleting.
 */
const GUARDED_STATES: ReadonlyArray<readonly [selector: string, symptom: string]> = [
  [":disabled", "a disabled field would invite a click it will refuse"],
  ["[readonly]", "a read-only field would invite typing it will swallow"],
  ['[aria-readonly="true"]', "Select's hand-rolled readOnly would invite the same"],
  [":focus", "the hover grey would repaint the focused field's blue border"],
  [":focus-visible", "same, for the keyboard-focused field"],
  [":focus-within", "same, reached through a composite field's shell"],
  ['[aria-expanded="true"]', "an open Combobox would lose its open border"],
  ['[data-state="open"]', "an open DatePicker would lose its open border"],
  ['[aria-invalid="true"]', "an invalid field would lose its red border"],
];

/**
 * The `:not()` arguments, as whole selectors.
 *
 * Compared as an exact set rather than by substring: `:focus` is a substring of
 * `:focus-visible`, so a `toContain(":focus")` stays green after the `:focus`
 * guard is deleted — which is the one mistake that would let the hover grey
 * repaint a focused field's blue border.
 */
const GUARD = (() => {
  // The SELECTOR only — the declaration below it also ends in `)`
  // (`var(--border-strong)`), which would swallow the whole rule.
  const selector = HOVER_RULE.slice(0, HOVER_RULE.indexOf("{")).replace(/\/\*[\s\S]*?\*\//g, "");
  const args = selector.slice(selector.indexOf(":not(") + ":not(".length, selector.lastIndexOf(")"));
  return args
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
})();

describe("field hover — state priority", () => {
  it.each(GUARDED_STATES)("yields to %s, or else %s", (selector) => {
    expect(GUARD).toContain(selector);
  });

  it("guards every state inside the rule's own :not(), not by class order", () => {
    // Source order decides between two same-specificity Tailwind variants, and
    // nothing in a component states that order. One `:not()` on the selector,
    // ahead of the declaration, is what makes the precedence readable and
    // local — so the guard has to hold ALL of them, not a subset spread across
    // several rules.
    expect(GUARD).toEqual(GUARDED_STATES.map(([selector]) => selector));
  });

  it("is confined to pointers that can actually hover", () => {
    // Without this a tap latches the border on for good on touch.
    const media = CSS.lastIndexOf("@media (hover: hover)", CSS.indexOf(":is(.cf-field:hover"));
    expect(media).toBeGreaterThan(-1);
  });

  it("changes the border colour and nothing else", () => {
    const body = HOVER_RULE.slice(HOVER_RULE.indexOf("{") + 1);
    expect(body).toContain("border-color: var(--border-strong)");
    // One declaration. Size, position, fill and shadow all stay put.
    expect(body.split(";").filter((d) => d.trim()).length).toBe(1);
  });
});

describe("field hover — motion", () => {
  it("eases on the shared tokens, never a hand-typed clock", () => {
    const rule = CSS.slice(CSS.indexOf(".cf-field {"), CSS.indexOf("}", CSS.indexOf(".cf-field {")));
    expect(rule).toContain("var(--dur-fast) var(--ease-standard)");
    expect(rule).not.toMatch(/\d+m?s/);
  });

  it("names its properties instead of animating all of them", () => {
    // `transition: all` would sweep in layout properties the moment anyone adds
    // one, which is how a colour hover turns into a reflow.
    expect(CSS).not.toMatch(/transition:\s*all/);
  });

  it("moves nothing — no scale, offset, rotation or new shadow on hover", () => {
    for (const forbidden of ["transform", "scale(", "translate", "rotate"]) {
      expect(CSS).not.toContain(forbidden);
    }
    expect(HOVER_RULE).not.toContain("box-shadow");
  });

  it("keeps the states but drops the travel under reduced motion", () => {
    const at = CSS.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(at).toBeGreaterThan(-1);
    expect(CSS.slice(at)).toContain("transition: none");
  });
});

describe("FileField hover — a fill, not a border", () => {
  const rule = FILE_FIELD_CSS.slice(FILE_FIELD_CSS.indexOf(".target:hover"));

  it("yields to drag-over, focus and disabled", () => {
    const not = rule.slice(0, rule.indexOf("{"));
    expect(not).toContain(".targetDisabled");
    expect(not).toContain(".targetOver");
    expect(not).toContain(".targetFocus");
  });

  it("fills without touching the dashed edge", () => {
    const body = rule.slice(rule.indexOf("{") + 1, rule.indexOf("}"));
    expect(body).toContain("var(--color-surface-muted)");
    expect(body).not.toContain("border");
  });

  it("is confined to pointers that can actually hover", () => {
    expect(FILE_FIELD_CSS.lastIndexOf("@media (hover: hover)", FILE_FIELD_CSS.indexOf(".target:hover"))).toBeGreaterThan(-1);
  });
});
