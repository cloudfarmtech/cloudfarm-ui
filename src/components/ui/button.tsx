"use client";

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { motion } from "motion/react";

import { cn } from "@/lib/utils";
import { usePressTap } from "./button-press";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

/* Geometry and weight, value for value:
 *
 *   sm  padding 5px 10px   fontSize 0.8125rem  minHeight 28  gap 5
 *   md  padding 6px 14px   fontSize 0.875rem   minHeight 34  gap 6
 *   lg  padding 9px 18px   fontSize 0.9375rem  minHeight 40  gap 8
 *   all fontWeight var(--fw-regular)
 *
 * `sm`'s 13px is a literal because the scale has no PROPORTIONAL 13px step —
 * `--fs-value-mono` is 13px but means mono value text (IDs, IPs, checksums), so
 * borrowing it here would tie button labels to the mono size. `--fs-sm` (14) is
 * the wrong value, not a lesser evil.
 * Sizes use `min-h-*`, never a fixed height: a button whose label wraps grows
 * instead of clipping.
 *
 * `leading-none` lives at the END of each `size` string, not in the shared base
 * string, on purpose: `tailwind-merge` puts `text-*` (any variant, including an
 * arbitrary pixel value) and `leading-*` in the same conflict group — Tailwind's
 * own named sizes (`text-sm`, ...) pair a font-size with a line-height, so
 * `tailwind-merge` conservatively assumes any `text-*` might set one too, and
 * keeps only whichever of the two classes appears LAST in the merged string.
 * With `leading-none` in `base` (concatenated before `size`'s `text-[…]`), it
 * would lose that conflict on every render:
 * `twMerge("leading-none text-[13px]")` returns only `"text-[13px]"`.
 * The effect would be nearly invisible: `line-height: normal` on a 13px label
 * is still well under the row's own 28px `min-height`, so nothing looks clipped
 * or misaligned by eye — but the row itself grows by ~1px past its minimum, on
 * every `sm`/`md`/`lg` button in the product.
 * `leading-none` after `text-*` keeps both classes. */
const buttonVariants = cva(
  "inline-flex items-center justify-center whitespace-nowrap rounded-[var(--radius-md)] font-[family-name:var(--font-heading)] font-[number:var(--fw-regular)] cursor-pointer outline-none transition-colors focus-visible:border-[var(--color-ring)] focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
  {
    // Every variant carries a 1px border: transparent on `primary`, `ghost`,
    // `danger` and `link`, visible on `outline` and `secondary`. The transparent
    // border is invisible, but border-box sizing means the box would be 2px
    // narrower without it, and buttons of different variants side by side
    // would differ in width.
    variants: {
      variant: {
        primary:
          "border border-transparent bg-primary text-primary-foreground hover:bg-[var(--color-primary-hover)] active:bg-[var(--color-primary-hover)] aria-disabled:hover:bg-primary aria-disabled:active:bg-primary",
        secondary:
          "border border-input bg-card text-foreground shadow-[var(--shadow-md)] hover:bg-muted active:bg-muted aria-disabled:hover:bg-card aria-disabled:active:bg-card",
        outline:
          "border border-input bg-transparent text-foreground hover:bg-muted active:bg-muted aria-disabled:hover:bg-transparent aria-disabled:active:bg-transparent",
        ghost:
          "border border-transparent bg-transparent text-muted-foreground hover:bg-muted active:bg-muted aria-disabled:hover:bg-transparent aria-disabled:active:bg-transparent",
        danger:
          "border border-transparent bg-[var(--color-danger)] text-[var(--color-on-primary)] hover:bg-[var(--color-danger-strong)] active:bg-[var(--color-danger-strong)] aria-disabled:hover:bg-[var(--color-danger)] aria-disabled:active:bg-[var(--color-danger)]",
        // A clickable text affordance for a low-weight add inside a form or a
        // tree row ("Add pool", "Add route"). Sans / --fw-link / --text-link,
        // underline on hover. Padding/height are stripped in `compoundVariants`
        // so it sits on the text baseline of the row it joins instead of drawing
        // a button box.
        //
        // Deliberately NOT on the shared `.cf-resource-link` recipe that every
        // resource-name link wears: this is an ACTION inside a form, not a
        // resource's identity, and Button's own focus treatment is a ring
        // (`--color-focus-ring`) where the shared recipe draws an outline —
        // wearing both would stack two focus indicators on one control.
        link: "border border-transparent bg-transparent text-[var(--text-link)] hover:bg-transparent hover:text-[var(--color-primary-hover)] hover:underline underline-offset-2 aria-disabled:hover:text-[var(--text-link)] aria-disabled:hover:no-underline",
      },
      size: {
        sm: "min-h-[28px] gap-[5px] px-2.5 py-[5px] text-[13px] leading-none",
        md: "min-h-[34px] gap-1.5 px-3.5 py-1.5 text-[length:var(--fs-sm)] leading-none",
        lg: "min-h-[40px] gap-2 px-[18px] py-[9px] text-[length:var(--fs-control)] leading-none",
      },
      fullWidth: { true: "w-full" },
    },
    compoundVariants: [
      // `size` still picks the font-size step (sm/md/lg); `link` overrides
      // only the box model (zero padding, auto height) and the family/weight.
      // cva emits compound classes after `size`, so these win the merge.
      {
        variant: "link",
        class:
          "h-auto min-h-0 p-0 font-[family-name:var(--font-body)] font-[number:var(--fw-link)]",
      },
    ],
    defaultVariants: { variant: "primary", size: "md" },
  },
);

export interface ButtonProps
  extends Omit<React.ComponentProps<typeof motion.button>, "children">,
    VariantProps<typeof buttonVariants> {
  children?: React.ReactNode;
  iconLeft?: React.ReactNode;
  iconRight?: React.ReactNode;
  /**
   * Why the action is unavailable. A non-empty reason makes the button
   * accessibly disabled: `aria-disabled` instead of a native `disabled`, so it
   * stays a Tab stop, the reason described to assistive technology and shown in
   * a tooltip on hover and focus, and every activation swallowed. It wins over
   * `disabled` and `title`. An empty or missing reason renders a plain button.
   */
  reason?: string;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant,
      size,
      fullWidth,
      iconLeft,
      iconRight,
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
    // A plain `aria-disabled` without a reason is honoured the same way: it is
    // what `Dropdown` puts on a custom trigger and what a reasonless blocked
    // action passes.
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
        whileTap={usePressTap({ disabled: disabled || blocked })}
        className={cn(buttonVariants({ variant, size, fullWidth }), className)}
      >
        {iconLeft}
        {children}
        {iconRight}
        {/* `hidden` keeps the reason out of the accessible name while
            `aria-describedby` still reads it. */}
        {hasReason ? (
          <span id={reasonId} hidden>
            {reason}
          </span>
        ) : null}
      </motion.button>
    );
    // The button's own `aria-describedby` wins over the tooltip's while it is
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
Button.displayName = "Button";

export { buttonVariants };
