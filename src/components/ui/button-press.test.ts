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

  it("withholds the animation for a disabled regular button", () => {
    const { result } = renderHook(() => usePressTap({ disabled: true }));
    expect(result.current).toBeUndefined();
  });

  it("withholds the animation for a disabled compact button", () => {
    const { result } = renderHook(() => usePressTap({ compact: true, disabled: true }));
    expect(result.current).toBeUndefined();
  });

  it("withholds scale/y under prefers-reduced-motion, regular shape", () => {
    vi.mocked(motionReact.useReducedMotion).mockReturnValue(true);
    const { result } = renderHook(() => usePressTap({}));
    expect(result.current).toBeUndefined();
  });

  it("withholds scale/y under prefers-reduced-motion, compact shape", () => {
    vi.mocked(motionReact.useReducedMotion).mockReturnValue(true);
    const { result } = renderHook(() => usePressTap({ compact: true }));
    expect(result.current).toBeUndefined();
  });
});
