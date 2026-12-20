"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { Glyph } from "@/components/icons";
import { cn } from "@/lib/utils";
import type { PickerControlState } from "@/lib/async-state";

import { DialogSpinner } from "./DialogShell";
import styles from "./FormDialog.module.css";

/** Stands in for a picker control that has nothing to offer yet — options
 *  loading, options failed to load, or nothing available to select. Copy never
 *  names a service, an endpoint or an HTTP code. */
export function PickerState({
  state = "loading",
  message,
  onRetry,
  retryLabel = "Retry",
  retrying = false,
}: {
  state?: PickerControlState;
  message?: React.ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  /** A retry is in flight: the Retry control stays in place and focusable but cannot be pressed again. */
  retrying?: boolean;
}) {
  const failed = state === "error";
  return (
    <div className={cn(styles.picker, failed && styles.pickerError)}>
      {state === "loading" ? (
        <span className={styles.pickerIcon}>
          <DialogSpinner size={13} />
        </span>
      ) : null}
      {failed ? (
        <span className={styles.pickerIcon}>
          <Glyph name="alert" size={14} strokeWidth={1.8} />
        </span>
      ) : null}
      <span className={styles.pickerText}>
        {message ??
          (state === "loading"
            ? "Loading options…"
            : failed
              ? "Couldn’t load options."
              : "Nothing available to select.")}
      </span>
      {failed && onRetry ? (
        <Button type="button" variant="ghost" size="sm" onClick={onRetry}
          // Not native `disabled`: that would drop keyboard focus from the
          // pressed button. `aria-disabled` keeps it focused and Button
          // swallows the activation.
          aria-disabled={retrying || undefined}
          aria-busy={retrying || undefined}
        >
          {retryLabel}
        </Button>
      ) : null}
    </div>
  );
}
