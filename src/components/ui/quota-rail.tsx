import * as React from "react";

import { cn } from "@/lib/utils";

export interface QuotaRailProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "children"> {
  /** Muted line above the rail, left — the quota's plain-language name. */
  label: React.ReactNode;
  /** Consumed amount. */
  used: number;
  /** The ceiling. `0` renders an empty rail rather than dividing by zero. */
  limit: number;
  /**
   * Printed value, right. Defaults to `"<used> / <limit>"`; pass it only when
   * the pair carries units ("320 GB / 2 TB"), and it is printed verbatim.
   */
  meta?: React.ReactNode;
}

/** Below this share of the limit the rail is informational. */
const WARNING_AT = 80;
/** Above this share of the limit the rail is a danger. */
const DANGER_AT = 95;

function pressureFill(pct: number): string {
  if (pct > DANGER_AT) return "var(--color-danger)";
  if (pct > WARNING_AT) return "var(--color-warning)";
  return "var(--color-info)";
}

/**
 * The one "used against a limit" rail: a project quota on the Overview's Usage
 * and Limits panel, and anywhere else a number is printed against a ceiling.
 *
 * Distinct from `ProgressRail`, which is a TRANSFER — its tone is an outcome
 * (in flight, finished, failed) and it has no warning step, because a transfer
 * cannot be "under pressure". A quota is a standing measurement whose colour is
 * pressure.
 *
 * **Pressure is the component's, never the call site's**:
 * info below 80% of the limit, warning above 80%, danger above 95%. There is
 * deliberately no `tone` prop — the fill colour is derived from the same two
 * numbers printed beside it, so the rail cannot contradict them.
 *
 * An unlimited quota (OpenStack's `-1`) is never passed here. Callers resolve
 * that convention before it reaches arithmetic; see `selectQuotaRows`.
 */
export function QuotaRail({
  label,
  used,
  limit,
  meta,
  className,
  ...props
}: QuotaRailProps) {
  const pct = limit > 0 ? Math.max(0, Math.min(100, (used / limit) * 100)) : 0;
  const fill = pressureFill(pct);
  const printed = meta ?? `${used} / ${limit}`;

  return (
    <div className={cn("min-w-0 w-full", className)} {...props}>
      <div className="mb-[7px] flex min-w-0 justify-between gap-[10px]">
        <span className="truncate text-[length:var(--fs-cell-meta)] text-[var(--text-muted)]">
          {label}
        </span>
        <span className="shrink-0 whitespace-nowrap font-[var(--font-heading)] text-[length:var(--fs-cell-meta)] font-semibold tabular-nums text-[var(--text-heading)]">
          {printed}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={typeof label === "string" ? label : undefined}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={used}
        aria-valuetext={typeof printed === "string" ? printed : undefined}
        className="h-[6px] overflow-hidden rounded-full bg-[var(--color-surface-muted)]"
      >
        <div
          className="h-full rounded-full transition-[width] duration-[var(--dur-slow)] ease-[var(--ease-standard)]"
          style={{ width: `${pct}%`, background: fill }}
        />
      </div>
    </div>
  );
}
