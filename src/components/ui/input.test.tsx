import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Input } from "./input";

describe("Input — readOnly vs disabled visual distinction", () => {
  it("renders readOnly with the muted background but without the disabled opacity reduction", () => {
    render(<Input readOnly value="locked value" onChange={() => {}} aria-label="readonly-input" />);
    const input = screen.getByLabelText("readonly-input");
    // "read-only:" (kebab-case) is Tailwind's real variant name for :read-only —
    // "readOnly:" silently compiles to zero CSS. Assert the exact class string so
    // a future edit can't reintroduce the wrong casing unnoticed.
    expect(input.className).toContain("read-only:cursor-default");
    expect(input.className).toContain("read-only:bg-[var(--color-surface-muted)]");
    expect(input.className).not.toContain("read-only:opacity");
    // jsdom's native :read-only/:disabled matching confirms the DOM state Tailwind's
    // variant selector actually targets, independent of the class-string check above.
    expect(input.matches(":read-only")).toBe(true);
    expect(input.matches(":disabled")).toBe(false);
  });

  it("renders disabled with the dimmed opacity ramp, distinct from readOnly", () => {
    render(<Input disabled aria-label="disabled-input" />);
    const input = screen.getByLabelText("disabled-input");
    expect(input.className).toContain("disabled:cursor-default");
    expect(input.className).toContain("disabled:bg-[var(--color-surface-muted)]");
    expect(input.className).toContain("disabled:opacity-70");
  });

  it("does not fire onChange when a user types into a readOnly input", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Input readOnly value="locked value" onChange={onChange} aria-label="readonly-input" />);
    const input = screen.getByLabelText("readonly-input");
    await user.type(input, "x");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does not fire onChange when a user types into a disabled input", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Input disabled onChange={onChange} aria-label="disabled-input" />);
    const input = screen.getByLabelText("disabled-input");
    await user.type(input, "x");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("Input — monospace font", () => {
  it("applies the monospace font family only when mono is set", () => {
    const { rerender, getByRole } = render(<Input aria-label="x" />);
    expect(getByRole("textbox").className).not.toContain("font-[family-name:var(--font-mono)]");
    rerender(<Input aria-label="x" mono />);
    expect(getByRole("textbox").className).toContain("font-[family-name:var(--font-mono)]");
  });
});

describe("Input — numeric keeps the typed string", () => {
  it("renders a text input with the numeric keypad hint instead of type=number", () => {
    render(<Input numeric aria-label="n" />);
    const input = screen.getByLabelText("n");
    expect(input).toHaveAttribute("type", "text");
    expect(input).toHaveAttribute("inputmode", "numeric");
    expect(input).toHaveAttribute("autocomplete", "off");
    // No `pattern`: native constraint validation would refuse `-1` and `1.5` in
    // the browser's own voice instead of letting the shared rule state why.
    expect(input).not.toHaveAttribute("pattern");
  });

  it("wins over an explicit type=number rather than silently honouring it", () => {
    // A half-finished migration — `numeric` added, `type="number"` left behind —
    // must not quietly reinstate the sanitizing input this prop exists to remove.
    render(<Input numeric type="number" aria-label="both" />);
    expect(screen.getByLabelText("both")).toHaveAttribute("type", "text");
  });

  it("hands a non-numeric string to onChange, which type=number never does", async () => {
    const user = userEvent.setup();

    // The defect type=number has: the HTML value-sanitization algorithm for
    // type=number discards a string that is not a valid floating-point number,
    // so state sees "" and an OPTIONAL field silently means "backend default".
    const native = vi.fn();
    const { unmount } = render(<Input type="number" onChange={native} aria-label="native" />);
    await user.type(screen.getByLabelText("native"), "abc");
    expect(native.mock.calls.map((c) => c[0].target.value).filter(Boolean)).toEqual([]);
    unmount();

    const kept = vi.fn();
    render(<Input numeric onChange={kept} aria-label="kept" />);
    await user.type(screen.getByLabelText("kept"), "abc");
    expect(kept.mock.calls.at(-1)?.[0].target.value).toBe("abc");
  });

  it("lets a caller override the inputMode and autoComplete it sets", () => {
    render(<Input numeric inputMode="decimal" autoComplete="one-time-code" aria-label="o" />);
    const input = screen.getByLabelText("o");
    expect(input).toHaveAttribute("inputmode", "decimal");
    expect(input).toHaveAttribute("autocomplete", "one-time-code");
  });
});
