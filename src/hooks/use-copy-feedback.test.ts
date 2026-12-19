import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { COPIED_FEEDBACK_MS, useCopyFeedback } from "./use-copy-feedback";

function stubClipboard(writeText: (v: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
}

describe("useCopyFeedback", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads copied only after the write lands, then reverts", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    const { result } = renderHook(() => useCopyFeedback());
    expect(result.current.copied).toBe(false);

    await act(async () => {
      await expect(result.current.copy("abc")).resolves.toBe(true);
    });
    expect(writeText).toHaveBeenCalledWith("abc");
    expect(result.current.copied).toBe(true);

    act(() => vi.advanceTimersByTime(COPIED_FEEDBACK_MS - 1));
    expect(result.current.copied).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.copied).toBe(false);
  });

  it("restarts the window on a second copy", async () => {
    vi.useFakeTimers();
    stubClipboard(vi.fn().mockResolvedValue(undefined));
    const { result } = renderHook(() => useCopyFeedback());
    await act(async () => {
      await result.current.copy("a");
    });
    act(() => vi.advanceTimersByTime(COPIED_FEEDBACK_MS - 100));
    await act(async () => {
      await result.current.copy("b");
    });
    act(() => vi.advanceTimersByTime(COPIED_FEEDBACK_MS - 100));
    expect(result.current.copied).toBe(true);
  });

  it("never reads copied when the write is refused", async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error("denied")));
    const { result } = renderHook(() => useCopyFeedback());
    await act(async () => {
      await expect(result.current.copy("abc")).resolves.toBe(false);
    });
    expect(result.current.copied).toBe(false);
  });
});
