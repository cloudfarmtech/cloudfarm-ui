import * as React from "react";

import { cn } from "@/lib/utils";

import styles from "./status-indicator.module.css";

// Shared rendering for the server status vocabulary. The /servers list cell and
// the instance-detail header both render through this component so the two
// treatments stay identical: a colored dot (+ halo) for steady buckets and a
// spinner for `progress` (transitioning). Action-required renders as a WARNING
// dot + label (+ note) — never an amber pill / icon-in-chip.

export type StatusKind =
  | "success"
  | "neutral"
  | "warning"
  | "progress"
  | "error";

export function StatusIndicator({
  kind,
  label,
  note,
  trailing,
  size = "sm",
  raw = false,
}: {
  kind: StatusKind;
  label: string;
  /** Short note rendered beside the label on the dot path (e.g. the
   *  action-required "Verify or revert the resize" on a `warning` state).
   *  Concatenated as "label · note" so it shares the label's text run. */
  note?: string;
  /** Optional muted suffix (e.g. the raw Nova task_state on the list). */
  trailing?: string;
  size?: "sm" | "md";
  /** Unrecognized/raw-status branch: set when `label` is the verbatim backend
   *  value rather than a resolved word — renders `--font-mono` / `--fw-medium`
   *  instead of the default `--font-heading` / `--fw-semibold`, so the operator
   *  can tell "the app named this" from "the API said this and nothing
   *  recognized it".
   *  @default false */
  raw?: boolean;
}) {
  const sizeClass = size === "md" ? styles.sizeMd : styles.sizeSm;
  const rawClass = raw ? styles.raw : undefined;

  if (kind === "progress") {
    return (
      <span className={cn(styles.base, sizeClass, rawClass)}>
        <span className={styles.spinner} aria-hidden="true" />
        <span>{label}…</span>
        {trailing && <span className={styles.trailing}>— {trailing}</span>}
      </span>
    );
  }

  const dotClass =
    kind === "success"
      ? styles.dotSuccess
      : kind === "error"
        ? styles.dotError
        : kind === "warning"
          ? styles.dotWarning
          : styles.dotNeutral;

  // The note is an action-required concern only — render it on the `warning`
  // dot as "label · note" in a single text run. Scoped to `warning` so a note
  // never appears on another kind.
  const text = note && kind === "warning" ? `${label} · ${note}` : label;

  return (
    <span className={cn(styles.base, sizeClass, rawClass)}>
      <span className={cn(styles.dot, dotClass)} aria-hidden="true" />
      <span>{text}</span>
      {trailing && <span className={styles.trailing}>— {trailing}</span>}
    </span>
  );
}
