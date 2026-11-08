import * as React from "react";

import { cn } from "@/lib/utils";

// Console surface panel — design tokens only (border-subtle hairline,
// radius-lg, white surface, no shadow).
export function Card({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-card text-card-foreground",
        className,
      )}
      {...props}
    />
  );
}

// Panel header row: title on the left, optional action (link / count) on the
// right, separated from the body by a hairline.
export function CardHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-[var(--space-3)] border-b border-[var(--border-subtle)] px-[18px] py-[13px]",
        className,
      )}
      {...props}
    />
  );
}

export function CardTitle({
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h2
      className={cn(
        "font-[family-name:var(--font-heading)] text-[14px] font-bold text-[var(--text-heading)]",
        className,
      )}
      {...props}
    />
  );
}

