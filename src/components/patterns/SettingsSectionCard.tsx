"use client";

/**
 * SettingsSectionCard — the card a Settings section's collection lives in, and
 * the three read states drawn inside it: a skeleton while the read is in
 * flight, a titled error with its Retry, and a titled empty state with its
 * create action. The caller passes the settled content as `children`.
 *
 * WHY it is not `SectionState` and not `ListError`. `SectionState` is the
 * detail page's per-section wrapper: no card, no empty state, a one-line error
 * with no body. `ListError` cannot be wrapped at all — `.listError` draws its
 * own danger border and translucent `--color-danger-tint`, so a card behind it
 * resolves to a lighter fill inside a second, neutral border. A Settings
 * section's resting surface IS the card, so the state slots live inside it and
 * this component owns both.
 *
 * Application Credentials and EC2 Credentials draw the same three slots, so the
 * markup is defined once here. The class names are stable, so
 * `e2e/settings.spec.ts`'s `[class*="skelRow"]` finds the loading state on both
 * surfaces.
 *
 * The header row (title + lead + the action that sits beside them) stays with
 * the section: its type comes from `app/settings/_components/settings.module.css`,
 * and a pattern may not reach into a route's stylesheet.
 */

import * as React from "react";

import { Button } from "@/components/ui/button";
import {
  Glyph,
  RefreshIcon,
  SettingsSectionGlyph,
  type SettingsSectionName,
} from "@/components/icons";

import styles from "./SettingsSectionCard.module.css";

/** `empty` is a settled read that returned nothing — the section's own answer,
 *  never a substitute for `loading`. */
export type SettingsSectionCardState = "loading" | "error" | "empty" | "ready";

export interface SettingsSectionCardProps {
  state: SettingsSectionCardState;
  /**
   * One class per skeleton bar, left to right — the bar WIDTHS are the only
   * part of the loading state that differs between sections, because they
   * stand in for that section's own columns. The shimmer itself is this
   * component's.
   */
  skeletonBars: string[];
  skeletonRows?: number;
  /** `Couldn't load <X>` + the friendly retry line; never a service name or an
   *  HTTP code (CONTRIBUTING.md, "Required states"). */
  errorTitle: string;
  errorBody: string;
  onRetry: () => void;
  emptyGlyph: SettingsSectionName;
  emptyTitle: string;
  emptyBody: string;
  /** The create action, repeated from the header row — in the empty state it is
   *  the only way out of it. */
  emptyAction: React.ReactNode;
  children: React.ReactNode;
}

export function SettingsSectionCard(props: SettingsSectionCardProps) {
  return <div className={styles.card}>{renderBody(props)}</div>;
}

function renderBody({
  state,
  skeletonBars,
  skeletonRows = 3,
  errorTitle,
  errorBody,
  onRetry,
  emptyGlyph,
  emptyTitle,
  emptyBody,
  emptyAction,
  children,
}: SettingsSectionCardProps): React.ReactNode {
  switch (state) {
    case "loading":
      return (
        <div className={styles.loading}>
          {Array.from({ length: skeletonRows }).map((_, row) => (
            <div key={row} className={styles.skelRow}>
              {skeletonBars.map((bar, col) => (
                <span key={col} className={`${styles.skel} ${bar}`} />
              ))}
            </div>
          ))}
        </div>
      );
    case "error":
      return (
        <div className={styles.error}>
          <span className={styles.errorIcon}>
            <Glyph name="alertState" size={28} strokeWidth={1.6} />
          </span>
          <h3 className={styles.errorTitle}>{errorTitle}</h3>
          <p className={styles.errorBody}>{errorBody}</p>
          <Button variant="outline" iconLeft={<RefreshIcon size={15} strokeWidth={1.7} />} onClick={onRetry}>
            Retry
          </Button>
        </div>
      );
    case "empty":
      return (
        <div className={styles.empty}>
          <span className={styles.emptyIcon}>
            <SettingsSectionGlyph name={emptyGlyph} size={30} strokeWidth={1.5} />
          </span>
          <h3 className={styles.emptyTitle}>{emptyTitle}</h3>
          <p className={styles.emptyBody}>{emptyBody}</p>
          {emptyAction}
        </div>
      );
    case "ready":
      return children;
  }
}
