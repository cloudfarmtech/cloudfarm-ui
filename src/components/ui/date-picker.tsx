"use client";

import * as React from "react";

import { CalendarIcon, Glyph } from "@/components/icons";
import { cn } from "@/lib/utils";
import { MONTHS, pad2 } from "@/lib/format";

import { Calendar } from "./calendar";
import { Input } from "./input";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

// DatePicker — the shadcn "Date Picker" pattern: an outline button trigger
// showing the chosen value, opening a `Popover` that holds `Calendar` and a
// Time field beneath it. It stands in for a bare `<input type="datetime-local">`
// on Create secret's Expiration and the application-credential Expires field.
//
// THE PUBLIC VALUE IS A SINGLE STRING, never `{date, time}`. Keeping the public
// contract a plain `datetime-local` string ("YYYY-MM-DDTHH:mm", or "" for no
// value) is what lets `toUtcExpiration` (secret-create.ts) and `toIso`
// (CreateApplicationCredentialDialog.tsx) consume it unchanged — `{date, time}`
// never reaches form state, only this component's own render.
//
// THE EMITTED STRING ALWAYS CARRIES A TIME. `new Date("2030-06-01")` (no `T`)
// parses as UTC MIDNIGHT, not local — a bare date string would silently
// break the local→UTC contract both consumers depend on, invisibly for an
// operator at a negative UTC offset. So picking a date while the time is
// still blank fills a concrete default and emits the full `…THH:mm` string
// in the same change — never a date-only value. The default itself is
// `defaultPickTime` below: `00:00` for any date except TODAY, which needs
// its own default (00:00 today is always already in the past).
// The Time field stays disabled until a date is chosen, matching that: there
// is nothing to disambiguate a time against yet.
export interface DatePickerProps {
  id?: string;
  /** `datetime-local` shape ("YYYY-MM-DDTHH:mm"), or "" for no value. */
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  /** Forwarded verbatim to the trigger `<button>` — E2E specs depend
   *  on this attribute surviving on the control an operator actually sees. */
  "aria-invalid"?: boolean;
  /**
   * Merged with the trigger's own value announcement (below), so a caller
   * that also wires a hint/error id (`FormField`'s `cloneElement`) doesn't
   * clobber either.
   */
  "aria-describedby"?: string;
  /**
   * The `×` clear affordance, returning the field to no value. Defaults to
   * `true`: both consumers (Expiration, Expires) are optional fields ("Leave
   * blank for a secret/credential that never expires"), so an unblankable
   * optional field would be a defect, since the field is not free-typed.
   */
  clearable?: boolean;
  placeholder?: string;
}

/** "2030-06-01" → a LOCAL `Date` (midnight, this timezone) — never
 *  `new Date(str)`, which reads a bare date as UTC midnight (the same hazard
 *  the file header describes for the emitted value). */
function parseLocalDate(dateStr: string): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : undefined;
}

/** A `Date` → its own LOCAL "YYYY-MM-DD", by reading `getFullYear`/`getMonth`/
 *  `getDate` — never `toISOString`, which would convert to UTC and can shift
 *  the calendar day at a non-zero offset. */
