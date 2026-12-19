/**
 * date-picker.test.tsx — the contract this primitive is not allowed to break:
 * a single `datetime-local` string in and out, never `{date, time}`, and the
 * emitted string always carries a time so the consumer's local→UTC
 * conversion (`toUtcExpiration`/`toIso`) never mis-treats it as UTC midnight.
 */
import { describe, it, expect, vi } from "vitest";
import * as React from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DatePicker, defaultPickTime } from "./date-picker";
import { toUtcExpiration } from "@/app/[type]/_components/_lib/secret-create";

function Controlled({
  initial = "",
  onChangeSpy,
}: {
  initial?: string;
  onChangeSpy?: (v: string) => void;
}) {
  const [value, setValue] = React.useState(initial);
  return (
    <>
      <label htmlFor="exp">Expiration</label>
      <DatePicker
        id="exp"
        value={value}
        onChange={(next) => {
          setValue(next);
          onChangeSpy?.(next);
        }}
      />
    </>
  );
}

describe("DatePicker — value shape", () => {
  it("picking a date while the time is blank emits the full …T00:00 string, never a bare date", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Controlled onChangeSpy={spy} />);

    await user.click(screen.getByRole("button", { name: "Expiration" }));
    // Next month, never today — `defaultPickTime`'s today-only branch (below)
    // would otherwise make this assertion flaky once a day a month (the 1st, the
    // first in-DOM-order cell) whenever the suite happens to run ON the 1st.
    await user.click(screen.getByRole("button", { name: "Go to the Next Month" }));
    const cell = document.querySelector('[data-day]:not([data-outside]) button') as HTMLElement;
    await user.click(cell);

    expect(spy).toHaveBeenCalledTimes(1);
    const emitted = spy.mock.calls[0][0] as string;
    expect(emitted).toMatch(/^\d{4}-\d{2}-\d{2}T00:00$/);
  });

  it("the emitted …T00:00 string, converted through toUtcExpiration, is treated as LOCAL — the failure this contract exists to prevent", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Controlled onChangeSpy={spy} />);

    await user.click(screen.getByRole("button", { name: "Expiration" }));
    // Next month — see the note in the previous test.
    await user.click(screen.getByRole("button", { name: "Go to the Next Month" }));
    const cell = document.querySelector(
      "[data-day]:not([data-outside]) button",
    ) as HTMLElement;
    const isoDate = cell.closest("[data-day]")!.getAttribute("data-day")!;
    await user.click(cell);

    const emitted = spy.mock.calls[0][0] as string;
    expect(emitted).toBe(`${isoDate}T00:00`);

    // A bare date string would parse as UTC midnight (Date's own spec-defined
    // behaviour for a date with no time part) — silently wrong for any
    // operator at a negative offset. Carrying the time forces `new Date(...)`
    // to read it as LOCAL, which is what `toUtcExpiration` depends on.
    const [y, m, d] = isoDate.split("-").map(Number);
    const iso = toUtcExpiration(emitted);
    const expectedLocal = new Date(y, m - 1, d, 0, 0).toISOString();
    expect(iso).toBe(expectedLocal);
  });

  it("disables the Time field until a date is chosen", async () => {
    const user = userEvent.setup();
    render(<Controlled />);
    await user.click(screen.getByRole("button", { name: "Expiration" }));
    expect(screen.getByLabelText("Time")).toBeDisabled();

    const cell = document.querySelector('[data-day="2027-03-15"] button') ??
      (document.querySelector('[data-day] button') as HTMLElement);
    await user.click(cell as HTMLElement);
    expect(screen.getByLabelText("Time")).toBeEnabled();
  });
});

describe("DatePicker — clearing", () => {
  it("clearing returns the exact same value as never having set it (empty string)", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Controlled initial="2027-03-15T09:00" onChangeSpy={spy} />);

    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(spy).toHaveBeenCalledWith("");
  });

  it("shows no clear affordance once the value is already empty", () => {
    render(<Controlled />);
    expect(screen.queryByRole("button", { name: "Clear" })).not.toBeInTheDocument();
  });

  it("honours clearable={false} by never rendering the affordance", () => {
    render(
      <DatePicker id="exp" value="2027-03-15T09:00" onChange={() => {}} clearable={false} />,
    );
    expect(screen.queryByRole("button", { name: "Clear" })).not.toBeInTheDocument();
  });
});

