import * as React from "react";

import { cn } from "@/lib/utils";

// Table primitives. TableCard carries the card chrome (border, radius, shadow)
// that the list states render inside. DataTable draws its own table and does
// not use Table, TableRow, TableHead or TableCell.

export function TableCard({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "overflow-hidden rounded-[var(--radius-lg)] border border-[var(--border-default)] bg-card shadow-[var(--shadow-card)]",
        className,
      )}
      {...props}
    />
  );
}

export const Table = React.forwardRef<
  HTMLTableElement,
  React.TableHTMLAttributes<HTMLTableElement>
>(({ className, ...props }, ref) => (
  <table
    ref={ref}
    className={cn(
      "w-full border-collapse [font-variant-numeric:tabular-nums]",
      className,
    )}
    {...props}
  />
));
Table.displayName = "Table";

export const TableRow = React.forwardRef<
  HTMLTableRowElement,
  React.HTMLAttributes<HTMLTableRowElement> & { interactive?: boolean }
>(({ className, interactive, ...props }, ref) => (
  <tr
    ref={ref}
    className={cn(
      "transition-colors",
      interactive && "cursor-pointer hover:bg-[var(--color-surface-muted)]",
      className,
    )}
    {...props}
  />
));
TableRow.displayName = "TableRow";

export const TableHead = React.forwardRef<
  HTMLTableCellElement,
  React.ThHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => (
  <th
    ref={ref}
    className={cn(
      "sticky top-0 z-[1] whitespace-nowrap border-b border-[var(--border-default)] bg-[var(--color-surface-muted)] px-4 py-3 text-left align-middle font-[family-name:var(--font-heading)] text-[length:var(--fs-xs)] font-semibold uppercase tracking-[var(--ls-wide)] text-[var(--text-muted)]",
      className,
    )}
    {...props}
  />
));
TableHead.displayName = "TableHead";

export const TableCell = React.forwardRef<
  HTMLTableCellElement,
  React.TdHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => (
  <td
    ref={ref}
    className={cn(
      "whitespace-nowrap border-b border-[var(--border-subtle)] px-4 py-[15px] align-middle text-[length:var(--fs-sm)] text-foreground",
      className,
    )}
    {...props}
  />
));
TableCell.displayName = "TableCell";
