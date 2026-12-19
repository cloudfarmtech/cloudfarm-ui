import * as React from "react";

import { cn } from "@/lib/utils";
import { Glyph } from "@/components/icons";

// Bordered chip for technologies, regions, filters.
// Lower-key than Badge: hairline border, sentence-case.
//
// This is the single removable-chip shape: every removable chip uses `onRemove`
// instead of drawing its own ✕ button.
export interface TagProps extends React.HTMLAttributes<HTMLSpanElement> {
  /** Show a leading status dot. */
  dot?: boolean;
  /** Selected state — heading-color border + muted-surface fill. */
  active?: boolean;
  /** Renders the trailing ✕ remove button and switches to the removable-chip padding. */
  onRemove?: () => void;
  /** Accessible name for the remove button (aria-label + title). Defaults to "Remove". */
  removeLabel?: string;
}

/**
 * A read-only wrapped row of `Tag` chips — what a review step prints for a tag
 * set. Each tag is its own chip, so a tag that contains a space or a comma
 * stays unambiguous.
 */
export function TagList({ tags, className }: { tags: string[]; className?: string }) {
  return (
    <span className={cn("inline-flex flex-wrap gap-[var(--space-2)]", className)}>
      {tags.map((t) => (
        <Tag key={t}>{t}</Tag>
      ))}
    </span>
  );
}

export function Tag({
  dot,
  active,
  onRemove,
  removeLabel,
  className,
  children,
  ...props
}: TagProps) {
  const label = removeLabel || "Remove";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-[7px] rounded-full border font-[family-name:var(--font-body)] text-[0.8125rem] font-medium leading-[1.4]",
        onRemove ? "py-1 pr-1.5 pl-[11px]" : "px-3 py-[5px]",
        active
          ? "border-[var(--text-heading)] bg-[var(--color-surface-muted)] text-[var(--text-heading)]"
          : "border-[var(--border-default)] bg-[var(--color-surface)] text-[var(--text-body)]",
        className,
      )}
      {...props}
    >
      {dot && (
        <span
          className="h-[6px] w-[6px] rounded-full"
          style={{ background: active ? "var(--text-heading)" : "var(--color-accent)" }}
        />
      )}
      {children}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          title={label}
          aria-label={label}
          className="inline-flex items-center justify-center rounded-full border-none bg-transparent p-0.5 text-[var(--text-muted)] cursor-pointer"
        >
          <Glyph name="close" size={12} strokeWidth={1.9} />
        </button>
      )}
    </span>
  );
}
