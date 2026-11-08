/**
 * @vitest-environment node
 */
/**
 * dialog-size-scale.test.ts — the dialog width scale is CLOSED, and every step
 * on it is a token.
 *
 * Size is a property of a ROLE, not a screen choice, so the scale is the one
 * place a dialog's width may be decided: compact 440 (confirm) · narrow 480
 * (form, a single short column) · standard 520 (confirm with a pre-flight) ·
 * wide 660 (view, form).
 *
 * Checked at source, because the thing that must not drift is the pairing
 * between the union, the class map, the CSS class and the token — a rendering
 * test would pass with any three of the four in place.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");

const SCALE = [
  { name: "compact", px: 440 },
  { name: "narrow", px: 480 },
  { name: "standard", px: 520 },
  { name: "wide", px: 660 },
] as const;

describe("dialog width scale", () => {
  const shell = read("./DialogShell.tsx");
  const css = read("./DialogShell.module.css");
  const tokens = read("../../styles/tokens/spacing.css");

  it.each(SCALE)("$name is a token at $px, wired through a class and the union", ({ name, px }) => {
    // The token is the single source of the number.
    expect(tokens).toMatch(new RegExp(`--dialog-width-${name}:\\s*${px}px`));
    // …the class consumes that token, and nothing else…
    expect(css).toMatch(
      new RegExp(`\\.${name}\\s*\\{[^}]*max-width:\\s*var\\(--dialog-width-${name}\\)`),
    );
    // …and the step exists on both the type union and the class map.
    expect(shell).toMatch(new RegExp(`DialogRoleSize = [^;]*"${name}"`));
    expect(shell).toMatch(new RegExp(`${name}: styles\\.${name},`));
  });

  it("has no step beyond the four — a fifth width is an authoring error, not a new size", () => {
    const union = shell.match(/export type DialogRoleSize = ([^;]+);/);
    expect(union, "DialogRoleSize union not found").toBeTruthy();
    const names = [...union![1].matchAll(/"([a-z]+)"/g)].map((m) => m[1]);
    expect(names).toEqual(SCALE.map((s) => s.name));
  });
});
