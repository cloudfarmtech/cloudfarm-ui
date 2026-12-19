"use client";

/**
 * ResourceNameLink — the row-identity link in a list table.
 *
 * Every list surface renders its Name column the same way: the resource's name,
 * in the shared link treatment, routing to that resource's detail page, clipped
 * with an ellipsis when the column is too narrow. This is that cell, defined once
 * for every list.
 *
 * What it owns:
 *  - the shared link treatment (`cf-resource-link`, src/styles/resource-link.css)
 *  - end-ellipsis clipping at the standard list-cell typography
 *  - the truncation reveal: the shared Tooltip, shown ONLY when the name really
 *    does not fit. No native `title`: the browser's own tooltip would fire on
 *    every row whether or not anything is cut off, repeat text already on
 *    screen, and be unreachable from the keyboard.
 *
 * What it does NOT own: anything beside the name. A lock glyph, a "Default"
 * marker or an encryption chip stays a SIBLING at the call site, inside that
 * screen's own wrapper — so the name clips against the space the chip leaves,
 * which is what the reader sees.
 *
 * The link-like BUTTONS (flavors, key pairs, server groups, certificates — the
 * resources whose detail surface is a dialog, not a route) are deliberately not
 * routed through here: they are a different element with their own module
 * typography. They wear the same `cf-resource-link` class and the same
 * `ClipTooltip`, composed locally.
 */

import * as React from "react";

import Link from "next/link";

import { ClipTooltip, useClipped } from "./clip-tooltip";

/** The list-table name treatment: Sans at the cell size, --fw-link weight
 *  (`font-medium`), the shared link colour and hover, clipped at the end. */
export const RESOURCE_NAME_CLASS =
  "overflow-hidden text-ellipsis whitespace-nowrap font-[family-name:var(--font-heading)] text-[length:var(--fs-sm)] font-medium cf-resource-link";

export function ResourceNameLink({
  href,
  name,
  children,
  className,
  onClick,
  ariaLabel,
}: {
  href: string;
  /**
   * The resource's FULL name. Carried by the truncation tooltip, and — unless
   * `children` overrides the rendered text — by the link's own content, which
   * is what makes it the accessible name.
   */
  name: string;
  /** Rendered text, when it differs from `name` (an unnamed row falling back to
   *  a short id). Pair it with `ariaLabel` so the accessible name stays whole. */
  children?: React.ReactNode;
  /** Replaces the default treatment wholesale — for a cell with its own module
   *  typography (the mono face, the sub-table cross-links). Must still include
   *  `cf-resource-link`. */
  className?: string;
  onClick?: (e: React.MouseEvent<HTMLAnchorElement>) => void;
  /**
   * Only where the rendered text is a SHORTENING of the real value: the visible
   * content can no longer serve as the accessible name, so state it. Never set
   * this when the content already is the full name — an aria-label would then
   * override perfectly good content for no gain.
   */
  ariaLabel?: string;
}) {
  const content = children ?? name;
  const [ref, clipped] = useClipped<HTMLAnchorElement>(content);
  return (
    <ClipTooltip text={name} clipped={clipped}>
      <Link
        ref={ref}
        href={href}
        aria-label={ariaLabel}
        onClick={onClick}
        className={className ?? RESOURCE_NAME_CLASS}
      >
        {content}
      </Link>
    </ClipTooltip>
  );
}
