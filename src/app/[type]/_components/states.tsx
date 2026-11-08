"use client";

import type * as React from "react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { InlineSkeleton } from "@/components/patterns/InlineSkeleton";
import { TableCard } from "@/components/ui/table";
import { FilterFunnelIcon, Glyph, PlusIcon, RefreshIcon } from "@/components/icons";

import styles from "../resource-list.module.css";

// Loading — skeleton rows inside the table card so layout doesn't jump when
// real data resolves. Each list declares its own row count, row vertical
// padding and column widths for this state through `columns`/`rows`/
// `rowPaddingY`/`headerBarHeight`; the most common values are the defaults.
export interface ListLoadingColumn {
  /** Header skeleton bar width in px — header bars are fixed px. */
  headerWidth: number;
  /** Row skeleton bar width — a percentage string for the flex pattern most
   *  lists use, or a plain px number (React inline-style auto-unit) matching
   *  `headerWidth` for `resource-list`'s fixed pattern (no `flex`, see below).
   *  Never a `"Npx"` string — src/app/** stays token-only and a literal unit
   *  suffix trips the token ratchet even inside a plain data file. */
  /** A function receives the row index for a column that alternates its
   *  skeleton bar width row to row (e.g. a file-manager table's name column,
   *  52%/38%) rather than repeating one width down the column. */
  rowWidth: string | number | ((row: number) => string | number);
  /** flex-grow for this column. Omit for a fixed-width, non-growing column —
   *  `resource-list` sizes both header and row bars this way. */
  flex?: number;
  /** Cross-axis justification for a column that right-aligns a fixed-width bar
   *  inside a growing cell (e.g. a trailing actions column). Omit for the
   *  default flex start. */
  align?: "start" | "end";
}

const DEFAULT_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 150, rowWidth: "55%", flex: 2 },
  { headerWidth: 80, rowWidth: "40%", flex: 1 },
  { headerWidth: 90, rowWidth: "40%", flex: 1 },
  { headerWidth: 70, rowWidth: "40%", flex: 1 },
];

export interface ListLoadingProps {
  rows?: number;
  /** Row vertical padding in px — defaults to 15. */
  rowPaddingY?: number;
  /** Header vertical padding in px. Left undefined, the shared `.skeletonHeader`
   *  CSS default (14) applies; a caller with a tighter or taller header (the
   *  bucket file-manager table uses 13) overrides it. */
  headerPaddingY?: number;
  /** Header bar height in px — 12 by default; `resource-list` uses 11. */
  headerBarHeight?: number;
  columns?: ListLoadingColumn[];
}

export function ListLoading({
  rows = 6,
  rowPaddingY = 15,
  headerPaddingY,
  headerBarHeight = 12,
  columns = DEFAULT_COLUMNS,
}: ListLoadingProps) {
  return (
    <TableCard>
      <div
        className={styles.skeletonHeader}
        style={
          headerPaddingY === undefined
            ? undefined
            : { paddingTop: headerPaddingY, paddingBottom: headerPaddingY }
        }
      >
        {columns.map((col, i) => (
          <div key={i} style={{ flex: col.flex }}>
            <InlineSkeleton style={{ width: col.headerWidth, height: headerBarHeight }} />
          </div>
        ))}
      </div>
      {Array.from({ length: rows }).map((_, index) => (
        <div
          key={index}
          className={styles.skeletonRow}
          style={{ paddingTop: rowPaddingY, paddingBottom: rowPaddingY }}
        >
          {columns.map((col, i) => (
            <div
              key={i}
              style={{
                flex: col.flex,
                display: col.align === "end" ? "flex" : undefined,
                justifyContent: col.align === "end" ? "flex-end" : undefined,
              }}
            >
              <InlineSkeleton
                style={{
                  width: typeof col.rowWidth === "function" ? col.rowWidth(index) : col.rowWidth,
                  height: 13,
                }}
              />
            </div>
          ))}
        </div>
      ))}
    </TableCard>
  );
}

