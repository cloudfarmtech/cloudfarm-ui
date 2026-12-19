"use client";

/**
 * ClipTooltip — the one reveal for a value that is ACTUALLY clipped.
 *
 * A one-line cell truncates with an ellipsis, and the reader still needs the
 * full string. The native `title` attribute is the wrong carrier: it is
 * invisible to the keyboard, unreliable for screen readers, and — worst — it
 * fires on EVERY link whether or not anything is actually cut off, so a name
 * that fits would get a redundant browser tooltip repeating text already on
 * screen. This shows the shared shadcn `Tooltip` on hover AND keyboard focus,
 * and only when the element's own geometry says the text does not fit.
 *
 * `useClipped` is the ResizeObserver implementation shared by the list-table
 * cells, `ResourceNameLink`, the cross-link dialogs and `TagField`.
 * `DetailHeader` and `SubResourceTable` still carry their own
 * `scrollWidth > clientWidth` copies.
 *
 * Sibling of `ReasonTooltip`, which carries "why is this disabled / what does
 * this mean" text. That one always shows; this one shows only on clipping.
 */

import * as React from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** The nearest ancestor that would actually cut this element off — the first one
 *  that hides its overflow. Stops at `<body>`. */
function clippingAncestor(el: HTMLElement): HTMLElement | null {
  let p = el.parentElement;
  while (p && p !== document.body) {
    const overflowX = getComputedStyle(p).overflowX;
    if (overflowX !== "visible") return p;
    p = p.parentElement;
  }
  return null;
}

/** Does `el`'s box extend past `host`'s content edge? 1px of slack either side
 *  absorbs sub-pixel layout. */
function overflowsHost(el: HTMLElement, host: HTMLElement): boolean {
  const box = el.getBoundingClientRect();
  const bounds = host.getBoundingClientRect();
  const cs = getComputedStyle(host);
  const padLeft = parseFloat(cs.paddingLeft) || 0;
  const padRight = parseFloat(cs.paddingRight) || 0;
  return box.right > bounds.right - padRight + 1 || box.left < bounds.left + padLeft - 1;
}

/**
 * Watches one element and reports whether its text is actually clipped.
 * Re-checked on mount and on every resize (the user drags a column narrower,
 * the window changes width, a sibling chip appears beside the name).
 *
 * TWO shapes of clipping exist in this product and both have to register:
 *
 *  1. The element clips ITSELF — `overflow: hidden` + `text-overflow: ellipsis`
 *     on the text-bearing wrapper. That is the sub-table tier
 *     (`SubResourceTable`'s cells, `.linkStrong`, `.monoLink`), and
 *     `scrollWidth > clientWidth` sees it.
 *  2. The CELL clips it — the main list tables size a `<td>` to the column
 *     width and hide its overflow behind a fade mask (`data-table.tsx`), so a
 *     name that does not fit keeps its full intrinsic width and simply extends
 *     past the cell edge. `scrollWidth === clientWidth` there, forever; only
 *     comparing the element's box against its clipping ancestor's finds it.
 *
 * Measuring only (1) would report "never clipped" on every list table. Both
 * are checked, and the ancestor is observed as well as the element — when a
 * column narrows it is the CELL that resizes, not the name inside it.
 *
 * `enabled` must be STATIC for the element's lifetime — see ClipTooltip below
 * for why the tree shape may not change at runtime.
 */
export function useClipped<T extends HTMLElement>(
  /** Re-measure when the rendered value changes. */
  value: unknown,
  enabled = true,
): readonly [React.RefObject<T | null>, boolean] {
  const ref = React.useRef<T>(null);
  const [clipped, setClipped] = React.useState(false);

  React.useEffect(() => {
    if (!enabled) return;
    const el = ref.current;
    if (!el) return;
    // jsdom has no ResizeObserver and reports every width as 0; without it
    // nothing is ever "clipped", which is the correct inert default.
    if (typeof ResizeObserver === "undefined") return;

    let host: HTMLElement | null = null;

    const check = () => {
      // The clipping ancestor is resolved on EVERY check, never captured once.
      // A list table's `<td>` gains its width and `overflow: hidden` in a layout
      // effect after hydration (`data-table.tsx` adopts stored column widths
      // there), so at first paint the nearest overflow-hiding ancestor is still
      // the outer scroll wrapper. Caching that answer would make every name
      // read as "fits" forever: the cell that later does the clipping would be
      // neither measured against nor observed.
      const next = clippingAncestor(el);
      if (next !== host) {
        if (host) ro.unobserve(host);
        host = next;
        if (host) ro.observe(host);
      }

      // Sub-pixel layout means an element that fits exactly can report a
      // scrollWidth a fraction over its clientWidth; 1px of slack keeps a
      // tooltip off values that are not really cut.
      setClipped(
        el.scrollWidth > el.clientWidth + 1 || (host !== null && overflowsHost(el, host)),
      );
    };

    const ro = new ResizeObserver(check);
    ro.observe(el);
    check();
    // One deferred re-check for the hydration pass described above: the element
    // itself does not resize when its cell narrows, so nothing else would fire.
    const raf = requestAnimationFrame(check);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [enabled, value]);

  return [ref, clipped] as const;
}

/**
 * Wraps a clip-prone element in the shared Tooltip, revealed only while
 * `clipped`. Pair it with `useClipped` and put that hook's ref on `children`.
 *
 * The tree shape stays CONSTANT for the child's whole lifetime: the provider
 * and Tooltip are always mounted, and only the `open` prop moves. Swapping the
 * wrapper in and out as truncation changes would remount the child — losing its
 * focus, ref and attributes mid-interaction — and would also flip Radix between
 * controlled and uncontrolled. `open` is therefore an explicit boolean from the
 * first render, never `undefined`. Same contract SubResourceTable's `Cell`
 * spells out for its own copy of this.
 */
export function ClipTooltip({
  text,
  clipped,
  side = "top",
  children,
}: {
  /** The full, unclipped string. */
  text: string;
  /** From `useClipped` — does the text actually not fit? */
  clipped: boolean;
  side?: "top" | "bottom" | "left" | "right";
  children: React.ReactElement;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <Tooltip open={clipped && open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side}>{text}</TooltipContent>
    </Tooltip>
  );
}
