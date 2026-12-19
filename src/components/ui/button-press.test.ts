import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";
import * as motionReact from "motion/react";
import { usePressTap, PRESS_SPRING } from "./button-press";

// `useReducedMotion` resolves `prefers-reduced-motion` once at module scope
// (see src/test/setup.ts) rather than re-querying `matchMedia` per render, so
// a local `matchMedia` override does not reach it. Mocking the hook itself is
// the reliable seam — everything else in "motion/react" passes through real.
vi.mock("motion/react", async (importOriginal) => {
  const actual = await importOriginal<typeof motionReact>();
  return { ...actual, useReducedMotion: vi.fn(() => false) };
});

afterEach(() => {
  vi.mocked(motionReact.useReducedMotion).mockReturnValue(false);
});

describe("usePressTap", () => {
  it("returns the regular scale+y target for a plain button", () => {
    const { result } = renderHook(() => usePressTap({}));
    expect(result.current).toEqual({ scale: 0.98, y: 1, transition: PRESS_SPRING });
  });

  it("returns the compact scale-only target for an icon button, with no y", () => {
    const { result } = renderHook(() => usePressTap({ compact: true }));
    expect(result.current).toEqual({ scale: 0.96, transition: PRESS_SPRING });
  });

  it("uses the spring stiffness 600 / damping 32 / mass 0.4 for both shapes", () => {
    expect(PRESS_SPRING).toEqual({ type: "spring", stiffness: 600, damping: 32, mass: 0.4 });
  });

  it.each([
    { name: "a disabled regular button", options: { disabled: true }, reduced: false },
    { name: "a disabled compact button", options: { compact: true, disabled: true }, reduced: false },
    { name: "prefers-reduced-motion, regular shape", options: {}, reduced: true },
    { name: "prefers-reduced-motion, compact shape", options: { compact: true }, reduced: true },
  ])("withholds the animation for $name", ({ options, reduced }) => {
    vi.mocked(motionReact.useReducedMotion).mockReturnValue(reduced);
    const { result } = renderHook(() => usePressTap(options));
    expect(result.current).toBeUndefined();
  });
});
