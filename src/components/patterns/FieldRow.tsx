"use client";

// FieldRow — the shared label/value cell for read-only detail surfaces
// (ViewDialog rows). Pure presentational, plain uppercase label (no icon).
// Copyable values: pass <CopyCell> as children.
import * as React from "react";

import styles from "./FieldRow.module.css";

export interface FieldRowProps {
  label: string;
  /** The value node — badge, mono span, link, chip, or <CopyCell> for IDs. */
  children?: React.ReactNode;
}

export function FieldRow({ label, children }: FieldRowProps) {
  return (
    <div className={styles.kv}>
      <span className={styles.kvLabel}>{label}</span>
      <div className={styles.kvValue}>{children}</div>
    </div>
  );
}
