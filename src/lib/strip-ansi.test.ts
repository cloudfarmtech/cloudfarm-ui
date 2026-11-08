/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";
import { stripAnsi } from "./strip-ansi";

describe("stripAnsi", () => {
  it("removes SGR color/style escape sequences", () => {
    const input = "\x1b[0;1;39mReached\x1b[0m target Multi-User System.";
    expect(stripAnsi(input)).toBe("Reached target Multi-User System.");
  });

  it("removes multiple sequences across a multi-line console tail", () => {
    const input =
      "[  \x1b[0;32m OK \x1b[0m] Started \x1b[0;1;39mRun anager for Device Events\x1b[0m.\n" +
      "\x1b[0;1;39mReached target Basic System.\x1b[0m";
    expect(stripAnsi(input)).toBe(
      "[   OK ] Started Run anager for Device Events.\n" + "Reached target Basic System."
    );
  });

  it("removes other common CSI forms (cursor moves, clear-line) without touching text", () => {
    // Cursor-up + clear-line + carriage-return-style sequences some cloud-init
    // logs emit around progress lines.
    const input = "\x1b[2K\x1b[1Adone\x1b[0m";
    expect(stripAnsi(input)).toBe("done");
  });

  it("leaves plain text with no escape sequences untouched", () => {
    const input = "Booting kernel...\nMounted /dev/sda1.";
    expect(stripAnsi(input)).toBe(input);
  });

  // The ESC (0x1b) byte can be lost earlier in decode, so remnants arrive as
  // bare `[0;1;39m` with no leading ESC. A pattern that requires `\x1b\[` would
  // leave those bare SGR remnants behind. This fixture carries both forms on one
  // line: they must both go, text preserved.
  it("removes both ESC-prefixed AND bare (ESC-lost) SGR sequences", () => {
    const input = "\x1b[0;32mStarting\x1b[0m getty on [0;1;39mtty1[0m now.";
    expect(stripAnsi(input)).toBe("Starting getty on tty1 now.");
  });

  // Negative guards: the bare-CSI branch must be SGR-shaped
  // (`[<digits/;>m`), so ordinary log tokens with brackets are NOT eaten.
  it("does not eat bracketed log text that is not an SGR sequence", () => {
    expect(stripAnsi("[info] server ready")).toBe("[info] server ready");
    expect(stripAnsi("array foo[0] loaded")).toBe("array foo[0] loaded");
    expect(stripAnsi("[  OK  ] Reached target.")).toBe("[  OK  ] Reached target.");
  });

  it("strips an OSC sequence (window-title set) terminated by BEL", () => {
    const input = "before\x1b]0;my-title\x07after";
    expect(stripAnsi(input)).toBe("beforeafter");
  });

  // U+FFFD may be irrecoverable (Nova already returned lossy bytes) — we strip
  // it cosmetically, NOT recover it.
  it("strips U+FFFD replacement characters cosmetically", () => {
    expect(stripAnsi("caf� started")).toBe("caf started");
  });

  it("handles empty and null-ish input safely", () => {
    expect(stripAnsi("")).toBe("");
  });
});
