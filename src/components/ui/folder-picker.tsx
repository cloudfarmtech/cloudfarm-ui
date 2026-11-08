"use client";

import * as React from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { ChevronRightIcon, Glyph } from "@/components/icons";

import styles from "./folder-picker.module.css";

export interface FolderPickerEntry {
  /** ONE path segment — the folder's own name, not its full key. */
  name: string;
  /** WHY this folder is held closed. Which folders are closed is `disabledPaths`. */
  closedReason?: string;
}

export interface FolderPickerProps {
  /** The bucket the browse is confined to — the root crumb. */
  bucket: string;
  /** Current level as a prefix ending in `/`, or `""` for the bucket root. */
  path: string;
  /** Fires with the next prefix; the consumer fetches that level. */
  onPathChange: (path: string) => void;
  /** The folders AT `path`. One level only. */
  entries?: FolderPickerEntry[];
  state?: "ready" | "loading" | "error";
  errorMessage?: string;
  onRetry?: () => void;
  /** Full prefixes that cannot be descended into. */
  disabledPaths?: string[];
  /** Scroll height of the level list, in px. */
  height?: number;
  id?: string;
}

/**
 * Browse-to-choose destination folder picker, scoped to one bucket.
 *
 * **NOT a tree, and that is the whole design.** Object storage has no
 * directories — only key prefixes — and a listing returns ONE LEVEL at a time.
 * An expandable hierarchy would claim knowledge of levels nobody has fetched,
 * and would need a separate "select" affordance to mis-hit.
 *
 * So: the picker shows one level, and **the folder the operator is standing in
 * IS the destination**. There is nothing to select. The trail states where that
 * is, and the ascend button beside it is the only way that is not a folder row —
 * "up" is navigation, so it lives in the trail it navigates, never as a row in
 * the level pretending to be a folder.
 *
 * A folder is held closed by `disabledPaths` — its full prefix. `closedReason`
 * only says WHY, beside the row and in its title; on its own it closes nothing.
 *
 * A level with no folders says NOTHING. Every level is a legal destination, so
 * there is nothing to warn about and nothing to escape from — an empty-state
 * sentence here only tells the operator a fact they can already see, at the
 * exact moment they are about to stop browsing.
 *
 * It deliberately does NOT state the resulting path. The surface using it must
 * show where the operator landed as its own read-only field — without that the
 * browse has no readable result, and a caption buried inside the browse card is
 * not something anyone reads or copies.
 */
export function FolderPicker({
  bucket,
  path,
  onPathChange,
  entries = [],
  state = "ready",
  errorMessage = "Couldn’t list this folder — retry in a moment.",
  onRetry,
  disabledPaths = [],
  height = 208,
  id,
}: FolderPickerProps) {
  const segments = path.split("/").filter(Boolean);

  const levelOf = (count: number) =>
    segments
      .slice(0, count)
      .map((s) => `${s}/`)
      .join("");

  return (
    <div className={styles.root} id={id}>
      {/* The trail is the only statement of WHERE the operator is, and every
          crumb is a way back to that level. */}
      <div className={styles.trail}>
        <div className={styles.crumbs}>
          {segments.length === 0 ? (
            <span className={styles.crumbCurrent}>{bucket}</span>
          ) : (
            <>
              <button type="button" onClick={() => onPathChange("")} className={styles.crumb}>
                {bucket}
              </button>
              <span className={styles.sep}>/</span>
            </>
          )}
          {segments.map((segment, i) => {
            const last = i === segments.length - 1;
            return (
              <React.Fragment key={i}>
                {last ? (
                  <span className={styles.crumbCurrent}>{segment}</span>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => onPathChange(levelOf(i + 1))}
                      className={styles.crumb}
                    >
                      {segment}
                    </button>
                    <span className={styles.sep}>/</span>
                  </>
                )}
              </React.Fragment>
            );
          })}
        </div>

        {segments.length > 0 ? (
          <button
            type="button"
            aria-label="Up one level"
            title="Up one level"
            onClick={() => onPathChange(levelOf(segments.length - 1))}
            className={styles.up}
          >
            <Glyph name="arrowUp" size={16} strokeWidth={1.8} />
          </button>
        ) : null}
      </div>

      <div className={styles.level} style={{ height }}>
        {state === "loading" ? (
          <div aria-busy="true">
            {["64%", "48%", "55%"].map((width) => (
              <div key={width} className={styles.skeletonRow}>
                <Skeleton className={styles.bar} style={{ width }} />
              </div>
            ))}
          </div>
        ) : state === "error" ? (
          <div className={styles.stateBlock}>
            <span className={styles.stateText}>{errorMessage}</span>
            {onRetry ? (
              <button type="button" onClick={onRetry} className={styles.retry}>
                Retry
              </button>
            ) : null}
          </div>
        ) : (
          entries.map((entry) => {
            const full = `${path}${entry.name}/`;
            const closed = disabledPaths.includes(full);
            return (
              <button
                key={entry.name}
                type="button"
                disabled={closed}
                title={
                  closed
                    ? (entry.closedReason ?? "Not a valid destination")
                    : `Open ${entry.name}`
                }
                onClick={closed ? undefined : () => onPathChange(full)}
                className={styles.row}
              >
                <span className={styles.name}>{entry.name}</span>
                {/* The reason a row cannot be picked is VISIBLE, never only in
                    `title`: a closed row renders the native `disabled`, so it
                    is out of the tab order and its tooltip is reachable by
                    mouse hover alone, so the generic fallback is shown as text
                    too, for keyboard and touch operators. `title` stays as the
                    hover affordance. */}
                {closed ? (
                  <span className={styles.reason}>
                    {entry.closedReason ?? "Not a valid destination"}
                  </span>
                ) : null}
                {closed ? null : (
                  <span className={styles.chev}>
                    <ChevronRightIcon size={14} strokeWidth={1.8} />
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