function toLocalDateString(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function compose(date: string, time: string): string {
  if (!date) return "";
  return `${date}T${time || "00:00"}`;
}

/** How far ahead a freshly-defaulted time must sit from `now` before it is
 *  handed back as a real default rather than left for validation to reject.
 *  Matches Barbican's own floor (`secret-create.ts`'s
 *  `EXPIRATION_MIN_LEAD_MS`) — not because this primitive knows about
 *  Barbican, but because "leave at least a minute of headroom over the
 *  instant you computed the default" is the same sensible margin either
 *  consumer wants, and matching the number means a value this picker hands
 *  back is never invalid on arrival for the one consumer that enforces it. */
const MIN_LEAD_MS = 60_000;

/**
 * The TIME a freshly-picked date defaults to, before the operator has
 * touched the Time field.
 *
 * Every date except TODAY defaults to `00:00` — untouched, and always valid
 * (it is always in the future). Today is the one date where `00:00` is
 * ALWAYS in the past by the time it is clicked, so picking today would
 * show "Choose a time at least a minute from now." before the operator had
 * touched anything — a rejection for doing nothing wrong.
 *
 * So today defaults to the NEXT WHOLE HOUR from `now` instead (09:12 →
 * 10:00), or the one after it when the next sits inside the one-minute floor
 * (09:59:30 → 11:00). If that would roll past midnight, clamp to `23:59` of TODAY rather
 * than silently landing on tomorrow — a "tomorrow" default would contradict
 * the operator's own click on today's cell. And if even `23:59` sits inside
 * the one-minute floor (there are, literally, no valid minutes left today),
 * fall back to the plain `00:00` default rather than inventing a third
 * behaviour: it is exactly as invalid as `00:00` would have been anyway, so
 * the existing validation message is left to say so.
 *
 * `now` is injectable, matching the convention `validateSecretCreate`
 * (`secret-create.ts`) already uses for its own `now` parameter — every
 * branch here, including both edge cases, is pinned by a fixed clock in
 * tests, never the real one.
 */
export function defaultPickTime(pickedDate: Date, now: Date = new Date()): string {
  if (toLocalDateString(pickedDate) !== toLocalDateString(now)) return "00:00";

  // A whole hour `ahead` hours on, clamped to 23:59 of today.
  const hourFromNow = (ahead: number) => {
    const hour = now.getHours() + ahead;
    return hour > 23
      ? new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59)
      : new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 0);
  };
  const tooSoon = (d: Date) => d.getTime() - now.getTime() < MIN_LEAD_MS;

  let candidate = hourFromNow(1);
  if (tooSoon(candidate)) candidate = hourFromNow(2);
  if (tooSoon(candidate)) return "00:00";
  return `${pad2(candidate.getHours())}:${pad2(candidate.getMinutes())}`;
}

/** "01 Mar 2027, 09:00" — the trigger's display text, built from the LOCAL
 *  date/time parts directly. `formatDateTime` (lib/format.ts) is NOT reused
 *  here: it runs every value through `toUtcDate`, which forces UTC on any
 *  zone-less "YYYY-MM-DDTHH:mm" — exactly the shape this control holds — so
 *  it would render the wrong wall clock for an operator at a non-zero offset.
 *  This reads `MONTHS`/`pad2` from the same file so the output stays
 *  byte-identical in spelling to every other date column in the console. */
function formatTriggerValue(date: Date, time: string): string {
  const [hh = "00", mm = "00"] = time ? time.split(":") : [];
  return `${pad2(date.getDate())} ${MONTHS[date.getMonth()]} ${date.getFullYear()}, ${hh}:${mm}`;
}

