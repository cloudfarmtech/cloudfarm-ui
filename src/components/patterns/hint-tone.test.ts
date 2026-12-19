import { describe, it, expect } from "vitest";
import { hintToneIcon, hintToneRole, type HintTone } from "./hint-tone";

describe("hintToneIcon", () => {
  it.each<[HintTone, string]>([
    ["info", "info"],
    ["warning", "alert"],
    ["error", "alert"],
  ])("maps %s to the %s glyph", (tone, expected) => {
    expect(hintToneIcon(tone)).toBe(expected);
  });
});

describe("hintToneRole", () => {
  it.each<[HintTone, "alert" | undefined]>([
    ["info", undefined],
    ["warning", "alert"],
    ["error", "alert"],
  ])("maps %s to role %s", (tone, expected) => {
    expect(hintToneRole(tone)).toBe(expected);
  });
});
