import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

// Status / category pill (tone, size). Soft tinted fills keyed to semantic
// tokens.
// `leading-[1.4]` lives at the END of each `size` string, not in this shared
// base string — the same `tailwind-merge` conflict-group gotcha documented in
// `button.tsx` ("`leading-none` lives at the END of each `size` string"):
// `text-*` (any variant) and `leading-*` share a conflict group, and
// `tailwind-merge` keeps only whichever appears LAST in the merged class
// string. With `leading-[1.4]` in `base` (concatenated BEFORE `size`'s
// `text-[…]`), it would silently lose that conflict on every Badge render and
// `getComputedStyle(...).lineHeight` would be "normal" (~1.2 × the font size)
// instead of the intended 1.4.
const badgeVariants = cva(
  "inline-flex items-center gap-[6px] whitespace-nowrap rounded-full font-[family-name:var(--font-heading)] font-semibold",
  {
    variants: {
      tone: {
        neutral: "bg-[var(--color-neutral-tint)] text-[var(--text-muted)]",
        brand: "bg-[var(--color-primary)] text-[var(--color-on-primary)]",
        success: "bg-[var(--color-success-tint)] text-[var(--color-success-fg)]",
        warning: "bg-[var(--color-warning-tint)] text-[var(--color-warning-fg)]",
        danger: "bg-[var(--color-danger-tint)] text-[var(--color-danger-fg)]",
      },
      // Size scale: sm = 2px 8px / 0.6875rem, md = 4px 10px / 0.75rem.
      size: {
        sm: "px-2 py-[2px] text-[0.6875rem] leading-[1.4]",
        md: "px-[10px] py-[4px] text-[0.75rem] leading-[1.4]",
      },
      mono: { true: "font-[family-name:var(--font-mono)]" },
      uppercase: { true: "uppercase tracking-[var(--ls-wide)]" },
    },
    defaultVariants: { tone: "neutral", size: "md" },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {
  /**
   * Leading glyph. Use it whenever the badge's meaning must not rest on colour
   * alone. Pass a ready node rendered at the call site, since this repo's
   * glyphs come only from `src/components/icons.tsx`.
   */
  icon?: React.ReactNode;
  /** Override the glyph colour. Defaults to the badge's own foreground. */
  iconColor?: string;
}

export function Badge({
  className,
  tone,
  size,
  mono,
  uppercase,
  icon,
  iconColor,
  children,
  ...props
}: BadgeProps) {
  return (
    <span
      className={cn(badgeVariants({ tone, size, mono, uppercase }), className)}
      {...props}
    >
      {icon ? (
        <span className="inline-flex shrink-0" style={iconColor ? { color: iconColor } : undefined} aria-hidden="true">
          {icon}
        </span>
      ) : null}
      {children}
    </span>
  );
}

export { badgeVariants };
