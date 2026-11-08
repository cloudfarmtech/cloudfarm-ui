/**
 * @vitest-environment node
 */
/**
 * field-motion.test.ts — the form field's motion is ONE rule, and the four
 * fields that render it stay in step.
 *
 * A field animates colour and nothing else. All four properties have to be
 * named: focus and `aria-invalid` repaint the border, `disabled`/`readOnly`
 * repaint the fill, so with `border-color`/`background-color` left out the
 * border snaps to `--color-ring` while the ring under it fades in over 150ms —
 * one gesture on two clocks. The rationale lives at the family root, in
 * input.tsx.
 *
 * Checked at source, and across all four files at once, because the thing that
 * must not drift is the AGREEMENT between them: a per-component rendering test
 * passes happily while an Input and the Select beside it in the same dialog
 * move on different clocks, which is the whole failure this pins.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");

/** The one transition every form field renders. */
const FIELD_TRANSITION = "transition-[color,background-color,border-color,box-shadow]";

const FIELDS = [
  { name: "Input", file: "./input.tsx" },
  { name: "Select", file: "./select.tsx" },
  { name: "Textarea", file: "./textarea.tsx" },
  { name: "DatePicker trigger", file: "./date-picker.tsx" },
] as const;

describe("form field motion", () => {
  it.each(FIELDS)("$name eases colour, border and background on one clock", ({ file }) => {
    expect(read(file)).toContain(FIELD_TRANSITION);
  });

  it.each(FIELDS)("$name carries no half of the rule on its own", ({ file }) => {
    // This pair leaves the border snapping, so no field may carry it.
    expect(read(file)).not.toContain("transition-[color,box-shadow]");
  });

  it.each(FIELDS)("$name adds no duration or easing utility of its own", ({ file }) => {
    // Tailwind's defaults for this transition are already --dur-fast (150ms)
    // and --ease-standard. A field that spells out its own clock has left the
    // family — so the check is scoped to the ONE class literal carrying the
    // transition, not the whole file, which may legitimately animate something
    // else (the DatePicker's calendar popover).
    const src = read(file);
    const at = src.indexOf(FIELD_TRANSITION);
    const literal = src.slice(src.lastIndexOf('"', at) + 1, src.indexOf('"', at));
    expect(literal).toContain(FIELD_TRANSITION);
    expect(literal).not.toMatch(/\bduration-\d/);
    expect(literal).not.toMatch(/\bease-(in|out|linear|\[)/);
  });
});
