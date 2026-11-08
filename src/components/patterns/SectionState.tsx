"use client";

// Per-section read wrapper: owns loading (Skeleton bars) + error ("Couldn't load {label}"
// + Retry) — the table owns empty. No service subline, no page-level aggregate banner.
import * as React from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Glyph, RefreshIcon } from "@/components/icons";
import type { SectionState as SectionReadState } from "@/lib/async-state";
import { buildAutoTemplate, resolveActionWidth, type ColumnLike } from "@/lib/table-layout";

import styles from "./SectionState.module.css";

export interface SectionStateProps {
  state: SectionReadState;
  /** Plural display noun for the error heading, e.g. "subnets". */
  label: string;
  onRetry: () => void;
  skeletonRows?: number;
  /**
   * The wrapped SubResourceTable's column set — when given, the loading
   * skeleton is a table-shaped row that inherits the table's OWN active
   * column geometry via subgrid: one bar per resolved column track, sized
   * exactly like `buildAutoTemplate` sizes the real table (SubResourceTable
   * card). The bar count is always DERIVED from this column set — there is
   * no separate hand-picked count to drift out of sync with the table.
   * Omit for a non-table section (Overview / a prose panel): falls back to a
   * flat, evenly-spaced 4-bar row.
   */
  columns?: ColumnLike[];
  /**
   * Shown for `state === "pending"` — the resource is not ready, so this
   * section has nothing yet and nothing to retry. Say what the operator is
   * waiting for; the default names only the section, because this component
   * does not know the resource.
   */
  pendingNote?: React.ReactNode;
  /** Matches whatever `actionCount` (or the `rowActions`-implied default of 2)
   *  the paired SubResourceTable resolves to — adds one more bar for the
   *  fixed action track, the same width the real table's Actions column gets.
   *  Ignored without `columns`. */
  actionCount?: number;
  children: React.ReactNode;
}

export function SectionState({
  state,
  label,
  onRetry,
  skeletonRows = 3,
  columns,
  actionCount = 0,
  pendingNote,
  children,
}: SectionStateProps) {
  // Deliberately NOT `role="alert"` and deliberately no Retry: nothing has
  // gone wrong and no request the operator can make will change the answer.
  if (state === "pending") {
    return (
      <div className={styles.pendingBox}>
        {pendingNote ?? `The ${label} appear once this resource is ready.`}
      </div>
    );
  }
  if (state === "loading") {
    if (columns && columns.length > 0) {
      const template = buildAutoTemplate(columns, actionCount);
      const bars = columns.length + (resolveActionWidth(actionCount) > 0 ? 1 : 0);
      return (
        <div
          className={styles.skel}
          data-testid="section-loading"
          style={{ gridTemplateColumns: template }}
        >
          {Array.from({ length: skeletonRows }).map((_, r) => (
            <div key={r} className={styles.skelRow}>
              {Array.from({ length: bars }).map((_, c) => (
                <span key={c} className={styles.skelBar} />
              ))}
            </div>
          ))}
        </div>
      );
    }
    // Non-table section (Overview, a prose/spec panel): no column geometry to
    // mirror — a flat row of evenly-spaced bars.
    return (
      <div className={styles.skelFlex} data-testid="section-loading">
        {Array.from({ length: skeletonRows }).map((_, r) => (
          <div key={r} className={styles.skelFlexRow}>
            {Array.from({ length: 4 }).map((_, c) => (
              <Skeleton key={c} className={styles.skelFlexCol} />
            ))}
          </div>
        ))}
      </div>
    );
  }
  if (state === "error") {
    return (
      <div className={styles.errBox} role="alert">
        <span className={styles.errIcon}>
          <Glyph name="alertState" size={24} strokeWidth={1.7} />
        </span>
        <div className={styles.errHead}>Couldn’t load {label}</div>
        <Button variant="outline" size="sm" onClick={onRetry} iconLeft={<RefreshIcon size={14} strokeWidth={1.7} />}>
          Retry
        </Button>
      </div>
    );
  }
  return <>{children}</>;
}