// Empty — friendly state with the primary create CTA. This is the ONLY empty
// panel in the product: every list config renders through it, passing its own
// title / message / CTA as props. Never fork it per screen — a screen-local
// copy is a screen the next shared fix cannot reach (CONTRIBUTING.md,
// "Component boundary").
// `createHref` (Link) and `onClick` (button) are mutually exclusive callers.
//
// `icon` is the resource's own glyph and is REQUIRED for this tone. It is a
// required prop precisely so a caller cannot silently omit the hero mark.
//
// The `.stateIcon` wrapper here owns the inline-flex + muted colour, so no
// caller needs its own icon-wrapper class. It does NOT own the glyph's size or
// stroke — those come from the caller's element and vary across screens.
export function ListEmpty({
  icon,
  title,
  message,
  createHref,
  onClick,
  createLabel,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  message: string;
  createHref?: string;
  onClick?: () => void;
  createLabel?: string;
  /**
   * Verbatim action node. Use it when the panel needs something the
   * createHref/onClick pair cannot express — Key Pairs offers Create AND
   * Import — or nothing at all, as Flavors does. When present it replaces the
   * built-in button entirely.
   */
  action?: React.ReactNode;
}) {
  const actionNode =
    action ??
    (createHref && createLabel ? (
      <Link href={createHref}>
        <Button variant="primary" iconLeft={<PlusIcon size={16} strokeWidth={1.9} />}>
          {createLabel}
        </Button>
      </Link>
    ) : onClick && createLabel ? (
      <Button variant="primary" iconLeft={<PlusIcon size={16} strokeWidth={1.9} />} onClick={onClick}>
        {createLabel}
      </Button>
    ) : null);
  return (
    <TableCard>
      <div className={styles.stateBox}>
        <span className={styles.stateIcon}>{icon}</span>
        <h2 className={styles.stateTitle}>{title}</h2>
        <p className={styles.stateMessage}>{message}</p>
        {/* The `action` slot carries a 2px top margin — the empty tone only; the
            error tone's Retry sits on the plain gap.

            Rendered ONLY when there is an action. `.stateBox` is a flex column
            with a gap, so an always-present empty wrapper would add a whole gap
            to every list whose empty state carries no action at all — Flavors,
            and the other configs with no create affordance. */}
        {actionNode ? <span className={styles.stateAction}>{actionNode}</span> : null}
      </div>
    </TableCard>
  );
}

/**
 * Filtered-empty — the two-line block every list renders inside the table when
 * a filter matches nothing: a title AND a description ("Clear a filter to widen
 * the search.").
 *
 * The second line DEFAULTS here rather than waiting for each config to opt in.
 * The sentence never varies by resource, so a default keeps one copy of the
 * words for every list. A config may still override it; passing an empty string
 * suppresses the line for a list that genuinely should not carry it.
 */
const FILTERED_EMPTY_MESSAGE = "Clear a filter to widen the search.";

export function ListFilteredEmpty({
  title,
  message = FILTERED_EMPTY_MESSAGE,
}: {
  title: string;
  message?: string;
}) {
  return (
    <span className={styles.filteredEmpty}>
      <span className={styles.filteredEmptyGlyph}>
        <FilterFunnelIcon size={30} strokeWidth={1.6} />
      </span>
      <span className={styles.filteredEmptyTitle}>{title}</span>
      {message ? <span className={styles.filteredEmptyMessage}>{message}</span> : null}
    </span>
  );
}

