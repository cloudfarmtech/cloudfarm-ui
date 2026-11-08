import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";

import { useDialogResetKey } from "./use-dialog-reset-key";

describe("useDialogResetKey", () => {
  it("does not change while staying closed", () => {
    const { result, rerender } = renderHook(({ open }) => useDialogResetKey(open), {
      initialProps: { open: false },
    });
    const first = result.current;
    rerender({ open: false });
    expect(result.current).toBe(first);
  });

  it("bumps once on the closed→open edge", () => {
    const { result, rerender } = renderHook(({ open }) => useDialogResetKey(open), {
      initialProps: { open: false },
    });
    const closed = result.current;
    rerender({ open: true });
    const opened = result.current;
    expect(opened).not.toBe(closed);
  });

  it("does not change on the open→closed edge — the close animation must play on the same instance", () => {
    const { result, rerender } = renderHook(({ open }) => useDialogResetKey(open), {
      initialProps: { open: true },
    });
    const opened = result.current;
    rerender({ open: false });
    expect(result.current).toBe(opened);
  });

  it("bumps again on the next open, after a close", () => {
    const { result, rerender } = renderHook(({ open }) => useDialogResetKey(open), {
      initialProps: { open: false },
    });
    rerender({ open: true });
    const firstOpen = result.current;
    rerender({ open: false });
    rerender({ open: true });
    const secondOpen = result.current;
    expect(secondOpen).not.toBe(firstOpen);
  });

  it("changes when the target changes while the dialog stays open", () => {
    const { result, rerender } = renderHook(
      ({ open, target }: { open: boolean; target: string }) => useDialogResetKey(open, target),
      { initialProps: { open: true, target: "a" } },
    );
    const forA = result.current;
    rerender({ open: true, target: "b" });
    expect(result.current).not.toBe(forA);
  });

  it("does not bump merely because the target changes while closed", () => {
    const { result, rerender } = renderHook(
      ({ open, target }: { open: boolean; target: string }) => useDialogResetKey(open, target),
      { initialProps: { open: false, target: "a" } },
    );
    const closedA = result.current;
    rerender({ open: false, target: "b" });
    // The epoch is unchanged; only the target segment differs.
    expect(result.current).not.toBe(closedA);
    expect(result.current.split(":")[0]).toBe(closedA.split(":")[0]);
  });
});
