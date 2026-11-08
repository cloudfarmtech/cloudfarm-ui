/**
 * calendar.test.tsx — the calendar's visual decisions, pinned at the primitive:
 * Monday-first weeks, the info-tinted selected day (never brand primary), and
 * today's outline suppressed once a day is also selected. The keyboard model
 * itself (arrows/Home/End/roving tabindex) is `react-day-picker`'s own and is
 * not re-tested here — see
 * `date-picker.focus.test.tsx` for the one interaction this repo adds risk
 * to (a Popover nested in a Dialog).
 */
import { describe, it, expect, vi } from "vitest";
import * as React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Calendar } from "./calendar";

const MARCH_2027 = new Date(2027, 2, 1);

describe("Calendar — week order", () => {
  it("starts the week on Monday", () => {
    render(<Calendar defaultMonth={MARCH_2027} />);
    // `Weekdays` hides its own `<thead>` from the accessibility tree
    // (`aria-hidden`, upstream default) — each day's own `aria-label` on the
    // gridcell already carries the weekday, so the header row is decorative.
    // `{ hidden: true }` is what lets a query see it anyway.
    const headers = screen
      .getAllByRole("columnheader", { hidden: true })
      .map((el) => el.textContent);
    expect(headers).toHaveLength(7);
    expect(headers[0]).toMatch(/^mo/i);
    // Sunday is last, not first.
    expect(headers[headers.length - 1]).toMatch(/^su/i);
  });
});

describe("Calendar — selection", () => {
  it("calls onSelect with the clicked local date", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Calendar defaultMonth={MARCH_2027} onSelect={onSelect} />);

    const cell = document.querySelector('[data-day="2027-03-15"] button');
    expect(cell).not.toBeNull();
    await user.click(cell as HTMLElement);

    expect(onSelect).toHaveBeenCalledTimes(1);
    const picked = onSelect.mock.calls[0][0] as Date;
    expect(picked.getFullYear()).toBe(2027);
    expect(picked.getMonth()).toBe(2);
    expect(picked.getDate()).toBe(15);
  });
});

describe("Calendar — today vs selected visual", () => {
  it("outlines today in --border-strong when it is not the selected day", () => {
    const today = new Date(2027, 2, 10);
    render(<Calendar defaultMonth={MARCH_2027} today={today} />);
    const button = document.querySelector('[data-day="2027-03-10"] button')!;
    expect(button.className).toContain("border-[var(--border-strong)]");
    expect(button.className).not.toContain("--color-info");
  });

  it("shows the info fill (not the today outline) when today is also selected", () => {
    const today = new Date(2027, 2, 10);
    render(<Calendar defaultMonth={MARCH_2027} today={today} selected={today} />);
    const button = document.querySelector('[data-day="2027-03-10"] button')!;
    expect(button.className).toContain("bg-[var(--color-info)]");
    expect(button.className).toContain("text-[var(--color-on-primary)]");
    expect(button.className).not.toContain("border-[var(--border-strong)]");
  });

  it("never uses brand primary for the selected day, only the info token", () => {
    const day = new Date(2027, 2, 20);
    render(<Calendar defaultMonth={MARCH_2027} selected={day} />);
    const button = document.querySelector('[data-day="2027-03-20"] button')!;
    expect(button.className).toContain("--color-info");
    expect(button.className).not.toMatch(/--color-primary/);
  });
});