// Error — resource-named heading + the friendly service-unavailable line +
// an outline Retry. Every list load failure renders this same shape — there is
// no noun-less fallback: a caller with no bespoke `renderError` still names its
// resource and its owning OpenStack service here. The danger card is a circle
// `alertState` mark above the heading, and an `outline` Retry button with the
// refresh mark. `.listError`/`.listErrorIcon`/`.listErrorTitle`/`.listErrorText`
// live in resource-list.module.css and are shared with the per-config error
// renderers that draw this same look.
export function ListError({
  onRetry,
  resourceLabel,
  serviceLabel,
}: {
  onRetry?: () => void;
  /** Plural, lowercase resource noun (acronyms kept) — "networks", "floating IPs". */
  resourceLabel: string;
  /** The OpenStack service category, lowercase — "compute", "networking", "block-storage". */
  serviceLabel: string;
}) {
  // No TableCard. The error tone renders bare, and `.listError` already draws
  // its own danger border, radius and tint. Wrapping it would put TableCard's
  // opaque white surface behind that translucent tint (`--color-danger-tint` is
  // a 10% alpha red), washing it out over the muted page, plus a second,
  // neutral border outside the danger one. The empty/loading tones keep their
  // wrapper: those are opaque white on both sides, so the surface is theirs to
  // draw.
  return (
    <div className={styles.listError}>
      <span className={styles.listErrorIcon}>
        <Glyph name="alertState" size={30} strokeWidth={1.6} />
      </span>
      <h2 className={styles.listErrorTitle}>Couldn’t load {resourceLabel}</h2>
      <p className={styles.listErrorText}>
        The {serviceLabel} service is unavailable — retry in a moment.
      </p>
      <Button
        variant="outline"
        onClick={onRetry}
        iconLeft={<RefreshIcon size={15} strokeWidth={1.7} />}
      >
        Retry
      </Button>
    </div>
  );
}

/**
 * Blocked — the list body when the read was NEVER ATTEMPTED, because a
 * precondition the operator controls is unmet.
 *
 * Distinct from every neighbouring tone, and the distinction is the point:
 * `error` says a request was made and failed, `unavailable` says the service is
 * absent from this region, `empty` says the project holds none of this
 * resource, `filtered` says a filter matched nothing. Each of those would be a
 * false statement here — nothing was asked of the service at all.
 *
 * NON-RETRYABLE by construction: repeating a read that was never issued changes
 * nothing, so there is no Retry even if one were offered. `action` is what makes
 * this card not a dead end — it is the control that satisfies the precondition.
 */
export function ListBlocked({
  glyph,
  title,
  message,
  action,
}: {
  /** The glyph of the MISSING precondition, not of the resource. */
  glyph: React.ReactNode;
  title: string;
  message: string;
  /** The control that satisfies the precondition. Required — see above. */
  action: React.ReactNode;
}) {
  return (
    <TableCard>
      <div className={styles.stateBox}>
        <span className={styles.stateIcon}>{glyph}</span>
        <h2 className={styles.stateTitle}>{title}</h2>
        <p className={styles.stateMessage}>{message}</p>
        <span className={styles.stateAction}>{action}</span>
      </div>
    </TableCard>
  );
}

// Unavailable — the non-retryable list state for an optional service this
// region does not deploy. The read fails in the client with nothing on the
// wire, so there is deliberately NO Retry: it is an affordance that cannot
// succeed here.
//
// The tone is the caller's assertion, not an inference. Pass this only behind
// an explicit `hasService()` catalog probe — the code-less Error thrown for a
// missing service is thrown for a project-less session too, so branching on
// the error's shape would tell a scoping problem and a missing service apart
// by luck. When the cause is ambiguous, `ListError` is the honest state.
//
// The description says who CAN change it, since the user cannot.
export function ListUnavailable({
  title,
  message,
}: {
  /** "Load balancing isn't available in this region" — the capability, not the service name. */
  title: string;
  /** Points at the operator or another region. */
  message: string;
}) {
  // No TableCard, for the same reason as ListError: `.listUnavailable` composes
  // `.listError`, so it already draws its own border and radius, and a wrapper
  // would put a second one outside it. The tone's own fill is opaque
  // (--color-surface-muted), so unlike the error tone only the doubled edge
  // would show. `ListEmpty` keeps its wrapper — `.stateBox` declares no border,
  // so there the card IS the frame.
  return (
    <div className={styles.listUnavailable} role="status">
      <span className={styles.listUnavailableIcon}>
        <Glyph name="ban" size={32} strokeWidth={1.6} />
      </span>
      <h2 className={styles.listUnavailableTitle}>{title}</h2>
      <p className={styles.listUnavailableText}>{message}</p>
    </div>
  );
}
