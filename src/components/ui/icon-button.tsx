"use client";

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { motion } from "motion/react";

import { cn } from "@/lib/utils";
import { usePressTap } from "./button-press";

// Square, icon-only control for toolbars, row actions and modal close. Subtle
// muted default that resolves to ink on hover. Focus uses the focus tokens
// (--color-ring / --color-focus-ring), never brand/primary (CONTRIBUTING.md,
// "Icons and tokens").
//
// `tone="danger"` marks a DESTRUCTIVE action — delete, remove, detach:
// --color-danger-icon at rest, --color-danger-strong on a --color-danger-tint
// hover. Tone is not decoration; only an action that destroys or disconnects
// something wears it, and the confirm step still carries the consequence. The
// tone makes the affordance findable, not safe.
const iconButtonVariants = cva(
  "inline-flex items-center justify-center rounded-[var(--radius-md)] cursor-pointer outline-none transition-colors focus-visible:border-[var(--color-ring)] focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50",
  {
    variants: {
      variant: {
        ghost:
          "border border-transparent bg-transparent text-muted-foreground hover:enabled:bg-muted hover:enabled:text-foreground active:enabled:bg-muted active:enabled:text-foreground",
        outline:
          "border border-input bg-card text-foreground hover:enabled:bg-muted hover:enabled:text-foreground active:enabled:bg-muted active:enabled:text-foreground",
        solid:
          "border border-transparent bg-[var(--color-primary-hover)] text-[var(--color-on-primary)] hover:enabled:bg-primary active:enabled:bg-primary",
      },
      size: {
        sm: "h-9 w-9",
        md: "h-11 w-11",
        lg: "h-[3.25rem] w-[3.25rem]",
      },
      // Tone recolours the INK and the hover wash only — geometry, size and
      // variant are untouched, so a destructive action is the same object in a
      // different register. The pairs live in `compoundVariants` below.
      tone: {
        neutral: "",
        danger: "",
      },
    },
    defaultVariants: { variant: "ghost", size: "md", tone: "neutral" },
    // `solid` deliberately has no danger pair: it is already a filled control,
    // and the destructive filled affordance is Button variant="danger".
    compoundVariants: [
      {
        tone: "danger",
        variant: "ghost",
        class:
          "text-[var(--color-danger-icon)] hover:enabled:bg-[var(--color-danger-tint)] hover:enabled:text-[var(--color-danger-strong)] active:enabled:bg-[var(--color-danger-tint)] active:enabled:text-[var(--color-danger-strong)]",
      },
      {
        tone: "danger",
        variant: "outline",
        class:
          "text-[var(--color-danger-icon)] hover:enabled:bg-[var(--color-danger-tint)] hover:enabled:text-[var(--color-danger-strong)] active:enabled:bg-[var(--color-danger-tint)] active:enabled:text-[var(--color-danger-strong)]",
      },
    ],
  },
);

export interface IconButtonProps
  extends Omit<React.ComponentProps<typeof motion.button>, "aria-label" | "children">,
    VariantProps<typeof iconButtonVariants> {
  /** Accessible name for the icon-only control. */
  label: string;
  children?: React.ReactNode;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ className, variant, size, tone, label, type = "button", children, disabled, ...props }, ref) => (
    <motion.button
      ref={ref}
      {...props}
      type={type}
      aria-label={label}
      disabled={disabled}
      whileTap={usePressTap({ compact: true, disabled })}
      // A DISABLED destructive action stays neutral: `disabled` already dims the
      // glyph, and painting it red would advertise an action that cannot run.
      // Enforced here rather than at each call site so no consumer can get the
      // carve-out wrong.
      className={cn(iconButtonVariants({ variant, size, tone: disabled ? "neutral" : tone }), className)}
    >
      {children}
    </motion.button>
  ),
);
IconButton.displayName = "IconButton";

export { iconButtonVariants };
