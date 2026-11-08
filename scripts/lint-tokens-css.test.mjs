import { describe, it, expect } from "vitest";
import { countPx, planWriteBaseline } from "./lint-tokens-css.mjs";

describe("countPx", () => {
  it("counts type and spacing px", () => {
    expect(countPx(".a { gap: 7px; font-size: 13.5px; }")).toBe(2);
  });

  it("does not count hairlines", () => {
    expect(countPx(".a { border: 1px solid red; outline: 2px; margin: 0px; }")).toBe(0);
  });

  it("does not count px inside a token reference", () => {
    expect(countPx(".a { font-size: var(--fs-cell); }")).toBe(0);
  });

  it("counts a px literal used as a var() fallback", () => {
    expect(countPx(".a { font-size: var(--fs-cell, 13.5px); }")).toBe(1);
  });

  it("counts a decimal half-step once, not twice", () => {
    expect(countPx(".a { font-size: 12.5px; }")).toBe(1);
  });

  it("counts each occurrence on a shorthand line", () => {
    expect(countPx(".a { padding: 4px 8px; }")).toBe(2);
  });

  it("does not count px mentioned only in a comment", () => {
    expect(countPx("/* 160px label column */\n.a { color: red; }")).toBe(0);
  });

  it("counts a hairline that is multiplied inside calc()", () => {
    expect(countPx(".a { width: calc(1px * 16); }")).toBe(1);
  });

  it("does not count a hairline that is only added inside calc()", () => {
    expect(countPx(".a { width: calc(1px + 2px); }")).toBe(0);
  });
});

describe("planWriteBaseline", () => {
  it("refuses when a baselined file's count rises, and names it", () => {
    const plan = planWriteBaseline({ "a.module.css": 5 }, { "a.module.css": 3 }, false);
    expect(plan.refused).toBe(true);
    expect(plan.increased).toEqual([{ file: "a.module.css", count: 5, base: 3 }]);
  });

  it("accepts a rise when --force is set", () => {
    const plan = planWriteBaseline({ "a.module.css": 5 }, { "a.module.css": 3 }, true);
    expect(plan.refused).toBe(false);
  });

  it("allows a lower count on an already-frozen file without --force", () => {
    const plan = planWriteBaseline({ "a.module.css": 1 }, { "a.module.css": 3 }, false);
    expect(plan.refused).toBe(false);
  });

  it("allows a brand-new file at any count without --force", () => {
    const plan = planWriteBaseline({ "new.module.css": 40 }, {}, false);
    expect(plan.refused).toBe(false);
  });

  it("allows a file that dropped out of the tree entirely without --force", () => {
    const plan = planWriteBaseline({}, { "gone.module.css": 3 }, false);
    expect(plan.refused).toBe(false);
  });
});
