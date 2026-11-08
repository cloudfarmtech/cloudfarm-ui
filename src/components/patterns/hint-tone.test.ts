import { describe, it, expect } from "vitest";
import { hintToneIcon, type HintTone } from "./hint-tone";

describe("hintToneIcon", () => {
  it.each<[HintTone, string]>([
    ["info", "info"],
    ["warning", "alert"],
    ["error", "alert"],
  ])("maps %s to the %s glyph", (tone, expected) => {
    expect(hintToneIcon(tone)).toBe(expected);
  });
});
