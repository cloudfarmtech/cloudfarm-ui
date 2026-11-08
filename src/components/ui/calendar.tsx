"use client";

import * as React from "react";
import { DayPicker, UI, type DayButtonProps, type ChevronProps } from "react-day-picker";

import { ChevronRightIcon } from "@/components/icons";
import { cn } from "@/lib/utils";

/**
 * Calendar — the standalone month grid (shadcn's `calendar`, which IS
 * `react-day-picker`), shared with `DatePicker`.
 *
 * `react-day-picker` owns the keyboard model — roving tabindex, arrows,
 * Home/End, PageUp/PageDown, and the `aria-live` month announcement
 * (`CaptionLabel` carries `role="status" aria-live="polite"` upstream,
 * unmodified here). Drawing every day as an independently tabbable `<button>`
 * with no arrow/Home/End handling would trade a native
 * `<input type="datetime-local">` for a tab-through-42-buttons widget, a worse
 * a11y outcome than the control it replaces. Only the VISUAL decisions are
 * local: the info-tinted selected day (matching a selected Combobox row and a
 * checked Checkbox — explicitly not brand primary), Monday-first weeks,
 * today outlined in `--border-strong` (only while not also selected), and the
 * repo's own chevron glyph for month navigation.
 *
 * `react-day-picker/style.css` is never imported — it ships non-token colours
 * and raw px. Every visual comes from `classNames` (Tailwind reading design
 * tokens) or the two overridden custom components below.
 */

function CalendarChevron({ orientation, className }: ChevronProps) {
  // One glyph, two directions: `ChevronRightIcon` mirrored via `rotate-180`
  // for "previous", as elsewhere in the console a single chevron serves both
  // directions (one glyph per concept; direction is presentation, not a second
  // concept).
  return (
    <ChevronRightIcon
      size={16}
      strokeWidth={2}
      className={cn(orientation === "left" && "rotate-180", className)}
    />
  );
}

function CalendarDayButton({ day: _day, modifiers, className, ...props }: DayButtonProps) {
  const ref = React.useRef<HTMLButtonElement>(null);
  // Preserves RDP's own roving-focus contract: the day carrying the `focused`
  // modifier is the one arrow/Home/End navigation just landed on, and it must
  // receive DOM focus itself — this is the same effect the library's default
  // `DayButton` runs; overriding the component for its className must not
  // drop it.
  React.useEffect(() => {
    if (modifiers.focused) ref.current?.focus();
  }, [modifiers.focused]);

  return (
    <button
      ref={ref}
      className={cn(
        "inline-flex size-full items-center justify-center rounded-[var(--radius-sm)] text-[length:var(--fs-sm)] text-[var(--text-body)] outline-none transition-colors",
        "hover:bg-[var(--color-surface-muted)]",
        "focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)]",
        // Today's outline is drawn ONLY while the day is not also selected. A
        // day that is both today and selected shows the info fill alone.
        modifiers.today && !modifiers.selected && "border border-[var(--border-strong)]",
        modifiers.selected &&
          "border-transparent bg-[var(--color-info)] text-[var(--color-on-primary)] hover:bg-[var(--color-info)]",
        modifiers.disabled && "cursor-not-allowed opacity-50 hover:bg-transparent",
        className,
      )}
      {...props}
    />
  );
}

export interface CalendarProps
  extends Omit<React.ComponentProps<typeof DayPicker>, "mode" | "selected" | "onSelect"> {
  selected?: Date;
  onSelect?: (date: Date | undefined) => void;
}

export function Calendar({ className, selected, onSelect, ...props }: CalendarProps) {
  return (
    <DayPicker
      mode="single"
      selected={selected}
      onSelect={onSelect}
      weekStartsOn={1}
      // NOT `showOutsideDays`: a short first/last week is padded with truly
      // empty `<td>` cells, never a leading/trailing month's days.
      // `showOutsideDays` is RDP's default `false`, so simply not setting it
      // keeps it off — and outside days would add muted "next month" day
      // buttons with poor colour contrast.
      //
      // `around` renders the prev/next buttons either side of the month
      // caption, in one row — "‹ March 2027 ›" — instead of RDP's default
      // overlaid `Nav` (which needs the stylesheet this repo doesn't import to
      // position itself).
      navLayout="around"
      className={cn("w-full", className)}
      components={{ Chevron: CalendarChevron, DayButton: CalendarDayButton }}
      classNames={{
        [UI.Month]: "grid w-full grid-cols-[auto_1fr_auto] items-center gap-y-[var(--space-3)]",
        [UI.MonthCaption]:
          "col-start-2 flex items-center justify-center text-[length:var(--fs-sm)] font-medium text-[var(--text-heading)]",
        [UI.PreviousMonthButton]:
          "col-start-1 inline-flex size-7 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] outline-none transition-colors hover:bg-[var(--color-surface-muted)] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)] disabled:pointer-events-none disabled:opacity-40",
        [UI.NextMonthButton]:
          "col-start-3 inline-flex size-7 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] outline-none transition-colors hover:bg-[var(--color-surface-muted)] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)] disabled:pointer-events-none disabled:opacity-40",
        [UI.MonthGrid]: "col-span-3 w-full table-fixed border-collapse",
        [UI.Weekday]:
          "p-[var(--space-1)] text-center text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]",
        [UI.Day]: "p-0 text-center align-middle",
        [UI.DayButton]: "mx-auto flex size-9 items-center justify-center",
      }}
      {...props}
    />
  );
}
