import * as React from "react";

import { ChevronDownIcon } from "@/components/icons";
import { cn } from "@/lib/utils";

// Native select with a custom chevron and Info-blue focus.
//
// The chevron is the shared `ChevronDownIcon` (icons.tsx — the one glyph
// home, CONTRIBUTING.md, "Icons and tokens"), rendered as an INLINE svg layered
// over the native control rather than a CSS background-image data-URI: a
// data-URI's `stroke` is a string literal baked into the URL, so it can never
// read a color token, whereas an inline svg inherits `--text-muted` via
// `currentColor`. The path itself — `m6 9 6 6 6-6`, `ChevronDownIcon`'s own
// geometry — must not be re-spelled here.

export interface SelectProps
  extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "size"> {
  /**
   * Control height. `md` (default) is the form-field size used across login,
   * create and detail dialogs. `sm` is the compact footer size the resource list
   * renders for its "Rows per page" picker (5px/8px padding, smaller chevron);
   * use it for dense, inline controls, never for form fields.
   */
  size?: "sm" | "md";
  /**
   * Distinct from `disabled` — the control stays focusable and its selected
   * value stays legible/announced, but it can't be opened or changed. `<select
   * readOnly>` is a no-op in every browser, so this is hand-rolled: block
   * `mousedown` (opens the native dropdown) and any `keydown` other than Tab
   * (changes the value). Mirrors `Switch`'s existing `readOnly` prop.
   */
  readOnly?: boolean;
  /**
   * Shown as `<option value="">{placeholder}</option>` ONLY while `value` is
   * empty — never a permanent "no choice" row once a value is set.
   * Conditional rendering, not a disabled/hidden option:
   * a native `<select value="">` with no option matching `""` silently
   * renders as its FIRST option while state still says empty, which is the
   * bug this guards against. Omit entirely for a select with a real default
   * and no blank state (e.g. Type, which defaults to `Opaque`) — passing an
   * inert placeholder there would be a second way to say "no default" for a
   * field that already has one.
   */
  placeholder?: string;
  /**
   * Leading glyph drawn inside the closed control, before the selected value —
   * the resource's own icon from `icons.tsx` (e.g. the project glyph). A native
   * `<option>` cannot carry markup, so the glyph marks the control, not each
   * row. Decorative: the select's accessible name stays its label.
   */
  icon?: React.ReactNode;
}

// Per-size padding + chevron geometry. md is the form-field size; sm is the
// resource-list footer select (padding 5px 8px, font 13).
const SIZE_CLASSES: Record<NonNullable<SelectProps["size"]>, string> = {
  md: "px-4 py-[var(--field-pad-y)] pr-10",
  sm: "px-2 py-[5px] pr-7",
};

const CHEVRON_SIZE: Record<NonNullable<SelectProps["size"]>, number> = {
  md: 14,
  sm: 12,
};

const CHEVRON_POSITION: Record<NonNullable<SelectProps["size"]>, string> = {
  md: "right-[0.8125rem]",
  sm: "right-2",
};

// A leading `icon` mirrors the chevron's inset on the left; the start padding
// clears it the same way `pr-10`/`pr-7` clear the chevron.
const ICON_POSITION: Record<NonNullable<SelectProps["size"]>, string> = {
  md: "left-[0.8125rem]",
  sm: "left-2",
};

const ICON_PADDING: Record<NonNullable<SelectProps["size"]>, string> = {
  md: "pl-10",
  sm: "pl-7",
};

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  (
    {
      className,
      style,
      size = "md",
      readOnly,
      placeholder,
      icon,
      onMouseDown,
      onKeyDown,
      value,
      children,
      ...props
    },
    ref,
  ) => (
    <div className="relative inline-block w-full">
      <select
        ref={ref}
        aria-readonly={readOnly || undefined}
        onMouseDown={(event) => {
          if (readOnly) event.preventDefault();
          onMouseDown?.(event);
        }}
        onKeyDown={(event) => {
          if (readOnly && event.key !== "Tab") event.preventDefault();
          onKeyDown?.(event);
        }}
        className={cn(
          // Default border is `--border-subtle` — see input.tsx's comment.
          //
          // The colour transition is the shared form-field motion — see
          // input.tsx, which spells out why all four properties are named.
          // For a NATIVE `<select>` it is also the whole of the animation, by
          // decision: the popup is drawn by the browser and the OS, so there
          // is nothing here to fade or offset, and faking it would mislead —
          // the chevron must not turn on focus, because focus is not "open".
          // A menu that fades in and settles belongs to a custom listbox; if
          // one is ever built, it goes beside this file rather than inside it.
          "cf-field w-full cursor-pointer appearance-none rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-card text-[length:var(--fs-control)] text-foreground outline-none transition-[color,background-color,border-color,box-shadow]",
          SIZE_CLASSES[size],
          icon != null && ICON_PADDING[size],
          "focus-visible:border-[var(--color-ring)] focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)]",
          "aria-[invalid=true]:border-destructive aria-[invalid=true]:focus-visible:ring-0",
          "disabled:cursor-default disabled:bg-[var(--color-surface-muted)] disabled:opacity-70",
          readOnly && "cursor-default bg-[var(--color-surface-muted)]",
          className,
        )}
        style={style}
        value={value}
        {...props}
      >
        {/* Conditional, not disabled/hidden — see the `placeholder` doc
            comment above for why. */}
        {placeholder && !value ? <option value="">{placeholder}</option> : null}
        {children}
      </select>
      {icon != null ? (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute top-1/2 flex -translate-y-1/2 text-[var(--text-muted)]",
            ICON_POSITION[size],
          )}
        >
          {icon}
        </span>
      ) : null}
      <ChevronDownIcon
        size={CHEVRON_SIZE[size]}
        strokeWidth={2}
        className={cn(
          "pointer-events-none absolute top-1/2 -translate-y-1/2 text-[var(--text-muted)]",
          CHEVRON_POSITION[size],
        )}
      />
    </div>
  ),
);
Select.displayName = "Select";
