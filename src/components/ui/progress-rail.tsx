import * as React from "react";

import { cn } from "@/lib/utils";

export type ProgressRailTone = "info" | "success" | "danger" | "muted";

export interface ProgressRailProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "children"> {
  /**
   * 0–100, or `null` for indeterminate — the request is away and the service
   * has reported no bytes yet.
   */
  value?: number | null;
  /**
   * The transfer's OUTCOME, never decoration: `info` in flight, `success`
   * finished, `danger` failed, `muted` cancelled or queued.
   */
  tone?: ProgressRailTone;
  /** Muted line above the rail, left — what is transferring, or its state. */
  label?: React.ReactNode;
  /** Mono line above the rail, right — "512 MiB of 1.2 GiB". */
  meta?: React.ReactNode;
  /** Rail thickness in px. */
  height?: number;
  /** Accessible name, when `label` is absent or not descriptive on its own. */
  "aria-label"?: string;
}

const FILL: Record<ProgressRailTone, string> = {
  info: "bg-[var(--color-info)]",
  success: "bg-[var(--color-success)]",
  danger: "bg-[var(--color-danger)]",
  muted: "bg-[var(--border-strong)]",
};

/**
 * The one determinate transfer rail — a per-file upload row, the app-root
 * transfer summary, any long-running byte transfer.
 *
 * Distinct from `Progress`, which is a QUOTA bar: a proportion of a fixed
 * limit, where the denominator is the point. Here the denominator is a file
 * size and the interesting facts are movement and outcome, so this one carries
 * a tone, an indeterminate state and a "transferred of total" figure that
 * `Progress` has no reason to grow.
 *
 * **A failed rail keeps the fill it reached.** A transfer that stopped at 60%
 * did not lose that 60%, and resetting the bar to zero would say it did.
 *
 * Never a page-load or dialog-pending indicator — those are the skeleton
 * treatments.
 */
export function ProgressRail({
  value = 0,
  tone = "info",
  label,
  meta,
  height = 5,
  className,
  "aria-label": ariaLabel,
  ...props
}: ProgressRailProps) {
  const labelId = React.useId();
  const percent = value == null ? null : Math.max(0, Math.min(100, value));

  return (
    <div
      className={cn("flex w-full min-w-0 flex-col gap-[5px]", className)}
      {...props}
    >
      {label || meta ? (
        <div className="flex min-w-0 items-baseline gap-2.5">
          {label ? (
            <span id={labelId} className="min-w-0 flex-1 truncate font-[family-name:var(--font-body)] text-[length:var(--fs-cell-meta)] text-[var(--text-muted)]">
              {label}
            </span>
          ) : (
            <span className="flex-1" />
          )}
          {meta ? (
            // Tabular figures so a row that lives for minutes does not jitter
            // as the digits change.
            <span className="shrink-0 whitespace-nowrap font-[family-name:var(--font-mono)] text-[length:var(--fs-cell-meta)] tabular-nums text-[var(--text-body)]">
              {meta}
            </span>
          ) : null}
        </div>
      ) : null}

      <div
        role="progressbar"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel || !label ? undefined : labelId}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent == null ? undefined : Math.round(percent)}
        className="relative overflow-hidden rounded-full border border-[var(--border-subtle)] bg-[var(--color-surface-muted)]"
        style={{ height }}
      >
        {percent == null ? (
          <div className="absolute inset-0 animate-pulse rounded-full bg-[var(--border-strong)]/40" />
        ) : (
          <div
            className={cn("h-full rounded-full transition-[width] duration-300 ease-out", FILL[tone])}
            style={{ width: `${percent}%` }}
          />
        )}
      </div>
    </div>
  );
}
