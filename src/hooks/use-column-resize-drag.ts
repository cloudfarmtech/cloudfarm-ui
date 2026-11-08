import * as React from "react";

/**
 * Movement below this many px from the pointer origin is ignored — a click or
 * a stray pixel of drift on a resize handle must not count as a resize. Both
 * `DataTable` and `SubResourceTable` share this default; `SubResourceTable`
 * additionally uses it to decide whether to freeze its template at all.
 */
export const COLUMN_DRAG_THRESHOLD_PX = 3;

export interface ColumnDragOptions {
  /** Movement below this many px from the pointer origin is ignored. @default 3 */
  threshold?: number;
  /** Signed px delta from the pointer origin, on every qualifying move. */
  onDelta: (dx: number) => void;
  /** After the listeners are detached — on pointer-up or on unmount mid-drag. */
  onEnd?: () => void;
}

/**
 * The pointer-drag engine shared by every column-resize handle in the
 * product. It owns ONLY the DOM plumbing — origin capture, document-level
 * move/up listeners (mouse and touch), the threshold gate, and cleanup on end
 * or on unmount. No clamping, no width maths, no storage: the caller turns
 * `onDelta` into a column width however its own layout model requires
 * (`DataTable` sets one column; `SubResourceTable` freezes every track first).
 *
 * `threshold` is a per-move check against the ORIGIN, not an arm-once latch:
 * a pointer that drifts 2px then back to 0 never fires, exactly like a
 * pointer that never left 2px. `SubResourceTable` uses the same semantics.
 */
export function useColumnResizeDrag(): (
  e: React.MouseEvent | React.TouchEvent,
  opts: ColumnDragOptions,
) => void {
  const cleanupRef = React.useRef<(() => void) | null>(null);

  React.useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  return React.useCallback((e, opts) => {
    e.preventDefault();
    e.stopPropagation();
    const { threshold = COLUMN_DRAG_THRESHOLD_PX, onDelta, onEnd } = opts;

    const x0 = "touches" in e ? e.touches[0].clientX : (e as React.MouseEvent).clientX;

    const onMove = (ev: MouseEvent | TouchEvent) => {
      const x =
        "touches" in ev ? ev.touches[0]?.clientX : (ev as MouseEvent).clientX;
      if (x == null) return;
      if (Math.abs(x - x0) < threshold) return;
      onDelta(x - x0);
    };
    const onUp = () => {
      detach();
      onEnd?.();
    };
    const detach = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onUp);
      cleanupRef.current = null;
    };

    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onUp);
    cleanupRef.current = detach;
  }, []);
}
