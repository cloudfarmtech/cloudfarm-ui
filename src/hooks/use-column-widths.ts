import * as React from "react";

import { useColumnResizeDrag } from "@/hooks/use-column-resize-drag";
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect";
import {
  TABLE_RESIZED_COLUMN_MIN_WIDTH,
  type ColumnWidthStorage,
  type ColumnWidths,
} from "@/lib/table-layout";

export interface UseColumnWidthsOptions {
  /** Where the widths persist. Null or undefined keeps them in memory only. */
  persistKey: string | null | undefined;
  /** The wire shape behind `persistKey`. */
  storage: ColumnWidthStorage;
  /** The current column ids, handed to `storage.read`. */
  columnIds: readonly string[];
  /** The narrowest a dragged column gets. @default TABLE_RESIZED_COLUMN_MIN_WIDTH */
  minWidth?: number;
}

export interface ColumnWidthsState {
  /** Stored or dragged widths by column id; null until one exists. */
  widths: ColumnWidths | null;
  /**
   * Starts a drag on `key`. `base` is the full width map the drag starts from
   * (it must hold `key`): the caller decides how to measure or default it, and
   * the dragged result is `{ ...base, [key]: width }`.
   */
  startResize(e: React.MouseEvent | React.TouchEvent, key: string, base: ColumnWidths): void;
  /** Clears the stored widths and the in-memory ones. */
  reset(): void;
  /** True from the start of a drag until one tick after its pointer-up. */
  resizingRef: React.RefObject<boolean>;
}

/**
 * The one owner of column-resize state and width persistence, shared by
 * `DataTable` and `SubResourceTable`. It owns the width map, its hydration
 * from storage, its write-back, and the clamped drag-to-width step on top of
 * the `useColumnResizeDrag` engine. The callers keep what differs: handle
 * rendering, how a drag's `base` is built, and how widths become tracks.
 *
 * Stored widths live in the browser's own storage, which the server cannot
 * read. Seeding them during render would make the server and the hydrating
 * client emit different markup, so `widths` is always null on the first render
 * and the stored map is adopted in a layout effect — after hydration, before
 * paint. It is read once per `persistKey`; a later drag owns the state from
 * then on.
 */
export function useColumnWidths({
  persistKey,
  storage,
  columnIds,
  minWidth = TABLE_RESIZED_COLUMN_MIN_WIDTH,
}: UseColumnWidthsOptions): ColumnWidthsState {
  const [widths, setWidths] = React.useState<ColumnWidths | null>(null);
  const hydratedFor = React.useRef<string | null>(null);
  useIsomorphicLayoutEffect(() => {
    if (!persistKey || hydratedFor.current === persistKey) return;
    hydratedFor.current = persistKey;
    const stored = storage.read(persistKey, columnIds);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time client-only mount hydration from the browser's own storage
    if (stored && Object.keys(stored).length) setWidths(stored);
  }, [persistKey, storage, columnIds]);

  React.useEffect(() => {
    // `!widths` is load-bearing: it stops the pre-hydration render (and every
    // render before a real resize) from writing an empty map over whatever is
    // already stored.
    if (!persistKey || !widths) return;
    storage.write(persistKey, widths);
  }, [persistKey, storage, widths]);

  const resizingRef = React.useRef(false);
  const startDrag = useColumnResizeDrag();

  const startResize = (
    e: React.MouseEvent | React.TouchEvent,
    key: string,
    base: ColumnWidths,
  ) => {
    resizingRef.current = true;
    const startW = base[key];
    startDrag(e, {
      onDelta: (dx) => {
        const w = Math.max(minWidth, Math.round(startW + dx));
        setWidths((prev) => {
          if (prev && prev[key] === w && Object.keys(base).every((id) => prev[id] != null)) {
            return prev;
          }
          return { ...base, [key]: w };
        });
      },
      onEnd: () => {
        setTimeout(() => {
          resizingRef.current = false;
        }, 0);
      },
    });
  };

  const reset = () => {
    if (persistKey) storage.clear?.(persistKey);
    setWidths(null);
  };

  return { widths, startResize, reset, resizingRef };
}
