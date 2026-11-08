"use client";

// TransferTray — the app-root transfer summary.
//
// Mounted ONCE at the app root so it outlives a route change. That is the whole
// reason it exists: an operator who starts an 8 GB upload and then clicks into
// another bucket has to keep seeing it, and a modal cannot do that — it is
// dismissed the moment they navigate.
//
// It is NOT the transfer panel. Per-file progress, per-file cancel, per-file
// retry and cancel-all belong to the Transfers dialog this opens; the tray
// holds one aggregate rail, names the failures, and is the way in.
//
// While anything has failed the tray STAYS PUT. A summary that clears itself is
// how a failed upload becomes invisible.
import * as React from "react";

import { Button } from "@/components/ui/button";
import { ProgressRail } from "@/components/ui/progress-rail";
import { Glyph } from "@/components/icons";

import styles from "./TransferTray.module.css";

export type TransferTrayState = "uploading" | "partial" | "done" | "failed" | "cancelled";

export interface TransferTrayProps {
  open?: boolean;
  state?: TransferTrayState;
  /** One line: "Uploading 3 files to acme-static-assets". */
  title?: React.ReactNode;
  /** Muted second line — the file in flight, or the resting summary. */
  detail?: React.ReactNode;
  percent?: number;
  /** Mono right-hand figure on the rail — "512 MiB of 1.2 GiB". */
  meta?: React.ReactNode;
  /** Names the failures in words. Present ⇒ the tray never auto-dismisses. */
  failedNote?: React.ReactNode;
  viewLabel?: string;
  onView?: () => void;
  /** Offered only while something is in flight. */
  onCancelAll?: () => void;
  /** Offered only once NOTHING is in flight — an in-flight transfer cannot be
   *  dismissed, only cancelled. */
  onDismiss?: () => void;
}

const RAIL_TONE = {
  uploading: "info",
  partial: "danger",
  failed: "danger",
  done: "success",
  cancelled: "muted",
} as const;

export function TransferTray({
  open = true,
  state = "uploading",
  title,
  detail,
  percent = 0,
  meta,
  failedNote,
  viewLabel = "View transfers",
  onView,
  onCancelAll,
  onDismiss,
}: TransferTrayProps) {
  if (!open) return null;

  const inFlight = state === "uploading";

  return (
    <aside className={styles.tray} aria-label="Transfers">
      <div className={styles.head}>
        <div className={styles.headText}>
          {title ? <span className={styles.title}>{title}</span> : null}
          {detail ? <span className={styles.detail}>{detail}</span> : null}
        </div>
        {/* Dismiss appears only once nothing is moving. Offering it mid-flight
            would imply the transfer stops with the tray. */}
        {!inFlight && onDismiss ? (
          <button
            type="button"
            className={styles.dismiss}
            aria-label="Dismiss transfers"
            onClick={onDismiss}
          >
            <Glyph name="close" size={15} strokeWidth={1.8} />
          </button>
        ) : null}
      </div>

      <ProgressRail
        value={percent}
        tone={RAIL_TONE[state]}
        meta={meta}
        aria-label="Overall transfer progress"
      />

      {/* Danger ink, because a transfer that did not land is an error rather
          than a caution. */}
      {failedNote ? <p className={styles.failed}>{failedNote}</p> : null}

      <div className={styles.actions}>
        <Button variant="outline" size="sm" onClick={onView}>
          {viewLabel}
        </Button>
        {inFlight && onCancelAll ? (
          <Button variant="ghost" size="sm" onClick={onCancelAll}>
            Cancel all
          </Button>
        ) : null}
      </div>
    </aside>
  );
}