describe("DatePicker — trigger", () => {
  it("carries aria-invalid through to the real <button>, not just its own state", () => {
    render(
      <>
        <label htmlFor="exp">Expiration</label>
        <DatePicker id="exp" value="" onChange={() => {}} aria-invalid />
      </>,
    );
    expect(screen.getByRole("button", { name: "Expiration" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  it("renders '01 Mar 2027, 09:00' for 2027-03-01T09:00, reading local wall-clock parts directly", () => {
    render(<DatePicker id="exp" value="2027-03-01T09:00" onChange={() => {}} aria-label="x" />);
    // Scoped to the trigger button itself — the SAME text also appears in the
    // sr-only description span (a sibling), so an unscoped query would match
    // both (see the announcement tests below).
    expect(
      within(screen.getByRole("button", { name: "x" })).getByText("01 Mar 2027, 09:00"),
    ).toBeInTheDocument();
  });

  it("renders the SAME '01 Mar 2027, 09:00' under a non-UTC, negative-offset TZ — proof it never routes through toUtcDate's forced-UTC parse", () => {
    const original = process.env.TZ;
    process.env.TZ = "America/Anchorage"; // UTC-9 (winter) — a negative offset
    try {
      render(
        <DatePicker id="exp" value="2027-03-01T09:00" onChange={() => {}} aria-label="x" />,
      );
      // If this ever regressed to `formatDateTime`/`toUtcDate`, a negative
      // offset would render the PREVIOUS day and/or a shifted hour instead.
      expect(
        within(screen.getByRole("button", { name: "x" })).getByText("01 Mar 2027, 09:00"),
      ).toBeInTheDocument();
    } finally {
      process.env.TZ = original;
    }
  });

  it("shows the placeholder text while empty", () => {
    render(<DatePicker id="exp" value="" onChange={() => {}} placeholder="Pick a date" />);
    expect(screen.getByText("Pick a date")).toBeInTheDocument();
  });
});

// `<label htmlFor>` supersedes name-from-contents, and a <button> has no AX
// `value` property the way <input type="datetime-local"> does — so the chosen
// date, visible in the trigger's own text, would reach NEITHER the accessible
// name NOR any value, and a screen-reader operator tabbing onto a FILLED field
// would hear nothing about what was set. The value is therefore exposed as a
// DESCRIPTION, which is additive alongside the label-sourced name.
describe("DatePicker — the value is announced (not just visible)", () => {
  it("wires a filled value into an aria-describedby target, distinct from the accessible name", () => {
    render(
      <>
        <label htmlFor="exp">Expiration</label>
        <DatePicker id="exp" value="2027-03-01T09:00" onChange={() => {}} />
      </>,
    );
    const trigger = screen.getByRole("button", { name: "Expiration" });
    const describedBy = trigger.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const descriptionText = describedBy!
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent)
      .join(" ");
    expect(descriptionText).toContain("01 Mar 2027, 09:00");
  });

  it("says something sensible — not the placeholder — when empty", () => {
    render(
      <>
        <label htmlFor="exp">Expiration</label>
        <DatePicker id="exp" value="" onChange={() => {}} placeholder="Pick a date" />
      </>,
    );
    const trigger = screen.getByRole("button", { name: "Expiration" });
    const describedBy = trigger.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const description = document.getElementById(describedBy!.split(/\s+/)[0])?.textContent;
    expect(description).not.toBe("Pick a date");
    expect(description).toBeTruthy();
  });

  it("merges with a caller-supplied aria-describedby (FormField's hint/error wiring) rather than clobbering it", () => {
    render(
      <>
        <label htmlFor="exp">Expiration</label>
        <span id="cf-secret-expiration-hint">Leave blank for a secret that never expires.</span>
        <DatePicker
          id="exp"
          value="2027-03-01T09:00"
          onChange={() => {}}
          aria-describedby="cf-secret-expiration-hint"
        />
      </>,
    );
    const trigger = screen.getByRole("button", { name: "Expiration" });
    const ids = trigger.getAttribute("aria-describedby")!.split(/\s+/);
    expect(ids).toContain("cf-secret-expiration-hint");
    // The value description is STILL present alongside the caller's own id —
    // neither replaces the other.
    const joined = ids.map((id) => document.getElementById(id)?.textContent).join(" ");
    expect(joined).toContain("Leave blank for a secret that never expires.");
    expect(joined).toContain("01 Mar 2027, 09:00");
  });

  it("the Clear button keeps its own accessible name regardless", () => {
    render(
      <>
        <label htmlFor="exp">Expiration</label>
        <DatePicker id="exp" value="2027-03-01T09:00" onChange={() => {}} />
      </>,
    );
    expect(screen.getByRole("button", { name: "Clear" })).toBeInTheDocument();
    // Still two distinct, correctly-named controls — the value announcement
    // does not fold the trigger and Clear into one confusing name/description.
    expect(screen.getByRole("button", { name: "Expiration" })).toBeInTheDocument();
  });
});

// Picking TODAY must not default to 00:00 (always already in the past by the
// time it's clicked) and immediately show "Choose a time at least a minute
// from now." for doing nothing wrong. Every branch is pinned by an INJECTED
// `now` — a test that read the real wall clock would pass all day and fail in
// the last minute before midnight, which is exactly what must not happen to a
// suite meant to catch this.
describe("defaultPickTime — the today-aware default", () => {
  it("a future date always defaults to 00:00, regardless of what 'now' is", () => {
    const now = new Date(2026, 7, 21, 9, 12); // 21 Aug 2026, 09:12
    const future = new Date(2026, 7, 22); // tomorrow
    expect(defaultPickTime(future, now)).toBe("00:00");
  });

  it("picking today at 09:12 defaults to the next whole hour, 10:00", () => {
    const now = new Date(2026, 7, 21, 9, 12);
    const today = new Date(2026, 7, 21);
    expect(defaultPickTime(today, now)).toBe("10:00");
  });

  it("picking today at 23:30 clamps to 23:59, not tomorrow's 00:00", () => {
    const now = new Date(2026, 7, 21, 23, 30);
    const today = new Date(2026, 7, 21);
    expect(defaultPickTime(today, now)).toBe("23:59");
  });

  it("picking today when even 23:59 is inside the one-minute floor falls back to 00:00 — the existing validation message does the rest", () => {
    // 23:59:30 → 23:59:00 is 30s away, under the 60s floor. No time exists
    // today that would survive validation, so this is not a third behaviour
    // — it is the same 00:00 every other date already gets.
    const now = new Date(2026, 7, 21, 23, 59, 30);
    const today = new Date(2026, 7, 21);
    expect(defaultPickTime(today, now)).toBe("00:00");
  });

  it("picking today inside the last minute of an hour skips to the hour after, not 00:00", () => {
    // 09:59:30 → 10:00 is 30s away, under the floor, but 11:00 is valid.
    const now = new Date(2026, 7, 21, 9, 59, 30);
    const today = new Date(2026, 7, 21);
    expect(defaultPickTime(today, now)).toBe("11:00");
  });

  it("picking today inside the last minute of 22:00 clamps the skip to 23:59", () => {
    const now = new Date(2026, 7, 21, 22, 59, 30);
    const today = new Date(2026, 7, 21);
    expect(defaultPickTime(today, now)).toBe("23:59");
  });

  it("exactly one minute of headroom at 23:59 is accepted, not rejected — matches validateSecretCreate's own '< floor' boundary", () => {
    const now = new Date(2026, 7, 21, 23, 58, 0); // exactly 60s before 23:59:00
    const today = new Date(2026, 7, 21);
    expect(defaultPickTime(today, now)).toBe("23:59");
  });
});
