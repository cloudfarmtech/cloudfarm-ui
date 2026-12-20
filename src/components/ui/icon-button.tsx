"use client";

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { motion } from "motion/react";

import { cn } from "@/lib/utils";
import { usePressTap } from "./button-press";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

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
  "inline-flex items-center justify-center rounded-[var(--radius-md)] cursor-pointer outline-none transition-colors focus-visible:border-[var(--color-ring)] focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
  {
    variants: {
      variant: {
        ghost:
          "border border-transparent bg-transparent text-muted-foreground hover:enabled:bg-muted hover:enabled:text-foreground active:enabled:bg-muted active:enabled:text-foreground aria-disabled:hover:enabled:bg-transparent aria-disabled:hover:enabled:text-muted-foreground aria-disabled:active:enabled:bg-transparent aria-disabled:active:enabled:text-muted-foreground",
        outline:
          "border border-input bg-card text-foreground hover:enabled:bg-muted hover:enabled:text-foreground active:enabled:bg-muted active:enabled:text-foreground aria-disabled:hover:enabled:bg-card aria-disabled:active:enabled:bg-card",
        solid:
          "border border-transparent bg-[var(--color-primary-hover)] text-[var(--color-on-primary)] hover:enabled:bg-primary active:enabled:bg-primary aria-disabled:hover:enabled:bg-[var(--color-primary-hover)] aria-disabled:active:enabled:bg-[var(--color-primary-hover)]",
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
        variant: ["ghost", "outline"],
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
  /**
   * Why the action is unavailable. A non-empty reason makes the control
   * accessibly disabled: `aria-disabled` instead of a native `disabled`, so it
   * stays a Tab stop, the reason described to assistive technology and shown in
   * a tooltip on hover and focus, and every activation swallowed. It wins over
   * `disabled` and `title`. An empty or missing reason renders a plain button.
   */
  reason?: string;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  (
    {
      className,
      variant,
      size,
      tone,
      label,
      type = "button",
      children,
      disabled,
      reason,
      title,
      onClick,
      onKeyDown,
      ...props
    },
    ref,
  ) => {
    const reasonId = React.useId();
    const hasReason = !!reason;
    // A plain `aria-disabled` without a reason is honoured the same way.
    const blocked = hasReason || props["aria-disabled"] === true || props["aria-disabled"] === "true";
    const describedBy = hasReason
      ? [props["aria-describedby"], reasonId].filter(Boolean).join(" ")
      : props["aria-describedby"];
    const button = (
      <motion.button
        ref={ref}
        {...props}
        type={type}
        title={hasReason ? undefined : title}
        aria-label={label}
        disabled={hasReason ? undefined : disabled}
        aria-disabled={hasReason ? true : props["aria-disabled"]}
        aria-describedby={describedBy}
        onClick={
          blocked
            ? (event) => {
                event.preventDefault();
              }
            : onClick
        }
        onKeyDown={
          blocked
            ? (event) => {
                if (event.key === "Enter" || event.key === " ") event.preventDefault();
                else onKeyDown?.(event);
              }
            : onKeyDown
        }
        whileTap={usePressTap({ compact: true, disabled: disabled || blocked })}
        // A DISABLED destructive action stays neutral: the dimmed glyph already
        // says it cannot run, and painting it red would advertise an action that
        // cannot. Enforced here rather than at each call site so no consumer can
        // get the carve-out wrong.
        className={cn(
          iconButtonVariants({ variant, size, tone: disabled || blocked ? "neutral" : tone }),
          className,
        )}
      >
        {children}
        {/* `hidden` keeps the reason out of the accessible name, which stays the
            label, while `aria-describedby` still reads it. */}
        {hasReason ? (
          <span id={reasonId} hidden>
            {reason}
          </span>
        ) : null}
      </motion.button>
    );
    // The control's own `aria-describedby` wins over the tooltip's while it is
    // open, so the description stays the reason alone.
    return hasReason ? (
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent>{reason}</TooltipContent>
      </Tooltip>
    ) : (
      button
    );
  },
);
IconButton.displayName = "IconButton";

export { iconButtonVariants };
