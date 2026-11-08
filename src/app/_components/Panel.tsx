import type { ReactNode } from "react";

import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { InlineSkeleton } from "@/components/patterns/InlineSkeleton";
import type { PanelState } from "./data";
import styles from "./overview.module.css";

interface PanelProps {
  title: string;
  /** Optional header-right element (link or count text). */
  action?: ReactNode;
  state: PanelState;
  /** Skeleton row count while loading. */
  loadingRows?: number;
  /** One-line empty-state copy (no illustration); may include an inline link. */
  emptyText?: ReactNode;
  /**
   * Nests the empty-state box inside an OUTER `styles.panelBody` (5px/8px
   * padding) so it lines up with panels whose OWN `ready` children already wrap
   * themselves in that same `styles.panelBody` (`ActionRequiredPanel` passes
   * `true`). `false` (the default) renders the empty box as a direct sibling of
   * the card header, as the Usage panel does. The asymmetry is deliberate.
   */
  emptyInPanelBody?: boolean;
  /**
   * Applied to the loading, empty and error bodies. The Resources and Usage
   * panels scroll inside a FIXED height, and their non-ready states must claim
   * the same height or the column below them jumps as each query settles.
   */
  stateBodyClassName?: string;
  onRetry?: () => void;
  children: ReactNode;
}

function LoadingRows({ rows, className }: { rows: number; className?: string }) {
  return (
    <div className={`${styles.skeletonStack} ${className ?? ""}`}>
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} className={styles.skeletonRow}>
          <InlineSkeleton className={styles.skIcon} />
          <div className={styles.skeletonText}>
            <InlineSkeleton className={styles.skLine1} />
            <InlineSkeleton className={styles.skLine2} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function Panel({
  title,
  action,
  state,
  loadingRows = 4,
  emptyText,
  emptyInPanelBody = false,
  stateBodyClassName,
  onRetry,
  children,
}: PanelProps) {
  const emptyBody = (
    <div
      className={`${styles.stateBox} ${styles.stateBoxCenter} ${
        emptyInPanelBody ? "" : (stateBodyClassName ?? "")
      }`}
    >
      <p className={styles.stateText}>{emptyText}</p>
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {state === "ready" ? action : null}
      </CardHeader>

      {state === "loading" && (
        <LoadingRows rows={loadingRows} className={stateBodyClassName} />
      )}

      {state === "error" && (
        <div className={`${styles.stateBox} ${stateBodyClassName ?? ""}`}>
          <span className={styles.stateTitle}>Couldn’t load {title.toLowerCase()}</span>
          <p className={styles.stateText}>
            Retry in a moment.
          </p>
          {onRetry && (
            <Button variant="outline" size="sm" onClick={onRetry}>
              Retry
            </Button>
          )}
        </div>
      )}

      {state === "empty" && emptyInPanelBody && (
        <div className={`${styles.panelBody} ${stateBodyClassName ?? ""}`}>
          {emptyBody}
        </div>
      )}
      {state === "empty" && !emptyInPanelBody && emptyBody}

      {state === "ready" && children}
    </Card>
  );
}
