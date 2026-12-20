import * as React from "react";
import { renderToString } from "react-dom/server";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useColumnWidths, type UseColumnWidthsOptions } from "./use-column-widths";
import {
  TABLE_RESIZED_COLUMN_MIN_WIDTH,
  type ColumnWidthStorage,
  type ColumnWidths,
} from "@/lib/table-layout";

/** An in-memory store whose every call is observable. */
function makeStore(initial: Record<string, ColumnWidths> = {}) {
  const data: Record<string, ColumnWidths> = { ...initial };
  const storage = {
    read: vi.fn((key: string) => data[key] ?? null),
    write: vi.fn((key: string, widths: ColumnWidths) => {
      data[key] = widths;
    }),
    clear: vi.fn((key: string) => {
      delete data[key];
    }),
  } satisfies ColumnWidthStorage;
  return { data, storage };
}

const COLUMN_IDS = ["name", "cidr"] as const;
const BASE: ColumnWidths = { name: 200, cidr: 120 };

function mouseDown(clientX: number) {
  return {
    clientX,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as React.MouseEvent;
}
const moveMouse = (clientX: number) =>
  act(() => {
    document.dispatchEvent(new MouseEvent("mousemove", { clientX }));
  });
const releaseMouse = () =>
  act(() => {
    document.dispatchEvent(new MouseEvent("mouseup"));
  });

function setup(
  store: ReturnType<typeof makeStore>,
  overrides: Partial<UseColumnWidthsOptions> = {},
) {
  return renderHook(
    (props: Partial<UseColumnWidthsOptions>) =>
      useColumnWidths({
        persistKey: "t",
        storage: store.storage,
        columnIds: COLUMN_IDS,
        ...props,
      }),
    { initialProps: overrides },
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe("useColumnWidths — hydration", () => {
  it("the first render carries no stored width, even with a populated store", () => {
    const store = makeStore({ t: { name: 310 } });
    let seen: ColumnWidths | null | undefined;
    function Probe() {
      seen = useColumnWidths({
        persistKey: "t",
        storage: store.storage,
        columnIds: COLUMN_IDS,
      }).widths;
      return null;
    }
    renderToString(<Probe />);
    expect(seen).toBeNull();
    expect(store.storage.read).not.toHaveBeenCalled();
  });

  it("adopts the stored widths after mount", () => {
    const store = makeStore({ t: { name: 310 } });
    const { result } = setup(store);
    expect(result.current.widths).toEqual({ name: 310 });
    expect(store.storage.read).toHaveBeenCalledWith("t", COLUMN_IDS);
  });

  it("leaves widths null when the store holds nothing", () => {
    const store = makeStore();
    const { result } = setup(store);
    expect(result.current.widths).toBeNull();
  });

  it("reads once per persistKey, and reads again for a new one", () => {
    const store = makeStore({ a: { name: 100 }, b: { name: 150 } });
    const { result, rerender } = setup(store, { persistKey: "a" });
    expect(result.current.widths).toEqual({ name: 100 });
    expect(store.storage.read).toHaveBeenCalledTimes(1);

    store.data.a = { name: 999 };
    rerender({ persistKey: "a", columnIds: ["name", "cidr"] });
    expect(store.storage.read).toHaveBeenCalledTimes(1);
    expect(result.current.widths).toEqual({ name: 100 });

    rerender({ persistKey: "b" });
    expect(store.storage.read).toHaveBeenCalledTimes(2);
    expect(store.storage.read).toHaveBeenLastCalledWith("b", COLUMN_IDS);
    expect(result.current.widths).toEqual({ name: 150 });
  });
});

describe("useColumnWidths — dragging and persistence", () => {
  it("writes nothing on mount and writes once a drag passes the threshold", () => {
    const store = makeStore();
    const { result } = setup(store);
    expect(store.storage.write).not.toHaveBeenCalled();

    act(() => result.current.startResize(mouseDown(100), "name", BASE));
    expect(store.storage.write).not.toHaveBeenCalled();
    moveMouse(140);
    releaseMouse();

    expect(result.current.widths).toEqual({ name: 240, cidr: 120 });
    expect(store.storage.write).toHaveBeenLastCalledWith("t", { name: 240, cidr: 120 });
  });

  it("a 1-2px drift changes no state and writes nothing", () => {
    const store = makeStore();
    const { result } = setup(store);
    act(() => result.current.startResize(mouseDown(100), "name", BASE));
    moveMouse(102);
    moveMouse(99);
    releaseMouse();
    expect(result.current.widths).toBeNull();
    expect(store.storage.write).not.toHaveBeenCalled();
  });

  it("clamps at the default floor, and the result is { ...base, [key]: w }", () => {
    const store = makeStore();
    const { result } = setup(store);
    act(() => result.current.startResize(mouseDown(500), "name", BASE));
    moveMouse(100); // dx -400 → 200 - 400 < floor
    releaseMouse();
    expect(TABLE_RESIZED_COLUMN_MIN_WIDTH).toBe(64);
    expect(result.current.widths).toEqual({ ...BASE, name: 64 });
  });

  it("clamps at a custom minWidth", () => {
    const store = makeStore();
    const { result } = setup(store, { minWidth: 90 });
    act(() => result.current.startResize(mouseDown(500), "cidr", BASE));
    moveMouse(300);
    releaseMouse();
    expect(result.current.widths).toEqual({ ...BASE, cidr: 90 });
  });

  it("keeps the same state object while the clamped width does not change", () => {
    const store = makeStore();
    const { result } = setup(store);
    act(() => result.current.startResize(mouseDown(500), "name", BASE));
    moveMouse(100);
    const first = result.current.widths;
    moveMouse(50);
    expect(result.current.widths).toBe(first);
    releaseMouse();
  });

  it("starts from the base the caller supplies, not from stored widths", () => {
    const store = makeStore({ t: { name: 310 } });
    const { result } = setup(store);
    act(() => result.current.startResize(mouseDown(100), "name", { name: 200 }));
    moveMouse(110);
    releaseMouse();
    expect(result.current.widths).toEqual({ name: 210 });
  });
});

describe("useColumnWidths — reset", () => {
  it("clears the store and the state, and nothing is rewritten afterwards", () => {
    const store = makeStore({ t: { name: 310 } });
    const { result } = setup(store);
    expect(result.current.widths).toEqual({ name: 310 });
    store.storage.write.mockClear();

    act(() => result.current.reset());
    expect(store.storage.clear).toHaveBeenCalledWith("t");
    expect(result.current.widths).toBeNull();
    expect(store.storage.write).not.toHaveBeenCalled();
    expect(store.data.t).toBeUndefined();
  });

  it("works for a storage with no clear", () => {
    const store = makeStore({ t: { name: 310 } });
    const storage: ColumnWidthStorage = {
      read: store.storage.read,
      write: store.storage.write,
    };
    const { result } = renderHook(() =>
      useColumnWidths({ persistKey: "t", storage, columnIds: COLUMN_IDS }),
    );
    act(() => result.current.reset());
    expect(result.current.widths).toBeNull();
  });
});

describe("useColumnWidths — resizingRef", () => {
  it("is true during a drag and false after mouseup plus one tick", () => {
    vi.useFakeTimers();
    const store = makeStore();
    const { result } = setup(store);
    expect(result.current.resizingRef.current).toBe(false);

    act(() => result.current.startResize(mouseDown(100), "name", BASE));
    expect(result.current.resizingRef.current).toBe(true);
    moveMouse(140);
    expect(result.current.resizingRef.current).toBe(true);

    releaseMouse();
    expect(result.current.resizingRef.current).toBe(true);
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(result.current.resizingRef.current).toBe(false);
  });
});

describe("useColumnWidths — no persistKey", () => {
  it.each([null, undefined])("never reads or writes for %s, and still resizes in memory", (key) => {
    const store = makeStore({ t: { name: 310 } });
    const { result } = setup(store, { persistKey: key });
    expect(result.current.widths).toBeNull();

    act(() => result.current.startResize(mouseDown(100), "name", BASE));
    moveMouse(140);
    releaseMouse();
    expect(result.current.widths).toEqual({ name: 240, cidr: 120 });

    act(() => result.current.reset());
    expect(result.current.widths).toBeNull();
    expect(store.storage.read).not.toHaveBeenCalled();
    expect(store.storage.write).not.toHaveBeenCalled();
    expect(store.storage.clear).not.toHaveBeenCalled();
  });
});
