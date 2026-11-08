import { renderHook } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import type * as React from "react";

import { useColumnResizeDrag, COLUMN_DRAG_THRESHOLD_PX } from "./use-column-resize-drag";

function fakeMouseDown(clientX: number) {
  return {
    clientX,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as React.MouseEvent;
}

function moveMouse(clientX: number) {
  document.dispatchEvent(new MouseEvent("mousemove", { clientX }));
}

function releaseMouse() {
  document.dispatchEvent(new MouseEvent("mouseup"));
}

describe("useColumnResizeDrag", () => {
  it("calls preventDefault/stopPropagation on the origin event", () => {
    const { result } = renderHook(() => useColumnResizeDrag());
    const onDelta = vi.fn();
    const e = fakeMouseDown(100);
    result.current(e, { onDelta });
    expect(e.preventDefault).toHaveBeenCalled();
    expect(e.stopPropagation).toHaveBeenCalled();
  });

  it("never calls onDelta for a move below the threshold", () => {
    const { result } = renderHook(() => useColumnResizeDrag());
    const onDelta = vi.fn();
    result.current(fakeMouseDown(100), { onDelta });

    moveMouse(100 + COLUMN_DRAG_THRESHOLD_PX - 1);
    expect(onDelta).not.toHaveBeenCalled();
  });

  it("calls onDelta with the signed delta once movement passes the threshold", () => {
    const { result } = renderHook(() => useColumnResizeDrag());
    const onDelta = vi.fn();
    result.current(fakeMouseDown(100), { onDelta });

    moveMouse(100 + COLUMN_DRAG_THRESHOLD_PX);
    expect(onDelta).toHaveBeenCalledWith(COLUMN_DRAG_THRESHOLD_PX);

    moveMouse(80);
    expect(onDelta).toHaveBeenLastCalledWith(-20);
  });

  it("honors a caller-supplied threshold", () => {
    const { result } = renderHook(() => useColumnResizeDrag());
    const onDelta = vi.fn();
    result.current(fakeMouseDown(100), { onDelta, threshold: 10 });

    moveMouse(105);
    expect(onDelta).not.toHaveBeenCalled();

    moveMouse(111);
    expect(onDelta).toHaveBeenCalledWith(11);
  });

  it("calls onEnd on mouseup and stops delivering onDelta afterwards", () => {
    const { result } = renderHook(() => useColumnResizeDrag());
    const onDelta = vi.fn();
    const onEnd = vi.fn();
    result.current(fakeMouseDown(100), { onDelta, onEnd });

    moveMouse(120);
    expect(onDelta).toHaveBeenCalledTimes(1);

    releaseMouse();
    expect(onEnd).toHaveBeenCalledTimes(1);

    moveMouse(140);
    expect(onDelta).toHaveBeenCalledTimes(1);
  });

  it("detaches its listeners on unmount mid-drag — no further onDelta", () => {
    const { result, unmount } = renderHook(() => useColumnResizeDrag());
    const onDelta = vi.fn();
    result.current(fakeMouseDown(100), { onDelta });

    moveMouse(120);
    expect(onDelta).toHaveBeenCalledTimes(1);

    unmount();

    moveMouse(200);
    expect(onDelta).toHaveBeenCalledTimes(1);
  });

  it("supports touch events, reading the first touch point", () => {
    const { result } = renderHook(() => useColumnResizeDrag());
    const onDelta = vi.fn();
    const e = {
      touches: [{ clientX: 50 }],
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as React.TouchEvent;
    result.current(e, { onDelta });

    const move = new Event("touchmove", { cancelable: true }) as unknown as TouchEvent & {
      touches: { clientX: number }[];
    };
    Object.defineProperty(move, "touches", { value: [{ clientX: 60 }] });
    document.dispatchEvent(move);

    expect(onDelta).toHaveBeenCalledWith(10);
  });
});