export function DatePicker({
  id,
  value,
  onChange,
  disabled = false,
  clearable = true,
  placeholder = "Pick a date",
  "aria-describedby": describedBy,
  ...rest
}: DatePickerProps) {
  const [open, setOpen] = React.useState(false);
  const timeId = React.useId();
  const valueDescId = React.useId();

  const [datePart = "", timePart = ""] = value.trim().split("T");
  const selectedDate = parseLocalDate(datePart);

  const set = (nextDate: string, nextTime: string) => onChange(compose(nextDate, nextTime));

  const handleSelect = (d: Date | undefined) => {
    if (!d) {
      onChange("");
      return;
    }
    // A date picked while the time is still blank gets a concrete default —
    // see the file header, and `defaultPickTime` for the today-aware default.
    // Once a time exists, picking a different date keeps it, exactly like
    // typing a new date next to an existing time in the native
    // `datetime-local` control.
    set(toLocalDateString(d), timePart || defaultPickTime(d));
  };

  const handleTimeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    set(datePart, e.target.value || "00:00");
  };

  const showClear = clearable && !disabled && datePart !== "";
  const displayText = selectedDate ? formatTriggerValue(selectedDate, timePart) : placeholder;
  // The chosen date reaches the trigger only as VISIBLE text (the span
  // below), never the accessible NAME: a <label htmlFor> always wins name
  // computation over an element's own contents, and a <button> carries no
  // AX `value` property the way <input> does. So "21 Aug 2026, 00:00" would
  // reach sighted users only — a screen-reader operator tabbing onto a
  // FILLED field would hear "Expiration, button, invalid, has popup dialog"
  // and never be told what date was set, which the native `datetime-local`
  // input (whose value the platform announces on its own) does not suffer.
  // A passing `getByRole("button", { name })` or axe `button-name` cannot see
  // this, since both only require a non-empty NAME, and the name is fine.
  // So the value goes in a DESCRIPTION instead: it survives alongside the
  // label-sourced name (`aria-describedby` is additive, unlike name
  // computation) and needs no id convention baked in from either consumer
  // (`FormDialog`'s field id vs. settings' bare `FormField`).
  const valueDescription = selectedDate ? displayText : "No date set.";
  const describedByIds = describedBy ? `${describedBy} ${valueDescId}` : valueDescId;

  return (
    <div className="cf-field-shell relative w-full">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          id={id}
          type="button"
          disabled={disabled}
          aria-describedby={describedByIds}
          {...rest}
          className={cn(
            "cf-field flex w-full items-center gap-[var(--space-2)] rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-card py-[var(--field-pad-y)] pl-4 text-left text-[length:var(--fs-control)] outline-none transition-[color,background-color,border-color,box-shadow]",
            showClear ? "pr-10" : "pr-4",
            selectedDate ? "text-foreground" : "text-muted-foreground",
            "focus-visible:border-[var(--color-ring)] focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)]",
            "aria-[invalid=true]:border-destructive aria-[invalid=true]:focus-visible:ring-0",
            "disabled:cursor-default disabled:bg-[var(--color-surface-muted)] disabled:opacity-70",
          )}
        >
          <CalendarIcon
            size={15}
            strokeWidth={1.7}
            className="shrink-0 text-[var(--text-muted)]"
          />
          <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">
            {displayText}
          </span>
        </PopoverTrigger>
        <PopoverContent
          className="w-[18.5rem] p-[var(--space-3)]"
          // Radix's Popover.Content renders `role="dialog"` by default (it
          // matches the trigger's own `aria-haspopup="dialog"`) — with no
          // name that is an axe `aria-dialog-name` violation. The month grid
          // inside already has its own name via react-day-picker's
          // `labelGrid` ("August 2026"); this names the dialog shell itself.
          aria-label="Choose a date"
          onOpenAutoFocus={(e) => {
            // Radix's own "focus scope" mount-autofocus grabs the first
            // tabbable element in DOM order — which, with `navLayout="around"`,
            // is the "Previous month" chevron, not a day. That leaves arrow
            // keys doing nothing until the operator tabs past the chevrons
            // once by hand, which breaks "arrows move the focused day" the
            // moment the popover opens. `react-day-picker`
            // itself already computed the one day that SHOULD hold focus
            // (`autoFocus` below) — its own `tabindex="0"` on that day is how
            // it says so — so redirect Radix's mount-focus there instead of
            // wherever it lands by DOM order.
            e.preventDefault();
            const day = (e.target as HTMLElement).querySelector<HTMLElement>(
              '[role="gridcell"] button[tabindex="0"]',
            );
            day?.focus();
          }}
        >
          <Calendar selected={selectedDate} onSelect={handleSelect} autoFocus />
          <div className="mt-[var(--space-2)] border-t border-[var(--border-subtle)] pt-[var(--space-2)]">
            <label htmlFor={timeId} className="mb-[var(--space-1)] block text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
              Time
            </label>
            <Input
              id={timeId}
              type="time"
              value={timePart}
              disabled={!datePart}
              onChange={handleTimeChange}
            />
          </div>
        </PopoverContent>
      </Popover>
      <span id={valueDescId} className="sr-only">
        {valueDescription}
      </span>
      {showClear ? (
        <button
          type="button"
          aria-label="Clear"
          onClick={(e) => {
            e.stopPropagation();
            onChange("");
          }}
          className="absolute right-2 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] outline-none transition-colors hover:bg-[var(--color-surface-muted)] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)]"
        >
          <Glyph name="close" size={12} strokeWidth={1.9} />
        </button>
      ) : null}
    </div>
  );
}
